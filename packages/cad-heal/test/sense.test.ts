import assert from 'node:assert/strict';
import test from 'node:test';
import { BrepBuilder, type BrepData, rowCount, validateBrep } from '@ncotb/cad-brep';
import { Geometry, init } from '@ncotb/cad-geom';
import { healPart } from '../src/index.ts';
import { faceWinding, senseLoops } from '../src/fix/sense.ts';
import { cylinderSide, line2 } from './models.ts';

const module = await init();
const on = { fixes: { loopSense: true } };

/**
 * Half the cylinder r 5 about z, z 0 to 10, the side y >= 0 (face 1, u 0 to pi): its loop the bottom arc A (5, 0, 0)
 * to B (-5, 0, 0) on the circle at z = 0 (edge 11), the line up to C (-5, 0, 10) (12), the top arc to D (5, 0, 10)
 * (13), the line down to A (14). `wrong`: the bottom arc's sense turned, so it runs through y < 0 (Checking_Fixture
 * #8400's). `topFree`: the top arc this face's alone too; else face 2, the half disk at z = 10 (its diameter 15),
 * shares it. `pcurve`: the bottom arc's use given the p-curve u = t, v = 0 (exact on the whole circle).
 */
function halfCylinder({ wrong = false, topFree = false, pcurve = false } = {}): BrepData {
  const b = new BrepBuilder({ uncertainty: 0.01 });
  const cyl = b.addSurface({ kind: 'cylinder', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] },
    radius: 5 });
  const v = (p: number[], id: number) => b.addVertex({ point: p, id });
  const A = v([5, 0, 0], 1), B = v([-5, 0, 0], 2), C = v([-5, 0, 10], 3), D = v([5, 0, 10], 4);
  const circle = (z: number) => b.addCurve({ kind: 'circle', position: { origin: [0, 0, z], axis: [0, 0, 1],
    xDir: [1, 0, 0] }, radius: 5 });
  const line = (p: number[], d: number[]) => b.addCurve({ kind: 'line', point: p, direction: d, magnitude: 1 });
  const e11 = b.addEdge({ curve: circle(0), start: A, end: B, sameSense: !wrong, id: 11 });
  const e12 = b.addEdge({ curve: line([-5, 0, 0], [0, 0, 1]), start: B, end: C, sameSense: true, range: [0, 10],
    id: 12 });
  const e13 = b.addEdge({ curve: circle(10), start: C, end: D, sameSense: false, id: 13 });
  const e14 = b.addEdge({ curve: line([5, 0, 10], [0, 0, -1]), start: D, end: A, sameSense: true, range: [0, 10],
    id: 14 });
  const use = (edge: number, orientation: 'forward' | 'reversed' = 'forward') => ({ edge, orientation });
  const faces = [{ face: b.addFace({ surface: cyl, sameSense: true, id: 1, loops: [{ kind: 'edge', bound: 'outer',
    coedges: [{ ...use(e11), ...pcurve && { pcurve: b.addCurve({ kind: 'line', point: [0, 0], direction: [1, 0],
      magnitude: 1 }) } }, use(e12), use(e13), use(e14)] }] }), sense: true }];
  if (!topFree) {
    const plane = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 10], axis: [0, 0, 1], xDir: [1, 0, 0] } });
    const e15 = b.addEdge({ curve: line([5, 0, 10], [-1, 0, 0]), start: D, end: C, sameSense: true, range: [0, 10],
      id: 15 });
    faces.push({ face: b.addFace({ surface: plane, sameSense: true, id: 2, loops: [{ kind: 'edge', bound: 'outer',
      coedges: [use(e13, 'reversed'), use(e15, 'reversed')] }] }), sense: true });
  }
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open', faces }),
    sense: true }] }) });
  return b.finish();
}

/**
 * The sphere r 10 about the origin cut at latitude -0.2: face 1 the south cap, its loop the latitude circle (edge 21,
 * closed at V0 (10 cos 0.2, 0, -10 sin 0.2)) and the seam (edge 22, the meridian at u = 0 from the south pole up to
 * V0) used down and up; face 2 the rest, its loop the circle alone (W 1, the north pole on its side). `wrong`: the
 * cap's loop as ec_turbine-A #11034's, the circle running +u after the seam (W 2); else the circle -u then the seam
 * down and up. `free`: face 2 left out, so the circle is the cap's alone.
 */
function sphereCap({ wrong = false, free = false } = {}): BrepData {
  const b = new BrepBuilder({ uncertainty: 0.01 });
  const sphere = b.addSurface({ kind: 'sphere', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] },
    radius: 10 });
  const c = Math.cos(0.2), s = Math.sin(0.2);
  const V0 = b.addVertex({ point: [10 * c, 0, -10 * s], id: 1 }), S = b.addVertex({ point: [0, 0, -10], id: 2 });
  const lat = b.addEdge({ curve: b.addCurve({ kind: 'circle', position: { origin: [0, 0, -10 * s], axis: [0, 0, 1],
    xDir: [1, 0, 0] }, radius: 10 * c }), start: V0, end: V0, sameSense: true, range: [0, 2 * Math.PI], id: 21 });
  // (The meridian in the plane y = 0: (10 cos t, 0, 10 sin t), its axis -y; from the pole, t = -pi/2, up to V0.)
  const seam = b.addEdge({ curve: b.addCurve({ kind: 'circle', position: { origin: [0, 0, 0], axis: [0, -1, 0],
    xDir: [1, 0, 0] }, radius: 10 }), start: S, end: V0, sameSense: true, range: [-Math.PI / 2, -0.2], id: 22 });
  const use = (edge: number, orientation: 'forward' | 'reversed' = 'forward') => ({ edge, orientation });
  const coedges = wrong ? [use(seam, 'reversed'), use(seam), use(lat)]
    : [use(lat, 'reversed'), use(seam, 'reversed'), use(seam)];
  const faces = [{ face: b.addFace({ surface: sphere, sameSense: true, id: 1, loops: [{ kind: 'edge', bound: 'outer',
    coedges }] }), sense: true }];
  if (!free) {
    faces.push({ face: b.addFace({ surface: sphere, sameSense: true, id: 2, loops: [{ kind: 'edge', bound: 'outer',
      coedges: [use(lat)] }] }), sense: true });
  }
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open', faces }),
    sense: true }] }) });
  return b.finish();
}

/**
 * Half the cone about z with apex at the origin, semi-angle 45 deg, r 5 at z = 5 (its origin there): the face y >= 0,
 * its loop the line from the apex to (5, 0, 5), the arc over to (-5, 0, 5), the line back down to the apex.
 */
function halfCone(): BrepData {
  const b = new BrepBuilder({ uncertainty: 0.01 });
  const cone = b.addSurface({ kind: 'cone', position: { origin: [0, 0, 5], axis: [0, 0, 1], xDir: [1, 0, 0] },
    radius: 5, semiAngle: Math.PI / 4 });
  const O = b.addVertex({ point: [0, 0, 0], id: 1 }), A = b.addVertex({ point: [5, 0, 5], id: 2 });
  const B = b.addVertex({ point: [-5, 0, 5], id: 3 }), r2 = Math.SQRT1_2;
  const up = b.addEdge({ curve: b.addCurve({ kind: 'line', point: [0, 0, 0], direction: [r2, 0, r2], magnitude: 1 }),
    start: O, end: A, sameSense: true, range: [0, 5 * Math.SQRT2], id: 11 });
  const arc = b.addEdge({ curve: b.addCurve({ kind: 'circle', position: { origin: [0, 0, 5], axis: [0, 0, 1],
    xDir: [1, 0, 0] }, radius: 5 }), start: A, end: B, sameSense: true, id: 12 });
  const down = b.addEdge({ curve: b.addCurve({ kind: 'line', point: [-5, 0, 5], direction: [r2, 0, -r2],
    magnitude: 1 }), start: B, end: O, sameSense: true, range: [0, 5 * Math.SQRT2], id: 13 });
  const use = (edge: number) => ({ edge, orientation: 'forward' as const });
  b.addItem({ kind: 'face', ref: b.addFace({ surface: cone, sameSense: true, id: 1, loops: [{ kind: 'edge',
    bound: 'outer', coedges: [use(up), use(arc), use(down)] }] }), id: 1 });
  return b.finish();
}

/** Half the sphere r 10 bounded by the whole meridian in the plane x = 0 (one closed edge, through both poles). */
function hemisphere(): BrepData {
  const b = new BrepBuilder({ uncertainty: 0.01 });
  const sphere = b.addSurface({ kind: 'sphere', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] },
    radius: 10 });
  const V = b.addVertex({ point: [0, 10, 0], id: 1 });
  const e = b.addEdge({ curve: b.addCurve({ kind: 'circle', position: { origin: [0, 0, 0], axis: [1, 0, 0],
    xDir: [0, 1, 0] }, radius: 10 }), start: V, end: V, sameSense: true, range: [0, 2 * Math.PI], id: 11 });
  b.addItem({ kind: 'face', ref: b.addFace({ surface: sphere, sameSense: true, id: 1, loops: [{ kind: 'edge',
    bound: 'outer', coedges: [{ edge: e, orientation: 'forward' }] }] }), id: 1 });
  return b.finish();
}

const said = (r: { diagnostics: { message: string }[] }) => r.diagnostics.filter((x) =>
  x.message.startsWith('loopSense')).map((x) => x.message);
const winding = (d: BrepData, id: number) => {
  using g = new Geometry(module, new Uint8Array(d.buffer));
  return faceWinding(g, d, [...d.face.id].indexOf(id))!.w;
};

test('the windings: 0 for a half cylinder, -1 with its bottom arc the other way; 1 for a cap round its pole, 2 for '
  + 'ec_turbine-A\'s', () => {
  assert.ok(Math.abs(winding(halfCylinder(), 1)) < 1e-9);
  assert.ok(Math.abs(Math.abs(winding(halfCylinder({ wrong: true }), 1)) - 1) < 1e-9);
  assert.ok(Math.abs(winding(sphereCap(), 1)) < 1e-9, 'a cap with its seam: along the pole');
  assert.ok(Math.abs(winding(sphereCap(), 2) - 1) < 1e-9, 'the rest: once round, its pole on its side');
  assert.ok(Math.abs(winding(sphereCap({ wrong: true }), 1) - 2) < 1e-9);
  // (A half cone: once round, the step along its apex counted as it is, half a period; rounded it would cancel.)
  assert.ok(Math.abs(winding(halfCone(), 1) - 1) < 1e-9, 'a half cone: along its apex');
  assert.equal(senseLoops(module, halfCone()), undefined);
  using g = new Geometry(module, new Uint8Array(hemisphere().buffer));
  assert.equal(faceWinding(g, hemisphere(), 0), undefined, 'a meridian through the poles: not told');
});

test('a free arc the wrong way round: taken the other way, its sense turned', async () => {
  const d = halfCylinder({ wrong: true });
  const r = await healPart(d, on, module);
  assert.deepEqual(said(r), ['loopSense: face #1\'s loops wound -1.00 times round its surface\'s period, bounding '
    + 'no region: edge #11 taken the other way round its curve']);
  const e = [...r.model.edge.id].indexOf(11);
  assert.equal(r.model.edge.sameSense[e], 1);
  assert.ok(Math.abs(winding(r.model, 1)) < 1e-9);
  assert.deepEqual(validateBrep(r.model).filter((x) => x.severity === 'error'), []);
  // With a p-curve on its use, mended as well.
  const p = await healPart(halfCylinder({ wrong: true, pcurve: true }), on, module);
  assert.match(said(p)[0]!, /edge #11 taken the other way round its curve/);
  assert.ok(Math.abs(winding(p.model, 1)) < 1e-9);
  // On by default; and given back as healing the source so gives, healed again with it off.
  assert.deepEqual(said(await healPart(d, {}, module)), said(r));
  const off = { fixes: { loopSense: false } };
  const again = await healPart(r.model, off, module, undefined, r.analysis);
  assert.deepEqual(new Uint8Array(again.model.buffer), new Uint8Array((await healPart(d, off, module)).model.buffer));
});

test('a cap\'s loop running the wrong way round its pole: left, said (loop or face, not this fix\'s)', async () => {
  const r = await healPart(sphereCap({ wrong: true }), on, module);
  assert.deepEqual(said(r), ['loopSense: face #1 left (no edge of it alone on a closed curve makes it bound a region '
    + 'taken the other way)']);
  // Its circle the cap's alone: a closed edge has no other arc, so still left.
  assert.deepEqual(senseLoops(module, sphereCap({ wrong: true, free: true }))!.refused.map((x) => x.face), [1]);
});

test('left: faces that bound a region, and a face two changes would each mend', async () => {
  for (const d of [halfCylinder(), sphereCap(), halfCylinder({ topFree: true })]) {
    assert.equal(senseLoops(module, d), undefined);
  }
  // A whole cylinder's side whose bottom p-curve runs in another parameter than its circle (u = 2 pi s, s in
  // [0, 1]): its (u, v) off its edge, not told (pcurveReparam's to mend), though read so it would wind 2 pi times.
  const side = cylinderSide({ bottom: { pcurve: line2([0, 0], [1, 0], 2 * Math.PI), range: [0, 1] } }).finish();
  using g = new Geometry(module, new Uint8Array(side.buffer));
  assert.equal(faceWinding(g, side, 0), undefined);
  assert.equal(senseLoops(module, side), undefined);
  // Both arcs free: taking either the other way round mends it (the other half of the cylinder, or this one).
  const r = senseLoops(module, halfCylinder({ wrong: true, topFree: true }))!;
  assert.deepEqual(r.sensed, []);
  assert.deepEqual(r.refused, [{ face: 1, why: '2 edges each make it bound a region taken the other way' }]);
  assert.equal(rowCount(r.model, 'edge'), 4);
  assert.deepEqual(said(await healPart(halfCylinder({ wrong: true, topFree: true }), on, module)),
    ['loopSense: face #1 left (2 edges each make it bound a region taken the other way)']);
});
