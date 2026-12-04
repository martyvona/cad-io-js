// The faces our own tessellator (tess-kerne) fails on the user's models (test_corpus/models.txt: files from modern CAD
// systems, every AP), and whether the user sees a hole there: each file imported, its parts healed (cad-heal's
// default fixes, in the pool's workers, as stepconv's --heal), then meshed by tessellateScene at the medium profile
// through the fallback chain the user gets: ours, then SMLib, then OCCT (cad-scene's FallbackTessellator, per face,
// with its join, fill and orient). Every face of every B-rep part is counted:
//   - ours alone: the faces ours's own result (as the chain got it, before any fallback) gives no triangles, each with
//     its cause (our "faces failed to mesh, by cause" diagnostic; a part ours failed whole: its error) in a class:
//     beyond repair (kerne_causes.ts), boundary crossing, turned (how many triangles), past deflection (how far),
//     capped, topology or sampling (the rest);
//   - after the fallback: those of them still without triangles in the mesh tessellateScene keeps (a hole the user
//     sees), and any face meshed by ours that the chain's mesh lacks (none expected);
//   - kept with defects, apart from failed: the faces ours meshes and keeps with a small defect (tess-kerne's
//     keepDefects: turned, past its deflection, at its point cap), by defect;
//   - totals per file, per class and per surface kind (the primitives apart from the rest), and every failed or kept
//     face listed (file, part, face, surface kind, class, cause or defect, whether the fallback meshes it).
// Usage: node --max-old-space-size=12000 corpus_checks/kerne_models.ts [list, default test_corpus/models.txt]
//   WORKERS=<n> workers per backend (default 4); CPU_MS=<ms> ours's limit per part in CPU time (default 600000)
//   HEAL_ON=<fixes> healing's fixes on beyond the defaults (cad-heal's names or FIX_ALIASES')
//   PLANT=hole  each file's first part's first face ours meshes emptied in ours's result and in the chain's mesh: it
//               must be counted failed by ours ("not in our diagnostics") and as a hole after the fallback
//   PLANT=part  each file's first part with faces left without a mesh after the chain: it must be counted among the
//     parts with faces and no triangles.
//   PLANT=curves  each file's first part with loose curves (curve items, wire bodies) left without its curves after
//     the chain: it must be counted among the parts whose curves no backend delivers.
//   PLANT=kept  each file's first part's first face ours meshes said kept with 3 triangles turned in ours's result: it
//               must be counted kept (turned), not failed, and not a hole
// (progress on standard error)
import fs from 'node:fs';
import zlib from 'node:zlib';
import type { Mesh, TessellationProgress, TessellationRequest, TessellationResult, Tessellator } from
  '../packages/cad-scene/src/index.ts';
import { FallbackTessellator, MESH_PROFILES, tessellateScene } from '../packages/cad-scene/src/index.ts';
import { BODY_KIND, type BrepData, decode, ITEM_KIND } from '../packages/cad-brep/src/index.ts';
import { fixesNamed, poolHealer } from '../packages/cad-heal/src/index.ts';
import { healImported, importStep } from '../packages/step-import/src/index.ts';
import { WorkerTessellator } from '../packages/tess-workers/src/node.ts';
import { beyondRepair, failedCauses, KEPT_HEAD, keptDefects } from './kerne_causes.ts';
import { corpusFiles, shortName } from './corpus.ts';
import { hostLine } from '../scripts/host.ts';

const WORKERS = Number(process.env.WORKERS ?? 4);
/** HEAL_ON=<fixes>: fixes turned on beyond the defaults. */
const healOn = Object.fromEntries((process.env.HEAL_ON ?? '').split(',').filter(Boolean).flatMap((f) => {
  if (!fixesNamed(f).length) throw new Error(`HEAL_ON: no fix named ${f}`);
  return fixesNamed(f).map((x) => [x, true]);
}));
const CPU_MS = Number(process.env.CPU_MS ?? 600000);
const PLANT = process.env.PLANT ?? '';
const PROFILE = MESH_PROFILES.medium;

/** A tessellator in front of another keeping each result (or error) it gave, by the request's payload's buffer. */
class Recorder implements Tessellator {
  readonly results = new Map<ArrayBufferLike, TessellationResult | Error>();
  readonly inner: Tessellator;
  constructor(inner: Tessellator) { this.inner = inner; }
  get info() { return this.inner.info; }
  get timeoutMs() { return this.inner.timeoutMs; }
  init(opts?: Record<string, unknown>) { return this.inner.init(opts); }
  async tessellate(req: TessellationRequest, onProgress?: (p: TessellationProgress) => void) {
    try {
      let r = await this.inner.tessellate(req, onProgress);
      if ((PLANT === 'hole' || PLANT === 'kept') && this.results.size === 0) r = emptied(r);
      this.results.set(req.data.buffer, r);
      return r;
    } catch (e) {
      this.results.set(req.data.buffer, e as Error);
      throw e;
    }
  }
  dispose() { this.inner.dispose(); }
}

/** PLANT: the result with its first meshed face's triangles dropped (hole) or said kept, turned (kept); a copy. */
const planted = new Set<number>();
function emptied(r: TessellationResult): TessellationResult {
  const f = r.faces.find((x) => x.count > 0 && x.entityId !== null);
  if (!f) return r;
  planted.add(f.entityId!);
  if (PLANT === 'kept') {
    return { ...r, diagnostics: [...r.diagnostics.filter((x) => !x.message.startsWith(KEPT_HEAD)),
      { severity: 'warning', message: `${KEPT_HEAD}1 (#${f.entityId} (3 triangles turned))` }] };
  }
  return { ...r, faces: r.faces.map((x) => (x.entityId === f.entityId ? { ...x, count: 0 } : x)) };
}

/** The scene's first part with faces (PLANT=part's). */
function firstWithFaces(scene: { parts: { brep?: { model: { face: { surface: ArrayLike<number> } } } }[] }): number {
  return scene.parts.findIndex((p) => (p.brep?.model.face.surface.length ?? 0) > 0);
}

/** A cause's class (a9's): beyond repair, boundary crossing, turned, past deflection, capped, topology or sampling. */
function classOf(cause: string): { cls: string; detail: string } {
  if (beyondRepair(cause)) return { cls: 'beyond repair', detail: '' };
  if (/boundary in \(u, v\) (crossing itself|through its own point)/.test(cause)) {
    return { cls: 'boundary crossing', detail: '' };
  }
  const t = /with (\d+) triangles? turned against/.exec(cause);
  if (t) return { cls: 'turned', detail: `${t[1]} ${t[1] === '1' ? 'triangle' : 'triangles'}` };
  const p = /past its deflection: at least ([\d.]+) x/.exec(cause);
  if (p) return { cls: 'past deflection', detail: `${p[1]} x d` };
  if (/point cap/.test(cause)) return { cls: 'capped', detail: '' };
  return { cls: 'topology or sampling', detail: '' };
}

/** A kept face's defect as said ("2 triangles turned, 1.3 x the larger of d and tol, at its point cap"), classed. */
function keptClass(what: string): string {
  return [/triangles? turned/.test(what) ? 'turned' : '', / x the larger of d and tol/.test(what) ? 'past deflection'
    : '', /point cap/.test(what) ? 'capped' : ''].filter(Boolean).join(' + ') || 'other';
}

const CLASSES = ['beyond repair', 'boundary crossing', 'turned', 'past deflection', 'capped', 'topology or sampling'];
const PRIMITIVES = new Set(['plane', 'cylinder', 'cone', 'sphere', 'torus']);
type Counts = { faces: number; ours: Map<string, number>; after: Map<string, number>; kept: Map<string, number> };
const counts = (): Counts => ({ faces: 0, ours: new Map(), after: new Map(), kept: new Map() });
/** Per surface kind: faces, failed by ours alone, holes after the fallback, kept with defects. */
const byKind = new Map<string, { faces: number; failed: number; holes: number; kept: number }>();
const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);

console.log(await hostLine());
console.log(`profile medium (linear ${PROFILE.linearDeflection} mm, angular ${PROFILE.angularDeflection}), healed, `
  + `chain ours -> SMLib -> OCCT; WORKERS=${WORKERS} CPU_MS=${CPU_MS}${PLANT ? ` PLANT=${PLANT}` : ''}`
  + `${Object.keys(healOn).length ? ` HEAL_ON=${Object.keys(healOn).join(',')}` : ''}`);
const pool = (pkg: string, cls: string, cpu?: number) => new WorkerTessellator({
  backend: { module: import.meta.resolve(`../packages/${pkg}/src/index.ts`), export: cls }, workers: WORKERS,
  timeoutMs: 4 * 3600e3, ...(cpu ? { cpuTimeoutMs: cpu } : {}) });
const kernePool = pool('tess-kerne', 'KerneTessellator', CPU_MS);
const ours = new Recorder(kernePool);
const chain = new FallbackTessellator(ours, new FallbackTessellator(pool('kerne-smlib', 'SmlibTessellator'),
  pool('kerne-occt', 'OcctTessellator')));
await chain.init();

const total = counts(), perFile = new Map<string, Counts>();
const listed: string[] = [], keptListed: string[] = [];
/** Parts the chain gives no triangles: with no faces (wireframe-only, empty) by representation, and with faces. */
const noFaces = new Map<string, number>(), noTriangles: string[] = [];
/**
 * Parts with loose items (curve items and wire bodies' edges, point items): how many, and those whose curves or
 * points the chain's mesh doesn't have (no backend delivered them), listed with what ours gave.
 */
let looseParts = 0, curvesPlanted = 0;
const curvesPlantedIn = new Set<string>();
const looseMissing: string[] = [];
/** A part's loose curves (curve items, wire bodies' edges) and point items, as its model has them. */
function looseItems(d: BrepData): { curves: number; points: number } {
  let curves = 0, points = 0;
  for (let i = 0; i < d.item.kind.length; i++) {
    const k = d.item.kind[i]!, r = d.item.ref[i]!;
    if (k === ITEM_KIND.curve) curves++;
    else if (k === ITEM_KIND.point) points++;
    else if (k === ITEM_KIND.body && d.body.kind[r] === BODY_KIND.wire) curves += d.body.count[r]!;
  }
  return { curves, points };
}
/** Ours's time per part (the worker thread's CPU where the host gives it, and wall), the slowest kept for the list. */
const slow: { cpu: number; wall: number; what: string }[] = [];
let ourCpu = 0;
let plantMissed = 0;
for (const f of corpusFiles(process.argv[2] ?? 'test_corpus/models.txt')) {
  const name = shortName(f);
  const t0 = performance.now();
  process.stderr.write(`${name}: importing\n`);
  let bytes = new Uint8Array(fs.readFileSync(f));
  if (/\.stpZ$/i.test(f)) bytes = new Uint8Array(zlib.gunzipSync(bytes));
  const { scene } = await importStep(bytes, { heal: { heal: false } });
  await healImported(scene, { heal: { heal: true, concurrency: WORKERS, fixes: healOn,
    healer: poolHealer(kernePool, import.meta.resolve('../packages/cad-heal/src/index.ts')) } });
  process.stderr.write(`${name}: healed, meshing ${scene.parts.filter((p) => p.brep).length} parts\n`);
  ours.results.clear();
  planted.clear();
  const res = await tessellateScene(scene, chain, { profile: 'medium', concurrency: WORKERS,
    onPart: (_i, _m, done, n) => {
      if (done % 50 === 0 || done === n) process.stderr.write(`  ${name}: ${done}/${n}\n`);
    } });
  const C = counts();
  perFile.set(name, C);
  for (let i = 0; i < scene.parts.length; i++) {
    const p = scene.parts[i]!;
    if (!p.brep) continue;
    const d = p.brep.model;
    const r = ours.results.get(d.buffer);
    const mesh: Mesh | undefined = PLANT === 'part' && i === firstWithFaces(scene) ? undefined : res.meshes.get(i);
    const loose = looseItems(d);
    if (loose.curves || loose.points) {
      looseParts++;
      let curves = mesh?.curves?.length ?? 0;
      if (PLANT === 'curves' && loose.curves && !curvesPlantedIn.has(name)) {
        curvesPlantedIn.add(name), curvesPlanted++, curves = 0;
      }
      const points = (mesh?.points?.length ?? 0) / 3;
      if ((loose.curves && !curves) || (loose.points && !points)) {
        const o = r && !(r instanceof Error) ? `ours ${r.curves?.length ?? 0} polylines, ${r.pointIds?.length ?? 0} `
          + 'points' : 'ours failed';
        looseMissing.push(`${name}\t#${p.sources[0]!.id}\t${loose.curves} curves, ${loose.points} points; `
          + `delivered ${curves} polylines, ${points} points; ${o}`);
      }
    }
    if (!mesh || !mesh.indices.length) {
      if (!d.face.surface.length) {
        const rep = String(p.properties?.representation ?? 'unknown representation');
        noFaces.set(rep, (noFaces.get(rep) ?? 0) + 1);
      } else {
        noTriangles.push(`${name}\t#${p.sources[0]!.id}\t${d.face.surface.length} faces`);
      }
    }
    if (r && !(r instanceof Error)) {
      const t = kernePool.timesOf(r);
      if (t) {
        ourCpu += t.cpuMs ?? t.wallMs;
        slow.push({ cpu: t.cpuMs ?? NaN, wall: t.wallMs, what: `${name}\t#${p.sources[0]!.id}\t`
          + `${d.face.surface.length} faces` });
        slow.sort((a, b) => (b.cpu || b.wall) - (a.cpu || a.wall));
        slow.length = Math.min(slow.length, 15);
      }
    }
    if (PLANT === 'hole' && mesh && planted.size) {
      for (const fc of mesh.faces) if (fc.source !== null && planted.has(fc.source)) fc.count = 0;
    }
    const kept = new Set(mesh ? mesh.faces.filter((x) => x.count > 0).map((x) => x.source) : []);
    const oursMeshed = new Set(r && !(r instanceof Error) ? r.faces.filter((x) => x.count > 0).map((x) => x.entityId)
      : []);
    const causes = r && !(r instanceof Error) ? failedCauses(r) : new Map<number, string>();
    const keptBy = r && !(r instanceof Error) ? keptDefects(r) : new Map<number, string>();
    const whole = !r ? 'not meshed by ours (no request)'
      : r instanceof Error ? `part failed: ${r.message.split('\n')[0]}`
      : !r.indices.length ? 'part failed: no triangles' : undefined;
    for (let row = 0; row < d.face.surface.length; row++) {
      const id = d.face.id[row]!;
      C.faces++;
      const hole = !kept.has(id);
      const kind = (decode.surface(d, decode.face(d, row).surface) as { kind: string }).kind;
      let K = byKind.get(kind);
      if (!K) byKind.set(kind, K = { faces: 0, failed: 0, holes: 0, kept: 0 });
      K.faces++;
      if (oursMeshed.has(id) && keptBy.has(id)) {
        const what = keptBy.get(id)!;
        bump(C.kept, keptClass(what));
        if (PLANT === 'kept' && planted.has(id) && (what !== '3 triangles turned' || hole)) plantMissed++;
        K.kept++;
        keptListed.push(`${name}\t#${p.sources[0]!.id}\t#${id}\t${kind}\t${keptClass(what)}: ${what}`
          + `${hole ? '\tHOLE (missing after the chain)' : ''}`);
      }
      if (oursMeshed.has(id)) {
        if (PLANT === 'kept' && planted.has(id) && !keptBy.has(id)) plantMissed++;
        if (hole) {
          bump(C.ours, 'meshed by ours, missing after'), bump(C.after, 'meshed by ours, missing after');
          listed.push(`${name}\t#${p.sources[0]!.id}\t#${id}\t-\tmeshed by ours, missing after the chain\t-\thole`);
        }
        continue;
      }
      const cause = whole ?? causes.get(id) ?? 'not in our diagnostics';
      const { cls, detail } = whole ? { cls: 'topology or sampling', detail: 'whole part' } : classOf(cause);
      bump(C.ours, cls);
      K.failed++;
      if (hole) bump(C.after, cls), K.holes++;
      if (PLANT === 'hole' && planted.has(id) && !(cause === 'not in our diagnostics' && hole)) plantMissed++;
      listed.push(`${name}\t#${p.sources[0]!.id}\t#${id}\t${kind}\t${cls}${detail ? ` (${detail})` : ''}: `
        + `${cause.slice(0, 200)}\t${hole ? 'HOLE' : 'fallback meshes it'}`);
    }
  }
  for (const [k, v] of C.ours) total.ours.set(k, (total.ours.get(k) ?? 0) + v);
  for (const [k, v] of C.after) total.after.set(k, (total.after.get(k) ?? 0) + v);
  for (const [k, v] of C.kept) total.kept.set(k, (total.kept.get(k) ?? 0) + v);
  total.faces += C.faces;
  const sum = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);
  process.stderr.write(`${name}: ${C.faces} faces, ours failed ${sum(C.ours)}, holes ${sum(C.after)}, `
    + `kept with defects ${sum(C.kept)}, `
    + `${((performance.now() - t0) / 1000).toFixed(0)} s\n`);
}
chain.dispose();

const sum = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);
const byClass = (m: Map<string, number>) => [...CLASSES, 'meshed by ours, missing after'].filter((k) => m.get(k))
  .map((k) => `${k} ${m.get(k)}`).join(', ') || 'none';
const byDefect = (m: Map<string, number>) => [...m].sort().map(([k, v]) => `${k} ${v}`).join(', ') || 'none';
console.log('\nper file: faces; failed by ours alone (by class); holes after the fallback (by class); kept with '
  + 'defects by ours, meshed (by defect)');
for (const [name, C] of perFile) {
  console.log(`  ${name}: ${C.faces} faces; ours ${sum(C.ours)} (${byClass(C.ours)}); after ${sum(C.after)}`
    + ` (${byClass(C.after)}); kept ${sum(C.kept)} (${byDefect(C.kept)})`);
}
console.log(`\ntotal: ${total.faces} faces; ours alone failed ${sum(total.ours)}; holes after the fallback `
  + `${sum(total.after)}`);
console.log(`  ours alone by class: ${byClass(total.ours)}`);
console.log(`  after the fallback by class: ${byClass(total.after)}`);
console.log(`  kept with defects by ours (meshed, not failed): ${sum(total.kept)}; by defect: `
  + `${byDefect(total.kept)}`);
console.log(`\nparts the chain gives no triangles: with faces ${noTriangles.length}; with no faces `
  + `${[...noFaces.values()].reduce((a, b) => a + b, 0)} (${[...noFaces].map(([k, v]) => `${k} ${v}`).join(', ')
  || 'none'})`);
for (const l of noTriangles) console.log(`  ${l}`);
console.log(`\nparts with loose curves or points (curve items, wire bodies, point items): ${looseParts}; `
  + `whose curves or points no backend delivers: ${looseMissing.length}`);
for (const l of looseMissing) console.log(`  ${l}`);
console.log(`\nours's time, CPU (the worker thread's) summed over parts: ${(ourCpu / 1000).toFixed(1)} s; the slowest `
  + 'parts: CPU s, wall s, file, part, faces');
for (const x of slow) console.log(`  ${(x.cpu / 1000).toFixed(1)}\t${(x.wall / 1000).toFixed(1)}\t${x.what}`);
console.log('\nper surface kind: faces, failed by ours alone, holes after the fallback, kept with defects');
for (const prim of [true, false]) {
  const ks = [...byKind].filter(([k]) => PRIMITIVES.has(k) === prim).sort((a, b) => b[1].faces - a[1].faces);
  const all = ks.reduce((a, [, x]) => ({ faces: a.faces + x.faces, failed: a.failed + x.failed,
    holes: a.holes + x.holes, kept: a.kept + x.kept }), { faces: 0, failed: 0, holes: 0, kept: 0 });
  const line = (k: string, x: typeof all) => `    ${k}: ${x.faces} faces, failed ${x.failed}, holes ${x.holes}, `
    + `kept ${x.kept}`;
  console.log(line(prim ? 'primitives (plane, cylinder, cone, sphere, torus)' : 'the rest (free-form, swept, '
    + 'offset)', all).slice(2));
  for (const [k, x] of ks) console.log(line(k, x));
}
console.log('\nevery face ours fails: file, part, face, surface, class: cause, after the fallback');
for (const l of listed) console.log(`  ${l}`);
console.log('\nevery face ours keeps with a defect: file, part, face, surface, defect: as said');
for (const l of keptListed) console.log(`  ${l}`);
if (PLANT === 'curves') {
  console.log(`\nPLANT=curves: ${looseMissing.length} parts' curves not delivered, of ${curvesPlanted} planted`);
  if (!curvesPlanted || looseMissing.length < curvesPlanted) process.exitCode = 1;
} else if (PLANT === 'part') {
  const n = noTriangles.length;
  console.log(`\nPLANT=part: ${n} parts with faces and no triangles, of ${perFile.size} planted`);
  if (n < perFile.size) process.exitCode = 1;
} else if (PLANT) {
  console.log(`\nPLANT=${PLANT}: ${plantMissed} planted faces miscounted`);
  if (plantMissed) process.exitCode = 1;
}
