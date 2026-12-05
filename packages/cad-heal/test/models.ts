// Test models for healing: a cylinder's side (radius 2, z from 0 to 5) as one face bounded by two circles and a seam
// line used twice, whose p-curves each test gives as it needs (right, parameterized otherwise, off, missing).

import { BrepBuilder, type Curve } from '@ncotb/cad-brep';

/** A p-curve as a test wants it, with the use's range (NaN: none), or none at all; a trimmed one's `basis` added
 * before it (its own `basis` then that row). */
export interface Use {
  pcurve?: Curve;
  range?: [number, number];
  basis?: Curve;
}

const line2 = (point: number[], direction: number[], magnitude = 1): Curve => ({ kind: 'line', point, direction,
  magnitude });

/** The right p-curves: the circles' the lines v = 0 and v = 5 by angle, the seam's u = 2 pi and u = 0 by z. */
export const RIGHT: Record<'bottom' | 'seamUp' | 'top' | 'seamDown', Use> = {
  bottom: { pcurve: line2([0, 0], [1, 0]), range: [0, 2 * Math.PI] },
  seamUp: { pcurve: line2([2 * Math.PI, 0], [0, 1]), range: [0, 5] },
  top: { pcurve: line2([0, 5], [1, 0]) },
  seamDown: { pcurve: line2([0, 0], [0, 1]), range: [0, 5] },
};

/**
 * The cylinder's side with RIGHT's p-curves but where `uses` says otherwise. Coedges in order: bottom (forward), the
 * seam up at u = 2 pi (forward), top (reversed), the seam down at u = 0 (reversed). `uncertainty` the part's;
 * `seamStart` the seam line's parameter at z = 0 (its point at z = -seamStart), which RIGHT's seam p-curves assume 0;
 * `vertexTolerance` the bottom vertex's; `bottomRadius` the bottom circle's (off the surface where it isn't 2, its
 * vertex then on it); `bottomTolerance` the bottom edge's; `disk` a second face, the plane z = 0 inside the bottom
 * circle; `seamReversed` the seam's line running down from z = 5, its edge against it (its range from 5 to 0).
 */
export function cylinderSide(uses: Partial<typeof RIGHT> = {}, uncertainty = 1e-6, seamStart = 0,
  vertexTolerance?: number, bottomRadius = 2, bottomTolerance?: number, disk = false, seamReversed = false):
  BrepBuilder {
  const b = new BrepBuilder({ uncertainty });
  const axis = { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] };
  const bottom = b.addCurve({ kind: 'circle', position: axis, radius: bottomRadius });
  const top = b.addCurve({ kind: 'circle', position: { ...axis, origin: [0, 0, 5] }, radius: 2 });
  const seam = b.addCurve(seamReversed ? { kind: 'line', point: [2, 0, 5], direction: [0, 0, -1], magnitude: 1 }
    : { kind: 'line', point: [2, 0, -seamStart], direction: [0, 0, 1], magnitude: 1 });
  const all = { ...RIGHT, ...uses };
  const pc = (u: Use) => !u.pcurve ? undefined : u.basis && u.pcurve.kind === 'trimmed'
    ? b.addCurve({ ...u.pcurve, basis: b.addCurve(u.basis) }) : b.addCurve(u.pcurve);
  const p = { bottom: pc(all.bottom), seamUp: pc(all.seamUp), top: pc(all.top), seamDown: pc(all.seamDown) };
  const v0 = b.addVertex({ point: [bottomRadius, 0, 0], tolerance: vertexTolerance });
  const v1 = b.addVertex({ point: [2, 0, 5] });
  const eBottom = b.addEdge({ curve: bottom, start: v0, end: v0, sameSense: true, range: [0, 2 * Math.PI],
    tolerance: bottomTolerance, id: 11 });
  const eTop = b.addEdge({ curve: top, start: v1, end: v1, sameSense: true, id: 12 });
  const eSeam = b.addEdge({ curve: seam, start: v0, end: v1, sameSense: !seamReversed, id: 13 });
  const cylinder = b.addSurface({ kind: 'cylinder', position: axis, radius: 2 });
  const face = b.addFace({ surface: cylinder, sameSense: true, loops: [{ kind: 'edge', bound: 'outer', sense: true,
    coedges: [
      { edge: eBottom, orientation: 'forward', pcurve: p.bottom, range: all.bottom.range, id: 21 },
      { edge: eSeam, orientation: 'forward', pcurve: p.seamUp, range: all.seamUp.range, id: 22 },
      { edge: eTop, orientation: 'reversed', pcurve: p.top, range: all.top.range, id: 23 },
      { edge: eSeam, orientation: 'reversed', pcurve: p.seamDown, range: all.seamDown.range, id: 24 },
    ] }], id: 9 });
  const faces = [{ face, sense: true }];
  if (disk) {
    // The plane z = 0 under it, bounded by the bottom circle (on the plane whatever its radius), listed after the side.
    const plane = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, -1], xDir: [1, 0, 0] } });
    faces.push({ face: b.addFace({ surface: plane, sameSense: true, loops: [{ kind: 'edge', bound: 'outer', sense: true,
      coedges: [{ edge: eBottom, orientation: 'reversed', id: 25 }] }], id: 10 }), sense: true });
  }
  const shell = b.addShell({ kind: 'open', faces });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: shell, sense: true }] }) });
  return b;
}

export { line2 };

/**
 * A face on the plane z = 0 (u = x, v = y) bounded by a rational quadratic B-spline from (0, 0) to (2, 0) through
 * the pole (1, 1) (weights 1, 0.5, 2: not symmetric) and the line back; `arc` the arc's coedge's p-curve (default the
 * arc itself in (u, v), the same parameter; null: none), `range` its use's; `lift` the arc's middle pole's z (its
 * curve then off the plane by up to about lift / 2); `endOff` the end vertex's z (off both edges' ends by it);
 * `tolerance` every vertex's and edge's own.
 */
export function planeArc(arc?: Curve | null, range?: [number, number], lift = 0, endOff = 0, tolerance?: number):
  BrepBuilder {
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  const plane = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] } });
  const curve3 = b.addCurve(rationalArc([[0, 0, 0], [1, 1, lift], [2, 0, 0]], [1, 0.5, 2]));
  const back = b.addCurve({ kind: 'line', point: [2, 0, 0], direction: [-1, 0, 0], magnitude: 1 });
  const p = arc === null ? undefined : b.addCurve(arc ?? rationalArc([[0, 0], [1, 1], [2, 0]], [1, 0.5, 2]));
  const v0 = b.addVertex({ point: [0, 0, 0], tolerance }), v1 = b.addVertex({ point: [2, 0, endOff], tolerance });
  const eArc = b.addEdge({ curve: curve3, start: v0, end: v1, sameSense: true, id: 31, tolerance });
  const eBack = b.addEdge({ curve: back, start: v1, end: v0, sameSense: true, id: 32, tolerance });
  const face = b.addFace({ surface: plane, sameSense: true, loops: [{ kind: 'edge', bound: 'outer', sense: true,
    coedges: [{ edge: eArc, orientation: 'forward', pcurve: p, range, id: 41 },
      { edge: eBack, orientation: 'forward', id: 42 }] }], id: 8 });
  const shell = b.addShell({ kind: 'open', faces: [{ face, sense: true }] });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: shell, sense: true }] }) });
  return b;
}

/** A rational quadratic B-spline (one span over knots [0, 1] unless given). */
export function rationalArc(poles: number[][], weights: number[], knots: [number, number] = [0, 1]): Curve {
  return { kind: 'bspline', degree: 2, knots, multiplicities: [3, 3], poles, weights, closed: false,
    selfIntersect: false, form: 'unspecified' };
}

/** A disk on the plane z = 0: one circle of radius 1 about the origin, its p-curve `pcurve` (default the circle in
 * (u, v), the same parameter). */
export function planeDisk(pcurve?: Curve): BrepBuilder {
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  const position = { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] };
  const plane = b.addSurface({ kind: 'plane', position });
  const circle = b.addCurve({ kind: 'circle', position, radius: 1 });
  const p = b.addCurve(pcurve ?? { kind: 'circle', position: { origin: [0, 0], xDir: [1, 0] }, radius: 1 });
  const v = b.addVertex({ point: [1, 0, 0] });
  const e = b.addEdge({ curve: circle, start: v, end: v, sameSense: true, id: 51 });
  const face = b.addFace({ surface: plane, sameSense: true, loops: [{ kind: 'edge', bound: 'outer', sense: true,
    coedges: [{ edge: e, orientation: 'forward', pcurve: p, id: 61 }] }], id: 7 });
  const shell = b.addShell({ kind: 'open', faces: [{ face, sense: true }] });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: shell, sense: true }] }) });
  return b;
}

/**
 * A quarter of the unit sphere's upper half and more: bounded by a meridian from (1, 0, 0) over the north pole to
 * (-1, 0, 0) and the equator's half back through (0, -1, 0). The meridian's p-curve `meridian` (default none) with its
 * use's `range`, its projection three pieces (u jumps by pi at the pole).
 */
export function sphereOverPole(meridian?: Curve, range?: [number, number]): BrepBuilder {
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  const sphere = b.addSurface({ kind: 'sphere', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] },
    radius: 1 });
  // (cos t, 0, sin t): axis -y, so y' = axis x xDir = +z.
  const arc = b.addCurve({ kind: 'circle', position: { origin: [0, 0, 0], axis: [0, -1, 0], xDir: [1, 0, 0] },
    radius: 1 });
  const equator = b.addCurve({ kind: 'circle', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] },
    radius: 1 });
  const p = meridian ? b.addCurve(meridian) : undefined;
  const va = b.addVertex({ point: [1, 0, 0] }), vb = b.addVertex({ point: [-1, 0, 0] });
  const e1 = b.addEdge({ curve: arc, start: va, end: vb, sameSense: true, id: 71 });
  const e2 = b.addEdge({ curve: equator, start: vb, end: va, sameSense: true, id: 72 });
  const face = b.addFace({ surface: sphere, sameSense: true, loops: [{ kind: 'edge', bound: 'outer', sense: true,
    coedges: [{ edge: e1, orientation: 'forward', pcurve: p, range, id: 81 },
      { edge: e2, orientation: 'forward', id: 82 }] }],
  id: 6 });
  const shell = b.addShell({ kind: 'open', faces: [{ face, sense: true }] });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: shell, sense: true }] }) });
  return b;
}

/**
 * A cylinder of radius 2 from z = 0 to 5 as a B-spline surface: u a rational quadratic full circle over [0, 1] (nine
 * poles; closed in fact, so the face API finds period 1, which the surface's row doesn't have), v = z, degree 1. One
 * face round its side like cylinderSide's; the circles' p-curves left out, the seam's up use's `seamUp` with its use's
 * `range`, the down use's u = 0, v = t. `bottomRadius` the bottom circle's (off the surface by its difference from 2);
 * `bottomUse` gives the bottom circle's use a p-curve (and range).
 */
export function bsplineCylinder(seamUp: Curve, range?: [number, number], bottomRadius = 2,
  bottomUse?: { pcurve: Curve; range?: [number, number] }): BrepBuilder {
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  const h = Math.SQRT1_2, ring = [[2, 0], [2, 2], [0, 2], [-2, 2], [-2, 0], [-2, -2], [0, -2], [2, -2], [2, 0]];
  const w = [1, h, 1, h, 1, h, 1, h, 1];
  const surface = b.addSurface({ kind: 'bspline', uDegree: 2, vDegree: 1, uKnots: [0, 0.25, 0.5, 0.75, 1],
    vKnots: [0, 5], uMultiplicities: [3, 2, 2, 2, 3], vMultiplicities: [2, 2],
    poles: ring.map(([x, y]) => [[x!, y!, 0], [x!, y!, 5]]), weights: w.map((x) => [x, x]), uClosed: false,
    vClosed: false, selfIntersect: false, form: 'unspecified' });
  const axis = { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] };
  const bottom = b.addCurve({ kind: 'circle', position: axis, radius: bottomRadius });
  const top = b.addCurve({ kind: 'circle', position: { ...axis, origin: [0, 0, 5] }, radius: 2 });
  const seam = b.addCurve({ kind: 'line', point: [2, 0, 0], direction: [0, 0, 1], magnitude: 1 });
  const pUp = b.addCurve(seamUp), pDown = b.addCurve(line2([0, 0], [0, 1]));
  const v0 = b.addVertex({ point: [2, 0, 0] }), v1 = b.addVertex({ point: [2, 0, 5] });
  const eBottom = b.addEdge({ curve: bottom, start: v0, end: v0, sameSense: true, id: 11 });
  const eTop = b.addEdge({ curve: top, start: v1, end: v1, sameSense: true, id: 12 });
  const eSeam = b.addEdge({ curve: seam, start: v0, end: v1, sameSense: true, id: 13 });
  const face = b.addFace({ surface, sameSense: true, loops: [{ kind: 'edge', bound: 'outer', sense: true, coedges: [
    { edge: eBottom, orientation: 'forward', id: 21, ...bottomUse && { pcurve: b.addCurve(bottomUse.pcurve),
      range: bottomUse.range } },
    { edge: eSeam, orientation: 'forward', pcurve: pUp, range, id: 22 },
    { edge: eTop, orientation: 'reversed', id: 23 },
    { edge: eSeam, orientation: 'reversed', pcurve: pDown, id: 24 },
  ] }], id: 9 });
  const shell = b.addShell({ kind: 'open', faces: [{ face, sense: true }] });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: shell, sense: true }] }) });
  return b;
}

/**
 * A wire of one line edge from (0, 0, 0) along x to a vertex at (1, `off`, 0): its end vertex `off` from the line's
 * end, its start on it.
 */
export function wireLine(off: number): BrepBuilder {
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  const line = b.addCurve({ kind: 'line', point: [0, 0, 0], direction: [1, 0, 0], magnitude: 1 });
  const v0 = b.addVertex({ point: [0, 0, 0] }), v1 = b.addVertex({ point: [1, off, 0] });
  const e = b.addEdge({ curve: line, start: v0, end: v1, sameSense: true, id: 91 });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'wire', members: [{ ref: e, sense: true }] }) });
  return b;
}

/**
 * bug24383's shape on the plane z = 0: a face bounded by a cubic B-spline arc from (0, 0) to (2, 0) (7 poles, knots
 * 0 x 4, `k1` x 3, 1 x 4: two Bezier pieces) and the line back. Poles 0, 2 and 3 at the start vertex (pole 2 `gap`
 * off it), pole 1 at `stray` (acting on [0, k1] only), the rest an arc through (0.5, 1) and (1.5, 1). The part's
 * size is its vertices' box diagonal, 2 mm; `tolerance` the arc's edge's own. `single`: k1 a simple knot instead,
 * with one more, 0.5 (knots 0 x 4, k1, 0.5, 1 x 4, 6 poles), so pole 1 acts on [0, 0.5] though [0, k1] is a span.
 */
export function strayPole(stray: [number, number, number] = [-3e7, -3e7, -3e7], k1 = 2e-6,
  gap: [number, number, number] = [0, 0, 0], tolerance?: number, single = false): BrepBuilder {
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  const plane = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] } });
  const spline = b.addCurve({ kind: 'bspline', degree: 3, knots: single ? [0, k1, 0.5, 1] : [0, k1, 1],
    multiplicities: single ? [4, 1, 1, 4] : [4, 3, 4],
    poles: [[0, 0, 0], stray, gap, ...single ? [] : [[0, 0, 0]], [0.5, 1, 0], [1.5, 1, 0], [2, 0, 0]], closed: false,
    selfIntersect: false, form: 'unspecified' });
  const back = b.addCurve({ kind: 'line', point: [2, 0, 0], direction: [-1, 0, 0], magnitude: 1 });
  const v0 = b.addVertex({ point: [0, 0, 0] }), v1 = b.addVertex({ point: [2, 0, 0] });
  const eArc = b.addEdge({ curve: spline, start: v0, end: v1, sameSense: true, id: 31, tolerance });
  const eBack = b.addEdge({ curve: back, start: v1, end: v0, sameSense: true, id: 32 });
  const face = b.addFace({ surface: plane, sameSense: true, loops: [{ kind: 'edge', bound: 'outer', sense: true,
    coedges: [{ edge: eArc, orientation: 'forward', id: 41 }, { edge: eBack, orientation: 'forward', id: 42 }] }],
    id: 8 });
  const shell = b.addShell({ kind: 'open', faces: [{ face, sense: true }] });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: shell, sense: true }] }) });
  return b;
}

/** ballWithFlat's options. */
export interface BallOpts {
  /** The sphere's loop runs so Part 42 puts it on its cap above the flat (the wrong side), else on the rest. */
  cap?: boolean;
  /**
   * The flat: a plane disk (default), a B-spline patch, a B-spline patch closed in fact (a cylinder), none, or
   * `split`: two plane faces at z = 1.2, the half disk y > 0 and the square |x|, -y < 3 less the half disk y < 0,
   * whose regions lie on either side of the circle (their votes cancel).
   */
  flat?: 'plane' | 'bspline' | 'closedBspline' | 'none' | 'split';
  /** The flat's loop backwards (its Part 42 side the plane less the disk). */
  flatBackwards?: boolean;
  /** The flat this far above the sphere's circle (not touching it). */
  lift?: number;
  /**
   * The sphere's circle as two half circles (vertices at x = +/-1.6), the first's use with its p-curve (the line
   * v = asin 0.6 by u): its loop's coedge rows then move when it's reversed.
   */
  halves?: boolean;
  /** The flat (a plane disk) also used by a sheet's open shell, so not loose. */
  flatInShell?: boolean;
  /** The sphere's face no item (its row kept, used by nothing): the flat the only loose face. */
  noBallItem?: boolean;
}

/**
 * A ball of radius 2 at the origin with a flat at z = 1.2, as a geometric set's curve-bounded faces: loose face items
 * sharing no edges. Face 1 (id 1) on the sphere, one loop of a closed edge on the circle of radius 1.6 at z = 1.2
 * (its own vertex); the flat (face id 2) on the disk the same circle bounds, by an edge and vertex of its own. The
 * sphere's right side is the ball less its cap (area 8 pi x 1.6 = 40.2), the side away from the flat; the cap is
 * 3.2 pi = 10.05.
 */
export function ballWithFlat({ cap = false, flat = 'plane', flatBackwards = false, lift = 0, halves = false,
  flatInShell = false, noBallItem = false }: BallOpts = {}): BrepBuilder {
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  const h = 1.2, r = 1.6, up = { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] };
  const sphere = b.addSurface({ kind: 'sphere', position: up, radius: 2 });
  const circle = (z: number) => b.addCurve({ kind: 'circle', position: { ...up, origin: [0, 0, z] }, radius: r });
  const ring = (z: number) => {
    const v = b.addVertex({ point: [r, 0, z] });
    return b.addEdge({ curve: circle(z), start: v, end: v, sameSense: true, range: [0, 2 * Math.PI] });
  };
  // (The circle runs counter-clockwise about +z: on the sphere, whose normal is outward, its left is the cap.)
  const o = cap ? 'forward' as const : 'reversed' as const;
  let uses: { edge: number; orientation: 'forward' | 'reversed'; pcurve?: number; id?: number }[];
  if (halves) {
    const c = circle(h), a = b.addVertex({ point: [r, 0, h] }), z = b.addVertex({ point: [-r, 0, h] });
    const p = b.addCurve({ kind: 'line', point: [0, Math.asin(h / 2)], direction: [1, 0], magnitude: 1 });
    const e1 = b.addEdge({ curve: c, start: a, end: z, sameSense: true, range: [0, Math.PI] });
    const e2 = b.addEdge({ curve: c, start: z, end: a, sameSense: true, range: [Math.PI, 2 * Math.PI] });
    uses = [{ edge: e1, orientation: o, pcurve: p, id: 41 }, { edge: e2, orientation: o, id: 42 }];
    if (!cap) uses.reverse();
  } else uses = [{ edge: ring(h), orientation: o }];
  const ball = b.addFace({ surface: sphere, sameSense: true, id: 1, loops: [{ kind: 'edge', bound: 'outer',
    coedges: uses }] });
  if (!noBallItem) b.addItem({ kind: 'face', ref: ball, id: 1 });
  if (flat === 'none') return b;
  const z = h + lift;
  if (flat === 'split') {
    const plane = b.addSurface({ kind: 'plane', position: { ...up, origin: [0, 0, z] } });
    const P = (x: number, y: number) => b.addVertex({ point: [x, y, z] });
    const line = (p: number[], q: number[], s: number, e: number) => {
      const l = Math.hypot(q[0]! - p[0]!, q[1]! - p[1]!);
      return b.addEdge({ curve: b.addCurve({ kind: 'line', point: [p[0]!, p[1]!, z], direction: [(q[0]! - p[0]!) / l,
        (q[1]! - p[1]!) / l, 0], magnitude: 1 }), start: s, end: e, sameSense: true, range: [0, l] });
    };
    const fw = (edge: number) => ({ edge, orientation: 'forward' as const });
    const a = P(r, 0), c = P(-r, 0), arcs = circle(z);
    const upper = b.addEdge({ curve: arcs, start: a, end: c, sameSense: true, range: [0, Math.PI] });
    const lower = b.addEdge({ curve: arcs, start: c, end: a, sameSense: true, range: [Math.PI, 2 * Math.PI] });
    const half = b.addFace({ surface: plane, sameSense: true, id: 2, loops: [{ kind: 'edge', bound: 'outer',
      coedges: [fw(upper), fw(line([-r, 0], [r, 0], c, a))] }] });
    const q = [P(3, 0), P(3, -3), P(-3, -3), P(-3, 0)];
    const out = b.addFace({ surface: plane, sameSense: true, id: 4, loops: [{ kind: 'edge', bound: 'outer',
      coedges: [{ edge: lower, orientation: 'reversed' }, fw(line([-r, 0], [-3, 0], c, q[3]!)),
        fw(line([-3, 0], [-3, -3], q[3]!, q[2]!)), fw(line([-3, -3], [3, -3], q[2]!, q[1]!)),
        fw(line([3, -3], [3, 0], q[1]!, q[0]!)), fw(line([3, 0], [r, 0], q[0]!, a))] }] });
    b.addItem({ kind: 'face', ref: half, id: 2 });
    b.addItem({ kind: 'face', ref: out, id: 4 });
    return b;
  }
  let surface: number;
  if (flat === 'plane') surface = b.addSurface({ kind: 'plane', position: { ...up, origin: [0, 0, z] } });
  else if (flat === 'bspline') {
    surface = b.addSurface({ kind: 'bspline', uDegree: 1, vDegree: 1, uKnots: [0, 1], vKnots: [0, 1],
      uMultiplicities: [2, 2], vMultiplicities: [2, 2],
      poles: [[[-3, -3, z], [-3, 3, z]], [[3, -3, z], [3, 3, z]]], uClosed: false, vClosed: false,
      selfIntersect: false, form: 'unspecified' });
  } else {
    // A cylinder of radius 1.6 about z, from z - 2 to z, as a rational B-spline closed in fact round u.
    const k = Math.SQRT1_2, pts = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0]];
    surface = b.addSurface({ kind: 'bspline', uDegree: 2, vDegree: 1, uKnots: [0, 0.25, 0.5, 0.75, 1],
      vKnots: [0, 1], uMultiplicities: [3, 2, 2, 2, 3], vMultiplicities: [2, 2],
      poles: pts.map(([x, y]) => [[r * x!, r * y!, z - 2], [r * x!, r * y!, z]]),
      weights: [1, k, 1, k, 1, k, 1, k, 1].map((w) => [w, w]), uClosed: false, vClosed: false, selfIntersect: false,
      form: 'unspecified' });
  }
  const disk = b.addFace({ surface, sameSense: true, id: 2, loops: [{ kind: 'edge', bound: 'outer',
    coedges: [{ edge: ring(z), orientation: flatBackwards ? 'reversed' : 'forward' }] }] });
  b.addItem({ kind: 'face', ref: disk, id: 2 });
  if (flatInShell) {
    const shell = b.addShell({ kind: 'open', faces: [{ face: disk, sense: true }] });
    b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: shell, sense: true }] }) });
  }
  return b;
}

/**
 * A loose face (a face item, id 3) on the torus R = 3, r = 1 about z, bounded by the rectangle u, v in [0, 1] of two
 * parallels' and two meridians' arcs. `ccw`: its loop runs counter-clockwise in (u, v), so Part 42 puts the face on
 * the rectangle, r (R + r sin 1) = 3.8415 mm^2; else on the torus less it, 4 pi^2 R r less that. `inShell`: the face
 * also used by a sheet's open shell (a body item), so not loose. `spline`: the torus as a rational biquadratic B-spline
 * closed both ways (its parameters not the angles, the rectangle's edges the same curves).
 */
export function looseTorusPatch(ccw = true, inShell = false, spline = false): BrepBuilder {
  const b = new BrepBuilder({ uncertainty: 1e-6 }), R = 3, r = 1;
  const h = Math.SQRT1_2, unit = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0]];
  const w = [1, h, 1, h, 1, h, 1, h, 1], knots = [0, 0.25, 0.5, 0.75, 1], mults = [3, 2, 2, 2, 3];
  const torus = spline ? b.addSurface({ kind: 'bspline', uDegree: 2, vDegree: 2, uKnots: knots, vKnots: knots,
    uMultiplicities: mults, vMultiplicities: mults,
    poles: unit.map(([cu, su]) => unit.map(([cv, sv]) => [(R + r * cv!) * cu!, (R + r * cv!) * su!, r * sv!])),
    weights: w.map((x) => w.map((y) => x * y)), uClosed: true, vClosed: true, selfIntersect: false,
    form: 'toroidal_surf' })
    : b.addSurface({ kind: 'torus', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] },
      majorRadius: R, minorRadius: r });
  const at = (u: number, v: number) => b.addVertex({ point: [(R + r * Math.cos(v)) * Math.cos(u),
    (R + r * Math.cos(v)) * Math.sin(u), r * Math.sin(v)] });
  const V = [at(0, 0), at(1, 0), at(1, 1), at(0, 1)];
  // A parallel at v runs along u; a meridian at u along v (axis (sin u, -cos u, 0), so its y' is +z).
  const parallel = (v: number) => b.addCurve({ kind: 'circle', position: { origin: [0, 0, r * Math.sin(v)],
    axis: [0, 0, 1], xDir: [1, 0, 0] }, radius: R + r * Math.cos(v) });
  const meridian = (u: number) => b.addCurve({ kind: 'circle', position: { origin: [R * Math.cos(u), R * Math.sin(u),
    0], axis: [Math.sin(u), -Math.cos(u), 0], xDir: [Math.cos(u), Math.sin(u), 0] }, radius: r });
  const edge = (curve: number, start: number, end: number) => b.addEdge({ curve, start, end, sameSense: true,
    range: [0, 1] });
  const e = [edge(parallel(0), V[0]!, V[1]!), edge(meridian(1), V[1]!, V[2]!), edge(parallel(1), V[3]!, V[2]!),
    edge(meridian(0), V[0]!, V[3]!)];
  const ring = [{ edge: e[0]!, orientation: 'forward' as const }, { edge: e[1]!, orientation: 'forward' as const },
    { edge: e[2]!, orientation: 'reversed' as const }, { edge: e[3]!, orientation: 'reversed' as const }];
  const coedges = ccw ? ring : ring.reverse().map((c) => ({ ...c, orientation: c.orientation === 'forward'
    ? 'reversed' as const : 'forward' as const }));
  const face = b.addFace({ surface: torus, sameSense: true, id: 3,
    loops: [{ kind: 'edge', bound: 'outer', coedges }] });
  b.addItem({ kind: 'face', ref: face, id: 3 });
  if (inShell) {
    const shell = b.addShell({ kind: 'open', faces: [{ face, sense: true }] });
    b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: shell, sense: true }] }) });
  }
  return b;
}
