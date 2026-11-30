import assert from 'node:assert/strict';
import test from 'node:test';
import { nearestOnPolyline } from '../src/nearest.ts';

type V3 = [number, number, number];

// The scan nearestOnPolyline stands for, written out: each segment in order, the first of equal distances kept.
function scan(P: readonly V3[], q: V3) {
  let best: { i: number; s: number; d: number; at: V3; l: number } | undefined;
  for (let i = 0; i + 1 < P.length; i++) {
    const a = P[i]!, b = P[i + 1]!, ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const;
    const l2 = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2];
    const s = l2 > 0 ? Math.max(0, Math.min(1, ((q[0] - a[0]) * ab[0] + (q[1] - a[1]) * ab[1] + (q[2] - a[2]) * ab[2])
      / l2)) : 0;
    const at: V3 = [a[0] + s * ab[0], a[1] + s * ab[1], a[2] + s * ab[2]];
    const d = Math.hypot(q[0] - at[0], q[1] - at[1], q[2] - at[2]);
    if (d < (best?.d ?? Infinity)) best = { i, s, d, at, l: Math.sqrt(l2) };
  }
  return best;
}

// A deterministic generator, so a failure names its case.
function rng(seed: number) {
  let x = seed >>> 0;
  return () => { x = (Math.imul(x ^ (x >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0; return x / 2 ** 32; };
}

const same = (P: readonly V3[], q: V3, what: string) => assert.deepEqual(nearestOnPolyline(P, q), scan(P, q), what);

test('nearestOnPolyline: as the scan on long polylines, near them and far (each tree level, leaves part full)', () => {
  const r = rng(1);
  for (const [n, scale] of [[33, 1], [40, 1e-3], [257, 100], [1000, 1e4], [4097, 1]] as const) {
    // A wandering curve, as an edge's polyline.
    const P: V3[] = [[0, 0, 0]];
    for (let i = 0; i < n; i++) {
      const p = P[P.length - 1]!;
      P.push([p[0] + scale * (r() - 0.3), p[1] + scale * (r() - 0.5), p[2] + scale * (r() - 0.5) * 0.1]);
    }
    for (let k = 0; k < 300; k++) {
      // Near a point of it (a face's boundary along the edge) or anywhere around it.
      const p = P[Math.floor(r() * P.length)]!, w = k % 3 ? 0.01 * scale : 30 * scale;
      same(P, [p[0] + w * (r() - 0.5), p[1] + w * (r() - 0.5), p[2] + w * (r() - 0.5)], `n ${n} k ${k}`);
    }
  }
});

test('nearestOnPolyline: between equal distances the first segment, wherever the tree finds it', () => {
  // A polyline doubling back over itself (each point twice, the second pass later along it) and a closed loop.
  const out: V3[] = Array.from({ length: 50 }, (_, i) => [i, 0, 0]);
  const back = [...out, ...out.slice(0, -1).reverse(), ...out.slice(1)];
  const loop: V3[] = Array.from({ length: 101 }, (_, i) => [Math.cos(i * Math.PI / 50), Math.sin(i * Math.PI / 50), 0]);
  loop[100] = loop[0]!;
  for (let x = 0; x < 49; x += 0.5) {
    same(back, [x, 1, 0], `back x ${x}`);
    // (On it: distance 0 on three passes.)
    same(back, [x, 0, 0], `back on x ${x}`);
  }
  // Its centre: every segment the same distance as near as the arithmetic gives.
  same(loop, [0, 0, 0], 'the loop\'s centre');
  same(loop, [0, 0, 5], 'above the loop\'s centre');
  same(loop, [1, 0, 0], 'the loop\'s first point, its last too');
  // A near point not first along the polyline: the tree visits the nearer subtree first.
  const r = rng(7);
  for (let k = 0; k < 200; k++) same(back, [49 * r(), 0.001 * r(), 0], `back near ${k}`);
});

test('nearestOnPolyline: segments of no length, a polyline of one repeated point, coordinates not finite', () => {
  const P: V3[] = [];
  for (let i = 0; i < 40; i++) P.push([Math.floor(i / 3), 0, 0]);
  for (let x = -1; x < 15; x += 0.25) same(P, [x, 0.5, 0], `stuttering x ${x}`);
  const one: V3[] = Array.from({ length: 40 }, () => [1, 2, 3] as V3);
  same(one, [0, 0, 0], 'one point');
  // A NaN or infinite point: those segments never nearest (the scan's comparisons fail), the others as the scan's.
  const bad: V3[] = Array.from({ length: 64 }, (_, i) => [i, 0, 0]);
  bad[10] = [NaN, 0, 0]; bad[40] = [Infinity, 0, 0];
  for (const x of [5, 10, 10.5, 30, 40, 40.2, 63]) same(bad, [x, 0.1, 0], `bad x ${x}`);
  same(bad, [NaN, 0, 0], 'q NaN');
  assert.equal(nearestOnPolyline(bad, [NaN, 0, 0]), undefined);
  same(bad, [Infinity, 0, 0], 'q infinite');
  same(Array.from({ length: 40 }, () => [NaN, NaN, NaN] as V3), [0, 0, 0], 'all NaN');
});

test('nearestOnPolyline: large coordinates, a query far off them, a polyline far from the origin', () => {
  const r = rng(3);
  const P: V3[] = Array.from({ length: 300 }, (_, i) => [1e6 + i * 1e-3 + 1e-4 * r(), 2e6, -3e6 + 1e-4 * r()]);
  for (let k = 0; k < 200; k++) {
    const p = P[Math.floor(r() * P.length)]!;
    same(P, [p[0] + 1e-4 * (r() - 0.5), p[1] + 1e-4 * (r() - 0.5), p[2]], `far from the origin ${k}`);
  }
  same(P, [-1e9, 0, 0], 'a query far off');
  same(P, [1e6 + 0.15, 2e6 + 1e7, -3e6], 'a query far off, beside it');
});
