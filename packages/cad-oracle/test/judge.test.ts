// areaOracle (the judging area oracle tess-workers' workers set) and shellVolumes (shells' exact orientation).
import assert from 'node:assert/strict';
import test from 'node:test';
import { BrepBuilder } from '@ncotb/cad-brep';
import { box, cube, withVoid } from '../../cad-brep/test/models.ts';
import { bsplineCylinder, line2 } from '../../cad-heal/test/models.ts';
import { Geometry, init as initGeom } from '../../cad-geom/src/index.ts';
import { areaOracle, init, JUDGE_PROJECT, JUDGE_PROJECT_BARE, JUDGE_REL_TOL, JUDGE_RELATIVE, Oracle, shellVolumes }
  from '../src/index.ts';

const module = await init(), geom = await initGeom();

test('judging\'s level (JUDGE_RELATIVE, 1e-2) apart from the oracle\'s verdicts\' and healing\'s (1e-3)', async () => {
  // A cylinder's side (area 20 pi) whose bottom circle is d = 0.014 off it: its boundary's bound about d (4 pi + 10),
  // 5e-3 of the area: judged (within 1e-2), but not trusted at 1e-3, so the shell's volume isn't known by it.
  const { cylinderSide } = await import('../../cad-heal/test/models.ts');
  assert.equal(JUDGE_RELATIVE, 1e-2);
  const d = cylinderSide({ bottom: {} }, 1e-6, 0, undefined, 2.014).finish();
  const f = areaOracle(module).areas(d).get(9);
  assert.ok(f && f.error > 1e-3 * f.area && f.error <= 1e-2 * f.area, JSON.stringify(f));
  assert.equal(areaOracle(module, { relative: 1e-3 }).areas(d).size, 0);
  d.body.kind[0] = 1;
  d.shell.kind[0] = 1;
  const [shell] = shellVolumes(module, d);
  assert.deepEqual([shell!.known, shell!.why], [false, 'face row 0\'s area isn\'t trusted']);
});

test('areaOracle: the faces trusted at JUDGE_RELATIVE by id, with their errors; faces sharing an id left out', () => {
  // The B-spline cylinder's circles have no p-curves: projected for this face alone (projectBare), as with every
  // coedge projected (project), else not judged.
  const d = bsplineCylinder(line2([1, 0], [0, 1])).finish();
  assert.equal(JUDGE_PROJECT, false);
  assert.equal(JUDGE_PROJECT_BARE, true);
  assert.equal(areaOracle(module, { projectBare: false }).areas(d).size, 0);
  assert.deepEqual(areaOracle(module).areas(d), areaOracle(module, { project: true }).areas(d));
  const a = areaOracle(module, { project: true }).areas(d);
  assert.deepEqual([...a.keys()], [9]);
  const f = a.get(9)!;
  assert.ok(Math.abs(f.area - 20 * Math.PI) <= 1e-6 * 20 * Math.PI && f.error > 0
    && f.error <= JUDGE_RELATIVE * f.area, JSON.stringify(f));
  assert.ok(Math.abs(f.perimeter - (8 * Math.PI + 10)) <= 1e-6 * f.perimeter, `${f.perimeter}`);
  // Its error the area's own, at judging's quadrature tolerance.
  { using o = new Oracle(module, d.buffer, { relTol: JUDGE_REL_TOL }); assert.equal(f.error, o.face(0).area.error); }
  // Without projections: no area for the face (its circles have no p-curve to follow).
  { using o = new Oracle(module, d.buffer, { projectMissing: false }); assert.notEqual(o.face(0).area.status, 'ok'); }
  // Stricter than its error (its projected circles' bound): left out.
  assert.equal(areaOracle(module, { relative: 1e-9, project: true }).areas(d).size, 0);
  // A cube's six faces; two of them given one id: both left out.
  const c = cube().finish();
  assert.equal(areaOracle(module).areas(c).size, 6);
  c.face.id[1] = c.face.id[0]!;
  assert.deepEqual([...areaOracle(module).areas(c).keys()].length, 4);
});

test('areaOracle: a face whose coedges have no p-curves judged through projections given for them (records as '
  + 'cad-geom writes them), as through its own; records that aren\'t its coedges\', or a p-curve, left out', () => {
  const d = bsplineCylinder(line2([1, 0], [0, 1])).finish();
  const bare = [...d.coedge.pcurve.keys()].filter((c) => d.coedge.pcurve[c]! < 0);
  assert.equal(bare.length, 2);
  using g = new Geometry(geom, d.buffer);
  const record = (c: number) => {
    const r = g.projectionRecord(c);
    assert.ok(r instanceof Float64Array, JSON.stringify(r));
    return r;
  };
  const join = (...rs: Float64Array[]) => Float64Array.from(rs.flatMap((r) => [...r]));
  const given = join(...bare.map(record));
  const only = areaOracle(module, { projectBare: false });
  // As the oracle's own projections (the same p-curves): the same area and error.
  assert.deepEqual(only.areas(d, undefined, given), areaOracle(module, { project: true }).areas(d));
  // One coedge's alone: the face still wants the other's p-curve.
  assert.equal(only.areas(d, undefined, record(bare[0]!)).size, 0);
  // A record for a coedge with a p-curve (the seam's), or another coedge's numbers under a bare one's row: taken for
  // neither.
  const seam = [...d.coedge.pcurve.keys()].find((c) => d.coedge.pcurve[c]! >= 0)!;
  const moved = (r: Float64Array, row: number) => { const x = r.slice(); x[0] = row; return x; };
  assert.equal(only.areas(d, undefined, join(moved(record(bare[0]!), seam), record(bare[1]!))).size, 0);
  assert.equal(only.areas(d, undefined, join(moved(record(bare[1]!), bare[0]!), record(bare[1]!))).size, 0);
  // Two records for one coedge: the first taken.
  assert.deepEqual(only.areas(d, undefined, join(record(bare[0]!), moved(record(bare[1]!), bare[0]!), record(bare[1]!))),
    areaOracle(module, { project: true }).areas(d));
  // Cut short: none taken.
  assert.equal(only.areas(d, undefined, given.slice(0, given.length - 1)).size, 0);
  // A p-curve whose pieces stop short of its edge's parameters: not that use's.
  const short = (r: Float64Array) => {
    const x = r.slice(), piece = 2 + 20 + x[2 + 15]! + 2 * (x[2 + 16]! + x[2 + 17]!);
    x[piece + 1] = x[piece]! + 0.9 * (x[piece + 1]! - x[piece]!);
    return x;
  };
  assert.equal(only.areas(d, undefined, join(short(record(bare[0]!)), record(bare[1]!))).size, 0);
  // Skipped, so with projectBare that coedge gets the oracle's own projection.
  assert.deepEqual(areaOracle(module).areas(d, undefined, join(short(record(bare[0]!)), record(bare[1]!))),
    areaOracle(module, { project: true }).areas(d));
  // A record whose count runs past its p-curve's numbers (one more, as if written by another format): not taken.
  const longer = (r: Float64Array) => { const x = Float64Array.from([...r, 0]); x[1] = x[1]! + 1; return x; };
  assert.equal(only.areas(d, undefined, join(longer(record(bare[0]!)), record(bare[1]!))).size, 0);
  // A p-curve's error past what judging trusts (its boundary's bound the error x the edge's length): left out.
  const far = join(...bare.map((c) => { const x = record(c); x[2 + 12] = 1; return x; }));
  assert.equal(only.areas(d, undefined, far).size, 0);
  // With projectBare, the faces the given ones don't serve get the oracle's own.
  assert.deepEqual(areaOracle(module).areas(d, undefined, record(bare[0]!)), areaOracle(module, { project: true })
    .areas(d));
});

test('areaOracle: a seam without p-curves, its two uses given one projection each, each taking its own side of the '
  + 'seam by the face API\'s rule', () => {
  // The B-spline cylinder (free-form: its area through its loops' p-curves), none of its coedges with one.
  const d = bsplineCylinder(line2([1, 0], [0, 1])).finish();
  const seam = [...d.coedge.pcurve.keys()].filter((c) => d.coedge.pcurve[c]! >= 0);
  assert.equal(seam.length, 2);
  assert.equal(d.coedge.edge[seam[0]!], d.coedge.edge[seam[1]!]);
  for (let c = 0; c < d.coedge.pcurve.length; c++) d.coedge.pcurve[c] = -1;
  const all = [...d.coedge.pcurve.keys()];
  using g = new Geometry(geom, d.buffer);
  const given = Float64Array.from(all.flatMap((c) => [...(g.projectionRecord(c) as Float64Array)]));
  const own = areaOracle(module, { project: true }).areas(d);
  assert.equal(own.size, 1);
  assert.deepEqual(areaOracle(module, { projectBare: false }).areas(d, undefined, given), own);
});

test('shellVolumes: a solid\'s shells\' signed volumes, the sign known; a void facing in or out by its sign', () => {
  const [one] = shellVolumes(module, cube().finish());
  assert.ok(Math.abs(one!.volume - 1) < 1e-12 && one!.known && one!.side === 'unknown', JSON.stringify(one));
  assert.deepEqual(shellVolumes(module, withVoid().finish()).map((s) => [s.shell, Math.round(s.volume * 1e9) / 1e9,
    s.known]), [[0, 64, true], [1, -1, true]]);
  for (const [sense, v] of [[false, -1], [true, 1]] as const) {
    const b = new BrepBuilder();
    const outer = box(b, [4, 4, 4]), inner = box(b, [1, 1, 1], [1, 1, 1], 1000);
    b.addItem({ kind: 'body', ref: b.addBody({ kind: 'solid', members: [{ ref: outer, sense: true },
      { ref: inner, sense }] }) });
    assert.equal(Math.round(shellVolumes(module, b.finish())[1]!.volume * 1e9) / 1e9, v);
  }
  // An open sheet isn't a solid: nothing.
  assert.deepEqual(shellVolumes(module, bsplineCylinder(line2([1, 0], [0, 1])).finish()), []);
});

test('shellVolumes: unknown where the shell isn\'t closed or a face\'s area isn\'t trusted; a ShellSide asked', () => {
  // The cube with a face's loops dropped (an open shell, its kind open): not summed.
  const d = cube().finish();
  d.shell.kind[0] = 2;
  const [open] = shellVolumes(module, d);
  assert.deepEqual([open!.known, open!.why, open!.volume], [false, 'the shell isn\'t closed', NaN]);
  // A face whose area isn't trusted within 1e-3 (the B-spline cylinder's circles projected at a tolerance of 0.5, so
  // its boundary's bound is past it), in a shell taken as a closed solid's: not summed.
  const c = bsplineCylinder(line2([1, 0], [0, 1])).finish();
  c.edge.tolerance.fill(0.5);
  c.body.kind[0] = 1;
  c.shell.kind[0] = 1;
  const [cyl] = shellVolumes(module, c);
  assert.deepEqual([cyl!.known, cyl!.why, cyl!.volume], [false, 'face row 0\'s area isn\'t trusted', NaN]);
  // A ShellSide's answer, for the shell's first face with loops, at eps.
  const asked: [number, number, number][] = [];
  const [s] = shellVolumes(module, cube().finish(), { eps: 0.5, sides: { side: (_m, shell, face, eps) => (asked.push(
    [shell, face, eps]), { side: 'outside', why: 'ray +x: 1 hit' }) } });
  assert.deepEqual(asked, [[0, 0, 0.5]]);
  assert.deepEqual([s!.side, s!.sideWhy], ['outside', 'ray +x: 1 hit']);
});
