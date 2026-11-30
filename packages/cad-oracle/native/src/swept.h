// Integrals over faces on extrusions and revolutions by Green's theorem in (u, v): the integral of F du dv over the
// face is oint H du with dH/dv = -F. v isn't periodic on either but for a revolution of a closed profile, where H
// jumps across the profile's seam by J, the integral of F over its whole period: a loop winding v (a band round a
// tube between two of its profile's circles: u constant along them, so no H du at all) is flagged winds, and its
// area (area_swept.cpp) takes the seam's term, J times the loop's winding of v times u at the loop's start, the
// result known modulo the whole surface's (seamTerm says why); other integrands are refused on such a face, their J
// depending on u. Elsewhere H du is one form on the surface and a seam needs no term. The boundary is the face API's
// loops in (u, v) (cg_face_pieces: the face on each piece's left, its sense applied; p-curves given, else its
// projection, flagged), each loop
// unwrapped piece to piece by whole periods; a gap left between pieces (the face API closes loops along pole rows
// without a piece) is run straight in (u, v). v0, where H is zero, is on a pole where there is one, so the loop's run
// along that pole row (the way round it goes is ambiguous by a turn) adds nothing, and a face bounded by loops
// winding the angle and that pole needs no term for it; with a second pole, the same ambiguity there, and a winding
// face's pole being the other one, are multiples of the integral over the whole surface (reduced modulo it by the
// area's). With no pole, a face whose loops wind the angle is flagged. The area (area_swept.cpp) and other integrands
// (integral.cpp) differ only in H.
#pragma once

#include <cmath>
#include <functional>
#include <vector>

#include "geom_api.h"
#include "oracle_impl.h"

namespace cadoracle {

/** C' across a joint past this fraction of its size apart: a kink (kinks). */
inline constexpr double kKinkJump = 1e-4;
/** Where C' is taken either side of a joint: this fraction of the way to the nearer joint (or span end). */
inline constexpr double kKinkStep = 1e-7;

/**
 * The parameters inside `span` where curve c kinks: its joints where it may be no smoother than C0 (Curve::joints: a
 * B-spline's knots of full multiplicity, a composite's or polyline's joints) at which C' either side, kKinkStep of the
 * way to the next joint, differs by more than kKinkJump of its size. A projection in the curve's parameter kinks only
 * there: a chain of Bezier segments joined smoothly has every knot a joint by its multiplicity and none a kink, and
 * splitting an integral at each (sit-stand #1655's edges: some 270 each over 0.0057 of parameter) costs a rule per
 * span for nothing. A kink left out (smaller than kKinkJump) the adaptive rule bisects to.
 */
inline void kinks(const Curve& c, Range span, std::vector<double>& out) {
  std::vector<double> js;
  c.joints(span, 0, js);
  out.clear();
  for (size_t i = 0; i < js.size(); i++) {
    const double k = js[i], lo = i ? js[i - 1] : span.lo, hi = i + 1 < js.size() ? js[i + 1] : span.hi;
    const double h = kKinkStep * std::fmin(k - lo, hi - k);
    cadgeom::CurvePoint a, b;
    if (!(h > 0) || c.eval(k - h, 1, a) != cadgeom::Status::ok || c.eval(k + h, 1, b) != cadgeom::Status::ok) {
      out.push_back(k);
      continue;
    }
    const double size = std::fmax(cadgeom::norm(a.d1), cadgeom::norm(b.d1));
    if (!(cadgeom::norm(a.d1 - b.d1) <= kKinkJump * size)) out.push_back(k);
  }
}

/** A piece of a loop in (u, v): its coedge between p-curve parameters, the whole periods added to it. */
struct SweptPiece {
  int coedge, loop;
  double t0, t1;
  double ou = 0, ov = 0;
};

/** (u, v) and (u', v') on a piece, its periods added; false where the face API can't evaluate it. */
inline bool pieceAt(int32_t h, const SweptPiece& p, double t, cadgeom::Vec2& uv, cadgeom::Vec2& d) {
  double out[6];
  uint8_t st = 0;
  const bool ok = cg_coedge_eval(h, p.coedge, &t, 1, 1, out, &st) == 0 && st == 0;
  uv = {out[0] + p.ou, out[1] + p.ov}, d = {out[3], out[4]};
  return ok;
}

/** The whole periods nearest d (0 where not periodic). */
inline double reducePeriods(double d, double period) { return period > 0 ? period * std::round(d / period) : 0.0; }

/**
 * The face's pieces in (u, v) (cg_face_pieces), each loop unwrapped: a piece's start brought within half a period of
 * the previous piece's end. windU and windV: per loop, in order, the whole periods it closes across.
 */
struct LoopPieces {
  std::vector<SweptPiece> pieces;
  std::vector<double> windU, windV;
  /** Where the face can't be taken (static storage), with its status; empty when it can. */
  const char* why = "";
  Status status = Status::ok;
};

LoopPieces loopPieces(Oracle::Impl& I, int face, double Pu, double Pv);

/** A face on an extrusion or revolution, as sweptIntegral takes it. */
struct SweptFace {
  int surface = -1;
  bool extrusion = false;
  /** The profile (the swept curve). */
  const Curve* C = nullptr;
  std::vector<SweptPiece> pieces;
  double Pu = 0, Pv = 0;
  /** Pole rows (v constant), the revolution's: the face API's, and a line profile's axis crossing it doesn't list. */
  std::vector<double> poleV;
  double windU = 0, windV = 0, v0 = 0;
  /** Per loop, in order: the whole periods of v it winds, and u at its start (its first piece's, unwrapped from). */
  std::vector<double> loopWindV, loopStartU;
  /** The loops' lifted v's extent (their pieces' ends), in periods of v from v0's: how far G's whole turns reach. */
  double turnsV = 0;
  /** The face's size (its edges' vertices' box). */
  double size = 1;
  /** flagProjectedBoundary, flagWinds. */
  uint32_t flags = 0;
  /** Where the face can't be taken (static storage), with its status; empty when it can. */
  const char* why = "";
  Status status = Status::ok;
};

SweptFace sweptFace(Oracle::Impl& I, int face);

/** The totals of oint H du over the face's loops, K components: H(u, v, out). */
struct SweptTotals {
  std::vector<double> value, error;
  Status status = Status::ok;
  /** The loops' extent in u (for an error that enters every H). */
  double spanU = 0;
  /** A p-curve that couldn't be evaluated: the totals mean nothing. */
  bool failed = false;
};

SweptTotals sweptIntegral(Oracle::Impl& I, const SweptFace& face, int K,
  const std::function<void(double u, double v, double* out)>& H, const std::vector<double>& floor, double relTol);

} // namespace cadoracle
