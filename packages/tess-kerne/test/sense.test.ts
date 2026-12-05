// The mesher (chain()'s againstSense) and the face API (Geometry.faceSense) read each loop for cad-geom's loopSense
// independently: over every test model they must flag the same faces, and on the models whose verdict is known by
// construction give it (a seam use's side against the sense, loops winding a period undecided).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { MODELS as BREP_MODELS } from '../../cad-brep/test/models.ts';
import { type BrepBuilder, openBrep, rowCount } from '../../cad-brep/src/index.ts';
import { Geometry, init as initGeom } from '../../cad-geom/src/index.ts';
import { failedCauses } from '../src/causes.ts';
import { KerneTessellator } from '../src/index.ts';
import { MODELS, cap, capWithinPole, lanternBand, luneTinyPoleEdge, poleDip, poleDipFar, poleHole, seamByInversion,
  seamFlipped } from '../native/test/models.ts';

const dist = path.join(import.meta.dirname, '..', 'dist', 'tess_kerne.wasm');
const skip = fs.existsSync(dist) ? false : 'tess-kerne\'s module not built (run packages/tess-kerne/build.sh module)';

/**
 * The mesher's faces with a loop against the sense (its diagnostic's ids), and the face API's verdicts per face id of
 * those on periodic surfaces the mesher meshed.
 */
async function both(t: KerneTessellator, gm: Awaited<ReturnType<typeof initGeom>>, model: BrepBuilder) {
  const buffer = model.finish().buffer;
  const r = await t.tessellate({ format: 'cad-brep', data: new Uint8Array(buffer), linearDeflection: 0.01,
    angularDeflection: 0.26 });
  const msg = r.diagnostics.find((x) => /loop against the face's sense/.test(x.message))?.message;
  const mesher = new Set((msg?.match(/faces ([\d, ]+)$/)?.[1] ?? '').split(', ').filter(Boolean).map(Number));
  const failed = failedCauses(r), d = openBrep(new Uint8Array(buffer)), api = new Map<number, number[]>();
  using g = new Geometry(gm, new Uint8Array(buffer));
  for (let f = 0; f < rowCount(d, 'face'); f++) {
    const s = g.faceSense(f, d.face.loopCount[f]!);
    // (A face the mesher fails has no verdict of its: luneOnSeamPcurvesFar's, which the face API calls against.)
    if (s.status === 'ok' && s.periodic && !failed.has(d.face.id[f]!)) api.set(d.face.id[f]!, Array.from(s.against));
  }
  return { mesher, api };
}

test('the mesher and the face API flag the same faces against their sense on every test model', { skip },
  async () => {
  const t = new KerneTessellator();
  await t.init();
  const gm = await initGeom();
  const all: [string, () => BrepBuilder][] = [...Object.entries(MODELS), ...Object.entries(BREP_MODELS)]
    .filter(([, f]) => f.length === 0) as [string, () => BrepBuilder][];
  let compared = 0;
  for (const [name, make] of all) {
    const { mesher, api } = await both(t, gm, make());
    const flagged = new Set([...api].filter(([, v]) => v.some((x) => x > 0)).map(([id]) => id));
    assert.deepEqual([...mesher].sort(), [...flagged].sort(), name);
    compared += api.size;
  }
  assert.ok(compared > 50, `${compared} faces on periodic surfaces compared`);
});

test('loopSense on known models: a flipped seam use and a clockwise lune at a pole against, bands undecided, valid '
  + 'ones agreeing', { skip }, async () => {
  const t = new KerneTessellator();
  await t.init();
  const gm = await initGeom();
  // The face API's verdicts, the mesher's flags checked against them.
  const verdicts = async (m: BrepBuilder) => {
    const { mesher, api } = await both(t, gm, m);
    assert.deepEqual([...mesher].sort(), [...api].filter(([, v]) => v.some((x) => x > 0)).map(([id]) => id).sort());
    return [...api.values()].flat();
  };
  assert.deepEqual(await verdicts(seamFlipped()), [1]);
  assert.deepEqual(await verdicts(seamByInversion()), [0]);
  assert.deepEqual(await verdicts(BREP_MODELS.seamCylinder()), [0]);
  // Up the meridian at u = 0, along the arc, down at pi / 2: clockwise in (u, v), against the face's sense; and so
  // with its pole vertex a rounding past the pole (the dip's points on the pole line, any u).
  assert.deepEqual(await verdicts(poleDip()), [1]);
  assert.deepEqual(await verdicts(poleDipFar()), [1]);
  // Its vertex further past the pole, within the tolerance of it but off its line: undecided.
  assert.deepEqual(await verdicts(poleDipFar(1e-4)), [-1]);
  assert.deepEqual(await verdicts(poleDipFar(3e-3, 0.01)), [-1]);
  assert.deepEqual(await verdicts(luneTinyPoleEdge()), [-1]);
  assert.deepEqual(await verdicts(capWithinPole()), [-1]);
  // A hole round the pole (its loop winding: undecided) in a lune that agrees.
  assert.deepEqual(await verdicts(poleHole()), [-1, 0]);
  // A cap bounded by its circle alone and a band between two circles: loops winding the period, undecided.
  assert.deepEqual(await verdicts(cap()), [-1]);
  assert.deepEqual(await verdicts(lanternBand()), [-1, -1]);
  assert.deepEqual(await verdicts(lanternBand(0, 29, true)), [-1, -1]);
});
