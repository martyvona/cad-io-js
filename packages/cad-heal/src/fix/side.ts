// looseSide: which side of its loops a loose face is. On a sphere or torus with one loop, as follows; on a surface not
// closed both ways (a plane, cylinder, cone, B-spline patch...), the region its loops bound is its only bounded
// reading, so loops running against its sense there (the oracle's orientation flag: their signed integral negative)
// are reversed with no neighbours asked (looseAgainstSense). Only loose faces are measured: a part without (every
// solid) pays the scan for them and nothing more.
//
// On a sphere or torus with one loop: Part 42 puts a face (a geometric set's
// CURVE_BOUNDED_SURFACE included) to the left of its boundary seen from its normal, and both sides of a loop on a
// closed surface are bounded, so the loop's direction alone says which; files write it either way
// (wgehaeuse_surface's curve-bounded faces on planes: 172 of 392 run backwards, their Part 42 side the unbounded rest).
// The neighbours decide instead: faces whose boundary runs along the loop (within its tolerance; curve-bounded faces
// share no edges) with one contractible loop whose region is its inside whichever way it runs: on a plane, cylinder,
// cone or extrusion (the rest unbounded), or a B-spline patch open both ways (regionSign). The face is the side whose
// inward direction at the join (N x T) is against the neighbours' regions'; where it's the other side its loop is
// reversed (the coedge rows in place, their orientations turned: its normal kept), so Part 42's side is the decided
// one and every consumer follows Part 42. Where no neighbour decides (none, or their votes within TIE of cancelling)
// the loop is left as it is.
//
// Samples at SAMPLES points along the loop; a neighbour's boundary within the larger of NEAR x the loop's size and
// MIN_NEAR mm of a sample counts there. The coedge rows change (no rows are added): the result carries the
// permutation, its own inverse, as orientShells' turned faces do.

import { type BrepData, ITEM_KIND, LOOP_KIND, ORIENTATION, rowCount, SURFACE_KIND } from '@ncotb/cad-brep';
import { Geometry, type GeomModule } from '@ncotb/cad-geom';
import { JUDGE_PROJECT, JUDGE_REL_TOL, Oracle, type OracleModule } from '@ncotb/cad-oracle';
import { tolerances } from '../measure.ts';
import { turnFaces } from './shells.ts';

/** The loop's samples where the neighbours are looked for. */
export const SAMPLES = 24;
/** A neighbour's boundary counts within this fraction of the loop's size of a sample... */
export const NEAR = 1e-3;
/** ...or this many mm, the larger. */
export const MIN_NEAR = 1e-3;
/** The mean vote (each sample's inward directions' cosine, -1 to 1) must be at least this far from 0 to decide. */
export const TIE = 0.25;
/** Samples per coedge of every face's boundary, for the nearest-boundary search. */
const PER_COEDGE = 48;

type V = [number, number, number];
const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V): V => {
  const n = Math.hypot(a[0], a[1], a[2]);
  return n > 0 ? [a[0] / n, a[1] / n, a[2] / n] : [0, 0, 0];
};
const BIG = 1e7;

export interface SideResult {
  model: BrepData;
  /** The healed model's coedge row r was the given model's perm[r] (loops reversed in place: its own inverse). */
  perm: Int32Array;
  /** The faces whose loops were reversed (by their neighbours' side, or against their sense). */
  reversed: number[];
  /** Of those, the ones reversed for running against their sense on a surface not closed both ways. */
  againstSense: number[];
  /** The faces the neighbours' rule takes whose neighbours didn't decide (left as their loops have them). */
  undecided: number[];
  /** The faces whose neighbours decided the side their loops already bound (left, settled). */
  kept: number[];
  /** How many faces either rule takes (the neighbours' faces, and those against their sense). */
  considered: number;
}

/** A coedge's curve parameters as its loop runs it (from its start to its end), or undefined. */
function useParams(g: Geometry, d: BrepData, c: number): [number, number, number] | undefined {
  const e = d.coedge.edge[c]!, cv = d.edge.curve[e]!;
  if (cv < 0) return;
  const p = g.edgeParams(e);
  if (p.status !== 'ok' || !Number.isFinite(p.t0) || !Number.isFinite(p.t1)) return;
  let { t0, t1 } = p;
  const period = g.curveInfo(cv).period;
  if (period > 0) {
    const same = d.edge.sameSense[e] === 1, closed = d.edge.start[e]! >= 0 && d.edge.start[e] === d.edge.end[e];
    if (same) while (t1 < t0 || (closed && t1 === t0)) t1 += period;
    else while (t1 > t0 || (closed && t1 === t0)) t1 -= period;
  }
  return d.coedge.orientation[c] === ORIENTATION.reversed ? [cv, t1, t0] : [cv, t0, t1];
}

/** n points (from the use's start, its end left out) and unit tangents as the loop runs a coedge. */
function samples(g: Geometry, d: BrepData, c: number, n: number): { p: V[]; t: V[] } | undefined {
  const u = useParams(g, d, c);
  if (!u) return;
  const [cv, a, b] = u, ts: number[] = [];
  for (let i = 0; i < n; i++) ts.push(a + (b - a) * i / n);
  const ev = g.evalCurve(cv, ts, 1);
  if (ev.status !== 'ok') return;
  const s = b > a ? 1 : -1, p: V[] = [], t: V[] = [];
  for (let i = 0; i < n; i++) {
    const o = 6 * i, x = ev.values;
    p.push([x[o]!, x[o + 1]!, x[o + 2]!]);
    t.push(unit([s * x[o + 3]!, s * x[o + 4]!, s * x[o + 5]!]));
  }
  return { p, t };
}

/** The surface's parameter box, infinite ends at +/-BIG (the inversions' search box). */
function box(g: Geometry, s: number): number[] {
  const i = g.surfaceInfo(s);
  return [i.u[0], i.u[1], i.v[0], i.v[1]].map((x) => Number.isFinite(x) ? x : Math.sign(x) * BIG);
}

/** Face f's unit normal by its sense at its surface's foot of each point; undefined entries where there's none. */
function normals(g: Geometry, d: BrepData, f: number, pts: V[]): (V | undefined)[] {
  const s = d.face.surface[f]!, inv = g.invertSurface(s, pts.flat(), box(g, s), 1e-2);
  if (inv.status !== 'ok') return pts.map(() => undefined);
  const nv = g.surfaceNormal(s, inv.params), k = d.face.sameSense[f] ? 1 : -1;
  return pts.map((_, i) => inv.statuses[i] || nv.statuses[i] ? undefined
    : [k * nv.values[3 * i]!, k * nv.values[3 * i + 1]!, k * nv.values[3 * i + 2]!]);
}

/**
 * Whether B-spline surface s is an open patch: periodic neither way, and its opposite sides apart (at three points
 * each, by more than tol): not closed in fact.
 */
export function openPatch(g: Geometry, s: number, tol: number): boolean {
  const i = g.surfaceInfo(s);
  if (i.uPeriod || i.vPeriod || ![...i.u, ...i.v].every(Number.isFinite)) return false;
  const uv: number[] = [];
  for (const f of [0.25, 0.5, 0.75]) {
    const u = i.u[0] + f * (i.u[1] - i.u[0]), v = i.v[0] + f * (i.v[1] - i.v[0]);
    uv.push(i.u[0], v, i.u[1], v, u, i.v[0], u, i.v[1]);
  }
  const e = g.evalSurface(s, uv, 0);
  if (e.status !== 'ok') return false;
  const x = e.values;
  for (let k = 0; k < 6; k++) {
    if (!(Math.hypot(x[6 * k]! - x[6 * k + 3]!, x[6 * k + 1]! - x[6 * k + 4]!, x[6 * k + 2]! - x[6 * k + 5]!) > tol)) {
      return false;
    }
  }
  return true;
}

/**
 * Whether face f's region is unambiguous, and which way round: 1 where its one loop's Part 42 side is its inside in
 * (u, v), -1 where it's the rest (the loop backwards), 0 where neither can be told (several loops, a loop round a
 * period, a surface closed). On a plane, cylinder, cone or extrusion the rest is unbounded; on a B-spline patch open
 * both ways it's bounded, but a trimmed patch is its loop's inside to every consumer (tess-kerne, OCCT, SMLib alike).
 */
function regionSign(g: Geometry, d: BrepData, f: number, tol: number): number {
  const s = d.face.surface[f]!, kind = d.surface.kind[s];
  if (kind !== SURFACE_KIND.plane && kind !== SURFACE_KIND.cylinder && kind !== SURFACE_KIND.cone
    && kind !== SURFACE_KIND.extrusion && !(kind === SURFACE_KIND.bspline && openPatch(g, s, tol))) return 0;
  if (d.face.loopCount[f] !== 1) return 0;
  const l = d.face.firstLoop[f]!;
  if (d.loop.kind[l] !== LOOP_KIND.edge || !d.loop.count[l]) return 0;
  const pts: number[] = [];
  for (let c = d.loop.first[l]!; c < d.loop.first[l]! + d.loop.count[l]!; c++) {
    const x = samples(g, d, c, 16);
    if (!x) return 0;
    for (const p of x.p) pts.push(...p);
  }
  const info = g.surfaceInfo(s), inv = g.invertSurface(s, pts, box(g, s), 1e-2);
  if (inv.status !== 'ok' || inv.statuses.some((x) => x !== 0)) return 0;
  const n = pts.length / 3, uv: number[] = [];
  for (let i = 0; i < n; i++) {
    let u = inv.params[2 * i]!, v = inv.params[2 * i + 1]!;
    if (i > 0) {
      if (info.uPeriod) u += info.uPeriod * Math.round((uv[2 * i - 2]! - u) / info.uPeriod);
      if (info.vPeriod) v += info.vPeriod * Math.round((uv[2 * i - 1]! - v) / info.vPeriod);
    }
    uv.push(u, v);
  }
  const du = inv.params[0]! - uv[2 * n - 2]!, dv = inv.params[1]! - uv[2 * n - 1]!;
  if ((info.uPeriod && Math.abs(du) > info.uPeriod / 2) || (info.vPeriod && Math.abs(dv) > info.vPeriod / 2)) return 0;
  let area = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    area += uv[2 * i]! * uv[2 * j + 1]! - uv[2 * j]! * uv[2 * i + 1]!;
  }
  if (!(Math.abs(area) > 0)) return 0;
  return (area > 0) === (d.face.sameSense[f] === 1) ? 1 : -1;
}

/** The loose faces: face items no shell uses, each once, in item order. */
export function looseFaces(d: BrepData): number[] {
  const inShell = new Uint8Array(rowCount(d, 'face'));
  for (const f of d.faceUse.face) inShell[f] = 1;
  const out: number[] = [];
  for (let k = 0; k < rowCount(d, 'item'); k++) {
    if (d.item.kind[k] !== ITEM_KIND.face) continue;
    const f = d.item.ref[k]!;
    if (!inShell[f]) out.push(f), inShell[f] = 1;
  }
  return out;
}

/**
 * Of the loose faces `faces`, those whose loops run against their sense on a surface not closed both ways: the
 * oracle's measure (as judging takes it) flags its orientation (the loops' signed integral negative) and not loose
 * (which it raises on a loose face only where its surface is closed both ways, a loop bounding two regions there).
 */
export function looseAgainstSense(om: OracleModule, d: BrepData, faces: number[]): number[] {
  if (!faces.length) return [];
  using o = new Oracle(om, d.buffer, { relTol: JUDGE_REL_TOL, projectMissing: JUDGE_PROJECT });
  return faces.filter((f) => {
    const flags = o.face(f).flags;
    return flags.includes('orientation') && !flags.includes('loose');
  });
}

/** The faces the neighbours' rule takes: loose (face items no shell uses), one edge loop, on a sphere or torus. */
export function looseSingleLoops(d: BrepData): number[] {
  const out: number[] = [];
  for (const f of looseFaces(d)) {
    if (d.face.loopCount[f] !== 1) continue;
    const l = d.face.firstLoop[f]!, kind = d.surface.kind[d.face.surface[f]!];
    if (d.loop.kind[l] !== LOOP_KIND.edge || !d.loop.count[l]) continue;
    if (kind !== SURFACE_KIND.sphere && kind !== SURFACE_KIND.torus) continue;
    let plain = true;
    for (let c = d.loop.first[l]!; c < d.loop.first[l]! + d.loop.count[l]!; c++) {
      const o = d.coedge.orientation[c];
      if (o !== ORIENTATION.forward && o !== ORIENTATION.reversed) plain = false;
    }
    if (plain) out.push(f);
  }
  return out;
}

/**
 * The mean vote of the neighbours of face f (one of looseSingleLoops'): below 0 its Part 42 side is away from them,
 * above 0 it's across them; NaN where no neighbour's region can be told. `bound` every face's boundary samples,
 * sorted by x.
 */
/** A k-d tree over boundary samples (indices into the array sorted by x), for vote's nearest within reach. */
export interface Tree { idx: number[]; axis: number; split: number; left?: Tree; right?: Tree }
const LEAF = 16;
export function tree(bound: { p: V }[], idx: number[], depth = 0): Tree {
  const axis = depth % 3;
  if (idx.length <= LEAF) return { idx, axis, split: 0 };
  const s = [...idx].sort((a, b) => bound[a]!.p[axis]! - bound[b]!.p[axis]! || a - b), m = s.length >> 1;
  return { idx: [], axis, split: bound[s[m]!]!.p[axis]!, left: tree(bound, s.slice(0, m), depth + 1),
    right: tree(bound, s.slice(m), depth + 1) };
}

/**
 * The entry nearest q other than face f's within reach, the first in the array's order among equals; also within
 * reach in x as the window on x computes it. Undefined where none.
 */
export function nearestIn(t: Tree, bound: { x: number; f: number; p: V }[], q: V, f: number, reach: number):
  number | undefined {
  let best: number | undefined, bd = Infinity;
  const xlo = q[0] - reach, xhi = q[0] + reach;
  const visit = (n: Tree) => {
    if (!n.left) {
      for (const j of n.idx) {
        const b = bound[j]!;
        if (b.f === f || b.x < xlo || b.x > xhi) continue;
        const dd = Math.hypot(...sub(b.p, q));
        if (!(dd <= reach)) continue;
        if (dd < bd || dd === bd && j < best!) bd = dd, best = j;
      }
      return;
    }
    const off = q[n.axis]! - n.split, [near, far] = off < 0 ? [n.left, n.right!] : [n.right!, n.left];
    visit(near);
    // (The far side's points are at least |off| away along the axis; a margin for hypot's rounding.)
    if (Math.abs(off) <= Math.min(bd, reach) * (1 + 1e-9)) visit(far);
  };
  visit(t);
  return best;
}

function vote(g: Geometry, d: BrepData, f: number, bound: { x: number; f: number; c: number; p: V }[],
  region: (h: number) => number, kd?: Tree): number {
  const l = d.face.firstLoop[f]!, pts: V[] = [], tans: V[] = [];
  for (let c = d.loop.first[l]!; c < d.loop.first[l]! + d.loop.count[l]!; c++) {
    const x = samples(g, d, c, 32);
    if (!x) return NaN;
    pts.push(...x.p), tans.push(...x.t);
  }
  let size = 0;
  for (const p of pts) size = Math.max(size, Math.hypot(...sub(p, pts[0]!)));
  const tol = Math.max(NEAR * size, MIN_NEAR), reach = Math.max(tol, 0.05 * size);
  const at: number[] = [];
  for (let k = 0; k < SAMPLES; k++) at.push(Math.floor((k + 0.5) * pts.length / SAMPLES));
  const own = normals(g, d, f, at.map((i) => pts[i]!));
  const votes: number[] = [];
  at.forEach((i, k) => {
    const q = pts[i]!, n1 = own[k];
    if (!n1) return;
    // The nearest other face's boundary sample within reach: by the tree, else by a window on x.
    let best: (typeof bound)[number] | undefined, bd = Infinity;
    if (kd) {
      const j = nearestIn(kd, bound, q, f, reach);
      if (j !== undefined) best = bound[j]!, bd = Math.hypot(...sub(best.p, q));
    } else {
      let lo = 0, hi = bound.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (bound[mid]!.x < q[0] - reach) lo = mid + 1; else hi = mid;
      }
      for (let j = lo; j < bound.length && bound[j]!.x <= q[0] + reach; j++) {
        const b = bound[j]!;
        if (b.f === f) continue;
        const dd = Math.hypot(...sub(b.p, q));
        if (dd < bd) bd = dd, best = b;
      }
    }
    if (!best || bd > reach) return;
    const sg = region(best.f);
    if (!sg) return;
    // Refined on the neighbour's curve: its foot within tol, its tangent the way its loop runs.
    const u = useParams(g, d, best.c);
    if (!u) return;
    const [cv, a, b] = u, inv = g.invertCurve(cv, q, Math.min(a, b), Math.max(a, b), tol);
    if (inv.status !== 'ok' || inv.statuses[0] || !(inv.distance[0]! <= tol)) return;
    const ev = g.evalCurve(cv, [inv.params[0]!], 1).values, s = b > a ? 1 : -1;
    const foot: V = [ev[0]!, ev[1]!, ev[2]!], t2 = unit([s * ev[3]!, s * ev[4]!, s * ev[5]!]);
    const n2 = normals(g, d, best.f, [foot])[0];
    if (!n2) return;
    votes.push(sg * dot(unit(cross(n1, tans[i]!)), unit(cross(n2, t2))));
  });
  return votes.length ? votes.reduce((x, y) => x + y, 0) / votes.length : NaN;
}

/**
 * looseSide over the model, `against` the faces looseAgainstSense found (reversed with the neighbours' reversals):
 * undefined where no face is one either rule takes.
 */
export function looseSides(module: GeomModule, d: BrepData, against: number[] = []): SideResult | undefined {
  const faces = looseSingleLoops(d);
  if (!faces.length && !against.length) return;
  const { reversed, undecided, kept } = faces.length ? byNeighbours(module, d, faces)
    : { reversed: [], undecided: [], kept: [] };
  reversed.push(...against);
  const out = reversed.length ? turnFaces(d, new Set(reversed), false)
    : { model: d, perm: Int32Array.from({ length: rowCount(d, 'coedge') }, (_, i) => i) };
  return { model: out.model, perm: out.perm, reversed, againstSense: against, undecided, kept,
    considered: faces.length + against.length };
}

/** The neighbours' votes on `faces` (looseSingleLoops'): the faces to reverse, those undecided, those settled. */
function byNeighbours(module: GeomModule, d: BrepData, faces: number[]) {
  const g = new Geometry(module, new Uint8Array(d.buffer));
  const reversed: number[] = [], undecided: number[] = [], kept: number[] = [];
  try {
    const bound: { x: number; f: number; c: number; p: V }[] = [];
    for (let h = 0; h < rowCount(d, 'face'); h++) {
      for (let l = d.face.firstLoop[h]!; l < d.face.firstLoop[h]! + d.face.loopCount[h]!; l++) {
        if (d.loop.kind[l] !== LOOP_KIND.edge) continue;
        for (let c = d.loop.first[l]!; c < d.loop.first[l]! + d.loop.count[l]!; c++) {
          for (const p of samples(g, d, c, PER_COEDGE)?.p ?? []) bound.push({ x: p[0], f: h, c, p });
        }
      }
    }
    bound.sort((a, b) => a.x - b.x);
    // (The tree where every sample is a point: a NaN sorts the array as it may, and the window's scan is the rule.)
    const kd = bound.every((x) => x.p.every(Number.isFinite)) ? tree(bound, bound.map((_, i) => i)) : undefined;
    const regions = new Map<number, number>();
    const part = tolerances(d).part;
    const region = (h: number) => regions.get(h) ?? regions.set(h, regionSign(g, d, h, part)).get(h)!;
    for (const f of faces) {
      const v = vote(g, d, f, bound, region, kd);
      if (v >= TIE) reversed.push(f);
      else if (!(v <= -TIE)) undecided.push(f);
      else kept.push(f);
    }
  } finally {
    g.dispose();
  }
  return { reversed, undecided, kept };
}
