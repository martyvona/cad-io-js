// segmentJoin: a curve-bounded face's boundary segments (edges without vertices) that cad-brep's builder left unjoined
// (its rule 10 joins consecutive segments in the order and senses the source gives, and only where every join is
// within the part's uncertainty) joined in the order and senses in which they meet. Per loop, the segments chained
// by their nearest ends (each use turned where it runs against the chain, the uses reordered as chained), of the
// chains that close the one turning the fewest uses, each loop then run the way the face's side says where its image
// in (u, v) tells; a face joined only where every loop closes within the tolerance, as rule 10 would have joined it
// given that order: a vertex at each join, at the point between the ends, its tolerance the gap;
// each edge's range the parameters its ends were taken at; an edge on a trimmed curve put on its basis (rule 4: the
// trim's parameters are the basis's, so its range and p-curves stand). A face with a segment
// whose ends don't evaluate, or without a 3D curve, or used twice, is left.
//
// A source whose composite curves give their segments the wrong senses (bm2_pe_t4-B: every segment `same_sense .F.`
// though the chain runs forwards) or out of order. Runs before the other topology fixes: the face API derives no
// range for an edge with a curve and no vertices, so every later fix (and every mesher) needs the joins. Rows are added and reordered; the result
// carries each row's given row, as coincidentEdges' does.

import { BOUND, type BrepData, decode, LOOP_KIND, ORIENTATION, rowCount } from '@ncotb/cad-brep';
import { Geometry, type GeomModule } from '@ncotb/cad-geom';
import { type CoincidentResult, Topo } from './coincident.ts';

/** One face joined, as said in the diagnostic (ids). */
export interface Joined {
  face: number;
  /** Its loops joined, the uses turned and the uses moved in their loop. */
  loops: number;
  turned: number;
  moved: number;
  /** The widest join (mm) and the tolerance. */
  gap: number;
  tolerance: number;
}

export type JoinResult = Pick<CoincidentResult, 'model' | 'vertexFrom' | 'edgeFrom' | 'coedgeFrom' | 'faceFrom'>
  & { joined: Joined[] };

type Vec = [number, number, number];
/** Samples per use for a loop's image in (u, v). */
const ORIENT_SAMPLES = 16;
const apart = (a: Vec, b: Vec) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/**
 * Starts (`i` their use's index, `rank` the order a scan meets them, `p` the point), by x: `nearest(end, taken)` the
 * start nearest `end` of a use not taken, the least distance then the least rank, as a scan in rank order taking each
 * strictly nearer one finds it; by a sweep outward from end's x. Points finite.
 */
export function startIndex<S extends { i: number; rank: number; p: Vec }>(starts: S[]):
  (end: Vec, taken: boolean[]) => S | undefined {
  const byX = [...starts].sort((x, y) => x.p[0] - y.p[0] || x.rank - y.rank), xs = byX.map((x) => x.p[0]);
  return (end, taken) => {
    let lo = 0, hi = xs.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (xs[m]! < end[0]) lo = m + 1;
      else hi = m;
    }
    let next: S | undefined, nd = Infinity;
    // (Within the distance found, with a margin for hypot's rounding against the x difference alone.)
    const reach = (x: number) => !next || Math.abs(x - end[0]) <= nd * (1 + 1e-9);
    const visit = (s: S) => {
      if (taken[s.i]) return;
      const dd = apart(end, s.p);
      if (!next || dd < nd || dd === nd && s.rank < next.rank) next = s, nd = dd;
    };
    for (let k = lo; k < byX.length && reach(xs[k]!); k++) visit(byX[k]!);
    for (let k = lo - 1; k >= 0 && reach(xs[k]!); k--) visit(byX[k]!);
    return next;
  };
}

/** segmentJoin on a model: every curve-bounded face whose segments meet in another order or sense joined, or
 * undefined where none is. */
export function joinSegments(module: GeomModule, d: BrepData): JoinResult | undefined {
  // (Rule 10's tolerance: the part's uncertainty, 1e-6 mm where it has none.)
  const u = d.part.uncertainty[0]!, tol = Number.isFinite(u) && u > 0 ? u : 1e-6;
  const uses = new Int32Array(rowCount(d, 'edge'));
  for (let c = 0; c < rowCount(d, 'coedge'); c++) uses[d.coedge.edge[c]!]!++;
  const bare = (e: number) => d.edge.start[e]! < 0 && d.edge.end[e]! < 0;
  using g = new Geometry(module, new Uint8Array(d.buffer));
  /** Edge e's points at its start and end and the parameters they're at, in its own sense; or undefined. */
  const ends = (e: number): { P: [Vec, Vec]; t: [number, number] } | undefined => {
    const ci = d.edge.curve[e]!;
    if (ci < 0) return undefined;
    let t0 = d.edge.range[2 * e]!, t1 = d.edge.range[2 * e + 1]!;
    if (!Number.isFinite(t0) || !Number.isFinite(t1)) {
      const info = g.curveInfo(ci);
      if (info.status !== 'ok' || !Number.isFinite(info.lo) || !Number.isFinite(info.hi)) return undefined;
      // (The edge runs along its curve as Part 42 orients it, a trim's sense included, as the builder reads it; the
      // face API's range for a trimmed curve is the basis's parameters, increasing.)
      let same = !!d.edge.sameSense[e];
      for (let cv = decode.curve(d, ci); cv.kind === 'trimmed'; cv = decode.curve(d, cv.basis)) {
        if (!cv.sense) same = !same;
      }
      [t0, t1] = same ? [info.lo, info.hi] : [info.hi, info.lo];
    }
    const q = g.evalCurve(ci, [t0, t1], 0);
    if (q.status !== 'ok' || q.statuses.some((x) => x)) return undefined;
    const v = q.values, s = v.length / 2;
    return { P: [[v[0]!, v[1]!, v[2]!], [v[s]!, v[s + 1]!, v[s + 2]!]], t: [t0, t1] };
  };
  /**
   * A face's chained loops each run the way its side says, where their images in (u, v) tell: the outer loop (the one
   * said outer, else the largest) with the face's sense about the surface's normal, the others against it. A source
   * whose senses are wrong gives no direction to keep (bm2_pe_t4-B #763: its holes chained the way its outer loop
   * runs). Left as chained on a periodic surface or where a sample doesn't invert.
   */
  const orient = (f: number, orders: { c: number; turned: boolean }[][], bounds: number[],
    at: Map<number, ReturnType<typeof ends>>) => {
    const s = d.face.surface[f]!, si = g.surfaceInfo(s);
    if (si.status !== 'ok' || si.uPeriod > 0 || si.vPeriod > 0) return;
    const areas: number[] = [];
    for (const order of orders) {
      const pts: number[] = [];
      for (const o of order) {
        const x = at.get(t.c[o.c]!.edge)!, rev = (t.c[o.c]!.orientation === ORIENTATION.reversed) !== o.turned;
        const [a, b] = rev ? [x.t[1], x.t[0]] : x.t;
        const q = g.evalCurve(d.edge.curve[t.c[o.c]!.edge]!, Array.from({ length: ORIENT_SAMPLES },
          (_, i) => a + (b - a) * i / ORIENT_SAMPLES), 0);
        if (q.status !== 'ok' || q.statuses.some((z) => z)) return;
        const st = q.values.length / ORIENT_SAMPLES;
        for (let i = 0; i < ORIENT_SAMPLES; i++) {
          pts.push(q.values[st * i]!, q.values[st * i + 1]!, q.values[st * i + 2]!);
        }
      }
      const inv = g.invertSurface(s, pts, [si.u[0], si.u[1], si.v[0], si.v[1]], tol);
      if (inv.status !== 'ok' || inv.statuses.some((z) => z)) return;
      const uv = inv.params, n = uv.length / 2;
      let a2 = 0;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        a2 += uv[2 * i]! * uv[2 * j + 1]! - uv[2 * j]! * uv[2 * i + 1]!;
      }
      areas.push(a2 / 2);
    }
    let outer = bounds.indexOf(BOUND.outer);
    if (outer < 0) outer = areas.reduce((k, x, i) => Math.abs(x) > Math.abs(areas[k]!) ? i : k, 0);
    const sense = d.face.sameSense[f] ? 1 : -1;
    orders.forEach((order, k) => {
      const want = k === outer ? sense : -sense;
      if (!(areas[k]! * want < 0)) return;
      order.reverse();
      for (const o of order) o.turned = !o.turned;
      // (Still starting at the loop's first use.)
      order.unshift(order.pop()!);
    });
  };
  const t = new Topo(d), joined: Joined[] = [];
  for (let f = 0; f < rowCount(d, 'face'); f++) {
    const loops = t.f[f]!.loops.map((l) => t.l[l]!);
    if (!loops.length || loops.some((l) => l.kind !== LOOP_KIND.edge || !l.coedges.length)) continue;
    // (Loops all inner, the surface's extent the outer bound, left as rule 10 leaves them: a face of edges with
    // vertices can't say so.)
    if (loops.every((l) => l.bound === BOUND.inner)) continue;
    const cs = loops.flatMap((l) => l.coedges), es = cs.map((c) => t.c[c]!.edge);
    if (!es.every((e) => bare(e) && uses[e] === 1)) continue;
    const at = new Map(es.map((e) => [e, ends(e)]));
    if ([...at.values()].some((x) => !x)) continue;
    // A use's points at its start and end, in the loop's direction.
    const run = (c: number, turned: boolean): [Vec, Vec] => {
      const P = at.get(t.c[c]!.edge)!.P, rev = (t.c[c]!.orientation === ORIENTATION.reversed) !== turned;
      return rev ? [P[1], P[0]] : P;
    };
    const closes = (order: { c: number; turned: boolean }[]) => {
      let widest = 0;
      for (let i = 0; i < order.length; i++) {
        const a = run(order[i]!.c, order[i]!.turned)[1], b = run(order[(i + 1) % order.length]!.c,
          order[(i + 1) % order.length]!.turned)[0];
        widest = Math.max(widest, apart(a, b));
      }
      return widest;
    };
    const plans: { order: { c: number; turned: boolean }[]; widest: number }[] = [];
    let given = 0;
    for (const l of loops) {
      const asGiven = l.coedges.map((c) => ({ c, turned: false }));
      const w = closes(asGiven);
      given = Math.max(given, w);
      if (w <= tol) {
        plans.push({ order: asGiven, widest: w });
        continue;
      }
      // Chained from each use, either way: each next the use with the end nearest the chain's end. Of the chains that
      // close, the one turning the fewest uses (a loop's direction says the face's side: the source's majority kept),
      // then moving the fewest; else the one closest to closing.
      const cost = (p: (typeof plans)[number]) => p.widest > tol ? [1, p.widest, 0]
        : [0, p.order.filter((o) => o.turned).length, p.order.filter((o, i) => o.c !== l.coedges[i]).length];
      const better = (a: number[], b: number[]) => a[0]! !== b[0]! ? a[0]! < b[0]! : a[1]! !== b[1]! ? a[1]! < b[1]!
        : a[2]! < b[2]!;
      let best: (typeof plans)[number] | undefined;
      // Each use's start either way, ranked as the scan below meets them (the loop's order, unturned first).
      const starts = l.coedges.flatMap((c, i) => [false, true].map((turned) => ({ c, i, turned,
        rank: 2 * i + (turned ? 1 : 0), p: run(c, turned)[0] })));
      // (Where a point isn't finite the distances can be NaN, which the scan's order decides: it's kept for that loop.)
      const finite = l.coedges.every((c) => [false, true].every((x) => run(c, x)
        .every((q) => q.every(Number.isFinite))));
      const nearest = startIndex(starts);
      for (const [k, start] of l.coedges.entries()) for (const first of [false, true]) {
        const order = [{ c: start, turned: first }], left = new Set(l.coedges.filter((_, i) => i !== k));
        const taken = l.coedges.map((_, i) => i === k);
        while (left.size) {
          const end = run(order.at(-1)!.c, order.at(-1)!.turned)[1];
          let next: { c: number; turned: boolean; d: number; i?: number } | undefined;
          if (finite) next = { ...nearest(end, taken)!, d: 0 };
          else {
            for (const c of left) {
              for (const turned of [false, true]) {
                const dd = apart(end, run(c, turned)[0]);
                if (!next || dd < next.d) next = { c, turned, d: dd };
              }
            }
          }
          order.push({ c: next!.c, turned: next!.turned }), left.delete(next!.c);
          if (finite) taken[next!.i!] = true;
        }
        // (Rotated to start at the loop's first use, so a chain that keeps the given order moves none.)
        const at0 = order.findIndex((o) => o.c === l.coedges[0]), p = { order: [...order.slice(at0),
          ...order.slice(0, at0)], widest: closes(order) };
        if (!best || better(cost(p), cost(best))) best = p;
      }
      plans.push(best!);
    }
    // (Only a face whose given chain fails somewhere and whose chained loops all close: else rule 10's own outcome.)
    if (given <= tol || plans.some((p) => p.widest > tol)) continue;
    orient(f, plans.map((p) => p.order), loops.map((l) => l.bound), at);
    let turned = 0, moved = 0, changed = 0;
    loops.forEach((l, k) => {
      const order = plans[k]!.order, n = order.length;
      const was = turned + moved;
      order.forEach((o, i) => {
        if (o.turned) turned++;
        if (l.coedges[i] !== o.c) moved++;
      });
      if (turned + moved > was) changed++;
      // Vertex i where use i ends and use i + 1 starts.
      const vs = order.map((o, i) => {
        const a = run(o.c, o.turned)[1], b = run(order[(i + 1) % n]!.c, order[(i + 1) % n]!.turned)[0];
        const gap = apart(a, b);
        t.v.push({ point: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], tol: gap > 0 ? gap : NaN, id: 0,
          from: -1 });
        return t.v.length - 1;
      });
      order.forEach((o, i) => {
        const C = t.c[o.c]!, E = t.e[C.edge]!, x = at.get(C.edge)!;
        if (o.turned) {
          C.orientation = C.orientation === ORIENTATION.reversed ? ORIENTATION.forward : ORIENTATION.reversed;
        }
        const before = vs[(i + n - 1) % n]!, after = vs[i]!;
        [E.start, E.end] = C.orientation === ORIENTATION.reversed ? [after, before] : [before, after];
        E.range = [x.t[0], x.t[1]];
        // (Rule 4: an edge on a trimmed curve on its basis, its sense turned where the trim runs against it; the
        // trim's parameters are the basis's, so the range stands.)
        for (let cv = decode.curve(d, E.curve); cv.kind === 'trimmed'; cv = decode.curve(d, E.curve)) {
          E.curve = cv.basis;
          if (!cv.sense) E.sameSense = E.sameSense ? 0 : 1;
        }
      });
      l.coedges = order.map((o) => o.c);
    });
    joined.push({ face: d.face.id[f]!, loops: changed, turned, moved, gap: Math.max(...plans.map((p) => p.widest)),
      tolerance: tol });
  }
  if (!joined.length) return undefined;
  return { ...t.write(), joined };
}
