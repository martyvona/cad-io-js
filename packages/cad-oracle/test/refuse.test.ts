// OracleOptions.refuseRelative: a free-form face whose boundary's error alone is past the fraction of its area's upper
// estimate (freeUpper, kRefuseMargin 1.25 over the surface's area in the loops' box) isn't integrated; any other face
// measured as without it. areaOracle's refusal leaves the faces trusted and their areas as they were.
import assert from 'node:assert/strict';
import test from 'node:test';
import { areaOracle, init, Oracle, trusted } from '../src/index.ts';
import { bsplineCylinder, line2, looseTorusPatch } from '../../cad-heal/test/models.ts';

const module = await init();
// A B-spline cylinder of radius 2 and height 5 (area 20 pi): its circles bare (projected by the face API), their
// projections' errors its boundary term. The loops' box is the whole period in u and the height in v, so the upper
// estimate is 1.25 x 20 pi.
const FACE = 0, AREA = 20 * Math.PI, MARGIN = 1.25;
const model = () => bsplineCylinder(line2([1, 0], [0, 1])).finish();
const measure = (refuseRelative?: number) => {
  using o = new Oracle(module, model().buffer, refuseRelative === undefined ? {} : { refuseRelative });
  return o.face(FACE);
};

test('refuseRelative: refused past the boundary over the upper estimate, measured as without it below', () => {
  const full = measure(), b = full.boundary, edge = b / (MARGIN * AREA);
  assert.ok(b > 0 && Number.isFinite(full.area.value), `${b}`);
  // Past the limit (10% inside it): not integrated, its boundary kept, never trusted.
  const r = measure(0.9 * edge);
  assert.ok(Number.isNaN(r.area.value) && r.area.error === Infinity && r.area.status === 'ok', JSON.stringify(r));
  assert.equal(r.why, 'the boundary\'s error past the limit');
  assert.equal(r.method, 'freeForm');
  assert.equal(r.boundary, b);
  assert.deepEqual(r.perimeter, full.perimeter);
  assert.ok(!trusted(r, 0.9 * edge) && !trusted(full, 0.9 * edge));
  // Within the margin (past the area alone, not the estimate) and below it: the full measure, untrusted then trusted.
  for (const [rel, ok] of [[1.1 * edge, false], [2 * b / AREA, true]] as const) {
    const m = measure(rel);
    assert.deepEqual(m, full, `${rel}`);
    assert.equal(trusted(m, rel), ok, `${rel}`);
  }
});

test('refuseRelative: a face with an integrand (faceAndFlux) never refused', () => {
  const edge = measure().boundary / (MARGIN * AREA);
  using a = new Oracle(module, model().buffer, { refuseRelative: 0.9 * edge });
  using b = new Oracle(module, model().buffer);
  const x = a.faceAndFlux(FACE), y = b.faceAndFlux(FACE);
  assert.ok(x.flux && Number.isFinite(x.measure.area.value), JSON.stringify(x));
  assert.deepEqual(x, y);
});

// The torus R = 3, r = 1 as a rational biquadratic B-spline (closed both ways, so periodic both ways), with
// looseTorusPatch's rectangle (u, v in [0, 1] radians, its coedges bare): turned (ccw false), the face is the torus
// less it, 4 pi^2 R r - 3.8415. Its loops' box is the rectangle's, a small part of the face: the upper estimate must
// take the whole period both ways.
test('refuseRelative: a periodic surface\'s face beyond its loops\' box (a torus less a rectangle) not refused', () => {
  const d = looseTorusPatch(false, false, true).finish(), area = 4 * Math.PI ** 2 * 3 - 3.8415;
  using o = new Oracle(module, d.buffer);
  const full = o.face(0);
  assert.ok(Math.abs(full.area.value - area) < 1e-3, `${full.area.value}`);
  // At twice its boundary over its area, measured in full (the rectangle's box alone, about 3.8 mm^2, would refuse it).
  using r = new Oracle(module, d.buffer, { refuseRelative: 2 * full.boundary / area });
  assert.deepEqual(r.face(0), full);
});

test('areaOracle: the refusal leaves the faces trusted and their areas as they are, at any relative', () => {
  const d = model(), b = measure().boundary;
  for (const relative of [0.5 * b / AREA, 0.9 * b / (MARGIN * AREA), 1.1 * b / AREA, 2 * b / AREA]) {
    const on = areaOracle(module, { relative, project: true }), off = areaOracle(module, { relative, project: true,
      refuse: false });
    assert.deepEqual(on.areas(d), off.areas(d), `${relative}`);
  }
});
