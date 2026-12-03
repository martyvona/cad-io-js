// The viewer's Vite config: the content root at /content/ (dev and preview servers), LAN and https by option, and in
// builds a progressive web app: a service worker that precaches everything the app needs, the OCCT, SMLib and
// tess-kerne modules included, so a device that loaded it once can use it offline (docs/viewer.md). Options come from
// the environment (server/options.ts). Draco's decoder (for glTF, in the model worker) is found by its bundled URL
// (model-worker.ts).

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { defineConfig, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { kerne, kerneWorkbox, licenses, VITE_LICENSES } from '@ncotb/vite';
import { contentMiddleware } from './server/content.ts';
import { optionsFromEnv } from './server/options.ts';

const opts = optionsFromEnv(process.env);

const content = (): Plugin => ({
  name: 'kerne-gui-content',
  configureServer(server) {
    server.middlewares.use(contentMiddleware(opts.contentRoot));
  },
  configurePreviewServer(server) {
    server.middlewares.use(contentMiddleware(opts.contentRoot));
  },
});

/**
 * What the GUI bundles that Vite's license list misses, for licenses.md (@ncotb/vite's licenses()): Vite lists only
 * the page's own packages, not the model worker's.
 */
const GUI_EXTRA = [
  'in the model worker, glTF-Transform (`@gltf-transform/core`, `@gltf-transform/extensions`, with ' +
    '`property-graph` and `ktx-parse`, all MIT; https://github.com/donmccurdy/glTF-Transform), Draco\'s glTF ' +
    'decoder and its encoder (draco3dgltf, `assets/draco_*` and `draco3dgltf-*.js`: Apache-2.0; ' +
    'https://github.com/google/draco), meshoptimizer\'s decoder and encoder (MIT; ' +
    'https://github.com/zeux/meshoptimizer) and fflate (3MF\'s zip and its reading; MIT; ' +
    'https://github.com/101arrowz/fflate), with kerne\'s exporters (Export...)',
];

/** The repository's documents published as PDFs with a build (About links them), as Markdown and PDF names. */
export const DOCUMENT_PDFS = [['README.md', 'README.pdf'], ['docs/step_tutorial.md', 'step_tutorial.pdf']] as const;

/**
 * The documents' PDFs beside index.html (scripts/md2pdf.sh, with Typst, which it fetches the first time). Left out of
 * the service worker's precache (its patterns), as they're only read online.
 */
const documentPdfs = (): Plugin => ({
  name: 'kerne-gui-document-pdfs',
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
  name: 'kerne-gui-version',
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
      if (!precached) throw new Error('kerne-gui-version: the service worker\'s precache manifest was not seen');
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
    name: 'kerne-gui', short_name: 'kerne-gui', description: 'Views STEP, glTF and three.js models',
    display: 'standalone', background_color: '#404040', theme_color: '#1f1f1f',
    icons: [{ src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
  },
  workbox: {
    ...kerneWorkbox,
    globIgnores: ['version.json'],
    // (Seen, for version.json: the precache's files and sizes.)
    manifestTransforms: [async (entries) => {
      precached = entries.map((e) => ({ url: e.url, size: e.size }));
      return { manifest: entries, warnings: [] };
    }],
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
    define: { __KERNE_VERSION__: JSON.stringify(v) },
    base: './',
    plugins: [...kerne(), content(), licenses({ app: 'kerne-gui', extra: GUI_EXTRA }), documentPdfs(), versionFile(v),
      ...(opts.https === 'self' ? [basicSsl()] : []),
      pwa],
    server: {
      port: opts.port, strictPort: true, host: opts.lan ? '0.0.0.0' : 'localhost', allowedHosts: true,
      ...(opts.https === 'mkcert' ? { https: mkcert() } : {}),
    },
    preview: { port: opts.port, strictPort: true, host: opts.lan ? '0.0.0.0' : 'localhost', allowedHosts: true },
    // three.js alone is about 700 kB minified, and loads at once anyway. Vite's list of the bundled npm packages'
    // licenses goes into licenses.md (licenses()).
    build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 4000, license: { fileName: VITE_LICENSES } },
  };
});
