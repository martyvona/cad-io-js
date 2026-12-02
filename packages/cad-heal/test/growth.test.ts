import assert from 'node:assert/strict';
import test from 'node:test';
import { init } from '@ncotb/cad-geom';
import { healPart } from '../src/index.ts';
import { ERROR_RATIO, Growth, isError, SIZE_SHARE, SMALL_FLOOR } from '../src/fix/growth.ts';
import { GROWTH } from '../src/fix/tolerance.ts';
import type { Diagnostic } from '@ncotb/cad-scene';
import { cylinderSide, planeArc, rationalArc } from './models.ts';

const module = await init();
// cylinderSide's part: radius 2 and height 3 (its vertices' box diagonal 5 mm, so SIZE_SHARE of it 0.05 mm), its
// bottom circle's radius `r`, so its vertex and the seam's ends `r - 2` apart.
const SIZE = 5;
const part = (r: number, uncertainty = 1e-6) => cylinderSide({}, uncertainty, 0, undefined, r).finish();
const grown = async (d: ReturnType<typeof part>) => {
  const r = await healPart(d, {}, module);
  const t = r.diagnostics.filter((x) => x.message.startsWith('tolerances grown:'));
  assert.equal(t.length, 1, 'one diagnostic for the part');
  return t[0]!;
};

test('the rule: an error only past ERROR_RATIO x the start and past SIZE_SHARE x the size, both strictly', () => {
  assert.equal(ERROR_RATIO, 5);
  assert.equal(SIZE_SHARE, 0.01);
  assert.equal(isError(1e-3, 5e-3, 0.1), false, 'at 5 x');
  assert.equal(isError(1e-3, 5.0001e-3, 0.1), true);
  assert.equal(isError(1e-5, 1, 100), false, 'at 0.01 x the size');
  assert.equal(isError(1e-5, 1.0001, 100), true);
  assert.equal(isError(1, 4.9, 1), false, 'past the size, within the ratio');
  assert.equal(isError(1e-6, 1e-3, 1), false, 'past the ratio, within the size');
});

test('a gap past 5 x but within 0.01 x the part\'s size: a warning', async () => {
  const x = await grown(part(2.01));
  assert.equal(x.severity, 'warning');
  assert.match(x.message,
    /; the largest 1\.10e\+4 x its starting tolerance \((vertex #0|edge #\d+): 1\.00e-6 mm to 0\.0110 mm\)/);
  assert.ok(!x.message.includes('error'));
});

test('a gap past 5 x and past 0.01 x the part\'s size: an error, counted and the part\'s size said', async () => {
  const x = await grown(part(2.05));
  assert.equal(x.severity, 'error');
  assert.match(x.message, new RegExp(`^tolerances grown: 2 edges and 1 vertex \\(.*\\), each to ${GROWTH} times `
    + `what's measured; 3 errors \\(past 5 x its starting tolerance and 0\\.01 x the part's size of `
    + `${SIZE}\\.00 mm\\), the worst 5\\.50e\\+4 x its starting tolerance \\((vertex #0|edge #\\d+): 1\\.00e-6 mm to `
    + `0\\.0550 mm\\); the largest growth 0\\.0550 mm`));
});

test('a gap past 0.01 x the size within 5 x the part\'s stated tolerance: a warning', async () => {
  const x = await grown(part(2.05, 0.04));
  assert.equal(x.severity, 'warning');
  assert.match(x.message, /the largest 1\.3[78] x its starting tolerance \(.*: 0\.0400 mm to 0\.0550 mm\)/);
});

test('a part stating no tolerance starts from 1e-5 mm', async () => {
  const x = await grown(part(2.01, NaN));
  assert.equal(x.severity, 'warning');
  assert.match(x.message,
    /the largest 1\.10e\+3 x its starting tolerance \((vertex #0|edge #\d+): 1\.00e-5 mm to 0\.0110 mm\)/);
});

test('nothing grown: no diagnostic', async () => {
  const r = await healPart(part(2), {}, module);
  assert.deepEqual(r.diagnostics, []);
});

test('the worst named is the error with the largest ratio, not a warning\'s larger one; the largest growth apart',
  () => {
  const g = new Growth(900, 1e-5);
  g.add('edge', 1, 1e-9, 1.0001e-3, ['edgeTolerance']);
  g.add('edge', 2, 20, 200, ['edgeTolerance']);
  g.add('vertex', 3, 1, 30, ['vertexTolerance', 'pcurveEnds']);
  g.add('edge', 4, 100, 300, ['pcurveEnds']);
  g.add('edge', 5, 290, 310, ['edgeTolerance']);
  const [x, ...more] = g.diagnostics();
  assert.equal(more.length, 0);
  assert.equal(x!.severity, 'error');
  assert.equal(x!.message, `tolerances grown: 4 edges and 1 vertex (edgeTolerance 3 edges, vertexTolerance 1 vertex, `
    + `pcurveEnds 1 edge and 1 vertex), each to ${GROWTH} times what's measured; 2 errors (past 5 x its starting `
    + `tolerance and 0.01 x the part's size of 900 mm), the worst 30.0 x its starting tolerance (vertex #3: 1.00 mm `
    + `to 30.0 mm); the largest growth 200 mm (edge #4)`);
  assert.deepEqual(new Growth(1, 1e-5).diagnostics(), []);
});

test('warnings alone: the worst is the largest ratio', () => {
  const g = new Growth(1e6, 1e-5);
  g.add('edge', 7, 1, 3, ['edgeTolerance']);
  g.add('edge', 8, 1e-3, 1, ['edgeTolerance']);
  const [x] = g.diagnostics() as [Diagnostic];
  assert.equal(x.severity, 'warning');
  assert.match(x.message, /; the largest 1\.00e\+3 x its starting tolerance \(edge #8: 0\.00100 mm to 1\.00 mm\); /);
  assert.match(x.message, /; the largest growth 2\.00 mm \(edge #7\)$/);
});

test('the ratio is to the row\'s own starting tolerance where the source gives one larger than the part\'s',
  async () => {
  // Both vertices and both edges given 0.01 (the part 1e-6); the end vertex 0.02 off both edges' ends.
  const r = await healPart(planeArc(undefined, undefined, 0, 0.02, 0.01).finish(), {}, module);
  const x = r.diagnostics.find((y) => y.message.startsWith('tolerances grown:'))!;
  assert.equal(x.severity, 'warning');
  assert.match(x.message,
    /; the largest 2\.20 x its starting tolerance \((vertex|edge) #\d+: 0\.0100 mm to 0\.0220 mm\)/);
});

test('an edge grown by one fix takes only that fix\'s need, not a larger one of a fix turned off', async () => {
  // The arc off its plane by about 0.05 (edgeTolerance's, off) and its end 0.005 off its vertex (vertexTolerance's).
  const r = await healPart(planeArc(undefined, undefined, 0.1, 0.005).finish(), { fixes: { edgeTolerance: false } },
    module);
  const t = r.model.edge.tolerance[0]!;
  assert.ok(Math.abs(t - GROWTH * 0.005) < 1e-9, `${t}`);
});

test('a vertex grown by one fix takes only that fix\'s need, not a larger one of a fix turned off', async () => {
  // The arc's p-curve ending at (2.03, 0) (pcurveEnds' need about 0.03, off), its vertex 0.005 off the arc's end.
  const pc = rationalArc([[0, 0], [1, 1], [2.03, 0]], [1, 0.5, 2]);
  const r = await healPart(planeArc(pc, undefined, 0, 0.005).finish(),
    { fixes: { pcurveEnds: false, pcurveReplace: false } }, module);
  const t = r.model.vertex.tolerance[1]!;
  assert.ok(Math.abs(t - GROWTH * 0.005) < 1e-9, `${t}`);
});

/** The analysis's toleranceError flags: [edges flagged, vertices flagged] and each flagged row's tolerance grown. */
async function flags(d: ReturnType<typeof part>) {
  const r = await healPart(d, {}, module), a = r.analysis!;
  const rows = (t: 'edge' | 'vertex') => [...a[t].toleranceError].flatMap((x, i) => x ? [i] : []);
  for (const t of ['edge', 'vertex'] as const) {
    for (const i of rows(t)) assert.ok(r.model[t].tolerance[i]! > 5 * 1e-6, `${t} ${i} flagged and grown`);
    assert.equal(a[t].toleranceError.length, r.model[t].tolerance.length, `${t}: a flag per row`);
  }
  return { edges: rows('edge'), vertices: rows('vertex'), error: r.diagnostics.some((x) => x.severity === 'error') };
}

test('toleranceError: every edge and vertex the error counts flagged in the analysis, the rest not', async () => {
  const x = await flags(part(2.05));
  assert.equal(x.error, true);
  assert.equal(x.edges.length, 2, 'the diagnostic\'s 2 edges');
  assert.deepEqual(x.vertices, [0], 'and its vertex');
});

test('toleranceError: growth within the rule flagged nowhere (a warning by the size, by the ratio, by the row\'s own '
  + 'start; nothing grown)', async () => {
  for (const [what, d] of [['within the size', part(2.01)], ['within the ratio', part(2.05, 0.04)],
    ['the row\'s own start', planeArc(undefined, undefined, 0, 0.02, 0.01).finish()], ['nothing grown', part(2)]] as
    const) {
    const x = await flags(d);
    assert.equal(x.error, false, what);
    assert.deepEqual([x.edges, x.vertices], [[], []], what);
  }
});

test('growths to at most max(SMALL_FLOOR, the part\'s tolerance): an info of their own, counted apart from the rest',
  () => {
  assert.equal(SMALL_FLOOR, 1e-3);
  const g = new Growth(100, 1e-5);
  g.add('edge', 1, 1e-6, 1e-3, ['edgeTolerance']);
  g.add('vertex', 2, 1e-6, 4e-4, ['vertexTolerance']);
  g.add('edge', 3, 1e-6, 1.0001e-3, ['pcurveEnds']);
  const ds = g.diagnostics();
  assert.deepEqual(ds.map((d) => d.severity), ['info', 'warning']);
  assert.equal(ds[0]!.message, `tolerances grown within 0.00100 mm: 1 edge and 1 vertex (edgeTolerance 1 edge, `
    + `vertexTolerance 1 vertex), each to ${GROWTH} times what's measured; the largest 0.00100 mm (edge #1, from `
    + `1.00e-6 mm)`);
  assert.match(ds[1]!.message, /^tolerances grown: 1 edge \(pcurveEnds 1 edge\), .*\(edge #3: 1\.00e-6 mm to /);
  // Small only: the info alone.
  const h = new Growth(100, 1e-5);
  h.add('vertex', 4, 1e-5, 2e-4, ['vertexTolerance']);
  assert.deepEqual(h.diagnostics().map((d) => d.severity), ['info']);
});

test('the info\'s limit is the part\'s tolerance where larger than SMALL_FLOOR; an error is never an info', () => {
  const g = new Growth(100, 0.04);
  g.add('edge', 1, 0.04, 0.04, ['edgeTolerance']);
  g.add('edge', 2, 0.04, 0.0401, ['edgeTolerance']);
  assert.deepEqual(g.diagnostics().map((d) => [d.severity, d.message.slice(0, 32)]),
    [['info', 'tolerances grown within 0.0400 m'], ['warning', 'tolerances grown: 1 edge (edgeTo']]);
  // A part 0.05 mm across: 8e-4 is past 5 x 1e-5 and past 0.01 x its size, so an error, though within 1e-3.
  const t = new Growth(0.05, 1e-5);
  t.add('edge', 3, 1e-5, 8e-4, ['edgeTolerance']);
  assert.deepEqual(t.diagnostics().map((d) => d.severity), ['error']);
});

test('a healed part with only small growths says them as an info alone', async () => {
  // cylinderSide's bottom circle 2e-4 off its vertex: grown to about 2.2e-4, within 1e-3.
  const r = await healPart(part(2.0002), {}, module);
  const t = r.diagnostics.filter((x) => x.message.startsWith('tolerances grown'));
  assert.deepEqual(t.map((x) => x.severity), ['info'], JSON.stringify(r.diagnostics));
  assert.match(t[0]!.message, /^tolerances grown within 0\.00100 mm: /);
});
