// The viewer's Vite config: the content root at /content/ (dev and preview servers), LAN and https by option, and in
// builds a progressive web app: a service worker that precaches everything the app needs, the OCCT, truck, SMLib and
// tess-cadio modules included, so a device that loaded it once can use it offline (docs/viewer.md). Options come from
// the environment (server/options.ts). Draco's decoder (for glTF, in the model worker) is found by its bundled URL
// (model-worker.ts).

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { defineConfig, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { contentMiddleware } from './server/content.ts';
import { optionsFromEnv } from './server/options.ts';

const opts = optionsFromEnv(process.env);
const VITE_LICENSES = '.vite/licenses.md';

const content = (): Plugin => ({
  name: 'cad-viewer-content',
  configureServer(server) {
    server.middlewares.use(contentMiddleware(opts.contentRoot));
  },
  configurePreviewServer(server) {
    server.middlewares.use(contentMiddleware(opts.contentRoot));
  },
});

/**
 * Drops `with { type: 'json' }` from dynamic imports (step-schemas loads its dictionaries so, as Node needs): Vite
 * serves a JSON module as JavaScript, which a browser refuses for an import that asks for JSON.
 */
const jsonImports = (): Plugin => ({
  name: 'cad-viewer-json-imports',
  enforce: 'pre',
  transform(code, id) {
    if (!/\.[cm]?[jt]s$/.test(id.split('?')[0]!) || !code.includes('json')) return undefined;
    const attribute = /(import\(\s*'[^']+\.json')\s*,\s*\{\s*with:\s*\{\s*type:\s*'json'\s*\}\s*\}\s*\)/g;
    const out = code.replace(attribute, '$1)');
    return out === code ? undefined : { code: out, map: null };
  },
});

/**
 * licenses.md beside index.html: what a build bundles and under which licenses, then Vite's list of the npm packages
 * (their own license texts), then ours in full (OCCT's LGPL among them). Vite's list misses what isn't an npm package
 * in node_modules (our workspace packages, the WebAssembly modules), hence the first part.
 */
const licenses = (): Plugin => ({
  name: 'cad-viewer-licenses',
  apply: 'build',
  // After the files are written: Vite's list is made last.
  writeBundle(out) {
    const dir = out.dir!;
    const file = path.join(dir, VITE_LICENSES);
    if (!fs.existsSync(file)) throw new Error(`no ${VITE_LICENSES} from Vite`);
    const vite = fs.readFileSync(file, 'utf8');
    fs.rmSync(path.dirname(file), { recursive: true });
    const repo = path.resolve(import.meta.dirname, '../..');
    const text = (f: string) => fs.readFileSync(path.join(repo, f), 'utf8').trim();
    const packages = vite.replace(/^# Licenses\s*\n/, '').replace(/^(#+) /gm, '#$1 ');
    const bundles = [
      '- cad-io-js itself: AGPL-3.0-only, below;',
      '- the OCCT tessellation backend (`assets/occt_tess-*.wasm` and `occt_tess-*.mjs`), which contains ' +
        'Open CASCADE Technology: LGPL-2.1 with the Open CASCADE exception, below (its source, the build scripts ' +
        'included, in cad-io-js\'s `packages/tess-occt`; OCCT\'s at https://github.com/Open-Cascade-SAS/OCCT);',
      '- the truck tessellation backend (`assets/tess_truck-*.wasm`): cad-io-js\'s wrapper (AGPL-3.0-only) and ' +
        'truck (https://github.com/ricosjp/truck, Apache-2.0), with the Rust crates ' +
        'cad-io-js\'s `Cargo.lock` lists, each under its own license (MIT or Apache-2.0 for the most ' +
        'part);',
      '- the SMLib tessellation backend (`assets/smlib_tess-*.wasm` and `smlib_tess-*.mjs`): cad-io-js\'s wrapper ' +
        '(AGPL-3.0-only) and SMLib, from NVIDIA\'s usd-brep (https://github.com/NVIDIA-Omniverse/usd-brep), ' +
        'Apache-2.0, below;',
      '- cad-io-js\'s own tessellator (`assets/tess_cadio-*.wasm` and `tess_cadio-*.mjs`): AGPL-3.0-only, with ' +
        'cad-io-js\'s geometry code, built with Eigen\'s headers (https://eigen.tuxfamily.org, MPL-2.0; its source ' +
        'in cad-io-js\'s `packages/tess-cadio` and `packages/cad-geom`);',
      '- cad-io-js\'s geometry module, for healing (`assets/cad_geom-*.wasm` and `cad_geom-*.mjs`): AGPL-3.0-only, ' +
        'built with Eigen\'s headers (https://eigen.tuxfamily.org, MPL-2.0; its source in cad-io-js\'s ' +
        '`packages/cad-geom`, Eigen\'s at https://gitlab.com/libeigen/eigen);',
      // (Vite lists only the page's own packages, not the model worker's, which are these.)
      '- in the model worker, glTF-Transform (`@gltf-transform/core`, `@gltf-transform/extensions`, with ' +
        '`property-graph` and `ktx-parse`, all MIT; https://github.com/donmccurdy/glTF-Transform), Draco\'s glTF ' +
        'decoder and its encoder (draco3dgltf, `assets/draco_*` and `draco3dgltf-*.js`: Apache-2.0; ' +
        'https://github.com/google/draco), meshoptimizer\'s decoder and encoder (MIT; ' +
        'https://github.com/zeux/meshoptimizer) and fflate (3MF\'s zip and its reading; MIT; ' +
        'https://github.com/101arrowz/fflate), with cad-io-js\'s exporters (Export...);',
      '- the npm packages Vite lists below (the page\'s).',
    ];
    fs.writeFileSync(path.join(dir, 'licenses.md'), [
      '# Licenses',
      'cad-viewer, part of cad-io-js (https://github.com/martyvona/cad-io-js), bundles:',
      bundles.join('\n'),
      '## npm packages',
      packages.trim(),
      '## cad-io-js (AGPL-3.0-only)',
      text('LICENSE.txt'),
      '## The OCCT tessellation backend (LGPL-2.1 with the Open CASCADE exception)',
      text('packages/tess-occt/LICENSE.txt'),
      '## SMLib, in the SMLib tessellation backend (Apache-2.0)',
      text('packages/tess-smlib/LICENSE-SMLib.txt'),
    ].join('\n\n') + '\n');
  },
});

/** The repository's documents published as PDFs with a build (About links them), as Markdown and PDF names. */
export const DOCUMENT_PDFS = [['README.md', 'README.pdf'], ['docs/step_tutorial.md', 'step_tutorial.pdf']] as const;

/**
 * The documents' PDFs beside index.html (scripts/md2pdf.sh, with Typst, which it fetches the first time). Left out of
 * the service worker's precache (its patterns), as they're only read online.
 */
const documentPdfs = (): Plugin => ({
  name: 'cad-viewer-document-pdfs',
  apply: 'build',
  writeBundle(out) {
    const repo = path.resolve(import.meta.dirname, '../..');
    for (const [md, pdf] of DOCUMENT_PDFS) {
      execFileSync(path.join(repo, 'scripts/md2pdf.sh'), [path.join(repo, md), path.join(out.dir!, pdf)],
        { stdio: ['ignore', 'ignore', 'inherit'] });
    }
  },
});

/** The files the service worker precaches, with their sizes, as its manifest lists them (manifestTransforms). */
let precached: { url: string; size: number }[] | undefined;

/**
 * version.json beside index.html: the version the build was made as (update-check.ts compares it with its own to tell
 * a page that the server has another), and in a build the files its service worker precaches with their sizes (written
 * again once the worker is made: update-check.ts measures a download's progress by them); on the dev server the dev
 * version alone. Left out of the service worker's precache (globIgnores), which would answer with its own build's.
 */
const versionFile = (v: string): Plugin => ({
  name: 'cad-viewer-version',
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      if (new URL(req.url ?? '/', 'http://x').pathname !== '/version.json') return next();
      res.setHeader('content-type', 'application/json');
      res.setHeader('cache-control', 'no-store');
      res.end(JSON.stringify({ version: v }) + '\n');
    });
  },
  generateBundle() {
    this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ version: v }) + '\n' });
  },
  configResolved(config) {
    if (config.command === 'build') outDir = path.resolve(config.root, config.build.outDir);
  },
  // (After vite-plugin-pwa's, which makes the worker in its closeBundle.)
  closeBundle: {
    order: 'post',
    sequential: true,
    handler() {
      // (The dev server calls it too, as it stops.)
      if (!outDir) return;
      if (!precached) throw new Error('cad-viewer-version: the service worker\'s precache manifest was not seen');
      fs.writeFileSync(path.join(outDir!, 'version.json'), JSON.stringify({ version: v, files: precached }) + '\n');
    },
  },
});
let outDir: string | undefined;

function mkcert(): { cert: Buffer; key: Buffer } {
  const cert = path.join(opts.certDir, 'cert.pem');
  const key = path.join(opts.certDir, 'key.pem');
  if (!fs.existsSync(cert) || !fs.existsSync(key)) throw new Error(
    `no mkcert certificate in ${opts.certDir} (cert.pem, key.pem): see README.md`);
  return { cert: fs.readFileSync(cert), key: fs.readFileSync(key) };
}

const pwa = VitePWA({
  // A new build replaces the old one at the next load, without asking (a developers' tool).
  registerType: 'autoUpdate',
  injectRegister: 'auto',
  includeAssets: ['icon.svg'],
  manifest: {
    name: 'cad-viewer', short_name: 'cad-viewer', description: 'Views STEP, glTF and three.js models',
    display: 'standalone', background_color: '#404040', theme_color: '#1f1f1f',
    icons: [{ src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
  },
  workbox: {
    globPatterns: ['**/*.{js,mjs,css,html,wasm,json,svg}'],
    globIgnores: ['version.json'],
    // (Seen, for version.json: the precache's files and sizes.)
    manifestTransforms: [async (entries) => {
      precached = entries.map((e) => ({ url: e.url, size: e.size }));
      return { manifest: entries, warnings: [] };
    }],
    // OCCT's module is about 7 MB.
    maximumFileSizeToCacheInBytes: 32 * 2 ** 20,
    // Navigations the app shell mustn't answer: models from the dev or preview server's content root (fetched, not
    // cached), and the documents' PDFs (About's links open them in a tab; not precached).
    navigateFallbackDenylist: [/\/content\//,
      ...DOCUMENT_PDFS.map(([, pdf]) => new RegExp(`/${pdf.replace('.', '\\.')}$`))],
    clientsClaim: true,
    skipWaiting: true,
  },
});

/**
 * The viewer's version, shown in its title: the repository's, its root package.json's, and in a build the commit it's
 * built from, its first 7 hex digits (-dirty with uncommitted changes, which deploy-viewer.sh refuses), so a deployment
 * says what it is without a release for it. Without git, the version alone.
 */
function version(build: boolean): string {
  const repo = path.resolve(import.meta.dirname, '../..');
  const git = (...args: string[]) => {
    try {
      return execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      return undefined;
    }
  };
  const release = (JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')) as { version: string }).version;
  const hash = build ? git('rev-parse', '--short=7', 'HEAD') : undefined;
  if (!hash) return release;
  const dirty = git('status', '--porcelain', '--untracked-files=no') ? '-dirty' : '';
  return `${release}-${hash}${dirty}`;
}

export default defineConfig(({ command }) => {
  const v = version(command === 'build');
  return {
    root: import.meta.dirname,
    define: { __CAD_IO_VERSION__: JSON.stringify(v) },
    base: './',
    resolve: { alias: [{ find: /^node:(fs|fs\/promises|path)$/, replacement: path.join(import.meta.dirname,
      'src/no-node.ts') }] },
    plugins: [content(), jsonImports(), licenses(), documentPdfs(), versionFile(v),
      ...(opts.https === 'self' ? [basicSsl()] : []),
      pwa],
    server: {
      port: opts.port, strictPort: true, host: opts.lan ? '0.0.0.0' : 'localhost', allowedHosts: true,
      ...(opts.https === 'mkcert' ? { https: mkcert() } : {}),
    },
    preview: { port: opts.port, strictPort: true, host: opts.lan ? '0.0.0.0' : 'localhost', allowedHosts: true },
    // three.js alone is about 700 kB minified, and loads at once anyway. Vite's list of the bundled npm packages'
    // licenses goes into licenses.md (licenses()).
    build: { outDir: 'dist', emptyOutDir: true, target: 'es2023', chunkSizeWarningLimit: 4000,
      license: { fileName: VITE_LICENSES } },
    // Module workers, split into chunks: the model worker loads the schema dictionaries on demand.
    worker: { format: 'es' },
  };
});
