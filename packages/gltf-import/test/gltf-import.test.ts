import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { Document, WebIO } from '@gltf-transform/core';
import { addLod, exportView, identity, multiply, partInstances, placedName, pruneView, rigidPlacements, tessellateScene,
  validate, viewDifferences, type ExportView, type Mat4, type Occurrence, type PartRef, type Scene }
  from '@ncotb/cad-scene';
import { glb, gltfJson, type GltfOptions } from '@ncotb/gltf-export';
import { StepTessellator } from '@ncotb/step-export';
import { importStep } from '@ncotb/step-import';
import { OcctTessellator } from '@ncotb/kerne-occt';
import { importGltf, srgbFactorsFrom } from '../src/index.ts';
import { scene } from './fixture.ts';

const lines = { edges: true, curves: true };
/** What a glTF export holds of a view: hidden placements only with KHR_node_visibility. */
const written = (view: ExportView, o: GltfOptions) => pruneView(view, o.hidden === 'extension' ? undefined
  : (p) => p.visible);
/** A scene written as GLB with our extras, read back, and the differences from what was written. */
async function roundTrip(s: Scene, o: GltfOptions, tolerance?: number) {
  const view = exportView(s, lines);
  const { bytes } = await glb(s, view, { extras: true, ...o });
  const back = await importGltf(bytes);
  const differences = viewDifferences({ scene: s, view: written(view, o) },
    { scene: back.scene, view: exportView(back.scene, lines) }, { tolerance, skipHidden: o.hidden !== 'extension' });
  return { back, differences };
}

test('our GLB with extras, uncompressed, hidden placements written: the scene it was written from', async () => {
  const { back, differences } = await roundTrip(scene(), { compression: 'none', hidden: 'extension' });
  assert.deepEqual(back.diagnostics, []);
  assert.deepEqual(validate(back.scene), []);
  assert.deepEqual(differences, []);
  const s = scene();
  const placed = (sc: Scene) => [...partInstances(sc)].map((p) => [sc.parts[p.part]!.name, p.visible]);
  assert.deepEqual(placed(back.scene), placed(s));
  assert.deepEqual(back.scene.parts.map((p) => [p.name, p.closed, p.lods[0]!.mesh.faces.map((f) => f.source).sort()]),
    [['plate', true, [7, 8, 9]], ['wire', undefined, []]]);
  assert.deepEqual(back.scene.components.map((c) => c.name), ['asm', 'sub']);
});

test('our GLB with extras and a root part: read back as a root part, its name and level', async () => {
  // (A part of its own, placed only there: its level comes from that placement alone.)
  const s = scene();
  s.parts.push({ ...s.parts[0]!, name: 'lone' });
  s.rootParts = [{ part: 2, transform: s.components[1]!.parts[0]!.transform, name: 'loose',
    sources: [{ format: 'step', id: 3 }] }];
  const { back, differences } = await roundTrip(s, { compression: 'none', hidden: 'extension' });
  assert.deepEqual(differences, []);
  assert.deepEqual(validate(back.scene), []);
  assert.deepEqual(back.scene.rootParts!.map((r) => [r.name, r.sources, back.scene.parts[r.part]!.name]),
    [['loose', [{ format: 'step', id: 3 }], 'lone']]);
});

test('our GLB, hidden placements left out (the default): read back, those restored hidden', async () => {
  const { back, differences } = await roundTrip(scene(), { compression: 'none' });
  assert.deepEqual(differences, []);
  assert.deepEqual(validate(back.scene), []);
});

test('our GLB with Draco (faces by _FACE) and with meshopt: the same within their quantization', async () => {
  // (14 and 16 bits over the plate's 51 mm: steps of 0.003 and 0.0008 mm.)
  for (const compression of ['draco', 'meshopt'] as const) {
    const { back, differences } = await roundTrip(scene(), { compression, hidden: 'extension' }, 0.01);
    assert.deepEqual(differences, [], compression);
    assert.deepEqual(back.scene.parts[0]!.lods[0]!.mesh.faces.map((f) => f.source).sort(), [7, 8, 9], compression);
  }
});

test('our GLB with GPU instancing: each instance back where it was, with its lines', async () => {
  for (const hidden of ['omit', 'extension'] as const) {
    const s = scene();
    // Every instance visible, so the plate is instanced (three placements of one look).
    s.overrides = [];
    const { back, differences } = await roundTrip(s, { compression: 'none', instancing: true, hidden });
    assert.deepEqual(differences, [], hidden);
    assert.deepEqual(validate(back.scene), [], hidden);
  }
});

test('our .gltf, with its .bin and embedded', async () => {
  const s = scene();
  const view = exportView(s, lines);
  const sidecar = await gltfJson(s, view, 'model.bin', { extras: true, compression: 'none' });
  const a = await importGltf({ json: sidecar.json, resources: { 'model.bin': sidecar.bin! } });
  const embedded = await gltfJson(s, view, undefined, { extras: true, compression: 'none' });
  const b = await importGltf({ json: embedded.json });
  for (const back of [a, b]) {
    assert.deepEqual(viewDifferences({ scene: s, view: written(view, {}) },
      { scene: back.scene, view: exportView(back.scene, lines) }, { skipHidden: true }), []);
  }
});

test('a foreign glTF: its tree, a part per mesh (its primitives faces), shared, strips, linear colours, textures',
  async () => {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const acc = (type: 'VEC3' | 'SCALAR', a: Float32Array | Uint16Array) => doc.createAccessor().setType(type)
    .setArray(a as never).setBuffer(buffer);
  const pos = acc('VEC3', Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0));
  // (Linear 0.21586 is sRGB 128/255.)
  const orange = doc.createMaterial('orange').setBaseColorFactor([1, 0.21586, 0, 0.5]).setAlphaMode('BLEND');
  const grey = doc.createMaterial('grey').setBaseColorFactor([0.21586, 0.21586, 0.21586, 1])
    .setBaseColorTexture(doc.createTexture('t').setImage(new Uint8Array(4)).setMimeType('image/png'));
  const mesh = doc.createMesh('two').addPrimitive(doc.createPrimitive().setAttribute('POSITION', pos)
    .setIndices(acc('SCALAR', Uint16Array.of(0, 1, 2))).setMaterial(orange))
    .addPrimitive(doc.createPrimitive().setAttribute('POSITION', pos).setIndices(acc('SCALAR', Uint16Array.of(1, 3,
      2))).setMaterial(grey));
  const strip = doc.createMesh('strip').addPrimitive(doc.createPrimitive().setMode(3).setAttribute('POSITION', pos));
  const a = doc.createNode('a').setMesh(mesh).setTranslation([1, 0, 0]);
  const b = doc.createNode('b').setMesh(mesh).addChild(doc.createNode('line').setMesh(strip));
  doc.createScene('world').addChild(a).addChild(b);
  const { scene: s, diagnostics } = await importGltf(await new WebIO().writeBinary(doc));
  assert.deepEqual(validate(s), []);
  assert.deepEqual(diagnostics.map((d) => d.message), ['textures are not supported: ignored']);
  // The scene's nodes the roots: a, with only its mesh, a placed part; b a component of its mesh, its child a placed
  // part of lines; a part for the mesh, shared by a and b, its two primitives faces 0 and 1 (the second grey); the
  // strip as three segments.
  assert.deepEqual(s.components.map((c) => [c.name, c.parts.length, c.children.length]), [['b', 2, 0]]);
  assert.deepEqual(s.rootParts!.map((r) => [r.name, r.part]), [['a', 0]]);
  assert.deepEqual(s.components[0]!.parts.map((r) => [r.name, r.part]), [[undefined, 0], ['line', 1]]);
  assert.equal(s.parts.length, 2);
  const two = s.parts[0]!;
  assert.deepEqual(two.lods[0]!.mesh.faces, [{ source: 0, start: 0, count: 3 }, { source: 1, start: 3, count: 3 }]);
  assert.deepEqual(Array.from(two.lods[0]!.mesh.indices), [0, 1, 2, 5, 7, 6]);
  assert.deepEqual([two.material, two.faceMaterials], [0, [{ face: 1, material: 1 }]]);
  assert.equal(s.parts[1]!.lods[0]!.mesh.curves!.length, 3);
  // Linear colours to sRGB; the root turned from Y up, its metres made millimetres in the meshes (a placement holds no
  // scale: cad-scene's rigid.ts), its translation in millimetres.
  assert.deepEqual(s.materials.map((m) => [m.name, m.color.map((c) => Math.round(c * 255)), m.opacity]),
    [['orange', [255, 128, 0], 0.5], ['grey', [128, 128, 128], 1]]);
  assert.deepEqual(Array.from(s.roots[0]!.transform).map((x) => Math.round(x) + 0),
    [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1]);
  assert.deepEqual(Array.from(s.rootParts![0]!.transform).map((x) => Math.round(x) + 0),
    [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 1000, 0, 0, 1]);
  // Onshape's factors are sRGB already.
  assert.ok(srgbFactorsFrom('Onshape Inc.') && !srgbFactorsFrom('elsewhere'));
  // (glTF-Transform's writer names itself the generator: set in the written JSON.)
  const written = await new WebIO().writeJSON(doc);
  written.json.asset.generator = 'ONSHAPE BY PTC INC, 1.197';
  const onshape = await importGltf({ json: written.json, resources: written.resources });
  assert.deepEqual(onshape.scene.materials[0]!.color.map((c) => Math.round(c * 1000) / 1000), [1, 0.216, 0]);
  // Not glTF: an error, an empty scene.
  assert.equal((await importGltf(Uint8Array.of(1, 2, 3))).diagnostics[0]!.severity, 'error');
});

test('a foreign glTF exported again: its top nodes\' frames as they were (metres, Y up) but for the meshes, now in '
  + 'millimetres, with extras or without', async () => {
    // (an export's root frame the input's, its turn by 1/1000 for the meshes in millimetres, and below, translations in
    // millimetres; no turn or node of ours left in it.)
    const doc = new Document();
    const buffer = doc.createBuffer();
    const pos = doc.createAccessor().setType('VEC3').setArray(Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0))
      .setBuffer(buffer);
    const mesh = doc.createMesh('m').addPrimitive(doc.createPrimitive().setAttribute('POSITION', pos));
    const a = doc.createNode('a').setMesh(mesh).setTranslation([0.1, 0.2, 0.3]).setRotation([0, 0.6, 0, 0.8]);
    const b = doc.createNode('b').setTranslation([-1, 0, 0]).addChild(doc.createNode('c').setMesh(mesh))
      .addChild(doc.createNode('d').setMesh(mesh).setTranslation([0, 0.5, 0]));
    doc.createScene('s').addChild(a).addChild(b);
    const { scene: s } = await importGltf(await new WebIO().writeBinary(doc));
    assert.equal(s.sourceUnit, 1000);
    // The file's axes, Y up, in the scene's Z up.
    const yUp = [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1];
    assert.deepEqual(Array.from(s.fileAxes ?? []), yUp);
    for (const extras of [false, true]) {
      const bytes = (await glb(s, exportView(s), { extras, compression: 'none' })).bytes;
      // (Ours too: the file's axes, not carried in our extras.)
      assert.deepEqual(Array.from((await importGltf(bytes)).scene.fileAxes ?? []), yUp, `extras ${extras}`);
      const back = await new WebIO().readBinary(bytes);
      const tops = back.getRoot().listScenes()[0]!.listChildren();
      assert.deepEqual(tops.map((n) => n.getName()), ['a', 'b'], `extras ${extras}`);
      const near = (x: number[], y: number[]) => x.every((v, i) => Math.abs(v - y[i]!) < 1e-12);
      const top = (m: number[]) => m.map((v, i) => i < 12 && i % 4 < 3 ? v / 1000 : v);
      const below = (m: number[]) => m.map((v, i) => i >= 12 && i < 15 ? v * 1000 : v);
      assert.ok(near(tops[0]!.getMatrix(), top(a.getMatrix())), `a's frame, extras ${extras}: ${tops[0]!.getMatrix()}`);
      assert.ok(near(tops[1]!.getMatrix(), top(b.getMatrix())), `b's frame, extras ${extras}: ${tops[1]!.getMatrix()}`);
      assert.ok(near(tops[1]!.listChildren()[1]!.getMatrix(), below(b.listChildren()[1]!.getMatrix())), `d, ${extras}`);
    }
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
test('round trips keep the tree: a placed product one node, the same through GLB again and again',
  { skip: fs.existsSync(assembly) ? false : 'corpus not fetched' }, async () => {
    // (as1's leaf products part references: a nut placed as `nut_3` is one node, not `nut_3` holding `nut`; each
    // part a stand-in triangle, as the tree is what's compared.)
    const { scene: a } = await importStep(fs.readFileSync(assembly));
    const tri = { origin: [0, 0, 0] as [number, number, number], positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0),
      indices: Uint32Array.of(0, 1, 2), faces: [] };
    for (const p of a.parts) p.lods = [{ mesh: tri, from: 'source' }];
    const sameName = (s: Scene) => s.components.filter((c) => !c.children.length && c.parts.length === 1 &&
      placedName(s, c.parts[0]!) === c.name).length;
    assert.equal(sameName(a), 0);
    assert.ok(a.components.length >= 4 && a.components.every((c) => c.children.length + c.parts.length > 1));
    // (GPU instances with our extras: put back in the tree, each named as its placement.)
    for (const o of [{ extras: true }, { extras: true, instancing: true }, { extras: false }] as GltfOptions[]) {
      const trip = async (s: Scene) => (await importGltf((await glb(s, exportView(s), { ...o,
        compression: 'none' })).bytes)).scene;
      const b = await trip(a), c = await trip(b), d = await trip(c);
      const j = JSON.stringify(o);
      assert.equal(tree(b), tree(a), `${j}: the first trip`);
      assert.equal(tree(c), tree(b), `${j}: the second`);
      assert.equal(tree(d), tree(c), `${j}: the third`);
    }
  });
test('a STEP assembly through GLB and back, each compression, instanced or not: the same drawing',
  { skip: fs.existsSync(assembly) ? false : 'corpus not fetched' }, async () => {
    const { scene: s } = await importStep(fs.readFileSync(assembly));
    const occt = new OcctTessellator();
    await occt.init();
    await tessellateScene(s, new StepTessellator(occt), { edges: true });
    occt.dispose();
    for (const o of [{ compression: 'none' }, { compression: 'draco' }, { compression: 'meshopt' },
      { compression: 'none', instancing: true }] as GltfOptions[]) {
      const { back, differences } = await roundTrip(s, o, o.compression === 'none' ? undefined : 0.05);
      assert.deepEqual(differences, [], JSON.stringify(o));
      assert.deepEqual(back.diagnostics, [], JSON.stringify(o));
    }
  });

test('two placements alike in one component stay two; a tree all instanced, made again; a model in feet', async () => {
  // The plate placed twice at the same transform; the wire left out, so every placement is instanced and the
  // export keeps no tree node (the assembly's instances alike in name and place); every transform scaled to feet.
  const s = scene();
  s.overrides = [];
  const sub = s.components[1]!;
  sub.parts = [sub.parts[0]!, { ...sub.parts[0]! }];
  for (const c of s.components[0]!.children) c.name = 'same';
  for (const r of sub.parts) r.transform = Float64Array.from(r.transform, (x, i) => (i < 12 ? x * 12 : x));
  s.roots[0]!.transform = Float64Array.of(304.8, 0, 0, 0, 0, 0, 304.8, 0, 0, -304.8, 0, 0, 1000, 2000, 3000, 1);
  // And another part at the same place, without lines, placed first: the plate's lines stay the plate's.
  const other = { ...s.parts[0]!, name: 'other', lods: [{ from: 'tessellated' as const, mesh: { ...s.parts[0]!.lods[0]!
    .mesh, edges: [] } }] };
  s.parts.push(other);
  sub.parts.unshift({ ...sub.parts[0]!, part: 2 });
  // (Rigid, as an importer gives every scene: the feet made millimetres in the meshes.)
  rigidPlacements(s);
  for (const o of [{ compression: 'none', instancing: true }, { compression: 'none' }] as GltfOptions[]) {
    const view = exportView(s, lines);
    const back = await importGltf((await glb(s, view, { extras: true, ...o })).bytes);
    const reach = 1e5;
    assert.deepEqual(viewDifferences({ scene: s, view: pruneView(view) }, { scene: back.scene,
      view: exportView(back.scene, lines) }, { tolerance: 8 * reach * 2 ** -24 }), [], JSON.stringify(o));
    assert.equal([...partInstances(back.scene)].length, [...partInstances(s)].length, JSON.stringify(o));
    // (Instanced, its top node made again, which the export pruned, so with no transform of its own: the identity,
    // the file's frame turned back, not turned twice; else the root's own.)
    const near = (a: ArrayLike<number>, b: ArrayLike<number>) => Array.from(a).every((x, i) => Math.abs(x - b[i]!) <
      1e-6 * Math.max(1, ...Array.from(b, Math.abs)));
    assert.ok(near(back.scene.roots[0]!.transform, o.instancing ? identity() : s.roots[0]!.transform),
      JSON.stringify(o));
  }
});

test('nodes made again under a component placed twice: one component each, shared by both instances', async () => {
  // The subassembly holds only the plate, twice, instanced, so its nodes are pruned and made again; the assembly
  // keeps the wire (never instanced) and is placed twice. (Twice: a component of one part is a leaf, a placed part.)
  const s = scene();
  s.overrides = [];
  const moved = Float64Array.from(s.components[1]!.parts[0]!.transform);
  moved[14] = moved[14]! + 50;
  s.components[1]!.parts = [s.components[1]!.parts[0]!, { ...s.components[1]!.parts[0]!, transform: moved }];
  s.components[0]!.parts.push({ part: 1, transform: identity() });
  const shifted = identity();
  shifted[13] = 1000;
  s.components.push({ name: 'top', sources: [], properties: {}, parts: [], children: [
    { component: 0, transform: identity(), sources: [], properties: {} },
    { component: 0, transform: shifted, sources: [], properties: {} }] });
  s.roots[0]!.component = 2;
  const view = exportView(s, lines);
  const back = (await importGltf((await glb(s, view, { extras: true, compression: 'none', instancing: true }))
    .bytes)).scene;
  assert.deepEqual(viewDifferences({ scene: s, view: pruneView(view) }, { scene: back,
    view: exportView(back, lines) }), []);
  // Every component placed somewhere: the asm's three children, made again, three components.
  const placed = new Set(back.roots.map((r) => r.component));
  for (const c of back.components) for (const ch of c.children) placed.add(ch.component);
  assert.deepEqual(back.components.map((_, i) => placed.has(i)), back.components.map(() => true));
  assert.equal(back.components.length, 5);
});

test('a foreign glTF with GPU instances: a placement per instance, at its transform after the node\'s', async () => {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const acc = (type: 'VEC3' | 'VEC4', a: Float32Array) => doc.createAccessor().setType(type).setArray(a as never)
    .setBuffer(buffer);
  const tri = doc.createMesh('tri').addPrimitive(doc.createPrimitive().setAttribute('POSITION',
    acc('VEC3', Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0))));
  const { EXTMeshGPUInstancing } = await import('@gltf-transform/extensions');
  const ext = doc.createExtension(EXTMeshGPUInstancing).setRequired(true);
  // Three instances, along x, under a node moved 5 along y (in metres, Y up, as glTF is).
  const node = doc.createNode('many').setMesh(tri).setTranslation([0, 5, 0]).setExtension('EXT_mesh_gpu_instancing',
    ext.createInstancedMesh().setAttribute('TRANSLATION', acc('VEC3', Float32Array.of(0, 0, 0, 10, 0, 0, 20, 0, 0)))
      .setAttribute('ROTATION', acc('VEC4', Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1))));
  doc.createScene('world').addChild(node);
  const { scene: s, diagnostics } = await importGltf(await new WebIO().registerExtensions([EXTMeshGPUInstancing])
    .writeBinary(doc));
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(validate(s), []);
  // Each instance's first corner in the world, millimetres and Z up: (10k, 0, 5) m -> (10000k, 0, 5000) mm.
  const view = exportView(s);
  const corners: number[][] = [];
  const walk = (n: ExportView['roots'][number], t: Float64Array) => {
    const w = Float64Array.from(multiply(t, n.transform));
    for (const p of n.parts) {
      const m = multiply(w, p.transform), pos = view.looks[p.look]!.mesh.positions;
      corners.push([0, 1, 2].map((k) => Math.round(m[k]! * pos[0]! + m[4 + k]! * pos[1]! + m[8 + k]! * pos[2]! +
        m[12 + k]!)));
    }
    n.children.forEach((c) => walk(c, w));
  };
  view.roots.forEach((r) => walk(r, identity()));
  assert.deepEqual(corners, [[0, 0, 5000], [10000, 0, 5000], [20000, 0, 5000]]);
  assert.equal(s.parts.length, 1);
});

test('a .gltf without the .bin it names: an error, an empty scene', async () => {
  const s = scene();
  const sidecar = await gltfJson(s, exportView(s, lines), 'model.bin', { extras: true, compression: 'none' });
  const { scene: back, diagnostics } = await importGltf({ json: sidecar.json });
  assert.deepEqual(diagnostics.map((d) => [d.severity, d.message]), [['error', 'files not given: model.bin']]);
  assert.equal(back.parts.length, 0);
  assert.deepEqual(back.diagnostics, diagnostics);
});

test('our GLB without extras: each part node\'s `edges` child its mesh\'s edges, where they were', async () => {
  const s = scene();
  const view = exportView(s, lines);
  const back = (await importGltf((await glb(s, view, { compression: 'none' })).bytes)).scene;
  assert.deepEqual(validate(back), []);
  assert.ok(!back.components.some((c) => c.name === 'edges'));
  // The plate's one shared edge (its seam not written), a segment, in each of its two visible placements: the same
  // world corners as the file's own.
  const corners = (v: ExportView) => {
    const out: string[] = [];
    const walk = (n: ExportView['roots'][number], t: Float64Array) => {
      const w = Float64Array.from(multiply(t, n.transform));
      for (const p of n.parts) {
        if (!p.visible) continue;
        const m = multiply(w, p.transform), look = v.looks[p.look]!, pos = look.mesh.edgePositions;
        const written = (look.mesh.edges ?? []).filter((e) => e.kind === 'shared' || e.kind === 'free');
        for (const e of written) for (let k = e.start; k < e.start + e.count; k++) out.push([0, 1, 2]
          .map((r) => (m[r]! * pos![3 * k]! + m[4 + r]! * pos![3 * k + 1]! + m[8 + r]! * pos![3 * k + 2]! +
            m[12 + r]! + 0).toFixed(3).replace(/^-(0\.0+)$/, '$1')).join(','));
      }
      n.children.forEach((c) => walk(c, w));
    };
    v.roots.forEach((r) => walk(r, identity()));
    return out.sort();
  };
  const backView = exportView(back, lines);
  assert.equal(corners(backView).length, 4);
  assert.deepEqual(corners(backView), corners(pruneView(view, (p) => p.visible)));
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

test('triangles with two corners at one position dropped from the file\'s meshes, said; kept on request',
  async () => {
  const s = degenerate();
  for (const extras of [true, false]) {
    const { bytes } = await glb(s, exportView(s), { extras, compression: 'none' });
    assert.deepEqual(outcome((await importGltf(bytes)).scene), { triangles: [2], info: [DROPPED] });
    assert.deepEqual(outcome((await importGltf(bytes, { dropDegenerate: false })).scene),
      { triangles: [3], info: [] });
  }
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

test('our extras carry a part\'s measures and its level\'s settings back; without extras, none', async () => {
  const s = measured();
  for (const compression of ['none', 'draco', 'meshopt'] as const) for (const instancing of [false, true]) {
    const { bytes } = await glb(s, exportView(s), { extras: true, compression, instancing });
    assert.deepEqual(measuresOf((await importGltf(bytes)).scene), WRITTEN, `${compression} ${instancing}`);
  }
  const plain = (await importGltf((await glb(s, exportView(s), { compression: 'none' })).bytes)).scene.parts[0]!;
  assert.deepEqual([plain.measures, plain.lods[0]!.linearDeflection], [undefined, undefined]);
  // A part placed several times, written as one GPU-instanced node: its measures with it. (Every instance visible,
  // so the plate is instanced: three placements of one look.)
  const t = scene();
  t.overrides = [];
  t.parts[0]!.measures = WRITTEN.measures;
  const { bytes } = await glb(t, exportView(t), { extras: true, compression: 'none', instancing: true });
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + new DataView(bytes.buffer,
    bytes.byteOffset).getUint32(12, true)))) as { extensionsUsed?: string[] };
  assert.ok(json.extensionsUsed?.includes('EXT_mesh_gpu_instancing'));
  assert.deepEqual((await importGltf(bytes)).scene.parts.find((p) => p.name === 'plate')!.measures, WRITTEN.measures);
});

test('the model\'s sphere in the root\'s extras, read back as the file\'s; without extras from the meshes',
  async () => {
  const s = scene();
  s.bounds = { center: [1, 2, 3], radius: 9, from: 'meshes' };
  for (const compression of ['none', 'draco'] as const) {
    const { bytes } = await glb(s, exportView(s, lines), { extras: true, compression });
    assert.deepEqual((await importGltf(bytes)).scene.bounds, { center: [1, 2, 3], radius: 9, from: 'source' });
  }
  const plain = (await importGltf((await glb(s, exportView(s, lines), { compression: 'none' })).bytes)).scene;
  assert.equal(plain.bounds?.from, 'meshes');
  assert.ok(plain.parts.every((p) => p.lods.every((l) => l.mesh.box)));
});

test('file metadata: a foreign file\'s asset; ours, the source\'s with ours as container; the copyright always',
  async () => {
    const doc = new Document();
    doc.getRoot().getAsset().copyright = '(c) Them';
    doc.getRoot().getAsset().extras = { by: 'x' };
    doc.createScene('s');
    const io = new WebIO();
    const foreign = await importGltf(await io.writeBinary(doc));
    // (glTF-Transform writes its own generator.)
    assert.deepEqual(foreign.scene.properties, { format: 'glb', asset: { ...foreign.scene.properties.asset as object,
      copyright: '(c) Them', extras: { by: 'x' } } });
    assert.match(String((foreign.scene.properties.asset as Record<string, unknown>).generator), /glTF-Transform/);
    const embedded = await importGltf({ json: JSON.stringify({ asset: { version: '2.0', generator: 'g' } }) });
    assert.deepEqual(embedded.scene.properties, { format: 'gltf', asset: { version: '2.0', generator: 'g' } });

    const s = scene();
    s.properties = { format: 'step', author: 'Ann', authors: ['Ann'], container: { format: 'old' } };
    const view = exportView(s, lines);
    const ours = { format: 'glb', asset: { generator: 'kerne gltf-export', version: '2.0' } };
    const back = (await importGltf((await glb(s, view, { extras: true })).bytes)).scene;
    assert.deepEqual(back.properties, { format: 'step', author: 'Ann', authors: ['Ann'], container: ours });
    // Again: the source's still, its container this file.
    const again = (await importGltf((await glb(back, exportView(back, lines), { extras: true })).bytes)).scene;
    assert.deepEqual(again.properties, back.properties);
    // Without extras: the file's own, the standard field only (a source's copyright).
    assert.deepEqual((await importGltf((await glb(s, view, {})).bytes)).scene.properties, ours);
    const copied = (await importGltf((await glb(foreign.scene, exportView(foreign.scene), {})).bytes)).scene;
    assert.deepEqual(copied.properties.asset, { ...ours.asset, copyright: '(c) Them' });
  });

test('transforms: a mirror and an uneven scale made rigid (baked into copies), through glTF as they are; a shear in '
  + 'a scene not made rigid refused by the exporter', async () => {
  const diag = (x: number, y: number, z: number) => Float64Array.of(x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1);
  // (The shear tilts y towards x, keeping its length.)
  const shear = Float64Array.of(1, 0, 0, 0, 0.6, 0.8, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
  const variant = (left: Mat4) => {
    const s = scene();
    const occ = s.components[0]!.children[0]!;
    occ.transform = multiply(occ.transform, left);
    return s;
  };
  const cases = [['mirror', diag(-1, 1, 1)], ['uneven', diag(1, 3, 0.5)], ['both', diag(2, -1, 1)]] as const;
  for (const [what, m] of cases) {
    // (Rigid, as an importer gives every scene: the stretches in copies of the parts.)
    const s = variant(m);
    rigidPlacements(s);
    const { back, differences } = await roundTrip(s, { compression: 'none' });
    assert.deepEqual(back.diagnostics, [], what);
    assert.deepEqual(differences, [], what);
    const det = (t: Mat4) => t[0]! * (t[5]! * t[10]! - t[6]! * t[9]!) - t[4]! * (t[1]! * t[10]! - t[2]! * t[9]!)
      + t[8]! * (t[1]! * t[6]! - t[2]! * t[5]!);
    assert.ok([...partInstances(back.scene)].every((p) => Math.abs(det(p.transform) - 1) < 1e-9), what);
  }
  // A shear (or anything else not rigid) not made rigid: refused.
  assert.throws(() => exportView(variant(shear), lines),
    /component 0 \(asm\), child 0: a transform that isn't a rotation/);
});

test('a glTF node matrix with a shear (glTF doesn\'t allow one): said, read without it', async () => {
  const node = (name: string | undefined, matrix: number[]) => ({ ...(name ? { name } : {}), matrix });
  const json = JSON.stringify({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0, 1, 2] }], nodes: [
    node('sheared', [1, 0, 0, 0, 0.6, 0.8, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), node(undefined, [1, 0, 0, 0, 0.6, 0.8, 0,
      0, 0, 0, 1, 0, 0, 0, 0, 1]), node('mirrored', [-1, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1, 0, 5, 0, 0, 1])] });
  // As a .gltf, and as a GLB (its JSON chunk padded with spaces).
  const text = new TextEncoder().encode(json + ' '.repeat((4 - json.length % 4) % 4));
  const binary = new Uint8Array(20 + text.length);
  const v = new DataView(binary.buffer);
  v.setUint32(0, 0x46546c67, true);
  v.setUint32(4, 2, true);
  v.setUint32(8, binary.length, true);
  v.setUint32(12, text.length, true);
  v.setUint32(16, 0x4e4f534a, true);
  binary.set(text, 20);
  const glbRead = await importGltf(binary);
  const r = await importGltf({ json });
  assert.deepEqual(glbRead.diagnostics.map((d) => d.message), r.diagnostics.map((d) => d.message));
  assert.deepEqual(r.diagnostics.filter((d) => d.severity !== 'info').map((d) => d.message), [
    'node \'sheared\': its matrix has a shear, which glTF doesn\'t allow (a node\'s matrix must be a translation, ' +
    'rotation and scale): read without it',
    'node 1: its matrix has a shear, which glTF doesn\'t allow (a node\'s matrix must be a translation, rotation and ' +
    'scale): read without it']);
});

/**
 * Where visibly placed mesh vertices are in the world, to 1e-6 mm, once each, sorted (`k`: a factor every coordinate
 * is taken by). (Once each: a reader may split vertices between primitives.)
 */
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

test('a unit other than metres: the top nodes turned into it; ours read back as written, others take it for metres',
  async () => {
  const s = scene();
  const want = worldPoints(s);
  for (const unit of [1, 25.4]) {
    for (const compression of ['none', 'draco'] as const) {
      const { bytes } = await glb(s, exportView(s), { unit, extras: true, compression });
      const got = worldPoints((await importGltf(bytes)).scene);
      if (compression === 'none') samePoints(got, want, 1e-4, `${unit}`);
      else {
        // (Draco quantizes positions, 14 bits over the plate's 25.4 mm: each point within 0.01 mm of one wanted.)
        const pts = (xs: string[]) => xs.map((x) => x.split(' ').map(Number));
        const w = pts(want);
        for (const p of pts(got)) {
          assert.ok(w.some((q) => Math.hypot(p[0]! - q[0]!, p[1]! - q[1]!, p[2]! - q[2]!) < 0.01), `${unit}: ${p}`);
        }
        assert.ok(got.length >= w.length, `${unit} draco`);
      }
    }
    // Without our extras, read as any glTF is: in metres, so the model 1000 / unit times its size.
    const { bytes } = await glb(s, exportView(s), { unit, compression: 'none' });
    const plain = (await importGltf(bytes)).scene;
    samePoints(worldPoints(plain), worldPoints(s, 1000 / unit), 1e-4 * 1000 / unit, `${unit}`);
    const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + new DataView(bytes.buffer,
      bytes.byteOffset).getUint32(12, true)))) as { nodes: { matrix?: number[]; scale?: number[] }[];
      scenes: { nodes: number[] }[] };
    // The top node's scale: 1 / unit (a matrix's first column's length, else its TRS scale).
    const top = json.nodes[json.scenes[0]!.nodes[0]!]!;
    const scale = top.matrix ? Math.hypot(top.matrix[0]!, top.matrix[1]!, top.matrix[2]!) : top.scale?.[0] ?? 1;
    assert.ok(Math.abs(scale - 1 / unit) < 1e-7 / unit, `${unit}: ${JSON.stringify(top)}`);
  }
  // The default is metres: no fileUnit in our extras.
  const { bytes } = await glb(s, exportView(s), { extras: true, compression: 'none' });
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + new DataView(bytes.buffer,
    bytes.byteOffset).getUint32(12, true)))) as { scenes: { extras: Record<string, unknown> }[] };
  assert.equal(json.scenes[0]!.extras.fileUnit, undefined);
  await assert.rejects(glb(s, exportView(s), { unit: -1 }), /unit -1/);
});
