import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_MESH_PROFILE, EDGE_ANGLE_RATIO, edgeAngle, MESH_PROFILE_NAMES, MESH_PROFILES, meshDeflections,
  meshProfileOf } from '../src/index.ts';

const degrees = (rad: number) => Math.round(rad * 180 / Math.PI * 1e9) / 1e9;

test('meshing profiles: their values, medium by default', () => {
  assert.deepEqual(MESH_PROFILE_NAMES, ['coarse', 'medium', 'fine']);
  assert.deepEqual(MESH_PROFILE_NAMES.map((n) => [MESH_PROFILES[n].linearDeflection,
    degrees(MESH_PROFILES[n].angularDeflection), degrees(MESH_PROFILES[n].edgeAngularDeflection)]),
  [[0.2, 30, 15], [0.1, 15, 7.5], [0.05, 7.5, 3.75]]);
  assert.equal(DEFAULT_MESH_PROFILE, 'medium');
  assert.deepEqual(meshDeflections(), MESH_PROFILES.medium);
});

test('meshDeflections: a profile, each value replaced if given; an unknown profile is a caller bug', () => {
  assert.deepEqual(meshDeflections({ profile: 'coarse' }), MESH_PROFILES.coarse);
  assert.deepEqual(meshDeflections({ profile: 'fine', linearDeflection: 0.03 }), { linearDeflection: 0.03,
    angularDeflection: MESH_PROFILES.fine.angularDeflection, edgeAngularDeflection: MESH_PROFILES.fine
      .edgeAngularDeflection });
  // An angle given alone: the profile's edge angle kept (the two are independent), whatever the profile.
  assert.equal(EDGE_ANGLE_RATIO, 0.5);
  assert.deepEqual(meshDeflections({ angularDeflection: 0.5 }), { linearDeflection: 0.1, angularDeflection: 0.5,
    edgeAngularDeflection: MESH_PROFILES.medium.edgeAngularDeflection });
  assert.deepEqual(meshDeflections({ profile: 'fine', angularDeflection: 0.01 }), { linearDeflection: 0.05,
    angularDeflection: 0.01, edgeAngularDeflection: MESH_PROFILES.fine.edgeAngularDeflection });
  // An edges' angle given alone: the profile's faces' angle kept; both given: both kept.
  assert.deepEqual(meshDeflections({ profile: 'coarse', edgeAngularDeflection: 0.1 }), { linearDeflection: 0.2,
    angularDeflection: MESH_PROFILES.coarse.angularDeflection, edgeAngularDeflection: 0.1 });
  assert.deepEqual(meshDeflections({ angularDeflection: 0.5, edgeAngularDeflection: 0.4 }),
    { linearDeflection: 0.1, angularDeflection: 0.5, edgeAngularDeflection: 0.4 });
  assert.throws(() => meshDeflections({ profile: 'rough' as 'fine' }), /unknown meshing profile: rough/);
});

test('meshProfileOf: the profile with exactly these deflections, else none (custom)', () => {
  for (const n of MESH_PROFILE_NAMES) assert.equal(meshProfileOf({ ...MESH_PROFILES[n] }), n);
  assert.equal(meshProfileOf({ linearDeflection: 0.1, angularDeflection: 0.5 }), undefined);
  assert.equal(meshProfileOf({ ...MESH_PROFILES.fine, linearDeflection: 0.03 }), undefined);
  // The edges' angle compared too: another one is custom; none stated is edgeAngle's default (half), so medium's.
  assert.equal(meshProfileOf({ ...MESH_PROFILES.medium, edgeAngularDeflection: MESH_PROFILES.medium
    .angularDeflection }), undefined);
  assert.equal(meshProfileOf({ linearDeflection: 0.1, angularDeflection: MESH_PROFILES.medium.angularDeflection }),
    'medium');
});

test('edgeAngle: a request\'s or deflections\' own edges\' angle, else half the faces\'', () => {
  assert.equal(edgeAngle({ angularDeflection: 0.4 }), 0.2);
  assert.equal(edgeAngle({ angularDeflection: 0.4, edgeAngularDeflection: 0.3 }), 0.3);
});
