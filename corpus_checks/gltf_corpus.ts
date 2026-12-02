// Phase 4 step 4: GLB for every corpus file, checked with the Khronos glTF-Validator, read back with glTF-Transform
// and compared with the export view it was written from. Each file is imported, tessellated with our OCCT backend
// (a tess-workers pool, the coarse profile, edges), and exported with edges, curves and hidden instances
// (KHR_node_visibility); then:
//   - the validator's errors are problems; its warnings, infos and hints are tallied by code;
//   - one node per placed part (extras.part), in tree order, hidden ones with KHR_node_visibility;
//   - each one's world matrix (composed from the nodes' local matrices) equals the root transform times the view's
//     (glTF-Transform keeps TRS, so this checks the decomposition too);
//   - its triangles and, per triangle, its material's base colour (linear) and alpha equal the look's groups';
//   - one faces' mesh per look; edges, curves and points in child nodes (identity transforms) with meshes of their
//     own, segment and point counts.
// That GLB is uncompressed, with extras. The same view is also written with Draco and with meshopt (both with extras),
// read back with their decoders, and compared with the view in world coordinates:
//   - per placed part, its triangle primitives' count and per primitive its triangles;
//   - per face (Draco: by its _FACE vertex attribute, all three corners agreeing; meshopt: by its index range), its
//     triangles, their total area and the mean of their centroids, within what quantization allows (Draco: 14 bits
//     over the extent of the part mesh's vertex array, which glTF-Transform hands Draco whole for each primitive;
//     meshopt: 16 bits over the part mesh's extent, every position, the edges' too);
//   - edges, curves and points: each vertex in place (meshopt, within its 16 bits; Draco leaves them exact).
// And with instancing (uncompressed, extras): the looks placed two or more times (by visibility, with faces,
// TRS-decomposable: grouped here, not by the exporter's code) are instanced nodes, every other placement a tree node;
// each instance (found by its extras.instances path) at its world matrix within float32 rounding, each instanced look's
// edges and curves a node per placement at its world matrix; no node but the root with nothing to draw beneath it.
// Several files at once (runner.ts: CHILDREN, MESH_WORKERS).
// Prints the GLB sizes and export and validation times. Usage:
//   node corpus_checks/gltf_corpus.ts [file-list.txt] [max MB, default 2]  (progress on standard error)
import fs from 'node:fs';
import os from 'node:os';
import { WebIO, type Node } from '@gltf-transform/core';
import { EXTMeshGPUInstancing, EXTMeshoptCompression, KHRDracoMeshCompression, KHRMaterialsUnlit,
  KHRMeshQuantization, KHRNodeVisibility, type InstancedMesh } from '@gltf-transform/extensions';
import draco3d from 'draco3dgltf';
import validator from 'gltf-validator';
import { MeshoptDecoder } from 'meshoptimizer';
import { meshDeflections, exportView, identity, multiply, tessellateScene, type ExportNode, type Look,
  type Mat4 } from '../packages/cad-scene/src/index.ts';
import { glb } from '../packages/gltf-export/src/index.ts';
import { importStep } from '../packages/step-import/src/index.ts';
import { WorkerTessellator } from '../packages/tess-workers/src/node.ts';
import { cachedMesher, reportMeshCache } from './mesh-cache.ts';
import { corpusFiles, shortName } from './corpus.ts';
import { addInto, runFiles, type FileCheck } from './runner.ts';
import { hostLine } from '../scripts/host.ts';

// Coarse: these checks only consume meshes, which need not be fine to check what's done with them.
const MESHING = meshDeflections({ profile: 'coarse' });
// The process's own: the size limit (from its command line), its meshing pool and workers.
let maxBytes = 2e6, tess: WorkerTessellator, workers = 1;
const io = new WebIO().registerExtensions([KHRMaterialsUnlit, KHRNodeVisibility, EXTMeshGPUInstancing]);
await MeshoptDecoder.ready;
const decoding = new WebIO().registerExtensions([KHRMaterialsUnlit, KHRNodeVisibility, KHRDracoMeshCompression,
  EXTMeshoptCompression, KHRMeshQuantization]).registerDependencies({
  'draco3d.decoder': await draco3d.createDecoderModule(), 'meshopt.decoder': MeshoptDecoder });
type V3 = [number, number, number];
const apply = (m: ArrayLike<number>, p: ArrayLike<number>): V3 => [0, 1, 2].map(
  (r) => m[r]! * p[0]! + m[4 + r]! * p[1]! + m[8 + r]! * p[2]! + m[12 + r]!) as V3;
/** The largest factor by which a matrix stretches a length. */
const stretch = (m: ArrayLike<number>) => Math.max(...[0, 4, 8].map((c) => Math.hypot(m[c]!, m[c + 1]!, m[c + 2]!)));
/** A face's triangles, as world corners: their count, total area, perimeter and the mean of their centroids. */
interface FaceStat { n: number; area: number; perimeter: number; centroid: V3 }
function faceStat(tris: V3[][]): FaceStat {
  let area = 0, perimeter = 0;
  const c: V3 = [0, 0, 0];
  for (const [a, b, d] of tris) {
    const u = [b![0] - a![0], b![1] - a![1], b![2] - a![2]], v = [d![0] - a![0], d![1] - a![1], d![2] - a![2]];
    area += Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!) / 2;
    perimeter += Math.hypot(...u) + Math.hypot(...v) + Math.hypot(d![0] - b![0], d![1] - b![1], d![2] - b![2]);
    for (let k = 0 as 0 | 1 | 2; k < 3; k++) c[k] += (a![k]! + b![k]! + d![k]!) / 3 / tris.length;
  }
  return { n: tris.length, area, perimeter, centroid: c };
}
/**
 * Whether two faces' statistics agree when every corner may have moved by up to `delta` (world units): moving one
 * corner by delta changes a triangle's area by at most delta times the opposite edge's length over 2, so a face's
 * by at most delta times its perimeter (and a little second order), and the centroids' mean by at most delta.
 */
function sameFace(got: FaceStat, want: FaceStat, delta: number): string | undefined {
  if (got.n !== want.n) return `${got.n} triangles, expected ${want.n}`;
  const eps = 1e-12 * Math.max(1, ...want.centroid.map(Math.abs));
  if (Math.abs(got.area - want.area) > delta * want.perimeter + 3 * want.n * delta * delta + eps * want.perimeter) {
    return `area ${got.area}, expected ${want.area}`;
  }
  const d = Math.hypot(...got.centroid.map((x, k) => x - want.centroid[k]!));
  if (d > delta + eps) return `centroid off by ${d.toPrecision(3)} (allowed ${delta.toPrecision(3)})`;
  return undefined;
}
/** The view's faces of a group as world triangles (with `world` the placed part's world matrix). */
function expectedFaces(look: Look, g: Look['groups'][number], world: Mat4): FaceStat[] {
  const pos = look.mesh.positions;
  const corner = (v: number) => apply(world, pos.subarray(3 * v, 3 * v + 3));
  return look.faces.filter((f) => f.start >= g.start && f.start < g.start + g.count).map((f) => {
    const tris: V3[][] = [];
    for (let i = f.start; i < f.start + f.count; i += 3) tris.push(
      [corner(look.indices[i]!), corner(look.indices[i + 1]!), corner(look.indices[i + 2]!)]);
    return faceStat(tris);
  });
}
/** A part mesh's faces' extent in its units (the largest of its vertices' ranges along an axis). */
function faceExtent(look: Look): number {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  const a = look.mesh.positions;
  for (let i = 0; i < a.length; i++) {
    lo[i % 3] = Math.min(lo[i % 3]!, a[i]!);
    hi[i % 3] = Math.max(hi[i % 3]!, a[i]!);
  }
  return Math.max(...[0, 1, 2].map((k) => hi[k]! - lo[k]!));
}
/** A part mesh's extent over every position it has, faces, edges, curves and points (meshopt's volume). */
function meshExtent(look: Look): number {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  const m = look.mesh;
  for (const a of [m.positions, m.edgePositions, m.curvePositions, m.points]) {
    if (a) for (let i = 0; i < a.length; i++) { lo[i % 3] = Math.min(lo[i % 3]!, a[i]!);
      hi[i % 3] = Math.max(hi[i % 3]!, a[i]!); }
  }
  return Math.max(...[0, 1, 2].map((k) => hi[k]! - lo[k]!));
}

// The expectations, written out here rather than taken from the exporter: millimetres to metres and Z up to Y up
// ((x, y, z) -> (x, z, -y)), and the sRGB transfer function.
const ROOT: Mat4 = Float64Array.of(0.001, 0, 0, 0, 0, 0, -0.001, 0, 0, 0.001, 0, 0, 0, 0, 0, 1);
const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/** A validator issue's tally: its count, the files it's in, an example from each file (the first is shown). */
type Issue = { n: number, files: number, examples: string[] };
/** The tallies, empty: a file's, added up into the run's (addInto). Problems uncapped per file. */
const fresh = () => ({
  totals: { files: 0, skipped: 0, nodes: 0, hidden: 0, instancedPlacements: 0, instancedNodes: 0,
    nodesInstancing: 0, notTrs: 0, meshes: 0, primitives: 0, triangles: 0, segments: 0,
    points: 0, bytes: 0, exportMs: 0, validateMs: 0, problems: 0, lineVertices: 0 },
  problems: [] as string[],
  issues: new Map<string, Issue>(),
  biggest: [] as [number, string, number][],
  compressedTotals: { draco: { bytes: 0, ms: 0, faces: 0 }, meshopt: { bytes: 0, ms: 0, faces: 0 } },
});
type Tallies = ReturnType<typeof fresh>;

export const check: FileCheck<undefined, Tallies> = {
  async setup({ meshWorkers, args }) {
    maxBytes = Number(args[1] ?? 2) * 1e6;
    workers = meshWorkers;
    tess = new WorkerTessellator({ backend: { module: import.meta.resolve('../packages/kerne-occt/src/index.ts'),
      export: 'OcctTessellator' }, workers });
    await tess.init();
  },
  async file(f) {
    const A = fresh(), { totals, problems, issues, biggest, compressedTotals } = A;
    const bytes = fs.readFileSync(f);
    if (bytes.length > maxBytes) { totals.skipped++; return A; }
    const name = shortName(f);
    totals.files++;
    const problem = (msg: string) => { totals.problems++; problems.push(`${name}: ${msg}`); };
    const { scene } = await importStep(bytes);
    const { meshes } = await tessellateScene(scene, cachedMesher(tess),
      { ...MESHING, edges: true, concurrency: workers });
    const view = exportView(scene, { ...MESHING, edges: true, curves: true });

    const te = performance.now();
    const out = await glb(scene, view, { hidden: 'extension', compression: 'none', extras: true });
    const ms = performance.now() - te;
    totals.exportMs += ms;
    totals.bytes += out.bytes.length;
    biggest.push([out.bytes.length, name, ms]);
    if (out.diagnostics.length) problem(`diagnostics: ${out.diagnostics.map((d) => d.message).join('; ')}`);

    const tv = performance.now();
    const report = await validator.validateBytes(out.bytes, { maxIssues: 0, ignoredIssues: [] });
    totals.validateMs += performance.now() - tv;
    for (const m of report.issues.messages) {
      const sev = ['error', 'warning', 'info', 'hint'][m.severity]!;
      if (m.severity === 0) problem(`validator: ${m.code} ${m.message} at ${m.pointer}`);
      const key = `${sev} ${m.code}`;
      const e = issues.get(key) ?? { n: 0, files: 1, examples: [`${name} ${m.pointer ?? ''}: ${m.message}`] };
      e.n++;
      issues.set(key, e);
    }

    const doc = await io.readBinary(out.bytes);
    // Expected, in tree order: each placed part's world matrix and look.
    const expected: { world: Mat4; local: Mat4; look: number; visible: boolean; path: string; names: string[] }[] = [];
    const walk = (n: ExportNode, parent: Mat4, local: Mat4, above: string[]) => {
      const t = multiply(parent, n.transform), l = multiply(local, n.transform);
      const names = [...above, n.name];
      for (const p of n.parts) expected.push({ world: multiply(t, p.transform), local: multiply(l, p.transform),
        look: p.look, visible: p.visible, path: n.path.join('/'), names });
      for (const c of n.children) walk(c, t, l, names);
    };
    // (The scene's root parts first, as the exporter writes them.)
    for (const p of view.parts) expected.push({ world: multiply(ROOT, p.transform), local: p.transform, look: p.look,
      visible: p.visible, path: '', names: [] });
    for (const r of view.roots) walk(r, ROOT, identity(), []);
    // World matrices: each node's local matrix (from the TRS written) down the tree.
    const found: { node: Node; world: Mat4 }[] = [];
    const visit = (n: Node, parent: Mat4) => {
      const world = multiply(parent, Float64Array.from(n.getMatrix()));
      if ((n.getExtras() as { part?: number }).part !== undefined) found.push({ node: n, world });
      for (const c of n.listChildren()) visit(c, world);
    };
    for (const s of doc.getRoot().listScenes()) for (const n of s.listChildren()) visit(n, identity());
    if (found.length !== expected.length) {
      problem(`${found.length} part nodes, expected ${expected.length}`); return A; }
    const meshesSeen = new Set<unknown>();
    found.forEach(({ node, world }, k) => {
      const e = expected[k]!;
      const look = view.looks[e.look]!;
      totals.nodes++;
      const part = (node.getExtras() as { part: number }).part;
      if (part !== look.part) problem(`node ${k}: part ${part}, expected ${look.part}`);
      const visibility = node.getExtension('KHR_node_visibility') as { getVisible(): boolean } | null;
      const hidden = visibility?.getVisible() === false;
      if (hidden) totals.hidden++;
      if (hidden === e.visible) problem(`node ${k} (part ${look.part}): visibility differs`);
      const scale = Math.max(1, ...Array.from(e.world, Math.abs));
      const err = Math.max(...Array.from(world, (x, i) => Math.abs(x - e.world[i]!)));
      if (err > 1e-9 * scale) problem(
        `node ${k} (part ${look.part}): world matrix differs by ${err.toPrecision(3)} (largest entry `
        + `${scale.toPrecision(3)})`);
      const mesh = node.getMesh();
      const prims = mesh?.listPrimitives() ?? [];
      if (mesh) meshesSeen.add(mesh);
      const tris = prims.filter((p) => p.getMode() === 4);
      if (tris.length !== look.groups.length) {
        problem(`node ${k} (part ${look.part}): ${tris.length} triangle primitives, expected `
        + `${look.groups.length}`); return; }
      tris.forEach((p, g) => {
        const group = look.groups[g]!;
        const ix = p.getIndices()!.getArray()!;
        if (ix.length !== group.count || !ix.every((v, i) => v === look.indices[group.start + i])) problem(
          `node ${k} (part ${look.part}) group ${g}: indices differ`);
        if (p.getAttribute('POSITION')!.getArray() !== null && p.getAttribute(
          'POSITION')!.getCount() !== look.mesh.positions.length / 3) problem(
          `node ${k} group ${g}: vertex count differs`);
        const m = group.material === undefined ? undefined : scene.materials[group.material];
        const want = m ? [...m.color.map(linear), m.opacity] : [linear(0.8), linear(0.8), linear(0.8), 1];
        const got = p.getMaterial()!.getBaseColorFactor();
        if (!got.every((x, i) => Math.abs(x - want[i]!) < 1e-6)) problem(
          `node ${k} (part ${look.part}) group ${g}: colour ${got}, expected ${want}`);
        if ((m !== undefined && m.opacity < 1) !== (p.getMaterial()!.getAlphaMode() === 'BLEND')) problem(
          `node ${k} group ${g}: alpha mode`);
        totals.triangles += ix.length / 3;
        totals.primitives++;
      });
      if (prims.some((p) => p.getMode() !== 4)) problem(
        `node ${k} (part ${look.part}): lines or points in the faces' mesh`);
      for (const c of node.listChildren()) {
        const what = c.getName();
        if (!['edges', 'curves', 'points'].includes(what)) problem(`node ${k} (part ${look.part}): child ${what}`);
        if (!c.getMatrix().every((x, i) => x === (i % 5 === 0 ? 1 : 0))) problem(
          `node ${k} (part ${look.part}): ${what} not at the part's place`);
        for (const p of c.getMesh()?.listPrimitives() ?? []) {
          if (p.getMode() !== (what === 'points' ? 0 : 1)) problem(
            `node ${k} (part ${look.part}): ${what} in mode ${p.getMode()}`);
          if (p.getMode() === 1) totals.segments += p.getIndices()!.getCount() / 2;
          if (p.getMode() === 0) totals.points += p.getIndices()!.getCount();
        }
      }
    });
    totals.meshes += meshesSeen.size;
    const looksUsed = new Set(expected.filter((e) => view.looks[e.look]!.groups.length).map((e) => e.look));
    if (meshesSeen.size > looksUsed.size) problem(`${meshesSeen.size} meshes for ${looksUsed.size} looks`);

    // Compressed, read back with the decoders.
    for (const compression of ['draco', 'meshopt'] as const) {
      const cp = (msg: string) => problem(`${compression}: ${msg}`);
      const tc = performance.now();
      let bytes: Uint8Array;
      try {
        bytes = (await glb(scene, view, { hidden: 'extension', compression, extras: true })).bytes;
      } catch (e) { cp(`export: ${(e as Error).message}`); continue; }
      compressedTotals[compression].ms += performance.now() - tc;
      compressedTotals[compression].bytes += bytes.length;
      const cdoc = await decoding.readBinary(bytes);
      const parts: { node: Node; world: Mat4 }[] = [];
      const walkNodes = (n: Node, parent: Mat4) => {
        const world = multiply(parent, Float64Array.from(n.getMatrix()));
        if ((n.getExtras() as { part?: number }).part !== undefined) parts.push({ node: n, world });
        for (const c of n.listChildren()) walkNodes(c, world);
      };
      for (const sc of cdoc.getRoot().listScenes()) for (const n of sc.listChildren()) walkNodes(n, identity());
      if (parts.length !== expected.length) { cp(`${parts.length} part nodes, expected ${expected.length}`); continue; }
      parts.forEach(({ node, world }, k) => {
        const e = expected[k]!;
        const look = view.looks[e.look]!;
        const where = `node ${k} (part ${look.part})`;
        const tris = (node.getMesh()?.listPrimitives() ?? []).filter((p) => p.getMode() === 4);
        if (tris.length !== look.groups.length) { cp(`${where}: ${tris.length} triangle primitives, expected `
          + `${look.groups.length}`); return; }
        const s = stretch(e.world);
        const volumeStep = meshExtent(look) / 2 / 32767; // meshopt's step in the mesh's units
        tris.forEach((p, g) => {
          const group = look.groups[g]!;
          const want = expectedFaces(look, group, e.world);
          const step = compression === 'draco' ? faceExtent(look) / (2 ** 14 - 1) : volumeStep;
          const delta = (step / 2) * Math.sqrt(3) * s * 1.0001;
          const pos = p.getAttribute('POSITION')!, ix = p.getIndices()!;
          const e3 = [0, 0, 0];
          const corner = (v: number) => apply(world, pos.getElement(v, e3));
          const got: V3[][][] = want.map(() => []);
          if (compression === 'draco') {
            const fa = p.getAttribute('_FACE');
            if (!fa) { cp(`${where} group ${g}: no _FACE`); return; }
            for (let i = 0; i < ix.getCount(); i += 3) {
              const [a, b, c] = [ix.getScalar(i), ix.getScalar(i + 1), ix.getScalar(i + 2)];
              const j = fa.getScalar(a);
              if (fa.getScalar(b) !== j || fa.getScalar(c) !== j) { cp(`${where} group ${g}: a triangle's corners `
                + 'in different faces'); return; }
              if (!(j < want.length)) { cp(`${where} group ${g}: _FACE ${j} of ${want.length} faces`); return; }
              got[j]!.push([corner(a), corner(b), corner(c)]);
            }
          } else {
            const ranges = (p.getExtras() as { faces: { start: number; count: number }[] }).faces;
            if (ranges.length !== want.length) { cp(`${where} group ${g}: ${ranges.length} faces`); return; }
            ranges.forEach((f, j) => {
              for (let i = f.start; i < f.start + f.count; i += 3) got[j]!.push(
                [corner(ix.getScalar(i)), corner(ix.getScalar(i + 1)), corner(ix.getScalar(i + 2))]);
            });
          }
          want.forEach((w, j) => {
            const bad = sameFace(faceStat(got[j]!), w, delta);
            if (bad) cp(`${where} group ${g} face ${j}: ${bad}`);
          });
          compressedTotals[compression].faces += want.length;
        });
        // Lines and points: vertex for vertex.
        for (const c of node.listChildren()) {
          const what = c.getName() as 'edges' | 'curves' | 'points';
          const src = what === 'edges' ? look.mesh.edgePositions : what === 'curves' ? look.mesh.curvePositions
            : look.mesh.points;
          const p = c.getMesh()?.listPrimitives()[0];
          if (!src || !p) { cp(`${where}: ${what} missing`); continue; }
          const cw = multiply(world, Float64Array.from(c.getMatrix()));
          const pos = p.getAttribute('POSITION')!;
          if (pos.getCount() !== src.length / 3) { cp(`${where}: ${what} vertex count`); continue; }
          let big = 1;
          for (const x of src) big = Math.max(big, Math.abs(x));
          // (Rounding in the matrices, a little; a lone point's volume has no extent, so quantization adds nothing.)
          const delta = 1e-12 * s * big + (compression === 'draco' ? 0 : (volumeStep / 2) * Math.sqrt(3) * s * 1.0001);
          const e3 = [0, 0, 0];
          for (let v = 0; v < pos.getCount(); v++) {
            const a = apply(cw, pos.getElement(v, e3)), b = apply(e.world, src.subarray(3 * v, 3 * v + 3));
            const d = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
            if (d > delta) { cp(`${where}: ${what} vertex ${v} off by ${d.toPrecision(3)}`); break; }
          }
          if (compression === 'meshopt') totals.lineVertices += pos.getCount();
        }
      });
    }
    // Instancing.
    {
      const ip = (msg: string) => problem(`instancing: ${msg}`);
      const out = await glb(scene, view, { hidden: 'extension', compression: 'none', extras: true, instancing: true });
      const idoc = await io.readBinary(out.bytes);
      // Expected: which placements are instanced, by look and visibility.
      const trs = (m: Mat4) => {
        const c = [0, 4, 8].map((k) => [m[k]!, m[k + 1]!, m[k + 2]!]);
        const len = c.map((v) => Math.hypot(...v));
        const dot = (i: number, j: number) => c[i]!.reduce((a, x, k) => a + x * c[j]![k]!, 0) / len[i]! / len[j]!;
        const det = c[0]![0]! * (c[1]![1]! * c[2]![2]! - c[2]![1]! * c[1]![2]!)
          - c[1]![0]! * (c[0]![1]! * c[2]![2]! - c[2]![1]! * c[0]![2]!)
          + c[2]![0]! * (c[0]![1]! * c[1]![2]! - c[1]![1]! * c[0]![2]!);
        return len.every((x) => x > 0) && det > 0
          && [dot(0, 1), dot(0, 2), dot(1, 2)].every((x) => Math.abs(x) <= 1e-9);
      };
      const groups = new Map<string, number[]>();
      expected.forEach((e, k) => {
        if (!view.looks[e.look]!.groups.length) return;
        // (Root parts aren't instanced: they have no tree path to be put back at.)
        if (!e.path && !e.names.length) return;
        if (!trs(e.local)) { totals.notTrs++; return; }
        const key = `${e.look}:${e.visible}`;
        (groups.get(key) ?? groups.set(key, []).get(key)!).push(k);
      });
      const instanced = new Set([...groups.values()].filter((g) => g.length > 1).flat());
      totals.instancedPlacements += instanced.size;
      // Found: tree part nodes, instanced nodes, the instanced looks' line nodes.
      const tree: { node: Node; world: Mat4 }[] = [], inst: { node: Node; world: Mat4 }[] = [];
      const lines: { node: Node; world: Mat4 }[] = [];
      const drawn = (n: Node): boolean => !!n.getMesh() || n.listChildren().some(drawn);
      const visit = (n: Node, parent: Mat4, top: boolean) => {
        const world = multiply(parent, Float64Array.from(n.getMatrix()));
        if (!top && !drawn(n)) ip(`node '${n.getName()}' with nothing to draw`);
        const x = n.getExtras() as { part?: number; instance?: unknown };
        if (n.getExtension('EXT_mesh_gpu_instancing')) inst.push({ node: n, world });
        else if (x.instance) lines.push({ node: n, world });
        else if (x.part !== undefined) tree.push({ node: n, world });
        for (const c of n.listChildren()) visit(c, world, false);
      };
      for (const sc of idoc.getRoot().listScenes()) for (const n of sc.listChildren()) visit(n, identity(), true);
      totals.instancedNodes += inst.length;
      totals.nodesInstancing += tree.length + inst.length;
      // Tree nodes: the placements not instanced, in tree order.
      const rest = expected.map((_, k) => k).filter((k) => !instanced.has(k));
      if (tree.length !== rest.length) ip(`${tree.length} tree part nodes, expected ${rest.length}`);
      else tree.forEach(({ node, world }, i) => {
        const e = expected[rest[i]!]!;
        if ((node.getExtras() as { part: number }).part !== view.looks[e.look]!.part) ip(`tree node ${i}: part`);
        const scale = Math.max(1, ...Array.from(e.world, Math.abs));
        if (Math.max(...Array.from(world, (x, j) => Math.abs(x - e.world[j]!))) > 1e-9 * scale) ip(
          `tree node ${i}: world matrix`);
      });
      // Instances: by path and part, in tree order within each.
      const byPath = new Map<string, number[]>();
      for (const k of instanced) {
        const key = `${expected[k]!.path}:${view.looks[expected[k]!.look]!.part}`;
        (byPath.get(key) ?? byPath.set(key, []).get(key)!).push(k);
      }
      const take = (path: number[], part: number) => byPath.get(`${path.join('/')}:${part}`)?.shift();
      const close = (got: Mat4, want: Mat4, eps: number) => {
        const scale = Math.max(1, ...Array.from(want, Math.abs));
        return Math.max(...Array.from(got, (x, j) => Math.abs(x - want[j]!))) <= eps * scale;
      };
      let seen = 0;
      for (const { node, world } of inst) {
        const x = node.getExtras() as { part: number; instances: { path: number[]; names: string[] }[] };
        const ext = node.getExtension<InstancedMesh>('EXT_mesh_gpu_instancing')!;
        const [t, r, sc] = ['TRANSLATION', 'ROTATION', 'SCALE'].map((a) => ext.getAttribute(a)!);
        if (t!.getCount() !== x.instances.length) { ip(`part ${x.part}: instances and extras differ`); continue; }
        let look: number | undefined;
        x.instances.forEach((ins, i) => {
          const k = take(ins.path, x.part);
          if (k === undefined) { ip(`part ${x.part}: instance at ${ins.path} not expected`); return; }
          seen++;
          const e = expected[k]!;
          if (look !== undefined && look !== e.look) ip(`part ${x.part}: looks mixed`);
          look = e.look;
          if (ins.names.join('/') !== e.names.join('/')) ip(`part ${x.part}: names ${ins.names}`);
          if ((node.getExtension('KHR_node_visibility') as { getVisible(): boolean } | null)?.getVisible() === false
            ? e.visible : !e.visible) ip(`part ${x.part}: visibility`);
          const q = r!.getElement(i, [0, 0, 0, 0]), s3 = sc!.getElement(i, [0, 0, 0]), t3 = t!.getElement(i, [0, 0, 0]);
          const [qx, qy, qz, qw] = q as [number, number, number, number];
          const rot = [1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy + qz * qw), 2 * (qx * qz - qy * qw),
            2 * (qx * qy - qz * qw), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz + qx * qw),
            2 * (qx * qz + qy * qw), 2 * (qy * qz - qx * qw), 1 - 2 * (qx * qx + qy * qy)];
          const m = Float64Array.of(...rot.slice(0, 3).map((v) => v * s3[0]!), 0, ...rot.slice(3, 6).map(
            (v) => v * s3[1]!), 0, ...rot.slice(6).map((v) => v * s3[2]!), 0, t3[0]!, t3[1]!, t3[2]!, 1);
          if (!close(multiply(world, m), e.world, 1e-6)) ip(`part ${x.part} instance ${i}: world matrix`);
        });
        // The faces' mesh: the look's groups.
        if (look === undefined) continue;
        const lk = view.looks[look]!;
        const prims = node.getMesh()!.listPrimitives();
        if (prims.length !== lk.groups.length || prims.some((p, g) => {
          const ix = p.getIndices()!.getArray()!;
          return ix.length !== lk.groups[g]!.count || !ix.every((v, j) => v === lk.indices[lk.groups[g]!.start + j]);
        })) ip(`part ${x.part}: primitives differ from the look's`);
        if (node.listChildren().length) ip(`part ${x.part}: instanced node with children`);
      }
      if (seen !== instanced.size) ip(`${seen} instances, expected ${instanced.size}`);
      // Line nodes: one per instanced placement with edges or curves, at its world matrix.
      const linePlaced = [...instanced].filter((k) => {
        const lk = view.looks[expected[k]!.look]!;
        // (Edges written by default: shared and free ones, not seams or degenerate edges.)
        return (lk.edges && !!lk.mesh.edges?.some((e) => e.kind === 'shared' || e.kind === 'free'))
          || (lk.curves && (!!lk.mesh.curves?.length
          || !!lk.mesh.pointSources?.length));
      });
      if (lines.length !== linePlaced.length) ip(`${lines.length} line nodes, expected ${linePlaced.length}`);
      const unmatched = new Set(linePlaced);
      for (const { node, world } of lines) {
        const ins = (node.getExtras() as { part: number; instance: { path: number[] } });
        const k = [...unmatched].find((j) => expected[j]!.path === ins.instance.path.join('/')
          && view.looks[expected[j]!.look]!.part === ins.part && close(world, expected[j]!.world, 1e-9));
        if (k === undefined) {
          ip(`line node of part ${ins.part} at ${ins.instance.path}: no placement there`);
          continue;
        }
        unmatched.delete(k);
        if (node.getMesh()) ip(`line node of part ${ins.part}: has faces`);
      }
    }
    return A;
  },
  teardown() {
    reportMeshCache();
    tess.dispose();
  },
};

if (import.meta.main) {
  console.log(await hostLine());
  const maxMb = Number(process.argv[3] ?? 2);
  const all = fresh(), { totals, issues, biggest, compressedTotals } = all;
  const t0 = Date.now();
  await runFiles(import.meta.url, check, corpusFiles(process.argv[2]).map((f) => ({ path: f, job: undefined })),
    process.argv.slice(2), (f, out) => {
      if ('error' in out) { all.totals.problems++; all.problems.push(`${shortName(f)}: failed: ${out.error}`); }
      else addInto(all, out.result);
    });
  const problems = all.problems.slice(0, 200);
  const mb = (n: number) => (n / 1e6).toFixed(1);
  console.log(`files ${totals.files} (${totals.skipped} over ${maxMb} MB skipped), `
    + `${((Date.now() - t0) / 1000).toFixed(0)} s`);
  console.log(`part nodes ${totals.nodes} (${totals.hidden} hidden), meshes ${totals.meshes}, triangle primitives `
    + `${totals.primitives}, triangles ${totals.triangles}, segments ${totals.segments}, points ${totals.points}`);
  console.log(`GLB ${mb(totals.bytes)} MB; export ${(totals.exportMs / 1000).toFixed(2)} s; validation `
    + `${(totals.validateMs / 1000).toFixed(2)} s`);
  for (const [c, t] of Object.entries(compressedTotals)) console.log(`${c}: ${mb(t.bytes)} MB `
    + `(${(100 * t.bytes / totals.bytes).toFixed(1)}%), export ${(t.ms / 1000).toFixed(2)} s; faces checked ${t.faces}`
    + `${c === 'meshopt' ? `, line and point vertices ${totals.lineVertices}` : ''}`);
  console.log(`instancing: ${totals.instancedPlacements} placements in ${totals.instancedNodes} instanced nodes; `
    + `${totals.nodesInstancing} part nodes against ${totals.nodes}; ${totals.notTrs} placements not TRS`);
  console.log('largest:');
  for (const [n, f, ms] of biggest.sort((a, b) => b[0] - a[0]).slice(0, 5)) console.log(
    `  ${mb(n)} MB, ${(ms / 1000).toFixed(1)} s  ${f}`);
  console.log('validator issues (count, files, code, an example):');
  for (const [k, e] of [...issues].sort((a, b) => b[1].n - a[1].n)) console.log(
    `  ${String(e.n).padStart(8)} ${String(e.files).padStart(4)} ${k}  e.g. ${e.examples[0]}`);
  console.log(`problems ${totals.problems}`);
  for (const p of problems) console.log(`  ${p}`);
}
