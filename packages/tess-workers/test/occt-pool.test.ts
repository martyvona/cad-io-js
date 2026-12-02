// OCCT in the pool against OCCT on this thread. Needs the built module (packages/kerne-occt/build.sh) and the corpus
// (test_corpus/third_party/pull.sh); skipped without them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { AREA_ORACLE_ID } from '@ncotb/cad-oracle';
import { tessellateScene } from '@ncotb/cad-scene';
import { StepTessellator } from '@ncotb/step-export';
import { importStep } from '@ncotb/step-import';
import { OcctTessellator } from '@ncotb/kerne-occt';
import { WorkerTessellator } from '../src/node.ts';

const root = path.resolve(import.meta.dirname, '../../..');
const file = path.join(root, 'test_corpus/third_party/gkv311-opencascade-dataset/step/as1-oc-214-mat.stp');
const built = fs.existsSync(path.join(root, 'packages/kerne-occt/dist/kerne_occt.wasm'));
const skip = !built ? 'kerne-occt not built (run packages/kerne-occt/build.sh)' : !fs.existsSync(
  file) ? 'corpus not fetched' : false;

test('an assembly tessellated by OCCT in two workers, a fresh one per part, equals OCCT on this thread', { skip },
  async () => {
  const { scene } = await importStep(fs.readFileSync(file));
  const opts = { linearDeflection: 0.5, angularDeflection: 0.5, edges: true };
  const direct = new OcctTessellator();
  await direct.init();
  const expected = await tessellateScene(scene, new StepTessellator(direct), opts);
  direct.dispose();
  const pool = new WorkerTessellator(
    { backend: { module: import.meta.resolve('@ncotb/kerne-occt'), export: 'OcctTessellator' }, workers: 2,
    maxPartsPerWorker: 1 });
  await pool.init();
  try {
    // (Its version names the workers' area oracle, cad-oracle's, whose areas its results with measures carry.)
    assert.deepEqual(pool.info, { ...direct.info, version: `${direct.info.version}, area oracle ${AREA_ORACLE_ID}` });
    const done: number[] = [];
    const got = await tessellateScene(scene, new StepTessellator(pool), { ...opts, concurrency: 2,
      onPart: (i) => done.push(i) });
    assert.ok(expected.meshes.size >= 5, `${expected.meshes.size} meshes`);
    assert.deepEqual([...got.meshes.keys()], [...expected.meshes.keys()]);
    assert.deepEqual(got.meshes, expected.meshes);
    assert.deepEqual(got.diagnostics, expected.diagnostics);
    assert.deepEqual(done.sort((a, b) => a - b), [...expected.meshes.keys()].sort((a, b) => a - b));
  } finally {
    pool.dispose();
  }
});
