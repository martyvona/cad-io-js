// The release check before publishing to npm: the staged packages (npm-stage.ts) packed, and the tarballs, not the
// workspace, installed into a scratch project that then uses them as a dependent repository would: every package's
// every export imported in Node; a consumer's TypeScript typechecked against the published declarations; the
// installed stepconv and step2json run on a STEP file (tess-kerne with kerne-smlib its fallback, healed, OCCT, each
// exporter); and a page built with Vite and @ncotb/vite that imports a STEP file and meshes it with tess-kerne and
// kerne-smlib in a worker pool, run in headless Chrome. It catches a file left out, a `.ts` path left in compiled
// code, an export or a declaration missing.
//   node scripts/npm-check.ts [--keep]   (needs the modules built, the corpus and network access for the external
//   dependencies; --keep leaves the scratch project, which it names)

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { stage } from './npm-stage.ts';
import { defaultChrome, launchChrome } from '../packages/kerne-gui/server/headless.ts';

const repo = path.resolve(import.meta.dirname, '..');
const STEP = path.join(repo, 'test_corpus/third_party/gkv311-opencascade-dataset/step/as1-oc-214-mat.stp');
if (!fs.existsSync(STEP)) throw new Error(`no ${STEP}: test_corpus/third_party/pull.sh`);
const keep = process.argv.includes('--keep');

const failures: string[] = [];
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
};
const run = (cmd: string, args: string[], cwd: string, input?: string) => spawnSync(cmd, args,
  { cwd, encoding: 'utf8', maxBuffer: 2 ** 30, ...(input === undefined ? {} : { input }) });

// The packages, packed.
const staged = stage();
const tarballs = path.join(repo, '.npm/tarballs');
fs.rmSync(tarballs, { recursive: true, force: true });
fs.mkdirSync(tarballs);
for (const dir of staged) execFileSync('npm', ['pack', dir, '--pack-destination', tarballs, '--silent'],
  { stdio: ['ignore', 'ignore', 'inherit'] });
const packed = fs.readdirSync(tarballs).map((f) => path.join(tarballs, f));
check(packed.length === staged.length, `${packed.length} packages packed`);

// The scratch project: the tarballs and what a page needs to be built.
const app = fs.mkdtempSync(path.join(os.tmpdir(), 'kerne-npm-check-'));
fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'kerne-npm-check', private: true,
  type: 'module' }, null, 2));
const versions = (JSON.parse(fs.readFileSync(path.join(repo, 'packages/kerne-gui/package.json'), 'utf8')) as
  { dependencies: Record<string, string>; devDependencies: Record<string, string> });
const install = run('npm', ['install', '--no-audit', '--no-fund', ...packed, `vite@${versions.dependencies.vite}`,
  `vite-plugin-pwa@${versions.dependencies['vite-plugin-pwa']}`, `@types/node@24`], app);
check(install.status === 0, `installed into ${app}${install.status ? `: ${install.stderr.slice(-2000)}` : ''}`);
if (install.status) finish();

// Every export of every package, in Node (but kerne-gui's, a page's code for Vite, and the preset's, Vite's).
const pkgs = staged.map((d) => JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8')) as
  { name: string; exports?: Record<string, unknown>; bin?: Record<string, string> });
const specifiers = pkgs.filter((p) => p.name !== '@ncotb/kerne-gui').flatMap((p) =>
  Object.keys(p.exports ?? {}).filter((k) => !k.includes('*')).map((k) => p.name + k.slice(1)));
fs.writeFileSync(path.join(app, 'imports.mjs'), `const specs = ${JSON.stringify(specifiers)};
const bad = [];
for (const s of specs) { try { const m = await import(s); if (!Object.keys(m).length) bad.push(s + ': empty'); }
  catch (e) { bad.push(s + ': ' + e.message); } }
console.log(JSON.stringify(bad));`);
const imported = run(process.execPath, ['imports.mjs'], app);
check(imported.status === 0 && imported.stdout.trim() === '[]', `${specifiers.length} exports imported in Node${
  imported.status === 0 && imported.stdout.trim() === '[]' ? '' : `: ${imported.stdout}${imported.stderr}`}`);

// Every declaration map leads to its source in the installed package (a dependent's "go to definition").
const installed = path.join(app, 'node_modules/@ncotb');
let maps = 0;
const lost: string[] = [];
for (const d of fs.readdirSync(installed)) {
  for (const f of fs.readdirSync(path.join(installed, d), { recursive: true }) as string[]) {
    if (!f.endsWith('.d.ts.map')) continue;
    maps++;
    const map = JSON.parse(fs.readFileSync(path.join(installed, d, f), 'utf8')) as { sources: string[] };
    for (const s of map.sources) {
      if (!fs.existsSync(path.resolve(path.dirname(path.join(installed, d, f)), s))) lost.push(`${d}/${f}: ${s}`);
    }
  }
}
check(maps > 100 && !lost.length, `${maps} declaration maps lead to their sources${lost.length ? `: ${
  lost.slice(0, 5).join(', ')}` : ''}`);

// A consumer's TypeScript against the declarations.
fs.writeFileSync(path.join(app, 'tsconfig.json'), JSON.stringify({ compilerOptions: { target: 'es2023',
  module: 'nodenext', moduleResolution: 'nodenext', strict: true, noEmit: true, skipLibCheck: false,
  types: ['node'] }, include: ['consumer.ts'] }, null, 2));
fs.writeFileSync(path.join(app, 'consumer.ts'), `import { importStep } from '@ncotb/step-import';
import { tessellateScene, FallbackTessellator, type Scene } from '@ncotb/cad-scene';
import { WorkerTessellator } from '@ncotb/tess-workers';
import { StepTessellator } from '@ncotb/step-export';
import { glb } from '@ncotb/gltf-export';
import { KerneTessellator } from '@ncotb/tess-kerne';
export async function mesh(bytes: Uint8Array): Promise<number> {
  const { scene }: { scene: Scene } = await importStep(bytes);
  const pool = (module: string, name: string) => new StepTessellator(new WorkerTessellator({ backend:
    { module: import.meta.resolve(module), export: name }, workers: 2 }));
  const tess = new FallbackTessellator(pool('@ncotb/tess-kerne', KerneTessellator.name),
    pool('@ncotb/kerne-smlib', 'SmlibTessellator'));
  await tess.init();
  const r = await tessellateScene(scene, tess, { target: 'rendering' });
  tess.dispose();
  void glb;
  return [...r.meshes.values()].reduce((n, m) => n + m.indices.length / 3, 0);
}
`);
const tsc = run(process.execPath, [path.join(repo, 'node_modules/typescript/bin/tsc'), '-p', 'tsconfig.json'], app);
check(tsc.status === 0, `a consumer's TypeScript typechecked${tsc.status ? `: ${tsc.stdout.slice(0, 3000)}` : ''}`);

// The installed commands.
const bin = (name: string) => path.join(app, 'node_modules/.bin', name);
fs.copyFileSync(STEP, path.join(app, 'model.stp'));
for (const [args, out] of [[['model.stp', '-o', 'out.glb'], 'out.glb'], [['--heal', 'model.stp', '-o', 'out.3mf'],
  'out.3mf'], [['-b', 'occt', 'model.stp', '-o', 'out.json'], 'out.json'], [['model.stp', '-o', 'out.step'],
  'out.step']] as const) {
  const r = run(bin('stepconv'), [...args], app);
  const size = fs.existsSync(path.join(app, out)) ? fs.statSync(path.join(app, out)).size : 0;
  check(r.status === 0 && size > 1000, `stepconv ${args.join(' ')}${r.status === 0 && size > 1000 ? ''
    : `: exit ${r.status}, ${size} bytes: ${r.stderr.slice(-1500)}`}`);
}
const json = run(bin('step2json'), ['model.stp'], app);
check(json.status === 0 && /"format": ?"kerne/.test(json.stdout), `step2json${json.status === 0 ? ''
  : `: ${json.stderr.slice(-1500)}`}`);

// A page built with Vite and the preset: a STEP file imported and meshed in a worker pool, in headless Chrome.
const page = path.join(app, 'page');
fs.mkdirSync(page);
fs.copyFileSync(STEP, path.join(page, 'model.stp'));
fs.writeFileSync(path.join(page, 'index.html'),
  '<!doctype html><html><body><script type="module" src="./main.ts"></script></body></html>\n');
fs.writeFileSync(path.join(page, 'tess-worker.ts'), `import * as kerne from '@ncotb/tess-kerne';
import * as smlib from '@ncotb/kerne-smlib';
import { serveWebWorker } from '@ncotb/tess-workers/web-worker';
serveWebWorker({ '@ncotb/tess-kerne': kerne, '@ncotb/kerne-smlib': smlib });
`);
fs.writeFileSync(path.join(page, 'main.ts'), `import { importStep } from '@ncotb/step-import';
import { FallbackTessellator, tessellateScene } from '@ncotb/cad-scene';
import { PoolTessellator, webWorkerHandle } from '@ncotb/tess-workers/browser';
import { StepTessellator } from '@ncotb/step-export';
const pool = (module: string, name: string) => new StepTessellator(new PoolTessellator(() =>
  webWorkerHandle(new Worker(new URL('./tess-worker.ts', import.meta.url), { type: 'module' })),
  { backend: { module, export: name }, workers: 2 }));
try {
  const tess = new FallbackTessellator(pool('@ncotb/tess-kerne', 'KerneTessellator'),
    pool('@ncotb/kerne-smlib', 'SmlibTessellator'));
  await tess.init();
  const bytes = new Uint8Array(await (await fetch(new URL('./model.stp', location.href))).arrayBuffer());
  const { scene } = await importStep(bytes);
  const r = await tessellateScene(scene, tess, { target: 'rendering' });
  const meshes = [...r.meshes.values()];
  document.body.dataset.report = JSON.stringify({ parts: meshes.length, triangles: meshes.reduce((n, m) =>
    n + m.indices.length / 3, 0), errors: r.diagnostics.filter((d) => d.severity === 'error').length });
} catch (e) {
  document.body.dataset.report = JSON.stringify({ error: String((e as Error).stack ?? e) });
}
`);
fs.writeFileSync(path.join(page, 'vite.config.ts'), `import { defineConfig } from 'vite';
import { kerne, licenses, VITE_LICENSES } from '@ncotb/vite';
export default defineConfig({ root: import.meta.dirname, base: './',
  plugins: [...kerne(), licenses({ app: 'kerne-npm-check' })],
  build: { outDir: 'dist', emptyOutDir: true, license: { fileName: VITE_LICENSES } } });
`);
const built = run(process.execPath, [path.join(app, 'node_modules/vite/bin/vite.js'), 'build', '--logLevel', 'warn'],
  page);
const dist = path.join(page, 'dist');
check(built.status === 0 && fs.existsSync(path.join(dist, 'index.html')), `a page built with Vite and @ncotb/vite${
  built.status === 0 ? '' : `: ${built.stderr.slice(-3000)}`}`);
const licenses = fs.existsSync(path.join(dist, 'licenses.md')) ? fs.readFileSync(path.join(dist, 'licenses.md'),
  'utf8') : '';
check(licenses.includes('tess_kerne-*.wasm') && licenses.includes('NVIDIA CORPORATION'),
  'its licenses.md names the modules it bundles, with SMLib\'s license');
if (built.status === 0) {
  const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript',
    '.wasm': 'application/wasm', '.json': 'application/json' };
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent(new URL(req.url!, 'http://x').pathname);
    const file = path.join(dist, url.endsWith('/') ? `${url}index.html` : url);
    if (!file.startsWith(dist) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': types[path.extname(file)] ?? 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  const port = await new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () =>
    resolve((server.address() as net.AddressInfo).port)));
  fs.copyFileSync(STEP, path.join(dist, 'model.stp'));
  const chrome = await launchChrome(path.join(app, 'chrome'), { chrome: defaultChrome() });
  try {
    const { targetId } = await chrome.send('Target.createTarget', { url: `http://127.0.0.1:${port}/` }) as
      { targetId: string };
    const { sessionId } = await chrome.send('Target.attachToTarget', { targetId, flatten: true }) as
      { sessionId: string };
    let report: { parts?: number; triangles?: number; errors?: number; error?: string } | undefined;
    for (let t = 0; t < 1200 && !report; t++) {
      await new Promise((r) => setTimeout(r, 100));
      const e = await chrome.send('Runtime.evaluate', { expression: 'document.body?.dataset.report ?? null',
        returnByValue: true }, sessionId) as { result: { value: string | null } };
      if (e.result.value) report = JSON.parse(e.result.value);
    }
    check(!!report && !report.error && report.parts! > 0 && report.triangles! > 0 && report.errors === 0,
      `the page meshed the STEP file in a worker pool in headless Chrome: ${JSON.stringify(report ?? 'no report')}`);
  } finally {
    await chrome.close();
    server.close();
  }
}
finish();

function finish(): never {
  if (keep) console.log(`kept ${app}`);
  else fs.rmSync(app, { recursive: true, force: true });
  console.log(failures.length ? `${failures.length} failed` : 'all ok');
  process.exit(failures.length ? 1 : 0);
}
