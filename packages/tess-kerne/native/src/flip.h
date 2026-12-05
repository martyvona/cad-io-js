// Mending triangles turned as shipped, over a face's mesh in (u, v): flipped with a neighbour (part.h's
// PartOptions::flipTurned), what counts as turned, accepted and barred given by the caller (part.cpp: checkFacing's
// test, the face's criteria, a corner on a crease, at a pole or two corners at one point); and the topology of
// collapsing a point onto a neighbour (PartOptions::collapseTurned; part.cpp rechecks and undoes). Internal to
// tess-kerne.
#pragma once

#include <cad_geom/vec.h>

#include <cstdint>
#include <functional>
#include <set>
#include <utility>
#include <vector>

namespace tesskerne {

/** A triangle (a, b, c), counterclockwise in (u, v): whether something holds of it. */
using TrianglePredicate = std::function<bool(int32_t, int32_t, int32_t)>;

/**
 * Each triangle of `triangles` (counterclockwise in `uv`, three indices each) that `turned` holds of, flipped across
 * the first of its edges (in its order) that allows it: not in `fixed` (each pair low index first: the boundary's,
 * a constraint's or a ring's segments), with exactly one neighbour across it, neither triangle `barred`, the new
 * diagonal not already an edge, both new triangles counterclockwise in (u, v) as the old (the quadrilateral convex
 * across it), neither `turned` and both `accepted`. Each turned triangle is tried once, in index order; a flip
 * rewrites the two triangles in place (their indices kept). A refused one among them (`rejected`: triangle indices)
 * is accepted then, both new ones passing, and leaves `rejected`. Returns the flips made.
 */
int flipTurned(const std::vector<cadgeom::Vec2>& uv, std::vector<int32_t>& triangles, std::vector<int32_t>& rejected,
  const std::set<std::pair<int32_t, int32_t>>& fixed, const TrianglePredicate& turned,
  const TrianglePredicate& accepted, const TrianglePredicate& barred);

/**
 * Whether to flip the side (a, b) between the triangles (a, b, c) and (b, a, d), both counterclockwise in (u, v), into
 * (c, a, d) and (c, d, b).
 */
using FlipBetter = std::function<bool(int32_t a, int32_t b, int32_t c, int32_t d)>;

/**
 * Passes over `triangles` (counterclockwise in `uv`, three indices each; part.h's PartOptions::flipShape), each
 * triangle in index order and its sides in order, flipping a side where it isn't in `fixed` (each pair low index
 * first), has exactly one neighbour across it, neither triangle is `barred`, the new diagonal isn't already an edge,
 * both new triangles are counterclockwise in (u, v) as the old (the quadrilateral convex across it) and `better`
 * holds. A triangle is flipped once a pass at most; a flip rewrites the two in place (their indices kept), and one in
 * `rejected` leaves it (`better` must hold only where both new ones are accepted). After the first pass only the
 * triangles the last one rewrote and those beside them are visited (in index order): `better` must depend on its four
 * points alone, so a pair neither of whose triangles changed is refused again. Ends at a pass flipping none,
 * after `maxPasses`, or after a pass flipping fewer than `tail` x the triangles (a long run's tail: a few sides
 * flipping back and forth as their neighbours change). `flipped`, if given, gets each rewritten triangle once.
 * Returns the flips made.
 */
int flipShape(const std::vector<cadgeom::Vec2>& uv, std::vector<int32_t>& triangles, std::vector<int32_t>& rejected,
  const std::set<std::pair<int32_t, int32_t>>& fixed, const TrianglePredicate& barred, const FlipBetter& better,
  int maxPasses, double tail, std::vector<int32_t>* flipped = nullptr);

/**
 * The edges of `triangles` (corners indices into `weld`, each point's welded index) with a corner where `near` holds
 * used twice the same way (as is any used more than twice): a fold (part.h's PartOptions::failFoldedFans). Edges
 * whose two ends weld to one point aren't edges.
 */
int foldedEdges(const std::vector<int32_t>& triangles, const std::vector<int32_t>& weld,
  const std::vector<char>& near);

/**
 * The edges of `triangles` (corners indices into `weld`) used twice the same way, or more than twice, anywhere: a
 * triangle wound against its neighbours, which shows as a hole where back faces are culled. A triangle two of whose
 * corners weld to one point is degenerate (no area: dropped downstream) and left out whole.
 */
int windingFaults(const std::vector<int32_t>& triangles, const std::vector<int32_t>& weld);

/**
 * The indices of a fan chain's inside points kept (part.cpp's makeFans): the chain from angle ta through th to tb
 * (radians about the pole, in order), measured by the turn along it (each step's wrapped into (-pi, pi], so a sector
 * past half a turn is whole), its direction that of the whole turn; a point kept where it turns past the last kept by
 * more than minTurn that way and is short of tb by more than minTurn. All where the whole turn is 0.
 */
std::vector<size_t> sectorKeep(double ta, const std::vector<double>& th, double tb, double minTurn);

/** A point's (u, v): false where it has none (a fan's pole). */
using UvOf = std::function<bool(int32_t, cadgeom::Vec2&)>;

/** Pairs of points, each low index first, sorted (else std::invalid_argument where taken; a face's fixed segments). */
using SortedPairs = std::vector<std::pair<int32_t, int32_t>>;

/**
 * Point C of `triangles` collapsed onto its neighbour E (part.h's PartOptions::collapseTurned): every triangle at C
 * takes E, and the two that had both are to go, their indices in `gone`, highest first, for the caller to remove.
 * Only where C is in no `fixed` pair, C and E share exactly two neighbours (the result manifold), and every
 * triangle that takes E keeps the sign of its area in (u, v) (none folds over). Else false, triangles unchanged.
 */
bool collapseVertex(const UvOf& uv, std::vector<int32_t>& triangles, int32_t C, int32_t E, const SortedPairs& fixed,
  std::vector<size_t>& gone);

/**
 * Whether the triangle at points p with normals n is a needle for collapseNeedles: no wider across its longest edge
 * than `floor`, its corners' normals agreeing (each pair's dot past 0.9), its facet facing against all three.
 */
bool isNeedle(const cadgeom::Vec3 p[3], const cadgeom::Vec3 n[3], double floor);

/** A point of the mesh: whether something holds of it. */
using PointPredicate = std::function<bool(int32_t)>;

/**
 * A face's needles collapsed (part.h's PartOptions::collapseNeedles), over the first `count` triangles of `triangles`
 * (counterclockwise in `uv`, three indices each) less those `dead` marks: each that `needle` holds of, in index order,
 * has its edges tried shortest first (by `length`), each not in `fixed` (pairs low index first), its end that
 * `movable` holds of collapsed onto the other. A collapse of C onto E holds where C and E share exactly two triangles
 * and two neighbours (the result manifold), every other triangle at C keeps the sign of its (u, v) area taking E, and
 * of C's triangles after it (those that took E) `holds` holds of each, fewer are `turned` than of C's triangles
 * before, and no more are `refused`; else it's undone. The two triangles each collapse leaves are marked in `dead`,
 * the rest at C take E in place. Swept again while a sweep collapses any, `sweeps` at most. Returns the collapses.
 */
int collapseNeedles(const std::vector<cadgeom::Vec2>& uv, std::vector<int32_t>& triangles, size_t count,
  std::vector<char>& dead, const SortedPairs& fixed, const PointPredicate& movable,
  const std::function<double(int32_t, int32_t)>& length, const TrianglePredicate& needle,
  const TrianglePredicate& turned, const TrianglePredicate& refused, const TrianglePredicate& holds, int sweeps);

}  // namespace tesskerne
