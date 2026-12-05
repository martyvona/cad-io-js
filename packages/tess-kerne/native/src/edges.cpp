// edges.h: every model edge sampled by refining its smooth spans (the curve's breaks) until each span's bounds meet
// the criteria (a span s long in parameter strays at most s^2 max |C''| / 8 from its chord and is at most s max |C'|
// long); its uses' (u, v) through their p-curves at the same parameters, else by inverting each point onto the
// surface; then each face's loops assembled in (u, v): coedges shifted by periods to join, jumps along pole lines
// filled, seam uses found by inversion placed by their neighbours, and loops that wind round a period joined by a cut
// (a pseudo-edge on an iso-line, sampled like an edge). The cuts and their crossing samples are made at construction,
// so the samples every face sees are fixed until split().
#include "tess_kerne/edges.h"

#include "tess_kerne/criteria.h"
#include "loop_index.h"
#include "cad_analysis.h"

#include <algorithm>
#include <cmath>
#include <map>
#include <memory>
#include <set>
#include <string>

#include "cad_geom/curve.h"
#include "cad_geom/sense.h"
#include "cad_geom/predicates.h"
#include "cad_geom/project.h"
#include "cad_geom/surface.h"
#include "iso_geom.h"

namespace tesskerne {

using namespace cadgeom;

std::unique_ptr<Surface> closedSurface(const Model& m, const Tolerances& tols, int face, Status& status) {
  std::unique_ptr<Surface> s = makeSurface(m, m.faceSurface(face), status);
  if (!s) return s;
  return closeInFact(std::move(s), tols.face(face));
}

namespace {

constexpr double kInf = std::numeric_limits<double>::infinity();
/** Refinement's limits: levels of subdivision, and samples per edge (a curve whose bounds never shrink). */
constexpr int kMaxDepth = 60;
constexpr size_t kMaxSamples = 1000000;
/** A split's point in an edge's end span kept this much past dropNearEnds' reach of the end, so rounding doesn't
 * drop it. */
constexpr double kNearEndMargin = 1.01;
/** A span narrower in parameter than this fraction of its edge's range is never split (EdgeMesh::split). */
constexpr double kNarrowSpan = 1e-9;
/**
 * A span split for a boundary crossing itself (SplitRequest::crossing) only while its chord is past this fraction of
 * the refinement floor: the crossings that splits mend are under the tolerance, the floor's usual value, and a
 * hundredth mends as many on the corpus and the user's models as a thousandth; two curves that truly cross in
 * (u, v) aren't mended at any spacing, so this bounds the samples they're given.
 */
constexpr double kCrossingFloor = 1e-2;
/** Pole lines: at least this many points per period. */
constexpr int kMinPolePoints = 16;
/** Passes of repairTouches over a face's loops: each a move per crossing it finds, the moves' extents seen next. */
constexpr int kTouchPasses = 4;
/**
 * How far apart in 3D, as a fraction of the coordinates' size, two chords at their crossing in (u, v) must be for it to
 * be a touch: past rounding (on a plane, where (u, v) is 3D, chords that cross meet at X up to rounding).
 */
constexpr double kTouchApart = 1e-12;

/** Segments a b and c d meeting anywhere but at shared ends (exactly, by orient2d). */
bool segmentsMeet(Vec2 a, Vec2 b, Vec2 c, Vec2 d) {
  const double o1 = cadgeom::orient2d(a, b, c), o2 = cadgeom::orient2d(a, b, d);
  const double o3 = cadgeom::orient2d(c, d, a), o4 = cadgeom::orient2d(c, d, b);
  if (((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))) return true;
  auto on = [](Vec2 p, Vec2 q, Vec2 x, double o) {
    return o == 0 && std::min(p.x, q.x) <= x.x && x.x <= std::max(p.x, q.x) && std::min(p.y, q.y) <= x.y &&
      x.y <= std::max(p.y, q.y);
  };
  const bool sameA = (a.x == c.x && a.y == c.y) || (a.x == d.x && a.y == d.y);
  const bool sameB = (b.x == c.x && b.y == c.y) || (b.x == d.x && b.y == d.y);
  return (!sameA && !sameB) && (on(a, b, c, o1) || on(a, b, d, o2) || on(c, d, a, o3) || on(c, d, b, o4));
}

Status worse(Status a, Status b) { return a == Status::ok ? b : a; }

using detail::Geom;
using detail::IsoGeom;

struct CurveGeom : Geom {
  const Curve& c;
  explicit CurveGeom(const Curve& curve) : c(curve) {}
  Vec3 at(double t) const override {
    CurvePoint q;
    c.eval(t, 0, q);
    return q.p;
  }
  Vec3 d1(double t) const override {
    CurvePoint q;
    c.eval(t, 1, q);
    return q.d1;
  }
  double bound(double a, double b, int order) const override {
    double m = kInf;
    return c.derivBound({a, b}, order, m) == Status::ok && std::isfinite(m) ? m : kInf;
  }
  void breaks(double a, double b, std::vector<double>& out) const override {
    std::vector<double> all;
    c.breaks({a, b}, all);
    for (double x : all)
      if (x > a && x < b) out.push_back(x);
  }
  bool singular(double a, double b) const override {
    std::vector<double> z;
    c.singular({a, b}, z);
    return !z.empty();
  }
};

/**
 * A projected p-curve (projectCurve) as one 2D curve over the edge's parameters: its pieces, or its seam twin's
 * (the copy the use takes), the first that covers t; pole pieces left out, so at a pole the piece before it gives
 * the free coordinate (throughPoles adds the other side's). Its points clamped into the surface's range in a
 * direction that isn't periodic, as inversion's are (the projection, within tol, can stray a rounding past a side,
 * and a boundary there would be sampled again at the side). Only eval is used.
 */
struct ProjectedCurve final : Curve {
  Pcurve p;
  bool twin;
  SurfaceDomain dom;
  ProjectedCurve(Pcurve projected, bool takesTwin, SurfaceDomain domain)
    : p(std::move(projected)), twin(takesTwin), dom(domain) {}
  const std::vector<PcurvePiece>& pieces() const { return twin ? p.seamTwin : p.pieces; }
  int dim() const override { return 2; }
  CurveDomain domain() const override { return {{pieces().front().t.lo, pieces().back().t.hi}, 0}; }
  Status eval(double t, int order, CurvePoint& out) const override {
    for (const PcurvePiece& q : pieces())
      if (q.curve && !q.poleLine && t >= q.t.lo && t <= q.t.hi) {
        const Status st = q.curve->eval(t, order, out);
        if (!(dom.uPeriod > 0)) out.p.x = std::clamp(out.p.x, dom.u.lo, dom.u.hi);
        if (!(dom.vPeriod > 0)) out.p.y = std::clamp(out.p.y, dom.v.lo, dom.v.hi);
        return st;
      }
    return Status::outOfDomain;
  }
  void breaks(Range r, std::vector<double>& out) const override {
    for (const PcurvePiece& q : pieces())
      if (q.t.lo > r.lo && q.t.lo < r.hi) out.push_back(q.t.lo);
  }
  Status bound(Range, Box3&) const override { return Status::unsupported; }
  Status derivBound(Range, int, double&) const override { return Status::unsupported; }
  void singular(Range, std::vector<double>&) const override {}
};

/** A p-curve through its surface (an edge with no 3D curve): C(t) = S(c(t)), bounded by the chain rule. */
struct ComposedGeom : Geom {
  const Surface& s;
  const Curve& pc;
  ComposedGeom(const Surface& surface, const Curve& pcurve) : s(surface), pc(pcurve) {}
  SurfacePoint eval(double t, int order, Vec2& d) const {
    CurvePoint q;
    pc.eval(t, order, q);
    SurfacePoint p;
    s.eval(q.p.x, q.p.y, order, p);
    d = {q.d1.x, q.d1.y};
    return p;
  }
  Vec3 at(double t) const override {
    Vec2 d;
    return eval(t, 0, d).p;
  }
  Vec3 d1(double t) const override {
    Vec2 d;
    SurfacePoint p = eval(t, 1, d);
    return d.x * p.du + d.y * p.dv;
  }
  double bound(double a, double b, int order) const override {
    Box3 box;
    double c1 = kInf, c2 = kInf, o1[3] = {kInf, kInf, kInf}, o2[3] = {kInf, kInf, kInf};
    if (pc.bound({a, b}, box) != Status::ok || pc.derivBound({a, b}, 1, c1) != Status::ok) return kInf;
    Range ru{box.x.lo, box.x.hi}, rv{box.y.lo, box.y.hi};
    if (s.derivBound(ru, rv, 1, o1) != Status::ok) return kInf;
    double first = (o1[0] + o1[1]) * c1;
    if (order == 1) return std::isfinite(first) ? first : kInf;
    if (pc.derivBound({a, b}, 2, c2) != Status::ok || s.derivBound(ru, rv, 2, o2) != Status::ok) return kInf;
    double second = (o2[0] + 2 * o2[1] + o2[2]) * c1 * c1 + (o1[0] + o1[1]) * c2;
    return std::isfinite(second) ? second : kInf;
  }
  void breaks(double a, double b, std::vector<double>& out) const override {
    std::vector<double> all;
    pc.breaks({a, b}, all);
    for (double x : all)
      if (x > a && x < b) out.push_back(x);
  }
  bool singular(double a, double b) const override {
    std::vector<double> z;
    pc.singular({a, b}, z);
    return !z.empty();
  }
};

struct Criteria {
  double deflection, angle, spacing;
  /**
   * A span whose length bound is at most this (the refinement floor, criteria.h) is never refined by the sampler:
   * near a zero-speed point the curve doesn't report as singular the angle's speed bound shrinks towards 0, and
   * samples would pile up there until they coincide.
   */
  double floor = 0;
};

/**
 * The samples after a through b (a < b) appended, every span meeting the criteria by the bounds: split into as many
 * equal pieces as the bounds say (at least 2) and each checked again, since a piece's bounds are tighter. False where
 * the depth or the sample cap ran out (the span kept as it is).
 */
/** Tangents a span's turn is sampled at to choose its pieces' count (its check is by the bound). */
constexpr int kTurnSamples = 8;

bool refine(const Geom& g, double a, double b, const Criteria& k, std::vector<double>& out, int depth) {
  double s = b - a, m1 = g.bound(a, b, 1), m2 = g.bound(a, b, 2);
  if (std::isfinite(m1) && s * m1 <= k.floor) {
    out.push_back(b);
    return true;
  }
  bool ok = std::isfinite(m2) && s * s * m2 / 8 <= k.deflection &&
    (k.spacing == kInf || (std::isfinite(m1) && s * m1 <= k.spacing));
  // The turn across the span: every C'(t) lies within r = s m2 / 2 of C'(mid), so any two tangents are within
  // 2 asin(r / |C'(mid)|) of one another.
  double turnRoom = 0;
  if (k.angle > 0 && std::isfinite(m2) && s * m2 > 0) {
    turnRoom = 2 * norm(g.d1(a + s / 2)) * std::sin(k.angle / 2);
    ok = ok && (s * m2 <= turnRoom || g.singular(a, b));
  }
  if (ok) {
    out.push_back(b);
    return true;
  }
  if (depth >= kMaxDepth || out.size() > kMaxSamples) {
    out.push_back(b);
    return false;
  }
  double n = 2;
  if (std::isfinite(m2) && m2 > 0) n = std::max(n, std::ceil(s * std::sqrt(m2 / (8 * k.deflection))));
  if (k.spacing < kInf && std::isfinite(m1)) n = std::max(n, std::ceil(s * m1 / k.spacing));
  // As many pieces as the turn asks for (where the speed nearly vanishes the room is tiny and would ask for 64 at
  // once: the floor below caps it). The count by the tangents' turn as sampled where the
  // bound's is more (a B-spline's bound over a long span is loose: its pieces, bounded again, pass far sooner), with
  // a tenth to spare so an arc's pieces pass at once; the pieces are checked by the bound in any case.
  if (turnRoom > 0) {
    double turnN = std::ceil(s * m2 / turnRoom), seen = 0;
    Vec3 t0 = g.d1(a);
    for (int i = 1; i <= kTurnSamples; i++) {
      Vec3 t1 = g.d1(a + s * i / kTurnSamples);
      seen += std::atan2(norm(cross(t0, t1)), dot(t0, t1));
      t0 = t1;
    }
    turnN = std::min(turnN, std::ceil(seen / (0.9 * k.angle)));
    n = std::max(n, turnN);
  }
  // No more pieces than bring their length bounds to the floor (at least two still): the fewest within it, so they
  // stop there rather than land just over it and halve.
  if (k.floor > 0 && std::isfinite(m1)) n = std::min(n, std::max(2.0, std::ceil(s * m1 / k.floor)));
  int pieces = static_cast<int>(std::min(n, 64.0));
  // Equal pieces, but no cut within a tenth of the floor (the tolerance) of the last kept or of b: where the speed
  // nearly vanishes, equal parameter steps make chords far shorter than the pieces' bounds.
  std::vector<double> cuts{a};
  Vec3 kept = g.at(a), end = g.at(b);
  for (int i = 1; i < pieces; i++) {
    double x = a + s * i / pieces;
    Vec3 p = g.at(x);
    if (k.floor > 0 && (norm(p - kept) < 0.1 * k.floor || norm(end - p) < 0.1 * k.floor)) continue;
    cuts.push_back(x);
    kept = p;
  }
  if (cuts.size() == 1) cuts.push_back(a + s / 2);  // (some cut, so the pieces shrink)
  cuts.push_back(b);
  bool all = true;
  for (size_t i = 0; i + 1 < cuts.size(); i++) all = refine(g, cuts[i], cuts[i + 1], k, out, depth + 1) && all;
  return all;
}

/** Parameters from t0 to t1 (either way round), each span within the criteria; a closed edge in at least 3 spans. */
std::vector<double> sample(const Geom& g, double t0, double t1, bool closed, const Criteria& k, Status& status) {
  double lo = std::min(t0, t1), hi = std::max(t0, t1);
  std::vector<double> cuts;
  g.breaks(lo, hi, cuts);
  if (closed) cuts.insert(cuts.end(), {lo + (hi - lo) / 3, lo + 2 * (hi - lo) / 3});
  std::sort(cuts.begin(), cuts.end());
  // A break at the last kept one or at the range's end in 3D, within the coordinates' rounding, is that point: a
  // B-spline's knot 1e-13 from where its vertex inverts (LMP1 #505096's, 3e-14 off) would make a span of rounding,
  // a spike in (u, v) that refinement beside it runs into.
  const Vec3 end = g.at(hi);
  auto one = [](Vec3 x, Vec3 y) { return norm(x - y) <= 1e-12 * (1 + std::fmax(norm(x), norm(y))); };
  std::vector<double> t{lo};
  bool ok = true;
  double a = lo;
  Vec3 pa = g.at(lo);
  for (double b : cuts) {
    if (!(b > a) || !(b < hi)) continue;
    const Vec3 pb = g.at(b);
    if (one(pb, pa) || one(pb, end)) continue;
    ok = refine(g, a, b, k, t, 0) && ok;
    a = b, pa = pb;
  }
  if (hi > a) ok = refine(g, a, hi, k, t, 0) && ok;
  status = ok ? Status::ok : Status::noConvergence;
  if (t0 > t1) std::reverse(t.begin(), t.end());
  return t;
}

} // namespace

namespace {

void looseCurve(const Model& m, int curve, const EdgeOptions& o, double tol, bool forward, int depth,
  std::vector<std::vector<Vec3>>& out, Status& status) {
  if (m.curveKind(curve) == CBR_CURVE_COMPOSITE && depth < 16) {
    const int32_t* in = m.curveInts(curve);
    const int n = in[0];
    for (int j = 0; j < n; j++) {
      const int k = forward ? j : n - 1 - j;
      looseCurve(m, in[2 + 3 * k], o, tol, forward == (in[3 + 3 * k] != 0), depth + 1, out, status);
    }
    return;
  }
  Status st;
  const std::unique_ptr<Curve> c = makeCurve(m, curve, st);
  if (!c || c->dim() != 3) {
    status = worse(status, c ? Status::invalidModel : st);
    return;
  }
  const CurveDomain d = c->domain();
  if (!std::isfinite(d.range.lo) || !std::isfinite(d.range.hi) || !(d.range.hi > d.range.lo)) {
    status = worse(status, Status::unsupported);
    return;
  }
  const CurveGeom g(*c);
  const Criteria k{o.deflection, o.angle, o.maxSpacing, refinementFloor(tol, o.deflection)};
  std::vector<Vec3> pts;
  for (double t : sample(g, d.range.lo, d.range.hi, d.period > 0, k, st)) pts.push_back(g.at(t));
  status = worse(status, st);
  if (!forward) std::reverse(pts.begin(), pts.end());
  out.push_back(std::move(pts));
}

} // namespace

std::vector<std::vector<Vec3>> sampleLooseCurve(const Model& m, int curve, const EdgeOptions& o, double tol,
  Status& status) {
  std::vector<std::vector<Vec3>> out;
  status = Status::ok;
  if (curve < 0 || curve >= m.curves()) {
    status = Status::invalidModel;
    return out;
  }
  looseCurve(m, curve, o, tol, true, 0, out, status);
  return out;
}

namespace {

/** x shifted by a whole number of periods to be nearest `to` (period 0: unchanged). */
/**
 * A projected p-curve for meshing within this times the deflection of its feet, where the curve allows. cad-heal's
 * MESH_FIT (curves.ts) mirrors it, fitting the traces healing stores (which replace this projection) the same way; a
 * test there checks they're equal.
 */
constexpr double kMeshTolerance = 0.05;
/**
 * A use whose curve is farther off its face's surface than both this many edge tolerances and this many deflections
 * fails: without a p-curve by the projection's measure (projectMissing), no placing it by inversion; with one by its
 * placed samples' (computeCoedge).
 */
constexpr double kOffSurfaceTolerances = 100, kOffSurfaceDeflections = 10;
/** Uses' curve ends at a junction this fraction of their distance to its vertex apart, or nearer, meet there. */
constexpr double kOwnJunction = 0.1;

double nearest(double x, double to, double period) {
  return period > 0 ? x + std::round((to - x) / period) * period : x;
}

} // namespace

struct EdgeMesh::Impl {
  const Model& m;
  EdgeOptions o;
  double tol;
  int nModel = 0;
  ProjectionCounts projections;
  /** The edges' samples in all. */
  size_t sampleCount() const {
    size_t n = 0;
    for (const Edge& E : edges) n += E.s.t.size();
    return n;
  }
  TraceCounts traces;
  std::vector<TraceFallback> traceFallbacks;

  struct Edge {
    std::unique_ptr<Curve> curve;   // its 3D curve, or the p-curve it's sampled through
    std::unique_ptr<Geom> geom;
    bool closed = false;
    int start = -1, end = -1;       // vertices (model edges)
    double spacing = kInf;
    std::vector<int> coedges;
    // A pseudo-edge's: its face, the cut's fixed coordinate (dim 1 - free) and its end points.
    int face = -1, free = 1;
    double fixed = 0;
    Vec3 ends[2];
    // A model edge with no 3D curve: sampled through its first use's p-curve (on `face`), that use's range if the
    // edge has none.
    bool pcurveOnly = false;
    Range useRange{NAN, NAN};
    EdgeSamples s;
  };
  struct Coedge {
    std::unique_ptr<Curve> pcurve;
    int face = -1;
    bool ambiguous[2] = {false, false};  // by inversion and wholly on a seam in u (v): its side in question
    bool pcurveOff = false;              // its p-curve parameterized otherwise than its edge's curve: by inversion
    bool projected = false;              // its p-curve projected from its edge's curve (the model gives none)
    double projectedTol = 0;             // the 3D distance its projection was made within
    bool loose = false;                  // projected at its edge's tolerance, not the tight one (EdgeMesh::loosen)
    int counted = -1;                    // a projected use's bucket in ProjectionCounts (0 withinMesh, 1 pastTight)
    bool atVertex[2] = {false, false};   // a projected use's vertices' feet (its edge's start, end), where found
    Vec2 vertexUv[2];
    std::map<double, SurfaceInversion> inverted;  // by edge parameter: each sample inverted once
    double givenMiss = 0;                // a given p-curve used: its inside samples' largest distance from their points
    double offSurface = 0;               // its curve this far off its face's surface (FaceBoundary::offSurface)
    double healedTol = 0;                // its given p-curve healing's projection, within this (readAnalysis)
    CoedgeSamples s;
  };
  struct Crossing {
    int edge = -1;   // the sample's edge and parameter (found again by parameter after splits), or -1: the pole
    double t = 0;
  };
  struct Face {
    std::unique_ptr<Surface> s;
    SurfaceDomain dom;
    double period[2] = {0, 0}, lo[2] = {0, 0};
    std::vector<Singularity> sing;
    double spacing = kInf;
    int polePerPeriod = kMinPolePoints;
    // The cut, where its loops wind: the period's direction d, the fixed value, the pseudo-edge, the loops it joins
    // (loop rows; -1 for the pole), where it crosses them, the pole's singularity. A leaning cut's shear: its d value
    // at the other coordinate y is cut + shear (y - shearAt) (0: an iso-line).
    int cutDir = -1, pseudo = -1, loopA = -1, loopB = -1, pole = -1;
    double cut = 0, shear = 0, shearAt = 0;
    Crossing cross[2];
    bool againstSense = false;  // a loop of it runs against its sense (Chain::againstSense)
    Status status = Status::ok;
    // A face with no edge loops: its surface's natural extent (makeNatural), its cuts' pseudo-edges: along
    // the periodic direction's cut (sphere-like: from pole to pole) and, periodic both ways, along the other's too;
    // the cuts' values; the poles at the low and high ends of the other direction (sphere-like).
    enum class Natural { none, sphere, torus, rect } natural = Natural::none;
    // Its edge loops all holes (none winding, each against the face's sense in (u, v)): the natural extent is their
    // outer loop (face()).
    bool holesOnly = false;
    int natDir = 0, natPseudo[2] = {-1, -1}, natPole[2] = {-1, -1};
    double natAt[2] = {0, 0};
    // A B-spline's whole knot rectangle (Natural::rect), counterclockwise from (u0, v0): its sides bottom (v = v0),
    // right (u = u1), top (v = v1), left (u = u0), each a pseudo-edge along it (natSide) or a pole row (natSidePole);
    // a periodic direction's two sides across it the one pseudo-edge (the cut), its range from the cut a period on.
    int natSide[4] = {-1, -1, -1, -1}, natSidePole[4] = {-1, -1, -1, -1};
    double natBox[4] = {0, 0, 0, 0};  // u0, u1, v0, v1
    /** Why the status isn't ok (FaceBoundary::cause). */
    const char* why = nullptr;
  };
  std::vector<Edge> edges;
  std::vector<Coedge> coedges;
  std::vector<int> prevUse, nextUse;  // by coedge: the bounding uses before and after it in its loop (-1: none)
  /** (face row, vertex) where the face's boundary touches itself: its loops' junctions there two or more. */
  std::set<std::pair<int, int>> pinches;
  std::vector<Face> faces;
  std::vector<char> dropPole;  // per face, EdgeMesh::dropPoleUses asked
  /** Each vertex's feet on each face it's used on, searched once (key (vertex << 32) | face row). */
  mutable EndSearchCache endFeet;

  /** The tolerances edges and faces are judged by (cad-geom's tolerance.h, as the face API's). */
  Tolerances tols;
  /**
   * Per edge and per vertex: why healing's tolerance growth put it past repair (readAnalysis), else empty; and its
   * tolerance healing started from and grew it to.
   */
  std::vector<std::string> edgePast, vertexPast;
  std::vector<double> edgePastFrom, edgePastTo, vertexPastFrom, vertexPastTo;

  /**
   * The analysis's healed p-curves (each use's healedTol: its trace row's tol, else its edge's) and its edges and
   * vertices past repair, by their rows (an analysis's tables are its model's rows); nothing where a column's length
   * isn't its table's. The tolerance named is healing's start, max(the source's where it gave one, the analysis's
   * uncertainty), and the model's, grown.
   */
  void readAnalysis(const cba_view* v) {
    auto u8 = [&](int k) { return static_cast<const uint8_t*>(v[k].data); };
    auto f64 = [&](int k) { return static_cast<const double*>(v[k].data); };
    const double floor = v[CBA_ANALYSIS_UNCERTAINTY].count ? f64(CBA_ANALYSIS_UNCERTAINTY)[0] : 0;
    auto start = [&](double given) { return std::isfinite(given) ? std::fmax(given, floor) : floor; };
    auto say = [](const char* what, uint32_t id, double from, double to) {
      char b[160];
      std::snprintf(b, sizeof b, "%s (#%u) whose tolerance healing grew from %.3g to %.3g mm, past repair", what, id,
        from, to);
      return std::string(b);
    };
    if (static_cast<int>(v[CBA_COEDGE_PCURVE_FROM].count) == m.coedges()) {
      for (int c = 0; c < m.coedges(); c++)
        if (u8(CBA_COEDGE_PCURVE_FROM)[c] == CBA_PROVENANCE_HEALED && coedges[c].pcurve)
          coedges[c].healedTol = tols.edge(m.coedgeEdge(c));
      const auto* tc = static_cast<const int32_t*>(v[CBA_TRACE_COEDGE].data);
      if (v[CBA_TRACE_TOL].count == v[CBA_TRACE_COEDGE].count)
        for (uint32_t r = 0; r < v[CBA_TRACE_COEDGE].count; r++) {
          const int c = tc[r];
          const double t = f64(CBA_TRACE_TOL)[r];
          if (c >= 0 && c < m.coedges() && coedges[c].healedTol > 0 && t > 0 && std::isfinite(t))
            coedges[c].healedTol = t;
        }
    }
    edgePast.assign(m.edges(), {}), vertexPast.assign(m.vertices(), {});
    edgePastFrom.assign(m.edges(), 0), edgePastTo.assign(m.edges(), 0);
    vertexPastFrom.assign(m.vertices(), 0), vertexPastTo.assign(m.vertices(), 0);
    if (static_cast<int>(v[CBA_EDGE_TOLERANCE_ERROR].count) == m.edges() &&
      v[CBA_EDGE_GIVEN_TOLERANCE].count == v[CBA_EDGE_TOLERANCE_ERROR].count)
      for (int e = 0; e < m.edges(); e++)
        if (u8(CBA_EDGE_TOLERANCE_ERROR)[e]) {
          edgePastFrom[e] = start(f64(CBA_EDGE_GIVEN_TOLERANCE)[e]), edgePastTo[e] = tols.edge(e);
          edgePast[e] = say("an edge", m.u32(CBR_EDGE_ID)[e], edgePastFrom[e], edgePastTo[e]);
        }
    if (static_cast<int>(v[CBA_VERTEX_TOLERANCE_ERROR].count) == m.vertices() &&
      v[CBA_VERTEX_GIVEN_TOLERANCE].count == v[CBA_VERTEX_TOLERANCE_ERROR].count)
      for (int i = 0; i < m.vertices(); i++)
        if (u8(CBA_VERTEX_TOLERANCE_ERROR)[i]) {
          vertexPastFrom[i] = start(f64(CBA_VERTEX_GIVEN_TOLERANCE)[i]);
          const double grown = m.f64(CBR_VERTEX_TOLERANCE)[i];
          vertexPastTo[i] = std::isfinite(grown) ? std::fmax(grown, tols.part()) : tols.part();
          vertexPast[i] = say("a vertex", m.u32(CBR_VERTEX_ID)[i], vertexPastFrom[i], vertexPastTo[i]);
        }
  }

  Impl(const Model& model, const EdgeOptions& options) : m(model), o(options), tols(model) {
    tol = tols.part();
  }

  Criteria criteria(double spacing) const {
    return {o.deflection, o.angle, std::min(spacing, o.maxSpacing), refinementFloor(tol, o.deflection)};
  }
  double coedgeRange(int c, int j) const { return m.f64(CBR_COEDGE_RANGE)[2 * c + j]; }

  /** A point in a face's (u, v) at the surface: S(uv). */
  Vec3 surfaceAt(int f, Vec2 uv) const {
    SurfacePoint p;
    faces[f].s->eval(uv.x, uv.y, 0, p);
    return p.p;
  }
  /**
   * The foot of p on face f's surface near `start` (cadgeom::localFoot): start itself unless it converged within
   * `radius` of S(start) in 3D.
   */
  /**
   * Whether edge e has a use whose curve lies far off its face's surface (past offSurfaceLimit), or healing grew its
   * tolerance past repair (judged by its grown tolerance, it would never be): its samples kept as they are, neither
   * respaced nor split (each new one inverted globally, a quarter second each on bug29979 #174483's 200 mm line, for
   * a mesh no finer where it matters: it follows the curve that far off anyway).
   */
  bool farOff(int e) const {
    if (e < static_cast<int>(edgePast.size()) && !edgePast[e].empty()) return true;
    const double limit = offSurfaceLimit(tols.edge(e), o.deflection);
    for (int c : edges[e].coedges)
      if (coedges[c].offSurface > limit) return true;
    return false;
  }

  Vec2 localFoot(int f, Vec3 p, Vec2 start, double radius) const {
    const Face& F = faces[f];
    SurfacePoint q;
    if (F.s->eval(start.x, start.y, 0, q) != Status::ok) return start;
    const LocalFoot r = cadgeom::localFoot(*F.s, p, start);
    return r.status == Status::ok && norm(r.point - q.p) <= radius ? r.uv : start;
  }

  /**
   * The foot of p on face f's surface continued from `start` (the sample before's), by cadgeom::localFoot: true
   * where it converged, the foot and its distance out.
   */
  bool localTrace(int f, Vec3 p, Vec2 start, Vec2& foot, double& distance) const {
    if (o.localFootForTests) return o.localFootForTests(f, p, start, foot, distance);
    const LocalFoot r = cadgeom::localFoot(*faces[f].s, p, start);
    if (r.status != Status::ok) return false;
    foot = r.uv, distance = r.distance;
    return true;
  }

  /**
   * Face f's loops' folds repaired (FaceBoundary::foldsRepaired), counted: each point whose (u, v) corner with its
   * neighbours is convex (the loops counterclockwise) while its 3D turn about S_u x S_v there is the other way, both
   * past rounding, its (u, v) onto their chord at its share of their 3D distance where the surface is within the
   * face's tolerance of its 3D point, and from there a step towards that point where it keeps the turn its 3D one.
   * Not judged where a neighbour is within rounding of it in 3D. One pass in loop order, each point judged with its
   * neighbours as they stand.
   */
  int repairFolds(int f, std::vector<std::vector<BoundaryPoint>>& loops) const {
    const Face& F = faces[f];
    const double within = tols.face(f);
    int n = 0;
    for (auto& L : loops) {
      const size_t k = L.size();
      if (k < 3) continue;
      for (size_t i = 0; i < k; i++) {
        const BoundaryPoint &A = L[(i + k - 1) % k], &C = L[(i + 1) % k];
        BoundaryPoint& B = L[i];
        if (B.kind == BoundaryPoint::poleLine) continue;
        // (Nor beside a pole line: there the point is the pole's in 3D but for the tolerance, its corner with the line
        // a parameterization's, and S_u x S_v, a hair from zero, no turn's measure. A sample doubled across the line,
        // its copies at the line's ends, would be moved off it onto chords that cross: OCC5099 #14343 face #9710.)
        if (A.kind == BoundaryPoint::poleLine || C.kind == BoundaryPoint::poleLine) continue;
        const Vec2 ab = B.uv - A.uv, bc = C.uv - B.uv;
        const double s2 = ab.x * bc.y - ab.y * bc.x;
        if (!(s2 > 1e-12 * norm(ab) * norm(bc))) continue;
        SurfacePoint q;
        if (F.s->eval(B.uv.x, B.uv.y, 1, q) != Status::ok) continue;
        const Vec3 nn = cross(q.du, q.dv);
        if (!(norm(nn) > 0)) continue;
        const double l1 = norm(B.point - A.point), l2 = norm(C.point - B.point);
        // (A turn against a point within rounding of it is no fold: a sample at a pole beside its pole line's first
        // point, one 3D point but for 1e-12, whose repair would put it onto that point's (u, v). Not the tolerance:
        // a fold's neighbours can be within it, cornerFold's 0.0085 at 0.01.)
        const double rounding = 1e-9 * (1 + norm(B.point));
        if (!(l1 > rounding && l2 > rounding)) continue;
        const double s3 = dot(cross(B.point - A.point, C.point - B.point), (1 / norm(nn)) * nn);
        if (!(s3 < -1e-9 * l1 * l2)) continue;
        Vec2 to = A.uv + (l1 / (l1 + l2)) * (C.uv - A.uv);
        SurfacePoint r;
        if (F.s->eval(to.x, to.y, 1, r) != Status::ok || !(norm(r.p - B.point) <= within)) continue;
        // From the chord, one Gauss-Newton step towards the 3D point, not held to the range (its feet were clamped
        // there): its turn then as the 3D point's, where that step evaluates, keeps within the tolerance and agrees.
        const Vec3 e = B.point - r.p;
        const double a = dot(r.du, r.du), b = dot(r.du, r.dv), c = dot(r.dv, r.dv), det = a * c - b * b;
        if (det > 1e-12 * a * c && a > 0) {
          const double gu = dot(e, r.du), gv = dot(e, r.dv);
          const Vec2 step = to + Vec2{(c * gu - b * gv) / det, (a * gv - b * gu) / det};
          const Vec2 ab2 = step - A.uv, bc2 = C.uv - step;
          SurfacePoint w;
          if (F.s->eval(step.x, step.y, 0, w) == Status::ok && norm(w.p - B.point) <= within &&
            ab2.x * bc2.y - ab2.y * bc2.x < 0)
            to = step;
        }
        B.uv = to;
        n++;
      }
    }
    return n;
  }

  /**
   * Face f's loops' spikes repaired, counted: where a loop turns straight back at a point V along one line in (u, v)
   * (its two segments there exactly collinear, the second back over the first), the nearer of V's neighbours lies on
   * V's other segment, the mesher's boundary through its own point (trj7_b1-ec-214 #10's #18168: two vertices 2.2e-5
   * mm apart on its side v = 1, their (u, v) in reversed order). That neighbour P is moved off the line to the face's
   * side of that segment (left, the loops counterclockwise), its 3D point kept, by the least step that leaves the
   * line (1e-3 of its distance from V in (u, v)): where P and V are within the face's tolerance in 3D, the surface at
   * the new (u, v) is within it of P's point (as repairFolds), and neither of P's new segments crosses or touches any
   * other of the loops'.
   */
  int repairSpikes(int f, std::vector<std::vector<BoundaryPoint>>& loops) const {
    const Face& F = faces[f];
    const double within = tols.face(f);
    int n = 0;
    for (auto& L : loops) {
      const size_t k = L.size();
      if (k < 4) continue;
      for (size_t i = 0; i < k; i++) {
        const size_t ia = (i + k - 1) % k, ic = (i + 1) % k;
        const Vec2 A = L[ia].uv, V = L[i].uv, C = L[ic].uv;
        if (cadgeom::orient2d(A, V, C) != 0 || !(dot(V - A, C - V) < 0)) continue;
        // (P: the neighbour nearer V, on V's segment to the other, Q; that segment runs V to Q or Q to V.)
        const bool pa = norm(V - A) < norm(C - V);
        const size_t ip = pa ? ia : ic;
        const Vec2 Q = pa ? C : A;
        BoundaryPoint& P = L[ip];
        if (P.kind == BoundaryPoint::poleLine || !(norm(P.point - L[i].point) <= within)) continue;
        // (The face's side of the segment through P: left of its direction in the loop's order.)
        const Vec2 dir = pa ? Q - V : V - Q;
        const double len = std::hypot(dir.x, dir.y), step = 1e-3 * norm(V - P.uv);
        if (!(len > 0 && step > 0)) continue;
        const Vec2 to = P.uv + (step / len) * Vec2{-dir.y, dir.x};
        SurfacePoint q;
        if (F.s->eval(to.x, to.y, 0, q) != Status::ok || !(norm(q.p - P.point) <= within)) continue;
        // (P's two segments as they'd be, against every segment of the loops but themselves.)
        const Vec2 before = L[(ip + k - 1) % k].uv, after = L[(ip + 1) % k].uv;
        bool clear = true;
        for (const auto& M : loops)
          for (size_t j = 0; j < M.size() && clear; j++) {
            const BoundaryPoint *s0 = &M[j], *s1 = &M[(j + 1) % M.size()];
            if (&M == &L && (j == ip || (j + 1) % k == ip)) continue;
            clear = !segmentsMeet(before, to, s0->uv, s1->uv) && !segmentsMeet(to, after, s0->uv, s1->uv);
          }
        if (!clear) continue;
        P.uv = to;
        n++;
      }
    }
    return n;
  }

  /**
   * repairTouches' move of a run, where no one point can be moved: loop lb's use of one edge (B) at its segment from
   * point ib, beside loop la's use of another (A) at its segment from point ia, the two interleaving in (u, v) over a
   * stretch closer than the chords' sag (a cusp: the loop out along one edge to a vertex and straight back along the
   * other, the two within the tolerance in 3D; LMP1 #172719's #1057813 after splits). From that segment outwards both
   * ways along B: up to a point at one of A's in 3D (their vertex: an anchor, kept, offset 0 there), or to the first
   * point of B left of A's polyline (the face's side, the loops counterclockwise) whose segment outwards meets none of
   * A's (a clean end, kept, offset there the less of half its distance from A's polyline and the run's widest). B's
   * points between are laid on A's polyline in (u, v) at their own feet by 3D distance, made monotone from one end's
   * foot to the other's, and stepped left of it by the offset varying linearly between the ends', their 3D points
   * kept. All or nothing: every moved point of B within `within` of A in 3D, the surface at each new (u, v) within
   * it of its point, and B's new segments meeting none of the loops'.
   */
  bool moveRun(int f, std::vector<std::vector<BoundaryPoint>>& loops, LoopIndex& index, int la, size_t ia,
    int lb, size_t ib, double within) const {
    const Face& F = faces[f];
    std::vector<BoundaryPoint>&LA = loops[la], &LB = loops[lb];
    const size_t ka = LA.size(), kb = LB.size();
    const int ea = LA[(ia + 1) % ka].edgeIndex, eb = LB[(ib + 1) % kb].edgeIndex;
    auto same = [](const Vec3& x, const Vec3& y) { return x.x == y.x && x.y == y.y && x.z == y.z; };
    // (Whether p is one of edge e's samples in 3D: a junction's point carries either edge, so it is tested so.)
    auto sampleOf = [&](int e, const Vec3& p) {
      for (const Vec3& q : edges[e].s.points)
        if (same(q, p)) return true;
      return false;
    };
    // A's polyline: the points carrying edge ea contiguous with ia's segment's end, in loop order, with the point at
    // either end beyond them where it is one of ea's samples (their vertex); and their arc lengths in (u, v).
    std::vector<size_t> chain;  // point indices; segment c from chain[c] to chain[c + 1]
    {
      size_t s = (ia + 1) % ka, c = 0;
      while (c + 1 < ka && LA[(s + ka - 1) % ka].edgeIndex == ea) s = (s + ka - 1) % ka, c++;
      if (c + 1 < ka && sampleOf(ea, LA[(s + ka - 1) % ka].point)) s = (s + ka - 1) % ka;
      chain.push_back(s);
      size_t j = (s + 1) % ka;
      for (; chain.size() < ka && LA[j].edgeIndex == ea; j = (j + 1) % ka) chain.push_back(j);
      if (chain.size() < ka && sampleOf(ea, LA[j].point)) chain.push_back(j);
    }
    if (chain.size() < 2) return false;
    std::vector<double> at(chain.size(), 0);
    for (size_t c = 1; c < chain.size(); c++) at[c] = at[c - 1] + norm(LA[chain[c]].uv - LA[chain[c - 1]].uv);
    // (A point of A's polyline: its arc length in (u, v), q's distance from it in (u, v), which side of A q lies
    // (orient2d's sign).)
    struct Foot {
      double s = 0, d = kInf;
      int side = 0;
    };
    // (q's foot: the nearest in (u, v); with p3, q's 3D point, the nearest by 3D distance, at that segment's fraction
    // in (u, v), as a run's points and its ends are placed. The (u, v) metric can be far from the surface's: on a
    // sliver a unit of u spans the face's length and one of v its width, so the nearest in (u, v) can lie along the
    // length, its surface point past the tolerance from q's (LMP1 #1039840).)
    auto foot = [&](Vec2 q, const Vec3* p3 = nullptr) {
      Foot best;
      double best3 = kInf;
      for (size_t c = 0; c + 1 < chain.size(); c++) {
        const Vec2 a = LA[chain[c]].uv, b = LA[chain[c + 1]].uv, ab = b - a;
        double t;
        if (p3) {
          const Vec3 a3 = LA[chain[c]].point, ab3 = LA[chain[c + 1]].point - a3;
          const double m2 = dot(ab3, ab3);
          t = m2 > 0 ? std::clamp(dot(*p3 - a3, ab3) / m2, 0.0, 1.0) : 0;
          const double d3 = norm(*p3 - (a3 + t * ab3));
          if (!(d3 < best3)) continue;
          best3 = d3;
        } else {
          const double l2 = dot(ab, ab);
          t = l2 > 0 ? std::clamp(dot(q - a, ab) / l2, 0.0, 1.0) : 0;
          if (!(norm(q - (a + t * ab)) < best.d)) continue;
        }
        const double d = norm(q - (a + t * ab)), o = cadgeom::orient2d(a, b, q);
        best = {at[c] + t * (at[c + 1] - at[c]), d, o > 0 ? 1 : o < 0 ? -1 : 0};
      }
      return best;
    };
    auto onChain = [&](Vec2 p, Vec2 q) {
      for (size_t c = 0; c + 1 < chain.size(); c++)
        if (segmentsMeet(p, q, LA[chain[c]].uv, LA[chain[c + 1]].uv)) return true;
      return false;
    };
    auto nearA = [&](const Vec3& p) {
      double best = kInf;
      for (size_t c = 0; c + 1 < chain.size(); c++) {
        const Vec3 a = LA[chain[c]].point, ab = LA[chain[c + 1]].point - a;
        const double l2 = dot(ab, ab), t = l2 > 0 ? std::clamp(dot(p - a, ab) / l2, 0.0, 1.0) : 0;
        best = std::min(best, norm(p - (a + t * ab)));
      }
      return best;
    };
    auto isA = [&](const Vec3& p) { return sampleOf(ea, p); };
    // The ends: walking outwards from ib (backwards) and from ib + 1 (forwards).
    struct End {
      size_t at;
      bool anchor;
      double off = 0;
    };
    std::vector<size_t> run;  // the points moved, in loop order
    auto walk = [&](size_t from, int dir, End& end) {
      std::vector<size_t> got;
      for (size_t c = 0, j = from; c < kb; c++, j = (j + kb + dir) % kb) {
        const BoundaryPoint& q = LB[j];
        if (isA(q.point)) {
          end = {j, true};
          return got;
        }
        if (q.kind != BoundaryPoint::edgeSample && q.kind != BoundaryPoint::vertexPoint) break;
        // (A point of another edge, the junction the walk reaches first, ends it where it is on the face's side.)
        const BoundaryPoint& out = LB[(j + kb + dir) % kb];
        const Foot fq = foot(q.uv);
        const bool other = q.edgeIndex != eb;
        if ((c > 0 || other) && fq.d > 0 && fq.side > 0 && (other || !onChain(q.uv, out.uv))) {
          end = {j, false, 0.5 * fq.d};
          return got;
        }
        if (other || !(nearA(q.point) <= within)) break;
        got.push_back(j);
      }
      end = {kb, false};
      return got;
    };
    End e0{kb, false}, e1{kb, false};
    std::vector<size_t> back = walk(ib, -1, e0), fwd = walk((ib + 1) % kb, 1, e1);
    if (e0.at == kb || e1.at == kb || back.size() + fwd.size() + 2 > kb) return false;
    run.assign(back.rbegin(), back.rend());
    run.insert(run.end(), fwd.begin(), fwd.end());
    if (run.empty()) return false;
    // (Each moved point at its own foot on A's polyline, made monotone from e0's to e1's; the offset at an anchor 0,
    // at a clean end the least of its own distance's half and the run's widest distance from A.)
    const double s0 = foot(LB[e0.at].uv, &LB[e0.at].point).s, s1 = foot(LB[e1.at].uv, &LB[e1.at].point).s;
    const double dir = s1 > s0 ? 1 : -1;
    if (!(s1 != s0)) return false;
    double wide = 0;
    std::vector<double> place(run.size());
    for (size_t r = 0; r < run.size(); r++) {
      const Foot fr = foot(LB[run[r]].uv, &LB[run[r]].point);
      wide = std::max(wide, fr.d), place[r] = fr.s;
    }
    const double step = 1e-9 * std::fabs(s1 - s0);
    double last = s0;
    for (size_t r = 0; r < run.size(); r++) {
      if (dir * (place[r] - last) < step) place[r] = last + dir * step;
      last = place[r];
    }
    if (!(dir * (s1 - last) > 0)) return false;
    const double off0 = e0.anchor ? 0 : std::min(e0.off, wide), off1 = e1.anchor ? 0 : std::min(e1.off, wide);
    std::vector<Vec2> to(run.size());
    for (size_t r = 0; r < run.size(); r++) {
      const double s = place[r], w = (s - s0) / (s1 - s0), off = off0 + w * (off1 - off0);
      size_t c = 0;
      while (c + 2 < chain.size() && at[c + 1] < s) c++;
      const Vec2 a = LA[chain[c]].uv, b = LA[chain[c + 1]].uv, ab = b - a;
      const double l = norm(ab);
      if (!(l > 0)) return false;
      const Vec2 left{-ab.y / l, ab.x / l};
      to[r] = a + ((s - at[c]) / (at[c + 1] - at[c])) * ab + off * left;
      SurfacePoint sp;
      if (F.s->eval(to[r].x, to[r].y, 0, sp) != Status::ok || !(norm(sp.p - LB[run[r]].point) <= within)) return false;
    }
    // (B's new segments, from e0 through the run to e1, against every segment of the loops but those.)
    std::vector<Vec2> path{LB[e0.at].uv};
    path.insert(path.end(), to.begin(), to.end());
    path.push_back(LB[e1.at].uv);
    std::vector<bool> mine(kb, false);
    for (size_t j : run) mine[j] = true;
    for (size_t p = 0; p + 1 < path.size(); p++)
      if (index.any(LoopIndex::box(path[p], path[p + 1]), [&](int l, size_t j) {
        const std::vector<BoundaryPoint>& M = loops[l];
        const size_t j1 = (j + 1) % M.size();
        if (&M == &LB && (mine[j] || mine[j1] || (j == e0.at && j1 == (e0.at + 1) % kb) ||
          (j1 == e1.at && j == (e1.at + kb - 1) % kb)))
          return false;
        return segmentsMeet(path[p], path[p + 1], M[j].uv, M[j1].uv);
      }))
        return false;
    for (size_t r = 0; r < run.size(); r++) index.move(LB, run[r], to[r]);
    return true;
  }

  /**
   * Whether the face is wider than `within` at X (sx the surface there, p the 3D point at X): no segment of its loops
   * (index) of an edge but ea and eb, nor a cut's, within `within` of p in 3D. The segments looked for are those whose
   * (u, v) boxes meet X's square of half-width twice `within` over the surface's least stretch at X (the smaller
   * singular value of S_u, S_v; every segment where that's 0), so one nearer in 3D whose (u, v) lies farther, past the
   * surface's linear part, is missed.
   */
  static bool wider(const SurfacePoint& sx, Vec2 X, Vec3 p, double within, const LoopIndex& index,
    const std::vector<std::vector<BoundaryPoint>>& loops, int ea, int eb) {
    const double a = dot(sx.du, sx.du), b = dot(sx.du, sx.dv), c = dot(sx.dv, sx.dv);
    const double least = (a + c) / 2 - std::sqrt((a - c) * (a - c) / 4 + b * b);
    const double r = 2 * within / std::sqrt(std::max(least, 0.0));
    return !index.any({X.x - r, X.x + r, X.y - r, X.y + r}, [&](int l, size_t j) {
      const std::vector<BoundaryPoint>& L = loops[l];
      const BoundaryPoint &s0 = L[j], &s1 = L[(j + 1) % L.size()];
      if (s1.edgeIndex == ea || s1.edgeIndex == eb || s0.kind == BoundaryPoint::pseudoSample ||
        s1.kind == BoundaryPoint::pseudoSample)
        return false;
      const Vec3 d = s1.point - s0.point;
      const double l2 = dot(d, d), t = l2 > 0 ? std::clamp(dot(p - s0.point, d) / l2, 0.0, 1.0) : 0;
      return norm(p - (s0.point + t * d)) <= within;
    });
  }

  /**
   * Face f's loops' touches uncrossed, counted: where two segments of two model edges' uses cross in (u, v) while the
   * curves there stay within the tolerance of each other in 3D (the larger of the face's and the two edges': a moved
   * point is its edge's; their chords' points at the crossing X within it, apart, and each on the face's side of the
   * other: not crossing in 3D), a chord's crossing where the curves only touch (LMP1 #172719's #1057813: two edges
   * leaving a vertex tangent, 3.8e-4 mm apart at their nearest, their chords across each other beside it; no split
   * mends a crossing closer than the chords' sag); and where they cross in 3D too but are one curve by the tolerance
   * where the face is wider than it (LMP1 #172719's #1057813 at the analysis target's samples: the same two edges
   * crossing in 3D 3.5e-4 mm apart, 0.55 mm from their vertex, under a tolerance of 0.137 mm, the face 0.77 mm wide
   * there). One of the four ends, p, is moved along its own segment
   * to just past X towards that segment's other end (1e-3 of its distance from X past it), its 3D point kept: the one
   * nearest X of those where the surface at the new (u, v) is within that tolerance of p's point (as repairFolds) and
   * neither of p's new segments crosses or touches any of the loops' (a crossing where the curves cross, a curl, moves
   * to p's other segment, so stays); where no end will do, a run of one use moved beside the other's (moveRun). Up to
   * four passes, until none is left.
   */
  int repairTouches(int f, std::vector<std::vector<BoundaryPoint>>& loops) const {
    const Face& F = faces[f];
    const double within = tols.face(f);
    int n = 0;
    struct Seg {
      int loop;
      size_t i;  // from point i to i + 1 (cyclically) of its loop
      double lo, hi;  // its u extent
    };
    auto edgeSeg = [&](const std::vector<BoundaryPoint>& L, size_t i) {
      const BoundaryPoint &a = L[i], &b = L[(i + 1) % L.size()];
      auto plain = [](const BoundaryPoint& q) {
        return q.kind == BoundaryPoint::edgeSample || q.kind == BoundaryPoint::vertexPoint;
      };
      return plain(a) && plain(b) && b.edgeIndex >= 0;
    };
    for (int pass = 0; pass < kTouchPasses; pass++) {
      std::vector<Seg> segs;
      for (size_t l = 0; l < loops.size(); l++)
        for (size_t i = 0; i < loops[l].size(); i++) {
          if (loops[l].size() < 3 || !edgeSeg(loops[l], i)) continue;
          const Vec2 a = loops[l][i].uv, b = loops[l][(i + 1) % loops[l].size()].uv;
          segs.push_back({static_cast<int>(l), i, std::min(a.x, b.x), std::max(a.x, b.x)});
        }
      std::sort(segs.begin(), segs.end(), [](const Seg& x, const Seg& y) { return x.lo < y.lo; });
      // (A move leaves the extents stale for the rest of the pass: what they hide, the next pass sees.)
      int moved = 0;
      LoopIndex index(loops);
      TouchPairs pairs(index, loops, segs);
      for (size_t s = 0; s < segs.size(); s++)
        for (size_t t = pairs.first(s); t < segs.size(); t = pairs.next(s, t)) {
          const Seg *S = &segs[s], *T = &segs[t];
          std::vector<BoundaryPoint>&LA = loops[S->loop], &LB = loops[T->loop];
          const size_t a1 = (S->i + 1) % LA.size(), b1 = (T->i + 1) % LB.size();
          if (LA[a1].edgeIndex == LB[b1].edgeIndex) continue;
          const Vec2 A0 = LA[S->i].uv, A1 = LA[a1].uv, B0 = LB[T->i].uv, B1 = LB[b1].uv;
          const double o1 = cadgeom::orient2d(A0, A1, B0), o2 = cadgeom::orient2d(A0, A1, B1);
          const double o3 = cadgeom::orient2d(B0, B1, A0), o4 = cadgeom::orient2d(B0, B1, A1);
          if (!(((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0)))) continue;
          // (X, and each chord's 3D point there.)
          const double sa = o3 / (o3 - o4), sb = o1 / (o1 - o2);
          const Vec2 X = A0 + sa * (A1 - A0);
          const Vec3 pa = LA[S->i].point + sa * (LA[a1].point - LA[S->i].point);
          const Vec3 pb = LB[T->i].point + sb * (LB[b1].point - LB[T->i].point);
          const double near = touchTolerance(f, LA[a1].edgeIndex, LB[b1].edgeIndex);
          if (!(norm(pa - pb) <= near)) continue;
          // (A touch, not a crossing: in 3D the chords at X apart past rounding (kTouchApart), each on the other's
          // side of the face (n x t, n the surface's S_u x S_v, t the chord's direction in its loop's order), as in
          // (u, v) the loops have it; where the curves cross in 3D, or meet at X, it's a crossing, the splits' or a
          // curl's. But not where the two are one curve by the tolerance (`one`): each chord's ends, either side of
          // X, within it of the other chord, so which side either lies on is the tolerance's blur; and only where the
          // face is wider than the tolerance at X: no segment of its boundary but the two edges' (nor a cut's) within
          // it of the chords' point there. Where the tolerance is past the face's width, every crossing on it is one
          // curve by it, and a move it allows turns the face's triangles (trj7 #10's #11657, a sliver 0.06 mm wide
          // under 1 mm, its crossings the splits'). A point then moved only within its own edge's (and the face's)
          // tolerance, not the other's.)
          auto gap = [](const Vec3& p, const Vec3& a, const Vec3& b) {
            const Vec3 ab = b - a;
            const double l2 = dot(ab, ab), t = l2 > 0 ? std::clamp(dot(p - a, ab) / l2, 0.0, 1.0) : 0;
            return norm(p - (a + t * ab));
          };
          SurfacePoint sx;
          if (F.s->eval(X.x, X.y, 1, sx) != Status::ok) continue;
          const Vec3 nx = cross(sx.du, sx.dv), sideA = cross(nx, LA[a1].point - LA[S->i].point);
          const Vec3 sideB = cross(nx, LB[b1].point - LB[T->i].point);
          const double past = kTouchApart * (1 + norm(pa)), la = norm(sideA), lb = norm(sideB);
          const bool touch = la > 0 && lb > 0 && dot(pb - pa, sideA) > past * la && dot(pa - pb, sideB) > past * lb;
          const bool one = !touch && gap(LA[S->i].point, LB[T->i].point, LB[b1].point) <= near &&
            gap(LA[a1].point, LB[T->i].point, LB[b1].point) <= near &&
            gap(LB[T->i].point, LA[S->i].point, LA[a1].point) <= near &&
            gap(LB[b1].point, LA[S->i].point, LA[a1].point) <= near && wider(sx, X, pa, near, index, loops,
              LA[a1].edgeIndex, LB[b1].edgeIndex);
          if (!touch && !one) continue;
          auto reach = [&](int e) { return touch ? near : touchTolerance(f, e, e); };
          // (The ends: loop, index, the other end of its segment; none at the other segment's ends in 3D.)
          struct End {
            std::vector<BoundaryPoint>* L;
            size_t at, partner;
            const Vec3 *o0, *o1;
          };
          const End ends[4] = {{&LA, S->i, a1, &LB[T->i].point, &LB[b1].point},
            {&LA, a1, S->i, &LB[T->i].point, &LB[b1].point}, {&LB, T->i, b1, &LA[S->i].point, &LA[a1].point},
            {&LB, b1, T->i, &LA[S->i].point, &LA[a1].point}};
          int best = -1;
          double bestD = kInf;
          Vec2 bestTo{};
          for (int e = 0; e < 4; e++) {
            std::vector<BoundaryPoint>& L = *ends[e].L;
            const BoundaryPoint &p = L[ends[e].at], &q = L[ends[e].partner];
            auto same = [](const Vec3& x, const Vec3& y) { return x.x == y.x && x.y == y.y && x.z == y.z; };
            if (same(p.point, *ends[e].o0) || same(p.point, *ends[e].o1)) continue;
            const double dp = norm(p.uv - X), dq = norm(q.uv - X);
            if (!(dp > 0 && dq > 0) || !(dp < bestD)) continue;
            const Vec2 to = X + (1e-3 * dp / dq) * (q.uv - X);
            SurfacePoint sp;
            if (F.s->eval(to.x, to.y, 0, sp) != Status::ok || !(norm(sp.p - p.point) <= reach(p.edgeIndex))) continue;
            const size_t k = L.size(), ip = ends[e].at;
            const Vec2 before = L[(ip + k - 1) % k].uv, after = L[(ip + 1) % k].uv;
            const bool clear = !index.any(LoopIndex::box(before, to, after), [&](int m, size_t j) {
              const std::vector<BoundaryPoint>& M = loops[m];
              if (&M == &L && (j == ip || (j + 1) % k == ip)) return false;
              const Vec2 c = M[j].uv, d = M[(j + 1) % M.size()].uv;
              return segmentsMeet(before, to, c, d) || segmentsMeet(to, after, c, d);
            });
            if (clear) best = e, bestD = dp, bestTo = to;
          }
          if (best < 0) {
            // (No one end: B's run, else A's, moved.)
            if (moveRun(f, loops, index, S->loop, S->i, T->loop, T->i, reach(LB[b1].edgeIndex)) ||
              moveRun(f, loops, index, T->loop, T->i, S->loop, S->i, reach(LA[a1].edgeIndex)))
              n++, moved++;
            continue;
          }
          index.move(*ends[best].L, ends[best].at, bestTo);
          n++, moved++;
        }
      if (!moved) break;
    }
    return n;
  }

  /**
   * Coedge c's p-curve at edge parameter t: a t outside the p-curve's own domain (not periodic) by at most 1e-9 of
   * its edge's sampled range's width is clamped onto that domain's end (a range ending a hair past a B-spline's last
   * knot: bug32314 #392624's 1.6e-9; the face API's projection clamps by the same rule), anything farther left to the
   * p-curve, which refuses it.
   */
  Status pcurveAt(int c, double t, CurvePoint& q) const {
    const Coedge& C = coedges[c];
    const CurveDomain D = C.pcurve->domain();
    const EdgeSamples& es = edges[m.coedgeEdge(c)].s;
    const double width = es.t.empty() ? 0 : std::fabs(es.t.back() - es.t.front()), slack = 1e-9 * width;
    if (!(D.period > 0)) {
      if (t < D.range.lo && D.range.lo - t <= slack) t = D.range.lo;
      if (t > D.range.hi && t - D.range.hi <= slack) t = D.range.hi;
    }
    return C.pcurve->eval(t, 0, q);
  }

  /** A model edge's tolerance (Tolerances::edge), 0 for a pseudo-edge or none. */
  double edgeTolerance(int e) const { return e >= 0 && e < nModel ? tols.edge(e) : 0; }

  /**
   * How close two uses of edges e1 and e2 in face f must come in 3D to touch (repairTouches, dropCusps): the larger
   * of the face's tolerance and the two edges', a moved or dropped point being its edge's (the user's decision).
   */
  double touchTolerance(int f, int e1, int e2) const {
    return std::max({tols.face(f), edgeTolerance(e1), edgeTolerance(e2)});
  }

  /** The singularity (pole or apex) at 3D point p, or -1. */
  int poleAt(int f, Vec3 p) const {
    const Face& F = faces[f];
    for (size_t i = 0; i < F.sing.size(); i++)
      if (F.sing[i].kind != Singularity::normalVanishes && norm(F.sing[i].point - p) <= tol)
        return static_cast<int>(i);
    return -1;
  }

  /** invertSurface over the face's domain: the result's (u, v) within the range (callers unwrap). */
  SurfaceInversion invert(int f, Vec3 p, const Vec2* hint) const {
    const Face& F = faces[f];
    return invertSurface(*F.s, p, F.dom.u, F.dom.v, tol, hint);
  }

  /** Vertex v's feet on face f, at the part's tolerance: the end search, once per (vertex, face). */
  const std::vector<EndFoot>& vertexFeet(int v, int f) const {
    return endFeet.feet((uint64_t(uint32_t(v)) << 32) | uint32_t(f), *faces[f].s, m.vertexPoint(v), tol);
  }

  /** A foot's (u, v) copies: its own, a seam's other side, and at a pole the free coordinate's, `free` clamped. */
  static int footCopies(const EndFoot& k, double free, Vec2 out[2]) {
    out[0] = k.uv;
    if (k.kind == EndFoot::Kind::seamPair) return out[1] = k.twin, 2;
    if (k.kind == EndFoot::Kind::pole) (k.poleU ? out[0].x : out[0].y) = std::clamp(free, k.freeLo, k.freeHi);
    return 1;
  }

  /**
   * Vertex v's (u, v) on face f as a use leaving it towards `next` (its next sample) takes it: a unique point as
   * found; else (a seam's two copies, a pole's free coordinate, feet at several points) the copy nearest next's own
   * foot in (u, v), the free coordinate next's. False where the search found none.
   */
  bool vertexFoot(int v, int f, Vec3 next, Vec2& uv) const {
    const std::vector<EndFoot>& feet = vertexFeet(v, f);
    if (feet.empty()) return false;
    uv = feet.front().uv;
    if (feet.size() == 1 && feet.front().kind == EndFoot::Kind::point) return true;
    const SurfaceInversion n = invert(f, next, nullptr);
    if (n.status != Status::ok) return true;
    double best = INFINITY;
    for (const EndFoot& k : feet) {
      Vec2 c[2];
      const int nc = footCopies(k, k.poleU ? n.uv.x : n.uv.y, c);
      for (int i = 0; i < nc; i++)
        if (norm(c[i] - n.uv) < best) best = norm(c[i] - n.uv), uv = c[i];
    }
    return true;
  }

  // ---- edges ----

  /** A model edge's range in its start-to-end order, from what's given or by inversion; false if none can be had. */
  bool edgeRange(int e, Range& r) {
    Edge& E = edges[e];
    r = m.edgeRange(e);
    if (!std::isnan(r.lo) && !std::isnan(r.hi)) return true;
    r = E.useRange;
    if (!std::isnan(r.lo) && !std::isnan(r.hi)) return true;
    const Curve* c = E.curve.get();
    if (!c) return false;
    CurveDomain dom = c->domain();
    bool sense = m.edgeSameSense(e);
    if (E.start < 0 || E.end < 0) {
      r = sense ? dom.range : Range{dom.range.hi, dom.range.lo};
      return std::isfinite(r.lo) && std::isfinite(r.hi);
    }
    double t[2];
    for (int j = 0; j < 2; j++) {
      Vec3 p = j ? m.vertexPoint(E.end) : m.vertexPoint(E.start);
      double vt = m.f64(CBR_VERTEX_TOLERANCE)[j ? E.end : E.start];
      double tl = std::max(tol, std::isfinite(vt) ? vt : 0.0);
      Range search = dom.range;
      if (E.pcurveOnly) {
        // The vertex's (u, v) on the use's surface, then its parameter on the p-curve: of its feet's copies (a
        // seam's two sides), the one the p-curve passes nearest. At a pole, whatever the free coordinate
        // inversion gives (the p-curve's own end there isn't known yet).
        const std::vector<EndFoot>& feet = vertexFeet(j ? E.end : E.start, E.face);
        CurveInversion ci;
        ci.status = Status::noConvergence;
        for (const EndFoot& k : feet) {
          Vec2 uv[2];
          const int nc = footCopies(k, k.poleU ? k.uv.x : k.uv.y, uv);
          for (int i = 0; i < nc; i++) {
            CurveInversion a = invertCurve(*c, {uv[i].x, uv[i].y, 0}, search, tl);
            if (a.status == Status::ok && a.certainty != Certainty::none &&
              (ci.status != Status::ok || a.distance < ci.distance))
              ci = std::move(a);
          }
        }
        if (ci.status != Status::ok) return false;
        t[j] = ci.t;
        continue;
      }
      CurveInversion ci = invertCurve(*c, p, search, tl);
      if (ci.status != Status::ok || ci.certainty == Certainty::none) return false;
      t[j] = ci.t;
    }
    if (E.closed) {
      if (dom.period > 0) t[1] = t[0] + (sense ? dom.period : -dom.period);
      else t[0] = sense ? dom.range.lo : dom.range.hi, t[1] = sense ? dom.range.hi : dom.range.lo;
    } else if (dom.period > 0) {
      if (sense && t[1] <= t[0]) t[1] += dom.period;
      if (!sense && t[1] >= t[0]) t[1] -= dom.period;
    } else if (sense != (t[1] > t[0])) {
      // Against what sameSense says: on a curve that closes without a period (a closed B-spline), a vertex at its
      // junction is either end, so the end that runs the edge the way sameSense says; otherwise the vertices' order
      // stands, the flag wrong (as cad-brep's edgeParams has it).
      Vec3 a = E.geom->at(dom.range.lo), b = E.geom->at(dom.range.hi);
      if (std::isfinite(dom.range.lo) && std::isfinite(dom.range.hi) && norm(a - b) <= tol) {
        auto atEnd = [&](int v) {
          Vec3 q = m.vertexPoint(v);
          return norm(q - a) <= tol || norm(q - b) <= tol;
        };
        if (atEnd(E.end)) t[1] = sense ? dom.range.hi : dom.range.lo;
        else if (atEnd(E.start)) t[0] = sense ? dom.range.lo : dom.range.hi;
      }
    }
    r = {t[0], t[1]};
    return true;
  }

  /** An edge's points at its parameters: the vertices' (or a pseudo-edge's ends') exactly at the ends. */
  void points(int e) {
    Edge& E = edges[e];
    std::vector<Vec3>& p = E.s.points;
    p.clear();
    for (double t : E.s.t) p.push_back(E.geom->at(t));
    if (p.empty()) return;
    if (e >= nModel) {
      p.front() = E.ends[0], p.back() = E.ends[1];
    } else if (E.start >= 0 && E.end >= 0) {
      p.front() = m.vertexPoint(E.start), p.back() = m.vertexPoint(E.end);
    }
  }

  void sampleModelEdge(int e) {
    Edge& E = edges[e];
    Range r;
    if (!E.geom) {
      E.s.status = worse(E.s.status, Status::unsupported);
      return;
    }
    if (!edgeRange(e, r) || !(r.lo != r.hi)) {
      E.s.status = Status::invalidModel;
      return;
    }
    Status st;
    E.s.t = sample(*E.geom, r.lo, r.hi, E.closed, criteria(E.spacing), st);
    E.s.status = st;
    points(e);
    dropNearEnds(e, {});
  }

  /**
   * Edge e's inside samples within the smaller of the part's tolerance and a tenth of the deflection of either end in
   * 3D dropped (but those in `keep`: a crease's exact ones, a cut's crossings): by the model's tolerance they're the
   * vertex, and beside a vertex whose feet are clamped onto a side of the face's box one can reverse the loop there in
   * (u, v) (LMP1 #1044101: a sliver turned, its span frozen). From the edge, so every use loses it and the faces stay
   * conforming.
   * Not the tolerance alone: a coarse one (LMP1's 0.11, past the deflection) would drop detail the faces need there
   * (failed 313 -> 716 over 656 parts); nor the refinement floor: the angle samples small arcs finer than that, and
   * a pole's sample can lie within it.
   */
  void dropNearEnds(int e, const std::vector<double>& keep) {
    Edge& E = edges[e];
    const size_t n = E.s.points.size();
    if (n < 3 || E.s.t.size() != n) return;
    const Vec3 a = E.s.points.front(), b = E.s.points.back();
    const double within = std::fmin(tol, 0.1 * o.deflection);
    std::vector<double> t{E.s.t.front()};
    std::vector<Vec3> p{a};
    for (size_t i = 1; i + 1 < n; i++) {
      if ((norm(E.s.points[i] - a) <= within || norm(E.s.points[i] - b) <= within)
        && std::find(keep.begin(), keep.end(), E.s.t[i]) == keep.end())
        continue;
      t.push_back(E.s.t[i]), p.push_back(E.s.points[i]);
    }
    t.push_back(E.s.t.back()), p.push_back(b);
    E.s.t = std::move(t), E.s.points = std::move(p);
  }

  /**
   * Face f's corners where a curve comes into a vertex beside its neighbour and crosses it there within the tolerance
   * (LMP1 #172995's #1073191: a B-spline nearly tangent to a straight edge, 0.0056 past it 0.15 from their vertex,
   * the tolerance 0.0508; the curve itself, not its chords, so finer sampling doesn't help): while a segment of one
   * use near the junction crosses one of the other's in (u, v), the inside sample nearest the vertex that lies within
   * the tolerance of the other's curve in 3D (touchTolerance) and outside the corner's wedge is dropped from its edge,
   * where the chord bridging it stays within the deflection of it. By the tolerance it is on the other edge. The
   * wedge: from the vertex towards each use's first sample past the tolerance of the other, the face's way between
   * them; within the crossing both uses' samples lie within the tolerance of each other, and only those outside it put
   * the boundary across (a straight edge's lie on its own direction: dropping them mends nothing). From the edge, so
   * every use loses it; its uses placed again. True where any went.
   */
  bool dropCusps(int f) {
    constexpr int kNear = 8, kRounds = 8;
    const Face& F = faces[f];
    if (!F.s) return false;
    bool any = false;
    for (int i = 0; i < m.faceLoopCount(f); i++) {
      const int l = m.faceFirstLoop(f) + i;
      if (m.loopKind(l) != CBR_LOOP_EDGE) continue;
      const std::vector<int> cs = bounding(l);
      const int K = static_cast<int>(cs.size());
      if (K < 2) continue;
      for (int k = 0; k < K; k++) {
        const int ca = cs[k], cb = cs[(k + 1) % K];
        if (junctionPole(f, ca) >= 0) continue;
        for (int round = 0; round < kRounds; round++) {
          const CoedgeSamples &A = coedges[ca].s, &B = coedges[cb].s;
          const int na = static_cast<int>(A.uv.size()), nb = static_cast<int>(B.uv.size());
          if (na < 2 || nb < 2 || A.index.size() != A.uv.size() || B.index.size() != B.uv.size()) break;
          const int ea = m.coedgeEdge(ca), eb = m.coedgeEdge(cb);
          // (Within a touch's tolerance: a dropped sample is taken as on the other edge.)
          const double within = touchTolerance(f, ea, eb);
          Vec2 sh = A.uv.back() - B.uv.front();
          for (int d = 0; d < 2; d++)
            if (F.period[d] > 0) (d ? sh.y : sh.x) = std::round((d ? sh.y : sh.x) / F.period[d]) * F.period[d];
            else (d ? sh.y : sh.x) = 0;
          // (A's points from the junction back, B's from it on.)
          auto a = [&](int j) { return A.uv[na - 1 - j]; };
          auto b = [&](int j) { return B.uv[j] + sh; };
          auto crosses = [](Vec2 p, Vec2 q, Vec2 r, Vec2 s2) {
            auto o2 = [](Vec2 x, Vec2 y, Vec2 z) { return (y.x - x.x) * (z.y - x.y) - (y.y - x.y) * (z.x - x.x); };
            const double d1 = o2(p, q, r), d2 = o2(p, q, s2), d3 = o2(r, s2, p), d4 = o2(r, s2, q);
            return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
          };
          bool crossing = false;
          for (int ia = 0; ia < std::min(kNear, na - 1) && !crossing; ia++)
            for (int jb = 0; jb < std::min(kNear, nb - 1) && !crossing; jb++)
              if (!(ia == 0 && jb == 0)) crossing = crosses(a(ia), a(ia + 1), b(jb), b(jb + 1));
          if (!crossing) break;
          auto pointA = [&](int j) { return edges[ea].s.points[A.index[na - 1 - j]]; };
          auto pointB = [&](int j) { return edges[eb].s.points[B.index[j]]; };
          // The other use's curve near the junction: each span between its samples there evaluated at kSub points
          // (its chords alone sag by up to the deflection, which can be far past the tolerance: bicycle #15243's
          // edge #152974 by 0.0045 against its 0.0018, the curves 8e-5 apart), as a polyline.
          auto tA = [&](int j) { return edges[ea].s.t[A.index[na - 1 - j]]; };
          auto tB = [&](int j) { return edges[eb].s.t[B.index[j]]; };
          auto near = [&](Vec3 x, bool ofA) {
            constexpr int kSub = 16;
            const Edge& O = edges[ofA ? eb : ea];
            double best = kInf;
            const int n = ofA ? std::min(kNear + 1, nb) : std::min(kNear + 1, na);
            for (int j = 0; j + 1 < n; j++) {
              const double t0 = ofA ? tB(j) : tA(j), t1 = ofA ? tB(j + 1) : tA(j + 1);
              Vec3 p = ofA ? pointB(j) : pointA(j);
              for (int k = 1; k <= kSub; k++) {
                const Vec3 q = k == kSub || !O.geom ? (ofA ? pointB(j + 1) : pointA(j + 1))
                  : O.geom->at(t0 + (t1 - t0) * k / kSub);
                const Vec3 pq = q - p;
                const double l2 = dot(pq, pq), t = l2 > 0 ? std::clamp(dot(x - p, pq) / l2, 0.0, 1.0) : 0;
                best = std::fmin(best, norm(x - (p + t * pq)));
                p = q;
                if (!O.geom) break;
              }
            }
            return best;
          };
          // The wedge's sides: towards each use's first sample past `within` of the other (else its last near one).
          const Vec2 V = a(0);
          auto side = [&](bool ofA) {
            const int n = std::min(kNear, (ofA ? na : nb) - 1);
            for (int j = 1; j <= n; j++)
              if (near(ofA ? pointA(j) : pointB(j), ofA) > within) return (ofA ? a(j) : b(j)) - V;
            return (ofA ? a(n) : b(n)) - V;
          };
          // (The angle from x to y counterclockwise, in [0, 2 pi).)
          auto turn = [](Vec2 x, Vec2 y) {
            const double t = std::atan2(x.x * y.y - x.y * y.x, x.x * y.x + x.y * y.y);
            return t < 0 ? t + 2 * M_PI : t;
          };
          const Vec2 dA = side(true), dB = side(false);
          // (The face on the loop's left where its sense is true: from B's side counterclockwise to A's.)
          const bool sense = m.faceSameSense(f);
          const double wedge = sense ? turn(dB, dA) : turn(dA, dB);
          auto outside = [&](Vec2 q) { return (sense ? turn(dB, q - V) : turn(dA, q - V)) > wedge * (1 + 1e-9); };
          // Candidates nearest the vertex first, either side: an inside sample of its edge within `within` of the
          // other, outside the wedge.
          int dropE = -1, dropI = -1;
          for (int j = 1; j <= kNear && dropE < 0; j++)
            for (bool ofA : {true, false}) {
              const int n = ofA ? na : nb;
              if (j >= n - 1 || dropE >= 0) continue;
              const int e = ofA ? ea : eb, idx = ofA ? A.index[na - 1 - j] : B.index[j];
              const int ns = static_cast<int>(edges[e].s.points.size());
              if (idx <= 0 || idx >= ns - 1) continue;
              const Vec3 x = edges[e].s.points[idx];
              if (near(x, ofA) > within || !outside(ofA ? a(j) : b(j))) continue;
              const Vec3 p = edges[e].s.points[idx - 1], q = edges[e].s.points[idx + 1], pq = q - p;
              const double l2 = dot(pq, pq), t = l2 > 0 ? std::clamp(dot(x - p, pq) / l2, 0.0, 1.0) : 0;
              if (norm(x - (p + t * pq)) > o.deflection) continue;
              dropE = e, dropI = idx;
            }
          if (dropE < 0) break;
          Edge& E = edges[dropE];
          E.s.t.erase(E.s.t.begin() + dropI);
          E.s.points.erase(E.s.points.begin() + dropI);
          for (int c : E.coedges) computeCoedge(c);
          any = true;
        }
      }
    }
    return any;
  }

  /**
   * Edge e's inside samples whose use's (u, v) steps back along a side of its face's (u, v) range that it runs on (u,
   * or v, at a bound that doesn't wrap: its feet clamped there, the curve past the surface), against that run's
   * direction, dropped from the edge where the chord bridging each block of them is within the deflection of their
   * points: the curve itself wanders along the side there (its true feet do: LMP1 #1054461's edge #543108, 2.3e-4 in
   * u along v = 1), so the loop reverses on one line, and in 3D the boundary zigzags (a repair of the (u, v) alone
   * leaves facets turned). From the edge, so every use loses them; its uses placed again. True where any went.
   */
  bool dropReversals(int e) {
    Edge& E = edges[e];
    const size_t n = E.s.points.size();
    if (n < 4) return false;
    std::vector<char> drop(n, 0);
    for (int c : E.coedges) {
      const Coedge& C = coedges[c];
      if (C.face < 0 || !faces[C.face].s) continue;
      const Face& F = faces[C.face];
      const CoedgeSamples& cs = C.s;
      if (cs.uv.size() != cs.index.size()) continue;
      for (int d = 0; d < 2; d++) {
        if (F.period[d] > 0) continue;
        const Range side = d == 0 ? F.dom.u : F.dom.v;
        for (const double bound : {side.lo, side.hi}) {
          auto on = [&](size_t j) { return (d == 0 ? cs.uv[j].x : cs.uv[j].y) == bound; };
          auto free = [&](size_t j) { return d == 0 ? cs.uv[j].y : cs.uv[j].x; };
          for (size_t i = 0; i < cs.uv.size();) {
            if (!on(i)) {
              i++;
              continue;
            }
            size_t j = i;
            while (j + 1 < cs.uv.size() && on(j + 1)) j++;
            if (j - i >= 2) {
              const double dir = free(j) > free(i) ? 1 : -1;
              size_t a = i;
              for (size_t b = i + 1; b <= j; b++) {
                if (dir * (free(b) - free(a)) > 0) a = b;
                else if (cs.index[b] > 0 && static_cast<size_t>(cs.index[b]) + 1 < n) drop[cs.index[b]] = 1;
              }
            }
            i = j + 1;
          }
        }
      }
    }
    // And anywhere, a sample whose use's two steps are antiparallel in (u, v): the loop back on its own line (a
    // meridian beside a pole, LMP1 #1063478's edge #563292, its sample 1 nearer the pole than its vertex).
    for (int c : E.coedges) {
      const CoedgeSamples& cs = coedges[c].s;
      if (cs.uv.size() != cs.index.size()) continue;
      for (size_t j = 1; j + 1 < cs.uv.size(); j++) {
        const Vec2 ab = cs.uv[j] - cs.uv[j - 1], bc = cs.uv[j + 1] - cs.uv[j];
        const double la = std::hypot(ab.x, ab.y), lb = std::hypot(bc.x, bc.y);
        if (!(la > 0 && lb > 0) || std::fabs(ab.x * bc.y - ab.y * bc.x) > 1e-9 * la * lb || dot(ab, bc) >= 0) continue;
        if (cs.index[j] > 0 && static_cast<size_t>(cs.index[j]) + 1 < n) drop[cs.index[j]] = 1;
      }
    }
    // And two consecutive samples where the edge's own polyline turns back past 90 degrees in 3D, the two turns
    // opposite ways, a Z: the curve folds back on itself (rpbp's edge #22464, 0.005 mm long), its polyline crossing
    // itself, and each face meshes the fold's pocket, the two faces' triangles back to back on the same three points.
    // A single turn (a V) crosses nothing, and is where a vertex lies off its curve's end: dropped, the split rounds
    // would add it back each round. Two turns the same way are a coarse arc's (a closed edge in 3 spans).
    std::vector<char> back(n, 0);
    for (size_t k = 1; k + 1 < n; k++)
      back[k] = dot(E.s.points[k] - E.s.points[k - 1], E.s.points[k + 1] - E.s.points[k]) < 0;
    for (size_t k = 1; k + 2 < n; k++) {
      if (!back[k] || !back[k + 1]) continue;
      const Vec3 a = E.s.points[k] - E.s.points[k - 1], b = E.s.points[k + 1] - E.s.points[k];
      const Vec3 c = E.s.points[k + 2] - E.s.points[k + 1];
      if (dot(cross(a, b), cross(b, c)) <= 0) drop[k] = drop[k + 1] = 1;
    }
    // Each block of them kept where the chord bridging it strays past the deflection from any of their points.
    bool any = false;
    for (size_t k = 1; k + 1 < n;) {
      if (!drop[k]) {
        k++;
        continue;
      }
      size_t j = k;
      while (j + 1 < n - 1 && drop[j + 1]) j++;
      const Vec3 A = E.s.points[k - 1], B = E.s.points[j + 1], AB = B - A;
      const double l2 = dot(AB, AB);
      bool ok = true;
      for (size_t i = k; i <= j && ok; i++) {
        const double x = l2 > 0 ? std::clamp(dot(E.s.points[i] - A, AB) / l2, 0.0, 1.0) : 0;
        ok = norm(E.s.points[i] - (A + x * AB)) <= o.deflection;
      }
      if (!ok)
        for (size_t i = k; i <= j; i++) drop[i] = 0;
      any = any || ok;
      k = j + 1;
    }
    if (!any) return false;
    std::vector<double> t;
    std::vector<Vec3> p;
    for (size_t i = 0; i < n; i++)
      if (!drop[i]) t.push_back(E.s.t[i]), p.push_back(E.s.points[i]);
    E.s.t = std::move(t), E.s.points = std::move(p);
    for (int c : E.coedges) computeCoedge(c);
    return true;
  }

  // ---- coedges ----

  /** A use's curve's end in 3D at its start (else end) in its loop's direction; false where its edge has no samples. */
  bool useCurveEnd(int c, bool start, Vec3& P) const {
    const Edge& E = edges[m.coedgeEdge(c)];
    if (E.s.t.empty()) return false;
    const bool atEdgeStart = start != (m.coedgeOrientation(c) == CBR_ORIENTATION_REVERSED);
    const double t = atEdgeStart ? E.s.t.front() : E.s.t.back();
    P = E.geom ? E.geom->at(t) : atEdgeStart ? E.s.points.front() : E.s.points.back();
    return true;
  }

  /**
   * Whether the junction at a use's start (else end) keeps its two uses' own (u, v) ends, not their vertex's foot:
   * where their curves meet each other away from the vertex, their ends nearer each other than kOwnJunction x either's
   * distance to it, one of those past the tolerance. A vertex merging curve ends farther apart than the tolerance
   * (trj3_s1-al-214 #6704's #574, a strip's two corners 1.0001 apart at a tolerance of 1) has one foot, and every end
   * snapped to it would take the strip's other corner there too, the sides crossing. Curves ending apart (LMP1
   * #172974's #1072413, 0.27 apart at 0.56 from the vertex) meet at the foot: the junction keeps one point, the
   * other use's first span would run from its own end. Decided by the junction, so both its uses decide alike.
   */
  bool ownJunctionEnds(int c, bool start) const {
    const int other = start ? prevUse[c] : nextUse[c];
    if (other < 0) return false;
    const Edge& E = edges[m.coedgeEdge(c)];
    const bool atEdgeStart = start != (m.coedgeOrientation(c) == CBR_ORIENTATION_REVERSED);
    const Vec3 V = atEdgeStart ? E.s.points.front() : E.s.points.back();
    Vec3 P, Q;
    if (!useCurveEnd(c, start, P) || !useCurveEnd(other, !start, Q)) return false;
    const double dp = norm(P - V), dq = norm(Q - V);
    return std::fmax(dp, dq) > tol && norm(P - Q) < kOwnJunction * std::fmin(dp, dq);
  }

  void computeCoedge(int c) {
    Coedge& C = coedges[c];
    Edge& E = edges[m.coedgeEdge(c)];
    CoedgeSamples& s = C.s;
    s = {};
    C.ambiguous[0] = C.ambiguous[1] = false;
    if (E.s.t.empty() || C.face < 0 || !faces[C.face].s) {
      s.status = E.s.t.empty() ? E.s.status : Status::unsupported;
      return;
    }
    const Face& F = faces[C.face];
    int n = static_cast<int>(E.s.t.size());
    bool reversed = m.coedgeOrientation(c) == CBR_ORIENTATION_REVERSED;
    for (int i = 0; i < n; i++) s.index.push_back(reversed ? n - 1 - i : i);
    s.status = Status::ok;
    std::vector<char> singular(n, 0), seam[2] = {std::vector<char>(n, 0), std::vector<char>(n, 0)};
    // Through the p-curve at the edge's parameters, where it lands on the edge's points: a p-curve parameterized
    // otherwise (against Part 42: its own range, a B-spline fitted to a circle) leaves its domain or misses them by
    // more than 100 x the tolerance, and is used only to seed inversion.
    std::vector<Vec2> seeds;
    C.pcurveOff = false;
    if (C.pcurve) {
      double et = m.f64(CBR_EDGE_TOLERANCE)[m.coedgeEdge(c)];
      double miss = 100 * std::max(tol, std::isfinite(et) ? et : 0.0);
      // (A projected one's feet miss its points by as much as the projection was made within: a far-off curve's by
      // its distance, bug29979 #174483's up to 263 mm, each sample else inverted globally, 0.5 s each.)
      if (C.projected) miss = std::fmax(miss, 2 * C.projectedTol);
      for (int i = 0; i < n && !C.pcurveOff; i++) {
        CurvePoint q;
        Status st = pcurveAt(c, E.s.t[s.index[i]], q);
        seeds.push_back({q.p.x, q.p.y});
        // (The ends are the vertices', which may miss the curve themselves: inside samples only.)
        bool end = i == 0 || i == n - 1;
        if (st != Status::ok || (!end && norm(surfaceAt(C.face, seeds.back()) - E.s.points[s.index[i]]) > miss))
          C.pcurveOff = true;
      }
      // And between the samples, at each span's quarters and middle, against the edge's own curve: a use with its
      // ends alone (no inside sample to judge by) or a long span has the p-curve checked there too (pr1db #1317's,
      // a semicircle's p-curve on a collapsed row, one point in 3D, 112 off).
      for (int i = 0; i + 1 < n && !C.pcurveOff && E.geom; i++)
        for (double f : {0.25, 0.5, 0.75}) {
          const double t = E.s.t[s.index[i]] + f * (E.s.t[s.index[i + 1]] - E.s.t[s.index[i]]);
          CurvePoint q;
          if (pcurveAt(c, t, q) != Status::ok || norm(surfaceAt(C.face, {q.p.x, q.p.y}) - E.geom->at(t)) > miss) {
            C.pcurveOff = true;
            break;
          }
        }
      if (!C.pcurveOff) {
        s.fromPcurve = true;
        s.projected = C.projected;
        s.uv = seeds;
        // A projected use's inside samples at their points' feet: the projection is within its tolerance of them,
        // not on them, and at a coarse one (an edge's, LMP1's 0.13) neighbouring samples' (u, v) can fold against
        // their order in 3D (a boundary ear turned over: #1038273's). A local Gauss-Newton from the p-curve's value,
        // kept where it comes nearer within that tolerance of it; not at a pole (its free coordinate arbitrary).
        if (C.projected)
          for (int i = 1; i + 1 < n; i++)
            if (poleAt(C.face, E.s.points[s.index[i]]) < 0)
              s.uv[i] = localFoot(C.face, E.s.points[s.index[i]], s.uv[i], C.projectedTol);
        // A given p-curve the same where it lands farther than the tolerance from a sample's point (accepted within
        // 100 x it): its (u, v) there skewed against the 3D point by up to that, along the surface, which turns thin
        // triangles beside the boundary over (tr9_r1001-ec #11's planes, 0.3-0.4 mm at a tolerance of 0.005).
        C.givenMiss = 0;
        if (!C.projected)
          for (int i = 1; i + 1 < n; i++) {
            const Vec3 P = E.s.points[s.index[i]];
            const double off = norm(surfaceAt(C.face, s.uv[i]) - P);
            C.givenMiss = std::fmax(C.givenMiss, off);
            if (off > tol && poleAt(C.face, P) < 0) s.uv[i] = localFoot(C.face, P, s.uv[i], miss);
          }
        // A given p-curve's ends at a vertex where the face's boundary touches itself (pinches) at the vertex's foot,
        // where that's within the tolerance of them in 3D: the uses meeting there, projected ones at the foot, then
        // one point in (u, v), as the mesher needs (a hole touching its outer loop at its vertex, ec_turbine-A #384's,
        // its p-curve's end 4e-15 from the foot, the two loops' points two and their segments crossing). Not at a pole.
        if (!C.projected && n >= 2 && !pinches.empty())
          for (int i : {0, n - 1}) {
            const int k = s.index[i] == 0 ? 0 : s.index[i] == n - 1 ? 1 : -1;
            const int vertex = k == 0 ? E.start : k == 1 ? E.end : -1;
            if (vertex < 0 || !pinches.count({C.face, vertex})) continue;
            const Vec3 at = E.s.points[s.index[i]];
            if (poleAt(C.face, at) >= 0) continue;
            Vec2 foot;
            if (!vertexFoot(vertex, C.face, E.s.points[s.index[i == 0 ? 1 : n - 2]], foot)) continue;
            const Vec2 v{nearest(foot.x, s.uv[i].x, F.period[0]), nearest(foot.y, s.uv[i].y, F.period[1])};
            if (norm(surfaceAt(C.face, v) - surfaceAt(C.face, s.uv[i])) <= tol) s.uv[i] = v;
          }
        // A projected use's vertices at their feet (the projection is within tol of them, not on them), the copy
        // its own: uses meeting there meet in (u, v), a closed edge's use closes. Not at a junction whose curves
        // meet each other away from the vertex (ownJunctionEnds): its uses' own ends meet as their curves do.
        if (C.projected)
          for (int i : {0, n - 1}) {
            const int k = s.index[i] == 0 ? 0 : s.index[i] == n - 1 ? 1 : -1;
            if (k < 0 || !C.atVertex[k]) continue;
            const Vec2 v{nearest(C.vertexUv[k].x, s.uv[i].x, F.period[0]), nearest(C.vertexUv[k].y, s.uv[i].y,
              F.period[1])};
            if (ownJunctionEnds(c, i == 0)) continue;
            s.uv[i] = v;
          }
      }
    }
    if (!C.pcurve || C.pcurveOff) {
      // The last regular sample's foot, its 3D point and distance: the next inside sample's foot continued from it.
      bool chain = false;
      Vec2 lastUv{};
      Vec3 lastPoint{};
      double lastDistance = 0;
      for (int i = 0; i < n; i++) {
        Vec2 hint = i < static_cast<int>(seeds.size()) ? seeds[i] : i ? s.uv.back() : Vec2{};
        bool hinted = i < static_cast<int>(seeds.size()) || i > 0;
        // (Each sample inverted once: a split round redoes the coedge, its old samples from the cache.)
        double t = E.s.t[s.index[i]];
        const Vec3 P = E.s.points[s.index[i]];
        auto hit = C.inverted.find(t);
        SurfaceInversion si;
        const char* failed = nullptr;
        if (hit != C.inverted.end()) {
          si = hit->second;
        } else if (int p = poleAt(C.face, P); p >= 0) {
          // At a known pole, no search (its feet a continuum: slow to bound): its row, the free coordinate arbitrary
          // (the hint's), filled from a neighbour below.
          const Singularity& g = F.sing[p];
          si.status = Status::ok, si.atSingularity = true, si.foot = g.point;
          si.distance = norm(g.point - E.s.points[s.index[i]]);
          si.uv = g.isoU ? Vec2{g.at, hinted ? hint.y : F.lo[1]} : Vec2{hinted ? hint.x : F.lo[0], g.at};
          si.certainty = Certainty::unique;
        } else {
          // An inside sample after a regular one: its foot continued locally from that one's. Kept where it
          // converged, no farther from the surface than the sample before allows (its distance, the edge's
          // tolerance, or the samples' spacing, whichever is largest) and no farther along it than their 3D
          // distance allows (the surface between the two feet within twice that of the step): else, and at the
          // ends, the global search.
          bool local = false;
          if (chain && i + 1 < n && i > 0) {
            Vec2 foot;
            double d;
            const double step = norm(P - lastPoint);
            if (!localTrace(C.face, P, lastUv, foot, d)) {
              failed = "the local step didn't converge";
            } else if (step > 1e-9 * (1 + norm(P)) &&
              norm(surfaceAt(C.face, foot) - surfaceAt(C.face, lastUv)) <= 0.01 * step) {
              // (Stuck where it started while its point moved on: whatever the tolerance allows, a foot that didn't
              // follow, trj3_s1-al-214 #6704's at a C0 knot, a 1 mm tolerance keeping it.)
              failed = "the local foot didn't move while its point did";
            } else if (d > std::max({2 * lastDistance, tols.edge(m.coedgeEdge(c)), tol, 0.5 * step})) {
              failed = "the local foot farther from the surface than the sample before";
            } else if (norm(surfaceAt(C.face, foot) - surfaceAt(C.face, lastUv)) >
              2 * (step + lastDistance + d) + tol) {
              failed = "the local foot jumped along the surface";
            } else {
              si.status = Status::ok, si.uv = foot, si.distance = d, si.foot = surfaceAt(C.face, foot);
              si.certainty = Certainty::unique;
              // On a seam as the global search judges it (cad-geom's invertSurface): the foot within the tolerance of
              // the seam's line at its other coordinate. Not by its parameter: a foot continued by Newton is off the
              // seam by its rounding there (pr1db #1339's 2.06e-12 at a period of 2), which left a seam use
              // unrecognized and the loop's other uses a period away.
              for (int dd = 0; dd < 2; dd++) {
                if (!(F.period[dd] > 0)) continue;
                const double lo = dd ? F.dom.v.lo : F.dom.u.lo;
                const Vec2 at = dd ? Vec2{foot.x, lo} : Vec2{lo, foot.y};
                (dd ? si.onSeamV : si.onSeamU) = norm(surfaceAt(C.face, at) - si.foot) <= tol;
              }
              local = true;
              traces.local++;
            }
          }
          if (!local) {
            si = invert(C.face, P, hinted ? &hint : nullptr);
            traces.global++;
            if (failed) traceFallbacks.push_back({c, t, si.distance, failed});
          }
        }
        if (hit == C.inverted.end()) C.inverted.emplace(t, si);
        if (!si.atSingularity && si.status == Status::ok) chain = true, lastUv = si.uv, lastPoint = P,
          lastDistance = si.distance;
        s.status = worse(s.status, si.status);
        s.uv.push_back(si.uv);
        singular[i] = si.atSingularity;
        seam[0][i] = si.onSeamU, seam[1][i] = si.onSeamV;
      }
      // Wholly on a seam, and running along it (its other coordinate varying: an edge shorter than the tolerance
      // across the seam is within it at both ends but isn't a seam use).
      for (int d = 0; d < 2; d++) {
        if (!(F.period[d] > 0)) continue;
        bool all = true, any = false;
        double lo = INFINITY, hi = -INFINITY;
        for (int i = 0; i < n; i++)
          if (!singular[i]) {
            all = all && seam[d][i], any = true;
            double w = d ? s.uv[i].x : s.uv[i].y;
            lo = std::min(lo, w), hi = std::max(hi, w);
          }
        Range other = d ? F.dom.u : F.dom.v;
        double scale = std::isfinite(other.hi - other.lo) ? other.hi - other.lo : 1;
        C.ambiguous[d] = all && any && hi - lo > 1e-9 * scale;
      }
    }
    // A given p-curve's use: how far its curve is off the face's surface, at its inside samples each point's distance
    // from the surface at the (u, v) it was placed at (the p-curve's, moved to its foot where it missed, or its
    // inversion), an upper bound on the distance. Placed however far: the face's triangles follow the curve that far
    // off (bm2 #9's edges, 3.6 to 4.15 mm), its face's record says so (FaceBoundary::offSurface).
    if (!C.projected && s.status == Status::ok) {
      double off = 0;
      for (int i = 1; i + 1 < n; i++)
        if (poleAt(C.face, E.s.points[s.index[i]]) < 0)
          off = std::fmax(off, norm(surfaceAt(C.face, s.uv[i]) - E.s.points[s.index[i]]));
      C.offSurface = off;
    }
    // At a pole the free coordinate is arbitrary: the nearest regular sample's, along the coedge. A projected use's
    // samples too, at a pole by their points: an edge within the tolerance of an apex has its p-curve's value there
    // from across it, half a turn round (LMP1's spindle tori), and its loop then winds round the period.
    if (s.fromPcurve && s.projected)
      for (int i = 0; i < n; i++) singular[i] = poleAt(C.face, E.s.points[s.index[i]]) >= 0;
    if (!s.fromPcurve || s.projected)
      for (int i = 0; i < n; i++) {
        if (!singular[i]) continue;
        int j = -1;
        for (int k = 1; k < n && j < 0; k++) {
          if (i + k < n && !singular[i + k]) j = i + k;
          else if (i - k >= 0 && !singular[i - k]) j = i - k;
        }
        int p = poleAt(C.face, E.s.points[s.index[i]]);
        if (j >= 0 && p >= 0) {
          int fr = F.sing[p].isoU ? 1 : 0;
          (fr == 0 ? s.uv[i].x : s.uv[i].y) = fr == 0 ? s.uv[j].x : s.uv[j].y;
        }
      }
    // Continuous along periodic directions: each sample the copy nearest the one before. A step over a quarter
    // period goes through its span's middle instead (the p-curve's there, else its inversion), each half then
    // nearest: two samples half a period apart (a semicircle's ends alone) are a tie that rounding settles either
    // way, and the loop then winds round the period where it doesn't, or runs round the other half.
    for (int i = 1; i < n; i++) {
      Vec2 mid{NAN, NAN};
      for (int d = 0; d < 2; d++) {
        const double P = F.period[d], before = d ? s.uv[i - 1].y : s.uv[i - 1].x;
        double& x = d ? s.uv[i].y : s.uv[i].x;
        x = nearest(x, before, P);
        if (!(P > 0) || !(std::fabs(x - before) > 0.25 * P) || !E.geom) continue;
        if (std::isnan(mid.x)) {
          const double tm = 0.5 * (E.s.t[s.index[i - 1]] + E.s.t[s.index[i]]);
          CurvePoint q;
          if (s.fromPcurve && pcurveAt(c, tm, q) == Status::ok) mid = {q.p.x, q.p.y};
          else mid = invert(C.face, E.geom->at(tm), &s.uv[i - 1]).uv;
        }
        x = nearest(x, nearest(d ? mid.y : mid.x, before, P), P);
      }
    }
    if (!s.fromPcurve || s.projected) throughPoles(c);
    for (size_t i = 0; i < s.uv.size(); i++)
      s.gap = std::fmax(s.gap, norm(surfaceAt(C.face, s.uv[i]) - E.s.points[s.index[i]]));
  }

  /**
   * Which way a jump along pole p runs in face f, its other coordinate's values `mean` on average: the face to its
   * left (its sense true), so along a pole at the top of the other coordinate towards -u (+v for a pole line in v),
   * at the bottom the other way.
   */
  double jumpSignAt(int f, int p, double mean) const {
    const Face& F = faces[f];
    return poleJumpSign(F.sing[p].isoU, F.sing[p].at, mean, m.faceSameSense(f));
  }

  /**
   * A coedge by inversion through a pole between its ends (a meridian over a sphere's pole): its sample there twice,
   * at the free coordinate on each side, the jump between them the way the face lies (jumpSignAt), the samples after
   * shifted to follow; chain() fills the pole line between the two.
   */
  void throughPoles(int c) {
    Coedge& C = coedges[c];
    CoedgeSamples& s = C.s;
    const Face& F = faces[C.face];
    const Edge& E = edges[m.coedgeEdge(c)];
    for (size_t i = 1; i + 1 < s.uv.size(); i++) {
      // (At the pole by the surface at its (u, v), as its foot is: an edge a little off its surface misses the pole.)
      int p = poleAt(C.face, E.s.points[s.index[i]]);
      if (p < 0) p = poleAt(C.face, surfaceAt(C.face, s.uv[i]));
      if (p < 0 || s.index[i - 1] == s.index[i]) continue;
      int fr = F.sing[p].isoU ? 1 : 0, other = 1 - fr;
      double P = F.period[fr];
      if (!(P > 0)) continue;
      auto at = [&](Vec2& q) -> double& { return fr ? q.y : q.x; };
      double mean = 0;
      for (const Vec2& q : s.uv) mean += other ? q.y : q.x;
      mean /= static_cast<double>(s.uv.size());
      double before = at(s.uv[i - 1]), after = at(s.uv[i + 1]), sg = jumpSignAt(C.face, p, mean);
      double delta = std::fmod((after - before) * sg, P);
      if (delta < 0) delta += P;
      if (delta < 1e-9 * P || delta > P - 1e-9 * P) continue;
      double to = before + sg * delta, shift = to - after;
      Vec2 a = s.uv[i], b = s.uv[i];
      at(a) = before, at(b) = to;
      for (size_t j = i + 1; j < s.uv.size(); j++) at(s.uv[j]) += shift;
      s.uv[i] = a;
      s.uv.insert(s.uv.begin() + static_cast<long>(i) + 1, b);
      s.index.insert(s.index.begin() + static_cast<long>(i) + 1, s.index[i]);
      i++;
    }
  }

  /**
   * A span that passes over a pole between its samples (its free coordinate jumping by over a quarter period from
   * one to the next: an edge a little off its surface whose foot is at the pole somewhere inside the span) gets a
   * sample at its point nearest the pole where that point's foot is the pole, so its loop crosses the pole line
   * there the face's way (throughPoles), not by whichever unwrapping of the jump is nearer, which flips with where
   * the samples fall.
   */
  void samplePoleCrossings() {
    std::vector<std::vector<double>> add(edges.size());
    for (int c = 0; c < m.coedges(); c++) {
      const Coedge& C = coedges[c];
      const CoedgeSamples& s = C.s;
      if (C.face < 0 || !faces[C.face].s || (s.fromPcurve && !s.projected) || s.uv.size() < 2) continue;
      const Face& F = faces[C.face];
      const Edge& E = edges[m.coedgeEdge(c)];
      if (!E.geom) continue;
      for (size_t i = 0; i + 1 < s.uv.size(); i++) {
        if (s.index[i] == s.index[i + 1]) continue;
        for (const Singularity& g : F.sing) {
          if (g.kind == Singularity::normalVanishes) continue;
          int fr = g.isoU ? 1 : 0;
          double P = F.period[fr];
          double jump = std::fabs(fr ? s.uv[i + 1].y - s.uv[i].y : s.uv[i + 1].x - s.uv[i].x);
          if (!(P > 0) || jump <= 0.25 * P) continue;
          // The point nearest the pole: golden section on the distance (one minimum near a pole).
          double a = E.s.t[s.index[i]], b = E.s.t[s.index[i + 1]];
          const double r = 0.5 * (std::sqrt(5.0) - 1);
          double x1 = b - r * (b - a), x2 = a + r * (b - a);
          double f1 = norm(E.geom->at(x1) - g.point), f2 = norm(E.geom->at(x2) - g.point);
          for (int it = 0; it < 80; it++) {
            if (f1 < f2) b = x2, x2 = x1, f2 = f1, x1 = b - r * (b - a), f1 = norm(E.geom->at(x1) - g.point);
            else a = x1, x1 = x2, f1 = f2, x2 = a + r * (b - a), f2 = norm(E.geom->at(x2) - g.point);
          }
          double t = 0.5 * (a + b);
          SurfaceInversion si = invert(C.face, E.geom->at(t), &s.uv[i]);
          if (si.status == Status::ok && poleAt(C.face, surfaceAt(C.face, si.uv)) >= 0)
            add[m.coedgeEdge(c)].push_back(t);
        }
      }
    }
    for (size_t e = 0; e < add.size(); e++) {
      if (add[e].empty()) continue;
      Edge& E = edges[e];
      bool up = E.s.t.back() > E.s.t.front();
      for (double t : add[e]) {
        size_t j = 0;
        while (j + 1 < E.s.t.size() && (up ? E.s.t[j + 1] < t : E.s.t[j + 1] > t)) j++;
        if (j + 1 >= E.s.t.size() || E.s.t[j] == t || E.s.t[j + 1] == t) continue;
        E.s.t.insert(E.s.t.begin() + static_cast<long>(j) + 1, t);
        E.s.points.insert(E.s.points.begin() + static_cast<long>(j) + 1, E.geom->at(t));
      }
      for (int c : E.coedges) computeCoedge(c);
    }
  }

  /**
   * Each use without a p-curve whose edge has a 3D curve: its curve projected onto the face's surface over the
   * edge's samples' range, within kMeshTolerance x the deflection where the curve allows, else at the edge's
   * tolerance (tols.edge, as the face API's), from and to its vertices' feet, the seam copy the use takes; where a
   * projection is ok, its p-curve, and each pole it passes through (a pole piece's parameter) a sample of the edge,
   * so the use's sample there is doubled across the pole line (throughPoles). Else by inversion. Counted in
   * `projections`. Only with EdgeOptions::projectMissingPcurves; and, whatever it says, with placeHealedPcurves each
   * use whose given p-curve healing projected (healedTol) marked projected at that tolerance, its ends at its
   * vertices' feet.
   */
  void projectMissing() {
    for (int c = 0; c < m.coedges(); c++) projectUse(c);
  }

  /** projectMissing's for one use, c. */
  void projectUse(int c) {
    Coedge& C = coedges[c];
    const int e = m.coedgeEdge(c);
    Edge& E = edges[e];
    // (A p-curve healing projected: placed as this code's own are, at its tolerance, its ends at its vertices'
    // feet.)
    const bool healed = C.pcurve && C.healedTol > 0 && o.placeHealedPcurves;
    if ((C.pcurve && !healed) || C.face < 0 || !faces[C.face].s || E.s.t.size() < 2) return;
    if (!healed && (!o.projectMissingPcurves || !E.curve || E.pcurveOnly)) return;
    const double t0 = E.s.t.front(), t1 = E.s.t.back();
    if (!(t0 != t1)) return;
    // Its ends at its vertices' feet (each vertex searched once per face, the copy a use takes by its next
    // sample's side: vertexFoot), so uses meeting at a vertex meet in (u, v) and a closed edge closes; not at a
    // pole (its free coordinate the projection's, by continuation).
    PcurveEnds ends;
    const bool up = t1 > t0;
    for (int k = 0; k < 2; k++) {
      // (k: the edge's start, end; the projection's range runs low to high.)
      const Vec3 at = k == 0 ? E.s.points.front() : E.s.points.back();
      C.atVertex[k] = false;
      if (poleAt(C.face, at) >= 0) continue;
      const int vertex = k == 0 ? E.start : E.end;
      const size_t np = E.s.points.size();
      const Vec3 next = np < 2 ? at : k == 0 ? E.s.points[1] : E.s.points[np - 2];
      Vec2 uv;
      if (vertex >= 0) {
        if (!vertexFoot(vertex, C.face, next, uv)) continue;
      } else {
        const SurfaceInversion si = invert(C.face, at, nullptr);
        if (si.status != Status::ok) continue;
        uv = si.uv;
      }
      C.atVertex[k] = true, C.vertexUv[k] = uv;
      const bool low = (k == 0) == up;
      (low ? ends.hasStart : ends.hasEnd) = true;
      (low ? ends.start : ends.end) = uv;
    }
    if (healed) {
      C.projected = true, C.projectedTol = C.healedTol;
      return;
    }
    const PcurveSource source{&m, m.edgeCurve(e), m.faceSurface(C.face)};
    // Judged against the mesh: within kMeshTolerance x the deflection where the curve allows (a p-curve within
    // the model's tolerance but farther from its feet than that has the mesh chase the difference), else at the
    // edge's tolerance (the curve that far off its surface), else by inversion.
    const Range r{std::min(t0, t1), std::max(t0, t1)};
    const double edgeTol = tols.edge(e), tight = std::min(edgeTol, kMeshTolerance * o.deflection);
    // (The tight attempt is fitted at the tight tolerance but ok within the edge's: a curve off its surface by more
    // than the tight tolerance gets a p-curve as near its feet as the tight one, not one fitted at the edge's
    // tolerance, which slides along the surface by up to that. Where the edge's tolerance follows, withinTolOnly
    // stops it where the curve is plainly farther than that, before the fit, a failed attempt's cost.)
    // (A loose use, EdgeMesh::loosen's, fitted at the edge's tolerance alone, as a curve farther than the tight one
    // is otherwise: its p-curve smoother, as near its feet as that allows.)
    Pcurve p;
    bool ok = false;
    double madeAt = tight;
    if (!C.loose || !(tight < edgeTol)) {
      p = projectCurve(*E.curve, r, *faces[C.face].s, tight, &ends, &source, tight < edgeTol, edgeTol);
      ok = p.status == Status::ok && !p.pieces.empty();
      madeAt = ok ? std::fmax(tight, p.error) : tight;
    }
    if (!ok && tight < edgeTol) {
      p = projectCurve(*E.curve, r, *faces[C.face].s, edgeTol, &ends, &source);
      ok = p.status == Status::ok && !p.pieces.empty();
      madeAt = edgeTol;
    }
    // (A use projected again, EdgeMesh::loosen's, leaves the bucket it was counted in: only a projected one is.)
    int* const bucket[2] = {&projections.withinMesh, &projections.pastTight};
    if (C.counted >= 0) (*bucket[C.counted])--, C.counted = -1;
    if (ok) C.counted = madeAt > tight ? 1 : 0, (*bucket[C.counted])++;
    // (A curve far off the surface, by the projection's measure, is placed on its feet's p-curve where the
    // projection gives one: inverting each of its samples, a global search each, finds only that it is far off
    // (bug29979 #174483's edge #417105, 200 mm off face #279826's B-spline, 730 samples at 0.5 s each). Within
    // this, by inversion: a sloppy model's edges placed nearer their own points.)
    C.offSurface = p.offSurface;
    if (!ok && p.status == Status::invalidModel &&
      p.offSurface > std::max(kOffSurfaceTolerances * edgeTol, kOffSurfaceDeflections * o.deflection)) {
      if (!p.pieces.empty()) {
        ok = true;
        madeAt = p.offSurface;
        projections.farOff++;
      }
    }
    if (!ok) {
      projections.byInversion++;
      return;
    }
    // The use runs start to end forward, end to start reversed.
    const bool back = m.coedgeOrientation(c) == CBR_ORIENTATION_REVERSED;
    const bool twin = (p.seamU || p.seamV) && seamUseTakesTwin(p, back ? t0 > t1 : t1 > t0, m.faceSameSense(C.face));
    std::vector<double> poles;
    for (const PcurvePiece& q : p.pieces)
      if (q.poleLine) poles.push_back(q.t.lo);
    C.pcurve = std::make_unique<ProjectedCurve>(std::move(p), twin, faces[C.face].dom);
    C.projected = true;
    C.projectedTol = madeAt;
    for (double t : poles)
      if (t > std::min(t0, t1) && t < std::max(t0, t1)) insertSample(e, t);
  }

  /** The coedge's (u, v) at edge parameter t (p-curve, else inversion seeded by `hint`). */
  Vec2 coedgeUv(int c, double t, Vec2 hint) const {
    const Coedge& C = coedges[c];
    if (C.pcurve && !C.pcurveOff) {
      CurvePoint q;
      pcurveAt(c, t, q);
      return {q.p.x, q.p.y};
    }
    return invert(C.face, edges[m.coedgeEdge(c)].geom->at(t), &hint).uv;
  }

  /**
   * t inserted into edge e's samples in order (an existing one within a millionth of its span used instead, or within
   * `near` of its point in 3D): the sample's parameter, which callers must keep (a reused one isn't t).
   */
  double insertSample(int e, double t, double near = 0) {
    Edge& E = edges[e];
    std::vector<double>& ts = E.s.t;
    bool up = ts.back() > ts.front();
    size_t i = 0;
    while (i + 1 < ts.size() && (up ? ts[i + 1] < t : ts[i + 1] > t)) i++;
    double span = std::fabs(ts[i + 1] - ts[i]);
    if (std::fabs(t - ts[i]) <= 1e-6 * span) return ts[i];
    if (std::fabs(ts[i + 1] - t) <= 1e-6 * span) return ts[i + 1];
    if (near > 0) {
      const Vec3 p = E.geom->at(t);
      const double a = norm(p - E.s.points[i]), b = norm(p - E.s.points[i + 1]);
      if (a <= near || b <= near) return a <= b ? ts[i] : ts[i + 1];
    }
    ts.insert(ts.begin() + static_cast<long>(i) + 1, t);
    E.s.points.insert(E.s.points.begin() + static_cast<long>(i) + 1, E.geom->at(t));
    return t;
  }

  // ---- faces ----

  struct Chain {
    std::vector<BoundaryPoint> pts;  // the last the first's junction again (shifted by the winding)
    int winding[2] = {0, 0};
    Status status = Status::ok;
    std::vector<int> owner;  // per point: the coedge (-1: a pole fill)
    SenseLoop sense;  // the loop as sense.h's faceLoopSense reads it (its uses and joints)
  };

  /** The coedge's points as BoundaryPoints, shifted. */
  void coedgePoints(int c, Vec2 shift, std::vector<BoundaryPoint>& out, std::vector<int>& owner, size_t from) const {
    const CoedgeSamples& s = coedges[c].s;
    int e = m.coedgeEdge(c);
    for (size_t i = from; i < s.uv.size(); i++) {
      // A sample twice (throughPoles): the pole line between its copies.
      if (i > from && s.index[i] == s.index[i - 1])
        if (int p = poleAt(coedges[c].face, surfaceAt(coedges[c].face, s.uv[i])); p >= 0)
          poleFill(coedges[c].face, p, s.uv[i - 1] + shift, s.uv[i] + shift, out, owner);
      out.push_back({BoundaryPoint::edgeSample, s.uv[i] + shift, e, s.index[i], edges[e].s.points[s.index[i]]});
      owner.push_back(c);
    }
  }

  /** Points along pole line p from a to b (both excluded), kPolePerPeriod-ish per period. */
  void poleFill(int f, int p, Vec2 a, Vec2 b, std::vector<BoundaryPoint>& out, std::vector<int>& owner) const {
    const Face& F = faces[f];
    int fr = F.sing[p].isoU ? 1 : 0;
    double da = fr == 0 ? b.x - a.x : b.y - a.y, P = F.period[fr] > 0 ? F.period[fr] : 2 * M_PI;
    int n = std::max(1, static_cast<int>(std::ceil(std::fabs(da) / P * F.polePerPeriod)));
    for (int k = 1; k < n; k++) {
      double f01 = static_cast<double>(k) / n;
      Vec2 q = fr == 0 ? Vec2{a.x + f01 * da, F.sing[p].at} : Vec2{F.sing[p].at, a.y + f01 * da};
      out.push_back({BoundaryPoint::poleLine, q, -1, -1, F.sing[p].point});
      owner.push_back(-1);
    }
  }

  /** The junction's pole (the 3D point of coedge c's end), or -1. */
  int junctionPole(int f, int c) const {
    const CoedgeSamples& s = coedges[c].s;
    return s.index.empty() ? -1 : poleAt(f, edges[m.coedgeEdge(c)].s.points[s.index.back()]);
  }

  /**
   * The loop's uses as sense.h's loopSense reads them: each coedge's samples as its p-curve gives them, as the face
   * API's (loopSense unrolls the loop itself; chain()'s placement would differ from the face API's across a joint at a
   * pole), on a seam by seamOf (the part's tolerance, as the face API's: not the projection's own flag, whose
   * tolerance differs).
   */
  std::vector<SenseUse> senseUses(int f, const std::vector<int>& cs, const std::vector<SensePole>& poles) const {
    const Face& F = faces[f];
    std::vector<SenseUse> out;
    for (size_t k = 0; k < cs.size(); k++) {
      const int c = cs[k];
      const Coedge& C = coedges[c];
      SenseUse u{C.s.uv, m.coedgeEdge(c), -1};
      u.seam = seamOf(*F.s, F.dom, u.pts, poles, tol);
      out.push_back(std::move(u));
    }
    return out;
  }

  /** The joints after each of the loop's uses for loopSense: at a pole by junctionPole, on its line by onPoleLine. */
  std::vector<SenseJoint> senseJoints(int f, const std::vector<int>& cs, const std::vector<SensePole>& poles) const {
    const size_t K = cs.size();
    std::vector<SenseJoint> out(K);
    for (size_t k = 0; k < K; k++) {
      const int p = junctionPole(f, cs[k]);
      out[k].pole = p;
      if (p < 0) continue;
      const SensePole& g = poles[static_cast<size_t>(p)];
      const Vec2 a = coedges[cs[k]].s.uv.back(), b = coedges[cs[(k + 1) % K]].s.uv.front();
      out[k].exact = onPoleLine(g.isoU ? a.x : a.y, g.at, g.span) && onPoleLine(g.isoU ? b.x : b.y, g.at, g.span);
    }
    return out;
  }

  /** The face's singularities as loopSense's poles (junctionPole's indices). */
  std::vector<SensePole> sensePoles(int f) const {
    std::vector<SensePole> out;
    const Face& F = faces[f];
    for (const Singularity& g : F.sing)
      out.push_back({g.isoU, g.at, g.isoU ? F.dom.u.hi - F.dom.u.lo : F.dom.v.hi - F.dom.v.lo});
    return out;
  }

  /**
   * An edge loop's chain in (u, v): its coedges shifted by periods to join (across a pole by the side the face lies
   * on), seam uses found by inversion placed by a regular junction, pole jumps filled.
   */
  /**
   * `all`, where given, the loop's uses with those left out of cs (wholly at a pole): a run of them with given p-curves
   * between two of cs says how far along the pole the jump between those runs (their p-curves' extent), where the
   * nearest copy would be none (a seam of two edges either side of a pole edge along the row: trj3_s1-al #6704's #52).
   */
  Chain chain(int f, const std::vector<int>& cs, const std::vector<int>* all = nullptr) const {
    const Face& F = faces[f];
    Chain ch;
    int K = static_cast<int>(cs.size());
    if (!K) return ch;
    // Per coedge of cs, the (u, v) extent of the uses left out just before it, each by its given p-curve (NaN: none, or
    // one without a given p-curve among them).
    std::vector<Vec2> leftOut(K, Vec2{NAN, NAN});
    if (all && all->size() > cs.size()) {
      std::vector<int> at(all->size(), -1);
      for (size_t i = 0; i < all->size(); i++)
        for (int k = 0; k < K; k++)
          if ((*all)[i] == cs[k]) at[i] = k;
      const int n = static_cast<int>(all->size());
      for (int i = 0; i < n; i++) {
        if (at[i] < 0) continue;
        Vec2 sum{0, 0};
        bool any = false, given = true;
        for (int j = (i + n - 1) % n; at[j] < 0 && j != i; j = (j + n - 1) % n) {
          // (From the p-curve at the use's ends, not its samples: unwrapped to follow one another, two samples of a
          // whole turn along the pole are one point.)
          const int c = (*all)[j];
          const CoedgeSamples& s = coedges[c].s;
          const EdgeSamples& es = edges[m.coedgeEdge(c)].s;
          CurvePoint a, b;
          any = true;
          if (!coedges[c].pcurve || !s.fromPcurve || s.projected || s.index.size() < 2 ||
            pcurveAt(c, es.t[s.index.front()], a) != Status::ok || pcurveAt(c, es.t[s.index.back()], b) != Status::ok)
            given = false;
          else sum = sum + Vec2{b.p.x - a.p.x, b.p.y - a.p.y};
        }
        if (any && given) leftOut[at[i]] = sum;
      }
    }
    bool sense = m.faceSameSense(f);
    std::vector<Vec2> shift(K, Vec2{0, 0});
    std::vector<char> placed(K, 0), amb(K, 0);
    for (int k = 0; k < K; k++) {
      const Coedge& C = coedges[cs[k]];
      amb[k] = C.ambiguous[0] || C.ambiguous[1];
      if (C.s.uv.empty()) {
        ch.status = worse(ch.status, C.s.status == Status::ok ? Status::invalidModel : C.s.status);
        return ch;
      }
      ch.status = worse(ch.status, C.s.status);
    }
    auto first = [&](int k) { return coedges[cs[k]].s.uv.front() + shift[k]; };
    auto last = [&](int k) { return coedges[cs[k]].s.uv.back() + shift[k]; };
    // Which way a jump along pole p runs: the face to its left (its sense true), so along a pole at the top of the
    // other coordinate towards -u (+v for a pole line in v), at the bottom the other way.
    auto jumpSign = [&](int p) {
      int other = F.sing[p].isoU ? 0 : 1;
      double mean = 0;
      int count = 0;
      for (int k = 0; k < K; k++)
        for (Vec2 q : coedges[cs[k]].s.uv) mean += other == 0 ? q.x : q.y, count++;
      return jumpSignAt(f, p, mean / std::max(1, count));
    };
    // A jump along a pole of none or a whole period (the same point) between coedges ca and cb: the whole period where
    // they're the two uses of one edge (a seam through the pole, a cone's from its apex: up it and back down, which
    // no jump would make a slit), else none (a loop touching the pole leaves it where it came).
    auto wholeTurn = [&](int ca, int cb) { return m.coedgeEdge(cs[ca]) == m.coedgeEdge(cs[cb]); };
    // Shift for coedge k to follow point `end` (coedge `from`'s) across a junction that's at pole p (-1: none).
    auto follow = [&](int k, Vec2 end, int p, int from) {
      Vec2 st = coedges[cs[k]].s.uv.front(), sh{0, 0};
      for (int d = 0; d < 2; d++) {
        double P = F.period[d], e = d ? end.y : end.x, s0 = d ? st.y : st.x, x = nearest(s0, e, P);
        const double given = d ? leftOut[k].y : leftOut[k].x;
        if (p >= 0 && P > 0 && d == (F.sing[p].isoU ? 1 : 0) && std::isfinite(given)) {
          // Along the pole by the left-out uses' own p-curves: the copy nearest where they end.
          x = nearest(s0, e + given, P);
        } else if (p >= 0 && P > 0 && d == (F.sing[p].isoU ? 1 : 0)) {
          // Along the pole: the jump runs its way, at most a period (0 where it doesn't jump, within rounding either
          // way: a seam's two uses at u = 0 and -2.4e-16 are no jump, so a whole turn).
          double sg = jumpSign(p), delta = std::fmod((x - e) * sg, P);
          if (delta < 0) delta += P;
          if (delta < 1e-9 * P || delta > P - 1e-9 * P) delta = 0;
          if (delta == 0 && wholeTurn(from, k)) delta = P;
          x = e + sg * delta;
        }
        (d ? sh.y : sh.x) = x - s0;
      }
      return sh;
    };
    int start = 0;
    while (start < K && amb[start]) start++;
    if (start == K) {
      ch.status = Status::singular;
      start = 0;
    }
    placed[start] = 1;
    // The regular coedges in order; a pole anywhere between two decides the jump.
    int prev = start;
    for (int step = 1; step < K; step++) {
      int k = (start + step) % K;
      if (amb[k]) continue;
      int p = -1;
      for (int j = prev; j != k; j = (j + 1) % K)
        if (int q = junctionPole(f, cs[j]); q >= 0) p = q;
      shift[k] = follow(k, last(prev), p, prev);
      placed[k] = 1;
      prev = k;
    }
    // Seam uses by inversion: from a neighbour across a junction that isn't at a pole.
    for (bool changed = true; changed;) {
      changed = false;
      for (int k = 0; k < K; k++) {
        if (placed[k]) continue;
        int b = (k + K - 1) % K, a = (k + 1) % K;
        bool fromB = placed[b] && junctionPole(f, cs[b]) < 0, fromA = placed[a] && junctionPole(f, cs[k]) < 0;
        if (!fromB && !fromA) continue;
        Vec2 sh = fromB ? follow(k, last(b), -1, b) : Vec2{0, 0};
        if (fromA) {
          // Its end onto the next's start.
          Vec2 en = coedges[cs[k]].s.uv.back(), want = first(a), s2{0, 0};
          for (int d = 0; d < 2; d++) {
            double e0 = d ? en.y : en.x, w = d ? want.y : want.x;
            (d ? s2.y : s2.x) = nearest(e0, w, F.period[d]) - e0;
          }
          if (fromB && (std::fabs(s2.x - sh.x) > 1e-9 || std::fabs(s2.y - sh.y) > 1e-9)) ch.status = Status::singular;
          if (!fromB) sh = s2;
        }
        shift[k] = sh;
        placed[k] = 1;
        changed = true;
      }
    }
    // A seam use whose neighbours meet it only at poles (a lune's meridian on the seam between a sphere's poles:
    // trj4_k1_top-pe #4779's #3088) has no junction to settle its copy. Where it and a placed neighbour have given
    // p-curves, even ones parameterized otherwise (which only seed inversion), the copy is the one those p-curves put
    // it at against that neighbour: the source's word, not a guess. The neighbour's whole periods between its p-curve
    // and its placement, each taken at its mean along the seam's direction; neighbours that disagree leave it
    // unplaced. Without given p-curves it stays unplaced (singular).
    auto pcurveMean = [&](int k, int d, double& out) {
      const Coedge& C = coedges[cs[k]];
      if (!C.pcurve) return false;
      const CurveDomain D = C.pcurve->domain();
      if (!std::isfinite(D.range.lo) || !std::isfinite(D.range.hi)) return false;
      double sum = 0;
      for (int i = 0; i <= 8; i++) {
        CurvePoint q;
        if (C.pcurve->eval(D.range.lo + (D.range.hi - D.range.lo) * i / 8.0, 0, q) != Status::ok) return false;
        sum += d ? q.p.y : q.p.x;
      }
      out = sum / 9;
      return std::isfinite(out);
    };
    for (int k = 0; k < K; k++) {
      if (placed[k] || !amb[k]) continue;
      const int d = coedges[cs[k]].ambiguous[0] ? 0 : 1;
      const double P = F.period[d];
      double pk;
      if (!(P > 0) || !pcurveMean(k, d, pk)) continue;
      double want = NAN;
      bool agree = true;
      for (int j : {(k + K - 1) % K, (k + 1) % K}) {
        double pj;
        if (j == k || !placed[j] || amb[j] || !pcurveMean(j, d, pj)) continue;
        double at = 0;
        const std::vector<Vec2>& uv = coedges[cs[j]].s.uv;
        for (Vec2 q : uv) at += (d ? q.y + shift[j].y : q.x + shift[j].x);
        at /= static_cast<double>(uv.size());
        const double x = pk + std::round((at - pj) / P) * P;
        if (std::isnan(want)) want = x;
        else agree = agree && std::fabs(x - want) <= 1e-9 * P;
      }
      if (std::isnan(want) || !agree) continue;
      const double seamAt = d == 0 ? first(k).x : first(k).y;
      (d == 0 ? shift[k].x : shift[k].y) = nearest(seamAt, want, P) - seamAt;
      placed[k] = 1;
    }
    // A loop that meets a pole doesn't wind around the period along it (as the face API closes it: geom2d's addLoop).
    // Where its regular junctions sum to whole periods along a pole's direction (two edges up to a pole and back down
    // one meridian, the second placed by the first one's neighbour: trj4_k1_geo #542's #1868), the coedges after its
    // first pole junction from `start` are moved back by them, the jump at that pole taking them up.
    bool allPlaced = true;
    for (int k = 0; k < K; k++) allPlaced = allPlaced && placed[k];
    int firstPole = -1;
    bool along[2] = {false, false};
    for (int step = 0; step < K; step++)
      if (int q = junctionPole(f, cs[(start + step) % K]); q >= 0) {
        if (firstPole < 0) firstPole = step;
        along[F.sing[q].isoU ? 1 : 0] = true;
      }
    if (allPlaced && firstPole >= 0) {
      Vec2 gaps{0, 0};
      for (int j = 0; j < K; j++)
        if (junctionPole(f, cs[j]) < 0) gaps = gaps + (first((j + 1) % K) - last(j));
      for (int d = 0; d < 2; d++) {
        const double P = F.period[d];
        if (!along[d] || !(P > 0)) continue;
        const double back = P * std::round((d ? gaps.y : gaps.x) / P);
        if (back == 0) continue;
        for (int step = firstPole + 1; step < K; step++) {
          Vec2& sh = shift[(start + step) % K];
          (d ? sh.y : sh.x) += back;
        }
      }
    }
    for (int k = 0; k < K; k++)
      if (!placed[k]) ch.status = Status::singular;
    // Each seam use's side against its direction and the face's sense: the face's other points on its left.
    for (int k = 0; k < K; k++) {
      if (!amb[k]) continue;
      const int d = coedges[cs[k]].ambiguous[0] ? 0 : 1;
      double mean = 0;
      int count = 0;
      for (int j = 0; j < K; j++) {
        if (amb[j]) continue;
        for (Vec2 q : coedges[cs[j]].s.uv) mean += (d == 0 ? q.x + shift[j].x : q.y + shift[j].y), count++;
      }
      if (count && seamUseSide(d, first(k), last(k), mean / count, sense) < 0) ch.status = Status::singular;
    }
    // Emitted from coedge 0: each junction once (the end of the one before), pole jumps filled.
    for (int k = 0; k < K; k++) {
      if (k == 0) {
        coedgePoints(cs[0], shift[0], ch.pts, ch.owner, 0);
        continue;
      }
      int p = junctionPole(f, cs[k - 1]);
      Vec2 a = last(k - 1), b = first(k);
      if (p >= 0 && norm(a - b) > 1e-12) {
        poleFill(f, p, a, b, ch.pts, ch.owner);
        coedgePoints(cs[k], shift[k], ch.pts, ch.owner, 0);
      } else {
        coedgePoints(cs[k], shift[k], ch.pts, ch.owner, 1);
      }
    }
    // The closing junction: the first point again, shifted by the winding.
    int p = junctionPole(f, cs[K - 1]);
    Vec2 a = last(K - 1), b0 = first(0);
    Vec2 b = b0;
    for (int d = 0; d < 2; d++) (d ? b.y : b.x) = nearest(d ? b0.y : b0.x, d ? a.y : a.x, F.period[d]);
    if (p >= 0 && F.period[F.sing[p].isoU ? 1 : 0] > 0) {
      // Across a pole the closing jump runs the face's way too.
      int fr = F.sing[p].isoU ? 1 : 0;
      double P = F.period[fr], e = fr ? a.y : a.x, x = fr ? b.y : b.x, sg = jumpSign(p);
      double delta = std::fmod((x - e) * sg, P);
      if (delta < 0) delta += P;
      if (delta < 1e-9 * P || delta > P - 1e-9 * P) delta = 0;
      if (delta == 0 && wholeTurn(K - 1, 0)) {
        delta = P;
        // Up a seam to the pole and back down it is a whole turn the face's way; where the coedges already turn a
        // whole period between those two uses (down the seam, round, back up it: the loop runs against the face's
        // sense, a face turned in the source, trj6_b1-ec #10's #18689), the jump undoes that turn instead of making it
        // two (loopSense reports the contradiction).
        const double travel = e - (fr ? b0.y : b0.x);
        if (poleTurnAgainst(travel, P, sg)) sg = -sg;
      }
      (fr ? b.y : b.x) = e + sg * delta;
    }
    if (p >= 0 && norm(a - b) > 1e-12) {
      poleFill(f, p, a, b, ch.pts, ch.owner);
      BoundaryPoint q = ch.pts.front();
      q.uv = b;
      ch.pts.push_back(q);
    } else {
      ch.pts.back().uv = b;  // the last coedge's end is the first's start
    }
    ch.owner.push_back(ch.owner.front());
    if (p < 0) {
      // The last point is the closing vertex: as the first, shifted.
      BoundaryPoint q = ch.pts.front();
      q.uv = b;
      ch.pts.back() = q;
    }
    for (int d = 0; d < 2; d++)
      if (F.period[d] > 0) {
        double w = ((d ? ch.pts.back().uv.y : ch.pts.back().uv.x) - (d ? ch.pts[0].uv.y : ch.pts[0].uv.x)) /
          F.period[d];
        ch.winding[d] = static_cast<int>(std::lround(w));
      }
    const std::vector<SensePole> poles = sensePoles(f);
    ch.sense = {senseUses(f, cs, poles), senseJoints(f, cs, poles)};
    return ch;
  }

  /** Why a chain of coedges cs isn't ok (its status st): its first coedge whose edge or use isn't, else the chain's. */
  const char* chainWhy(const std::vector<int>& cs, Status st) const {
    for (int c : cs) {
      const Edge& E = edges[m.coedgeEdge(c)];
      const CoedgeSamples& s = coedges[c].s;
      if (E.s.status != Status::ok) return E.s.t.empty() ? "an edge not sampled (its curve not made or not bounded)"
        : "an edge's sampling stopped at its depth or sample cap";
      if (s.status == Status::singular) return "a seam's side in (u, v) not settled by its neighbours";
      if (s.status != Status::ok &&
        coedges[c].offSurface > offSurfaceLimit(tols.edge(m.coedgeEdge(c)), o.deflection))
        return "a use of an edge whose curve is far off its face's surface";
      if (s.status != Status::ok) return s.uv.empty() ? "a use of an edge with no samples on its face"
        : "a use of an edge not placed on its face (its p-curve or inversion)";
    }
    // (Singular at the chain itself: a seam use by inversion whose side no junction settles.)
    return st == Status::singular ? "a seam's side in (u, v) not settled by its neighbours"
      : "a loop's coedges not joined in (u, v)";
  }

  /** The pole (singularity) a chain's every point is at, or -1. */
  int chainPole(int f, const Chain& ch) const {
    int p = -1;
    for (const BoundaryPoint& q : ch.pts) {
      int a = q.kind == BoundaryPoint::poleLine ? -2 : poleAt(f, q.point);
      if (a == -2) continue;
      if (a < 0 || (p >= 0 && a != p)) return -1;
      p = a;
    }
    return p;
  }

  /**
   * The pole a loop's coedges cs lie at where every one's edge has no curve and both its vertices are at that one
   * pole (a degenerate edge round a cone's apex given no geometry: bug26451's drill points), else -1. Such a loop is
   * the pole, as a vertex loop at it is; it has no samples to make a chain of.
   */
  int curvelessPole(int f, const std::vector<int>& cs) const {
    int p = -1;
    for (int c : cs) {
      const int e = m.coedgeEdge(c);
      if (m.edgeCurve(e) >= 0) return -1;
      for (int v : {m.edgeStart(e), m.edgeEnd(e)}) {
        const int a = v < 0 ? -1 : poleAt(f, m.vertexPoint(v));
        if (a < 0 || (p >= 0 && a != p)) return -1;
        p = a;
      }
    }
    return p;
  }

  /**
   * Coedges cs less those whose every sample lies at one pole (an edge shorter than the tolerance beside a collapsed
   * row, given as a curve: LMP1 #172427's #1039657, its end edges 0.14 long at a tolerance of 0.24). Projected, such a
   * use can run the pole line anywhere (there and back against the jump that closes the loop: its boundary through
   * its own point); left out, the uses on either side end at that pole and the jump between them is filled the face's
   * way. All of them at poles: cs as it is (the loop is the pole, chainPole's). face() keeps one still where another
   * face has its edge off its own poles (sharedOffPole), but on a face that needs a cut or once EdgeMesh::dropPoleUses
   * asked it: left out, that face's samples would have no match here (trj7_b1-ec #10's #6222: open edges).
   */
  std::vector<int> offPoles(int f, const std::vector<int>& cs) const {
    std::vector<int> out;
    for (int c : cs) {
      const Edge& E = edges[m.coedgeEdge(c)];
      int p = -1;
      bool at = !E.s.points.empty();
      for (const Vec3& q : E.s.points) {
        const int a = poleAt(f, q);
        if (a < 0 || (p >= 0 && a != p)) {
          at = false;
          break;
        }
        p = a;
      }
      if (!at) out.push_back(c);
    }
    return out.empty() ? cs : out;
  }

  /**
   * Whether coedge c's edge has a use on another face whose samples aren't all at one of that face's poles (offPoles'
   * test there): that face ships them, so c's face must have them too for the edge to close.
   */
  bool sharedOffPole(int c) const {
    const int e = m.coedgeEdge(c), f = coedges[c].face;
    const Edge& E = edges[e];
    for (int d : E.coedges) {
      const int g = coedges[d].face;
      if (d == c || g < 0 || g == f) continue;
      int p = -1;
      bool at = !E.s.points.empty();
      for (const Vec3& q : E.s.points) {
        const int a = poleAt(g, q);
        if (a < 0 || (p >= 0 && a != p)) {
          at = false;
          break;
        }
        p = a;
      }
      if (!at) return true;
    }
    return false;
  }

  /** A loop's coedges that bound (not internal or external), in order. */
  std::vector<int> bounding(int l, std::vector<int>* internal = nullptr) const {
    std::vector<int> cs;
    for (int k = 0; k < m.loopCount(l); k++) {
      int c = m.loopFirst(l) + k, or_ = m.coedgeOrientation(c);
      if (or_ == CBR_ORIENTATION_INTERNAL) {
        if (internal) internal->push_back(c);
      } else if (or_ != CBR_ORIENTATION_EXTERNAL) {
        cs.push_back(c);
      }
    }
    return cs;
  }

  /**
   * Whether face f is oriented as the faces beside it, so that its loop's direction can be trusted: some face shares
   * one of its edges, every one that does uses it the other way, and none meeting it smoothly (their normals at the
   * edge's middle sample within acos 0.9 of each other's line) faces the other way. An unsewn surface model's
   * senses can't be checked so (wgehaeuse_surface #71291: no edge shared, its faces' normals against their
   * neighbours' half the time) and aren't trusted; at a crease the normals tell nothing.
   */
  bool orientedAsNeighbours(int f) const {
    int shared = 0;
    for (int i = 0; i < m.faceLoopCount(f); i++) {
      const int l = m.faceFirstLoop(f) + i;
      if (m.loopKind(l) == CBR_LOOP_VERTEX) continue;
      for (int k = 0; k < m.loopCount(l); k++) {
        const int c = m.loopFirst(l) + k;
        const Edge& E = edges[m.coedgeEdge(c)];
        for (int d : E.coedges) {
          const int g = coedges[d].face;
          if (g == f || g < 0) continue;
          if (m.coedgeOrientation(d) == m.coedgeOrientation(c)) return false;
          shared++;
          Vec3 nf, ng;
          if (!E.s.points.empty() && normalAt(f, E.s.points[E.s.points.size() / 2], nf) &&
              normalAt(g, E.s.points[E.s.points.size() / 2], ng) && dot(nf, ng) < -0.9)
            return false;
        }
      }
    }
    return shared > 0;
  }

  /**
   * Whether face f is loose: a face item no shell uses (a geometric set's curve-bounded surface), whose one loop's
   * direction says its side as Part 42 has it (healing's looseSide gives the loop the side its neighbours say).
   */
  bool looseFace(int f) const {
    if (loose.empty()) {
      loose.assign(m.faces(), 0);
      for (int k = 0; k < m.rows(CBR_ITEM_KIND); k++) {
        const int g = m.i32(CBR_ITEM_REF)[k];
        if (m.u8(CBR_ITEM_KIND)[k] == CBR_ITEM_FACE && g >= 0 && g < m.faces()) loose[g] = 1;
      }
      for (int j = 0; j < m.rows(CBR_FACE_USE_FACE); j++) {
        const int g = m.i32(CBR_FACE_USE_FACE)[j];
        if (g >= 0 && g < m.faces()) loose[g] = 0;
      }
    }
    return loose[f] != 0;
  }
  mutable std::vector<char> loose;

  /** Face f's unit normal by its sense at its surface's foot of p; false where there's none. */
  bool normalAt(int f, Vec3 p, Vec3& n) const {
    if (!faces[f].s) return false;
    const SurfaceInversion r = invert(f, p, nullptr);
    SurfacePoint q;
    if (r.status != Status::ok || faces[f].s->eval(r.uv.x, r.uv.y, 1, q) != Status::ok) return false;
    const Vec3 c = cross(q.du, q.dv);
    const double l = norm(c);
    if (!(l > 0)) return false;
    n = (m.faceSameSense(f) ? 1 / l : -1 / l) * c;
    return true;
  }

  /**
   * Whether the chain is a plain closed curve: each edge's samples in it one run (none used twice, a seam's two sides
   * or an edge doubling back), every point an edge's sample (none on a pole line, a cut or a vertex loop).
   */
  static bool plainLoop(const Chain& c) {
    std::map<int32_t, int> runs;
    int32_t prev = -2;
    for (const BoundaryPoint& p : c.pts) {
      if (p.kind != BoundaryPoint::edgeSample) return false;
      if (p.edgeIndex != prev) runs[p.edgeIndex]++;
      prev = p.edgeIndex;
    }
    // (The loop's first run continues its last where both are one edge's.)
    if (!c.pts.empty() && c.pts.front().edgeIndex == c.pts.back().edgeIndex) runs[c.pts.front().edgeIndex]--;
    for (const auto& [e, n] : runs)
      if (n > 1) return false;
    return true;
  }

  /**
   * The middle of the widest gap between the spans (each narrower than the period P), taken round the period from
   * lo: where a cut crosses none of them. lo where there are none.
   */
  static double gapMiddle(const std::vector<Range>& spans, double P, double lo) {
    std::vector<std::pair<double, double>> s;
    for (const Range& r : spans) {
      double a = lo + std::fmod(std::fmod(r.lo - lo, P) + P, P);
      s.push_back({a, a + (r.hi - r.lo)});
    }
    if (s.empty()) return lo;
    std::sort(s.begin(), s.end());
    // (Merged runs: the gap from a run's end to the next run's start, the last's round to the first's.)
    double best = -1, at = lo, end = s[0].second;
    for (size_t i = 1; i <= s.size(); i++) {
      const double next = i < s.size() ? s[i].first : s[0].first + P;
      if (next > end) {
        if (next - end > best) best = next - end, at = 0.5 * (end + next);
        if (i < s.size()) end = s[i].second;
      } else if (i < s.size()) {
        end = std::max(end, s[i].second);
      }
    }
    return lo + std::fmod(std::fmod(at - lo, P) + P, P);
  }

  /** Face f's cut, if its loops wind: made once, its crossings inserted into their edges, its pseudo-edge sampled. */
  /**
   * A face with no edge loops (none, or vertex loops only) on a surface closed in fact: its natural extent, by cuts.
   * Periodic in one direction with poles at both ends of the other (a sphere, a closed B-spline collapsed at both
   * ends): one pseudo-edge from pole to pole along the cut. Periodic both ways with no singularity (a torus): one
   * closed pseudo-edge along each direction's cut, meeting at one corner. The cuts half a period from the faces'
   * vertex loops' points (none on a cut), or given `holes` (a face whose edge loops are all holes: their parameter
   * spans, u's then v's), in the middle of the widest gap between them, so no cut crosses a hole. Otherwise nothing
   * (face() says unsupported).
   */
  void makeNatural(int f, const std::vector<Range>* holes = nullptr) {
    Face& F = faces[f];
    std::vector<Vec2> at;
    for (int i = 0; i < m.faceLoopCount(f) && !holes; i++) {
      int l = m.faceFirstLoop(f) + i;
      Vec3 p = m.vertexPoint(m.loopFirst(l));
      if (poleAt(f, p) < 0) at.push_back(invert(f, p, nullptr).uv);
    }
    auto cutAt = [&](int d) {
      if (holes && F.period[d] > 0) return gapMiddle(holes[d], F.period[d], F.lo[d]);
      return at.empty() ? F.lo[d] : (d ? at[0].y : at[0].x) + 0.5 * F.period[d];
    };
    auto pseudo = [&](int free, double fixed, double t0, double t1, bool closed, Vec3 a, Vec3 b) {
      Edge E;
      E.face = f, E.free = free, E.fixed = fixed;
      E.geom = std::make_unique<IsoGeom>(*F.s, free, fixed);
      E.ends[0] = a, E.ends[1] = b;
      E.closed = closed;
      E.spacing = F.spacing;
      Status st;
      E.s.t = sample(*E.geom, t0, t1, closed, criteria(E.spacing), st);
      E.s.status = st;
      int id = static_cast<int>(edges.size());
      edges.push_back(std::move(E));
      points(id);
      return id;
    };
    std::vector<const Singularity*> rows;
    for (const Singularity& g : F.sing)
      if (g.kind != Singularity::normalVanishes) rows.push_back(&g);
    if (F.period[0] > 0 && F.period[1] > 0 && rows.empty()) {
      double u0 = cutAt(0), v0 = cutAt(1);
      Vec3 corner = surfaceAt(f, {u0, v0});
      F.natural = Face::Natural::torus;
      F.natAt[0] = u0, F.natAt[1] = v0;
      F.natPseudo[0] = pseudo(0, v0, u0, u0 + F.period[0], true, corner, corner);  // along u at v0
      F.natPseudo[1] = pseudo(1, u0, v0, v0 + F.period[1], true, corner, corner);  // along v at u0
      return;
    }
    for (int d = 0; d < 2; d++) {
      int o = 1 - d;
      Range r = o ? F.dom.v : F.dom.u;
      if (!(F.period[d] > 0) || F.period[o] > 0 || !std::isfinite(r.lo) || !std::isfinite(r.hi)) continue;
      int lo = -1, hi = -1;
      for (size_t i = 0; i < F.sing.size(); i++) {
        const Singularity& g = F.sing[i];
        if (g.kind == Singularity::normalVanishes || (g.isoU ? 0 : 1) != o) continue;
        if (g.at == r.lo) lo = static_cast<int>(i);
        if (g.at == r.hi) hi = static_cast<int>(i);
      }
      if (lo < 0 || hi < 0) continue;
      double c = cutAt(d);
      F.natural = Face::Natural::sphere;
      F.natDir = d, F.natAt[0] = c;
      F.natPole[0] = lo, F.natPole[1] = hi;
      F.natPseudo[0] = pseudo(o, c, r.lo, r.hi, false, F.sing[lo].point, F.sing[hi].point);
      return;
    }
    // A B-spline's whole rectangle (a face without bounds is the whole surface, and a B-spline's is its knot range):
    // closed in neither or one direction, its finite sides pseudo-edges or pole rows.
    if (m.surfaceKind(m.faceSurface(f)) != CBR_SURFACE_BSPLINE || (F.period[0] > 0 && F.period[1] > 0)) return;
    double box[4];
    for (int d = 0; d < 2; d++) {
      Range r = d ? F.dom.v : F.dom.u;
      if (F.period[d] > 0) r = {cutAt(d), cutAt(d) + F.period[d]};
      if (!std::isfinite(r.lo) || !std::isfinite(r.hi) || !(r.lo < r.hi)) return;
      box[2 * d] = r.lo, box[2 * d + 1] = r.hi;
    }
    // A side's pole: a singularity whose row is the side's (isoU at u = u0 or u1; else at v = v0 or v1).
    auto poleOf = [&](bool isoU, double at) {
      for (size_t i = 0; i < F.sing.size(); i++) {
        const Singularity& g = F.sing[i];
        if (g.kind != Singularity::normalVanishes && g.isoU == isoU && g.at == at) return static_cast<int>(i);
      }
      return -1;
    };
    F.natural = Face::Natural::rect;
    std::copy(box, box + 4, F.natBox);
    const double u0 = box[0], u1 = box[1], v0 = box[2], v1 = box[3];
    // Sides along u (bottom, top) and along v (right, left); a periodic direction's two sides across it one edge.
    for (int side = 0; side < 4; side++) {
      const bool alongU = side == 0 || side == 2;
      const double at = side == 0 ? v0 : side == 1 ? u1 : side == 2 ? v1 : u0;
      const int across = alongU ? 1 : 0;  // the direction the side is fixed in
      if (F.period[across] > 0 && (side == 2 || side == 3)) {
        F.natSide[side] = F.natSide[side - 2];
        continue;
      }
      if (int g = poleOf(!alongU, at); g >= 0 && F.period[across] == 0) {
        F.natSidePole[side] = g;
        continue;
      }
      const double t0 = alongU ? u0 : v0, t1 = alongU ? u1 : v1;
      const Vec2 a = alongU ? Vec2{t0, at} : Vec2{at, t0}, b = alongU ? Vec2{t1, at} : Vec2{at, t1};
      const bool closed = F.period[alongU ? 0 : 1] > 0;
      F.natSide[side] = pseudo(alongU ? 0 : 1, at, t0, t1, closed, surfaceAt(f, a), surfaceAt(f, b));
    }
  }

  /** Face f's natural extent's loop (makeNatural), counterclockwise in (u, v). */
  std::vector<BoundaryPoint> naturalLoop(int f) const {
    const Face& F = faces[f];
    std::vector<BoundaryPoint> loop;
    auto sample = [&](int e, int i, Vec2 uv) {
      return BoundaryPoint{BoundaryPoint::pseudoSample, uv, e, i, edges[e].s.points[i]};
    };
    if (F.natural == Face::Natural::torus) {
      const Edge& A = edges[F.natPseudo[0]];  // along u
      const Edge& B = edges[F.natPseudo[1]];  // along v
      double u0 = F.natAt[0], v0 = F.natAt[1], Pu = F.period[0], Pv = F.period[1];
      int na = static_cast<int>(A.s.t.size()), nb = static_cast<int>(B.s.t.size());
      for (int i = 0; i + 1 < na; i++) loop.push_back(sample(F.natPseudo[0], i, {A.s.t[i], v0}));
      for (int j = 0; j + 1 < nb; j++) loop.push_back(sample(F.natPseudo[1], j, {u0 + Pu, B.s.t[j]}));
      for (int i = na - 1; i >= 1; i--) loop.push_back(sample(F.natPseudo[0], i, {A.s.t[i], v0 + Pv}));
      for (int j = nb - 1; j >= 1; j--) loop.push_back(sample(F.natPseudo[1], j, {u0, B.s.t[j]}));
      return loop;
    }
    if (F.natural == Face::Natural::rect) {
      // Counterclockwise from (u0, v0), each side from its start corner up to (not) its end: a pseudo-edge's samples
      // (backwards on the top and left), a pole row's start corner and its fill. The periodic sides across the
      // period one edge, a period apart.
      const double u0 = F.natBox[0], u1 = F.natBox[1], v0 = F.natBox[2], v1 = F.natBox[3];
      const Vec2 corner[4] = {{u0, v0}, {u1, v0}, {u1, v1}, {u0, v1}};
      std::vector<int> owner;
      for (int side = 0; side < 4; side++) {
        const Vec2 a = corner[side], b = corner[(side + 1) % 4];
        if (F.natSidePole[side] >= 0) {
          const int g = F.natSidePole[side];
          loop.push_back({BoundaryPoint::poleLine, a, -1, -1, F.sing[g].point});
          poleFill(f, g, a, b, loop, owner);
          continue;
        }
        const int e = F.natSide[side];
        const Edge& E = edges[e];
        const int n = static_cast<int>(E.s.t.size());
        const bool alongU = side == 0 || side == 2, back = side >= 2;
        for (int k = 0; k + 1 < n; k++) {
          const int i = back ? n - 1 - k : k;
          loop.push_back(sample(e, i, alongU ? Vec2{E.s.t[i], a.y} : Vec2{a.x, E.s.t[i]}));
        }
      }
      return loop;
    }
    // Sphere-like, in (x, y) = (the periodic direction, the other): the low pole's line along +x, the cut's copy a
    // period on up, the high pole's line back, the cut down; swapped to (u, v) (reversed where that turns it).
    int d = F.natDir, e = F.natPseudo[0];
    const Edge& E = edges[e];
    int n = static_cast<int>(E.s.t.size());
    double c = F.natAt[0], P = F.period[d];
    auto uv = [&](double x, double y) { return d == 0 ? Vec2{x, y} : Vec2{y, x}; };
    std::vector<int> owner;
    loop.push_back(sample(e, 0, uv(c, E.s.t[0])));
    poleFill(f, F.natPole[0], uv(c, E.s.t[0]), uv(c + P, E.s.t[0]), loop, owner);
    for (int k = 0; k < n; k++) loop.push_back(sample(e, k, uv(c + P, E.s.t[k])));
    poleFill(f, F.natPole[1], uv(c + P, E.s.t[n - 1]), uv(c, E.s.t[n - 1]), loop, owner);
    for (int k = n - 1; k >= 1; k--) loop.push_back(sample(e, k, uv(c, E.s.t[k])));
    if (d == 1) std::reverse(loop.begin(), loop.end());
    return loop;
  }

  void makeCut(int f) {
    Face& F = faces[f];
    F.againstSense = false;
    bool edgeLoops = false;
    for (int i = 0; i < m.faceLoopCount(f); i++)
      edgeLoops = edgeLoops || m.loopKind(m.faceFirstLoop(f) + i) == CBR_LOOP_EDGE;
    if (!edgeLoops) {
      makeNatural(f);
      return;
    }
    std::vector<Chain> chains;
    std::vector<int> loopOf;
    // (Every loop chained, read for faceLoopSense together: a loop's role, outer or hole, is the face's to say.)
    std::vector<SenseLoop> senseLoops;
    int poleLoops = 0, poleSing = -1;
    for (int i = 0; i < m.faceLoopCount(f); i++) {
      int l = m.faceFirstLoop(f) + i;
      if (m.loopKind(l) == CBR_LOOP_VERTEX) {
        int p = poleAt(f, m.vertexPoint(m.loopFirst(l)));
        if (p >= 0) poleLoops++, poleSing = p;
        continue;
      }
      const std::vector<int> all = bounding(l), cs = offPoles(f, all);
      if (cs.empty()) continue;
      if (int p = curvelessPole(f, cs); p >= 0) {
        poleLoops++, poleSing = p;
        continue;
      }
      Chain ch = chain(f, cs, &all);
      senseLoops.push_back(ch.sense);
      if (ch.pts.size() < 2) continue;  // (face() reports it)
      // A loop wholly at a pole (an unflagged degenerate edge there): the pole, as a vertex loop at it is.
      if (int p = chainPole(f, ch); p >= 0) {
        poleLoops++, poleSing = p;
        continue;
      }
      chains.push_back(std::move(ch));
      loopOf.push_back(l);
    }
    for (int v : faceLoopSense(senseLoops, F.period, sensePoles(f), m.faceSameSense(f)))
      F.againstSense = F.againstSense || v > 0;
    int windDirs = 0, d = -1;
    for (int k = 0; k < 2; k++) {
      bool any = false;
      for (const Chain& c : chains) any = any || c.winding[k] != 0;
      if (any) windDirs++, d = k;
    }
    if (windDirs == 0) {
      // Two loops or more, every one a hole (clockwise about the face's normal in (u, v): counterclockwise as given
      // where the face's sense is against its surface's), none winding: a face is connected, so they're holes and the
      // face is its surface's natural extent less them, where it has one (a sphere's pocket wall between two caps,
      // VW #2446's ten); else it can't be meshed as bounded. One such loop alone is a hole too where it's a plain
      // closed curve, no edge in it twice (a seam's two sides) and no point on a pole line or a cut, on a closed
      // surface (a sphere's or a torus's natural extent: a ball with a flat, the bicycle's #1486: the sphere less
      // its cap, the loop's direction against the face's sense saying so, its size not), where the face is oriented
      // as its neighbours or is loose (Part 42's side: healing's looseSide settles a loose face's loop by its
      // neighbours); otherwise it is either a hole or a loop against a face turned in the source, as a seam use's
      // side can say (againstSense): meshed as the loop has it, the face's sense, healing's to settle.
      bool holes = chains.size() >= 2 ||
        (chains.size() == 1 && plainLoop(chains[0]) && (looseFace(f) || orientedAsNeighbours(f)));
      std::vector<Range> spans[2];
      for (const Chain& c : chains) {
        double A = 0;
        Range r[2] = {{kInf, -kInf}, {kInf, -kInf}};
        for (size_t k = 0; k < c.pts.size(); k++) {
          const Vec2 p = c.pts[k].uv, q = c.pts[(k + 1) % c.pts.size()].uv;
          A += 0.5 * (p.x * q.y - q.x * p.y);
          r[0] = {std::min(r[0].lo, p.x), std::max(r[0].hi, p.x)};
          r[1] = {std::min(r[1].lo, p.y), std::max(r[1].hi, p.y)};
        }
        holes = holes && A * (m.faceSameSense(f) ? 1 : -1) < 0;
        spans[0].push_back(r[0]), spans[1].push_back(r[1]);
      }
      if (!holes) return;
      F.holesOnly = true;
      makeNatural(f, spans);
      if (chains.size() == 1 && F.natural != Face::Natural::sphere && F.natural != Face::Natural::torus) {
        // (A single loop on a surface not closed (no natural extent, or a B-spline's knot rectangle): as the loop has
        // it, as before. A trimmed B-spline face is its loop's inside whatever the loop's direction says,
        // wgehaeuse_surface #71291's faces, its rectangle less the loop the wrong side.)
        F.holesOnly = false;
        return;
      }
      if (F.natural == Face::Natural::none) {
        F.status = Status::unsupported;
        F.why = "its edge loops all holes, and its surface has no natural extent to bound them";
      }
      return;
    }
    // A seam use no neighbour placed winds its loop wrongly: its own status (singular), not the cut's.
    for (const Chain& c : chains)
      if (c.status == Status::singular) {
        F.status = Status::singular;
        F.why = "a seam's side in (u, v) not settled by its neighbours";
        return;
      }
    if (windDirs == 2) {
      F.status = Status::unsupported;
      F.why = "its loops wind round both periods";
      return;
    }
    std::vector<int> W;
    for (size_t i = 0; i < chains.size(); i++)
      if (chains[i].winding[d] != 0) W.push_back(static_cast<int>(i));
    int other = 1 - d, pole = -1;
    if (W.size() == 2 && poleLoops == 0) {
      if (chains[W[0]].winding[d] != -chains[W[1]].winding[d] || std::abs(chains[W[0]].winding[d]) != 1) {
        F.status = Status::invalidModel;
        F.why = "two loops winding round a period, not once each and opposite";
        return;
      }
    } else if (W.size() == 1 && std::abs(chains[W[0]].winding[d]) == 1) {
      if (poleLoops == 1) {
        pole = poleSing;
      } else {
        // The pole on the face's side of the loop: left of its direction (+d: +v for u, -u for v).
        double side = (d == 0 ? 1 : -1) * chains[W[0]].winding[d] * (m.faceSameSense(f) ? 1 : -1), mean = 0;
        for (const BoundaryPoint& q : chains[W[0]].pts) mean += other ? q.uv.y : q.uv.x;
        mean /= static_cast<double>(chains[W[0]].pts.size());
        double best = kInf;
        for (size_t i = 0; i < F.sing.size(); i++) {
          const Singularity& s = F.sing[i];
          if (s.kind == Singularity::normalVanishes || (s.isoU ? 1 : 0) != d) continue;
          double off = (s.at - mean) * side;
          if (off > 0 && off < best) best = off, pole = static_cast<int>(i);
        }
      }
      if (pole < 0 || (F.sing[pole].isoU ? 1 : 0) != d) {
        F.status = Status::unsupported;
        F.why = "a loop winding round a period with no pole on the face's side to cut to";
        return;
      }
    } else {
      F.status = Status::unsupported;
      F.why = W.size() > 2 ? "more than two loops winding round a period"
        : "a loop winding round a period more than once";
      return;
    }
    // Whether the period's start will do: not if a point of the face's loops is within the tolerance of that line or
    // the line crosses a loop that doesn't wind (a hole: its values span it).
    double P = F.period[d], lo = F.lo[d];
    // (A point's value along the cut's direction: its d coordinate for an iso-line cut; for one leaning with slope
    // shear, x - shear (y - y0), y the other coordinate: a sheared frame where the cut is an iso-line.)
    double shear = 0, y0 = 0;
    auto X = [&](Vec2 q) { return (d ? q.y : q.x) - shear * ((d ? q.x : q.y) - y0); };
    auto search = [&]() -> double {
      bool near = false;
      for (size_t k = 0; k < chains.size(); k++) {
        double a = INFINITY, b = -INFINITY;
        for (const BoundaryPoint& q : chains[k].pts) {
          double x = X(q.uv);
          a = std::min(a, x), b = std::max(b, x);
          Vec2 on = q.uv;
          (d ? on.y : on.x) = lo + shear * ((d ? q.uv.x : q.uv.y) - y0);
          near = near || norm(surfaceAt(f, on) - q.point) <= tol;
        }
        // A hole across the line u = lo (any of its copies a period apart).
        if (chains[k].winding[d] == 0 && b - a < P) {
          double first = lo + std::ceil((a - lo) / P) * P;
          near = near || first <= b;
        }
      }
      // Where each winding loop crosses the line once, between two points neither at a pole (a loop through a pole
      // crosses every value of the pole line there, at no one point): the period's start, unless nearness says
      // otherwise, else the gaps' middles, the widest first.
      auto atPole = [&](const BoundaryPoint& q) {
        return q.kind == BoundaryPoint::poleLine || poleAt(f, q.point) >= 0 || poleAt(f, surfaceAt(f, q.uv)) >= 0;
      };
      // (And across no loop that doesn't wind: a hole whose values span the line, in any copy, would be cut through,
      // the cut's segment crossing its loop: lightarm-ap203 #92840's slot, u 5.30 to 5.38, its points' gap the widest.)
      // (Nor on an edge's span inside a pole's ring, kept empty for another face's fan (cutRings): a sample there
      // would be the cut's alone, the fan's chord passing it by. No rings yet on the first cut; remakeLostCuts.)
      auto inRing = [&](const BoundaryPoint& a, const BoundaryPoint& b) {
        if (a.kind != BoundaryPoint::edgeSample || b.kind != BoundaryPoint::edgeSample || a.edgeIndex != b.edgeIndex)
          return false;
        const Edge& E = edges[a.edgeIndex];
        const double ta = E.s.t[a.sample], tb = E.s.t[b.sample];
        for (const Range& g : E.s.rings)
          if (ta >= g.lo && ta <= g.hi && tb >= g.lo && tb <= g.hi) return true;
        return false;
      };
      // (Each hole's values along the cut's direction, a to b, where they span less than a period.)
      std::vector<std::pair<double, double>> holeSpans;
      for (size_t k = 0; k < chains.size(); k++) {
        if (chains[k].winding[d] != 0) continue;
        double a = INFINITY, b = -INFINITY;
        for (const BoundaryPoint& q : chains[k].pts) {
          const double x = X(q.uv);
          a = std::min(a, x), b = std::max(b, x);
        }
        if (b - a < P) holeSpans.push_back({a, b});
      }
      auto missesHoles = [&](double c0) {
        for (const auto& [a, b] : holeSpans) {
          const double first = c0 + std::ceil((a - c0) / P) * P;
          if (first <= b) return false;
        }
        return true;
      };
      // The winding loops' segments by their boxes in (X, the other coordinate) (LoopIndex), so a candidate's
      // crossings are found by the line's copies a period apart, not a scan of every segment: each copy, c0 + k P (the
      // same doubles nearest gives) within the loop's values, is a line the segments crossing it meet, their boxes
      // too (inclusive): a segment crosses only the copy nearest its middle, between its ends. Where the copies are
      // too many to ask for, or a loop's values aren't finite, a scan.
      constexpr double kMostCopies = 64;
      std::vector<std::vector<BoundaryPoint>> wound(W.size());
      std::vector<LoopIndex::Box> extent(W.size());
      for (size_t w = 0; w < W.size(); w++) {
        LoopIndex::Box& e = extent[w];
        e = {INFINITY, -INFINITY, INFINITY, -INFINITY};
        for (const BoundaryPoint& q : chains[W[w]].pts) {
          BoundaryPoint t = q;
          t.uv = {X(q.uv), d ? q.uv.x : q.uv.y};
          e = {std::min(e.u0, t.uv.x), std::max(e.u1, t.uv.x), std::min(e.v0, t.uv.y), std::max(e.v1, t.uv.y)};
          wound[w].push_back(t);
        }
      }
      LoopIndex index(wound);
      std::vector<size_t> found;
      auto crossing = [&](size_t w, double c0) -> const std::vector<size_t>& {
        found.clear();
        const size_t n = wound[w].size();
        const LoopIndex::Box& e = extent[w];
        const double k0 = std::ceil((e.u0 - c0) / P), k1 = std::floor((e.u1 - c0) / P);
        if (!(std::isfinite(e.u0) && std::isfinite(e.u1) && std::isfinite(e.v0) && std::isfinite(e.v1) &&
          std::isfinite(k0) && std::isfinite(k1) && k1 - k0 <= kMostCopies)) {
          for (size_t i = 0; i + 1 < n; i++) found.push_back(i);
          return found;
        }
        for (double k = k0; k <= k1; k++) {
          const double c = c0 + k * P;
          index.forEach({c, c, e.v0, e.v1}, [&](int l, size_t j) {
            if (l == static_cast<int>(w) && j + 1 < n) found.push_back(j);
          });
        }
        std::sort(found.begin(), found.end());
        found.erase(std::unique(found.begin(), found.end()), found.end());
        return found;
      };
      auto once = [&](double c0) {
        if (!missesHoles(c0)) return false;
        for (size_t w = 0; w < W.size(); w++) {
          int crossings = 0;
          const Chain& ch = chains[W[w]];
          for (size_t i : crossing(w, c0)) {
            double xa = X(ch.pts[i].uv), xb = X(ch.pts[i + 1].uv);
            double c = nearest(c0, 0.5 * (xa + xb), P);
            if (!((xa - c) * (xb - c) < 0 || xa == c)) continue;
            if (atPole(ch.pts[i]) || atPole(ch.pts[i + 1]) || inRing(ch.pts[i], ch.pts[i + 1])) return false;
            crossings++;
          }
          if (crossings != 1) return false;
        }
        return true;
      };
      std::vector<double> candidates;
      if (!near) candidates.push_back(lo);
      {
        std::vector<double> regular;
        for (size_t k = 0; k < chains.size(); k++)
          for (const BoundaryPoint& q : chains[k].pts) {
            if (atPole(q)) continue;
            double r = std::fmod(X(q.uv) - lo, P);
            regular.push_back(r < 0 ? r + P : r);
          }
        std::sort(regular.begin(), regular.end());
        std::vector<std::pair<double, double>> gaps;  // width, middle
        for (size_t i = 0; i < regular.size(); i++) {
          double a = regular[i], b = i + 1 < regular.size() ? regular[i + 1] : regular[0] + P;
          if (b > a) gaps.push_back({b - a, lo + std::fmod(0.5 * (a + b), P)});
        }
        std::stable_sort(gaps.begin(), gaps.end(), [](auto& x, auto& y) { return x.first > y.first; });
        for (auto& g : gaps) candidates.push_back(g.second);
      }
      for (double c : candidates)
        if (once(c)) return c;
      return NAN;
    };
    double cut = search();
    // A band between two winding loops that no iso-line crosses once each (a thread: its flanks' helices running
    // round the band's length, bug24593 #49): a line leaning by shear, tried where the other coordinate doesn't wrap,
    // 64 slopes evenly over +/-4 periods across the band's height, the least leaning first; then each long use's own
    // slope (one spanning half the band's height or more): parallel flanks steeper than that grid (2.stp #3172's
    // thread, some 70 turns in 35 mm), which a cut with their slope crosses neither of. A loop whose uses turn (a V
    // down one flank and up the next) has no slope that keeps it monotone, and its uses' own slopes say little where
    // its flanks differ: which slopes cross it once depends on where its turns lie. Iso-lines first: a face one cuts
    // is cut as before.
    const int oth = 1 - d;
    if (std::isnan(cut) && W.size() == 2 && pole < 0 && !(F.period[oth] > 0)) {
      double yLo = kInf, yHi = -kInf;
      for (int w : W)
        for (const BoundaryPoint& q : chains[w].pts) {
          const double y = d ? q.uv.x : q.uv.y;
          yLo = std::min(yLo, y), yHi = std::max(yHi, y);
        }
      if (yHi > yLo && P > 0) {
        constexpr int kSlopes = 64;
        constexpr double kPeriods = 4;
        const double most = kPeriods * P / (yHi - yLo);
        std::vector<double> slopes;
        for (int k = 0; k < kSlopes; k++) slopes.push_back(-most + 2 * most * (k + 0.5) / kSlopes);
        std::stable_sort(slopes.begin(), slopes.end(), [](double x, double y) { return std::fabs(x) < std::fabs(y); });
        y0 = yLo;
        for (double k : slopes) {
          shear = k;
          if (!std::isnan(cut = search())) break;
        }
        std::vector<double> own;
        for (int w : W) {
          const Chain& ch = chains[w];
          for (size_t i = 0, j; i < ch.pts.size(); i = j + 1) {
            for (j = i; j + 1 < ch.pts.size() && ch.owner[j + 1] == ch.owner[i];) j++;
            const Vec2 a = ch.pts[i].uv, b = ch.pts[j].uv;
            const double dy = d ? b.x - a.x : b.y - a.y, dx = d ? b.y - a.y : b.x - a.x;
            if (!(std::fabs(dy) >= 0.5 * (yHi - yLo))) continue;
            const double k = dx / dy;
            bool seen = false;
            for (double o : own) seen = seen || std::fabs(o - k) <= 1e-9 * std::fabs(k);
            if (!seen) own.push_back(k);
          }
        }
        for (size_t i = 0; i < own.size() && std::isnan(cut); i++) {
          shear = own[i];
          cut = search();
        }
      }
      if (std::isnan(cut)) shear = 0, y0 = 0;
    }
    if (std::isnan(cut)) {
      F.status = Status::unsupported;
      F.why = "no cut crossing each winding loop once away from a pole";
      return;
    }
    F.cutDir = d, F.cut = cut, F.pole = pole, F.shear = shear, F.shearAt = y0;
    F.loopA = loopOf[W[0]];
    F.loopB = W.size() == 2 ? loopOf[W[1]] : -1;
    // Each winding loop's crossing: the span where its values pass cut + k P, solved for the edge's parameter.
    for (size_t j = 0; j < W.size(); j++) {
      const Chain& ch = chains[W[j]];
      int found = 0;
      for (size_t i = 0; i + 1 < ch.pts.size(); i++) {
        double xa = X(ch.pts[i].uv), xb = X(ch.pts[i + 1].uv);
        double c = nearest(cut, 0.5 * (xa + xb), P);
        if (!((xa - c) * (xb - c) < 0 || xa == c)) continue;
        found++;
        if (found > 1) continue;
        const BoundaryPoint& A = ch.pts[i];
        const BoundaryPoint& B = ch.pts[i + 1];
        if (xa == c && A.kind == BoundaryPoint::edgeSample) {
          F.cross[j] = {A.edgeIndex, edges[A.edgeIndex].s.t[A.sample]};
          continue;
        }
        if (A.kind != BoundaryPoint::edgeSample || B.kind != BoundaryPoint::edgeSample || ch.owner[i] < 0 ||
          ch.owner[i + 1] < 0) {
          found = 99;
          continue;
        }
        int e = A.edgeIndex, co = ch.owner[i], as = A.sample, bs = B.sample;
        // Where A's and B's edges don't give the span (below): as consecutive samples of B's owner, the coedge it
        // lies on (each point after the first is its owner's, the closing point the last coedge's), at A's and B's
        // points within its edge's tolerance. An edge whose two samples are both junctions has no point of its own in
        // the chain: its first is the edge before's last, its last the closing point, which carries the first
        // coedge's edge.
        auto inOwner = [&] {
          const int c2 = ch.owner[i + 1], e2 = m.coedgeEdge(c2);
          const CoedgeSamples& s2 = coedges[c2].s;
          const double et = tols.edge(e2);
          for (size_t q = 0; q + 1 < s2.index.size(); q++)
            if (norm(edges[e2].s.points[s2.index[q]] - A.point) <= et &&
              norm(edges[e2].s.points[s2.index[q + 1]] - B.point) <= et) {
              e = e2, co = c2, as = s2.index[q], bs = s2.index[q + 1];
              return true;
            }
          return false;
        };
        if (A.edgeIndex != B.edgeIndex) {
          // Across a junction, whose point carries one edge though it ends one and starts the other: the span is the
          // edge whose sample next to one end is the other's point (B's next to it A's: from a junction into the next
          // edge; else A's, into the loop's closing point, which carries the first coedge's edge).
          auto next = [&](int edge, int sample, Vec3 to) {
            for (int j : {sample - 1, sample + 1})
              if (j >= 0 && j < static_cast<int>(edges[edge].s.points.size()) &&
                norm(edges[edge].s.points[j] - to) == 0)
                return j;
            return -1;
          };
          if (int j = next(B.edgeIndex, B.sample, A.point); j >= 0) {
            e = B.edgeIndex, co = ch.owner[i + 1], as = j, bs = B.sample;
          } else if (int k = next(A.edgeIndex, A.sample, B.point); k >= 0) {
            e = A.edgeIndex, co = ch.owner[i], as = A.sample, bs = k;
          } else if (!inOwner()) {
            found = 99;
            continue;
          }
        }
        // A closed edge's first and last samples are one point: the loop's closing point carries one of them, so the
        // span's other end may be either (the sample adjacent to A's).
        int last = static_cast<int>(edges[e].s.t.size()) - 1;
        if (std::abs(as - bs) != 1 && edges[e].closed) {
          if (bs == last || bs == 0) bs = (bs == last ? 0 : last);
          if (std::abs(as - bs) != 1 && (as == last || as == 0)) as = (as == last ? 0 : last);
        }
        if (std::abs(as - bs) != 1 && !inOwner()) {
          found = 99;
          continue;
        }
        double ta = edges[e].s.t[as], tb = edges[e].s.t[bs];
        // The shift this coedge has in the chain, so the solve compares like with like.
        Vec2 raw = coedges[co].s.uv[0];
        double shiftD = 0;
        for (size_t q = 0; q < coedges[co].s.index.size(); q++)
          if (coedges[co].s.index[q] == as) {
            raw = coedges[co].s.uv[q];
            shiftD = xa - X(raw);
          }
        // (Each value taken in the copy nearest the chord's between A's and B's, not A's: a span leaning across the cut
        // can pass over half a period of X, a steep shear's (2.stp #3172's, 4.5 of 6.3 along a line edge).)
        double fa = xa - c;
        const double t0 = ta, t1 = tb;
        Vec2 hint = raw;
        for (int it = 0; it < 80; it++) {
          double tm = 0.5 * (ta + tb);
          Vec2 q = coedgeUv(co, tm, hint);
          double xm = nearest(X(q) + shiftD, xa + (xb - xa) * (tm - t0) / (t1 - t0), P) - c;
          if ((xm < 0) == (fa < 0)) ta = tm, fa = xm;
          else tb = tm;
          hint = q;
        }
        F.cross[j] = {e, 0.5 * (ta + tb)};
      }
      if (found != 1) {
        F.status = Status::unsupported;
        F.why = "a winding loop's crossing of the cut not found once along its edges";
        F.cutDir = -1;
        return;
      }
    }
    // The crossings as samples of their edges; those edges' coedges redone.
    for (size_t j = 0; j < W.size(); j++) {
      int e = F.cross[j].edge;
      F.cross[j].t = insertSample(e, F.cross[j].t);
      for (int c : edges[e].coedges) computeCoedge(c);
    }
    // The pseudo-edge along the cut, from loop A's crossing to loop B's (or the pole).
    Vec3 pa = sampleAtT(F.cross[0].edge, F.cross[0].t), pb;
    double va = valueAt(f, F.loopA, F.cross[0], other), vb;
    if (pole >= 0) {
      F.cross[1] = {-1, 0};
      pb = F.sing[pole].point, vb = F.sing[pole].at;
    } else {
      pb = sampleAtT(F.cross[1].edge, F.cross[1].t);
      vb = valueAt(f, F.loopB, F.cross[1], other);
      // Where the cut's own direction is periodic too (a torus), from A the way the face lies: to the left of A's
      // direction (+v of a loop running +u, -u of one running +v; the other way where the face's sense is false).
      double Po = F.period[other];
      if (Po > 0) {
        double side = (d == 0 ? 1 : -1) * chains[W[0]].winding[d] * (m.faceSameSense(f) ? 1 : -1);
        double ahead = std::fmod((vb - va) * side, Po);
        if (ahead <= 0) ahead += Po;
        vb = va + side * ahead;
      }
    }
    Edge E;
    E.face = f, E.free = other, E.fixed = cut;
    E.geom = std::make_unique<IsoGeom>(*F.s, other, cut, shear, y0);
    E.ends[0] = pa, E.ends[1] = pb;
    E.spacing = F.spacing;
    Status st;
    E.s.t = sample(*E.geom, va, vb, false, criteria(E.spacing), st);
    E.s.status = st;
    if (F.pseudo >= 0) {
      edges[F.pseudo] = std::move(E);
    } else {
      F.pseudo = static_cast<int>(edges.size());
      edges.push_back(std::move(E));
    }
    points(F.pseudo);
  }

  Vec3 sampleAtT(int e, double t) const {
    const Edge& E = edges[e];
    for (size_t i = 0; i < E.s.t.size(); i++)
      if (E.s.t[i] == t) return E.s.points[i];
    return E.geom->at(t);
  }
  /**
   * Each face whose cut crossing is no longer among its edge's samples (a ring cut removed it, or an undo restored the
   * edge without it) cut again, its pseudo-edge replaced, its gaps searched as they now are (none inside a ring).
   */
  void remakeLostCuts() {
    for (int f = 0; f < static_cast<int>(faces.size()); f++) {
      const Face& F = faces[f];
      if (F.cutDir < 0 || F.pseudo < 0 || !F.s) continue;
      bool lost = false;
      for (const Crossing& x : F.cross) lost = lost || (x.edge >= 0 && sampleIndex(x.edge, x.t) < 0);
      if (lost) makeCut(f);
    }
  }
  int sampleIndex(int e, double t) const {
    const Edge& E = edges[e];
    for (size_t i = 0; i < E.s.t.size(); i++)
      if (E.s.t[i] == t) return static_cast<int>(i);
    return -1;
  }
  /** The `dim` coordinate of a crossing sample in face f's loop l (its coedge there). */
  double valueAt(int f, int l, const Crossing& x, int dim) const {
    int idx = sampleIndex(x.edge, x.t);
    for (int c : bounding(l))
      if (m.coedgeEdge(c) == x.edge && coedges[c].face == f)
        for (size_t i = 0; i < coedges[c].s.index.size(); i++)
          if (coedges[c].s.index[i] == idx) return dim ? coedges[c].s.uv[i].y : coedges[c].s.uv[i].x;
    return 0;
  }

  FaceBoundary face(int f) const {
    FaceBoundary out;
    const Face& F = faces[f];
    // How far its edges lie off its surface (FaceBoundary::offSurface): each use's curve as placed, and an edge or
    // vertex healing grew past repair at the tolerance it grew to, judged by the one healing started from (the face's
    // own grown with it); the worst by its multiple of max(d, that tolerance).
    auto off = [&](double d, double from, int edge, int vertex) {
      const double within = std::fmax(o.deflection, from > 0 ? from : tols.face(f));
      if (!(within > 0) || (out.offSurface > 0 && d / within <= out.offSurface / out.offSurfaceWithin)) return;
      out.offSurface = d, out.offSurfaceWithin = within, out.offSurfaceEdge = edge, out.offSurfaceVertex = vertex;
    };
    for (int k = 0; k < m.faceLoopCount(f); k++) {
      const int l = m.faceFirstLoop(f) + k;
      if (m.loopKind(l) == CBR_LOOP_VERTEX) {
        const int vx = m.loopFirst(l);
        if (vx >= 0 && vx < static_cast<int>(vertexPast.size()) && !vertexPast[vx].empty())
          off(vertexPastTo[vx], vertexPastFrom[vx], -1, vx);
        continue;
      }
      for (int j = 0; j < m.loopCount(l); j++) {
        const int c = m.loopFirst(l) + j, e = m.coedgeEdge(c);
        if (coedges[c].offSurface > 0) off(coedges[c].offSurface, 0, e, -1);
        if (e < static_cast<int>(edgePast.size()) && !edgePast[e].empty()) off(edgePastTo[e], edgePastFrom[e], e, -1);
        for (int vx : {m.edgeStart(e), m.edgeEnd(e)})
          if (vx >= 0 && vx < static_cast<int>(vertexPast.size()) && !vertexPast[vx].empty())
            off(vertexPastTo[vx], vertexPastFrom[vx], -1, vx);
      }
    }
    // (The first cause found is the one given.)
    auto because = [&](const char* why) {
      if (out.cause.empty() && why) out.cause = why;
    };
    if (!F.s) {
      out.status = F.status == Status::ok ? Status::unsupported : F.status;
      because("its surface not made");
      return out;
    }
    out.status = F.status;
    out.againstSense = F.againstSense;
    out.holesOnly = F.holesOnly && F.natural != Face::Natural::none;
    because(F.why);
    if (F.status != Status::ok && F.cutDir < 0 && F.status != Status::singular) return out;
    std::vector<std::vector<BoundaryPoint>> loops;
    std::vector<BoundaryPoint> joined, joinedB;
    int atPole = 0;  // edge loops dropped as lying on a pole line
    int edgeLoops = 0;
    // (The first loop dropped at a pole: its uses' own samples in order, each junction once, no pole line between
    // them; kept where it is the face's one loop.)
    std::vector<BoundaryPoint> poleLoop;
    auto keepPoleLoop = [&](const std::vector<int>& all) {
      if (!poleLoop.empty()) return;
      std::vector<BoundaryPoint> pts;
      auto same = [](Vec3 a, Vec3 b) { return a.x == b.x && a.y == b.y && a.z == b.z; };
      for (int c : all) {
        std::vector<BoundaryPoint> run;
        std::vector<int> owner;
        coedgePoints(c, {0, 0}, run, owner, 0);
        for (const BoundaryPoint& q : run)
          if (q.kind == BoundaryPoint::edgeSample && (pts.empty() || !same(pts.back().point, q.point)))
            pts.push_back(q);
      }
      if (pts.size() > 1 && same(pts.front().point, pts.back().point)) pts.pop_back();
      if (pts.size() >= 3) poleLoop = std::move(pts);
    };
    for (int i = 0; i < m.faceLoopCount(f); i++) {
      int l = m.faceFirstLoop(f) + i;
      if (m.loopKind(l) == CBR_LOOP_VERTEX) {
        Vec3 p = m.vertexPoint(m.loopFirst(l));
        if (poleAt(f, p) >= 0) continue;  // a pole: its line comes with the cut
        SurfaceInversion si = invert(f, p, nullptr);
        out.interior.push_back({{BoundaryPoint::vertexPoint, si.uv, -1, -1, p}});
        continue;
      }
      edgeLoops++;
      std::vector<int> internal;
      // (A loop's uses wholly at a pole kept unless its face needs a cut, as makeCut found, or dropPoleUses asked:
      // FaceBoundary::keptPoleUses.)
      const std::vector<int> all = bounding(l, &internal), offPole = offPoles(f, all);
      const bool drop = F.cutDir >= 0 || (f < static_cast<int>(dropPole.size()) && dropPole[f]);
      std::vector<int> cs = all;
      if (offPole.size() != all.size()) {
        // (Kept, each, only where an other face has its edge off its own poles: left out there, its samples there
        // would have no match. An edge no other face has, or each at a pole too, left out as before.)
        const std::set<int> on(offPole.begin(), offPole.end());
        cs.clear();
        for (int c : all) {
          const bool atPole = !on.count(c), keep = !atPole || (!drop && sharedOffPole(c));
          if (keep) cs.push_back(c);
          if (atPole) (keep ? out.keptPoleUses : out.droppedPoleUses) = true;
        }
      }
      for (int c : internal) {
        std::vector<BoundaryPoint> run;
        std::vector<int> owner;
        coedgePoints(c, {0, 0}, run, owner, 0);
        out.interior.push_back(run);
      }
      if (cs.empty()) continue;
      if (curvelessPole(f, cs) >= 0) {  // (its pole line comes with the cut)
        atPole++;
        continue;
      }
      Chain ch = chain(f, cs, &all);
      if (ch.pts.size() >= 2 && chainPole(f, ch) >= 0) {  // (its pole line comes with the cut)
        atPole++;
        keepPoleLoop(all);
        continue;
      }
      out.status = worse(out.status, ch.status);
      if (ch.status != Status::ok) because(chainWhy(cs, ch.status));
      // (A loop with a coedge that has no samples, its edge unsampled: no chain, the status says why.)
      if (ch.pts.size() < 2) {
        out.status = worse(out.status, Status::invalidModel);
        because("a loop with an edge not sampled");
        continue;
      }
      if (l != F.loopA && l != F.loopB) {
        ch.pts.pop_back();
        loops.push_back(std::move(ch.pts));
        continue;
      }
      if (F.cutDir < 0) {
        ch.pts.pop_back();
        loops.push_back(std::move(ch.pts));
        continue;
      }
      // A winding loop, rotated to start at its crossing.
      const Crossing& x = l == F.loopA ? F.cross[0] : F.cross[1];
      int idx = sampleIndex(x.edge, x.t);
      size_t r = ch.pts.size();
      for (size_t k = 0; k + 1 < ch.pts.size() && r == ch.pts.size(); k++)
        if (ch.pts[k].kind == BoundaryPoint::edgeSample && ch.pts[k].edgeIndex == x.edge && ch.pts[k].sample == idx)
          r = k;
      if (r == ch.pts.size()) {
        out.status = worse(out.status, Status::invalidModel);
        because("a winding loop's crossing of the cut not among its samples");
        ch.pts.pop_back();
        loops.push_back(std::move(ch.pts));
        continue;
      }
      Vec2 wrap = ch.pts.back().uv - ch.pts.front().uv;
      std::vector<BoundaryPoint> rot(ch.pts.begin() + static_cast<long>(r), ch.pts.end() - 1);
      for (size_t k = 0; k <= r; k++) {
        BoundaryPoint q = ch.pts[k];
        q.uv = q.uv + wrap;
        rot.push_back(q);
      }
      if (l == F.loopA) joined.swap(rot);
      else joinedB.swap(rot);  // loop B, joined below
    }
    // (Joined only where every winding loop's crossing was found: else the face has failed, said above. A cut made
    // again and not found keeps its crossings as they were, lost.)
    if (F.cutDir >= 0 && !joined.empty() && (F.loopB < 0 || !joinedB.empty())) {
      int d = F.cutDir;
      double P = F.period[d];
      const Edge& E = edges[F.pseudo];
      int n = static_cast<int>(E.s.t.size());
      Vec2 aStart = joined.front().uv, aEnd = joined.back().uv;
      std::vector<BoundaryPoint> B = std::move(joinedB);
      // (The cut's values along its own direction, shifted by periods there to start at A's crossing as A is placed.)
      int other = 1 - d;
      double Po = F.period[other], a0 = other ? aEnd.y : aEnd.x;
      double offO = Po > 0 ? nearest(E.s.t.front(), a0, Po) - E.s.t.front() : 0;
      // (A sample's d value: the cut's at A's crossing, `at`, leaning with the cut's shear from there.)
      auto pseudoPoint = [&](int i, double at) {
        const double x = at + F.shear * (E.s.t[i] - E.s.t.front());
        Vec2 q = d == 0 ? Vec2{x, E.s.t[i] + offO} : Vec2{E.s.t[i] + offO, x};
        return BoundaryPoint{BoundaryPoint::pseudoSample, q, F.pseudo, i, E.s.points[i]};
      };
      // (The cut's d value at A's crossing, E.s.t.front(), as A's end and start are placed.)
      const double at0 = F.cut + F.shear * (E.s.t.front() - F.shearAt);
      double atEnd = nearest(at0, d ? aEnd.y : aEnd.x, P), atStart = nearest(at0, d ? aStart.y : aStart.x, P);
      std::vector<BoundaryPoint> loop = joined;  // A, from its crossing round to it again
      // Up the cut at A's end.
      for (int i = 1; i < n - 1; i++) loop.push_back(pseudoPoint(i, atEnd));
      if (F.loopB >= 0) {
        // B from its crossing, shifted to start at A's end, round to A's start.
        Vec2 sh{0, 0};
        double bx = d ? B.front().uv.y : B.front().uv.x, bo = other ? B.front().uv.y : B.front().uv.x;
        (d ? sh.y : sh.x) = nearest(bx, (d ? aEnd.y : aEnd.x) + F.shear * (E.s.t.back() - E.s.t.front()), P) - bx;
        if (Po > 0) (other ? sh.y : sh.x) = nearest(bo, E.s.t.back() + offO, Po) - bo;
        for (BoundaryPoint q : B) {
          q.uv = q.uv + sh;
          loop.push_back(q);
        }
      } else {
        // The pole line from A's end across the period back to A's start.
        BoundaryPoint top = pseudoPoint(n - 1, atEnd);
        top.uv = d == 0 ? Vec2{atEnd, F.sing[F.pole].at} : Vec2{F.sing[F.pole].at, atEnd};
        loop.push_back(top);
        std::vector<int> owner;
        Vec2 to = d == 0 ? Vec2{atStart, F.sing[F.pole].at} : Vec2{F.sing[F.pole].at, atStart};
        poleFill(f, F.pole, top.uv, to, loop, owner);
        BoundaryPoint back = top;
        back.uv = to;
        loop.push_back(back);
      }
      // Down the cut at A's start; the loop closes on A's first point, the cut's foot there.
      for (int i = n - 2; i >= 1; i--) loop.push_back(pseudoPoint(i, atStart));
      loops.insert(loops.begin(), std::move(loop));
    }
    // A face of holes only: its natural extent their outer loop (makeCut), first.
    if (F.holesOnly && F.natural != Face::Natural::none) loops.insert(loops.begin(), naturalLoop(f));
    // Along a period, each loop's own unwrapping puts it anywhere a period apart: every loop but the widest (the cut's
    // joined one where there is one) shifted by whole periods to its middle within the widest's span (a hole in a
    // band is inside the band's period, not one beyond).
    for (int d = 0; d < 2 && loops.size() > 1; d++) {
      double P = F.period[d];
      if (!(P > 0)) continue;
      auto span = [&](const std::vector<BoundaryPoint>& l) {
        double lo = INFINITY, hi = -INFINITY;
        for (const BoundaryPoint& q : l) lo = std::min(lo, d ? q.uv.y : q.uv.x), hi = std::max(hi, d ? q.uv.y : q.uv.x);
        return std::make_pair(lo, hi);
      };
      size_t ref = 0;
      if (F.cutDir < 0)
        for (size_t i = 1; i < loops.size(); i++) {
          auto a = span(loops[i]), b = span(loops[ref]);
          if (a.second - a.first > b.second - b.first) ref = i;
        }
      auto [lo, hi] = span(loops[ref]);
      for (size_t i = 0; i < loops.size(); i++) {
        if (i == ref) continue;
        auto [a, b] = span(loops[i]);
        double mid = 0.5 * (a + b), k = 0;
        if (mid < lo) k = std::ceil((lo - mid) / P);
        else if (mid > hi) k = -std::ceil((mid - hi) / P);
        if (k == 0) continue;
        for (BoundaryPoint& q : loops[i]) (d ? q.uv.y : q.uv.x) += k * P;
      }
    }
    // Nothing but vertex loops, or no loops (a sphere bounded by a point): the surface's natural extent, where it
    // has one (makeNatural).
    if (loops.empty() && F.natural != Face::Natural::none) loops.push_back(naturalLoop(f));
    // The face's one edge loop wholly at a pole: kept as its uses run, for the fan (FaceBoundary::loopAtPole).
    if (loops.empty() && atPole == 1 && edgeLoops == 1 && !poleLoop.empty()) {
      loops.push_back(std::move(poleLoop));
      out.loopAtPole = true;
    }
    if (!m.faceSameSense(f))
      for (auto& l : loops) std::reverse(l.begin(), l.end());
    if (loops.empty() && atPole > 0) {
      // Every edge loop within the tolerance of a pole (a face about as small as its tolerance there, or a loop that
      // doesn't close at one): nothing to mesh, and not a face without loops.
      out.status = worse(out.status, Status::invalidModel);
      because("its edge loops all within the tolerance of a pole");
    } else if (loops.empty()) {
      out.status = worse(out.status, Status::unsupported);
      because("no edge loops, and its surface's natural extent doesn't close (a whole plane, cylinder or cone)");
    }
    // A sample at a pole (its point within the tolerance of it, as poleAt has it) on the pole line in (u, v): its free
    // coordinate there is a neighbour's (computeCoedge), its other one its own, off the line, so S there can be far
    // from its point and the line's fill beside it stubs in and out (LMP1 #172878 face #1063482: edge #563481's end,
    // 0.149 from the pole, took the meridian it came down by, 0.3 off; OCC5099 #14343 face #7855). On the line, S
    // is the pole, within the tolerance. Only where the loop runs along that pole line next to it (a pole-line point
    // beside it): a loop merely passing within the tolerance of a pole keeps its (u, v), which moved would turn the
    // triangles beside them.
    for (auto& l : loops) {
      const size_t n = l.size();
      std::vector<Vec2> moved(n);
      std::vector<char> move(n, 0);
      for (size_t i = 0; i < n; i++) {
        const BoundaryPoint& q = l[i];
        if (q.kind != BoundaryPoint::edgeSample || n < 3) continue;
        const int p = poleAt(f, q.point);
        if (p < 0) continue;
        const BoundaryPoint &a = l[(i + n - 1) % n], &b = l[(i + 1) % n];
        if (a.kind != BoundaryPoint::poleLine && b.kind != BoundaryPoint::poleLine) continue;
        moved[i] = q.uv, (F.sing[p].isoU ? moved[i].x : moved[i].y) = F.sing[p].at, move[i] = 1;
      }
      for (size_t i = 0; i < n; i++)
        if (move[i]) l[i].uv = moved[i];
    }
    out.foldsRepaired = repairFolds(f, loops) + repairSpikes(f, loops) + repairTouches(f, loops);
    out.loops = std::move(loops);
    return out;
  }
};

EdgeMesh::EdgeMesh(const Model& model, const EdgeOptions& options, const std::vector<double>& faceSpacing)
  : impl_(new Impl(model, options)) {
  Impl& I = *impl_;
  const Model& m = model;
  I.nModel = m.edges();
  I.faces.resize(m.faces());
  I.coedges.resize(m.coedges());
  I.edges.resize(I.nModel);
  for (int f = 0; f < m.faces(); f++) {
    Impl::Face& F = I.faces[f];
    Status st;
    F.s = closedSurface(m, I.tols, f, st);
    if (!F.s) {
      F.status = st;
      continue;
    }
    F.dom = F.s->domain();
    F.period[0] = F.dom.uPeriod, F.period[1] = F.dom.vPeriod;
    F.lo[0] = F.dom.u.lo, F.lo[1] = F.dom.v.lo;
    F.s->singularities(F.sing);
    F.spacing = f < static_cast<int>(faceSpacing.size()) ? faceSpacing[f] : kInf;
    for (int i = 0; i < m.faceLoopCount(f); i++) {
      int l = m.faceFirstLoop(f) + i;
      if (m.loopKind(l) != CBR_LOOP_EDGE) continue;
      for (int k = 0; k < m.loopCount(l); k++) {
        int c = m.loopFirst(l) + k;
        I.coedges[c].face = f;
        I.edges[m.coedgeEdge(c)].coedges.push_back(c);
      }
    }
  }
  for (int c = 0; c < m.coedges(); c++) {
    Status st;
    if (m.coedgePcurve(c) >= 0) I.coedges[c].pcurve = makeCurve(m, m.coedgePcurve(c), st);
  }
  I.prevUse.assign(m.coedges(), -1), I.nextUse.assign(m.coedges(), -1);
  for (int l = 0; l < m.loops(); l++) {
    if (m.loopKind(l) != CBR_LOOP_EDGE) continue;
    const std::vector<int> cs = I.bounding(l);
    const int K = static_cast<int>(cs.size());
    for (int k = 0; k < K; k++) I.prevUse[cs[k]] = cs[(k + K - 1) % K], I.nextUse[cs[k]] = cs[(k + 1) % K];
  }
  for (int f = 0; f < m.faces(); f++) {
    std::map<int, int> junctions;
    for (int i = 0; i < m.faceLoopCount(f); i++) {
      const int l = m.faceFirstLoop(f) + i;
      if (m.loopKind(l) != CBR_LOOP_EDGE) continue;
      for (int c : I.bounding(l)) {
        const int e = m.coedgeEdge(c);
        const int v = m.coedgeOrientation(c) == CBR_ORIENTATION_REVERSED ? m.edgeEnd(e) : m.edgeStart(e);
        if (v >= 0 && ++junctions[v] == 2) I.pinches.insert({f, v});
      }
    }
  }
  if (cba_view v[CBA_COLUMN_COUNT]; options.analysis && cba_open(options.analysis, options.analysisSize, v) == 0)
    I.readAnalysis(v);
  for (int e = 0; e < I.nModel; e++) {
    Impl::Edge& E = I.edges[e];
    E.start = m.edgeStart(e), E.end = m.edgeEnd(e);
    E.closed = E.start >= 0 && E.start == E.end;
    for (int c : E.coedges) E.spacing = std::min(E.spacing, I.faces[I.coedges[c].face].spacing);
    Status st = Status::ok;
    if (m.edgeCurve(e) >= 0) {
      E.curve = makeCurve(m, m.edgeCurve(e), st);
      if (E.curve) E.geom = std::make_unique<CurveGeom>(*E.curve);
    } else {
      // No 3D curve: through its first use's p-curve on that face's surface.
      for (int c : E.coedges)
        if (!E.geom && I.coedges[c].pcurve && I.faces[I.coedges[c].face].s) {
          E.curve = makeCurve(m, m.coedgePcurve(c), st);
          E.face = I.coedges[c].face;
          E.pcurveOnly = true;
          E.geom = std::make_unique<ComposedGeom>(*I.faces[E.face].s, *E.curve);
          Range r = m.edgeRange(e);
          if (std::isnan(r.lo)) E.useRange = {I.coedgeRange(c, 0), I.coedgeRange(c, 1)};
        }
      if (!E.geom) st = Status::invalidModel;
    }
    E.s.status = E.geom ? Status::ok : (st == Status::ok ? Status::unsupported : st);
    if (options.progress) options.progress(e, I.nModel + m.coedges(), -1);
    I.sampleModelEdge(e);
  }
  I.projectMissing();
  for (int c = 0; c < m.coedges(); c++) {
    if (options.progress) options.progress(I.nModel + c, I.nModel + m.coedges(), I.coedges[c].face);
    I.computeCoedge(c);
  }
  for (int e = 0; e < I.nModel; e++) I.dropReversals(e);
  for (int f = 0; f < m.faces(); f++) I.dropCusps(f);
  I.samplePoleCrossings();
  // Pole lines' density: the face's coedges' samples per period along it, at least kMinPolePoints.
  for (int f = 0; f < m.faces(); f++) {
    Impl::Face& F = I.faces[f];
    if (!F.s) continue;
    for (int i = 0; i < m.faceLoopCount(f); i++) {
      int l = m.faceFirstLoop(f) + i;
      if (m.loopKind(l) != CBR_LOOP_EDGE) continue;
      for (int k = 0; k < m.loopCount(l); k++) {
        const CoedgeSamples& s = I.coedges[m.loopFirst(l) + k].s;
        if (s.uv.size() < 2) continue;
        for (int d = 0; d < 2; d++) {
          double P = F.period[d];
          double ext = std::fabs(d ? s.uv.back().y - s.uv.front().y : s.uv.back().x - s.uv.front().x);
          if (P > 0 && ext >= 0.5 * P)
            F.polePerPeriod = std::max(F.polePerPeriod, static_cast<int>(std::ceil((s.uv.size() - 1) * P / ext)));
        }
      }
    }
  }
  for (int f = 0; f < m.faces(); f++)
    if (I.faces[f].s) I.makeCut(f);
}

EdgeMesh::~EdgeMesh() { delete impl_; }

int EdgeMesh::edgeCount() const { return static_cast<int>(impl_->edges.size()); }
int EdgeMesh::loosen(int f) {
  Impl& I = *impl_;
  int n = 0;
  for (size_t c = 0; c < I.coedges.size(); c++) {
    Impl::Coedge& C = I.coedges[c];
    if (C.face != f || C.loose || !C.projected || !C.pcurve || C.healedTol > 0) continue;
    const int e = I.m.coedgeEdge(static_cast<int>(c));
    const double tight = std::min(I.tols.edge(e), kMeshTolerance * I.o.deflection);
    // (The uses the tight fit took only because it may lie within the edge's tolerance: their curve off the surface
    // past the tight tolerance, where a fit to it alone would fail.)
    if (!(C.offSurface > tight && C.offSurface <= I.tols.edge(e))) continue;
    C.loose = true;
    C.pcurve.reset();
    C.projected = false;
    I.projectUse(static_cast<int>(c));
    I.computeCoedge(static_cast<int>(c));
    n++;
  }
  return n;
}
bool EdgeMesh::isPseudo(int e) const { return e >= impl_->nModel; }
const EdgeSamples& EdgeMesh::edge(int e) const { return impl_->edges[e].s; }
Vec3 EdgeMesh::point(int e, double t) const {
  const Impl::Edge& E = impl_->edges[e];
  return E.geom ? E.geom->at(t) : Vec3{NAN, NAN, NAN};
}
const CoedgeSamples& EdgeMesh::coedge(int c) const { return impl_->coedges[c].s; }
const ProjectionCounts& EdgeMesh::projections() const { return impl_->projections; }
const TraceCounts& EdgeMesh::traces() const { return impl_->traces; }
GivenPcurveCounts EdgeMesh::givenPcurves() const {
  GivenPcurveCounts g;
  for (const auto& C : impl_->coedges)
    if (C.pcurve && !C.pcurveOff && !C.projected && C.s.fromPcurve) {
      g.used++;
      g.offTolerance += C.givenMiss > impl_->tol;
    }
  return g;
}
const std::vector<TraceFallback>& EdgeMesh::traceFallbacks() const { return impl_->traceFallbacks; }
FaceBoundary EdgeMesh::face(int f) const { return impl_->face(f); }

bool EdgeMesh::projection(int c, const Pcurve*& out, bool& twin, double& madeWithin) const {
  if (c < 0 || c >= static_cast<int>(impl_->coedges.size())) return false;
  const Impl::Coedge& C = impl_->coedges[c];
  if (!C.projected || C.pcurveOff || !C.pcurve) return false;
  // (Healing's p-curves, marked projected too, are the model's: not this mesh's to hand on.)
  const auto* pc = dynamic_cast<const ProjectedCurve*>(C.pcurve.get());
  if (!pc) return false;
  out = &pc->p, twin = pc->twin, madeWithin = C.projectedTol;
  return true;
}

bool EdgeMesh::dropPoleUses(int f) {
  revision_++;
  if (f < 0 || f >= static_cast<int>(impl_->faces.size()) || !impl_->face(f).keptPoleUses) return false;
  impl_->dropPole.resize(impl_->faces.size(), 0);
  impl_->dropPole[f] = 1;
  return true;
}

bool EdgeMesh::endSpanFrozen(int e, int span) const {
  const Impl& I = *impl_;
  if (e < 0 || e >= static_cast<int>(I.edges.size())) return false;
  const std::vector<double>& t = I.edges[e].s.t;
  if (t.size() <= 2 || !(span == 0 || span + 2 == static_cast<int>(t.size()))) return false;
  const bool first = span == 0;
  const Vec3 end = first ? I.edges[e].s.points.front() : I.edges[e].s.points.back();
  const double g = first ? t[0] + 0.9 * (t[1] - t[0]) : t.back() + 0.9 * (t[t.size() - 2] - t.back());
  return !(norm(I.edges[e].geom->at(g) - end) > kNearEndMargin * std::fmin(I.tol, 0.1 * I.o.deflection));
}

std::vector<std::pair<size_t, double>> splitPlaces(const std::vector<double>& t, std::vector<double> add,
  std::vector<double> exact) {
  bool up = t.back() > t.front();
  auto before = [&](double a, double b) { return up ? a < b : a > b; };
  std::sort(add.begin(), add.end(), before);
  // Each new one in its span; one within a tenth of the span of the last kept in the same span is dropped.
  std::vector<std::pair<size_t, double>> news;
  size_t sp = 0;  // (the requests sorted, each one's span is at or past the last's)
  for (double x : add) {
    while (sp + 2 < t.size() && !before(x, t[sp + 1])) sp++;
    double width = std::fabs(t[sp + 1] - t[sp]);
    if (!news.empty() && news.back().first == sp && std::fabs(x - news.back().second) < 0.1 * width) continue;
    news.push_back({sp, x});
  }
  // The exact ones in their spans too, each kept (but one at another's parameter), the others' then dropped where
  // within a tenth of the span of one.
  if (!exact.empty()) {
    std::vector<std::pair<size_t, double>> both;
    std::sort(exact.begin(), exact.end(), before);
    sp = 0;
    for (double x : exact) {
      while (sp + 2 < t.size() && !before(x, t[sp + 1])) sp++;
      if (!both.empty() && both.back().second == x) continue;
      both.push_back({sp, x});
    }
    // Each new one against the exact ones in its span (a run of them, both sorted, so a cursor). The new ones kept
    // in a span are already a tenth of it apart.
    const size_t exacts = both.size();
    size_t q = 0;
    for (auto [span, x] : news) {
      const double reach = 0.1 * std::fabs(t[span + 1] - t[span]);
      while (q < exacts && both[q].first < span) q++;
      bool near = false;
      for (size_t r = q; r < exacts && both[r].first == span && !near; r++)
        near = std::fabs(x - both[r].second) < reach;
      if (!near) both.push_back({span, x});
    }
    std::sort(both.begin(), both.end(), [&](const auto& a, const auto& b) { return before(a.second, b.second); });
    news = std::move(both);
  }
  return news;
}

Status EdgeMesh::split(const std::vector<SplitRequest>& requests) {
  revision_++;
  Impl& I = *impl_;
  bool bad = false;
  // Per edge, the new parameters (each at its fraction of its span as it was).
  std::vector<std::vector<double>> add(I.edges.size()), exact(I.edges.size());
  for (const SplitRequest& r : requests) {
    if (r.edge < 0 || r.edge >= static_cast<int>(I.edges.size()) || !std::isfinite(r.fraction)) {
      bad = true;
      continue;
    }
    const std::vector<double>& t = I.edges[r.edge].s.t;
    if (r.span < 0 || r.span + 1 >= static_cast<int>(t.size())) {
      bad = true;
      continue;
    }
    if (r.edge < I.nModel && I.farOff(r.edge)) continue;
    // (No span whose chord is within the refinement floor is split, whatever asks: below it nothing a mesh shows
    // changes, and below the part's tolerance the model can't say where its curve is. The mesher is told such spans
    // are frozen, PartMesher's Domain2::frozen. Except for a crossing, down to kCrossingFloor of the floor: the curves
    // are exact, and their chords must sag under a strip's width however narrow it is.)
    const std::vector<Vec3>& pts = I.edges[r.edge].s.points;
    // (A span with no width in parameter has no point to add between its samples, however far apart they are: an
    // edge's end sample is its vertex, which may lie off the curve's end. A point there, at the curve's end, is
    // dropped again as a reversal, the edge flipping between two states every round: LMP1 #172427's edge 14, a span
    // 1.8e-15 wide and 0.22 mm long.)
    if (!(std::fabs(t[r.span + 1] - t[r.span]) > kNarrowSpan * std::fabs(t.back() - t.front()))) continue;
    if (r.exact) {
      if (!(r.fraction > 1e-9 && r.fraction < 1 - 1e-9)) continue;  // (at a sample: that sample)
      exact[r.edge].push_back(t[r.span] + r.fraction * (t[r.span + 1] - t[r.span]));
      continue;
    }
    if (norm(pts[r.span + 1] - pts[r.span]) <= (r.crossing ? kCrossingFloor : 1) * refinementFloor(I.tol,
      I.o.deflection))
      continue;
    double f = std::clamp(r.fraction, 0.1, 0.9), x = t[r.span] + f * (t[r.span + 1] - t[r.span]);
    // (In an edge's end span the point is kept past dropNearEnds' reach of the end, toward the span's other sample,
    // or the split dropped where even 0.9 of the way isn't: PartMesher freezes such a span, endSpanFrozen.)
    if (t.size() > 2 && (r.span == 0 || r.span + 2 == static_cast<int>(t.size()))) {
      const bool first = r.span == 0;
      const Vec3 end = first ? pts.front() : pts.back();
      const double within = kNearEndMargin * std::fmin(I.tol, 0.1 * I.o.deflection);
      // (g: the fraction of the span from the end.)
      auto at = [&](double g) {
        return first ? t[0] + g * (t[1] - t[0]) : t.back() + g * (t[t.size() - 2] - t.back());
      };
      auto clear = [&](double g) { return norm(I.edges[r.edge].geom->at(at(g)) - end) > within; };
      double g = first ? f : 1 - f;
      if (!clear(g)) {
        if (!clear(0.9)) continue;
        double lo = g, hi = 0.9;
        for (int it = 0; it < 40; it++) {
          const double mid = 0.5 * (lo + hi);
          (clear(mid) ? hi : lo) = mid;
        }
        g = hi;
      }
      x = at(g);
    }
    bool inRing = false;
    for (const Range& g : I.edges[r.edge].s.rings) inRing = inRing || (x > g.lo && x < g.hi);
    if (!inRing) add[r.edge].push_back(x);
  }
  for (size_t e = 0; e < add.size(); e++) {
    if (add[e].empty() && exact[e].empty()) continue;
    Impl::Edge& E = I.edges[e];
    const std::vector<double> t = E.s.t;
    const std::vector<Vec3> pts = E.s.points;
    const std::vector<std::pair<size_t, double>> news = splitPlaces(t, add[e], exact[e]);
    E.s.t.clear();
    E.s.points.clear();
    size_t k = 0;
    for (size_t i = 0; i < t.size(); i++) {
      E.s.t.push_back(t[i]);
      E.s.points.push_back(pts[i]);
      for (; k < news.size() && news[k].first == i; k++) {
        E.s.t.push_back(news[k].second);
        E.s.points.push_back(E.geom->at(news[k].second));
      }
    }
    // (Kept besides the exact splits: the cuts' crossings on this edge, which their faces' loops are joined at;
    // dropped, the face fails, its crossing not among its samples: ohmm-ap242 #1201's small circles at coarse.)
    std::vector<double> keep = exact[e];
    for (const auto& F : I.faces)
      if (F.cutDir >= 0)
        for (const auto& x : F.cross)
          if (x.edge == static_cast<int>(e)) keep.push_back(x.t);
    I.dropNearEnds(static_cast<int>(e), keep);
    // (Each use placed again said, its face named: a slow one, a use by inversion on a costly surface, names itself.)
    for (int c : E.coedges) {
      if (I.o.progress) I.o.progress(c, I.m.coedges(), I.coedges[c].face);
      I.computeCoedge(c);
    }
    if (static_cast<int>(e) < I.nModel) I.dropReversals(static_cast<int>(e));
  }
  return bad ? Status::invalidModel : Status::ok;
}

Status EdgeMesh::respace(const std::vector<double>& faceSpacing) {
  revision_++;
  Impl& I = *impl_;
  for (size_t f = 0; f < I.faces.size() && f < faceSpacing.size(); f++) I.faces[f].spacing = faceSpacing[f];
  // Each edge's spacing: the least of its faces' (its uses', a pseudo-edge's own face's), at most maxSpacing.
  std::vector<double> want(I.edges.size(), I.o.maxSpacing);
  for (size_t e = 0; e < I.edges.size(); e++) {
    Impl::Edge& E = I.edges[e];
    for (int c : E.coedges)
      if (I.coedges[c].face >= 0) want[e] = std::min(want[e], I.faces[I.coedges[c].face].spacing);
    if (static_cast<int>(e) >= I.nModel && E.face >= 0) want[e] = std::min(want[e], I.faces[E.face].spacing);
    E.spacing = std::min(E.spacing, want[e]);
  }
  // Passes of splits, each span longer than that into equal pieces (at most 9 a pass: split's tenth), until none is.
  Status st = Status::ok;
  for (int pass = 0; pass < 16; pass++) {
    std::vector<SplitRequest> requests;
    const double floor = refinementFloor(I.tol, I.o.deflection);
    for (size_t e = 0; e < I.edges.size(); e++) {
      const Impl::Edge& E = I.edges[e];
      if (!E.geom || !(want[e] < kInf) || (static_cast<int>(e) < I.nModel && I.farOff(static_cast<int>(e)))) continue;
      for (size_t i = 0; i + 1 < E.s.points.size(); i++) {
        // A span judged by its length (its chords over 8 pieces, at least its own chord), not its chord alone: an arc
        // whose chord is within the spacing but whose length isn't is split, as sampling at that spacing would have
        // (a loop of two such edges otherwise left 2 points). Not by the length's bound, which the sampler uses: that
        // can run 100 x past the length near a curve's end (tr9_r1001-ec #11's edge 465, split to 5 microns there).
        const double chord = norm(E.s.points[i + 1] - E.s.points[i]);
        double len = 0;
        Vec3 prev = E.s.points[i];
        for (int k = 1; k <= 8; k++) {
          const Vec3 q = k < 8 ? E.geom->at(E.s.t[i] + (E.s.t[i + 1] - E.s.t[i]) * k / 8) : E.s.points[i + 1];
          len += norm(q - prev), prev = q;
        }
        if (!std::isfinite(len)) len = chord;
        len = std::max(len, chord);
        if (!(len > want[e]) || chord <= floor) continue;
        const int n = static_cast<int>(std::min(9.0, std::ceil(len / want[e])));
        for (int k = 1; k < n; k++)
          requests.push_back({static_cast<int32_t>(e), static_cast<int32_t>(i), static_cast<double>(k) / n});
      }
    }
    if (requests.empty()) break;
    const size_t before = I.sampleCount();
    if (split(requests) != Status::ok) st = Status::invalidModel;
    if (I.sampleCount() == before) break;  // (none could be made: within a ring or the floor)
  }
  // A loop of fewer than three points (two edges between the same two vertices, each one chord within the
  // deflection: a lens whose chords coincide, VW #2408's plane #294593): each of its one-span edges a sample at its
  // middle, so it bounds a polygon. On the edges, so every face using them gets the samples.
  for (int f = 0; f < I.m.faces(); f++)
    for (int i = 0; i < I.m.faceLoopCount(f); i++) {
      const int l = I.m.faceFirstLoop(f) + i;
      if (I.m.loopKind(l) != CBR_LOOP_EDGE) continue;
      size_t points = 0;
      for (int k = 0; k < I.m.loopCount(l); k++) {
        const size_t n = I.edges[I.m.coedgeEdge(I.m.loopFirst(l) + k)].s.t.size();
        points += n > 0 ? n - 1 : 0;
      }
      if (points >= 3) continue;
      for (int k = 0; k < I.m.loopCount(l); k++) {
        const int e = I.m.coedgeEdge(I.m.loopFirst(l) + k);
        Impl::Edge& E = I.edges[e];
        if (E.s.t.size() != 2 || !E.geom) continue;
        I.insertSample(e, 0.5 * (E.s.t[0] + E.s.t[1]));
        for (int c : E.coedges) I.computeCoedge(c);
      }
    }
  return st;
}

Status EdgeMesh::cutRings(const std::vector<RingCut>& cuts) {
  revision_++;
  Impl& I = *impl_;
  // (A cut's sample within the refinement floor of an existing one in 3D is that one: no two of an edge's samples a
  // hair apart, a needle between them: cnc-box #92's cone #35567, a ring's crossing 2.1e-5 from the edge's middle.)
  const double floor = refinementFloor(I.tol, I.o.deflection);
  bool bad = false;
  std::set<int> touched;
  for (const RingCut& c : cuts) {
    if (c.edge < 0 || c.edge >= static_cast<int>(I.edges.size()) || !std::isfinite(c.approach) ||
      !std::isfinite(c.crossing) || c.approach == c.crossing) {
      bad = true;
      continue;
    }
    Impl::Edge& E = I.edges[c.edge];
    if (E.s.t.size() < 2 || !E.geom) {
      bad = true;
      continue;
    }
    const double lo = std::min(E.s.t.front(), E.s.t.back()), hi = std::max(E.s.t.front(), E.s.t.back());
    if (c.approach < lo || c.approach > hi || c.crossing < lo || c.crossing > hi) {
      bad = true;
      continue;
    }
    // (A cut from the approach of a ring already on the edge, its crossing inside it, shrinks that ring: the span
    // between the two crossings left as one, to be split as any.)
    bool shrunk = false;
    for (size_t k = 0; k < E.s.rings.size() && !shrunk; k++) {
      const Range old = E.s.rings[k];
      const double near = 1e-6 * (hi - lo);
      const bool fromLo = std::fabs(c.approach - old.lo) <= near, fromHi = std::fabs(c.approach - old.hi) <= near;
      if (!(fromLo || fromHi) || !(c.crossing > old.lo && c.crossing < old.hi)) continue;
      const double b = I.insertSample(c.edge, c.crossing, floor);
      if (b == old.lo || b == old.hi) break;
      E.s.rings[k] = fromLo ? Range{old.lo, b} : Range{b, old.hi};
      touched.insert(c.edge);
      shrunk = true;
    }
    if (shrunk) continue;
    const double a = I.insertSample(c.edge, c.approach, floor);
    double b = I.insertSample(c.edge, c.crossing, floor);
    if (b == a && c.exact) b = I.insertSample(c.edge, c.crossing);
    if (a == b) {
      bad = true;
      continue;
    }
    const Range g{std::min(a, b), std::max(a, b)};
    for (size_t i = 0; i < E.s.t.size();) {
      if (E.s.t[i] > g.lo && E.s.t[i] < g.hi) {
        E.s.t.erase(E.s.t.begin() + static_cast<long>(i));
        E.s.points.erase(E.s.points.begin() + static_cast<long>(i));
      } else {
        i++;
      }
    }
    // (The same ring again, from a face sharing the edge: once.)
    bool again = false;
    for (const Range& o : E.s.rings) again = again || (o.lo == g.lo && o.hi == g.hi);
    if (!again) E.s.rings.push_back(g);
    touched.insert(c.edge);
  }
  for (int e : touched)
    for (int co : I.edges[e].coedges) I.computeCoedge(co);
  I.remakeLostCuts();
  return bad ? Status::invalidModel : Status::ok;
}

void EdgeMesh::restore(int e, const EdgeSamples& saved) {
  revision_++;
  Impl& I = *impl_;
  if (e < 0 || e >= static_cast<int>(I.edges.size())) return;
  I.edges[e].s = saved;
  for (int c : I.edges[e].coedges) I.computeCoedge(c);
  I.remakeLostCuts();
}

} // namespace tesskerne
