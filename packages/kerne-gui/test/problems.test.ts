import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Diagnostic } from '@ncotb/cad-scene';
import { CAUSES_HEAD } from '@ncotb/tess-kerne/causes';
import { meshedByOf } from '../src/model-load.ts';
import { cacheRunText, faceCausesOf, meshedByText, problemCounts, problemIds, problemRows, targetWarning } from
  '../src/problems.ts';

test('problem rows: one kind, in order; the source\'s id', () => {
  const src = (id: number) => ({ format: 'step', id });
  const d: Diagnostic[] = [
    { severity: 'warning', message: 'w1', source: src(12) },
    { severity: 'info', message: 'i' },
    { severity: 'error', message: 'e1' },
    { severity: 'warning', message: 'w2' },
    { severity: 'error', message: 'e2', source: src(7) },
  ];
  assert.deepEqual(problemRows(d), [['error', 'e1'], ['error #7', 'e2']]);
  assert.deepEqual(problemRows(d, 'error'), problemRows(d));
  assert.deepEqual(problemRows(d, 'warning'), [['warning #12', 'w1'], ['warning', 'w2']]);
  assert.deepEqual(problemRows([{ severity: 'info', message: 'i' }, { severity: 'warning', message: 'w' }]), []);
  assert.deepEqual(problemRows([{ severity: 'info', message: 'i' }], 'warning'), []);
});

test('problem counts: errors then warnings, each only when there are some, singular for one', () => {
  const d = (e: number, w: number): Diagnostic[] => [
    ...Array.from({ length: w }, () => ({ severity: 'warning' as const, message: 'w' })),
    { severity: 'info', message: 'i' },
    ...Array.from({ length: e }, () => ({ severity: 'error' as const, message: 'e' }))];
  assert.equal(problemCounts(d(12, 3)), '12 errors, 3 warnings');
  assert.equal(problemCounts(d(12, 0)), '12 errors');
  assert.equal(problemCounts(d(0, 3)), '3 warnings');
  assert.equal(problemCounts(d(1, 1)), '1 error, 1 warning');
  assert.equal(problemCounts(d(0, 0)), '');
});

test('problem rows: a failed-faces error\'s causes on a line after its message, from its own part\'s by-cause '
  + 'diagnostic, grouped by cause with their faces; other errors as they are; two columns always', () => {
  const src = (id: number) => ({ format: 'step', id });
  const d: Diagnostic[] = [
    { severity: 'error', message: 'part failed to build', source: src(9) },
    { severity: 'error', message: '3 faces failed to mesh: #445, #446, #447', source: src(453) },
    { severity: 'error', message: 'part timed out', source: src(453) },
    { severity: 'info', message: `${CAUSES_HEAD}noConvergence: meshed past its deflection 2 (#445, #447); singular: a `
      + 'seam\'s side 1 (#446)', source: src(453) },
    // Another part's causes, and an error of a part without any.
    { severity: 'info', message: `${CAUSES_HEAD}invalidModel: x 1 (#12)`, source: src(11) },
    { severity: 'error', message: '1 faces failed to mesh: #30', source: src(29) },
  ];
  assert.deepEqual(problemRows(d), [['error #9', 'part failed to build'],
    ['error #453', '3 faces failed to mesh: #445, #446, #447\nnoConvergence: meshed past its deflection (#445, '
      + '#447); singular: a seam\'s side (#446)'], ['error #453', 'part timed out'],
    ['error #29', '1 faces failed to mesh: #30']]);
  // Without causes (another backend's failures): the messages alone.
  assert.deepEqual(problemRows(d.filter((x) => x.severity === 'error')).map((r) => r[1]), [
    'part failed to build', '3 faces failed to mesh: #445, #446, #447', 'part timed out',
    '1 faces failed to mesh: #30']);
  assert.deepEqual([...faceCausesOf(d)], [[445, 'noConvergence: meshed past its deflection'],
    [447, 'noConvergence: meshed past its deflection'], [446, 'singular: a seam\'s side'], [12, 'invalidModel: x']]);
});

test('the target\'s warnings: listed apart, not counted; the other warnings as before', () => {
  const src = (id: number) => ({ format: 'step', id });
  const d: Diagnostic[] = [
    { severity: 'warning', message: '14 faces warned of (f 14) under the rendering target', source: src(3812) },
    { severity: 'warning', message: 'face #64: folded (tess-kerne\'s mesh, under the analysis target)',
      source: src(64) },
    { severity: 'warning', message: 'reference beyond the largest instance id', source: src(69) },
    // (An error under the target is an error.)
    { severity: 'error', message: 'face #65: no triangles (tess-kerne\'s mesh, withheld, under the rendering target)',
      source: src(65) },
    { severity: 'warning', message: 'meshed under the plain target' },
  ];
  assert.deepEqual(d.map(targetWarning), [true, true, false, false, false]);
  assert.equal(problemCounts(d), '1 error, 2 warnings');
  assert.deepEqual(problemRows(d, 'warning'), [['warning #69', 'reference beyond the largest instance id'],
    ['warning', 'meshed under the plain target']]);
  assert.deepEqual(problemRows(d, 'target').map((r) => r[0]), ['warning #3812', 'warning #64']);
  assert.deepEqual(problemIds(d, 'target'), [3812, 64]);
  assert.equal(problemCounts(d.slice(0, 2)), '');
});

test('a failed face\'s cause: its backend\'s, else the target\'s error naming it (the face its source)', () => {
  const src = (id: number) => ({ format: 'step', id });
  const d: Diagnostic[] = [
    { severity: 'info', message: `${CAUSES_HEAD}invalidModel: an edge not sampled 1 (#65)`, source: src(62) },
    { severity: 'error', message: 'face #65: no triangles (tess-kerne\'s mesh, withheld, under the rendering target)',
      source: src(65) },
    { severity: 'error', message: 'face #70: folded (4 folds, 9 % of its mesh\'s area) (smlib\'s mesh, withheld, '
      + 'under the rendering target)', source: src(70) },
    // (Not the face's own source, nor an error: no cause.)
    { severity: 'error', message: 'face #71: no triangles', source: src(62) },
    { severity: 'warning', message: 'face #72: folded (tess-kerne\'s mesh, under the rendering target)',
      source: src(72) },
  ];
  assert.deepEqual([...faceCausesOf(d)], [[65, 'invalidModel: an edge not sampled'],
    [70, 'folded (4 folds, 9 % of its mesh\'s area) (smlib\'s mesh, withheld, under the rendering target)']]);
});

test('whose meshes: by each mesh\'s backend, the primary\'s, the fallback\'s, or the primary\'s with its faces', () => {
  assert.deepEqual(meshedByOf('tess-kerne+smlib', ['tess-kerne 0.3.0', 'smlib abc', 'smlib',
    'tess-kerne 0.3.0, with 1 face by smlib abc', 'tess-kerne with faces from smlib', undefined]), {
    primary: 'tess-kerne', fallback: 'smlib', parts: { primary: 2, fallback: 2, mixed: 2 } });
  // (Another backend's name starting as the fallback's is not it.)
  assert.deepEqual(meshedByOf('occt+smlib', ['smlibx 1', 'occt 8, with 1 face by smlibx']).parts,
    { primary: 2, fallback: 0, mixed: 0 });
  assert.deepEqual(meshedByOf('tess-kerne', ['tess-kerne 1', 'tess-kerne 1']), { primary: 'tess-kerne',
    parts: { primary: 2, fallback: 0, mixed: 0 } });
});

test("the mesh cache's part in the last meshing in words: each backend's answered and meshed anew, the cached "
  + 'failures said; one backend; no requests, nothing', () => {
  assert.equal(cacheRunText([{ backend: 'tess-kerne', hits: 10, failures: 0, misses: 59 },
    { backend: 'smlib', hits: 2, failures: 1, misses: 3 }]),
  "The last meshing's 74 mesh requests: 12 answered by the mesh cache (10 tess-kerne, 2 smlib), 1 of them cached "
    + 'failures, 62 meshed anew (59 tess-kerne, 3 smlib).');
  assert.equal(cacheRunText([{ backend: 'occt', hits: 0, failures: 0, misses: 1 }]),
    "The last meshing's 1 mesh request: 0 answered by the mesh cache (occt), 1 meshed anew (occt).");
  assert.equal(cacheRunText([{ backend: 'tess-kerne', hits: 0, failures: 0, misses: 0 }]), '');
});

test('whose meshes in words: the counts, each backend named; one part, its; none meshed, nothing', () => {
  assert.equal(meshedByText({ primary: 'tess-kerne', fallback: 'smlib', parts: { primary: 9, fallback: 2, mixed: 1 } }),
    '12 parts meshed: 9 by tess-kerne (the primary backend), 2 by smlib (the fallback backend), 1 by tess-kerne with '
    + 'some of its faces by smlib.');
  assert.equal(meshedByText({ primary: 'tess-kerne', fallback: 'smlib', parts: { primary: 1, fallback: 0, mixed: 3 } }),
    '4 parts meshed: 1 by tess-kerne (the primary backend), 0 by smlib (the fallback backend), 3 by tess-kerne with '
    + 'some of their faces by smlib.');
  assert.equal(meshedByText({ primary: 'tess-kerne', parts: { primary: 1, fallback: 0, mixed: 0 } }),
    '1 part meshed, by tess-kerne (no fallback backend).');
  assert.equal(meshedByText({ primary: 'tess-kerne', fallback: 'smlib', parts: { primary: 0, fallback: 0, mixed: 0 } }),
    '');
});
