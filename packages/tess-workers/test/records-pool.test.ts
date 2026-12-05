// The triage records a worker measures with TessellationRequest.records: every face's, (g) and (h) by tess-kerne
// (loaded for a foreign backend; the backend's own where it's tess-kerne), the columns transferred.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { AREA, EXPECTED } from '@ncotb/cad-scene';
import { KerneTessellator } from '@ncotb/tess-kerne';
import { cube, seamCylinder } from '../../cad-brep/test/models.ts';
import { bsplineTrough } from '../../tess-kerne/native/test/models.ts';
import { WorkerTessellator } from '../src/node.ts';

const skip = fs.existsSync(path.join(import.meta.dirname, '..', '..', 'tess-kerne', 'dist', 'tess_kerne.wasm')) ? false
  : 'tess-kerne\'s module not built';
const model = cube().finish();
const req = { format: 'cad-brep' as const, data: new Uint8Array(model.buffer), linearDeflection: 0.01,
  angularDeflection: 0.26, edges: true, measures: true };

test('a foreign backend\'s results: each face\'s record, its part size, and its expected count unmeasured, or with '
  + 'recordExpected tess-kerne\'s first meshing\'s', { skip }, async () => {
  const local = new KerneTessellator();
  await local.init();
  const counts = local.expectedCounts(req), size = local.partSize(req.data);
  const pool = new WorkerTessellator({ backend: { module: new URL('./quads-backend.ts', import.meta.url).href,
    export: 'QuadsTessellator' }, workers: 1 });
  await pool.init();
  try {
    assert.equal((await pool.tessellate(req)).records, undefined);
    const plain = (await pool.tessellate({ ...req, records: true })).records!;
    assert.equal(plain.partSize, size);
    assert.deepEqual([...plain.expected], [0, 1, 2, 3, 4, 5].map(() => NaN));
    assert.deepEqual([...plain.expectedSource], [0, 1, 2, 3, 4, 5].map(() => EXPECTED.none));
    for (let k = 0; k < 2; k++) {
      const r = await pool.tessellate({ ...req, records: true, recordExpected: true });
      const rec = r.records!;
      assert.deepEqual([...rec.entityId], [21, 22, 23, 24, 25, 26]);
      assert.ok(rec.entityId instanceof Float64Array && rec.triangles instanceof Uint32Array);
      assert.equal(rec.partSize, size);
      assert.deepEqual([...rec.triangles], [2, 2, 2, 2, 2, 2]);
      assert.deepEqual([...rec.areaClass], [0, 1, 2, 3, 4, 5].map(() => AREA.pass));
      assert.deepEqual([...rec.expected], [...rec.entityId].map((id) => counts.get(id)));
      assert.deepEqual([...rec.expectedSource], [0, 1, 2, 3, 4, 5].map(() => EXPECTED.firstMeshing));
      assert.ok(!r.diagnostics.length, JSON.stringify(r.diagnostics));
    }
    // A curved face at two deflections: other counts (the worker's counts kept by request, not by payload alone).
    const cyl = { ...req, data: new Uint8Array(seamCylinder().finish().buffer) };
    for (const linearDeflection of [0.01, 1e-3]) {
      const counted = local.expectedCounts({ ...cyl, linearDeflection });
      const rec = (await pool.tessellate({ ...cyl, linearDeflection, records: true, recordExpected: true })).records!;
      assert.deepEqual([...rec.expected], [...rec.entityId].map((id) => counted.get(id)));
    }
    assert.notDeepEqual([...local.expectedCounts(cyl).values()],
      [...local.expectedCounts({ ...cyl, linearDeflection: 1e-3 }).values()]);
    // Likewise at the target's meshing limits, each counted as asked (the counts depend on them).
    for (const limits of [{}, { elementaryStretchCap: 4 }, { maxEdge: 0.02 }, {}]) {
      const counted = local.expectedCounts({ ...cyl, ...limits });
      const rec = (await pool.tessellate({ ...cyl, ...limits, records: true, recordExpected: true })).records!;
      assert.deepEqual([...rec.expected], [...rec.entityId].map((id) => counted.get(id)), JSON.stringify(limits));
    }
    for (const limits of [{ elementaryStretchCap: 4 }, { maxEdge: 0.02 }]) {
      assert.notDeepEqual([...local.expectedCounts(cyl).values()],
        [...local.expectedCounts({ ...cyl, ...limits }).values()], JSON.stringify(limits));
    }
    // (Each asked right after the one it differs from by a single option, so a key without it answers wrongly.)
    const trough = { ...req, data: new Uint8Array(bsplineTrough().finish().buffer) };
    const capped = { elementaryStretchCap: 1 };
    // (Not elementaryWidthSize: the counts don't see the width, measured at the first meshing, after them.)
    for (const [part, runs] of [[cyl, [capped, { ...capped, elementaryStretchBudget: 1 }]],
    [trough, [{}, { freeFormStretchCap: 1 }, { freeFormStretchCap: 1, freeFormStretchBudget: 1 }]]] as const) {
      let last: (number | undefined)[] | undefined;
      for (const limits of runs) {
        const map = local.expectedCounts({ ...part, ...limits });
        const rec = (await pool.tessellate({ ...part, ...limits, records: true, recordExpected: true })).records!;
        const counted = [...rec.entityId].map((id) => map.get(id));
        assert.deepEqual([...rec.expected], counted, JSON.stringify(limits));
        assert.notDeepEqual(counted, last, JSON.stringify(limits));
        last = counted;
      }
    }
  } finally {
    pool.dispose();
  }
});

test('tess-kerne\'s results: its own checks and the counts it capped by', { skip }, async () => {
  const pool = new WorkerTessellator({ backend: { module: '@ncotb/tess-kerne', export: 'KerneTessellator' },
    workers: 1 });
  await pool.init();
  try {
    const r = await pool.tessellate({ ...req, records: true });
    const rec = r.records!;
    assert.deepEqual([...rec.expectedSource], [0, 1, 2, 3, 4, 5].map(() => EXPECTED.backend));
    assert.deepEqual([...rec.expected], [...rec.entityId].map((id) => r.reported!.find((x) => x.entityId === id)!
      .expected));
    assert.ok(rec.partSize > 0);
  } finally {
    pool.dispose();
  }
});
