// The viewer's tessellation worker: tess-workers' Web Worker side with the backends imported here, statically, so
// that Vite bundles them (and their WebAssembly) into the build; the pool names them by these keys. cad-heal too, for
// its healJob (model-load.ts heals parts in these workers), and cad-scene for its tidyJob (the fallback's tidying of a
// part, tessellation.ts's poolTidier).

import './dispose-symbols.ts';
import * as occt from 'tess-occt';
import * as smlib from 'tess-smlib';
import * as cadio from 'tess-cadio';
import * as heal from 'cad-heal';
import * as scene from 'cad-scene';
import { serveWebWorker } from 'tess-workers/web-worker';

serveWebWorker({ 'tess-occt': occt, 'tess-smlib': smlib, 'tess-cadio': cadio, 'cad-heal': heal, 'cad-scene': scene });
