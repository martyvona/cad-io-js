// Phase 3 step 4: the tessellation cache over the parts of 31 corpus files (FILES: 30 assorted ones and the bicycle;
// each part whose shape representation refers to a solid-bearing item, its model as step-import reads it: 188 parts,
// FTC 08's tessellated file none), with each backend,
// single-threaded, at 0.05 file units (0.5 rad) with edges: every result through a file store (written, then read by a
// new store) and the memory store must equal the backend's own; and the time of the backend alone, of a first run
// through the file store (key, encoding, write), and of a second (key, read, decoding). Failed parts' results
// (failedPart) are cached too, and read back with a note saying so, which the comparison ignores (timeouts in a pool,
// cached and answered from the store, are tess-cache's backends.test.ts). Times are only meaningful with the CPU
// otherwise idle and not in low power mode. Usage: node corpus_checks/cache_check.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { failedPart, type TessellationRequest, type TessellationResult, type Tessellator }
  from '../packages/cad-scene/src/index.ts';
import { importStep } from '../packages/step-import/src/index.ts';
import { parseStep } from '../packages/step-parser/src/index.ts';
import { CachedTessellator, FileStore, MemoryStore } from '../packages/tess-cache/src/node.ts';
import { OcctTessellator } from '../packages/kerne-occt/src/index.ts';
import { SmlibTessellator } from '../packages/kerne-smlib/src/index.ts';
import { corpusFiles } from './corpus.ts';
import { hostLine } from '../scripts/host.ts';

console.log(await hostLine());

/** The files, by their paths in the corpus: the NIST PMI models, some of gkv311's, and the bicycle. */
const FILES = [/\/NIST-PMI-STEP-Files\/[^/]+\.stp$/, /\/trj2_as1-(id-203|tc-214)\.stp$/, /\/bug21802_as1-oc-214\.stp$/,
  /\/trj7_k1-[^/]*-214\.stp$/, /\/sp7_04-dx-242\.stp$/, /\/bug32049_sp7_10nx_242\.stp$/, /\/bug33569\.stp$/,
  /\/Median_cx-fs01_bicycle\.stp$/];
const SOLIDISH = ['MANIFOLD_SOLID_BREP', 'BREP_WITH_VOIDS', 'SHELL_BASED_SURFACE_MODEL', 'FACETED_BREP'];

/** A file's shape representations (their ids) that refer to a solid-bearing item. */
function solidReps(bytes: Uint8Array): Set<number> {
  const file = parseStep(bytes), ix = file.index;
  const types = (p: number): string[] => {
    const t = ix.typeName(p);
    if (t !== undefined) return [t];
    const inst = file.instanceAt(p);
    return 'parts' in inst ? inst.parts.map((r) => r.type) : [inst.type];
  };
  const out = new Set<number>();
  for (let p = 0; p < ix.count; p++) {
    if (!types(p).some((t) => t.endsWith('SHAPE_REPRESENTATION'))) continue;
    if (Array.from(ix.refsOf(p)).some((id) => {
      const q = ix.position(id);
      return q >= 0 && types(q).some((t) => SOLIDISH.includes(t));
    })) out.add(ix.ids[p]!);
  }
  return out;
}

/**
 * A file's parts to mesh, as model requests: those of its scene whose representation is one of solidReps' (a
 * representation that's no part of the scene, one of several of a product's say, counted as left out).
 */
let leftOut = 0;
async function requests(from: string): Promise<TessellationRequest[]> {
  const bytes = new Uint8Array(fs.readFileSync(from));
  const reps = solidReps(bytes), { scene } = await importStep(bytes);
  const parts = scene.parts.filter((p) => p.brep && reps.has(p.sources[0]?.id ?? -1));
  leftOut += reps.size - new Set(parts.map((p) => p.sources[0]!.id)).size;
  return parts.map((p) => ({ format: 'cad-brep', data: new Uint8Array(p.brep!.model.buffer), linearDeflection: 0.05,
    angularDeflection: 0.5, edges: true }));
}
const chosen = corpusFiles().filter((f) => FILES.some((re) => re.test(f)));
assert.equal(chosen.length, 31, `${chosen.length} files chosen, not 31`);
const reqs = (await Promise.all(chosen.map(requests))).flat();
/** A result read back from the cache, without the note a cached failure carries. */
const unnoted = (r: TessellationResult): TessellationResult => (
  { ...r, diagnostics: r.diagnostics.filter((d) => !/^a cached failure from /.test(d.message)) });
const payload = reqs.reduce((n, r) => n + r.data.length, 0);

async function run(t: Tessellator): Promise<{ ms: number; results: TessellationResult[] }> {
  const results: TessellationResult[] = [];
  const t0 = performance.now();
  for (const r of reqs) results.push(await t.tessellate(r));
  return { ms: performance.now() - t0, results };
}

console.log(`${reqs.length} parts of ${chosen.length} files, ${(payload / 2 ** 20).toFixed(1)} MB of payload (`
  + `${leftOut} representations left out: no part of their files' scenes)`);
for (const C of [OcctTessellator, SmlibTessellator]) {
  const backend: Tessellator = new C();
  await backend.init();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cache-check-'));
  try {
    const direct = await run(backend);
    const first = new CachedTessellator(backend, new FileStore({ dir }));
    const miss = await run(first);
    const store = new FileStore({ dir });
    const second = new CachedTessellator(backend, store);
    const hit = await run(second);
    const mem = new CachedTessellator(backend, new MemoryStore());
    await run(mem);
    const memHit = await run(mem);
    const errors = direct.results.filter(failedPart).length;
    for (const [i, r] of direct.results.entries()) {
      assert.deepEqual(miss.results[i], r, `part ${i}`);
      assert.deepEqual(unnoted(hit.results[i]!), r, `part ${i}`);
      assert.deepEqual(unnoted(memHit.results[i]!), r, `part ${i}`);
      assert.equal(hit.results[i]!.diagnostics.length - r.diagnostics.length,
        failedPart(r) ? 1 : 0);
    }
    const s = second.stats();
    assert.deepEqual(s, { hits: reqs.length, failureHits: errors, misses: 0, errors: 0 });
    console.log(`${backend.info.version}: results equal; ${errors} failed parts (cached too); `
      + `${((await store.size()) / 2 ** 20).toFixed(1)} MB stored`);
    console.log(`  backend ${(direct.ms / 1000).toFixed(2)} s; file store, first run ${(miss.ms / 1000).toFixed(2)} s, `
      + `second ${(hit.ms / 1000).toFixed(2)} s (${s.hits} hits); memory store, second `
      + `${(memHit.ms / 1000).toFixed(2)} s`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    backend.dispose();
  }
}

