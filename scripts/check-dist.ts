// What the build scripts make (the WebAssembly modules, the C++ libraries and test binaries, OCCT's and SMLib's
// libraries; none committed) against the sources they're made from, by a hash of the inputs' contents recorded when
// each is built. A build script skips its work when its artifact is fresh, and npm test refuses to run on a stale
// module or test binary: it would test old code, and can hang where the sources have since been fixed.
//
//   node scripts/check-dist.ts                 every checked artifact present (the modules, the test binaries):
//                                              fails, naming what to rebuild, if one's record differs from the
//                                              working tree's inputs
//   node scripts/check-dist.ts --hash <name>   prints an artifact's inputs hash
//   node scripts/check-dist.ts --fresh <name>  exits 0 if the artifact's outputs exist and its record is the
//                                              working tree's inputs hash; else removes the record, prints the hash
//                                              (for --record once built) and exits 1. FORCE=1: never fresh.
//   node scripts/check-dist.ts --record <name> <hash>   records an artifact built from inputs of that hash
//
// Build scripts use these through scripts/fresh.sh. An artifact that isn't built is skipped here (its tests skip
// too). The inputs are the files under each artifact's paths that git tracks or would track (untracked files not
// ignored), with their contents as they are in the working tree, committed or not: git gives the object ids of files
// unchanged since the index (its check sees a file restored with an old time, by its inode's change time), and hashes
// the rest. Third-party sources are inputs through the scripts that pin them. SKIP_DIST_CHECK=1 skips the check.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.join(import.meta.dirname, '..');

/** What every Emscripten build's toolchain and pinned third-party sources come from. */
const toolchain = ['scripts/emsdk-env.sh', 'scripts/fetch-emsdk.sh', 'third_party/pull.sh'];
const brep = ['packages/cad-brep/include'];
const geom = ['packages/cad-geom/native/include', 'packages/cad-geom/native/src',
  'packages/cad-geom/native/third_party', 'packages/cad-geom/build.sh'];
/** The C++ tests' harness, runner and fixtures, and the cad-brep models the fixtures are made from. */
const testing = ['packages/cad-geom/native/test', 'packages/cad-brep/src', 'packages/cad-brep/test'];
const occtLibs = ['packages/kerne-occt/build-occt.sh', 'packages/kerne-occt/occt_patches',
  'packages/kerne-occt/occt_overlay'];
const occt = ['packages/kerne-occt/native', ...occtLibs];
const smlibLib = ['packages/kerne-smlib/build-smlib.sh', 'packages/kerne-smlib/native/tbb'];
const smlib = ['packages/kerne-smlib/native', 'packages/kerne-smlib/build.sh', ...smlibLib];
const oracle = ['packages/cad-oracle/native/include', 'packages/cad-oracle/native/src', 'packages/cad-oracle/build.sh'];
const tess = ['packages/tess-kerne/native/include', 'packages/tess-kerne/native/src', 'packages/tess-kerne/build.sh'];

export type Artifact = {
  /** What build scripts and messages call it. */
  name: string;
  /** Its files, from the root (given the checkout's root). */
  outputs: (dir: string) => string[];
  /** The file its inputs hash is recorded in, from the root. */
  record: string;
  /** What to run to rebuild it. */
  rebuild: string;
  /** The paths (files or directories, from the root) its build reads. */
  inputs: string[];
  /** Whether npm test refuses to run while it's stale (what tests run), not only what build scripts skip. */
  checked: boolean;
};

const module = (pkg: string, name: string, rebuild: string, inputs: string[]): Artifact => ({
  name: `${name}.wasm`, outputs: () => [`packages/${pkg}/dist/${name}.wasm`, `packages/${pkg}/dist/${name}.mjs`],
  record: `packages/${pkg}/dist/${name}.wasm.inputs`, rebuild, inputs, checked: true });

const library = (pkg: string, dir: string, file: string, inputs: string[]): Artifact => ({
  name: `${pkg} ${dir}`, outputs: () => [`packages/${pkg}/build/${dir}/${file}`],
  record: `packages/${pkg}/build/${dir}/inputs`, rebuild: `${pkg} (build.sh)`, inputs, checked: false });

/** A package's C++ test binaries: one per native/test/*_test.cpp, natively and as WebAssembly. */
const tests = (pkg: string, inputs: string[]): Artifact => ({
  name: `${pkg} tests`,
  outputs: (dir) => {
    const src = path.join(dir, 'packages', pkg, 'native/test');
    const names = fs.existsSync(src) ? fs.readdirSync(src).filter(f => f.endsWith('_test.cpp')).sort() : [];
    return names.flatMap(f => [`packages/${pkg}/build/test/native/${f.slice(0, -4)}`,
      `packages/${pkg}/build/test/wasm/${f.slice(0, -4)}.js`]);
  },
  record: `packages/${pkg}/build/test/inputs`, rebuild: `${pkg} (build.sh test)`, inputs, checked: true });

export const ARTIFACTS: Artifact[] = [
  module('cad-geom', 'cad_geom', 'cad-geom (build.sh module)', [...geom, ...brep, ...toolchain]),
  module('cad-oracle', 'cad_oracle', 'cad-oracle (build.sh module)', [...oracle, ...geom, ...brep, ...toolchain]),
  module('tess-kerne', 'tess_kerne', 'tess-kerne (build.sh module)', [...tess, ...geom, ...brep, ...toolchain]),
  module('kerne-occt', 'kerne_occt', 'kerne-occt (build.sh; build-occt.sh first if OCCT or its patches changed)',
    [...occt, 'packages/kerne-occt/build.sh', ...brep, ...toolchain]),
  module('kerne-occt', 'occt_probe', 'kerne-occt (build-probe.sh; build-occt.sh first if OCCT or its patches '
    + 'changed)', [...occt, 'packages/kerne-occt/build-probe.sh', ...brep, ...toolchain]),
  module('kerne-smlib', 'kerne_smlib', 'kerne-smlib (build.sh; build-smlib.sh first if SMLib or its build changed)',
    [...smlib, ...brep, ...toolchain]),
  tests('cad-geom', [...geom, ...testing, ...brep, ...toolchain]),
  tests('cad-oracle', [...oracle, 'packages/cad-oracle/native/test', ...geom, ...testing, ...brep, ...toolchain]),
  tests('tess-kerne', [...tess, 'packages/tess-kerne/native/test', ...geom, ...testing, ...brep, ...toolchain]),
  library('cad-geom', 'cad-geom-wasm', 'libcadgeom.a', [...geom, ...brep, ...toolchain]),
  library('cad-geom', 'cad-geom-wasm-lto', 'libcadgeom.a', [...geom, ...brep, ...toolchain]),
  library('cad-geom', 'cad-geom-native', 'libcadgeom.a', [...geom, ...brep]),
  library('cad-oracle', 'cad-oracle-wasm', 'libcadoracle.a', [...oracle, ...geom, ...brep, ...toolchain]),
  library('cad-oracle', 'cad-oracle-native', 'libcadoracle.a', [...oracle, ...geom, ...brep]),
  library('tess-kerne', 'tess-kerne-wasm', 'libtesskerne.a', [...tess, ...geom, ...brep, ...toolchain]),
  library('tess-kerne', 'tess-kerne-wasm-lto', 'libtesskerne.a', [...tess, ...geom, ...brep, ...toolchain]),
  library('tess-kerne', 'tess-kerne-native', 'libtesskerne.a', [...tess, ...geom, ...brep]),
  { name: 'kerne-occt occt-Os', outputs: () => ['packages/kerne-occt/build/occt-Os/patches.txt',
    'packages/kerne-occt/build/occt-Os/lin32/clang/lib/libTKDESTEP.a',
    'packages/kerne-occt/build/occt-Os/lin32/clang/lib/libTKMesh.a'],
  record: 'packages/kerne-occt/build/occt-Os/inputs', rebuild: 'kerne-occt (build-occt.sh)',
  inputs: [...occtLibs, ...toolchain], checked: false },
  { ...library('kerne-smlib', 'smlib-wasm', 'libsmlib.a', [...smlibLib, ...toolchain]),
    rebuild: 'kerne-smlib (build-smlib.sh)' },
  { ...library('kerne-smlib', 'smlib-native', 'libsmlib.a', [...smlibLib, 'third_party/pull.sh']),
    rebuild: 'kerne-smlib (T=native build-smlib.sh)' },
];

/** The modules (what the packages load), for scripts that need only them. */
export const MODULES = ARTIFACTS.filter(a => a.name.endsWith('.wasm'));

const git = (dir: string, args: string[], input?: string) =>
  execFileSync('git', args, { cwd: dir, encoding: 'utf8', input, maxBuffer: 1 << 28 });
const nul = (s: string) => s.split('\0').filter(f => f);

/**
 * The hash of the files under paths that git tracks or would track, by their paths and git's object ids of their
 * contents in the working tree.
 */
export function inputsHash(paths: string[], dir = root): string {
  const ids = new Map<string, string>();
  // Tracked files, as the index has them ("<mode> <id> <stage>\t<path>").
  for (const line of nul(git(dir, ['ls-files', '-s', '-z', '--', ...paths]))) {
    const tab = line.indexOf('\t');
    ids.set(line.slice(tab + 1), line.slice(0, tab).split(' ')[1]!);
  }
  // Those the working tree changes (or whose times git can't vouch for), and files not tracked yet: hashed as they
  // are. A tracked file deleted in the working tree is left out, which changes the hash as any change does.
  const changed = new Set([...nul(git(dir, ['diff-files', '--name-only', '-z', '--', ...paths])),
    ...nul(git(dir, ['ls-files', '--others', '--exclude-standard', '-z', '--', ...paths]))]);
  for (const f of changed) ids.delete(f);
  const present = [...changed].filter(f => fs.statSync(path.join(dir, f), { throwIfNoEntry: false })?.isFile()).sort();
  if (present.length) {
    const hashed = git(dir, ['hash-object', '--no-filters', '--stdin-paths'], present.join('\n') + '\n').split('\n');
    present.forEach((f, i) => ids.set(f, hashed[i]!));
  }
  const h = createHash('sha256');
  for (const f of [...ids.keys()].sort()) h.update(`${f}\0${ids.get(f)}\n`);
  return h.digest('hex');
}

/** An artifact by name, or undefined. */
export function artifact(name: string): Artifact | undefined {
  return ARTIFACTS.find(a => a.name === name);
}

/** Whether an artifact's outputs all exist and its record is the inputs hash given. */
export function isFresh(a: Artifact, hash: string, dir = root): boolean {
  const outputs = a.outputs(dir);
  if (!outputs.length || !outputs.every(f => fs.existsSync(path.join(dir, f)))) return false;
  const record = path.join(dir, a.record);
  return fs.existsSync(record) && fs.readFileSync(record, 'utf8').trim() === hash;
}

/** The checked artifacts present in the checkout at dir whose recorded inputs differ from its working tree's. */
export function stale(dir = root): { rebuild: string; why: string }[] {
  const out: { rebuild: string; why: string }[] = [];
  for (const a of ARTIFACTS.filter(x => x.checked)) {
    const outputs = a.outputs(dir);
    if (!outputs.length || !outputs.some(f => fs.existsSync(path.join(dir, f)))) continue;
    const record = path.join(dir, a.record);
    if (!fs.existsSync(record)) {
      out.push({ rebuild: a.rebuild, why: `${a.name} has no record of its inputs` });
    } else if (!outputs.every(f => fs.existsSync(path.join(dir, f)))) {
      out.push({ rebuild: a.rebuild, why: `${a.name} is missing files` });
    } else if (fs.readFileSync(record, 'utf8').trim() !== inputsHash(a.inputs, dir)) {
      out.push({ rebuild: a.rebuild, why: `${a.name} was built from other sources` });
    }
  }
  return out;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const named = () => {
    const a = artifact(args[1] ?? '');
    if (!a) {
      console.error(`check-dist: no artifact '${args[1]}' (${ARTIFACTS.map(x => x.name).join(', ')})`);
      process.exit(2);
    }
    return a;
  };
  if (args[0] === '--hash' && args.length === 2) {
    console.log(inputsHash(named().inputs));
  } else if (args[0] === '--fresh' && args.length === 2) {
    const a = named(), hash = inputsHash(a.inputs);
    if (process.env.FORCE !== '1' && isFresh(a, hash)) process.exit(0);
    fs.rmSync(path.join(root, a.record), { force: true });
    console.log(hash);
    process.exit(1);
  } else if (args[0] === '--record' && args.length === 3) {
    const a = named();
    fs.mkdirSync(path.dirname(path.join(root, a.record)), { recursive: true });
    fs.writeFileSync(path.join(root, a.record), `${args[2]}\n`);
  } else if (args.length) {
    console.error('usage: node scripts/check-dist.ts [--hash <name> | --fresh <name> | --record <name> <hash>]');
    process.exit(2);
  } else if (process.env.SKIP_DIST_CHECK !== '1') {
    const s = stale();
    for (const x of s) console.error(`check-dist: ${x.why}: rebuild ${x.rebuild}`);
    if (s.length) {
      console.error('check-dist: a test run would test old code (SKIP_DIST_CHECK=1 to run it anyway). Without the '
        + 'build tree, copy the package\'s dist/, records included, from a checkout where --hash <name> prints '
        + 'the same as here.');
      process.exit(1);
    }
  }
}
