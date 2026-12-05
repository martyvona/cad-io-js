import assert from 'node:assert/strict';
import { test } from 'node:test';
import { duration, loadSummary, type LoadFacts } from '../src/load-summary.ts';

test('duration: tenths under 10 s, seconds under a minute, then minutes and seconds, then hours and minutes', () => {
  assert.deepEqual([0, 420, 4249, 9949, 9960, 42_000, 59_499, 59_500, 60_000, 370_000, 3_599_499, 3_599_500,
    3_720_000, 36_000_000].map(duration), ['0.0s', '0.4s', '4.2s', '9.9s', '10s', '42s', '59s', '1m00s', '1m00s',
  '6m10s', '59m59s', '1h00m', '1h02m', '10h00m']);
});

const base: LoadFacts = { ms: 370_000, triangles: 2_123_929, parts: { total: 120, failed: 0 },
  meshing: { meshedBy: { primary: 'tess-kerne', fallback: 'smlib', parts: { primary: 117, fallback: 1, mixed: 2 } },
    faces: 5432, fallbackFaces: 41, healMs: 62_000, meshMs: 296_000,
    cacheRun: [{ backend: 'tess-kerne', hits: 1500, failures: 3, misses: 620 }, { backend: 'smlib', hits: 2,
      failures: 0, misses: 178 }] },
  profile: 'medium', target: 'rendering', errors: 2, warnings: 15 };

test('loadSummary: everything, compact', () => {
  assert.equal(loadSummary(base), '6m10s (import 12s, heal 1m02s, mesh 4m56s); medium/rendering tess-kerne/smlib; '
    + '120 parts, 5.4k faces (smlib: 3 parts, 41 faces); 2.3k meshes (1.5k cached), 2.1M tris; 2 errors, 15 warnings');
});

test('loadSummary: what says nothing left out: no errors or warnings, the fallback unused, a share under a '
  + 'hundredth, the breakdown of one share', () => {
  const quiet = { ...base, errors: 0, warnings: 0, parts: { total: 1, failed: 1 },
    meshing: { ...base.meshing!, meshedBy: { ...base.meshing!.meshedBy!, parts: { primary: 1, fallback: 0,
      mixed: 0 } }, fallbackFaces: 0, faces: 1, healMs: 5, meshMs: 360_000,
    cacheRun: [{ backend: 'tess-kerne', hits: 0, failures: 0, misses: 1 }] } };
  assert.equal(loadSummary(quiet), '6m10s (import 10s, mesh 6m00s); medium/rendering tess-kerne/smlib; '
    + '1 part (1 failed), 1 face; 1 mesh, 2.1M tris');
  // (The cache off: no meshes said.)
  const { cacheRun: _c, ...uncached } = quiet.meshing;
  assert.equal(loadSummary({ ...quiet, meshing: uncached }), '6m10s (import 10s, mesh 6m00s); medium/rendering '
    + 'tess-kerne/smlib; 1 part (1 failed), 1 face; 2.1M tris');
  // (The profile or the target alone.)
  assert.match(loadSummary({ ...quiet, target: undefined }), /; medium tess-kerne\/smlib; /);
  assert.match(loadSummary({ ...quiet, profile: undefined }), /; rendering tess-kerne\/smlib; /);
  // (One error, one warning: singular. Healing alone: no breakdown.)
  assert.equal(loadSummary({ ...quiet, errors: 1, warnings: 1, meshing: { ...quiet.meshing, healMs: 0,
    meshMs: 369_000 } }), '6m10s; medium/rendering tess-kerne/smlib; 1 part (1 failed), 1 face; 1 mesh, 2.1M tris; '
    + '1 error, 1 warning');
  // (The fallback's faces alone, or its parts alone.)
  const only = (parts: number, faces: number) => loadSummary({ ...base, meshing: { ...base.meshing!, meshedBy: {
    ...base.meshing!.meshedBy!, parts: { primary: 120 - parts, fallback: parts, mixed: 0 } }, fallbackFaces: faces } });
  assert.match(only(0, 3), /, 5\.4k faces \(smlib: 3 faces\); /);
  assert.match(only(1, 0), /, 5\.4k faces \(smlib: 1 part\); /);
});

test('loadSummary: no fallback backend, and a file with nothing to mesh (a glTF): no parts, profile or backends', () => {
  const { fallback: _, ...alone } = base.meshing!.meshedBy!;
  assert.equal(loadSummary({ ...base, warnings: 0, meshing: { ...base.meshing!, meshedBy: { ...alone, parts: {
    primary: 120, fallback: 0, mixed: 0 } } } }), '6m10s (import 12s, heal 1m02s, mesh 4m56s); medium/rendering '
    + 'tess-kerne; 120 parts, 5.4k faces; 2.3k meshes (1.5k cached), 2.1M tris; 2 errors');
  assert.equal(loadSummary({ ms: 1234, triangles: 999, errors: 0, warnings: 3 }), '1.2s; 999 tris; 3 warnings');
  assert.equal(loadSummary({ ms: 1234, triangles: 999, parts: { total: 0, failed: 0 }, profile: 'medium',
    target: 'rendering', errors: 0, warnings: 0 }), '1.2s; 999 tris');
  // (Even told what would have meshed them.)
  assert.equal(loadSummary({ ms: 1234, triangles: 999, parts: { total: 0, failed: 0 }, meshing: { ...base.meshing!,
    healMs: 600, meshMs: 600 }, errors: 0, warnings: 0 }), '1.2s; 999 tris');
});
