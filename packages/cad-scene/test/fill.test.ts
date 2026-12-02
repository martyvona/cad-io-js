import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BrepBuilder, decode, openBrep } from '@ncotb/cad-brep';
import { box, cube, spheres } from '../../cad-brep/test/models.ts';
import { quads } from './meshes.ts';
import { classifyAll, faceTolerance, FallbackTessellator, filledMessage, fillFaces, fillResult, judgeResult, openEdges,
  oracleMeasures, TARGETS, tessellateScene, type Scene, type TessellationResult, type Tessellator }
  from '../src/index.ts';

/** A box 1 x 1 x 0.05: its four sides slivers 0.05 wide. */
function thin() {
  const b = new BrepBuilder();
  const shell = box(b, [1, 1, 0.05]);
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'solid', members: [{ ref: shell, sense: true }] }) });
  return b.finish();
}
const d = thin();
/** A side face's id (one whose area is 0.05). */
const side = (() => {
  const o = oracleMeasures(d);
  return o.find((m) => Math.abs(m.area - 0.05) < 1e-9)!.entityId;
})();
const failed = { severity: 'error' as const, message: '1 faces failed to mesh' };
const without = (r: TessellationResult, id: number) => ({ ...r, faces: r.faces.map((f) => (f.entityId === id
  ? { ...f, count: 0 } : f)), oracle: oracleMeasures(d), diagnostics: [failed] });

/** Every mesh edge (by position) used twice, once each way: closed and oriented. */
function closedOriented(r: TessellationResult): boolean {
  const k = (i: number) => `${r.positions[3 * i]},${r.positions[3 * i + 1]},${r.positions[3 * i + 2]}`;
  const uses = new Map<string, number>();
  for (const f of r.faces) for (let t = f.start; t < f.start + f.count; t += 3) for (let j = 0; j < 3; j++) {
    const e = `${k(r.indices[t + j]!)}|${k(r.indices[t + (j + 1) % 3]!)}`;
    uses.set(e, (uses.get(e) ?? 0) + 1);
  }
  return [...uses].every(([e, n]) => n === 1 && uses.get(e.split('|').reverse().join('|')) === 1);
}

test('fill: a sliver no backend meshed made of triangles between its rim\'s points, wound as its neighbours', () => {
  const r = without(quads(d), side);
  const f = fillFaces(d, r, 0.1);
  assert.deepEqual([f.filled, [...f.skipped]], [[side], []]);
  assert.ok(closedOriented(f.result));
  assert.deepEqual(openEdges(d, f.result).open, []);
  assert.ok(judgeResult(f.result, d, 0.1).ok, JSON.stringify(judgeResult(f.result, d, 0.1)));
  // Its neighbours untouched; the faces still partition the indices.
  assert.deepEqual(Array.from(f.result.indices.subarray(0, r.indices.length)).filter((_, k) =>
    !r.faces.some((x) => x.entityId === side && k >= x.start && k < x.start + 6)),
  Array.from(r.indices).filter((_, k) => !r.faces.some((x) => x.entityId === side && k >= x.start && k < x.start + 6)));
  // One range for it (its empty one gone), its triangles each of three points.
  assert.equal(f.result.faces.filter((x) => x.entityId === side).length, 1);
  const filledRange = f.result.faces.find((x) => x.entityId === side)!;
  const P = (i: number) => Array.from(f.result.positions.subarray(3 * i, 3 * i + 3)).join();
  for (let t = filledRange.start; t < filledRange.start + filledRange.count; t += 3) {
    assert.equal(new Set([0, 1, 2].map((j) => P(f.result.indices[t + j]!))).size, 3);
  }
  assert.deepEqual([filledRange.start, filledRange.start + filledRange.count], [r.indices.length,
    f.result.indices.length]);
  // fillResult: the backend's error for it replaced by a warning naming it; nothing else.
  assert.deepEqual(fillResult(d, r, 0.1).diagnostics, [{ severity: 'warning', message: filledMessage([side]) }]);
  // Wound the other way round in the result it comes from, the fill too (still against its neighbours).
  const flipped = { ...r, indices: Uint32Array.from(r.indices, (_, k) => r.indices[k - (k % 3) + [0, 2, 1][k % 3]!]!) };
  const g = fillFaces(d, flipped, 0.1);
  assert.ok(closedOriented(g.result));
});

test('fill: not a face wider than the deflection, off its exact area, with an edge not drawn, or whose rim is no loop',
  () => {
  const c = cube().finish();
  // A face of the unit cube: 1 wide, wider than 0.1; at a deflection of 2, a sliver, filled.
  const r = { ...quads(c), faces: quads(c).faces.map((f) => (f.entityId === 23 ? { ...f, count: 0 } : f)),
    oracle: oracleMeasures(c), diagnostics: [failed] };
  assert.equal(fillFaces(c, r, 0.1).skipped.get(23), 'wider than the deflection and its tolerance');
  assert.equal(fillFaces(c, r, 0.1, { byTolerance: false }).skipped.get(23), 'wider than the deflection');
  assert.deepEqual(fillFaces(c, r, 2).filled, [23]);
  // Its exact area said to be 30 (its fill's is 1): off it, beyond what faceFailures allows at a deflection of 1.5.
  const wrong = { ...r, oracle: r.oracle.map((o) => (o.entityId === 23 ? { ...o, area: 30 } : o)) };
  assert.equal(fillFaces(c, wrong, 1.5).skipped.get(23), 'its fill off its exact area');
  assert.deepEqual(fillFaces(c, r, 1.5).filled, [23]);
  // An edge of the side without its polyline.
  const base = without(quads(d), side);
  const loop = decode.face(d, [...d.face.id].indexOf(side)).loops[0]!;
  const first = loop.kind === 'edge' ? decode.edge(d, loop.coedges[0]!.edge).id : 0;
  const undrawn = { ...base, edges: base.edges!.filter((e) => e.entityId !== first) };
  assert.equal(fillFaces(d, undrawn, 0.1).skipped.get(side), 'an edge of it not drawn');
  // That polyline moved off the others' ends: the rim no loop.
  const k = base.edges!.findIndex((e) => e.entityId === first);
  const ep = Float32Array.from(base.edgePositions!);
  for (let j = 0; j < 3; j++) ep[3 * base.edges![k]!.start + j] = ep[3 * base.edges![k]!.start + j]! + 0.5;
  assert.equal(fillFaces(d, { ...base, edgePositions: ep }, 0.1).skipped.get(side), 'its rim not a loop');
  // A result with nothing to fill, or that says no face failed, comes back as it is.
  const whole = quads(d);
  assert.equal(fillFaces(d, whole, 0.1).result, whole);
  const quiet = { ...base, diagnostics: [] };
  assert.equal(fillResult(d, quiet, 0.1), quiet);
});

test('fill: normals for the new points; the faces left still said to have failed', () => {
  const r = without(quads(d), side);
  const normals = new Float32Array(r.positions.length).fill(7);
  const f = fillFaces(d, { ...r, normals }, 0.1);
  assert.equal(f.result.normals!.length, f.result.positions.length);
  const added = f.result.normals!.subarray(r.positions.length);
  assert.ok(added.length > 0 && Math.abs(Math.hypot(added[0]!, added[1]!, added[2]!) - 1) < 1e-6);
  // Two faces out, one the wide top (not filled): the error for it left.
  const top = oracleMeasures(d).find((m) => Math.abs(m.area - 1) < 1e-9)!.entityId;
  const two = { ...r, faces: r.faces.map((x) => (x.entityId === top ? { ...x, count: 0 } : x)) };
  assert.deepEqual(fillResult(d, two, 0.1).diagnostics, [{ severity: 'warning', message: filledMessage([side]) },
    { severity: 'error', message: `1 faces failed to mesh: #${top}` }]);
});

/** A backend answering with `r`. */
function backend(r: TessellationResult) {
  const t: Tessellator & { asked: number } = { asked: 0,
    info: { name: 'fake', version: '1', license: 'x', formats: ['cad-brep'], supportsFaceIds: true,
      supportsEdges: true, supportsCurves: false },
    init: async () => {}, tessellate: async () => { t.asked++; return r; }, dispose: () => {} };
  return t;
}

test('tessellateScene fills (fill: false opts out); the fallback judges filled results', async () => {
  const r = { ...without(quads(d), side), measures: oracleMeasures(d).map((m) => ({ ...m, valid: true })) };
  const scene = (): Scene => ({ unit: 'millimetre', components: [], roots: [], materials: [], layers: [],
    overrides: [], properties: {}, diagnostics: [], parts: [{ name: 'p', sources: [{ format: 'step', id: 7 }],
      properties: {}, origin: [0, 0, 0], lods: [], brep: { format: 'step', model: d } }] });
  const s = scene();
  const out = await tessellateScene(s, backend(r), { linearDeflection: 0.1 });
  assert.deepEqual(out.diagnostics.map((x) => x.message), [filledMessage([side])]);
  assert.ok(s.parts[0]!.lods[0]!.mesh.faces.some((f) => f.source === side && f.count > 0));
  const off = await tessellateScene(scene(), backend(r), { linearDeflection: 0.1, fill: false });
  assert.ok(off.diagnostics.some((x) => x.message === '1 faces failed to mesh'));
  // The primary's sliver filled, it is sound: the fallback not asked.
  const b = backend(quads(d));
  const t = new FallbackTessellator(backend(r), b);
  await t.init();
  const res = await t.tessellate({ format: 'cad-brep', data: new Uint8Array(d.buffer), linearDeflection: 0.1,
    angularDeflection: 0.5 });
  assert.equal(b.asked, 0);
  assert.ok(judgeResult(res, d, 0.1).ok);
});

test('a target judges (k) on the filled mesh: a face only the fill meshed warned of, not withheld, the fallback not '
  + 'asked for it under rendering and manufacturing', async () => {
  const r = { ...without(quads(d), side), measures: oracleMeasures(d).map((m) => ({ ...m, valid: true })) };
  const scene = (): Scene => ({ unit: 'millimetre', components: [], roots: [], materials: [], layers: [],
    overrides: [], properties: {}, diagnostics: [], parts: [{ name: 'p', sources: [{ format: 'step', id: 7 }],
      properties: {}, origin: [0, 0, 0], lods: [], brep: { format: 'step', model: d } }] });
  const s = scene();
  const out = await tessellateScene(s, backend(r), { linearDeflection: 0.1, target: 'rendering' });
  const lod = s.parts[0]!.lods[0]!;
  assert.equal(lod.target, 'rendering');
  assert.deepEqual(lod.withheld ?? [], []);
  assert.ok(lod.mesh.faces.some((f) => f.source === side && f.count > 0));
  assert.ok(!out.diagnostics.some((x) => x.severity === 'error'), JSON.stringify(out.diagnostics));
  const k = [...lod.records!.entityId].indexOf(side);
  assert.ok(lod.records!.triangles[k]! > 0 && lod.records!.filled[k] === 1);
  assert.ok(Math.abs(lod.records!.area[k]! - 0.05) < 1e-6);
  // Its sewing the join's, which ran before the fill (a fresh measure has none: -1).
  assert.ok([...lod.records!.unsewnEdges].every((x) => x >= 0), String([...lod.records!.unsewnEdges]));
  const cls = classifyAll(lod.records!, TARGETS.rendering, { linearDeflection: 0.1, angularDeflection: 0.5 }).faces;
  assert.equal(cls.find((f) => f.entityId === side)!.criteria.k.class, 'warn');
  assert.ok(cls.filter((f) => f.entityId !== side).every((f) => f.criteria.k.class === 'pass'));
  // Through the fallback: not asked. (Under analysis it is, but so it is for the slivers' smallest angles, (f).)
  for (const target of [TARGETS.rendering, TARGETS.manufacturing]) {
    const b = backend(quads(d));
    const t = new FallbackTessellator(backend(r), b);
    await t.init();
    const res = await t.tessellate({ format: 'cad-brep', data: new Uint8Array(d.buffer), linearDeflection: 0.1,
      angularDeflection: 0.5, target });
    assert.equal(b.asked, 0, target.name);
    assert.equal(res.backend, 'fake 1', target.name);
    assert.ok(res.faces.some((f) => f.entityId === side && f.count > 0), target.name);
  }
});

test('fill: a long sliver a strip of short triangles between its sides, not fans across it', () => {
  // The side face's two long edges drawn with 11 points each (every 0.1 along their 1): every triangle of the fill
  // then spans a rim segment and the width, no more.
  const r = without(quads(d), side);
  const loop = decode.face(d, [...d.face.id].indexOf(side)).loops[0]!;
  const ids = loop.kind === 'edge' ? loop.coedges.map((c) => decode.edge(d, c.edge).id!) : [];
  const ep: number[] = [];
  const edges = r.edges!.map((e) => {
    const a = Array.from(r.edgePositions!.subarray(3 * e.start, 3 * e.start + 3));
    const b = Array.from(r.edgePositions!.subarray(3 * e.start + 3, 3 * e.start + 6));
    const long = ids.includes(e.entityId!) && Math.hypot(...a.map((x, i) => x - b[i]!)) > 0.5;
    const start = ep.length / 3, n = long ? 11 : 2;
    for (let k = 0; k < n; k++) ep.push(...a.map((x, i) => x + (k / (n - 1)) * (b[i]! - x)));
    return { ...e, start, count: n };
  });
  const f = fillFaces(d, { ...r, edges, edgePositions: Float32Array.from(ep) }, 0.1);
  assert.deepEqual(f.filled, [side]);
  const range = f.result.faces.find((x) => x.entityId === side)!;
  const P = (i: number) => [0, 1, 2].map((j) => f.result.positions[3 * i + j]!);
  let longest = 0;
  for (let t = range.start; t < range.start + range.count; t += 3) for (let j = 0; j < 3; j++) {
    const a = P(f.result.indices[t + j]!), b = P(f.result.indices[t + (j + 1) % 3]!);
    longest = Math.max(longest, Math.hypot(...a.map((x, i) => x - b[i]!)));
  }
  assert.ok(longest < 0.12, String(longest));
  assert.equal(range.count, 3 * 20);
});

test('fill: a polyline of no points (an edge a backend couldn\'t draw) is none', () => {
  const r = without(quads(d), side);
  const loop = decode.face(d, [...d.face.id].indexOf(side)).loops[0]!;
  const first = loop.kind === 'edge' ? decode.edge(d, loop.coedges[0]!.edge).id : 0;
  // An empty polyline for that edge besides its own: filled all the same; in place of its own: not drawn.
  const extra = { ...r,
    edges: [...r.edges!, { entityId: first ?? null, start: 0, count: 0, kind: 'shared' as const }] };
  assert.deepEqual(fillFaces(d, extra, 0.1).filled, [side]);
  const only = { ...r, edges: r.edges!.map((e) => (e.entityId === first ? { ...e, count: 0 } : e)) };
  assert.equal(fillFaces(d, only, 0.1).skipped.get(side), 'an edge of it not drawn');
});

/** The thin box with tolerances set: the side face's own, one of its edges', or one of their vertices'. */
function tolerant(kind: 'face' | 'edge' | 'vertex', t: number) {
  const row = [...d.face.id].indexOf(side), loop = decode.face(d, row).loops[0]!;
  const c = loop.kind === 'edge' ? loop.coedges[1]! : undefined;
  // (In a copy of its buffer, so a model opened from the bytes has them too.)
  const m = openBrep(new Uint8Array(d.buffer.slice(0)));
  if (kind === 'face') m.face.tolerance[row] = t;
  else if (kind === 'edge') m.edge.tolerance[c!.edge] = t;
  else m.vertex.tolerance[decode.edge(d, c!.edge).end!] = t;
  return m;
}

test('faceTolerance: the largest of the face\'s own, its edges\' and their vertices\'; 0 where none is given', () => {
  const row = [...d.face.id].indexOf(side);
  for (const t of [NaN, Infinity]) assert.equal(faceTolerance(tolerant('face', t), row), 0);
  for (const kind of ['face', 'edge', 'vertex'] as const) assert.equal(faceTolerance(tolerant(kind, 0.3), row), 0.3);
  // A vertex loop's vertex: the hemisphere's pole.
  const h = spheres().finish(), hr = [...h.face.loopCount].findIndex((n) => n === 2);
  const pole = [...h.loop.kind].findIndex((k) => k === 2);
  const hm = openBrep(new Uint8Array(h.buffer.slice(0)));
  hm.vertex.tolerance[hm.loop.first[pole]!] = 0.3;
  assert.deepEqual([faceTolerance(h, hr), faceTolerance(hm, hr)], [0, 0.3]);
  // (Another face's tolerance not its.)
  const other = [...d.face.id].findIndex((id, k) => k !== row && id && faceTolerance(tolerant('face', 0.3), k) === 0);
  assert.ok(other >= 0);
});

test('fill: a sliver wider than the deflection filled where narrower than its tolerance, said; byTolerance false '
  + 'leaves it; tessellateScene\'s fillTolerance and the fallback\'s the same', async () => {
  // The side 0.05 wide at a deflection of 0.02: wider. With a tolerance of 0.06 on an edge of it, narrower than that.
  const r = without(quads(d), side), D = 0.02;
  assert.equal(fillFaces(d, r, D).skipped.get(side), 'wider than the deflection and its tolerance');
  assert.equal(fillFaces(tolerant('edge', 0.04), r, D).skipped.get(side), 'wider than the deflection and its '
    + 'tolerance');
  const m = tolerant('edge', 0.06);
  const f = fillFaces(m, r, D);
  assert.deepEqual([f.filled, f.byTolerance], [[side], [side]]);
  assert.ok(closedOriented(f.result));
  assert.deepEqual(fillResult(m, r, D).diagnostics, [{ severity: 'warning', message: filledMessage([side], [side]) }]);
  assert.match(filledMessage([side], [side]), new RegExp(`or than its tolerance: #${side}\\): #${side}$`));
  assert.equal(fillFaces(m, r, D, { byTolerance: false }).skipped.get(side), 'wider than the deflection');
  // Narrower than the deflection too: filled, not by its tolerance.
  assert.deepEqual(fillFaces(m, r, 0.1).byTolerance, []);
  // tessellateScene and the fallback.
  const rm = { ...r, measures: oracleMeasures(m).map((x) => ({ ...x, valid: true })) };
  const scene = (): Scene => ({ unit: 'millimetre', components: [], roots: [], materials: [], layers: [],
    overrides: [], properties: {}, diagnostics: [], parts: [{ name: 'p', sources: [{ format: 'step', id: 7 }],
      properties: {}, origin: [0, 0, 0], lods: [], brep: { format: 'step', model: m } }] });
  const on = await tessellateScene(scene(), backend(rm), { linearDeflection: D });
  assert.deepEqual(on.diagnostics.map((x) => x.message), [filledMessage([side], [side])]);
  const off = await tessellateScene(scene(), backend(rm), { linearDeflection: D, fillTolerance: false });
  assert.ok(off.diagnostics.some((x) => x.message === '1 faces failed to mesh'));
  const req = { format: 'cad-brep' as const, data: new Uint8Array(m.buffer), linearDeflection: D,
    angularDeflection: 0.5 };
  // (The fallback's backend: one that fails the part outright, so only the primary's fill can mend it.)
  const none = backend({ ...quads(m), faces: [], indices: new Uint32Array(), diagnostics: [failed] });
  const yes = await new FallbackTessellator(backend(rm), none).tessellate(req);
  assert.ok(yes.faces.some((x) => x.entityId === side && x.count > 0));
  const no = await new FallbackTessellator(backend(rm), none, { fillTolerance: false }).tessellate(req);
  assert.ok(!no.faces.some((x) => x.entityId === side && x.count > 0));
});

test('fill: a sliver whose rim\'s sides cross filled, said turned over, only where taken for its tolerance', () => {
  // One long edge of the side drawn through a point across the other: no strip between them faces one way.
  const r = without(quads(d), side);
  const loop = decode.face(d, [...d.face.id].indexOf(side)).loops[0]!;
  const ids = loop.kind === 'edge' ? loop.coedges.map((c) => decode.edge(d, c.edge).id!) : [];
  const ep: number[] = [];
  let crossed = false;
  const edges = r.edges!.map((e) => {
    const a = Array.from(r.edgePositions!.subarray(3 * e.start, 3 * e.start + 3));
    const b = Array.from(r.edgePositions!.subarray(3 * e.start + 3, 3 * e.start + 6));
    const start = ep.length / 3;
    if (crossed || !ids.includes(e.entityId!) || Math.hypot(...a.map((x, i) => x - b[i]!)) < 0.5) {
      ep.push(...a, ...b);
      return { ...e, start, count: 2 };
    }
    crossed = true;
    // (The side's width runs along the axis its short edges do: z, the box 0.05 tall.)
    const mid = a.map((x, i) => (x + b[i]!) / 2);
    mid[2] = a[2]! < 0.025 ? 0.08 : -0.03;
    ep.push(...a, ...mid, ...b);
    return { ...e, start, count: 3 };
  });
  const bent = { ...r, edges, edgePositions: Float32Array.from(ep) };
  assert.ok(crossed);
  assert.equal(fillFaces(d, bent, 0.1).skipped.get(side), 'its fill would turn a triangle over');
  const m = tolerant('edge', 0.06);
  const f = fillFaces(m, bent, 0.02);
  assert.deepEqual([f.filled, f.byTolerance, f.folded], [[side], [side], [side]]);
  assert.match(fillResult(m, bent, 0.02).diagnostics[0]!.message, new RegExp(`turned over: #${side}$`));
  assert.match(filledMessage([1, 2], [2], [2]), new RegExp(/\(narrower than the deflection, or than its tolerance: #2\)/
    .source + `: #1, #2; its rim's sides crossing within its tolerance, a triangle of the fill turned over: #2$`));
  // (Straight, not folded.)
  assert.deepEqual(fillFaces(m, r, 0.02).folded, []);
});

/** `r` with the side face's edges drawn as `lines` gives them (by edge id, flat points). */
function drawnAs(r: TessellationResult, lines: Readonly<Record<number, readonly number[]>>): TessellationResult {
  const ep: number[] = [];
  const edges = r.edges!.map((e) => {
    const start = ep.length / 3, q = lines[e.entityId!];
    ep.push(...(q ?? r.edgePositions!.subarray(3 * e.start, 3 * (e.start + e.count))));
    return { ...e, start, count: ep.length / 3 - start };
  });
  return { ...r, edges, edgePositions: Float32Array.from(ep) };
}

/** The fill's triangles of the side face, each as its three corners. */
function fillOf(r: TessellationResult): number[][][] {
  const g = r.faces.find((x) => x.entityId === side && x.count > 0)!;
  return Array.from({ length: g.count / 3 }, (_, t) => [0, 1, 2].map((j) => {
    const i = r.indices[g.start + 3 * t + j]!;
    return [0, 1, 2].map((k) => r.positions[3 * i + k]!);
  }));
}

/** Twice a triangle's area over its longest side squared: next to 0 for corners within rounding of a line. */
function fatness(t: number[][]): number {
  const [a, b, c] = t as [number[], number[], number[]];
  const u = b.map((x, i) => x - a[i]!), w = c.map((x, i) => x - a[i]!);
  const n = Math.hypot(u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!, u[0]! * w[1]! - u[1]! * w[0]!);
  const l = Math.max(...[[a, b], [b, c], [c, a]].map(([p, q]) => Math.hypot(...p!.map((x, i) => x - q![i]!))));
  return n / (l * l);
}

test('fill: a sliver twisting out of its plane filled without a fold (each triangle held to the one before)', () => {
  // The side (y = 0, x 0 to 1, z 0 to 0.05; edges 12 and 13 its long ones, 17 and 18 its short ones) drawn through
  // points off its plane by up to 0.009: no one normal suits every triangle of it.
  const loop = decode.face(d, [...d.face.id].indexOf(side)).loops[0]!;
  const ids = loop.kind === 'edge' ? loop.coedges.map((c) => decode.edge(d, c.edge).id!) : [];
  assert.deepEqual(ids.sort((a, b) => a - b), [12, 13, 17, 18]);
  const r = drawnAs(without(quads(d), side), {
    12: [1, 0, 0, 0.8915, 0.0004, 0.0064, 0.8395, -0.0012, 0.0029, 0.8296, 0.0002, -0.0011, 0.7939, 0.0019, 0.0026,
      0.5015, -0.0027, 0.0013, 0.4558, 0.0005, 0.0003, 0.2328, 0.0023, 0.0038, 0.1854, -0.0053, 0.0059, 0.1334, 0.0044,
      0.0028, 0.0914, 0.0024, -0.0032, 0.0205, -0.0053, 0.0026, 0, 0, 0],
    13: [0, 0, 0.05, 0.8666, 0.008, 0.0473, 0.8927, -0.0004, 0.0523, 0.9904, 0.0028, 0.0509, 1, 0, 0.05],
    17: [1, 0, 0, 1.0067, 0.0091, 0.0438, 1, 0, 0.05] });
  const f = fillFaces(d, r, 0.1);
  assert.deepEqual([f.filled, f.folded, [...f.skipped]], [[side], [], []]);
  const ts = fillOf(f.result).filter((t) => fatness(t) > 1e-3);
  const nrm = (t: number[][]) => {
    const [a, b, c] = t as [number[], number[], number[]];
    const u = b.map((x, i) => x - a[i]!), w = c.map((x, i) => x - a[i]!);
    return [u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!, u[0]! * w[1]! - u[1]! * w[0]!];
  };
  for (let k = 1; k < ts.length; k++) {
    const [p, q] = [nrm(ts[k - 1]!), nrm(ts[k]!)];
    assert.ok(p[0]! * q[0]! + p[1]! * q[1]! + p[2]! * q[2]! > 0, `triangles ${k - 1} and ${k}`);
  }
});

test('fill: a sliver pinched at either end (its short edge there drawn as one point) filled without triangles of '
  + 'next to no area', () => {
  // Its z = 0 side from one end to a point 0.1 along, then straight to the pinch on the z = 0.05 side, which has 11
  // points.
  const top = Array.from({ length: 11 }, (_, k) => [k / 10, 0, 0.05]).flat();
  for (const [lines, end] of [[{ 12: [1, 0, 0, 0.9, 0, 0, 0, 0, 0.05], 18: [0, 0, 0.05, 0, 0, 0.05] }, 0],
    [{ 12: [1, 0, 0.05, 0.1, 0, 0, 0, 0, 0], 17: [1, 0, 0.05, 1, 0, 0.05] }, 1]] as const) {
    const f = fillFaces(d, drawnAs(without(quads(d), side), { ...lines, 13: top }), 0.1);
    assert.deepEqual([f.filled, [...f.skipped]], [[side], []], `pinched at x = ${end}`);
    const thin = fillOf(f.result).filter((t) => fatness(t) <= 1e-3);
    assert.deepEqual(thin, [], `pinched at x = ${end}`);
  }
});

test('fill: a sliver curled through 270 degrees split at its corners farthest apart, not at its points farthest apart',
  () => {
  // Its long edges arcs of radii 0.187 and 0.237 about (0.5, 0, 0.5) in the side's plane, its short edges radial:
  // points of its outer arc halfway round lie farther apart than any two of its corners.
  const at = (rad: number, a: number) => [0.5 + rad * Math.cos(a), 0, 0.5 + rad * Math.sin(a)];
  const arc = (rad: number) => Array.from({ length: 61 }, (_, k) => at(rad, (1.5 * Math.PI * k) / 60));
  const [inner, outer] = [arc(0.187), arc(0.237)];
  const r = drawnAs(without(quads(d), side), { 12: [...inner].reverse().flat(), 13: outer.flat(),
    17: [...inner[60]!, ...outer[60]!], 18: [...outer[0]!, ...inner[0]!] });
  const f = fillFaces(d, r, 0.1);
  assert.deepEqual([f.filled, [...f.skipped]], [[side], []]);
  // Every triangle across the strip, none longer than its width and a step along it.
  for (const t of fillOf(f.result)) {
    const l = Math.max(...[[0, 1], [1, 2], [2, 0]].map(([i, j]) =>
      Math.hypot(...t[i!]!.map((x, k) => x - t[j!]![k]!))));
    assert.ok(l < 0.06, String(l));
  }
});

test('fill: a sliver whose side touches the other (a triangle of no area there) not taken as folded', () => {
  // The z = 0.05 side dipping to the z = 0 one at x = 0.5, between that side's points at 0.4 and 0.6.
  const r = drawnAs(without(quads(d), side), { 12: [1, 0, 0, 0.6, 0, 0, 0.4, 0, 0, 0, 0, 0],
    13: [0, 0, 0.05, 0.25, 0, 0.05, 0.5, 0, 0, 0.75, 0, 0.05, 1, 0, 0.05] });
  const f = fillFaces(d, r, 0.1);
  assert.deepEqual([f.filled, f.folded, [...f.skipped]], [[side], [], []]);
  assert.ok(fillOf(f.result).some((t) => fatness(t) <= 1e-3));
});
