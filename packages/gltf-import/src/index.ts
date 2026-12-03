// glTF 2.0 (GLB, or .gltf JSON with its buffers) to the scene model (the package's README.md), read with
// glTF-Transform: the default scene as a tree of nodes and meshes, which cad-scene's sceneFromTree turns into a scene,
// ours (with our extras) as written, others as their own tree.
//
//   compression: Draco (KHR_draco_mesh_compression) and meshopt (EXT_meshopt_compression, KHR_mesh_quantization)
//     decoded on reading; quantized positions read normalized, their scale in the node's matrix.
//   our extras, beyond three.js JSON's: with Draco, faces by the `_FACE` vertex attribute; hidden placements
//     (KHR_node_visibility) hidden, and left out ones (hidden instances are by default) restored hidden; instanced
//     placements (EXT_mesh_gpu_instancing) put back where their extras say (`path`, `names`), with their edges,
//     curves and points (nodes of their own under the root), the tree nodes left empty by them made again.
//   other files' GPU instances (EXT_mesh_gpu_instancing): a node per instance (the viewer drew them all before it
//     read glTF through here; read once, they'd be lost).
//   materials: base colour factors are linear (glTF's specification), read back to sRGB, except Onshape's, which are
//     sRGB already (as the viewer found); textures aren't supported (said, and ignored).

import { WebIO, type Accessor, type Document, type Material as GltfMaterial, type Node,
  type Primitive } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { boundScene, closeTransforms, dropEmptyAssemblies, dropSourceDegenerate, identity, multiply, rigidPlacements,
  sceneFromTree, transformKinds, Y_UP_METRES, type Diagnostic, type Mat4, type Properties, type Scene, type TreeExtras,
  type TreeMaterial, type TreeMesh, type TreeNode, type Vec3 } from '@ncotb/cad-scene';

export interface GltfImport {
  scene: Scene;
  diagnostics: Diagnostic[];
}

/** A .gltf's JSON (text or parsed) and the files it names (`.bin`, by its URI); data URIs need none. */
export interface GltfJsonInput {
  json: string | object;
  resources?: Record<string, Uint8Array>;
}

/** Writers that put sRGB in glTF's linear colour factors (by `asset.generator`): Onshape's. */
export function srgbFactorsFrom(generator: string | undefined): boolean {
  return /onshape/i.test(generator ?? '');
}

const linearToSrgb = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
const obj = (v: unknown): TreeExtras | undefined => (v && typeof v === 'object' && !Array.isArray(v)
  ? v as TreeExtras : undefined);

let draco: Promise<unknown> | undefined;
let meshopt: Promise<unknown> | undefined;

/**
 * The reader, with the decoders a file needs (imported only then), its messages diagnostics (glTF-Transform's own
 * logger prints them).
 */
async function io(used: readonly string[], diagnostics: Diagnostic[], opts: GltfImportOptions): Promise<WebIO> {
  const say = (severity: Diagnostic['severity']) => (message: string) => diagnostics.push({ severity,
    message: `glTF reader: ${message}` });
  const io = new WebIO().setLogger({ debug: () => {}, info: () => {}, warn: say('info'), error: say('warning') })
    .registerExtensions(ALL_EXTENSIONS);
  const deps: Record<string, unknown> = {};
  if (used.includes('KHR_draco_mesh_compression')) {
    draco ??= import('draco3dgltf').then((m) => m.default.createDecoderModule(opts.draco ?? {}));
    deps['draco3d.decoder'] = await draco;
  }
  if (used.includes('EXT_meshopt_compression')) {
    meshopt ??= import('meshoptimizer').then(async (m) => { await m.MeshoptDecoder.ready; return m.MeshoptDecoder; });
    deps['meshopt.decoder'] = await meshopt;
  }
  return io.registerDependencies(deps);
}

/** An accessor's elements as floats (normalized integers read as glTF says: KHR_mesh_quantization's included). */
function floats(a: Accessor): Float32Array {
  const n = a.getCount(), size = a.getElementSize();
  const out = new Float32Array(n * size);
  const el: number[] = [];
  for (let i = 0; i < n; i++) {
    a.getElement(i, el);
    for (let k = 0; k < size; k++) out[i * size + k] = el[k]!;
  }
  return out;
}

const MODES: Record<number, TreeMesh['mode']> = { 0: 'points', 1: 'lines', 2: 'lines', 3: 'lines', 4: 'triangles',
  5: 'triangles', 6: 'triangles' };

/** A primitive's indices as triangles or segment pairs (strips, fans and loops unrolled). */
function indicesOf(p: Primitive, vertices: number): Uint32Array {
  const ix = p.getIndices();
  const raw = ix ? Uint32Array.from(ix.getArray() as ArrayLike<number>) : Uint32Array.from({ length: vertices },
    (_, i) => i);
  const mode = p.getMode();
  if (mode === 5) return Uint32Array.from({ length: 3 * Math.max(0, raw.length - 2) }, (_, k) => {
    const t = Math.floor(k / 3), c = k % 3;
    // (Every other triangle turned, so all wind alike.)
    return raw[t + (t % 2 === 1 && c > 0 ? 3 - c : c)]!;
  });
  if (mode === 6) return Uint32Array.from({ length: 3 * Math.max(0, raw.length - 2) }, (_, k) => {
    const t = Math.floor(k / 3), c = k % 3;
    return raw[c === 0 ? 0 : t + c]!;
  });
  if (mode === 2 || mode === 3) {
    const n = raw.length + (mode === 2 ? 1 : 0);
    return Uint32Array.from({ length: 2 * Math.max(0, n - 1) }, (_, k) => raw[((k >> 1) + (k & 1)) % raw.length]!);
  }
  return raw;
}

/** A matrix's inverse (affine). */
function invert(m: Mat4): Mat4 {
  const [a, b, c, d, e, f, g, h, i] = [m[0]!, m[1]!, m[2]!, m[4]!, m[5]!, m[6]!, m[8]!, m[9]!, m[10]!];
  const det = a * (e * i - f * h) - d * (b * i - c * h) + g * (b * f - c * e);
  const r = [(e * i - f * h) / det, (c * h - b * i) / det, (b * f - c * e) / det,
    (f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det,
    (d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det];
  const t = [m[12]!, m[13]!, m[14]!];
  const out = identity();
  for (let col = 0; col < 3; col++) for (let row = 0; row < 3; row++) out[4 * col + row] = r[3 * col + row]!;
  for (let row = 0; row < 3; row++) {
    out[12 + row] = -(out[row]! * t[0]! + out[4 + row]! * t[1]! + out[8 + row]! * t[2]!);
  }
  return out;
}

/** A TRS's matrix, column-major. */
function trs(t: ArrayLike<number>, r: ArrayLike<number>, s: ArrayLike<number>): Mat4 {
  const [x, y, z, w] = [r[0]!, r[1]!, r[2]!, r[3]!];
  const m = Float64Array.of(
    (1 - 2 * (y * y + z * z)) * s[0]!, 2 * (x * y + z * w) * s[0]!, 2 * (x * z - y * w) * s[0]!, 0,
    2 * (x * y - z * w) * s[1]!, (1 - 2 * (x * x + z * z)) * s[1]!, 2 * (y * z + x * w) * s[1]!, 0,
    2 * (x * z + y * w) * s[2]!, 2 * (y * z - x * w) * s[2]!, (1 - 2 * (x * x + y * y)) * s[2]!, 0,
    t[0]!, t[1]!, t[2]!, 1);
  return m;
}

/** A GPU-instanced node's instance transforms (EXT_mesh_gpu_instancing: each attribute optional). */
function instancesOf(gi: { getAttribute(s: string): Accessor | null }): Mat4[] {
  const [t, r, s] = ['TRANSLATION', 'ROTATION', 'SCALE'].map((a) => gi.getAttribute(a));
  const n = Math.max(t?.getCount() ?? 0, r?.getCount() ?? 0, s?.getCount() ?? 0);
  return Array.from({ length: n }, (_, k) => trs(t ? t.getElement(k, []) : [0, 0, 0], r ? r.getElement(k, [])
    : [0, 0, 0, 1], s ? s.getElement(k, []) : [1, 1, 1]));
}

export interface GltfImportOptions {
  /**
   * Settings for Draco's decoder module (draco3dgltf's Emscripten module), as a bundled page needs: `wasmBinary`, the
   * bytes of `draco_decoder_gltf.wasm`, or a `locateFile` finding it. The first decoding call's are kept.
   */
  draco?: Record<string, unknown>;
  /**
   * Drop triangles with two corners at one position from the file's meshes (cad-scene's dropSourceDegenerate), with
   * an info diagnostic per part. Default true; false keeps every triangle the file gives.
   */
  dropDegenerate?: boolean;
}

/** Reads a GLB (bytes), or a .gltf's JSON with its resources. Problems in the file are diagnostics. */
export async function importGltf(input: Uint8Array | GltfJsonInput, opts: GltfImportOptions = {}):
  Promise<GltfImport> {
  const diagnostics: Diagnostic[] = [];
  const warn = (message: string) => diagnostics.push({ severity: 'warning', message });
  // (Said in the scene too, as the scene's diagnostics are what readers keep.)
  const empty = () => {
    const { scene } = sceneFromTree({ name: '', matrix: identity(), visible: true, meshes: [], children: [] });
    scene.diagnostics.push(...diagnostics);
    return { scene, diagnostics: scene.diagnostics };
  };
  let doc: Document;
  // (The writer, from the file's own JSON: glTF-Transform's reader names itself the generator. Its asset, as written,
  // the file's metadata.)
  let generator: string | undefined;
  let asset: unknown;
  let nodes: unknown;
  try {
    if (input instanceof Uint8Array) {
      // (The JSON chunk's extensionsUsed, for the decoders to load.)
      const json = input.length > 20 ? new TextDecoder().decode(input.subarray(20, 20 +
        new DataView(input.buffer, input.byteOffset).getUint32(12, true))) : '{}';
      const head = JSON.parse(json) as { extensionsUsed?: string[]; asset?: { generator?: string } };
      generator = head.asset?.generator;
      asset = head.asset;
      nodes = (head as { nodes?: unknown }).nodes;
      doc = await (await io(head.extensionsUsed ?? [], diagnostics, opts)).readBinary(input);
    } else {
      const json = (typeof input.json === 'string' ? JSON.parse(input.json) : input.json) as
        { extensionsUsed?: string[]; buffers?: { uri?: string }[]; asset?: { generator?: string } };
      generator = json.asset?.generator;
      asset = json.asset;
      nodes = (json as { nodes?: unknown }).nodes;
      // Data URIs as resources (the reader takes files only).
      const resources = { ...input.resources };
      for (const b of json.buffers ?? []) {
        if (b.uri?.startsWith('data:') && !resources[b.uri]) {
          const base64 = b.uri.slice(b.uri.indexOf(',') + 1);
          resources[b.uri] = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        }
      }
      // (glTF-Transform reads a buffer it isn't given as empty, saying nothing.)
      const missing = (json.buffers ?? []).flatMap((b) => (b.uri && !resources[b.uri] ? [b.uri] : []));
      if (missing.length) {
        diagnostics.push({ severity: 'error', message: `files not given: ${missing.join(', ')}` });
        return empty();
      }
      doc = await (await io(json.extensionsUsed ?? [], diagnostics, opts)).readJSON({ json: json as never,
        resources: resources as never });
    }
  } catch (e) {
    diagnostics.push({ severity: 'error', message: `not glTF, or not readable: ${(e as Error).message}` });
    return empty();
  }
  // A node's matrix must be a translation, rotation and scale; the reader decomposes it into them, so a shear is lost.
  if (Array.isArray(nodes)) {
    nodes.forEach((n: { matrix?: unknown; name?: unknown }, i) => {
      const m = n?.matrix;
      if (!Array.isArray(m) || m.length !== 16 || !m.every((x) => typeof x === 'number')) return;
      if (transformKinds(Float64Array.from(m as number[])).includes('shear')) warn(`node ${typeof n.name ===
        'string' && n.name ? `'${n.name}'` : i}: its matrix has a shear, which glTF doesn't allow (a node's matrix `
        + 'must be a translation, rotation and scale): read without it');
    });
  }
  const root = doc.getRoot();
  if (root.listTextures().length) warn('textures are not supported: ignored');
  const srgb = srgbFactorsFrom(generator);
  if (srgb) diagnostics.push({ severity: 'info', message:
    `colours read as sRGB: ${generator} writes them so (glTF's are linear)` });

  const ids = new Map<object, number>();
  const id = (o: object) => { let i = ids.get(o); if (i === undefined) ids.set(o, (i = ids.size)); return i; };
  const materials = new Map<GltfMaterial, TreeMaterial>();
  const material = (m: GltfMaterial | null): TreeMaterial | undefined => {
    if (!m) return undefined;
    let t = materials.get(m);
    if (!t) {
      const [r, g, b, a] = m.getBaseColorFactor();
      const index = obj(m.getExtras())?.material;
      t = { key: `m${id(m)}`, ...(m.getName() ? { name: m.getName() } : {}),
        color: (srgb ? [r, g, b] : [r, g, b].map(linearToSrgb)) as Vec3,
        opacity: m.getAlphaMode() === 'BLEND' ? a : 1, ...(typeof index === 'number' ? { index } : {}) };
      materials.set(m, t);
    }
    return t;
  };
  const meshesOf = (n: Node): TreeMesh[] => {
    const mesh = n.getMesh();
    if (!mesh) return [];
    return mesh.listPrimitives().flatMap((p, k) => {
      const pos = p.getAttribute('POSITION');
      const mode = MODES[p.getMode()];
      if (!pos || !mode) return [];
      const positions = floats(pos);
      const normal = p.getAttribute('NORMAL');
      const face = p.getAttribute('_FACE');
      const indices = indicesOf(p, pos.getCount());
      const extras = obj(p.getExtras());
      const m = material(p.getMaterial());
      return [{ key: `${id(mesh)}:${k}`, mode, positions, ...(normal && mode === 'triangles'
        ? { normals: floats(normal) } : {}), indices, groups: [{ start: 0, count: indices.length,
        ...(m ? { material: m } : {}) }], ...(extras && Object.keys(extras).length ? { extras } : {}),
      ...(face ? { vertexFaces: face.getArray() as ArrayLike<number> } : {}) }];
    });
  };
  // (In other files, a mesh's triangle primitives one tree mesh, a group each: one part, its primitives its faces,
  // as Onshape writes a primitive per face.)
  const merged = (list: TreeMesh[]): TreeMesh[] => {
    const tris = list.filter((m) => m.mode === 'triangles');
    if (tris.length < 2) return list;
    const vertices = tris.reduce((n, m) => n + m.positions.length / 3, 0);
    const positions = new Float32Array(3 * vertices);
    const normals = tris.every((m) => m.normals) ? new Float32Array(3 * vertices) : undefined;
    const indices = new Uint32Array(tris.reduce((n, m) => n + m.indices!.length, 0));
    const groups: TreeMesh['groups'] = [];
    let v = 0, i = 0;
    for (const m of tris) {
      positions.set(m.positions, 3 * v);
      normals?.set(m.normals!, 3 * v);
      for (let k = 0; k < m.indices!.length; k++) indices[i + k] = m.indices![k]! + v;
      groups.push({ ...m.groups[0]!, start: i, count: m.indices!.length });
      v += m.positions.length / 3;
      i += m.indices!.length;
    }
    const key = tris.map((m) => m.key).join(',');
    return [{ key, mode: 'triangles', positions, ...(normals ? { normals } : {}), indices, groups },
      ...list.filter((m) => m.mode !== 'triangles')];
  };
  const visible = (n: Node) => (n.getExtension('KHR_node_visibility') as { getVisible(): boolean } | null)
    ?.getVisible() !== false;
  const instanced = (n: Node) => n.getExtension('EXT_mesh_gpu_instancing') as {
    getAttribute(s: string): Accessor | null } | null;
  const scene = root.getDefaultScene() ?? root.listScenes()[0];
  const tops = scene?.listChildren() ?? [];
  // Ours: the scene's extras ours (each top node turned to metres and Y up itself), or before, one root node with our
  // extras; else a root of the scene's nodes.
  const sceneExtras = obj(scene?.getExtras());
  const oursOld = tops.length === 1 && obj(tops[0]!.getExtras())?.unit === 'millimetre';
  const ours = oursOld || (sceneExtras?.unit === 'millimetre' && sceneExtras.up === 'z');
  // (In other files, a GPU-instanced node's meshes a child node per instance, at the instance's transform: it comes
  // before the node's own, NodeWorld x Instance x vertex. Ours are put back by restoreInstances, below.)
  const tree = (n: Node): TreeNode => {
    const gi = ours ? null : instanced(n);
    const meshes = ours ? meshesOf(n) : merged(meshesOf(n));
    const each = gi && meshes.length ? instancesOf(gi).map((m, k) => ({ name: `${n.getName() || 'instance'} ` +
      `${k + 1}`, matrix: m, visible: true, meshes, children: [] })) : [];
    return { name: n.getName(), matrix: Float64Array.from(n.getMatrix()), visible: visible(n),
      ...(Object.keys(n.getExtras()).length ? { extras: n.getExtras() as TreeExtras } : {}),
      meshes: each.length ? [] : meshes, children: [...each, ...n.listChildren().map(tree)] };
  };
  const top: TreeNode = oursOld ? tree(tops[0]!) : { name: scene?.getName() ?? '', matrix: identity(), visible: true,
    ...(ours ? { extras: sceneExtras } : {}), meshes: [], children: tops.map(tree) };
  if (ours) restoreInstances(oursOld ? tops[0]!.listChildren() : tops, top, instanced, warn,
    oursOld ? identity() : Y_UP_METRES);
  // (The glTF scene holds the roots, not an assembly of its own; our old files' root node is ours.)
  const own = { format: input instanceof Uint8Array ? 'glb' : 'gltf',
    ...(asset && typeof asset === 'object' && !Array.isArray(asset) ? { asset: asset as Properties } : {}) };
  const built = sceneFromTree(top, { container: !oursOld, properties: own });
  built.scene.diagnostics.unshift(...diagnostics);
  // Placements a rotation and a translation, their stretches baked into copies (cad-scene's rigid.ts).
  rigidPlacements(built.scene, { keepMeasures: true });
  dropEmptyAssemblies(built.scene);
  if (opts.dropDegenerate ?? true) dropSourceDegenerate(built.scene);
  boundScene(built.scene);
  return { scene: built.scene, diagnostics: built.scene.diagnostics };
}

/**
 * Our instanced placements back in the tree: each instance of an instanced node (its extras' `instances`: the
 * placement's tree path and the names along it) a part node at its world transform, in the node its path names
 * (made again, empty, where the export left it out), with the edges, curves and points of the placement's own node
 * under the root (its extras' `instance`).
 */
function restoreInstances(nodes: Node[], root: TreeNode, instanced: (n: Node) => { getAttribute(s: string):
  Accessor | null } | null, warn: (m: string) => void, frame: Mat4): void {
  const isLines = (n: TreeNode) => obj(n.extras?.instance) !== undefined;
  const pathKey = (p: unknown) => (Array.isArray(p) ? p.join('/') : '');
  // The tree nodes by path, and their world transforms below the root.
  const byPath = new Map<string, { node: TreeNode; world: Mat4 }>();
  const index = (n: TreeNode, world: Mat4) => {
    const w = multiply(world, n.matrix);
    if (Array.isArray(n.extras?.path)) byPath.set(pathKey(n.extras.path), { node: n, world: w });
    n.children.forEach((c) => index(c, w));
  };
  root.children.forEach((c) => index(c, identity()));
  // The lines of instanced placements, found by path and world transform (to 1e-5 of its largest entry: the
  // instances' float32 translation, rotation and scale against the lines' node's matrix).
  const lines = root.children.filter(isLines);
  const close = closeTransforms;
  // (Each taken once, the nearest: two placements alike in path and place take one each.)
  const taken = new Set<TreeNode>();
  const own = (part: unknown, path: unknown, m: Mat4) => {
    const fits = lines.filter((n) => !taken.has(n) && n.extras!.part === part &&
      pathKey(obj(n.extras!.instance)!.path) === pathKey(path) && close(n.matrix, m));
    const best = fits.sort((a, b) => far(a.matrix, m) - far(b.matrix, m))[0];
    if (best) taken.add(best);
    return best;
  };
  const far = (a: Mat4, b: Mat4) => a.reduce((s, x, i) => Math.max(s, Math.abs(x - b[i]!)), 0);
  const kept: TreeNode[] = [];
  nodes.forEach((gn, i) => {
    const tn = root.children[i]!;
    const gi = instanced(gn);
    const items = Array.isArray(tn.extras?.instances) ? tn.extras.instances as unknown[] : undefined;
    if (isLines(tn)) return;
    if (!gi || !items) { kept.push(tn); return; }
    const each = instancesOf(gi);
    const { instances: _, ...partExtras } = tn.extras!;
    items.forEach((item, k) => {
      const o = obj(item);
      const world = multiply(tn.matrix, each[k] ?? identity());
      const path = Array.isArray(o?.path) ? o.path as number[] : [];
      const names = Array.isArray(o?.names) ? o.names as string[] : [];
      // The node at the path, or made again from the nearest one above, with the names along the path.
      let at = byPath.get(pathKey(path));
      if (!at) {
        let d = path.length - 1;
        while (d > 0 && !byPath.has(pathKey(path.slice(0, d)))) d--;
        let parent = byPath.get(pathKey(path.slice(0, d)));
        if (!parent) {
          // (The root of the path: a node of the root's.)
          // (At the top, turned as the file's top nodes are: `frame`.)
          const made: TreeNode = { name: names[0] ?? '', matrix: frame, visible: true,
            extras: { path: path.slice(0, 1) }, meshes: [], children: [] };
          kept.push(made);
          parent = { node: made, world: frame };
          byPath.set(pathKey(path.slice(0, 1)), parent);
          d = 1;
        }
        for (; d < path.length; d++) {
          const made: TreeNode = { name: names[d] ?? '', matrix: identity(), visible: true,
            extras: { path: path.slice(0, d + 1) }, meshes: [], children: [] };
          parent.node.children.push(made);
          parent = { node: made, world: parent.world };
          byPath.set(pathKey(path.slice(0, d + 1)), parent);
        }
        at = parent;
      }
      // (Its placement's own data, its name among it, in the instance's extras.)
      const placement = obj(o?.placement);
      at.node.children.push({ name: tn.name, matrix: multiply(invert(at.world), world), visible: tn.visible,
        extras: { ...partExtras, ...(placement ? { placement } : {}) }, meshes: tn.meshes,
        children: own(tn.extras!.part, path, world)?.children ?? [] });
    });
  });
  if (nodes.length !== root.children.length) warn('the root\'s nodes and the tree disagree: instances not restored');
  root.children = kept;
  // Each node's placed parts in their placements' order (the restored ones were added last), before its children.
  const placementIndex = (n: TreeNode) => {
    const i = obj(n.extras?.placement)?.index;
    return typeof i === 'number' ? i : undefined;
  };
  const order = (n: TreeNode) => {
    const parts = n.children.filter((c) => c.extras?.part !== undefined);
    if (parts.some((c) => placementIndex(c) !== undefined)) {
      const sorted = parts.map((c, k) => ({ c, k })).sort((x, y) => (placementIndex(x.c) ?? x.k) -
        (placementIndex(y.c) ?? y.k) ||
        x.k - y.k).map((x) => x.c);
      n.children = [...sorted, ...n.children.filter((c) => c.extras?.part === undefined)];
    }
    n.children.forEach(order);
  };
  root.children.forEach(order);
}
