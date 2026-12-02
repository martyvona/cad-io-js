import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { addLod, boundScene, exportView, identity, multiply, partInstances, placedName, pruneView, rigidPlacements,
  scaleMesh, scaling, tessellateScene, validate, viewDifferences, type Mat4, type Mesh, type Occurrence, type PartRef,
  type Scene } from '@ncotb/cad-scene';
import { threejsJson } from '@ncotb/threejs-export';
import { StepTessellator } from '@ncotb/step-export';
import { importStep } from '@ncotb/step-import';
import { OcctTessellator } from '@ncotb/kerne-occt';
import { importThreejs } from '../src/index.ts';

const translation = (x: number, y: number, z: number): Mat4 => {
  const m = identity();
  m[12] = x; m[13] = y; m[14] = z;
  return m;
};

// The plate: faces 8, 7 and 9 (7 blue: its looks' triangles reordered by colour), an edge and a seam; the wire: a
// curve and a point.
const plate = (): Mesh => ({
  origin: [1, 0, 0],
  positions: Float32Array.of(0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0.1, 2, 2, 0),
  normals: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1),
  indices: Uint32Array.of(0, 1, 2, 0, 2, 3, 1, 4, 2),
  faces: [{ source: 8, start: 0, count: 3 }, { source: 7, start: 3, count: 3 }, { source: 9, start: 6, count: 3 }],
  edgePositions: Float32Array.of(0, 0, 0, 1, 1, 0, 1, 0, 0, 1, 1, 0, 2, 2, 2),
  edges: [{ source: 4, start: 0, count: 2, kind: 'shared', dihedral: 0.5 },
    { source: null, start: 2, count: 3, kind: 'seam' }],
});
const wire = (): Mesh => ({
  origin: [0, 0, 0], positions: new Float32Array(0), indices: new Uint32Array(0), faces: [],
  curvePositions: Float32Array.of(0, 0, 0, 1, 0, 0, 1, 1, 0), curves: [{ source: 9, start: 0, count: 3 }],
  points: Float32Array.of(5, 5, 5), pointSources: [11],
});

// An assembly with three instances of a subassembly holding the plate (in inches; green, face 7 blue) twice and the
// wire: the second instance red by override, the third hidden; the plate's second placement in the subassembly
// hidden by its reference. Materials: 0 red half opaque, 1 green, 2 blue.
function scene(): Scene {
  const occ = (component: number, t: Mat4, name?: string) => ({ component, transform: t,
    sources: [{ format: 'step', id: 100 + component }], properties: {}, ...(name ? { name } : {}) });
  const part = (name: string) => ({ name, sources: [{ format: 'step', id: 50 }], properties: { pn: 'X-1' },
    origin: [0, 0, 0] as [number, number, number], lods: [] });
  const s: Scene = {
    unit: 'millimetre',
    components: [
      { name: 'asm', sources: [], properties: {}, parts: [],
        children: [occ(1, translation(100, 0, 0), 'left'), occ(1, translation(200, 0, 0)),
          occ(1, translation(300, 0, 0), 'hidden')] },
      { name: 'sub', sources: [{ format: 'step', id: 7 }], properties: { rev: 'B' },
        parts: [{ part: 0, transform: identity() }, { part: 0, transform: translation(0, 50, 0), visible: false },
          { part: 1, transform: identity() }], children: [] },
    ],
    roots: [occ(0, translation(0, 0, 5))],
    parts: [{ ...part('plate'), material: 1, faceMaterials: [{ face: 7, material: 2 }], closed: true },
      part('wire')],
    materials: [{ name: 'red', color: [1, 0, 0], opacity: 0.5, sources: [] },
      { color: [0, 1, 0], opacity: 1, sources: [] }, { color: [0, 0, 1], opacity: 1, sources: [] }],
    layers: [],
    overrides: [{ path: [0, 1], material: 0, sources: [] }, { path: [0, 2], visible: false, sources: [] }],
    properties: { schema: 'AP214' },
    diagnostics: [],
  };
  // (The plate an inch across, in millimetres: placements are rigid.)
  addLod(s.parts[0]!, { mesh: scaleMesh(plate(), 25.4), from: 'tessellated' });
  addLod(s.parts[1]!, { mesh: wire(), from: 'tessellated' });
  return s;
}

const opts = { edges: true, curves: true };

test('our file with extras reads back as the scene it was written from: tree, parts, colours, hidden, lines', () => {
  const s = scene();
  const view = exportView(s, opts);
  const { scene: back, diagnostics } = importThreejs(threejsJson(s, view, { extras: true }));
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(validate(back), []);
  assert.deepEqual(viewDifferences({ scene: s, view: pruneView(view) }, { scene: back, view: exportView(back, opts) }),
    []);
  // The same structure: components by index, parts shared, names, sources and properties.
  assert.deepEqual(back.components.map((c) => [c.name, c.parts.length, c.children.length]),
    [['asm', 0, 3], ['sub', 3, 0]]);
  assert.deepEqual(back.parts.map((p) => [p.name, p.sources, p.properties, p.closed, p.lods.length, p.lods[0]!.from]),
    [['plate', [{ format: 'step', id: 50 }], { pn: 'X-1' }, true, 1, 'source'],
      ['wire', [{ format: 'step', id: 50 }], { pn: 'X-1' }, undefined, 1, 'source']]);
  assert.deepEqual([back.components[1]!.sources, back.components[1]!.properties, back.properties],
    [[{ format: 'step', id: 7 }], { rev: 'B' }, { schema: 'AP214', container: { format: 'threejs', metadata: {
      version: 4.7, type: 'Object', generator: 'kerne threejs-export' } } }]);
  assert.deepEqual(back.components[0]!.children.map((c) => c.name), ['left', undefined, 'hidden']);
  // Faces by their ids, in the mesh's triangles; edges, curves and points with their sources.
  const m = back.parts[0]!.lods[0]!.mesh;
  assert.deepEqual(m.faces.map((f) => f.source).sort(), [7, 8, 9]);
  assert.deepEqual(m.edges, [{ source: 4, start: 0, count: 2, kind: 'shared', dihedral: 0.5 }]);
  assert.deepEqual(back.parts[1]!.lods[0]!.mesh.pointSources, [11]);
  // The same placements, visible or not, each its colours.
  const visible = (sc: Scene) => [...partInstances(sc)].map((p) => [p.part, p.visible, p.material]);
  assert.deepEqual(visible(back), visible(s));
});

test('our file without extras: its tree and meshes, a part per material, metres back to millimetres', () => {
  const s = scene();
  const view = exportView(s, opts);
  const { scene: back } = importThreejs(threejsJson(s, view));
  assert.deepEqual(validate(back), []);
  // The tree as written (hidden instances included, as three.js JSON writes them), with no root of ours (the
  // file's Scene holds the roots).
  const names = (sc: Scene) => sc.components.map((c) => c.name);
  assert.deepEqual(names(back).slice(0, 2), ['asm', 'left']);
  // The world: the same triangles where they were (positions in millimetres, Z up, again).
  const world = (sc: Scene) => {
    const v = exportView(sc);
    const pts: string[] = [];
    const walk = (n: (typeof v.roots)[number], t: Mat4) => {
      const w = multiply(t, n.transform);
      for (const p of n.parts) {
        const l = v.looks[p.look]!, wp = multiply(w, p.transform), pos = l.mesh.positions;
        for (const i of l.indices) pts.push([0, 1, 2].map((k) => Math.round((wp[k]! * pos[3 * i]! +
          wp[4 + k]! * pos[3 * i + 1]! + wp[8 + k]! * pos[3 * i + 2]! + wp[12 + k]!) * 1000) / 1000).join(','));
      }
      n.children.forEach((c) => walk(c, w));
    };
    v.roots.forEach((r) => walk(r, identity()));
    return pts.sort();
  };
  assert.deepEqual(world(back), world(s));
});

test('foreign three.js JSON: shared geometry one part, lines and points, materials, textures warned of', () => {
  const json = {
    metadata: { version: 4.6, type: 'Object' },
    geometries: [{ uuid: 'g', type: 'BufferGeometry', data: { attributes: { position: { itemSize: 3,
      type: 'Float32Array', array: [0, 0, 0, 1, 0, 0, 0, 1, 0] } } } },
    { uuid: 'l', type: 'BufferGeometry', data: { attributes: { position: { itemSize: 3, type: 'Float32Array',
      array: [0, 0, 0, 1, 0, 0, 1, 1, 0] } } } },
    { uuid: 'b', type: 'BoxGeometry', width: 1 }],
    materials: [{ uuid: 'm', type: 'MeshStandardMaterial', color: 0xff8000, opacity: 0.5, map: 't' },
      { uuid: 'k', type: 'LineBasicMaterial', color: 0 }],
    textures: [{ uuid: 't' }],
    object: { uuid: 'r', type: 'Scene', name: 'scene', matrix: Array.from(identity()), children: [
      { uuid: 'a', type: 'Mesh', name: 'a', geometry: 'g', material: 'm', matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0,
        1, 0, 0, 1] },
      { uuid: 'b', type: 'Mesh', name: 'b', geometry: 'g', material: 'm', matrix: Array.from(identity()),
        visible: false },
      { uuid: 'c', type: 'Line', name: 'c', geometry: 'l', material: 'k', matrix: Array.from(identity()) },
      { uuid: 'd', type: 'Mesh', name: 'box', geometry: 'b', material: 'm', matrix: Array.from(identity()) }] },
  };
  const { scene: s, diagnostics } = importThreejs(JSON.stringify(json));
  assert.deepEqual(validate(s), []);
  // (The node whose geometry isn't read draws nothing: an empty assembly, left out.)
  assert.deepEqual(diagnostics.map((d) => d.message), ['textures are not supported: ignored',
    'geometries of type BoxGeometry: not read', 'an empty assembly (nothing drawn beneath) left out']);
  // One part for the mesh both nodes draw; the line a part of curves (a strip as two segments).
  assert.equal(s.parts.length, 2);
  assert.deepEqual(s.materials.map((m) => [m.color.map((c) => Math.round(c * 255)), m.opacity]),
    [[[255, 128, 0], 0.5], [[0, 0, 0], 1]]);
  const line = s.parts[1]!.lods[0]!.mesh;
  assert.equal(line.curves!.length, 2);
  // Metres made millimetres in the meshes (a placement holds no scale: cad-scene's rigid.ts); the root turned from Y
  // up; b hidden.
  assert.deepEqual(Array.from(line.curvePositions!), [0, 0, 0, 1000, 0, 0, 1000, 0, 0, 1000, 1000, 0]);
  // (The meshes are root parts; the root's one occurrence held the box's node, which drew nothing: dropped.)
  assert.deepEqual(s.roots, []);
  assert.deepEqual(Array.from([...partInstances(s)][0]!.transform).map((x) => Math.round(x) + 0),
    [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 1000, 0, 0, 1]);
  assert.deepEqual([...partInstances(s)].map((p) => [s.parts[p.part]!.name, p.visible]),
    [['a', true], ['a', false], ['c', true]]);
  // Not JSON, not three.js JSON: an error, an empty scene.
  assert.equal(importThreejs('{').diagnostics[0]!.severity, 'error');
  assert.equal(importThreejs({ metadata: {} }).diagnostics[0]!.severity, 'error');
  assert.equal(importThreejs('{').scene.diagnostics[0]!.severity, 'error');
});

const assembly = path.resolve(import.meta.dirname,
  '../../../test_corpus/third_party/gkv311-opencascade-dataset/step/as1-oc-214-mat.stp');

/** A scene's tree: each node's kind and name, a placed part named as its placement (as the viewer shows it). */
const tree = (s: Scene): string => {
  const part = (r: PartRef) => `P ${JSON.stringify(placedName(s, r))}`;
  const occ = (o: Occurrence): string => {
    const c = s.components[o.component]!;
    return `A ${JSON.stringify(o.name ?? c.name)}(${[...c.parts.map(part), ...c.children.map(occ)].join(', ')})`;
  };
  return [...(s.rootParts ?? []).map(part), ...s.roots.map(occ)].join(', ');
};
/** as1 from STEP, each part a stand-in triangle (the tree is what's compared). */
const standIns = async () => {
  const { scene: a } = await importStep(fs.readFileSync(assembly));
  const tri = { origin: [0, 0, 0] as [number, number, number], positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0),
    indices: Uint32Array.of(0, 1, 2), faces: [] };
  for (const p of a.parts) p.lods = [{ mesh: tri, from: 'source' }];
  return a;
};
test('round trips keep the tree: the same through three.js JSON again and again, with extras or without',
  { skip: fs.existsSync(assembly) ? false : 'corpus not fetched' }, async () => {
    const a = await standIns();
    for (const extras of [true, false]) {
      const trip = (s: Scene) => importThreejs(threejsJson(s, exportView(s), { extras })).scene;
      const b = trip(a), c = trip(b), d = trip(c);
      assert.equal(tree(b), tree(a), `extras ${extras}: the first trip`);
      assert.equal(tree(c), tree(b), `extras ${extras}: the second`);
      assert.equal(tree(d), tree(c), `extras ${extras}: the third`);
    }
  });

test('a STEP assembly through three.js JSON and back: the same drawing', { skip: fs.existsSync(assembly) ? false
  : 'corpus not fetched' }, async () => {
  const { scene: s } = await importStep(fs.readFileSync(assembly));
  const occt = new OcctTessellator();
  await occt.init();
  await tessellateScene(s, new StepTessellator(occt), { edges: true });
  occt.dispose();
  const view = exportView(s, opts);
  const { scene: back, diagnostics } = importThreejs(threejsJson(s, view, { extras: true }));
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(viewDifferences({ scene: s, view: pruneView(view) }, { scene: back, view: exportView(back, opts) }),
    []);
});

test('a foreign three.js Scene exported again: its top objects\' frames as they were but for the meshes, now in '
  + 'millimetres, with extras or without', () => {
  // (an export's root frame the input's, its turn by 1/1000 for the meshes in millimetres; no turn or group of ours
  // left in it.)
  const geometry = { uuid: 'g', type: 'BufferGeometry', data: { attributes: { position: { itemSize: 3,
    type: 'Float32Array', array: [0, 0, 0, 1, 0, 0, 0, 1, 0] } } } };
  const am = [0.28, 0, -0.96, 0, 0, 1, 0, 0, 0.96, 0, 0.28, 0, 0.1, 0.2, 0.3, 1];
  const bm = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -1, 0, 0, 1];
  const json = { metadata: { version: 4.6, type: 'Object' }, geometries: [geometry], materials: [],
    object: { uuid: 'r', type: 'Scene', name: 's', children: [
      { uuid: 'a', type: 'Mesh', name: 'a', geometry: 'g', matrix: am },
      { uuid: 'b', type: 'Group', name: 'b', matrix: bm, children: [
        { uuid: 'c', type: 'Mesh', name: 'c', geometry: 'g', matrix: Array.from(identity()) },
        { uuid: 'd', type: 'Mesh', name: 'd', geometry: 'g', matrix: Array.from(identity()) }] }] } };
  const { scene: s } = importThreejs(JSON.stringify(json));
  assert.equal(s.sourceUnit, 1000);
  // The file's axes, Y up, in the scene's Z up.
  assert.deepEqual(Array.from(s.fileAxes ?? []), [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1]);
  for (const extras of [false, true]) {
    const out = JSON.parse(threejsJson(s, exportView(s), { extras })) as { object: { type: string;
      children: { name: string; matrix: number[] }[] } };
    assert.equal(out.object.type, 'Scene');
    assert.deepEqual(out.object.children.map((c) => c.name), ['a', 'b'], `extras ${extras}`);
    const near = (x: number[], y: number[]) => x.every((v, i) => Math.abs(v - y[i]!) < 1e-12);
    const top = (m: number[]) => m.map((v, i) => i < 12 && i % 4 < 3 ? v / 1000 : v);
    assert.ok(near(out.object.children[0]!.matrix, top(am)), `a's frame, extras ${extras}`);
    assert.ok(near(out.object.children[1]!.matrix, top(bm)), `b's frame, extras ${extras}`);
  }
});

test('foreign three.js JSON: an instanced mesh a placement per instance; an old file of ours in millimetres', () => {
  const geometry = { uuid: 'g', type: 'BufferGeometry', data: { attributes: { position: { itemSize: 3,
    type: 'Float32Array', array: [0, 0, 0, 1, 0, 0, 0, 1, 0] } } } };
  const at = (x: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1];
  const json = (userData: object) => ({ metadata: { version: 4.6, type: 'Object' }, geometries: [geometry],
    object: { uuid: 'r', type: 'Group', name: 'root', matrix: Array.from(identity()), userData, children: [
      { uuid: 'i', type: 'InstancedMesh', name: 'many', geometry: 'g', count: 2, matrix: at(5),
        instanceMatrix: { itemSize: 16, type: 'Float32Array', array: [...at(0), ...at(10)] } }] } });
  // The first corner of each placement in the world, x only.
  const xs = (s: Scene) => {
    const v = exportView(s);
    const out: number[] = [];
    const walk = (n: (typeof v.roots)[number], t: Mat4) => {
      const w = multiply(t, n.transform);
      for (const p of n.parts) out.push(Math.round(multiply(w, p.transform)[12]!));
      n.children.forEach((c) => walk(c, w));
    };
    v.roots.forEach((r) => walk(r, identity()));
    return out;
  };
  const { scene: s, diagnostics } = importThreejs(JSON.stringify(json({})));
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(validate(s), []);
  // Metres to millimetres: the object at 5 m, its instances 0 and 10 m beyond.
  assert.deepEqual(xs(s), [5000, 15000]);
  // Our extras before 2026-10-24: millimetres, no up axis, no root matrix.
  assert.deepEqual(xs(importThreejs(JSON.stringify(json({ unit: 'millimetre' }))).scene), [5, 15]);
  // (Their axes the source's, as the scene's.)
  assert.equal(importThreejs(JSON.stringify(json({ unit: 'millimetre' }))).scene.fileAxes, undefined);
});

/** A square (face 5) and a triangle (face 6) whose third corner is where its second is (another vertex). */
const degenerate = (): Scene => {
  const s: Scene = { unit: 'millimetre', materials: [], layers: [], overrides: [], properties: {}, diagnostics: [],
    components: [{ name: 'c', sources: [], properties: {}, parts: [{ part: 0, transform: identity() }],
      children: [] }],
    roots: [{ component: 0, transform: identity(), sources: [], properties: {} }],
    parts: [{ name: 'p', sources: [], properties: {}, origin: [0, 0, 0], lods: [] }] };
  addLod(s.parts[0]!, { from: 'source', mesh: { origin: [0, 0, 0],
    positions: Float32Array.of(0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 1, 1, 0),
    indices: Uint32Array.of(0, 1, 2, 0, 2, 3, 0, 2, 4),
    faces: [{ source: 5, start: 0, count: 6 }, { source: 6, start: 6, count: 3 }] } });
  return s;
};
const DROPPED = '1 degenerate triangle dropped (two corners at one position)';
/** The triangles of each part's level, and the messages of the info diagnostics. */
const outcome = (s: Scene) => ({ triangles: s.parts.map((p) => p.lods[0]!.mesh.indices.length / 3),
  info: s.diagnostics.filter((d) => d.severity === 'info').map((d) => d.message) });

test('triangles with two corners at one position dropped from the file\'s meshes, said; kept on request', () => {
  const s = degenerate();
  for (const extras of [true, false]) {
    const json = threejsJson(s, exportView(s), { extras });
    assert.deepEqual(outcome(importThreejs(json).scene), { triangles: [2], info: [DROPPED] });
    assert.deepEqual(outcome(importThreejs(json, { dropDegenerate: false }).scene), { triangles: [3], info: [] });
  }
  // With extras, the face left empty keeps its entry (meshed, with nothing to draw).
  const faces = importThreejs(threejsJson(s, exportView(s), { extras: true })).scene.parts[0]!.lods[0]!.mesh.faces;
  assert.deepEqual(faces.map((f) => [f.source, f.count]), [[5, 6], [6, 0]]);
});

/** The degenerate-triangle scene's part measured, its level with its settings: as a backend leaves it. */
const measured = (): Scene => {
  const s = degenerate();
  const p = s.parts[0]!;
  p.measures = { by: 'OCCT test', faces: new Map([[5, { area: 1, perimeter: 4, valid: true }],
    [6, { area: 0.25, perimeter: 2.5, valid: false, uses: 2 }]]) };
  Object.assign(p.lods[0]!, { from: 'tessellated', linearDeflection: 0.1, angularDeflection: 0.25,
    backend: 'OCCT test' });
  return s;
};
const measuresOf = (s: Scene) => ({ measures: s.parts[0]!.measures,
  level: (({ linearDeflection, angularDeflection, backend }) => ({ linearDeflection, angularDeflection, backend }))(
    s.parts[0]!.lods[0]!) });
const WRITTEN = { measures: { by: 'OCCT test', faces: new Map([[5, { area: 1, perimeter: 4, valid: true }],
  [6, { area: 0.25, perimeter: 2.5, valid: false, uses: 2 }]]) },
  level: { linearDeflection: 0.1, angularDeflection: 0.25, backend: 'OCCT test' } };

test('our userData carries a part\'s measures and its level\'s settings back; without it, none', () => {
  const s = measured();
  assert.deepEqual(measuresOf(importThreejs(threejsJson(s, exportView(s), { extras: true })).scene), WRITTEN);
  const plain = importThreejs(threejsJson(s, exportView(s))).scene.parts[0]!;
  assert.deepEqual([plain.measures, plain.lods[0]!.linearDeflection], [undefined, undefined]);
});

type Json = Record<string, unknown>;
test('ours of earlier versions, a part in a unit of its own (userData unit): its mesh and measures made millimetres, '
  + 'its placements unscaled to match', () => {
  const s = measured();
  const written = JSON.parse(threejsJson(s, exportView(s), { extras: true })) as { object: Json };
  // The part's object said to be in inches, as our earlier versions wrote a part whose unit wasn't 1.
  const objects = (o: Json): Json[] => [o, ...((o.children ?? []) as Json[]).flatMap(objects)];
  const partObject = objects(written.object).find((o) => typeof (o.userData as Json | undefined)?.part === 'number')!;
  // (And placed scaled by it, as they wrote such a part: the reader unscales it to match.)
  (partObject.userData as Json).unit = 25.4;
  partObject.matrix = (partObject.matrix as number[]).map((x, i) => i < 12 && i % 4 < 3 ? x * 25.4 : x);
  const old = importThreejs(JSON.stringify(written)).scene, now = importThreejs(JSON.stringify({ ...written,
    object: JSON.parse(threejsJson(s, exportView(s), { extras: true })).object })).scene;
  const a = old.parts[0]!, b = now.parts[0]!;
  assert.deepEqual(Array.from(a.lods[0]!.mesh.positions), Array.from(b.lods[0]!.mesh.positions,
    (x) => Math.fround(x * 25.4)));
  assert.deepEqual(a.lods[0]!.mesh.origin, b.lods[0]!.mesh.origin.map((x) => x * 25.4));
  assert.deepEqual([...a.measures!.faces].map(([f, m]) => [f, m.area, m.perimeter]),
    [...b.measures!.faces].map(([f, m]) => [f, m.area * 25.4 * 25.4, m.perimeter * 25.4]));
  // The mesh's scale taken out of its placements: they're as now's (rigid).
  const world = (sc: Scene) => [...partInstances(sc)].map((pi) => Array.from(pi.transform)
    .map((x) => Math.round(x * 1e9) / 1e9 + 0));
  assert.deepEqual(world(old), world(now));
  assert.equal(validate(old).length, 0);
});

test('the model\'s sphere in the root\'s extras, read back as the file\'s; mesh boxes in the parts\' userData', () => {
  const s = scene();
  boundScene(s);
  assert.equal(s.bounds?.from, 'meshes');
  s.bounds = { center: [1, 2, 3], radius: 9, from: 'meshes' };
  const json = threejsJson(s, exportView(s, opts), { extras: true });
  const o = JSON.parse(json);
  assert.deepEqual(o.object.userData.bounds, { center: [1, 2, 3], radius: 9 });
  const boxes: unknown[] = [];
  const walk = (n: { userData?: { part?: number; box?: unknown }; children?: unknown[] }) => {
    if (n.userData?.part !== undefined) boxes.push([n.userData.part, n.userData.box]);
    for (const c of n.children ?? []) walk(c as typeof n);
  };
  walk(o.object);
  const box = (i: number) => { const b = s.parts[i]!.lods[0]!.mesh.box!; return [b.min, b.max]; };
  assert.ok(boxes.length > 0);
  for (const [i, b] of boxes as [number, unknown][]) assert.deepEqual(b, box(i));
  assert.deepEqual(importThreejs(json).scene.bounds, { center: [1, 2, 3], radius: 9, from: 'source' });
  // Without extras: computed from the meshes read.
  const plain = importThreejs(threejsJson(s, exportView(s, opts))).scene.bounds!;
  assert.equal(plain.from, 'meshes');
  assert.ok(Math.abs(plain.radius - s.bounds.radius) > 0);
});

test('file metadata: the file\'s own, its writer and version; ours, the source\'s with ours as container', () => {
  const metadata = { version: 4.6, type: 'Object', generator: 'Object3D.toJSON' };
  const own = importThreejs({ metadata, object: { type: 'Scene', children: [] } }).scene.properties;
  assert.deepEqual(own, { format: 'threejs', metadata });
  assert.deepEqual(importThreejs({ object: { type: 'Scene', children: [] } }).scene.properties, { format: 'threejs' });
  const s = scene();
  s.properties = { format: 'step', author: 'Ann', container: { format: 'old' } };
  const back = importThreejs(threejsJson(s, exportView(s, opts), { extras: true })).scene;
  assert.deepEqual(back.properties, { format: 'step', author: 'Ann', container: { format: 'threejs', metadata: {
    version: 4.7, type: 'Object', generator: 'kerne threejs-export' } } });
  assert.deepEqual(importThreejs(threejsJson(s, exportView(s, opts))).scene.properties.format, 'threejs');
});

test('transforms: a shear read as written; said where three.js\'s own loader would drop it', () => {
  const sheared = [1, 0, 0, 0, 0.6, 0.8, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  // Ours, through our exporter (matrixAutoUpdate false; with extras, so the tree is compared): the same drawing,
  // nothing said.
  const s = scene();
  const occ = s.components[0]!.children[0]!;
  occ.transform = multiply(occ.transform, Float64Array.from(sheared));
  // (Rigid, as an importer gives every scene: the shear in copies of the parts.)
  rigidPlacements(s);
  const view = exportView(s, opts);
  const back = importThreejs(threejsJson(s, view, { extras: true }));
  assert.deepEqual(back.diagnostics, []);
  assert.deepEqual(viewDifferences({ scene: s, view: pruneView(view) }, { scene: back.scene,
    view: exportView(back.scene, opts) }, { skipHidden: true }), []);
  // Anyone's: said unless matrixAutoUpdate is false; the matrix kept either way.
  const file = (o: Record<string, unknown>) => ({ metadata: { version: 4.6 }, object: { type: 'Scene', children: [
    { type: 'Group', name: 'g', matrix: sheared, ...o, children: [{ type: 'Group', name: 'h',
      matrix: [-1, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }] }] } });
  // (Its groups draw nothing: empty assemblies, left out and said, which these don't look at.)
  const told = (r: ReturnType<typeof importThreejs>) => r.diagnostics.filter((d) => !/empty assembl/.test(d.message));
  const said = importThreejs(file({}));
  assert.deepEqual(told(said).map((d) => d.message), ['\'g\': its matrix has a shear, which three.js\'s own ' +
    'loader drops (its matrixAutoUpdate isn\'t false): read with it']);
  assert.deepEqual(told(importThreejs(file({ matrixAutoUpdate: false }))), []);
  assert.deepEqual(told(importThreejs(file({ matrixAutoUpdate: true, name: '' }))).map((d) => d.message),
    ['an object: its matrix has a shear, which three.js\'s own loader drops (its matrixAutoUpdate isn\'t false): ' +
    'read with it']);
});

/**
 * Where visibly placed mesh vertices are in the world, to 1e-6 mm, once each, sorted (`k`: a factor every coordinate
 * is taken by). (Once each: a reader may split vertices between primitives.)
 */
const worldPoints = (sc: Scene, k = 1) => [...new Set([...partInstances(sc)].flatMap((pi) => {
  const mesh = sc.parts[pi.part]!.lods[0]?.mesh;
  if (!mesh || !pi.visible) return [];
  const m = pi.transform, o = mesh.origin, p = mesh.positions, out: string[] = [];
  for (let v = 0; v < p.length; v += 3) {
    const x = p[v]! + o[0], y = p[v + 1]! + o[1], z = p[v + 2]! + o[2];
    out.push([m[0]! * x + m[4]! * y + m[8]! * z + m[12]!, m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
      m[2]! * x + m[6]! * y + m[10]! * z + m[14]!].map((c) => (Math.round(c * k * 1e6) / 1e6 + 0).toFixed(6))
      .join(' '));
  }
  return out;
}))].sort();

/**
 * Two lists of world points (worldPoints') the same to `tol` (mm): each of each within it of one of the other (float32
 * meshes scaled at import round in their last bits).
 */
function samePoints(got: string[], want: string[], tol: number, what: string) {
  const pts = (xs: string[]) => xs.map((x) => x.split(' ').map(Number));
  const g = pts(got), w = pts(want);
  const near = (p: number[], q: number[]) => Math.hypot(p[0]! - q[0]!, p[1]! - q[1]!, p[2]! - q[2]!) <= tol;
  for (const p of g) assert.ok(w.some((q) => near(p, q)), `${what}: ${p} got, not wanted`);
  for (const q of w) assert.ok(g.some((p) => near(p, q)), `${what}: ${q} wanted, not got`);
}

test('a unit other than metres: the top objects turned into it; ours read back as written, others take it for metres',
  () => {
  const s = scene();
  for (const unit of [1, 25.4]) {
    samePoints(worldPoints(importThreejs(threejsJson(s, exportView(s), { unit, extras: true })).scene),
      worldPoints(s), 1e-4, `${unit}`);
    const plain = importThreejs(threejsJson(s, exportView(s), { unit })).scene;
    samePoints(worldPoints(plain), worldPoints(s, 1000 / unit), 1e-4 * 1000 / unit, `${unit}`);
  }
  assert.equal((JSON.parse(threejsJson(s, exportView(s), { extras: true })) as { object: { userData: Json } })
    .object.userData.fileUnit, undefined);
  assert.throws(() => threejsJson(s, exportView(s), { unit: 0 }), /unit 0/);
});
