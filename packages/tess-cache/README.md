# @ncotb/tess-cache

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

Caches kerne tessellation results per part, in memory, in a directory (Node) or in IndexedDB (browsers).

## Install

```sh
npm install @ncotb/tess-cache
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Usage

A `Tessellator` in front of another that keeps its results, keyed by a SHA-256 of the backend's name and version (which includes its module's hash, and the STEP writer's version behind a `StepTessellator`), the request (with the memory budget it's meshed under, a request's or the one the backend's init set: `TessellatorInfo.memoryBudget`) and the payload (a part's model): a part asked for again, with the same deflections, is answered from the store. Whether a request asks for edges or measures isn't in the key: a result asked for them also answers requests without them (edges taken off), and one asked without them is meshed again for a request with them. Entries are stored compressed (deflate-raw, lossless: `packEntry`, `unpackEntry`). `storageLimit(handheld)` is a browser store's limit by the storage the browser grants (5 % of the quota, 256 MiB to 1 GiB, 256 MiB on phones and tablets). A store holding entries of an older cache format is cleared when a `CachedTessellator` first uses it. Stores: `MemoryStore(maxBytes)`, `FileStore({dir, maxBytes})` (Node; a directory, so it survives the process) and `IndexedDbStore({name, maxBytes})` (browsers; `tess-cache/browser` names the browser entry for type checking under Node), each within its maximum size by GreedyDual-Size-Frequency (tess-cache's `Gdsf`: each entry ranked by its uses times its cost, the request's time, per byte, aged; the least evicted), 0 disabling it. `CachedTessellator.holds(req)` says whether the store has a request's key (`tessellateScene`'s `order: 'cached'` sends such parts first).

The examples use `assembly.stp`, a STEP assembly; the numbers in their comments are from `as1-oc-214-mat.stp` (kerne's test corpus: [gkv311's OCCT dataset](https://github.com/gkv311/opencascade-dataset)).

```ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { tessellateScene } from '@ncotb/cad-scene';
import { importStep } from '@ncotb/step-import';
import { CachedTessellator, FileStore } from '@ncotb/tess-cache';
import { WorkerTessellator } from '@ncotb/tess-workers';

const { scene } = await importStep(fs.readFileSync('assembly.stp'));
const pool = new WorkerTessellator(
  { backend: { module: import.meta.resolve('@ncotb/kerne-occt'), export: 'OcctTessellator' } });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tess-cache-'));
const tess = new CachedTessellator(pool, new FileStore({ dir, maxBytes: 256 * 2 ** 20 }));
await tess.init();
for (const run of [1, 2]) {
  await tessellateScene(scene, tess, { linearDeflection: 0.1, angularDeflection: 0.5, concurrency: 4 });
  console.log(tess.stats());         // run 1: { hits: 0, failureHits: 0, misses: 5, errors: 0 }; run 2: 5 hits
}
tess.dispose();
```

Failures are cached too (failed parts' results, an error and no triangles, as cad-scene's `failedPart` says; and backend traps), timeouts not: how long a part takes depends on the machine and its load; `retryFailures: true` sends them to the backend again. The first time a cache sees a backend version, it deletes that backend's entries for other versions, which would never be read again (`keepOtherVersions: true` keeps them); other backends' entries are kept. A store's failures never fail a request: the backend answers instead, and `stats().errors` counts them. A miss costs nothing measurable, a hit about 0.4 ms.

## How it keeps entries

- **Keys** start with the cache format's tag (`FORMAT_TAG`): a store holding any key without it is cleared on first use, files and IndexedDB alike.
- **What an entry keeps:** every field of the result cad-scene's fallback and `tessellateScene` read: its triangles, edges, measures, the area oracle's areas, the defects a backend kept faces with (which the per-face fallback chooses by, so a hit chooses as its miss did), the chooser's `backend`, and, with a request for them, the triage records with the version of their measuring (`RECORDS_VERSION`; an entry without them or of another version is meshed again for such a request). An entry records whether its request asked for edges and measures, and answers a request asking for no more; a request that asked for measures and got none (a part without faces) still answers, so such parts aren't meshed again each time.
- **Failures:** failed parts' results and out-of-memory traps are cached; timeouts and a worker's exit aren't (they depend on the machine and its load).
- **Eviction:** GreedyDual-Size-Frequency (`evict.ts`, `Gdsf`, shared by the three stores): H = L + uses x cost / size, set when an entry is stored or used, the least H evicted (ties the least recently used) and L raised to it; cost the miss's time in `CachedTessellator` (a failure's too), an entry stored without one its size. Each entry's standing (cost, uses, H) is kept with it (IndexedDB in its meta record, the file store in `<key>.gd` beside it), so a reopened store, or another process's or page's, takes them as they were.
- **Compression:** `encodeEntry`'s bytes deflate-raw through `CompressionStream` (lossless; Node's and browsers' alike), about half the size; bytes that don't unpack are a corrupt entry, deleted and meshed again.
- **`holds(req)`:** each store's `has(key)` reads no entry and marks nothing used (IndexedDB a key in its meta store, the file store the file's existence); `FallbackTessellator.holds` is its primary's.
- **Limits:** browsers: `storageLimit(handheld)`, `STORAGE_FRACTION` (5 %) of `navigator.storage.estimate()`'s quota, at least `STORAGE_FLOOR` (256 MiB), at most `STORAGE_CAP` (1 GiB) or on phones and tablets `STORAGE_CAP_HANDHELD` (256 MiB), the floor where there's no estimate. Node's file store takes an explicit limit (`stepconv --cache-size`, 1 GiB by default), as Node has no quota.

## More

The [kerne README](https://github.com/ncotb/kerne#readme) has the architecture, the tools and the other packages. Notes for working on this package (the cache's decisions and the eviction simulation behind them): [`docs/dev-notes.md`](https://github.com/ncotb/kerne/blob/main/packages/tess-cache/docs/dev-notes.md), in the repository.

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/tess-cache.
