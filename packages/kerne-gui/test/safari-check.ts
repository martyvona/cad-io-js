// The viewer in Safari: WebKit, the engine of every browser on iOS, which the browser check's headless Chrome isn't
// (WebKit lacked Symbol.dispose, and every part failed on iOS while Chrome passed: dispose-symbols.ts). A build (vite
// build) served as deployed, below /viewer/, by a plain static server, opened in Safari through safaridriver
// (WebDriver): the STEP assembly imported, healed and meshed in Safari's workers by each backend, the mesh cache
// (IndexedDB) answering a reload, a GLB made from it here, a pick, a screenshot, an export through the model
// worker.
// Run by hand on macOS before a deployment: node packages/kerne-gui/test/safari-check.ts   (ONLY=<check>,... runs only
// those; needs the backends built and the corpus). Safari opens a window while it runs. Once per Mac: Safari's
// Settings, Advanced, "Show features for web developers", then Developer, "Allow remote automation". On any other
// host it says it's skipped and exits 0.

import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { exportView, FallbackTessellator, meshDeflections, tessellateScene } from '@ncotb/cad-scene';
import { glb } from '@ncotb/gltf-export';
import { StepTessellator } from '@ncotb/step-export';
import { importStep } from '@ncotb/step-import';
import { KerneTessellator } from '@ncotb/tess-kerne';
import { SmlibTessellator } from '@ncotb/kerne-smlib';
import { hostLine } from '../../../scripts/host.ts';

const SAFARIDRIVER = '/usr/bin/safaridriver';
const driver = [SAFARIDRIVER, '/System/Cryptexes/App/usr/bin/safaridriver'].find((p) => fs.existsSync(p));
if (process.platform !== 'darwin' || !driver) {
  console.log(`safari check: skipped (${process.platform !== 'darwin' ? `not macOS: ${process.platform}`
    : 'no safaridriver'}); it needs macOS's Safari`);
  process.exit(0);
}

// A locked screen stops Safari's page drawing, and every check would stall: skipped, with a warning that Safari wasn't
// checked. (The session's root in the I/O registry has CGSSessionScreenIsLocked while it's locked.)
let locked = false;
try {
  locked = /<key>CGSSessionScreenIsLocked<\/key>\s*<true\/>/.test(execFileSync('ioreg', ['-n', 'Root', '-d1', '-a'],
    { encoding: 'utf8' }));
} catch { /* unknown: tried */ }
if (locked) {
  console.log('safari check: WARNING: skipped, the screen is locked (Safari stops drawing its page): Safari NOT '
    + 'checked; unlock the screen and run it again');
  process.exit(0);
}

console.log(await hostLine());
const repo = path.resolve(import.meta.dirname, '../../..');
const step = path.join(repo, 'test_corpus/third_party/gkv311-opencascade-dataset/step/as1-oc-214-mat.stp');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kerne-gui-safari-'));
const content = path.join(tmp, 'content'), dist = path.join(tmp, 'dist');
fs.mkdirSync(content);
fs.copyFileSync(step, path.join(content, 'as1.stp'));
// A GLB of the assembly, made here (tess-kerne, SMLib its fallback, as the viewer meshes).
{
  const { scene } = await importStep(fs.readFileSync(step));
  const tess = new FallbackTessellator(new StepTessellator(new KerneTessellator()),
    new StepTessellator(new SmlibTessellator()));
  await tess.init();
  await tessellateScene(scene, tess, { edges: true, target: 'rendering' });
  tess.dispose();
  fs.writeFileSync(path.join(content, 'as1.glb'), (await glb(scene, exportView(scene, meshDeflections({})))).bytes);
}

const freePort = () => new Promise<number>((resolve) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => {
    const p = (s.address() as net.AddressInfo).port;
    s.close(() => resolve(p));
  });
});

// The build, and a static server (only content types) with it at /kerne/ and the models at /content/.
const port = await freePort();
{
  const vite = path.join(repo, 'node_modules/vite/bin/vite.js');
  let out = '';
  await new Promise<void>((resolve, reject) => {
    const b = spawn(process.execPath, [vite, 'build', '--outDir', dist, '--logLevel', 'warn'],
      { cwd: path.resolve(import.meta.dirname, '..'), env: { ...process.env, VIEWER_CONTENT_ROOT: content },
        stdio: ['ignore', 'pipe', 'pipe'] });
    for (const s of [b.stdout, b.stderr]) s.on('data', (c) => { out += c; });
    b.on('exit', (c) => c === 0 ? resolve() : reject(new Error(`vite build failed: ${out}`)));
  });
}
const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json', '.md': 'text/markdown', '.pdf': 'application/pdf' };
const server = http.createServer((req, res) => {
  const url = decodeURIComponent(new URL(req.url!, 'http://x').pathname);
  const [dir, rest] = url.startsWith('/kerne/') ? [dist, url.slice('/kerne/'.length)]
    : url.startsWith('/content/') ? [content, url.slice('/content/'.length)] : [undefined, ''];
  const file = dir && path.join(dir, rest || 'index.html');
  if (!file || !file.startsWith(dir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { 'content-type': types[path.extname(file)] ?? 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${port}`;

// safaridriver, and a WebDriver session (one Safari window).
const driverPort = await freePort();
const sd: ChildProcess = spawn(driver, ['-p', String(driverPort)], { stdio: 'ignore' });
// (Each request within STALL_MS, under Node's own 300 s: a page that stops drawing, its window minimized or the screen
// asleep or locked, never goes idle, and is said so.)
const STALL_MS = 240_000;
const wd = async (method: string, at: string, body?: unknown): Promise<unknown> => {
  let r: Response;
  try {
    r = await fetch(`http://127.0.0.1:${driverPort}${at}`, { method, signal: AbortSignal.timeout(STALL_MS + 10_000),
      ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
  } catch (e) {
    throw new Error(`${at}: no answer from Safari in ${STALL_MS / 1000} s (${(e as Error).message}): its page stops `
      + 'drawing while its window is minimized or hidden, or the screen is asleep or locked; keep it in view');
  }
  const j = await r.json() as { value: unknown };
  const v = j.value as { error?: string; message?: string } | null;
  if (!r.ok || (v && typeof v === 'object' && v.error)) throw new Error(`${at}: ${v?.error}: ${v?.message}`);
  return j.value;
};
let session = '';
const finish = async (code: number) => {
  if (session) await wd('DELETE', `/session/${session}`).catch(() => {});
  sd.kill();
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(code);
};
for (let t = 0; ; t++) {
  try {
    const s = await wd('POST', '/session', { capabilities: { alwaysMatch: { browserName: 'safari' } } }) as
      { sessionId: string };
    session = s.sessionId;
    break;
  } catch (e) {
    const m = (e as Error).message;
    if (/remote automation/i.test(m)) {
      console.log(`FAIL safari: ${m}\n  Once per Mac: Safari's Settings, Advanced, "Show features for web developers", `
        + 'then Developer, "Allow remote automation".');
      await finish(1);
    }
    // (safaridriver still starting.)
    if (t > 50) throw e;
    await new Promise((r) => setTimeout(r, 200));
  }
}
await wd('POST', `/session/${session}/timeouts`, { script: STALL_MS, pageLoad: 120_000 });
await wd('POST', `/session/${session}/window/rect`, { width: 1200, height: 800 });

/** Runs `body` (an async function's body, in the page) and returns its value; a throw there fails the check. */
const run = async (body: string): Promise<unknown> => {
  const script = `const done = arguments[arguments.length - 1];
    (async () => { ${body} })().then((value) => done({ value }), (e) => done({ error: String(e?.stack ?? e) }));`;
  const r = await wd('POST', `/session/${session}/execute/async`, { args: [], script }) as
    { value?: unknown; error?: string };
  if (r.error) throw new Error(`in the page: ${r.error}`);
  return r.value;
};
/**
 * Opens the viewer with this query, waits for its report (the model loaded and meshed) and the viewer idle, the page's
 * uncaught errors and rejections collected from then on (`window.pageErrors`).
 */
const open = async (query: string) => {
  await wd('POST', `/session/${session}/url`, { url: `${origin}/kerne/${query}` });
  await run(`for (let t = 0; t < 3000 && !document.body?.dataset.report; t++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    if (!document.body?.dataset.report) throw new Error('no report: ' + document.getElementById('status')?.textContent);
    await cadViewer.ready;
    await cadViewer.idle();
    window.pageErrors = [];
    addEventListener('error', (e) => pageErrors.push(String(e.message)));
    addEventListener('unhandledrejection', (e) => pageErrors.push(String(e.reason)));`);
};
/** What a page says of its model: parts, triangles, errors (and any saying an object isn't disposable), meshing. */
const MODEL = `const m = viewer.model, d = m?.diagnostics ?? [];
  return { parts: m?.parts ?? null, triangles: viewer.stats().triangles,
    errors: d.filter((x) => x.severity === 'error').map((x) => x.message.slice(0, 200)),
    disposable: d.filter((x) => /not disposable/.test(x.message)).length,
    backend: m?.meshing?.backend ?? null, cacheRun: m?.meshing?.cacheRun ?? null,
    pageErrors: window.pageErrors ?? [] };`;
interface Model { parts: { total: number; done: number; failed: number } | null; triangles: number; errors: string[];
  disposable: number; backend: string | null; cacheRun: { backend: string; hits: number; misses: number }[] | null;
  pageErrors: string[] }

const only = process.env.ONLY?.split(',');
let failed = 0;
const check = async (name: string, body: () => Promise<string | undefined>) => {
  if (only && !only.includes(name)) return;
  const t = performance.now();
  try {
    const bad = await body();
    console.log(bad ? `FAIL ${name}: ${bad}` : `ok   ${name}`);
    if (bad) failed++;
  } catch (e) {
    console.log(`FAIL ${name}: ${(e as Error).message}`);
    failed++;
  }
  process.stderr.write(`${name}: ${((performance.now() - t) / 1000).toFixed(1)} s\n`);
};
/** Every part meshed, no error, nothing not disposable, triangles drawn, no page errors: '' if so, else why. */
const meshedWell = (m: Model, what: string) => !m.parts || m.parts.total === 0 || m.parts.failed !== 0
  || m.parts.done !== m.parts.total || m.errors.length || m.disposable || m.triangles <= 0 || m.pageErrors.length
  ? `${what}: ${JSON.stringify(m)}` : '';

// The STEP assembly healed (the default) and meshed by tess-kerne, SMLib its fallback: healing and the oracle run
// `using` (Symbol.dispose), in the page's workers.
await check('STEP healed', async () => {
  await open(`?url=${encodeURIComponent('/content/as1.stp')}&heal=1&check`);
  const m = await run(MODEL) as Model;
  return meshedWell(m, 'healed') || (!/tess-kerne/.test(m.backend ?? '') ? `the backend: ${m.backend}` : undefined);
});
// Each backend primary, healing off (the tessellators' own `using`).
await check('STEP by each backend', async () => {
  const bad: string[] = [];
  for (const backend of ['kerne', 'occt', 'smlib']) {
    await open(`?url=${encodeURIComponent('/content/as1.stp')}&heal=0&backend=${backend}&check`);
    const m = await run(MODEL) as Model;
    const w = meshedWell(m, backend);
    if (w) bad.push(w);
  }
  return bad.join('; ') || undefined;
});
// The mesh cache (IndexedDB): the same file loaded again in the page, every part answered by it.
await check('mesh cache', async () => {
  await open(`?url=${encodeURIComponent('/content/as1.stp')}&heal=1&check`);
  const first = await run(MODEL) as Model;
  await run(`await cadViewer.load('/content/as1.stp'); await cadViewer.idle();`);
  const again = await run(MODEL) as Model;
  const hits = (again.cacheRun ?? []).reduce((n, r) => n + r.hits, 0);
  return meshedWell(again, 'again') || (hits < (first.parts?.total ?? 1) ? `cache hits ${hits}: ${
    JSON.stringify(again.cacheRun)}` : undefined);
});
// A GLB (gltf-import, Draco in the import worker): its triangles drawn.
await check('GLB', async () => {
  await open(`?url=${encodeURIComponent('/content/as1.glb')}&check`);
  const m = await run(MODEL) as Model;
  return m.triangles > 0 && !m.errors.length && !m.pageErrors.length ? undefined : JSON.stringify(m);
});
// A pick in the middle of the view (the ids' pass, WebGL), a screenshot (not blank), and a GLB exported through the
// model worker (its meshes lent there and back).
await check('pick, screenshot, export', async () => {
  await open(`?url=${encodeURIComponent('/content/as1.stp')}&heal=1&check`);
  const r = await run(`cadViewer.zoomAll();
    await cadViewer.idle();
    const pick = cadViewer.pickAt(0.5, 0.5)?.path ?? null;
    const shot = cadViewer.screenshot();
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = shot; });
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    const px = g.getImageData(0, 0, c.width, c.height).data, colours = new Set();
    for (let i = 0; i < px.length && colours.size < 50; i += 4 * 97) {
      colours.add(px[i] + ',' + px[i + 1] + ',' + px[i + 2]);
    }
    const x = await viewer.exportModel({ format: 'glb', name: 'as1', edges: false, curves: false, doubleSided: false,
      unlitLines: false, keepHidden: false, extras: false, keepEmpty: false, compression: 'draco', dracoBits: 14,
      instancing: false, embed: true, colorgroup: false, assembly: false, surfaces: false, stepSchema: 'ap242',
      stepMeshes: false, unit: 'default' });
    const first = x.chunks.find((c) => typeof c !== 'string');
    return { pick, size: [img.width, img.height], colours: colours.size,
      bytes: x.chunks.reduce((n, c) => n + (typeof c === 'string' ? c.length : c.byteLength), 0),
      magic: first ? String.fromCharCode(...first.slice(0, 4)) : null,
      errors: x.diagnostics.filter((d) => d.severity === 'error').length, triangles: viewer.stats().triangles,
      pageErrors };`) as { pick: string | null; size: number[]; colours: number; bytes: number; magic: string | null;
    errors: number; triangles: number; pageErrors: string[] };
  return r.pick && r.size[0]! > 0 && r.colours > 5 && r.bytes > 1000 && r.magic === 'glTF' && !r.errors
    && r.triangles > 0 && !r.pageErrors.length ? undefined : JSON.stringify(r);
});

console.log(failed ? `${failed} failed` : 'all ok');
await finish(failed ? 1 : 0);
