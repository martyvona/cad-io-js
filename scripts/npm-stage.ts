// The packages as npm will hold them, staged in .npm/packages/<dir>/ (each its own `npm pack`): each package's
// TypeScript sources (src/) and their compiled JavaScript and declarations in lib/, at the same depth as src/ so the
// URLs code builds from import.meta.url (dist/'s modules, workers) hold (tsconfig.npm.json: .js, .d.ts and their
// maps, which point back into src/, so a dependent's "go to definition" lands in our source; apart from src/, as
// TypeScript resolves `./x.js` to an `x.ts` beside it before `x.d.ts`); bin/ and server/ compiled beside their sources
// (they aren't imported, only run), their `../src/` imports to `../lib/`; its WebAssembly modules
// (dist/, not the check-only probes), its license files (the root's LICENSE.txt where it has none of its own) and
// README, and a package.json for publishing: exports and bins to the JavaScript and its declarations, public access,
// the repository and the minimum Node. The repository's own package.json files keep pointing at the sources: a
// dependent working on a local checkout (npm link, file:) gets the live sources with no build.
//   node scripts/npm-stage.ts        (after the modules are built: check-dist must pass)

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const repo = path.resolve(import.meta.dirname, '..');
const out = path.join(repo, '.npm');
const NODE = '>=24.6.0';

/** What a package directory may publish beside src/: kept where present. */
/**
 * A package README's relative images (`![...](diagrams/x.svg)`) as their raw GitHub URLs at the release's tag
 * (`V<version>`, which publish-npm.ts publishes from, pushed), the rest as it is.
 */
export function rawImages(readme: string, dir: string, version: string): string {
  return readme.replace(/(!\[[^\]]*\]\()(?![a-z]+:|\/|#)([^)\s]+)\)/g, (_, head: string, rel: string) =>
    `${head}https://raw.githubusercontent.com/ncotb/kerne/V${version}/${path.posix.normalize(
      `packages/${dir}/${rel}`)})`);
}

const KEEP = ['src', 'bin', 'server', 'dict', 'public', 'index.html', 'vite.config.ts', 'README.md'];
/** kerne-occt's LGPL: the source a user needs to rebuild and relink its module ships with it. */
const LGPL_SOURCE = ['native', 'occt_patches', 'occt_overlay', 'build-occt.sh', 'build.sh'];

interface Pkg {
  name: string; version: string; description?: string; private?: boolean;
  exports?: Record<string, Exports>; bin?: Record<string, string>;
  scripts?: unknown; devDependencies?: unknown; [k: string]: unknown;
}

type Exports = string | { [condition: string]: Exports };

/** `./src/y.ts` -> its JavaScript and declarations in lib/, conditions' targets alike; anything else as it is. */
function exported(target: Exports): Exports {
  if (typeof target !== 'string') return Object.fromEntries(Object.entries(target).map(([k, v]) => [k, exported(v)]));
  if (!target.endsWith('.ts')) return target;
  const lib = target.replace(/^\.\/src\//, './lib/');
  return { types: lib.replace(/\.ts$/, '.d.ts'), default: lib.replace(/\.ts$/, '.js') };
}

/** Where a compiled file goes in the staged package: src/ into lib/, bin/ and server/ beside their sources. */
const placed = (f: string) => f.replace(/^src([/\\])/, 'lib$1');

function copy(from: string, to: string) {
  fs.cpSync(from, to, { recursive: true, filter: (f) => !/[/\\](test|node_modules|build|dist)$/.test(f) ||
    f === from });
}

export function stage(): string[] {
  execFileSync(process.execPath, [path.join(repo, 'scripts/check-dist.ts')], { stdio: 'inherit' });
  fs.rmSync(out, { recursive: true, force: true });
  execFileSync(process.execPath, [path.join(repo, 'node_modules/typescript/bin/tsc'), '-p',
    path.join(repo, 'tsconfig.npm.json')], { stdio: 'inherit' });
  const staged: string[] = [];
  for (const dir of fs.readdirSync(path.join(repo, 'packages')).sort()) {
    const src = path.join(repo, 'packages', dir);
    if (!fs.existsSync(path.join(src, 'package.json'))) continue;
    const pkg = JSON.parse(fs.readFileSync(path.join(src, 'package.json'), 'utf8')) as Pkg;
    const to = path.join(out, 'packages', dir);
    fs.mkdirSync(to, { recursive: true });
    for (const k of [...KEEP, ...(dir === 'kerne-occt' ? LGPL_SOURCE : [])]) {
      if (fs.existsSync(path.join(src, k))) copy(path.join(src, k), path.join(to, k));
    }
    for (const f of fs.readdirSync(src)) {
      if (/^LICENSE.*\.txt$|^NOTICE/.test(f)) copy(path.join(src, f), path.join(to, f));
    }
    if (!fs.readdirSync(to).some((f) => f.startsWith('LICENSE'))) {
      copy(path.join(repo, 'LICENSE.txt'), path.join(to, 'LICENSE.txt'));
    }
    if (!fs.existsSync(path.join(to, 'README.md'))) throw new Error(`${pkg.name}: no README.md`);
    // Its images (scripts/diagrams.ts's diagrams) from the release's tag on GitHub: npmjs.com shows a README's images
    // only from absolute URLs, and they aren't in the package.
    const readme = path.join(to, 'README.md');
    fs.writeFileSync(readme, rawImages(fs.readFileSync(readme, 'utf8'), dir, pkg.version));
    // The WebAssembly modules, not the probes (checks only) or the build records.
    if (fs.existsSync(path.join(src, 'dist')) && dir !== 'kerne-gui') {
      fs.mkdirSync(path.join(to, 'dist'));
      for (const f of fs.readdirSync(path.join(src, 'dist'))) {
        if (/\.(mjs|wasm)$/.test(f) && !f.startsWith('occt_probe')) fs.copyFileSync(path.join(src, 'dist', f),
          path.join(to, 'dist', f));
      }
    }
    // The compiled JavaScript and declarations (placed), their maps pointing at the staged sources; workers and
    // modules found by `new URL('./x.ts', import.meta.url)` found as .js; bin/'s and server/'s imports of src/ to lib/.
    const compiled = path.join(out, 'tsc', 'packages', dir);
    if (fs.existsSync(compiled)) {
      for (const f of fs.readdirSync(compiled, { recursive: true }) as string[]) {
        const from = path.join(compiled, f);
        if (fs.statSync(from).isDirectory()) continue;
        const dest = path.join(to, placed(f));
        let text = fs.readFileSync(from, 'utf8');
        if (f.endsWith('.map')) {
          const map = JSON.parse(text) as { sources: string[] };
          map.sources = map.sources.map((s) => {
            const source = path.relative(src, path.resolve(path.dirname(from), s).replace(
              path.join(out, 'tsc', 'packages', dir), src));
            return path.relative(path.dirname(dest), path.join(to, source)).split(path.sep).join('/');
          });
          text = JSON.stringify(map);
        } else if (f.endsWith('.js')) {
          text = text.replace(/(['"`])(\.{1,2}\/[^'"`]+)\.ts\1(\s*,\s*import\.meta\.url)/g, '$1$2.js$1$3');
          if (placed(f) === f) text = text.replace(/(['"])\.\.\/src\//g, '$1../lib/');
        }
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, text);
        if (f.startsWith('bin/') && f.endsWith('.js')) fs.chmodSync(dest, 0o755);
      }
    }
    // The published package.json.
    const { scripts: _s, devDependencies: _d, private: _p, ...rest } = pkg;
    const published: Pkg = {
      ...rest,
      description: `(alpha) ${pkg.description ?? ''}`.trim(),
      ...(pkg.exports ? { exports: Object.fromEntries(Object.entries(pkg.exports).map(([k, v]) =>
        [k, exported(v)])) } : {}),
      ...(pkg.bin ? { bin: Object.fromEntries(Object.entries(pkg.bin).map(([k, v]) =>
        [k, v.replace(/\.ts$/, '.js').replace(/^\.\//, '')])) } : {}),
      engines: { node: NODE },
      repository: { type: 'git', url: 'git+https://github.com/ncotb/kerne.git', directory: `packages/${dir}` },
      homepage: `https://github.com/ncotb/kerne/tree/main/packages/${dir}#readme`,
      bugs: { url: 'https://github.com/ncotb/kerne/issues' },
      publishConfig: { access: 'public' },
    };
    fs.writeFileSync(path.join(to, 'package.json'), JSON.stringify(published, null, 2) + '\n');
    // Every export and bin there.
    const leaves = (e: Exports): string[] => typeof e === 'string' ? [e] : Object.values(e).flatMap(leaves);
    const targets = [...Object.values(published.exports ?? {}).flatMap(leaves), ...Object.values(published.bin ?? {})]
      .filter((t) => !t.includes('*'));
    const missing = targets.filter((t) => !fs.existsSync(path.join(to, t)));
    if (missing.length) throw new Error(`${pkg.name}: missing ${missing.join(', ')}`);
    staged.push(to);
  }
  fs.rmSync(path.join(out, 'tsc'), { recursive: true });
  return staged;
}

if (import.meta.filename === process.argv[1]) {
  const staged = stage();
  console.log(`staged ${staged.length} packages in ${path.relative(repo, path.join(out, 'packages'))}`);
}
