// One part meshed: its edges sampled once (edges.h), each face's boundary meshed in (u, v) (mesh2d.h) against its
// criteria (criteria.h), the edges the mesher wants split split and the faces they bound meshed again, until none
// wants more or the rounds run out; then each face in 3D, its boundary points exactly its edges' samples (so faces
// meet along their edges), its normals the surface's, its triangles counterclockwise about the face's normal.
#pragma once

#include <cmath>
#include <cstddef>
#include <functional>
#include <memory>
#include <string>
#include <vector>

#include "cad_geom/model.h"
#include "tess_kerne/criteria.h"
#include "tess_kerne/edges.h"

namespace tesskerne {

/**
 * Where PartMesher is: its phase; meshing, the face (its row), the round (0 the first pass, then each split round)
 * and how many of the round's faces are done of how many it meshes; in the other phases, how many of the phase's
 * items (faces, or edges and their uses) are done of how many, row the face (a use's) or -1 (an edge).
 */
struct PartProgress {
  /** In order; deviation the check after the rounds (PartOptions::checkDeviation), its round the last's. */
  enum Phase : uint8_t { surfaces, edges, criteria, meshing, splitting, deviation } phase = meshing;
  int row = 0, round = 0, facesDone = 0, facesTotal = 0;
};

/**
 * The largest PartOptions::minAngle at which elementary faces get PartOptions::elementaryLensAngle's lens: measured
 * (at minAngle 15, 20, 25 and 30 degrees on the 654 parts' sweep, the lens against the circle), the highest with no
 * face newly past the limits or failed; above it the lens leaves faces past them and thins spheres' least angle.
 */
constexpr double kLensMaxMinAngle = 20 * M_PI / 180;

struct PartOptions {
  /** The linear deflection, and the angle between faces' normals (d.angular; edges' is edgeAngle). */
  Deflections d;
  /**
   * The most an edge's tangent may turn across a span, in radians (EdgeOptions::angle); 0 for none; negative: the
   * faces' angle, d.angular. The profiles ask edges for half the faces' angle (cad-scene's profiles.ts).
   */
  double edgeAngle = -1;
  /** Rounds of splitting edges and meshing their faces again at most (they end once no face asks for a split). */
  int maxSplitRounds = 48;
  /**
   * The criteria's spacing for each face's edges multiplied by this (above 1: edges coarser than the faces want,
   * left to the split rounds; for tests and tuning).
   */
  double edgeSpacingScale = 1;
  /**
   * Each face's point cap: refinement stops at max(capFloor, capMultiple x the triangles its own size metric expects
   * over its domain in (u, v)) triangles, at most capCeiling (FaceMesh::cap; as a mesher's Steiner points, mesh2d.h's
   * maxPoints, half as many), so an undulating face that needs more isn't failed while a runaway past its own metric
   * still is (the user's numbers: 200,000, 64 and 10M; 2M on phones and tablets, the caller's ceiling). The expected
   * count the integral of the criteria's graded grid's sqrt(det M) over the face's domain (SurfaceCriteria::
   * gridDensity, by rows across its boundary's loops) over sqrt(3) / 4, as countExpected's over its mesh.
   * maxPointsPerFace, where not negative, the cap itself in Steiner points instead (0: none, the boundary's mesh).
   */
  int maxPointsPerFace = -1;
  double capFloor = 200000, capMultiple = 64, capCeiling = 10000000;
  /**
   * The part's memory budget in bytes (0, the default: none): before each face's meshing, what the part holds (its
   * faces' triangles, all of them, at part.cpp's kKeptBytesPerTriangle; the kept verdicts' verdictBudget where
   * reuseVerdicts) and what the meshing may take (its point cap at kMeshingBytesPerTriangle) are counted against it,
   * and where they pass it the face's cap is lowered to fit (FaceMesh::capBeforeMemory): refinement stops there, the
   * face capped as at any cap, its boundary meshed whatever the cap (at 0, its boundary's mesh alone; the account
   * doesn't stop a part of many faces past it). Counted from triangles, not the allocator, so the mesh is the same
   * bits on every host, and the same as without a budget where no face reaches a lowered cap. The C API's default is
   * WebAssembly's 4 GB less room for the rest (tess_kerne_api.cpp), which every caller of the module (browsers, Node,
   * stepconv) gets.
   */
  double memoryBudget = 0;
  /**
   * The smallest angle refinement aims for in each face's triangles, in radians, in the criteria's metric (mesh2d.h's
   * MeshOptions::minAngle; clamped to [0, kMaxMinAngle], 30 degrees): the triangles' shape, which neither the
   * deflection nor the angle between normals asks for. 10 degrees by default; 0 for none.
   */
  double minAngle = 10 * M_PI / 180;
  /**
   * Called as each face's meshing starts, and every so often during a long one (mesh2d.h's onWork), if set: for a
   * host to say how far a request got (a timeout). Not throttled here.
   */
  std::function<void(const PartProgress&)> progress;
  /** EdgeOptions::projectMissingPcurves: uses without p-curves projected (else by inversion). */
  bool projectMissingPcurves = true;
  /**
   * A face whose mesh, when the rounds end, is farther from its surface than the larger of the linear deflection and
   * the face's tolerance (cad-geom's Tolerances::face) fails (Status::noConvergence, its triangles dropped, the
   * measure and the limit in its cause; or kept, keepDefects): its refused triangles measured, each at the points of
   * its barycentric lattice of order 4 but its corners, inverted onto the face's surface (accepted ones are within
   * the deflection by the criteria), but those its criteria's bound puts within (deviationBound), and only until a
   * point past the limit. False: never checked.
   */
  bool checkDeviation = true;
  /**
   * A face whose mesher's triangles include one turned against its surface (its facet against the mean of its
   * corners' normals; a corner at a pole or apex aside, where the normal is a limit) fails with Status::noConvergence
   * and a cause saying so, as one past its deflection does: wrong output however rare.
   */
  bool failTurnedOver = true;
  /**
   * Fail a face whose pole's fan folds over itself (Status::noConvergence, "a pole's fan folds over itself: N edges
   * used twice the same way"): its output welded at shipped positions, an edge with a corner within the face's
   * tolerance of a pole or apex used twice the same way (as is any used more than twice). failTurnedOver exempts
   * triangles there.
   */
  bool failFoldedFans = true;
  /**
   * For tests only: each pole fan's first triangle made the other way round, so its ring segment is used the same way
   * as the mesher's triangle beside it, a fold (failFoldedFans' path, whatever the rules that keep fans from folding).
   */
  bool turnFirstFanTriangleForTests = false;
  /**
   * A face that would fail as past its deflection (checkDeviation), turned (failTurnedOver) or at its point cap
   * (failCapped) is kept, its mesh as meshed (manifold, on its edges' shared samples), its defect recorded
   * (FaceMesh::defectDeviation, defectTurned, defectCapped), where the defect is small: its refused triangles'
   * measured deviation at most keepDeviation x max(d, the face's tolerance), and at most keepTurned triangles turned,
   * their area no more than keepTurnedShare of the face's; a capped face where its mesh passes both. Past them it is
   * kept too, marked (FaceMesh::defectPastLimits), for a fallback backend to replace where its own mesh of the face is
   * better (cad-scene's fallback.ts): a hole is itself not manifold. A face whose edges lie off its surface by more
   * than max(d, tol) (FaceMesh::offSurface: given p-curves, projections, healing's growth past repair) is meshed
   * however far, that distance over max(d, tol) its deviation defect where it's more. Folded fans (not manifold once
   * welded), and every failure before meshing (its boundary), fail as without. False: each fails as without, a face
   * whose edges are past keepDeviation x max(d, tol) off its surface too.
   */
  bool keepDefects = true;
  double keepDeviation = 2.0;
  int keepTurned = 16;
  double keepTurnedShare = 0.01;
  /**
   * A face meshed again with its size metric's stretch (long size over short) capped at this (Deflections::
   * stretchCap), keeping its first point cap, where its mesh is far over its patch (the triangles' 3D area over their
   * (u, v) area times |S_u x S_v| at each centroid past 1 + retryRatio: a lantern, long triangles across a thin,
   * curved band) and it isn't a sliver narrower than its boundary's offset from the surface, or where its meshing
   * failed (not its boundary); after the first meshings and again after the split rounds, which then run on; kept
   * where the better mesh (ok, and under its patch ratio before), else meshed as before. A face far over its patch
   * still is meshed once more with every triangle over its own patch by as much refused too (thinner than the
   * refinement floor, the criteria pass it), so refinement splits their long edges (the boundary's in the rounds);
   * kept, and the face so in the rounds after, where ok and under its patch ratio before or asking splits, else
   * meshed as before (and so from any such meshing that ends at its point cap).
   * 0: never.
   */
  double retryStretch = 16, retryRatio = 0.1;
  /**
   * The retry's criteria on a face narrower than the deflection (SurfaceCriteria::setBoundaryLoops, but a plane): its
   * size in 3D, every way, at most this times its width (Deflections::narrowSize), so its triangles reach across it,
   * not along it. Only in the retry, of a face far over its patch: on every narrow face it would multiply a part's
   * triangles many times over (curved narrow faces are common; those with (u, v) far from their 3D shape need it).
   * 0: not held.
   */
  double retryNarrowSize = 2;
  /**
   * Elementary faces' (planes, cylinders, cones, spheres, tori) size metric's stretch capped at this from their first
   * meshing (Deflections::stretchCap in their first criteria; the retry's stays retryStretch): fewer long, thin
   * triangles, for consumers that need their shape (the manufacturing and analysis targets: cad-scene's README).
   * Free-form faces aren't capped, as their stretch is what lets many mesh within the point cap. 0: never.
   */
  double elementaryStretchCap = 0;
  /**
   * Elementary faces' size metric held in 3D, every way, to this times the face's width (Deflections::widthSize in
   * their criteria, the retry's too), so a narrow face's long boundary segments are past the size and split: its
   * triangles across it, not along it. With an isotropic metric (elementaryStretchCap 1) a plane's size is maxEdge
   * whatever its width. 0: not held.
   */
  double elementaryWidthSize = 0;
  /**
   * Where elementaryStretchCap is under kMaxGradedStretch: an elementary face whose size metric expects more than this
   * many triangles over its first boundary (FaceMesh::capExpected's count) has its cap doubled, to at most
   * kMaxGradedStretch, while it expects more (FaceMesh::gradedStretch, an info), so a face far larger than its
   * deflection (a 64 m torus at 0.1 mm) costs less. 0: not graded.
   */
  double elementaryStretchBudget = 200000;
  /**
   * The largest stretch cap elementaryStretchBudget grades a face's to. minAngle holds in the metric, so at a stretch s
   * a face's least angle in 3D is about atan(tan(minAngle) / s): at 1.5, 6.7 degrees for minAngle 10, the analysis
   * target's (f) error level; any more and the graded faces fail it.
   */
  static constexpr double kMaxGradedStretch = 1.5;
  /**
   * Free-form faces' (all but elementaryStretchCap's kinds) size metric's stretch capped at this from their first
   * meshing, their retry's too (at most retryStretch). Their point cap's multiple is then freeFormCapMultiple, not
   * capMultiple: where a curvature band narrower than the criteria's grid hides from the expected count (a near-cusp
   * along a long extrusion), the face ends at its cap and fails rather than taking the part past its time limit.
   * 0: never.
   */
  double freeFormStretchCap = 0;
  double freeFormCapMultiple = 8;
  /**
   * Where freeFormStretchCap is set: a free-form face whose capped size metric expects more triangles than this over
   * its first boundary keeps its own stretch (FaceMesh::overBudget, a warning: a screw thread isotropic asks millions
   * of points along its helix, and its edges' samples alone take minutes). 0: none.
   */
  double freeFormStretchBudget = 200000;
  /**
   * Elementary faces' MeshOptions::lensAngle, in radians: a point encroaches a fixed segment only where it sees it at
   * this angle or more in the metric, so a triangle under minAngle beside a segment within the size (a capped stretch's
   * needles along a cylinder's circles) is mended by a point nearer it. Free-form faces keep the diametral circle:
   * there the lens leaves faces past the limits or failed. Only where minAngle is at most kLensMaxMinAngle; above
   * it, the circle. 0, the default: the circle everywhere (at 105 degrees a frozen strip end's fan is left refused,
   * its candidates crowding the end: narrowStripSmall). 105 degrees is the angle measured.
   */
  double elementaryLensAngle = 0;
  /**
   * Each face's first meshing stops at its point cap's expected count (FaceMesh::capExpected: the criteria's integral
   * over its domain and its boundary's samples past the metric, as the cap takes it), with no triangles, cause
   * "expected count only", and nothing after it runs (no cap checks, retries, split rounds or checks of the meshes):
   * the count any backend's mesh of the face is judged by (triage's h). A face that fails before it keeps its status
   * and cause, its capExpected 0 (no count).
   */
  bool expectedOnly = false;
  /**
   * A face of one loop, every point of its domain on it, smaller than the part's tolerance every way (no two of its
   * boundary's points farther apart): fanned from its loop's first point over its own samples, no point of its own,
   * so every span of its edges stays its boundary and the part watertight; at once where it's smaller than the
   * linear deflection too, else where its meshing fails (bug24383 #11's B-spline faces, 0.05 mm across under an
   * uncertainty of 0.0508, their boundaries crossing themselves in (u, v)). Not at once where only the tolerance
   * holds: a part whose tolerance is far past the deflection (trj7_b1-ec #10's, 1) has faces under it that mesh
   * within the deflection, which a fan of their corners would leave. FaceMesh::fannedUnderTolerance, a warning; its
   * triangles aren't judged (below the tolerance the model doesn't say where the surface is). A face whose one loop
   * lies wholly within the part's tolerance of a pole (FaceBoundary::loopAtPole: no domain in (u, v)) is fanned so
   * too, at once, from its sample nearest the pole, its samples maybe farther apart than the tolerance. False: meshed
   * as any face, a loop wholly at a pole failed.
   */
  bool fanUnderTolerance = true;
  /**
   * A face of one loop that crosses itself in 3D, two of its edges' curves meeting within the part's tolerance, its
   * loop split there into two that each run counterclockwise in (u, v), one inside the other, wider than the
   * tolerance: a curl, the region inside the inner loop covered twice as the model gives it (bug24383 #10152 and
   * #10172, a 0.6 mm curl on a sphere). Both edges split exactly at their meeting (their neighbours get the samples),
   * and each loop meshed on its own, the segment between the two samples frozen: every span a triangle's side once,
   * so the part stays watertight and oriented, the face overlapping itself over the curl. FaceMesh::curled, a
   * warning. False: such a face fails, its boundary crossing itself in (u, v).
   */
  bool meshCurls = true;
  /**
   * A face at its point cap at two meshings in a row, the second refusing no fewer triangles than the first, is
   * frozen (FaceMesh::frozen): not meshed again in the split rounds, its split requests dropped, as failCapped or
   * keepDefects then has it. Meshed once more after the rounds where its neighbours' splits changed its edges since,
   * no requests taken, so it meets them.
   */
  bool freezeCapped = true;
  /**
   * Two rules against such folds, each on by default (off for tests and measuring): `consistentFans`, a fan whose
   * triangles' directions by their normals disagree has every one against the mesher's use of its ring segment;
   * `apexCorners`, at an apex a far end's corner under 1e-3 rad about it from that end is left out (a needle else).
   */
  bool consistentFans = true, apexCorners = true;
  /** The model's analysis buffer, if given (EdgeOptions::analysis: healed p-curves, tolerances past repair). */
  const uint8_t* analysis = nullptr;
  size_t analysisSize = 0;
  /**
   * A face whose refinement reached its point cap (maxPointsPerFace) when the rounds end fails with
   * Status::noConvergence and a cause saying so, its triangles dropped: a capped mesh isn't the one asked for. False
   * keeps it, noted (FaceMesh::capped), for tests.
   */
  bool failCapped = true;
  /**
   * Creases inside a face (cad_geom/creases.h: iso-lines where its normal jumps past the angle) met as the mesher's
   * constraints, their normals by side.
   */
  bool creases = true;
  /**
   * Count each face's mesher insertions by what queued them (FaceMesh::inserted). Off by default: it evaluates the
   * criteria again on every refused triangle the mesher queues (up to 2 x the time); the mesh is the same either way.
   */
  bool countInsertions = false;
  /**
   * Count each face's final triangles whose smallest angle in the metric is under minAngle (FaceMesh::thin): their
   * number, by that angle, their area, and what holds them there. Off by default; the mesh is the same either way.
   */
  bool countAngles = false;
  /**
   * Each meshed face's expected triangles from its own size metric (FaceMesh::expectedTriangles): the integral over its
   * mesh's triangles in (u, v) of the criteria's graded grid's sqrt(det M) (SurfaceCriteria::gridDensity, at each
   * triangle's centroid), over sqrt(3) / 4, an equilateral triangle of unit size in the metric. Off by default; the
   * mesh is the same either way.
   */
  bool countExpected = false;
  /**
   * Where the output's positions go as float32 minus this point (the C API's origin): the turned-over check
   * (failTurnedOver) judges each facet as shipped, its corners and normals so rounded; a needle's facet can turn in the
   * rounding alone. Not finite (the default): judged in double.
   */
  double outputOrigin[3] = {NAN, NAN, NAN};
  /**
   * Keep each face's criteria verdicts (accept, belowFloor, the metric) from its last two meshings and answer the
   * same question again from them: a face meshed again after a split round asks mostly about the triangles it asked
   * about before. The mesh is the same bits either way (the criteria are functions of a triangle's corners as given);
   * off to compare, at the cost of evaluating them all again.
   */
  bool reuseVerdicts = true;
  /**
   * The bytes the kept verdicts may take across the part, as estimated (reuseVerdicts): past half of it the least
   * recently meshed faces' are dropped as another face's meshing starts, and past all of it nothing more is kept.
   * The mesh is the same bits whatever the budget.
   */
  size_t verdictBudget = size_t{256} << 20;
  /**
   * A face meshed again after a split round, from its fourth meshing on, starts from its last mesh's points (but those
   * beside the segments split), so refinement only works near the splits and the rounds' asks settle; meshed from its
   * boundary alone again if that fails or leaves a refused triangle. Not the same mesh as meshing from the boundary
   * alone, but deterministic.
   */
  bool keepSteiner = true;
  /**
   * A triangle turned against its corners' normals as shipped (failTurnedOver's test) flipped with its neighbour
   * across an edge that isn't the boundary's, a constraint's or a ring's, where both new triangles keep their
   * orientation in (u, v), pass the criteria and face as shipped (FaceMesh::turnedFlips): a sliver within the
   * refinement floor at a boundary point off its surface turns there, which refinement neither judges nor splits.
   */
  bool flipTurned = true;
  /**
   * Each face's mesh, as meshed, its interior sides flipped where that lowers the worse of the two triangles' angle
   * between facet and surface normal (at the centroid) by more than 1e-3 rad or, within that, raises their least
   * angle in the criteria's metric in (u, v); only where both new triangles pass the criteria, face as shipped, keep
   * their orientation in (u, v) and in the plane the face was meshed in (PartOptions::develop), and neither falls under
   * minAngle in the metric where neither old one was. Not the boundary's, a constraint's (a crease's) or a ring's
   * sides, nor a triangle with a point on a crease or two at one point (FaceMesh::shapeFlips). Thin facets across a
   * curved band (a torus's) tilt off the surface and add area; the flips turn their diagonals along it. Passes to
   * flipShapePasses, ending at a pass flipping under flipShapeTail x the face's triangles.
   */
  bool flipShape = false;
  int flipShapePasses = 8;
  double flipShapeTail = 1e-3;
  /**
   * After every face is meshed, a triangle still turned as shipped (failTurnedOver's test) that no flip mended, its
   * apex C one of the mesher's own points and its longest edge AB a boundary span where a split at the edge's point
   * nearest C's projection would leave AP or PB under the refinement floor: C collapsed onto the nearer end of AB,
   * its triangles taking that point (FaceMesh::collapsed). Every triangle at that point rechecked for facing as
   * shipped and for its deviation (within max(d, the face's tolerance)), the collapse undone where any
   * fails. Then any triangle still turned: one of its corners that is the mesher's own point collapsed onto each of
   * that point's neighbours, nearest first, until one holds the same checks with the result manifold and no (u, v)
   * area changing sign (a bounded number of tries a face); then, on what that leaves, a few sweeps keeping a collapse
   * where the triangles it touches are fewer turned than before (round a boundary point off its surface no single
   * collapse leaves none). Only faces that would otherwise fail for a turned triangle change. Faces at their point cap
   * that failCapped fails aren't tried.
   */
  bool collapseTurned = true;
  /**
   * Once, after the rounds and collapseTurned, on each face that meshed and isn't frozen, its needles collapsed: a
   * triangle thinner across than the refinement floor whose corners' normals agree (pairwise within acos 0.9) and
   * whose facet faces against all three, in double: its shortest edge that is no fixed segment (the boundary's, a
   * crease's, a ring's), its end that is the mesher's own point (on none of them, at no fan) moved onto the other. Kept
   * where the result is manifold, no triangle at the merged point turns in the mesher's plane (its (u, v), or its
   * development) nor as shipped, lies past the deviation, and no more of them are refused by the criteria than before;
   * else undone. On by default.
   */
  bool collapseNeedles = true;
  /**
   * Each face's domain meshed in a plane it develops to (develop.h): a cone's exact development, an isometry onto a
   * plane sector, its apex in the face or not; any other face's under x = sqrt(E) u + F / sqrt(E) v,
   * y = sqrt(G - F^2 / E) v, the mean E, F, G over a 9 x 9 grid of the domain's box. So the triangulation's own
   * in-circle tests, which refinement doesn't revisit, run in (about) 3D lengths: in (u, v), on a large cylinder's
   * narrow strip they kept chords across hundreds of boundary samples, each refused and asking splits round after
   * round. The criteria see (u, v) as before, the domain's own points exactly. Not a face other than a cone with a
   * pole's ring, whose first fundamental form vanishes towards the pole: one affine map is far off near it.
   */
  bool develop = true;
  /**
   * The most a face's mesh area may gain or lose from its boundary's chords, as a fraction of its area (default 2%); 0
   * for no limit. Each chord cuts off, or adds, the sliver between it and its curve; on a face narrower than the
   * chords' sag those slivers are its area's own size, and the mesh is within the deflection everywhere and its area
   * far off (two arcs sampled apart, a line against an arc). After the rounds, a face past the limit has the spans
   * whose slivers point its way split at their middles, the largest first, each matched where any face using it has
   * another side within twice the deflection (split there too: the two chords side by side), and is meshed again, a
   * bounded number of passes, the rounds once more after. A pass's splits are undone, with their matches, where they
   * fail a face or leave its net sliver past both the limit and what it was; a face whose net doesn't halve over a pass
   * is left. The refinement floor still holds.
   */
  double areaBalance = 0.02;
  /**
   * A face whose mesh is over its patch (patchRatio's: its triangles' 3D area over their (u, v) area times |S_u x S_v|
   * at each centroid) past 1 + this, after the rounds and areaBalance, meshed again with its triangles thinner than
   * the refinement floor held to the angle too (SurfaceCriteria::setHoldThin): their facets, waived, tilt by up to
   * the angle, each adding area by up to 1 / cos of its tilt. Kept where it's ok, not capped where it wasn't, and at
   * most half as far over its patch (the triangles it still refuses judged as any face's); else put back as it was.
   * Where any is kept, the rounds once more and areaBalance again (the neighbours whose edges they split). 0: never.
   */
  double thinTiltLimit = 0.02;
};

/** FaceMesh::thinByAngle's bins: under 1, 2, 5, 8 and 10 degrees, and the rest. */
constexpr int kThinBins = 6;

/** FaceMesh::inserted's kinds: size, thinness, mesh2d's refusal kinds 0 to 7, and kept from the last mesh. */
constexpr int kInsertionKinds = 11;

struct FaceMesh {
  /**
   * ok; or why the face has no mesh: unsupported (a surface kind cad-geom lacks, a face with no loops),
   * invalidModel (a boundary that isn't a domain), the boundary's or the mesher's own status, or noConvergence where
   * its meshing threw (std::bad_alloc, out of memory, or another std::exception; the face not meshed again, the
   * part's other faces meshed on).
   */
  Status status = Status::unsupported;
  /**
   * Why, where the status isn't ok: a short cause for diagnostics (its surface, its boundary's FaceBoundary::cause,
   * the mesher's segments that cross, its criteria), else empty.
   */
  std::string cause;
  /** The face's vertices: its boundary's points first (edges' samples, exactly), then the mesher's. */
  std::vector<Vec3> points;
  /** Unit normals, the face's (the surface's, turned where the face's sense is false); at a pole, the limit. */
  std::vector<Vec3> normals;
  /** Counterclockwise about the normal, 3 indices each; none with two corners at one point (a pole line's). */
  std::vector<int32_t> triangles;
  /**
   * Triangles its criteria still refuse (a fixed boundary, an edge's or a pole's ring, too coarse for them), as
   * indices into `triangles` / 3; those with two corners at one point left out with them.
   */
  std::vector<int32_t> rejected;
  /**
   * Its refused triangles' largest measured deviation (PartOptions::checkDeviation): where it failed, the first
   * point found past the limit, a lower bound on the worst; 0 where nothing was measured.
   */
  double worstDeviation = 0;
  /**
   * The defects it was kept with (PartOptions::keepDefects), none where it meets every check: its measured deviation
   * over max(d, tol) where past the check's limit (a lower bound on the worst, 0 if not past), its turned triangles,
   * and whether it is at its point cap.
   */
  double defectDeviation = 0;
  int defectTurned = 0;
  bool defectCapped = false;
  /** Whether a defect is past PartOptions::keepDeviation, keepTurned or keepTurnedShare (its deviation then a lower
   * bound: measured until past the limit). */
  bool defectPastLimits = false;
  /**
   * How far its edges lie off its surface (FaceBoundary::offSurface: its worst edge or vertex, rows, else -1), and
   * the max(d, tol) it is judged by; past that, offSurface / offSurfaceWithin is a deviation defect (keepDefects).
   */
  double offSurface = 0, offSurfaceWithin = 0;
  int32_t offSurfaceEdge = -1, offSurfaceVertex = -1;
  /** Whether it was meshed again at a capped stretch (PartOptions::retryStretch); its patch ratio, meshed last. */
  bool retried = false;
  double patchRatio = 0;
  /** Whether PartOptions::freezeCapped froze it: capped twice in a row, its refusals not falling. */
  bool frozen = false;
  /** Its refused triangles measured for the deviation check, the rest within it by their bound. */
  int deviationMeasured = 0;
  /** The refused triangles by why the criteria refused each (criteria.h's Refusal, as indices; [0] unused). */
  int refusedBy[kRefusalKinds] = {};
  /**
   * With PartOptions::countInsertions, its final mesh's Steiner points by what queued the triangle each broke:
   * [0] its size in the metric, [1] its thinness alone, [2 + k] refused by its criteria, k criteria.h's Refusal.
   */
  int inserted[kInsertionKinds] = {};
  /**
   * With PartOptions::countAngles: its mesher's triangles whose smallest angle in the metric is under minAngle; by
   * that angle (degrees: under 1, 1 to 2, 2 to 5, 5 to 8, 8 to 10, 10 and up); their area in 3D; and how many have
   * every corner on the boundary, an edge on a frozen segment (an edge's span within the refinement floor), lie
   * within the floor (criteria.h's belowFloor), or were refused beside a segment within the size that stays unsplit
   * (mesh2d.h's SplitWanted), each counted where it holds. Not those whose smallest angle is the domain's own, between
   * two of its segments (no split mends it): counted apart, as exempt (thinInput).
   */
  int thin = 0, thinByAngle[kThinBins] = {}, thinBoundary = 0, thinFrozen = 0, thinFloor = 0, thinBeside = 0;
  int thinInput = 0;
  double thinArea = 0;
  /**
   * With PartOptions::countExpected, its triangles as its own size metric expects them (0 otherwise), kept where the
   * face fails after meshing (at its point cap, turned).
   */
  double expectedTriangles = 0;
  /** Splits of its edges it still wanted when the rounds ran out. */
  int splitsWanted = 0;
  /** Its triangles turned as shipped flipped with a neighbour (PartOptions::flipTurned). */
  int turnedFlips = 0;
  /** Its sides flipped by PartOptions::flipShape. */
  int shapeFlips = 0;
  /** Its vertices whose normal is a fold's sides' (criteria.h's foldNormal): in a fold narrower than the tolerance. */
  int foldedNormals = 0;
  /** Its triangles turned as shipped mended by PartOptions::collapseTurned. */
  int collapsed = 0;
  /** Its needles collapsed by PartOptions::collapseNeedles. */
  int needlesCollapsed = 0;
  /**
   * The meshings (the first and each split round's) in which refinement asked for a pole ring's segment to be split,
   * which a ring's never is (it stays as the ring was cut): its triangles there refused for good.
   */
  int ringBlocked = 0;
  /**
   * Splits its refinement asked for, over its meshings, of a segment that is no edge's span, crease's segment or
   * ring's (none should be: each is a bug, its triangles there refused for good).
   */
  int splitsDropped = 0;
  /** Whether its triangles' deviation was sampled rather than bounded (SurfaceCriteria::bounded). */
  bool sampled = false;
  /**
   * A note for diagnostics where the face is meshed but not as asked (its boundary's status, refinement stopped at
   * its point cap), else empty: what seamUnsettled and capped say, in words.
   */
  std::string note;
  /** Whether a seam's side in (u, v) wasn't settled by its neighbours (FaceBoundary's Status::singular), meshed. */
  bool seamUnsettled = false;
  /** Fanned from its boundary, smaller than the part's tolerance (PartOptions::fanUnderTolerance). */
  bool fannedUnderTolerance = false;
  /** Meshed as two loops overlapping, its boundary crossing itself in 3D (PartOptions::meshCurls). */
  bool curled = false;
  /** Its point cap in triangles (PartOptions::capFloor and the rest) and the expected count it came from. */
  double cap = 0, capExpected = 0;
  /** The cap PartOptions::memoryBudget lowered its last meshing's from, else 0. */
  double capBeforeMemory = 0;
  /** The stretch cap PartOptions::elementaryStretchBudget raised its first criteria's to, else 0. */
  double gradedStretch = 0;
  /** Where PartOptions::freeFormStretchBudget left it its own stretch: its capped metric's expected count; else 0. */
  double overBudget = 0;
  /** Whether refinement stopped at the point cap (maxPointsPerFace): the face failed, or kept (failCapped false). */
  bool capped = false;
  /** Its boundary's FaceBoundary::againstSense: a loop against the face's sense, meshed as the sense has it. */
  bool againstSense = false;
  /**
   * Its boundary crossed itself in (u, v) after the rounds, its uses fitted near their feet past the tight tolerance
   * then fitted again at their edges' tolerance (EdgeMesh::loosen) and the face meshed again.
   */
  bool loosened = false;
  /** Its boundary's FaceBoundary::holesOnly: its edge loops all holes, its surface's natural extent their outer. */
  bool holesOnly = false;
  /** Its boundary's FaceBoundary::foldsRepaired. */
  int foldsRepaired = 0;
};

class PartMesher {
public:
  PartMesher(const cadgeom::Model& model, const PartOptions& options);
  ~PartMesher();
  PartMesher(const PartMesher&) = delete;
  PartMesher& operator=(const PartMesher&) = delete;

  const FaceMesh& face(int f) const;
  const EdgeMesh& edges() const;
  /** The rounds of splitting run. */
  int rounds() const;
  /**
   * In the rounds, the poles whose rings were shrunk for a split another face asked inside them (never nearer the
   * pole than the refinement floor; a shrink undone, a face it changed failing that didn't, not counted), and the
   * faces meshed again for them, undoing included (counted each time).
   */
  int ringsShrunk() const;
  int ringFacesRemeshed() const;
  /** PartOptions::thinTiltLimit's faces meshed again, and those kept so. */
  int thinRemeshed() const;
  int thinKept() const;
  /** The most bytes the kept verdicts took at once, as estimated (PartOptions::verdictBudget): for tests. */
  size_t verdictPeak() const;

private:
  struct Impl;
  Impl* impl_;
};

} // namespace tesskerne
