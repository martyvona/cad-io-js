// WebKit (Safari, every iOS browser) has no Symbol.dispose. Bundlers lower `using` to a helper that falls back to
// Symbol.for('Symbol.dispose') there, so every class a `using` takes must carry that key too, or the viewer's healing
// and tessellation throw "Object is not disposable" on every part. This bundles a lowered `using` over each such
// class, as the viewer's build does, and runs it in JavaScriptCore where the host has it (macOS); skipped elsewhere.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const root = path.resolve(import.meta.dirname, '..');
const jsc = '/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc';
const rolldown = path.join(root, 'node_modules/.bin/rolldown');
const skip = !fs.existsSync(jsc) ? 'no JavaScriptCore (macOS only)' : !fs.existsSync(rolldown) ? 'no rolldown' : false;

test('every disposable class has Symbol.for(\'Symbol.dispose\') where Symbol.dispose is missing (WebKit), and a '
  + 'lowered `using` disposes it', { skip }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'webkit-dispose-'));
  try {
    const src = path.join(dir, 't.ts');
    const pkg = (p: string) => JSON.stringify(path.join(root, 'packages', p));
    fs.writeFileSync(src, [
      `import { Geometry } from ${pkg('cad-geom/src/index.ts')};`,
      `import { Oracle } from ${pkg('cad-oracle/src/index.ts')};`,
      `import { RayShellSide } from ${pkg('cad-oracle/src/shell-side.ts')};`,
      'const k = Symbol.for("Symbol.dispose");',
      'const out = [typeof Symbol.dispose];',
      'for (const c of [Geometry, Oracle, RayShellSide]) {',
      '  let called = 0;',
      '  const o = Object.create(c.prototype); o.dispose = () => { called++; };',
      '  { using x = o; }',
      '  out.push(typeof c.prototype[k] + ":" + called);',
      '}',
      'print(out.join(" "));'].join('\n'));
    const js = path.join(dir, 't.js');
    execFileSync(rolldown, [src, '--format', 'esm', '--platform', 'neutral', '--transform.target', 'es2022', '-o',
      js, '--log-level', 'silent'], { cwd: root, stdio: 'pipe' });
    const out = execFileSync(jsc, ['-m', js], { encoding: 'utf8' }).trim();
    assert.equal(out, 'undefined function:1 function:1 function:1');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
