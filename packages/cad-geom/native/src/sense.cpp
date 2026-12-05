// loopSense: sense.h's rule on one loop, for the mesher and the face API alike.

#include "cad_geom/sense.h"

#include <cmath>

#include "cad_geom/project.h"

namespace cadgeom {

bool onPoles(Vec2 q, const std::vector<SensePole>& poles) {
  for (const SensePole& g : poles)
    if (onPoleLine(g.isoU ? q.x : q.y, g.at, g.span)) return true;
  return false;
}

int seamOf(const Surface& s, const SurfaceDomain& dom, const std::vector<Vec2>& pts,
  const std::vector<SensePole>& poles, double tol) {
  // (A use wholly on pole lines may come out on a seam: loopSense takes nothing from its points.)
  for (int d = 0; d < 2; d++) {
    bool all = true;
    for (size_t i = 0; i < pts.size() && all; i++)
      if (!onPoles(pts[i], poles)) all = atSeam(s, dom, d, pts[i], tol);
    if (all) return d;
  }
  return -1;
}

namespace {

double co(Vec2 q, int d) { return d ? q.y : q.x; }

/**
 * The shift of use j to follow use i's end, use i shifted by shI: whole periods each periodic way, none along a pole
 * line across a joint at that pole.
 */
Vec2 follow(const std::vector<SenseUse>& uses, const std::vector<SenseJoint>& joints, const double period[2],
  const std::vector<SensePole>& poles, size_t i, size_t j, Vec2 shI) {
  const Vec2 e = uses[i].pts.back() + shI, s = uses[j].pts.front();
  Vec2 sh = shI;
  const int p = joints[i].pole;
  for (int d = 0; d < 2; d++) {
    const double P = period[d];
    if (!(P > 0) || (p >= 0 && (poles[static_cast<size_t>(p)].isoU ? 1 : 0) == d)) continue;
    (d ? sh.y : sh.x) = P * std::round((co(e, d) - co(s, d)) / P);
  }
  return sh;
}

/** Each use's shift, unrolled from the first, and the closing joint's (the first use's shift to follow the last). */
Vec2 unroll(const std::vector<SenseUse>& uses, const std::vector<SenseJoint>& joints, const double period[2],
  const std::vector<SensePole>& poles, std::vector<Vec2>& shift) {
  const size_t n = uses.size();
  shift.assign(n, Vec2{0, 0});
  for (size_t k = 1; k < n; k++) shift[k] = follow(uses, joints, period, poles, k - 1, k, shift[k - 1]);
  return follow(uses, joints, period, poles, n - 1, 0, shift[n - 1]);
}

/** Whether the uses are well formed for loopSense: some, each with points, a joint after each. */
bool readable(const std::vector<SenseUse>& uses, const std::vector<SenseJoint>& joints) {
  if (uses.empty() || joints.size() != uses.size()) return false;
  for (const SenseUse& u : uses)
    if (u.pts.empty()) return false;
  return true;
}

} // namespace

bool loopWinds(const SenseLoop& loop, const double period[2], const std::vector<SensePole>& poles) {
  if (!readable(loop.uses, loop.joints)) return false;
  bool off = false;
  for (const SenseUse& u : loop.uses)
    for (Vec2 q : u.pts) off = off || !onPoles(q, poles);
  if (!off) return false;
  // (Nearest period at every joint, at a pole too: along a pole line a loop goes nowhere, so a cap's loop down its
  // seam to the pole and back up winds by its circle, however its reader placed the uses either side of the pole.)
  std::vector<Vec2> shift;
  const Vec2 closing = unroll(loop.uses, std::vector<SenseJoint>(loop.uses.size()), period, poles, shift);
  for (int d = 0; d < 2; d++)
    if (period[d] > 0 && std::lround(co(closing, d) / period[d]) != 0) return true;
  return false;
}

std::vector<int> faceLoopSense(const std::vector<SenseLoop>& loops, const double period[2],
  const std::vector<SensePole>& poles, bool sense) {
  std::vector<int> out(loops.size(), 0);
  std::vector<size_t> live;
  bool winds = false;
  std::vector<char> wound(loops.size(), 0);
  for (size_t k = 0; k < loops.size(); k++) {
    bool off = false;
    for (const SenseUse& u : loops[k].uses)
      for (Vec2 q : u.pts) off = off || !onPoles(q, poles);
    if (!off) continue;
    live.push_back(k);
    wound[k] = loopWinds(loops[k], period, poles);
    winds = winds || wound[k];
  }
  for (size_t k : live) {
    const int role = winds ? (wound[k] ? kSenseOuter : kSenseHole) : live.size() == 1 ? kSenseOuter : kSenseUnknown;
    out[k] = loopSense(loops[k].uses, loops[k].joints, period, poles, sense, role);
  }
  return out;
}

int loopSense(const std::vector<SenseUse>& uses, const std::vector<SenseJoint>& joints, const double period[2],
  const std::vector<SensePole>& poles, bool sense, int role) {
  const size_t n = uses.size();
  if (!n || joints.size() != n) return 0;
  if (!readable(uses, joints)) return kSenseUndecided;
  for (const SenseJoint& j : joints)
    if (j.pole >= 0 && !j.exact) return kSenseUndecided;
  // (A hole's tests: the face on its right, as an outer loop's of the other sense.)
  if (role == kSenseHole) sense = !sense;
  auto follow = [&](size_t i, size_t j, Vec2 shI) { return cadgeom::follow(uses, joints, period, poles, i, j, shI); };
  std::vector<Vec2> shift;
  // Winding: the closing joint's shift, in whole periods. Where one joint is at a pole whose line runs that way (a
  // cap's seam down to the pole and back up, a cone's from its apex), its jump along the line is whole periods either
  // way as given: it takes the ones that close the loop (the uses after it moved back by them). Else a loop that
  // doesn't close winds: a band, whose side isn't one seam use's.
  const Vec2 closing = unroll(uses, joints, period, poles, shift);
  for (int d = 0; d < 2; d++) {
    if (!(period[d] > 0) || std::lround(co(closing, d) / period[d]) == 0) continue;
    size_t at = n, count = 0;
    for (size_t i = 0; i < n; i++)
      if (joints[i].pole >= 0 && (poles[static_cast<size_t>(joints[i].pole)].isoU ? 1 : 0) == d) at = i, count++;
    if (count != 1) return kSenseUndecided;
    for (size_t k = at + 1; k < n; k++) (d ? shift[k].y : shift[k].x) -= co(closing, d);
  }
  // A point on a pole line has any coordinate along it (a use's end there is wherever its reader left it).
  auto atPole = [&](Vec2 q) { return onPoles(q, poles); };
  int against = 0, agree = 0, unsure = 0;
  // Seam uses.
  for (size_t k = 0; k < n; k++) {
    const int d = uses[k].seam;
    if (d < 0 || !(period[d] > 0)) continue;
    const std::vector<Vec2>& u = uses[k].pts;
    size_t i0 = 0, i1 = u.size();
    while (i0 < u.size() && atPole(u[i0])) i0++;
    while (i1 > i0 && atPole(u[i1 - 1])) i1--;
    if (i1 <= i0 + 1) continue;
    const Vec2 a = u[i0] + shift[k], b = u[i1 - 1] + shift[k];
    if (!(std::fabs(co(b, 1 - d) - co(a, 1 - d)) > std::fabs(co(b, d) - co(a, d)))) continue;  // not along it
    const double seamAt = co(a, d), eps = 1e-6 * period[d];
    bool above = false, below = false;
    for (size_t j = 0; j < n; j++) {
      if (j == k || uses[j].edge == uses[k].edge || uses[j].seam == d) continue;
      for (Vec2 q : uses[j].pts) {
        if (atPole(q)) continue;
        const double x = co(q + shift[j], d) - seamAt;
        above = above || x > eps, below = below || x < -eps;
      }
    }
    if (above == below) {
      unsure++;
      continue;
    }
    if (seamUseSide(d, a, b, seamAt + (above ? 1 : -1), sense) < 0) against |= kSenseSeam;
    else agree++;
  }
  // Jumps along a pole line between two uses of one edge, a whole number of periods.
  for (size_t i = 0; i < n; i++) {
    const int p = joints[i].pole;
    const size_t j = (i + 1) % n;
    if (p < 0 || j == i || uses[j].edge != uses[i].edge) continue;
    const SensePole& g = poles[static_cast<size_t>(p)];
    const int d = g.isoU ? 1 : 0, x = 1 - d;
    const double P = period[d];
    if (!(P > 0)) continue;
    const double jump = co(uses[j].pts.front(), d) - co(uses[i].pts.back(), d), r = std::fmod(std::fabs(jump), P);
    if (!(r < 1e-9 * P || r > P - 1e-9 * P)) continue;
    // The other uses' travel along the pole's way, unrolled from j round to i.
    double travel = 0;
    Vec2 sh{0, 0};
    for (size_t k = j;; k = (k + 1) % n) {
      travel += co(uses[k].pts.back(), d) - co(uses[k].pts.front(), d);
      if (k == i) break;
      const size_t nx = (k + 1) % n;
      const Vec2 next = follow(k, nx, sh);
      travel += co(uses[nx].pts.front() + next, d) - co(uses[k].pts.back() + sh, d);
      sh = next;
    }
    double mean = 0;
    size_t count = 0;
    for (const SenseUse& u : uses)
      for (Vec2 q : u.pts) mean += co(q, x), count++;
    if (poleTurnAgainst(travel, P, poleJumpSign(g.isoU, g.at, mean / static_cast<double>(count), sense)))
      against |= kSensePole;
    else agree++;
  }
  if (role == kSenseUnknown && (against || agree)) return kSenseUndecided;
  if (against) return agree ? kSenseUndecided : against;
  return agree ? 0 : unsure ? kSenseUndecided : 0;
}

} // namespace cadgeom
