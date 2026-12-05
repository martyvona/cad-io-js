import assert from 'node:assert/strict';
import test from 'node:test';
import { BrepBuilder, type BrepData, openAnalysis, rowCount, validateBrep } from '@ncotb/cad-brep';
import { Geometry, init } from '@ncotb/cad-geom';
import { healPart } from '../src/index.ts';
import { faceBounds, faceWinding, senseLoops } from '../src/fix/sense.ts';
import { type FaceMeasure, init as initOracle } from '@ncotb/cad-oracle';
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

test('a cap\'s loop running the wrong way round its pole: no edge to take the other way; its loop reversed, as no '
  + 'neighbour can say (the rest of the sphere winds)', async () => {
  const r = await healPart(sphereCap({ wrong: true }), on, module);
  assert.deepEqual(said(r), ['loopSense: face #1 left (no edge of it alone on a closed curve makes it bound a region '
    + 'taken the other way)', 'loopSense: 1 face whose loops ran against its sense (a seam use\'s side or a jump '
    + 'along a pole line, cad-geom\'s loopSense) settled by its neighbours; loops reversed, the sense kept (the '
    + 'neighbours agreeing with it, or none to tell: #1): #1']);
  // As the cap built right: the circle backwards, then the seam down and up (rows rotated: the loop's start moves).
  const uses = (d: BrepData) => {
    const f = [...d.face.id].indexOf(1), l = d.face.firstLoop[f]!;
    return Array.from({ length: d.loop.count[l]! }, (_, k) => d.loop.first[l]! + k)
      .map((c) => `${d.edge.id[d.coedge.edge[c]!]}${d.coedge.orientation[c] ? '-' : '+'}`);
  };
  assert.deepEqual(uses(r.model), ['21-', '22-', '22+']);
  assert.deepEqual(uses(sphereCap()), ['21-', '22-', '22+']);
  assert.equal(r.analysis!.face.turned[[...r.model.face.id].indexOf(1)], 4);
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

/**
 * A can: the cylinder r 2 about z from z = 0 to 5 (face 1: the bottom circle (edge 11) forward, the seam (13) up at
 * u = 2 pi, the top circle (12) back, the seam down at u = 0), the top disk (face 2, the plane z = 5 facing +z, the top
 * circle forward) and the bottom disk (face 3, the plane z = 0 facing -z, the bottom circle back), a solid's closed
 * shell, every face's loops with its sense. `side`: the side's sense flipped ('sense'), its loop reversed ('loops'),
 * both; `bottom`: the bottom disk turned whole (sense and loop: its own loop with its sense, the shell's edge used
 * twice the same way); `alone`: the side alone in a sheet. `dome`: the top a hemisphere (face 2, the sphere r 2 about
 * (0, 0, 5): the top circle forward, then the meridian in y = 0 (edge 14) up to the pole and back down, as
 * ec_turbine-A #11034's cap), its loop reversed where `dome` is 'loops'.
 */
function can({ side = 'none', bottom = false, alone = false, dome = 'none' }: { side?: 'none' | 'sense' | 'loops'
  | 'both'; bottom?: boolean; alone?: boolean; dome?: 'none' | 'built' | 'loops' } = {}): BrepData {
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  const axis = (z: number) => ({ origin: [0, 0, z], axis: [0, 0, 1], xDir: [1, 0, 0] });
  const v0 = b.addVertex({ point: [2, 0, 0], id: 1 }), v1 = b.addVertex({ point: [2, 0, 5], id: 2 });
  const circle = (z: number) => b.addCurve({ kind: 'circle', position: axis(z), radius: 2 });
  const e11 = b.addEdge({ curve: circle(0), start: v0, end: v0, sameSense: true, range: [0, 2 * Math.PI], id: 11 });
  const e12 = b.addEdge({ curve: circle(5), start: v1, end: v1, sameSense: true, range: [0, 2 * Math.PI], id: 12 });
  const e13 = b.addEdge({ curve: b.addCurve({ kind: 'line', point: [2, 0, 0], direction: [0, 0, 1], magnitude: 1 }),
    start: v0, end: v1, sameSense: true, range: [0, 5], id: 13 });
  const use = (edge: number, o: 'forward' | 'reversed') => ({ edge, orientation: o });
  const flip = (o: 'forward' | 'reversed') => o === 'forward' ? 'reversed' as const : 'forward' as const;
  let uses = [use(e11, 'forward'), use(e13, 'forward'), use(e12, 'reversed'), use(e13, 'reversed')];
  if (side === 'loops' || side === 'both') uses = uses.reverse().map((u) => use(u.edge, flip(u.orientation)));
  const faces = [{ face: b.addFace({ surface: b.addSurface({ kind: 'cylinder', position: axis(0), radius: 2 }),
    sameSense: side !== 'sense' && side !== 'both', id: 1, loops: [{ kind: 'edge', bound: 'outer', coedges: uses }] }),
  sense: true }];
  if (!alone && dome !== 'none') {
    const pole = b.addVertex({ point: [0, 0, 7], id: 3 });
    const meridian = b.addEdge({ curve: b.addCurve({ kind: 'circle', position: { origin: [0, 0, 5], axis: [0, -1, 0],
      xDir: [1, 0, 0] }, radius: 2 }), start: v1, end: pole, sameSense: true, range: [0, Math.PI / 2], id: 14 });
    let cap = [use(e12, 'forward'), use(meridian, 'forward'), use(meridian, 'reversed')];
    if (dome === 'loops') cap = cap.reverse().map((u) => use(u.edge, flip(u.orientation)));
    faces.push({ face: b.addFace({ surface: b.addSurface({ kind: 'sphere', position: axis(5), radius: 2 }),
      sameSense: true, id: 2, loops: [{ kind: 'edge', bound: 'outer', coedges: cap }] }), sense: true });
  } else if (!alone) {
    faces.push({ face: b.addFace({ surface: b.addSurface({ kind: 'plane', position: axis(5) }), sameSense: true, id: 2,
      loops: [{ kind: 'edge', bound: 'outer', coedges: [use(e12, 'forward')] }] }), sense: true });
  }
  if (!alone) {
    const down = { origin: [0, 0, 0], axis: [0, 0, -1], xDir: [1, 0, 0] };
    faces.push({ face: b.addFace({ surface: b.addSurface({ kind: 'plane', position: down }), sameSense: !bottom, id: 3,
      loops: [{ kind: 'edge', bound: 'outer', coedges: [use(e11, bottom ? 'forward' : 'reversed')] }] }), sense: true });
  }
  const shell = b.addShell({ kind: alone ? 'open' : 'closed', faces });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: alone ? 'sheet' : 'solid', members: [{ ref: shell, sense: true }] }) });
  return b.finish();
}

const om = await initOracle();
/** faceBounds' sets as face ids. */
const bounds = (d: BrepData) => {
  const r = faceBounds(module, om, d);
  const ids = (xs: number[] | undefined) => (xs ?? []).map((f) => d.face.id[f]!);
  return { turned: ids(r?.turned), reversed: ids(r?.reversed), alone: ids(r?.alone), left: ids(r?.left) };
};
const none = { turned: [], reversed: [], alone: [], left: [] };

test('faceBounds: a face whose loop runs against its sense turned where its neighbours agree with the loop, its loop '
  + 'reversed where they agree with the sense or none can say, left where they disagree', async () => {
  // As built, nothing; the side's sense flipped: turned back; its loop reversed: reversed back.
  assert.deepEqual(bounds(can()), none);
  assert.deepEqual(bounds(can({ side: 'sense' })), { ...none, turned: [1] });
  assert.deepEqual(bounds(can({ side: 'loops' })), { ...none, reversed: [1] });
  // Both: its loop with its sense (each the other way), so nothing to settle here (the shells step's).
  assert.deepEqual(bounds(can({ side: 'both' })), none);
  // Alone in a sheet: no neighbour, so its loop reversed and the source's sense kept.
  assert.deepEqual(bounds(can({ side: 'sense', alone: true })), { ...none, reversed: [1], alone: [1] });
  // The bottom disk turned whole (its loop with its own sense, but the shared circle used as the side uses it): the
  // top disk says turn the side, the bottom its loop: left.
  assert.deepEqual(bounds(can({ side: 'sense', bottom: true })), { ...none, left: [1] });
  // A neighbour whose own loop runs against its sense doesn't count: the bottom disk's sense alone flipped.
  // Healed: as built, the analysis's bits saying which, and the source given back by healing again from it.
  for (const [side, bit] of [['sense', 1], ['loops', 4]] as const) {
    const r = await healPart(can({ side }), on, module);
    const f = [...r.model.face.id].indexOf(1);
    assert.equal(r.model.face.sameSense[f], 1);
    assert.equal(r.analysis!.face.turned[f], bit);
    assert.ok(said(r).some((x) => x.includes(side === 'sense' ? '; turned, the loops agreeing with the neighbours\': #1'
      : '; loops reversed, the sense kept (the neighbours agreeing with it): #1')), said(r).join('\n'));
    assert.deepEqual(validateBrep(r.model).filter((x) => x.severity === 'error'), []);
    // The shell's volume as built (pi 2^2 5): the turned side's measures not the ones made before it turned.
    const v = openAnalysis(new Uint8Array(r.analysis!.buffer)).shell.volume[0]!;
    assert.ok(Math.abs(v - 20 * Math.PI) < 1e-6, `${side}: ${v}`);
  }
  // The measures given (as orientShells' faces step made them) are the ones read: the disks flagged, so they don't
  // count, and the side's loop is reversed as having no neighbour to tell.
  const flagged = { area: { status: 'ok', value: 10, error: 0 }, flags: ['orientation'] } as unknown as FaceMeasure;
  const given = faceBounds(module, om, can({ side: 'sense' }), { measure: () => flagged })!;
  assert.deepEqual([given.turned, given.reversed, given.alone], [[], [0], [0]]);
  // Gated: only the faces the gate passes are read (it's told which clash).
  const clashes: number[] = [];
  assert.equal(faceBounds(module, om, can({ side: 'sense' }), { gate: (f, c) => (c && clashes.push(f), false) }),
    undefined);
  assert.deepEqual(clashes, []);
  assert.deepEqual(faceBounds(module, om, can({ side: 'loops' }), { gate: (f, c) => c })!.reversed, [0]);
  // A dome on the can, built right: nothing. The side's loop and the dome's both reversed (the circle between them
  // still used once each way): one pass reverses the side (the bottom disk counts) and, with no neighbour that counts,
  // the dome; healing's first pass sees only the side (its edge with the disk clashes), then again the dome, whose
  // circle now clashes with the side's (which then counts): both reversed, the bits 4.
  assert.deepEqual(bounds(can({ dome: 'built' })), none);
  assert.deepEqual(bounds(can({ side: 'loops', dome: 'loops' })), { ...none, reversed: [1, 2], alone: [2] });
  const both = await healPart(can({ side: 'loops', dome: 'loops' }), on, module);
  assert.deepEqual(said(both).filter((x) => x.includes('settled')).map((x) => x.replace(/.*: /, '')), ['#1', '#2']);
  assert.deepEqual([1, 2].map((id) => both.analysis!.face.turned[[...both.model.face.id].indexOf(id)]), [4, 4]);
  assert.deepEqual(bounds(both.model), none);
  // Healed again from the analysis with other options, as the source healed with them (the passes' coedge maps
  // composed in order: the side's first, the dome's after).
  for (const opts of [{ fixes: { loopSense: false } }, { fixes: { orientShells: false } }]) {
    const again = await healPart(both.model, opts, module, undefined, both.analysis);
    const direct = await healPart(can({ side: 'loops', dome: 'loops' }), opts, module);
    assert.ok(Buffer.from(again.model.buffer).equals(Buffer.from(direct.model.buffer)), JSON.stringify(opts));
    assert.ok(Buffer.from(again.analysis!.buffer).equals(Buffer.from(direct.analysis!.buffer)), JSON.stringify(opts));
  }
  // Off with loopSense.
  const off = await healPart(can({ side: 'sense' }), { fixes: { loopSense: false } }, module);
  assert.equal(off.model.face.sameSense[[...off.model.face.id].indexOf(1)], 0);
});
