// Importers' plan, phase 4: every corpus file imported, tessellated with our OCCT backend (a tess-workers pool, the
// coarse profile, edges), exported with extras in each form below, read back with our importers (threejs-import,
// gltf-import), and compared with what was written by cad-scene's viewDifferences: placement by placement, names along
// the tree, visibility, every triangle's corners in the world with its face id and colour, every shared and free edge,
// curve and point. The imported scene must also be valid.
//
//   json           three.js JSON (lossless: to 1e-4 mm)
//   glb            GLB uncompressed, hidden placements written (KHR_node_visibility): lossless
//   glb-draco      GLB with Draco, hidden placements left out (the exporter's defaults): within Draco's step, 14
//                  bits over the largest part mesh's extent, hidden placements not compared (the file has none)
//   glb-meshopt    GLB with meshopt: 16 bits over the largest part mesh's volume
//   glb-instanced  GLB uncompressed with GPU instancing: within float32 rounding of the instances' transforms at the
//                  model's reach (8 steps)
//   3mf 3MF, an item per placed part, open meshes as surfaces, hidden placements kept (the 3MF plan's phase 3): face
//                  ids by our extras, no lines (3MF has none), parts without triangles not compared (3MF can't hold
//                  them); within 4 float32 steps of the farthest a part mesh's coordinates reach from its origin, in
//                  the world (the exporter writes the shortest text of each float32 vertex, which the importer reads as
//                  the decimal it is, up to half a step away)
//   3mf-assembly   3MF, the assembly as components, open meshes as surfaces, hidden placements left out: read as
//                  written, likewise compared, hidden placements not; names with their tabs and line breaks as
//                  spaces (the exporter's, in attributes)
//
// UNIT=mm|cm|m|in|ft writes every form in that unit (each format's default without it: 3MF the source's, the others
// metres), read back as written (our extras say a glTF's or three.js's unit).
// PLANT=move|colour|hide|edge perturbs every imported scene (a vertex of its first triangle mesh moved 1 mm, its
// first material's red changed, its first placed part hidden, an edge dropped), to show the check fails then (the
// edge not in the 3MF forms, which compare no lines).
// Several files at once (runner.ts: CHILDREN, MESH_WORKERS).
// Usage: node --max-old-space-size=12000 corpus_checks/roundtrip_corpus.ts [file-list.txt] [max MB, default 2]
// (progress on standard error)

import fs from 'node:fs';
import { exportView, identity, LENGTH_UNITS, leafParts, meshDeflections, multiply, placedName, pruneView,
  tessellateScene, validate, viewDifferences, type ExportView, type ExportNode, type Mat4, type PartRef, type Scene }
  from '../packages/cad-scene/src/index.ts';
import { import3mf } from '../packages/3mf-import/src/index.ts';
import { threemf, type ThreeMfOptions } from '../packages/3mf-export/src/index.ts';
import { glb, type GltfOptions } from '../packages/gltf-export/src/index.ts';
import { threejsChunks } from '../packages/threejs-export/src/index.ts';
import { importGltf } from '../packages/gltf-import/src/index.ts';
import { importStep } from '../packages/step-import/src/index.ts';
import { importThreejs } from '../packages/threejs-import/src/index.ts';
import { WorkerTessellator } from '../packages/tess-workers/src/node.ts';
import { cachedMesher, reportMeshCache } from './mesh-cache.ts';
import { corpusFiles, shortName } from './corpus.ts';
import { runFiles, type FileCheck } from './runner.ts';
import { hostLine } from '../scripts/host.ts';

// The process's own meshing pool and workers.
let tess: WorkerTessellator, workers = 1;
const STRING_LIMIT = 2 ** 29 - 24;
const plant = process.env.PLANT;
const unitName = process.env.UNIT;
if (unitName !== undefined && !Object.hasOwn(LENGTH_UNITS, unitName)) throw new Error(`UNIT=${unitName}: not one of `
  + Object.keys(LENGTH_UNITS).join(', '));
const unit = unitName === undefined ? {} : { unit: LENGTH_UNITS[unitName as keyof typeof LENGTH_UNITS] };
// Coarse: this check only consumes meshes, which need not be fine to check what's done with them.
const meshing = meshDeflections({ profile: 'coarse' });
const opts = { ...meshing, edges: true, curves: true };

const FORMS = ['json', 'glb', 'glb-draco', 'glb-meshopt', 'glb-instanced', '3mf', '3mf-assembly'] as const;
type Form = typeof FORMS[number];
const THREEMF: Partial<Record<Form, ThreeMfOptions>> = {
  '3mf': { extras: true, nonManifold: 'surface', hidden: 'keep' },
  '3mf-assembly': { extras: true, nonManifold: 'surface', build: 'assembly' },
};
const GLTF: Partial<Record<Form, GltfOptions>> = {
  'glb': { compression: 'none', hidden: 'extension' },
  'glb-draco': { compression: 'draco' },
  'glb-meshopt': { compression: 'meshopt', hidden: 'extension' },
  'glb-instanced': { compression: 'none', hidden: 'extension', instancing: true },
};
const zero = () => ({ files: 0, same: 0, invalid: 0, failed: 0, notLoaded: 0, exportMs: 0, importMs: 0, bytes: 0 });
type Totals = Record<Form, ReturnType<typeof zero>>;
/** One file's results: `empty` with nothing to export (no placed part with a mesh), so not compared. */
interface Result { empty: boolean; totals: Totals; problems: string[] }

/**
 * The largest placed part mesh's extent, millimetres in the world (each placement's scale applied), and how far from
 * the origin anything placed reaches.
 */
function largest(view: ExportView): { extent: number; reach: number; local: number } {
  let most = 0, reach = 0, far = 0;
  const walk = (n: ExportView['roots'][number], parent: Mat4) => {
    const t = multiply(parent, n.transform);
    for (const p of n.parts) {
      const w = multiply(t, p.transform), scale = Math.hypot(w[0]!, w[1]!, w[2]!);
      const m = view.looks[p.look]!.mesh;
      const all = [m.positions, m.edgePositions, m.curvePositions, m.points].filter((a) => a?.length) as Float32Array[];
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (const a of all) for (let i = 0; i < a.length; i += 3) for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k]!, a[i + k]!); hi[k] = Math.max(hi[k]!, a[i + k]!);
      }
      if (lo[0]! > hi[0]!) continue;
      most = Math.max(most, scale * Math.max(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!));
      const local = Math.max(...[0, 1, 2].map((k) => Math.max(Math.abs(lo[k]!), Math.abs(hi[k]!))));
      reach = Math.max(reach, Math.hypot(w[12]!, w[13]!, w[14]!) + scale * Math.sqrt(3) * local);
      far = Math.max(far, scale * local);
    }
    n.children.forEach((c) => walk(c, t));
  };
  // (The scene's root parts as a node at the top.)
  walk({ transform: identity(), parts: view.parts, children: view.roots } as unknown as ExportNode, identity());
  return { extent: most, reach, local: far };
}

/** The planted bug, if any, in an imported scene. */
function perturb(s: Scene): void {
  if (!plant) return;
  const part = s.parts.find((p) => p.lods[0]?.mesh.indices.length);
  if (plant === 'move' && part) {
    const m = part.lods[0]!.mesh;
    m.positions[m.indices[0]! * 3] = m.positions[m.indices[0]! * 3]! + 1;
  }
  if (plant === 'colour' && s.materials[0]) s.materials[0].color = [(s.materials[0].color[0] + 0.5) % 1,
    s.materials[0].color[1], s.materials[0].color[2]];
  if (plant === 'hide' && s.roots.length) s.overrides.push({ path: [0], visible: false, sources: [] });
  if (plant === 'edge') {
    const e = s.parts.find((p) => p.lods[0]?.mesh.edges?.some((x) => x.kind === 'shared' || x.kind === 'free'));
    const m = e?.lods[0]!.mesh;
    if (m) m.edges = m.edges!.filter((x, i, all) => i !== all.findIndex((y) => y.kind === 'shared' ||
      y.kind === 'free'));
  }
}

export const check: FileCheck<undefined, Result> = {
  async setup({ meshWorkers }) {
    workers = meshWorkers;
    tess = new WorkerTessellator({ backend: { module: import.meta.resolve('../packages/kerne-occt/src/index.ts'),
      export: 'OcctTessellator' }, workers });
    await tess.init();
  },
  async file(f) {
    const r: Result = { empty: false, totals: Object.fromEntries(FORMS.map((x) => [x, zero()])) as Totals,
      problems: [] };
    const name = shortName(f);
    const bytes = fs.readFileSync(f);
    const { scene } = await importStep(bytes);
    await tessellateScene(scene, cachedMesher(tess), { ...meshing, edges: true, concurrency: workers });
    const view = exportView(scene, opts);
    if (!view.roots.length && !view.parts.length) return { ...r, empty: true };
    const { extent, reach, local } = largest(view);
    for (const form of FORMS) {
      const t = r.totals[form];
      t.files++;
      const problem = (msg: string) => { r.problems.push(`${form} ${name}: ${msg}`); };
      try {
        let back: Scene;
        const te = performance.now();
        if (form === 'json') {
          const chunks: string[] = [];
          let length = 0;
          for (const c of threejsChunks(scene, view, { extras: true, ...unit })) { chunks.push(c); length += c.length; }
          t.exportMs += performance.now() - te;
          t.bytes += length;
          if (length > STRING_LIMIT) { t.notLoaded++; continue; }
          const ti = performance.now();
          back = importThreejs(chunks.join('')).scene;
          t.importMs += performance.now() - ti;
        } else if (THREEMF[form]) {
          const out = threemf(scene, view, { ...THREEMF[form], ...unit });
          const bytes = new Uint8Array(out.chunks.reduce((n, c) => n + c.length, 0));
          let at = 0;
          for (const c of out.chunks) { bytes.set(c, at); at += c.length; }
          t.exportMs += performance.now() - te;
          t.bytes += bytes.length;
          const ti = performance.now();
          back = import3mf(bytes).scene;
          t.importMs += performance.now() - ti;
        } else {
          const out = await glb(scene, view, { extras: true, ...GLTF[form], ...unit });
          t.exportMs += performance.now() - te;
          t.bytes += out.bytes.length;
          const ti = performance.now();
          back = (await importGltf(out.bytes)).scene;
          t.importMs += performance.now() - ti;
        }
        perturb(back);
        const invalid = validate(back);
        if (invalid.length) { t.invalid++; problem(`invalid: ${invalid.slice(0, 3).join('; ')}`); }
        const o = GLTF[form], o3 = THREEMF[form];
        // What the file was meant to hold: the tree without empty nodes, hidden placements only where written; for
        // 3MF, only placed parts with triangles (the parts not kept left out of each node, as pruneView doesn't).
        const has = (p: ExportNode['parts'][number]) => (o3!.hidden === 'keep' || p.visible)
          && heldView.looks[p.look]!.mesh.indices.length > 0 && heldView.looks[p.look]!.groups.length > 0;
        const only = (n: ExportNode): ExportNode => ({ ...n, parts: n.parts.filter(has),
          children: n.children.map(only) });
        const spaced = (n: ExportNode): ExportNode => ({ ...n, name: n.name.replace(/[\t\n\r]/g, ' '),
          children: n.children.map(spaced) });
        // For 3MF, the scene as the file holds it, read back as any scene is: a component left with one part
        // (another having no triangles, or hidden and left out) is then a leaf, the part placed (leafParts). (The
        // corpus's scenes have no overrides, which dropping part references would renumber.)
        const drawn = new Set(view.looks.filter((l) => l.mesh.indices.length > 0 && l.groups.length > 0)
          .map((l) => l.part));
        const keepRef = (r: PartRef) => drawn.has(r.part) && (o3?.hidden === 'keep' || r.visible !== false);
        // The assembly form holds no external references nor line breaks in names (spaces, in attributes).
        const asm = o3?.build === 'assembly';
        const named = (r: PartRef): PartRef => (asm ? { ...r, name: placedName(held, r).replace(/[\t\n\r]/g, ' ') }
          : r);
        const held: Scene = o3 ? { ...scene, components: scene.components.map(({ external, ...c }) => ({ ...c,
          ...(external && !asm ? { external } : {}), parts: c.parts.filter(keepRef),
          children: c.children.map((x) => ({ ...x })) })),
        roots: scene.roots.map((x) => ({ ...x })), ...(scene.rootParts ? { rootParts:
          scene.rootParts.filter(keepRef) } : {}) } : scene;
        if (o3) {
          leafParts(held);
          // (Placed parts named as they're read back, once leaves are placed.)
          for (const c of held.components) c.parts = c.parts.map(named);
          if (held.rootParts) held.rootParts = held.rootParts.map(named);
        }
        const heldView = o3 ? exportView(held, opts) : view;
        const kept = o3 ? heldView.roots.map(only).map(o3.build === 'assembly' ? spaced : (n) => n) : [];
        const written = o3 ? pruneView({ ...heldView, parts: heldView.parts.filter(has), roots: kept }, has)
          : pruneView(view, o?.hidden === 'extension' || form === 'json' ? undefined : (p) => p.visible);
        // Draco's step: 14 bits over a part mesh's extent; meshopt's 16 over its volume; doubled for rounding at both
        // ends, and the default 1e-4 mm for the lossless forms.
        // Instancing's transforms are float32 translation, rotation and scale: a few float32 steps at the model's
        // reach.
        const tolerance = form === 'glb-draco' ? 2 * extent / 16383 : form === 'glb-meshopt' ? 2 * extent / 65535
          : form === 'glb-instanced' ? Math.max(1e-4, 8 * reach * 2 ** -24)
            : o3 ? Math.max(1e-4, 4 * local * 2 ** -24) : undefined;
        const d = viewDifferences({ scene: held, view: written }, { scene: back, view: exportView(back, opts) },
          { tolerance, skipHidden: form === 'glb-draco' || form === '3mf-assembly', lines: !o3, max: 3 });
        if (d.length) problem(d.join(' | ').slice(0, 600));
        else t.same++;
      } catch (e) {
        t.failed++;
        problem(`threw: ${(e as Error).stack?.slice(0, 300)}`);
      }
    }
    return r;
  },
  teardown() {
    reportMeshCache();
    tess.dispose();
  },
};

if (import.meta.main) {
  console.log(await hostLine());
  const maxBytes = Number(process.argv[3] ?? 2) * 1e6;
  const all = corpusFiles(process.argv[2]);
  const list = all.filter((f) => fs.statSync(f).size <= maxBytes);
  const skipped = all.length - list.length;
  const totals = Object.fromEntries(FORMS.map((x) => [x, zero()])) as Totals;
  const problems: string[] = [];
  const empty: string[] = [];
  let files = 0;
  const t0 = Date.now();
  await runFiles(import.meta.url, check, list.map((f) => ({ path: f, job: undefined })), process.argv.slice(2),
    (f, out) => {
      files++;
      if ('error' in out) {
        if (problems.length < 300) problems.push(`${shortName(f)}: failed: ${out.error.slice(0, 300)}`);
        return;
      }
      const r = out.result;
      if (r.empty) empty.push(shortName(f));
      for (const x of FORMS) for (const k of Object.keys(zero()) as (keyof ReturnType<typeof zero>)[]) {
        totals[x][k] += r.totals[x][k];
      }
      for (const p of r.problems) if (problems.length < 300) problems.push(p);
    });

  console.log(`${files} files (${skipped} over the size limit), ${((Date.now() - t0) / 1000).toFixed(0)} s` +
    (plant ? `, PLANT=${plant}` : ''));
  console.log(`nothing to export (not compared): ${empty.join(', ') || 'none'}`);
  for (const form of FORMS) {
    const t = totals[form];
    console.log(`${form.padEnd(14)} ${t.same} of ${t.files} the same; ${t.invalid} invalid, ${t.failed} threw` +
      `${t.notLoaded ? `, ${t.notLoaded} too large to load` : ''}; ${(t.bytes / 1e6).toFixed(1)} MB, export ` +
      `${(t.exportMs / 1000).toFixed(1)} s, import ${(t.importMs / 1000).toFixed(1)} s`);
  }
  console.log(`problems ${problems.length}`);
  for (const p of problems) console.log(`  ${p}`);
}
