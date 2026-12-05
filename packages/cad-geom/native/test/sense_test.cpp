// sense.h's sign tests against the rule they encode, computed independently: the face lies to the left of a loop's
// direction in (u, v) where its sense is its surface's (left of (x, y) is (-y, x)), to the right where it isn't.
// Random directions, poles and points; then the cases at the rule's edges (no direction, half a period exactly).

#include <cad_geom/sense.h>

#include <algorithm>
#include <cmath>
#include <random>

#include "check.h"

using namespace cadgeom;

namespace {

/** +1 where `offset` lies to the face's side of `dir` (its left for sense true, its right else), -1 the other side. */
int faceSide(Vec2 dir, Vec2 offset, bool sense) {
  const double left = -dir.y * offset.x + dir.x * offset.y;
  return (left > 0) == sense ? 1 : -1;
}

} // namespace

TEST_CASE("poleJumpSign: the jump along a pole line runs with the face on its side") {
  std::mt19937 rng(7);
  std::uniform_real_distribution<double> x(-5, 5);
  for (int i = 0; i < 2000; i++) {
    const bool isoU = i % 2, sense = (i / 2) % 2;
    const double pole = x(rng), mean = x(rng);
    if (pole == mean) continue;
    const double s = poleJumpSign(isoU, pole, mean, sense);
    CHECK(s == 1 || s == -1);
    // The jump runs along the line (+-u for a line v = c, +-v for u = c); the face is where the loop's points are.
    const Vec2 dir = isoU ? Vec2{0, s} : Vec2{s, 0};
    const Vec2 toFace = isoU ? Vec2{mean - pole, 0} : Vec2{0, mean - pole};
    CHECK_EQ(faceSide(dir, toFace, sense), 1);
  }
}

TEST_CASE("seamUseSide: the loop's other points on the face's side of a seam use, or not") {
  std::mt19937 rng(11);
  std::uniform_real_distribution<double> x(-5, 5);
  for (int i = 0; i < 4000; i++) {
    const int d = i % 2;
    const bool sense = (i / 2) % 2;
    // A use along the seam line (d 0: u = c, running in v), from a to b; the others' mean in the seam's coordinate.
    const double c = x(rng), t0 = x(rng), t1 = x(rng), mean = x(rng);
    if (t0 == t1 || mean == c) continue;
    const Vec2 a = d == 0 ? Vec2{c, t0} : Vec2{t0, c}, b = d == 0 ? Vec2{c, t1} : Vec2{t1, c};
    const Vec2 toOthers = d == 0 ? Vec2{mean - c, 0} : Vec2{0, mean - c};
    CHECK_EQ(seamUseSide(d, a, b, mean, sense), faceSide(b - a, toOthers, sense));
  }
  // No direction along the seam: can't tell.
  CHECK_EQ(seamUseSide(0, {1, 2}, {1, 2}, 3, true), 0);
  CHECK_EQ(seamUseSide(1, {2, 1}, {2, 1}, 3, false), 0);
  // The others on the seam line itself: against (no side the face could be on).
  CHECK_EQ(seamUseSide(0, {1, 0}, {1, 1}, 1, true), -1);
}

TEST_CASE("poleTurnAgainst: more than half a period travelled the jump's way") {
  const double P = 2 * M_PI;
  CHECK(poleTurnAgainst(P, P, 1));
  CHECK(poleTurnAgainst(-P, P, -1));
  CHECK(!poleTurnAgainst(-P, P, 1));
  CHECK(!poleTurnAgainst(P, P, -1));
  CHECK(!poleTurnAgainst(0, P, 1));
  CHECK(!poleTurnAgainst(0.5 * P, P, 1));
  CHECK(poleTurnAgainst(std::nextafter(0.5 * P, P), P, 1));
  CHECK(!poleTurnAgainst(0.4 * P, P, 1));
}

namespace {

/** A use from a to b along a straight (u, v) segment, 8 steps, of edge `edge` on seam `seam` (-1 none). */
SenseUse seg(Vec2 a, Vec2 b, int edge, int seam = -1) {
  SenseUse u;
  for (int i = 0; i <= 8; i++) u.pts.push_back(a + (i / 8.0) * (b - a));
  u.edge = edge, u.seam = seam;
  return u;
}

const double kP = 2 * M_PI, kCyl[2] = {kP, 0}, kTorus[2] = {kP, kP};

/** The loop reversed: its uses in the other order, each run backwards, the joints moved with them. */
void reverse(std::vector<SenseUse>& uses, std::vector<SenseJoint>& joints) {
  const size_t n = uses.size();
  std::vector<SenseUse> u(n);
  std::vector<SenseJoint> j(n);
  for (size_t k = 0; k < n; k++) {
    u[k] = uses[n - 1 - k];
    std::reverse(u[k].pts.begin(), u[k].pts.end());
    // The joint after reversed use k is the one before the original use n-1-k (after use n-2-k).
    j[k] = joints[(2 * n - 2 - k) % n];
  }
  uses = u, joints = j;
}

} // namespace

TEST_CASE("loopSense: a patch with a side on the seam agrees where its area's sign is its sense's") {
  std::mt19937 rng(5);
  std::uniform_real_distribution<double> w(0.1, 3), v(-3, 3), off(-2, 2);
  const std::vector<SensePole> none;
  for (int i = 0; i < 400; i++) {
    // u in [0, w] (its side u = 0 on the seam, given at 0 or 2 pi: the unrolling follows), v in [v0, v1].
    const double W = w(rng), v0 = v(rng), v1 = v0 + w(rng), at = i % 2 ? kP : 0;
    std::vector<SenseUse> uses = {seg({0, v0}, {W, v0}, 1), seg({W, v0}, {W, v1}, 2), seg({W, v1}, {0, v1}, 3),
      seg({at, v1}, {at, v0}, 4, 0)};
    // Shifted by whole periods, as a reader's raw copies may be.
    for (SenseUse& u : uses) {
      const double k = kP * std::round(off(rng));
      for (Vec2& q : u.pts) q.x += k;
    }
    std::vector<SenseJoint> joints(4);
    const bool flip = (i / 2) % 2, sense = (i / 4) % 2;
    if (flip) reverse(uses, joints);
    // Counterclockwise as built (area > 0); the rule: the face on the left where its sense is the surface's.
    const bool ccw = !flip;
    CHECK_EQ(loopSense(uses, joints, kCyl, none, sense), ccw == sense ? 0 : kSenseSeam);
  }
}

TEST_CASE("loopSense: a band's sides, a cap through its pole, and the scope rules") {
  const std::vector<SensePole> none;
  // A rectangle across the seam, its seam edge used twice (up at 2 pi, down at 0): counterclockwise.
  std::vector<SenseUse> rect = {seg({0, 0}, {kP, 0}, 1), seg({kP, 0}, {kP, 1}, 9, 0), seg({kP, 1}, {0, 1}, 2),
    seg({0, 1}, {0, 0}, 9, 0)};
  std::vector<SenseJoint> j4(4);
  CHECK_EQ(loopSense(rect, j4, kCyl, none, true), 0);
  CHECK_EQ(loopSense(rect, j4, kCyl, none, false), kSenseSeam);
  CHECK_EQ(loopSense(rect, j4, kTorus, none, true), 0);  // closed both ways, the loop not winding: tested
  {
    std::vector<SenseUse> r = rect;
    std::vector<SenseJoint> j = j4;
    reverse(r, j);
    CHECK_EQ(loopSense(r, j, kCyl, none, true), kSenseSeam);
  }
  // A loop winding the period (a band's boundary): undecided, either sense, either way round.
  std::vector<SenseUse> ring = {seg({0, 0}, {kP, 0}, 1)};
  std::vector<SenseJoint> j1(1);
  CHECK_EQ(loopSense(ring, j1, kCyl, none, true), kSenseUndecided);
  CHECK_EQ(loopSense(ring, j1, kTorus, none, false), kSenseUndecided);
  // A seam use with the loop's other points on both sides (a notch on the seam): undecided.
  std::vector<SenseUse> notch = {seg({-1, 0}, {1, 0}, 1), seg({1, 0}, {1, 2}, 2), seg({1, 2}, {0, 2}, 3),
    seg({0, 2}, {0, 1}, 4, 0), seg({0, 1}, {-1, 1}, 5), seg({-1, 1}, {-1, 0}, 6)};
  std::vector<SenseJoint> j6(6);
  CHECK_EQ(loopSense(notch, j6, kCyl, none, true), kSenseUndecided);
  // Every use on the seam (a face within the tolerance of its seam): undecided.
  std::vector<SenseUse> thin = rect;
  for (SenseUse& u : thin) u.seam = 0;
  CHECK_EQ(loopSense(thin, j4, kCyl, none, true), kSenseUndecided);
  // A use marked on the seam but running across it is no seam use: alone, nothing to say.
  std::vector<SenseUse> across = {seg({0, 0}, {1, 0}, 1, 0), seg({1, 0}, {1, 1}, 2), seg({1, 1}, {0, 1}, 3),
    seg({0, 1}, {0, 0}, 4)};
  CHECK_EQ(loopSense(across, j4, kCyl, none, true), 0);
  // The others exactly on the seam use's line within a millionth of the period count as neither side.
  std::vector<SenseUse> edge = {seg({0, 0}, {1, 0}, 1), seg({1, 0}, {1, 1}, 2), seg({1, 1}, {1e-7, 1}, 3),
    seg({0, 1}, {0, 0}, 4, 0)};
  CHECK_EQ(loopSense(edge, j4, kCyl, none, true), 0);
  CHECK_EQ(loopSense(edge, j4, kCyl, none, false), kSenseSeam);
}

TEST_CASE("loopSense: a cap's seam down to its pole and back up, its circle either way") {
  // A sphere-like cap v in [-pi/2, c] (the pole the line v = -pi/2), its seam edge 9 down at u = 0 and up at 2 pi.
  const std::vector<SensePole> poles = {{false, -M_PI / 2}};
  const double c = -0.2, s = -M_PI / 2;
  for (int copy = 0; copy < 2; copy++) {
    const double up = copy ? 0 : kP;  // the up use's raw copy: either; the jump takes what closes the loop
    // Counterclockwise: down the seam at 0, along the pole (the joint), up at 2 pi, the circle back from 2 pi to 0.
    std::vector<SenseUse> cap = {seg({0, c}, {0, s}, 9, 0), seg({up, s}, {up, c}, 9, 0), seg({kP, c}, {0, c}, 1)};
    std::vector<SenseJoint> j(3);
    j[0].pole = 0;
    CHECK_EQ(loopSense(cap, j, kCyl, poles, true), 0);
    CHECK_EQ(loopSense(cap, j, kCyl, poles, false), kSenseSeam | kSensePole);
    // Reversed (the circle 0 to 2 pi: ec_turbine-A #11034's), against its sense.
    std::vector<SenseUse> r = cap;
    std::vector<SenseJoint> jr = j;
    reverse(r, jr);
    CHECK_EQ(jr[1].pole, 0);
    CHECK_EQ(loopSense(r, jr, kCyl, poles, true), kSenseSeam | kSensePole);
    // A joint near the pole but not on its line: undecided.
    std::vector<SenseJoint> off = j;
    off[0].exact = false;
    CHECK_EQ(loopSense(cap, off, kCyl, poles, true), kSenseUndecided);
  }
  CHECK(onPoleLine(1e-7, 0, 1));
  CHECK(!onPoleLine(2e-6, 0, 1));
  CHECK(onPoleLine(1 + 5e-7, 1, INFINITY));
}

TEST_CASE("loopSense: the cases the planted bugs found") {
  const std::vector<SensePole> none;
  std::vector<SenseJoint> j4(4);
  // A use on the seam (u = 0) at its start but running across it, sloping up: no seam use, nothing said (as one it
  // would say against: the others above it, its direction +v-ish).
  std::vector<SenseUse> slope = {seg({0, 0}, {1, 0.1}, 1, 0), seg({1, 0.1}, {1, 1}, 2), seg({1, 1}, {0, 1}, 3),
    seg({0, 1}, {0, 0}, 4)};
  CHECK_EQ(loopSense(slope, j4, kCyl, none, true), 0);
  // The others' point a rounding past the seam use's line, the other way (within a millionth of the period): no side.
  std::vector<SenseUse> past = {seg({0, 0}, {1, 0}, 1), seg({1, 0}, {1, 1}, 2), seg({1, 1}, {-1e-7, 1}, 3),
    seg({0, 1}, {0, 0}, 4, 0)};
  CHECK_EQ(loopSense(past, j4, kCyl, none, true), 0);
  // Two seam uses that disagree (u = 0 run upwards, its others to its right): undecided, not against.
  std::vector<SenseUse> split = {seg({0, 0}, {1, 0}, 1, 1), seg({1, 0}, {1, 1}, 2), seg({1, 1}, {0, 1}, 3),
    seg({0, 0}, {0, 1}, 4, 0)};
  CHECK_EQ(loopSense(split, j4, kTorus, none, true), kSenseUndecided);
  // A lune 3 pi / 2 wide between the poles (up at 3 pi / 2, along the north pole, down at 0, along the south): its
  // copies across the pole joints as given; the nearest copy would make it the pi / 2 lune the other way round.
  const std::vector<SensePole> both = {{false, -M_PI / 2, M_PI}, {false, M_PI / 2, M_PI}};
  const double w = 1.5 * M_PI, s = -M_PI / 2, nn = M_PI / 2;
  std::vector<SenseUse> lune = {seg({w, s}, {w, nn}, 1), seg({0, nn}, {0, s}, 2, 0)};
  std::vector<SenseJoint> j2(2);
  j2[0].pole = 1, j2[1].pole = 0;
  // Counterclockwise as the face lies (u from 0 to 3 pi / 2): down at 0 with the face on its left (+u).
  CHECK_EQ(loopSense(lune, j2, kCyl, both, true), 0);
  CHECK_EQ(loopSense(lune, j2, kCyl, both, false), kSenseSeam);
  // onPoleLine by the span where there is one: 1e-5 off a line in a span of 100 is on it.
  CHECK(onPoleLine(1e-5, 0, 100));
  CHECK(!onPoleLine(1e-5, 0, 1));
  // A seam use's own edge's other uses say nothing of its side (here a slit out of its end and back, to its left):
  // the square's others to its right, agreeing.
  std::vector<SenseUse> slit = {seg({0, 1}, {0, 0}, 1, 0), seg({0, 0}, {-0.5, 0}, 1), seg({-0.5, 0}, {0, 0}, 1),
    seg({0, 0}, {1, 0}, 2), seg({1, 0}, {1, 1}, 3), seg({1, 1}, {0, 1}, 4)};
  CHECK_EQ(loopSense(slit, std::vector<SenseJoint>(6), kCyl, none, true), 0);
  // The cap's seam down to the pole and up again against its sense (sense.h's other test): its pole jump votes only
  // between two uses of one edge, and only for a whole number of periods.
  const std::vector<SensePole> pole = {{false, -M_PI / 2, 0}};
  const double c = -0.2;
  std::vector<SenseJoint> j3(3);
  j3[0].pole = 0;
  std::vector<SenseUse> cap = {seg({0, c}, {0, s}, 9, 0), seg({kP, s}, {kP, c}, 9, 0), seg({kP, c}, {0, c}, 1)};
  CHECK_EQ(loopSense(cap, j3, kCyl, pole, false), kSenseSeam | kSensePole);
  std::vector<SenseUse> two = cap;
  two[1].edge = 8;
  CHECK_EQ(loopSense(two, j3, kCyl, pole, false), kSenseSeam);
  std::vector<SenseUse> part = cap;
  part[1].pts.front().x = kP + 0.7;  // its end on the pole line at another u, a part of a period from the other's
  CHECK_EQ(loopSense(part, j3, kCyl, pole, false), kSenseSeam);
}

/** One verdict of faceLoopSense's, copied out (CHECK_EQ binds a reference to its argument). */
int at(const std::vector<int>& v, size_t k) { return v[k]; }

TEST_CASE("faceLoopSense: a band's window a hole, several loops none winding not known, one loop the outer one") {
  const std::vector<SensePole> none;
  auto loop = [](std::vector<SenseUse> u) { return SenseLoop{u, std::vector<SenseJoint>(u.size())}; };
  // A band on a cylinder between v = 0 and v = 3 (its circles each one closed edge, winding the period) with a window
  // u in [0, 1], v in [1, 2] whose side on the seam runs up: clockwise, as a hole runs (the bicycle's #24405).
  const SenseLoop low = loop({seg({0, 0}, {kP, 0}, 1)}), high = loop({seg({kP, 3}, {0, 3}, 2)});
  const SenseLoop window = loop({seg({0, 1}, {0, 2}, 10, 0), seg({0, 2}, {1, 2}, 11), seg({1, 2}, {1, 1}, 12),
    seg({1, 1}, {0, 1}, 13)});
  CHECK(loopWinds(low, kCyl, none));
  CHECK(!loopWinds(window, kCyl, none));
  CHECK_EQ(loopSense(window.uses, window.joints, kCyl, none, true), kSenseSeam);  // as an outer loop: against
  std::vector<int> v = faceLoopSense({low, high, window}, kCyl, none, true);
  CHECK_EQ(v[0], kSenseUndecided);
  CHECK_EQ(v[1], kSenseUndecided);
  CHECK_EQ(v[2], 0);
  // The window counterclockwise: a hole against the sense; and either way with the face's sense turned.
  std::vector<SenseUse> ccw = window.uses;
  std::vector<SenseJoint> jc = window.joints;
  reverse(ccw, jc);
  const SenseLoop back{ccw, jc};
  CHECK_EQ(at(faceLoopSense({low, high, back}, kCyl, none, true), 2), kSenseSeam);
  CHECK_EQ(at(faceLoopSense({low, high, window}, kCyl, none, false), 2), kSenseSeam);
  // The window alone, one loop: the outer one, as loopSense has it.
  CHECK_EQ(at(faceLoopSense({window}, kCyl, none, true), 0), kSenseSeam);
  CHECK_EQ(at(faceLoopSense({back}, kCyl, none, true), 0), 0);
  // A patch with the window in it, none winding: which is the outer one isn't known, so a loop whose test fires is
  // undecided; one whose tests say nothing (no seam use) is 0.
  const SenseLoop patch = loop({seg({0, 0}, {3, 0}, 20), seg({3, 0}, {3, 3}, 21), seg({3, 3}, {0, 3}, 22),
    seg({0, 3}, {0, 0}, 23, 0)});
  const SenseLoop inner = loop({seg({1, 1}, {1, 2}, 30), seg({1, 2}, {2, 2}, 31), seg({2, 2}, {2, 1}, 32),
    seg({2, 1}, {1, 1}, 33)});
  v = faceLoopSense({patch, inner}, kCyl, none, true);
  CHECK_EQ(v[0], kSenseUndecided);
  CHECK_EQ(v[1], 0);
  CHECK_EQ(at(faceLoopSense({patch}, kCyl, none, true), 0), 0);
  // A loop wholly on a pole line is no loop: the cap's own loop stays the one (outer) loop beside it.
  const std::vector<SensePole> pole = {{false, -M_PI / 2, 0}};
  const double c = -0.2, s = -M_PI / 2;
  std::vector<SenseJoint> j3(3);
  j3[0].pole = 0;
  const SenseLoop cap{{seg({0, c}, {0, s}, 9, 0), seg({kP, s}, {kP, c}, 9, 0), seg({kP, c}, {0, c}, 1)}, j3};
  const SenseLoop atPole = loop({seg({0, s}, {kP, s}, 40)});
  CHECK(loopWinds(cap, kCyl, pole));
  CHECK(!loopWinds(atPole, kCyl, pole));
  v = faceLoopSense({cap, atPole}, kCyl, pole, false);
  CHECK_EQ(v[0], kSenseSeam | kSensePole);
  CHECK_EQ(v[1], 0);
  // A cap through its pole winds: a loop beside it is a hole. Here one with a side on the seam running down, the cap
  // to its right: clockwise, as a hole runs (as an outer loop, against).
  const SenseLoop hole = loop({seg({0, -0.5}, {0, -1}, 50, 0), seg({0, -1}, {1, -1}, 51), seg({1, -1}, {1, -0.5}, 52),
    seg({1, -0.5}, {0, -0.5}, 53)});
  CHECK_EQ(at(faceLoopSense({hole}, kCyl, pole, true), 0), 0);
  v = faceLoopSense({cap, hole}, kCyl, pole, true);
  CHECK_EQ(v[0], 0);
  CHECK_EQ(v[1], kSenseSeam);
}
