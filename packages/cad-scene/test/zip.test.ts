import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { BrepBuilder, type BrepData, decode, openBrep } from '@ncotb/cad-brep';
import { cube } from '../../cad-brep/test/models.ts';
import { quads } from './meshes.ts';
import { edgeUsers, FallbackTessellator, joinEdges, joinResult, manyFacesGap, manyFacesMessage, oracleMeasures,
  openEdges, openEdgesMessage, TARGETS, type TessellationRequest, type TessellationResult, type Tessellator, tidyJob,
  type TidyRequest, ZIP_WIDTH, zipFaces, zipJoin, zippedMessage, zipResult } from '../src/index.ts';

const D = 0.1;
const DATA = path.join(import.meta.dirname, 'data');

/** The edge ids of a face (by id), as its loop uses them. */
function edgesOf(m: BrepData, face: number): number[] {
  const loop = decode.face(m, [...m.face.id].indexOf(face)).loops[0]!;
  return loop.kind === 'edge' ? loop.coedges.map((c) => decode.edge(m, c.edge).id!) : [];
}

type V3 = [number, number, number];
const P = (r: TessellationResult, i: number): V3 => [r.positions[3 * i]!, r.positions[3 * i + 1]!,
  r.positions[3 * i + 2]!];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

/**
 * A face's triangles in a result: their area, how many face against `facing` (a normal, else each corner's vertex
 * normal), and whether they make an oriented manifold (each mesh edge in at most two, run opposite ways).
 */
function faceMesh(r: TessellationResult, face: number, facing?: V3) {
  let area = 0, turned = 0, manifold = true;
  const runs = new Map<string, number>();
  const k = (i: number) => P(r, i).join(',');
  for (const f of r.faces.filter((x) => x.entityId === face)) {
    for (let t = f.start; t < f.start + f.count; t += 3) {
      const c = [0, 1, 2].map((j) => r.indices[t + j]!);
      const n = cross(sub(P(r, c[1]!), P(r, c[0]!)), sub(P(r, c[2]!), P(r, c[0]!)));
      area += Math.hypot(...n) / 2;
      const ref = facing ?? c.reduce((s, i) => [s[0] + r.normals![3 * i]!, s[1] + r.normals![3 * i + 1]!,
        s[2] + r.normals![3 * i + 2]!] as V3, [0, 0, 0] as V3);
      if (n[0] * ref[0] + n[1] * ref[1] + n[2] * ref[2] <= 0) turned++;
      for (let j = 0; j < 3; j++) {
        const a = k(c[j]!), b = k(c[(j + 1) % 3]!), s = a < b ? `${a}|${b}` : `${b}|${a}`, w = a < b ? 1 : 2;
        const was = runs.get(s) ?? 0;
        if (was & w) manifold = false;
        runs.set(s, was | w);
      }
    }
  }
  return { area, turned, manifold };
}

/** The length of a face's boundary (its mesh edges one of its triangles has). */
function perimeter(r: TessellationResult, face: number) {
  const n = new Map<string, number>(), len = new Map<string, number>();
  for (const f of r.faces.filter((x) => x.entityId === face)) for (let t = f.start; t < f.start + f.count; t += 3) {
    for (let j = 0; j < 3; j++) {
      const a = P(r, r.indices[t + j]!), b = P(r, r.indices[t + (j + 1) % 3]!), ka = a.join(','), kb = b.join(',');
      const s = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      n.set(s, (n.get(s) ?? 0) + 1); len.set(s, Math.hypot(...sub(a, b)));
    }
  }
  return [...n].reduce((s, [k, c]) => s + (c === 1 ? len.get(k)! : 0), 0);
}

/** A fixture: a composite cut to its faces from the fallback and their neighbours (workdir's mkfix.ts made them). */
function fixture(name: string) {
  const b = fs.readFileSync(path.join(DATA, `${name}.cbr`));
  const d = openBrep(new Uint8Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)));
  const j = JSON.parse(fs.readFileSync(path.join(DATA, `${name}.json`), 'utf8'));
  const arr = <T>(s: string, A: new (b: ArrayBuffer) => T) => {
    const x = Buffer.from(s, 'base64');
    return new A(x.buffer.slice(x.byteOffset, x.byteOffset + x.byteLength));
  };
  const r: TessellationResult = { origin: j.origin, faces: j.faces, edges: j.edges,
    positions: arr(j.positions, Float32Array), normals: arr(j.normals, Float32Array),
    indices: arr(j.indices, Uint32Array), edgePositions: arr(j.edgePositions, Float32Array), diagnostics: [] };
  const n = openEdges(d, r).open.length;
  return { d, r: { ...r, diagnostics: [{ severity: 'error' as const, message: openEdgesMessage(n) }] },
    taken: new Set<number>(j.taken), measured: j.measured as Record<string, number> };
}

// (#1039840 a sliver as narrow as the deflection: its neighbours' polylines alone set its area, to within the
// deflection x half its perimeter; #1039664 a strip wider than that, within 1 % of the measure.)
for (const [name, open, narrow] of [['zip-lmp1-172433', [509666, 509667, 509668, 509669], true],
  ['zip-lmp1-172427', [509262, 509271], false]] as const) {
  test(`zip: LMP1's ${name.slice(9)}, its face from SMLib open where the join can't close it, zipped: its edges `
    + 'closed, the face an oriented manifold facing its normals, its area SMLib\'s measure, the others\' triangles '
    + 'as they were', () => {
    const { d, r, taken, measured } = fixture(name);
    const [face] = [...taken];
    // (The cut's other open edges, its neighbours' meshes trimmed, stay as they are.)
    const others = openEdges(d, r).open.filter((e) => !open.includes(e as never)).sort();
    assert.deepEqual(openEdges(d, r).open.sort(), [...open, ...others].sort());
    assert.ok(open.every((e) => !joinEdges(d, r, D).joined.includes(e)));
    const z = zipFaces(d, r, D, taken);
    assert.deepEqual([z.zipped.sort(), z.open.sort(), z.faces, [...z.skipped]], [[...open], others, [face], []]);
    const after = faceMesh(z.result, face!), want = measured[String(face)]!;
    assert.equal(after.turned, 0);
    assert.ok(after.manifold);
    const bound = narrow ? D * perimeter(z.result, face!) / 2 : 0.01 * want;
    assert.ok(Math.abs(after.area - want) < bound, `${after.area} against ${want}`);
    // The neighbours' triangles and points as they were.
    for (const f of r.faces.filter((x) => x.entityId !== face)) {
      const g = z.result.faces.find((x) => x.entityId === f.entityId)!;
      const tri = (x: TessellationResult, s: number, c: number) => Array.from({ length: c }, (_, k) =>
        P(x, x.indices[s + k]!).join(','));
      assert.deepEqual(tri(z.result, g.start, g.count), tri(r, f.start, f.count), `face #${f.entityId}`);
    }
    // Deterministic.
    assert.deepEqual(zipFaces(d, r, D, taken).result, z.result);
    // zipResult: the note, the open-edge error gone.
    const zr = zipResult(d, r, D, taken);
    assert.deepEqual(zr.diagnostics, [{ severity: 'info', message: zippedMessage(open.length, [face!]) },
      ...(others.length ? [{ severity: 'error', message: openEdgesMessage(others.length) }] : [])]);
    // A neighbour's copy of a point of an open edge's polyline moved: past the width, its mesh not on the polyline,
    // not zipped; within it, zipped to the polyline, and the join closes what's left.
    const e = r.edges!.find((x) => x.entityId === open[0] && x.count > 2)!;
    const q = Array.from(r.edgePositions!.subarray(3 * (e.start + 1), 3 * (e.start + 1) + 3));
    const moved = (by: number) => {
      const positions = Float32Array.from(r.positions);
      for (let i = 0; i < positions.length / 3; i++) {
        if ([0, 1, 2].every((k) => positions[3 * i + k] === q[k])) positions[3 * i + 2]! += by;
      }
      return { ...r, positions };
    };
    assert.equal(zipFaces(d, moved(1), D, taken).skipped.get(face!), 'its neighbour\'s mesh not on the polyline');
    const near = zipFaces(d, moved(1e-3), D, taken);
    assert.deepEqual([near.faces, near.skipped.get(face!)], [[face], undefined]);
    assert.deepEqual(openEdges(d, joinResult(d, near.result, D)).open.filter((x) => (open as readonly number[])
      .includes(x)), []);
    // Not asked for this face, or with no open-edge error said, as it was.
    assert.equal(zipFaces(d, r, D, new Set()).result, r);
    assert.equal(zipResult(d, { ...r, diagnostics: [] }, D, taken).diagnostics.length, 0);
  });
}

const cubeModel = () => cube().finish();

/** Face 21's first corner (its copy alone) moved along its first side's line, outward, by `by` x the deflection. */
function cornerOff(d: BrepData, by: number) {
  const base = quads(d), f = base.faces.find((x) => x.entityId === 21)!;
  const c0 = P(base, base.indices[f.start]!), c1 = P(base, base.indices[f.start + 1]!);
  const u = sub(c0, c1), l = Math.hypot(...u);
  return quads(d, { face: 21, corner: 0, by: u.map((x) => (by * D * x) / l) as V3 });
}

/** The face's normal, out of the cube (for faceMesh's facing). */
function outward(r: TessellationResult, face: number): V3 {
  const f = r.faces.find((x) => x.entityId === face)!;
  const c = [0, 1, 2].map((j) => P(r, r.indices[f.start + j]!));
  return cross(sub(c[1]!, c[0]!), sub(c[2]!, c[0]!));
}

test('zip: a face\'s corner off its edges\' end by more than JOIN_CORNER, within the width: not joined, zipped (its '
  + 'loop again from the polylines); the face its area, none turned, the other faces as they were', () => {
  const d = cubeModel();
  const r = cornerOff(d, 0.8);
  const [e0, , , e3] = edgesOf(d, 21);
  const open = [e0!, e3!].sort((a, b) => a - b);
  assert.deepEqual(openEdges(d, r).open.sort((a, b) => a - b), open);
  assert.deepEqual(joinEdges(d, r, D).joined, []);
  const z = zipFaces(d, r, D, new Set([21]));
  assert.deepEqual([z.zipped.sort((a, b) => a - b), z.open, z.faces], [open, [], [21]]);
  const m = faceMesh(z.result, 21, outward(r, 21));
  assert.deepEqual([m.turned, m.manifold], [0, true]);
  assert.ok(Math.abs(m.area - 1) < 1e-6, `${m.area}`);
  for (const f of z.result.faces) if (f.entityId !== 21) assert.equal(f.count, 6);
});

test('zip: a corner off by more than the width not zipped; within its vertex\'s tolerance of it, zipped', () => {
  const d = cubeModel();
  const r = cornerOff(d, 1.5 * ZIP_WIDTH);
  const z = zipFaces(d, r, D, new Set([21]));
  assert.deepEqual([z.zipped, z.skipped.get(21)], [[], 'its boundary off the polylines by more than the width']);
  assert.equal(z.result, r);
  // (zipJoin: the result as it was, so the join it made to choose the faces, the edges still open.)
  const ro = { ...r, diagnostics: [{ severity: 'error' as const, message: openEdgesMessage(2) }] };
  const zj = zipJoin(d, ro, D, new Set([21]));
  assert.equal(zj.result, ro);
  assert.deepEqual([zj.joined, zj.joined?.open.length], [joinEdges(d, ro, D), 2]);
  // The corner's vertex given a tolerance of twice the deflection: within it.
  const f = decode.face(d, [...d.face.id].indexOf(21)).loops[0]!;
  const c = f.kind === 'edge' ? f.coedges[0]! : undefined;
  const e = decode.edge(d, c!.edge), v = c!.orientation === 'forward' ? e.start! : e.end!;
  const t = Float64Array.from(d.vertex.tolerance);
  t[v] = 2 * D;
  const dt = { ...d, vertex: { ...d.vertex, tolerance: t } } as BrepData;
  const zt = zipFaces(dt, r, D, new Set([21]));
  assert.equal(zt.zipped.length, 2);
  assert.deepEqual(zt.open, []);
});

/**
 * A result with face 21's copy moved out of the cube by 0.8 x the deflection (every edge of it open, its corners off
 * their ends by more than JOIN_CORNER) and made a fan from its middle, that raised by `up` x the deflection.
 */
function raised(d: BrepData, up: number) {
  const r = quads(d), f = r.faces.find((x) => x.entityId === 21)!;
  const cs = [0, 1, 2, 5].map((k) => r.indices[f.start + k]!);
  const n = outward(r, 21), l = Math.hypot(...n), u = n.map((x) => x / l);
  const positions = Float32Array.from(r.positions);
  for (const i of cs) for (let j = 0; j < 3; j++) positions[3 * i + j]! += 0.8 * D * u[j]!;
  const mid = [0, 1, 2].map((j) => cs.reduce((s, i) => s + positions[3 * i + j]!, 0) / 4 + (up - 0.8) * D * u[j]!);
  const m = positions.length / 3;
  const fan = cs.flatMap((i, k) => [i, cs[(k + 1) % 4]!, m]);
  const indices: number[] = [];
  const faces = r.faces.map((x) => {
    const start = indices.length;
    indices.push(...(x.entityId === 21 ? fan : r.indices.subarray(x.start, x.start + x.count)));
    return { ...x, start, count: indices.length - start };
  });
  return { ...r, positions: Float32Array.from([...positions, ...mid]), indices: Uint32Array.from(indices), faces };
}

test('zip: a face all of whose edges are open made again from its polylines alone; not where its old points would '
  + 'lie off the new triangles by more than the width', () => {
  const d = cubeModel();
  const flat = raised(d, 0.8);
  assert.equal(openEdges(d, flat).open.length, 4);
  assert.deepEqual(joinEdges(d, flat, D).joined, []);
  const near = zipFaces(d, flat, D, new Set([21]));
  assert.deepEqual([near.zipped.length, near.open], [4, []]);
  const m = faceMesh(near.result, 21, outward(flat, 21));
  assert.deepEqual([m.turned, m.manifold], [0, true]);
  assert.ok(Math.abs(m.area - 1) < 1e-6, `${m.area}`);
  const far = zipFaces(d, raised(d, 2), D, new Set([21]));
  assert.deepEqual([far.zipped, far.skipped.get(21)], [[], 'its old points off the new triangles by more than the '
    + 'width']);
});

/**
 * A strip on the plane z = 0 (face 21) between circles of radius 10 and 9.7 about z: its loop the outer arc from 0 to
 * `sweep` degrees, its end there (a line to the inner circle `taper` degrees back, in pieces cut at the fractions
 * `cuts` along it), the inner arc back to `taper`, the line to the start; its coedges from the `start`th. Each edge
 * shared with a face of its own (from 22, the edge and a line back, a fan from a point below it), and a result: the
 * strip's mesh quads between the arcs every 4 degrees of the outer (facing +z), the arcs' polylines every 2 and the
 * lines' with their midpoint, so every edge is open. With `third`, the outer arc a third face's too (its own line back,
 * its fan), and a second polyline for the arc, `third` above the first.
 */
function curledStrip(sweep: number, taper = 0, cuts: number[] = [], start = 0, third?: number) {
  const b = new BrepBuilder(), a = (sweep * Math.PI) / 180, tp = (taper * Math.PI) / 180, R = 10, r = 9.7;
  const pt = (rad: number, t: number): V3 => [rad * Math.cos(t), rad * Math.sin(t), 0];
  const lerp = (p: V3, q: V3, f: number): V3 => [p[0] + f * (q[0] - p[0]), p[1] + f * (q[1] - p[1]), 0];
  const axis = { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] };
  const arcPts = (rad: number, step: number, from: number, to: number) => {
    const n = Math.max(1, Math.round((to - from) / ((step * Math.PI) / 180)));
    return Array.from({ length: n + 1 }, (_, i) => pt(rad, from + (i * (to - from)) / n));
  };
  const line = (p: V3, q: V3) => {
    const d = sub(q, p), l = Math.hypot(...d);
    return b.addCurve({ kind: 'line', point: p, direction: d.map((x) => x / l), magnitude: l });
  };
  const fr = [0, ...cuts, 1], end = (f: number) => lerp(pt(R, a), pt(r, a - tp), f);
  const vs = [pt(R, 0), ...fr.map(end), pt(r, tp)].map((p, k) => b.addVertex({ point: p, id: 1 + k }));
  const vIn = vs[vs.length - 1]!, vEnd = vs[vs.length - 2]!;
  // The loop's edges, each with its use's orientation and its polyline in the loop's order.
  const loop: [number, 'forward' | 'reversed', V3[]][] = [];
  const arcEdge = (rad: number, v0: number, v1: number, from: number, to: number) => b.addEdge({ curve: b.addCurve({
    kind: 'circle', position: axis, radius: rad }), start: v0, end: v1, sameSense: true, range: [from, to],
  id: 11 + loop.length });
  const lineEdge = (p: V3, q: V3, v0: number, v1: number) => b.addEdge({ curve: line(p, q), start: v0, end: v1,
    sameSense: true, range: [0, 1], id: 11 + loop.length });
  loop.push([arcEdge(R, vs[0]!, vs[1]!, 0, a), 'forward', arcPts(R, 2, 0, a)]);
  for (let k = 0; k + 1 < fr.length; k++) {
    const p = end(fr[k]!), q = end(fr[k + 1]!);
    loop.push([lineEdge(p, q, vs[1 + k]!, vs[2 + k]!), 'forward', [p, lerp(p, q, 0.5), q]]);
  }
  loop.push([arcEdge(r, vIn, vEnd, tp, a - tp), 'reversed', arcPts(r, 2, tp, a - tp).reverse()]);
  const p0 = pt(r, tp), q0 = pt(R, 0);
  loop.push([lineEdge(p0, q0, vIn, vs[0]!), 'forward', [p0, lerp(p0, q0, 0.5), q0]]);
  const plane = b.addSurface({ kind: 'plane', position: axis });
  const face = (id: number, coedges: { edge: number; orientation: 'forward' | 'reversed' }[]) => b.addFace({
    surface: plane, sameSense: true, loops: [{ kind: 'edge', bound: 'outer', sense: true, coedges }], id });
  const uses = loop.map(([edge, orientation]) => ({ edge, orientation }));
  const faces = [face(21, [...uses.slice(start), ...uses.slice(0, start)])];
  const positions: number[] = [], indices: number[] = [], rFaces: TessellationResult['faces'] = [];
  const edgePositions: number[] = [], edges: NonNullable<TessellationResult['edges']> = [];
  const add = (p: V3) => { positions.push(...p); return positions.length / 3 - 1; };
  const o = arcPts(R, 4, 0, a).map(add), n = arcPts(r, (4 * (a - 2 * tp)) / a, tp, a - tp).map(add);
  for (let i = 0; i + 1 < o.length; i++) indices.push(n[i]!, o[i]!, o[i + 1]!, n[i]!, o[i + 1]!, n[i + 1]!);
  rFaces.push({ entityId: 21, start: 0, count: indices.length });
  loop.forEach(([edge, orientation, P], k) => {
    const back = b.addEdge({ curve: line(P[P.length - 1]!, P[0]!), start: vs[0]!, end: vs[0]!, sameSense: true,
      range: [0, 1], id: 51 + k });
    faces.push(face(22 + k, [{ edge, orientation: orientation === 'forward' ? 'reversed' : 'forward' },
      { edge: back, orientation: 'forward' }]));
    const own = orientation === 'forward' ? P : [...P].reverse();
    edges.push({ entityId: 11 + k, start: edgePositions.length / 3, count: own.length, kind: 'shared' });
    for (const p of own) edgePositions.push(...p);
    const c = P[Math.floor(P.length / 2)]!, apex = add([c[0] * 1.02, c[1] * 1.02, -1]), ps = P.map(add);
    const s0 = indices.length;
    for (let i = 0; i + 1 < ps.length; i++) indices.push(ps[i + 1]!, ps[i]!, apex);
    rFaces.push({ entityId: 22 + k, start: s0, count: indices.length - s0 });
  });
  if (third !== undefined) {
    const [edge, , P] = loop[0]!, up = P.map((p): V3 => [p[0], p[1], p[2] + third]);
    const back = b.addEdge({ curve: line(P[P.length - 1]!, P[0]!), start: vs[0]!, end: vs[0]!, sameSense: true,
      range: [0, 1], id: 90 });
    faces.push(face(30, [{ edge, orientation: 'reversed' }, { edge: back, orientation: 'forward' }]));
    edges.push({ entityId: 11, start: edgePositions.length / 3, count: up.length, kind: 'shared' });
    for (const p of up) edgePositions.push(...p);
    const apex = add([0, 0, 1]), ps = up.map(add), s0 = indices.length;
    for (let i = 0; i + 1 < ps.length; i++) indices.push(ps[i]!, ps[i + 1]!, apex);
    rFaces.push({ entityId: 30, start: s0, count: indices.length - s0 });
  }
  const shell = b.addShell({ kind: 'open', faces: faces.map((f) => ({ face: f, sense: true })) });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: shell, sense: true }] }) });
  const r0: TessellationResult = { origin: [0, 0, 0], positions: Float32Array.from(positions),
    indices: Uint32Array.from(indices), faces: rFaces, edgePositions: Float32Array.from(edgePositions), edges,
    diagnostics: [] };
  // (Its exact area: the annulus' sector less the end's taper, the triangle between the outer end, the inner end and
  // the inner circle's point at the sweep, to first order.)
  return { d: b.finish(), r: r0, ids: loop.map((_, k) => 11 + k), area: ((R * R - r * r) * a) / 2 };
}

/** The longest edge of a face's triangles. */
function longestEdge(r: TessellationResult, face: number) {
  let m = 0;
  for (const f of r.faces.filter((x) => x.entityId === face)) for (let t = f.start; t < f.start + f.count; t += 3) {
    for (let j = 0; j < 3; j++) {
      m = Math.max(m, Math.hypot(...sub(P(r, r.indices[t + j]!), P(r, r.indices[t + (j + 1) % 3]!))));
    }
  }
  return m;
}

test('zip: a face of one loop all open, curled past where its farthest point from its start is its other end, split '
  + 'at two of its corners instead: of the splits that zip, the one with the shortest longest new edge (its sides '
  + 'paired); short of that curl, at the farthest point', () => {
  const check = (s: ReturnType<typeof curledStrip>, what: string, area: boolean) => {
    const { d, r, ids } = s;
    assert.deepEqual(openEdges(d, r).open, ids, what);
    const z = zipFaces(d, r, D, new Set([21]));
    assert.deepEqual([[...z.zipped].sort((x, y) => x - y), z.open, [...z.skipped]], [ids, [], []], what);
    const m = faceMesh(z.result, 21, [0, 0, 1]);
    assert.deepEqual([m.turned, m.manifold], [0, true], what);
    // (The polylines' chords: within 0.1 % of the exact area.)
    if (area) assert.ok(Math.abs(m.area - s.area) < 1e-3 * s.area, `${what}: ${m.area} against ${s.area}`);
    // (Across the strip, 0.3 wide, between points 2 degrees apart on its sides: under 0.5; a split pairing a side
    // with a tapered end's piece reaches along the end, 0.87 to 2.25 here.)
    assert.ok(longestEdge(z.result, 21) < 0.5, `${what}: ${longestEdge(z.result, 21)}`);
  };
  for (const sweep of [120, 200, 300]) check(curledStrip(sweep), `${sweep}`, true);
  // (Its end tapered over 5 degrees, cut in two: six splits zip, the best neither the first nor the last tried from
  // some starts.)
  for (let start = 0; start < 5; start++) check(curledStrip(300, 5, [0.9], start), `tapered, from ${start}`, false);
});

test('zip: a face with an open edge of three or more faces not zipped, the edge and its polylines\' gap named in '
  + 'zipJoin\'s note (the result\'s mesh as it was, the join made of it kept)', () => {
  const { d, r } = curledStrip(120, 0, [], 0, 0.2);
  const z = zipFaces(d, r, D, new Set([21]));
  assert.deepEqual([z.zipped, [...z.skipped]], [[], [[21, 'an open edge of three or more faces']]]);
  assert.equal(z.manyFaces.length, 1);
  const [m] = z.manyFaces;
  assert.deepEqual([m!.edge, m!.polylines], [11, 2]);
  assert.ok(Math.abs(m!.gap - 0.2) < 1e-6, `${m!.gap}`);
  const ro = { ...r, diagnostics: [{ severity: 'error' as const, message: openEdgesMessage(openEdges(d, r).open
    .length) }] };
  const zj = zipJoin(d, ro, D, new Set([21]));
  assert.deepEqual(zj.result.diagnostics, [...ro.diagnostics, { severity: 'info', message: '1 open edge of three or '
    + 'more faces not zipped (not a manifold in the model: left to the join): #11 (its 2 polylines up to 0.200 '
    + 'apart)' }]);
  assert.deepEqual([zj.result.positions, zj.result.indices], [r.positions, r.indices]);
  assert.deepEqual(zj.joined, joinEdges(d, ro, D));
  // (Two such edges, each face's: named in order.)
  const two = zipFaces(d, r, D, new Set([21, 30]));
  assert.deepEqual(two.manyFaces.map((x) => x.edge), [11]);
  // (Without the third face: zipped, nothing said of it.)
  const plain = curledStrip(120);
  const zp = zipJoin(plain.d, { ...plain.r, diagnostics: [{ severity: 'error', message: openEdgesMessage(4) }] }, D,
    new Set([21]));
  assert.ok(!zp.result.diagnostics.some((x) => x.message.includes('three or more')));
});

test('zipJoin: a face zipped and another with an open edge of three or more faces: both notes', () => {
  // The unit cube with a fin standing on its top face's edge 13 (from (0, 0, 1) to (1, 0, 1)): face 27, so edge 13 is
  // three faces'. Face 21's corner off its edge's end (zipped), face 22's at edge 13's start too (not zipped).
  const b = cube();
  const v = [[0, 0, 2], [1, 0, 2]].map((point, k) => b.addVertex({ point, id: 40 + k }));
  const line = (p: V3, q: V3) => b.addCurve({ kind: 'line', point: p, direction: sub(q, p), magnitude: 1 });
  const e1 = b.addEdge({ curve: line([1, 0, 1], [1, 0, 2]), start: 5, end: v[1]!, sameSense: true, range: [0, 1],
    id: 42 });
  const e2 = b.addEdge({ curve: line([1, 0, 2], [0, 0, 2]), start: v[1]!, end: v[0]!, sameSense: true, range: [0, 1],
    id: 43 });
  const e3 = b.addEdge({ curve: line([0, 0, 2], [0, 0, 1]), start: v[0]!, end: 4, sameSense: true, range: [0, 1],
    id: 44 });
  const plane = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 1], axis: [0, -1, 0], xDir: [1, 0, 0] } });
  const fin = b.addFace({ surface: plane, sameSense: true, loops: [{ kind: 'edge', bound: 'outer', sense: true,
    coedges: [{ edge: 4, orientation: 'forward' }, { edge: e1, orientation: 'forward' },
      { edge: e2, orientation: 'forward' }, { edge: e3, orientation: 'forward' }] }], id: 27 });
  b.addShell({ kind: 'open', faces: [{ face: fin, sense: true }] });
  const d = b.finish();
  assert.deepEqual([edgeUsers(d).get(13)!.length, edgeUsers(d).get(13)!.includes(27)], [3, true]);
  const r1 = cornerOff(d, 0.8), f22 = r1.faces.find((x) => x.entityId === 22)!;
  const c0 = r1.indices[f22.start]!, a = P(r1, c0), c = P(r1, r1.indices[f22.start + 1]!), u = sub(a, c);
  const l = Math.hypot(...u), positions = Float32Array.from(r1.positions);
  for (let j = 0; j < 3; j++) positions[3 * c0 + j]! += (0.8 * D * u[j]!) / l;
  const r = { ...r1, positions };
  const ro = { ...r, diagnostics: [{ severity: 'error' as const, message: openEdgesMessage(openEdges(d, r).open
    .length) }] };
  const z = zipJoin(d, ro, D, new Set([21, 22]));
  assert.deepEqual(z.result.diagnostics.map((x) => x.message.replace(/:.*/, '')), ['2 edges zipped',
    '1 open edge of three or more faces not zipped (not a manifold in the model', '1 edges along which the meshes '
    + 'of the faces they join don\'t meet']);
  // (Face 22's corner moved along edge 13's line: the edge open by its mesh lacking the polyline's end, not by
  // openEdges; edge 16 open by both.)
  assert.deepEqual(openEdges(d, z.result).open, [16]);
  assert.ok(z.result.diagnostics[1]!.message.endsWith('#13 (1 polyline)'), z.result.diagnostics[1]!.message);
});

test('manyFacesMessage: one polyline, none, several edges (ten named at most); manyFacesGap: none, one, apart', () => {
  assert.equal(manyFacesMessage([{ edge: 5, polylines: 1, gap: 0 }, { edge: 6, polylines: 0, gap: 0 }]), '2 open edges '
    + 'of three or more faces not zipped (not a manifold in the model: left to the join): #5 (1 polyline), #6 (0 '
    + 'polylines)');
  const eleven = Array.from({ length: 11 }, (_, k) => ({ edge: k + 1, polylines: 2, gap: 0.5 }));
  assert.ok(manyFacesMessage(eleven).endsWith('#10 (its 2 polylines up to 0.500 apart), ...'));
  assert.deepEqual([manyFacesGap([]), manyFacesGap([[[0, 0, 0], [1, 0, 0]]])], [0, 0]);
  // (The farthest where the last point looked at is on the other: 0.3 at the first ends, 0 at the last.)
  assert.ok(Math.abs(manyFacesGap([[[0, 0, 0], [1, 0, 0]], [[0, 0, 0.3], [1, 0, 0]]]) - 0.3) < 1e-12);
  // (The farthest of either's points from the other: the short one's from the long one 0, the long one's end 1.)
  assert.equal(manyFacesGap([[[0, 0, 0], [1, 0, 0]], [[0, 0, 0], [2, 0, 0]]]), 1);
});

/**
 * A ring on the plane z = 0 (face 21) between circles of radius 10 and 7 about z, each a closed edge (11 outer from
 * 0 degrees, 12 inner from 100: their polylines start apart) shared with a face of its own (22 the disk within, 23 a
 * ring without; meshed as fans with the circle's polyline every 5 degrees), and the ring's own mesh quads between the
 * circles every 10 degrees: both edges open.
 */
function ringModel(innerTol?: number) {
  const b = new BrepBuilder(), R = 10, r = 7, axis = { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] };
  const pt = (rad: number, t: number): V3 => [rad * Math.cos(t), rad * Math.sin(t), 0];
  const a0 = (100 * Math.PI) / 180;
  const vo = b.addVertex({ point: pt(R, 0), id: 1 }), vi = b.addVertex({ point: pt(r, a0), id: 2,
    ...(innerTol ? { tolerance: innerTol } : {}) });
  const circle = (rad: number, v: number, from: number, id: number) => b.addEdge({ curve: b.addCurve({
    kind: 'circle', position: axis, radius: rad }), start: v, end: v, sameSense: true,
  range: [from, from + 2 * Math.PI], id });
  const outer = circle(R, vo, 0, 11), inner = circle(r, vi, a0, 12);
  const plane = b.addSurface({ kind: 'plane', position: axis });
  const loop = (edge: number, orientation: 'forward' | 'reversed', bound: 'outer' | 'inner') => ({
    kind: 'edge' as const, bound, sense: true, coedges: [{ edge, orientation }] });
  const faces = [b.addFace({ surface: plane, sameSense: true, loops: [loop(outer, 'forward', 'outer'),
    loop(inner, 'reversed', 'inner')], id: 21 }),
  b.addFace({ surface: plane, sameSense: true, loops: [loop(inner, 'forward', 'outer')], id: 22 }),
  b.addFace({ surface: plane, sameSense: true, loops: [loop(outer, 'reversed', 'outer')], id: 23 })];
  const shell = b.addShell({ kind: 'open', faces: faces.map((f) => ({ face: f, sense: true })) });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: shell, sense: true }] }) });
  // (Closed, from `from` degrees: the last point the first, exactly.)
  const circlePts = (rad: number, step: number, from = 0) => Array.from({ length: 360 / step + 1 },
    (_, i) => pt(rad, (((from + i * step) % 360) * Math.PI) / 180));
  const positions: number[] = [], indices: number[] = [], faces2: TessellationResult['faces'] = [];
  const add = (p: V3) => { positions.push(...p); return positions.length / 3 - 1; };
  const o = circlePts(R, 10).map(add), n = circlePts(r, 10).map(add);
  for (let i = 0; i + 1 < o.length; i++) indices.push(n[i]!, o[i]!, o[i + 1]!, n[i]!, o[i + 1]!, n[i + 1]!);
  faces2.push({ entityId: 21, start: 0, count: indices.length });
  // (The disk a fan from its centre; the ring without a fan from points below the circle.)
  const di = circlePts(r, 5, 100).map(add), c = add([0, 0, 0]), s0 = indices.length;
  for (let i = 0; i + 1 < di.length; i++) indices.push(c, di[i]!, di[i + 1]!);
  faces2.push({ entityId: 22, start: s0, count: indices.length - s0 });
  const ou = circlePts(R, 5).map(add), s1 = indices.length;
  for (let i = 0; i + 1 < ou.length; i++) {
    const a = ou[i]!, z = add([positions[3 * a]! * 1.2, positions[3 * a + 1]! * 1.2, -1]);
    indices.push(ou[i + 1]!, a, z);
  }
  faces2.push({ entityId: 23, start: s1, count: indices.length - s1 });
  const edgePositions: number[] = [], edges: NonNullable<TessellationResult['edges']> = [];
  for (const [id, P] of [[11, circlePts(R, 5)], [12, circlePts(r, 5, 100)]] as [number, V3[]][]) {
    edges.push({ entityId: id, start: edgePositions.length / 3, count: P.length, kind: 'shared' });
    for (const p of P) edgePositions.push(...p);
  }
  return { d: b.finish(), r: { origin: [0, 0, 0] as V3, positions: Float32Array.from(positions),
    indices: Uint32Array.from(indices), faces: faces2, edgePositions: Float32Array.from(edgePositions), edges,
    diagnostics: [] } as TessellationResult, area: Math.PI * (R * R - r * r) };
}

test('zip: a ring (two loops, each one closed run): the band between its loops\' polylines from their nearest points',
  () => {
  const { d, r, area } = ringModel();
  assert.deepEqual(openEdges(d, r).open, [11, 12]);
  const z = zipFaces(d, r, D, new Set([21]));
  assert.deepEqual([[...z.zipped].sort((a, b) => a - b), z.open, [...z.skipped]], [[11, 12], [], []]);
  const m = faceMesh(z.result, 21, [0, 0, 1]);
  assert.deepEqual([m.turned, m.manifold], [0, true]);
  // (The polylines' chords every 5 degrees: within 0.2 % of the exact area.)
  assert.ok(Math.abs(m.area - area) < 2e-3 * area, `${m.area} against ${area}`);
  // Its inner loop's polyline turned the other way round its points (its use's way): the same ring.
  const flipped = { ...r, edgePositions: Float32Array.from(r.edgePositions!) };
  const e12 = r.edges!.find((e) => e.entityId === 12)!;
  const pts = Array.from({ length: e12.count }, (_, i) => Array.from(r.edgePositions!.subarray(3 * (e12.start + i),
    3 * (e12.start + i) + 3))).reverse();
  pts.forEach((p, i) => flipped.edgePositions.set(p, 3 * (e12.start + i)));
  const zf = zipFaces(d, flipped, D, new Set([21]));
  assert.deepEqual([[...zf.zipped].sort((a, b) => a - b), zf.open], [[11, 12], []]);
  assert.deepEqual(faceMesh(zf.result, 21, [0, 0, 1]).turned, 0);
  // Its old mesh lifted 0.3 at the inner loop's vertex (past the width): zipped only where that vertex's tolerance
  // covers it (the old points checked within both loops' vertices').
  const lifted = (x: ReturnType<typeof ringModel>) => {
    const positions = Float32Array.from(x.r.positions), v = [7 * Math.cos((100 * Math.PI) / 180), 7 * Math.sin((100
      * Math.PI) / 180)];
    const f = x.r.faces.find((g) => g.entityId === 21)!;
    for (const i of new Set(x.r.indices.subarray(f.start, f.start + f.count))) {
      if (Math.hypot(positions[3 * i]! - v[0]!, positions[3 * i + 1]! - v[1]!) < 1e-4) positions[3 * i + 2]! += 0.3;
    }
    return { ...x.r, positions };
  };
  assert.equal(zipFaces(d, lifted(ringModel()), D, new Set([21])).skipped.get(21), 'its boundary off the polylines '
    + 'by more than the width');
  // (A tolerance covering the lifted point's two segments, each 1.2 long.)
  const tol = ringModel(1.5);
  assert.deepEqual(zipFaces(tol.d, lifted(tol), D, new Set([21])).faces, [21]);
});

test('zip: an open edge whose other face is to be zipped too not zipped', () => {
  const d = cubeModel();
  const r = cornerOff(d, 0.8);
  const [e0] = edgesOf(d, 21);
  const nbr = [...d.face.id].find((f) => f !== 21 && edgesOf(d, f).includes(e0!))!;
  const both = zipFaces(d, r, D, new Set([21, nbr]));
  assert.equal(both.skipped.get(21), 'an open edge not shared with the other backend\'s face alone');
});

/**
 * `r` with face `face` meshed as `tris` (corners indices into `pts`, new vertices), and where `polylines` names an
 * edge (by id) its polyline those points.
 */
function withMesh(r: TessellationResult, face: number, pts: number[][], tris: number[],
  polylines: Map<number, number[][]> = new Map()): TessellationResult {
  const base = r.positions.length / 3;
  const indices: number[] = [];
  const faces = r.faces.map((x) => {
    const start = indices.length;
    if (x.entityId === face) indices.push(...tris.map((i) => base + i));
    else indices.push(...r.indices.subarray(x.start, x.start + x.count));
    return { ...x, start, count: indices.length - start };
  });
  const ep: number[] = [];
  const edges = r.edges!.map((e) => {
    const q = polylines.get(e.entityId!), start = ep.length / 3;
    ep.push(...(q ? q.flat() : r.edgePositions!.subarray(3 * e.start, 3 * (e.start + e.count))));
    return { ...e, start, count: ep.length / 3 - start };
  });
  return { ...r, positions: Float32Array.from([...r.positions, ...pts.flat()]), indices: Uint32Array.from(indices),
    faces, edges, edgePositions: Float32Array.from(ep) };
}

// (Face 21 is the cube's z = 0 face, (0, 0) to (1, 1); its edges 9 (x = 0), 10 (y = 1), 11 (x = 1), 12 (y = 0).)

test('zip: a face stopping short of its corner (a polyline farther than the width from its old boundary) not '
  + 'zipped', () => {
  const d = cubeModel();
  const r = withMesh(quads(d), 21, [[0, 0.3, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0], [0.3, 0, 0]],
    [0, 1, 2, 0, 2, 3, 0, 3, 4]);
  assert.deepEqual(openEdges(d, r).open.sort((x, y) => x - y), [9, 12]);
  const z = zipFaces(d, r, D, new Set([21]));
  assert.deepEqual([z.zipped, z.skipped.get(21)], [[], 'a polyline off its old boundary by more than the width']);
});

test('zip: a face whose band along the edge would lie over its kept triangles (its old boundary outside the '
  + 'polyline, its triangles\' inner corners too) not zipped', () => {
  const d = cubeModel();
  // Face 21's side along edge 9 bulging 0.06 out of it, the needles' inner corners 0.03 out; its neighbour along
  // edge 9 (the x = 0 face) with a point of its own at its middle, the polyline's.
  const S = [[0, 0, 0], [-0.06, 0.25, 0], [-0.06, 0.5, 0], [-0.06, 0.75, 0], [0, 1, 0]];
  const R = [[-0.03, 0.375, 0], [-0.03, 0.625, 0]], C = [[1, 1, 0], [1, 0, 0]];
  const [v0, s1, s2, s3, v2, r1, r2, c2, c3] = [0, 1, 2, 3, 4, 5, 6, 7, 8];
  let r = withMesh(quads(d), 21, [...S, ...R, ...C], [v0!, s1!, r1!, s1!, s2!, r1!, s2!, r2!, r1!, s2!, s3!, r2!, s3!,
    v2!, r2!, v0!, r1!, c3!, r1!, r2!, c3!, r2!, c2!, c3!, r2!, v2!, c2!], new Map([[9, [[0, 0, 0], [0, 0.5, 0],
    [0, 1, 0]]]]));
  const nbr = [...d.face.id].find((f) => f !== 21 && edgesOf(d, f).includes(9))!;
  r = withMesh(r, nbr, [[0, 0.5, 0], [0, 1, 0], [0, 1, 1], [0, 0, 1], [0, 0, 0]], [0, 2, 1, 0, 3, 2, 0, 4, 3]);
  assert.deepEqual(openEdges(d, r).open, [9]);
  assert.equal(joinEdges(d, r, D).skipped.get(9), 'a split would turn a triangle over');
  const z = zipFaces(d, r, D, new Set([21]));
  assert.deepEqual([z.zipped, z.skipped.get(21)], [[], 'its triangles then overlapping']);
});

test('zip: a band along two edges at a corner off their end, the face\'s triangles away from them kept', () => {
  const d = cubeModel();
  // Face 21 a fan from its middle, its corner at (0, 0) 0.08 off along edge 12's line, a point on each of edges 9 and
  // 12 0.02 inside them.
  const pts = [[0, -0.08, 0], [0.02, 0.5, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0], [0.5, 0.02, 0], [0.5, 0.5, 0]];
  const tris = [0, 1, 6, 0, 6, 5, 1, 2, 6, 2, 3, 6, 3, 4, 6, 4, 5, 6];
  const r = withMesh(quads(d), 21, pts, tris);
  assert.deepEqual(openEdges(d, r).open.sort((x, y) => x - y), [9, 12]);
  assert.deepEqual(joinEdges(d, r, D).joined, []);
  const z = zipFaces(d, r, D, new Set([21]));
  assert.deepEqual([z.zipped.sort((x, y) => x - y), z.open], [[9, 12], []]);
  const m = faceMesh(z.result, 21, [0, 0, -1]);
  assert.deepEqual([m.turned, m.manifold], [0, true]);
  assert.ok(Math.abs(m.area - 1) < 1e-6, `${m.area}`);
  // The two triangles away from those edges kept.
  const f = z.result.faces.find((x) => x.entityId === 21)!;
  const tri = (k: number) => [0, 1, 2].map((j) => P(z.result, z.result.indices[f.start + k + j]!).join(',')).join(' ');
  const all = Array.from({ length: f.count / 3 }, (_, k) => tri(3 * k));
  assert.deepEqual(all.slice(0, 2), ['0,1,0 1,1,0 0.5,0.5,0', '1,1,0 1,0,0 0.5,0.5,0']);
});

/** A backend answering with `r` and the open-edge error its open edges make. */
function backend(d: BrepData, r: TessellationResult): Tessellator {
  return {
    info: { name: 'fake', version: '1', license: 'x', formats: ['cad-brep'], supportsFaceIds: true,
      supportsEdges: true, supportsCurves: false },
    init: async () => {},
    tessellate: async () => {
      const n = openEdges(d, r).open.length;
      return { ...r, diagnostics: n ? [{ severity: 'error', message: openEdgesMessage(n) }] : [] };
    },
    dispose: () => {},
  };
}

test('the fallback zips its composite: a face the primary failed taken from the fallback, its corner off, closed; '
  + 'with zip false left open', async () => {
  const d = cubeModel();
  const good = quads(d);
  const primary = { ...good, faces: good.faces.map((f) => (f.entityId === 21 ? { ...f, count: 0 } : f)) };
  const req: TessellationRequest = { format: 'cad-brep', data: new Uint8Array(d.buffer), linearDeflection: D,
    angularDeflection: 0.5, edges: true };
  const on = await new FallbackTessellator(backend(d, primary), backend(d, cornerOff(d, 0.8))).tessellate(req);
  assert.deepEqual(openEdges(d, on).open, []);
  assert.ok(on.diagnostics.some((x) => x.message === zippedMessage(2, [21])), JSON.stringify(on.diagnostics));
  assert.ok(!on.diagnostics.some((x) => x.severity === 'error'));
  const off = await new FallbackTessellator(backend(d, primary), backend(d, cornerOff(d, 0.8)), { zip: false })
    .tessellate(req);
  assert.equal(openEdges(d, off).open.length, 2);
});

test('the fallback\'s tidier: results tidied by it (as a worker would, its input and output cloned) the same as '
  + 'here, the composite with its faces taken, by target and not; one that fails tidied here', async () => {
  const d = cubeModel();
  const good = quads(d);
  const measured = (r: TessellationResult) => ({ ...r, measures: [21, 22, 23, 24, 25, 26].map((entityId) => ({
    entityId, area: 1, perimeter: 4, valid: true })), oracle: oracleMeasures(d) });
  const primary = measured({ ...good, faces: good.faces.map((f) => (f.entityId === 21 ? { ...f, count: 0 } : f)) });
  const fb = measured(cornerOff(d, 0.8));
  for (const target of [undefined, TARGETS.rendering]) {
    const req: TessellationRequest = { format: 'cad-brep', data: new Uint8Array(d.buffer), linearDeflection: D,
      angularDeflection: 0.5, edges: true, ...(target ? { target } : {}) };
    const here = await new FallbackTessellator(backend(d, primary), backend(d, fb)).tessellate(req);
    const asked: TidyRequest[] = [];
    const tidier = async (q: TidyRequest) => { asked.push(q); return structuredClone(tidyJob(structuredClone(q))); };
    const there = await new FallbackTessellator(backend(d, primary), backend(d, fb), { tidier }).tessellate(req);
    assert.deepEqual(there, here, `target ${target?.name}`);
    assert.ok(here.diagnostics.some((x) => x.message === zippedMessage(2, [21])), JSON.stringify(here.diagnostics));
    // (Each backend's result, then the composite with face 21 from the fallback.)
    assert.deepEqual(asked.map((q) => q.options.taken ?? []), [[], [], [21]], `target ${target?.name}`);
    assert.ok(asked.every((q) => q.options.deflection === D && q.model === req.data));
    // (One that returns what it's given: its output taken as it is.)
    const as = await new FallbackTessellator(backend(d, primary), backend(d, fb), { tidier: async (q) => q.result })
      .tessellate(req);
    assert.ok(!as.diagnostics.some((x) => x.message === zippedMessage(2, [21])));
    const failing = async () => { throw new Error('worker lost'); };
    const warned = await new FallbackTessellator(backend(d, primary), backend(d, fb), { tidier: failing })
      .tessellate(req);
    const note = 'tidied (joined, filled, oriented) on this thread: its tidier failed (worker lost)';
    assert.ok(warned.diagnostics.some((x) => x.severity === 'warning' && x.message === note));
    assert.deepEqual({ ...warned, diagnostics: warned.diagnostics.filter((x) => x.message !== note) }, here);
  }
});

/** The cube's quads with its vertex at (0, 0, 0) moved by (0, -0.08, 0) everywhere (a mesh whose faces all meet). */
function cornerMoved(d: BrepData): TessellationResult {
  const r = quads(d);
  const at0 = (p: Float32Array) => p.map((x, i, a) => (i % 3 === 1 && a[i - 1] === 0 && x === 0 && a[i + 1] === 0
    ? -0.08 : x));
  return { ...r, positions: at0(r.positions), edgePositions: at0(r.edgePositions!) };
}

test('the fallback zips its composite under a target: the face the primary failed taken from the fallback, closed '
  + 'against the primary\'s; with zip false left open', async () => {
  const d = cubeModel();
  const good = quads(d);
  const measured = (r: TessellationResult) => ({ ...r, measures: [21, 22, 23, 24, 25, 26].map((entityId) => ({
    entityId, area: 1, perimeter: 4, valid: true })), oracle: oracleMeasures(d) });
  const primary = measured({ ...good, faces: good.faces.map((f) => (f.entityId === 21 ? { ...f, count: 0 } : f)) });
  const req: TessellationRequest = { format: 'cad-brep', data: new Uint8Array(d.buffer), linearDeflection: D,
    angularDeflection: 0.5, edges: true, target: TARGETS.rendering };
  const fb = measured(cornerMoved(d));
  assert.deepEqual(openEdges(d, fb).open, []);
  const on = await new FallbackTessellator(backend(d, primary), backend(d, fb)).tessellate(req);
  assert.equal(on.backend, 'fake 1, with 1 face by fake 1');
  assert.deepEqual(openEdges(d, on).open, []);
  assert.ok(on.diagnostics.some((x) => x.message === zippedMessage(2, [21])), JSON.stringify(on.diagnostics));
  const off = await new FallbackTessellator(backend(d, primary), backend(d, fb), { zip: false }).tessellate(req);
  assert.equal(openEdges(d, off).open.length, 2);
});

test('zipResult: a face from the fallback whose open edges the exact join closes left to the join', () => {
  const d = cubeModel();
  const r0 = cornerOff(d, 0.3);
  const r = { ...r0, diagnostics: [{ severity: 'error' as const, message: openEdgesMessage(2) }] };
  assert.equal(openEdges(d, r).open.length, 2);
  assert.deepEqual(joinEdges(d, r, D).open, []);
  assert.equal(zipResult(d, r, D, new Set([21])), r);
  // zipJoin: the join it made to see that, for joinResult, which takes it as its own.
  const z = zipJoin(d, r, D, new Set([21]));
  assert.equal(z.result, r);
  assert.deepEqual(z.joined, joinEdges(d, r, D));
  assert.deepEqual(joinResult(d, r, D, z.joined), joinResult(d, r, D));
  const stale = { ...z.joined!, joined: [], open: [9] };
  assert.deepEqual(joinResult(d, r, D, stale).diagnostics, r.diagnostics);
});

test('zip: an edge its face\'s mesh runs off, the neighbour\'s with it (its polyline in neither: not open by '
  + 'openEdges), judged by the face\'s own mesh', () => {
  const d = cubeModel();
  // Face 21's corner at (0, 0) off along edge 9's line (edges 9 and 12 open), and both it and its neighbour along
  // edge 10 through (0.5, 1.01, 0), off that edge's polyline.
  const m = [0.5, 1.01, 0];
  let r = withMesh(quads(d), 21, [[0, -0.08, 0], [0, 1, 0], m, [1, 1, 0], [1, 0, 0]], [0, 1, 2, 0, 2, 3, 0, 3, 4]);
  const nbr = [...d.face.id].find((f) => f !== 21 && edgesOf(d, f).includes(10))!;
  r = withMesh(r, nbr, [m, [0, 1, 0], [1, 1, 0], [1, 1, 1], [0, 1, 1]], [0, 1, 4, 2, 0, 4, 2, 4, 3]);
  assert.deepEqual(openEdges(d, r).open.sort((x, y) => x - y), [9, 12]);
  assert.equal(zipFaces(d, r, D, new Set([21])).skipped.get(21), 'its neighbour\'s mesh not on the polyline');
});

test('zip: an edge whose other face has no triangles, its polyline in the face\'s mesh, kept as it is', () => {
  const d = cubeModel();
  // The fan of the band test, the face along edge 10 without triangles: the triangles along edges 10 and 11 kept.
  const pts = [[0, -0.08, 0], [0.02, 0.5, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0], [0.5, 0.02, 0], [0.5, 0.5, 0]];
  const nbr = [...d.face.id].find((f) => f !== 21 && edgesOf(d, f).includes(10))!;
  const r0 = withMesh(quads(d), 21, pts, [0, 1, 6, 0, 6, 5, 1, 2, 6, 2, 3, 6, 3, 4, 6, 4, 5, 6]);
  const r = { ...r0, faces: r0.faces.map((f) => (f.entityId === nbr ? { ...f, count: 0 } : f)) };
  const z = zipFaces(d, r, D, new Set([21]));
  assert.deepEqual(z.zipped.sort((x, y) => x - y), [9, 12]);
  const f = z.result.faces.find((x) => x.entityId === 21)!;
  const tri = (k: number) => [0, 1, 2].map((j) => P(z.result, z.result.indices[f.start + k + j]!).join(',')).join(' ');
  // (Kept, so first, not dropped and made again.)
  assert.deepEqual(Array.from({ length: 2 }, (_, k) => tri(3 * k)), ['0,1,0 1,1,0 0.5,0.5,0', '1,1,0 1,0,0 0.5,0.5,0']);
});

test('the fallback zips a face from the fallback before the join: the edges the join could close zipped with the '
  + 'rest, the face again from its polylines', async () => {
  const d = cubeModel();
  const good = quads(d);
  const primary = { ...good, faces: good.faces.map((f) => (f.entityId === 21 ? { ...f, count: 0 } : f)) };
  // The fallback's mesh closed, its points at (0, 0, 0) off along edge 9's line by 0.8 x the deflection (more than
  // JOIN_CORNER), at (1, 1, 0) off along edge 11's by 0.3 x it (less): face 21 from it open against the primary's
  // faces along all four of its edges, the join able to close two.
  const moved = (p: Float32Array) => p.map((x, i, a) => {
    const at = (q: V3) => i % 3 === 1 && a[i - 1] === q[0] && x === q[1] && a[i + 1] === q[2];
    return at([0, 0, 0]) ? -0.08 : at([1, 1, 0]) ? 1.03 : x;
  });
  const fb = { ...good, positions: moved(good.positions), edgePositions: moved(good.edgePositions!) };
  assert.deepEqual(openEdges(d, fb).open, []);
  const mix = withMesh(good, 21, [[0, -0.08, 0], [0, 1, 0], [1, 1.03, 0], [1, 0, 0]], [0, 1, 2, 0, 2, 3]);
  assert.deepEqual(joinEdges(d, mix, D).open.sort((x, y) => x - y), [9, 12]);
  const req: TessellationRequest = { format: 'cad-brep', data: new Uint8Array(d.buffer), linearDeflection: D,
    angularDeflection: 0.5, edges: true };
  const on = await new FallbackTessellator(backend(d, primary), backend(d, fb)).tessellate(req);
  assert.deepEqual(openEdges(d, on).open, []);
  assert.ok(on.diagnostics.some((x) => x.message === zippedMessage(4, [21])), JSON.stringify(on.diagnostics));
});

test('zip: LMP1\'s 172427 as the fallback composes it (before the join), its face from SMLib zipped then joined: '
  + 'closed, an oriented manifold facing its normals, its area SMLib\'s measure', () => {
  // (Its strip's end, where one side runs on alone along the other's line, fanned from the points beside it.)
  const { d, r, taken, measured } = fixture('zip-lmp1-172427-raw');
  const [face] = [...taken];
  const mine = new Set(edgesOf(d, face!));
  assert.ok(openEdges(d, r).open.some((e) => mine.has(e)));
  const j = joinResult(d, zipResult(d, r, D, taken), D);
  // (zipJoin: no join with a result zipped, which isn't the one joined.)
  const z = zipJoin(d, r, D, taken);
  assert.deepEqual([z.result.diagnostics, z.joined], [zipResult(d, r, D, taken).diagnostics, undefined]);
  assert.deepEqual(openEdges(d, j).open.filter((e) => mine.has(e)), []);
  assert.ok(j.diagnostics.some((x) => x.severity === 'info' && x.message.startsWith('3 edges zipped')));
  const m = faceMesh(j, face!);
  assert.deepEqual([m.turned, m.manifold], [0, true]);
  const want = measured[String(face)]!;
  assert.ok(Math.abs(m.area - want) < 0.01 * want, `${m.area} against ${want}`);
});
