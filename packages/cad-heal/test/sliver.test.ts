import assert from 'node:assert/strict';
import test from 'node:test';
import { BrepBuilder, type BrepData, validateBrep } from '@ncotb/cad-brep';
import { init } from '@ncotb/cad-geom';
import { healPart } from '../src/index.ts';
import { GROWTH } from '../src/fix/tolerance.ts';
import { collapseSlivers, LONG, MOVE_PART } from '../src/fix/sliver.ts';

const module = await init();

/**
 * On the plane z = 0, uncertainty `tol` (0.2 by default), no edge or vertex tolerances: face 1 the rectangle (0, 0) to
 * (10, 5); face 2 (id 2) the strip from y = 5 to 5 + `width` (0.1 by default); face 3 the rectangle from 5 + width
 * to 5 + width + `top` (5 by default). Edges: face 1 P0 P1 (11), P1 P2 (12), P2 P3 (13, the strip's lower side),
 * P3 P0 (14); the strip's right end P2 Q2 (15), its upper side Q2 Q3 (16), its left end Q3 P3 (17); face 3 Q2 R2
 * (18), R2 R3 (19), R3 Q3 (20). Vertices P0 to P3 ids 1 to 4, Q2, Q3 5, 6, R2, R3 7, 8. `alone`: the strip alone in
 * its sheet; `item`: the strip alone, a face item; `slant`: Q3 at x = `slant` (the upper side not parallel);
 * `overhang`: the upper side's line running on past Q3 to x = -`overhang` (0.18: 0.206 from the lower side, past
 * the tolerance, 0.18 from the left end, as LMP1 #172433's #1039840's does); `cross`: Q3 at (-0.18, 5.05) below the
 * upper side's line, which runs on to x = -0.23, so face 3's left side, ending at P3 once Q3 merges into it, leaves
 * its curve's end 0.19 off the vertex at a slant (the face API reads face 3's boundary as crossing itself there);
 * `tilt`: the strip and face 3 on the plane through the lower side rising `tilt` in z per unit of y (face 1 still
 * on z = 0); `skin`: the strip's own surface a plane, a quadratic B-spline through both sides rising 1 mm between
 * them and running on past them ('bulge'), or a bilinear B-spline patch whose domain ends between the sides' p-curves, given at v = 1.004
 * (the lower side) and 0.998 (the upper), so the points midway are past it ('clamp').
 */
function strip({ tol = 0.2, width = 0.1, top = 5, alone = false, item = false, slant = 0, overhang = 0,
  cross = false, tilt = 0, skin = 'plane' as 'plane' | 'bulge' | 'clamp' } = {}): BrepData {
  const b = new BrepBuilder({ uncertainty: tol });
  const plane = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] } });
  const n = Math.hypot(tilt, 1), upper = tilt ? b.addSurface({ kind: 'plane', position: { origin: [0, 5, 0],
    axis: [0, -tilt / n, 1 / n], xDir: [1, 0, 0] } }) : plane;
  const at = new Map<number, number[]>();
  const vx = (x: number, y: number, id: number) => {
    const p = [x, y, y > 5 ? (y - 5) * tilt : 0], v = b.addVertex({ point: p, id });
    at.set(v, p);
    return v;
  };
  const y1 = 5 + width, y2 = y1 + top;
  const P0 = vx(0, 0, 1), P1 = vx(10, 0, 2), P2 = vx(10, 5, 3), P3 = vx(0, 5, 4);
  const Q2 = vx(10, y1, 5), Q3 = cross ? vx(-0.18, 5.05, 6) : vx(slant, y1, 6), R2 = vx(10, y2, 7);
  const R3 = vx(0, y2, 8);
  const edge = (s: number, e: number, id: number) => {
    const p = at.get(s)!, q = at.get(e)!, d = q.map((x, i) => x - p[i]!), l = Math.hypot(...d);
    return b.addEdge({ curve: b.addCurve({ kind: 'line', point: p, direction: d.map((x) => x / l), magnitude: 1 }),
      range: [0, l], start: s, end: e, sameSense: true, id });
  };
  const e11 = edge(P0, P1, 11), e12 = edge(P1, P2, 12), e13 = edge(P2, P3, 13), e14 = edge(P3, P0, 14);
  const e15 = edge(P2, Q2, 15), e17 = edge(Q3, P3, 17);
  const run = cross ? 0.23 : overhang;
  const e16 = run ? b.addEdge({ curve: b.addCurve({ kind: 'line', point: at.get(Q2)!, direction: [-1, 0, 0],
    magnitude: 1 }), range: [0, 10 + run], start: Q2, end: Q3, sameSense: true, id: 16 }) : edge(Q2, Q3, 16);
  const e18 = edge(Q2, R2, 18), e19 = edge(R2, R3, 19), e20 = edge(R3, Q3, 20);
  const use = (e: number, orientation: 'forward' | 'reversed' = 'forward', pcurve?: number) => ({ edge: e,
    orientation, ...pcurve !== undefined && { pcurve } });
  const loop = (coedges: ReturnType<typeof use>[]) => [{ kind: 'edge' as const, bound: 'outer' as const, coedges }];
  const spline = (poles: number[][][], uDegree: number, vDegree: number) => b.addSurface({ kind: 'bspline', uDegree,
    vDegree, uKnots: [0, 1], vKnots: [0, 1], uMultiplicities: [uDegree + 1, uDegree + 1],
    vMultiplicities: [vDegree + 1, vDegree + 1], poles, uClosed: false, vClosed: false, selfIntersect: false,
    form: 'unspecified' });
  // (Clamp's patch: y = 5.1 - (v - 0.998) / 0.06, so v = 1.004 at y = 5 and 0.998 at 5.1; x = 10 u.)
  const yAt = (v: number) => 5.1 - (v - 0.998) / 0.06;
  // (Bulge's: y = 4.9 + 0.3 v, z = 0 at v = 1/3 and 2/3 (the sides), 1 at v = 1/2; its rows 0.3 apart, so not closed
  // in fact at the tolerance, which would take the midpoints the short way, through its ends.)
  const own = skin === 'bulge' ? spline([0, 10].map((x) => [[x, 4.9, -8], [x, 5.05, 10], [x, 5.2, -8]]), 1, 2)
    : skin === 'clamp' ? spline([0, 10].map((x) => [[x, yAt(0), 0], [x, yAt(1), 0]]), 1, 1) : upper;
  // (The clamp's sides' p-curves, by their lines' parameter from x = 10 to 0: u = 1 - t / 10.)
  const pc = (v: number) => skin === 'clamp' ? b.addCurve({ kind: 'line', point: [1, v], direction: [-1, 0],
    magnitude: 0.1 }) : undefined;
  const sliver = loop([use(e13, 'reversed', pc(1.004)), use(e15), use(e16, 'forward', pc(0.998)), use(e17)]);
  if (item) {
    b.addItem({ kind: 'face', ref: b.addFace({ surface: own, sameSense: true, id: 2, loops: sliver }), id: 2 });
    return b.finish();
  }
  const face = (id: number, loops: ReturnType<typeof loop>, surface = plane) => ({ face: b.addFace({ surface,
    sameSense: true, id, loops }), sense: true });
  const faces = alone ? [face(2, sliver, own)] : [face(1, loop([use(e11), use(e12), use(e13), use(e14)])),
    face(2, sliver, own), face(3, loop([use(e16, 'reversed'), use(e18), use(e19), use(e20)]), upper)];
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open', faces }),
    sense: true }] }) });
  return b.finish();
}

/** The faces collapseSlivers removes (ids). */
const taken = (d: BrepData) => collapseSlivers(module, d)?.slivers.map((x) => x.face) ?? [];
const errors = (d: BrepData) => validateBrep(d).filter((x) => x.severity === 'error').map((x) => x.message);
const ids = (xs: ArrayLike<number>) => Array.from(xs).sort((a, b) => a - b);

/** Each loop running end to end (each coedge's end its next's start). */
function chained(d: BrepData): boolean {
  for (let l = 0; l < d.loop.kind.length; l++) {
    const ends: [number, number][] = [];
    for (let c = d.loop.first[l]!; c < d.loop.first[l]! + d.loop.count[l]!; c++) {
      const e = d.coedge.edge[c]!, rev = d.coedge.orientation[c] !== 0;
      ends.push(rev ? [d.edge.end[e]!, d.edge.start[e]!] : [d.edge.start[e]!, d.edge.end[e]!]);
    }
    for (let k = 0; k < ends.length; k++) if (ends[k]![1] !== ends[(k + 1) % ends.length]![0]) return false;
  }
  return true;
}

test('sliverCollapse: a strip 0.1 wide at a tolerance of 0.2 removed, its sides one edge its neighbours share, its '
  + 'ends\' vertices merged into the kept side\'s', () => {
  const d = strip(), r = collapseSlivers(module, d)!;
  assert.ok(r, 'collapsed');
  const m = r.model;
  assert.deepEqual(errors(m), []);
  assert.ok(chained(m), 'every loop closed');
  assert.deepEqual(ids(m.face.id), [1, 3]);
  assert.deepEqual(ids(m.edge.id), [11, 12, 13, 14, 18, 19, 20], 'the upper side and the ends dropped');
  assert.deepEqual(ids(m.vertex.id), [1, 2, 3, 4, 7, 8], 'Q2 and Q3 merged into P2 and P3');
  // Each neighbour keeps its four edges, face 3 the kept side in place of the dropped one.
  const loopEdges = (f: number) => {
    const l = m.face.firstLoop[f]!;
    return Array.from({ length: m.loop.count[l]! }, (_, k) => m.edge.id[m.coedge.edge[m.loop.first[l]! + k]!]!);
  };
  assert.deepEqual([loopEdges(0), loopEdges(1)].map(ids), [[11, 12, 13, 14], [13, 18, 19, 20]]);
  // Face 3 runs along the kept side (13) the other way from face 1, from P3 to P2.
  const e13 = [...m.edge.id].indexOf(13);
  const uses = [...m.coedge.edge].flatMap((e, c) => e === e13 ? [m.coedge.orientation[c]!] : []);
  assert.deepEqual(uses.sort(), [0, 1], 'used twice, each way');
  const s = r.slivers[0]!;
  assert.deepEqual([r.slivers.length, s.face, s.sides, ids(s.ends)], [1, 2, [13, 16], [15, 17]]);
  assert.ok(Math.abs(s.width - 0.1) < 1e-9 && Math.abs(s.length - 10) < 1e-9, `${s.width} ${s.length}`);
  assert.ok(Math.abs(s.moved - 0.1) < 1e-9, `${s.moved}`);
  assert.equal(s.tolerance, 0.2);
  assert.ok(Number.isNaN(s.grown), 'the tolerance covers it');
  // The merged vertices' tolerances reach the points they stand for.
  for (const v of [2, 3]) assert.ok(m.vertex.tolerance[v]! >= 0.1 + 0.2 - 1e-12, `${m.vertex.tolerance[v]}`);
  assert.deepEqual([...r.faceFrom], [0, 2]);
});

test('sliverCollapse: a strip wider than the tolerance, or with a side not within it, left', () => {
  assert.deepEqual(taken(strip({ width: 0.25 })), []);
  // Q3 at x = 0.5: the upper side's start 0.5 from the lower's end (the end chain 0.5 long, past the tolerance).
  assert.deepEqual(taken(strip({ slant: 0.5 })), []);
  // Under a tolerance of 2, 1.5 wide and 10 long: narrow enough, but not LONG x as long as wide.
  assert.ok(10 < LONG * 1.5 && 10 >= LONG * 0.1);
  assert.deepEqual(taken(strip({ tol: 2, width: 1.5, top: 10 })), []);
});

test('sliverCollapse: a side running on past the other\'s end beside an end measured across the face (to the end), '
  + 'the kept side\'s tolerance grown to the dropped side\'s distance from it', () => {
  const r = collapseSlivers(module, strip({ overhang: 0.18 }))!;
  assert.ok(r, 'collapsed');
  const s = r.slivers[0]!;
  assert.ok(s.width < 0.2, `${s.width}`);
  // Kept 13 (the lower side), its tolerance 1.1 x the overhang's distance from it, hypot(0.18, 0.1).
  assert.deepEqual(s.sides, [13, 16]);
  assert.ok(Math.abs(s.grown - GROWTH * Math.hypot(0.18, 0.1)) < 1e-9, `${s.grown}`);
});

test('sliverCollapse: the kept side\'s tolerance grown where the dropped side lies past its own', () => {
  // Uncertainty 0.2, the strip 0.19 wide: GROWTH x 0.19 = 0.209.
  const r = collapseSlivers(module, strip({ width: 0.19 }))!;
  assert.ok(Math.abs(r.slivers[0]!.grown - 1.1 * 0.19) < 1e-9, `${r.slivers[0]!.grown}`);
  const m = r.model;
  assert.ok(Math.abs(m.edge.tolerance[[...m.edge.id].indexOf(13)]! - 1.1 * 0.19) < 1e-9);
});

test('sliverCollapse: refused where a remaining edge at a merged vertex is short against the move, where it\'s its '
  + 'shell\'s only face, and where an item names it', () => {
  // Face 3 0.3 tall: its sides 0.3 long, the move 0.1 past MOVE_PART of that.
  assert.ok(0.1 > MOVE_PART * 0.3 && 0.1 <= MOVE_PART * 5);
  assert.deepEqual(taken(strip({ top: 0.3 })), []);
  assert.deepEqual(taken(strip({ alone: true })), []);
  assert.deepEqual(taken(strip({ item: true })), []);
});

test('sliverCollapse in healPart: off by default; on, said per face, the model valid; healed again with its '
  + 'analysis or as a fresh source, nothing more', async () => {
  const d = strip(), on = { fixes: { sliverCollapse: true } };
  const off = await healPart(d, {}, module);
  assert.equal(off.model.face.id.length, 3);
  assert.ok(!off.diagnostics.some((x) => x.message.startsWith('sliverCollapse')));
  const r = await healPart(d, on, module);
  assert.deepEqual(ids(r.model.face.id), [1, 3]);
  assert.deepEqual(errors(r.model), []);
  const said = r.diagnostics.filter((x) => x.message.startsWith('sliverCollapse'));
  assert.equal(said.length, 1);
  assert.match(said[0]!.message, /^sliverCollapse: face #2 removed \(10\.0 mm long, 0\.10 mm wide at most, its /);
  const again = await healPart(r.model, on, module, undefined, r.analysis);
  assert.equal(again.changed, false);
  assert.deepEqual(again.diagnostics, []);
  const fresh = await healPart(r.model, on, module);
  assert.deepEqual(new Uint8Array(fresh.model.buffer), new Uint8Array(r.model.buffer));
  // Off again on the healed model with its analysis: the source as it was.
  const back = await healPart(r.model, {}, module, undefined, r.analysis);
  assert.deepEqual(new Uint8Array(back.model.buffer), new Uint8Array(off.model.buffer));
});

test('sliverCollapse: a strip whose upper side\'s curve runs on 1 mm past its vertex left (its points measured too)',
  () => {
  assert.deepEqual(taken(strip({ overhang: 1 })), []);
});

test('sliverCollapse: a strip whose surface rises 1 mm between its sides left; one whose sides\' p-curves straddle its '
  + 'surface\'s domain\'s end measured midway at the end, and taken', () => {
  assert.deepEqual(taken(strip({ skin: 'bulge' })), []);
  const r = collapseSlivers(module, strip({ skin: 'clamp' }));
  assert.deepEqual(r?.slivers.map((x) => x.face), [2]);
});

test('sliverCollapse: the kept side the one on the dropped side\'s other faces\' surfaces', () => {
  // The strip and face 3 tilted about the lower side (on both planes); the upper side 0.05 above face 1's.
  const r = collapseSlivers(module, strip({ tilt: 0.5 }))!;
  assert.deepEqual(r.slivers[0]!.sides, [13, 16]);
});

test('sliverCollapse: refused where a face around it would cross itself in (u, v), said in healPart', async () => {
  const on = { fixes: { sliverCollapse: true } }, r = await healPart(strip({ cross: true }), on, module);
  assert.equal(r.model.face.id.length, 3);
  assert.ok(r.diagnostics.some((x) => x.severity === 'info'
    && x.message === 'sliverCollapse: face #2 left (face #3 would cross itself in (u, v))'),
    r.diagnostics.map((x) => x.message).join(' // '));
});
