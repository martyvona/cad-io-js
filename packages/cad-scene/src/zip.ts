// The seam zip: a face whose mesh came from another backend than its neighbours' (the per-face fallback's composite)
// made to meet them where the exact join can't (join.ts: its corners off the edge's ends, its boundary leaving the
// edge, its splits turning thin triangles over). Along each run of its open edges (consecutive in a loop, each shared
// with one face meshed by the other backend, or with faces left without triangles), the face's triangles with a
// boundary segment along the run are dropped and the band they leave is triangulated again between the run's points
// (the edges' polylines, which the neighbours' meshes have exactly, never moved) and the dropped triangles' inner
// boundary, advancing along one side or the other by the triangle that faces the face's way (the shorter new edge
// where both do). Where that band isn't one strip along the run (the face's triangles span it
// to its other side) or the whole loop is open, a face of one loop is triangulated again from its loop's polylines
// alone. Only where the face's old boundary and the polylines lie within the deflection of each other, and every point
// of the dropped triangles within it of the new ones (near a vertex, within the vertex's tolerance), so the new
// triangles cover what the face's mesh covered, as close to its points.

import type { BrepData } from '@ncotb/cad-brep';
import { joinEdges, type Joined } from './join.ts';
import { edgeUsers, openEdges, openEdgesCount, openEdgesMessage } from './open-edges.ts';
import { nearestOnPolyline } from './nearest.ts';
import { recordSewn } from './records.ts';
import type { Diagnostic } from './scene.ts';
import type { TessellationResult } from './tessellator.ts';

/** The width a zip holds to, times the deflection: the old boundary to the polylines, the old points to the new. */
export const ZIP_WIDTH = 1;
/**
 * A loop of a face zipped whole is split at two of its corners only where it has at most this many (a pair each tried,
 * so the work grows as their square).
 */
export const ZIP_SPLIT_CORNERS = 8;

export interface Zipped {
  /** The result, zipped (`r` itself where nothing was). */
  result: TessellationResult;
  /** The edges zipped, by id: each was open and isn't. */
  zipped: number[];
  /** The faces zipped, by id. */
  faces: number[];
  /** The edges still open, by id (openEdges on the result). */
  open: number[];
  /** Why each face asked for with an open edge wasn't zipped, by id. */
  skipped: Map<number, string>;
  /**
   * The open edges of three or more faces met (not a manifold in the model: left as they are, the faces with them not
   * zipped), by id, each with how far apart its polylines are where it has several (manyFacesGap).
   */
  manyFaces: { edge: number; polylines: number; gap: number }[];
}

type V3 = [number, number, number];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dist = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const kp = (p: V3) => `${p[0] + 0},${p[1] + 0},${p[2] + 0}`;
const pair = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** q's distance from polyline P. */
function project(P: readonly V3[], q: V3): { d: number } {
  if (P.length === 1) return { d: dist(P[0]!, q) };
  return { d: nearestOnPolyline(P, q)?.d ?? Infinity };
}

/** p's distance from triangle abc. */
function triDist(p: V3, a: V3, b: V3, c: V3): number {
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return dist(p, a);
  const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return dist(p, b);
  const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return dist(p, c);
  const at = (s: number, u: V3, v: V3): V3 => [u[0] + s * v[0], u[1] + s * v[1], u[2] + s * v[2]];
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return dist(p, at(d1 / (d1 - d3), a, ab));
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return dist(p, at(d2 / (d2 - d6), a, ac));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return dist(p, at((d4 - d3) / (d4 - d3 + d5 - d6), b, sub(c, b)));
  const den = 1 / (va + vb + vc), v = vb * den, w = vc * den;
  return dist(p, [a[0] + ab[0] * v + ac[0] * w, a[1] + ab[1] * v + ac[1] * w, a[2] + ab[2] * v + ac[2] * w]);
}

/** A coedge of a face's loop: its edge's id, its polyline run from the coedge's start, and its vertices. */
interface Use { id: number; P: V3[] | undefined; kind: 'open' | 'free' | 'joined'; ends: { p: V3; tol: number }[] }
/** A run of a loop's open (and free) coedges: their polylines chained, open edges' ids. */
interface Run { uses: Use[]; A: V3[]; closed: boolean }

/** Triangles made from points (positions, or vertex indices of the result). */
type Corner = V3 | number;

/**
 * Zips the faces `faces` (by id) of the result along their open edges (openEdges), where each is shared with one face
 * not in `faces` whose mesh has the edge's polyline. `deflection` the request's linear deflection. A face is zipped
 * whole or not at all (said why): every open edge of it such, every one of its boundary segments along a joined edge
 * (that edge's polyline's points) or within the width of a run, every point of a run within the width of the face's
 * old boundary along it, every point of its dropped triangles within the width of the new ones, the new triangles
 * facing as its vertex normals (else the old triangles) say, its mesh then an oriented manifold whose boundary is only
 * its edges' polylines'. A result without edge polylines comes back as it is.
 */
export function zipFaces(d: BrepData, r: TessellationResult, deflection: number, faces: ReadonlySet<number>): Zipped {
  const skipped = new Map<number, string>(), many = new Map<number, { edge: number; polylines: number; gap: number }>();
  const manyFaces = () => [...many.values()].sort((a, b) => a.edge - b.edge);
  const none = (open: number[]): Zipped => ({ result: r, zipped: [], faces: [], open, skipped,
    manyFaces: manyFaces() });
  if (!r.edges || !r.edgePositions) return none([]);
  const open0 = openEdges(d, r).open;
  if (!open0.length) return none([]);
  const open = new Set(open0), users = edgeUsers(d);
  const width = ZIP_WIDTH * deflection, o = r.origin;
  let positions = Float32Array.from(r.positions);
  let normals = r.normals ? Float32Array.from(r.normals) : undefined;
  let used = positions.length / 3;
  const at = (i: number): V3 => [positions[3 * i]!, positions[3 * i + 1]!, positions[3 * i + 2]!];
  const nat = (i: number): V3 => [normals![3 * i]!, normals![3 * i + 1]!, normals![3 * i + 2]!];
  const key = (i: number) => kp(at(i));
  const add = (p: V3, n: V3 | undefined) => {
    if (3 * (used + 1) > positions.length) {
      const size = Math.max(3 * (used + 1), 2 * positions.length);
      const q = new Float32Array(size); q.set(positions.subarray(0, 3 * used)); positions = q;
      if (normals) { const m = new Float32Array(size); m.set(normals.subarray(0, 3 * used)); normals = m; }
    }
    positions.set(p, 3 * used);
    if (normals && n) normals.set(n, 3 * used);
    return used++;
  };
  const tris = new Map<number, number[]>();
  for (const f of r.faces) {
    if (f.entityId === null) continue;
    const t = tris.get(f.entityId) ?? tris.set(f.entityId, []).get(f.entityId)!;
    for (let k = f.start; k < f.start + f.count; k++) t.push(r.indices[k]!);
  }
  // Each edge's polyline (where it has exactly one with points), and all of them.
  const polyline = new Map<number, V3[] | null>(), polylines = new Map<number, V3[][]>();
  for (const e of r.edges) {
    if (e.entityId === null || e.count === 0) continue;
    const pts: V3[] = [];
    for (let i = 0; i < e.count; i++) {
      const j = 3 * (e.start + i);
      pts.push([r.edgePositions[j]!, r.edgePositions[j + 1]!, r.edgePositions[j + 2]!]);
    }
    polyline.set(e.entityId, polyline.has(e.entityId) ? null : pts);
    (polylines.get(e.entityId) ?? polylines.set(e.entityId, []).get(e.entityId)!).push(pts);
  }
  // A face's mesh edges by position: how many of its triangles have each, and one of them (its offset, its ends as
  // that triangle runs).
  const meshEdges = (t: readonly number[]) => {
    const m = new Map<string, { n: number; a: number; b: number; tri: number }>();
    for (let k = 0; k < t.length; k += 3) for (let j = 0; j < 3; j++) {
      const a = t[k + j]!, b = t[k + (j + 1) % 3]!, ka = key(a), kb = key(b);
      if (ka === kb) continue;
      const s = pair(ka, kb), c = m.get(s);
      if (c) c.n++; else m.set(s, { n: 1, a, b, tri: k });
    }
    return m;
  };
  const vpoint = (v: number): V3 => [d.vertex.point[3 * v]! - o[0], d.vertex.point[3 * v + 1]! - o[1],
    d.vertex.point[3 * v + 2]! - o[2]];
  const vtol = (v: number) => { const t = d.vertex.tolerance[v]!; return Number.isFinite(t) ? t : 0; };
  const meshed = (f: number) => !!tris.get(f)?.length;
  const zipped: number[] = [], zippedFaces: number[] = [];

  for (const face of [...faces].sort((x, y) => x - y)) {
    const row = d.face.id.indexOf(face), t = tris.get(face);
    if (row < 0 || !t?.length) continue;
    // Its loops' coedges: open (its mesh without the edge's polyline, or open by openEdges: to be zipped against its
    // neighbour's), free (its mesh without the polyline, its other faces without triangles: no mesh to meet, only the
    // polyline), joined. (Its own mesh judged, not openEdges alone: an edge whose other face only the sliver fill
    // meshed can be left unjudged, or joined without its points.)
    const own = new Set(meshEdges(t).keys());
    const lacks = (P: readonly V3[]) => P.some((p, i) => i + 1 < P.length && kp(p) !== kp(P[i + 1]!)
      && !own.has(pair(kp(p), kp(P[i + 1]!))));
    const loops: Use[][] = [];
    let bad = '';
    for (let k = d.face.firstLoop[row]!, end = k + d.face.loopCount[row]!; k < end && !bad; k++) {
      if (d.loop.kind[k] !== 1) continue;
      const cs: Use[] = [];
      for (let j = d.loop.first[k]!, last = j + d.loop.count[k]!; j < last; j++) {
        const edge = d.coedge.edge[j]!, id = d.edge.id[edge]!, us = users.get(id) ?? [];
        const v0 = d.edge.start[edge]!, v1 = d.edge.end[edge]!;
        const [from, to] = d.coedge.orientation[j] !== 1 ? [v0, v1] : [v1, v0];
        let P = polyline.get(id) ?? undefined;
        // (Run from the coedge's start: the end nearer its start vertex first.)
        if (P && from >= 0 && dist(P[P.length - 1]!, vpoint(from)) < dist(P[0]!, vpoint(from))) P = [...P].reverse();
        else if (P && from < 0 && to >= 0 && dist(P[0]!, vpoint(to)) < dist(P[P.length - 1]!, vpoint(to))) {
          P = [...P].reverse();
        }
        const others = us.filter((x) => x !== face);
        let kind: Use['kind'] = 'joined';
        if (P && lacks(P) && others.length && others.every((x) => !meshed(x))) kind = 'free';
        else if (open.has(id) || (P && lacks(P))) {
          if (others.length > 1) {
            const Ps = polylines.get(id) ?? [];
            many.set(id, { edge: id, polylines: Ps.length, gap: manyFacesGap(Ps) });
            bad = 'an open edge of three or more faces'; break;
          }
          if (others.length !== 1 || faces.has(others[0]!) || !P) { bad = 'an open edge not shared with the other '
            + 'backend\'s face alone'; break; }
          kind = 'open';
        }
        cs.push({ id, P, kind, ends: [from, to].filter((v) => v >= 0).map((v) => ({ p: vpoint(v), tol: vtol(v) })) });
      }
      loops.push(cs);
    }
    if (bad) { skipped.set(face, bad); continue; }
    if (!loops.flat().some((c) => c.kind === 'open')) continue;
    const fail = (s: string) => { skipped.set(face, s); };
    // The runs: in each loop with an open coedge, the coedges open or free one after another (a loop all such, one
    // closed run from its first).
    const runs: Run[] = [];
    for (const cs of loops) {
      const n = cs.length, on = cs.map((c) => c.kind !== 'joined');
      if (!cs.some((c) => c.kind === 'open')) continue;
      const all = on.every(Boolean);
      const starts = all ? [0] : cs.flatMap((_, k) => (on[k] && !on[(k + n - 1) % n] ? [k] : []));
      for (const s of starts) {
        const run: Run = { uses: [], A: [], closed: all };
        for (let k = s, m = 0; m < n && on[k % n]; k++, m++) {
          const c = cs[k % n]!;
          if (!c.P) { bad = 'an edge without a polyline'; break; }
          if (run.A.length && kp(run.A[run.A.length - 1]!) !== kp(c.P[0]!)) {
            bad = 'polylines that don\'t chain'; break;
          }
          run.A.push(...(run.A.length ? c.P.slice(1) : c.P));
          run.uses.push(c);
        }
        if (bad) break;
        if (all && kp(run.A[0]!) !== kp(run.A[run.A.length - 1]!)) { bad = 'polylines that don\'t chain'; break; }
        if (run.uses.some((c) => c.kind === 'open')) runs.push(run);
      }
      if (bad) break;
    }
    if (bad) { fail(bad); continue; }
    const vertices = (us: readonly Use[]) => us.flatMap((c) => c.ends);
    // The width at a point: the deflection's, or within a vertex's tolerance of it that tolerance.
    const wAt = (p: V3, vs: readonly { p: V3; tol: number }[]) => vs.reduce((m, v) => (dist(p, v.p) <= v.tol
      ? Math.max(m, v.tol) : m), width);
    // The neighbours' meshes along each open edge: with its polyline's segments, or, where the two meshes don't meet
    // (open by openEdges), a boundary within the width of every point of it (a neighbour meshed a hair off the
    // polyline: the face zipped to the polyline, the join closes the rest; ohmm-ap242 #1201's at 0.003 mm). Else
    // zipping this face can't close it, or (the meshes meeting off the polyline) would open it.
    const segsOf = new Map<number, { all: Set<string>; rim: [V3, V3][] }>();
    const meets = (c: Use) => {
      const g = users.get(c.id)!.find((x) => x !== face)!;
      if (!segsOf.has(g)) {
        const all = meshEdges(tris.get(g)!);
        segsOf.set(g, { all: new Set(all.keys()), rim: [...all.values()].filter((x) => x.n === 1)
          .map((x) => [at(x.a), at(x.b)]) });
      }
      const s = segsOf.get(g)!;
      if (c.P!.every((p, i) => i + 1 === c.P!.length || kp(p) === kp(c.P![i + 1]!)
        || s.all.has(pair(kp(p), kp(c.P![i + 1]!))))) return true;
      return open.has(c.id) && c.P!.every((p) => s.rim.some(([a, b]) => project([a, b], p).d <= wAt(p, c.ends)));
    };
    if (runs.some((run) => run.uses.some((c) => c.kind === 'open' && !meets(c)))) {
      fail('its neighbour\'s mesh not on the polyline'); continue;
    }
    // Its boundary segments: along a joined edge (both ends that edge's polyline's points), else a run's (the
    // nearest, within the width).
    const me = meshEdges(t);
    const joinedPts = loops.flat().filter((c) => c.kind === 'joined' && c.P).map((c) => new Set(c.P!.map(kp)));
    const along = runs.map(() => [] as { a: number; b: number; tri: number }[]);
    for (const s of me.values()) {
      if (s.n !== 1) continue;
      const ka = key(s.a), kb = key(s.b);
      if (joinedPts.some((x) => x.has(ka) && x.has(kb))) continue;
      let best = -1, bd = Infinity;
      runs.forEach((run, k) => {
        const vs = vertices(run.uses), da = project(run.A, at(s.a)).d, db = project(run.A, at(s.b)).d;
        if (da <= wAt(at(s.a), vs) && db <= wAt(at(s.b), vs) && Math.max(da, db) < bd) {
          best = k; bd = Math.max(da, db);
        }
      });
      if (best < 0) { bad = 'its boundary off the polylines by more than the width'; break; }
      along[best]!.push(s);
    }
    if (bad) { fail(bad); continue; }
    // Every point of a run within the width of the face's old boundary along it.
    for (let k = 0; k < runs.length && !bad; k++) {
      const run = runs[k]!, segs = along[k]!, vs = vertices(run.uses);
      if (!segs.length) { bad = 'no boundary along an open edge'; break; }
      for (const p of run.A) {
        let m = Infinity;
        for (const s of segs) m = Math.min(m, project([at(s.a), at(s.b)], p).d);
        if (m > wAt(p, vs)) { bad = 'a polyline off its old boundary by more than the width'; break; }
      }
    }
    if (bad) { fail(bad); continue; }
    const pos = (x: Corner): V3 => (typeof x === 'number' ? at(x) : x);
    // Which way a triangle should face: the face's vertex normals at its corners (a polyline point's its nearest old
    // point's), else the old triangle nearest it.
    const olds = [...new Set(t)];
    const nearOld = (p: V3) => olds.reduce((m, q) => (dist(at(q), p) < dist(at(m), p) ? q : m));
    const refOf = (c: readonly Corner[]): V3 => {
      if (normals) {
        const n: V3 = [0, 0, 0];
        for (const x of c) {
          const m = nat(typeof x === 'number' ? x : nearOld(x));
          n[0] += m[0]; n[1] += m[1]; n[2] += m[2];
        }
        return n;
      }
      const p = c.map(pos), g: V3 = [0, 1, 2].map((x) => (p[0]![x]! + p[1]![x]! + p[2]![x]!) / 3) as V3;
      let best = 0, bd = Infinity;
      for (let k = 0; k < t.length; k += 3) {
        const q = [0, 1, 2].map((x) => at(t[k + x]!));
        const dg = dist(g, [0, 1, 2].map((x) => (q[0]![x]! + q[1]![x]! + q[2]![x]!) / 3) as V3);
        if (dg < bd) { bd = dg; best = k; }
      }
      const q = [0, 1, 2].map((x) => at(t[best + x]!));
      return cross(sub(q[1]!, q[0]!), sub(q[2]!, q[0]!));
    };
    const facing = (c: readonly Corner[]) => {
      const p = c.map(pos);
      return dot(cross(sub(p[1]!, p[0]!), sub(p[2]!, p[0]!)), refOf(c));
    };
    const flat = (c: readonly Corner[]) => new Set(c.map((x) => kp(pos(x)))).size < 3;
    // The band between two sides, each from the run's start to its end, zipped: at each step the triangle advancing
    // one side or the other that faces the way the face does (wound as made, or the other way throughout), of the two
    // the one with the shorter new edge. Undefined where neither does, either way. (Of no area where two corners are
    // one point: left out.)
    const zip = (sideA: readonly Corner[], sideB: readonly Corner[]): Corner[][] | undefined => {
      for (const s of [1, -1]) {
        const band: Corner[][] = [];
        let i = 0, j = 0, ok = true;
        while (ok && (i + 1 < sideA.length || j + 1 < sideB.length)) {
          const cA = i + 1 < sideA.length ? [sideA[i]!, sideA[i + 1]!, sideB[j]!] : undefined;
          const cB = j + 1 < sideB.length ? [sideA[i]!, sideB[j + 1]!, sideB[j]!] : undefined;
          const good = (c: Corner[] | undefined) => !!c && (flat(c) || s * facing(c) > 0);
          const gA = good(cA), gB = good(cB);
          // (Neither side on to its last point while the other has more than one to go: the face's end is fanned
          // from the points before it, not from a corner on its own line.)
          const lastA = i + 2 === sideA.length && j + 2 < sideB.length, lastB = j + 2 === sideB.length
            && i + 2 < sideA.length;
          const takeA = gA && (!gB || (lastB ? true : lastA ? false : dist(pos(sideA[i + 1]!), pos(sideB[j]!))
            <= dist(pos(sideA[i]!), pos(sideB[j + 1]!))));
          if (takeA) { band.push(cA!); i++; } else if (gB) { band.push(cB!); j++; } else ok = false;
        }
        if (ok) return band.filter((c) => !flat(c)).map((c) => (s > 0 ? c : [c[0]!, c[2]!, c[1]!]));
      }
      return undefined;
    };
    // A closed loop's points (`corners` the indices where one coedge's polyline meets the next) split where farthest
    // from its start, both halves run from the start, and zipped; where those halves don't zip, split at two of its
    // corners instead (a loop of at most ZIP_SPLIT_CORNERS), of the splits whose halves zip the one whose longest new
    // edge is shortest. (A strip's right split pairs its two long sides; a wrong one pairs a side with an end, its
    // triangles reaching across the end along the strip. The farthest point fails where the strip curls: on a helix
    // it isn't the other end. The area and the triangle count don't tell the splits apart, nor the edges' total
    // length by much: LMP1 #172490's thread, 263.343 mm^2 and 11,735 triangles either way, 9,156 against 9,178 mm,
    // the longest edge 0.338 against 1.008 mm.)
    const zipLoop = (L: readonly V3[], corners: readonly number[]) => {
      let far = 0;
      L.forEach((p, i) => { if (dist(p, L[0]!) > dist(L[far]!, L[0]!)) far = i; });
      const z = far ? zip(L.slice(0, far + 1), [L[0]!, ...L.slice(far).reverse()]) : undefined;
      if (z || corners.length < 2 || corners.length > ZIP_SPLIT_CORNERS) return z;
      let best: Corner[][] | undefined, bestEdge = Infinity;
      for (let x = 0; x < corners.length; x++) for (let y = x + 1; y < corners.length; y++) {
        const i = corners[x]!, j = corners[y]!;
        const zz = zip(L.slice(i, j + 1), [...L.slice(j), ...L.slice(0, i + 1)].reverse());
        if (!zz) continue;
        let longest = 0;
        for (const c of zz) {
          const p = c.map(pos);
          longest = Math.max(longest, dist(p[0]!, p[1]!), dist(p[1]!, p[2]!), dist(p[2]!, p[0]!));
        }
        if (longest < bestEdge) { best = zz; bestEdge = longest; }
      }
      return best;
    };
    // The bands, run by run: the dropped triangles' boundary not along the run as one path, from near its start.
    const drop = new Set<number>();
    for (const segs of along) for (const s of segs) drop.add(s.tri);
    // (A closed run: the whole loop, from its polylines alone, below.)
    let made: Corner[][] | undefined = runs.some((x) => x.closed) ? undefined : [];
    let band = runs.some((x) => x.closed) ? 'a closed run' : '';
    for (let k = 0; k < runs.length && made; k++) {
      const run = runs[k]!, segs = along[k]!;
      const runSegs = new Set(segs.map((s) => pair(key(s.a), key(s.b))));
      const mine: number[] = [];
      for (const s of segs) mine.push(t[s.tri]!, t[s.tri + 1]!, t[s.tri + 2]!);
      const inner: [number, number][] = [];
      for (const [s, c] of meshEdges(mine)) {
        if (c.n !== 1 || runSegs.has(s)) continue;
        const j = [0, 1, 2].find((x) => mine[c.tri + x] === c.a)!;
        inner.push(mine[c.tri + (j + 1) % 3] === c.b ? [c.a, c.b] : [c.b, c.a]);
      }
      const next = new Map<string, [number, number]>(), into = new Set<string>();
      let path = inner.length > 0;
      for (const s of inner) { if (next.has(key(s[0]))) path = false; next.set(key(s[0]), s); into.add(key(s[1])); }
      const heads = inner.filter((s) => !into.has(key(s[0])));
      if (!path || heads.length !== 1) { made = undefined; band = 'its inner side not one path'; break; }
      const B: number[] = [heads[0]![0]];
      for (let s: [number, number] | undefined = heads[0], n = 0; s && n <= inner.length; n++) {
        B.push(s[1]); s = next.get(key(s[1]));
      }
      if (B.length !== inner.length + 1) { made = undefined; band = 'its inner side not one path'; break; }
      const A0 = run.A[0]!, A1 = run.A[run.A.length - 1]!, b0 = at(B[0]!), b1 = at(B[B.length - 1]!);
      if (dist(b0, A0) + dist(b1, A1) > dist(b0, A1) + dist(b1, A0)) B.reverse();
      const zipped1 = zip(run.A, B);
      if (!zipped1) { made = undefined; band = 'no triangle facing the face\'s way'; break; }
      made.push(...zipped1);
    }
    let keep: number[] = [];
    let dropped = [...drop];
    let vs = vertices(runs.flatMap((x) => x.uses));
    if (made) {
      for (let k = 0; k < t.length; k += 3) if (!drop.has(k)) keep.push(t[k]!, t[k + 1]!, t[k + 2]!);
    }
    // Else a ring (two loops, each one closed run): the band between the loops' polylines, from their nearest points,
    // the second the way whose point a quarter round lies nearer the first's (ohmm-ap242 #1201's four bands between
    // two circles, SMLib's, whose loops' polylines tess-kerne's neighbours have).
    if (!made && loops.length === 2 && runs.length === 2 && runs.every((x) => x.closed)) {
      const A = runs[0]!.A, ring = runs[1]!.A.slice(0, -1), A0 = A[0]!;
      let m = 0;
      ring.forEach((p, k) => { if (dist(p, A0) < dist(ring[m]!, A0)) m = k; });
      const fwd = [...ring.slice(m), ...ring.slice(0, m), ring[m]!], back = [...fwd].reverse();
      const qa = A[Math.floor(A.length / 4)]!, q = Math.floor(fwd.length / 4);
      made = zip(A, dist(fwd[q]!, qa) <= dist(back[q]!, qa) ? fwd : back);
      if (made) {
        keep = [];
        dropped = [];
        for (let k = 0; k < t.length; k += 3) dropped.push(k);
        vs = vertices(loops.flat());
      } else band = 'a ring whose band faces no way throughout';
    }
    // Else a face of one loop, again from its loop's polylines alone.
    if (!made) {
      if (loops.length !== 1 || loops[0]!.some((c) => !c.P)) {
        fail(`its band not zipped (${band})`); continue;
      }
      const L: V3[] = [], corners: number[] = [];
      for (const c of loops[0]!) {
        if (L.length && kp(L[L.length - 1]!) !== kp(c.P![0]!)) { bad = 'polylines that don\'t chain'; break; }
        if (!corners.length || corners[corners.length - 1] !== Math.max(L.length - 1, 0)) {
          corners.push(Math.max(L.length - 1, 0));
        }
        L.push(...(L.length ? c.P!.slice(1) : c.P!));
      }
      if (bad || kp(L[0]!) !== kp(L[L.length - 1]!)) { fail('polylines that don\'t chain'); continue; }
      made = zipLoop(L.slice(0, -1), corners.filter((i) => i < L.length - 1));
      if (!made) {
        fail(`neither its band (${band}) nor its loop (no triangle facing the face's way) zipped`);
        continue;
      }
      keep = [];
      dropped = [];
      for (let k = 0; k < t.length; k += 3) dropped.push(k);
      vs = vertices(loops[0]!);
    }
    // Every point of the dropped triangles within the width of the new ones.
    const newTris = made.map((c) => c.map(pos) as [V3, V3, V3]);
    const oldPts = new Map<string, number>();
    for (const k of dropped) for (let j = 0; j < 3; j++) oldPts.set(key(t[k + j]!), t[k + j]!);
    let off = false;
    for (const i of oldPts.values()) {
      const p = at(i);
      let m = Infinity;
      for (const [a, b, c] of newTris) { m = Math.min(m, triDist(p, a, b, c)); if (m <= width) break; }
      if (m > wAt(p, vs)) { off = true; break; }
    }
    if (off) { fail('its old points off the new triangles by more than the width'); continue; }
    // New vertices for the polylines' points (each its nearest old point's normal).
    const fresh = new Map<string, number>();
    const vertex = (x: Corner) => {
      if (typeof x === 'number') return x;
      const s = kp(x);
      if (!fresh.has(s)) fresh.set(s, add(x, normals ? nat(nearOld(x)) : undefined));
      return fresh.get(s)!;
    };
    const now = [...keep];
    for (const c of made) now.push(...c.map(vertex));
    // An oriented manifold then: each mesh edge in at most two of its triangles, run opposite ways.
    const runs2 = new Map<string, number>();
    let crossed = false;
    for (let k = 0; k < now.length && !crossed; k += 3) for (let j = 0; j < 3; j++) {
      const ka = kp(pos(now[k + j]!)), kb = kp(pos(now[k + (j + 1) % 3]!));
      if (ka === kb) continue;
      const s2 = pair(ka, kb), way = ka < kb ? 1 : 2, w0 = runs2.get(s2) ?? 0;
      if (w0 & way || w0 === 3) { crossed = true; break; }
      runs2.set(s2, w0 | way);
    }
    if (crossed) { fail('its triangles then overlapping'); continue; }
    // Its boundary then: only its edges' polylines' segments.
    const on = new Set<string>();
    for (const c of loops.flat()) if (c.P) c.P.forEach((p, i) => { if (i + 1 < c.P!.length) on.add(pair(kp(p),
      kp(c.P![i + 1]!))); });
    if ([...meshEdges(now)].some(([s, c]) => c.n === 1 && !on.has(s))) {
      fail('its boundary then not its edges\' polylines'); continue;
    }
    tris.set(face, now);
    zippedFaces.push(face);
    for (const run of runs) for (const c of run.uses) if (c.kind === 'open') zipped.push(c.id);
  }
  if (!zippedFaces.length) return none(open0);
  const indices: number[] = [], outFaces: TessellationResult['faces'] = [], seen = new Set<number>();
  for (const f of r.faces) {
    if (f.entityId !== null && seen.has(f.entityId)) continue;
    const t = f.entityId === null ? Array.from(r.indices.subarray(f.start, f.start + f.count)) : tris.get(f.entityId)!;
    if (f.entityId !== null) seen.add(f.entityId);
    outFaces.push({ ...f, start: indices.length, count: t.length });
    for (const i of t) indices.push(i);
  }
  const result: TessellationResult = { ...r, positions: positions.slice(0, 3 * used),
    indices: Uint32Array.from(indices), faces: outFaces, ...(normals ? { normals: normals.slice(0, 3 * used) } : {}) };
  const still = openEdges(d, result).open;
  return { result, zipped: zipped.filter((id) => !still.includes(id)), faces: zippedFaces, open: still, skipped,
    manyFaces: manyFaces() };
}

/** How far apart an edge's polylines are: the farthest any point of one lies from another (0 for fewer than two). */
export function manyFacesGap(Ps: readonly (readonly V3[])[]): number {
  let m = 0;
  for (const P of Ps) for (const Q of Ps) if (P !== Q) for (const p of P) m = Math.max(m, project(Q, p).d);
  return m;
}

/** The note for open edges of three or more faces, which the zip leaves to the join. */
export function manyFacesMessage(edges: Zipped['manyFaces']): string {
  const n = edges.length;
  return `${n} open ${n === 1 ? 'edge' : 'edges'} of three or more faces not zipped (not a manifold in the model: `
    + `left to the join): ${edges.slice(0, 10).map((e) => `#${e.edge} (${e.polylines < 2 ? `${e.polylines} `
      + `${e.polylines === 1 ? 'polyline' : 'polylines'}` : `its ${e.polylines} polylines up to ${e.gap.toFixed(3)} `
      + 'apart'})`).join(', ')}${n > 10 ? ', ...' : ''}`;
}

/** The note for edges zipped. */
export function zippedMessage(n: number, faces: readonly number[]): string {
  return `${n} ${n === 1 ? 'edge' : 'edges'} zipped: ${faces.length === 1 ? 'a face\'s mesh' : 'faces\' meshes'} from `
    + `the other backend made again along ${n === 1 ? 'it' : 'them'} to meet the neighbours' points (`
    + `${faces.slice(0, 10).map((f) => `#${f}`).join(', ')}${faces.length > 10 ? ', ...' : ''})`;
}

/**
 * zipFaces on a result whose diagnostics say it's open along edges (openEdgesCount), before it's joined: of `faces`,
 * those with an edge the exact join would leave open (joinEdges), zipped along every edge of theirs whose polyline
 * their mesh lacks (so the join never moves their points first). Its diagnostics made to say what is left: the
 * open-edge errors replaced by one for the edges still open, and a note of those zipped. Its triage records get each
 * face's edges still open (recordSewn).
 */
export function zipResult(d: BrepData, r: TessellationResult, deflection: number, faces: ReadonlySet<number>):
  TessellationResult {
  return zipJoin(d, r, deflection, faces).result;
}

/**
 * zipResult, and where it comes back with `r`'s mesh (`r` itself, or with the note of edges of three or more faces)
 * having joined it to see what the join leaves open, that join (joinEdges of `r`), for joinResult to take rather than
 * joining `r` again.
 */
export function zipJoin(d: BrepData, r: TessellationResult, deflection: number, faces: ReadonlySet<number>):
  { result: TessellationResult; joined?: Joined } {
  if (!faces.size || !openEdgesCount(r.diagnostics)) return { result: r };
  const users = edgeUsers(d), need = new Set<number>(), joined = joinEdges(d, r, deflection);
  for (const e of joined.open) for (const f of users.get(e) ?? []) if (faces.has(f)) need.add(f);
  if (!need.size) return { result: r, joined };
  const z = zipFaces(d, r, deflection, need);
  const many: Diagnostic[] = z.manyFaces.length ? [{ severity: 'info', message: manyFacesMessage(z.manyFaces) }] : [];
  // (Nothing zipped: the result's mesh as it was, so the join made of it still holds.)
  if (!z.zipped.length) return { result: many.length ? { ...r, diagnostics: [...r.diagnostics, ...many] } : r, joined };
  const diagnostics: Diagnostic[] = [{ severity: 'info', message: zippedMessage(z.zipped.length, z.faces) }, ...many,
    ...r.diagnostics.filter((x) => !openEdgesCount([x]))];
  if (z.open.length) diagnostics.push({ severity: 'error', message: openEdgesMessage(z.open.length) });
  const out = { ...z.result, diagnostics };
  return { result: out.records ? { ...out, records: recordSewn(out.records, d, z.open, true) } : out };
}
