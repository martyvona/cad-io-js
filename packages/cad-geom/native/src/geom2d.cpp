// geom2d.h: 2D curve intersection, self-intersection, area, point classification and nesting, generic on the Curve
// interface (any 2D kind), with the tolerance deciding "on", "tangent" and "overlapping"
// (packages/cad-geom/docs/dev-notes.md).
//
// Intersection. Candidates come from polyline approximations (each smooth span bisected until its sagitta is within a
// coarse deviation; bound() isn't relied on to shrink), paired through a box hierarchy inflated by the deviations and
// tol, and approximated again more finely where segments deviating by more than tol / 2 meet (one candidate per pair,
// so two meetings within a coarse pair would be one). Every decision is then made on the exact curves: from each
// candidate pair, Newton on the squared distance finds a local minimum of the gap; one above tol is nothing. Otherwise
// the stretch of a around it where the gap stays within tol (its "contact") is measured by projecting a's points onto
// b, and classified:
// - The rule: within tol, points are one, so any contact is a stretch, not a point. A contact is isolated (a crossing,
//   or a tangency) when the curves' own local shape where the gap is least, their relative angle theta and curvature
//   difference dk, separates them by at least half the tolerance at one of its ends,
//   |theta| s + |dk| s^2 / 2 >= tol / 2 with s the arc length to that end: the stretch is then the tolerance's blur of
//   a point contact (one-sided where a range ends at the contact). Each side takes its own one-sided shape; where the
//   two differ (a kink at a knot), each side must separate, but one of no length on either curve: a stretch along which
//   the curves coincide up to a kink is an overlap whichever of its points the least gap is found at (an exact
//   coincidence has none unique). Otherwise their local shape can't account for the stretch: they coincide there, an
//   overlap, reported as the intervals on each and whether they run the same way. (Two lines crossing at an angle below
//   tol over their length coincide within tol: an overlap; a circle touching a line separates quadratically: a
//   tangency, however small the tolerance.) An overlap is longer than tol on both curves: one that's a point on either
//   (collinear pieces meeting end to end, where the gap grows only because a range ends) is a contact.
// - An isolated contact is a tangency when the signed gap has the same sign at both its ends (they touch without
//   crossing), a crossing otherwise; its point is where the gap is least (at a crossing, where it's 0). A
//   closed curve's contact across its seam is one contact.
// Classification. A point within tol of the boundary (or on a pole line the face reaches) is on. Otherwise a ray from
// it decides: the nearest boundary it meets has the region on its left (outer loops counterclockwise, holes clockwise),
// so p is in iff it's on that piece's left (orient2d for straight pieces, exact). Rays run along a non-periodic
// direction to beyond the boundary, or one period along a periodic one. One meeting nothing decides nothing (a band's
// loops run along a period, a polar cap's region is unbounded toward its pole), nor does one whose first hit is
// tangent, overlapping, or at a corner (p on different sides of the pieces meeting there): another at a different angle
// is cast; p is out only if none meets anything. A point beyond a pole line the boundary lies all on one side of (a
// cone's other nappe) is out, and so is one in a band between pole lines across a period (a spindle torus's other
// sheet) that the boundary doesn't enter, where it enters another. In periodic directions the pieces are copied by
// multiples of the periods to cover the ray. Loop pieces that don't meet are closed by a straight segment where the
// jump lies along a pole line (Periods), or are a band closing around its period (a whole period apart, no segment).
#include "cad_geom/geom2d.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <map>
#include <memory>
#include <tuple>

#include "cad_geom/numerics.h"
#include "cad_geom/predicates.h"

namespace cadgeom {

long boundaryPolylines = 0;

double onPolylineDelta(double tol) {
  return tol > 0 ? std::ldexp(1.0, std::ilogb(tol)) : tol;  // (inf to inf: ilogb gives INT_MAX)
}

namespace {

constexpr double kInf = std::numeric_limits<double>::infinity();

Vec2 xy(Vec3 v) { return {v.x, v.y}; }
double len(Vec2 v) { return std::hypot(v.x, v.y); }

struct P2 {
  Vec2 p, d1, d2;
};
P2 at(const Curve& c, double t) {
  CurvePoint q;
  c.eval(t, 2, q);
  return {xy(q.p), xy(q.d1), xy(q.d2)};
}

/** A straight segment as a Curve: rays and pole-line closures. */
class Segment final : public Curve {
public:
  Segment(Vec2 a, Vec2 b) : a_(a), b_(b) {}
  int dim() const override { return 2; }
  CurveDomain domain() const override { return {{0, 1}, 0}; }
  Status eval(double t, int order, CurvePoint& out) const override {
    Vec2 d = b_ - a_, p = a_ + t * d;
    out = {{p.x, p.y, 0}, order >= 1 ? Vec3{d.x, d.y, 0} : Vec3{}, {}};
    return t < 0 || t > 1 ? Status::outOfDomain : Status::ok;
  }
  void breaks(Range r, std::vector<double>& out) const override { out = {r.lo, r.hi}; }
  Status bound(Range r, Box3& out) const override {
    Vec2 p = a_ + r.lo * (b_ - a_), q = a_ + r.hi * (b_ - a_);
    out = {Interval::hull(p.x, q.x), Interval::hull(p.y, q.y), Interval::point(0)};
    return Status::ok;
  }
  Status derivBound(Range, int order, double& out) const override {
    out = order == 1 ? len(b_ - a_) : 0;
    return Status::ok;
  }
  void singular(Range, std::vector<double>& out) const override { out.clear(); }
  Vec2 a() const { return a_; }
  Vec2 b() const { return b_; }

private:
  Vec2 a_, b_;
};

/**
 * True if c is straight over r: derivBound of order 2 is 0 and no break lies inside r (a degree-1 B-spline is straight
 * between its knots only: a polyline, its corners at the knots).
 */
bool straight(const Curve& c, Range r) {
  double d2;
  if (c.derivBound(r, 2, d2) != Status::ok || d2 != 0) return false;
  std::vector<double> br;
  c.breaks(r, br);
  for (double t : br)
    if (t > r.lo && t < r.hi) return false;
  return true;
}

// ---- Polyline approximation and candidates ----

struct Poly {
  std::vector<double> t;
  std::vector<Vec2> p;
  std::vector<double> dev;  // per segment: an estimate of the chord's deviation from the curve
};

/** c over r as a polyline, each smooth span bisected until its sagitta (mid and quarter points) is within delta. */
Poly polyline(const Curve& c, Range r, double delta) {
  Poly out;
  std::vector<double> br;
  c.breaks(r, br);
  if (br.empty() || br.front() != r.lo) br.insert(br.begin(), r.lo);
  if (br.back() != r.hi) br.push_back(r.hi);
  auto point = [&](double t) { return at(c, t).p; };
  auto dist = [](Vec2 q, Vec2 a, Vec2 b) {
    Vec2 d = b - a;
    double l2 = dot(d, d), s = l2 > 0 ? std::clamp(dot(q - a, d) / l2, 0.0, 1.0) : 0;
    return len(q - (a + s * d));
  };
  out.t.push_back(br[0]);
  out.p.push_back(point(br[0]));
  for (size_t s = 0; s + 1 < br.size(); s++) {
    if (!(br[s + 1] > br[s])) continue;
    bool line = straight(c, {br[s], br[s + 1]});
    // Depth-first bisection, intervals on a stack (right first, so the left is emitted first).
    std::vector<std::pair<double, int>> stack{{br[s + 1], 0}};
    double t0 = br[s];
    Vec2 p0 = point(t0);
    while (!stack.empty()) {
      auto [t1, depth] = stack.back();
      Vec2 p1 = point(t1);
      double dev = 0;
      if (!line)
        for (double f : {0.5, 0.25, 0.75}) dev = std::max(dev, dist(point(t0 + f * (t1 - t0)), p0, p1));
      // Four times the sampled sagitta: a chord's deviation, for a curve whose curvature varies slowly over it.
      if (line || (4 * dev <= delta && depth >= 2) || depth >= 40) {
        stack.pop_back();
        out.t.push_back(t1);
        out.p.push_back(p1);
        out.dev.push_back(line ? 0 : 4 * dev);
        t0 = t1;
        p0 = p1;
      } else {
        // Both halves one level deeper: the right one is this entry, the left one pushed above it.
        stack.back().second = depth + 1;
        stack.push_back({0.5 * (t0 + t1), depth + 1});
      }
    }
  }
  return out;
}

struct Box {
  double x0, y0, x1, y1;
};
bool overlapBoxes(const Box& a, const Box& b, double grow) {
  return a.x0 - grow <= b.x1 && b.x0 - grow <= a.x1 && a.y0 - grow <= b.y1 && b.y0 - grow <= a.y1;
}

/** A box hierarchy over a polyline's segments (implicit: node k covers segments [lo, hi)). */
struct Tree {
  const Poly& poly;
  std::vector<Box> boxes;  // per node, in the order build visits
  std::vector<std::pair<int, int>> ranges, kids;
  explicit Tree(const Poly& p) : poly(p) {
    if (!p.dev.empty()) build(0, static_cast<int>(p.dev.size()));
  }
  int build(int lo, int hi) {
    int node = static_cast<int>(boxes.size());
    Box b{kInf, kInf, -kInf, -kInf};
    for (int i = lo; i < hi; i++)
      for (int k : {i, i + 1}) {
        const Vec2& q = poly.p[k];
        double e = poly.dev[i];
        b = {std::min(b.x0, q.x - e), std::min(b.y0, q.y - e), std::max(b.x1, q.x + e), std::max(b.y1, q.y + e)};
      }
    boxes.push_back(b);
    ranges.push_back({lo, hi});
    kids.push_back({-1, -1});
    if (hi - lo > 1) {
      int mid = (lo + hi) / 2;
      int l = build(lo, mid), r = build(mid, hi);
      kids[node] = {l, r};
    }
    return node;
  }
};

/** The closest points of segments [a0, a1] and [b0, b1], as fractions along each. */
void closest(Vec2 a0, Vec2 a1, Vec2 b0, Vec2 b1, double& sa, double& sb) {
  Vec2 d1 = a1 - a0, d2 = b1 - b0, r = a0 - b0;
  double a = dot(d1, d1), e = dot(d2, d2), f = dot(d2, r);
  if (a <= 0 && e <= 0) { sa = sb = 0; return; }
  if (a <= 0) { sa = 0; sb = std::clamp(f / e, 0.0, 1.0); return; }
  double c = dot(d1, r);
  if (e <= 0) { sb = 0; sa = std::clamp(-c / a, 0.0, 1.0); return; }
  double b = dot(d1, d2), den = a * e - b * b;
  sa = den > 0 ? std::clamp((b * f - c * e) / den, 0.0, 1.0) : 0;
  sb = (b * sa + f) / e;
  if (sb < 0) { sb = 0; sa = std::clamp(-c / a, 0.0, 1.0); }
  else if (sb > 1) { sb = 1; sa = std::clamp((b - c) / a, 0.0, 1.0); }
}

// ---- Exact refinement ----

/** A parameter a few ulps from t toward `end`, not past it: a side's own derivatives where t is a break. */
double toward(double t, double end) {
  double u = t + std::copysign(8 * std::numeric_limits<double>::epsilon() * std::max(1.0, std::fabs(t)), end - t);
  return end == t || (end > t ? u >= end : u <= end) ? t : u;
}

/**
 * c at t in r, its derivatives at r's ends those of r's own side: a break there (a knot inside the curve, where a
 * piece of it is cut) has the other side's.
 */
P2 atIn(const Curve& c, Range r, double t) {
  if (t != r.lo && t != r.hi) return at(c, t);
  P2 e = at(c, t == r.lo ? toward(t, r.hi) : toward(t, r.lo));
  e.p = at(c, t).p;
  return e;
}

/** t on c in r nearest q, by Newton from t0 (local; clamped to r). */
double project(const Curve& c, Range r, Vec2 q, double t0) {
  double t = std::clamp(t0, r.lo, r.hi);
  for (int it = 0; it < 40; it++) {
    P2 e = atIn(c, r, t);
    Vec2 d = e.p - q;
    double f = dot(d, e.d1), fp = dot(e.d1, e.d1) + dot(d, e.d2);
    if (!(fp > 0)) break;
    double next = std::clamp(t - f / fp, r.lo, r.hi);
    if (std::fabs(next - t) <= 1e-15 * (1 + std::fabs(t))) { t = next; break; }
    t = next;
  }
  return t;
}

/** A local minimum of |a(ta) - b(tb)| from (ta, tb), by Newton on the squared distance's gradient (clamped). */
void minimize(const Curve& a, Range ra, const Curve& b, Range rb, double& ta, double& tb) {
  for (int it = 0; it < 60; it++) {
    P2 A = atIn(a, ra, ta), B = atIn(b, rb, tb);
    Vec2 d = A.p - B.p;
    double ga = dot(d, A.d1), gb = -dot(d, B.d1);
    double haa = dot(A.d1, A.d1) + dot(d, A.d2), hbb = dot(B.d1, B.d1) - dot(d, B.d2), hab = -dot(A.d1, B.d1);
    double det = haa * hbb - hab * hab;
    double na, nb;
    if (det > 0 && haa > 0) {
      na = ta - (hbb * ga - hab * gb) / det;
      nb = tb - (haa * gb - hab * ga) / det;
    } else {
      // Not convex here (tangent or parallel): alternate projections instead.
      na = project(a, ra, B.p, ta);
      nb = project(b, rb, at(a, na).p, tb);
    }
    na = std::clamp(na, ra.lo, ra.hi);
    nb = std::clamp(nb, rb.lo, rb.hi);
    // At a range end the step stalls against the clamp: project the free one.
    if (na == ta && nb != tb) nb = project(b, rb, at(a, na).p, nb);
    if (nb == tb && na != ta) na = project(a, ra, at(b, nb).p, na);
    double moved = std::fabs(na - ta) + std::fabs(nb - tb);
    ta = na;
    tb = nb;
    if (moved <= 1e-15 * (1 + std::fabs(ta) + std::fabs(tb))) break;
  }
}

/** The gap at a(t): distance to b near tb (updated), and its sign (b's left positive). */
double signedGap(const Curve& a, const Curve& b, Range rb, double t, double& tb) {
  Vec2 q = at(a, t).p;
  tb = project(b, rb, q, tb);
  P2 B = atIn(b, rb, tb);
  double g = len(q - B.p), s = cross(B.d1, q - B.p);
  return s < 0 ? -g : g;
}

/** Arc length of a over [t0, t1], coarsely (the rule's half-length). */
double length(const Curve& a, double t0, double t1) {
  double L = 0;
  Vec2 prev = at(a, t0).p;
  for (int k = 1; k <= 16; k++) {
    Vec2 q = at(a, t0 + (t1 - t0) * k / 16).p;
    L += len(q - prev);
    prev = q;
  }
  return L;
}

struct Contact {
  double t0, t1;  // on a, where the gap is within tol
  double tb0, tb1;
  double ta, tb;  // the least gap
  double gap;
};

/** The contact around the minimum (ta, tb): a's stretch where the gap stays within tol, by stepping and bisection. */
Contact measure(const Curve& a, Range ra, const Curve& b, Range rb, double ta, double tb, double tol) {
  Contact c{ta, ta, tb, tb, ta, tb, 0};
  double tbm = tb;
  c.gap = std::fabs(signedGap(a, b, rb, ta, tbm));
  for (int dir : {-1, 1}) {
    double end = dir < 0 ? ra.lo : ra.hi, inside = ta, tbIn = tb;
    // Steps doubling from a tiny one until the gap exceeds tol or the range ends; then bisection between.
    double step = 1e-9 * (ra.hi - ra.lo), outside = end;
    bool found = false;
    for (int k = 0; k < 80; k++) {
      double t = ta + dir * step;
      if ((dir < 0 && t <= end) || (dir > 0 && t >= end)) break;
      double tbt = tbIn, g = std::fabs(signedGap(a, b, rb, t, tbt));
      if (g > tol) { outside = t; found = true; break; }
      inside = t;
      tbIn = tbt;
      step *= 2;
    }
    if (!found) {
      double tbt = tbIn, g = std::fabs(signedGap(a, b, rb, end, tbt));
      if (g <= tol) { inside = end; tbIn = tbt; outside = end; }
    }
    for (int k = 0; k < 60 && inside != outside; k++) {
      double mid = 0.5 * (inside + outside);
      if (mid == inside || mid == outside) break;
      double tbt = tbIn, g = std::fabs(signedGap(a, b, rb, mid, tbt));
      if (g <= tol) inside = mid, tbIn = tbt; else outside = mid;
    }
    if (dir < 0) c.t0 = inside, c.tb0 = tbIn; else c.t1 = inside, c.tb1 = tbIn;
  }
  return c;
}

/** Signed curvature of a 2D curve point. */
double curvature(const P2& e) {
  double s = len(e.d1);
  return s > 0 ? cross(e.d1, e.d2) / (s * s * s) : 0;
}

} // namespace

// ---- intersect2 ----

namespace {

/**
 * Candidate pairs (ta, tb) from polylines within delta, through their box hierarchies. Where two segments' boxes meet
 * and either deviates by more than tol / 2, the pair is approximated again more finely over those segments' ranges:
 * a coarse pair holds one candidate however many times the curves meet within it (two crossings closer than the
 * deviation, a long ray past a bulge), while within tol / 2 two meetings in one pair are one contact.
 */
void collectSeeds(const Curve& a, Range ra, const Curve& b, Range rb, double delta, double tol, int depth,
  std::vector<std::pair<double, double>>& seeds) {
  Poly pa = polyline(a, ra, delta), pb = polyline(b, rb, delta);
  Tree A(pa), B(pb);
  if (A.boxes.empty() || B.boxes.empty()) return;
  std::vector<std::pair<int, int>> stack{{0, 0}};
  while (!stack.empty()) {
    auto [i, j] = stack.back();
    stack.pop_back();
    if (!overlapBoxes(A.boxes[i], B.boxes[j], tol)) continue;
    bool leafA = A.kids[i].first < 0, leafB = B.kids[j].first < 0;
    if (leafA && leafB) {
      int sa = A.ranges[i].first, sb = B.ranges[j].first;
      if (std::max(pa.dev[sa], pb.dev[sb]) > tol / 2 && depth < 12) {
        collectSeeds(a, {pa.t[sa], pa.t[sa + 1]}, b, {pb.t[sb], pb.t[sb + 1]}, std::max(tol / 2, delta / 16), tol,
          depth + 1, seeds);
        continue;
      }
      double fa, fb;
      closest(pa.p[sa], pa.p[sa + 1], pb.p[sb], pb.p[sb + 1], fa, fb);
      seeds.push_back({pa.t[sa] + fa * (pa.t[sa + 1] - pa.t[sa]), pb.t[sb] + fb * (pb.t[sb + 1] - pb.t[sb])});
    } else if (leafA || (!leafB && B.ranges[j].second - B.ranges[j].first > A.ranges[i].second - A.ranges[i].first)) {
      stack.push_back({i, B.kids[j].first});
      stack.push_back({i, B.kids[j].second});
    } else {
      stack.push_back({A.kids[i].first, j});
      stack.push_back({A.kids[i].second, j});
    }
  }
}

} // namespace

Intersections2 intersect2(const Curve& a, Range ra, const Curve& b, Range rb, double tol) {
  Intersections2 out;
  out.status = Status::ok;
  if (a.dim() != 2 || b.dim() != 2 || !(tol > 0) || !(ra.lo <= ra.hi) || !(rb.lo <= rb.hi)) {
    out.status = Status::invalidModel;
    return out;
  }
  // Candidates on polylines whose chords deviate by about a thousandth of the curves' size (or tol, if larger).
  auto size = [](const Poly& p) {
    double x0 = kInf, y0 = kInf, x1 = -kInf, y1 = -kInf;
    for (const Vec2& q : p.p)
      x0 = std::min(x0, q.x), y0 = std::min(y0, q.y), x1 = std::max(x1, q.x), y1 = std::max(y1, q.y);
    return std::max(x1 - x0, y1 - y0);
  };
  Poly pa0 = polyline(a, ra, kInf), pb0 = polyline(b, rb, kInf);
  double delta = std::max(tol, 1e-3 * std::max(size(pa0), size(pb0)));
  std::vector<std::pair<double, double>> seeds;
  collectSeeds(a, ra, b, rb, delta, tol, 0, seeds);
  std::vector<Contact> contacts;
  auto covered = [&](double t) {
    for (const Contact& c : contacts)
      if (t >= c.t0 && t <= c.t1) return true;
    return false;
  };
  std::sort(seeds.begin(), seeds.end());
  for (auto [ta, tb] : seeds) {
    if (covered(ta)) continue;
    minimize(a, ra, b, rb, ta, tb);
    if (covered(ta)) continue;
    double gap = len(at(a, ta).p - at(b, tb).p);
    if (gap > tol) continue;
    contacts.push_back(measure(a, ra, b, rb, ta, tb, tol));
  }
  // A closed curve's contact across its seam is found twice, one reaching its range's start, one its end (where the
  // least gap is located only to about sqrt(tol), so not at the same parameter): one contact, the smaller gap kept.
  auto closed = [&](const Curve& c, Range r) { return len(at(c, r.lo).p - at(c, r.hi).p) <= tol; };
  const bool closedA = closed(a, ra), closedB = closed(b, rb);
  auto seam = [](bool isClosed, Range r, double lo0, double hi0, double lo1, double hi1) {
    return isClosed && ((lo0 == r.lo && hi1 == r.hi) || (lo1 == r.lo && hi0 == r.hi));
  };
  // Two parameter ranges on c that overlap, or whose nearest ends are within tol of each other (rounding).
  auto meets = [&](const Curve& c, double lo0, double hi0, double lo1, double hi1) {
    if (lo0 <= hi1 && lo1 <= hi0) return true;
    double gapEnds = lo0 > hi1 ? len(at(c, lo0).p - at(c, hi1).p) : len(at(c, lo1).p - at(c, hi0).p);
    return gapEnds <= tol;
  };
  for (size_t i = 0; i < contacts.size(); i++)
    for (size_t j = i + 1; j < contacts.size(); j++) {
      const Contact &x = contacts[i], &y = contacts[j];
      double xb0 = std::min(x.tb0, x.tb1), xb1 = std::max(x.tb0, x.tb1), yb0 = std::min(y.tb0, y.tb1),
        yb1 = std::max(y.tb0, y.tb1);
      bool sameA = seam(closedA, ra, x.t0, x.t1, y.t0, y.t1) || meets(a, x.t0, x.t1, y.t0, y.t1);
      bool sameB = seam(closedB, rb, xb0, xb1, yb0, yb1) || meets(b, xb0, xb1, yb0, yb1);
      if (!sameA || !sameB) continue;
      if (y.gap < x.gap) contacts[i] = y;
      contacts.erase(contacts.begin() + static_cast<long>(j));
      j = i;
    }
  for (const Contact& c : contacts) {
    // The rule (the file's comment): the local shape where the gap is least against the tolerance at each end, each
    // end's side by its own one-sided derivatives (a knot's kink: a polyline along a line up to its knot, then away).
    // Where both sides have one shape, one side separating is enough; where they differ, both must (a side of no
    // length, at a range end, excepted), else a stretch the curves coincide along up to a kink is called a tangency.
    // An exact coincidence has no unique least-gap point, so the rule must not depend on which is picked: from any
    // point of the stretch a coincident side separates nothing.
    struct Shape {
      double sinTheta, dk;
    };
    auto shape = [&](double endA, double endB) {
      P2 A0 = at(a, toward(c.ta, endA)), B0 = at(b, toward(c.tb, endB));
      double cosT = dot(A0.d1, B0.d1);
      return Shape{std::fabs(cross(A0.d1, B0.d1)) / (len(A0.d1) * len(B0.d1)),
        std::fabs(curvature(A0) - (cosT < 0 ? -1 : 1) * curvature(B0))};
    };
    const Shape lo = shape(c.t0, c.tb0), hi = shape(c.t1, c.tb1);
    auto separates = [&](const Shape& k, double s) { return k.sinTheta * s + k.dk * s * s / 2 >= tol / 2; };
    const double sLo = length(a, c.t0, c.ta), sHi = length(a, c.ta, c.t1);
    // (A side either curve has no length on: a range ends at the contact there.)
    const bool noLo = sLo == 0 || c.tb0 == c.tb, noHi = sHi == 0 || c.tb1 == c.tb;
    auto same = [](double x, double y) { return std::fabs(x - y) <= 1e-9 * std::max(1.0, std::max(x, y)); };
    bool smooth = same(lo.sinTheta, hi.sinTheta) && same(lo.dk, hi.dk);
    bool sepLo = separates(lo, sLo), sepHi = separates(hi, sHi);
    bool explained = smooth ? sepLo || sepHi : (sepLo || noLo) && (sepHi || noHi);
    bool isolated = c.t0 == c.t1 || explained
      || length(a, c.t0, c.t1) <= tol || length(b, std::min(c.tb0, c.tb1), std::max(c.tb0, c.tb1)) <= tol;
    const double cosTheta = dot(at(a, c.ta).d1, at(b, c.tb).d1);
    if (!isolated) {
      out.overlaps.push_back({{c.t0, c.t1}, {std::min(c.tb0, c.tb1), std::max(c.tb0, c.tb1)}, cosTheta > 0});
      continue;
    }
    // Crossing or tangency: the signed gap at the contact's ends (or just past them).
    double tb0 = c.tb0, tb1 = c.tb1;
    double g0 = signedGap(a, b, rb, c.t0, tb0), g1 = signedGap(a, b, rb, c.t1, tb1);
    bool crossing = (g0 < 0) != (g1 < 0) && std::fabs(g0) > tol / 4 && std::fabs(g1) > tol / 4;
    const double ta = c.ta, tb = c.tb;
    Vec2 p = 0.5 * (at(a, ta).p + at(b, tb).p);
    out.crossings.push_back({ta, tb, p, !crossing});
  }
  std::sort(out.crossings.begin(), out.crossings.end(),
    [](const Crossing& x, const Crossing& y) { return x.ta < y.ta; });
  std::sort(out.overlaps.begin(), out.overlaps.end(),
    [](const Overlap& x, const Overlap& y) { return x.a.lo < y.a.lo; });
  return out;
}

// ---- Loops ----

namespace {

Vec2 pieceStart(const LoopPiece& p) { return at(*p.curve, p.reversed ? p.range.hi : p.range.lo).p; }
Vec2 pieceEnd(const LoopPiece& p) { return at(*p.curve, p.reversed ? p.range.lo : p.range.hi).p; }
/** The piece's direction of travel at t. */
Vec2 travel(const LoopPiece& p, double t) {
  Vec2 d = at(*p.curve, t).d1;
  return p.reversed ? -d : d;
}

/** The copy of a pole line at c nearest x: c itself where the direction isn't periodic. */
double poleCopy(double x, double c, double period) {
  return period > 0 ? c + period * std::round((x - c) / period) : c;
}

/**
 * Whether q is within tol of a pole line, in a periodic direction of any copy of it: which (isU: u = c), and c the
 * copy nearest q (the same for two points only on the same copy).
 */
bool onPole(Vec2 q, const Periods& per, double tol, bool& isU, double& c) {
  for (double u : per.poleU)
    if (double k = poleCopy(q.x, u, per.u); std::fabs(q.x - k) <= tol) { isU = true; c = k; return true; }
  for (double v : per.poleV)
    if (double k = poleCopy(q.y, v, per.v); std::fabs(q.y - k) <= tol) { isU = false; c = k; return true; }
  return false;
}

/** How many periods (k) b is from a in each direction, if it's a whole number of them within tol. */
bool periodsApart(Vec2 a, Vec2 b, const Periods& per, double tol) {
  auto whole = [&](double d, double period) {
    if (std::fabs(d) <= tol) return true;
    if (period <= 0) return false;
    double k = std::round(d / period);
    return k != 0 && std::fabs(d - k * period) <= tol;
  };
  return whole(b.x - a.x, per.u) && whole(b.y - a.y, per.v) && len(b - a) > tol;
}

/** A loop's boundary pieces with closures: pole-line jumps get a Segment (owned by `segments`). */
struct Bbox {
  double x0 = kInf, y0 = kInf, x1 = -kInf, y1 = -kInf;
  void add(Vec2 q) { x0 = std::min(x0, q.x), y0 = std::min(y0, q.y), x1 = std::max(x1, q.x), y1 = std::max(y1, q.y); }
};
Bbox pieceBox(const LoopPiece& p) {
  Bbox b;
  boundaryPolylines++;
  Poly poly = polyline(*p.curve, p.range, kInf);
  for (const Vec2& q : poly.p) b.add(q);
  double grow = 0;
  for (double d : poly.dev) grow = std::max(grow, d);
  b.x0 -= grow, b.y0 -= grow, b.x1 += grow, b.y1 += grow;
  return b;
}

/** Pieces' polylines for the on test, by curve, range and onPolylineDelta: made once for many points. */
using FineCache = std::map<std::tuple<const Curve*, double, double, double>, Poly>;

struct Boundary {
  std::vector<LoopPiece> pieces;
  FineCache* fine = nullptr;  // where set (classify2 of many points), the polylines onBoundary needs, kept
  std::vector<Bbox> boxes;              // each piece's (pieceBox), made once: every point's rays and on test read it
  std::vector<int> loopOf, next, prev;  // within the piece's loop, in its order of travel
  std::vector<std::unique_ptr<Segment>> segments;
  bool gaps = false;  // pieces that don't meet and aren't a pole jump or a period apart
};

/** The loop's pieces into out, with the segments its joints need; `boxes` its pieces' pieceBox where made already. */
void addLoop(Boundary& out, const Loop2& loop, int index, const Periods& per, double tol,
  const std::vector<Bbox>* boxes = nullptr) {
  const size_t n = loop.pieces.size();
  const int first = static_cast<int>(out.pieces.size());
  // A loop closed along a pole line bounds a region the pole line is on, so it doesn't wind around the period along
  // it. Its pieces and its closures along poles (joints a period apart drawn as none) can sum to whole periods along
  // a pole line where a piece lies a period on (a face's p-curves as given): then the first closure along such a line
  // runs to the copy of the next piece's start that cancels them, or the loop would wind and the face be taken for a
  // band. A whole sphere's loop (down one seam, across a pole, up the other, back across the other) sums to 0 as is.
  auto poleJoint = [&](size_t i) {
    Vec2 e = pieceEnd(loop.pieces[i]), s = pieceStart(loop.pieces[(i + 1) % n]);
    bool eu, su;
    double ec, sc;
    return len(s - e) > tol && onPole(e, per, tol, eu, ec) && onPole(s, per, tol, su, sc) && eu == su && ec == sc;
  };
  Vec2 net{0, 0};
  for (size_t i = 0; i < n; i++) {
    net = net + (pieceEnd(loop.pieces[i]) - pieceStart(loop.pieces[i]));
    if (poleJoint(i)) net = net + (pieceStart(loop.pieces[(i + 1) % n]) - pieceEnd(loop.pieces[i]));
  }
  // Periods to take off the first closure along a pole line in u (index 0) and in v (1).
  double unwind[2] = {per.u > 0 ? per.u * std::round(net.x / per.u) : 0,
    per.v > 0 ? per.v * std::round(net.y / per.v) : 0};
  for (size_t i = 0; i < n; i++) {
    out.pieces.push_back(loop.pieces[i]);
    out.boxes.push_back(boxes ? (*boxes)[i] : pieceBox(loop.pieces[i]));
    out.loopOf.push_back(index);
    Vec2 e = pieceEnd(loop.pieces[i]), s = pieceStart(loop.pieces[(i + 1) % n]);
    if (len(s - e) <= tol) continue;
    bool eu, su;
    double ec, sc;
    bool pole = onPole(e, per, tol, eu, ec) && onPole(s, per, tol, su, sc) && eu == su && ec == sc;
    if (pole) {
      // (Along the pole line: v on a pole u = c (onPole's eu), u on a pole v = c.)
      Vec2 to = s;
      double& off = unwind[eu ? 1 : 0];
      (eu ? to.y : to.x) -= off;
      off = 0;
      out.segments.push_back(std::make_unique<Segment>(e, to));
      out.pieces.push_back({out.segments.back().get(), {0, 1}, false});
      out.boxes.push_back(pieceBox(out.pieces.back()));
      out.loopOf.push_back(index);
    } else if (!periodsApart(e, s, per, tol)) {
      out.gaps = true;
      out.segments.push_back(std::make_unique<Segment>(e, s));
      out.pieces.push_back({out.segments.back().get(), {0, 1}, false});
      out.boxes.push_back(pieceBox(out.pieces.back()));
      out.loopOf.push_back(index);
    }
  }
  const int last = static_cast<int>(out.pieces.size());
  for (int i = first; i < last; i++) {
    out.next.push_back(i + 1 < last ? i + 1 : first);
    out.prev.push_back(i > first ? i - 1 : last - 1);
  }
}

/** A Curve shifted by (du, dv): the copies periodic directions need. */
class Shifted final : public Curve {
public:
  Shifted(const Curve& c, Vec2 d) : c_(c), d_(d) {}
  int dim() const override { return 2; }
  CurveDomain domain() const override { return c_.domain(); }
  Status eval(double t, int order, CurvePoint& out) const override {
    Status s = c_.eval(t, order, out);
    out.p.x += d_.x, out.p.y += d_.y;
    return s;
  }
  void breaks(Range r, std::vector<double>& out) const override { c_.breaks(r, out); }
  Status bound(Range r, Box3& out) const override {
    Status s = c_.bound(r, out);
    out.x = out.x + Interval::point(d_.x), out.y = out.y + Interval::point(d_.y);
    return s;
  }
  Status derivBound(Range r, int order, double& out) const override { return c_.derivBound(r, order, out); }
  void singular(Range r, std::vector<double>& out) const override { c_.singular(r, out); }

private:
  const Curve& c_;
  Vec2 d_;
};

/** Each piece's copies (shifts) whose box meets the box [x0, x1] x [y0, y1], in periodic directions. */
std::vector<Vec2> shifts(const Bbox& piece, const Bbox& near, const Periods& per) {
  auto ks = [](double lo, double hi, double nlo, double nhi, double period) {
    std::vector<double> out;
    if (period <= 0) return std::vector<double>{0};
    int k0 = static_cast<int>(std::floor((nlo - hi) / period)), k1 = static_cast<int>(std::ceil((nhi - lo) / period));
    for (int k = k0; k <= k1; k++) out.push_back(k * period);
    return out;
  };
  std::vector<Vec2> out;
  for (double dx : ks(piece.x0, piece.x1, near.x0, near.x1, per.u))
    for (double dy : ks(piece.y0, piece.y1, near.y0, near.y1, per.v)) out.push_back({dx, dy});
  return out;
}

/** p within tol of the boundary (any copy). */
bool onBoundary(const Boundary& bd, Vec2 p, const Periods& per, double tol) {
  Bbox near;
  near.add({p.x - tol, p.y - tol});
  near.add({p.x + tol, p.y + tol});
  for (size_t k = 0; k < bd.pieces.size(); k++) {
    const LoopPiece& piece = bd.pieces[k];
    const Bbox& b = bd.boxes[k];
    for (Vec2 d : shifts(b, near, per)) {
      if (b.x0 + d.x - tol > p.x || b.x1 + d.x + tol < p.x || b.y0 + d.y - tol > p.y || b.y1 + d.y + tol < p.y)
        continue;
      Vec2 q = p - d;
      // The nearest point by the polyline's nearest segment (its nearest point there), then Newton within that
      // segment's parameters: from a vertex at a corner (a C0 knot ending a straight side) Newton takes the other
      // side's derivative and stalls.
      Poly local;
      const Poly* found = nullptr;
      // (Not the boundary's own segments: they go with it, and another's may reuse the address.)
      // (Keyed by the delta, not tol: each point of a batch can have its own tolerance.)
      const double delta = onPolylineDelta(tol);
      if (bd.fine && !dynamic_cast<const Segment*>(piece.curve)) {
        auto key = std::make_tuple(piece.curve, piece.range.lo, piece.range.hi, delta);
        auto it = bd.fine->find(key);
        if (it == bd.fine->end()) {
          boundaryPolylines++;
          it = bd.fine->emplace(key, polyline(*piece.curve, piece.range, delta)).first;
        }
        found = &it->second;
      } else {
        boundaryPolylines++;
        local = polyline(*piece.curve, piece.range, delta);
        found = &local;
      }
      const Poly& poly = *found;
      size_t best = 0;
      double bestF = 0, bestD = kInf;
      for (size_t i = 0; i + 1 < poly.p.size(); i++) {
        const Vec2 e = poly.p[i + 1] - poly.p[i];
        const double l2 = dot(e, e), f = l2 > 0 ? std::clamp(dot(q - poly.p[i], e) / l2, 0.0, 1.0) : 0;
        const double dist = len(poly.p[i] + f * e - q);
        if (dist < bestD) best = i, bestF = f, bestD = dist;
      }
      if (poly.p.size() < 2) continue;
      const Range seg{poly.t[best], poly.t[best + 1]};
      double t = project(*piece.curve, seg, q, seg.lo + bestF * (seg.hi - seg.lo));
      if (len(at(*piece.curve, t).p - q) <= tol) return true;
    }
  }
  return false;
}

/**
 * The signed area the boundary's loops enclose together, or loop `loop`'s alone (signedArea2's rule over its pieces,
 * joints' segments among them), its error the quadratures' plus the chords' rounding.
 */
Estimate boundaryArea(const Boundary& bd, int loop) {
  Estimate total{0, 0, Status::ok};
  // The pieces' extent (their boxes), for the rounding and the quadrature's absolute tolerance: only the sign is used.
  double scale = 0, size = 0;
  for (size_t k = 0; k < bd.pieces.size(); k++) {
    if (loop >= 0 && bd.loopOf[k] != loop) continue;
    const Bbox& b = bd.boxes[k];
    scale = std::max({scale, std::fabs(b.x0), std::fabs(b.x1), std::fabs(b.y0), std::fabs(b.y1)});
    size = std::max({size, b.x1 - b.x0, b.y1 - b.y0});
  }
  for (size_t k = 0; k < bd.pieces.size(); k++) {
    if (loop >= 0 && bd.loopOf[k] != loop) continue;
    const LoopPiece& piece = bd.pieces[k];
    const Vec2 s = pieceStart(piece), e = pieceEnd(piece), next = pieceStart(bd.pieces[bd.next[k]]);
    total.value += 0.5 * cross(e, next);
    if (straight(*piece.curve, piece.range)) {
      total.value += 0.5 * cross(s, e);
      continue;
    }
    // Span by span between the curve's breaks (a B-spline's knots: smooth within each).
    std::vector<double> br;
    piece.curve->breaks(piece.range, br);
    if (br.empty() || br.front() != piece.range.lo) br.insert(br.begin(), piece.range.lo);
    if (br.back() != piece.range.hi) br.push_back(piece.range.hi);
    for (size_t i = 0; i + 1 < br.size(); i++) {
      if (!(br[i + 1] > br[i])) continue;
      Estimate q = quadrature::integrate([&](double t) {
        P2 e2 = at(*piece.curve, t);
        return 0.5 * cross(e2.p, e2.d1);
      }, br[i], br[i + 1], 1e-12 * scale * size, 1e-10);
      total.value += piece.reversed ? -q.value : q.value;
      total.error += q.error;
      if (q.status != Status::ok) total.status = q.status;
    }
  }
  // (Each term's rounding, about scale^2 eps, over two per piece.)
  total.error += 4 * static_cast<double>(bd.pieces.size()) * scale * scale * 2.3e-16;
  return total;
}

enum class RayResult { in, out, retry, none };

/**
 * The ray from p along dir (length L): in or out by the nearest boundary it meets, or retry if that's degenerate. Two
 * pieces met at one distance there, running opposite ways along each other with opposite verdicts, bound a
 * region of no width (a sliver face's loop, there and back, or a slit): they decide nothing and the ray goes on past
 * them; taking either, the first found, made a sliver's every far point in or out by the pieces' order.
 */
RayResult cast(const Boundary& bd, Vec2 p, Vec2 dir, double L, const Periods& per, double tol) {
  Segment ray(p, p + L * dir);
  Bbox near;
  near.add(p);
  near.add(p + L * dir);
  // Each meeting: its distance along the ray, its verdict and the piece's direction of travel there (0 for none).
  struct Met { double s; RayResult r; Vec2 travel; };
  std::vector<Met> mets;
  // The ray's parameters (0 to 1) inside the box [x0, x1] x [y0, y1]: none where it misses (slabs).
  auto meets = [&](double x0, double x1, double y0, double y1) {
    double lo = 0, hi = 1;
    for (int axis = 0; axis < 2; axis++) {
      const double o = axis ? p.y : p.x, v = (axis ? dir.y : dir.x) * L, a = axis ? y0 : x0, b = axis ? y1 : x1;
      if (v == 0) {
        if (o < a || o > b) return false;
        continue;
      }
      double t0 = (a - o) / v, t1 = (b - o) / v;
      if (t0 > t1) std::swap(t0, t1);
      lo = std::max(lo, t0), hi = std::min(hi, t1);
      if (lo > hi) return false;
    }
    return true;
  };
  for (size_t k = 0; k < bd.pieces.size(); k++) {
    const LoopPiece& piece = bd.pieces[k];
    const Bbox& b = bd.boxes[k];
    for (Vec2 d : shifts(b, near, per)) {
      // Only a copy whose box (grown by tol) the ray passes through can meet it.
      if (!meets(b.x0 + d.x - tol, b.x1 + d.x + tol, b.y0 + d.y - tol, b.y1 + d.y + tol)) continue;
      Shifted copy(*piece.curve, d);
      Intersections2 x = intersect2(ray, {0, 1}, copy, piece.range, tol);
      for (const Overlap& o : x.overlaps) mets.push_back({o.a.lo * L, RayResult::retry, {0, 0}});
      for (const Crossing& c : x.crossings) {
        const double s = c.ta * L;
        RayResult result;
        if (c.tangent) {
          mets.push_back({s, RayResult::retry, {0, 0}});
          continue;
        }
        // At a piece's end the loop goes on in its neighbour (the same piece, a period on, for a band): p must be on
        // the same side of both, else the ray passes through a corner and decides nothing.
        // Where the ray meets the piece, on the piece as given (its box the unshifted one).
        const Vec2 meet = c.p - d;
        auto small = [&](int j) {
          const Bbox& b = bd.boxes[j];
          return b.x0 >= meet.x - tol && b.x1 <= meet.x + tol && b.y0 >= meet.y - tol && b.y1 <= meet.y + tol;
        };
        double speed = len(at(*piece.curve, c.tb).d1);
        bool atLo = std::fabs(c.tb - piece.range.lo) * speed <= tol;
        bool atHi = std::fabs(c.tb - piece.range.hi) * speed <= tol;
        // (Near both ends, a piece no longer than tol: its nearer end.)
        if (atLo && atHi) {
          atLo = c.tb - piece.range.lo <= piece.range.hi - c.tb;
          atHi = !atLo;
        }
        if (atLo || atHi) {
          // The pieces arriving at the joint and leaving it, past any lying all within tol of where the ray meets
          // it (at the joint: a spike's tip of short pieces, met within tol off its end, is the arc in and the line
          // out, not the short pieces between); every piece that near, nothing to tell. (Near the meeting, not short:
          // at a tolerance larger than a loop's pieces, a chain of them runs on past it.)
          const bool travelStart = atLo != piece.reversed;
          const int n = static_cast<int>(bd.pieces.size());
          int in = travelStart ? bd.prev[k] : static_cast<int>(k), out = travelStart ? static_cast<int>(k) : bd.next[k];
          int steps = 0;
          while (small(in) && steps++ < n) in = bd.prev[in];
          while (small(out) && steps++ < 2 * n) out = bd.next[out];
          if (small(in) || small(out)) {
            // Every piece of the loop near the meeting, the loop all within a box 2 tol across: p, farther than tol
            // from it (else on), is outside what it encloses, out past an outer loop (its area positive), in past a
            // hole (negative); unsure, nothing to tell.
            const Estimate area = boundaryArea(bd, bd.loopOf[k]);
            const bool sure = area.status == Status::ok && std::fabs(area.value) > area.error;
            mets.push_back({s, !sure ? RayResult::retry : area.value > 0 ? RayResult::out : RayResult::in, {0, 0}});
            continue;
          }
          const LoopPiece& a = bd.pieces[in];
          const LoopPiece& b = bd.pieces[out];
          // (Where travel along each ends and starts: the joint.)
          const double ta = in == static_cast<int>(k) ? c.tb : a.reversed ? a.range.lo : a.range.hi;
          const double tb = out == static_cast<int>(k) ? c.tb : b.reversed ? b.range.hi : b.range.lo;
          double here = cross(travel(a, ta), p - c.p), there = cross(travel(b, tb), p - c.p);
          if ((here > 0) != (there > 0) || here == 0 || there == 0) {
            mets.push_back({s, RayResult::retry, {0, 0}});
            continue;
          }
          mets.push_back({s, here > 0 ? RayResult::in : RayResult::out, {0, 0}});
          continue;
        }
        // p on the piece's left (its direction of travel): in.
        double side;
        if (straight(*piece.curve, piece.range)) {
          Vec2 s0 = at(copy, piece.reversed ? piece.range.hi : piece.range.lo).p;
          Vec2 s1 = at(copy, piece.reversed ? piece.range.lo : piece.range.hi).p;
          side = orient2d(s0, s1, p);
        } else {
          side = cross(travel(piece, c.tb), p - c.p);
        }
        result = side > 0 ? RayResult::in : side < 0 ? RayResult::out : RayResult::retry;
        mets.push_back({s, result, travel(piece, c.tb)});
      }
    }
  }
  // The nearest decides (the first found among equals), unless the meetings at its distance (within 1e-3 x tol: a tie,
  // not a band narrower than tol, whose sides the nearest tells apart) have opposite verdicts: passed where their
  // pieces run along each other, else (pieces crossing there) degenerate.
  std::stable_sort(mets.begin(), mets.end(), [](const Met& a, const Met& b) { return a.s < b.s; });
  for (size_t i = 0; i < mets.size();) {
    size_t j = i;
    bool in = false, out = false, along = true;
    for (; j < mets.size() && mets[j].s <= mets[i].s + 1e-3 * tol; j++) {
      in |= mets[j].r == RayResult::in, out |= mets[j].r == RayResult::out;
      const Vec2 t = mets[j].travel, t0 = mets[i].travel;
      const double l = len(t), l0 = len(t0);
      if (!(l > 0 && l0 > 0) || std::fabs(cross(t, t0)) > 1e-6 * l * l0) along = false;
    }
    if (!(in && out)) return mets[i].r;
    // Pieces crossing where the ray meets them: it decides nothing (a ray through a self-crossing loop's crossing).
    if (!along) return RayResult::retry;
    i = j;
  }
  return RayResult::none;
}

Side classifyBoundary(const Boundary& bd, Vec2 p, const Periods& per, double tol, Status& status) {
  if (onBoundary(bd, p, per, tol)) return Side::on;
  if (bd.pieces.empty()) return Side::in;
  Bbox all;
  for (const Bbox& b : bd.boxes) {
    all.add({b.x0, b.y0});
    all.add({b.x1, b.y1});
  }
  double reach = 2 * (std::max(all.x1 - all.x0, all.y1 - all.y0) + len(p - Vec2{all.x0, all.y0})) + 1;
  // Directions: up and down in v unless it's periodic (then one period), then u, then slanted ones.
  const double pi = 3.14159265358979323846;
  bool hit = false, missed = false;
  for (int k = 0; k < 24; k++) {
    double angle = pi / 2 + k * 0.7389;  // a fixed irrational-ish turn per try
    Vec2 dir{std::cos(angle), std::sin(angle)};
    if (k == 0) dir = {0, 1};
    if (k == 1) dir = {0, -1};
    if (k == 2) dir = {1, 0};
    if (k == 3) dir = {-1, 0};
    double L = reach;
    if (per.u > 0 && per.v > 0) L = std::max(per.u, per.v) / std::max(std::fabs(dir.x), std::fabs(dir.y));
    else if (per.v > 0 && std::fabs(dir.y) > 0.5) L = per.v / std::fabs(dir.y);
    else if (per.u > 0 && std::fabs(dir.x) > 0.5) L = per.u / std::fabs(dir.x);
    else if (per.v > 0 || per.u > 0) {
      // Along the non-periodic direction (or close to it): to beyond the boundary.
      L = reach;
    }
    // Not past a pole line (just to it, its closures there met): beyond one the surface is another sheet (a cone's
    // other nappe, a spindle torus's other band, its poles splitting a periodic v), which the boundary there
    // doesn't bound.
    auto clip = [&](const std::vector<double>& poles, double o, double d, double period) {
      if (d == 0) return;
      for (double c : poles) {
        double t = (c - o) / d;
        // (In a periodic direction the nearest copy ahead: t modulo one period along the ray.)
        if (period > 0) {
          const double w = period / std::fabs(d);
          t = std::fmod(std::fmod(t, w) + w, w);
        }
        if (t > tol) L = std::min(L, t + tol);
      }
    };
    clip(per.poleV, p.y, dir.y, per.v);
    clip(per.poleU, p.x, dir.x, per.u);
    RayResult r = cast(bd, p, dir, L, per, tol);
    // A ray meeting nothing says nothing: one period along a band's loops runs parallel to them, and a polar cap's
    // region is unbounded in (u, v) toward its pole. Another direction meets the boundary.
    if (r == RayResult::none) {
      missed = true;
      continue;
    }
    hit = true;
    if (r == RayResult::retry) continue;
    return r == RayResult::in ? Side::in : Side::out;
  }
  // Not periodic, a ray meeting nothing puts p in the region unbounded in (u, v) (a region reaching a pole line is
  // closed along it, so a ray from inside meets that), whether no ray met anything or every ray meeting the boundary
  // decided nothing (a far point whose ray passes a small face within tol): out where the loops bound a region (their
  // signed area positive, the outer counterclockwise), in where they bound its complement (negative: holes alone),
  // unsettled where the sign is within its error. Periodic, no ray meeting anything is out (a ray along a period
  // can miss a band's loops, one to a pole line a polar cap's), and one meeting nothing says nothing more.
  if (!hit && !(per.u == 0 && per.v == 0)) return Side::out;
  if (missed && per.u == 0 && per.v == 0) {
    const Estimate a = boundaryArea(bd, -1);
    if (a.status == Status::ok && std::fabs(a.value) > a.error) return a.value > 0 ? Side::out : Side::in;
  }
  status = Status::noConvergence;
  return Side::out;
}

/**
 * Whether two passages through one point touch rather than cross: b's directions back (bi) and on (bo) on one side of
 * a's (the turn from ao counterclockwise to ai).
 */
bool touching(Vec2 ai, Vec2 ao, Vec2 bi, Vec2 bo) {
  auto angle = [](Vec2 v) { return std::atan2(v.y, v.x); };
  auto between = [&](double x, double lo, double hi) {
    const double tau = 6.283185307179586;
    double d = std::fmod(x - lo + 2 * tau, tau), w = std::fmod(hi - lo + 2 * tau, tau);
    return d > 0 && d < w;
  };
  const double a0 = angle(ao), a1 = angle(ai);
  return between(angle(bi), a0, a1) == between(angle(bo), a0, a1);
}

/** The angle between directions a and b (0 to pi), 0 where either has no length. */
double turnBetween(Vec2 a, Vec2 b) {
  return len(a) > 0 && len(b) > 0 ? std::fabs(std::atan2(cross(a, b), dot(a, b))) : 0;
}

/**
 * How far c's direction turns over [a, b], a smooth span or part of one: a bound by derivBound where the speed stays
 * away from 0 (|C''| over the least speed, times the step), else the turns along 8 chords from its start's tangent.
 */
double turnOver(const Curve& c, double a, double b) {
  double d2;
  const double w = b - a;
  if (c.derivBound({a, b}, 2, d2) == Status::ok) {
    const double least = len(at(c, 0.5 * (a + b)).d1) - d2 * w / 2;
    if (least > 0) return d2 * w / least;
  }
  // From the start's tangent along the chords, each turn from the last direction with a length (a cusp's tangent has
  // none, its chords either side do); the turn into the end's tangent is the next step's corner.
  double turn = 0;
  Vec2 prev = at(c, toward(a, b)).d1, prevP = at(c, a).p;
  auto onto = [&](Vec2 d) {
    if (!(len(d) > 0)) return;
    turn += turnBetween(prev, d);
    prev = d;
  };
  for (int k = 1; k <= 8; k++) {
    const Vec2 p = at(c, a + w * k / 8).p;
    onto(p - prevP);
    prevP = p;
  }
  return turn;
}

/**
 * c over r cut where its direction has turned by up to a quarter turn since the last cut, so that two neighbouring
 * pieces together turn by less than a half turn and can't meet but at their shared end (an arc meeting itself turns by
 * at least a half turn between): the cuts, r's ends included, and per piece the turn at its end (a corner's), which
 * may fold the next piece back onto it.
 */
void quarterTurns(const Curve& c, Range r, std::vector<double>& cuts, std::vector<double>& corners) {
  constexpr double kQuarter = 1.5707963267948966;
  std::vector<double> br, sg;
  c.breaks(r, br);
  c.singular(r, sg);
  br.insert(br.end(), sg.begin(), sg.end());
  br.push_back(r.lo);
  br.push_back(r.hi);
  std::sort(br.begin(), br.end());
  br.erase(std::unique(br.begin(), br.end()), br.end());
  br.erase(std::remove_if(br.begin(), br.end(), [&](double t) { return t < r.lo || t > r.hi; }), br.end());
  cuts = {r.lo};
  corners.clear();
  double turned = 0;
  auto cut = [&](double t, double corner) {
    if (t > cuts.back()) {
      cuts.push_back(t);
      corners.push_back(corner);
    }
    turned = 0;
  };
  for (size_t s = 0; s + 1 < br.size(); s++) {
    const double lo = br[s], hi = br[s + 1];
    if (!(hi > lo)) continue;
    if (s > 0) {
      // The corner at a break: one-sided directions either side of it.
      const double corner = turnBetween(at(c, toward(lo, br[s - 1])).d1, at(c, toward(lo, hi)).d1);
      if (turned + corner >= kQuarter) cut(lo, corner);
      else turned += corner;
    }
    // Leaves of a bisection each turning by under an eighth turn (a cusp's interval, at the depth limit, cut alone).
    std::vector<std::pair<double, int>> stack{{hi, 0}};
    double t0 = lo;
    while (!stack.empty()) {
      auto [t1, depth] = stack.back();
      const double turn = turnOver(c, t0, t1);
      if (turn < kQuarter / 2 || depth >= 30) {
        stack.pop_back();
        // Where two leaves meet, a cusp neither leaf holds (its speed 0 there): the one-sided directions either side,
        // as at a break.
        const double corner = t0 > lo ? turnBetween(at(c, toward(t0, lo)).d1, at(c, toward(t0, t1)).d1) : 0;
        if (turn >= kQuarter / 2) {
          cut(t0, corner);
          cut(t1, 0);
        } else {
          if (turned + corner + turn >= kQuarter) cut(t0, corner);
          else turned += corner;
          turned += turn;
        }
        t0 = t1;
      } else {
        stack.back().second = depth + 1;
        stack.push_back({0.5 * (t0 + t1), depth + 1});
      }
    }
  }
  if (cuts.back() < r.hi) cut(r.hi, 0);
  corners.pop_back();
}

/**
 * The pairs i < j of boxes that meet within grow (in x and y), sorted as a double loop over i then j visits them: a
 * sweep along x over the boxes sorted by their low x, so the cost follows the pairs that meet, not all pairs. A box
 * that isn't finite (a curve's bound that failed) meets every other.
 */
std::vector<std::pair<int, int>> meetingPairs(std::vector<Box3> boxes, double grow) {
  const int n = static_cast<int>(boxes.size());
  for (Box3& b : boxes)
    if (!(std::isfinite(b.x.lo) && std::isfinite(b.x.hi) && std::isfinite(b.y.lo) && std::isfinite(b.y.hi)))
      b = {{-kInf, kInf}, {-kInf, kInf}, {0, 0}};
  std::vector<int> order(n);
  for (int i = 0; i < n; i++) order[i] = i;
  std::sort(order.begin(), order.end(), [&](int a, int b) { return boxes[a].x.lo < boxes[b].x.lo; });
  std::vector<std::pair<int, int>> out;
  std::vector<int> active;
  for (int i : order) {
    const Box3& B = boxes[i];
    // Those whose x range ends before this one's starts meet none from here on.
    active.erase(std::remove_if(active.begin(), active.end(), [&](int a) { return boxes[a].x.hi + grow < B.x.lo; }),
      active.end());
    for (int a : active) {
      const Box3& A = boxes[a];
      if (A.y.lo - grow > B.y.hi || B.y.lo - grow > A.y.hi) continue;
      out.push_back({std::min(a, i), std::max(a, i)});
    }
    active.push_back(i);
  }
  std::sort(out.begin(), out.end());
  return out;
}

/** How far c over [a, b] strays from p, by 64 steps (an estimate). */
double strays(const Curve& c, double a, double b, Vec2 p) {
  double far = 0;
  for (int k = 0; k <= 64; k++) far = std::max(far, len(at(c, a + (b - a) * k / 64).p - p));
  return far;
}

/**
 * Where c over r meets itself, within tol: pieces of under a quarter turn intersected pairwise, neighbours only across
 * a corner (where they may fold back), their shared end not a contact. A contact is one only where the arc between its
 * two passages strays more than 2 tol from it (an overlap: the run from its start round to its end), and, where the
 * piece is its loop's only one (`whole`, its ends one point), so does the arc the other way, through its ends: else
 * the curve never left the point but by its own blur (a turn back within the tolerance, a closure's ends passing each
 * other within it).
 */
Intersections2 selfIntersectCurve(const Curve& c, Range r, double tol, bool whole) {
  Intersections2 out;
  out.status = Status::ok;
  std::vector<double> cuts, corners;
  quarterTurns(c, r, cuts, corners);
  const int m = static_cast<int>(cuts.size()) - 1;
  std::vector<Box3> boxes(m);
  for (int k = 0; k < m; k++)
    if (c.bound({cuts[k], cuts[k + 1]}, boxes[k]) != Status::ok) boxes[k] = {{-kInf, kInf}, {-kInf, kInf}, {0, 0}};
  auto apart = [&](const Crossing& k) {
    const double lo = std::min(k.ta, k.tb), hi = std::max(k.ta, k.tb);
    return strays(c, lo, hi, k.p) > 2 * tol
      && (!whole || std::max(strays(c, hi, r.hi, k.p), strays(c, r.lo, lo, k.p)) > 2 * tol);
  };
  for (auto [i, j] : meetingPairs(boxes, tol)) {
    const bool next = j == i + 1;
    if (next && !(corners[i] > 0)) continue;
    Intersections2 x = intersect2(c, {cuts[i], cuts[i + 1]}, c, {cuts[j], cuts[j + 1]}, tol);
    if (x.status != Status::ok) out.status = x.status;
    for (Crossing k : x.crossings) {
      if (!apart(k)) continue;
      // At a cut inside r (a corner, or a turn between pieces) the contact is found once per piece beside it, each
      // at a range's end, which intersect2 can't call crossing: judged by the passages' directions (selfIntersect2
      // keeps one of the copies).
      bool atCut = false;
      for (int q = 1; q < m; q++) atCut = atCut || k.ta == cuts[q] || k.tb == cuts[q];
      if (atCut) {
        auto passage = [&](double t, Vec2& in, Vec2& on) {
          in = -at(c, toward(t, r.lo)).d1;
          on = at(c, toward(t, r.hi)).d1;
        };
        Vec2 ai, ao, bi, bo;
        passage(k.ta, ai, ao);
        passage(k.tb, bi, bo);
        k.tangent = touching(ai, ao, bi, bo);
      }
      out.crossings.push_back(k);
    }
    for (const Overlap& o : x.overlaps)
      if (!next || o.a.hi > o.a.lo) out.overlaps.push_back(o);
  }
  // One stretch along itself is found once per pair of cuts it spans: one overlap, as intersect2 gives one, and the
  // crossings where the cuts beside it touch its ends are its ends. (An overlap's ends are where the gap reaches tol,
  // so the same end found from two pairs can be up to about 2 tol apart, or the two overlaps overlap a little.)
  auto meet = [&](double hi, double lo) { return lo <= hi || len(at(c, hi).p - at(c, lo).p) <= 2 * tol; };
  std::sort(out.overlaps.begin(), out.overlaps.end(),
    [](const Overlap& x, const Overlap& y) { return x.a.lo < y.a.lo; });
  std::vector<Overlap> merged;
  for (const Overlap& o : out.overlaps) {
    if (!merged.empty()) {
      Overlap& p = merged.back();
      if (p.sameDirection == o.sameDirection && meet(p.a.hi, o.a.lo)
        && (o.sameDirection ? meet(p.b.hi, o.b.lo) : meet(o.b.hi, p.b.lo))) {
        p.a.hi = std::max(p.a.hi, o.a.hi);
        p.b = {std::min(p.b.lo, o.b.lo), std::max(p.b.hi, o.b.hi)};
        continue;
      }
    }
    merged.push_back(o);
  }
  // An overlap is one only where the run from its start round to its end strays more than 2 tol from where it began
  // (as a contact's arc must): a fold back within that is the curve's blur.
  out.overlaps.clear();
  for (const Overlap& o : merged) {
    const double lo = std::min(o.a.lo, o.b.lo), hi = std::max(o.a.hi, o.b.hi);
    if (strays(c, lo, hi, at(c, lo).p) > 2 * tol) out.overlaps.push_back(o);
  }
  auto within = [&](double t, Range q) { return meet(t, q.lo) && meet(q.hi, t); };
  out.crossings.erase(std::remove_if(out.crossings.begin(), out.crossings.end(), [&](const Crossing& k) {
    for (const Overlap& o : out.overlaps)
      if ((within(k.ta, o.a) && within(k.tb, o.b)) || (within(k.tb, o.a) && within(k.ta, o.b))) return true;
    return false;
  }), out.crossings.end());
  return out;
}

} // namespace

Intersections2 selfIntersect2(const Loop2& loop, double tol) {
  Intersections2 out;
  out.status = Status::ok;
  const int n = static_cast<int>(loop.pieces.size());
  // A piece's parameter as the loop's: index + fraction along its direction of travel.
  auto loopT = [&](int i, double t) {
    const LoopPiece& p = loop.pieces[i];
    double w = p.range.hi - p.range.lo, f = w > 0 ? (t - p.range.lo) / w : 0;
    if (p.reversed) f = 1 - f;
    double s = i + f;
    return s >= n ? s - n : s;
  };
  auto near = [&](double x, double y) {
    double d = std::fabs(x - y);
    return std::min(d, n - d) <= 1e-9;
  };
  auto add = [&](Crossing c) {
    for (const Crossing& d : out.crossings)
      if ((near(d.ta, c.ta) && near(d.tb, c.tb)) || (near(d.ta, c.tb) && near(d.tb, c.ta))) return;
    if (c.ta > c.tb) std::swap(c.ta, c.tb);
    out.crossings.push_back(c);
  };
  // Snap a loop parameter within tol (in distance) of a piece end to the end's index (the next piece's start).
  auto snap = [&](int i, double t) {
    const LoopPiece& p = loop.pieces[i];
    double speed = len(at(*p.curve, t).d1);
    double s = loopT(i, t);
    double r = std::round(s);
    if (std::fabs(s - r) * (p.range.hi - p.range.lo) * speed <= tol) s = r >= n ? r - n : r;
    return s;
  };
  // Each piece against itself, and the pairs whose boxes meet within tol (a curve is within its bound, so others
  // can't meet), in the order of a double loop over i <= j. (A piece that can't be bounded, or whose range is
  // malformed, meets every other, so intersect2 judges it.)
  std::vector<Box3> boxes(n);
  for (int i = 0; i < n; i++) {
    const LoopPiece& p = loop.pieces[i];
    if (!(p.range.lo <= p.range.hi) || p.curve->bound(p.range, boxes[i]) != Status::ok)
      boxes[i] = {{-kInf, kInf}, {-kInf, kInf}, {0, 0}};
  }
  std::vector<std::pair<int, int>> pairs = meetingPairs(boxes, tol);
  for (int i = 0; i < n; i++) pairs.push_back({i, i});
  std::sort(pairs.begin(), pairs.end());
  for (auto [i, j] : pairs) {
    const LoopPiece &A = loop.pieces[i], &B = loop.pieces[j];
    bool neighbours = j == i + 1 || (i == 0 && j == n - 1);
    Intersections2 x = i == j ? selfIntersectCurve(*A.curve, A.range, tol, n == 1)
                              : intersect2(*A.curve, A.range, *B.curve, B.range, tol);
    if (x.status != Status::ok) out.status = x.status;
    for (const Crossing& c : x.crossings) {
      double sa = snap(i, c.ta), sb = snap(j, c.tb);
      // Neighbours' shared end isn't a self-intersection.
      if (neighbours && near(sa, sb)) continue;
      // At a vertex the loop passes twice: crossing or touching by the passages' directions.
      bool vertexA = sa == std::floor(sa), vertexB = sb == std::floor(sb);
      Crossing r{sa, sb, c.p, c.tangent};
      if (vertexA || vertexB) {
        auto passage = [&](double s, Vec2& in, Vec2& outDir) {
          int k = static_cast<int>(std::floor(s)) % n;
          double f = s - std::floor(s);
          const LoopPiece& here = loop.pieces[k];
          auto tOf = [&](const LoopPiece& p, double frac) {
            double ff = p.reversed ? 1 - frac : frac;
            return p.range.lo + ff * (p.range.hi - p.range.lo);
          };
          if (f == 0) {
            const LoopPiece& prev = loop.pieces[(k + n - 1) % n];
            in = -travel(prev, tOf(prev, 1));
            outDir = travel(here, tOf(here, 0));
          } else {
            in = -travel(here, tOf(here, f));
            outDir = travel(here, tOf(here, f));
          }
        };
        Vec2 ai, ao, bi, bo;
        passage(sa, ai, ao);
        passage(sb, bi, bo);
        r.tangent = touching(ai, ao, bi, bo);
      }
      add(r);
    }
    for (const Overlap& o : x.overlaps) {
      if (neighbours) {
        // Neighbours overlapping beyond their shared end fold back on themselves: still reported.
        double l = o.a.hi - o.a.lo;
        if (!(l > 0)) continue;
      }
      Overlap r{{loopT(i, o.a.lo), loopT(i, o.a.hi)}, {loopT(j, o.b.lo), loopT(j, o.b.hi)}, o.sameDirection};
      if (r.a.lo > r.a.hi) std::swap(r.a.lo, r.a.hi);
      if (r.b.lo > r.b.hi) std::swap(r.b.lo, r.b.hi);
      out.overlaps.push_back(r);
    }
  }
  std::sort(out.crossings.begin(), out.crossings.end(),
    [](const Crossing& x, const Crossing& y) { return x.ta < y.ta; });
  return out;
}

Estimate signedArea2(const Loop2& loop) {
  // Green: A = 1/2 * integral of (x dy - y dx) around the loop; straight pieces (and the closing chords between pieces
  // that don't meet) exactly, 1/2 cross(start, end).
  Estimate total{0, 0, Status::ok};
  const size_t n = loop.pieces.size();
  for (size_t i = 0; i < n; i++) {
    const LoopPiece& piece = loop.pieces[i];
    Vec2 s = pieceStart(piece), e = pieceEnd(piece), next = pieceStart(loop.pieces[(i + 1) % n]);
    total.value += 0.5 * cross(e, next);
    if (straight(*piece.curve, piece.range)) {
      total.value += 0.5 * cross(s, e);
      continue;
    }
    Estimate q = quadrature::integrate(
      [&](double t) {
        P2 e2 = at(*piece.curve, t);
        return 0.5 * cross(e2.p, e2.d1);
      },
      piece.range.lo, piece.range.hi, 0, 1e-13);
    total.value += piece.reversed ? -q.value : q.value;
    total.error += q.error;
    if (q.status != Status::ok) total.status = q.status;
  }
  return total;
}

namespace {

/** classify2 at one point, the loops' pieces' boxes given (boxes[loop][piece]) or made. */
Side classifyOne(const std::vector<Loop2>& loops, const std::vector<std::vector<Bbox>>* boxes, FineCache* fine,
  Vec2 p, Periods periods, double tol, Status& status) {
  status = Status::ok;
  Boundary bd;
  bd.fine = fine;
  for (size_t i = 0; i < loops.size(); i++)
    addLoop(bd, loops[i], static_cast<int>(i), periods, tol, boxes ? &(*boxes)[i] : nullptr);
  if (bd.gaps) status = Status::invalidModel;
  // Beyond a pole line its boundary lies all on one side of: out. (A cone's apex, inside its domain: past it in (u, v)
  // is the other nappe, which a face bounded on one side never reaches, but a ray from there would meet the boundary
  // as from inside a polar cap, its region unbounded toward the pole.) Not across a period.
  Bbox all;
  for (const Bbox& b : bd.boxes) all.add({b.x0, b.y0}), all.add({b.x1, b.y1});
  auto poleOut = [&](Vec2 q) {
    if (bd.boxes.empty()) return false;
    auto beyond = [&](double x, double lo, double hi, double c) {
      return (hi <= c + tol && x > c + tol) || (lo >= c - tol && x < c - tol);
    };
    if (!(periods.u > 0))
      for (double c : periods.poleU)
        if (beyond(q.x, all.x0, all.x1, c)) return true;
    if (!(periods.v > 0))
      for (double c : periods.poleV)
        if (beyond(q.y, all.y0, all.y1, c)) return true;
    // Across a period, two or more pole lines part it into bands, each a sheet of the surface (a spindle
    // torus's v): a point in a band the boundary doesn't enter, where it enters another, is out. (A ray from it,
    // clipped at the pole lines, would meet the boundary's closures along them as from inside the face.) A boundary
    // only along pole lines enters none: left to the rays.
    auto bands = [&](double x, double period, std::vector<double> poles, bool alongU) {
      if (!(period > 0) || poles.size() < 2) return false;
      for (double& c : poles) c = c - period * std::floor(c / period);
      std::sort(poles.begin(), poles.end());
      const double y = x - period * std::floor(x / period);
      // p's band (a, b): the poles either side of it, a period on where it wraps.
      size_t k = 0;
      while (k < poles.size() && poles[k] <= y) k++;
      const double a = k == 0 ? poles.back() - period : poles[k - 1], b = k == poles.size() ? poles[0] + period
        : poles[k];
      if (y <= a + tol || y >= b - tol) return false;
      // Whether [lo, hi] meets (c0 + tol, c1 - tol) in any period's copy.
      auto meets = [&](double lo, double hi, double c0, double c1) {
        if (hi - lo >= period) return true;
        const double s = std::floor((lo - c0) / period) * period;
        for (double sh : {s, s + period}) {
          const double l = lo - sh, h = hi - sh;
          if (h > c0 + tol && l < c1 - tol) return true;
        }
        return false;
      };
      bool inOurs = false, inOther = false;
      for (const Bbox& bx : bd.boxes) {
        const double lo = alongU ? bx.x0 : bx.y0, hi = alongU ? bx.x1 : bx.y1;
        inOurs = inOurs || meets(lo, hi, a, b);
        for (size_t j = 0; j < poles.size(); j++) {
          const double c0 = poles[j], c1 = j + 1 < poles.size() ? poles[j + 1] : poles[0] + period;
          if (c0 != a && c0 != a + period && c0 != a - period) inOther = inOther || meets(lo, hi, c0, c1);
        }
      }
      return !inOurs && inOther;
    };
    if (bands(q.y, periods.v, periods.poleV, false) || bands(q.x, periods.u, periods.poleU, true)) return true;
    return false;
  };
  // On a pole line (any copy of it): on if the face reaches it, the line one point in space: its boundary meets the
  // line (anywhere along it), or a point just off it, on either side, is in, by the rules above too (a cap whose loop
  // stays clear of its pole).
  bool isU;
  double c;
  if (onPole(p, periods, tol, isU, c)) {
    const double period = isU ? periods.u : periods.v;
    for (const LoopPiece& piece : bd.pieces)
      for (Vec2 q : {pieceStart(piece), pieceEnd(piece)})
        if (double x = isU ? q.x : q.y; std::fabs(x - poleCopy(x, c, period)) <= tol) return Side::on;
    Status s2 = Status::ok;
    for (double side : {-1.0, 1.0}) {
      double off = 1e3 * tol + 1e-9 * std::fabs(c);
      Vec2 q = isU ? Vec2{c + side * off, p.y} : Vec2{p.x, c + side * off};
      if (!poleOut(q) && classifyBoundary(bd, q, periods, tol, s2) != Side::out) return Side::on;
    }
    return Side::out;
  }
  if (poleOut(p)) return Side::out;
  Side s = classifyBoundary(bd, p, periods, tol, status);
  return s;
}

} // namespace

Side classify2(const std::vector<Loop2>& loops, Vec2 p, Periods periods, double tol, Status& status) {
  return classifyOne(loops, nullptr, nullptr, p, periods, tol, status);
}

void classify2(const std::vector<Loop2>& loops, const Vec2* p, const double* tol, int n, Periods periods, Side* sides,
  Status* statuses) {
  std::vector<std::vector<Bbox>> boxes(loops.size());
  for (size_t i = 0; i < loops.size(); i++)
    for (const LoopPiece& piece : loops[i].pieces) boxes[i].push_back(pieceBox(piece));
  FineCache fine;
  for (int k = 0; k < n; k++) sides[k] = classifyOne(loops, &boxes, &fine, p[k], periods, tol[k], statuses[k]);
}

std::vector<int> nest2(const std::vector<Loop2>& loops, Periods periods, double tol, Status& status) {
  status = Status::ok;
  const int n = static_cast<int>(loops.size());
  std::vector<int> parent(n, -1);
  std::vector<double> area(n);
  std::vector<bool> winds(n, false);
  for (int i = 0; i < n; i++) {
    // A loop winds around a period when its pieces' net displacement is a nonzero whole number of periods.
    Vec2 net{0, 0};
    for (const LoopPiece& piece : loops[i].pieces) net = net + (pieceEnd(piece) - pieceStart(piece));
    Boundary one;
    addLoop(one, loops[i], i, periods, tol);
    for (size_t k = loops[i].pieces.size(); k < one.pieces.size(); k++)
      net = net + (pieceEnd(one.pieces[k]) - pieceStart(one.pieces[k]));
    winds[i] = len(net) > tol;
    area[i] = std::fabs(signedArea2(loops[i]).value);
  }
  // Each loop as an enclosure (counterclockwise whatever its orientation), made once. A loop inside another has its
  // points inside the other's box, in a direction without a period (in a periodic one a copy may hold it): the box of
  // points on loop i (its polylines' vertices, all on its curves) against loop j's pieces' boxes (which hold them).
  std::vector<Boundary> enclosures(n);
  std::vector<Bbox> holds(n), points(n);
  for (int j = 0; j < n; j++) {
    if (winds[j]) continue;
    Loop2 enclosure = loops[j];
    if (signedArea2(loops[j]).value < 0) {
      std::reverse(enclosure.pieces.begin(), enclosure.pieces.end());
      for (LoopPiece& piece : enclosure.pieces) piece.reversed = !piece.reversed;
    }
    addLoop(enclosures[j], enclosure, j, periods, tol);
    for (const Bbox& b : enclosures[j].boxes) holds[j].add({b.x0, b.y0}), holds[j].add({b.x1, b.y1});
    for (const LoopPiece& piece : loops[j].pieces)
      for (const Vec2& q : polyline(*piece.curve, piece.range, kInf).p) points[j].add(q);
  }
  auto mayHold = [&](int j, int i) {
    const Bbox &o = holds[j], &b = points[i];
    if (!(periods.u > 0) && (b.x0 < o.x0 - tol || b.x1 > o.x1 + tol)) return false;
    if (!(periods.v > 0) && (b.y0 < o.y0 - tol || b.y1 > o.y1 + tol)) return false;
    return true;
  };
  for (int i = 0; i < n; i++) {
    if (winds[i]) continue;
    for (int j = 0; j < n; j++) {
      if (j == i || winds[j] || !mayHold(j, i)) continue;
      // A point of loop i off loop j inside it.
      const Boundary& bj = enclosures[j];
      bool decided = false, inside = false;
      for (const LoopPiece& piece : loops[i].pieces) {
        for (double f : {0.5, 0.25, 0.75, 0.125}) {
          Vec2 q = at(*piece.curve, piece.range.lo + f * (piece.range.hi - piece.range.lo)).p;
          Status s2;
          Side side = classifyBoundary(bj, q, periods, tol, s2);
          if (side == Side::on) continue;
          inside = side == Side::in;
          decided = true;
          break;
        }
        if (decided) break;
      }
      if (decided && inside && (parent[i] < 0 || area[j] < area[parent[i]])) parent[i] = j;
    }
  }
  return parent;
}

PolylineSides::PolylineSides(const std::vector<std::vector<Vec2>>& loops, double near) : near_(near) {
  double hi = -std::numeric_limits<double>::infinity();
  lo_ = std::numeric_limits<double>::infinity();
  for (const auto& L : loops)
    for (size_t k = 0; k < L.size(); k++) {
      segs_.push_back({L[k], L[(k + 1) % L.size()]});
      lo_ = std::min(lo_, L[k].y), hi = std::max(hi, L[k].y);
    }
  const int nb = static_cast<int>(std::clamp<size_t>(segs_.size() / 4, 1, 4096));
  height_ = hi > lo_ ? (hi - lo_) / nb : 0;
  bands_.assign(height_ > 0 ? nb : 1, {});
  for (size_t i = 0; i < segs_.size(); i++) {
    const auto& [a, b] = segs_[i];
    for (int k = bandOf(std::min(a.y, b.y) - near); k <= bandOf(std::max(a.y, b.y) + near); k++)
      bands_[k].push_back(static_cast<int>(i));
  }
}

int PolylineSides::bandOf(double y) const {
  // (Monotone in y, so a segment meeting y within near is in y's band.)
  const int nb = static_cast<int>(bands_.size());
  if (!(height_ > 0)) return 0;
  const double k = (y - lo_) / height_;
  return k <= 0 ? 0 : k >= nb - 1 ? nb - 1 : static_cast<int>(k);
}

int PolylineSides::side(Vec2 x) const {
  bool in = false, on = false;
  for (int k : bands_[bandOf(x.y)]) {
    const auto& [a, b] = segs_[k];
    const Vec2 e{b.x - a.x, b.y - a.y};
    const double l2 = e.x * e.x + e.y * e.y;
    const double w = l2 > 0 ? std::clamp(((x.x - a.x) * e.x + (x.y - a.y) * e.y) / l2, 0.0, 1.0) : 0;
    const double dx = x.x - a.x - w * e.x, dy = x.y - a.y - w * e.y;
    // (hypot is at least each coordinate's magnitude: the box test only skips it where it would fail.)
    on = on || (std::fabs(dx) <= near_ && std::fabs(dy) <= near_ && std::hypot(dx, dy) <= near_);
    if ((a.y > x.y) != (b.y > x.y) && x.x < a.x + (x.y - a.y) * (b.x - a.x) / (b.y - a.y)) in = !in;
  }
  return on ? 2 : in ? 0 : 1;
}

} // namespace cadgeom
