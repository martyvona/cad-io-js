// Healing a healed model as a fresh source (no analysis: a file written from it, read again) changes nothing: what
// the first heal leaves is what the second judges by its own rules, at the tolerances the first grew.
import assert from 'node:assert/strict';
import test from 'node:test';
import { type BrepData, writeBrep } from '@ncotb/cad-brep';
import { init } from '@ncotb/cad-geom';
import { healPart, type HealOptions } from '../src/index.ts';
import { settleEnds } from '../src/fix/settle.ts';
import { GROWTH } from '../src/fix/tolerance.ts';
import { cylinderSide, line2, planeArc, planeDisk, rationalArc } from './models.ts';
import { sameParameterGap } from './util.ts';

const module = await init();
const TWO_PI = 2 * Math.PI;
const bytes = (d: BrepData) => new Uint8Array(d.buffer);

/** h1 = healPart(d, o), h2 = healPart(h1's model as a source, o): h2 gives h1's model back. */
async function settles(d: BrepData, o: HealOptions, what: string) {
  const h1 = await healPart(d, o, module), h2 = await healPart(h1.model, o, module);
  assert.deepEqual(bytes(h2.model), bytes(h1.model), `${what}: the second heal changes nothing`);
  return h1;
}

// The bottom circle's p-curve 1e-5 up in v (1e-5 mm off the surface's circle) by a fraction of the turn: past the
// part's tolerance (1e-6) at any parameter, so off, but an affine map of the curve's parameter within its distance.
// `shift`: its u that much past the curve's angle too (2 x shift along the circle), so at the curve's parameter by the
// map it's farther off than its distance from the circle.
const offAffine = (shift = 0) => cylinderSide({ bottom: { pcurve: line2([shift, 1e-5], [1, 0], TWO_PI),
  range: [0, 1] } }).finish();

test('an off p-curve kept (replacement off) that is an affine map of its curve\'s parameter within the tolerance it '
  + 'grows its edge to: rewritten in the curve\'s parameter on the first heal, so the second has nothing to do',
  async () => {
  const o = { fixes: { pcurveReplace: false } };
  const h1 = await settles(offAffine(), o, 'replacement off');
  assert.ok(h1.diagnostics.some((x) => x.message.startsWith('pcurveReparam: 1 p-curves given')), 'rewritten');
  assert.ok(sameParameterGap(module, h1.model, 0, [0, TWO_PI]) < 1.01e-5, 'in the curve\'s parameter');
  assert.ok(h1.model.edge.tolerance[0]! >= GROWTH * 1e-5 * (1 - 1e-9), `grown: ${h1.model.edge.tolerance[0]}`);
  // Along the circle by 3e-6 as well: at the map 1.044e-5 off, past its distance (1e-5), within GROWTH x it.
  const along = await settles(offAffine(1.5e-6), o, 'shifted along');
  assert.ok(along.diagnostics.some((x) => x.message.startsWith('pcurveReparam: 1 p-curves given')), 'rewritten');
  // pcurveReparam off as well: kept as it is, and still nothing to do the second time.
  await settles(offAffine(), { fixes: { pcurveReplace: false, pcurveReparam: false } }, 'reparam off');
});

test('an off p-curve that is an affine map within the tolerance it grows its edge to but can\'t be rewritten (a '
  + 'circle\'s angle shifted): kept, its edge grown to cover it, and nothing to do the second time', async () => {
  // The disk's circle's p-curve turned by 0.3 rad and 1e-5 wider: off at the part's tolerance, the curve's angle
  // plus 0.3 at 1.1 x that.
  const pc = { kind: 'circle' as const, position: { origin: [0, 0], xDir: [Math.cos(0.3), Math.sin(0.3)] },
    radius: 1 + 1e-5 };
  const o = { fixes: { pcurveReplace: false } }, h1 = await settles(planeDisk(pc).finish(), o, 'a circle');
  assert.ok(h1.diagnostics.some((x) => x.message.startsWith('pcurveReparam: 1 p-curves parameterized')), 'said');
  assert.ok(h1.model.edge.tolerance[0]! >= 1e-5, `grown: ${h1.model.edge.tolerance[0]}`);
});

test('the defaults on the same model: replaced by the projection (nearer), and nothing to do the second time',
  async () => {
  const h1 = await settles(offAffine(), {}, 'defaults');
  assert.ok(h1.diagnostics.some((x) => x.message.startsWith('pcurveReplace: 1 p-curves replaced')), 'replaced');
});

test('settleEnds measures a p-curve not in its curve\'s parameter at its own ends, as the curves\' fixes do', () => {
  // The arc's p-curve the arc itself, its knots [0, 2] and its weights' Moebius map (the same image, a parameter no
  // affine map of the curve's [0, 1]): its ends on the vertices, its point at the edge's range's end (s = 1) mid-arc.
  const c = 0.5, w = [1, 0.5, 2].map((x, i) => x * c ** i);
  const d = planeArc({ ...rationalArc([[0, 0], [1, 1], [2, 0]], w, [0, 2]) }).finish();
  assert.ok(sameParameterGap(module, d, 0, [0, 1]) > 0.5, 'the fixture\'s range end is far along the p-curve');
  assert.equal(settleEnds(module, d, new Set(['pcurveEnds', 'vertexTolerance'])), undefined, 'nothing grown');
  // Its vertices' tolerances 10 (past the range's gap), its edges' the part's: measured again by the smaller.
  const wide = writeBrep((c) => c.table === 'vertex' && c.column === 'tolerance' ? d.vertex.tolerance.map(() => 10)
    : (d as unknown as Record<string, Record<string, ArrayLike<number>>>)[c.table]![c.column]!);
  assert.equal(settleEnds(module, wide, new Set(['pcurveEnds'])), undefined, 'nothing grown at the edges');
  // A p-curve in its curve's parameter whose end is off its vertex is still grown for.
  const off = planeArc(undefined, undefined, 0, 0.01).finish();
  const s = settleEnds(module, off, new Set(['pcurveEnds']));
  assert.ok(s && Math.abs(s.model.vertex.tolerance[1]! - GROWTH * 0.01) < 1e-9, 'the end vertex grown');
  assert.ok(Number.isNaN(s.model.vertex.tolerance[0]!), 'the start vertex on it');
});
