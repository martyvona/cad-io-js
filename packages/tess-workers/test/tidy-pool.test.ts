import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { openBrep } from '@ncotb/cad-brep';
import { openEdges, openEdgesMessage, poolTidier, type TessellationResult, type TidyOptions, tidyResult }
  from '../../cad-scene/src/index.ts';
import { WorkerTessellator } from '../src/node.ts';

const module = new URL('../../cad-scene/src/index.ts', import.meta.url).href;
const DATA = new URL('../../cad-scene/test/data/', import.meta.url);

test('poolTidier: tidyJob in a pool\'s workers gives what tidyResult gives here, byte for byte (LMP1\'s 172427, '
  + 'its face from SMLib zipped, then joined, filled, oriented)', async () => {
  const name = 'zip-lmp1-172427-raw';
  const bytes = new Uint8Array(fs.readFileSync(new URL(`${name}.cbr`, DATA)));
  const d = openBrep(bytes.slice());
  const j = JSON.parse(fs.readFileSync(new URL(`${name}.json`, DATA), 'utf8'));
  const arr = <T>(s: string, A: new (b: ArrayBuffer) => T) => {
    const x = Buffer.from(s, 'base64');
    return new A(x.buffer.slice(x.byteOffset, x.byteOffset + x.byteLength));
  };
  const r0: TessellationResult = { origin: j.origin, faces: j.faces, edges: j.edges,
    positions: arr(j.positions, Float32Array), normals: arr(j.normals, Float32Array),
    indices: arr(j.indices, Uint32Array), edgePositions: arr(j.edgePositions, Float32Array), diagnostics: [] };
  const r = { ...r0, diagnostics: [{ severity: 'error' as const, message: openEdgesMessage(openEdges(d, r0).open
    .length) }] };
  const options: TidyOptions = { deflection: 0.1, zip: true, join: true, fill: true, fillTolerance: true,
    orient: true, taken: j.taken, healed: { backend: 'tess-kerne' } };
  const here = tidyResult(d, r, options);
  assert.ok(here.diagnostics.some((x) => /^\d+ edges zipped/.test(x.message)), JSON.stringify(here.diagnostics));
  const pool = new WorkerTessellator({ workers: 2 });
  await pool.init();
  try {
    const tidy = poolTidier(pool, module);
    const there = await tidy({ model: bytes.slice(), result: r, options });
    assert.deepEqual(there, here);
    // A job the workers haven't: the tidier rejects (FallbackTessellator then tidies on its own thread).
    await assert.rejects(poolTidier({ run: (job, input) => pool.run({ ...job, export: 'noSuchJob' }, input) },
      module)({ model: bytes.slice(), result: r, options }), /has no function 'noSuchJob'/);
  } finally {
    pool.dispose();
  }
});
