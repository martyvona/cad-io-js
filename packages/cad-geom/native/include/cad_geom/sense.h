// Whether a face's loop runs against its sense: the rule, shared by the mesher (tess-kerne's chain()) and healing
// (cg_face_sense), each feeding loopSense its own reading of the loop (its uses' points, which uses lie on a seam,
// which joints are at a pole), so the two can't apply different rules. The scope rules (where the tests mean nothing,
// the verdict is undecided) are loopSense's; cad-geom's dev notes give their reasons.
#pragma once

#include <cmath>
#include <vector>

#include "cad_geom/surface.h"
#include "cad_geom/vec.h"

namespace cadgeom {

/**
 * Which way a jump along a pole line runs, the face to its left (`sense` true: the face's sense the surface's): along
 * a pole line at the top of the other coordinate (`poleAt` above `mean`, the loop's mean in that coordinate) towards
 * -u (+v for a pole line in v, `isoU` false), at the bottom the other way; turned where the face's sense isn't the
 * surface's.
 */
inline double poleJumpSign(bool isoU, double poleAt, double mean, bool sense) {
  const bool top = poleAt > mean;
  const double sgn = !isoU ? (top ? -1 : 1) : (top ? 1 : -1);
  return sense ? sgn : -sgn;
}

/**
 * A use lying along a seam line (the line u = c where `d` is 0, v = c where 1), its copy taken by the rule
 * (project.h's seamUseTakesTwin), from `a` to `b` in the loop's unrolled placement, the loop's other points at
 * `othersMean` on average in that coordinate: +1 where they're on the side the rule has the face (left of the use's
 * direction: -u of a use running +v, +v of one running +u; the other way where the face's sense isn't the surface's),
 * -1 where they're on the other side (the loop runs against the face's sense), 0 where it can't say (the use runs
 * nowhere along the seam). The comparison is the mesher's verdict to the bit: keep its arithmetic as it is.
 */
inline int seamUseSide(int d, Vec2 a, Vec2 b, double othersMean, bool sense) {
  const double dir = d == 0 ? b.y - a.y : b.x - a.x, seamAt = d == 0 ? a.x : a.y;
  if (dir == 0) return 0;
  const double want = (d == 0 ? -dir : dir) * (sense ? 1 : -1), got = othersMean - seamAt;
  return want * got <= 0 ? -1 : 1;
}

/**
 * A loop's jump along a pole line between two uses of one edge that meet there (a seam up to the pole and back
 * down), the uses between them having travelled `travel` along the pole's direction (period `period`), the jump's
 * way `sign` (poleJumpSign): the jump is a whole turn the face's way, unless the uses between already turn more than
 * half a period that way (down the seam, round, back up it), when the loop runs against the face's sense: true.
 */
inline bool poleTurnAgainst(double travel, double period, double sign) {
  return std::fabs(travel) > 0.5 * period && travel * sign > 0;
}

/** A use of an edge in a loop, as loopSense reads it. */
struct SenseUse {
  /** Its (u, v) points in the loop's travel order, continuous (a pole crossed inside it as its caller places it). */
  std::vector<Vec2> pts;
  int edge = -1;
  /** The seam it lies on: 0 the line u = lo + k period, 1 v likewise, -1 none (seamOf: where it lies). */
  int seam = -1;
};

/** A pole line of the face: u = at (isoU) or v = at; `span` the domain's span in that coordinate (onPoleLine's). */
struct SensePole {
  bool isoU = false;
  double at = 0;
  double span = 0;
};

/** The joint after a use (the last use's before the first): at a pole (-1: none), and whether on its line. */
struct SenseJoint {
  /** The pole whose 3D point the joint's is within the part's tolerance of (the mesher's junctionPole), or -1. */
  int pole = -1;
  /** Both uses' ends there on the pole's line in (u, v) (onPoleLine); a joint near a pole but not on it: false. */
  bool exact = true;
};

/** Whether (u, v) point q is on one of the pole lines (onPoleLine): any coordinate along it means the same point. */
bool onPoles(Vec2 q, const std::vector<SensePole>& poles);

/**
 * The seam (0 u, 1 v) a use with (u, v) points `pts` lies on, or -1: project.h's atSeam at the part's tolerance `tol`
 * at every point off the pole lines, whatever its p-curve. Both readers' SenseUse::seam.
 */
int seamOf(const Surface& s, const SurfaceDomain& dom, const std::vector<Vec2>& pts,
  const std::vector<SensePole>& poles, double tol);

/** loopSense's verdict where its tests mean nothing (the scope rules), or two uses' tests disagree. */
constexpr int kSenseUndecided = -1;
/** loopSense's bits: a seam use's side says against; a jump along a pole line between two uses of one edge does. */
constexpr int kSenseSeam = 1, kSensePole = 2;
/**
 * A loop's role in its face, for loopSense: the outer one (the face on its left about the face's normal), a hole (on
 * its right), or not known (several loops none winding: any test that fires is undecided).
 */
constexpr int kSenseOuter = 0, kSenseHole = 1, kSenseUnknown = 2;

/** One loop as loopSense reads it: its uses and the joint after each. */
struct SenseLoop {
  std::vector<SenseUse> uses;
  std::vector<SenseJoint> joints;
};

/**
 * A coordinate on a pole line's (at `at`, the domain's span `span` in that coordinate, infinite or 0 where it has
 * none): within a millionth of the span (of |at|, at least 1, where there's no span).
 */
inline bool onPoleLine(double x, double at, double span) {
  const double scale = std::isfinite(span) && span > 0 ? span : std::fmax(1.0, std::fabs(at));
  return std::fabs(x - at) <= 1e-6 * scale;
}

/**
 * Whether an edge loop runs against its face's sense (`sense` true: the face's sense the surface's), the surface's
 * periods `period` (0: not periodic that way) and pole lines `poles`, the loop its uses and the joints after each.
 * The loop is unrolled from its first use: each use moved by whole periods to start nearest where the one before
 * ends, except along a pole line across a joint at a pole, where it stays as given; where the loop then doesn't close
 * a periodic way and one joint is at a pole along it, that jump takes the whole periods that close it (a cap's seam
 * down to the pole and back up). kSenseUndecided where a joint is near a pole but not on its line, or the loop still
 * doesn't close (it winds: a band's side isn't one seam use's side); else per seam use (one lying on a seam and
 * running along it, not merely within the tolerance of it, from its first point off the pole lines to its last) the
 * side the loop's other points off the pole lines are on (a point on one has any coordinate along it; of uses not on
 * that seam, not of its edge: none, or both sides, that use undecided), seamUseSide's verdict, and per joint at a pole
 * between two uses of one edge a whole period apart, poleTurnAgainst's. Returns kSenseUndecided where verdicts
 * disagree, the against bits (kSenseSeam, kSensePole) where some say against, else 0 where some agree or none could
 * say anything, kSenseUndecided where every seam use was undecided. `role`: a hole's tests expect the face on its
 * right (each test's verdict by the sense turned); one not known is kSenseUndecided where any test fires.
 */
int loopSense(const std::vector<SenseUse>& uses, const std::vector<SenseJoint>& joints, const double period[2],
  const std::vector<SensePole>& poles, bool sense, int role = kSenseOuter);

/**
 * Whether the loop winds: unrolled to the nearest period at every joint (at a pole too, unlike loopSense: along a
 * pole line it goes nowhere), its closing joint a whole number of periods other than none some periodic way (a band's
 * side, a cap's loop through its pole). A loop with no point off the pole lines: false.
 */
bool loopWinds(const SenseLoop& loop, const double period[2], const std::vector<SensePole>& poles);

/**
 * loopSense on each of a face's loops, with its role (the scope rules): loops with no point off the pole lines are
 * none (0); on a face with a loop that winds, every loop that doesn't is a hole (a region bounded by a loop round
 * the period goes round it, so anything else in it is a hole: the bicycle's #24405, a band with a window on its
 * seam); with no loop winding, one loop is the outer one, several are each not known.
 */
std::vector<int> faceLoopSense(const std::vector<SenseLoop>& loops, const double period[2],
  const std::vector<SensePole>& poles, bool sense);

} // namespace cadgeom
