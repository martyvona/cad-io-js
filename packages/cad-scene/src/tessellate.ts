// Driving a tessellator over a scene: one request per brep part, with the part's origin and the deflection (all in
// millimetres, as the models are); the results become the parts' meshes, their faces joined exactly along the model
// edges where only their points differ (join.ts), with closed shells that are inside out (and can't be voids'
// boundaries) turned over, so every consumer of the meshes, not just the exporters, has them outward, and triangles
// with two corners at one position dropped first. The meshes become the parts' tessellated
// levels of detail (the scene holds its geometry, exact and meshed).

import { degenerateMessage, dropDegenerate, faceFailures, orientShells } from './mesh.ts';
import { notManifoldMessage, reported, shellDefects, shellsManifold } from './manifold.ts';
import { openEdgesCount } from './open-edges.ts';
import { addLod } from './lod.ts';
import { meshBox, sceneBounds } from './bounds.ts';
import type { BrepData } from '@ncotb/cad-brep';
import type { Brep, Diagnostic, FaceMeasures, Measures, Mesh, Part, Scene } from './scene.ts';
import { meshDeflections, type MeshProfile } from './profiles.ts';
import type { FaceRecords, TessellationRequest, TessellationResult, Tessellator } from './tessellator.ts';
import { ORACLE_DISAGREE, ORACLE_REPLACE } from './area-oracle.ts';
import { fillResult } from './fill.ts';
import { joinResult } from './join.ts';
import { faceRecords } from './records.ts';
import { classifyAll, type Criterion, type CriterionClass, CRITERIA, type FaceClass, resolveTarget, type Target,
  type TargetName } from './targets.ts';
import { orientResult, shellsOriented } from './orient.ts';
import { dispatchOrder, type PartOrder } from './order.ts';
import { describeWires, missingWires, noneMissing } from './wires.ts';

export interface TessellateOptions {
  /** The meshing profile (profiles.ts), default DEFAULT_MESH_PROFILE; the deflections below replace its values. */
  profile?: MeshProfile;
  /** Maximum distance between mesh and surface, in millimetres (default the profile's). */
  linearDeflection?: number;
  /** Maximum angle between adjacent mesh normals, in radians (default the profile's). */
  angularDeflection?: number;
  /**
   * Maximum angle an edge's tangent may turn across a chord, in radians (default the profile's, even where
   * angularDeflection is given: meshDeflections).
   */
  edgeAngularDeflection?: number;
  /** The smallest angle asked of the triangles, radians (TessellationRequest's minAngle); default the backend's. */
  minAngle?: number;
  /** Each part's memory budget in bytes (TessellationRequest's memoryBudget); default the backend's. */
  memoryBudget?: number;
  edges?: boolean;
  /** Only these parts (indices); default every brep part the backend supports. */
  parts?: readonly number[];
  /** Requests in flight at once; set it to a worker pool's size. Default 1. */
  concurrency?: number;
  /**
   * The order the parts go out in (order.ts): 'file' (the default), 'largest' (the largest model first, which ends a
   * run sooner where a large part would start last, and shows the first meshes later) or 'cached' (the parts the
   * tessellator `holds` first, asked before dispatch, then the largest first). The result is the same.
   */
  order?: PartOrder;
  /**
   * Turn shells facing into the material over, with a warning per part: by the model, solids' shells whose closed
   * meshes enclose volume of the wrong sign (orientResult: the outer shell's to be positive, a void's negative; the
   * B-rep keeps the source's orientation), then by the mesh alone, inside-out closed pieces no other encloses
   * (orientShells). Default true; false keeps the meshes as the backend gave them.
   */
  orient?: boolean;
  /**
   * Drop triangles with two corners at one position (dropDegenerate), with an info diagnostic per part. Default true;
   * false keeps them.
   */
  dropDegenerate?: boolean;
  /**
   * Check each part's mesh, as kept (after dropDegenerate and orient), is a closed, oriented manifold over its model's
   * closed shells (manifold.ts's shellDefects), with a diagnostic per part where it isn't (an error; a warning under a
   * target whose (a) only warns, rendering's) and its defects on the mesh (Mesh.defectFaces, defectEdgePositions).
   * Default true.
   */
  manifold?: boolean;
  /**
   * Where faces fail to mesh (no triangles), or a whole part does (an error, a timeout), and the part can outline its
   * faces from the source (Brep.outline): the outlines of those faces in the mesh (`faceOutlines`), and for a part that
   * failed a mesh of its faces with no triangles, only outlines (so a viewer can show where they are). Default false.
   */
  outlines?: boolean;
  /**
   * Ask the backend for each face's measures on the exact geometry (area, perimeter, soundness) where the part has
   * none, and keep them (Part.measures), so faces are judged by them (faceFailures). Default true; parts that have
   * measures (read from one of our exports, or measured before) aren't measured again.
   */
  measures?: boolean;
  /**
   * Ask for each face's triage record (TessellationRequest.records, with measures for its area) and keep it with
   * the level (Lod.records): the backend's result's, measured where it ran (a pool's worker), else here (without the
   * part's size or expected counts: tess-kerne isn't loaded on this thread). Default false.
   */
  records?: boolean;
  /**
   * The target (targets.ts, the package's README.md) each part's mesh is for: its meshing limits sent in each
   * request (its minAngle unless `minAngle` is given, its longest edge and elementary faces' stretch cap), records
   * asked for (`records`), a tessellator choosing among backends choosing each face's mesh by it (FallbackTessellator),
   * and each face classed by it (classifyAll) on the result: a face in error under it withheld (its triangles left
   * out), with an error per part naming them, and a warning per part counting the faces warned of. The level keeps the
   * target's name (Lod.target) and the faces withheld. Default none: nothing classed or withheld.
   */
  target?: TargetName | Target;
  /**
   * In the measures kept, a face's area and perimeter by the area oracle (the result's `oracle`, where it trusts
   * them) in place of the backend's where the backend's are unsound or missing, or more than ORACLE_DISAGREE off an
   * oracle area whose error is within ORACLE_REPLACE of it, with a warning per part: a backend can mesh a face wrongly and measure it as wrongly. Default true; false keeps the
   * backend's.
   */
  oracle?: boolean;
  /**
   * Join the meshes of faces along the model edges where they don't meet but each reaches the whole edge (joinEdges:
   * the faces' points along it made the same, T-junctions split, points within JOIN_SNAP of the deflection one),
   * with a note per part; the open-edge error then counts the edges still open. The backend is asked for edges to join
   * by, which the meshes keep only if `edges` asks. Default true; false keeps the meshes as the backend gave them.
   */
  join?: boolean;
  /**
   * Fill the faces no backend meshed that are narrower than the deflection (fillFaces: triangles between their rim's
   * points, their neighbours', so they meet them exactly; kept only where their area agrees with the face's exact
   * one), with a warning per part naming them; the faces-failed error then counts those left. The backend is asked
   * for edges (the rims), which the meshes keep only if `edges` asks. Default true; false leaves those faces out.
   */
  fill?: boolean;
  /**
   * With `fill`, also fill faces wider than the deflection that are narrower than their own tolerance (fill.ts's
   * faceTolerance: the largest of the face's, its edges' and their vertices'). Default true.
   */
  fillTolerance?: boolean;
  /** Called after each part, in the order parts finish, for progress reporting. */
  onPart?: (part: number, mesh: Mesh | undefined, done: number, total: number) => void;
}

export interface TessellateResult {
  /**
   * The meshes this call made, by part index, also added to the parts' levels (`lods`). Parts that failed are absent;
   * their problems are in `diagnostics`.
   */
  meshes: Map<number, Mesh>;
  diagnostics: Diagnostic[];
}

/** A tessellation result as a scene mesh. */
export function toMesh(r: TessellationResult): Mesh {
  const mesh: Mesh = {
    origin: r.origin, positions: r.positions, indices: r.indices,
    faces: r.faces.map((f) => ({ source: f.entityId, start: f.start, count: f.count })),
  };
  if (r.normals) mesh.normals = r.normals;
  if (r.edgePositions && r.edges) {
    mesh.edgePositions = r.edgePositions;
    mesh.edges = r.edges.map((e) => {
      const out: NonNullable<Mesh['edges']>[number] = { source: e.entityId, start: e.start, count: e.count,
        kind: e.kind };
      if (e.dihedral !== undefined) out.dihedral = e.dihedral;
      return out;
    });
  }
  if (r.curvePositions && r.curves) {
    mesh.curvePositions = r.curvePositions;
    mesh.curves = r.curves.map((c) => ({ source: c.entityId, start: c.start, count: c.count }));
  }
  if (r.points && r.pointIds) {
    mesh.points = r.points;
    mesh.pointSources = r.pointIds;
  }
  if (r.outlinePositions && r.outlines?.length) {
    mesh.faceOutlinePositions = r.outlinePositions;
    mesh.faceOutlines = r.outlines.flatMap((o) => o.entityId === null ? [] : [{ source: o.entityId, start: o.start,
      count: o.count }]);
  }
  return mesh;
}

/**
 * A part's mesh with the outlines of its faces that failed (faceFailures, against the part's own face list from the
 * source where it has one, the faces left out given a range of none, and by the part's measures where it has them): a
 * face that failed wholly by the backend's polylines where it gave them (a failed piece's own edges, meeting its
 * neighbours' meshes), else the source's; one that failed otherwise (partly, excess, unverified) by the source's whole
 * outline. For a part that failed (no mesh), a mesh of its faces with only their outlines. As it was if nothing failed,
 * less any backend outlines of faces that didn't. Outlining is approximate and must never fail a part: its errors are
 * diagnostics.
 */
function outlined(part: Part & { brep: NonNullable<Part['brep']> }, mesh: Mesh | undefined, linearDeflection: number,
  edgeAngularDeflection: number, diagnostics: Diagnostic[], source: Diagnostic['source'],
  measures: Measures | undefined): Mesh | undefined {
  try {
    // (Outlines are edges' curves: at the edges' angle.)
    const d = { linearDeflection, angularDeflection: edgeAngularDeflection };
    // (The face list alone first: outlines of none.)
    const all = part.brep.outline?.({ ...d, faces: new Set() }).faces;
    if (!mesh && !all?.length) return mesh;
    const base: Mesh = mesh ?? { origin: part.origin, positions: new Float32Array(), indices: new Uint32Array(),
      faces: [] };
    const failures = faceFailures(base, { ...(all ? { expected: all } : {}),
      ...(measures ? { measured: { measures, deflection: linearDeflection } } : {}) });
    const { faceOutlinePositions: bp, faceOutlines: bo, ...bare } = base;
    // (The backend's outlines are its empty pieces' edges: for a face that failed wholly.)
    const backend = (bo ?? []).filter((o) => failures.get(o.source) === 'failed');
    if (!failures.size) return bo ? bare : mesh;
    const covered = new Set(backend.map((o) => o.source));
    const fromSource = new Set([...failures.keys()].filter((f) => !covered.has(f)));
    const o = fromSource.size && part.brep.outline ? part.brep.outline({ ...d, faces: fromSource })
      : { positions: new Float32Array(), outlines: [] };
    // The backend's polylines, then the source's, in one array.
    const counts = backend.reduce((n, l) => n + l.count, 0);
    const positions = new Float32Array(3 * counts + o.positions.length);
    const outlines: NonNullable<Mesh['faceOutlines']> = [];
    let at = 0;
    for (const l of backend) {
      positions.set(bp!.subarray(3 * l.start, 3 * (l.start + l.count)), 3 * at);
      outlines.push({ source: l.source, start: at, count: l.count });
      at += l.count;
    }
    positions.set(o.positions, 3 * at);
    for (const l of o.outlines) outlines.push({ ...l, start: l.start + at });
    const end = base.indices.length;
    const present = new Set(base.faces.map((f) => f.source));
    const absent = (all ?? []).filter((f) => !present.has(f)).map((f) => ({ source: f, start: end, count: 0 }));
    return { ...bare, faces: [...base.faces, ...absent],
      ...(outlines.length ? { faceOutlinePositions: positions, faceOutlines: outlines } : {}) };
  } catch (e) {
    diagnostics.push({ severity: 'warning', message: `outlining the faces that failed: ${(e as Error).message}`,
      ...(source ? { source } : {}) });
    return mesh;
  }
}

/** The error for faces meshed short of or over their measured areas (by id: at most 10 named). */
export function areaMessage(ids: readonly number[]): string {
  const n = ids.length;
  return `${n} ${n === 1 ? 'face' : 'faces'} meshed short of or over ${n === 1 ? 'its' : 'their'} measured area: `
    + ids.slice(0, 10).map((i) => `#${i}`).join(', ') + (n > 10 ? ', ...' : '');
}

/** A number in a message: 3 significant digits. */
const num = (x: number) => String(+x.toPrecision(3));
const pct = (x: number) => `${num(100 * x)} %`;

/** Criteria whose warnings are counted in the part's summary alone: most faces of most meshes have them. */
const SUMMARY_ONLY: ReadonlySet<Criterion> = new Set(['f', 'g']);
/** How many faces a summary names for a criterion counted there alone (SUMMARY_ONLY). */
const SUMMARY_NAMED = 5;

/**
 * Each criterion in a few words with its limit under `target`, as a summary counts faces by it and as a withheld face
 * names what the fallback's mesh of it fails; `cls` the class counted ((k) warned of: only the sliver fill meshed it).
 */
function criterionWords(x: Criterion, target: Target, cls: FaceClass = 'error'): string {
  const deg = (r: number) => num(r * 180 / Math.PI);
  switch (x) {
    case 'k': return cls === 'warn' ? 'meshed only by the sliver fill' : 'no triangles';
    case 'a': return 'not manifold or not sewn into its shell';
    case 'j': return 'its shell faced in (turned over)';
    case 'b': return 'its area off the measured area';
    case 'c': return 'off its surface past the linear deflection';
    case 'd': return 'normals off past the angular deflection';
    case 'e': return 'triangles turned against its normals';
    case 'm': return 'folded';
    case 'f': return `a triangle angle under ${deg(target.meshing.minAngle)} deg`;
    case 'g': return target.meshing.maxEdge !== undefined
      ? `an edge longer than ${num(100 * target.meshing.maxEdge)} % of the part's size` : 'an edge too long';
    case 'h': return 'too many triangles';
    case 'l': return 'degenerate triangles';
    case 'i': return 'self-intersecting';
  }
}

/** Why a face's mesh is past criterion `x` (classed `c`), in words; `who` the backend whose mesh it is. */
function reason(x: Criterion, c: CriterionClass, who: string): string {
  const v = c.value ?? NaN, l = c.limit ?? NaN;
  switch (x) {
    case 'k': return v > 0 ? 'meshed only by the sliver fill' : 'no triangles';
    case 'a': return `${v} ${v === 1 ? 'edge' : 'edges'} not manifold or not sewn`;
    case 'j': return 'its shell faced in (turned over)';
    case 'b': return c.unmeasured ? `its mesh can't be checked against its area (${who} finds its geometry unsound)`
      : `its mesh's area ${num(v)} against ${num(l)} (${pct(c.ratio ?? 0)} ${v < l ? 'short' : 'over'})`;
    case 'c': return c.unmeasured ? `off its surface past ${num(l)} mm (by how much not measured)`
      : `up to ${num(v)} mm off its surface, past ${num(l)}`;
    case 'd': return c.unmeasured ? `its normals off past ${num(l * 180 / Math.PI)} deg (by how much not measured)`
      : `its normals up to ${num(v * 180 / Math.PI)} deg off, past ${num(l * 180 / Math.PI)}`;
    case 'e': return `${v} ${v === 1 ? 'triangle' : 'triangles'} turned against its normals`;
    case 'm': return `folded (${v} ${v === 1 ? 'fold' : 'folds'}, ${pct(c.ratio ?? 0)} of its mesh's area)`;
    case 'f': return `smallest angle ${num(v * 180 / Math.PI)} deg, under ${num(l * 180 / Math.PI)}`;
    case 'g': return `longest edge ${num(v)} mm, past ${num(l)}`;
    case 'h': return `${v} triangles, past ${l}`;
    case 'l': return `${v} degenerate ${v === 1 ? 'triangle' : 'triangles'}`;
    case 'i': return 'self-intersecting';
  }
}

/**
 * A result judged by a target (tessellateScene's `target`): each face classed by its record (classifyAll), the faces
 * in error withheld (their triangles left out, their ranges kept with none). Each face in error gets an error and
 * each face warned of a warning of its own, but for (f) and (g) (smallest angles and longest edges, warned of on most
 * faces of most meshes: counted in the part's warning alone), its source the face (`format`'s id), saying why and
 * whose mesh it is (TessellationResult.meshedBy, else `backend`) and, where the fallback meshed a withheld face too,
 * how its mesh fails; and the part a warning counting the faces withheld and warned of by criterion. The backend's
 * own errors that faces failed to mesh leave out the faces judged here (one diagnostic per face: a face without
 * triangles is in error under every target). The records stay the meshes' as judged, the withheld faces' included.
 */
export function judgeByTarget(r: TessellationResult, target: Target, ctx: { linearDeflection: number;
  angularDeflection: number; backend?: string; format?: string }): { result: TessellationResult; withheld: number[];
  diagnostics: Diagnostic[] } {
  if (!r.records) return { result: r, withheld: [], diagnostics: [] };
  const { faces } = classifyAll(r.records, target, ctx);
  const errors = faces.filter((f) => f.overall === 'error'), warned = faces.filter((f) => f.overall === 'warn');
  // Faces past each criterion at `cls`, in words with their count; those counted here alone (SUMMARY_ONLY) named.
  const tally = (list: typeof faces, cls: FaceClass) => CRITERIA.map((x) => {
    const ids = list.filter((f) => f.criteria[x].class === cls).map((f) => f.entityId).sort((p, q) => p - q);
    if (!ids.length) return '';
    const named = SUMMARY_ONLY.has(x) && cls === 'warn' ? `: ${ids.slice(0, SUMMARY_NAMED).map((i) => `#${i}`)
      .join(', ')}${ids.length > SUMMARY_NAMED ? `, ... (${ids.length - SUMMARY_NAMED} more)` : ''}` : '';
    return `${criterionWords(x, target, cls)} ${ids.length}${named}`;
  }).filter(Boolean).join('; ');
  const by = r.meshedBy, fromFallback = new Set(by?.faces ?? []);
  const who = (id: number) => (by ? (fromFallback.has(id) ? by.fallback : by.primary) : ctx.backend ?? 'the backend');
  const fe = r.fallbackErrors, also = new Map((fe?.faces ?? []).map((x) => [x.entityId, x.criteria]));
  const format = ctx.format ?? 'step';
  const diagnostics: Diagnostic[] = [];
  for (const f of [...errors, ...warned].sort((a, b) => a.entityId - b.entityId)) {
    const err = f.overall === 'error', cls = err ? 'error' : 'warn', w = who(f.entityId);
    const theirs = err ? also.get(f.entityId) : undefined;
    // A face without triangles: that alone (its other criteria follow from it), and who didn't mesh it.
    if (err && f.criteria.k.class === 'error' && !(f.criteria.k.value! > 0)) {
      const names = fe && theirs?.includes('k') ? [w, fe.by] : w.includes('+') ? w.split('+') : [w];
      const rest = theirs?.filter((x) => x !== 'k') ?? [];
      diagnostics.push({ severity: 'error', source: { format, id: f.entityId },
        message: `face #${f.entityId}: no triangles (${names.length > 1 ? `neither ${names.join(' nor ')} meshed it`
          : `${names[0]} didn't mesh it`})` + (theirs && !theirs.includes('k') && rest.length
          ? `; the fallback's (${fe!.by}) mesh of it is in error too (${rest.map((x) => criterionWords(x, target))
            .join(', ')})` : '') });
      continue;
    }
    const why = CRITERIA.filter((x) => f.criteria[x].class === cls && (err || !SUMMARY_ONLY.has(x)))
      .map((x) => reason(x, f.criteria[x], w));
    if (!why.length) continue;
    diagnostics.push({ severity: err ? 'error' : 'warning', source: { format, id: f.entityId },
      message: `face #${f.entityId}: ${why.join('; ')} (${w}'s mesh; ${err ? 'an error' : 'a warning'} under the `
        + `${target.name} target's limits${err ? ', so withheld' : ''})` + (theirs ? `; the fallback's (${fe!.by}) `
        + `mesh of it is in error too (${theirs.map((x) => criterionWords(x, target)).join(', ')})` : '') });
  }
  const withheld = errors.map((f) => f.entityId).sort((a, b) => a - b);
  if (errors.length || warned.length) {
    const n = errors.length, m = warned.length, under = `under the ${target.name} target's limits`;
    diagnostics.push({ severity: 'warning', message: [n ? `${n} ${n === 1 ? 'face' : 'faces'} withheld as `
      + `${n === 1 ? 'an error' : 'errors'} ${under} (${tally(errors, 'error')})` : '', m ? `${m} `
      + `${m === 1 ? 'face' : 'faces'} warned of ${under} (${tally(warned, 'warn')})` : ''].filter(Boolean)
      .join('; ') });
  }
  const said = new Set(diagnostics.flatMap((d) => (d.source ? [d.source.id as number] : [])));
  const failed = new Set<number>();
  r.records.entityId.forEach((id, k) => { if (r.records!.triangles[k] === 0) failed.add(id); });
  const own = withoutJudged(r.diagnostics, said, failed);
  if (own !== r.diagnostics) r = { ...r, diagnostics: own };
  if (!withheld.length) return { result: r, withheld, diagnostics };
  const out = new Set(withheld);
  const kept: number[] = [];
  const ranges = r.faces.map((f) => {
    const start = kept.length;
    if (f.entityId === null || !out.has(f.entityId)) for (let t = f.start; t < f.start + f.count; t++) {
      kept.push(r.indices[t]!);
    }
    return { entityId: f.entityId, start, count: kept.length - start };
  });
  return { result: { ...r, indices: Uint32Array.from(kept), faces: ranges }, withheld, diagnostics };
}

const FAILED = /^(\d+) faces failed to mesh(?:: ((?:#\d+(?:, )?)*)(, \.\.\.)?)?$/;

/**
 * A backend's "N faces failed to mesh" errors (fill.ts's failedMessage, or a count alone) less the faces `said`, which
 * the judge gives a diagnostic of their own: dropped where every face they count is, else counting and naming the
 * rest. `failed` is the faces without triangles by the records, for the faces a message counts but doesn't name.
 * The same array where nothing changes.
 */
function withoutJudged(ds: Diagnostic[], said: ReadonlySet<number>, failed: ReadonlySet<number>): Diagnostic[] {
  let changed = false;
  const out: Diagnostic[] = [];
  for (const d of ds) {
    const m = d.severity === 'error' ? FAILED.exec(d.message) : null;
    if (!m) { out.push(d); continue; }
    const named = [...(m[2] ?? '').matchAll(/#(\d+)/g)].map((x) => Number(x[1]));
    const all = new Set(named.length === Number(m[1]) ? named : [...named, ...failed]);
    const rest = [...all].filter((id) => !said.has(id));
    const n = rest.length + Math.max(0, Number(m[1]) - all.size);
    changed = true;
    if (n === 0) continue;
    const list = rest.length ? `: ${rest.slice(0, 10).map((i) => `#${i}`).join(', ')}${n > 10 ? ', ...' : ''}` : '';
    out.push({ ...d, message: `${n} faces failed to mesh${list}` });
  }
  return changed ? out : ds;
}

/** How many shells use each face, by its id (faces with no id or in no shell left out). */
export function faceUses(d: BrepData): Map<number, number> {
  const out = new Map<number, number>();
  for (const f of d.faceUse.face) {
    const id = d.face.id[f]!;
    if (id) out.set(id, (out.get(id) ?? 0) + 1);
  }
  return out;
}

/**
 * Tessellate a scene's B-rep parts, `concurrency` at a time; their meshes added as levels. Requests carry each part's
 * B-rep model (`cad-brep`): a backend that reads another format goes behind a tessellator that writes it (step-export's
 * StepTessellator, for STEP); one that takes none of them meshes nothing, with an error saying so.
 */
export async function tessellateScene(scene: Scene, tess: Tessellator,
  opts: TessellateOptions = {}): Promise<TessellateResult> {
  const { linearDeflection, angularDeflection, edgeAngularDeflection } = meshDeflections(opts);
  const target = opts.target === undefined ? undefined : resolveTarget(opts.target);
  const minAngle = opts.minAngle ?? target?.meshing.minAngle;
  const records = opts.records || !!target;
  const m = target?.meshing;
  const limits = m ? { ...(m.maxEdge !== undefined ? { maxEdge: m.maxEdge } : {}),
    ...(m.elementaryStretchCap !== undefined ? { elementaryStretchCap: m.elementaryStretchCap } : {}),
    ...(m.elementaryWidthSize !== undefined ? { elementaryWidthSize: m.elementaryWidthSize } : {}),
    ...(m.freeFormStretchCap !== undefined ? { freeFormStretchCap: m.freeFormStretchCap } : {}),
    ...(m.elementaryStretchBudget !== undefined ? { elementaryStretchBudget: m.elementaryStretchBudget } : {}),
    ...(m.freeFormStretchBudget !== undefined ? { freeFormStretchBudget: m.freeFormStretchBudget } : {}),
    ...(m.flipShape !== undefined ? { flipShape: m.flipShape } : {}), target } : {};
  const breps = (opts.parts ?? scene.parts.map((_, i) => i)).filter((i) => !!scene.parts[i]?.brep);
  const takes = tess.info.formats.includes('cad-brep');
  const todo = takes ? breps : [];
  const perPart: Diagnostic[][] = todo.map(() => []);
  const found: (Mesh | undefined)[] = [];
  // Which backend made each part's result: the tessellator, or the one a result names.
  const madeBy: string[] = [];
  const recordsOf: (FaceRecords | undefined)[] = [];
  const withheldOf: (number[] | undefined)[] = [];
  // (A result may name another: FallbackTessellator's say which of its backends made them.)
  const backend = `${tess.info.name} ${tess.info.version}`;
  let done = 0;
  let next = 0;
  const join = opts.join ?? true, fill = opts.fill ?? true;
  // A part's request (also what 'cached' asks the tessellator about before dispatch).
  const requestOf = (part: Part & { brep: Brep }): TessellationRequest => ({
    format: 'cad-brep', data: new Uint8Array(part.brep.model.buffer), origin: part.origin,
    linearDeflection, angularDeflection, edgeAngularDeflection, ...(minAngle !== undefined ? { minAngle } : {}),
    ...limits, ...(opts.memoryBudget !== undefined ? { memoryBudget: opts.memoryBudget } : {}),
    ...(part.brep.analysis ? { analysis: new Uint8Array(part.brep.analysis.buffer) } : {}),
    edges: join || fill || opts.edges,
    ...(((opts.measures ?? true) && !part.measures) || records ? { measures: true } : {}),
    ...(records ? { records: true } : {}),
  });
  const one = async (k: number) => {
    const i = todo[k]!;
    const part = scene.parts[i]!;
    if (!part.brep) return;
    const brep = part.brep;
    const diagnostics = perPart[k]!;
    const source = part.sources[0];
    let mesh: Mesh | undefined;
    let by = backend;
    const measure = (opts.measures ?? true) && !part.measures;
    try {
      let r = await tess.tessellate(requestOf(part as Part & { brep: Brep }));
      // (A tessellator that didn't measure them, run on this thread: measured here, before the join.)
      if (records && !r.records) r = { ...r, records: faceRecords({ linearDeflection,
        ...(minAngle !== undefined ? { minAngle } : {}) }, r, brep.model) };
      if (join) r = joinResult(brep.model, r, linearDeflection);
      if (fill) r = fillResult(brep.model, r, linearDeflection, { byTolerance: opts.fillTolerance ?? true });
      if (opts.orient ?? true) r = orientResult(brep.model, r, linearDeflection, shellsOriented(brep.analysis)
        ? { backend: r.backend ?? backend } : undefined);
      if ((join || fill) && !opts.edges) { r = { ...r }; delete r.edges; delete r.edgePositions; }
      by = r.backend ?? backend;
      if (records) recordsOf[k] = r.records;
      if (target && r.records) {
        const judged = judgeByTarget(r, target, { linearDeflection, angularDeflection, backend: tess.info.name,
          ...(source ? { format: source.format } : {}) });
        r = judged.result;
        withheldOf[k] = judged.withheld;
        // (A face's own diagnostics keep the face as their source; the part's summary takes the part's.)
        for (const d of judged.diagnostics) diagnostics.push(source && !d.source ? { ...d, source } : d);
      }
      for (const d of r.diagnostics) diagnostics.push(source && !d.source ? { ...d, source } : d);
      // The model's wireframe curves and points the result left out: no mesh of them, so the viewer and every export
      // lack them (a backend that meshes faces alone; FallbackTessellator asks its fallback for them first).
      const lacking = missingWires(brep.model, r);
      if (!noneMissing(lacking)) diagnostics.push({ severity: 'warning', message: `${describeWires(lacking)} not `
        + `meshed by ${tess.info.name} (left out of its result)`, ...(source ? { source } : {}) });
      // (Kept at once, so `onPart` sees them.)
      if (measure && (r.measures?.length || r.oracle?.length)) {
        const uses = faceUses(brep.model);
        const faces = new Map<number, FaceMeasures>();
        const add = (id: number, m: { area: number; perimeter: number; valid: boolean }) => {
          const n = uses.get(id) ?? 1;
          faces.set(id, { area: m.area, perimeter: m.perimeter, valid: m.valid, ...(n > 1 ? { uses: n } : {}) });
        };
        for (const x of r.measures ?? []) add(x.entityId, x);
        let replaced = 0;
        if (opts.oracle ?? true) for (const o of r.oracle ?? []) {
          const m = faces.get(o.entityId);
          // (An area without an error estimate is one the oracle trusts at its own level, ORACLE_RELATIVE.)
          const sure = o.error === undefined || o.error <= ORACLE_REPLACE * o.area;
          const keep = m && m.valid && Number.isFinite(m.area)
            && (!sure || Math.abs(m.area - o.area) <= ORACLE_DISAGREE * o.area);
          if (!keep) {
            // (A face the backend didn't measure isn't a disagreement.)
            if (m) replaced++;
            add(o.entityId, { area: o.area, perimeter: o.perimeter, valid: true });
          }
          // The oracle's area with its error, for users, whichever area is kept.
          if (Number.isFinite(o.error)) faces.get(o.entityId)!.oracle = { area: o.area, error: o.error! };
        }
        part.measures = { by: replaced ? `${by}, the area oracle's for ${replaced} ${replaced === 1 ? 'face' : 'faces'}`
          : by, faces };
        if (replaced) diagnostics.push({ severity: 'warning', message: `${replaced} ${replaced === 1 ? 'face\'s'
          : 'faces\''} measured area replaced by the area oracle's (the backend's more than ${100 * ORACLE_DISAGREE}% `
          + 'off, or unsound)', ...(source ? { source } : {}) });
      }
      if (r.indices.length || r.positions.length || r.curves?.length || r.points?.length) mesh = toMesh(r);
      if (mesh && (opts.dropDegenerate ?? true)) {
        const d = dropDegenerate(mesh);
        mesh = d.mesh;
        if (d.dropped) {
          diagnostics.push({ severity: 'info', message: degenerateMessage(d.dropped), ...(source ? { source } : {}) });
        }
      }
      if (mesh && (opts.orient ?? true)) {
        const o = orientShells(mesh);
        mesh = o.mesh;
        if (o.turned) {
          const n = o.turned;
          diagnostics.push({ severity: 'warning',
            message: `${n} closed ${n === 1 ? 'shell' : 'shells'} turned over (inside out, and inside no other shell)`,
            ...(source ? { source } : {}) });
        }
      }
      // (Under a target whose (a) only warns, rendering's, the mesh's open edges and its other defects are warnings.)
      const warnOnly = !!target && target.levels.a.error === undefined;
      if (mesh && (opts.manifold ?? true)) {
        const all = shellDefects(brep.model, mesh), openSaid = openEdgesCount(diagnostics) > 0;
        const x = reported(all, openSaid);
        if (!shellsManifold(x)) {
          diagnostics.push({ severity: warnOnly ? 'warning' : 'error', message: notManifoldMessage(x),
            ...(source ? { source } : {}) });
        }
        // The faces and mesh edges at a defect, the open ones the open-edge diagnostic counts included.
        const faces = [...x.faces.map(([f]) => f), ...(openSaid ? all.facesBy.open.map(([f]) => f) : [])];
        const ends = [...x.edges.flatMap((e) => e.ends), ...(openSaid || x.open ? all.openEnds : [])];
        if (faces.length) mesh = { ...mesh, defectFaces: [...new Set(faces)],
          ...(ends.length ? { defectEdgePositions: Float32Array.from(ends) } : {}) };
      }
      if (warnOnly) {
        for (let k = 0; k < diagnostics.length; k++) {
          const d = diagnostics[k]!;
          if (d.severity === 'error' && openEdgesCount([d])) diagnostics[k] = { ...d, severity: 'warning' };
        }
      }
    } catch (e) {
      diagnostics.push({ severity: 'error', message: `tessellation failed: ${(e as Error).message}`,
        ...(source ? { source } : {}) });
    }
    // Faces meshed short of or over their area (by the part's measures): errors, as faces that fail to mesh are.
    // (Faces without triangles are the backend's to say.)
    if (mesh && part.measures) {
      const off = [...faceFailures(mesh, { measured: { measures: part.measures, deflection: linearDeflection } })]
        .filter(([, k]) => k === 'partly' || k === 'excess').map(([id]) => id).sort((a, b) => a - b);
      if (off.length) diagnostics.push({ severity: 'error', message: areaMessage(off), ...(source ? { source } : {}) });
    }
    if (opts.outlines) mesh = outlined({ ...part, brep }, mesh, linearDeflection, edgeAngularDeflection,
      diagnostics, source, part.measures);
    const box = mesh && meshBox(mesh);
    if (box) mesh!.box = box;
    found[k] = mesh;
    madeBy[k] = by;
    opts.onPart?.(i, mesh, ++done, todo.length);
  };
  const held = opts.order === 'cached' && tess.holds ? await Promise.all(todo.map((i) => {
    const part = scene.parts[i]!;
    return part.brep ? tess.holds!(requestOf(part as Part & { brep: Brep })).catch(() => false) : false;
  })) : undefined;
  const order = dispatchOrder(todo.map((i) => scene.parts[i]!.brep?.model.buffer.byteLength ?? 0), opts.order, held);
  const lane = async () => { while (next < todo.length) await one(order[next++]!); };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(opts.concurrency ?? 1, todo.length)) }, lane));
  // Both in part order, whatever order the parts finished in. Each mesh a level of its part; a part that failed loses
  // an earlier level of the same backend and settings (it would stand for this run's).
  const meshes = new Map<number, Mesh>();
  todo.forEach((i, k) => {
    const part = scene.parts[i]!;
    const lod = { from: 'tessellated' as const, linearDeflection, angularDeflection, edgeAngularDeflection,
      ...(minAngle !== undefined ? { minAngle } : {}), backend: madeBy[k]!,
      ...(target ? { target: target.name } : {}), ...(recordsOf[k] ? { records: recordsOf[k] } : {}),
      ...(withheldOf[k]?.length ? { withheld: withheldOf[k] } : {}) };
    if (found[k]) {
      meshes.set(i, found[k]);
      addLod(part, { mesh: found[k], ...lod });
    } else part.lods = part.lods.filter((l) => !(l.from === 'tessellated' && l.backend === madeBy[k] &&
      l.linearDeflection === linearDeflection && l.angularDeflection === angularDeflection &&
      l.edgeAngularDeflection === edgeAngularDeflection && l.minAngle === minAngle && l.target === target?.name));
  });
  // The model's sphere again from the meshes alone, which can shrink an estimate (decision 3); a file's kept.
  if (scene.bounds?.from !== 'source') scene.bounds = sceneBounds(scene, { meshesOnly: true }) ?? scene.bounds;
  const refused: Diagnostic[] = takes || !breps.length ? [] : [{ severity: 'error', message: `${breps.length} B-rep `
    + `${breps.length === 1 ? 'part' : 'parts'} not meshed: the backend (${backend}) takes ${tess.info.formats
      .join(', ')}, not B-rep models (cad-brep)` }];
  return { meshes, diagnostics: [...refused, ...perPart.flat()] };
}
