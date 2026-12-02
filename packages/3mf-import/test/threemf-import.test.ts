import assert from 'node:assert/strict';
import { test } from 'node:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import fs from 'node:fs';
import path from 'node:path';
import { exportView, identity, leafParts, multiply, partInstances, placedName, pruneView, scaleMesh, scaling,
  tessellateScene, validate, viewDifferences, type ExportNode, type Mat4, type Mesh, type Occurrence, type PartRef,
  type Scene } from '@ncotb/cad-scene';
import { float32Text, threemf, transformText, type ThreeMfOptions } from '@ncotb/3mf-export';
import { StepTessellator } from '@ncotb/step-export';
import { importStep } from '@ncotb/step-import';
import { OcctTessellator } from '@ncotb/kerne-occt';
import { import3mf } from '../src/index.ts';
import { XmlTokenizer } from '../src/xml.ts';

const translation = (x: number, y: number, z: number): Mat4 => {
  const m = identity();
  m[12] = x; m[13] = y; m[14] = z;
  return m;
};
/** 90 deg about z, then a translation: (x, y, z) -> (-y + tx, x, z). */
const turn = (tx: number): Mat4 => Float64Array.of(0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, tx, 0, 0, 1);

// The unit cube, each face (sources 10-15) with vertices of its own, counter-clockwise seen from outside.
const CORNERS = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
const QUADS = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
function cube(): Mesh {
  const positions: number[] = [], indices: number[] = [];
  const faces: Mesh['faces'] = [];
  QUADS.forEach((q, f) => {
    const base = positions.length / 3;
    for (const c of q) positions.push(...CORNERS[c]!);
    faces.push({ source: 10 + f, start: indices.length, count: 6 });
    for (const t of [[0, 1, 2], [0, 2, 3]]) indices.push(...t.map((k) => base + k));
  });
  return { origin: [1, 0, 0], positions: Float32Array.from(positions), indices: Uint32Array.from(indices), faces };
}
const sheet = (): Mesh => ({ origin: [0, 0, 0], positions: Float32Array.of(0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0),
  indices: Uint32Array.of(0, 1, 2, 0, 2, 3), faces: [{ source: 20, start: 0, count: 6 }] });

/**
 * An assembly: two instances of a subassembly holding the cube (scaled to inches by its placements, green, face 15
 * blue, half opaque red face 11), the second turned; a sheet (open); a hidden cube. Materials: 0 red, 1 green, 2 blue.
 */
function source(): Scene {
  // (Its leaf subassembly placed as part references, as any importer gives it: cad-scene's leafParts.)
  const s = fixture();
  leafParts(s);
  return s;
}
function fixture(): Scene {
  const occ = (component: number, t: Mat4, name: string) => ({ component, transform: t, sources: [], properties: {},
    name });
  const part = (name: string, mesh: Mesh, closed: boolean) => ({ name, sources: [], properties: {},
    origin: [0, 0, 0] as [number, number, number], lods: [{ mesh, from: 'tessellated' as const }], closed });
  return {
    unit: 'millimetre',
    components: [
      { name: 'asm', sources: [], properties: {}, parts: [{ part: 1, transform: translation(0, 0, -10) },
        { part: 0, transform: identity(), visible: false }],
      children: [occ(1, translation(100, 0, 0), 'left'), occ(1, turn(200), 'right')] },
      { name: 'sub', sources: [], properties: {}, parts: [{ part: 0, transform: identity() }], children: [] },
    ],
    roots: [occ(0, translation(0, 0, 5), 'top')],
    parts: [{ ...part('cube', cube(), true), material: 1, faceMaterials: [{ face: 15, material: 2 },
      { face: 11, material: 0 }] }, part('sheet', sheet(), false)],
    materials: [{ name: 'red', color: [1, 0, 0], opacity: 0.6, sources: [] },
      { name: 'green', color: [0, 1, 0], opacity: 1, sources: [] }, { color: [0, 0, 1], opacity: 1, sources: [] }],
    layers: [], overrides: [], properties: {}, diagnostics: [],
  };
}

interface Drawn { pts: number[]; colour: string }
/** Every visible placed triangle in the world with its colour (8-bit, alpha), degenerate ones left out. */
/**
 * Every placed triangle in the world, with its colour; `faceOut`: those a mirror placed turned over (their corners
 * reversed), as a mirror baked into a copy faces them out (cad-scene's rigid.ts).
 */
function drawn(scene: Scene, { opaque = false, faceOut = false } = {}): Drawn[] {
  const out: Drawn[] = [];
  for (const pi of partInstances(scene)) {
    if (!pi.visible) continue;
    const mesh = scene.parts[pi.part]!.lods[0]?.mesh;
    if (!mesh) continue;
    const m = pi.transform, o = mesh.origin, p = mesh.positions;
    const turn = faceOut && m[0]! * (m[5]! * m[10]! - m[6]! * m[9]!) - m[4]! * (m[1]! * m[10]! - m[2]! * m[9]!)
      + m[8]! * (m[1]! * m[6]! - m[2]! * m[5]!) < 0;
    for (const f of mesh.faces) {
      const mi = (f.source === null ? undefined : pi.faceMaterials.get(f.source)) ?? pi.material;
      const mat = mi === undefined ? undefined : scene.materials[mi]!;
      const colour = mat ? [...mat.color, opaque ? 1 : mat.opacity].map((c) => Math.round(c * 255)).join(',')
        : 'none';
      for (let i = f.start; i < f.start + f.count; i += 3) {
        const pts = (turn ? [0, 2, 1] : [0, 1, 2]).flatMap((k) => {
          const v = mesh.indices[i + k]!, x = p[3 * v]! + o[0], y = p[3 * v + 1]! + o[1], z = p[3 * v + 2]! + o[2];
          return [m[0]! * x + m[4]! * y + m[8]! * z + m[12]!, m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
            m[2]! * x + m[6]! * y + m[10]! * z + m[14]!];
        });
        out.push({ pts, colour });
      }
    }
  }
  return out;
}
/** Triangles as sorted text, each from its least corner (winding kept), to 1e-4 mm. */
const canonical = (d: Drawn[]) => d.map(({ pts, colour }) => {
  const corners = [0, 1, 2].map((k) => pts.slice(3 * k, 3 * k + 3).map((x) => (Math.round(x * 1e4) / 1e4 + 0)
    .toFixed(4)).join(' '));
  const first = corners.indexOf([...corners].sort()[0]!);
  return `${[0, 1, 2].map((k) => corners[(first + k) % 3]).join(' | ')} ${colour}`;
}).sort();

const bytesOf = (chunks: Uint8Array[]) => {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
};
const exported = (s: Scene, o: ThreeMfOptions) => bytesOf(threemf(s, exportView(s), o).chunks);

const CONTENT_TYPES = '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/'
  + '2006/content-types"><Default Extension="model" '
  + 'ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>';
const RELS = '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
  + '<Relationship Target="/3D/3dmodel.model" Id="r0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/'
  + '3dmodel"/></Relationships>';
const NS = 'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" '
  + 'xmlns:m="http://schemas.microsoft.com/3dmanufacturing/material/2015/02" '
  + 'xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06"';
/** A package of the given model parts (by path), with the usual relationships unless `rels` is false. */
function pack(parts: Record<string, string>, { rels = true, level = 6 as 0 | 6 } = {}): Uint8Array {
  const files: Record<string, Uint8Array> = { '[Content_Types].xml': strToU8(CONTENT_TYPES) };
  if (rels) files['_rels/.rels'] = strToU8(RELS);
  for (const [path, text] of Object.entries(parts)) files[path] = strToU8(text);
  return zipSync(files, { level });
}
const model = (body: string, attrs = 'unit="millimeter"') => `<?xml version="1.0" encoding="UTF-8"?>\n<model ${attrs} ${
  NS}>${body}</model>`;
/** A mesh object's XML: vertices, then triangles (each `a b c` and optional attributes). */
const mesh = (id: number, attrs: string, vertices: number[][], triangles: (number[] | string)[]) => `<object id="${id}"`
  + ` ${attrs}><mesh><vertices>${vertices.map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`).join('')}`
  + `</vertices><triangles>${triangles.map((t) => typeof t === 'string' ? t
    : `<triangle v1="${t[0]}" v2="${t[1]}" v3="${t[2]}"/>`).join('')}</triangles></mesh></object>`;
/** The unit cube with 8 shared vertices, 12 triangles wound outward. */
/** A mesh's extent along x, y and z, to 1e-6. */
function extent(m: Mesh): number[] {
  return [0, 1, 2].map((k) => {
    let lo = Infinity, hi = -Infinity;
    for (let i = k; i < m.positions.length; i += 3) {
      lo = Math.min(lo, m.positions[i]!);
      hi = Math.max(hi, m.positions[i]!);
    }
    return Math.round((hi - lo) * 1e6) / 1e6;
  });
}
const SHARED_CUBE: [number[][], number[][]] = [CORNERS, QUADS.flatMap(([a, b, c, d]) => [[a!, b!, c!], [a!, c!, d!]])];
/**
 * A zip rewritten in zip64 form: every entry's sizes and offset in its zip64 extra field (the 32-bit ones all ones),
 * then a zip64 end record and locator before the end record, whose counts and offset are all ones.
 */
function zip64(zip: Uint8Array): Uint8Array {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const eocd = zip.length - 22;
  const count = view.getUint16(eocd + 10, true), cdOffset = view.getUint32(eocd + 16, true);
  const central: number[] = [];
  let at = cdOffset;
  for (let k = 0; k < count; k++) {
    const nameLength = view.getUint16(at + 28, true), extraLength = view.getUint16(at + 30, true);
    const fixed = Array.from(zip.subarray(at, at + 46 + nameLength));
    const csize = view.getUint32(at + 20, true), size = view.getUint32(at + 24, true);
    const local = view.getUint32(at + 42, true);
    for (const o of [20, 24, 42]) fixed.splice(o, 4, 255, 255, 255, 255);
    fixed.splice(30, 2, 28, 0); // the extra field: 4 + 24 bytes
    const u64 = (x: number) => [0, 1, 2, 3, 4, 5, 6, 7].map((b) => Math.floor(x / 2 ** (8 * b)) & 255);
    central.push(...fixed, 1, 0, 24, 0, ...u64(size), ...u64(csize), ...u64(local));
    at += 46 + nameLength + extraLength + view.getUint16(at + 32, true);
  }
  const u16 = (x: number) => [x & 255, x >> 8], u32 = (x: number) => [0, 1, 2, 3].map((b) => (x >>> (8 * b)) & 255);
  const u64 = (x: number) => [...u32(x), 0, 0, 0, 0];
  const recordAt = cdOffset + central.length;
  const record = [...u32(0x06064b50), ...u64(44), ...u16(45), ...u16(45), ...u32(0), ...u32(0), ...u64(count),
    ...u64(count), ...u64(central.length), ...u64(cdOffset)];
  const locator = [...u32(0x07064b50), ...u32(0), ...u64(recordAt), ...u32(1)];
  const end = [...u32(0x06054b50), 0, 0, 0, 0, 255, 255, 255, 255, ...u32(0xffffffff), ...u32(0xffffffff), 0, 0];
  return Uint8Array.from([...zip.subarray(0, cdOffset), ...central, ...record, ...locator, ...end]);
}
const messages = (r: { diagnostics: { severity: string; message: string }[] }) => r.diagnostics.map(
  (d) => `${d.severity}: ${d.message}`);

for (const [label, opts] of [['an item per placed part, basematerials', {}],
  ['the assembly as components', { build: 'assembly' }], ['colorgroup', { colors: 'colorgroup' }],
  ['surfaces written', { nonManifold: 'surface' }]] as [string, ThreeMfOptions][]) {
  test(`our 3MF (${label}): the same triangles and colours in the world`, () => {
    const s = source();
    const back = import3mf(exported(s, opts));
    assert.deepEqual(messages(back), []);
    assert.deepEqual(validate(back.scene), []);
    const opaque = opts.colors === 'colorgroup';
    // The sheet is open, so written only as a surface.
    const sheetLeftOut = opts.nonManifold !== 'surface';
    const expected = drawn(sheetLeftOut ? { ...s, parts: [s.parts[0]!, { ...s.parts[1]!, lods: [] }] } : s,
      { opaque });
    // Faces without a material are written in the exporter's default grey.
    assert.deepEqual(canonical(drawn(back.scene)), canonical(expected).map((t) => t.replace(/none$/,
      '204,204,204,255')));
    // Parts: the cube, closed, its faces by colour (green, blue, red); the sheet, if written, open.
    const cubePart = back.scene.parts.find((p) => p.name === 'cube')!;
    assert.equal(cubePart.closed, true);
    const faces = cubePart.lods[0]!.mesh.faces;
    assert.deepEqual(faces.map((f) => f.source), [0, 1, 2]);
    assert.deepEqual(faces.map((f) => f.count / 3).sort(), [2, 2, 8]);
    assert.equal(back.scene.parts.find((p) => p.name === 'sheet')?.closed, sheetLeftOut ? undefined : false);
    if (opts.build === 'assembly') {
      // Our exporter names its component objects after the tree's nodes.
      // (The leaf subassembly's placements part references: components naming the cube's object.)
      assert.deepEqual(back.scene.components.map((c) => c.name).sort(), ['top']);
      assert.equal(back.scene.roots.length, 1);
    } else {
      // Each item a root part (no made-up node holding them).
      assert.deepEqual(back.scene.components, []);
      assert.ok(back.scene.rootParts!.length >= 2);
    }
  });
}

test('normals: sharp at a cube\'s edges, smooth around a 24-sided prism, by the crease angle', () => {
  const sides = 24, ring: number[][] = [];
  for (let k = 0; k < sides; k++) {
    const a = (2 * Math.PI * k) / sides;
    ring.push([Math.cos(a), Math.sin(a), 0], [Math.cos(a), Math.sin(a), 1]);
  }
  const wall = Array.from({ length: sides }, (_, k) => {
    const [a, b, c, d] = [2 * k, 2 * ((k + 1) % sides), 2 * ((k + 1) % sides) + 1, 2 * k + 1];
    return [[a, b, c], [a, c, d]];
  }).flat();
  const r = import3mf(pack({ '3D/3dmodel.model': model(`<resources>${mesh(1, 'name="cube"', ...SHARED_CUBE)}`
    + `${mesh(2, 'name="tube" type="surface"', ring, wall)}</resources><build><item objectid="1"/>`
    + '<item objectid="2"/></build>') }));
  assert.deepEqual(messages(r), []);
  const [box, tube] = r.scene.parts.map((p) => p.lods[0]!.mesh);
  // The cube: 24 vertices, each normal along an axis, the triangle's own.
  assert.equal(box!.positions.length / 3, 24);
  for (let t = 0; t < 12; t++) {
    const n = [0, 1, 2].map((k) => Array.from(box!.normals!.subarray(3 * box!.indices[3 * t + k]!,
      3 * box!.indices[3 * t + k]! + 3)));
    assert.ok(n.every((x) => JSON.stringify(x) === JSON.stringify(n[0])), `triangle ${t}'s corners agree`);
    assert.equal(n[0]!.map(Math.abs).sort().join(), '0,0,1');
  }
  // The tube: its 48 vertices shared, each normal radial (15 degrees between sides, under 30).
  assert.equal(tube!.positions.length / 3, 48);
  for (let v = 0; v < 48; v++) {
    const [x, y] = [tube!.positions[3 * v]! + tube!.origin[0], tube!.positions[3 * v + 1]! + tube!.origin[1]];
    const n = tube!.normals!;
    assert.ok(Math.abs(n[3 * v]! - x) < 1e-6 && Math.abs(n[3 * v + 1]! - y) < 1e-6 && n[3 * v + 2] === 0, `${v}`);
  }
  // A crease angle under 15 degrees makes the tube's sides flat.
  const flat = import3mf(pack({ '3D/3dmodel.model': model(`<resources>${mesh(2, '', ring, wall)}</resources><build>`
    + '<item objectid="2"/></build>') }), { creaseAngle: (10 * Math.PI) / 180 });
  assert.equal(flat.scene.parts[0]!.lods[0]!.mesh.positions.length / 3, 4 * sides);

  // A writer giving each triangle vertices of its own: smooth all the same (vertices at one position are one).
  const own = wall.flatMap((x) => x.map((k) => ring[k]!));
  const apart = import3mf(pack({ '3D/3dmodel.model': model(`<resources>${mesh(2, '', own, own.map((_, k) => k)
    .filter((k) => k % 3 === 0).map((k) => [k, k + 1, k + 2]))}</resources><build><item objectid="2"/></build>`) }));
  const am = apart.scene.parts[0]!.lods[0]!.mesh;
  for (let k = 0; k < am.positions.length / 3; k++) {
    const [x, y] = [am.positions[3 * k]! + am.origin[0], am.positions[3 * k + 1]! + am.origin[1]];
    assert.ok(Math.abs(am.normals![3 * k]! - x) < 1e-6 && Math.abs(am.normals![3 * k + 1]! - y) < 1e-6, `${k}`);
  }

  // A degenerate triangle (three distinct corners in a line) takes each vertex's whole smooth normal.
  const mid = ring.length;
  const thin = import3mf(pack({ '3D/3dmodel.model': model(`<resources>${mesh(2, '', [...ring, [1, 0, 0.5]],
    [...wall, [0, mid, 1]])}</resources><build><item objectid="2"/></build>`) }));
  const tm = thin.scene.parts[0]!.lods[0]!.mesh;
  const last = tm.indices.length - 3;
  assert.deepEqual([0, 2].map((k) => Array.from(tm.normals!.subarray(3 * tm.indices[last + k]!,
    3 * tm.indices[last + k]! + 3)).map((x) => Math.round(x * 1e6) / 1e6 + 0)), [[1, 0, 0], [1, 0, 0]]);
});

test('colours: faces by colour wherever their triangles are, per-triangle properties, alpha, closed by type', () => {
  const [v, t] = SHARED_CUBE;
  // Triangles 0-11: the object's colour (group 1, entry 0) unless p1 says, interleaved; one blends its corners.
  const tris = t.map((x, i) => i % 3 === 1 ? `<triangle v1="${x[0]}" v2="${x[1]}" v3="${x[2]}" p1="1"/>`
    : i === 5 ? `<triangle v1="${x[0]}" v2="${x[1]}" v3="${x[2]}" pid="2" p1="0" p2="1"/>` : x);
  const r = import3mf(pack({ '3D/3dmodel.model': model('<metadata name="Title">Colours &amp; things</metadata>'
    + '<resources><basematerials id="1"><base name="steel" displaycolor="#808080"/>'
    + '<base name="glass" displaycolor="#0000FF80"/></basematerials>'
    + '<m:colorgroup id="2"><m:color color="#FF0000"/><m:color color="#00FF00"/></m:colorgroup>'
    + `${mesh(3, 'name="box" pid="1" pindex="0" partnumber="B-1" p:UUID="u-3"', v, tris)}`
    + `${mesh(4, 'name="other" type="other"', v, t)}</resources>`
    + '<build><item objectid="3"/><item objectid="4" transform="1 0 0 0 1 0 0 0 1 5 0 0"/></build>') }));
  assert.deepEqual(messages(r), ['info: 3D/3dmodel.model: object 3: 1 triangles with a property per corner: each '
    + 'given its first corner\'s']);
  const box = r.scene.parts[0]!;
  assert.deepEqual(box.lods[0]!.mesh.faces.map((f) => [f.source, f.count / 3]), [[0, 7], [1, 4], [2, 1]]);
  assert.deepEqual(r.scene.materials.map((m) => [m.name, m.color.map((c) => Math.round(c * 255)).join(),
    Math.round(m.opacity * 255)]), [['steel', '128,128,128', 255], ['glass', '0,0,255', 128],
    [undefined, '255,0,0', 255]]);
  assert.equal(box.material, 0);
  assert.deepEqual(box.faceMaterials, [{ face: 1, material: 1 }, { face: 2, material: 2 }]);
  assert.deepEqual(box.properties, { type: 'model', partNumber: 'B-1', uuid: 'u-3' });
  assert.equal(box.closed, true);
  assert.equal(r.scene.parts[1]!.closed, undefined);
  // (Mesh objects' items root parts; the title in the scene's metadata.)
  assert.deepEqual(r.scene.components, []);
  assert.deepEqual(r.scene.rootParts!.map((x) => [x.part, x.properties]), [[0, undefined], [1, undefined]]);
  assert.deepEqual(r.scene.properties, { format: '3mf', unit: 'millimeter',
    metadata: { Title: 'Colours & things' } });
  // Every triangle's world colour, against a hand count: 7 grey, 4 translucent blue, 1 red; the other object none.
  const count = new Map<string, number>();
  for (const d of drawn(r.scene)) count.set(d.colour, (count.get(d.colour) ?? 0) + 1);
  assert.deepEqual(Object.fromEntries(count), { '128,128,128,255': 7, '0,0,255,128': 4, '255,0,0,255': 1,
    none: 12 });
  // And each triangle in its own colour (its face holds those triangles, not merely as many).
  const colourOf = (i: number) => i % 3 === 1 ? '0,0,255,128' : i === 5 ? '255,0,0,255' : '128,128,128,255';
  const want = t.map((x, i) => ({ pts: x.flatMap((k) => v[k]!), colour: colourOf(i) }));
  assert.deepEqual(canonical(drawn(r.scene).filter((d) => d.colour !== 'none')), canonical(want));
});

test('structure: a components object used twice, nested; the build of one item is the root; units', () => {
  const [v, t] = SHARED_CUBE;
  const r = import3mf(pack({ '3D/3dmodel.model': model(`<resources>${mesh(1, 'name="cube"', v, t)}`
    + '<object id="2" name="pair"><metadatagroup><metadata name="x:kind">Assembly</metadata></metadatagroup>'
    + '<components><component objectid="1"/>'
    + '<component objectid="1" transform="1 0 0 0 1 0 0 0 1 2 0 0"/></components></object>'
    + '<object id="3" name="top"><components><component objectid="2" transform="0 1 0 -1 0 0 0 0 1 0 0 0"/>'
    + '<component objectid="2" transform="1 0 0 0 1 0 0 0 1 0 0 3"/></components></object>'
    + '</resources><build><item objectid="3" partnumber="T" transform="1 0 0 0 1 0 0 0 1 0 0 1"/></build>',
  'unit="centimeter" xml:lang="en"') }));
  assert.deepEqual(messages(r), []);
  assert.deepEqual(validate(r.scene), []);
  const { scene } = r;
  assert.deepEqual(scene.components.map((c) => [c.name, c.parts.length, c.children.length]), [['top', 0, 2],
    ['pair', 2, 0]]);
  assert.equal(scene.parts.length, 1);
  // The cube's mesh in millimetres: its unit-cube corners 10 mm apart.
  assert.deepEqual(extent(scene.parts[0]!.lods[0]!.mesh), [10, 10, 10]);
  assert.deepEqual(scene.roots.map((o) => [o.name, o.properties]), [['top', { partNumber: 'T' }]]);
  assert.deepEqual(scene.components[1]!.properties, { type: 'model', metadata: { 'x:kind': 'Assembly' } });
  // The four cubes' lowest corners in the world, in millimetres: the row-vector transforms composed, then x 10.
  const corners = [...partInstances(scene)].map((pi) => {
    // Where the part's (0, 0, 0), the cube's corner, goes.
    const m = pi.transform;
    return [m[12]!, m[13]!, m[14]!].map((x) => Math.round(x * 1e6) / 1e6 + 0);
  });
  // `top` turns (x, y) -> (-y, x) for the first pair: (0, 0) and (2, 0) -> (0, 0) and (0, 20) mm; then up 1 cm.
  assert.deepEqual(corners, [[0, 0, 10], [0, 20, 10], [0, 0, 40], [20, 0, 40]]);
});

test('the Production extension: objects in other model parts, in their own unit; non-root paths refused', () => {
  const [v, t] = SHARED_CUBE;
  const r = import3mf(pack({
    '3D/3dmodel.model': model('<resources><object id="1" name="holder"><components>'
      + '<component objectid="7" p:path="/3D/Other%20Part.model" transform="1 0 0 0 1 0 0 0 1 10 0 0"/>'
      + '<component objectid="9" p:path="/3D/Other%20Part.model"/>'
      + '<component objectid="8" p:path="/3D/missing.model"/></components></object></resources>'
      + '<build><item objectid="1"/><item objectid="7" p:path="/3D/Other%20Part.model"/></build>'),
    '3D/Other Part.model': model(`<resources>${mesh(7, 'name="inch cube"', v, t)}<object id="9" name="nested">`
      + '<components><component objectid="7" p:path="/3D/3dmodel.model"/><component objectid="7"/></components>'
      + '</object></resources><build><item objectid="7"/><item objectid="7"/></build>', 'unit="inch"'),
  }));
  assert.deepEqual(messages(r), ['warning: 3D/Other Part.model: a component referring to another model part '
    + '(/3D/3dmodel.model), which only the root model may do: skipped',
  'warning: model part /3D/missing.model is not in the package']);
  const { scene } = r;
  assert.deepEqual(scene.parts.map((p) => [p.name, extent(p.lods[0]!.mesh), p.sources]), [['inch cube',
    [25.4, 25.4, 25.4], [{ format: '3mf:/3D/Other Part.model', id: 7 }]]]);
  // The holder's cube 10 mm along (the root's unit), the nested one's at 0; the build's other item, the same cube.
  const placed = [...partInstances(scene)].map((pi) => {
    const p = [0, 0, 0].map((_, k) => pi.transform[12 + k]! + [0, 1, 2].reduce((s, j) => s + pi.transform[4 * j + k]!
      * scene.parts[pi.part]!.lods[0]!.mesh.origin[j]!, 0));
    return [pi.transform[0], ...p.map((x) => Math.round(x * 1e6) / 1e6)];
  });
  // Each placement's cube centre: (0.5, 0.5, 0.5) inches, so 12.7 mm; the holder's 10 mm along; no placement scales
  // (the mesh is in millimetres). The build's item first (the root's own part), then the holder's, then the nested
  // one's.
  assert.deepEqual(placed, [[1, 12.7, 12.7, 12.7], [1, 22.7, 12.7, 12.7], [1, 12.7, 12.7, 12.7]]);
});

test('problems are diagnostics: indices, references, cycles, groups, extensions, units, XML', () => {
  const [v, t] = SHARED_CUBE;
  const r = import3mf(pack({ '3D/3dmodel.model': '<?xml version="1.0"?><!-- a comment, with > in it -->'
    + `<model unit="furlong" requiredextensions="b q" ${NS} xmlns:b="http://schemas.microsoft.com/3dmanufacturing/`
    + 'beamlattice/2017/02"><resources><m:texture2dgroup id="5" texid="9"><m:tex2coord u="0" v="0"/>'
    + '</m:texture2dgroup><m:texture2d id="9" path="/t.png"/>'
    + mesh(1, 'name="A &amp; &#x42;" pid="5" pindex="0"', [...v, [1, Number.NaN, 0]], [...t, [0, 0, 1],
      [0, 1, 99], [8, 1, 3], '<triangle v1="0" v2="1" v3="2" pid="6" p1="0"/>',
      '<triangle v1="1" v2="2" v3="3" pid="7" p1="4"/>'])
      .replace('</mesh>', '<b:beamlattice radius="1"><b:beams/></b:beamlattice></mesh>')
    + '<basematerials id="7"><base name="one" displaycolor="red"/></basematerials>'
    + '<object id="2"><components><component objectid="3"/><component objectid="42"/></components></object>'
    + '<object id="3"><components><component objectid="2"/><component objectid="1"/></components></object>'
    + '<object id="4" name="empty"><mesh><vertices/><triangles/></mesh></object>'
    + '<object id="1"><mesh/></object><object><mesh/></object>'
    + '</resources><build><item objectid="2" transform="1 2 3"/><item objectid="4"/><item objectid="66"/>'
    + '<item/></build></model>' }));
  const m = messages(r).map((x) => x.replace(/^(\w+): 3D\/3dmodel\.model: /, '$1: '));
  assert.deepEqual(m, [
    'warning: unknown unit \'furlong\': read as millimetres',
    'warning: the file requires the beam lattice extension, which isn\'t read: read without it',
    'warning: the file requires the extension \'q\' (an undeclared prefix), which isn\'t read: read without it',
    'warning: object 1: 1 vertices without three numbers, put at 0',
    'warning: object 1: 2 triangles without three distinct vertices of the mesh: left out',
    'warning: a base whose colour isn\'t #RRGGBB or #RRGGBBAA ("red"): grey',
    'warning: object 1 defined twice: the first kept',
    'warning: an object without a valid id: skipped',
    'warning: the build item of object 2\'s transform isn\'t 12 numbers ("1 2 3"): the identity',
    'warning: a build item without a valid objectid: skipped',
    'warning: textures are not supported: ignored (1 texture2dgroup element)',
    'warning: textures are not supported: ignored (1 texture2d element)',
    'warning: 1 <beamlattice> element of the beam lattice extension not read',
    'warning: a build item refers to object 66, which isn\'t defined: skipped',
    'warning: object 2 contains itself: the inner use skipped',
    'warning: colours from texture2dgroup 5 aren\'t read: no colour',
    'warning: property group 6 isn\'t defined: no colour',
    'warning: property group 7 has no entry 4: no colour',
    'warning: a component refers to object 42, which isn\'t defined: skipped',
    'warning: object 4 has no triangles',
  ]);
  assert.deepEqual(validate(r.scene), []);
  const a = r.scene.parts.find((p) => p.name === 'A & B')!;
  assert.equal(a.lods[0]!.mesh.indices.length / 3, 15);
  // The vertex without three numbers is at 0 where it isn't a number.
  assert.ok(a.lods[0]!.mesh.positions.every(Number.isFinite));
  assert.equal(a.material, undefined);
  assert.equal(a.faceMaterials, undefined);
});

test('packages: no relationships, stored entries, not a zip, no model', () => {
  const [v, t] = SHARED_CUBE;
  const body = model(`<resources>${mesh(1, '', v, t)}</resources><build><item objectid="1"/></build>`);
  const r = import3mf(pack({ '3D/3dmodel.model': body }, { rels: false, level: 0 }));
  assert.deepEqual(messages(r), ['warning: the package\'s relationships name no 3D model: 3D/3dmodel.model read']);
  assert.equal(r.scene.parts[0]!.lods[0]!.mesh.indices.length, 36);
  // Part names compare without case and percent-decoded, as OPC's do; a zip64 archive reads the same.
  const rels = RELS.replace('/3D/3dmodel.model', '/3D/My%20Model.MODEL');
  const odd = import3mf(zipSync({ '_rels/.rels': strToU8(rels), '3D/my model.model': strToU8(body) }));
  assert.deepEqual(messages(odd), []);
  const plain = pack({ '3D/3dmodel.model': body });
  assert.deepEqual(import3mf(zip64(plain)).scene, import3mf(plain).scene);
  assert.deepEqual(messages(import3mf(strToU8('solid cube\nendsolid'))),
    ['error: not a 3MF package: not a zip archive (no end of central directory)']);
  assert.deepEqual(messages(import3mf(pack({ 'other.txt': 'hi' }))).slice(-1),
    ['error: no model: the package\'s model part /3D/3dmodel.model could not be read']);
  assert.deepEqual(messages(import3mf(pack({ '3D/3dmodel.model': '<root/>' }))), [
    'error: 3D/3dmodel.model: no 3MF model in it (its root element isn\'t a core <model>)',
    'warning: 3D/3dmodel.model: 1 <root> element of no namespace not read',
    'warning: the build has no items: nothing to show']);
});

test('a large model part, inflated in many pieces, the same as read whole', () => {
  // A grid of 300 x 300 vertices, two triangles a square: some 6 MB of XML.
  const n = 300, vertices: number[][] = [], triangles: number[][] = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) vertices.push([i, j, Math.sin(i / 7) * Math.cos(j / 5)]);
  for (let i = 0; i + 1 < n; i++) for (let j = 0; j + 1 < n; j++) {
    const a = i * n + j;
    triangles.push([a, a + n, a + 1], [a + 1, a + n, a + n + 1]);
  }
  const text = model(`<resources>${mesh(1, 'type="surface"', vertices, triangles)}</resources><build>`
    + '<item objectid="1"/></build>');
  assert.ok(text.length > 4 << 20);
  const deflated = import3mf(pack({ '3D/3dmodel.model': text }));
  const stored = import3mf(pack({ '3D/3dmodel.model': text }, { level: 0 }));
  assert.deepEqual(messages(deflated), []);
  const m = deflated.scene.parts[0]!.lods[0]!.mesh;
  assert.equal(m.indices.length / 3, 2 * (n - 1) ** 2);
  assert.deepEqual(m, stored.scene.parts[0]!.lods[0]!.mesh);
});

test('the tokenizer: the same events however the text is cut', () => {
  const doc = '<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e "f">]><a x="1 &gt; 0" y=\'&#65;&#x42;\'>'
    + 'text &amp; more<!-- <b> --><![CDATA[<raw> & ]]><b/><c  z = "tab\there" ></c ><d:e xmlns:d="u" d:f="2"/></a>';
  const run = (pieces: string[]) => {
    const events: string[] = [];
    const t = new XmlTokenizer({ start: (n, a, e) => events.push(`<${n} ${a.join('=')}${e ? '/' : ''}>`),
      end: (n) => events.push(`</${n}>`), text: (s) => events.push(`'${s}'`), wantText: () => true,
      problem: (p) => events.push(`! ${p}`) });
    for (const p of pieces) t.feed(p);
    t.end();
    // Text may come in several calls: joined.
    return events.join('').replace(/''/g, '');
  };
  const whole = run([doc]);
  // (Empty elements have no end event: the handler is told they're empty.)
  assert.equal(whole, '! a document type declaration, ignored<a x=1 > 0=y=AB>\'text & more<raw> & \''
    + '<b /><c z=tab here></c><d:e xmlns:d=u=d:f=2/></a>');
  for (const size of [1, 2, 3, 7, 13]) {
    const pieces: string[] = [];
    for (let i = 0; i < doc.length; i += size) pieces.push(doc.slice(i, i + size));
    assert.equal(run(pieces), whole, `pieces of ${size}`);
  }
  // Malformed markup is said and skipped; reading goes on.
  assert.equal(run(['<a><b x=1/><c/></a>']), '<a >! malformed markup at character 3: "<b x=1/>"<c /></a>');
});

// Our files with extras (phase 2): the tree, components, placements, faces and colours as written.

/** What a 3MF of ours holds of a view: placements written (hidden ones only if kept), parts with triangles. */
const held = (s: Scene, o: ThreeMfOptions) => {
  const view = exportView(s);
  const keep = (p: ExportNode['parts'][number]) => (p.visible || o.hidden === 'keep')
    && view.looks[p.look]!.groups.length > 0
    && (o.nonManifold === 'surface' || s.parts[view.looks[p.look]!.part]!.closed !== false);
  // (pruneView leaves out nodes with nothing kept; the parts not kept, here.)
  const only = (n: ExportNode): ExportNode => ({ ...n, parts: n.parts.filter(keep), children: n.children.map(only) });
  return pruneView({ ...view, roots: view.roots.map(only) }, keep);
};
const placed = (sc: Scene) => [...partInstances(sc)].map((p) => `${sc.parts[p.part]!.name}${p.visible ? ''
  : ' (hidden)'}`).sort();

for (const hidden of ['omit', 'keep'] as const) {
  for (const recoloured of [0, 1]) {
    test(`our 3MF with extras, hidden ${hidden === 'omit' ? 'left out' : 'kept'}, instance ${recoloured} `
      + 'recoloured: the scene written', () => {
      const s = source();
      s.overrides = [{ path: [0, recoloured], material: 0, sources: [] }];
      const o: ThreeMfOptions = { extras: true, hidden };
      const back = import3mf(exported(s, o));
      assert.deepEqual(messages(back), []);
      assert.deepEqual(validate(back.scene), []);
      // Drawn the same, faces by their ids, colours by override where the source has one.
      assert.deepEqual(viewDifferences({ scene: s, view: held(s, o) }, { scene: back.scene,
        view: exportView(back.scene) }, { lines: false, skipHidden: hidden === 'omit' }), []);
      assert.deepEqual(back.scene.components.map((c) => c.name), ['asm']);
      assert.deepEqual(back.scene.roots.map((r) => r.name), ['top']);
      assert.deepEqual(placed(back.scene), hidden === 'keep' ? ['cube', 'cube', 'cube (hidden)'] : ['cube', 'cube']);
      const cubePart = back.scene.parts.find((p) => p.name === 'cube')!;
      assert.equal(cubePart.closed, true);
      assert.deepEqual(cubePart.lods[0]!.mesh.faces.map((f) => f.source).sort(), [10, 11, 12, 13, 14, 15]);
      // The source's colours where the first placement is the part's own; else the recoloured one's, the other's
      // by override.
      if (recoloured === 1) {
        assert.equal(cubePart.material, 1);
        assert.deepEqual(cubePart.faceMaterials?.sort((x, y) => x.face - y.face), [{ face: 11, material: 0 },
          { face: 15, material: 2 }]);
      }
    });
  }
}

test('our 3MF with extras as components: read as written, with its faces', () => {
  const s = source();
  const back = import3mf(exported(s, { extras: true, build: 'assembly' }));
  assert.deepEqual(messages(back), []);
  const cubePart = back.scene.parts.find((p) => p.name === 'cube')!;
  assert.deepEqual(cubePart.lods[0]!.mesh.faces.map((f) => f.source).sort(), [10, 11, 12, 13, 14, 15]);
  assert.deepEqual(viewDifferences({ scene: s, view: held(s, {}) }, { scene: back.scene,
    view: exportView(back.scene) }, { lines: false, skipHidden: true }), []);
});

test('our 3MF with extras as components: two roots (one named ""), a part without a material: as written', () => {
  // A second root placing the subassembly again, named "" (a leaf: a root part), and the cube without a material of
  // its own.
  const s = fixture();
  s.roots.push({ component: 1, transform: translation(0, 500, 0), sources: [], properties: {}, name: '' });
  delete s.parts[0]!.material;
  leafParts(s);
  for (const o of [{ extras: true, build: 'assembly' }, { extras: true }] as ThreeMfOptions[]) {
    const back = import3mf(exported(s, o));
    assert.deepEqual(messages(back), [], JSON.stringify(o));
    assert.deepEqual(viewDifferences({ scene: s, view: held(s, o) }, { scene: back.scene,
      view: exportView(back.scene) }, { lines: false, skipHidden: true }), [], JSON.stringify(o));
    assert.equal(back.scene.roots.length + (back.scene.rootParts?.length ?? 0), 2);
  }
  // Without extras, the default colour is a colour, and the wrapper an object of its own.
  const plain = import3mf(exported(s, { build: 'assembly' }));
  assert.equal(plain.scene.roots.length, 1);
  assert.ok(plain.scene.materials.some((m) => m.name === 'default'));
});

test('our 3MF without extras: read as anyone\'s, the placed parts flat under the root', () => {
  const back = import3mf(exported(source(), {}));
  assert.deepEqual(back.scene.components, []);
  assert.equal(back.scene.rootParts!.length, 2);
  assert.deepEqual(back.scene.parts[0]!.lods[0]!.mesh.faces.map((f) => f.source), [0, 1, 2]);
});

test('our faces that don\'t match the triangles: faces by colour, said', () => {
  const [v, t] = SHARED_CUBE;
  const r = import3mf(pack({ '3D/3dmodel.model': model(`<resources>${mesh(1, 'name="c"', v, t).replace('><mesh>',
    '><metadatagroup><metadata name="kerne:faces">[[7,5]]</metadata></metadatagroup><mesh>')}</resources>`
    + '<build><item objectid="1"/></build>') }));
  assert.deepEqual(messages(r), ['warning: 3D/3dmodel.model: object 1: our faces (kerne:faces) don\'t match its '
    + 'triangles: faces by colour']);
  assert.deepEqual(r.scene.parts[0]!.lods[0]!.mesh.faces.map((f) => f.source), [0]);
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
test('round trips keep the tree: the same through 3MF again and again (an item per part flat without extras)',
  { skip: fs.existsSync(assembly) ? false : 'corpus not fetched' }, async () => {
    const a = await standIns();
    // (A stand-in triangle isn't closed: written as a surface.)
    for (const o of [{ extras: true }, { extras: true, build: 'assembly' }, { build: 'assembly' }, {}] as
      ThreeMfOptions[]) {
      const trip = (s: Scene) => import3mf(bytesOf(threemf(s, exportView(s), { ...o, nonManifold: 'surface' })
        .chunks)).scene;
      const b = trip(a), c = trip(b), d = trip(c);
      const j = JSON.stringify(o);
      // Without extras an item per placed part is flat: the first trip changes the tree.
      if (o.extras || o.build === 'assembly') assert.equal(tree(b), tree(a), `${j}: the first trip`);
      else assert.ok(!b.roots.length && b.rootParts!.length === [...partInstances(a)].length, j);
      assert.equal(tree(c), tree(b), `${j}: the second`);
      assert.equal(tree(d), tree(c), `${j}: the third`);
    }
  });

test('a STEP assembly through 3MF with extras and back: the same drawing, tree and faces',
  { skip: fs.existsSync(assembly) ? false : 'corpus not fetched' }, async () => {
    const { scene: s } = await importStep(fs.readFileSync(assembly));
    const occt = new OcctTessellator();
    await occt.init();
    await tessellateScene(s, new StepTessellator(occt));
    occt.dispose();
    for (const o of [{ extras: true, nonManifold: 'surface' }, { extras: true, nonManifold: 'surface',
      colors: 'colorgroup' }] as ThreeMfOptions[]) {
      const back = import3mf(exported(s, o));
      assert.deepEqual(messages(back), [], JSON.stringify(o));
      assert.deepEqual(validate(back.scene), []);
      // (colorgroup's colours are opaque: compared where the source's are.)
      if (s.materials.every((m) => m.opacity === 1) || !o.colors) assert.deepEqual(viewDifferences({ scene: s,
        view: held(s, o) }, { scene: back.scene, view: exportView(back.scene) }, { lines: false, skipHidden: true }),
      [], JSON.stringify(o));
      assert.deepEqual(back.scene.components.map((c) => c.name), s.components.map((c) => c.name));
      assert.deepEqual(placed(back.scene), placed(s).filter((p) => !p.endsWith('(hidden)')));
    }
  });

test('triangles with two corners at one position dropped, said; kept on request', () => {
  // A tetrahedron's four faces and a triangle whose third corner is vertex 4, at vertex 1's position.
  const bytes = pack({ '3D/3dmodel.model': model(`<resources>${mesh(1, 'type="model"',
    [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 0, 0]], [[0, 2, 1], [0, 1, 3], [1, 2, 3], [0, 3, 2], [0, 1, 4]])
  }</resources><build><item objectid="1"/></build>`) });
  const count = (r: { scene: Scene }) => r.scene.parts[0]!.lods[0]!.mesh.indices.length / 3;
  const info = (r: { diagnostics: { severity: string; message: string }[] }) => r.diagnostics.filter(
    (d) => d.severity === 'info').map((d) => d.message);
  const dropped = import3mf(bytes);
  assert.equal(count(dropped), 4);
  assert.deepEqual(info(dropped), ['1 degenerate triangle dropped (two corners at one position)']);
  const kept = import3mf(bytes, { dropDegenerate: false });
  assert.equal(count(kept), 5);
  assert.deepEqual(info(kept), []);
});

test('our 3MF with extras carries a part\'s measures and its level\'s settings back (an item per part)',
  () => {
  const s = source();
  const cube = s.parts[0]!;
  cube.measures = { by: 'OCCT test', faces: new Map([[10, { area: 1, perimeter: 4, valid: true }],
    [11, { area: 1.5, perimeter: 5, valid: false, uses: 2 }]]) };
  Object.assign(cube.lods[0]!, { linearDeflection: 0.1, angularDeflection: 0.25, backend: 'OCCT test' });
  const back = import3mf(exported(s, { extras: true, nonManifold: 'surface' })).scene;
  const c = back.parts.find((p) => p.name === 'cube')!, sheet = back.parts.find((p) => p.name === 'sheet')!;
  assert.deepEqual(c.measures, cube.measures);
  assert.deepEqual([c.lods[0]!.linearDeflection, c.lods[0]!.angularDeflection, c.lods[0]!.backend],
    [0.1, 0.25, 'OCCT test']);
  // The sheet: no measures, its level without settings.
  assert.deepEqual([sheet.measures, sheet.lods[0]!.linearDeflection], [undefined, undefined]);
});

test('the model\'s sphere in our tree metadata, read back as the file\'s; without extras from the meshes', () => {
  const s = source();
  s.bounds = { center: [1, 2, 3], radius: 9, from: 'meshes' };
  for (const o of [{ extras: true }, { extras: true, build: 'assembly' }] as ThreeMfOptions[]) {
    const back = import3mf(exported(s, o)).scene;
    assert.deepEqual(back.bounds, o.build ? { ...back.bounds, from: 'meshes' } : { center: [1, 2, 3], radius: 9,
      from: 'source' });
  }
  const plain = import3mf(exported(s, {})).scene;
  assert.equal(plain.bounds?.from, 'meshes');
  assert.ok(plain.parts.every((p) => p.lods.every((l) => l.mesh.box)));
});

test('the source\'s unit: our 3MF in inches where the source was, the same drawing back', () => {
  const s = source();
  s.sourceUnit = 25.4;
  for (const o of [{}, { extras: true }, { build: 'assembly' }, { extras: true, build: 'assembly' }] as
    ThreeMfOptions[]) {
    const opts = { ...o, nonManifold: 'surface' } as ThreeMfOptions;
    const bytes = exported(s, opts);
    const xml = new TextDecoder().decode(unzipSync(bytes)['3D/3dmodel.model']!);
    assert.match(xml, /<model unit="inch"/);
    const back = import3mf(bytes);
    const j = JSON.stringify(o);
    assert.deepEqual(messages(back), [], j);
    assert.equal(back.scene.sourceUnit, 25.4, j);
    // (Z up, as the scene: no axes of the file's own, with our extras or without.)
    assert.equal(back.scene.fileAxes, undefined, j);
    // (Compared by what's drawn in the world; without extras faces without a material in the exporter's grey.)
    assert.deepEqual(canonical(drawn(back.scene)), canonical(drawn(s)).map((t) => o.extras ? t : t.replace(/none$/,
      '204,204,204,255')), j);
  }
  // A unit 3MF has no name for: millimetres.
  s.sourceUnit = 3.7;
  assert.match(new TextDecoder().decode(unzipSync(exported(s, {}))['3D/3dmodel.model']!), /<model unit="millimeter"/);
});

test('an assembly of one placed product, as components without extras: the assembly back, placing the product', () => {
  // (Its placed product in an object of its own: else the assembly, an object of one mesh object, would read back
  // as a part placed.)
  // The placed product named as its part (no occurrence name), so no name of its own calls for an object.
  const s = fixture();
  const { name: _, ...unnamed } = s.components[0]!.children[0]!;
  s.components[0] = { ...s.components[0]!, parts: [], children: [unnamed] };
  s.components[1]!.name = 'cube';
  leafParts(s);
  assert.deepEqual(s.components.map((c) => [c.name, c.parts.map((r) => r.product?.name), c.children.length]),
    [['asm', ['cube'], 0]]);
  const back = import3mf(exported(s, { build: 'assembly', nonManifold: 'surface' })).scene;
  // (3MF's objects named after the tree's nodes: the root occurrence's `top`.)
  assert.deepEqual(back.components.map((c) => [c.name, c.parts.map((r) => placedName(back, r)),
    c.children.length]), [['top', ['cube'], 0]]);
  assert.equal(back.rootParts, undefined);
});

test('file metadata: the core spec\'s names, the Designer the author (not a placeholder); our kerne: left out', () => {
  const meta = (pairs: [string, string][]) => pairs.map(([k, v]) => `<metadata name="${k}">${v}</metadata>`).join('');
  const one = mesh(1, 'type="model"', CORNERS.slice(0, 3), [[0, 1, 2]]);
  const read = (pairs: [string, string][]) => import3mf(pack({ '3D/3dmodel.model': model(
    `${meta(pairs)}<resources>${one}</resources><build><item objectid="1"/></build>`) })).scene.properties;
  assert.deepEqual(read([['Title', 'T'], ['Designer', ' Bo '], ['Rating', 'R']]), { format: '3mf',
    unit: 'millimeter', author: 'Bo', metadata: { Title: 'T', Designer: ' Bo ', Rating: 'R' } });
  assert.deepEqual(read([['Designer', 'Author'], ['kerne:stray', '1']]), { format: '3mf', unit: 'millimeter',
    metadata: { Designer: 'Author' } });
  assert.deepEqual(read([]), { format: '3mf', unit: 'millimeter' });
});

test('file metadata through our 3MF: the standard names always; with extras, the source\'s, ours their container',
  () => {
    const s = source();
    s.properties = { format: 'step', author: 'Ann B', authors: ['Ann B'], timeStamp: '2026-01-02T03:04:05',
      container: { format: 'old' } };
    const std = { Designer: 'Ann B', CreationDate: '2026-01-02T03:04:05', Application: 'kerne 3mf-export' };
    for (const build of ['parts', 'assembly'] as const) {
      const plain = import3mf(exported(s, { build })).scene.properties;
      assert.deepEqual(plain, { format: '3mf', unit: 'millimeter', author: 'Ann B', metadata: std }, build);
      const back = import3mf(exported(s, { build, extras: true }));
      assert.deepEqual(messages(back), [], build);
      assert.deepEqual(back.scene.properties, { format: 'step', author: 'Ann B', authors: ['Ann B'],
        timeStamp: '2026-01-02T03:04:05', container: plain }, build);
    }
    // A 3MF source's names carried (its dates of change and application its writer's); a title given first.
    s.properties = { format: '3mf', author: 'Bo', metadata: { Title: 'T', Designer: 'Bo', Description: 'D',
      Copyright: 'C', LicenseTerms: 'L', Rating: 'R', CreationDate: 'c', ModificationDate: 'm', Application: 'a' } };
    assert.deepEqual(import3mf(exported(s, {})).scene.properties.metadata, { Title: 'T', Designer: 'Bo',
      Description: 'D', Copyright: 'C', LicenseTerms: 'L', Rating: 'R', CreationDate: 'c',
      Application: 'kerne 3mf-export' });
    assert.equal((import3mf(exported(s, { name: 'Given' })).scene.properties.metadata as { Title: string }).Title,
      'Given');
    // Special characters escaped.
    s.properties = { format: 'step', author: 'A & <B>' };
    assert.equal(import3mf(exported(s, {})).scene.properties.author, 'A & <B>');
    // Our properties unreadable: said, left out.
    const bad = import3mf(pack({ '3D/3dmodel.model': model('<metadata name="kerne:properties">[1</metadata>' +
      `<resources>${mesh(1, 'type="model"', CORNERS.slice(0, 3), [[0, 1, 2]])}</resources>` +
      '<build><item objectid="1"/></build>') }));
    assert.deepEqual(messages(bad), ['warning: our properties metadata (kerne:properties) unreadable: left out']);
    assert.deepEqual(bad.scene.properties, { format: '3mf', unit: 'millimeter' });
  });

test('transforms: a mirror, an uneven scale and a shear in a 3MF: read back rigid, the stretches baked into copies '
  + 'facing out, every triangle where it was, with extras or without', () => {
  const s = source();
  // (Its subassembly a leaf product: placed parts of the assembly, by their names.)
  const [left, right] = ['left', 'right'].map((n) => s.components[0]!.parts.find((p) => p.name === n)!);
  const stretch = new Map<PartRef, Mat4>([[left!, Float64Array.of(-1, 0, 0, 0, 0, 3, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)],
    [right!, Float64Array.of(1, 0, 0, 0, 0.6, 0.8, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)]]);
  // Our exporter writes rigid placements only: the file's items stretched here (each item's transform its placed
  // part's world transform, then its mesh's origin).
  const worlds = [...partInstances(s)].filter((pi) => stretch.has(pi.ref)).map((pi) => {
    const o = translation(...(s.parts[pi.part]!.lods[0]!.mesh.origin as [number, number, number]));
    return [multiply(pi.transform, o), multiply(multiply(pi.transform, stretch.get(pi.ref)!), o)] as const;
  });
  const stretched = (bytes: Uint8Array) => {
    const files = unzipSync(bytes);
    let text = strFromU8(files['3D/3dmodel.model']!);
    for (const [was, is] of worlds) {
      const at = `transform="${transformText(was)}"`;
      assert.equal(text.split(at).length, 2, at);
      text = text.replace(at, `transform="${transformText(is)}"`);
    }
    return zipSync({ ...files, '3D/3dmodel.model': strToU8(text) });
  };
  // Every triangle where it was, those a mirror placed turned over (the sheet, open, left out; faces without a
  // material in the exporter's grey).
  const rigid = new Map([...stretch.keys()].map((ref) => [ref, ref.transform]));
  for (const [ref, m] of stretch) ref.transform = multiply(ref.transform, m);
  const expected = canonical(drawn({ ...s, parts: [s.parts[0]!, { ...s.parts[1]!, lods: [] }] }, { faceOut: true }))
    .map((t) => t.replace(/none$/, '204,204,204,255'));
  for (const [ref, t] of rigid) ref.transform = t;
  for (const extras of [false, true]) {
    const back = import3mf(stretched(exported(s, { extras })));
    assert.equal(messages(back).length, 1, String(extras));
    assert.match(messages(back)[0]!, /^info: \d+ placements mirrored, scaled or sheared: their stretches baked/);
    assert.deepEqual(canonical(drawn(back.scene)), expected, String(extras));
    assert.deepEqual(validate(back.scene), [], `${extras}: rigid`);
  }
});

test('the model\'s unit: the source\'s by default, else as asked; vertices in it, placements unscaled; read back the '
  + 'same', () => {
  // An inch cube, in millimetres (as the scene holds every mesh), placed 10 mm along.
  const s = source();
  s.components = [];
  s.roots = [];
  s.parts = [{ ...s.parts[0]!, lods: [{ mesh: scaleMesh(cube(), 25.4), from: 'tessellated' }] }];
  s.rootParts = [{ part: 0, transform: translation(10, 0, 0) }];
  s.sourceUnit = 25.4;
  const xml = (b: Uint8Array) => strFromU8(unzipSync(b)['3D/3dmodel.model']!);
  for (const [unit, name, side] of [[undefined, 'inch', '1'], [1, 'millimeter', '25.4'], [10, 'centimeter', '2.54'],
    [1000, 'meter', '0.0254'], [0.001, 'micron', '25400'], [304.8, 'foot', '0.083333336']] as const) {
    const bytes = exported(s, { ...(unit === undefined ? {} : { unit }), nonManifold: 'surface' });
    const text = xml(bytes);
    assert.match(text, new RegExp(`<model unit="${name}"`), `${unit}`);
    // The cube's vertices 0 or one inch from its corner, in the unit (to float32's precision: the mesh's 25.4 mm isn't
    // exact in float32); no scale in the item's transform.
    const coords = [...text.matchAll(/ [xyz]="([^"]+)"/g)].map((m) => m[1]!);
    assert.ok(coords.every((x) => x === '0' || Math.abs(Number(x) - Number(side)) <= 1e-7 * Number(side)), `${unit}: ${
      [...new Set(coords)]}`);
    // Each the shortest text of the float32 written (the mesh's float32 divided, rounded to a float32).
    const one = float32Text(Math.fround(Math.fround(25.4) / (unit ?? 25.4)));
    assert.deepEqual([...new Set(coords)].sort(), ['0', one].sort(), `${unit}`);
    const transform = /<item [^>]*transform="([^"]+)"/.exec(text)![1]!.split(' ').map(Number);
    assert.deepEqual(transform.slice(0, 9), [1, 0, 0, 0, 1, 0, 0, 0, 1], `${unit}`);
    const back = import3mf(bytes).scene;
    assert.equal(back.sourceUnit, unit ?? 25.4);
    assert.deepEqual(canonical(drawn(back)).map((t) => t.replace(/ \S+$/, '')),
      canonical(drawn(s)).map((t) => t.replace(/ \S+$/, '')), `${unit}`);
  }
  // Not one of 3MF's units: refused.
  assert.throws(() => exported(s, { unit: 2 }), /unit 2: not one of 3MF's/);
});

test('our 3MF of earlier versions with a part\'s unit in its tree: the mesh read in the model\'s unit, not scaled '
  + 'again', () => {
  const s = source();
  const bytes = exported(s, { extras: true, nonManifold: 'surface' });
  const files = unzipSync(bytes);
  const model = strFromU8(files['3D/3dmodel.model']!);
  // Every placed part's extras given the unit our earlier versions wrote for a part in inches.
  const old = model.replace(/&quot;extras&quot;:\{/g, '&quot;extras&quot;:{&quot;unit&quot;:25.4,');
  assert.notEqual(old, model);
  const back = import3mf(zipSync({ ...files, '3D/3dmodel.model': strToU8(old) })).scene, now = import3mf(bytes).scene;
  assert.deepEqual(canonical(drawn(back)), canonical(drawn(now)));
  // The meshes themselves too (scaled, with their placements scaled back, they'd draw the same).
  assert.deepEqual(back.parts.map((p) => [p.origin, Array.from(p.lods[0]?.mesh.positions ?? [])]),
    now.parts.map((p) => [p.origin, Array.from(p.lods[0]?.mesh.positions ?? [])]));
});
