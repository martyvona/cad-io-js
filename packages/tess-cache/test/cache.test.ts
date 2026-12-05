import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { FallbackTessellator, faceRecords, oracleMeasures, RECORDS_VERSION, TARGETS, TessellationError,
  type Diagnostic, type TessellationRequest, type TessellationResult, type Tessellator, type TessellatorInfo }
  from '@ncotb/cad-scene';
import { cube } from '../../cad-brep/test/models.ts';
import { quads } from '../../cad-scene/test/meshes.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CachedTessellator, cacheKey, decodeEntry, encodeEntry, FileStore, FORMAT_TAG, keyPrefix, MemoryStore,
  packEntry, unpackEntry,
  type CacheEntry, type CacheStore } from '@ncotb/tess-cache';

const result = (full: boolean, diagnostics: Diagnostic[] = []): TessellationResult => {
  const r: TessellationResult = {
    origin: [1, 2, 3],
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1.5, 0]),
    indices: new Uint32Array([0, 1, 2]),
    faces: [{ entityId: 12, start: 0, count: 3 }],
    diagnostics,
  };
  if (full) {
    r.normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, -1]);
    r.edgePositions = new Float32Array([0, 0, 0, 1, 0, 0]);
    r.edges = [{ entityId: null, start: 0, count: 2, kind: 'seam', dihedral: 0.25 }];
    r.curvePositions = new Float32Array([0, 0, 1, 1, 0, 1, 1, 1, 1]);
    r.curves = [{ entityId: 40, start: 0, count: 2 }, { entityId: null, start: 2, count: 1 }];
    r.points = new Float32Array([5, 6, 7]);
    r.pointIds = [41];
    // A face piece that failed, its edges' outline; the faces' measures.
    r.faces.push({ entityId: 13, start: 3, count: 0 });
    r.measures = [{ entityId: 12, area: 0.5, perimeter: 3.4142135623730951, valid: true },
      { entityId: 13, area: 0.25, perimeter: 2, valid: false }];
    r.oracle = [{ entityId: 12, area: 0.5, perimeter: 3.4142135623730951 }];
    r.outlinePositions = new Float32Array([2, 2, 2, 3, 3, 3]);
    r.outlines = [{ entityId: 13, start: 0, count: 2 }];
    // A face kept with a defect (tess-kerne's keepDefects), and the backend a chooser named.
    r.defects = [{ entityId: 12, pastLimits: true, what: '3 triangles turned' }];
    r.backend = 'a 1, with 1 face by b 1';
  }
  return r;
};

const resultOf = (e: CacheEntry) => (e as { result: TessellationResult }).result;

test('a result survives encoding, with or without normals, edges, curves and points, in arrays of its own', () => {
  for (const full of [false, true]) {
    const r = result(full, [{ severity: 'warning', message: 'w', source: { format: 'step', id: 7 } }]);
    const entry = { at: 1234, result: r, edges: full, measures: !full };
    const bytes = encodeEntry(entry);
    const back = decodeEntry(bytes);
    assert.deepEqual(back, entry);
    assert.equal('normals' in resultOf(back), full);
    assert.equal('edges' in resultOf(back), full);
    assert.equal('curves' in resultOf(back) && 'points' in resultOf(back), full);
    assert.equal('outlines' in resultOf(back) && 'outlinePositions' in resultOf(back), full);
    assert.equal('oracle' in resultOf(back), full);
    assert.equal('defects' in resultOf(back) && 'backend' in resultOf(back), full);
    resultOf(back).positions[0] = 99;
    assert.equal(resultOf(decodeEntry(bytes)).positions[0], 0);
    // Decoding works on a view into a larger buffer, at any offset.
    const shifted = new Uint8Array(bytes.length + 3);
    shifted.set(bytes, 3);
    assert.deepEqual(decodeEntry(shifted.subarray(3)), entry);
  }
});

test("an older format's entry doesn't decode", () => {
  const bytes = encodeEntry({ at: 1, result: result(true), edges: true, measures: true });
  // Format 4's magic number, "TCR4" (its entries have no defects: read, they'd say a face had none), and format 5's,
  // "TCR5" (keyed without the edges' angle).
  for (const magic of [0x34524354, 0x35524354]) {
    new DataView(bytes.buffer).setUint32(0, magic, true);
    assert.throws(() => decodeEntry(bytes), /not a cache entry/);
  }
});

test('a thrown error survives encoding, with or without its time limit', () => {
  for (const thrown of [{ message: 'RuntimeError: unreachable' }, { message: 'timed out', timeoutMs: 500 }]) {
    assert.deepEqual(decodeEntry(encodeEntry({ at: 5, thrown })), { at: 5, thrown });
  }
});

test("bytes that aren't a whole encoded entry don't decode", () => {
  const bytes = encodeEntry({ at: 0, result: result(true), edges: true, measures: true });
  assert.throws(() => decodeEntry(bytes.subarray(0, bytes.length - 4)), /truncated/);
  assert.throws(() => decodeEntry(new Uint8Array([...bytes, 0, 0, 0, 0])), /truncated/);
  assert.throws(() => decodeEntry(new Uint8Array(bytes.length)), /not a cache entry/);
  assert.throws(() => decodeEntry(new Uint8Array(3)), /not a cache entry/);
  const thrown = encodeEntry({ at: 0, thrown: { message: 'x' } });
  assert.throws(() => decodeEntry(new Uint8Array([...thrown, 0, 0, 0, 0])), /truncated/);
});

const info: TessellatorInfo = { name: 'fake', version: '1', license: 'MIT', formats: ['step'], supportsFaceIds: true,
  supportsEdges: true, supportsCurves: true };
const req: TessellationRequest = { format: 'step', data: new Uint8Array([1, 2, 3]), rootId: 5, origin: [1, 2, 3],
  linearDeflection: 0.1, angularDeflection: 0.5, edges: true };

test('keys are the same where crypto.subtle is missing (insecure contexts), and are SHA-256', async () => {
  const k = await cacheKey(info, req);
  const p = await keyPrefix(info);
  const own = Object.getOwnPropertyDescriptor(globalThis, 'crypto')!;
  Object.defineProperty(globalThis, 'crypto', { value: {}, configurable: true });
  try {
    assert.equal(await cacheKey(info, req), k);
    assert.deepEqual(await keyPrefix(info), p);
  } finally { Object.defineProperty(globalThis, 'crypto', own); }
  const prefix = createHash('sha256').update(JSON.stringify([7, 'fake', '1'])).digest('hex').slice(0, 12);
  assert.equal(p.version, `F7_fake_${prefix}_`);
  assert.equal(FORMAT_TAG, 'F7_');
});

test('the key changes with the backend, every request option and the payload, and only with them', async () => {
  const k = await cacheKey(info, req);
  assert.match(k, /^F7_fake_[0-9a-f]{12}_[0-9a-f]{64}$/);
  const p = await keyPrefix(info);
  assert.equal(p.backend, 'F7_fake_');
  assert.ok(k.startsWith(p.version) && p.version.startsWith(p.backend));
  assert.equal((await keyPrefix({ ...info, version: '2' })).backend, 'F7_fake_');
  assert.notEqual((await keyPrefix({ ...info, version: '2' })).version, p.version);
  assert.equal((await keyPrefix({ ...info, name: 'OCCT 8.1 (x)_y' })).backend, 'F7_occt-8-1-x-y_');
  assert.equal((await keyPrefix({ ...info, name: '' })).backend, 'F7_-_');
  assert.equal((await keyPrefix({ ...info, name: 'a'.repeat(40) })).backend, `F7_${'a'.repeat(32)}_`);
  assert.equal(await cacheKey({ ...info }, { ...req, data: new Uint8Array([1, 2, 3]) }), k);
  // Nor do edges and measures (an entry records whether its request asked for them).
  assert.equal(await cacheKey(info, { ...req, measures: true }), k);
  assert.equal(await cacheKey(info, { ...req, edges: false }), k);
  assert.equal(await cacheKey(info, { ...req, edges: undefined }), k);
  // A request without a smallest angle keys as one always did (its backend's default).
  assert.equal(await cacheKey(info, { ...req, minAngle: undefined }), k);
  // Likewise the other meshing limits; and the target, which no backend reads (its limits are those fields).
  assert.equal(await cacheKey(info, { ...req, maxEdge: undefined, elementaryStretchCap: undefined,
    flipShape: undefined, memoryBudget: undefined }), k);
  assert.equal(await cacheKey(info, { ...req, target: TARGETS.analysis }), k);
  // A memory budget the backend's init gave (TessellatorInfo.memoryBudget) keys as a request's; a request's wins.
  const budgeted = await cacheKey(info, { ...req, memoryBudget: 2 ** 31 });
  assert.equal(await cacheKey({ ...info, memoryBudget: 2 ** 31 }, req), budgeted);
  assert.equal(await cacheKey({ ...info, memoryBudget: 2 ** 30 }, { ...req, memoryBudget: 2 ** 31 }), budgeted);
  assert.notEqual(await cacheKey({ ...info, memoryBudget: 2 ** 30 }, req), budgeted);
  // A request without an edges' angle keys as one naming its default, half the faces' (edgeAngle).
  assert.equal(await cacheKey(info, { ...req, edgeAngularDeflection: req.angularDeflection / 2 }), k);
  // An analysis only for a backend that reads it (TessellatorInfo.readsAnalysis): ignored by another's, and a
  // request without one keys as before for either.
  const reads = { ...info, readsAnalysis: true };
  assert.equal(await cacheKey(info, { ...req, analysis: new Uint8Array([9, 8]) }), k);
  assert.equal(await cacheKey(reads, req), k);
  assert.equal(await cacheKey(reads, { ...req, analysis: new Uint8Array() }), k);
  const changed: [TessellatorInfo, TessellationRequest][] = [
    [{ ...info, name: 'other' }, req],
    [{ ...info, version: '2' }, req],
    [info, { ...req, format: 'iges' }],
    [info, { ...req, rootId: 6 }],
    [info, { ...req, rootId: undefined }],
    [info, { ...req, origin: [1, 2, 4] }],
    [info, { ...req, origin: undefined }],
    [info, { ...req, linearDeflection: 0.2 }],
    [info, { ...req, angularDeflection: 0.4 }],
    [info, { ...req, edgeAngularDeflection: 0.1 }],
    [info, { ...req, angularDeflection: 0.4, edgeAngularDeflection: 0.25 }],
    [info, { ...req, minAngle: 0.2 }],
    [info, { ...req, minAngle: 0 }],
    [info, { ...req, maxEdge: 0.05 }],
    [info, { ...req, elementaryStretchCap: 0.05 }],
    [info, { ...req, maxEdge: 0.05, elementaryStretchCap: 16 }],
    [info, { ...req, elementaryWidthSize: 1 }],
    [info, { ...req, freeFormStretchCap: 1 }],
    [info, { ...req, elementaryStretchBudget: 1000 }],
    [info, { ...req, freeFormStretchBudget: 1000 }],
    [info, { ...req, flipShape: true }],
    [info, { ...req, flipShape: false }],
    [info, { ...req, memoryBudget: 2 ** 31 }],
    [info, { ...req, memoryBudget: 0 }],
    [info, { ...req, minAngle: undefined, maxEdge: 0.2 }],
    [info, { ...req, data: new Uint8Array([1, 2, 4]) }],
    [info, { ...req, data: new Uint8Array([1, 2]) }],
    [reads, { ...req, analysis: new Uint8Array([9, 8]) }],
    [reads, { ...req, analysis: new Uint8Array([9, 7]) }],
    // (The payload and analysis not run together: [1, 2] then [3, 9] apart from [1, 2, 3] then [9].)
    [reads, { ...req, data: new Uint8Array([1, 2, 3]), analysis: new Uint8Array([9]) }],
    [reads, { ...req, data: new Uint8Array([1, 2]), analysis: new Uint8Array([3, 9]) }],
  ];
  const keys = await Promise.all(changed.map(([i, r]) => cacheKey(i, r)));
  assert.equal(new Set([k, ...keys]).size, changed.length + 1);
  // Defaults are spelled out: no origin is (0, 0, 0).
  assert.equal(await cacheKey(info, { ...req, origin: undefined }),
    await cacheKey(info, { ...req, origin: [0, 0, 0] }));
});

/**
 * A backend that counts its requests. The payload's first byte picks a result (0), an error diagnostic (1), an ordinary
 * throw (2), a TessellationError (3), a WebAssembly trap (4), or running out of a time limit of data[1] x 10 ms (5).
 */
class Fake implements Tessellator {
  info = { ...info };
  calls = 0;
  disposed = false;
  initOpts: unknown;
  timeoutMs?: number;
  async init(opts?: Record<string, unknown>) { this.initOpts = opts; }
  async tessellate(r: TessellationRequest): Promise<TessellationResult> {
    this.calls++;
    const [mode, arg = 0] = r.data;
    if (mode === 2) throw new Error('boom');
    if (mode === 3) throw new TessellationError('bad part');
    if (mode === 4) throw new WebAssembly.RuntimeError('unreachable');
    if (mode === 5) throw new TessellationError('timed out', arg * 10);
    const res = result(true, mode === 1 ? [{ severity: 'error', message: 'panicked' }]
      : mode === 7 ? [{ severity: 'error', message: '1 faces failed to mesh' }]
      : [{ severity: 'info', message: `call ${this.calls}` }]);
    // (Mode 1 a failed part, nothing meshed; mode 7 a part with a face that failed, the rest meshed.)
    if (mode === 1) Object.assign(res, { positions: new Float32Array(), indices: new Uint32Array(), faces: [] });
    // (Measures and edges only when asked for, as OCCT gives them; mode 6 a part without faces, nothing measured.)
    if (!r.measures || mode === 6) delete res.measures;
    // (Records where asked for, as a pool's worker gives them.)
    if (r.records) res.records = faceRecords(r, res, undefined, { partSize: 3 });
    if (!r.edges) { delete res.edges; delete res.edgePositions; }
    return res;
  }
  memoryBytes() { return 42; }
  dispose() { this.disposed = true; }
}

const r0 = (...extra: number[]) => ({ ...req, data: new Uint8Array([0, ...extra]) });

test('holds: whether the store has the request\'s key (another backend\'s or other options\' not), without reading '
  + 'or using the entry; a FallbackTessellator asks its primary', async () => {
  const fake = new Fake(), mem = new MemoryStore();
  let gets = 0;
  const store: CacheStore = { maxBytes: mem.maxBytes, get: (k) => { gets++; return mem.get(k); },
    has: (k) => mem.has(k), set: (k, v) => mem.set(k, v), delete: (k) => mem.delete(k),
    deleteWhere: (d) => mem.deleteWhere(d), clear: () => mem.clear(), size: () => mem.size() };
  const t = new CachedTessellator(fake, store);
  assert.equal(await t.holds(r0()), false);
  await t.tessellate(r0());
  const before = gets;
  assert.deepEqual([await t.holds(r0()), await t.holds(r0(9)), await t.holds({ ...r0(), linearDeflection: 0.5 })],
    [true, false, false]);
  assert.equal(gets, before);
  const other = new Fake();
  other.info = { ...other.info, name: 'other' };
  assert.equal(await new CachedTessellator(other, store).holds(r0()), false);
  // A failure cached is held too (it answers the request).
  await t.tessellate(r0(3)).catch(() => {});
  assert.equal(await t.holds(r0(3)), true);
  assert.deepEqual(t.stats().errors, 0);
  const fb = new FallbackTessellator(t, new CachedTessellator(other, new MemoryStore()));
  assert.deepEqual([await fb.holds(r0()), await fb.holds(r0(9))], [true, false]);
  assert.equal(await new FallbackTessellator(fake, t).holds(r0()), false);
});

test('an entry stored with its cost: the miss\'s time (a failure\'s too), which the store ranks it by', async () => {
  const fake = new Fake(), mem = new MemoryStore();
  const costs: [string, number | undefined][] = [];
  const store: CacheStore = { maxBytes: mem.maxBytes, get: (k) => mem.get(k), has: (k) => mem.has(k),
    set: (k, v, c) => { costs.push([k, c]); return mem.set(k, v, c); }, delete: (k) => mem.delete(k),
    deleteWhere: (d) => mem.deleteWhere(d), clear: () => mem.clear(), size: () => mem.size() };
  const slow: Tessellator = Object.assign(Object.create(fake) as Fake, { async tessellate(r: TessellationRequest) {
    await new Promise((res) => setTimeout(res, 40));
    return fake.tessellate(r);
  } });
  const t = new CachedTessellator(slow, store);
  await t.tessellate(r0());
  // (Mode 3: a part that fails, its failure cached.)
  await t.tessellate({ ...req, data: new Uint8Array([3]) }).catch(() => {});
  await t.tessellate(r0());
  assert.equal(costs.length, 2);
  for (const [, c] of costs) assert.ok(c !== undefined && c >= 35 && c < 2000, `${c}`);
  // A memory store ranks by it too: of three entries the same size, the cheapest goes, not the least recent.
  const m = new MemoryStore(8);
  await m.set('costly', new Uint8Array(4), 400);
  await m.set('cheap', new Uint8Array(4), 4);
  await m.set('third', new Uint8Array(4), 40);
  assert.deepEqual([await m.has('costly'), await m.has('cheap'), await m.has('third')], [true, false, true]);
});

test('packEntry: encodeEntry\'s bytes deflated, unpackEntry the same entry back; a mesh about half the bytes; bytes '
  + 'that aren\'t one rejected (the cache then meshes again)', async () => {
  // A mesh like a real one: a grid of triangles, its normals and edges.
  const n = 40, positions: number[] = [], normals: number[] = [], indices: number[] = [];
  for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) {
    positions.push(i * 0.37, j * 0.37, Math.sin(i / 7) * Math.cos(j / 5));
    normals.push(0, 0, 1);
  }
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const a = i * (n + 1) + j;
    indices.push(a, a + 1, a + n + 1, a + 1, a + n + 2, a + n + 1);
  }
  const r: TessellationResult = { origin: [1, 2, 3], positions: new Float32Array(positions),
    normals: new Float32Array(normals), indices: new Uint32Array(indices),
    faces: [{ entityId: 7, start: 0, count: indices.length }], diagnostics: [] };
  const e: CacheEntry = { at: 3, result: r, edges: false, measures: false };
  const packed = await packEntry(e);
  assert.deepEqual(await unpackEntry(packed), decodeEntry(encodeEntry(e)));
  assert.ok(packed.length < 0.75 * encodeEntry(e).length, `${packed.length} of ${encodeEntry(e).length}`);
  const failure: CacheEntry = { at: 4, thrown: { message: 'x' } };
  assert.deepEqual(await unpackEntry(await packEntry(failure)), failure);
  await assert.rejects(unpackEntry(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])));
  await assert.rejects(unpackEntry(packed.subarray(0, packed.length >> 1)));
});

test('a result asked for edges answers a request without them, the edges taken off; not the other way round',
  async () => {
    const fake = new Fake();
    const t = new CachedTessellator(fake, new MemoryStore());
    const withEdges = await t.tessellate(r0());
    assert.ok(withEdges.edges && withEdges.edgePositions);
    const without = await t.tessellate({ ...r0(), edges: false });
    assert.equal(fake.calls, 1);
    assert.ok(!('edges' in without) && !('edgePositions' in without));
    assert.deepEqual(without, (({ edges: _e, edgePositions: _p, ...rest }) => rest)(withEdges));
    // Meshed without edges first: a request with them is meshed again, and the new entry answers both.
    await t.tessellate({ ...r0(1), edges: false });
    const again = await t.tessellate(r0(1));
    assert.equal(fake.calls, 3);
    assert.ok(again.edges);
    assert.ok(!('edges' in await t.tessellate({ ...r0(1), edges: false })));
    assert.ok((await t.tessellate(r0(1))).edges);
    assert.equal(fake.calls, 3);
  });

test('a result asked for measures answers a request for them even without any (nothing to measure)', async () => {
  const fake = new Fake();
  const t = new CachedTessellator(fake, new MemoryStore());
  const first = await t.tessellate({ ...r0(), data: new Uint8Array([6]), measures: true });
  assert.equal(first.measures, undefined);
  await t.tessellate({ ...r0(), data: new Uint8Array([6]), measures: true });
  assert.equal(fake.calls, 1);
});

test('a store holding an older format\'s entries is cleared on first use, once; one without them is kept',
  async () => {
    for (const kind of ['memory', 'file'] as const) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tess-cache-format-'));
      try {
        const make = () => kind === 'memory' ? shared : new FileStore({ dir });
        const shared = new MemoryStore();
        let store: CacheStore = make();
        // Another backend's entry of this format, and one of format 3 (lower case, no tag).
        const other = await cacheKey({ ...info, name: 'other' }, r0());
        await store.set(other, new Uint8Array(4));
        const fake = new Fake();
        await new CachedTessellator(fake, store, { keepOtherVersions: true }).tessellate(r0());
        assert.ok(await store.get(other), 'kept: nothing old');
        await store.set('fake_0123456789ab_' + 'c'.repeat(64), new Uint8Array(4));
        store = make();
        const t = new CachedTessellator(fake, store, { keepOtherVersions: true });
        await t.tessellate(r0(1));
        assert.equal(await store.get(other), undefined, 'cleared');
        assert.equal(await store.get(await cacheKey(fake.info, r0())), undefined, 'cleared');
        assert.equal(await store.size(), (await store.get(await cacheKey(fake.info, r0(1))))!.length,
          'only what was written since');
        // Once per tessellator: an old entry put back later stays until the next one.
        await store.set('fake_old', new Uint8Array(4));
        await t.tessellate(r0(2));
        assert.ok(await store.get('fake_old'));
        await new CachedTessellator(fake, make()).tessellate(r0(2));
        assert.equal(await make().get('fake_old'), undefined);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

test('an entry stored under format 6\'s key (not compressed) is never served: the store is cleared, the backend '
  + 'asked', async () => {
    const store = new MemoryStore();
    const fake = new Fake();
    const now = await cacheKey(fake.info, r0());
    const old = now.replace(/^F7_/, 'F6_');
    assert.notEqual(old, now);
    // (A well-formed entry, so only its key keeps it from being read.)
    await store.set(old, encodeEntry({ at: 1, result: result(true), edges: true, measures: true }));
    // (Nor would its bytes read as this format's: uncompressed.)
    await assert.rejects(unpackEntry(encodeEntry({ at: 1, result: result(true), edges: true, measures: true })));
    await new CachedTessellator(fake, store).tessellate(r0());
    assert.equal(fake.calls, 1);
    assert.equal(await store.get(old), undefined);
    assert.ok(await store.get(now));
  });

test('a result without measures doesn\'t answer a request for them; one with them answers both kinds', async () => {
  const fake = new Fake();
  const t = new CachedTessellator(fake, new MemoryStore());
  await t.tessellate(r0());
  await t.tessellate(r0());
  assert.equal(fake.calls, 1);
  const m = await t.tessellate({ ...r0(), measures: true });
  assert.equal(fake.calls, 2);
  assert.equal(m.measures?.length, 2);
  // Now stored with measures: answers either kind.
  assert.equal((await t.tessellate({ ...r0(), measures: true })).measures?.length, 2);
  assert.equal((await t.tessellate(r0())).measures?.length, 2);
  assert.equal(fake.calls, 2);
  // A cached failure answers a request for measures as it would any other.
  await t.tessellate({ ...req, data: new Uint8Array([3]) }).catch(() => {});
  await t.tessellate({ ...req, data: new Uint8Array([3]), measures: true }).catch(() => {});
  assert.equal(fake.calls, 3);
});

test('a repeated request is answered from the store, and a different one by the backend', async () => {
  const fake = new Fake();
  const t = new CachedTessellator(fake, new MemoryStore());
  await t.init({ a: 1 });
  assert.deepEqual(fake.initOpts, { a: 1 });
  assert.equal(t.info, fake.info);
  assert.equal(t.memoryBytes?.(), 42);
  const a = await t.tessellate(r0());
  const b = await t.tessellate(r0());
  assert.equal(fake.calls, 1);
  assert.deepEqual(b, a);
  assert.notEqual(b.positions, a.positions);
  await t.tessellate({ ...r0(), linearDeflection: 0.2 });
  await t.tessellate(r0(9));
  assert.equal(fake.calls, 3);
  // A new backend version (a rebuilt module) misses.
  fake.info.version = '2';
  await t.tessellate(r0());
  assert.equal(fake.calls, 4);
  assert.deepEqual(t.stats(), { hits: 1, failureHits: 0, misses: 4, errors: 0 });
  t.dispose();
  assert.ok(fake.disposed);
  const plain: Tessellator = { info, init: async () => {}, tessellate: (q) => fake.tessellate(q), dispose: () => {} };
  assert.equal(new CachedTessellator(plain, new MemoryStore()).memoryBytes, undefined);
});

const data = (...d: number[]) => ({ ...req, data: new Uint8Array(d) });
const cachedNote = /^a cached failure from \d{4}-\d\d-\d\dT[\d:.]+Z; retryFailures retries it$/;

test("failures are cached: error results, TessellationErrors and traps, each said to be cached; other throws aren't",
  async () => {
  const fake = new Fake();
  const store = new MemoryStore();
  const t = new CachedTessellator(fake, store);
  const first = await t.tessellate(data(1));
  assert.deepEqual(first.diagnostics, [{ severity: 'error', message: 'panicked' }]);
  const again = await t.tessellate(data(1));
  assert.equal(fake.calls, 1);
  assert.deepEqual(again.diagnostics.slice(0, 1), first.diagnostics);
  assert.equal(again.diagnostics.length, 2);
  assert.equal(again.diagnostics[1]!.severity, 'info');
  assert.match(again.diagnostics[1]!.message, cachedNote);
  assert.deepEqual({ ...again, diagnostics: first.diagnostics }, first);
  for (const [mode, message] of [[3, 'bad part'], [4, 'RuntimeError: unreachable']] as const) {
    await assert.rejects(t.tessellate(data(mode)),
      (e) => (e as Error).message === (mode === 3 ? 'bad part' : 'unreachable'));
    const calls: number = fake.calls;
    await assert.rejects(t.tessellate(data(mode)), (e) => e instanceof TessellationError && e.timeoutMs === undefined
      && e.message.startsWith(`${message} (a cached failure from `) && e.message.endsWith(
        '; retryFailures retries it)'));
    assert.equal(fake.calls, calls);
  }
  for (let i = 0; i < 2; i++) await assert.rejects(t.tessellate(data(2)), /^Error: boom$/);
  assert.equal(fake.calls, 5);
  // A success read back carries no note, nor does a part only some of whose faces failed (not a failure).
  await t.tessellate(data(0));
  assert.deepEqual((await t.tessellate(data(0))).diagnostics, [{ severity: 'info', message: 'call 6' }]);
  // Asked for edges once it's stored without them, it's meshed again, as a success is.
  await t.tessellate({ ...data(7), edges: false });
  assert.deepEqual((await t.tessellate({ ...data(7), edges: false })).diagnostics,
    [{ severity: 'error', message: '1 faces failed to mesh' }]);
  assert.ok((await t.tessellate(data(7))).edges);
  assert.equal(fake.calls, 8);
  assert.deepEqual(t.stats(), { hits: 5, failureHits: 3, misses: 8, errors: 0 });
});

test('retryFailures sends cached failures to the backend again, and caches what it answers', async () => {
  const fake = new Fake();
  const store = new MemoryStore();
  await new CachedTessellator(fake, store).tessellate(data(1));
  await assert.rejects(new CachedTessellator(fake, store).tessellate(data(3)));
  await new CachedTessellator(fake, store).tessellate(data(0));
  const t = new CachedTessellator(fake, store, { retryFailures: true });
  assert.deepEqual((await t.tessellate(data(1))).diagnostics, [{ severity: 'error', message: 'panicked' }]);
  await assert.rejects(t.tessellate(data(3)), (e) => (e as Error).message === 'bad part');
  // Successes still come from the store.
  await t.tessellate(data(0));
  assert.equal(fake.calls, 5);
  assert.deepEqual(t.stats(), { hits: 1, failureHits: 0, misses: 2, errors: 0 });
  // The new answers replaced the old ones.
  const at = async (d: number) => (await unpackEntry((await store.get(await cacheKey(fake.info, data(d))))!)).at;
  const [a1, a3] = [await at(1), await at(3)];
  await new Promise((r) => setTimeout(r, 5));
  await new CachedTessellator(fake, store, { retryFailures: true }).tessellate(data(1));
  await assert.rejects(new CachedTessellator(fake, store, { retryFailures: true }).tessellate(data(3)));
  assert.ok((await at(1)) > a1 && (await at(3)) > a3);
  assert.equal(fake.calls, 7);
});

test('a timeout is never cached: each request tries again, and an entry of one stored before is ignored', async () => {
  const fake = new Fake();
  const store = new MemoryStore();
  fake.timeoutMs = 50;
  const t = new CachedTessellator(fake, store);
  assert.equal(t.timeoutMs, 50);
  for (let i = 1; i <= 3; i++) {
    await assert.rejects(t.tessellate(data(5, 5)),
      (e) => e instanceof TessellationError && e.timeoutMs === 50 && e.message === 'timed out');
    assert.equal(fake.calls, i);
  }
  assert.equal(await store.get(await cacheKey(fake.info, data(5, 5))), undefined);
  // An entry of a timeout (as stored before) answers nothing: the backend's answer replaces it.
  await store.set(await cacheKey(fake.info, data(0)), await packEntry({ at: 1, thrown: { message: 'timed out',
    timeoutMs: 50 } }));
  await t.tessellate(data(0));
  assert.equal(fake.calls, 4);
  assert.ok('result' in (await unpackEntry((await store.get(await cacheKey(fake.info, data(0))))!)));
  assert.deepEqual(t.stats(), { hits: 0, failureHits: 0, misses: 4, errors: 0 });
});

test('a store with maxBytes 0 disables caching: no key computed, nothing stored', async () => {
  const fake = new Fake();
  let touched = 0;
  const store: CacheStore = {
    maxBytes: 0,
    get: async () => { touched++; return undefined; }, has: async () => { touched++; return false; },
    set: async () => { touched++; },
    delete: async () => { touched++; }, deleteWhere: async () => { touched++; }, clear: async () => {},
    size: async () => 0,
  };
  const t = new CachedTessellator(fake, store);
  // A backend whose info throws would fail the key; with caching off it's never read.
  Object.defineProperty(fake, 'info', { get: () => { throw new Error('info read'); } });
  await t.tessellate(r0());
  await t.tessellate(r0());
  assert.equal(fake.calls, 2);
  assert.equal(await t.holds(r0()), false);
  assert.equal(touched, 0);
  assert.deepEqual(t.stats(), { hits: 0, failureHits: 0, misses: 0, errors: 0 });
});

test("the store's failures are answered by the backend, and a corrupt entry is deleted", async () => {
  const fake = new Fake();
  const mem = new MemoryStore();
  let failGet = false, failSet = false;
  const store: CacheStore = {
    maxBytes: mem.maxBytes,
    get: (k) => (failGet ? Promise.reject(new Error('read')) : mem.get(k)),
    has: (k) => (failGet ? Promise.reject(new Error('read')) : mem.has(k)),
    set: (k, v) => (failSet ? Promise.reject(new Error('write')) : mem.set(k, v)),
    delete: (k) => mem.delete(k), deleteWhere: (d) => mem.deleteWhere(d), clear: () => mem.clear(),
    size: () => mem.size(),
  };
  const t = new CachedTessellator(fake, store);
  // (holds failing: not held, counted.)
  failGet = true;
  assert.deepEqual([await t.holds(r0()), t.stats().errors], [false, 1]);
  failGet = false;
  failSet = true;
  await t.tessellate(r0());
  failSet = false;
  assert.equal(await mem.size(), 0);
  await t.tessellate(r0());
  failGet = true;
  await t.tessellate(r0());
  failGet = false;
  assert.equal(fake.calls, 3);
  const key = await cacheKey(fake.info, r0());
  await mem.set(key, new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));
  const r = await t.tessellate(r0());
  assert.equal(r.diagnostics[0]!.message, 'call 4');
  // The corrupt entry was replaced by the backend's result.
  assert.equal(resultOf(await unpackEntry((await mem.get(key))!)).diagnostics[0]!.message, 'call 4');
  // (The holds failure, the set's, the get's, the corrupt entry's.)
  assert.deepEqual(t.stats(), { hits: 0, failureHits: 0, misses: 4, errors: 4 });
  // Deleted, not just overwritten: with writes failing, nothing is left under the key.
  await mem.set(key, new Uint8Array(8));
  failSet = true;
  await t.tessellate(r0());
  assert.equal(await mem.get(key), undefined);
});

test("a backend's other versions are deleted when a version is first seen, once; other backends' entries stay",
  async () => {
  const store = new MemoryStore();
  let pruning = 0;
  const counted: CacheStore = {
    ...Object.fromEntries((['get', 'set', 'delete', 'clear', 'size'] as const).map(
    (m) => [m, (...a: unknown[]) => (store[m] as (...x: unknown[]) => unknown)(...a)])) as unknown as CacheStore,
    maxBytes: store.maxBytes, deleteWhere: (d) => (pruning++, store.deleteWhere(d)) };
  const v1 = new Fake(), other = new Fake();
  other.info.name = 'other';
  await new CachedTessellator(v1, counted).tessellate(r0(1));
  await new CachedTessellator(v1, counted).tessellate(r0(2));
  await new CachedTessellator(other, counted).tessellate(r0(1));
  // Keys of a backend whose name starts with another's aren't the other's.
  const longer = new Fake();
  longer.info.name = 'fakeish';
  await new CachedTessellator(longer, counted).tessellate(r0(1));
  const [k1, k2, ko, kl] = await Promise.all(
    [cacheKey(v1.info, r0(1)), cacheKey(v1.info, r0(2)), cacheKey(other.info, r0(1)), cacheKey(longer.info, r0(1))]);
  const has = async (k: string) => (await store.get(k)) !== undefined;
  const v2 = new Fake();
  v2.info.version = '2';
  await new CachedTessellator(v2, counted, { keepOtherVersions: true }).tessellate(r0(1));
  assert.ok((await has(k1)) && (await has(k2)));
  pruning = 0;
  const t = new CachedTessellator(v2, counted);
  await Promise.all([t.tessellate(r0(1)), t.tessellate(r0(3))]);
  await t.tessellate(r0(1));
  // (One more for the sweep for older formats.)
  assert.equal(pruning, 2);
  assert.ok(!(await has(k1)) && !(await has(k2)));
  assert.ok((await has(ko)) && (await has(kl)) && (await has(await cacheKey(v2.info, r0(1)))) && (
    await has(await cacheKey(v2.info, r0(3)))));
  assert.deepEqual(t.stats(), { hits: 2, failureHits: 0, misses: 1, errors: 0 });
  // Back to version 1 in the same tessellator: version 2's entries go.
  v2.info.version = '1';
  await t.tessellate(r0(1));
  assert.equal(pruning, 3);
  assert.ok(!(await has(await cacheKey({ ...v2.info, version: '2' }, r0(3)))));
  // A failure to delete is counted, and the request still answered.
  const failing: CacheStore = { ...counted, deleteWhere: () => Promise.reject(new Error('no')) };
  const f = new CachedTessellator(v2, failing);
  assert.equal((await f.tessellate(r0(1))).diagnostics[0]!.severity, 'info');
  assert.deepEqual(f.stats(), { hits: 1, failureHits: 0, misses: 0, errors: 2 });
});

const bytes = (n: number, fill = 0) => new Uint8Array(n).fill(fill);

test('the memory store evicts the least recently used beyond maxBytes, and skips values larger than that', async () => {
  const s = new MemoryStore(10);
  await s.set('a', bytes(4, 1));
  await s.set('b', bytes(4, 2));
  assert.deepEqual(await s.get('a'), bytes(4, 1));
  await s.set('c', bytes(4, 3));
  assert.equal(await s.get('b'), undefined);
  assert.ok(await s.get('a') && await s.get('c'));
  assert.equal(await s.size(), 8);
  await s.set('a', bytes(2));
  assert.equal(await s.size(), 6);
  await s.set('big', bytes(11));
  assert.equal(await s.get('big'), undefined);
  assert.equal(await s.size(), 6);
  await s.set('d', bytes(4));
  assert.ok(await s.get('c'));
  assert.equal(await s.size(), 10);
  await s.set('e', bytes(1));
  assert.equal(await s.get('a'), undefined);
  assert.equal(await s.size(), 9);
  await s.delete('c');
  assert.equal(await s.size(), 5);
  await s.set('dx', bytes(1));
  await s.deleteWhere((k) => k.startsWith('d'));
  assert.equal(await s.size(), 1);
  assert.ok(await s.get('e'));
  await s.set('d', bytes(4));
  await s.clear();
  assert.equal(await s.size(), 0);
  assert.equal(await s.get('d'), undefined);
  assert.equal(new MemoryStore().maxBytes, 256 * 2 ** 20);
});

test('a cache hit answers as the miss did, defects included: the fallback chooses the same', async () => {
  const model = cube().finish();
  const sound = (): TessellationResult => ({ ...quads(model), oracle: oracleMeasures(model) });
  // The primary kept face 23 past its limits: the per-face fallback takes the fallback's mesh of it.
  const kept = (): TessellationResult => ({ ...sound(),
    defects: [{ entityId: 23, pastLimits: true, what: '20 triangles turned' }] });
  const backend = (name: string, answer: () => TessellationResult) => {
    const t = { calls: 0, info: { ...info, name }, init: async () => {}, dispose: () => {},
      tessellate: async () => (t.calls++, answer()) };
    return t;
  };
  const a = backend('a', kept), b = backend('b', sound);
  const t = new FallbackTessellator(new CachedTessellator(a, new MemoryStore()), b);
  await t.init();
  const req: TessellationRequest = { format: 'cad-brep', data: new Uint8Array(model.buffer), linearDeflection: 0.01,
    angularDeflection: 0.5 };
  const miss = await t.tessellate(req), hit = await t.tessellate(req);
  assert.equal(a.calls, 1);
  assert.match(miss.backend!, /with 1 face by b/);
  assert.equal(hit.backend, miss.backend);
  assert.deepEqual(hit.faces, miss.faces);
  assert.deepEqual(hit.diagnostics, miss.diagnostics);
});

test('triage records kept with their measuring\'s version: an entry without them, or of another version, doesn\'t '
  + 'answer a request for them', async () => {
  const fake = new Fake();
  const store = new MemoryStore();
  const t = new CachedTessellator(fake, store);
  // Meshed without records: a request for them is meshed again; its entry then answers both kinds.
  assert.equal((await t.tessellate(r0())).records, undefined);
  const first = await t.tessellate({ ...r0(), records: true });
  assert.equal(fake.calls, 2);
  assert.ok(first.records && first.records.entityId.length === 2);
  const again = await t.tessellate({ ...r0(), records: true });
  assert.equal(fake.calls, 2);
  assert.deepEqual(again.records, first.records);
  assert.equal(again.records!.partSize, 3);
  assert.ok(Number.isNaN(again.records!.expected[0]));
  await t.tessellate(r0());
  assert.equal(fake.calls, 2);
  // An entry of another records version: measured again.
  const key = await cacheKey(fake.info, r0());
  const entry = (await unpackEntry((await store.get(key))!)) as { records?: number };
  assert.equal(entry.records, RECORDS_VERSION);
  await store.set(key, await packEntry({ ...(entry as CacheEntry & object), records: RECORDS_VERSION - 1 } as
    CacheEntry));
  await t.tessellate({ ...r0(), records: true });
  assert.equal(fake.calls, 3);
});

