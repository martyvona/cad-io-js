// stepconv's verdicts on a real part with faces OCCT finds unsound (the user's lightarm, AP242, unhealed: healing mends
// those faces): their area can't be checked, an error under the target, so the fallback is asked and mends them;
// without one they're withheld, each with its own error. Needs the built OCCT and SMLib modules and test_corpus/models;
// skipped without them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { occtBuilt, root, run, smlibBuilt, tmp } from './stepconv-helpers.ts';

const lightarm = path.join(root, 'test_corpus/models/lightarm/lightarm-ap242.step');
const skip = !occtBuilt || !smlibBuilt ? 'kerne-occt or kerne-smlib not built' : !fs.existsSync(lightarm)
  ? 'test_corpus/models missing' : false;

test('a face OCCT finds unsound, with no oracle area: withheld without a fallback, its own error saying why and whose '
  + 'mesh; with SMLib, taken from it, no error', { skip }, async () => {
  const out = path.join(tmp, 'lightarm.glb');
  const alone = await run(['-v', '--no-heal', '-b', 'occt', '--fallback', 'none', lightarm, '-o', out]);
  assert.equal(alone.code, 4);
  const said = new RegExp('^ {2}error: face #(\\d+): its mesh can\'t be checked against its area \\(occt '
    + 'finds its geometry unsound\\) \\(occt\'s mesh; an error under the rendering target\'s limits, so withheld\\)$',
  'gm');
  const unsound = [...alone.stderr.matchAll(said)].map((m) => Number(m[1]));
  assert.ok(unsound.length > 0, alone.stderr);
  const withSmlib = await run(['-v', '--no-heal', '-b', 'occt', lightarm, '-o', out]);
  assert.equal(withSmlib.code, 0, withSmlib.stderr);
  for (const id of unsound) {
    assert.ok(!new RegExp(`^ {2}error: face #${id}:`, 'm').test(withSmlib.stderr), `#${id}`);
    const taken = `^ {2}(warning: face #${id}: .*\\(smlib's mesh; a warning under the rendering target's limits\\)`
      + '|.*faces? '
      + `meshed by the fallback backend \\(smlib\\) under the rendering target.*#${id}\\b)`;
    assert.match(withSmlib.stderr, new RegExp(taken, 'm'), `#${id}`);
  }
});
