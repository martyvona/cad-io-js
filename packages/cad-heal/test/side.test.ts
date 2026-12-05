import assert from 'node:assert/strict';
import test from 'node:test';
import { type BrepData, validateBrep } from '@ncotb/cad-brep';
import { Geometry, init } from '@ncotb/cad-geom';
import { init as initOracle, FLAGS, Oracle, trusted } from '@ncotb/cad-oracle';
import { analysisFor } from '@ncotb/cad-brep';
import { healPart } from '../src/index.ts';
import { looseAgainstSense, looseFaces, looseSides, openPatch } from '../src/fix/side.ts';
import { turnFaces } from '../src/fix/shells.ts';
import { MODELS } from '../../cad-brep/test/models.ts';
import { type BallOpts, ballWithFlat } from './models.ts';

const module = await init(), oracle = await initOracle();
const model = (o: BallOpts = {}) => ballWithFlat(o).finish();
const CAP = 3.2 * Math.PI, REST = 12.8 * Math.PI;
const area = (d: BrepData, f = 0) => {
  using o = new Oracle(oracle, d.buffer);
  return o.face(f).area.value;
};
/** The sphere's loop's coedge orientation (0 forward, 1 reversed). */
const sphereUse = (d: BrepData) => d.coedge.orientation[d.loop.first[d.face.firstLoop[0]!]!]!;

test('looseSide: the sphere on the side away from its flat, whichever way either loop runs', () => {
  for (const cap of [true, false]) {
    for (const flatBackwards of [false, true]) {
      const d = model({ cap, flatBackwards }), r = looseSides(module, d)!;
      const what = `cap ${cap}, flat backwards ${flatBackwards}`;
      assert.equal(r.considered, 1, what);
      assert.deepEqual(r.undecided, [], what);
      assert.deepEqual(r.reversed, cap ? [0] : [], what);
      assert.deepEqual(validateBrep(r.model).filter((x) => x.severity === 'error'), [], what);
      assert.ok(Math.abs(area(r.model) - REST) < 1e-6 * REST, `${what}: ${area(r.model)}`);
      // (The flat is left: it isn't on a sphere or torus.)
      assert.equal(r.model.coedge.orientation[1], d.coedge.orientation[1], what);
    }
  }
});

test('looseSide: a B-spline patch decides as a plane does; one closed in fact, none or one apart decide nothing',
  () => {
    const r = looseSides(module, model({ cap: true, flat: 'bspline' }))!;
    assert.deepEqual(r.reversed, [0]);
    for (const o of [{ flat: 'closedBspline' }, { flat: 'none' }, { lift: 0.01 }] as BallOpts[]) {
      const d = model({ cap: true, ...o }), x = looseSides(module, d)!;
      assert.deepEqual(x.reversed, [], JSON.stringify(o));
      assert.deepEqual(x.undecided, [0], JSON.stringify(o));
      assert.equal(sphereUse(x.model), sphereUse(d), JSON.stringify(o));
    }
  });

test('looseSide: neighbours on either side of the loop cancel, deciding nothing; openPatch', () => {
  const d = model({ cap: true, flat: 'split' }), r = looseSides(module, d)!;
  assert.deepEqual([r.reversed, r.undecided], [[], [0]]);
  // (The flat's B-spline patch is open; the cylinder closed in fact round u isn't.)
  for (const [flat, open] of [['bspline', true], ['closedBspline', false]] as const) {
    const m = model({ flat }), g = new Geometry(module, new Uint8Array(m.buffer));
    try {
      assert.equal(openPatch(g, m.face.surface[1]!, 1e-6), open, flat);
    } finally {
      g.dispose();
    }
  }
});

test('looseSide in healPart: its diagnostics, its switch, healing again, and healing off putting the loop back',
  async () => {
    const d = model({ cap: true }), r = await healPart(d, {}, module);
    const said = r.diagnostics.filter((x) => x.message.startsWith('looseSide'));
    assert.deepEqual(said.map((x) => [x.severity, x.message]), [['warning', 'looseSide: 1 loose face on spheres or '
      + 'tori whose one loop ran the other way from the side their neighbours say (Part 42 puts a face to its loop\'s '
      + 'left) given that side, its loop reversed: #1']]);
    assert.ok(r.changed);
    assert.notEqual(sphereUse(r.model), sphereUse(d));
    assert.ok(Math.abs(area(r.model) - REST) < 1e-6 * REST);
    const off = await healPart(d, { fixes: { looseSide: false } }, module);
    assert.equal(off.diagnostics.find((x) => x.message.startsWith('looseSide')), undefined);
    assert.equal(sphereUse(off.model), sphereUse(d));
    assert.ok(Math.abs(area(off.model) - CAP) < 1e-6 * CAP);
    const again = await healPart(r.model, {}, module, undefined, r.analysis);
    assert.equal(again.changed, false);
    const back = await healPart(r.model, { fixes: { looseSide: false } }, module, undefined, r.analysis);
    assert.equal(sphereUse(back.model), sphereUse(d));
    const bare = await healPart(r.model, { heal: false }, module, undefined, r.analysis);
    assert.equal(sphereUse(bare.model), sphereUse(d));
    // A loop of two uses, one with a p-curve: its rows reversed, the analysis's with them, healing off putting both
    // back.
    const two = model({ cap: true, halves: true }), h2 = await healPart(two, {}, module);
    assert.ok(Math.abs(area(h2.model) - REST) < 1e-6 * REST);
    const l = h2.model.face.firstLoop[0]!, c0 = h2.model.loop.first[l]!;
    assert.deepEqual([h2.model.coedge.id[c0], h2.model.coedge.id[c0 + 1]], [42, 41]);
    const undone = await healPart(h2.model, { heal: false }, module, undefined, h2.analysis);
    for (const col of ['id', 'pcurve', 'orientation', 'edge'] as const) {
      assert.deepEqual([...undone.model.coedge[col]], [...two.coedge[col]], col);
    }
    assert.deepEqual([...undone.model.coedge.range], [...two.coedge.range]);
    // No neighbour: an info, the loop left.
    const alone = await healPart(model({ cap: true, flat: 'none' }), {}, module);
    assert.deepEqual(alone.diagnostics.filter((x) => x.message.startsWith('looseSide')).map((x) => [x.severity,
      x.message]), [['info', 'looseSide: 1 loose face on spheres or tori with one loop left on the side its loop says '
      + '(no neighbour with a region of its own decides): #1']]);
  });

test('the oracle\'s loose flag: only a loose face on a closed surface whose side looseSide didn\'t settle', async () => {
  const flags = (d: BrepData, f: number, analysis?: ArrayBuffer) => {
    using o = new Oracle(oracle, d.buffer, analysis ? { analysis } : {});
    const m = o.face(f);
    // (projectedBoundary aside: a bare use's projection, which trusted() allows.)
    return { flags: m.flags.filter((x) => x !== 'projectedBoundary'), trusted: trusted(m) };
  };
  // The flat, a loose plane disk and a loose open B-spline patch: one region, measured and trusted.
  assert.deepEqual(flags(model(), 1), { flags: [], trusted: true });
  assert.deepEqual(flags(model({ flat: 'bspline' }), 1).flags, []);
  // The sphere, unhealed: its loop bounds two regions, flagged.
  // (The rest of the sphere, past a hemisphere, is flagged sphereSide as well, which looseSide doesn't settle.)
  assert.deepEqual(flags(model({ cap: true }), 0), { flags: ['loose'], trusted: false });
  assert.deepEqual(flags(model({ cap: false }), 0).flags, ['sphereSide', 'loose']);
  // Healed: looseSide reversed its loop (cap) or confirmed it (turned bits 4, 8): settled, with the analysis.
  for (const [cap, bit] of [[true, 4], [false, 8]] as const) {
    const r = await healPart(model({ cap }), {}, module), a = await analysisFor(r.model, r.analysis!);
    assert.equal(a.face.turned[0], bit);
    assert.equal(a.face.flags[0]! & FLAGS.loose, 0, 'healing\'s own measure says so too');
    assert.deepEqual(flags(r.model, 0, r.analysis!.buffer).flags, ['sphereSide']);
    assert.deepEqual(flags(r.model, 0).flags, ['sphereSide', 'loose'], 'without the analysis, not known');
  }
  // No neighbour decides: still flagged, with the analysis too.
  const alone = await healPart(model({ cap: true, flat: 'none' }), {}, module);
  assert.equal((await analysisFor(alone.model, alone.analysis!)).face.turned[0], 0);
  assert.deepEqual(flags(alone.model, 0, alone.analysis!.buffer).flags, ['loose']);
});

test('looseSide against the sense: a loose face\'s loops reversed where they run against it on a surface not closed '
  + 'both ways; its sense right, a closed surface or a shell, untouched', async () => {
  const flatUse = (d: BrepData) => d.coedge.orientation[d.loop.first[d.face.firstLoop[1]!]!]!;
  const measure = (d: BrepData, f: number) => {
    using o = new Oracle(oracle, d.buffer);
    return o.face(f);
  };
  const DISK = Math.PI * 1.6 * 1.6;
  // The flat (a loose plane disk) backwards: its loop runs against its sense, its only bounded region the disk.
  const back = model({ flatBackwards: true });
  assert.deepEqual(measure(back, 1).flags, ['orientation']);
  assert.deepEqual(looseAgainstSense(oracle, back, looseFaces(back)), [1]);
  const r = await healPart(back, {}, module);
  assert.notEqual(flatUse(r.model), flatUse(back));
  const m = measure(r.model, 1);
  assert.deepEqual(m.flags, []);
  assert.ok(trusted(m) && Math.abs(m.area.value - DISK) < 1e-6 * DISK, `${m.area.value}`);
  assert.deepEqual(r.diagnostics.filter((x) => x.message.startsWith('looseSide')).map((x) => [x.severity, x.message]),
    [['warning', 'looseSide: 1 loose face on surfaces not closed both ways whose loops ran against its sense (the '
      + 'region they bound the only bounded one there) given that region, its loops reversed: #2']]);
  assert.equal((await analysisFor(r.model, r.analysis!)).face.turned[1], 4);
  // The sphere is still the neighbours' (the rest of the ball, its loop kept), the flat's turn not changing its vote.
  assert.equal(sphereUse(r.model), sphereUse(back));
  // Its switch, and healing again or off.
  const off = await healPart(back, { fixes: { looseSide: false } }, module);
  assert.equal(flatUse(off.model), flatUse(back));
  assert.equal((await healPart(r.model, {}, module, undefined, r.analysis)).changed, false);
  assert.equal(flatUse((await healPart(r.model, { heal: false }, module, undefined, r.analysis)).model),
    flatUse(back));
  // The flat in its sense: untouched.
  for (const o of [{}, { flat: 'bspline' }] as BallOpts[]) {
    const d = model(o);
    assert.deepEqual(looseAgainstSense(oracle, d, looseFaces(d)), [], JSON.stringify(o));
    assert.equal(flatUse((await healPart(d, {}, module)).model), flatUse(d), JSON.stringify(o));
  }
  // The sphere (closed both ways), its loop either way: the neighbours' rule's, not this one's.
  for (const cap of [true, false]) {
    const d = model({ cap, flat: 'none' });
    assert.deepEqual(looseAgainstSense(oracle, d, looseFaces(d)), [], `cap ${cap}`);
    assert.equal(sphereUse((await healPart(d, {}, module)).model), sphereUse(d), `cap ${cap}`);
  }
  // The flat alone loose (the sphere no item): the neighbours' rule has nothing, this one still turns it.
  const solo = model({ flatBackwards: true, noBallItem: true });
  assert.deepEqual(looseFaces(solo), [1]);
  assert.deepEqual(looseSides(module, solo, [1])!.reversed, [1]);
  assert.notEqual(flatUse((await healPart(solo, {}, module)).model), flatUse(solo));
  // The flat backwards and used by a sheet's shell as well: not loose, left (a shell's faces are orientShells').
  const shelled = model({ flatBackwards: true, flatInShell: true });
  assert.ok(measure(shelled, 1).flags.includes('orientation'));
  assert.deepEqual(looseFaces(shelled), [0]);
  assert.equal(flatUse((await healPart(shelled, { fixes: { orientShells: false } }, module)).model),
    flatUse(shelled));
  // A shelled face whose loop runs against its sense (a cube's face turned in place): not loose, not measured here.
  const cube = turnFaces(MODELS.cube().finish(), new Set([0]), false).model;
  assert.ok(measure(cube, 0).flags.includes('orientation'));
  assert.deepEqual(looseFaces(cube), []);
  assert.equal(looseSides(module, cube, looseAgainstSense(oracle, cube, looseFaces(cube))), undefined);
});
