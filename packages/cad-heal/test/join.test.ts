import assert from 'node:assert/strict';
import test from 'node:test';
import { BrepBuilder, type BrepData, decode, ORIENTATION, rowCount, validateBrep } from '@ncotb/cad-brep';
import { init } from '@ncotb/cad-geom';
import { healPart } from '../src/index.ts';
import { joinSegments } from '../src/fix/join.ts';

const module = await init();

type Pt = [number, number];

/**
 * A curve-bounded face (id 1) on the plane z = 0 (its normal +z, `sense` the face's), uncertainty 0.01: the square
 * (0, 0) (10, 0) (10, 10) (0, 10), its segments ids 11 to 14 counterclockwise, and with `hole` the square (4, 4) to
 * (6, 6), ids 21 to 24 clockwise; each segment a line trimmed to its length, with no vertices, as a source's
 * boundary curves give them. `turn`: the uses given against the way their loop runs (the source's wrong senses);
 * `order`: the outer loop's uses in this order (indices into the four); `holeAll`: the hole's uses turned and
 * listed in reverse (so it chains as given, running the way the outer loop does); `bound`: the hole's bound; `gap`:
 * segment 12 ending `gap` short of (10, 10); `trimmedAgainst`: segment 11 a trim of a line from (10, 0) to (0, 0)
 * with sense .F. (trims 10 to 0), which runs (0, 0) to (10, 0) by Part 42; `outerInner`: the outer loop said inner
 * too.
 */
interface FaceOptions { turn?: number[]; order?: number[]; hole?: boolean; holeAll?: boolean;
  bound?: 'inner' | 'unknown'; gap?: number; trimmedAgainst?: boolean; sense?: boolean; outerInner?: boolean }
function face({ turn = [], order = [0, 1, 2, 3], hole = false, holeAll = false, bound = 'inner', gap = 0,
  trimmedAgainst = false, sense = true, outerInner = false }: FaceOptions = {}): BrepData {
  const b = new BrepBuilder({ uncertainty: 0.01 });
  const plane = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] } });
  const seg = (p: Pt, q: Pt, id: number, against = false) => {
    const d = [q[0] - p[0], q[1] - p[1]], l = Math.hypot(d[0]!, d[1]!);
    if (against) {
      const basis = b.addCurve({ kind: 'line', point: [q[0], q[1], 0], direction: [-d[0]! / l, -d[1]! / l, 0],
        magnitude: 1 });
      const curve = b.addCurve({ kind: 'trimmed', basis, trim1: { parameter: l }, trim2: { parameter: 0 },
        sense: false, preference: 'parameter' });
      return b.addEdge({ curve, sameSense: true, id });
    }
    const basis = b.addCurve({ kind: 'line', point: [p[0], p[1], 0], direction: [d[0]! / l, d[1]! / l, 0],
      magnitude: 1 });
    const curve = b.addCurve({ kind: 'trimmed', basis, trim1: { parameter: 0 }, trim2: { parameter: l - gapOf(id) },
      sense: true, preference: 'parameter' });
    return b.addEdge({ curve, sameSense: true, id });
  };
  const gapOf = (id: number) => id === 12 ? gap : 0;
  const ring = (ps: Pt[], first: number, turned: (i: number) => boolean, against = -1) => ps.map((p, i) => ({
    edge: seg(p, ps[(i + 1) % ps.length]!, first + i, i === against),
    orientation: turned(i) ? 'reversed' as const : 'forward' as const }));
  const outer = ring([[0, 0], [10, 0], [10, 10], [0, 10]], 11, (i) => turn.includes(i), trimmedAgainst ? 0 : -1);
  const loops = [{ kind: 'edge' as const, bound: outerInner ? 'inner' as const : 'outer' as const,
    coedges: order.map((i) => outer[i]!) }];
  if (hole) {
    const h = ring([[4, 4], [4, 6], [6, 6], [6, 4]], 21, () => holeAll);
    loops.push({ kind: 'edge', bound: bound as 'inner', coedges: holeAll ? h.reverse() : h });
  }
  b.addItem({ kind: 'face', ref: b.addFace({ surface: plane, sameSense: sense, id: 1, loops }), id: 1 });
  return b.finish();
}

/** Per loop of the model's one face: its uses' vertices in order, as points, or undefined where a use has none, and
 * whether each use ends where the next starts. */
function loops(d: BrepData) {
  const out: { points: Pt[] | undefined; closed: boolean; area: number }[] = [];
  for (let l = d.face.firstLoop[0]!; l < d.face.firstLoop[0]! + d.face.loopCount[0]!; l++) {
    const ends: [number, number][] = [];
    for (let c = d.loop.first[l]!; c < d.loop.first[l]! + d.loop.count[l]!; c++) {
      const e = d.coedge.edge[c]!, s = d.edge.start[e]!, t = d.edge.end[e]!;
      ends.push(d.coedge.orientation[c] === ORIENTATION.reversed ? [t, s] : [s, t]);
    }
    if (ends.some(([s, t]) => s < 0 || t < 0)) {
      out.push({ points: undefined, closed: false, area: NaN });
      continue;
    }
    const points = ends.map(([s]) => [d.vertex.point[3 * s]!, d.vertex.point[3 * s + 1]!] as Pt);
    const closed = ends.every(([, t], i) => t === ends[(i + 1) % ends.length]![0]);
    let a = 0;
    points.forEach((p, i) => {
      const q = points[(i + 1) % points.length]!;
      a += p[0] * q[1] - q[0] * p[1];
    });
    out.push({ points, closed, area: a / 2 });
  }
  return out;
}

const said = (r: { diagnostics: { message: string }[] }) => r.diagnostics.filter((x) =>
  x.message.startsWith('segmentJoin')).map((x) => x.message);
const near = (p: Pt, q: Pt) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-9;

test('a use given against its loop: the segments joined, the use turned, a vertex at each corner', async () => {
  const d = face({ turn: [1] });
  assert.equal(loops(d)[0]!.points, undefined, 'the builder leaves it as segments');
  const r = await healPart(d, {}, module);
  const [l] = loops(r.model);
  assert.ok(l!.closed && l!.points);
  for (const p of [[0, 0], [10, 0], [10, 10], [0, 10]] as Pt[]) assert.ok(l!.points!.some((q) => near(p, q)));
  assert.equal(l!.area, 100, 'counterclockwise about the face\'s normal');
  assert.deepEqual(said(r), ['segmentJoin: face #1\'s boundary segments joined in the order and senses they meet in '
    + '(1 loop, 1 use turned, 0 moved; the widest join 0.0 mm, within 0.010)']);
  assert.deepEqual(validateBrep(r.model).filter((x) => x.severity === 'error'), []);
  // Each edge's range its ends' parameters, on its trimmed curve's basis.
  for (let e = 0; e < rowCount(r.model, 'edge'); e++) {
    assert.equal(decode.curve(r.model, r.model.edge.curve[e]!).kind, 'line');
    assert.deepEqual([r.model.edge.range[2 * e], r.model.edge.range[2 * e + 1]], [0, 10]);
  }
});

test('uses out of order: reordered as they meet, the moves counted', async () => {
  const r = await healPart(face({ order: [0, 2, 1, 3] }), {}, module);
  const [l] = loops(r.model);
  assert.ok(l!.closed);
  assert.equal(l!.area, 100);
  assert.match(said(r)[0]!, /1 loop, 0 uses turned, 2 moved/);
});

test('a chain turning fewer uses taken: three of four given against the loop, the one turned', async () => {
  const r = await healPart(face({ turn: [0, 1, 3] }), {}, module);
  const [l] = loops(r.model);
  assert.ok(l!.closed);
  // (The fewest turned, the fourth, runs the loop clockwise; the face's side then turns the loop, so the three given
  // against it are the ones turned.)
  assert.equal(l!.area, 100);
  assert.match(said(r)[0]!, /1 loop, 3 uses turned, 0 moved/);
});

test('a hole chained the way its outer loop runs: run against it (#763\'s), whatever its bound', async () => {
  for (const bound of ['inner', 'unknown'] as const) {
    const r = await healPart(face({ turn: [2], hole: true, holeAll: true, bound }), {}, module);
    const [o, h] = loops(r.model);
    assert.ok(o!.closed && h!.closed, bound);
    assert.equal(o!.area, 100, bound);
    assert.equal(h!.area, -4, bound);
    assert.match(said(r)[0]!, /2 loops/);
  }
  // Without the outer loop's failure the face is rule 10's: joined by the builder as given, segmentJoin silent, the
  // hole running the way the source says even where that's the outer loop's way.
  const r = await healPart(face({ hole: true, holeAll: true }), {}, module);
  assert.deepEqual(said(r), []);
  assert.equal(loops(r.model)[1]!.area, 4, 'the source\'s direction kept');
});

test('the face\'s sense says the outer loop\'s direction', async () => {
  const r = await healPart(face({ turn: [1], sense: false, hole: true }), {}, module);
  const [o, h] = loops(r.model);
  assert.equal(o!.area, -100);
  assert.equal(h!.area, 4);
  assert.match(said(r)[0]!, /2 loops/);
});

test('a trim with sense .F. read the way it runs: its use turned, its edge on the basis, its sense turned',
  async () => {
  // (Read forwards, ignoring the trim's sense, segment 11 runs (10, 0) to (0, 0) and the chain wouldn't close.)
  const d = face({ trimmedAgainst: true, turn: [0] });
  const r = await healPart(d, {}, module);
  const [l] = loops(r.model);
  assert.ok(l!.closed);
  assert.equal(l!.area, 100);
  assert.match(said(r)[0]!, /1 use turned/);
  const e = [...r.model.edge.id].indexOf(11);
  assert.equal(decode.curve(r.model, r.model.edge.curve[e]!).kind, 'line');
  assert.equal(r.model.edge.sameSense[e], 0);
  assert.deepEqual(validateBrep(r.model).filter((x) => x.severity === 'error'), []);
});

test('left: a chain not closing within the uncertainty, loops all inner, or the fix off', async () => {
  const left: [string, BrepData][] = [['gap', face({ turn: [1], gap: 0.05 })],
    ['inner', face({ turn: [1], outerInner: true })]];
  for (const [name, d] of left) {
    assert.equal(joinSegments(module, d), undefined, name);
    const r = await healPart(d, {}, module);
    assert.deepEqual(said(r), [], name);
    assert.equal(loops(r.model)[0]!.points, undefined, name);
  }
  // Within it: joined, the vertex between the ends, its tolerance the gap.
  const r = await healPart(face({ turn: [1], gap: 0.005 }), {}, module);
  assert.match(said(r)[0]!, /the widest join 0\.0050 mm, within 0\.010/);
  const v = [...Array(rowCount(r.model, 'vertex')).keys()].find((k) =>
    Math.abs(r.model.vertex.point[3 * k]! - 10) < 1e-9 && Math.abs(r.model.vertex.point[3 * k + 1]! - 9.9975) < 1e-9);
  assert.ok(v !== undefined);
  assert.ok(Math.abs(r.model.vertex.tolerance[v]! - 0.005) < 1e-12);
  const off = await healPart(face({ turn: [1] }), { fixes: { segmentJoin: false } }, module);
  assert.deepEqual(said(off), []);
  assert.equal(loops(off.model)[0]!.points, undefined);
});

test('healed again: given back, nothing said', async () => {
  const r = await healPart(face({ turn: [2], hole: true, holeAll: true }), {}, module);
  const again = await healPart(r.model, {}, module, undefined, r.analysis);
  assert.equal(again.changed, false);
  assert.deepEqual(again.diagnostics, []);
});

test('healed again with segmentJoin off: the source back, as healing it so gives', async () => {
  const d = face({ turn: [2], hole: true, holeAll: true });
  const r = await healPart(d, {}, module);
  const off = { fixes: { segmentJoin: false } };
  const again = await healPart(r.model, off, module, undefined, r.analysis);
  assert.deepEqual(new Uint8Array(again.model.buffer), new Uint8Array((await healPart(d, off, module)).model.buffer));
  assert.equal(loops(again.model)[0]!.points, undefined);
});

test('on a periodic surface the chain turning fewest uses kept as chained (no image in (u, v) to orient by)',
  async () => {
    // A quarter of the cylinder r 5 about z, z 0 to 10: the arc at z = 0 from angle 0 to pi/2, the line up at pi/2,
    // the arc at z = 10 back (a trim with sense .F.), the line down at 0; the line up given against the loop.
    const b = new BrepBuilder({ uncertainty: 0.01 });
    const cyl = b.addSurface({ kind: 'cylinder', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] },
      radius: 5 });
    const arc = (z: number, sense: boolean, id: number) => {
      const basis = b.addCurve({ kind: 'circle', position: { origin: [0, 0, z], axis: [0, 0, 1], xDir: [1, 0, 0] },
        radius: 5 });
      const [t1, t2] = sense ? [0, Math.PI / 2] : [Math.PI / 2, 0];
      return b.addEdge({ curve: b.addCurve({ kind: 'trimmed', basis, trim1: { parameter: t1 },
        trim2: { parameter: t2 }, sense, preference: 'parameter' }), sameSense: true, id });
    };
    const line = (x: number, y: number, up: boolean, id: number) => {
      const basis = b.addCurve({ kind: 'line', point: [x, y, up ? 0 : 10], direction: [0, 0, up ? 1 : -1],
        magnitude: 1 });
      return b.addEdge({ curve: b.addCurve({ kind: 'trimmed', basis, trim1: { parameter: 0 },
        trim2: { parameter: 10 }, sense: true, preference: 'parameter' }), sameSense: true, id });
    };
    const coedges = [{ edge: arc(0, true, 11), orientation: 'forward' as const },
      { edge: line(0, 5, true, 12), orientation: 'reversed' as const },
      { edge: arc(10, false, 13), orientation: 'forward' as const },
      { edge: line(5, 0, false, 14), orientation: 'forward' as const }];
    b.addItem({ kind: 'face', ref: b.addFace({ surface: cyl, sameSense: true, id: 1,
      loops: [{ kind: 'edge', bound: 'outer', coedges }] }), id: 1 });
    const r = await healPart(b.finish(), {}, module);
    assert.match(said(r)[0]!, /1 loop, 1 use turned, 0 moved/);
    assert.ok(loops(r.model)[0]!.closed);
  });
