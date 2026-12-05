// scripts/check-dist.ts on a throwaway checkout: an artifact is stale when an input changes (committed or not, whatever
// its time says), is deleted or is added, or when it has no record; ignored files and other paths aren't inputs; an
// artifact not built is skipped; isFresh is what the build scripts skip by.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ARTIFACTS, artifact, inputsHash, isFresh, MODULES, stale } from '../scripts/check-dist.ts';

const smlib = artifact('kerne_smlib.wasm')!;
const src = 'packages/kerne-smlib/native/smlib_tess.cpp';

function checkout(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-dist-'));
  const write = (f: string, s: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), s);
  };
  write(src, 'void a() {}\n');
  write('packages/kerne-smlib/build.sh', 'em++\n');
  write('third_party/pull.sh', 'git\n');
  write('README.md', 'not an input\n');
  write('.gitignore', '*.o\n');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir });
  git('init', '-q');
  git('add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x');
  for (const f of smlib.outputs(dir)) write(f, 'built');
  write(smlib.record, `${inputsHash(smlib.inputs, dir)}\n`);
  return dir;
}

function inCheckout(f: (dir: string) => void): void {
  const dir = checkout();
  try { f(dir); } finally { fs.rmSync(dir, { recursive: true }); }
}

test('check-dist: an artifact whose record is the working tree\'s inputs passes; others\' paths and ignored files '
  + 'aren\'t inputs; one not built is skipped', () => inCheckout((dir) => {
  assert.deepEqual(stale(dir), []);
  assert.ok(isFresh(smlib, inputsHash(smlib.inputs, dir), dir));
  fs.writeFileSync(path.join(dir, 'README.md'), 'changed, not an input\n');
  fs.writeFileSync(path.join(dir, 'packages/kerne-smlib/native/ignored.o'), 'ignored\n');
  assert.deepEqual(stale(dir), []);
  // Not built at all: nothing to say.
  for (const f of smlib.outputs(dir)) fs.rmSync(path.join(dir, f));
  assert.deepEqual(stale(dir), []);
  assert.ok(!isFresh(smlib, inputsHash(smlib.inputs, dir), dir));
}));

test('check-dist: an input changed (uncommitted, staged, or with its old time put back), deleted or added (tracked or '
  + 'not), or no record, or a file missing: stale, naming what to rebuild', () => {
  const file = (d: string) => path.join(d, src);
  const cases: [string, (dir: string) => void, RegExp][] = [
    ['changed', d => fs.appendFileSync(file(d), '// x\n'), /other/],
    ['staged', d => {
      fs.appendFileSync(file(d), '// x\n');
      execFileSync('git', ['add', '-A'], { cwd: d });
    }, /other/],
    // A mutant restored as a copy that keeps times does: the content differs, the time is the old one.
    ['changed, its time put back', d => {
      const { atime, mtime } = fs.statSync(file(d));
      fs.writeFileSync(file(d), 'void b() {}\n');
      fs.utimesSync(file(d), atime, mtime);
    }, /other/],
    ['deleted', d => fs.rmSync(path.join(d, 'third_party/pull.sh')), /other/],
    ['renamed, the same contents', d => fs.renameSync(file(d), path.join(d, 'packages/kerne-smlib/native/other.cpp')),
      /other/],
    ['added, untracked', d => fs.writeFileSync(path.join(d, 'packages/kerne-smlib/native/new.cpp'), '\n'), /other/],
    ['added', d => {
      fs.writeFileSync(path.join(d, 'packages/kerne-smlib/native/new.cpp'), '\n');
      execFileSync('git', ['add', '-A'], { cwd: d });
    }, /other/],
    ['no record', d => fs.rmSync(path.join(d, smlib.record)), /no record/],
    ['a file missing', d => fs.rmSync(path.join(d, smlib.outputs(d)[1]!)), /missing/],
  ];
  for (const [name, change, why] of cases) {
    inCheckout((dir) => {
      change(dir);
      const s = stale(dir);
      assert.equal(s.length, 1, name);
      assert.match(s[0]!.why, why, name);
      assert.match(s[0]!.rebuild, /^kerne-smlib /, name);
      assert.ok(!isFresh(smlib, inputsHash(smlib.inputs, dir), dir), name);
    });
  }
});

test('check-dist: a change undone is fresh again, whatever the times (a mutant restored, a branch and back)', () =>
  inCheckout((dir) => {
    const f = path.join(dir, src), before = inputsHash(smlib.inputs, dir), text = fs.readFileSync(f);
    fs.writeFileSync(f, 'void mutant() {}\n');
    assert.notEqual(inputsHash(smlib.inputs, dir), before);
    fs.writeFileSync(f, text);
    fs.utimesSync(f, new Date(2001, 0, 1), new Date(2001, 0, 1));
    assert.equal(inputsHash(smlib.inputs, dir), before);
    assert.deepEqual(stale(dir), []);
  }));

test('check-dist: the test binaries\' files are one per native/test/*_test.cpp, natively and as WebAssembly', () => {
  const t = artifact('cad-geom tests')!, root = path.join(import.meta.dirname, '..');
  const sources = fs.readdirSync(path.join(root, 'packages/cad-geom/native/test')).filter(f => f.endsWith('_test.cpp'));
  assert.ok(sources.length > 0);
  assert.deepEqual(t.outputs(root), sources.sort().flatMap(f => [`packages/cad-geom/build/test/native/${
    f.slice(0, -4)}`, `packages/cad-geom/build/test/wasm/${f.slice(0, -4)}.js`]));
});

test('check-dist: every artifact\'s inputs are paths the repository tracks, its build script among them; names unique',
  () => {
    const root = path.join(import.meta.dirname, '..');
    assert.equal(new Set(ARTIFACTS.map(a => a.name)).size, ARTIFACTS.length);
    assert.ok(MODULES.length === 6 && MODULES.every(m => m.checked));
    for (const a of ARTIFACTS) {
      for (const p of a.inputs) {
        const listed = execFileSync('git', ['ls-files', '--', p], { cwd: root, encoding: 'utf8' });
        assert.ok(listed.trim(), `${a.name}: ${p} tracks nothing`);
      }
      const pkg = a.record.split('/').slice(0, 2).join('/');
      assert.ok(a.inputs.some(p => p.startsWith(`${pkg}/build`)), `${a.name}: its build script`);
    }
  });
