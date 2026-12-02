import assert from 'node:assert/strict';
import test from 'node:test';
import { BrepBuilder, type BrepData, validateBrep } from '@ncotb/cad-brep';
import { init } from '@ncotb/cad-geom';
import { healPart } from '../src/index.ts';
import { closeAtPoles } from '../src/fix/close.ts';

const module = await init();

/**
 * Two faces (ids 1, 2) on the sphere of radius 10 about the origin, each a half of the cap about its north pole cut
 * along y = 0, each loop one use of a half circle at the polar angle `theta` (0.08 rad: its points 0.8 mm from the
 * pole) between V1 = (r, 0, z) and V2 = (-r, 0, z) (ids 1, 2): face 1's through +y (edge 11), face 2's through -y
 * (edge 12), so each face's loop is open, its closure across the pole missing; and face 3 (id 3) the rest of the
 * sphere, bounded by both edges used back, its south pole a natural one, all one shell (`rest` false: without it, the
 * halves two shells sharing no edge). Uncertainty `tol` (1 mm by default); edge tolerances not given, vertices'
 * `vertexTol` (not given by default). `closed`: face 1's edge a whole circle from V1 back to V1 instead (a loop
 * that's closed), alone. `tilt`: the circle's plane turned about y by that angle (rad), V1 then nearer the pole than
 * V2. `flip`: edge 11 from V2 to V1 against its curve, face 1 using it reversed (the same loop).
 */
function halfCaps({ tol = 1, theta = 0.08, closed = false, rest = true, tilt = 0, flip = false,
  vertexTol = undefined as number | undefined } = {}): BrepData {
  const b = new BrepBuilder({ uncertainty: tol });
  const R = 10, rho = R * Math.sin(theta), h = R * Math.cos(theta);
  const n = [Math.sin(tilt), 0, Math.cos(tilt)], u = [Math.cos(tilt), 0, -Math.sin(tilt)];
  const C = n.map((x) => h * x) as [number, number, number];
  const sphere = b.addSurface({ kind: 'sphere', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] },
    radius: R });
  const circle = b.addCurve({ kind: 'circle', position: { origin: C, axis: n as [number, number, number],
    xDir: u as [number, number, number] }, radius: rho });
  const at = (s: number) => C.map((x, k) => x + s * rho * u[k]!) as [number, number, number];
  const V1 = b.addVertex({ point: at(1), id: 1, tolerance: vertexTol });
  const V2 = b.addVertex({ point: at(-1), id: 2, tolerance: vertexTol });
  const e1 = b.addEdge({ curve: circle, range: [0, closed ? 2 * Math.PI : Math.PI], start: flip ? V2 : V1,
    end: closed ? V1 : flip ? V1 : V2, sameSense: !flip, id: 11 });
  const e2 = b.addEdge({ curve: circle, range: [Math.PI, 2 * Math.PI], start: V2, end: V1, sameSense: true, id: 12 });
  // (Seen from outside the sphere above the pole, each loop counterclockwise about the region nearer the pole.)
  const face = (e: number, id: number, orientation: 'forward' | 'reversed') => b.addFace({ surface: sphere,
    sameSense: true, id, loops: [{ kind: 'edge', bound: 'outer', coedges: [{ edge: e, orientation }] }] });
  const faces = [{ face: face(e1, 1, flip ? 'reversed' : 'forward'), sense: true },
    ...closed ? [] : [{ face: face(e2, 2, 'forward'), sense: true }]];
  if (rest && !closed) {
    faces.push({ face: b.addFace({ surface: sphere, sameSense: true, id: 3, loops: [{ kind: 'edge', bound: 'outer',
      coedges: [{ edge: e2, orientation: 'reversed' }, { edge: e1, orientation: flip ? 'forward' : 'reversed' }] }] }),
      sense: true });
  }
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open', faces }),
    sense: true }] }) });
  return b.finish();
}

const errors = (d: BrepData) => validateBrep(d).filter((x) => x.severity === 'error').map((x) => x.message);
const rows = (xs: ArrayLike<number>, id: number) => Array.from(xs).flatMap((x, i) => x === id ? [i] : []);

/** Face id's loop as [edge row, start vertex row, end vertex row] per coedge, as it runs. */
function loopOf(d: BrepData, id: number): [number, number, number][] {
  const f = rows(d.face.id, id)[0]!, l = d.face.firstLoop[f]!, out: [number, number, number][] = [];
  for (let c = d.loop.first[l]!; c < d.loop.first[l]! + d.loop.count[l]!; c++) {
    const e = d.coedge.edge[c]!, rev = d.coedge.orientation[c] !== 0;
    out.push([e, rev ? d.edge.end[e]! : d.edge.start[e]!, rev ? d.edge.start[e]! : d.edge.end[e]!]);
  }
  return out;
}

test('poleClose: two half-caps open at a pole closed through it, sharing the pole\'s vertex and both lines', () => {
  const d = halfCaps();
  // (The validator sees each loop open: its one coedge ends where it doesn't start.)
  assert.deepEqual(errors(d), ['loop 0: coedge 0 ends at vertex 1, the next starts at 0',
    'loop 1: coedge 1 ends at vertex 0, the next starts at 1']);
  const r = closeAtPoles(module, d)!;
  assert.ok(r, 'found');
  assert.deepEqual(r.closed.map((c) => [c.face, c.edge]), [[1, 11], [2, 12]]);
  // (2 R sin(theta / 2), the chord from the pole.)
  for (const c of r.closed) for (const x of c.distances) assert.ok(Math.abs(x - 20 * Math.sin(0.04)) < 1e-9, `${x}`);
  // (Each line a chord of 0.8 mm on a sphere of 10: it sags d^2 / 8R, about 0.008 mm, at its middle.)
  for (const c of r.closed) for (const x of c.offSurface) assert.ok(x > 0.007 && x < 0.0085, `off ${x}`);
  const m = r.model;
  assert.deepEqual(errors(m), []);
  // One new vertex, at the pole; two new edges, lines, each used once each way.
  assert.equal(m.vertex.id.length, 3);
  const P = 2;
  assert.ok(Math.hypot(m.vertex.point[3 * P]!, m.vertex.point[3 * P + 1]!, m.vertex.point[3 * P + 2]! - 10) < 1e-9);
  assert.equal(r.vertexFrom[P], -1);
  assert.equal(m.edge.id.length, 4);
  for (const e of [2, 3]) {
    assert.equal(m.curve.kind[m.edge.curve[e]!], 1, `edge row ${e} a line`);
    assert.equal(m.curve.dim[m.edge.curve[e]!], 3);
    const uses = rows(m.coedge.edge, e);
    assert.equal(uses.length, 2, `edge row ${e} used twice`);
    assert.notEqual(m.coedge.orientation[uses[0]!], m.coedge.orientation[uses[1]!], `edge row ${e} once each way`);
  }
  // Each face's loop: its half circle, then to the pole and back, running end to end.
  for (const id of [1, 2]) {
    const L = loopOf(m, id);
    assert.equal(L.length, 3, `face ${id}`);
    for (let k = 0; k < 3; k++) assert.equal(L[k]![2], L[(k + 1) % 3]![1], `face ${id} chained at ${k}`);
    assert.equal(L[1]![2], P, `face ${id} through the pole`);
  }
});

test('poleClose: halves in two shells closed through one pole vertex, each with lines of its own', () => {
  const r = closeAtPoles(module, halfCaps({ rest: false }))!;
  assert.ok(r, 'found');
  assert.equal(r.closed.length, 2);
  const m = r.model;
  // (Two shells sharing an edge would be one.)
  assert.deepEqual(errors(m), []);
  assert.equal(m.shell.id.length, 2);
  assert.equal(m.vertex.id.length, 3);
  assert.equal(m.edge.id.length, 6);
  for (let e = 2; e < 6; e++) assert.equal(rows(m.coedge.edge, e).length, 1, `edge row ${e} used once`);
});

test('poleClose: a use run against its edge, and the vertices\' tolerance past the part\'s, closed', () => {
  const r = closeAtPoles(module, halfCaps({ flip: true }))!;
  assert.ok(r, 'flipped');
  assert.equal(r.closed.length, 2);
  assert.deepEqual(errors(r.model), []);
  for (const id of [1, 2]) {
    const L = loopOf(r.model, id);
    assert.equal(L.length, 3, `face ${id}`);
    for (let k = 0; k < 3; k++) assert.equal(L[k]![2], L[(k + 1) % 3]![1], `face ${id} chained at ${k}`);
  }
  // (0.8 mm from the pole: past the part's 0.5, within the vertices' 1.)
  assert.equal(closeAtPoles(module, halfCaps({ tol: 0.5 })), undefined, 'past the part\'s');
  const v = closeAtPoles(module, halfCaps({ tol: 0.5, vertexTol: 1 }))!;
  assert.ok(v, 'within the vertices\'');
  assert.deepEqual(v.closed.map((c) => c.tolerance), [1, 1]);
});

test('poleClose: one end within the tolerance of the pole and one past it, left', () => {
  // (Tilted by 0.03: V1 at the polar angle 0.05, 0.5 mm from the pole, V2 at 0.11, 1.1 mm.)
  const d = halfCaps({ tilt: 0.03 });
  assert.deepEqual(errors(d).filter((x) => !x.includes('ends at vertex')), []);
  assert.equal(closeAtPoles(module, d), undefined);
  assert.ok(closeAtPoles(module, halfCaps({ tilt: 0.03, tol: 1.2 })), 'both within 1.2');
});

test('poleClose: ends farther from the pole than the tolerance, and a loop already closed, left as they are', () => {
  assert.equal(closeAtPoles(module, halfCaps({ tol: 0.1 })), undefined, 'past the tolerance');
  assert.equal(closeAtPoles(module, halfCaps({ closed: true })), undefined, 'closed');
});

test('poleClose in healPart: its diagnostic, its switch, the lines\' tolerances measured, healing again', async () => {
  const d = halfCaps();
  const r = await healPart(d, {}, module);
  const said = r.diagnostics.filter((x) => x.message.startsWith('poleClose'));
  assert.equal(said.length, 1);
  assert.equal(said[0]!.severity, 'warning');
  assert.match(said[0]!.message, /^poleClose: 2 faces whose one loop was left open at a pole closed through it/);
  assert.equal(loopOf(r.model, 1).length, 3);
  // The lines run off the sphere by its sagitta over them, within the tolerance: nothing to grow past 1 mm.
  for (let e = 0; e < r.model.edge.id.length; e++) {
    const t = r.model.edge.tolerance[e]!;
    assert.ok(!(t > 1), `edge row ${e}'s tolerance ${t}`);
  }
  const off = await healPart(d, { fixes: { poleClose: false } }, module);
  assert.equal(off.diagnostics.find((x) => x.message.startsWith('poleClose')), undefined);
  assert.equal(loopOf(off.model, 1).length, 1);
  const again = await healPart(r.model, {}, module, undefined, r.analysis);
  assert.equal(again.changed, false);
  const back = await healPart(r.model, { fixes: { poleClose: false } }, module, undefined, r.analysis);
  assert.equal(loopOf(back.model, 1).length, 1);
});
