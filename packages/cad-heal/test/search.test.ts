// The fixes' searches that replaced a scan of every pair (vertexOnEdge's, segmentJoin's, looseSide's, pcurveTight's
// chain, orientShells' faces step), each against that scan on random inputs with many ties: the same answer, the same
// one of equals.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { BrepData } from '@ncotb/cad-brep';
import { firstCoincident, xIndex } from '../src/fix/touch.ts';
import { startIndex } from '../src/fix/join.ts';
import { nearestIn, tree } from '../src/fix/side.ts';
import { chained } from '../src/fix/tight.ts';
import { faceSenses } from '../src/fix/shells.ts';

/** A small deterministic generator (mulberry32). */
function rng(seed: number) {
  return () => {
    seed = seed + 0x6d2b79f5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
const hyp = (a: ArrayLike<number>, i: number, b: ArrayLike<number>, j: number) =>
  Math.hypot(a[i]! - b[j]!, a[i + 1]! - b[j + 1]!, a[i + 2]! - b[j + 2]!);

test('firstCoincident: the pair a scan of every pair of loops and vertices finds first, ties and NaN points too', () => {
  const r = rng(1);
  let found = 0;
  for (let trial = 0; trial < 3000; trial++) {
    const nv = 2 + Math.floor(r() * 14), nl = 2 + Math.floor(r() * 4);
    // Points on a coarse grid (many coincide), some a hair apart, some NaN; tolerances 0 (only coincident points
    // within the gate: the sweep's reach 0), a half or 1.
    const points = new Float64Array(3 * nv), tol: number[] = [];
    const zero = r() < 0.3;
    for (let v = 0; v < nv; v++) {
      for (let a = 0; a < 3; a++) points[3 * v + a] = Math.floor(r() * 3) + (r() < 0.2 ? 0.5 : 0);
      if (r() < 0.05) points[3 * v + Math.floor(r() * 3)] = NaN;
      tol.push(zero ? 0 : [0, 0.5, 1][Math.floor(r() * 3)]!);
    }
    const loops = Array.from({ length: nl }, () => {
      const vs = new Set<number>();
      for (let k = 1 + Math.floor(r() * 5); k > 0; k--) vs.add(Math.floor(r() * nv));
      return { vs };
    });
    const joinedSet = new Set<string>();
    for (let k = Math.floor(r() * 4); k > 0; k--) joinedSet.add(`${Math.floor(r() * nv)}:${Math.floor(r() * nv)}`);
    const joined = (u: number, w: number) => joinedSet.has(`${u}:${w}`) || joinedSet.has(`${w}:${u}`);
    const gate = (u: number, w: number) => Math.max(tol[u]!, tol[w]!);
    // The scan it replaced.
    let want: { u: number; w: number; gap: number } | undefined;
    scan: for (let i = 0; i < nl; i++) for (let j = i + 1; j < nl; j++) {
      for (const u of loops[i]!.vs) for (const w of loops[j]!.vs) {
        if (u === w || loops[i]!.vs.has(w) || loops[j]!.vs.has(u)) continue;
        const gap = hyp(points, 3 * u, points, 3 * w);
        if (gap > gate(u, w)) continue;
        if (!joined(u, w)) { want = { u, w, gap }; break scan; }
      }
    }
    const reach = Math.max(...loops.flatMap((l) => [...l.vs].map((u) => tol[u]!)));
    const got = firstCoincident(loops, points, gate, reach, joined);
    assert.deepEqual(got, want, `trial ${trial}`);
    if (want) found++;
  }
  assert.ok(found > 1000, `${found} found`);
});

test('xIndex: the rows whose x is within a range, in the given order, NaN in none', () => {
  const r = rng(2);
  for (let trial = 0; trial < 2000; trial++) {
    const nv = 1 + Math.floor(r() * 20), points = new Float64Array(3 * nv);
    for (let v = 0; v < nv; v++) points[3 * v] = r() < 0.05 ? NaN : Math.floor(r() * 6) / 2;
    const all = [...new Set(Array.from({ length: nv }, () => Math.floor(r() * nv)))];
    const within = xIndex(all, points);
    for (let q = 0; q < 5; q++) {
      const lo = Math.floor(r() * 7) / 2 - 0.5, hi = lo + Math.floor(r() * 4) / 2;
      assert.deepEqual(within(lo, hi), all.filter((u) => points[3 * u]! >= lo && points[3 * u]! <= hi),
        `trial ${trial} [${lo}, ${hi}]`);
    }
  }
});

test('startIndex: the nearest start of a use not taken, the first in rank order among equals', () => {
  const r = rng(3);
  for (let trial = 0; trial < 2000; trial++) {
    const n = 1 + Math.floor(r() * 12);
    const starts = Array.from({ length: 2 * n }, (_, rank) => ({ i: rank >> 1, rank,
      p: [Math.floor(r() * 4), Math.floor(r() * 4), Math.floor(r() * 2)] as [number, number, number] }));
    const nearest = startIndex(starts);
    for (let q = 0; q < 5; q++) {
      const end: [number, number, number] = [Math.floor(r() * 5) - 0.5 * (r() < 0.5 ? 1 : 0), Math.floor(r() * 4),
        Math.floor(r() * 2)];
      const taken = Array.from({ length: n }, () => r() < 0.4);
      let want: (typeof starts)[number] | undefined, wd = Infinity;
      for (const s of starts) {
        if (taken[s.i]) continue;
        const dd = Math.hypot(end[0] - s.p[0], end[1] - s.p[1], end[2] - s.p[2]);
        if (!want || dd < wd) want = s, wd = dd;
      }
      assert.equal(nearest(end, taken), want, `trial ${trial}`);
    }
  }
});

test('nearestIn: the nearest sample of another face within reach, the first in the array among equals', () => {
  const r = rng(4);
  for (let trial = 0; trial < 1000; trial++) {
    const n = 1 + Math.floor(r() * 80);
    const bound = Array.from({ length: n }, () => {
      const p: [number, number, number] = [Math.floor(r() * 5), Math.floor(r() * 5), Math.floor(r() * 3)];
      return { x: p[0], f: Math.floor(r() * 4), p };
    }).sort((a, b) => a.x - b.x);
    const t = tree(bound, bound.map((_, i) => i));
    for (let q = 0; q < 8; q++) {
      const p: [number, number, number] = [Math.floor(r() * 9) / 2, Math.floor(r() * 9) / 2, Math.floor(r() * 5) / 2];
      const f = Math.floor(r() * 4), reach = [0.5, 1, 1.5, 3][Math.floor(r() * 4)]!;
      // The window on x it replaced.
      let want: number | undefined, bd = Infinity;
      bound.forEach((b, j) => {
        if (b.f === f || b.x < p[0] - reach || b.x > p[0] + reach) return;
        const dd = Math.hypot(b.p[0] - p[0], b.p[1] - p[1], b.p[2] - p[2]);
        if (dd < bd) bd = dd, want = j;
      });
      if (bd > reach) want = undefined;
      assert.equal(nearestIn(t, bound, p, f, reach), want, `trial ${trial}`);
    }
  }
});

/** A model of loops alone, as chained reads it: each coedge's edge (start, end) and orientation. */
function loopModel(cs: { s: number; e: number; rev: boolean }[]): BrepData {
  return { loop: { first: Int32Array.of(0), count: Int32Array.of(cs.length) },
    coedge: { edge: Int32Array.from(cs, (_, i) => i), orientation: Uint8Array.from(cs, (c) => c.rev ? 1 : 0) },
    edge: { start: Int32Array.from(cs, (c) => c.rev ? c.e : c.s), end: Int32Array.from(cs, (c) => c.rev ? c.s : c.e) },
  } as unknown as BrepData;
}

test('chained: a loop through one vertex twice taken as a scan takes it, the lowest row left at each vertex', () => {
  const r = rng(5);
  let pinched = 0;
  for (let trial = 0; trial < 2000; trial++) {
    // A closed walk over a few vertices (vertices repeat: the loop pinches), listed in a shuffled order.
    const n = 2 + Math.floor(r() * 8), nv = 1 + Math.floor(r() * 4);
    const walk = Array.from({ length: n }, () => Math.floor(r() * nv));
    const cs = walk.map((v, i) => ({ s: v, e: walk[(i + 1) % n]!, rev: r() < 0.5 }));
    for (let i = cs.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      [cs[i], cs[j]] = [cs[j]!, cs[i]!];
    }
    const d = loopModel(cs);
    // The scan it replaced.
    const left = new Set(cs.map((_, i) => i)), want = [0];
    left.delete(0);
    let ok = true;
    while (left.size) {
      const at = cs[want.at(-1)!]!.e, next = [...left].find((c) => cs[c]!.s === at);
      if (next === undefined) { ok = false; break; }
      want.push(next), left.delete(next);
    }
    const expected = ok && cs[want.at(-1)!]!.e === cs[0]!.s ? want : undefined;
    assert.deepEqual(chained(d, 0), expected, `trial ${trial}`);
    if (new Set(walk).size < n && expected) pinched++;
  }
  assert.ok(pinched > 100, `${pinched} pinched`);
});

test('faceSenses: every edge of a face\'s loops counted, not only the first: one disputed anywhere disputes it',
  async () => {
  const { cube } = await import('../../cad-brep/test/models.ts');
  const d = cube().finish(), f = 0;
  const own = (k: number) => d.loop.first[d.face.firstLoop[f]!]! + k;
  const n = d.loop.count[d.face.firstLoop[f]!]!;
  assert.deepEqual(faceSenses(d, (x) => x === f).inClosed, [f]);
  for (let k = 0; k < n; k++) {
    // The other use of face f's k-th coedge's edge made the same way as f's.
    const e = d.coedge.edge[own(k)]!, m = structuredClone(d);
    for (let c = 0; c < d.coedge.edge.length; c++) {
      if (c !== own(k) && d.coedge.edge[c] === e) m.coedge.orientation[c] = d.coedge.orientation[own(k)]!;
    }
    const s = faceSenses(m, (x) => x === f);
    assert.deepEqual([s.disputed, s.inClosed], [[f], []], `coedge ${k}`);
  }
});
