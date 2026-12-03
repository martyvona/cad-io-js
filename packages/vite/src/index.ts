// The Vite setup an app built on kerne's packages needs (kerne-gui's, and later GUIs'): `kerne()`, Vite plugins that
// make kerne's packages work in the browser, in the dev server and in builds; `kerneWorkbox`, the precache settings a
// progressive web app (vite-plugin-pwa) needs for kerne's WebAssembly modules; and `licenses()`, a build's
// licenses.md naming the modules and libraries it bundles with their licenses.

import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { Plugin } from 'vite';

/** Every kerne package an app may use: kept out of Vite's dependency pre-bundling (`kerne()`). */
export const KERNE_PACKAGES = ['3mf-export', '3mf-import', 'cad-brep', 'cad-geom', 'cad-heal', 'cad-kinematics',
  'cad-oracle', 'cad-scene', 'gltf-export', 'gltf-import', 'kerne-occt', 'kerne-smlib', 'lexical-json', 'step-export',
  'step-import', 'step-parser', 'step-schemas', 'tess-cache', 'tess-kerne', 'tess-workers', 'threejs-export',
  'threejs-import'].map((p) => `@ncotb/${p}`);

const NO_NODE = path.join(import.meta.dirname, `no-node.${import.meta.filename.endsWith('.ts') ? 'ts' : 'js'}`);

/**
 * Drops `with { type: 'json' }` from dynamic imports (step-schemas loads its dictionaries so, as Node needs): Vite
 * serves a JSON module as JavaScript, which a browser refuses for an import that asks for JSON.
 */
export const jsonImports = (): Plugin => ({
  name: 'kerne-json-imports',
  enforce: 'pre',
  transform(code, id) {
    if (!/\.[cm]?[jt]s$/.test(id.split('?')[0]!) || !code.includes('json')) return undefined;
    const attribute = /(import\(\s*'[^']+\.json')\s*,\s*\{\s*with:\s*\{\s*type:\s*'json'\s*\}\s*\}\s*\)/g;
    const out = code.replace(attribute, '$1)');
    return out === code ? undefined : { code: out, map: null };
  },
});

/**
 * kerne's packages in the browser: `node:fs`, `node:fs/promises` and `node:path` stubbed (the backends read their
 * modules with them only from file: URLs, which a page never has); module workers (the pools' and the apps' workers
 * import modules); kerne's packages kept out of the dev server's dependency pre-bundling (it moves their code, and the
 * `new URL(..., import.meta.url)` that finds each worker and WebAssembly module beside it breaks); JSON imports
 * (`jsonImports`); an ES2023 build.
 */
export function kerne(): Plugin[] {
  return [jsonImports(), {
    name: 'kerne-config',
    config: () => ({
      resolve: { alias: [{ find: /^node:(fs|fs\/promises|path)$/, replacement: NO_NODE }] },
      optimizeDeps: { exclude: KERNE_PACKAGES },
      worker: { format: 'es' },
      build: { target: 'es2023' },
    }),
  }];
}

/**
 * vite-plugin-pwa's workbox options for kerne's modules: everything an app needs precached, its WebAssembly modules
 * included (OCCT's is about 7 MB, over workbox's default limit), so a device that loaded it once works offline.
 * Merged under an app's own.
 */
export const kerneWorkbox = {
  globPatterns: ['**/*.{js,mjs,css,html,wasm,json,svg}'],
  maximumFileSizeToCacheInBytes: 32 * 2 ** 20,
};

/** kerne's WebAssembly modules as a build names them (`assets/<module>-<hash>.wasm`), and what each holds. */
const MODULES: { file: string; text: string }[] = [
  { file: 'kerne_occt', text: 'the OCCT backend (`assets/kerne_occt-*.wasm` and `kerne_occt-*.mjs`), which contains ' +
    'Open CASCADE Technology: LGPL-2.1 with the Open CASCADE exception, below (its source, the build scripts ' +
    'included, in kerne\'s `packages/kerne-occt`, and in the `@ncotb/kerne-occt` package; OCCT\'s at ' +
    'https://github.com/Open-Cascade-SAS/OCCT)' },
  { file: 'kerne_smlib', text: 'the SMLib backend (`assets/kerne_smlib-*.wasm` and `kerne_smlib-*.mjs`): kerne\'s ' +
    'wrapper (AGPL-3.0-only) and SMLib, from NVIDIA\'s usd-brep (https://github.com/NVIDIA-Omniverse/usd-brep), ' +
    'Apache-2.0, below' },
  { file: 'tess_kerne', text: 'kerne\'s own tessellator (`assets/tess_kerne-*.wasm` and `tess_kerne-*.mjs`): ' +
    'AGPL-3.0-only, with kerne\'s geometry code, built with Eigen\'s headers (https://eigen.tuxfamily.org, MPL-2.0; ' +
    'its source in kerne\'s `packages/tess-kerne` and `packages/cad-geom`)' },
  { file: 'cad_geom', text: 'kerne\'s geometry module, for healing (`assets/cad_geom-*.wasm` and `cad_geom-*.mjs`): ' +
    'AGPL-3.0-only, built with Eigen\'s headers (https://eigen.tuxfamily.org, MPL-2.0; its source in kerne\'s ' +
    '`packages/cad-geom`, Eigen\'s at https://gitlab.com/libeigen/eigen)' },
  { file: 'cad_oracle', text: 'kerne\'s exact measures (`assets/cad_oracle-*.wasm` and `cad_oracle-*.mjs`): ' +
    'AGPL-3.0-only, built with Eigen\'s headers (https://eigen.tuxfamily.org, MPL-2.0; its source in kerne\'s ' +
    '`packages/cad-oracle`)' },
];

/** Where Vite writes its own list of the npm packages a build bundles (`build.license`), for `licenses()`. */
export const VITE_LICENSES = '.vite/licenses.md';

export interface LicensesOptions {
  /** The app's name, heading the file. */
  app: string;
  /** Lines (Markdown list items, without the dash) for what the app bundles that Vite doesn't list, after kerne's. */
  extra?: string[];
}

/**
 * A package's own file, found through its installed (or workspace) package.json; in the repository, where only the
 * published packages carry the root's LICENSE.txt, the root's.
 */
function packageFile(pkg: string, file: string): string {
  // (The package's entry, then up to its package.json: exports don't list package.json.)
  let dir = path.dirname(createRequire(import.meta.url).resolve(pkg));
  while (!fs.existsSync(path.join(dir, 'package.json')) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  const own = path.join(dir, file);
  return fs.readFileSync(fs.existsSync(own) ? own : path.join(dir, '../..', file), 'utf8').trim();
}

/**
 * licenses.md beside index.html: what a build bundles and under which licenses (kerne itself, each kerne
 * WebAssembly module in the build, the app's `extra`), then Vite's list of the npm packages (their own license
 * texts), then the licenses' texts (AGPL-3.0-only; OCCT's LGPL and SMLib's Apache-2.0 where their modules are in the
 * build). Vite's list misses what isn't an npm package in node_modules (workspace packages, the WebAssembly modules),
 * hence the first part. Needs `build.license: { fileName: VITE_LICENSES }` in the app's config.
 */
export const licenses = (o: LicensesOptions): Plugin => ({
  name: 'kerne-licenses',
  apply: 'build',
  // After the files are written: Vite's list is made last.
  writeBundle(out) {
    const dir = out.dir!;
    const file = path.join(dir, VITE_LICENSES);
    if (!fs.existsSync(file)) throw new Error(`no ${VITE_LICENSES} from Vite (build.license.fileName)`);
    const vite = fs.readFileSync(file, 'utf8');
    fs.rmSync(path.dirname(file), { recursive: true });
    const assets = fs.existsSync(path.join(dir, 'assets')) ? fs.readdirSync(path.join(dir, 'assets')) : [];
    const has = (m: string) => assets.some((f) => f.startsWith(`${m}-`) && f.endsWith('.wasm'));
    const modules = MODULES.filter((m) => has(m.file));
    const packages = vite.replace(/^# Licenses\s*\n/, '').replace(/^(#+) /gm, '#$1 ');
    const bundles = ['kerne itself: AGPL-3.0-only, below', ...modules.map((m) => m.text), ...(o.extra ?? []),
      'the npm packages Vite lists below (the page\'s)'];
    fs.writeFileSync(path.join(dir, 'licenses.md'), [
      '# Licenses',
      `${o.app}, built on kerne (https://github.com/ncotb/kerne), bundles:`,
      bundles.map((b, i) => `- ${b}${i === bundles.length - 1 ? '.' : ';'}`).join('\n'),
      '## npm packages',
      packages.trim(),
      '## kerne (AGPL-3.0-only)',
      packageFile('@ncotb/vite', 'LICENSE.txt'),
      ...(has('kerne_occt') ? ['## The OCCT backend (LGPL-2.1 with the Open CASCADE exception)',
        packageFile('@ncotb/kerne-occt', 'LICENSE.txt')] : []),
      ...(has('kerne_smlib') ? ['## SMLib, in the SMLib backend (Apache-2.0)',
        packageFile('@ncotb/kerne-smlib', 'LICENSE-SMLib.txt')] : []),
    ].join('\n\n') + '\n');
  },
});
