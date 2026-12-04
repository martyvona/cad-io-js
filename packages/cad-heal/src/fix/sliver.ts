// sliverCollapse (off by default): a face narrower than its tolerance along its whole length, and at least LONG times
// as long as wide, removed from the topology. Its one loop runs side, end, side, end: two long sides (one edge each),
// each within the tolerance of the other along all of it, and two ends (chains of edges, or none where the sides meet),
// each shorter than the tolerance. The surface between the sides stays within the tolerance of them too (its points
// midway in (u, v)), so a face whose sides lie close but which bulges between them is no sliver. The sides become one
// edge (as coincidentEdges merges: every use of the dropped side a bare use of the kept one, its tolerance grown to
// cover the dropped side and its faces' surfaces), each end's vertices merge into the kept side's vertex there (its
// tolerance grown to reach them), the ends' edges are dropped from every loop, and the face, left with the kept side
// there and back, is removed. The tolerance is the smaller of the sides' edges'.
//
// What it moves: every remaining edge ending at a merged vertex has that end moved to the kept side's vertex, by up to
// the end's length (under the tolerance). Refused where that's more than MOVE_PART of such an edge's length (its mesh
// would squeeze or turn), where it would leave a shell with no faces or remove a face an item names, where the kept
// side's two ends would merge, and where a face around it (sharing an edge, or with an edge at a merged vertex) would
// cross or overlap itself in (u, v) more than before (the face API's test; the round is done again without it). Off by
// default: the mesher meshing a sliver (or failing it alone, the fallback taking it) is the default handling, and a
// collapse moves topology by up to the tolerance.
//
// Runs before the curves' fixes, so they measure the merged edges and moved vertices (bare uses projected, tolerances
// grown). Rows are removed and renumbered; the result carries each row's given row, as coincidentEdges' does.

import { type BrepData, ITEM_KIND, LOOP_KIND, rowCount } from '@ncotb/cad-brep';
import { Geometry, type GeomModule } from '@ncotb/cad-geom';
import { edgeRange, tolerances } from '../measure.ts';
import { type CoincidentResult, Topo } from './coincident.ts';
import { GROWTH } from './tolerance.ts';

/** One face removed, as said in the diagnostic (ids). */
export interface Sliver {
  face: number;
  /** The kept side's edge and the dropped one's. */
  sides: [number, number];
  /** The ends' edges dropped. */
  ends: number[];
  /** The kept side's length, the sides' largest distance from each other, the tolerance (mm). */
  length: number;
  width: number;
  tolerance: number;
  /** The farthest a remaining edge's end moved (mm). */
  moved: number;
  /** The kept edge's tolerance where it was grown (NaN: not). */
  grown: number;
}

/** A face that's a sliver by its shape but was left, and why. */
export interface Refused { face: number; why: string }

export type SliverResult = Pick<CoincidentResult, 'model' | 'vertexFrom' | 'edgeFrom' | 'coedgeFrom' | 'faceFrom'>
  & { slivers: Sliver[]; refused: Refused[] };

/** Samples along a side (the other side's are twice as many, as a polyline). */
const SAMPLES = 32;
/** Samples along an end's edge for its length. */
const END_SAMPLES = 8;
/** Points across the face, midway between the sides in (u, v). */
const ACROSS = 9;
/** A merged vertex may move a remaining edge's end by at most this fraction of the edge's length. */
export const MOVE_PART = 0.25;
/** A sliver's least length over its width: a small face under a large tolerance (trj7_b1-ec-214's, 6 x as long as
 * wide at 1 mm) isn't one, and its collapse moves its neighbours' corners far for their size, where the face API's
 * crossing test doesn't look (beside each vertex). */
export const LONG = 10;
/** Rounds of collapses (each rebuilds the model; slivers sharing edges or vertices wait for the next). */
const ROUNDS = 20;
/** Edges in a loop past which it isn't looked at (each pair of its edges is tried as the sides). */
const MAX_LOOP = 12;

const dist = (a: ArrayLike<number>, i: number, b: ArrayLike<number>, j: number) =>
  Math.hypot(a[i]! - b[j]!, a[i + 1]! - b[j + 1]!, a[i + 2]! - b[j + 2]!);

function segDist(a: ArrayLike<number>, i: number, b: ArrayLike<number>, j: number) {
  const k = j + 3, dx = b[k]! - b[j]!, dy = b[k + 1]! - b[j + 1]!, dz = b[k + 2]! - b[j + 2]!;
  const px = a[i]! - b[j]!, py = a[i + 1]! - b[j + 1]!, pz = a[i + 2]! - b[j + 2]!;
  const l2 = dx * dx + dy * dy + dz * dz, t = l2 > 0 ? Math.max(0, Math.min(1, (px * dx + py * dy + pz * dz) / l2)) : 0;
  return { d: Math.hypot(px - t * dx, py - t * dy, pz - t * dz), t };
}

/** Point i of `a` to the polyline `b` of n points: the distance and the polyline's parameter there (segment + t). */
function toPolyline(a: ArrayLike<number>, i: number, b: ArrayLike<number>, n: number) {
  let best = { d: Infinity, at: 0 };
  for (let j = 0; j + 1 < n; j++) {
    const s = segDist(a, i, b, 3 * j);
    if (s.d < best.d) best = { d: s.d, at: j + s.t };
  }
  return best;
}

/** An edge sampled over its range, n points: parameters and points, or undefined. */
function sampled(g: Geometry, d: BrepData, e: number, n: number) {
  const r = d.edge.curve[e]! >= 0 ? edgeRange(g, e) : undefined;
  if (!r) return undefined;
  const ts = Array.from({ length: n }, (_, i) => r[0] + (r[1] - r[0]) * i / (n - 1));
  const q = g.evalCurve(d.edge.curve[e]!, ts, 0);
  if (q.status !== 'ok' || q.statuses.some((x) => x !== 0)) return undefined;
  return { ts, P: q.values };
}

/** An end's edge as a polyline (its curve sampled, else the segment between its vertices), or undefined. */
function endLine(g: Geometry, d: BrepData, e: number): ArrayLike<number> | undefined {
  const q = d.edge.curve[e]! >= 0 ? sampled(g, d, e, END_SAMPLES + 1) : undefined;
  if (q) return q.P;
  const s = d.edge.start[e]!, t = d.edge.end[e]!, p = d.vertex.point;
  return s >= 0 && t >= 0 ? [p[3 * s]!, p[3 * s + 1]!, p[3 * s + 2]!, p[3 * t]!, p[3 * t + 1]!, p[3 * t + 2]!]
    : undefined;
}

function lengthOf(P: ArrayLike<number>, n: number) {
  let s = 0;
  for (let i = 0; i + 1 < n; i++) s += dist(P, 3 * i, P, 3 * i + 3);
  return s;
}

/** A face's sliver shape: its loop's coedges at the sides (positions in the loop) and its measures. */
interface Shape {
  f: number;
  /** Positions in the loop of the two sides, and the loop's coedges. */
  i: number;
  j: number;
  cs: number[];
  length: number;
  width: number;
  tol: number;
}

/** Face f as a sliver, or undefined (or a refusal's reason where it's one by its sides but not across). */
function shapeOf(g: Geometry, d: BrepData, f: number, tol: ReturnType<typeof tolerances>,
  len: (e: number) => number): Shape | string | undefined {
  if (d.face.loopCount[f] !== 1) return undefined;
  const l = d.face.firstLoop[f]!;
  if (d.loop.kind[l] !== LOOP_KIND.edge) return undefined;
  const n = d.loop.count[l]!, cs = Array.from({ length: n }, (_, k) => d.loop.first[l]! + k);
  if (n < 2 || n > MAX_LOOP) return undefined;
  const edgeOf = (c: number) => d.coedge.edge[c]!;
  let best: Shape | undefined;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = edgeOf(cs[i]!), b = edgeOf(cs[j]!);
      if (a === b || d.edge.curve[a]! < 0 || d.edge.curve[b]! < 0) continue;
      const T = Math.min(tol.edge(a), tol.edge(b));
      // The ends: the chains between the sides, each shorter than the tolerance.
      const chain1 = cs.slice(i + 1, j), chain2 = [...cs.slice(j + 1), ...cs.slice(0, i)];
      if ([chain1, chain2].some((ch) => ch.reduce((s, c) => s + len(edgeOf(c)), 0) > T)) continue;
      if ([...chain1, ...chain2].some((c) => edgeOf(c) === a || edgeOf(c) === b)) continue;
      const A = sampled(g, d, a, SAMPLES + 1), B = sampled(g, d, b, 2 * SAMPLES + 1);
      if (!A || !B) continue;
      // (Across the face: a side's points to the rest of its loop, the other side and the ends, since one side may
      // run on past the other's end beside an end.)
      const endLines = [...chain1, ...chain2].map((c) => endLine(g, d, edgeOf(c)));
      if (endLines.some((x) => !x)) continue;
      const across = (P: ArrayLike<number>, k: number, Q: ArrayLike<number>) => Math.min(
        toPolyline(P, 3 * k, Q, 2 * SAMPLES + 1).d, ...endLines.map((x) => toPolyline(P, 3 * k, x!, x!.length / 3).d));
      let width = 0;
      for (let k = 0; k <= SAMPLES && width <= T; k++) width = Math.max(width, across(A.P, k, B.P));
      const Bs = sampled(g, d, b, SAMPLES + 1), As = sampled(g, d, a, 2 * SAMPLES + 1);
      if (!Bs || !As) continue;
      for (let k = 0; k <= SAMPLES && width <= T; k++) width = Math.max(width, across(Bs.P, k, As.P));
      if (!(width <= T)) continue;
      const length = Math.max(lengthOf(A.P, SAMPLES + 1), lengthOf(Bs.P, SAMPLES + 1));
      if (length < LONG * width) continue;
      if (!best || length > best.length) best = { f, i, j, cs, length, width, tol: T };
    }
  }
  if (!best) return undefined;
  // Across: the surface midway between the sides in (u, v) within the tolerance of both.
  const ca = cs[best.i]!, cb = cs[best.j]!, a = edgeOf(ca), b = edgeOf(cb);
  const A = sampled(g, d, a, ACROSS + 2), B = sampled(g, d, b, 4 * SAMPLES + 1);
  if (!A || !B) return 'its sides\' points not evaluated';
  const tsA = A.ts.slice(1, -1), tsB: number[] = [], PA: number[] = [];
  for (let k = 1; k <= ACROSS; k++) {
    const at = toPolyline(A.P, 3 * k, B.P, 4 * SAMPLES + 1).at, j0 = Math.floor(at), fr = at - j0;
    tsB.push(B.ts[j0]! + (j0 + 1 < B.ts.length ? (B.ts[j0 + 1]! - B.ts[j0]!) * fr : 0));
    PA.push(A.P[3 * k]!, A.P[3 * k + 1]!, A.P[3 * k + 2]!);
  }
  const ua = g.evalCoedge(ca, tsA, 0), ub = g.evalCoedge(cb, tsB, 0);
  if (ua.status !== 'ok' || ub.status !== 'ok' || ua.statuses.some((x) => x) || ub.statuses.some((x) => x)) {
    return 'its sides\' (u, v) not found';
  }
  const info = g.faceInfo(best.f), per = info.status === 'ok' ? [info.uPeriod, info.vPeriod] : [0, 0];
  // (evalCoedge's values: (u, v) per point, in a stride of 3 at order 0.)
  const stride = ua.values.length / ACROSS;
  // (Clamped into a bounded surface's domain, which p-curves overshoot by rounding.)
  const si = g.surfaceInfo(d.face.surface[best.f]!), box = [si.u, si.v];
  const mid: number[] = [];
  for (let k = 0; k < ACROSS; k++) {
    for (let x = 0; x < 2; x++) {
      const p = per[x]!, u0 = ua.values[stride * k + x]!;
      let u1 = ub.values[stride * k + x]!;
      if (p > 0) u1 -= p * Math.round((u1 - u0) / p);
      const m = (u0 + u1) / 2, [lo, hi] = box[x]!;
      mid.push(p > 0 || si.status !== 'ok' ? m : Math.min(Math.max(m, lo!), hi!));
    }
  }
  const S = g.faceEval(best.f, mid, 0);
  if (S.status !== 'ok' || S.statuses.some((x) => x)) return 'its surface between the sides not evaluated';
  const sStride = S.values.length / ACROSS;
  let across = 0;
  for (let k = 0; k < ACROSS; k++) across = Math.max(across, dist(S.values, sStride * k, PA, 3 * k));
  if (!(across <= best.tol)) return `its surface ${across.toPrecision(2)} mm from its sides between them`;
  return best;
}

/** sliverCollapse on a model: every face narrower than its tolerance removed, with the slivers left and why (the
 * given model, none removed, where only those); undefined where there's neither. */
export function collapseSlivers(module: GeomModule, given: BrepData): SliverResult | undefined {
  let d = given, from: Pick<SliverResult, 'vertexFrom' | 'edgeFrom' | 'coedgeFrom' | 'faceFrom'> | undefined;
  const slivers: Sliver[] = [], refusedAt = new Map<number, string>(), blocked = new Set<number>();
  for (let round = 0; round < ROUNDS; round++) {
    const r = oneRound(module, d, refusedAt, blocked);
    if (!r) break;
    if (r.crossing.size) {
      // (Done again without them: a round of its own, so the rounds bound the retries too.)
      for (const [f, why] of r.crossing) blocked.add(f), refusedAt.set(f, why);
      continue;
    }
    slivers.push(...r.slivers);
    // The rows' given rows through the rounds.
    const compose = (now: Int32Array, before?: Int32Array) => before ? now.map((x) => x < 0 ? -1 : before[x]!) : now;
    from = { vertexFrom: compose(r.vertexFrom, from?.vertexFrom), edgeFrom: compose(r.edgeFrom, from?.edgeFrom),
      coedgeFrom: compose(r.coedgeFrom, from?.coedgeFrom), faceFrom: compose(r.faceFrom, from?.faceFrom) };
    d = r.model;
  }
  const refused = [...refusedAt].map(([face, why]) => ({ face, why }));
  if (!slivers.length && !refused.length) return undefined;
  if (!slivers.length) {
    const same = (table: 'vertex' | 'edge' | 'coedge' | 'face') => Int32Array.from({ length: rowCount(given, table) },
      (_, i) => i);
    return { model: given, vertexFrom: same('vertex'), edgeFrom: same('edge'), coedgeFrom: same('coedge'),
      faceFrom: same('face'), slivers, refused };
  }
  return { model: d, ...from!, slivers, refused };
}

/** One round: the slivers sharing no edge or vertex with one taken before them in it collapsed. */
function oneRound(module: GeomModule, d: BrepData, refusedAt: Map<number, string>, blocked: ReadonlySet<number>):
  (ReturnType<Topo['write']> & { slivers: Sliver[]; crossing: Map<number, string> }) | undefined {
  using g = new Geometry(module, new Uint8Array(d.buffer));
  const tol = tolerances(d), lengths = new Map<number, number>();
  const len = (e: number) => {
    let x = lengths.get(e);
    if (x === undefined) {
      const s = d.edge.start[e]!, en = d.edge.end[e]!;
      const q = d.edge.curve[e]! >= 0 ? sampled(g, d, e, END_SAMPLES + 1) : undefined;
      x = q ? lengthOf(q.P, END_SAMPLES + 1) : s >= 0 && en >= 0 ? dist(d.vertex.point, 3 * s, d.vertex.point, 3 * en)
        : Infinity;
      lengths.set(e, x);
    }
    return x;
  };
  const shapes: Shape[] = [];
  for (let f = 0; f < rowCount(d, 'face'); f++) {
    const s = shapeOf(g, d, f, tol, len);
    if (blocked.has(d.face.id[f]!)) continue;
    if (typeof s === 'string') refusedAt.set(d.face.id[f]!, s);
    else if (s) shapes.push(s);
  }
  if (!shapes.length) return undefined;
  const items = new Set<number>();
  for (let i = 0; i < d.item.kind.length; i++) if (d.item.kind[i] === ITEM_KIND.face) items.add(d.item.ref[i]!);
  const t = new Topo(d), p = d.vertex.point;
  const usedE = new Set<number>(), usedV = new Set<number>(), slivers: Sliver[] = [];
  // Edges per vertex (the given rows), for the moves' guard.
  const at = new Map<number, number[]>();
  for (let e = 0; e < rowCount(d, 'edge'); e++) {
    for (const v of [d.edge.start[e]!, d.edge.end[e]!]) if (v >= 0) (at.get(v) ?? at.set(v, []).get(v)!).push(e);
  }
  // Faces per edge (edge loops), for the faces around each sliver.
  const facesOf = new Map<number, number[]>();
  for (let f = 0; f < rowCount(d, 'face'); f++) {
    for (let l = d.face.firstLoop[f]!; l < d.face.firstLoop[f]! + d.face.loopCount[f]!; l++) {
      if (d.loop.kind[l] !== LOOP_KIND.edge) continue;
      for (let c = d.loop.first[l]!; c < d.loop.first[l]! + d.loop.count[l]!; c++) {
        const e = d.coedge.edge[c]!, fs = facesOf.get(e) ?? facesOf.set(e, []).get(e)!;
        if (fs.at(-1) !== f) fs.push(f);
      }
    }
  }
  const around: Set<number>[] = [];
  // Longest first: a strip of slivers loses its longest first.
  shapes.sort((a, b) => b.length - a.length || a.f - b.f);
  for (const s of shapes) {
    const fid = d.face.id[s.f]!, refuse = (why: string) => void refusedAt.set(fid, why);
    const { cs, i, j } = s, n = cs.length, ends = (c: number) => t.ends(c);
    const edges = cs.map((c) => d.coedge.edge[c]!), verts = new Set(cs.flatMap(ends));
    if (edges.some((e) => usedE.has(e)) || [...verts].some((v) => usedV.has(v))) continue;
    if (items.has(s.f)) {
      refuse('an item names it');
      continue;
    }
    if (t.shellFaces.some((fs) => fs.includes(s.f) && fs.every((x) => x === s.f || t.removedFaces.has(x)))) {
      refuse('its shell\'s only face');
      continue;
    }
    const a = edges[i]!, b = edges[j]!;
    // The kept side: the one nearer the surfaces of the other's other faces.
    const offOthers = (keep: number, drop: number) => {
      const q = sampled(g, d, keep, SAMPLES + 1);
      if (!q) return Infinity;
      let worst = 0;
      for (let f = 0; f < rowCount(d, 'face'); f++) {
        if (f === s.f) continue;
        let uses = false;
        for (let l = d.face.firstLoop[f]!; l < d.face.firstLoop[f]! + d.face.loopCount[f]! && !uses; l++) {
          if (d.loop.kind[l] !== LOOP_KIND.edge) continue;
          for (let c = d.loop.first[l]!; c < d.loop.first[l]! + d.loop.count[l]!; c++) {
            if (d.coedge.edge[c] === drop) uses = true;
          }
        }
        if (!uses) continue;
        const sf = d.face.surface[f]!, si = g.surfaceInfo(sf);
        const inv = g.invertSurface(sf, q.P, [si.u[0], si.u[1], si.v[0], si.v[1]], s.tol);
        for (const x of inv.distance) worst = Math.max(worst, Number.isFinite(x) ? x : Infinity);
      }
      return worst;
    };
    const needA = offOthers(a, b), needB = offOthers(b, a);
    const [K, Y, need] = needB < needA ? [b, a, needB] : [a, b, needA];
    const kAtI = K === a;
    // Each end chain's vertices onto the kept side's vertex there.
    const chain1 = { target: kAtI ? ends(cs[i]!)[1] : ends(cs[j]!)[0],
      members: [ends(cs[i]!)[1], ...cs.slice(i + 1, j).flatMap(ends), ends(cs[j]!)[0]] };
    const rest = [...cs.slice(j + 1), ...cs.slice(0, i)];
    const chain2 = { target: kAtI ? ends(cs[i]!)[0] : ends(cs[j]!)[1],
      members: [ends(cs[j]!)[1], ...rest.flatMap(ends), ends(cs[i]!)[0]] };
    if (chain1.target === chain2.target || chain1.members.some((v) => chain2.members.includes(v))) {
      refuse('its ends would merge into one vertex');
      continue;
    }
    const map = new Map<number, number>();
    for (const ch of [chain1, chain2]) for (const v of ch.members) if (v !== ch.target) map.set(v, ch.target);
    const dropped = new Set([Y, ...[...cs.slice(i + 1, j), ...rest].map((c) => d.coedge.edge[c]!)]);
    dropped.delete(K);
    // The moves: every remaining edge at a moved vertex, its end moved by the vertex's distance to its target.
    let moved = 0, tooFar = '';
    for (const [v, to] of map) {
      const m = dist(p, 3 * v, p, 3 * to);
      moved = Math.max(moved, m);
      for (const e of at.get(v) ?? []) {
        if (dropped.has(e) || e === K) continue;
        if (m > MOVE_PART * len(e)) tooFar = `an edge at it (#${d.edge.id[e]}, ${len(e).toPrecision(2)} mm) would `
          + `have its end moved ${m.toPrecision(2)} mm`;
      }
    }
    if (tooFar) {
      refuse(tooFar);
      continue;
    }
    // Applied: vertices merged, the ends dropped, the dropped side's uses made the kept one's, the face despiked.
    for (const e of t.e) {
      if (map.has(e.start)) e.start = map.get(e.start)!;
      if (map.has(e.end)) e.end = map.get(e.end)!;
    }
    for (const l of t.l) if (l.kind !== LOOP_KIND.edge && map.has(l.vertex)) l.vertex = map.get(l.vertex)!;
    const endEdges = new Set([...dropped].filter((e) => e !== Y));
    for (const l of t.l) l.coedges = l.coedges.filter((c) => !endEdges.has(t.c[c]!.edge));
    for (const e of endEdges) t.deadEdges.add(e);
    for (const ch of [chain1, chain2]) {
      const v = ch.target, reach = Math.max(...ch.members.map((u) => u === v ? 0 : dist(p, 3 * v, p, 3 * u)
        + tol.vertex(u)));
      if (reach > tol.vertex(v)) t.v[v]!.tol = reach;
    }
    t.replace(Y, K);
    t.despike(K);
    // (Its tolerance covers the dropped side's distance from it and its faces' surfaces, measured, and the dropped
    // side's own.)
    const Ys = sampled(g, d, Y, SAMPLES + 1), Ks = sampled(g, d, K, 2 * SAMPLES + 1);
    let off = s.width;
    for (let k = 0; Ys && Ks && k <= SAMPLES; k++) {
      off = Math.max(off, toPolyline(Ys.P, 3 * k, Ks.P, 2 * SAMPLES + 1).d);
    }
    const own = tol.edge(K), want = Math.max(GROWTH * Math.max(off, Number.isFinite(need) ? need : off), tol.edge(Y));
    let grown = NaN;
    if (want > own) t.e[K]!.tol = grown = want;
    for (const e of edges) usedE.add(e);
    for (const v of verts) usedV.add(v);
    const near = new Set<number>();
    for (const e of [...edges, ...[...map.keys(), ...map.values()].flatMap((v) => at.get(v) ?? [])]) {
      for (const f of facesOf.get(e) ?? []) if (f !== s.f) near.add(f);
    }
    around.push(near);
    refusedAt.delete(fid);
    slivers.push({ face: fid, sides: [d.edge.id[K]!, d.edge.id[Y]!], ends: [...endEdges].map((e) => d.edge.id[e]!),
      length: s.length, width: s.width, tolerance: s.tol, moved, grown });
  }
  if (!slivers.length) return undefined;
  const w = t.write(), crossing = new Map<number, string>();
  using g2 = new Geometry(module, new Uint8Array(w.model.buffer));
  const now = new Map<number, number>();
  for (let k = 0; k < w.faceFrom.length; k++) if (w.faceFrom[k]! >= 0) now.set(w.faceFrom[k]!, k);
  for (let i = 0; i < slivers.length; i++) {
    for (const f of around[i]!) {
      const k = now.get(f);
      if (k === undefined || !(crossings(g2, w.model, k) > crossings(g, d, f))) continue;
      crossing.set(slivers[i]!.face, `face #${d.face.id[f]} would cross itself in (u, v)`);
      break;
    }
  }
  return { ...w, slivers, crossing };
}

/** A face's crossings and overlaps in (u, v) over its edge loops, as the face API counts them (Infinity where it
 * can't). */
function crossings(g: Geometry, d: BrepData, f: number): number {
  let n = 0;
  for (let k = 0; k < d.face.loopCount[f]!; k++) {
    if (d.loop.kind[d.face.firstLoop[f]! + k] !== LOOP_KIND.edge) continue;
    const r = g.selfIntersectFace(f, k);
    if (r.status !== 'ok') return Infinity;
    n += r.crossings + r.overlaps;
  }
  return n;
}
