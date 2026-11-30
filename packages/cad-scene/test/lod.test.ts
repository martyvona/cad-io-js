import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tagged } from './models.ts';
import { addLod, chooseLod, dropSourceDegenerate, exportView, identity, levelFrom, levelJson, tessellateScene,
  type Lod, type Mesh, type Part, type Scene } from '../src/index.ts';

const mesh = (n: number): Mesh => ({ origin: [0, 0, 0], positions: new Float32Array(9 * n),
  indices: Uint32Array.from({ length: 3 * n }, (_, i) => i), faces: [] });
const part = (): Part => ({ name: 'p', sources: [], properties: {}, origin: [0, 0, 0], lods: [] });
const triangles = (l: Lod | undefined) => (l ? l.mesh.indices.length / 3 : 0);

test('addLod: finest first, those without a deflection after; ours replace ours at the same settings', () => {
  const p = part();
  addLod(p, { mesh: mesh(1), from: 'source' });
  addLod(p, { mesh: mesh(10), from: 'tessellated', linearDeflection: 0.2, angularDeflection: 0.5, backend: 'B' });
  addLod(p, { mesh: mesh(50), from: 'tessellated', linearDeflection: 0.05, angularDeflection: 0.5, backend: 'B' });
  addLod(p, { mesh: mesh(20), from: 'source', linearDeflection: 0.1 });
  assert.deepEqual(p.lods.map(triangles), [50, 20, 10, 1]);
  // The same backend and settings: replaced (in place of the old, by its deflection); another backend: beside it.
  addLod(p, { mesh: mesh(11), from: 'tessellated', linearDeflection: 0.2, angularDeflection: 0.5, backend: 'B' });
  addLod(p, { mesh: mesh(12), from: 'tessellated', linearDeflection: 0.2, angularDeflection: 0.5, backend: 'C' });
  assert.deepEqual(p.lods.map(triangles), [50, 20, 11, 12, 1]);
  // Rounding through degrees doesn't make a second.
  addLod(p, { mesh: mesh(13), from: 'tessellated', linearDeflection: 0.2,
    angularDeflection: (0.5 * 180 / Math.PI) * Math.PI / 180, backend: 'C' });
  assert.deepEqual(p.lods.map(triangles), [50, 20, 11, 13, 1]);
});

test('levels at another smallest angle are others: kept beside, chosen only when asked for', () => {
  const p = part();
  const at = (minAngle: number | undefined, n: number): Lod => ({ mesh: mesh(n), from: 'tessellated',
    linearDeflection: 0.1, angularDeflection: 0.26, ...(minAngle !== undefined ? { minAngle } : {}), backend: 'B' });
  addLod(p, at(undefined, 10));
  addLod(p, at(0.2, 20));
  addLod(p, at(0.2, 21));
  assert.deepEqual(p.lods.map(triangles).sort(), [10, 21]);
  assert.equal(triangles(chooseLod(p, { linearDeflection: 0.1, angularDeflection: 0.26 })), 10);
  assert.equal(triangles(chooseLod(p, { linearDeflection: 0.1, angularDeflection: 0.26, minAngle: 0.2 })), 21);
});

test('a level\'s smallest angle through our extras\' JSON: kept where given (0 too), absent where not', () => {
  const l = (minAngle?: number): Lod => ({ mesh: mesh(1), from: 'tessellated', linearDeflection: 0.1,
    angularDeflection: 0.26, ...(minAngle !== undefined ? { minAngle } : {}), backend: 'B' });
  assert.equal(levelFrom(levelJson(l(0.2))).minAngle, 0.2);
  assert.equal(levelFrom(levelJson(l(0))).minAngle, 0);
  assert.ok(!('minAngle' in levelFrom(levelJson(l()))));
  assert.ok(!('minAngle' in levelFrom({ minAngle: -1 })));
});

test('chooseLod: ours at the settings; else the coarsest not coarser, or the finest coarser; else the finest', () => {
  const p = part();
  assert.equal(chooseLod(p), undefined);
  addLod(p, { mesh: mesh(1), from: 'source' });
  assert.equal(triangles(chooseLod(p, { linearDeflection: 0.1 })), 1);
  addLod(p, { mesh: mesh(20), from: 'source', linearDeflection: 0.1 });
  addLod(p, { mesh: mesh(10), from: 'tessellated', linearDeflection: 0.2, angularDeflection: 0.5, backend: 'B' });
  addLod(p, { mesh: mesh(50), from: 'tessellated', linearDeflection: 0.05, angularDeflection: 0.26, backend: 'B' });
  // Exactly ours.
  assert.equal(triangles(chooseLod(p, { linearDeflection: 0.2, angularDeflection: 0.5 })), 10);
  // Not ours at these settings (another angle): the coarsest at or under 0.2, which is ours at 0.2 all the same.
  assert.equal(triangles(chooseLod(p, { linearDeflection: 0.2, angularDeflection: 0.1 })), 10);
  // Two of ours at 0.2, by angle: each exactly at its own settings, whatever their order.
  addLod(p, { mesh: mesh(15), from: 'tessellated', linearDeflection: 0.2, angularDeflection: 0.1, backend: 'B' });
  assert.equal(triangles(chooseLod(p, { linearDeflection: 0.2, angularDeflection: 0.1 })), 15);
  assert.equal(triangles(chooseLod(p, { linearDeflection: 0.2, angularDeflection: 0.5 })), 10);
  // 0.15: the coarsest not coarser, the source's 0.1; 0.01: all coarser, the finest of them (0.05).
  assert.equal(triangles(chooseLod(p, { linearDeflection: 0.15 })), 20);
  assert.equal(triangles(chooseLod(p, { linearDeflection: 0.01 })), 50);
  // Nothing wanted: the finest.
  assert.equal(triangles(chooseLod(p)), 50);
});

test('exportView uses each part\'s chosen level; tessellateScene adds its meshes as levels', async () => {
  const scene: Scene = {
    unit: 'millimetre', materials: [], layers: [], overrides: [], properties: {}, diagnostics: [],
    components: [{ name: 'c', sources: [], properties: {}, parts: [{ part: 0, transform: identity() }],
      children: [] }],
    roots: [{ component: 0, transform: identity(), sources: [], properties: {} }],
    parts: [{ ...part(), brep: { format: 'step', model: tagged() } }],
  };
  addLod(scene.parts[0]!, { mesh: mesh(3), from: 'source' });
  const tess = {
    info: { name: 'fake', version: '9', license: 'x', formats: ['cad-brep' as const], supportsFaceIds: true,
      supportsEdges: false, supportsCurves: false },
    init: async () => {}, dispose: () => {},
    tessellate: async (req: { linearDeflection: number }) => ({ origin: [0, 0, 0] as [number, number, number],
      positions: new Float32Array(9 * 7), indices: Uint32Array.from({ length: req.linearDeflection < 0.1 ? 21 : 6 },
        (_, i) => i), faces: [], diagnostics: [] }),
  };
  // (The fake's triangles are all at one point: kept, not dropped as degenerate.)
  const o = { angularDeflection: 0.5, dropDegenerate: false, orient: false };
  await tessellateScene(scene, tess, { ...o, linearDeflection: 0.2 });
  await tessellateScene(scene, tess, { ...o, linearDeflection: 0.05 });
  const lods = scene.parts[0]!.lods;
  assert.deepEqual(lods.map((l) => [l.from, l.linearDeflection, l.backend, triangles(l)]),
    [['tessellated', 0.05, 'fake 9', 7], ['tessellated', 0.2, 'fake 9', 2], ['source', undefined, undefined, 3]]);
  const looked = (o: Parameters<typeof exportView>[1]) => exportView(scene, o).looks[0]!.indices.length / 3;
  assert.equal(looked({ linearDeflection: 0.2, angularDeflection: 0.5 }), 2);
  assert.equal(looked({ linearDeflection: 0.05, angularDeflection: 0.5 }), 7);
  assert.equal(looked({}), 7);
  // Again at 0.2: replaced, not added; failing at 0.05 removes ours at 0.05.
  await tessellateScene(scene, tess, { ...o, linearDeflection: 0.2 });
  assert.equal(scene.parts[0]!.lods.length, 3);
  tess.tessellate = async () => { throw new Error('boom'); };
  await tessellateScene(scene, tess, { ...o, linearDeflection: 0.05 });
  assert.deepEqual(scene.parts[0]!.lods.map((l) => l.linearDeflection), [0.2, undefined]);
});

test('dropSourceDegenerate: levels from the source lose triangles with two corners at one position, ours keep '
  + 'theirs; a diagnostic per part', () => {
  // Faces 7 and 8, the second's triangle with its second corner where vertex 1 is (another vertex).
  const flat = (): Mesh => ({ origin: [0, 0, 0], positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0, 0),
    indices: Uint32Array.of(0, 1, 2, 1, 3, 2), faces: [{ source: 7, start: 0, count: 3 }, { source: 8, start: 3,
      count: 3 }] });
  const shared = flat();
  const parts: Part[] = [0, 1, 2, 3].map((k) => ({ ...part(), name: `p${k}`, sources: [{ format: 'f', id: k }] }));
  addLod(parts[0]!, { mesh: shared, from: 'source' });
  addLod(parts[1]!, { mesh: shared, from: 'source' });
  addLod(parts[2]!, { mesh: flat(), from: 'tessellated', linearDeflection: 0.1, backend: 'b' });
  addLod(parts[3]!, { mesh: mesh(1), from: 'source' });
  parts[3]!.lods[0]!.mesh.positions.set([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const scene: Scene = { unit: 'millimetre', materials: [], layers: [], overrides: [], properties: {},
    diagnostics: [], components: [], roots: [], parts };
  assert.equal(dropSourceDegenerate(scene), 2);
  for (const k of [0, 1]) {
    const m = parts[k]!.lods[0]!.mesh;
    assert.deepEqual(Array.from(m.indices), [0, 1, 2]);
    assert.deepEqual(m.faces, [{ source: 7, start: 0, count: 3 }, { source: 8, start: 3, count: 0 }]);
  }
  // The shared mesh repaired once, for both.
  assert.equal(parts[0]!.lods[0]!.mesh, parts[1]!.lods[0]!.mesh);
  assert.equal(triangles(parts[2]!.lods[0]), 2);
  assert.equal(triangles(parts[3]!.lods[0]), 1);
  assert.deepEqual(scene.diagnostics, [0, 1].map((id) => ({ severity: 'info',
    message: '1 degenerate triangle dropped (two corners at one position)', source: { format: 'f', id } })));
  assert.equal(dropSourceDegenerate(scene), 0);
});

test('levels at another edges\' angle are others; one wanted without an edges\' angle takes any; the angle kept in '
  + 'our extras', () => {
  const p = part();
  const at = (edge: number | undefined, n: number): Lod => ({ mesh: mesh(n), from: 'tessellated',
    linearDeflection: 0.1, angularDeflection: 0.26, ...(edge !== undefined ? { edgeAngularDeflection: edge } : {}),
    backend: 'B' });
  addLod(p, at(0.13, 10));
  addLod(p, at(0.26, 20));
  addLod(p, at(0.26, 21));
  assert.deepEqual(p.lods.map(triangles).sort(), [10, 21]);
  assert.equal(triangles(chooseLod(p, { linearDeflection: 0.1, angularDeflection: 0.26,
    edgeAngularDeflection: 0.13 })), 10);
  assert.equal(triangles(chooseLod(p, { linearDeflection: 0.1, angularDeflection: 0.26,
    edgeAngularDeflection: 0.26 })), 21);
  assert.ok([10, 21].includes(triangles(chooseLod(p, { linearDeflection: 0.1, angularDeflection: 0.26 }))));
  assert.equal(levelFrom(levelJson(at(0.13, 1))).edgeAngularDeflection, 0.13);
  assert.ok(!('edgeAngularDeflection' in levelFrom(levelJson(at(undefined, 1)))));
  assert.ok(!('edgeAngularDeflection' in levelFrom({ edgeAngularDeflection: 0 })));
});

test('tessellateScene asks for and keeps the profile\'s edges\' angle, an angle given alone leaving it', async () => {
  for (const [opts, edge] of [[{ profile: 'coarse' }, Math.PI / 12], [{ angularDeflection: 0.4 }, Math.PI / 24],
    [{ angularDeflection: 0.4, edgeAngularDeflection: 0.3 }, 0.3]] as const) {
    const scene: Scene = {
      unit: 'millimetre', materials: [], layers: [], overrides: [], properties: {}, diagnostics: [],
      components: [{ name: 'c', sources: [], properties: {}, parts: [{ part: 0, transform: identity() }],
        children: [] }],
      roots: [{ component: 0, transform: identity(), sources: [], properties: {} }],
      parts: [{ ...part(), brep: { format: 'step', model: tagged() } }],
    };
    const seen: number[] = [];
    const t = { info: { name: 'fake', version: '1', license: 'x', formats: ['cad-brep' as const],
      supportsFaceIds: true, supportsEdges: false, supportsCurves: false }, async init() {}, dispose() {},
    async tessellate(req: { origin?: [number, number, number]; edgeAngularDeflection?: number }) {
      seen.push(req.edgeAngularDeflection!);
      return { origin: req.origin ?? [0, 0, 0] as [number, number, number],
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]), faces: [],
        diagnostics: [] };
    } };
    await tessellateScene(scene, t, { ...opts, orient: false, join: false, fill: false, manifold: false });
    assert.ok(seen.length > 0);
    for (const e of seen) assert.ok(Math.abs(e - edge) < 1e-12, `${JSON.stringify(opts)}: ${e}`);
    for (const p of scene.parts) for (const l of p.lods.filter((x) => x.from === 'tessellated')) {
      assert.ok(Math.abs(l.edgeAngularDeflection! - edge) < 1e-12);
    }
  }
});

test('tessellateScene outlines at the edges\' angle; a part failing at one edges\' angle keeps its level at '
  + 'another', async () => {
  const angles: number[] = [];
  const scene: Scene = {
    unit: 'millimetre', materials: [], layers: [], overrides: [], properties: {}, diagnostics: [],
    components: [{ name: 'c', sources: [], properties: {}, parts: [{ part: 0, transform: identity() }],
      children: [] }],
    roots: [{ component: 0, transform: identity(), sources: [], properties: {} }],
    parts: [{ ...part(), brep: { format: 'step', model: tagged(), outline: (o) => {
      angles.push(o.angularDeflection);
      return { faces: [], positions: new Float32Array(), outlines: [] };
    } } }],
  };
  const t = { info: { name: 'fake', version: '1', license: 'x', formats: ['cad-brep' as const],
    supportsFaceIds: true, supportsEdges: false, supportsCurves: false }, async init() {}, dispose() {},
  async tessellate(req: { origin?: [number, number, number] }) {
    return { origin: req.origin ?? [0, 0, 0] as [number, number, number],
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]), faces: [],
      diagnostics: [] };
  } };
  const o = { linearDeflection: 0.1, angularDeflection: 0.4, orient: false, join: false, fill: false,
    manifold: false };
  await tessellateScene(scene, t, { ...o, edgeAngularDeflection: 0.3, outlines: true });
  assert.ok(angles.length > 0);
  for (const a of angles) assert.equal(a, 0.3);
  t.tessellate = async () => { throw new Error('boom'); };
  await tessellateScene(scene, t, { ...o, edgeAngularDeflection: 0.1 });
  assert.deepEqual(scene.parts[0]!.lods.filter((l) => l.from === 'tessellated').map((l) => l.edgeAngularDeflection),
    [0.3]);
  await tessellateScene(scene, t, { ...o, edgeAngularDeflection: 0.3 });
  assert.deepEqual(scene.parts[0]!.lods.filter((l) => l.from === 'tessellated'), []);
});
