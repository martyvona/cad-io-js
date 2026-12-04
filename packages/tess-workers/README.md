# @ncotb/tess-workers

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

Runs a kerne tessellation backend in a pool of workers (worker_threads in Node, Web Workers in browsers), with a timeout and instance recycling.

## Install

```sh
npm install @ncotb/tess-workers
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Usage

Any backend in a pool of workers: `worker_threads` in Node, module Web Workers in browsers (the package's export conditions choose). Each worker loads the backend from `backend.module` (a URL or resolvable specifier) and `backend.export` (the class name), with `backend.options` passed to its `init`. A request that takes longer than `timeoutMs` terminates its worker and fails with a `TessellationError`; the part fails alone, and a fresh worker takes its place. A backend that reports progress (`tessellate(req, onProgress)`, a `TessellationProgress`: a message and, where it can say, the face it's on and how many of the round's faces are done; tess-kerne does, throttled to one report per 100 ms) has its last report passed to the caller's `onProgress` and named in the timeout's message (`... timed out after 120000 ms (last: face #812 (row 40), split round 2, 3 of 9 faces done)`). `cpuTimeoutMs` limits a request by its worker thread's CPU time instead (none in browsers), so a loaded host doesn't change which parts time out: it's checked at each progress report (the worker's `process.threadCpuUsage`) and every `cpuPollMs` (default 1 s) from outside the worker (Node's `Worker#cpuUsage`), so a long step that reports nothing is stopped too, by at most about a poll past the limit; `timeoutMs` stays the backstop for a worker that waits rather than computes, and for browsers (set it to a multiple). `timesOf(result)` gives a result's wall time from its start in a worker and its CPU time. Workers are also replaced after a backend trap, after `maxPartsPerWorker` parts, or when the backend's memory grows beyond `maxMemoryBytes` (WebAssembly memory never shrinks). Defaults: cores - 1 workers, 120 s timeout, recycling above 256 MiB, no limit on parts. The same workers run jobs: `run(job, input, { onProgress, timeoutMs })` calls the function `job.export` of `job.module` on `input` (structured-clonable) in a worker, queued with the tessellation requests, resolving to its output (its typed arrays' buffers transferred); progress is the job's messages; no timeout unless given (`timeoutMs` on wall time, `cpuTimeoutMs` on the worker thread's CPU time, checked at each progress message the job sends and every `cpuPollMs`, so only on hosts that give thread CPU time); a job that throws rejects with its message and its worker is replaced. A pool made without `backend` only runs jobs (its `info` is `NO_BACKEND`). cad-heal's `healJob` heals a part this way (step-import's `heal`).

The examples use `assembly.stp`, a STEP assembly; the numbers in their comments are from `as1-oc-214-mat.stp` (kerne's test corpus: [gkv311's OCCT dataset](https://github.com/gkv311/opencascade-dataset)).

```ts
import fs from 'node:fs';
import { tessellateScene } from '@ncotb/cad-scene';
import { importStep } from '@ncotb/step-import';
import { WorkerTessellator } from '@ncotb/tess-workers';

const { scene } = await importStep(fs.readFileSync('assembly.stp'));
const pool = new WorkerTessellator({
  backend: { module: import.meta.resolve('@ncotb/kerne-occt'), export: 'OcctTessellator' },
  workers: 4, timeoutMs: 30_000, maxMemoryBytes: 512 * 2 ** 20,
});
await pool.init();                   // starts the workers, each loading the backend
const { meshes } = await tessellateScene(scene, pool,
  { linearDeflection: 0.1, angularDeflection: 0.5, concurrency: 4 });   // as many in flight as there are workers
pool.dispose();                      // terminates the workers
```

In a browser, the backend's module is fetched by each worker, and the pool's results' buffers are transferred, not copied. A bundled application (the viewer, with Vite) can't have its workers import a backend by a URL known only at run time: it gives the pool its own worker entry instead, which imports the backends statically and passes them to `serveWebWorker` (from `tess-workers/web-worker`), and spawns it with `webWorkerHandle(new Worker(new URL('./tess-worker.ts', import.meta.url), { type: 'module' }))` and `PoolTessellator` (from `tess-workers/browser`); `backend.module` then names one of the modules it passed (see kerne-gui's [`src/tess-worker.ts`](https://github.com/ncotb/kerne/blob/main/packages/kerne-gui/src/tess-worker.ts)).

## Limits

- **Timeouts:** 120 s by default (`DEFAULT_TIMEOUT_MS`, exported here, which `stepconv` and the viewer use too). The slowest parts in kerne's test corpus take about a minute with OCCT at the medium profile, so slower machines or finer settings may time them out; `cpuTimeoutMs` makes the limit independent of the host's load where there's thread CPU time (Node).
- **Workers:** cores - 1 by default; each backend's module single-threaded, one per worker, the pool giving the parallelism.
- **Memory:** a worker is replaced when its backend's memory passes `maxMemoryBytes` (default 256 MiB; a restart costs about 250 ms), as WebAssembly memory never shrinks.

## More

The [kerne README](https://github.com/ncotb/kerne#readme) has the architecture, the tools and the other packages. Notes for working on this package (threads inside a module and SharedArrayBuffer, decided for when they come): [`docs/dev-notes.md`](https://github.com/ncotb/kerne/blob/main/packages/tess-workers/docs/dev-notes.md), in the repository.

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/tess-workers.
