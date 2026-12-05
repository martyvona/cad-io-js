// part.h: the edges sampled twice, first to find each face's (u, v) box for its criteria, then with the spacing the
// criteria ask of each face's edges; every face meshed; then rounds of the splits the faces' meshes want (mesh2d.h's
// splitWanted), mapped from their Domain2 segments to edges' spans (found among the face's edges by their points: a
// segment's ends may be labelled with other edges, a junction's point carrying the edge before it), one
// EdgeMesh::split for all, and the faces whose edges changed meshed again. Every face's mesh is made
// from the samples as they finally are, so faces sharing an edge share its points.
#include "tess_kerne/part.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <cstdlib>
#include <map>
#include <memory>
#include <new>
#include <optional>
#include <set>
#include <stdexcept>
#include <tuple>
#include <unordered_map>

#include "cad_geom/creases.h"
#include "cad_geom/geom2d.h"
#include "cad_geom/surface.h"
#include "mesh2d_impl.h"
#include "develop.h"
#include "flip.h"
#include "poles.h"

namespace tesskerne {

/** The deviation check's progress: a report as each face's starts, and again every this many triangles measured. */
constexpr int kDeviationReport = 64;
/** PartOptions::keepSteiner: a face meshed this many times already is seeded with its last mesh's points. */
constexpr int kKeepSteinerFrom = 3;
/**
 * PartOptions::memoryBudget's account, bytes a triangle: what a part keeps of each face's triangles through its rounds
 * (its output, its (u, v), the boundary's points and fixed segments, the C API's output buffers), and what a face's
 * meshing takes of its cap at its height (the mesher's, the flips' and the checks' tables besides). Measured natively
 * on sit-stand-ap203 #1663 (malloc's bytes in use: about 103 kept, 24 more for the output, and 290 for the meshing,
 * the verdicts' own budget apart), rounded up; WebAssembly's 32-bit pointers take less.
 */
constexpr double kKeptBytesPerTriangle = 128, kMeshingBytesPerTriangle = 320;
/** PartOptions::retryStretch: the split rounds after the retries past the rounds' own, at most. */
constexpr int kRetryRounds = 16;
/** PartOptions::areaBalance's passes over the faces at most. */
constexpr int kAreaBalancePasses = 6;
/** collapseAround's tries (a collapse checked) at most, a face: a needle field's hundreds of turned triangles. */
constexpr int kCollapseTries = 2048;
// The sweeps after collapseAround's first that take a collapse lessening the turned triangles it touches.
constexpr int kFewerSweeps = 4;
/**
 * PartOptions::flipShape: the facet-to-surface normal angle (radians) within which a flip counts as neither better nor
 * worse by it, the metric's least angle then deciding.
 */
constexpr double kFlipNormalTie = 1e-3;
/** PartOptions::collapseNeedles' sweeps over a face's needles, at most. */
constexpr int kNeedleSweeps = 4;

using namespace cadgeom;

namespace {

/**
 * A face's criteria answering from its verdicts of its last two meshings where it can (PartOptions::reuseVerdicts):
 * keyed by the corners' exact bits in the order given, so an answer is the one the criteria would give. Their one
 * state, whether any deviation was sampled (SurfaceCriteria::bounded), only ever turns true, and did on the first
 * asking. Two generations, the older dropped as each meshing starts. Its bytes are counted (estimated per entry) into
 * the part's total, and past the part's budget it answers from what it holds but keeps nothing new: the same answers,
 * only asked again.
 */
class VerdictMemo final : public SizeField {
public:
  VerdictMemo(const SizeField& field, size_t& total, size_t& peak, size_t budget)
    : field_(field), total_(total), peak_(peak), budget_(budget) {}
  ~VerdictMemo() override { total_ -= bytes_; }
  VerdictMemo(const VerdictMemo&) = delete;
  VerdictMemo& operator=(const VerdictMemo&) = delete;
  /** A meshing starts: the last one's verdicts kept, the one before's dropped. */
  void next() {
    const size_t dropped = old_.size() * kTriBytes + oldMetric_.size() * kPointBytes;
    total_ -= dropped, bytes_ -= dropped;
    old_ = std::move(cur_), cur_.clear();
    oldMetric_ = std::move(curMetric_), curMetric_.clear();
  }
  size_t bytes() const { return bytes_; }
  Metric2 metric(Vec2 p) const override {
    const PointKey k{bits(p.x), bits(p.y)};
    if (auto it = curMetric_.find(k); it != curMetric_.end()) return it->second;
    auto it = oldMetric_.find(k);
    const Metric2 M = it != oldMetric_.end() ? it->second : field_.metric(p);
    if (room(kPointBytes)) curMetric_.emplace(k, M);
    return M;
  }
  bool accept(const Vec2 t[3]) const override { return ask(t, kAccept, [&] { return field_.accept(t); }); }
  bool belowFloor(const Vec2 t[3]) const override { return ask(t, kFloor, [&] { return field_.belowFloor(t); }); }
  int refusalKind(const Vec2 t[3]) const override { return field_.refusalKind(t); }
  bool worstPoint(const Vec2 t[3], Vec2& at) const override { return field_.worstPoint(t, at); }
  bool crowds(Vec2 a, Vec2 b, Vec2 q, bool frozen) const override { return field_.crowds(a, b, q, frozen); }
  bool shippedAt(Vec2 p, float out[3]) const override { return field_.shippedAt(p, out); }

private:
  /**
   * An entry's bytes as estimated: a hash node (key, value, link, cached hash, the allocator's header) and its bucket,
   * for 64-bit pointers (WebAssembly's 32-bit ones take less).
   */
  static constexpr size_t kTriBytes = 104, kPointBytes = 88;
  struct TriKey {
    uint64_t b[6];
    bool operator==(const TriKey& o) const { return std::equal(b, b + 6, o.b); }
  };
  struct PointKey {
    uint64_t x, y;
    bool operator==(const PointKey& o) const { return x == o.x && y == o.y; }
  };
  static uint64_t mix(uint64_t h, uint64_t v) {
    h ^= v + 0x9e3779b97f4a7c15ull + (h << 6) + (h >> 2);
    return h * 0xff51afd7ed558ccdull;
  }
  struct TriHash {
    size_t operator()(const TriKey& k) const {
      uint64_t h = 0;
      for (uint64_t v : k.b) h = mix(h, v);
      return static_cast<size_t>(h ^ (h >> 33));
    }
  };
  struct PointHash {
    size_t operator()(const PointKey& k) const {
      const uint64_t h = mix(mix(0, k.x), k.y);
      return static_cast<size_t>(h ^ (h >> 33));
    }
  };
  static uint64_t bits(double x) {
    uint64_t u;
    std::memcpy(&u, &x, sizeof u);
    return u;
  }
  /** Whether an entry of n bytes fits the part's budget, counted if it does. */
  bool room(size_t n) const {
    if (total_ + n > budget_) return false;
    total_ += n, bytes_ += n;
    peak_ = std::max(peak_, total_);
    return true;
  }
  // Per triangle, two bits per question: known, then the answer.
  enum : uint8_t { kAccept = 0, kFloor = 2 };
  template <class F> bool ask(const Vec2 t[3], uint8_t q, F evaluate) const {
    const TriKey k{{bits(t[0].x), bits(t[0].y), bits(t[1].x), bits(t[1].y), bits(t[2].x), bits(t[2].y)}};
    uint8_t known = 0;
    auto it = cur_.find(k);
    if (it != cur_.end()) known = it->second;
    else if (auto o = old_.find(k); o != old_.end()) known = o->second;
    if (!(known >> q & 1)) known |= static_cast<uint8_t>((1 | (evaluate() ? 2 : 0)) << q);
    if (it != cur_.end()) it->second = known;
    else if (room(kTriBytes)) cur_.emplace(k, known);
    return known >> (q + 1) & 1;
  }
  const SizeField& field_;
  size_t &total_, &peak_;
  const size_t budget_;
  mutable size_t bytes_ = 0;
  mutable std::unordered_map<TriKey, uint8_t, TriHash> cur_, old_;
  mutable std::unordered_map<PointKey, Metric2, PointHash> curMetric_, oldMetric_;
};

/** A face's field over its developed plane (develop.h, PartOptions::develop), the wrapped field's over (u, v). */
class DevelopedField final : public SizeField {
public:
  DevelopedField(const SizeField& field, const Development& dev) : field_(field), dev_(dev) {}
  Metric2 metric(Vec2 p) const override {
    const Vec2 uv = dev_.back(p);
    return dev_.metric(uv, field_.metric(uv));
  }
  bool accept(const Vec2 t[3]) const override {
    Vec2 o[3];
    back3(t, o);
    return field_.accept(o);
  }
  bool belowFloor(const Vec2 t[3]) const override {
    Vec2 o[3];
    back3(t, o);
    return field_.belowFloor(o);
  }
  int refusalKind(const Vec2 t[3]) const override {
    Vec2 o[3];
    back3(t, o);
    return field_.refusalKind(o);
  }
  bool worstPoint(const Vec2 t[3], Vec2& at) const override {
    Vec2 o[3];
    back3(t, o);
    if (!field_.worstPoint(o, at)) return false;
    at = dev_.fwd(at);
    return true;
  }
  bool crowds(Vec2 a, Vec2 b, Vec2 q, bool frozen) const override {
    return field_.crowds(dev_.back(a), dev_.back(b), dev_.back(q), frozen);
  }
  bool shippedAt(Vec2 p, float out[3]) const override { return field_.shippedAt(dev_.back(p), out); }

private:
  void back3(const Vec2 t[3], Vec2 o[3]) const {
    for (int i = 0; i < 3; i++) o[i] = dev_.back(t[i]);
  }
  const SizeField& field_;
  const Development& dev_;
};

/**
 * A lantern's field (PartOptions::retryRatio): the face's own, refusing as well each triangle whose 3D area (on the
 * surface's points at its corners) is past 1 + `ratio` x its patch's ((u, v) area times |S_u x S_v| at its
 * centroid): a facet standing across a thin, curved band, which the criteria pass where it is thinner than the
 * refinement floor. Refinement then splits its long edges, the mesher's own and, as split requests, the boundary's.
 */
class LanternField final : public SizeField {
public:
  LanternField(const SizeField& field, const Surface& s, double ratio) : field_(field), s_(s), ratio_(ratio) {}
  Metric2 metric(Vec2 p) const override { return field_.metric(p); }
  bool accept(const Vec2 t[3]) const override { return field_.accept(t) && (!over(t) || field_.belowFloor(t)); }
  bool belowFloor(const Vec2 t[3]) const override { return field_.belowFloor(t); }
  int refusalKind(const Vec2 t[3]) const override { return field_.refusalKind(t); }
  bool worstPoint(const Vec2 t[3], Vec2& at) const override { return field_.worstPoint(t, at); }
  bool crowds(Vec2 a, Vec2 b, Vec2 q, bool frozen) const override { return field_.crowds(a, b, q, frozen); }
  bool shippedAt(Vec2 p, float out[3]) const override { return field_.shippedAt(p, out); }

private:
  bool over(const Vec2 t[3]) const {
    SurfacePoint q[3], g;
    for (int i = 0; i < 3; i++)
      if (s_.eval(t[i].x, t[i].y, 0, q[i]) != Status::ok) return false;
    if (s_.eval((t[0].x + t[1].x + t[2].x) / 3, (t[0].y + t[1].y + t[2].y) / 3, 1, g) != Status::ok) return false;
    const double a3 = 0.5 * norm(cross(q[1].p - q[0].p, q[2].p - q[0].p));
    const double ap = 0.5 * std::fabs((t[1].x - t[0].x) * (t[2].y - t[0].y) - (t[2].x - t[0].x) * (t[1].y - t[0].y)) *
      norm(cross(g.du, g.dv));
    return a3 > (1 + ratio_) * ap;
  }
  const SizeField& field_;
  const Surface& s_;
  const double ratio_;
};

} // namespace

struct PartMesher::Impl {
  const Model& m;
  PartOptions o;
  std::vector<std::unique_ptr<Surface>> surfaces;
  std::vector<std::unique_ptr<SurfaceCriteria>> criteria;
  /**
   * Per face, what PartOptions::retryStretch's retry makes its criteria again from (its creases, its (u, v) box), and
   * its state: whether retried, its first point cap kept for the retry (0 none), its patch ratio as meshed last, and
   * whether it is a sliver whose patch says nothing of it.
   */
  std::vector<std::vector<SurfaceCriteria::Crease>> creaseLines;
  std::vector<Box2> critBox;
  std::vector<double> graded;  // per face: FaceMesh::gradedStretch
  std::vector<double> firstStretch;  // per face: its first criteria's Deflections::stretchCap (0: none)
  std::vector<double> overBudget;  // per face: FaceMesh::overBudget
  std::vector<char> retried, retriedKept, sliver;
  std::vector<char> loosened;  // per face: its uses fitted again loosely (EdgeMesh::loosen) after the rounds
  /** Per face, whether it is meshed on its LanternField (retryFace). */
  std::vector<char> lantern;
  /**
   * Per face, the pairs its last refused meshing named (SIZE_MAX: none yet) and how many refusals in a row they've
   * grown past kCrossingGrowth x the last's: no crossing splits once that is kCrossingRuns.
   */
  std::vector<size_t> crossingsBefore;
  std::vector<int> crossingRuns;
  /**
   * Per face, its curl (PartOptions::meshCurls): the two edges whose curves meet within the part's tolerance where its
   * loop crosses itself, and the parameters each was split at exactly there (ea -1: none).
   */
  struct Curl {
    int ea = -1, eb = -1;
    double ta = 0, tb = 0;
    int splits = 0;
  };
  /** A curl's splits at most: each where its two loops still cross, its two edges' spans there the finer. */
  static constexpr int kCurlSplits = 8;
  std::vector<Curl> curls;
  static constexpr double kCrossingGrowth = 1.5;
  static constexpr int kCrossingRuns = 3;
  std::vector<double> capKeep, patchRatio;
  /** The memos' bytes together (estimated; declared first, as their destructors count it down). */
  size_t memoBytes = 0, memoPeak = 0;
  /** Per face, its criteria's verdicts kept across its meshings (PartOptions::reuseVerdicts), made as first meshed. */
  std::vector<std::unique_ptr<VerdictMemo>> memos;
  /** Each face's last meshing's order: its memo's age, the oldest dropped first. */
  std::vector<long> meshedAt;
  long meshings = 0;
  std::vector<Status> criteriaStatus;
  std::vector<std::string> criteriaWhy;
  std::unique_ptr<EdgeMesh> em;
  std::vector<FaceMesh> faces;
  /** Per face, the edges (model and pseudo) its boundary has points of, and the splits its mesh wants. */
  std::vector<std::set<int>> edgesOf;
  /**
   * Face f's cuts into edgesOf[f]: each pseudo-edge whose ends are among `pts` (the face's boundary points). Not only
   * those with a pseudoSample: a straight cut is sampled at its ends alone, both of them its loops' points (where the
   * cut crosses them), so none of its boundary points names it, and its span would be no edge's to split.
   */
  void addCuts(int f, const std::vector<const BoundaryPoint*>& pts) {
    std::set<std::tuple<double, double, double>> at;
    for (const BoundaryPoint* p : pts) {
      if (p->kind == BoundaryPoint::pseudoSample) edgesOf[f].insert(p->edgeIndex);
      at.insert({p->point.x, p->point.y, p->point.z});
    }
    for (int e = m.edges(); e < em->edgeCount(); e++) {
      if (!em->isPseudo(e) || edgesOf[f].count(e)) continue;
      const std::vector<Vec3>& q = em->edge(e).points;
      if (q.size() >= 2 && at.count({q.front().x, q.front().y, q.front().z}) && at.count({q.back().x, q.back().y,
        q.back().z}))
        edgesOf[f].insert(e);
    }
  }
  std::vector<std::vector<SplitRequest>> wanted;
  /** Per face, how many of its mesh's triangles are the mesher's (the fans' come after them). */
  std::vector<size_t> mesherTriangles;
  /** Each face's rounds with refinement blocked by a ring's segment (FaceMesh::ringBlocked). */
  std::vector<int> ringBlocked;
  /** Each face's split requests dropped, over its meshings (FaceMesh::splitsDropped). */
  std::vector<int> splitsDropped;
  /** The refinement floor (criteria.h): an edge's span whose chord is no longer is never split (EdgeMesh::split). */
  double floor = 0;
  /** Per face, its poles' rings (poles.h), shared across faces and cut into their edges before any face is meshed. */
  std::vector<std::vector<PoleRing>> rings;
  /**
   * Per face, its refused triangles (FaceMesh::rejected, in order): their (u, v) corners and their vertices' indices
   * into the face's points, for the deviation check (PartOptions::checkDeviation).
   */
  struct Refused {
    Vec2 uv[3];
    int32_t v[3];
  };
  std::vector<std::vector<Refused>> refused;
  /**
   * Per face, what the collapse (collapseTurned) needs of its mesh: each of its mesher's points' (u, v); each point's
   * edge and sample, {-2, -1} for a boundary point not an edge's sample (a vertex loop's point inside the face),
   * {-1, -1} the mesher's own; and the segments a collapse mustn't move (the boundary's, the constraints', the
   * rings'), as output indices (low first). Usable where the face meshed without crease copies.
   */
  struct CollapseInfo {
    std::vector<Vec2> uv;
    std::vector<std::pair<int32_t, int32_t>> sample;
    SortedPairs fixed;
    bool usable = false;
  };
  std::vector<CollapseInfo> collapseInfo;
  /**
   * Per face, its last mesh as PartOptions::keepSteiner reuses it: its domain's points and segments in (u, v), the
   * mesher's points past them (empty where that meshing failed), and how many times the face has been meshed.
   */
  struct LastMesh {
    std::vector<Vec2> boundary, steiner;
    std::vector<std::pair<Vec2, Vec2>> segments;
    int meshings = 0;
  };
  std::vector<LastMesh> last;
  /**
   * Per face, its creases (cad_geom/creases.h) as constraints: each piece's line (u = at where isoU, else v = at), its
   * samples along it (ascending), and at each end on the boundary the edge sample there (edge, parameter; -1 none).
   */
  struct CreasePiece {
    bool isoU = true;
    double at = 0;
    /** Within this of the line in its coordinate is on it (rounding: its points, the boundary's too, are on it). */
    double near = 0;
    std::vector<double> s;
    int endEdge[2] = {-1, -1};
    double endT[2] = {0, 0};
  };
  std::vector<std::vector<CreasePiece>> creases;
  /**
   * Per face, its loops' (u, v) box's sides on a break of a surface going on past them (findFaceCreases; infinite
   * where not): its points on one take normals from inside.
   */
  std::vector<std::pair<Range, Range>> faceBox;
  /** Per face, the crease segments its last meshing wanted split: (piece, its segment from s[k] to s[k + 1]). */
  std::vector<std::set<std::pair<int, int>>> creaseSplits;
  static Vec2 creaseUv(const CreasePiece& c, double s) { return c.isoU ? Vec2{c.at, s} : Vec2{s, c.at}; }
  int rounds = 0;
  /** In the rounds: the poles whose rings were shrunk for a split asked inside them, the faces meshed again for it. */
  int ringsShrunk = 0, ringFacesRemeshed = 0;
  /** Faces meshed again by balanceArea, over its passes. */
  int areaBalanced = 0, areaUndone = 0, thinRemeshed = 0, thinKept = 0;
  /** The progress of the pass under way (PartOptions::progress). */
  PartProgress at;
  void report(const PartProgress& p) const {
    if (o.progress) o.progress(p);
  }
  /** An EdgeMesh's progress as PartMesher's, in phase `phase`. */
  std::function<void(int, int, int)> edgeProgress(PartProgress::Phase phase) const {
    if (!o.progress) return {};
    return [this, phase](int done, int total, int face) { o.progress({phase, face, 0, done, total}); };
  }

  Impl(const Model& model, const PartOptions& options) : m(model), o(options) {}

  EdgeOptions edgeOptions() const {
    EdgeOptions e;
    e.projectMissingPcurves = o.projectMissingPcurves;
    e.deflection = o.d.linear;
    e.angle = o.edgeAngle >= 0 ? o.edgeAngle : o.d.angular;
    if (o.d.maxEdge > 0) e.maxSpacing = o.d.maxEdge;
    e.analysis = o.analysis, e.analysisSize = o.analysisSize;
    return e;
  }

  /**
   * The longest edge a pole's ring and fans are held to (facePoles' and ringPieces' maxEdge): maxEdge less the
   * refinement floor (at most half of it), since EdgeMesh::cutRings may take a crossing to an edge's sample within
   * the floor of it, past the ring, and the edge's span from the pole and the fan's end chords run to that sample.
   * 0 (off) where maxEdge is.
   */
  double poleMaxEdge() const { return o.d.maxEdge > 0 ? o.d.maxEdge - std::min(floor, 0.5 * o.d.maxEdge) : 0; }

  /**
   * The span of one of face f's edges that boundary points a and b bound (adjacent samples, found by their points: a
   * one-span edge between two vertices has neither end labelled with it, a junction's point carrying the edge before
   * it), and whether a to b runs up its samples; false if none (a pole line's segment).
   */
  /**
   * A pole's fan: a run of a loop's points at a pole (or apex) replaced by a ring of points near it, the ring's
   * chain (its ends the boundary points either side of the run) joined to the pole in 3D by triangles made here,
   * outside the mesher, which can't make good ones there: the pole line is one point in 3D, so a triangle the mesher
   * finds well shaped in (u, v) can have its two other corners on one meridian.
   */
  struct Fan {
    int loop;
    /** The chain's positions in its (new) loop, the run's ends either side; the pole's (u, v) row and side. */
    std::vector<int> chain;
    Vec3 pole;
    bool isoU;
    double at;
    /** The run's first and last points (on the row). */
    BoundaryPoint first, last;
    /** Whether the pole is smooth (its fan's normals judged) or apex-like (its deviation alone), PoleRing::smooth. */
    bool smooth = true;
  };

  static double fixedOf(Vec2 p, bool isoU) { return isoU ? p.x : p.y; }

  /**
   * The triangles the criteria's size metric expects over the domain: the integral of its graded grid's sqrt(det M)
   * (SurfaceCriteria::gridDensity) over the region its loops bound in (u, v) (even-odd), over sqrt(3) / 4. By rows: at
   * each of kRows heights across the loops' box, the loops' crossings sorted and each inside interval sampled at
   * kRows points. Plus the loops' samples past what the metric would place on them: their number less the loops'
   * length in the grid's metric (each span's at its middle), where positive. An edge sampled finer than the face's
   * metric (by the edges' angle, or a neighbour's) gives the face a triangle a sample there, which the integral
   * doesn't see.
   */
  static double domainExpected(const Domain2& d, const SurfaceCriteria& c) {
    constexpr int kRows = 64;
    double lo[2] = {INFINITY, INFINITY}, hi[2] = {-INFINITY, -INFINITY};
    for (const auto& l : d.loops)
      for (int32_t i : l) {
        const Vec2 p = d.points[i];
        lo[0] = std::min(lo[0], p.x), hi[0] = std::max(hi[0], p.x);
        lo[1] = std::min(lo[1], p.y), hi[1] = std::max(hi[1], p.y);
      }
    if (!(hi[0] > lo[0]) || !(hi[1] > lo[1])) return 0;
    const double dy = (hi[1] - lo[1]) / kRows;
    double metricArea = 0;
    std::vector<double> xs;
    for (int r = 0; r < kRows; r++) {
      const double y = lo[1] + (r + 0.5) * dy;
      xs.clear();
      for (const auto& l : d.loops)
        for (size_t k = 0; k < l.size(); k++) {
          const Vec2 a = d.points[l[k]], b = d.points[l[(k + 1) % l.size()]];
          if ((a.y <= y) != (b.y <= y)) xs.push_back(a.x + (y - a.y) / (b.y - a.y) * (b.x - a.x));
        }
      std::sort(xs.begin(), xs.end());
      for (size_t k = 0; k + 1 < xs.size(); k += 2) {
        const double w = (xs[k + 1] - xs[k]) / kRows;
        for (int j = 0; j < kRows; j++) metricArea += w * dy * c.gridDensity({xs[k] + (j + 0.5) * w, y});
      }
    }
    double samples = 0, metricLength = 0;
    for (const auto& l : d.loops)
      for (size_t k = 0; k < l.size(); k++) {
        const Vec2 a = d.points[l[k]], b = d.points[l[(k + 1) % l.size()]], e = b - a;
        const Metric2 g = c.gridMetric(0.5 * (a + b));
        samples++, metricLength += std::sqrt(std::max(0.0, g.a * e.x * e.x + 2 * g.b * e.x * e.y + g.c * e.y * e.y));
      }
    return metricArea / (std::sqrt(3.0) / 4) + std::max(0.0, samples - metricLength);
  }

  /**
   * The ring's free coordinates qs (at offset side x r from the row of pole S) kept where the chain from the boundary
   * point pa through them to pb turns one way about the pole, within the sector pa and pb bound: seen from the pole in
   * the plane across its normal (its limit on the row at the ring's middle; at an apex, which has none, the mean of
   * the surface's normals at the ring's points, about its axis), each kept point a step from the last in
   * the chain's direction (that of its whole turn from pa to pb through them) and short of pb. A point that steps back
   * or past pb, or by under kTurn, is left out, the fan going straight from its predecessor to the next (with
   * `cornersOnly`, an apex's, only a far end's corner, farA's first and farB's last, by under kTurn), all of them
   * perhaps (makeFans keeps them where its loop would be left under three points): where a curve through the pole
   * bends at once, the ring at its floor crosses it in 3D, and a fan triangle on such a point would land on the
   * mesher's side of its ring segment, folding the mesh (PartOptions::failFoldedFans). All of qs where neither gives a
   * direction.
   */
  static std::vector<double> inSector(const Surface& s, const Singularity& S, double side, double r, Vec3 pa, Vec3 pb,
    const std::vector<double>& qs, bool cornersOnly = false, bool farA = false, bool farB = false) {
    if (qs.empty()) return qs;
    auto ringUv = [&](double q) { return S.isoU ? Vec2{S.at + side * r, q} : Vec2{q, S.at + side * r}; };
    Vec3 n;
    const Vec2 mid = S.isoU ? Vec2{S.at, 0.5 * (qs.front() + qs.back())} : Vec2{0.5 * (qs.front() + qs.back()), S.at};
    const Status ns = s.normal(mid.x, mid.y, n);
    if ((ns != Status::ok && ns != Status::singular) || !(norm(n) > 0.5)) {
      n = {0, 0, 0};
      for (double q : qs) {
        Vec3 m;
        const Vec2 uv = ringUv(q);
        if (s.normal(uv.x, uv.y, m) == Status::ok) n = n + m;
      }
      if (!(norm(n) > 1e-9)) return qs;
      n = (1 / norm(n)) * n;
    }
    Vec3 e1 = cross(n, Vec3{1, 0, 0});
    if (norm(e1) < 0.5) e1 = cross(n, Vec3{0, 1, 0});
    e1 = (1 / norm(e1)) * e1;
    const Vec3 e2 = cross(n, e1);
    auto angle = [&](Vec3 p) { const Vec3 d = p - S.point; return std::atan2(dot(d, e2), dot(d, e1)); };
    std::vector<double> th;
    for (double q : qs) {
      SurfacePoint sp;
      const Vec2 uv = ringUv(q);
      s.eval(uv.x, uv.y, 0, sp);
      th.push_back(angle(sp.p));
    }
    // (A step of next to no turn, a ring point on the line from the pole through its neighbour, makes a needle of a
    // fan triangle, aspect past 1000, whose orientation by its normals is anyone's: one along an edge through an apex
    // that's an iso-line, a spindle torus's, LMP1 #173466's #1091324. The ring's pieces turn far more, by the angle.)
    constexpr double kTurn = 1e-3;
    std::vector<double> kept;
    if (cornersOnly) {
      // (A far end's corner at next to no turn from that end: the needle's point.)
      auto turn = [](double a, double b) {
        double t = b - a;
        while (t > M_PI) t -= 2 * M_PI;
        while (t <= -M_PI) t += 2 * M_PI;
        return std::fabs(t);
      };
      const bool dropFront = farA && turn(angle(pa), th.front()) < kTurn;
      const bool dropBack = farB && turn(th.back(), angle(pb)) < kTurn && (qs.size() > 1 || !dropFront);
      for (size_t j = 0; j < qs.size(); j++)
        if (!(j == 0 && dropFront) && !(j + 1 == qs.size() && dropBack)) kept.push_back(qs[j]);
      return kept;
    }
    for (size_t j : sectorKeep(angle(pa), th, angle(pb), kTurn)) kept.push_back(qs[j]);
    return kept;
  }
  static double freeOf(Vec2 p, bool isoU) { return isoU ? p.y : p.x; }
  static Vec2 uvOf(double fixed, double fr, bool isoU) { return isoU ? Vec2{fixed, fr} : Vec2{fr, fixed}; }

  /**
   * Face f's runs of loop points at a pole replaced by rings (each loop's points as they come, the fans' chains
   * recorded): a run of two points or more (a pole line's, or a junction at the pole) between regular points on one
   * side of the pole's row, which are the incident curves' crossings of the ring (cutRings made them). The ring is the
   * pole's (rings[f]): its row at the pole's radius, in pieces by the edge rules (ringPieces). A pole with no ring
   * keeps its run as it is.
   */
  std::vector<Fan> makeFans(int f, FaceBoundary& fb) const {
    std::vector<Fan> fans;
    const Surface& s = *surfaces[f];
    std::vector<Singularity> sing;
    s.singularities(sing);
    if (sing.empty()) return fans;
    // At a pole: on its row in (u, v).
    auto poleOf = [&](const BoundaryPoint& p) -> int {
      for (size_t g = 0; g < sing.size(); g++) {
        if (sing[g].kind == Singularity::normalVanishes) continue;
        double F = fixedOf(p.uv, sing[g].isoU);
        if (std::fabs(F - sing[g].at) <= 1e-12 * (1 + std::fabs(sing[g].at))) return static_cast<int>(g);
      }
      return -1;
    };
    for (size_t li = 0; li < fb.loops.size(); li++) {
      std::vector<BoundaryPoint>& L = fb.loops[li];
      int n = static_cast<int>(L.size());
      std::vector<int> at(n);
      int start = -1;
      for (int i = 0; i < n; i++) {
        at[i] = poleOf(L[i]);
        if (at[i] < 0 && start < 0) start = i;
      }
      if (start < 0) continue;
      std::vector<BoundaryPoint> out;
      std::vector<Fan> mine;
      for (int k = 0; k < n;) {
        int i = (start + k) % n;
        if (at[i] < 0) {
          out.push_back(L[i]);
          k++;
          continue;
        }
        int g = at[i], len = 0;
        while (k + len < n && at[(start + k + len) % n] == g) len++;
        const Singularity& S = sing[g];
        const BoundaryPoint& a = L[(start + k - 1 + n) % n];
        const BoundaryPoint& b = L[(start + k + len) % n];
        const BoundaryPoint& first = L[i];
        const BoundaryPoint& last = L[(start + k + len - 1) % n];
        double da = fixedOf(a.uv, S.isoU) - S.at, db = fixedOf(b.uv, S.isoU) - S.at;
        // (Not where an end is on the row itself, all but: a sample inverted to the pole from an edge a little off its
        // surface, its own point not at the pole. The pole line stays as it is there.)
        double onRow = 1e-9 * (1 + std::fabs(S.at));
        const PoleRing* ring = nullptr;
        for (const PoleRing& pr : rings[f])
          if (pr.singularity == g && pr.radius > 0) ring = &pr;
        if (len < 2 || !(da * db > 0) || std::fabs(da) <= onRow || std::fabs(db) <= onRow || !ring) {
          for (int j = 0; j < len; j++) out.push_back(L[(start + k + j) % n]);
          k += len;
          continue;
        }
        Fan fan;
        fan.loop = static_cast<int>(li);
        fan.isoU = S.isoU;
        fan.at = S.at;
        fan.pole = S.point;
        for (int j = 0; j < len; j++) {
          const BoundaryPoint& q = L[(start + k + j) % n];
          if (q.kind == BoundaryPoint::edgeSample || q.kind == BoundaryPoint::pseudoSample) fan.pole = q.point;
        }
        fan.first = first, fan.last = last;
        double side = da > 0 ? 1 : -1, q0 = freeOf(first.uv, S.isoU), q1 = freeOf(last.uv, S.isoU);
        // The ring: its pole's (poles.h: the radius by the pole-ring rule, one reach for every face at the pole, cut
        // into the curves through it), in pieces by the edge rules, at the radius throughout so it stays under the
        // clearance. An end off the row by over half as much again (a curve whose crossing at the shared reach is
        // farther out in this face's fixed coordinate) is reached along its own row of the free coordinate, so the
        // chain runs beside no other boundary. The pieces span the chain from end to end: an end on the ring is
        // where the chain starts in the free coordinate, which can be far along the row from the run's own ends (a
        // curve's crossing of the ring away from where it meets the pole), and the ring's segments are never split
        // later.
        const PoleRing& R = *ring;
        const double r = R.radius;
        fan.smooth = R.smooth;
        const bool farA = std::fabs(da) > 1.5 * r, farB = std::fabs(db) > 1.5 * r;
        const double lo = farA ? q0 : freeOf(a.uv, S.isoU), hi = farB ? q1 : freeOf(b.uv, S.isoU);
        const int pieces = ringPieces(s, R, {lo, hi}, r, o.d.linear, o.d.angular, poleMaxEdge());
        std::vector<double> qs;
        double piece = (hi - lo) / pieces;
        if (farA) qs.push_back(q0);
        for (int j = 1; j < pieces; j++) qs.push_back(lo + j * piece);
        if (farB) qs.push_back(q1);
        // (Kept where leaving them out would leave the loop under three points: a face as small as the ring.)
        // (At a smooth pole all its points so; at an apex only a far end's corner, there on the line from the apex
        // through that end (a cone's generator through it): its fans run round a cone, its ring a whole turn and
        // more of its points needed for the deflection.)
        if (std::vector<double> in = inSector(s, S, side, r, a.point, b.point, qs, !fan.smooth,
              farA && o.apexCorners, farB && o.apexCorners);
            !in.empty() || n - len >= 3)
          qs = std::move(in);
        fan.chain.push_back(static_cast<int>(out.size()) - 1);
        for (double qj : qs) {
          BoundaryPoint q;
          q.kind = BoundaryPoint::vertexPoint;
          q.uv = uvOf(S.at + side * r, qj, S.isoU);
          SurfacePoint sp;
          s.eval(q.uv.x, q.uv.y, 0, sp);
          q.point = sp.p;
          fan.chain.push_back(static_cast<int>(out.size()));
          out.push_back(q);
        }
        fan.chain.push_back(static_cast<int>(out.size()));  // b, pushed next (or the loop's first point)
        mine.push_back(fan);
        k += len;
      }
      // A chain's last position past the end is the loop's first point (b was where the rotation started).
      for (Fan& fan : mine) {
        if (fan.chain.front() < 0) fan.chain.front() += static_cast<int>(out.size());
        if (fan.chain.back() >= static_cast<int>(out.size())) fan.chain.back() -= static_cast<int>(out.size());
        fans.push_back(fan);
      }
      L = out;
    }
    return fans;
  }

  /** Whether no two of the points are farther apart than tol in 3D (their box first). */
  static bool underTolerance(const std::vector<BoundaryPoint>& bp, double tol) {
    if (bp.empty() || !(tol > 0)) return false;
    Vec3 lo = bp[0].point, hi = lo;
    for (const BoundaryPoint& q : bp)
      lo = {std::fmin(lo.x, q.point.x), std::fmin(lo.y, q.point.y), std::fmin(lo.z, q.point.z)},
      hi = {std::fmax(hi.x, q.point.x), std::fmax(hi.y, q.point.y), std::fmax(hi.z, q.point.z)};
    if (norm(hi - lo) <= tol) return true;
    if (norm(hi - lo) > std::sqrt(3.0) * tol) return false;
    for (size_t i = 0; i < bp.size(); i++)
      for (size_t j = i + 1; j < bp.size(); j++)
        if (norm(bp[i].point - bp[j].point) > tol) return false;
    return true;
  }

  /** Triangle t turned counterclockwise in (u, v). */
  static void orient(Vec2 t[3]) {
    if (cross(t[1] - t[0], t[2] - t[0]) < 0) std::swap(t[1], t[2]);
  }

  /**
   * Why the mesher refused face f's domain, from the segments it names (mesh2d.h): two of the boundary's points at
   * one (u, v), a segment through another point, or two that cross; and what they're of (an edge's samples, a cut's,
   * a pole line, a pole's ring).
   */
  static std::string meshWhy(const Mesh2& mesh, const std::vector<BoundaryPoint>& bp) {
    const std::vector<int32_t>& r = mesh.rejected;
    auto of = [&](int32_t i) -> std::string {
      if (i < 0 || i >= static_cast<int32_t>(bp.size())) return "a point";
      switch (bp[i].kind) {
        case BoundaryPoint::edgeSample: return "an edge";
        case BoundaryPoint::pseudoSample: return "a cut";
        case BoundaryPoint::poleLine: return "a pole line";
        default: return "a pole's ring or a vertex";
      }
    };
    if (r.size() == 2) return "two of its boundary's points at one (u, v) (" + of(r[0]) + ", " + of(r[1]) + ")";
    if (r.size() >= 4 && r[2] == r[3])
      return "its boundary in (u, v) through its own point (" + of(r[0]) + " through " + of(r[2]) + ")";
    if (r.size() >= 4) return "its boundary in (u, v) crossing itself (" + of(r[0]) + " and " + of(r[2]) + ")";
    return "its boundary not a domain in (u, v) (a loop under 3 points, a segment not closed)";
  }

  /**
   * The loop point of face boundary fb that is edge `edge`'s sample at parameter t exactly, if any: by its 3D point (a
   * junction's point carries the edge before it).
   */
  bool boundaryPoint(const FaceBoundary& fb, int edge, double t, BoundaryPoint& out) const {
    const EdgeSamples& es = em->edge(edge);
    int j = -1;
    for (size_t k = 0; k < es.t.size() && j < 0; k++)
      if (es.t[k] == t) j = static_cast<int>(k);
    if (j < 0) return false;
    const Vec3 x = es.points[j];
    for (const auto& L : fb.loops)
      for (const BoundaryPoint& p : L)
        if (p.point.x == x.x && p.point.y == x.y && p.point.z == x.z) return out = p, true;
    return false;
  }

  /**
   * Each face's creases (cad_geom/creases.h: iso-lines inside it where the normal jumps past the angle) as
   * constraints: a piece's end on the boundary crossed with its loop's (u, v) polyline, an edge sample placed there
   * (EdgeMesh::split's exact: both faces get it); pieces crossing each other share the crossing; then each sampled as
   * an edge is in 3D (chord within d, at most the face's edge spacing apart). A piece whose boundary end can't be
   * placed on an edge's span is dropped.
   */
  void findFaceCreases() {
    const int nf = m.faces();
    creases.assign(nf, {});
    creaseSplits.assign(nf, {});
    faceBox.assign(nf, {{INFINITY, -INFINITY}, {INFINITY, -INFINITY}});
    std::vector<SplitRequest> exact;
    for (int f = 0; f < nf; f++) {
      if (!surfaces[f] || !criteria[f]) continue;
      const FaceBoundary fb = em->face(f);
      if (fb.status != Status::ok) continue;
      // (Its edges as meshFace lists them, for spanOf: the first meshing comes after.)
      for (int i = 0; i < m.faceLoopCount(f); i++) {
        const int l = m.faceFirstLoop(f) + i;
        if (m.loopKind(l) == CBR_LOOP_EDGE)
          for (int k = 0; k < m.loopCount(l); k++) edgesOf[f].insert(m.coedgeEdge(m.loopFirst(l) + k));
      }
      std::vector<const BoundaryPoint*> pts;
      for (const auto& L : fb.loops)
        for (const BoundaryPoint& p : L) pts.push_back(&p);
      addCuts(f, pts);
      const Surface& s = *surfaces[f];
      Range ru{INFINITY, -INFINITY}, rv{INFINITY, -INFINITY};
      for (const auto& L : fb.loops)
        for (const BoundaryPoint& p : L)
          ru.lo = std::min(ru.lo, p.uv.x), ru.hi = std::max(ru.hi, p.uv.x), rv.lo = std::min(rv.lo, p.uv.y),
          rv.hi = std::max(rv.hi, p.uv.y);
      if (!(ru.lo < ru.hi && rv.lo < rv.hi)) continue;
      // The (u, v) tolerance findCreases classifies by, bisects to and extends ends past the boundary by: rounding,
      // 1e-7 of the box, not the face's tolerance. Both the classification and the crossing are with these loops'
      // own polyline, and a crease within the face's tolerance of the boundary (trj3's #1349: u = 7, 0.05 of a 1 mm
      // tolerance's 0.5 from its edge) still has a strip beyond it that triangles across it can't mesh.
      const double box = std::max(ru.hi - ru.lo, rv.hi - rv.lo);
      auto uvTol = [&](Vec2) { return 1e-7 * box; };
      // In (0), out (1) or on (2: within uvTol of a loop's segment) by the loops' even-odd rule (cad-geom's
      // PolylineSides: the segments indexed once in bands, for the many points findCreases asks about).
      std::vector<std::vector<Vec2>> polylines;
      for (const auto& L : fb.loops) {
        polylines.emplace_back();
        for (const BoundaryPoint& p : L) polylines.back().push_back(p.uv);
      }
      const cadgeom::PolylineSides sidesOf(polylines, uvTol({}));
      auto inside = [&](const Vec2* p, int n, int* sides) {
        for (int i = 0; i < n; i++) sides[i] = sidesOf.side(p[i]);
      };
      // (Past half the angle: a jump just under it leaves a triangle across it no room, refined to the cap.)
      const std::vector<cadgeom::Crease> found = cadgeom::findCreases(s, ru, rv, 0.5 * o.d.angular, inside, uvTol);
      for (const cadgeom::Crease& c : found) {
        CreasePiece P;
        P.isoU = c.isoU, P.at = c.at;
        double ends[2] = {c.lo, c.hi};
        bool ok = true;
        const bool onB[2] = {c.loOnBoundary, c.hiOnBoundary};
        for (int e = 0; e < 2 && ok; e++) {
          if (!onB[e]) continue;
          // The loop's segment the line crosses nearest that end, within the piece.
          double best = INFINITY, along = 0, frac = 0;
          const BoundaryPoint *ba = nullptr, *bb = nullptr;
          for (const auto& L : fb.loops)
            for (size_t k = 0; k < L.size(); k++) {
              const BoundaryPoint &a = L[k], &b = L[(k + 1) % L.size()];
              const double xa = c.isoU ? a.uv.x : a.uv.y, xb = c.isoU ? b.uv.x : b.uv.y;
              if (xa == xb || (xa - c.at) * (xb - c.at) > 0) continue;
              const double w = (c.at - xa) / (xb - xa);
              const double ya = c.isoU ? a.uv.y : a.uv.x, yb = c.isoU ? b.uv.y : b.uv.x, y = ya + w * (yb - ya);
              if (y < c.lo || y > c.hi || std::fabs(y - ends[e]) >= best) continue;
              best = std::fabs(y - ends[e]), along = y, frac = w, ba = &a, bb = &b;
            }
          int edge, span;
          bool forward;
          ok = ba && spanOf(f, *ba, *bb, edge, span, forward);
          if (!ok) break;
          const double fr = forward ? frac : 1 - frac;
          const std::vector<double>& ts = em->edge(edge).t;
          P.endEdge[e] = edge, P.endT[e] = ts[span] + fr * (ts[span + 1] - ts[span]);
          if (!(fr > 1e-9 && fr < 1 - 1e-9)) P.endT[e] = fr < 0.5 ? ts[span] : ts[span + 1];
          else exact.push_back({edge, span, fr, true});
          ends[e] = along;
        }
        if (!ok || !(ends[0] < ends[1])) continue;
        P.s = {ends[0], ends[1]};
        creases[f].push_back(P);
      }
      // Crossings: a u-line's and a v-line's shared point.
      for (CreasePiece& A : creases[f])
        for (CreasePiece& B : creases[f])
          if (A.isoU && !B.isoU && B.at > A.s.front() && B.at < A.s.back() && A.at > B.s.front() && A.at < B.s.back())
            A.s.push_back(B.at), B.s.push_back(A.at);
      // Sampled as an edge: chord within d of the line's middle, no longer than the face's edge spacing (both coarser
      // with PartOptions::edgeSpacingScale, the chord's sag as its square, left to the split rounds).
      const double spacing = criteria[f]->edgeSpacing() * o.edgeSpacingScale;
      const double sag = o.d.linear * o.edgeSpacingScale * o.edgeSpacingScale;
      for (CreasePiece& P : creases[f]) {
        std::sort(P.s.begin(), P.s.end());
        std::vector<double> out{P.s.front()};
        std::function<void(double, double, int)> sample = [&](double a, double b, int depth) {
          SurfacePoint pa, pb, pm;
          const Vec2 ua = creaseUv(P, a), ub = creaseUv(P, b), um = creaseUv(P, 0.5 * (a + b));
          bool split = depth < 24 && s.eval(ua.x, ua.y, 0, pa) == Status::ok && s.eval(ub.x, ub.y, 0, pb) ==
            Status::ok && s.eval(um.x, um.y, 0, pm) == Status::ok;
          split = split && (norm(pm.p - 0.5 * (pa.p + pb.p)) > sag || norm(pb.p - pa.p) > spacing);
          if (split) sample(a, 0.5 * (a + b), depth + 1), sample(0.5 * (a + b), b, depth + 1);
          else out.push_back(b);
        };
        for (size_t i = 0; i + 1 < P.s.size(); i++) sample(P.s[i], P.s[i + 1], 0);
        P.s = std::move(out);
      }
      std::vector<SurfaceCriteria::Crease> lines;
      for (CreasePiece& P : creases[f]) {
        P.near = 1e-9 * (1 + std::fabs(P.at));
        lines.push_back({P.isoU, P.at, P.near});
      }
      // And the box's sides on a break of a surface going on past them (trj3's #1307: u = 6, a C0 knot inside its
      // B-spline): normals there from inside, not from the span beyond. (Not elsewhere: a pole line's are limits.)
      const SurfaceDomain D = s.domain();
      bool sideU[2] = {false, false}, sideV[2] = {false, false};
      for (int k = 0; k < 4; k++) {
        const bool isoU = k < 2;
        const double a = isoU ? (k == 0 ? ru.lo : ru.hi) : (k == 2 ? rv.lo : rv.hi);
        const Range dom = isoU ? D.u : D.v, other = isoU ? rv : ru;
        const double w = 1e-3 * box;
        const Range near{std::max(dom.lo, a - w), std::min(dom.hi, a + w)};
        if (!(near.lo < a && a < near.hi)) continue;
        std::vector<double> us, vs;
        s.breaks(isoU ? near : other, isoU ? other : near, us, vs);
        const std::vector<double>& b = isoU ? us : vs;
        if (std::find(b.begin(), b.end(), a) == b.end()) continue;
        lines.push_back({isoU, a, 1e-9 * (1 + std::fabs(a))});
        (isoU ? sideU : sideV)[k % 2] = true;
      }
      criteria[f]->setCreases(lines);
      creaseLines[f] = lines;
      faceBox[f] = {{sideU[0] ? ru.lo : -INFINITY, sideU[1] ? ru.hi : INFINITY},
        {sideV[0] ? rv.lo : -INFINITY, sideV[1] ? rv.hi : INFINITY}};
    }
    if (!exact.empty()) em->split(exact);
  }

  /**
   * Where edges ea and eb's curves come nearest each other over their spans sa - 1 to sa + 1 and sb - 1 to sb + 1: a
   * grid of each's parameters, halved about the nearest pair 40 times: their parameters there.
   */
  void nearestPair(int ea, int sa, int eb, int sb, double& ta, double& tb) const {
    auto window = [&](int e, int s) {
      const std::vector<double>& t = em->edge(e).t;
      const int n = static_cast<int>(t.size());
      const double x = t[std::max(0, s - 1)], y = t[std::min(n - 1, s + 2)];
      return Range{std::min(x, y), std::max(x, y)};
    };
    Range A = window(ea, sa), B = window(eb, sb);
    double best = INFINITY;
    ta = A.lo, tb = B.lo;
    constexpr int k = 16;
    for (int it = 0; it < 40; it++) {
      for (int i = 0; i <= k; i++)
        for (int j = 0; j <= k; j++) {
          const double x = A.lo + (A.hi - A.lo) * i / k, y = B.lo + (B.hi - B.lo) * j / k;
          const double g = norm(em->point(ea, x) - em->point(eb, y));
          if (g < best) best = g, ta = x, tb = y;
        }
      const double wa = (A.hi - A.lo) / 4, wb = (B.hi - B.lo) / 4;
      A = {std::max(A.lo, ta - wa), std::min(A.hi, ta + wa)};
      B = {std::max(B.lo, tb - wb), std::min(B.hi, tb + wb)};
    }
  }

  /**
   * Edge e's exact split at parameter t (SplitRequest::exact) into `out`, and the parameter its sample will have (as
   * EdgeMesh::split computes it); at a sample already (within 1e-9 of its span), none and that sample's.
   */
  double exactSplit(int e, double t, std::vector<SplitRequest>& out) const {
    const std::vector<double>& ts = em->edge(e).t;
    for (size_t k = 0; k + 1 < ts.size(); k++) {
      if ((t - ts[k]) * (t - ts[k + 1]) > 0) continue;
      const double w = (t - ts[k]) / (ts[k + 1] - ts[k]);
      if (!(w > 1e-9)) return ts[k];
      if (!(w < 1 - 1e-9)) return ts[k + 1];
      out.push_back({e, static_cast<int32_t>(k), w, true});
      return ts[k] + w * (ts[k + 1] - ts[k]);
    }
    return t;
  }

  /**
   * spanOf's index of face f's edges' spans by their ends (directed), valid while `stamp` (the edge mesh's revision,
   * then edgesOf[f]) matches.
   */
  struct SpanIndex {
    struct Key {
      Vec3 a, b;
      bool operator==(const Key& k) const {
        return a.x == k.a.x && a.y == k.a.y && a.z == k.a.z && b.x == k.b.x && b.y == k.b.y && b.z == k.b.z;
      }
    };
    struct Hash {
      size_t operator()(const Key& k) const {
        // (+ 0.0: -0 hashes as 0, as == has them.)
        const double v[6] = {k.a.x + 0.0, k.a.y + 0.0, k.a.z + 0.0, k.b.x + 0.0, k.b.y + 0.0, k.b.z + 0.0};
        uint64_t h = 1469598103934665603ull;
        for (double x : v) {
          uint64_t u;
          std::memcpy(&u, &x, 8);
          h = (h ^ u) * 1099511628211ull;
        }
        return static_cast<size_t>(h ^ (h >> 29));
      }
    };
    struct Hit { int edge, span; bool forward; };
    std::vector<uint64_t> stamp;
    std::unordered_map<Key, Hit, Hash> at;
  };
  mutable std::vector<SpanIndex> spanIndex;

  /**
   * Face f's caches freed (spanOf's index, its criteria's memos), each made again as asked: a part's faces each hold
   * theirs through the rounds, which on a part of large faces is most of its memory.
   */
  void dropCaches(int f) const {
    if (static_cast<size_t>(f) < spanIndex.size()) spanIndex[f] = SpanIndex{};
    if (criteria[f]) criteria[f]->dropMemos();
  }

  bool spanOf(int f, const BoundaryPoint& a, const BoundaryPoint& b, int& edge, int& span, bool& forward) const {
    if (spanIndex.size() <= static_cast<size_t>(f)) spanIndex.resize(f + 1);
    SpanIndex& I = spanIndex[f];
    std::vector<uint64_t> stamp{em->revision()};
    for (int e : edgesOf[f]) stamp.push_back(static_cast<uint64_t>(e));
    if (stamp != I.stamp) {
      // The first span in spanOf's order (edges ascending, spans along) wins, as a search would find it.
      I.at.clear();
      for (int e : edgesOf[f]) {
        const std::vector<Vec3>& p = em->edge(e).points;
        for (size_t j = 0; j + 1 < p.size(); j++) {
          const int sj = static_cast<int>(j);
          const bool point = SpanIndex::Key{p[j], p[j]} == SpanIndex::Key{p[j + 1], p[j + 1]};
          I.at.emplace(SpanIndex::Key{p[j], p[j + 1]}, SpanIndex::Hit{e, sj, true});
          I.at.emplace(SpanIndex::Key{p[j + 1], p[j]}, SpanIndex::Hit{e, sj, point});
        }
      }
      I.stamp = std::move(stamp);
    }
    const auto it = I.at.find({a.point, b.point});
    if (it == I.at.end()) return false;
    edge = it->second.edge, span = it->second.span, forward = it->second.forward;
    return true;
  }

  /**
   * Faces left farther from their surfaces than the larger of the deflection and the face's
   * tolerance (cad-geom's Tolerances::face: the part's, widened by the face's own; the limit) fail: below its
   * tolerance the model doesn't say where the surface is. A refused
   * triangle is settled without measuring where its criteria's bound (deviationBound) plus its corners' distances from
   * the surface's points at their (u, v) is within the limit: its points' distances are at most that. Otherwise the
   * points of its barycentric lattice of order 4 but its corners are inverted onto the surface, the face failing at the
   * first past the limit: the verdict as measuring them all would give it (where inversion finds the nearest point),
   * the measure in its cause a lower bound on the worst.
   */
  /** A face's mesh area, in 3D. */
  double meshArea(int f) const {
    const FaceMesh& fm = faces[f];
    double area = 0;
    for (size_t t = 0; t + 2 < fm.triangles.size(); t += 3)
      area += 0.5 * norm(cross(fm.points[fm.triangles[t + 1]] - fm.points[fm.triangles[t]],
        fm.points[fm.triangles[t + 2]] - fm.points[fm.triangles[t]]));
    return area;
  }

  /** A span of a face's boundary (its edge, the edge's span) and the sliver between its chord and its curve. */
  struct Sliver {
    int edge, span;
    double area;
  };

  /**
   * What face f's mesh gains from its boundary's chords: per span the area between chord and curve, Simpson's rule
   * over 8 parts of the curve's offset toward the face's inside (+ where the curve bulges in, the chord outside it),
   * summed; each span into `spans` if given. The face's area is about its mesh's less this, its interior aside.
   */
  double sliverArea(int f, std::vector<Sliver>* spans) const {
    double net = 0;
    const double sense = m.faceSameSense(f) ? 1 : -1;
    for (int l = m.faceFirstLoop(f); l < m.faceFirstLoop(f) + m.faceLoopCount(f); l++)
      for (int c = m.loopFirst(l); m.loopKind(l) == CBR_LOOP_EDGE && c < m.loopFirst(l) + m.loopCount(l); c++) {
        const int e = m.coedgeEdge(c);
        const EdgeSamples& es = em->edge(e);
        const CoedgeSamples& cs = em->coedge(c);
        if (cs.status != Status::ok) continue;
        for (size_t i = 0; i + 1 < cs.index.size(); i++) {
          const int s0 = cs.index[i], s1 = cs.index[i + 1];
          if (std::abs(s1 - s0) != 1) continue;
          const Vec3 p0 = es.points[s0], d = es.points[s1] - p0;
          const double L = norm(d);
          Vec3 n;
          const Vec2 mid = 0.5 * (cs.uv[i] + cs.uv[i + 1]);
          if (!(L > 0) || surfaces[f]->normal(mid.x, mid.y, n) != Status::ok) continue;
          const Vec3 left = cross(sense * n, d) * (1 / L);
          constexpr int K = 8;
          double sum = 0;
          for (int k = 1; k < K; k++) {
            const double t = double(k) / K;
            sum += (k % 2 ? 4 : 2) * dot(em->point(e, es.t[s0] + t * (es.t[s1] - es.t[s0])) - (p0 + t * d), left);
          }
          const double sliver = sum / (3.0 * K) * L;
          net += sliver;
          if (spans) spans->push_back({e, std::min(s0, s1), sliver});
        }
      }
    return net;
  }

  /** PartOptions::areaBalance's passes: each face's net sliver area, the spans to split, the faces meshed again. */
  void balanceArea() {
    if (!(o.areaBalance > 0)) return;
    const int nf = m.faces();
    std::set<int> held, stalled;
    std::map<int, double> lastNet;
    std::vector<std::vector<int>> facesOf(em->edgeCount());
    for (int f = 0; f < nf; f++)
      for (int e : edgesOf[f]) facesOf[e].push_back(f);
    for (int pass = 0; pass < kAreaBalancePasses; pass++) {
      std::vector<SplitRequest> requests;
      std::set<std::pair<int, int>> seen;
      for (int f = 0; f < nf; f++) {
        const FaceMesh& fm = faces[f];
        if (fm.status != Status::ok || isFrozen(f) || !surfaces[f] || fm.triangles.empty()) continue;
        const double area = meshArea(f);
        // (No span's sliver is past 2/3 of its chord x its sag: a face whose perimeter at the deflection can't reach
        // the limit is skipped without evaluating its curves.)
        double perimeter = 0;
        for (int l = m.faceFirstLoop(f); l < m.faceFirstLoop(f) + m.faceLoopCount(f); l++)
          for (int c = m.loopFirst(l); m.loopKind(l) == CBR_LOOP_EDGE && c < m.loopFirst(l) + m.loopCount(l); c++) {
            const EdgeSamples& es = em->edge(m.coedgeEdge(c));
            for (size_t i = 0; i + 1 < es.points.size(); i++) perimeter += norm(es.points[i + 1] - es.points[i]);
          }
        if (!(area > 0) || perimeter * o.d.linear <= o.areaBalance * area) continue;
        if (stalled.count(f)) continue;
        std::vector<Sliver> spans;
        const double net = sliverArea(f, &spans), exact = std::fabs(area - net);
        if (std::fabs(net) <= o.areaBalance * exact) continue;
        // (A face whose net didn't halve over the last pass is left as it is: off a plane the slivers are only about
        // what the boundary's chords cost the mesh, and where they don't track it, splitting would go on doubling its
        // edges, and its neighbours' through the matches, to no end.)
        if (lastNet.count(f) && std::fabs(net) > 0.5 * std::fabs(lastNet[f])) {
          stalled.insert(f);
          continue;
        }
        lastNet[f] = net;
        // (Splitting a span at its middle leaves about a quarter of its sliver: the largest of the net's sign first,
        // until what they shed covers the excess over half the limit.)
        std::sort(spans.begin(), spans.end(), [](const Sliver& a, const Sliver& b) {
          return std::fabs(a.area) > std::fabs(b.area);
        });
        double shed = 0;
        const double want = std::fabs(net) - 0.5 * o.areaBalance * exact;
        for (const Sliver& s : spans) {
          if (shed >= want) break;
          if ((s.area > 0) != (net > 0) || held.count(s.edge)) continue;
          if (seen.insert({s.edge, s.span}).second) requests.push_back({s.edge, s.span});
          shed += 0.75 * std::fabs(s.area);
        }
      }
      // (Every face using a split edge has its other side at that station split there too, where that side is within
      // twice the deflection (a face narrower than it: its width plus the other chord's sag): on a face narrower than
      // the chords' sag, a sample on one side alone crosses the other side's chord (in the face) or tilts the
      // triangles across it (out of the face); matched, the chords run side by side.)
      const size_t asked = requests.size();
      std::map<int, std::set<int>> linked;
      for (size_t r = 0; r < asked; r++) {
        const SplitRequest s = requests[r];
        const EdgeSamples& es = em->edge(s.edge);
        const Vec3 q = em->point(s.edge, 0.5 * (es.t[s.span] + es.t[s.span + 1]));
        for (int g : facesOf[s.edge]) {
          double best = 2 * o.d.linear;
          SplitRequest mirror{-1, -1};
          for (int e : edgesOf[g]) {
            if (e == s.edge || held.count(e) || em->isPseudo(e)) continue;
            const EdgeSamples& os = em->edge(e);
            for (size_t i = 0; i + 1 < os.points.size(); i++) {
              const Vec3 a = os.points[i], d = os.points[i + 1] - a;
              const double dd = dot(d, d);
              if (!(dd > 0)) continue;
              const double t = std::clamp(dot(q - a, d) / dd, 0.0, 1.0), dist = norm(q - (a + t * d));
              if (dist < best) best = dist, mirror = {e, static_cast<int32_t>(i), t};
            }
          }
          if (mirror.edge < 0 || !(mirror.fraction > 0.1 && mirror.fraction < 0.9)) continue;
          linked[s.edge].insert(mirror.edge), linked[mirror.edge].insert(s.edge);
          if (seen.insert({mirror.edge, mirror.span}).second) requests.push_back(mirror);
        }
      }
      if (requests.empty()) return;
      std::map<int, EdgeSamples> saved;
      for (const SplitRequest& r : requests) saved.emplace(r.edge, em->edge(r.edge));
      // (Each face the splits may touch: its net sliver before them, which only its edges' samples give.)
      std::map<int, double> netWas;
      for (const auto& [e, was] : saved)
        for (int f : facesOf[e])
          if (!netWas.count(f) && faces[f].status == Status::ok) netWas[f] = std::fabs(sliverArea(f, nullptr));
      em->split(requests);
      std::set<int> touched;
      for (const auto& [e, was] : saved)
        if (em->edge(e).t.size() != was.t.size()) touched.insert(e);
      if (touched.empty()) return;
      // (A face meshed again is worse where it fails now, or where its net sliver is past both the limit and what
      // it was: its two sides' slivers, of opposite signs, shrunk unequally.)
      auto remesh = [&](const std::set<int>& edges, std::vector<int>* worse) {
        for (int f = 0; f < nf; f++) {
          bool again = false;
          for (int e : edges) again = again || edgesOf[f].count(e);
          if (!again || isFrozen(f)) continue;
          const bool wasOk = faces[f].status == Status::ok;
          const bool judge = wasOk && worse;
          meshFace(f), capCheck(f), areaBalanced++;
          if (!judge) continue;
          if (faces[f].status != Status::ok) {
            worse->push_back(f);
            continue;
          }
          const double net = sliverArea(f, nullptr), exact = std::fabs(meshArea(f) - net);
          if (netWas.count(f) && std::fabs(net) > std::max(o.areaBalance * exact, netWas[f])) worse->push_back(f);
        }
      };
      std::vector<int> worse;
      remesh(touched, &worse);
      // (A face the splits made worse has them undone on all its edges and on the edges matched with those, those
      // edges held for the passes after: undone on one side alone, its match would unbalance the face between them.)
      std::set<int> undo;
      std::vector<int> stack;
      for (int f : worse)
        for (int e : touched)
          if (edgesOf[f].count(e) && undo.insert(e).second) stack.push_back(e);
      while (!stack.empty()) {
        const int e = stack.back();
        stack.pop_back();
        for (int x : linked[e])
          if (touched.count(x) && undo.insert(x).second) stack.push_back(x);
      }
      for (int e : undo) em->restore(e, saved.at(e)), held.insert(e), areaUndone++;
      if (!undo.empty()) remesh(undo, nullptr);
    }
  }

  /** Face f's meshing as meshOnce leaves it, to put a meshing back as it was (meshing again starts from the last). */
  struct FaceState {
    std::optional<FaceMesh> face;
    std::optional<std::vector<Refused>> refused;
    std::optional<LastMesh> last;
    std::optional<std::vector<SplitRequest>> wanted;
    std::optional<int> splitsDropped, crossingRuns, ringBlocked;
    std::optional<size_t> crossingsBefore, mesherTriangles;
    std::optional<std::set<std::pair<int, int>>> creaseSplits;
    std::optional<std::vector<CreasePiece>> creases;
    std::optional<std::set<int>> edgesOf;
    std::optional<double> capKeep, patchRatio;
    std::optional<char> retriedKept, lantern, sliver;
    std::optional<long> meshedAt;
    std::optional<std::pair<Range, Range>> faceBox;
    std::optional<CollapseInfo> collapse;
  };
  template <class T> static std::optional<T> stateOf(const std::vector<T>& v, int f) {
    return f < static_cast<int>(v.size()) ? std::optional<T>(v[f]) : std::nullopt;
  }
  template <class T> static void stateTo(std::vector<T>& v, int f, const std::optional<T>& x) {
    if (x && f < static_cast<int>(v.size())) v[f] = *x;
  }
  FaceState saveFace(int f) const {
    return {stateOf(faces, f), stateOf(refused, f), stateOf(last, f), stateOf(wanted, f), stateOf(splitsDropped, f),
      stateOf(crossingRuns, f), stateOf(ringBlocked, f), stateOf(crossingsBefore, f), stateOf(mesherTriangles, f),
      stateOf(creaseSplits, f), stateOf(creases, f), stateOf(edgesOf, f), stateOf(capKeep, f), stateOf(patchRatio, f), stateOf(retriedKept, f),
      stateOf(lantern, f), stateOf(sliver, f), stateOf(meshedAt, f), stateOf(faceBox, f), stateOf(collapseInfo, f)};
  }
  void restoreFace(int f, const FaceState& x) {
    stateTo(faces, f, x.face), stateTo(refused, f, x.refused), stateTo(last, f, x.last), stateTo(wanted, f, x.wanted);
    stateTo(splitsDropped, f, x.splitsDropped), stateTo(crossingRuns, f, x.crossingRuns);
    stateTo(ringBlocked, f, x.ringBlocked), stateTo(crossingsBefore, f, x.crossingsBefore);
    stateTo(mesherTriangles, f, x.mesherTriangles);
    stateTo(creaseSplits, f, x.creaseSplits), stateTo(creases, f, x.creases), stateTo(edgesOf, f, x.edgesOf);
    stateTo(capKeep, f, x.capKeep), stateTo(patchRatio, f, x.patchRatio), stateTo(retriedKept, f, x.retriedKept);
    stateTo(lantern, f, x.lantern), stateTo(sliver, f, x.sliver), stateTo(meshedAt, f, x.meshedAt);
    stateTo(faceBox, f, x.faceBox), stateTo(collapseInfo, f, x.collapse);
    if (f < static_cast<int>(memos.size())) memos[f].reset();
  }

  /** PartOptions::thinTiltLimit's pass: each face far enough over its patch meshed again holding thin triangles. */
  void holdThin() {
    if (!(o.thinTiltLimit > 0)) return;
    const int nf = m.faces();
    for (int f = 0; f < nf; f++) {
      const FaceMesh& fm = faces[f];
      if (fm.status != Status::ok || isFrozen(f) || !criteria[f] || !surfaces[f] || fm.triangles.empty()) continue;
      const double before = patchRatio[f];
      if (!(before > 1 + o.thinTiltLimit)) continue;
      const bool cappedBefore = fm.capped;
      const FaceState was = saveFace(f);
      criteria[f]->setHoldThin(true);
      if (f < static_cast<int>(memos.size())) memos[f].reset();
      meshFace(f), thinRemeshed++;
      const FaceMesh& n = faces[f];
      if (n.status == Status::ok && (!n.capped || cappedBefore) && patchRatio[f] - 1 <= 0.5 * (before - 1)) {
        capCheck(f), thinKept++;
        continue;
      }
      criteria[f]->setHoldThin(false);
      restoreFace(f, was);
    }
  }

  void checkDeviation() {
    if (!o.checkDeviation) return;
    const cadgeom::Tolerances tols(m);
    const int nf = static_cast<int>(faces.size());
    for (int f = 0; f < nf; f++) {
      FaceMesh& fm = faces[f];
      if (fm.status != Status::ok || fm.rejected.empty() || !surfaces[f]) continue;
      const double within = std::fmax(o.d.linear, tols.face(f)), limit = within;
      // (Kept past the limit up to keepDeviation x within: measured on to that, the defect's size.)
      const double keepLimit = o.keepDefects ? std::fmax(limit, o.keepDeviation * within) : limit;
      const Surface& s = *surfaces[f];
      const SurfaceDomain D = s.domain();
      const PartProgress here{PartProgress::deviation, f, rounds, f, nf};
      report(here);
      double worst = 0;
      bool past = false;
      for (size_t k = 0; k < fm.rejected.size() && !past; k++) {
        // (The box's bound first, the pieces' only where that doesn't settle it: over a B-spline's many knots the
        // pieces cost far more, tens of thousands of refused triangles at a point cap.)
        if (refused[f].size() == fm.rejected.size() && criteria[f]) {
          const Refused& r = refused[f][k];
          double gap = 0;
          for (int i = 0; i < 3; i++) {
            SurfacePoint q;
            gap = s.eval(r.uv[i].x, r.uv[i].y, 0, q) == Status::ok ? std::fmax(gap, norm(fm.points[r.v[i]] - q.p))
                                                                   : INFINITY;
          }
          double bound;
          if (gap < limit && criteria[f]->deviationBound(r.uv, bound, false) && bound + gap <= limit) continue;
          if (gap < limit && criteria[f]->deviationBound(r.uv, bound, true) && bound + gap <= limit) continue;
        }
        if (fm.deviationMeasured++ % kDeviationReport == kDeviationReport - 1) report(here);
        const int32_t t = fm.rejected[k];
        // Each corner's (u, v), where the refused triangle's record has it: the surface's point at a lattice point's
        // barycentric (u, v), inside its domain, is a point of the surface, so its distance bounds the point's own
        // from above, and only a point it doesn't put within the limit is inverted (globally, over the whole domain:
        // dear on a B-spline).
        Vec2 uvc[3];
        bool haveUv = refused[f].size() == fm.rejected.size();
        for (int c = 0; c < 3 && haveUv; c++) {
          int at = -1;
          for (int i = 0; i < 3; i++)
            if (refused[f][k].v[i] == fm.triangles[3 * t + c]) at = i;
          haveUv = at >= 0;
          if (haveUv) uvc[c] = refused[f][k].uv[at];
        }
        for (int i = 0; i <= 4 && !past; i++)
          for (int j = 0; i + j <= 4 && !past; j++) {
            if ((i == 4) || (j == 4) || (i + j == 0)) continue;  // (the corners: on the surface)
            const Vec3 x = (i / 4.0) * fm.points[fm.triangles[3 * t]] + (j / 4.0) * fm.points[fm.triangles[3 * t + 1]]
              + ((4 - i - j) / 4.0) * fm.points[fm.triangles[3 * t + 2]];
            Vec2 uv{0, 0};
            if (haveUv) {
              uv = (i / 4.0) * uvc[0] + (j / 4.0) * uvc[1] + ((4 - i - j) / 4.0) * uvc[2];
              SurfacePoint q;
              const bool inside = uv.x >= D.u.lo && uv.x <= D.u.hi && uv.y >= D.v.lo && uv.y <= D.v.hi;
              if (inside && s.eval(uv.x, uv.y, 0, q) == Status::ok && norm(x - q.p) <= limit) continue;
            }
            // (The distance alone, within 1e-3 d of the nearest: invertSurface's distanceOnly, the lattice point's
            // barycentric (u, v) its seed.)
            const SurfaceInversion inv =
              invertSurface(s, x, D.u, D.v, o.d.linear, haveUv ? &uv : nullptr, nullptr, true);
            if (inv.status != Status::ok) continue;
            worst = std::fmax(worst, inv.distance);
            past = worst > keepLimit;
          }
      }
      fm.worstDeviation = worst;
      if (worst <= limit) continue;
      if (o.keepDefects) {
        fm.defectDeviation = worst / within;
        fm.defectPastLimits = fm.defectPastLimits || past;
        continue;
      }
      char why[240];
      std::snprintf(why, sizeof why, "meshed past its deflection: at least %.3g x the deflection (a refused triangle's "
        "point inverted onto its surface), past %.3g x max(d, tol) = %.3g x %.3g mm", worst / o.d.linear,
        keepLimit / within, keepLimit / within, within);
      fm.status = Status::noConvergence;
      fm.cause = failedFor(fm, why);
      fm.points.clear(), fm.normals.clear(), fm.triangles.clear(), fm.rejected.clear();
      refused[f].clear();
    }
  }

  /**
   * A meshed face whose edges lie off its surface past max(d, tol) (FaceMesh::offSurface, its triangles following
   * them): that multiple a deviation defect (keepDefects), past keepDeviation past the limits; without keepDefects,
   * past keepDeviation, failed.
   */
  void checkOffSurface() {
    for (size_t f = 0; f < faces.size(); f++) {
      FaceMesh& fm = faces[f];
      if (fm.status != Status::ok || !(fm.offSurfaceWithin > 0) || !(fm.offSurface > fm.offSurfaceWithin)) continue;
      const double r = fm.offSurface / fm.offSurfaceWithin;
      if (o.keepDefects) {
        fm.defectDeviation = std::fmax(fm.defectDeviation, r);
        fm.defectPastLimits = fm.defectPastLimits || r > o.keepDeviation;
        continue;
      }
      if (r <= o.keepDeviation) continue;
      char why[200];
      std::snprintf(why, sizeof why, "%s (#%u) %.3g mm off its surface, %.3g x max(d, tol)",
        fm.offSurfaceEdge >= 0 ? "an edge" : "a vertex", fm.offSurfaceEdge >= 0 ? m.u32(CBR_EDGE_ID)[fm.offSurfaceEdge]
        : fm.offSurfaceVertex >= 0 ? m.u32(CBR_VERTEX_ID)[fm.offSurfaceVertex] : 0u, fm.offSurface, r);
      fm.status = Status::invalidModel;
      fm.cause = why;
      fm.points.clear(), fm.normals.clear(), fm.triangles.clear(), fm.rejected.clear();
    }
  }

  /**
   * Faces whose mesher's triangles include one turned against its surface (its facet against the mean of its corners'
   * normals, as shipped where the output's origin is known: PartOptions::outputOrigin) fail as one past its deflection
   * does (PartOptions::failTurnedOver): wrong output however small. Such a triangle is one its criteria refused that
   * refinement didn't mend (they refuse a facet turned against any corner's normal above the refinement floor), or
   * one within the floor, which they accept. Not judged so: a pole's fans, and a triangle with a corner within the
   * face's tolerance of a pole or apex (the normal there a limit, on a strongly curved patch).
   */
  /**
   * The faces' requests whose point is inside the ring of a pole the face hasn't (EdgeMesh::split drops them; a
   * pole's own faces were sized their rings), each pole's (within `tol`) least reach to the point, never nearer the
   * pole than the refinement floor (a ring already there keeps the split dropped). Planned before the split, on the
   * spans the requests name.
   */
  std::vector<std::pair<Vec3, double>> ringShrinks(double tol) const {
    std::vector<std::pair<Vec3, double>> shrink;
    for (size_t asker = 0; asker < wanted.size(); asker++)
      for (const SplitRequest& r : wanted[asker]) {
        const EdgeSamples& es = em->edge(r.edge);
        if (es.rings.empty() || r.span < 0 || r.span + 1 >= static_cast<int>(es.t.size())) continue;
        const double f = r.exact ? r.fraction : std::clamp(r.fraction, 0.1, 0.9);
        const double x = es.t[r.span] + f * (es.t[r.span + 1] - es.t[r.span]);
        bool inRing = false;
        for (const cadgeom::Range& g : es.rings) inRing = inRing || (x > g.lo && x < g.hi);
        if (!inRing) continue;
        // (The ring is the one whose pole, among those approaching this edge, is nearest the point.)
        const Vec3 at = em->point(r.edge, x);
        const PoleRing* ring = nullptr;
        for (const auto& fr : rings)
          for (const PoleRing& pr : fr) {
            if (!(pr.reach > 0)) continue;
            bool approaches = false;
            for (auto [e, t0] : pr.approaches) approaches = approaches || e == r.edge;
            if (approaches && (!ring || norm(pr.pole - at) < norm(ring->pole - at))) ring = &pr;
          }
        if (!ring) continue;
        bool own = false;
        for (const PoleRing& pr : rings[asker]) own = own || norm(pr.pole - ring->pole) <= tol;
        for (const Vec3& q : unshrinkable) own = own || norm(q - ring->pole) <= tol;
        if (own) continue;
        const double reach = std::max(norm(at - ring->pole), floor);
        if (!(reach < ring->reach)) continue;
        size_t k = 0;
        while (k < shrink.size() && norm(shrink[k].first - ring->pole) > tol) k++;
        if (k == shrink.size()) shrink.push_back({ring->pole, reach});
        else shrink[k].second = std::min(shrink[k].second, reach);
      }
    return shrink;
  }

  /**
   * A pole's rings shrunk in a round: as they were (face, ring, reach, radius), its cut edges' samples as they were
   * (a pole's rings overlap on an edge its faces approach at different parameters, each cut removing the others'
   * samples, so cutting again wouldn't give them back), and the faces it changes (its rings' and its cut edges'),
   * those ok before it.
   */
  struct RingShrink {
    Vec3 pole;
    std::vector<std::tuple<int, int, double, double>> was;
    std::vector<std::pair<int, EdgeSamples>> edges;
    std::set<int> faces, okBefore;
  };
  /** Poles whose shrink was undone (shrinkRings, undoShrinks): never shrunk again. */
  std::vector<Vec3> unshrinkable;

  /**
   * Each planned pole's rings shrunk (poles.h's shrinkRings) and cut again, so the dropped split's span is out of
   * the ring for the next round. The edges cut added to `touched`; each shrink as undoShrinks needs it.
   */
  std::vector<RingShrink> shrinkRings(const std::vector<std::pair<Vec3, double>>& shrink, double tol,
    std::set<int>& touched) {
    std::vector<RingShrink> done;
    if (shrink.empty()) return done;
    std::vector<const Surface*> sp(surfaces.size(), nullptr);
    for (size_t f = 0; f < surfaces.size(); f++) sp[f] = surfaces[f].get();
    std::set<int> cutThisRound;
    for (auto [pole, reach] : shrink) {
      RingShrink R{pole, {}, {}, {}, {}};
      for (int f = 0; f < static_cast<int>(rings.size()); f++)
        for (int k = 0; k < static_cast<int>(rings[f].size()); k++)
          if (norm(rings[f][k].pole - pole) <= tol) R.was.push_back({f, k, rings[f][k].reach, rings[f][k].radius});
      const std::vector<int> changed = tesskerne::shrinkRings(sp, rings, tol, pole, reach);
      if (changed.empty()) continue;
      std::vector<RingCut> cuts;
      std::set<std::tuple<int, double, double>> seen;
      for (int f : changed) {
        R.faces.insert(f);
        for (const PoleRing& pr : rings[f])
          if (norm(pr.pole - pole) <= tol)
            for (const RingCut& c : ringCuts(*em, pr))
              if (seen.insert({c.edge, c.approach, c.crossing}).second) cuts.push_back(c);
      }
      // (A pole whose cuts meet an edge another pole's cut this round waits for the next: each undone alone.)
      bool shared = false;
      for (const RingCut& c : cuts) shared = shared || cutThisRound.count(c.edge);
      if (shared) {
        for (auto [f, k, was, radius] : R.was) rings[f][k].reach = was, rings[f][k].radius = radius;
        continue;
      }
      for (const RingCut& c : cuts) cutThisRound.insert(c.edge);
      std::set<int> saved;
      for (const RingCut& c : cuts) {
        if (saved.insert(c.edge).second) R.edges.push_back({c.edge, em->edge(c.edge)});
        touched.insert(c.edge);
        for (int f = 0; f < static_cast<int>(faces.size()); f++)
          if (edgesOf[f].count(c.edge)) R.faces.insert(f);
      }
      for (int f : R.faces)
        if (faces[f].status == Status::ok) R.okBefore.insert(f);
      em->cutRings(cuts);
      ringsShrunk++;
      done.push_back(std::move(R));
    }
    return done;
  }

  /**
   * A shrink after which a face it changed that was ok before isn't (a pole's boundary, its ring smaller, crossing
   * itself or its edges' others): undone, the rings and their cuts as they were, the pole never shrunk again. The
   * faces to mesh again.
   */
  std::set<int> undoShrinks(const std::vector<RingShrink>& done) {
    std::set<int> again;
    for (const RingShrink& R : done) {
      bool worse = false;
      for (int f : R.okBefore) worse = worse || faces[f].status != Status::ok;
      if (!worse) continue;
      for (auto [f, k, reach, radius] : R.was) rings[f][k].reach = reach, rings[f][k].radius = radius;
      for (const auto& [e, s] : R.edges) em->restore(e, s);
      unshrinkable.push_back(R.pole);
      ringsShrunk--;
      again.insert(R.faces.begin(), R.faces.end());
    }
    return again;
  }

  /**
   * PartOptions::flipTurned over the face's mesh in (u, v) (flip.h), its points' 3D positions and normals given (as
   * the output has them, before crease copies): turned as checkFacing judges it (as shipped where the output's origin
   * is known), a corner within the face's tolerance of a pole or apex aside; accepted by the face's criteria; fixed
   * the boundary's, the constraints' (a crease's among them) and the rings' segments; barred a triangle with a point
   * on a crease or two corners at one point (a pole line). Returns the flips made.
   */
  int flipTurnedFace(int f, Mesh2& mesh, const std::vector<Vec3>& P, const std::vector<Vec3>& N,
    const std::vector<std::pair<int32_t, int32_t>>& segs, const std::set<std::pair<int32_t, int32_t>>& ringSegments,
    const std::map<int32_t, std::vector<std::pair<bool, double>>>& onCrease, bool forward) {
    if (!criteria[f] || !surfaces[f]) return 0;
    const FlipTests x = flipTests(f, P, N, segs, ringSegments, onCrease, forward);
    auto accepted = [&](int32_t a, int32_t b, int32_t c) {
      const Vec2 uv[3] = {mesh.points[a], mesh.points[b], mesh.points[c]};
      return criteria[f]->accept(uv);
    };
    return flipTurned(mesh.points, mesh.triangles, mesh.rejected, x.fixed, x.turned, accepted, x.barred);
  }

  /** What flipTurnedFace and flipShapeFace share: turned, barred and the fixed sides, as flipTurnedFace says. */
  struct FlipTests {
    TrianglePredicate turned, barred;
    std::set<std::pair<int32_t, int32_t>> fixed;
  };
  FlipTests flipTests(int f, const std::vector<Vec3>& P, const std::vector<Vec3>& N,
    const std::vector<std::pair<int32_t, int32_t>>& segs, const std::set<std::pair<int32_t, int32_t>>& ringSegments,
    const std::map<int32_t, std::vector<std::pair<bool, double>>>& onCrease, bool forward) const {
    FlipTests x;
    const Vec3 O{o.outputOrigin[0], o.outputOrigin[1], o.outputOrigin[2]};
    const bool shipped = std::isfinite(O.x) && std::isfinite(O.y) && std::isfinite(O.z);
    auto asFloat = [](Vec3 p) {
      return Vec3{static_cast<double>(static_cast<float>(p.x)), static_cast<double>(static_cast<float>(p.y)),
        static_cast<double>(static_cast<float>(p.z))};
    };
    auto sing = std::make_shared<std::vector<Singularity>>();
    surfaces[f]->singularities(*sing);
    const double near = cadgeom::Tolerances(m).face(f);
    auto atSingular = [&P, sing, near](int32_t v) {
      for (const Singularity& g : *sing)
        if (g.kind != Singularity::normalVanishes && norm(P[v] - g.point) <= near) return true;
      return false;
    };
    // (Counterclockwise in (u, v) is output as (a, b, c) where the face's sense is the surface's, else (a, c, b).)
    x.turned = [&P, &N, O, shipped, asFloat, atSingular, forward](int32_t a, int32_t b, int32_t c) {
      if (atSingular(a) || atSingular(b) || atSingular(c)) return false;
      if (!forward) std::swap(b, c);
      if (shipped) {
        Vec3 q[3], n{0, 0, 0};
        const int32_t v[3] = {a, b, c};
        for (int k = 0; k < 3; k++)
          q[k] = asFloat(Vec3{P[v[k]].x - O.x, P[v[k]].y - O.y, P[v[k]].z - O.z}), n = n + asFloat(N[v[k]]);
        return facetAgainst(cross(q[1] - q[0], q[2] - q[0]), n);
      }
      return facetAgainst(cross(P[b] - P[a], P[c] - P[a]), N[a] + N[b] + N[c]);
    };
    auto samePoint = [&P](int32_t a, int32_t b) {
      return P[a].x == P[b].x && P[a].y == P[b].y && P[a].z == P[b].z;
    };
    x.barred = [&onCrease, samePoint](int32_t a, int32_t b, int32_t c) {
      return onCrease.count(a) || onCrease.count(b) || onCrease.count(c) || samePoint(a, b) || samePoint(b, c) ||
        samePoint(c, a);
    };
    x.fixed.insert(ringSegments.begin(), ringSegments.end());
    for (auto [a, b] : segs) x.fixed.insert({std::min(a, b), std::max(a, b)});
    return x;
  }

  /**
   * PartOptions::flipShape over the face's mesh in (u, v) (flip.h's flipShape), with flipTurnedFace's tests; `plane`
   * the development it was meshed in (inactive: (u, v)). The triangles it rewrote into `flipped`. Returns the flips.
   */
  int flipShapeFace(int f, Mesh2& mesh, const std::vector<Vec3>& P, const std::vector<Vec3>& N,
    const std::vector<std::pair<int32_t, int32_t>>& segs, const std::set<std::pair<int32_t, int32_t>>& ringSegments,
    const std::map<int32_t, std::vector<std::pair<bool, double>>>& onCrease, bool forward, const Development& plane,
    std::vector<int32_t>& flipped) {
    if (!criteria[f] || !surfaces[f]) return 0;
    const FlipTests x = flipTests(f, P, N, segs, ringSegments, onCrease, forward);
    const Surface& s = *surfaces[f];
    const double sense = forward ? 1 : -1, minAngle = std::clamp(o.minAngle, 0.0, kMaxMinAngle);
    const std::vector<Vec2>& uv = mesh.points;
    auto centroid = [&](int32_t a, int32_t b, int32_t c) {
      return Vec2{(uv[a].x + uv[b].x + uv[c].x) / 3, (uv[a].y + uv[b].y + uv[c].y) / 3};
    };
    // The angle between the facet as output and the surface's normal at the centroid (pi where it has none).
    auto normalAngle = [&](int32_t a, int32_t b, int32_t c) {
      const Vec2 g = centroid(a, b, c);
      if (!forward) std::swap(b, c);
      const Vec3 facet = cross(P[b] - P[a], P[c] - P[a]);
      Vec3 n;
      if (s.normal(g.x, g.y, n) != Status::ok || !(norm(facet) > 0) || !(norm(n) > 0)) return M_PI;
      return std::acos(std::clamp(dot(facet, sense * n) / (norm(facet) * norm(n)), -1.0, 1.0));
    };
    auto leastMetric = [&](int32_t a, int32_t b, int32_t c) {
      const Metric2 M = criteria[f]->metric(centroid(a, b, c));
      auto dotM = [&](Vec2 p, Vec2 q) { return p.x * (M.a * q.x + M.b * q.y) + p.y * (M.b * q.x + M.c * q.y); };
      const int32_t v[3] = {a, b, c};
      double least = M_PI;
      for (int k = 0; k < 3; k++) {
        const Vec2 p = uv[v[k]], q = uv[v[(k + 1) % 3]], r = uv[v[(k + 2) % 3]];
        const Vec2 e{q.x - p.x, q.y - p.y}, w{r.x - p.x, r.y - p.y};
        least = std::fmin(least, std::acos(std::clamp(dotM(e, w) / std::sqrt(dotM(e, e) * dotM(w, w)), -1.0, 1.0)));
      }
      return least;
    };
    auto inPlane = [&](int32_t a, int32_t b, int32_t c) {
      if (!plane.active()) return true;
      const Vec2 p = plane.fwd(uv[a]), q = plane.fwd(uv[b]), r = plane.fwd(uv[c]);
      return (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x) > 0;
    };
    auto accepted = [&](int32_t a, int32_t b, int32_t c) {
      const Vec2 t[3] = {uv[a], uv[b], uv[c]};
      return criteria[f]->accept(t);
    };
    // Each triangle's two measures once (a flip's candidates come back pass after pass, and its old triangles are
    // its neighbours' too): by its corners from the least, in their order (a triangle's facet turns with its winding),
    // and measured from that corner, so a value doesn't depend on which call asked first (rounding differs by corner).
    struct Measures {
      double normal, metric = NAN;
    };
    struct CornersHash {
      size_t operator()(const std::array<int32_t, 3>& k) const {
        const uint64_t ab = uint64_t(uint32_t(k[0])) << 32 | uint32_t(k[1]);
        return std::hash<uint64_t>()(ab ^ (uint64_t(uint32_t(k[2])) << 17));
      }
    };
    std::unordered_map<std::array<int32_t, 3>, Measures, CornersHash> measured;
    auto measures = [&](int32_t a, int32_t b, int32_t c) -> Measures& {
      std::array<int32_t, 3> k{a, b, c};
      std::rotate(k.begin(), std::min_element(k.begin(), k.end()), k.end());
      auto [it, fresh] = measured.try_emplace(k);
      if (fresh) it->second.normal = normalAngle(k[0], k[1], k[2]);
      return it->second;
    };
    auto metricOf = [&](int32_t a, int32_t b, int32_t c) {
      Measures& x = measures(a, b, c);
      if (std::isnan(x.metric)) {
        std::array<int32_t, 3> k{a, b, c};
        std::rotate(k.begin(), std::min_element(k.begin(), k.end()), k.end());
        x.metric = leastMetric(k[0], k[1], k[2]);
      }
      return x.metric;
    };
    // (Old (a, b, c) and (b, a, d), new (c, a, d) and (c, d, b): the cheap measures first, the criteria last.)
    auto better = [&](int32_t a, int32_t b, int32_t c, int32_t d) {
      const double oldN = std::fmax(measures(a, b, c).normal, measures(b, a, d).normal);
      const double newN = std::fmax(measures(c, a, d).normal, measures(c, d, b).normal);
      if (newN > oldN + kFlipNormalTie) return false;
      const double oldM = std::fmin(metricOf(a, b, c), metricOf(b, a, d));
      const double newM = std::fmin(metricOf(c, a, d), metricOf(c, d, b));
      if (newM < std::fmin(oldM, minAngle)) return false;
      if (!(newN < oldN - kFlipNormalTie) && !(newM > oldM)) return false;
      return inPlane(c, a, d) && inPlane(c, d, b) && !x.turned(c, a, d) && !x.turned(c, d, b) &&
        accepted(c, a, d) && accepted(c, d, b);
    };
    return flipShape(uv, mesh.triangles, mesh.rejected, x.fixed, x.barred, better, o.flipShapePasses,
      o.flipShapeTail, &flipped);
  }

  /**
   * The thin triangles' list (Mesh2Detail::thin, by triangle index) after flips rewrote the triangles `flipped`: their
   * entries dropped, each one measured again in the criteria's metric in (u, v) and listed where under minAngle (its
   * flags none: the boundary's, the floor's and the rest aren't known here).
   */
  void rethin(int f, const Mesh2& mesh, const std::vector<int32_t>& flipped, Mesh2Detail& detail) const {
    const std::set<int32_t> now(flipped.begin(), flipped.end());
    size_t w = 0;
    for (size_t k = 0; k < detail.thin.size(); k++)
      if (!now.count(detail.thin[k]))
        detail.thin[w] = detail.thin[k], detail.thinAngle[w] = detail.thinAngle[k],
        detail.thinFlags[w] = detail.thinFlags[k], w++;
    detail.thin.resize(w), detail.thinAngle.resize(w), detail.thinFlags.resize(w);
    const double minAngle = std::clamp(o.minAngle, 0.0, kMaxMinAngle);
    for (int32_t t : flipped) {
      const int32_t* v = &mesh.triangles[3 * static_cast<size_t>(t)];
      const Vec2 P[3] = {mesh.points[v[0]], mesh.points[v[1]], mesh.points[v[2]]};
      const Metric2 M = criteria[f]->metric({(P[0].x + P[1].x + P[2].x) / 3, (P[0].y + P[1].y + P[2].y) / 3});
      auto dotM = [&](Vec2 p, Vec2 q) { return p.x * (M.a * q.x + M.b * q.y) + p.y * (M.b * q.x + M.c * q.y); };
      double least = M_PI;
      for (int k = 0; k < 3; k++) {
        const Vec2 e{P[(k + 1) % 3].x - P[k].x, P[(k + 1) % 3].y - P[k].y};
        const Vec2 g{P[(k + 2) % 3].x - P[k].x, P[(k + 2) % 3].y - P[k].y};
        least = std::fmin(least, std::acos(std::clamp(dotM(e, g) / std::sqrt(dotM(e, e) * dotM(g, g)), -1.0, 1.0)));
      }
      if (least < minAngle) detail.thin.push_back(t), detail.thinAngle.push_back(least), detail.thinFlags.push_back(0);
    }
  }

  /** Whether the output triangle (a, b, c) of face f is turned as checkFacing judges it (a pole's corner aside). */
  bool turnedAsShipped(int f, int32_t a, int32_t b, int32_t c, const std::vector<Singularity>& sing,
    double near) const {
    const FaceMesh& fm = faces[f];
    const int32_t v[3] = {a, b, c};
    for (int32_t x : v)
      for (const Singularity& g : sing)
        if (g.kind != Singularity::normalVanishes && norm(fm.points[x] - g.point) <= near) return false;
    const double* O = o.outputOrigin;
    if (std::isfinite(O[0]) && std::isfinite(O[1]) && std::isfinite(O[2])) {
      auto asFloat = [](Vec3 p) {
        return Vec3{static_cast<double>(static_cast<float>(p.x)), static_cast<double>(static_cast<float>(p.y)),
          static_cast<double>(static_cast<float>(p.z))};
      };
      Vec3 q[3], n{0, 0, 0};
      for (int k = 0; k < 3; k++)
        q[k] = asFloat(Vec3{fm.points[v[k]].x - O[0], fm.points[v[k]].y - O[1], fm.points[v[k]].z - O[2]}),
        n = n + asFloat(fm.normals[v[k]]);
      return facetAgainst(cross(q[1] - q[0], q[2] - q[0]), n);
    }
    return facetAgainst(cross(fm.points[b] - fm.points[a], fm.points[c] - fm.points[a]),
      fm.normals[a] + fm.normals[b] + fm.normals[c]);
  }

  /**
   * Whether the flat triangle p (its corners' (u, v) uv) of face f is within max(d, the face's tolerance) of its
   * surface at its barycentric lattice of order 4: each point's surface point at its lattice (u, v) first (an upper
   * bound on its distance), inverted only where that isn't within. True where checkDeviation is off.
   */
  bool deviationWithin(int f, const Vec3 p[3], const Vec2 uv[3]) const {
    if (!o.checkDeviation) return true;
    const Surface& s = *surfaces[f];
    const SurfaceDomain D = s.domain();
    const double limit = std::fmax(o.d.linear, cadgeom::Tolerances(m).face(f));
    for (int i = 0; i <= 4; i++)
      for (int j = 0; i + j <= 4; j++) {
        const double wa = i / 4.0, wb = j / 4.0, wc = (4 - i - j) / 4.0;
        const Vec3 x = wa * p[0] + wb * p[1] + wc * p[2];
        Vec2 q = wa * uv[0] + wb * uv[1] + wc * uv[2];
        SurfacePoint sp;
        if (s.eval(q.x, q.y, 0, sp) == Status::ok && norm(x - sp.p) <= limit) continue;
        const SurfaceInversion inv = invertSurface(s, x, D.u, D.v, o.d.linear, &q, nullptr, true);
        if (inv.status != Status::ok || inv.distance > limit) return false;
      }
    return true;
  }

  /** Face f's triangle t removed: the last mesher triangle moved into its place, the fans after it shifted down. */
  void eraseTriangle(int f, size_t t) {
    FaceMesh& fm = faces[f];
    const size_t last = mesherTriangles[f] - 1;
    std::vector<int32_t> rej;
    std::vector<Refused> ref;
    const bool haveRef = refused[f].size() == fm.rejected.size();
    for (size_t k = 0; k < fm.rejected.size(); k++) {
      size_t r = static_cast<size_t>(fm.rejected[k]);
      if (r == t) continue;
      if (r == last) r = t;
      else if (r > last) r--;
      rej.push_back(static_cast<int32_t>(r));
      if (haveRef) ref.push_back(refused[f][k]);
    }
    std::copy(fm.triangles.begin() + 3 * last, fm.triangles.begin() + 3 * last + 3, fm.triangles.begin() + 3 * t);
    fm.triangles.erase(fm.triangles.begin() + 3 * last, fm.triangles.begin() + 3 * last + 3);
    fm.rejected = std::move(rej);
    if (haveRef) refused[f] = std::move(ref);
    mesherTriangles[f]--;
  }

  /** The output triangles of face f with vertex v (among its mesher's and the fans'). */
  std::vector<size_t> trianglesAt(int f, int32_t v) const {
    std::vector<size_t> out;
    const FaceMesh& fm = faces[f];
    for (size_t t = 0; t + 2 < fm.triangles.size(); t += 3)
      if (fm.triangles[t] == v || fm.triangles[t + 1] == v || fm.triangles[t + 2] == v) out.push_back(t / 3);
    return out;
  }

  /** The (u, v) of output point v of face f where collapseInfo has it (a fan's pole doesn't: false). */
  bool uvOfPoint(int f, int32_t v, Vec2& out) const {
    const CollapseInfo& si = collapseInfo[f];
    if (v < 0 || static_cast<size_t>(v) >= si.uv.size()) return false;
    out = si.uv[v];
    return true;
  }

  /** Whether face f's triangles at vertex v and those listed all face their surface and lie within the deviation. */
  bool collapseHolds(int f, const std::vector<size_t>& tris, const std::vector<Singularity>& sing, double near) const {
    const FaceMesh& fm = faces[f];
    for (size_t t : tris) {
      const int32_t* v = &fm.triangles[3 * t];
      if (turnedAsShipped(f, v[0], v[1], v[2], sing, near)) return false;
      Vec3 p[3];
      Vec2 uv[3];
      bool known = true;
      for (int k = 0; k < 3; k++) p[k] = fm.points[v[k]], known = known && uvOfPoint(f, v[k], uv[k]);
      if (known && !deviationWithin(f, p, uv)) return false;
    }
    return true;
  }

  /**
   * Whether face f's triangles listed are within the deviation (as collapseHolds) and fewer than `before` of them
   * are turned as shipped.
   */
  bool fewerTurned(int f, const std::vector<size_t>& tris, int before, const std::vector<Singularity>& sing,
    double near) const {
    const FaceMesh& fm = faces[f];
    int turned = 0;
    for (size_t t : tris) {
      const int32_t* v = &fm.triangles[3 * t];
      turned += turnedAsShipped(f, v[0], v[1], v[2], sing, near);
      Vec3 p[3];
      Vec2 uv[3];
      bool known = true;
      for (int k = 0; k < 3; k++) p[k] = fm.points[v[k]], known = known && uvOfPoint(f, v[k], uv[k]);
      if (known && !deviationWithin(f, p, uv)) return false;
    }
    return turned < before;
  }

  /**
   * Face f's interior point C collapsed onto its neighbour E (flip.h's collapseVertex), the two triangles it leaves
   * erased; kept only where collapseHolds holds of every triangle at E, and neither was a fan's. Else nothing changes.
   * Returns whether it collapsed.
   */
  bool collapseOnto(int f, int32_t C, int32_t E, const std::vector<Singularity>& sing, double near) {
    FaceMesh& fm = faces[f];
    const FaceMesh savedMesh = fm;
    const std::vector<Refused> savedRefused = refused[f];
    const size_t savedCount = mesherTriangles[f];
    std::vector<size_t> gone;
    auto uv = [&](int32_t v, Vec2& out) { return uvOfPoint(f, v, out); };
    if (!collapseVertex(uv, fm.triangles, C, E, collapseInfo[f].fixed, gone)) return false;
    // (Erased highest first, each erase moving the last mesher triangle into its place.)
    bool fans = false;
    for (size_t t : gone) fans = fans || t >= mesherTriangles[f];
    if (!fans)
      for (size_t t : gone) eraseTriangle(f, t);
    if (fans || !collapseHolds(f, trianglesAt(f, E), sing, near)) {
      faces[f] = savedMesh, refused[f] = savedRefused, mesherTriangles[f] = savedCount;
      return false;
    }
    return true;
  }

  /**
   * PartOptions::collapseTurned over every face (in order, its turned triangles in index order): collapseOnto, each
   * collapse undone there where a triangle it touches fails collapseHolds.
   */
  void collapseTurned() {
    const cadgeom::Tolerances tols(m);
    const int nf = static_cast<int>(faces.size());
    std::vector<std::vector<Singularity>> sings(nf);
    for (int f = 0; f < nf; f++)
      if (surfaces[f]) surfaces[f]->singularities(sings[f]);
    auto key = [](int32_t a, int32_t b) { return std::pair<int32_t, int32_t>{std::min(a, b), std::max(a, b)}; };
    for (int f = 0; f < nf; f++) {
      // (Not a face failCapped will fail: its many refused triangles cost as many tries.)
      if (faces[f].status != Status::ok || !collapseInfo[f].usable || !surfaces[f] || (o.failCapped && faces[f].capped))
        continue;
      const double near = tols.face(f);
      for (size_t t = 0; t < mesherTriangles[f]; t++) {
        FaceMesh& fm = faces[f];
        int32_t v[3] = {fm.triangles[3 * t], fm.triangles[3 * t + 1], fm.triangles[3 * t + 2]};
        if (!turnedAsShipped(f, v[0], v[1], v[2], sings[f], near)) continue;
        // (A, B) its longest edge in 3D, C opposite: (A, B, C) in its own order.
        int k = 0;
        double best = -1;
        for (int i = 0; i < 3; i++) {
          const double l = norm(fm.points[v[(i + 1) % 3]] - fm.points[v[i]]);
          if (l > best) best = l, k = i;
        }
        const int32_t A = v[k], B = v[(k + 1) % 3], C = v[(k + 2) % 3];
        CollapseInfo& si = collapseInfo[f];
        // (Only the mesher's own points move: not the boundary's, nor a vertex loop's point inside the face.)
        if (static_cast<size_t>(C) >= si.sample.size() || si.sample[C].first != -1) continue;
        const Vec3 pa = fm.points[A], pb = fm.points[B], pc = fm.points[C];
        const double sAB = dot(pc - pa, pb - pa) / dot(pb - pa, pb - pa);
        if (!(sAB > 0 && sAB < 1)) continue;
        // (An interior long edge: snapping C onto it is in docs/dev-notes.md's backlog, never needed on the corpus.)
        if (!std::binary_search(si.fixed.begin(), si.fixed.end(), key(A, B))) continue;
        // A boundary span of a model edge: its curve's point nearest C's projection. A split there would fall under
        // the floor: C, interior, collapsed onto the nearer end of AB. (Splitting a longer span there, every face's
        // triangle on it split too, is in docs/dev-notes.md's backlog.)
        const auto sa = si.sample[A], sb = si.sample[B];
        if (sa.first < 0 || sa.first != sb.first || std::abs(sa.second - sb.second) != 1 || em->isPseudo(sa.first))
          continue;
        const int e = sa.first, span = std::min(sa.second, sb.second);
        const EdgeSamples before = em->edge(e);
        const double t0 = before.t[span], t1 = before.t[span + 1];
        const Vec3 Q = pa + sAB * (pb - pa);
        // (The curve's nearest point to Q over the span: golden section, the span short.)
        double lo = t0, hi = t1;
        const double g = 0.5 * (std::sqrt(5.0) - 1);
        for (int it = 0; it < 60; it++) {
          const double x1 = hi - g * (hi - lo), x2 = lo + g * (hi - lo);
          if (norm(em->point(e, x1) - Q) < norm(em->point(e, x2) - Q)) hi = x2;
          else lo = x1;
        }
        const double tP = 0.5 * (lo + hi);
        const Vec3 P = em->point(e, tP);
        const Vec3 p0 = before.points[span], p1 = before.points[span + 1];
        if (norm(P - p0) >= floor && norm(P - p1) >= floor) continue;
        if (collapseOnto(f, C, norm(pc - pa) <= norm(pc - pb) ? A : B, sings[f], near)) {
          faces[f].collapsed++;
          t--;  // (the triangle at t erased, the last mesher triangle moved into its place: t again next)
        }
      }
      collapseAround(f, sings[f], near);
    }
  }

  /**
   * collapseTurned's general case on face f: each triangle still turned as shipped, in index order, once, has an
   * interior corner (the mesher's own point, in no fixed segment, at no fan) collapsed onto each of that corner's
   * neighbours, nearest first in 3D, until one holds: the result manifold (the two points sharing exactly two
   * neighbours), no triangle's (u, v) area changing sign or vanishing, and collapseHolds of every triangle at the
   * merged point. At most kCollapseTries tries a face. Then, on what that leaves turned, sweeps (to kFewerSweeps,
   * while one collapses any; kCollapseTries tries more) that keep a collapse where the triangles it touches are fewer
   * turned than before, the rest as above: round a boundary point off its surface, where refinement crowded its own
   * points, every single collapse leaves some triangle there turned, and the strict test refuses them all. On points
   * and triangles near the turned ones only, through a point-to-triangles index; the triangles a collapse leaves are
   * dropped at the end.
   */
  void collapseAround(int f, const std::vector<Singularity>& sing, double near) {
    FaceMesh& fm = faces[f];
    const CollapseInfo& si = collapseInfo[f];
    const size_t nm = mesherTriangles[f], np = si.uv.size();
    // (Whether a collapse need only lessen the turned triangles it touches, not leave none: the later sweeps.)
    bool fewer = false;
    std::vector<std::vector<size_t>> at(np);
    std::vector<char> pinned(np, 0), dead(nm, 0);
    for (size_t t = 0; t < nm; t++)
      for (int k = 0; k < 3; k++)
        if (static_cast<size_t>(fm.triangles[3 * t + k]) < np) at[fm.triangles[3 * t + k]].push_back(t);
    for (size_t t = nm; 3 * t + 2 < fm.triangles.size(); t++)
      for (int k = 0; k < 3; k++)
        if (static_cast<size_t>(fm.triangles[3 * t + k]) < np) pinned[fm.triangles[3 * t + k]] = 1;
    for (auto [a, b] : si.fixed) {
      if (static_cast<size_t>(a) < np) pinned[a] = 1;
      if (static_cast<size_t>(b) < np) pinned[b] = 1;
    }
    auto has = [&](size_t t, int32_t v) {
      return fm.triangles[3 * t] == v || fm.triangles[3 * t + 1] == v || fm.triangles[3 * t + 2] == v;
    };
    auto live = [&](int32_t v) {
      std::vector<size_t> out;
      for (size_t t : at[v])
        if (!dead[t] && has(t, v) && std::find(out.begin(), out.end(), t) == out.end()) out.push_back(t);
      return out;
    };
    auto uvArea = [&](const int32_t v[3]) {
      const Vec2 a = si.uv[v[0]], b = si.uv[v[1]], c = si.uv[v[2]];
      return (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
    };
    // C onto E: true where it holds (the triangles changed), else everything as it was.
    auto collapse = [&](int32_t C, int32_t E) {
      const std::vector<size_t> atC = live(C), atE = live(E);
      std::vector<size_t> both, keep;
      for (size_t t : atC) (has(t, E) ? both : keep).push_back(t);
      if (both.size() != 2) return false;
      std::set<int32_t> nc, ne;
      for (size_t t : atC) for (int k = 0; k < 3; k++) nc.insert(fm.triangles[3 * t + k]);
      for (size_t t : atE) for (int k = 0; k < 3; k++) ne.insert(fm.triangles[3 * t + k]);
      int common = 0;
      for (int32_t x : nc) common += x != C && x != E && ne.count(x);
      if (common != 2) return false;
      int turnedBefore = 0;
      if (fewer) {
        std::vector<size_t> touched = atE;
        for (size_t t : keep) touched.push_back(t);
        for (size_t t : both) touched.push_back(t);
        std::sort(touched.begin(), touched.end());
        touched.erase(std::unique(touched.begin(), touched.end()), touched.end());
        for (size_t t : touched) {
          const int32_t* w = &fm.triangles[3 * t];
          turnedBefore += turnedAsShipped(f, w[0], w[1], w[2], sing, near);
        }
      }
      for (size_t t : keep) {
        int32_t v[3] = {fm.triangles[3 * t], fm.triangles[3 * t + 1], fm.triangles[3 * t + 2]};
        const double before = uvArea(v);
        for (int32_t& x : v) x = x == C ? E : x;
        if (!(before * uvArea(v) > 0)) return false;
      }
      for (size_t t : keep) for (int k = 0; k < 3; k++) if (fm.triangles[3 * t + k] == C) fm.triangles[3 * t + k] = E;
      for (size_t t : both) dead[t] = 1;
      std::vector<size_t> now;
      for (size_t t : atE) if (!dead[t]) now.push_back(t);
      now.insert(now.end(), keep.begin(), keep.end());
      if (fewer ? !fewerTurned(f, now, turnedBefore, sing, near) : !collapseHolds(f, now, sing, near)) {
        for (size_t t : keep) for (int k = 0; k < 3; k++) if (fm.triangles[3 * t + k] == E && !has(t, C)) {
          // (Back to C: the corner that was C is the one E took in this triangle, E not among its others.)
          fm.triangles[3 * t + k] = C;
          break;
        }
        for (size_t t : both) dead[t] = 0;
        return false;
      }
      for (size_t t : keep) at[E].push_back(t);
      return true;
    };
    int tries = 0, done = 0;
    for (int sweep = 0, before = 0; sweep <= kFewerSweeps; sweep++) {
      if (sweep > 1 && done == before) break;
      if (sweep == 1) fewer = true, tries = 0;
      before = done;
      for (size_t t = 0; t < nm && tries < kCollapseTries; t++) {
        if (dead[t]) continue;
        const int32_t* v = &fm.triangles[3 * t];
        if (!turnedAsShipped(f, v[0], v[1], v[2], sing, near)) continue;
        bool fixedOne = false;
        for (int k = 0; k < 3 && !fixedOne && tries < kCollapseTries; k++) {
          const int32_t C = fm.triangles[3 * t + k];
          if (static_cast<size_t>(C) >= np || si.sample[C].first != -1 || pinned[C]) continue;
          std::vector<int32_t> nb;
          for (size_t u : live(C))
            for (int j = 0; j < 3; j++)
              if (fm.triangles[3 * u + j] != C &&
                std::find(nb.begin(), nb.end(), fm.triangles[3 * u + j]) == nb.end())
                nb.push_back(fm.triangles[3 * u + j]);
          std::sort(nb.begin(), nb.end(), [&](int32_t a, int32_t b) {
            return norm(fm.points[a] - fm.points[C]) < norm(fm.points[b] - fm.points[C]);
          });
          for (int32_t E : nb) {
            if (static_cast<size_t>(E) >= np || tries >= kCollapseTries) continue;
            tries++;
            if (collapse(C, E)) {
              fixedOne = true;
              break;
            }
          }
        }
        done += fixedOne;
      }
    }
    if (!done) return;
    // The dropped triangles out, the rest in order; the refused list renumbered (a dropped one's refusal gone).
    std::vector<int64_t> to(nm, -1);
    size_t n = 0;
    for (size_t t = 0; t < nm; t++)
      if (!dead[t]) {
        to[t] = static_cast<int64_t>(n);
        if (n != t)
          std::copy(fm.triangles.begin() + 3 * t, fm.triangles.begin() + 3 * t + 3, fm.triangles.begin() + 3 * n);
        n++;
      }
    fm.triangles.erase(fm.triangles.begin() + 3 * n, fm.triangles.begin() + 3 * nm);
    const bool haveRef = refused[f].size() == fm.rejected.size();
    std::vector<int32_t> rej;
    std::vector<Refused> ref;
    for (size_t k = 0; k < fm.rejected.size(); k++) {
      const size_t r = static_cast<size_t>(fm.rejected[k]);
      const int64_t nr = r < nm ? to[r] : static_cast<int64_t>(r - (nm - n));
      if (nr < 0) continue;
      rej.push_back(static_cast<int32_t>(nr));
      if (haveRef) ref.push_back(refused[f][k]);
    }
    fm.rejected = std::move(rej);
    if (haveRef) refused[f] = std::move(ref);
    mesherTriangles[f] = n;
    fm.collapsed += done;
  }

  /**
   * PartOptions::collapseNeedles on face f's mesh as just made (collapseAround's machinery): each needle (thinner than
   * the floor across, its corners' normals agreeing, its facet against all three, in double) has its shortest edge
   * that's no fixed segment collapsed, its free end (the mesher's own point, unpinned) onto the other, kept where the
   * merged point's triangles hold: manifold, no (u, v) area changing sign, within the deviation, fewer turned (as
   * shipped or in double) than before, refused by the criteria no more often. The dropped triangles out at the end.
   */
  void collapseNeedles(int f) {
    FaceMesh& fm = faces[f];
    const CollapseInfo& si = collapseInfo[f];
    if (!si.usable || !criteria[f] || !surfaces[f]) return;
    std::vector<Singularity> sing;
    surfaces[f]->singularities(sing);
    const double near = cadgeom::Tolerances(m).face(f);
    const double floor = refinementFloor(cadgeom::Tolerances(m).part(), o.d.linear);
    const size_t nm = mesherTriangles[f], np = si.uv.size();
    // (Pinned: a fan's points, the fixed segments' ends; only the mesher's own points move.)
    std::vector<char> pinned(np, 0), dead(nm, 0);
    for (size_t t = nm; 3 * t + 2 < fm.triangles.size(); t++)
      for (int k = 0; k < 3; k++)
        if (static_cast<size_t>(fm.triangles[3 * t + k]) < np) pinned[fm.triangles[3 * t + k]] = 1;
    for (auto [a, b] : si.fixed) {
      if (static_cast<size_t>(a) < np) pinned[a] = 1;
      if (static_cast<size_t>(b) < np) pinned[b] = 1;
    }
    auto movable = [&](int32_t v) { return static_cast<size_t>(v) < np && si.sample[v].first == -1 && !pinned[v]; };
    auto length = [&](int32_t a, int32_t b) { return norm(fm.points[b] - fm.points[a]); };
    auto needle = [&](int32_t i, int32_t j, int32_t k) {
      const Vec3 p[3] = {fm.points[i], fm.points[j], fm.points[k]}, n[3] = {fm.normals[i], fm.normals[j], fm.normals[k]};
      return isNeedle(p, n, floor);
    };
    // (Turned as shipped or in double; refused by the face's criteria; within the deviation.)
    auto turned = [&](int32_t i, int32_t j, int32_t k) {
      const Vec3 g = cross(fm.points[j] - fm.points[i], fm.points[k] - fm.points[i]);
      return turnedAsShipped(f, i, j, k, sing, near) || dot(g, fm.normals[i] + fm.normals[j] + fm.normals[k]) < 0;
    };
    auto refusedBy = [&](int32_t i, int32_t j, int32_t k) {
      const Vec2 uv[3] = {si.uv[i], si.uv[j], si.uv[k]};
      return !criteria[f]->accept(uv);
    };
    auto holds = [&](int32_t i, int32_t j, int32_t k) {
      const Vec3 p[3] = {fm.points[i], fm.points[j], fm.points[k]};
      const Vec2 uv[3] = {si.uv[i], si.uv[j], si.uv[k]};
      return deviationWithin(f, p, uv);
    };
    const int done = tesskerne::collapseNeedles(si.uv, fm.triangles, nm, dead, si.fixed, movable, length, needle,
      turned, refusedBy, holds, kNeedleSweeps);
    if (!done) return;
    fm.needlesCollapsed += done;
    std::vector<int64_t> to(nm, -1);
    size_t n = 0;
    for (size_t t = 0; t < nm; t++)
      if (!dead[t]) {
        to[t] = static_cast<int64_t>(n);
        if (n != t)
          std::copy(fm.triangles.begin() + 3 * t, fm.triangles.begin() + 3 * t + 3, fm.triangles.begin() + 3 * n);
        n++;
      }
    fm.triangles.erase(fm.triangles.begin() + 3 * n, fm.triangles.begin() + 3 * nm);
    const bool haveRef = refused[f].size() == fm.rejected.size();
    std::vector<int32_t> rej;
    std::vector<Refused> ref;
    for (size_t k = 0; k < fm.rejected.size(); k++) {
      const size_t r = static_cast<size_t>(fm.rejected[k]);
      const int64_t nr = r < nm ? to[r] : static_cast<int64_t>(r - (nm - n));
      if (nr < 0) continue;
      rej.push_back(static_cast<int32_t>(nr));
      if (haveRef) ref.push_back(refused[f][k]);
    }
    fm.rejected = std::move(rej);
    if (haveRef) refused[f] = std::move(ref);
    mesherTriangles[f] = n;
  }

  /**
   * A face whose output, welded at its shipped positions (float32 minus the output's origin, else as computed), has
   * an edge with a corner within the face's tolerance of a pole or apex used twice the same way (flip.h's
   * foldedEdges) fails: its pole's fan folds over itself (PartOptions::failFoldedFans). The facing check exempts
   * triangles there; this keeps the mesh manifold.
   */
  void checkFoldedFans() {
    if (!o.failFoldedFans) return;
    const cadgeom::Tolerances tols(m);
    const double* O = o.outputOrigin;
    const bool shipped = std::isfinite(O[0]) && std::isfinite(O[1]) && std::isfinite(O[2]);
    for (size_t f = 0; f < faces.size(); f++) {
      FaceMesh& fm = faces[f];
      if (fm.status != Status::ok || !surfaces[f]) continue;
      std::vector<Singularity> sing;
      surfaces[f]->singularities(sing);
      const double near = tols.face(static_cast<int>(f));
      std::vector<Vec3> poles;
      for (const Singularity& g : sing)
        if (g.kind != Singularity::normalVanishes) poles.push_back(g.point);
      if (poles.empty()) continue;
      // (Each point's welded index: points equal as shipped are one.)
      std::map<std::array<float, 3>, int32_t> at;
      std::vector<int32_t> weld(fm.points.size());
      std::vector<char> byPole(fm.points.size(), 0);
      for (size_t i = 0; i < fm.points.size(); i++) {
        const Vec3 p = fm.points[i];
        const std::array<float, 3> k = shipped
          ? std::array<float, 3>{static_cast<float>(p.x - O[0]), static_cast<float>(p.y - O[1]),
            static_cast<float>(p.z - O[2])}
          : std::array<float, 3>{static_cast<float>(p.x), static_cast<float>(p.y), static_cast<float>(p.z)};
        weld[i] = at.emplace(k, static_cast<int32_t>(at.size())).first->second;
        for (const Vec3& q : poles) byPole[i] = byPole[i] || norm(p - q) <= near;
      }
      const int folded = foldedEdges(fm.triangles, weld, byPole);
      if (!folded) continue;
      char why[160];
      std::snprintf(why, sizeof why, "a pole's fan folds over itself: %d %s used twice the same way", folded,
        folded == 1 ? "edge" : "edges");
      fm.status = Status::noConvergence;
      fm.cause = failedFor(fm, why);
      fm.points.clear(), fm.normals.clear(), fm.triangles.clear(), fm.rejected.clear();
    }
  }

  void checkFacing() {
    if (!o.failTurnedOver) return;
    // (As shipped, where the output's origin is known: float32 positions minus it, float32 normals.)
    const double* O = o.outputOrigin;
    const bool shipped = std::isfinite(O[0]) && std::isfinite(O[1]) && std::isfinite(O[2]);
    auto asFloat = [](Vec3 p) {
      return Vec3{static_cast<double>(static_cast<float>(p.x)), static_cast<double>(static_cast<float>(p.y)),
        static_cast<double>(static_cast<float>(p.z))};
    };
    auto asShipped = [&](Vec3 p) { return asFloat(Vec3{p.x - O[0], p.y - O[1], p.z - O[2]}); };
    const cadgeom::Tolerances tols(m);
    for (size_t f = 0; f < faces.size(); f++) {
      FaceMesh& fm = faces[f];
      // (A face fanned under the tolerance isn't judged: PartOptions::fanUnderTolerance.)
      if (fm.status != Status::ok || !surfaces[f] || fm.fannedUnderTolerance) continue;
      std::vector<Singularity> sing;
      surfaces[f]->singularities(sing);
      const double near = tols.face(static_cast<int>(f));
      auto atSingular = [&](Vec3 p) {
        for (const Singularity& g : sing)
          if (g.kind != Singularity::normalVanishes && norm(p - g.point) <= near) return true;
        return false;
      };
      int against = 0;
      // (The turned triangles' area and the face's, for keepTurnedShare.)
      double turnedArea = 0, area = 0;
      for (size_t t = 0; t + 2 < fm.triangles.size() && t / 3 < mesherTriangles[f]; t += 3) {
        const int32_t* v = &fm.triangles[t];
        const double a = 0.5 * norm(cross(fm.points[v[1]] - fm.points[v[0]], fm.points[v[2]] - fm.points[v[0]]));
        area += a;
        if (atSingular(fm.points[v[0]]) || atSingular(fm.points[v[1]]) || atSingular(fm.points[v[2]])) continue;
        bool turned;
        if (shipped) {
          Vec3 q[3], n{0, 0, 0};
          for (int k = 0; k < 3; k++) q[k] = asShipped(fm.points[v[k]]), n = n + asFloat(fm.normals[v[k]]);
          turned = facetAgainst(cross(q[1] - q[0], q[2] - q[0]), n);
        } else {
          const Vec3 g = cross(fm.points[v[1]] - fm.points[v[0]], fm.points[v[2]] - fm.points[v[0]]);
          turned = facetAgainst(g, fm.normals[v[0]] + fm.normals[v[1]] + fm.normals[v[2]]);
        }
        against += turned;
        if (turned) turnedArea += a;
      }
      if (!against) continue;
      if (o.keepDefects) {
        fm.defectTurned = against;
        fm.defectPastLimits = fm.defectPastLimits || against > o.keepTurned || turnedArea > o.keepTurnedShare * area;
        continue;
      }
      char why[160];
      std::snprintf(why, sizeof why, "meshed with %d triangles turned against its surface (their facets against their "
        "corners' normals, refused and not mended)", against);
      fm.status = Status::noConvergence;
      fm.cause = failedFor(fm, why);
      fm.points.clear(), fm.normals.clear(), fm.triangles.clear(), fm.rejected.clear();
    }
  }

  /** Faces whose refinement stopped at the point cap fail (PartOptions::failCapped). */
  /**
   * A face kept with a defect (PartOptions::keepDefects) fails where its output, welded at its shipped positions,
   * has an edge used twice the same way or more than twice (windingFaults): a triangle wound backwards, a hole where
   * back faces are culled. Its (u, v) triangles are counterclockwise, so none is expected; this checks it.
   */
  void checkKeptWinding() {
    if (!o.keepDefects) return;
    const double* O = o.outputOrigin;
    const bool shipped = std::isfinite(O[0]) && std::isfinite(O[1]) && std::isfinite(O[2]);
    for (FaceMesh& fm : faces) {
      if (fm.status != Status::ok || !(fm.defectTurned || fm.defectDeviation > 0 || fm.defectCapped)) continue;
      std::map<std::array<float, 3>, int32_t> at;
      std::vector<int32_t> weld(fm.points.size());
      for (size_t i = 0; i < fm.points.size(); i++) {
        const Vec3 p = fm.points[i];
        const std::array<float, 3> k = shipped
          ? std::array<float, 3>{static_cast<float>(p.x - O[0]), static_cast<float>(p.y - O[1]),
            static_cast<float>(p.z - O[2])}
          : std::array<float, 3>{static_cast<float>(p.x), static_cast<float>(p.y), static_cast<float>(p.z)};
        weld[i] = at.emplace(k, static_cast<int32_t>(at.size())).first->second;
      }
      const int faults = windingFaults(fm.triangles, weld);
      if (!faults) continue;
      char why[200];
      std::snprintf(why, sizeof why, "kept with a defect, but %d %s used twice the same way or more than twice (a "
        "triangle wound backwards)", faults, faults == 1 ? "edge" : "edges");
      fm.status = Status::noConvergence;
      fm.cause = why;
      fm.points.clear(), fm.normals.clear(), fm.triangles.clear(), fm.rejected.clear();
    }
  }

  /** A capped face's cause: its cap, and how many triangles it stopped at. */
  static std::string capCause(const FaceMesh& fm) {
    char why[300];
    if (fm.capBeforeMemory > 0)
      std::snprintf(why, sizeof why, "refinement stopped at its point cap, %zu triangles (its cap %.0f, lowered from "
        "%.0f to fit the part's memory budget: %.0f expected)", fm.triangles.size() / 3, fm.cap, fm.capBeforeMemory,
        fm.capExpected);
    else
      std::snprintf(why, sizeof why, "refinement stopped at its point cap, %zu triangles (its cap %.0f: %.0f "
        "expected)", fm.triangles.size() / 3, fm.cap, fm.capExpected);
    return why;
  }
  /** A failure's cause, led by the cap's where the face was kept past failCapped and so failed for another defect. */
  static std::string failedFor(const FaceMesh& fm, const char* why) {
    return fm.defectCapped ? capCause(fm) + ", and " + why : std::string(why);
  }

  /**
   * PartOptions::freezeCapped, after each meshing of face f: capped now and at its meshing before, refusing no fewer
   * triangles (FaceMesh::rejected) than then, it's frozen and its requests dropped, its edges' sample counts kept
   * (each of its meshings is a fresh full meshing at the cap: one that refines no less than the last won't end below
   * it).
   */
  std::vector<char> cappedBefore, frozen;
  std::vector<size_t> refusedBefore;
  std::vector<std::map<int, size_t>> frozenEdges;
  void capCheck(int f) {
    if (!o.freezeCapped) return;
    if (frozen.empty()) cappedBefore.assign(faces.size(), 0), frozen.assign(faces.size(), 0),
      refusedBefore.assign(faces.size(), 0), frozenEdges.assign(faces.size(), {});
    FaceMesh& fm = faces[f];
    if (!fm.capped) {
      cappedBefore[f] = 0;
      return;
    }
    const size_t r = fm.rejected.size();
    if (cappedBefore[f] && r >= refusedBefore[f]) {
      frozen[f] = 1, fm.frozen = true;
      wanted[f].clear();
      if (static_cast<size_t>(f) < creaseSplits.size()) creaseSplits[f].clear();
      for (int e : edgesOf[f]) frozenEdges[f][e] = em->edge(e).t.size();
    }
    cappedBefore[f] = 1, refusedBefore[f] = r;
  }
  bool isFrozen(int f) const { return !frozen.empty() && frozen[f]; }
  /**
   * After the rounds: each frozen face whose edges a neighbour's split changed since meshed once more, so it meets
   * them (its requests then not taken: the rounds are over).
   */
  void meshFrozenAgain() {
    for (size_t f = 0; f < frozen.size(); f++) {
      if (!frozen[f]) continue;
      bool changed = false;
      for (auto [e, n] : frozenEdges[f]) changed = changed || em->edge(e).t.size() != n;
      if (!changed) continue;
      meshFace(static_cast<int>(f));
      faces[f].frozen = true;
    }
  }

  void failCapped() {
    if (!o.failCapped) return;
    for (FaceMesh& fm : faces) {
      if (fm.status != Status::ok || !fm.capped) continue;
      // (Kept, its mesh judged as any other's by the deviation and facing checks after this one.)
      if (o.keepDefects) {
        fm.defectCapped = true;
        continue;
      }
      fm.status = Status::noConvergence;
      fm.cause = capCause(fm);
      fm.points.clear(), fm.normals.clear(), fm.triangles.clear(), fm.rejected.clear();
    }
  }

  /**
   * Face f's mesh against its patch (PartOptions::retryStretch): the triangles' 3D area (on the surface's points at
   * their corners) over their (u, v) area times |S_u x S_v| at each centroid (patchRatio), and whether it is a sliver,
   * that patch under its boundary's largest offset from the surface times its perimeter (it then says nothing).
   */
  void measurePatch(int f, const Mesh2& mesh, const std::vector<BoundaryPoint>& bp) {
    double a3 = 0, ap = 0;
    for (size_t t = 0; t + 2 < mesh.triangles.size(); t += 3) {
      const Vec2 A = mesh.points[mesh.triangles[t]], B = mesh.points[mesh.triangles[t + 1]],
        C = mesh.points[mesh.triangles[t + 2]];
      SurfacePoint q[3], g;
      if (surfaces[f]->eval(A.x, A.y, 0, q[0]) != Status::ok || surfaces[f]->eval(B.x, B.y, 0, q[1]) != Status::ok ||
        surfaces[f]->eval(C.x, C.y, 0, q[2]) != Status::ok ||
        surfaces[f]->eval((A.x + B.x + C.x) / 3, (A.y + B.y + C.y) / 3, 1, g) != Status::ok)
        continue;
      a3 += 0.5 * norm(cross(q[1].p - q[0].p, q[2].p - q[0].p));
      ap += 0.5 * std::fabs((B.x - A.x) * (C.y - A.y) - (C.x - A.x) * (B.y - A.y)) * norm(cross(g.du, g.dv));
    }
    double off = 0, perim = 0;
    const size_t nb = std::min(bp.size(), mesh.points.size());
    for (size_t i = 0; i < nb; i++) {
      SurfacePoint q;
      if (surfaces[f]->eval(mesh.points[i].x, mesh.points[i].y, 0, q) == Status::ok)
        off = std::max(off, norm(bp[i].point - q.p));
    }
    std::set<std::pair<int32_t, int32_t>> uses;
    for (size_t t = 0; t + 2 < mesh.triangles.size(); t += 3)
      for (int k = 0; k < 3; k++) uses.insert({mesh.triangles[t + k], mesh.triangles[t + (k + 1) % 3]});
    for (auto [a, b] : uses)
      if (!uses.count({b, a}) && static_cast<size_t>(a) < nb && static_cast<size_t>(b) < nb)
        perim += norm(bp[b].point - bp[a].point);
    patchRatio[f] = ap > 0 ? a3 / ap : 0;
    sliver[f] = ap < off * perim;
  }

  /**
   * Face f's developed plane (PartOptions::develop) for domain d: a cone's exact development (developCone), its apex
   * in the face or not; else the upper Cholesky factor of the mean first fundamental form over a 9 x 9 grid of the
   * domain's box, scaled so v keeps its unit; none where that form is degenerate or the identity, or the face has a
   * pole's ring (the form vanishing towards it, one map for the face far off near it), or where the face's metric is
   * no nearer isotropic in that plane than in (u, v) (nearerIsotropic).
   */
  Development developedMap(int f, const Domain2& d) const {
    const Development dev = developedCandidate(f, d);
    return dev.active() && nearerIsotropic(f, d, dev) ? dev : Development{};
  }

  /**
   * Whether face f's criteria's metric over domain d is nearer isotropic through `dev` than in (u, v): its largest
   * log stretch (half the log of its eigenvalues' ratio) over a 9 x 9 grid of the domain's box the lower. The first
   * triangulation is Delaunay in its frame, and refinement builds the metric's anisotropy from it by thinness: a cone
   * towards its apex, sized across by the angle (0.51 |R| at medium), is uniform in (u, v), stretch 14, but 21 to 319
   * in its plane (nist_ctc_02 #20640: 37 triangles in (u, v), 736 and slivers developed); a band of a wide cone,
   * |R| 95, the reverse (firetherm #168383's #223558: 2,450 in (u, v) with u in radians, 28 developed). The largest,
   * not the mean: a grid even over the box weights an apex cone's rim, where its plane is near isotropic, as much as
   * its ring, where the slivers come (#20640's means 2.69 and 2.68, its largest 2.79 and 5.77).
   */
  bool nearerIsotropic(int f, const Domain2& d, const Development& dev) const {
    if (!criteria[f]) return true;
    double ulo = INFINITY, uhi = -INFINITY, vlo = INFINITY, vhi = -INFINITY;
    for (Vec2 q : d.points)
      ulo = std::min(ulo, q.x), uhi = std::max(uhi, q.x), vlo = std::min(vlo, q.y), vhi = std::max(vhi, q.y);
    auto stretch = [](const Metric2& M) {
      const double h = 0.5 * (M.a + M.c), r = std::sqrt(std::max(0.0, h * h - (M.a * M.c - M.b * M.b)));
      return h - r > 0 ? 0.5 * std::log((h + r) / (h - r)) : NAN;
    };
    double inUv = 0, inPlane = 0;
    for (int i = 0; i <= 8; i++)
      for (int j = 0; j <= 8; j++) {
        const Vec2 uv{ulo + (uhi - ulo) * i / 8, vlo + (vhi - vlo) * j / 8};
        const Metric2 M = criteria[f]->metric(uv);
        const double a = stretch(M), b = stretch(dev.metric(uv, M));
        if (!std::isfinite(a) || !std::isfinite(b)) continue;
        inUv = std::max(inUv, a), inPlane = std::max(inPlane, b);
      }
    return inPlane < inUv || (inUv == 0 && inPlane == 0);
  }

  /** Face f's developed plane as developedMap describes it, before the isotropy test (nearerIsotropic). */
  Development developedCandidate(int f, const Domain2& d) const {
    if (!surfaces[f]) return {};
    if (m.surfaceKind(m.faceSurface(f)) == CBR_SURFACE_CONE) {
      ConeMap cone;
      if (developCone(f, d, cone)) return Development(cone);
    }
    if (!rings[f].empty()) return {};
    double ulo = INFINITY, uhi = -INFINITY, vlo = INFINITY, vhi = -INFINITY;
    for (Vec2 q : d.points)
      ulo = std::min(ulo, q.x), uhi = std::max(uhi, q.x), vlo = std::min(vlo, q.y), vhi = std::max(vhi, q.y);
    double E = 0, F = 0, G = 0;
    int k = 0;
    for (int i = 0; i <= 8; i++)
      for (int j = 0; j <= 8; j++) {
        SurfacePoint q;
        if (surfaces[f]->eval(ulo + (uhi - ulo) * i / 8, vlo + (vhi - vlo) * j / 8, 1, q) != Status::ok) continue;
        const double e = dot(q.du, q.du), ff = dot(q.du, q.dv), g = dot(q.dv, q.dv);
        if (!std::isfinite(e + ff + g)) continue;
        E += e, F += ff, G += g, k++;
      }
    if (!(k > 0 && E > 0 && G * E - F * F > 1e-12 * (E + G) * (E + G))) return {};
    const double a = std::sqrt(E), cc = std::sqrt(G - F * F / E);
    const AffineMap map{a / cc, F / a / cc, 1};
    return map.s == 1 && map.b == 0 ? Development{} : Development(map);
  }

  /**
   * Face f's cone developed (develop.h's coneFromSamples) over domain d: |S_u| = |R| at the box's middle u and its
   * lowest and highest v, |S_v| for the ruling's speed. False where the samples give no slope.
   */
  bool developCone(int f, const Domain2& d, ConeMap& out) const {
    double ulo = INFINITY, uhi = -INFINITY, vlo = INFINITY, vhi = -INFINITY;
    for (Vec2 q : d.points)
      ulo = std::min(ulo, q.x), uhi = std::max(uhi, q.x), vlo = std::min(vlo, q.y), vhi = std::max(vhi, q.y);
    if (!(vhi > vlo) || !(uhi >= ulo)) return false;
    const double um = 0.5 * (ulo + uhi);
    SurfacePoint a, b;
    if (surfaces[f]->eval(um, vlo, 1, a) != Status::ok || surfaces[f]->eval(um, vhi, 1, b) != Status::ok) return false;
    out = coneFromSamples(um, vlo, vhi, norm(a.du), norm(b.du), norm(a.dv));
    return out.slope != 0;
  }

  /** Whether face f is one to retry (PartOptions::retryStretch): ok but far over its patch, or its meshing failed. */
  bool toRetry(int f) const {
    if (!(o.retryStretch > 0) || !criteria[f] || !surfaces[f] || retried[f]) return false;
    const FaceMesh& fm = faces[f];
    if (fm.status == Status::ok) return patchRatio[f] > 1 + o.retryRatio && !sliver[f];
    // (Not where its boundary is what failed: no metric mends that.)
    const std::string& c = fm.cause;
    return !(c.find("boundary") != std::string::npos || c.find("not sampled") != std::string::npos ||
      c.find("seam's side") != std::string::npos);
  }

  /**
   * Face f meshed again with its criteria made at the capped stretch, its first point cap kept; the retry kept where
   * it's the better mesh (ok, and where it was ok before, under its patch ratio then),
   * else the face meshed again on its own criteria (each meshing a function of its boundary, so as it was). Then, a
   * lantern still, on its LanternField too.
   */
  void retryFace(int f) {
    Deflections d = o.d;
    // (Never past its first meshing's cap: an isotropic face's retry isn't stretched to retryStretch.)
    d.stretchCap = firstStretch[f] > 0 ? std::min(o.retryStretch, firstStretch[f]) : o.retryStretch;
    d.narrowSize = o.retryNarrowSize;
    if (const int kind = m.surfaceKind(m.faceSurface(f)); kind >= CBR_SURFACE_PLANE && kind <= CBR_SURFACE_TORUS)
      d.widthSize = o.elementaryWidthSize;
    Status st;
    std::unique_ptr<SurfaceCriteria> c = makeCriteria(m, f, *surfaces[f], critBox[f], d, st);
    if (!c) return;
    retried[f] = 1, retriedKept[f] = 1;
    const bool okBefore = faces[f].status == Status::ok;
    const double ratioBefore = patchRatio[f];
    capKeep[f] = faces[f].cap;
    c->setOutputOrigin(o.outputOrigin);
    if (!creaseLines[f].empty()) c->setCreases(creaseLines[f]);
    std::unique_ptr<SurfaceCriteria> own = std::move(criteria[f]);
    criteria[f] = std::move(c);
    if (f < static_cast<int>(memos.size())) memos[f].reset();
    meshFace(f);
    const bool better = faces[f].status == Status::ok && (!okBefore || patchRatio[f] < ratioBefore);
    if (!better) {
      criteria[f] = std::move(own);
      capKeep[f] = 0;
      retriedKept[f] = 0;
      if (f < static_cast<int>(memos.size())) memos[f].reset();
      meshFace(f);
    }
    // Still a lantern (ok, far over its patch, no sliver): meshed on its LanternField (meshFace), kept where ok and
    // under its patch ratio before or asking splits (a band's triangles reach across it from one side's span to the
    // other's, so only the boundary's splits, in the rounds, mend it), else meshed as before; on it in the rounds
    // after.
    if (faces[f].status != Status::ok || !(patchRatio[f] > 1 + o.retryRatio) || sliver[f]) return;
    const double lanternBefore = patchRatio[f];
    lantern[f] = 1;
    meshFace(f);
    if (lantern[f] && faces[f].status == Status::ok && (patchRatio[f] < lanternBefore || !wanted[f].empty())) return;
    lantern[f] = 0;
    meshFace(f);
  }

  /**
   * Face f meshed (meshOnce); on its LanternField, a meshing that ends at its point cap leaves the triangles it
   * refused, turned ones among them, so the face is off it from then and meshed again as before.
   */
  void meshFace(int f) {
    if (thrown[f]) return;
    // A meshing that throws (std::bad_alloc: WebAssembly's 4 GB, or the host's memory, before the face's cap) fails
    // the face alone, its state dropped: the part's other faces are meshed as they would be.
    try {
      meshOnce(f);
      // A loop's uses wholly at a pole are kept (FaceBoundary::keptPoleUses), as their edges' other faces have them;
      // where the face's domain then isn't one (projected, such a use can run the pole line there and back, crossing
      // the loop), it is meshed again without them, from then on (EdgeMesh::dropPoleUses).
      if (faces[f].status == Status::invalidModel && em->dropPoleUses(f)) meshOnce(f);
      if (!lantern[f] || !faces[f].capped) return;
      lantern[f] = 0;
      meshOnce(f);
    } catch (const std::exception& e) {
      failThrown(f, e);
    }
  }

  /** Per face, whether its meshing threw (meshFace): failed, and not meshed again. */
  std::vector<char> thrown;

  void failThrown(int f, const std::exception& e) {
    const double cap = faces[f].cap, expected = faces[f].capExpected, before = faces[f].capBeforeMemory;
    faces[f] = {};
    memos[f].reset();
    dropCaches(f);
    refused[f].clear(), wanted[f].clear(), collapseInfo[f] = {}, last[f] = {};
    if (f < static_cast<int>(creaseSplits.size())) creaseSplits[f].clear();
    thrown[f] = 1;
    char why[300];
    if (dynamic_cast<const std::bad_alloc*>(&e)) {
#ifdef __EMSCRIPTEN__
      const double gib = static_cast<double>(__builtin_wasm_memory_size(0)) * 65536 / (1 << 30);
      std::snprintf(why, sizeof why, "out of memory meshing it (%.2f GiB of WebAssembly's 4 in use; its cap %.0f "
        "triangles, its metric expecting %.0f): defeature it, or mesh it at a lower stretch cap", gib, cap, expected);
#else
      std::snprintf(why, sizeof why, "out of memory meshing it (its cap %.0f triangles, its metric expecting %.0f): "
        "defeature it, or mesh it at a lower stretch cap", cap, expected);
#endif
    } else {
      std::snprintf(why, sizeof why, "its meshing stopped by an exception (%s; its cap %.0f triangles)", e.what(),
        cap);
    }
    faces[f].status = Status::noConvergence;
    faces[f].cause = why;
    faces[f].cap = cap, faces[f].capExpected = expected, faces[f].capBeforeMemory = before;
  }

  /** Per model edge, the faces whose loops use it (shippedBeside's neighbours). */
  std::vector<std::vector<int>> facesOfEdge;
  /**
   * Into `out`, as shipped (float32 minus PartOptions::outputOrigin where it's known, as the criteria's shippedAt):
   * the corners of each neighbour's current triangles with a corner exactly on one of face f's boundary points, the
   * neighbours (faces sharing a model edge with f) in order. A point of f's beside an edge can weld in the output only
   * with a neighbour's within a float32 step of it, and those stand beside the same edge: the ring of triangles on its
   * samples (a capped face's column of points refined towards the edge, conical-surface #77's beside cone #78).
   */
  void shippedBeside(int f, const std::vector<BoundaryPoint>& bp, std::vector<std::array<float, 3>>& out) const {
    out.clear();
    std::vector<int> near;
    for (int i = 0; i < m.faceLoopCount(f); i++) {
      const int l = m.faceFirstLoop(f) + i;
      if (m.loopKind(l) != CBR_LOOP_EDGE) continue;
      for (int k = 0; k < m.loopCount(l); k++)
        for (int g : facesOfEdge[m.coedgeEdge(m.loopFirst(l) + k)])
          if (g != f) near.push_back(g);
    }
    std::sort(near.begin(), near.end());
    near.erase(std::unique(near.begin(), near.end()), near.end());
    if (near.empty()) return;
    std::set<std::tuple<double, double, double>> on;
    for (const BoundaryPoint& p : bp) on.insert({p.point.x, p.point.y, p.point.z});
    const double* O = o.outputOrigin;
    const bool origin = std::isfinite(O[0]) && std::isfinite(O[1]) && std::isfinite(O[2]);
    for (int g : near) {
      const FaceMesh& G = faces[g];
      for (size_t t = 0; t + 2 < G.triangles.size(); t += 3) {
        bool beside = false;
        for (int k = 0; k < 3 && !beside; k++) {
          const Vec3& q = G.points[G.triangles[t + k]];
          beside = on.count({q.x, q.y, q.z}) > 0;
        }
        if (!beside) continue;
        for (int k = 0; k < 3; k++) {
          const Vec3& q = G.points[G.triangles[t + k]];
          out.push_back({static_cast<float>(q.x - (origin ? O[0] : 0)), static_cast<float>(q.y - (origin ? O[1] : 0)),
            static_cast<float>(q.z - (origin ? O[2] : 0))});
        }
      }
    }
  }

  void meshOnce(int f) {
    at.row = f;
    if (o.progress) o.progress(at);
    for (int g = 0; g < static_cast<int>(faces.size()); g++)
      if (g != f) dropCaches(g);
    FaceMesh& out = faces[f];
    out = {};
    out.splitsDropped = splitsDropped[f];
    refused[f].clear();
    collapseInfo[f] = {};
    wanted[f].clear();
    if (f < static_cast<int>(creaseSplits.size())) creaseSplits[f].clear();
    edgesOf[f].clear();
    if (!surfaces[f]) {
      out.cause = "its surface not made (a kind or form cad-geom lacks)";
      return;
    }
    if (!criteria[f]) {
      out.status = criteriaStatus[f];
      out.cause = criteriaWhy[f];
      return;
    }
    FaceBoundary fb = em->face(f);
    if (fb.status != Status::ok && fb.status != Status::singular) {
      out.status = fb.status;
      out.cause = fb.cause;
      return;
    }
    if (fb.status == Status::singular) {
      out.note = "a seam's side in (u, v) not settled by its neighbours";
      out.seamUnsettled = true;
    }
    out.againstSense = fb.againstSense;
    out.loosened = f < static_cast<int>(loosened.size()) && loosened[f];
    out.holesOnly = fb.holesOnly;
    out.foldsRepaired = fb.foldsRepaired;
    out.offSurface = fb.offSurface, out.offSurfaceWithin = fb.offSurfaceWithin;
    out.offSurfaceEdge = fb.offSurfaceEdge, out.offSurfaceVertex = fb.offSurfaceVertex;
    // A crease's end on the boundary: the loop's sample there put on the crease's line in this face's (u, v) (its 3D
    // point the edge's, shared; moved within the face's tolerance), so no triangle beside the end crosses the line.
    if (f < static_cast<int>(creases.size()))
      for (const CreasePiece& P : creases[f])
        for (int e = 0; e < 2; e++) {
          BoundaryPoint b;
          if (P.endEdge[e] < 0 || !boundaryPoint(fb, P.endEdge[e], P.endT[e], b)) continue;
          for (auto& L : fb.loops)
            for (BoundaryPoint& p : L)
              if (p.point.x == b.point.x && p.point.y == b.point.y && p.point.z == b.point.z)
                (P.isoU ? p.uv.x : p.uv.y) = P.at;
        }
    // (Not where the seam's side wasn't settled: such a boundary is a guess, and its face stays singular.)
    std::vector<Fan> fans;
    if (fb.status == Status::ok && !fb.loopAtPole) fans = makeFans(f, fb);
    // The domain: the loops' points, then the interior chains' (segments between consecutive ones). A point exactly
    // equal to one before, in (u, v) and in 3D, is that point again (mesh2d.h's Domain2): a vertex a loop passes
    // twice (a hole of circles touching at their vertices), or loops share.
    Domain2 d;
    std::vector<BoundaryPoint> bp;
    std::map<std::tuple<double, double, double, double, double>, int32_t> seen;
    auto index = [&](const BoundaryPoint& p) {
      auto [it, added] = seen.try_emplace({p.uv.x, p.uv.y, p.point.x, p.point.y, p.point.z},
        static_cast<int32_t>(bp.size()));
      if (added) bp.push_back(p);
      return it->second;
    };
    for (const auto& l : fb.loops) {
      std::vector<int32_t> loop;
      for (const BoundaryPoint& p : l) loop.push_back(index(p));
      d.loops.push_back(loop);
    }
    for (const auto& c : fb.interior) {
      std::vector<int32_t> chain;
      for (const BoundaryPoint& p : c) chain.push_back(index(p));
      for (size_t i = 0; i + 1 < chain.size(); i++) d.segments.insert(d.segments.end(), {chain[i], chain[i + 1]});
    }
    // Its creases' chains: interior constraints too, an end on the boundary the loop's own sample there. Each
    // segment's (piece, k), for the splits the mesher asks of it; each point's lines, for its normals by side.
    std::map<std::pair<int32_t, int32_t>, std::pair<int, int>> creaseSegment;
    std::map<int32_t, std::vector<std::pair<bool, double>>> onCrease;
    if (f < static_cast<int>(creases.size()))
      for (size_t k = 0; k < creases[f].size(); k++) {
        const CreasePiece& P = creases[f][k];
        std::vector<int32_t> chain;
        for (size_t i = 0; i < P.s.size(); i++) {
          const int end = i == 0 ? 0 : i + 1 == P.s.size() ? 1 : -1;
          BoundaryPoint b;
          if (!(end >= 0 && P.endEdge[end] >= 0 && boundaryPoint(fb, P.endEdge[end], P.endT[end], b))) {
            b.kind = BoundaryPoint::vertexPoint, b.uv = creaseUv(P, P.s[i]);
            SurfacePoint q;
            surfaces[f]->eval(b.uv.x, b.uv.y, 0, q);
            b.point = q.p;
          }
          chain.push_back(index(b));
          onCrease[chain.back()].push_back({P.isoU, P.at});
        }
        for (size_t i = 0; i + 1 < chain.size(); i++) {
          d.segments.insert(d.segments.end(), {chain[i], chain[i + 1]});
          creaseSegment[{std::min(chain[i], chain[i + 1]), std::max(chain[i], chain[i + 1])}] =
            {static_cast<int>(k), static_cast<int>(i)};
        }
      }
    // Its curl (PartOptions::meshCurls), its two edges split where they meet: its loop split at those two samples into
    // two, each running counterclockwise in (u, v), each meshed on its own (meshDomain); else meshed as one loop,
    // refused as before.
    const double partTol = cadgeom::Tolerances(m).part();
    const std::vector<std::vector<int32_t>> boundaryLoops = d.loops;  // (as the boundary has them: fans' chains)
    bool curled = false;
    size_t restSize = 0;
    if (o.meshCurls && curls[f].ea >= 0 && d.loops.size() == 1 && d.segments.empty()) {
      BoundaryPoint P, Q;
      if (boundaryPoint(fb, curls[f].ea, curls[f].ta, P) && boundaryPoint(fb, curls[f].eb, curls[f].tb, Q)) {
        const std::vector<int32_t> L = d.loops[0];
        const size_t n = L.size();
        auto where = [&](const BoundaryPoint& x) {
          for (size_t i = 0; i < n; i++)
            if (bp[L[i]].point.x == x.point.x && bp[L[i]].point.y == x.point.y && bp[L[i]].point.z == x.point.z)
              return i;
          return n;
        };
        const size_t p = where(P), q = where(Q);
        if (p < n && q < n && p != q) {
          std::vector<int32_t> curl, rest;
          for (size_t i = p;; i = (i + 1) % n) {
            curl.push_back(L[i]);
            if (i == q) break;
          }
          for (size_t i = q;; i = (i + 1) % n) {
            rest.push_back(L[i]);
            if (i == p) break;
          }
          auto area = [&](const std::vector<int32_t>& R) {
            double a = 0;
            for (size_t i = 0; i < R.size(); i++) a += cross(bp[R[i]].uv, bp[R[(i + 1) % R.size()]].uv);
            return a;
          };
          const Vec2 a = bp[L[p]].uv, b = bp[L[q]].uv;
          if (curl.size() >= 3 && rest.size() >= 3 && area(curl) > 0 && area(rest) > 0 &&
            (a.x != b.x || a.y != b.y))
            d.loops = {rest, curl}, curled = true, restSize = rest.size();
        }
      }
    }
    // Its edges: its loops' model edges, and its cuts' pseudo-edges.
    for (int i = 0; i < m.faceLoopCount(f); i++) {
      int l = m.faceFirstLoop(f) + i;
      if (m.loopKind(l) == CBR_LOOP_EDGE)
        for (int k = 0; k < m.loopCount(l); k++) edgesOf[f].insert(m.coedgeEdge(m.loopFirst(l) + k));
    }
    std::vector<const BoundaryPoint*> pts;
    for (const BoundaryPoint& p : bp) d.points.push_back(p.uv), pts.push_back(&p);
    addCuts(f, pts);
    shippedBeside(f, bp, d.shippedNear);
    // The segments the edges won't split (an edge's span whose chord is within the refinement floor, or an end
    // span too short to take a point past the edge's near-end drop, as EdgeMesh::split has them): frozen, so the
    // mesher inserts past them rather than asking.
    auto frozenSpan = [&](int32_t a, int32_t b) -> uint8_t {
      int edge, span;
      bool forward;
      if (a == b || !spanOf(f, bp[a], bp[b], edge, span, forward)) return 0;
      return norm(bp[b].point - bp[a].point) <= floor || em->endSpanFrozen(edge, span);
    };
    for (const auto& l : d.loops)
      for (size_t k = 0; k < l.size(); k++) d.frozen.push_back(frozenSpan(l[k], l[(k + 1) % l.size()]));
    for (size_t k = 0; k + 1 < d.segments.size(); k += 2)
      d.frozen.push_back(frozenSpan(d.segments[k], d.segments[k + 1]));
    // (A curl's two loops close across its two samples: that segment, no edge's, frozen in both.)
    if (curled) d.frozen[restSize - 1] = d.frozen[d.frozen.size() - 1] = 1;
    // Each fan's ring as domain points (its chain's positions in its loop, through the loop's indices).
    std::vector<std::vector<int32_t>> ring(fans.size());
    for (size_t k = 0; k < fans.size(); k++)
      for (int j : fans[k].chain) ring[k].push_back(boundaryLoops[fans[k].loop][j]);
    MeshOptions mo;
    // Its cap: max(floor, k x its expected triangles), at most the ceiling (PartOptions::capFloor; k
    // freeFormCapMultiple on a free-form face under freeFormStretchCap), in Steiner points
    // half as many; maxPointsPerFace, given, instead.
    out.capExpected = domainExpected(d, *criteria[f]);
    out.gradedStretch = graded[f];
    out.overBudget = overBudget[f];
    const int surfaceKind = m.faceSurface(f) >= 0 ? m.surfaceKind(m.faceSurface(f)) : 0;
    const double multiple = o.freeFormStretchCap > 0 && !(overBudget[f] > 0) && !(surfaceKind >= CBR_SURFACE_PLANE &&
      surfaceKind <= CBR_SURFACE_TORUS) ? o.freeFormCapMultiple : o.capMultiple;
    out.cap = std::min(o.capCeiling, std::max(o.capFloor, multiple * out.capExpected));
    if (capKeep[f] > 0) out.cap = std::min(out.cap, capKeep[f]);  // (a retry keeps the cap it had)
    if (o.expectedOnly) {
      out.cause = "expected count only (PartOptions::expectedOnly)";
      return;
    }
    // (PartOptions::memoryBudget: every face's triangles held, its own last mesh's too until this one replaces it.)
    out.capBeforeMemory = 0;
    if (o.memoryBudget > 0) {
      double held = 0;
      for (const FaceMesh& g : faces) held += static_cast<double>(g.triangles.size() / 3);
      const double verdicts = o.reuseVerdicts ? static_cast<double>(o.verdictBudget) : 0;
      const double room = std::floor((o.memoryBudget - verdicts - kKeptBytesPerTriangle * held) /
        kMeshingBytesPerTriangle);
      if (out.cap > room) out.capBeforeMemory = out.cap, out.cap = std::max(0.0, room);
    }
    mo.maxPoints = o.maxPointsPerFace >= 0 ? o.maxPointsPerFace : static_cast<int>(std::min(out.cap / 2, 1e9));
    mo.minAngle = o.minAngle;
    mo.bisectLong = o.d.maxEdge > 0;
    // (PartOptions::elementaryLensAngle: planes, cylinders, cones, spheres and tori, at minAngle up to
    // kLensMaxMinAngle.)
    const int kind = m.faceSurface(f) >= 0 ? m.surfaceKind(m.faceSurface(f)) : 0;
    if (o.elementaryLensAngle > 0 && o.minAngle <= kLensMaxMinAngle && kind >= CBR_SURFACE_PLANE
      && kind <= CBR_SURFACE_TORUS)
      mo.lensAngle = o.elementaryLensAngle;
    if (o.progress) mo.onWork = [this] { o.progress(at); };
    static_assert(sizeof(Mesh2Detail::inserted) / sizeof(int) == kInsertionKinds);
    Mesh2Detail detail;
    const SizeField* field = criteria[f].get();
    if (o.reuseVerdicts) {
      // Room for this face's: the other faces' memos dropped, least recently meshed first, while the part's total is
      // past half its budget.
      if (memos[f]) memos[f]->next();
      while (memoBytes > o.verdictBudget / 2) {
        int oldest = -1;
        for (int g = 0; g < static_cast<int>(memos.size()); g++)
          if (g != f && memos[g] && (oldest < 0 || meshedAt[g] < meshedAt[oldest])) oldest = g;
        if (oldest < 0) break;
        memos[oldest].reset();
      }
      if (!memos[f]) memos[f] = std::make_unique<VerdictMemo>(*criteria[f], memoBytes, memoPeak, o.verdictBudget);
      meshedAt[f] = meshings++;
      field = memos[f].get();
    }
    std::unique_ptr<LanternField> lanternField;
    if (lantern[f]) {
      lanternField = std::make_unique<LanternField>(*field, *surfaces[f], o.retryRatio);
      field = lanternField.get();
    }
    // (The boundary's own points for the criteria's facet tests: the output's, which the edges' curves give.)
    {
      std::vector<std::pair<Vec2, Vec3>> own;
      own.reserve(bp.size());
      for (const BoundaryPoint& q : bp)
        if (q.kind == BoundaryPoint::edgeSample || q.kind == BoundaryPoint::pseudoSample)
          own.push_back({q.uv, q.point});
      criteria[f]->setBoundaryPoints(own);
      // (And its loops, for its width: SurfaceCriteria::setBoundaryLoops, a retry's criteria's size.)
      std::vector<std::vector<SurfaceCriteria::LoopPoint>> loops(d.loops.size());
      for (size_t k = 0; k < d.loops.size(); k++)
        for (int32_t i : d.loops[k])
          loops[k].push_back({bp[i].uv, bp[i].point, bp[i].kind == BoundaryPoint::edgeSample});
      criteria[f]->setBoundaryLoops(loops);
    }
    const bool detailed = o.countInsertions || o.countAngles;
    mo.refusalKinds = o.countInsertions;
    // Meshed kKeepSteinerFrom times already (PartOptions::keepSteiner): its last mesh's points kept as seeds, but those
    // in a removed segment's diametral disc in (u, v), which holds the boundary's change there (the new point and the
    // two segments to it), and those near a new segment in the metric (within 1.5 x its diametral ellipse's radius:
    // a fixed point encroaching a fixed segment makes refinement beside it run away); none where a point of the last
    // boundary is gone. Meshed from scratch each round, a face's leftover refusals land somewhere new each time, so
    // its asks wander and a chain of rounds doesn't end; kept, they settle (Kuka #4099: 48 rounds to 30).
    const size_t nb = d.points.size();
    auto uvKey = [](Vec2 p) { return std::pair<double, double>{p.x, p.y}; };
    std::vector<std::pair<Vec2, Vec2>> segsUv;
    for (const auto& l : d.loops)
      for (size_t k = 0; k < l.size(); k++) segsUv.push_back({d.points[l[k]], d.points[l[(k + 1) % l.size()]]});
    for (size_t k = 0; k + 1 < d.segments.size(); k += 2)
      segsUv.push_back({d.points[d.segments[k]], d.points[d.segments[k + 1]]});
    if (o.keepSteiner && last[f].meshings >= kKeepSteinerFrom && !last[f].steiner.empty()) {
      std::set<std::pair<double, double>> now;
      for (Vec2 p : d.points) now.insert(uvKey(p));
      bool kept = true;
      for (Vec2 p : last[f].boundary) kept = kept && now.count(uvKey(p));
      if (kept) {
        std::set<std::tuple<double, double, double, double>> segNow, segThen;
        for (auto [a, b] : segsUv) segNow.insert({a.x, a.y, b.x, b.y}), segNow.insert({b.x, b.y, a.x, a.y});
        for (auto [a, b] : last[f].segments) segThen.insert({a.x, a.y, b.x, b.y}), segThen.insert({b.x, b.y, a.x, a.y});
        std::vector<std::pair<Vec2, double>> discs;
        for (auto [a, b] : last[f].segments)
          if (!segNow.count({a.x, a.y, b.x, b.y})) {
            const Vec2 mm{0.5 * (a.x + b.x), 0.5 * (a.y + b.y)};
            const double r2 = 0.25 * ((b.x - a.x) * (b.x - a.x) + (b.y - a.y) * (b.y - a.y));
            discs.push_back({mm, r2 * (1 + 1e-9)});
          }
        struct Ellipse {
          Vec2 m, e;
          Metric2 M;
        };
        std::vector<Ellipse> fresh;
        for (auto [a, b] : segsUv)
          if (!segThen.count({a.x, a.y, b.x, b.y})) {
            const Metric2 Ma = criteria[f]->metric(a), Mb = criteria[f]->metric(b);
            fresh.push_back({{0.5 * (a.x + b.x), 0.5 * (a.y + b.y)}, {0.5 * (b.x - a.x), 0.5 * (b.y - a.y)},
              {0.5 * (Ma.a + Mb.a), 0.5 * (Ma.b + Mb.b), 0.5 * (Ma.c + Mb.c)}});
          }
        auto mdot = [](const Metric2& M, Vec2 u) { return M.a * u.x * u.x + 2 * M.b * u.x * u.y + M.c * u.y * u.y; };
        for (Vec2 q : last[f].steiner) {
          bool in = now.count(uvKey(q)) > 0;
          for (size_t k = 0; k < discs.size() && !in; k++) {
            const Vec2 mm = discs[k].first;
            in = (q.x - mm.x) * (q.x - mm.x) + (q.y - mm.y) * (q.y - mm.y) <= discs[k].second;
          }
          for (size_t k = 0; k < fresh.size() && !in; k++) {
            const Ellipse& E = fresh[k];
            in = mdot(E.M, {q.x - E.m.x, q.y - E.m.y}) <= 2.25 * mdot(E.M, E.e);
          }
          if (!in) d.seeds.push_back(q), now.insert(uvKey(q));
        }
      }
    }
    // (PartOptions::develop: the domain mapped to its developed plane, the result mapped back, the domain's points
    // exactly as given, the splits it wants at their fraction.)
    const Development developed = o.develop && !d.points.empty() ? developedMap(f, d) : Development{};
    auto mesh2In = [&](const Domain2& dd) {
      if (!developed.active()) return detailed ? mesh2Detailed(dd, *field, mo, &detail) : mesh2(dd, *field, mo);
      Development dev = developed;
      DevelopedField devField(*field, dev);
      Domain2 dx = dd;
      for (Vec2& q : dx.points) q = dev.own(q);
      // (Two of the domain's points at one image: meshed in (u, v).)
      if (dev.collided()) return detailed ? mesh2Detailed(dd, *field, mo, &detail) : mesh2(dd, *field, mo);
      for (Vec2& q : dx.seeds) q = dev.fwd(q);
      Mesh2 r = detailed ? mesh2Detailed(dx, devField, mo, &detail) : mesh2(dx, devField, mo);
      for (size_t i = 0; i < r.points.size(); i++)
        r.points[i] = i < dd.points.size() ? dd.points[i] : dev.back(r.points[i]);
      for (SplitWanted& w : r.splitWanted) {
        const Vec2 A = dd.points[w.a], B = dd.points[w.b];
        w.point = {A.x + w.fraction * (B.x - A.x), A.y + w.fraction * (B.y - A.y)};
      }
      return r;
    };
    // (A curl's two loops, each meshed on its own, put together: the domain's points, then each's Steiner points; its
    // segments numbered as the domain's, the first loop's then the second's. Either refused, the whole is, with the
    // segments it names.)
    auto meshDomain = [&](const Domain2& dd) {
      if (!curled) return mesh2In(dd);
      Mesh2 all;
      all.status = Status::ok;
      all.points = dd.points;
      size_t base = 0;
      for (const std::vector<int32_t>& L : dd.loops) {
        const int32_t n = static_cast<int32_t>(L.size());
        Domain2 sub;
        sub.loops.push_back({});
        for (int32_t i = 0; i < n; i++) sub.points.push_back(dd.points[L[i]]), sub.loops[0].push_back(i);
        sub.frozen.assign(dd.frozen.begin() + base, dd.frozen.begin() + base + n);
        sub.shippedNear = dd.shippedNear;
        const Mesh2 r = mesh2In(sub);
        const int32_t first = static_cast<int32_t>(all.points.size());
        auto to = [&](int32_t i) { return i < n ? L[i] : first + i - n; };
        if (r.status != Status::ok && r.status != Status::noConvergence) {
          Mesh2 bad;
          bad.status = r.status;
          bad.points = dd.points;
          for (int32_t i : r.rejected) bad.rejected.push_back(to(i));
          return bad;
        }
        const int32_t tri0 = static_cast<int32_t>(all.triangles.size() / 3);
        all.points.insert(all.points.end(), r.points.begin() + n, r.points.end());
        for (int32_t i : r.triangles) all.triangles.push_back(to(i));
        for (int32_t t : r.rejected) all.rejected.push_back(tri0 + t);
        all.rejectedWeld.insert(all.rejectedWeld.end(), r.rejectedWeld.begin(), r.rejectedWeld.end());
        for (SplitWanted w : r.splitWanted) {
          w.segment += static_cast<int32_t>(base), w.a = to(w.a), w.b = to(w.b);
          all.splitWanted.push_back(w);
        }
        if (r.status == Status::noConvergence) all.status = Status::noConvergence;
        base += n;
      }
      return all;
    };
    // (PartOptions::fanUnderTolerance: a face of one loop, every point of its domain on it (no hole, vertex or
    // crease inside), no wider than the part's tolerance, fanned over its own samples in the loop's order, which the
    // output's sense keeps the loop's: at once where it's no wider than the deflection either, else where meshing
    // fails.)
    const double tol = cadgeom::Tolerances(m).part();
    // (A loop wholly at a pole, FaceBoundary::loopAtPole: every sample within the part's tolerance of one pole, so
    // the face is: fanned from its sample nearest that pole, the samples maybe farther apart than the tolerance.)
    size_t apex = 0;
    bool aroundPole = false;
    if (fb.loopAtPole && d.loops.size() == 1 && surfaces[f]) {
      std::vector<Singularity> sg;
      surfaces[f]->singularities(sg);
      for (const Singularity& g : sg) {
        if (g.kind == Singularity::normalVanishes || aroundPole) continue;
        bool all = true;
        for (const BoundaryPoint& q : bp) all = all && norm(q.point - g.point) <= tol;
        if (!all) continue;
        aroundPole = true;
        const std::vector<int32_t>& L = d.loops[0];
        for (size_t k = 1; k < L.size(); k++)
          if (norm(bp[L[k]].point - g.point) < norm(bp[L[apex]].point - g.point)) apex = k;
      }
    }
    const bool fannable = o.fanUnderTolerance && d.loops.size() == 1 && d.loops[0].size() >= 3 &&
      std::set<int32_t>(d.loops[0].begin(), d.loops[0].end()).size() == d.points.size() &&
      (fb.loopAtPole ? aroundPole : underTolerance(bp, tol));
    auto fan = [&](Mesh2& mesh) {
      mesh = Mesh2{};
      mesh.status = Status::ok;
      mesh.points = d.points;
      std::vector<int32_t> L = d.loops[0];
      std::rotate(L.begin(), L.begin() + static_cast<long>(apex), L.end());
      for (size_t k = 1; k + 1 < L.size(); k++) mesh.triangles.insert(mesh.triangles.end(), {L[0], L[k], L[k + 1]});
      out.fannedUnderTolerance = true;
    };
    Mesh2 mesh;
    // (A loop wholly at a pole, FaceBoundary::loopAtPole, is no domain in (u, v): fanned at once where the fan's rule
    // takes it, else failed.)
    if (fb.loopAtPole && !fannable) {
      out.status = Status::invalidModel;
      out.cause = o.fanUnderTolerance ? "its edge loop wholly at a pole, not within the part's tolerance of it"
        : "its edge loop wholly within the tolerance of a pole, not fanned (fanUnderTolerance off)";
      return;
    }
    if (fannable && (fb.loopAtPole || underTolerance(bp, std::fmin(tol, o.d.linear)))) fan(mesh);
    else mesh = meshDomain(d);
    // (Meshing from the seeds failed, or left a triangle its criteria refuse, which a kept point can stand in the way
    // of without the triangle asking a split: from the boundary alone, as the first time. Not where each refused one
    // was kept from mending only by a neighbour's vertex shipping where its point would, Mesh2::rejectedWeld: meshed
    // again, the face would ask other splits beside it, round after round.)
    const bool onlyWelds = mesh.rejectedWeld.size() == mesh.rejected.size() &&
      std::all_of(mesh.rejectedWeld.begin(), mesh.rejectedWeld.end(), [](uint8_t w) { return w != 0; });
    if (!d.seeds.empty() && ((mesh.status != Status::ok && mesh.status != Status::noConvergence) ||
      (!mesh.rejected.empty() && !onlyWelds))) {
      d.seeds.clear();
      mesh = meshDomain(d);
    }
    if (fannable && !out.fannedUnderTolerance && mesh.status != Status::ok && mesh.status != Status::noConvergence)
      fan(mesh);
    {
      const int meshings = last[f].meshings + 1;
      last[f] = {};
      last[f].meshings = meshings;
    }
    // (Kept only where the next meshing seeds from it, a part holding every face's.)
    if (o.keepSteiner && last[f].meshings >= kKeepSteinerFrom &&
      (mesh.status == Status::ok || mesh.status == Status::noConvergence)) {
      last[f].boundary.assign(d.points.begin(), d.points.begin() + nb);
      last[f].steiner.assign(mesh.points.begin() + nb, mesh.points.end());
      last[f].segments = std::move(segsUv);
    }
    if (o.countInsertions) std::copy(detail.inserted, detail.inserted + kInsertionKinds, out.inserted);
    if (mesh.status != Status::ok && mesh.status != Status::noConvergence) {
      // (A boundary whose seam side wasn't settled fails for that.)
      out.status = fb.status == Status::singular ? Status::singular : mesh.status;
      out.cause = fb.status == Status::singular ? fb.cause : meshWhy(mesh, bp);
      // Segments that cross, or one through a point: each segment the refusal names (every one, not the first:
      // mesh2 names them all; a span named twice split once, as split keeps one request a span) that is an edge's
      // span split at its middle (below the refinement floor if need be, SplitRequest::crossing), for the next round
      // to mesh again.
      // Two edges leaving a vertex nearly tangent (the coarser one's chord across the other's samples), or two loops
      // closer than their chords' sag (a ring thinner than the deflection): no criterion of either edge sees it, and
      // a few spans a round wouldn't mend many crossings within the rounds.
      // (A pair that is one point, or that has a pole line's or a vertex loop's point, is no edge's span and no
      // request; one between two edges' samples that is none is dropped, counted.) None once the pairs named have grown
      // past kCrossingGrowth x the last refusal's at kCrossingRuns refusals in a row: where splits don't mend them (a
      // tube open at its seam by more than its tolerance, its cut through its edge's samples however fine) each
      // round's splits make more, by about 1.6 to 1.9 x, round after round; the faces they mend grow so at most once
      // in a row (VW #2400's #293030: 10, 12, 14, then mended), slower ones twice.
      // A curl (PartOptions::meshCurls): one loop, the one crossing it names two model edges' spans, the curves'
      // nearest approach away from their ends: segments a b and c d in the loop's order crossing at X in (u, v), the
      // loop split at X into two that both run counterclockwise, each wider than the tolerance in 3D (twoLoops: a
      // crossing that isn't a curl, two edges' chords across each other that splits mend, leaves one turning the other
      // way, or a sliver). Both edges split exactly halfway from a and from c to X (their other faces get the samples
      // too) where those two samples are within the tolerance in 3D (the curves meet there: lines apart in 3D cross in
      // (u, v) alone), for the next round to mesh its two loops apart, the curl from the first sample to the second and
      // the rest. Short of X, so neither loop's segments reach it: a sample at X can land a hair off the other's line,
      // on the side that makes the two loops cross there still (bug24383 #10172's, 1e-6 from it, round after round).
      // Not where the curves meet in 3D: a face's p-curves stray within the tolerance, and can put that point's two
      // samples apart in (u, v) (#10152's, 0.056 apart). Asked again where the two loops are refused for those two
      // edges' spans crossing, up to kCurlSplits times.
      const bool again = curled && curls[f].splits < kCurlSplits;
      if (o.meshCurls && ((curls[f].ea < 0 && d.loops.size() == 1) || again) && d.segments.empty() &&
        mesh.rejected.size() == 4 && mesh.rejected[2] != mesh.rejected[3] &&
        std::all_of(mesh.rejected.begin(), mesh.rejected.end(),
          [&](int32_t i) { return i >= 0 && i < static_cast<int32_t>(bp.size()); })) {
        // (Each named segment in its loop's order: a before b when b follows a in a loop.)
        auto follows = [&](int32_t x, int32_t y) {
          for (const auto& L : d.loops)
            for (size_t k = 0; k < L.size(); k++)
              if (L[k] == x && L[(k + 1) % L.size()] == y) return true;
          return false;
        };
        int32_t a = mesh.rejected[0], b = mesh.rejected[1], c = mesh.rejected[2], e = mesh.rejected[3];
        if (!follows(a, b)) std::swap(a, b);
        if (!follows(c, e)) std::swap(c, e);
        // (The two curves' nearest approach not at either's end: two edges meeting at their vertex aren't a curl.)
        auto inside = [&](int edge, double t) {
          const std::vector<double>& ts = em->edge(edge).t;
          return std::fabs(t - ts.front()) > 1e-9 * std::fabs(ts.back() - ts.front()) &&
            std::fabs(t - ts.back()) > 1e-9 * std::fabs(ts.back() - ts.front());
        };
        // (X as a fraction of each segment from its start; the parameter at a fraction of its edge's span.)
        const Vec2 A = bp[a].uv, B = bp[b].uv, C = bp[c].uv, D = bp[e].uv;
        const double den = cross(B - A, D - C);
        const double wa = den != 0 ? cross(C - A, D - C) / den : -1, wc = den != 0 ? cross(C - A, B - A) / den : -1;
        auto param = [&](int edge, int span, bool forward, double w) {
          const std::vector<double>& ts = em->edge(edge).t;
          const double t0 = ts[span + (forward ? 0 : 1)], t1 = ts[span + (forward ? 1 : 0)];
          return t0 + w * (t1 - t0);
        };
        int ea, sa, eb, sb;
        bool fa, fz;
        double ta, tb;
        const bool spans = follows(a, b) && follows(c, e) && spanOf(f, bp[a], bp[b], ea, sa, fa) &&
          spanOf(f, bp[c], bp[e], eb, sb, fz) && ea != eb && !em->isPseudo(ea) && !em->isPseudo(eb);
        // (Split at X, the loop's two parts, from b to c and from d to a, each closed through X.)
        auto twoLoops = [&]() {
          if (d.loops.size() != 1) return true;
          const std::vector<int32_t>& L = d.loops[0];
          const size_t n = L.size();
          size_t pb = n, pe = n;
          for (size_t k = 0; k < n; k++) pb = L[k] == b ? k : pb, pe = L[k] == e ? k : pe;
          if (pb == n || pe == n) return false;
          const Vec2 X = A + wa * (B - A);
          for (const size_t from : {pb, pe}) {
            const int32_t to = from == pb ? c : a;
            double area = 0, w = 0;
            Vec2 prev = X;
            for (size_t k = from;; k = (k + 1) % n) {
              const Vec2 q = bp[L[k]].uv;
              area += cross(prev, q), prev = q;
              for (size_t j = from;; j = (j + 1) % n) {
                w = std::max(w, norm(bp[L[k]].point - bp[L[j]].point));
                if (L[j] == to) break;
              }
              if (L[k] == to) break;
            }
            area += cross(prev, X);
            if (!(area > 0) || !(w > partTol)) return false;
          }
          return true;
        };
        if (spans && wa > 0 && wa < 1 && wc > 0 && wc < 1 &&
          twoLoops() &&
          (!again || std::minmax(ea, eb) == std::minmax(curls[f].ea, curls[f].eb)) &&
          [&] {
            nearestPair(ea, sa, eb, sb, ta, tb);
            return inside(ea, ta) && inside(eb, tb);
          }()) {
          const double pa = param(ea, sa, fa, 0.5 * wa), pc = param(eb, sb, fz, 0.5 * wc);
          if (norm(em->point(ea, pa) - em->point(eb, pc)) <= partTol) {
            std::vector<SplitRequest> asks;
            const double ta2 = exactSplit(ea, pa, asks), tb2 = exactSplit(eb, pc, asks);
            curls[f].ea = ea, curls[f].eb = eb, curls[f].ta = ta2, curls[f].tb = tb2, curls[f].splits++;
            wanted[f].insert(wanted[f].end(), asks.begin(), asks.end());
            out.splitsWanted = static_cast<int>(wanted[f].size());
            return;
          }
        }
      }
      auto sampled = [&](int32_t i) {
        return i >= 0 && i < static_cast<int32_t>(bp.size()) && (bp[i].kind == BoundaryPoint::edgeSample ||
          bp[i].kind == BoundaryPoint::pseudoSample);
      };
      const size_t pairs = mesh.rejected.size() / 2;
      const bool grew = crossingsBefore[f] != SIZE_MAX && pairs > kCrossingGrowth * crossingsBefore[f];
      crossingRuns[f] = grew ? crossingRuns[f] + 1 : 0;
      crossingsBefore[f] = pairs;
      const bool progress = crossingRuns[f] < kCrossingRuns;
      if (mesh.rejected.size() >= 4 && progress)
        for (size_t k = 0; k + 1 < mesh.rejected.size(); k += 2) {
          const int32_t a = mesh.rejected[k], b = mesh.rejected[k + 1];
          int edge, span;
          bool forward;
          if (a >= 0 && b >= 0 && a < static_cast<int32_t>(bp.size()) && b < static_cast<int32_t>(bp.size()) &&
            spanOf(f, bp[a], bp[b], edge, span, forward))
            wanted[f].push_back({edge, span, 0.5, false, true});
          else if (a != b && sampled(a) && sampled(b))
            out.splitsDropped = ++splitsDropped[f];
        }
      out.splitsWanted = static_cast<int>(wanted[f].size());
      return;
    }
    out.status = Status::ok;
    out.curled = curled;
    if (mesh.status == Status::noConvergence) {
      out.note += std::string(out.note.empty() ? "" : "; ") + "refinement stopped at its point cap";
      out.capped = true;
    }
    if (o.retryStretch > 0) measurePatch(f, mesh, bp);
    out.retried = retriedKept[f], out.patchRatio = patchRatio[f];
    // The segments' pairs, as mesh2d.h numbers them: each loop's, then the interior ones.
    std::vector<std::pair<int32_t, int32_t>> segs;
    for (const auto& l : d.loops)
      for (size_t k = 0; k < l.size(); k++) segs.push_back({l[k], l[(k + 1) % l.size()]});
    for (size_t k = 0; k + 1 < d.segments.size(); k += 2) segs.push_back({d.segments[k], d.segments[k + 1]});
    // (A ring's segments, consecutive in a fan's ring, aren't an edge's: counted, as refinement is blocked there.)
    std::set<std::pair<int32_t, int32_t>> ringSegments;
    for (const auto& rg : ring)
      for (size_t j = 0; j + 1 < rg.size(); j++)
        ringSegments.insert({std::min(rg[j], rg[j + 1]), std::max(rg[j], rg[j + 1])});
    bool blocked = false;
    for (const SplitWanted& w : mesh.splitWanted) {
      if (w.segment < 0 || w.segment >= static_cast<int32_t>(segs.size())) continue;
      int edge, span;
      bool forward;
      auto [a, b] = segs[w.segment];
      if (spanOf(f, bp[a], bp[b], edge, span, forward))
        wanted[f].push_back({edge, span, forward ? w.fraction : 1 - w.fraction});
      else if (auto c = creaseSegment.find({std::min(a, b), std::max(a, b)}); c != creaseSegment.end())
        creaseSplits[f].insert(c->second);
      else if (ringSegments.count({std::min(a, b), std::max(a, b)}))
        blocked = true;
      else
        out.splitsDropped = ++splitsDropped[f];
    }
    if (blocked) ringBlocked[f]++;
    out.ringBlocked = ringBlocked[f], out.splitsDropped = splitsDropped[f];
    // (A pole line's segments, which the floored metric can find long, can't be split; a ring is fixed: its segments
    // are this code's own, and the edges' spans inside it are kept empty, cutRings.)
    out.splitsWanted = static_cast<int>(wanted[f].size() + creaseSplits[f].size());
    out.sampled = !criteria[f]->bounded();
    if (o.countExpected) {
      double metricArea = 0;
      for (size_t t = 0; t + 2 < mesh.triangles.size(); t += 3) {
        const Vec2 a = mesh.points[mesh.triangles[t]], b = mesh.points[mesh.triangles[t + 1]],
                   c = mesh.points[mesh.triangles[t + 2]];
        const double area = 0.5 * std::fabs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
        metricArea += area * criteria[f]->gridDensity({(a.x + b.x + c.x) / 3, (a.y + b.y + c.y) / 3});
      }
      out.expectedTriangles = metricArea / (std::sqrt(3.0) / 4);
    }
    // In 3D: the boundary's points exactly, the mesher's on the surface.
    const Surface& s = *surfaces[f];
    double sense = m.faceSameSense(f) ? 1 : -1;
    size_t n = mesh.points.size();
    out.points.resize(n);
    out.normals.assign(n, Vec3{0, 0, 0});
    std::vector<char> regular(n, 0);
    std::vector<Vec2> ats(n);
    for (size_t i = 0; i < n; i++) {
      if (i < bp.size()) {
        out.points[i] = bp[i].point;
      } else {
        SurfacePoint q;
        s.eval(mesh.points[i].x, mesh.points[i].y, 0, q);
        out.points[i] = q.p;
      }
      // (At a singular point, the limit where the surface gives one: surface.h's normal() with Status::singular. On
      // the box's side, from inside: the surface may go on past a C0 line there, findFaceCreases.)
      Vec2 at = mesh.points[i];
      if (f < static_cast<int>(faceBox.size())) {
        const auto [bu, bv] = faceBox[f];
        auto in = [](double& x, Range r) {
          if (x == r.lo) x = r.lo + 1e-9 * (1 + std::fabs(r.lo));
          else if (x == r.hi) x = r.hi - 1e-9 * (1 + std::fabs(r.hi));
        };
        in(at.x, bu), in(at.y, bv);
      }
      ats[i] = at;
      Vec3 nn;
      Status ns = s.normal(at.x, at.y, nn);
      if ((ns == Status::ok || ns == Status::singular) && std::isfinite(norm(nn)) && std::fabs(norm(nn) - 1) < 1e-9) {
        out.normals[i] = sense * nn;
        regular[i] = 1;
      }
    }
    // A vertex a facet is against (its normal reversed against its triangles'): where it lies in a fold narrower than
    // the tolerance, its normal the fold's sides' (criteria.h's foldNormal), as the criteria judged it, so shading
    // shows no dark speck there (FaceMesh::foldedNormals).
    if (criteria[f]) {
      std::vector<char> tried(n, 0);
      for (size_t t = 0; t + 2 < mesh.triangles.size(); t += 3) {
        const int32_t* c = &mesh.triangles[t];
        const Vec3 g = cross(out.points[c[1]] - out.points[c[0]], out.points[c[2]] - out.points[c[0]]);
        for (int k = 0; k < 3; k++) {
          const size_t i = static_cast<size_t>(c[k]);
          if (tried[i] || !regular[i] || !facetAgainst(sense * g, out.normals[i])) continue;
          tried[i] = 1;
          Vec3 nn;
          bool folded = false;
          if (criteria[f]->scaleNormal(ats[i], nn, folded) == Status::ok && folded) {
            out.normals[i] = sense * nn;
            out.foldedNormals++;
          }
        }
      }
    }
    auto samePoint = [](Vec3 a, Vec3 b) { return a.x == b.x && a.y == b.y && a.z == b.z; };
    // (Not where refinement stopped at its point cap and the face fails for that: a capped face's many refused
    // triangles cost as many tries.)
    if (o.flipTurned && o.failTurnedOver && !out.fannedUnderTolerance &&
      !(mesh.status == Status::noConvergence && o.failCapped))
      out.turnedFlips = flipTurnedFace(f, mesh, out.points, out.normals, segs, ringSegments, onCrease, sense > 0);
    // (PartOptions::flipShape; the thin triangles' list, by triangle index, then measured again where it flipped:
    // in the criteria's metric, their flags but the angle's lost.)
    if (o.flipShape && !out.fannedUnderTolerance && !(mesh.status == Status::noConvergence && o.failCapped)) {
      std::vector<int32_t> flipped;
      out.shapeFlips =
        flipShapeFace(f, mesh, out.points, out.normals, segs, ringSegments, onCrease, sense > 0, developed, flipped);
      if (o.countAngles && !flipped.empty()) rethin(f, mesh, flipped, detail);
    }
    // The thin triangles (PartOptions::countAngles), but those with two corners on a pole line (no triangle in 3D).
    if (o.countAngles)
      for (size_t k = 0; k < detail.thin.size(); k++) {
        const int32_t* v = &mesh.triangles[3 * static_cast<size_t>(detail.thin[k])];
        const Vec3 &a = out.points[v[0]], &b = out.points[v[1]], &c = out.points[v[2]];
        if (samePoint(a, b) || samePoint(b, c) || samePoint(a, c)) continue;
        const double deg = detail.thinAngle[k] * 180 / M_PI;
        const uint8_t fl = detail.thinFlags[k];
        if (fl & kThinInput) {
          out.thinInput++;
          continue;
        }
        out.thin++;
        out.thinByAngle[deg < 1 ? 0 : deg < 2 ? 1 : deg < 5 ? 2 : deg < 8 ? 3 : deg < 10 ? 4 : 5]++;
        out.thinArea += 0.5 * norm(cross(b - a, c - a));
        out.thinBoundary += (fl & kThinBoundary) != 0, out.thinFrozen += (fl & kThinFrozen) != 0;
        out.thinFloor += (fl & kThinFloor) != 0, out.thinBeside += (fl & kThinBeside) != 0;
      }
    std::set<int32_t> refusedHere(mesh.rejected.begin(), mesh.rejected.end());
    // A point on a crease: a copy per side of its lines a triangle lies on, each with its side's normal (the
    // surface's there one-sided), the first side met keeping the point itself.
    std::map<std::pair<int32_t, int>, int32_t> sideCopy;
    auto bySide = [&](int32_t v, const int32_t* tri) -> int32_t {
      auto it = onCrease.find(v);
      if (it == onCrease.end()) return v;
      const Vec2 g{(mesh.points[tri[0]].x + mesh.points[tri[1]].x + mesh.points[tri[2]].x) / 3,
        (mesh.points[tri[0]].y + mesh.points[tri[1]].y + mesh.points[tri[2]].y) / 3};
      Vec2 q = mesh.points[v];
      int key = 0;
      for (size_t l = 0; l < it->second.size() && l < 8; l++) {
        auto [isoU, at] = it->second[l];
        const double side = isoU ? g.x : g.y;
        if (side == at) continue;
        (isoU ? q.x : q.y) = at + (side > at ? 1 : -1) * 1e-9 * (1 + std::fabs(at));
        key |= (side > at ? 1 : 2) << (2 * l);
      }
      Vec3 nn;
      const Status ns = s.normal(q.x, q.y, nn);
      const bool reg = (ns == Status::ok || ns == Status::singular) && std::isfinite(norm(nn)) &&
        std::fabs(norm(nn) - 1) < 1e-9;
      auto [c, added] = sideCopy.try_emplace({v, key}, v);
      if (added) {
        bool first = true;
        for (const auto& [k, w] : sideCopy) first = first && !(k.first == v && k.second != key);
        if (!first) {
          c->second = static_cast<int32_t>(out.points.size());
          out.points.push_back(out.points[v]);
          out.normals.push_back(Vec3{0, 0, 0});
          regular.push_back(0);
        }
        if (reg) out.normals[c->second] = sense * nn, regular[c->second] = 1;
      }
      return c->second;
    };
    for (size_t t = 0; t + 2 < mesh.triangles.size(); t += 3) {
      int32_t a = mesh.triangles[t], b = mesh.triangles[t + 1], c = mesh.triangles[t + 2];
      if (samePoint(out.points[a], out.points[b]) || samePoint(out.points[b], out.points[c]) ||
        samePoint(out.points[a], out.points[c]))
        continue;  // two corners on a pole line: no triangle in 3D
      const Vec2 uvTri[3] = {mesh.points[a], mesh.points[b], mesh.points[c]};
      if (!onCrease.empty()) {
        const int32_t* tri = &mesh.triangles[t];
        a = bySide(a, tri), b = bySide(b, tri), c = bySide(c, tri);
      }
      if (refusedHere.count(static_cast<int32_t>(t / 3))) {
        out.rejected.push_back(static_cast<int32_t>(out.triangles.size() / 3));
        out.refusedBy[static_cast<int>(criteria[f]->refusal(uvTri))]++;
        refused[f].push_back({{uvTri[0], uvTri[1], uvTri[2]}, {a, b, c}});
      }
      // Counterclockwise in (u, v) is about S_u x S_v: turned where the face's normal is the opposite.
      if (sense > 0) out.triangles.insert(out.triangles.end(), {a, b, c});
      else out.triangles.insert(out.triangles.end(), {a, c, b});
    }
    mesherTriangles[f] = out.triangles.size() / 3;
    if (onCrease.empty()) {
      CollapseInfo& si = collapseInfo[f];
      si.uv.assign(mesh.points.begin(), mesh.points.end());
      si.sample.assign(n, {-1, -1});
      for (size_t i = 0; i < bp.size() && i < n; i++)
        si.sample[i] = bp[i].kind == BoundaryPoint::edgeSample
          ? std::pair<int32_t, int32_t>{bp[i].edgeIndex, bp[i].sample} : std::pair<int32_t, int32_t>{-2, -1};
      SortedPairs fixed;
      for (auto [a, b] : segs) fixed.push_back({std::min(a, b), std::max(a, b)});
      fixed.insert(fixed.end(), ringSegments.begin(), ringSegments.end());
      std::sort(fixed.begin(), fixed.end());
      // (Copied at its size: shrink_to_fit would swallow a bad_alloc.)
      si.fixed = SortedPairs(fixed.begin(), std::unique(fixed.begin(), fixed.end()));
      si.usable = true;
    }
    // The fans: each ring's chain to its pole, a point of its own (the run's edge sample there, else the surface's).
    for (size_t k = 0; k < fans.size(); k++) {
      const Fan& fan = fans[k];
      int32_t pole = static_cast<int32_t>(out.points.size());
      out.points.push_back(fan.pole);
      Vec3 nn{0, 0, 0};
      double q0 = freeOf(fan.first.uv, fan.isoU), q1 = freeOf(fan.last.uv, fan.isoU);
      Vec2 puv = uvOf(fan.at, 0.5 * (q0 + q1), fan.isoU);
      Status ns = s.normal(puv.x, puv.y, nn);
      bool reg = (ns == Status::ok || ns == Status::singular) && std::isfinite(norm(nn)) &&
        std::fabs(norm(nn) - 1) < 1e-9;
      out.normals.push_back(reg ? sense * nn : Vec3{0, 0, 0});
      regular.push_back(reg);
      // Each fan triangle's direction: counterclockwise about the face's normals at its other corners (in (u, v) an
      // end's triangle along its row has no area to tell by); but where the fan's triangles disagree, some against
      // the mesher's use of their ring segment and some along it (corners a degree or two apart about the pole, the
      // normals' tilt there choosing each, LMP1 #173466's torus), each against that use: a fan consistent along its
      // chain, as the mesh across its ring needs (PartOptions::failFoldedFans).
      std::vector<char> byNormals(ring[k].size(), 1), against(ring[k].size(), 0);
      int agree = 0, disagree = 0;
      for (size_t j = 0; j + 1 < ring[k].size(); j++) {
        const int32_t a = ring[k][j], b = ring[k][j + 1];
        const Vec3 g = cross(out.points[b] - out.points[a], out.points[pole] - out.points[a]);
        byNormals[j] = dot(g, out.normals[a] + out.normals[b]) >= 0;
        if (!onCrease.empty()) continue;
        for (size_t t = 0; t + 2 < out.triangles.size() && !against[j]; t += 3)
          for (int i = 0; i < 3; i++) {
            const int32_t x = out.triangles[t + i], y = out.triangles[t + (i + 1) % 3];
            if (x == a && y == b) against[j] = -1;  // (the fan's (b, a, pole))
            if (x == b && y == a) against[j] = 1;   // (the fan's (a, b, pole))
          }
        if (against[j]) (byNormals[j] == (against[j] > 0) ? agree : disagree)++;
      }
      const bool topological = o.consistentFans && agree > 0 && disagree > 0;
      for (size_t j = 0; j + 1 < ring[k].size(); j++) {
        int32_t a = ring[k][j], b = ring[k][j + 1];
        double qa = freeOf(mesh.points[a], fan.isoU), qb = freeOf(mesh.points[b], fan.isoU);
        const Vec2 apex = uvOf(fan.at, 0.5 * (qa + qb), fan.isoU);
        Vec2 tri[3] = {mesh.points[a], mesh.points[b], apex};
        orient(tri);
        if (!(fan.smooth ? criteria[f]->acceptFan(tri) : criteria[f]->acceptDeviation(tri))) {
          out.rejected.push_back(static_cast<int32_t>(out.triangles.size() / 3));
          out.refusedBy[static_cast<int>(criteria[f]->refusal(tri, fan.smooth, true))]++;
          refused[f].push_back({{mesh.points[a], mesh.points[b], apex}, {a, b, pole}});
        }
        const bool forward = (topological && against[j] ? against[j] > 0 : byNormals[j] != 0)
          != (o.turnFirstFanTriangleForTests && j == 0);
        if (forward) out.triangles.insert(out.triangles.end(), {a, b, pole});
        else out.triangles.insert(out.triangles.end(), {b, a, pole});
      }
    }
    n = out.points.size();
    // At a singular point (a pole, an apex) with no limit given: the mean of its triangles' other corners' normals,
    // else of the triangles' own normals, else any regular vertex's.
    for (size_t i = 0; i < n; i++) {
      if (regular[i]) continue;
      Vec3 sum{0, 0, 0}, geo{0, 0, 0};
      for (size_t t = 0; t + 2 < out.triangles.size(); t += 3) {
        const int32_t* v = &out.triangles[t];
        if (v[0] != int32_t(i) && v[1] != int32_t(i) && v[2] != int32_t(i)) continue;
        for (int k = 0; k < 3; k++)
          if (v[k] != int32_t(i) && regular[v[k]]) sum = sum + out.normals[v[k]];
        geo = geo + cross(out.points[v[1]] - out.points[v[0]], out.points[v[2]] - out.points[v[0]]);
      }
      Vec3 pick = norm(sum) > 0 ? sum : geo;
      if (!(norm(pick) > 0))
        for (size_t j = 0; j < n && !(norm(pick) > 0); j++)
          if (regular[j]) pick = out.normals[j];
      out.normals[i] = norm(pick) > 0 ? (1 / norm(pick)) * pick : Vec3{0, 0, 1};
    }
  }
};

PartMesher::PartMesher(const Model& model, const PartOptions& options) : impl_(new Impl(model, options)) {
  Impl& I = *impl_;
  const Model& m = model;
  int nf = m.faces();
  I.surfaces.resize(nf);
  I.criteria.resize(nf);
  I.creaseLines.assign(nf, {}), I.critBox.assign(nf, {}), I.retried.assign(nf, 0), I.retriedKept.assign(nf, 0);
  I.graded.assign(nf, 0), I.firstStretch.assign(nf, 0), I.overBudget.assign(nf, 0);
  I.loosened.assign(nf, 0);
  I.lantern.assign(nf, 0), I.sliver.assign(nf, 0), I.crossingsBefore.assign(nf, SIZE_MAX), I.crossingRuns.assign(nf, 0);
  I.curls.assign(nf, {});
  I.capKeep.assign(nf, 0), I.patchRatio.assign(nf, 0);
  I.memos.resize(nf);
  I.meshedAt.assign(nf, 0);
  I.criteriaStatus.assign(nf, Status::unsupported);
  I.criteriaWhy.assign(nf, "");
  I.faces.resize(nf);
  I.thrown.assign(nf, 0);
  I.edgesOf.resize(nf);
  I.facesOfEdge.assign(m.edges(), {});
  for (int g = 0; g < nf; g++)
    for (int i = 0; i < m.faceLoopCount(g); i++) {
      const int l = m.faceFirstLoop(g) + i;
      if (m.loopKind(l) != CBR_LOOP_EDGE) continue;
      for (int k = 0; k < m.loopCount(l); k++) {
        std::vector<int>& fs = I.facesOfEdge[m.coedgeEdge(m.loopFirst(l) + k)];
        if (fs.empty() || fs.back() != g) fs.push_back(g);
      }
    }
  I.wanted.resize(nf);
  I.rings.resize(nf);
  I.mesherTriangles.assign(nf, 0);
  I.collapseInfo.assign(nf, {});
  I.ringBlocked.assign(nf, 0), I.splitsDropped.assign(nf, 0);
  I.refused.resize(nf);
  I.last.resize(nf);
  I.creases.assign(nf, {}), I.creaseSplits.assign(nf, {});
  const cadgeom::Tolerances tols(m);
  I.floor = refinementFloor(tols.part(), I.o.d.linear);
  for (int f = 0; f < nf; f++) {
    Status st;
    // (A face with no loops too: its surface's natural extent, where it has one, edges.h.)
    I.report({PartProgress::surfaces, f, 0, f, nf});
    I.surfaces[f] = closedSurface(m, tols, f, st);
  }
  // The edges sampled once, at their own deflection and angle; the faces' (u, v) boxes from those samples, their
  // criteria, then the edges refined to the spacing the criteria ask (EdgeMesh::respace): each use traced once.
  std::vector<double> spacing(nf, INFINITY);
  {
    EdgeOptions eo = I.edgeOptions();
    eo.progress = I.edgeProgress(PartProgress::edges);
    I.em = std::make_unique<EdgeMesh>(m, eo);
    EdgeMesh& first = *I.em;
    for (int f = 0; f < nf; f++) {
      I.report({PartProgress::criteria, f, 0, f, nf});
      if (!I.surfaces[f]) continue;
      FaceBoundary fb = first.face(f);
      Box2 box{{INFINITY, -INFINITY}, {INFINITY, -INFINITY}};
      auto add = [&](Vec2 p) {
        box.x.lo = std::min(box.x.lo, p.x), box.x.hi = std::max(box.x.hi, p.x);
        box.y.lo = std::min(box.y.lo, p.y), box.y.hi = std::max(box.y.hi, p.y);
      };
      for (const auto& l : fb.loops)
        for (const BoundaryPoint& p : l) add(p.uv);
      for (const auto& c : fb.interior)
        for (const BoundaryPoint& p : c) add(p.uv);
      if (!(box.x.lo <= box.x.hi)) {
        I.criteriaStatus[f] = fb.status == Status::ok ? Status::invalidModel : fb.status;
        I.criteriaWhy[f] = !fb.cause.empty() ? fb.cause : "its boundary gives no points in (u, v)";
        continue;
      }
      // (PartOptions::elementaryStretchCap: the first criteria of planes, cylinders, cones, spheres and tori.)
      Deflections d = I.o.d;
      int kind = m.surfaceKind(m.faceSurface(f));
      const bool elementary = kind >= CBR_SURFACE_PLANE && kind <= CBR_SURFACE_TORUS;
      if (I.o.elementaryStretchCap > 0 && elementary) d.stretchCap = I.o.elementaryStretchCap;
      // (PartOptions::freeFormStretchCap: the other kinds'.)
      if (I.o.freeFormStretchCap > 0 && !elementary) d.stretchCap = I.o.freeFormStretchCap;
      if (elementary) d.widthSize = I.o.elementaryWidthSize;
      I.criteria[f] = makeCriteria(m, f, *I.surfaces[f], box, d, I.criteriaStatus[f]);
      // (The budgets' expected counts: over the first boundary, before the edges are spaced by the metric.)
      Domain2 dom;
      for (const auto& l : fb.loops) {
        dom.loops.emplace_back();
        for (const BoundaryPoint& p : l)
          dom.loops.back().push_back(int32_t(dom.points.size())), dom.points.push_back(p.uv);
      }
      // (PartOptions::freeFormStretchBudget: a free-form face expecting more at the cap keeps its own stretch.)
      if (I.o.freeFormStretchBudget > 0 && I.o.freeFormStretchCap > 0 && !elementary && I.criteria[f]) {
        const double expected = I.domainExpected(dom, *I.criteria[f]);
        if (expected > I.o.freeFormStretchBudget) {
          d.stretchCap = I.o.d.stretchCap;
          Status st;
          std::unique_ptr<SurfaceCriteria> c = makeCriteria(m, f, *I.surfaces[f], box, d, st);
          if (c) I.criteria[f] = std::move(c), I.criteriaStatus[f] = st, I.overBudget[f] = expected;
          else d.stretchCap = I.o.freeFormStretchCap;
        }
      }
      // (PartOptions::elementaryStretchBudget: the cap raised while the metric expects more over the first boundary.)
      if (I.o.elementaryStretchBudget > 0 && d.stretchCap > 0 && d.stretchCap < PartOptions::kMaxGradedStretch &&
        elementary && I.criteria[f]) {
        while (d.stretchCap < PartOptions::kMaxGradedStretch &&
          I.domainExpected(dom, *I.criteria[f]) > I.o.elementaryStretchBudget) {
          d.stretchCap = std::min(2 * d.stretchCap, PartOptions::kMaxGradedStretch);
          Status st;
          std::unique_ptr<SurfaceCriteria> c = makeCriteria(m, f, *I.surfaces[f], box, d, st);
          if (!c) break;
          I.criteria[f] = std::move(c), I.criteriaStatus[f] = st, I.graded[f] = d.stretchCap;
        }
      }
      I.critBox[f] = box;
      I.firstStretch[f] = d.stretchCap;
      if (I.criteria[f]) I.criteria[f]->setOutputOrigin(I.o.outputOrigin);
      if (!I.criteria[f]) I.criteriaWhy[f] = "no criteria for it (its (u, v) box not finite)";
      if (I.criteria[f]) spacing[f] = I.criteria[f]->edgeSpacing() * I.o.edgeSpacingScale;
    }
  }
  I.em->respace(spacing);
  // The poles' rings: each face's, one reach per pole across faces, cut into the edges through them once for all.
  {
    std::vector<const Surface*> sp(nf, nullptr);
    for (int f = 0; f < nf; f++) {
      sp[f] = I.surfaces[f].get();
      if (!I.surfaces[f] || !I.criteria[f]) continue;
      FaceBoundary fb = I.em->face(f);
      if (fb.status != Status::ok) continue;
      I.rings[f] = facePoles(m, f, *I.surfaces[f], fb, *I.em, *I.criteria[f], tols.face(f), I.o.d.linear,
        I.o.d.angular, I.poleMaxEdge());
    }
    shareRings(sp, I.rings, tols.part());
    std::vector<RingCut> cuts;
    std::set<std::tuple<int, double, double>> seen;
    for (int f = 0; f < nf; f++)
      for (const PoleRing& r : I.rings[f])
        for (const RingCut& c : ringCuts(*I.em, r))
          if (seen.insert({c.edge, c.approach, c.crossing}).second) cuts.push_back(c);
    if (!cuts.empty()) I.em->cutRings(cuts);
  }
  if (I.o.creases) I.findFaceCreases();
  I.at = {PartProgress::meshing, 0, 0, 0, nf};
  for (int f = 0; f < nf; f++, I.at.facesDone++) {
    I.meshFace(f);
    if (!I.o.expectedOnly) I.capCheck(f);
  }
  // (PartOptions::expectedOnly: no triangles to check, retry or split; each face's first meshing's count is all.)
  if (I.o.expectedOnly) return;
  // (PartOptions::retryStretch: faces far over their patches, or whose meshing failed, meshed again at the capped
  // stretch, now and once more after the rounds.)
  for (int f = 0; f < nf; f++)
    if (I.toRetry(f)) I.retryFace(f), I.capCheck(f);
  I.rounds = 0;
  auto runRounds = [&](int upTo) {
  for (; I.rounds < upTo; I.rounds++) {
    // Every face's wanted splits, each span once (the first face's fraction).
    std::vector<SplitRequest> requests;
    std::set<std::pair<int, int>> seen;
    for (int f = 0; f < nf; f++)
      for (const SplitRequest& r : I.wanted[f])
        if (seen.insert({r.edge, r.span}).second) requests.push_back(r);
    // And the creases' segments the faces asked split: a sample at the middle, the face meshed again.
    std::set<int> creased;
    for (int f = 0; f < nf && f < static_cast<int>(I.creaseSplits.size()); f++) {
      if (I.creaseSplits[f].empty()) continue;
      for (auto it = I.creaseSplits[f].rbegin(); it != I.creaseSplits[f].rend(); ++it) {
        std::vector<double>& cs = I.creases[f][it->first].s;
        const size_t k = static_cast<size_t>(it->second);
        if (k + 1 < cs.size()) cs.insert(cs.begin() + k + 1, 0.5 * (cs[k] + cs[k + 1]));
      }
      creased.insert(f);
    }
    if (requests.empty() && creased.empty()) break;
    I.report({PartProgress::splitting, -1, I.rounds + 1, 0, static_cast<int>(requests.size())});
    // Only the edges the split changed: it drops a request inside a pole's ring or on a span within the refinement
    // floor (EdgeMesh::split), and a face whose edges didn't change would mesh to the same bits again, asking the
    // same. None changed (and no crease split): the rounds end.
    std::map<int, size_t> before;
    for (const SplitRequest& r : requests) before.emplace(r.edge, I.em->edge(r.edge).t.size());
    const std::vector<std::pair<Vec3, double>> shrinks = I.ringShrinks(tols.part());
    if (!requests.empty()) I.em->split(requests);
    std::set<int> touched;
    for (auto [e, n] : before)
      if (I.em->edge(e).t.size() != n) touched.insert(e);
    const std::vector<Impl::RingShrink> shrunk = I.shrinkRings(shrinks, tols.part(), touched);
    if (touched.empty() && creased.empty()) break;
    std::vector<int> redo;
    for (int f = 0; f < nf; f++) {
      bool again = creased.count(f) > 0;
      for (const Impl::RingShrink& R : shrunk) again = again || R.faces.count(f);
      for (int e : touched) again = again || I.edgesOf[f].count(e);
      if (again && !I.isFrozen(f)) redo.push_back(f);
    }
    I.at = {PartProgress::meshing, 0, I.rounds + 1, 0, static_cast<int>(redo.size())};
    for (int f : redo) {
      I.meshFace(f);
      I.capCheck(f);
      I.at.facesDone++;
    }
    for (const Impl::RingShrink& R : shrunk) I.ringFacesRemeshed += static_cast<int>(R.faces.size());
    const std::set<int> undone = I.undoShrinks(shrunk);
    for (int f : undone)
      if (!I.isFrozen(f)) I.meshFace(f), I.capCheck(f);
    I.ringFacesRemeshed += static_cast<int>(undone.size());
  }
  };
  runRounds(I.o.maxSplitRounds);
  // A face still refused for its boundary crossing itself in (u, v), where uses of it were fitted near their feet with
  // their curve off the surface past the tight tolerance: those fitted again at their edges' tolerance
  // (EdgeMesh::loosen), their p-curves smoother, the face meshed again, the rounds once more (on a narrow face the near
  // fits can cross where the looser lay apart: trj7_b1-ec-214 #10's #18168).
  {
    bool any = false;
    for (int f = 0; f < nf; f++) {
      const FaceMesh& fm = I.faces[f];
      if (fm.status == Status::ok || I.isFrozen(f) || fm.cause.rfind("its boundary in (u, v)", 0) != 0) continue;
      if (I.em->loosen(f) == 0) continue;
      I.loosened[f] = 1;
      I.meshFace(f), I.capCheck(f), any = true;
    }
    if (any) runRounds(I.rounds + kRetryRounds);
  }
  {
    bool any = false;
    for (int f = 0; f < nf; f++)
      if (I.toRetry(f)) I.retryFace(f), I.capCheck(f), any = true;
    if (any) runRounds(I.rounds + kRetryRounds);
  }
  // (The faces balanceArea meshed again may want splits of their own: the rounds once more.)
  I.balanceArea();
  if (I.areaBalanced) runRounds(I.rounds + kRetryRounds);
  I.holdThin();
  if (I.thinKept) {
    // (The faces kept ask splits of their neighbours, whose boundaries change: balanced once more.)
    runRounds(I.rounds + kRetryRounds);
    const int balanced = I.areaBalanced;
    I.balanceArea();
    if (I.areaBalanced > balanced) runRounds(I.rounds + kRetryRounds);
  }
  I.meshFrozenAgain();
  I.memos.clear();
  for (int f = 0; f < nf; f++) I.dropCaches(f);
  if (I.o.collapseTurned) I.collapseTurned();
  // (Once, on the meshes as the rounds, areaBalance, thinTiltLimit and collapseTurned leave them: inside every
  // meshing, collapsing changes the refused triangles and so the rounds' splits, and the meshes after can hold needles
  // it can't mend; before collapseTurned, a needle's collapse can take away the move that mends a turned triangle.)
  if (I.o.collapseNeedles)
    for (int f = 0; f < nf; f++)
      if (I.faces[f].status == Status::ok && !I.isFrozen(f)) I.collapseNeedles(f);
  I.failCapped();
  I.checkDeviation();
  I.checkOffSurface();
  I.checkFacing();
  I.checkFoldedFans();
  I.checkKeptWinding();
}

PartMesher::~PartMesher() { delete impl_; }
const FaceMesh& PartMesher::face(int f) const { return impl_->faces[f]; }
const EdgeMesh& PartMesher::edges() const { return *impl_->em; }
int PartMesher::rounds() const { return impl_->rounds; }
int PartMesher::ringsShrunk() const { return impl_->ringsShrunk; }
int PartMesher::ringFacesRemeshed() const { return impl_->ringFacesRemeshed; }
int PartMesher::thinRemeshed() const { return impl_->thinRemeshed; }
int PartMesher::thinKept() const { return impl_->thinKept; }
size_t PartMesher::verdictPeak() const { return impl_->memoPeak; }

} // namespace tesskerne
