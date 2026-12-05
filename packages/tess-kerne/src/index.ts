// tess-kerne's tessellator: our own (native/include/tess_kerne/part.h) behind cad-scene's Tessellator interface,
// the WebAssembly module (dist/tess_kerne.wasm, build.sh's `module`) loaded by `init`. It takes B-rep models
// (`cad-brep`) only, meshes every face whose surface cad-geom supports (all but the curve-swept and fixed-reference
// swept surfaces) and reports the rest as faces that failed to mesh; a geometric set's surface items are faces over
// their natural extent. Faces sharing an edge share its points exactly, so the result is closed wherever the model
// is. The module's C API is native/src/tess_kerne_api.cpp.

import type { EdgeKind, TessellationProgress, TessellationRequest, TessellationResult, Tessellator, TessellatorInfo }
  from '@ncotb/cad-scene';
import { edgeAngle, openEdgesDiagnostic, oracleMeasures, sha256 } from '@ncotb/cad-scene';
import { CAUSES_HEAD, KEPT_HEAD } from './causes.ts';

/** The module's C API version this layer speaks (tc_api_version). */
const API_VERSION = 25;

/**
 * With countInsertions, an info diagnostic of this head then `<kind> <n>` for each of INSERTED_KINDS inserted, joined
 * by ", ": the meshed faces' Steiner points by what queued the triangle each broke (part.h's FaceMesh::inserted).
 */
export const INSERTED_HEAD = 'points inserted, by what queued their triangle: ';
export const INSERTED_KINDS = ['size', 'thinness', 'refused (no kind)', 'deviation in closed form', 'deviation sampled',
  'deviation bounded', 'deviation near a pole', 'a normal against the facet', 'normals apart', 'refused (other kind)',
  'kept from the last mesh'];
/**
 * With countRounds, an info diagnostic of this head then the part's rounds of splitting edges and meshing their faces
 * again (part.h's PartMesher::rounds; PartOptions::maxSplitRounds the most).
 */
export const ROUNDS_HEAD = 'split rounds: ';
/**
 * With listPoles, an info diagnostic of this head then a JSON array of every face's poles and apexes as tess-kerne's
 * closed surface has them (the ones its turned-over check exempts corners at), 5 numbers each: face id, cad-geom's
 * Singularity kind, x, y, z (the part's coordinates, not minus the origin).
 */
export const POLES_HEAD = 'poles (face id, kind, x, y, z): ';
/**
 * With countExpected, an info diagnostic of this head then a JSON array of each face's triangles as its own size
 * metric expects them (part.h's FaceMesh::expectedTriangles: the integral of sqrt(det M) of the criteria's graded
 * grid over its mesh in (u, v), over sqrt(3) / 4) beside its mesh's, 3 numbers each: face id, expected, meshed (its
 * mesher's and its pole fans' triangles; 0 for a face failed after meshing, at its point cap or turned). Every face
 * its mesher meshed is there, failed after or not.
 */
export const EXPECTED_HEAD = 'expected triangles (face id, expected, meshed): ';
/** The workspace's version (package.json's; a test checks they agree). */
export const VERSION = '0.4.1';
/** PartOptions::elementaryStretchBudget's and freeFormStretchBudget's default, expected triangles. */
export const STRETCH_BUDGET = 200_000;

/**
 * The warning for free-form face `id`, which PartOptions::freeFormStretchBudget left its own stretch: its capped
 * metric expected `expected` triangles, past `budget`. Written for the user, who chooses: defeature it, or raise the
 * budget for a slow, heavy tessellation.
 */
export function overBudgetMessage(id: number, expected: number, budget: number): string {
  const n = (x: number) => Math.round(x).toLocaleString('en-US');
  return `face #${id}: meshed with long, thin triangles, as an even mesh of it would take about ${n(expected)} `
    + `triangles, past the free-form budget of ${n(budget)} (freeFormStretchBudget); it will likely miss the smallest `
    + 'angle. A screw thread, say: defeature it, or raise the budget for a slow, heavy tessellation';
}
/**
 * The warning for the faces stopped at a point cap PartOptions::memoryBudget (`budget` bytes) lowered: ids, and each
 * one's cap from and to. Written for the user: such a face is coarser than asked.
 */
export function memoryCappedMessage(ids: number[], from: number[], to: number[], budget: number): string {
  const n = (x: number) => Math.round(x).toLocaleString('en-US');
  const gb = `${(budget / 2 ** 30).toFixed(2)} GiB`;
  return `${ids.length} ${ids.length === 1 ? 'face' : 'faces'} whose point cap was lowered to fit the part's memory `
    + `budget (${gb}, memoryBudget), refined only to it: ${ids.map((id, i) => `#${id} (${n(to[i]!)} triangles, `
    + `not ${n(from[i]!)})`).join(', ')}. Defeature them, mesh at a lower stretch cap, or raise the budget where `
    + 'there is the memory';
}
/** result.h's Status, by code. */
const STATUS = ['ok', 'unsupported', 'outOfDomain', 'singular', 'noConvergence', 'invalidModel'];
/** tess_kerne_api.cpp's edge kinds, by code. */
const KINDS: EdgeKind[] = ['shared', 'seam', 'free'];

type Fn = (...args: number[]) => number;
/**
 * The backend's progress (part.h's PartProgress: its phase, and each face as its meshing starts and as a long one
 * goes) to `onProgress`, at most one report every `everyMs` (a part of 60,000 faces would otherwise post as many
 * messages): a face's own repeats as it goes report it once it has run that long, so a timeout names the face it
 * stopped in.
 */
export function progressReporter(onProgress: (p: TessellationProgress) => void, everyMs = 100,
  now: () => number = () => performance.now()): ProgressHook {
  let last = -Infinity;
  return (phase, id, row, round, done, total) => {
    const t = now();
    if (t - last < everyMs) return;
    last = t;
    const faceId = id === 0 ? null : id;
    const face = `${faceId === null ? 'a face with no id' : `face #${faceId}`} (row ${row})`;
    const pass = round ? `split round ${round}` : 'first pass';
    const faces = { faceId, row, round, facesDone: done, facesTotal: total };
    switch (PHASES[phase]) {
      case 'surfaces': return onProgress({ message: `making surfaces: ${face}, ${done} of ${total} done`, ...faces });
      case 'edges': {
        const on = row >= 0 ? `a use on ${face}` : 'an edge';
        return onProgress({ message: `sampling edges: ${on}, ${done} of ${total} edges and uses done`,
          ...(row >= 0 ? { faceId, row } : {}), round });
      }
      case 'criteria': return onProgress({ message: `criteria: ${face}, ${done} of ${total} done`, ...faces });
      case 'splitting': return onProgress({ message: `${pass}: splitting ${total} edge spans`, round });
      case 'deviation': return onProgress({ message: `checking meshes' deviation: ${face}, ${done} of ${total} faces `
        + 'done', ...faces });
      default: return onProgress({ message: `${face}, ${pass}, ${done} of ${total} faces done`, ...faces });
    }
  };
}

/** tess_kerne_api.cpp's js_progress: PartProgress's phase (PHASES), the face's id and row, round, done, total. */
type ProgressHook = (phase: number, id: number, row: number, round: number, done: number, total: number) => void;
/** part.h's PartProgress::Phase, in order. */
const PHASES = ['surfaces', 'edges', 'criteria', 'meshing', 'splitting', 'deviation'] as const;

/** The module's exports (tess_kerne_api.cpp's functions, each with a leading underscore). */
interface KerneExports {
  HEAPU8: Uint8Array;
  HEAPU32: Uint32Array;
  HEAPF32: Float32Array;
  HEAPF64: Float64Array;
  UTF8ToString(p: number): string;
  _malloc(n: number): number;
  _free(p: number): void;
  _tc_api_version: Fn;
  _tc_tessellate: Fn;
  _tc_set_project: Fn;
  _tc_set_check_deviation: Fn;
  _tc_set_count_insertions: Fn;
  _tc_set_count_angles: Fn;
  _tc_set_list_poles: Fn;
  _tc_set_give_projections: Fn;
  _tc_set_count_expected: Fn;
  _tc_set_fail_capped: Fn;
  _tc_set_develop: Fn;
  _tc_set_area_balance: Fn;
  _tc_set_thin_tilt_limit: Fn;
  _tc_set_collapse_needles: Fn;
  _tc_set_fan_under_tolerance: Fn;
  _tc_set_mesh_curls: Fn;
  _tc_set_fail_turned_over: Fn;
  _tc_set_keep_defects: Fn;
  _tc_set_fail_folded_fans: Fn;
  _tc_set_fan_rules: Fn;
  _tc_set_analysis: Fn;
  _tc_set_max_points: Fn;
  _tc_set_cap: Fn;
  _tc_set_min_angle: Fn;
  _tc_set_max_edge: Fn;
  _tc_set_elementary_stretch_cap: Fn;
  _tc_set_elementary_width_size: Fn;
  _tc_set_free_form_stretch_cap: Fn;
  _tc_set_stretch_budgets: Fn;
  _tc_set_memory_budget: Fn;
  _tc_set_flip_shape: Fn;
  _tc_set_edge_angle: Fn;
  _tc_part_size: Fn;
  _tc_expected_counts: Fn;
  _tc_expected_out: Fn;
  _tc_num_reported: Fn;
  _tc_num_projections: Fn;
  _tc_projections: Fn;
  _tc_reported: Fn;
  /** Set for a call: tess_kerne_api.cpp's progress (js_progress, progressReporter's). */
  tcProgress?: ProgressHook;
  _tc_num_vertices: Fn;
  _tc_positions: Fn;
  _tc_normals: Fn;
  _tc_num_indices: Fn;
  _tc_indices: Fn;
  _tc_num_faces: Fn;
  _tc_faces: Fn;
  _tc_num_edges: Fn;
  _tc_edges: Fn;
  _tc_edge_angles: Fn;
  _tc_num_edge_points: Fn;
  _tc_edge_positions: Fn;
  _tc_num_curves: Fn;
  _tc_curves: Fn;
  _tc_num_curve_points: Fn;
  _tc_curve_positions: Fn;
  _tc_num_points: Fn;
  _tc_points: Fn;
  _tc_point_ids: Fn;
  _tc_diag: Fn;
  _tc_free: Fn;
}

/** Emscripten's module factory: the default export of the JavaScript glue built with the module. */
export type KerneFactory = (moduleArg: {
  instantiateWasm: (imports: WebAssembly.Imports, done: (i: WebAssembly.Instance) => void) => object;
  print: (text: string) => void;
  printErr: (text: string) => void;
}) => Promise<unknown>;

export interface KerneInitOptions {
  /** The Emscripten glue: its factory (the .mjs's default export), or its URL. Default dist/tess_kerne.mjs. */
  glue?: KerneFactory | URL | string;
  /** The module: its bytes, its URL, or compiled (then `version` is required). Default dist/tess_kerne.wasm. */
  wasm?: BufferSource | URL | string | WebAssembly.Module;
  /** Names the build in `info.version` in place of the module's hash; required with a compiled module. */
  version?: string;
  /**
   * Uses without p-curves given one projected from their edge's 3D curve (part.h's PartOptions::projectMissingPcurves;
   * default true), else placed by inversion: for comparing the two, and tests.
   */
  projectMissingPcurves?: boolean;
  /**
   * Check each face's deviation after the rounds: a face whose mesh is farther from its surface than the larger of the
   * linear deflection and the face's tolerance fails (part.h's PartOptions::checkDeviation: its refused triangles'
   * points inverted onto its surface), going the failed faces' way (a fallback, where configured), or is kept with
   * its defect (keepDefects); default true, false never checked.
   */
  checkDeviation?: boolean;
  /**
   * Count the mesher's insertions by what queued them, said in an info diagnostic (INSERTED_HEAD; part.h's
   * PartOptions::countInsertions): the same mesh, up to 2 x the time; default false.
   */
  countInsertions?: boolean;
  /**
   * Count each face's triangles whose smallest angle in the metric is under minAngle (part.h's
   * PartOptions::countAngles): an info diagnostic of their totals, the per-face rows in the module's diagnostics
   * (tc_diag's "thin"); the same mesh; default false.
   */
  countAngles?: boolean;
  /** Say the part's split rounds in an info diagnostic (ROUNDS_HEAD); the same mesh; default false. */
  countRounds?: boolean;
  /** List every face's poles in an info diagnostic (POLES_HEAD); the same mesh; default false. */
  listPoles?: boolean;
  /** Give each meshed face's expected triangles in an info diagnostic (EXPECTED_HEAD); the same mesh; default false. */
  countExpected?: boolean;
  /**
   * Fail a face whose refinement reached its point cap (part.h's PartOptions::failCapped), and one with a triangle
   * turned against its surface (failTurnedOver); default true each. False keeps them as meshed, for measuring.
   */
  failCapped?: boolean;
  failTurnedOver?: boolean;
  /**
   * Mesh each face's first triangulation in the plane its domain develops to (part.h's PartOptions::develop: a
   * cone's exact development, another face's mean first fundamental form); default true. False meshes in (u, v), for
   * comparing the two, and tests.
   */
  develop?: boolean;
  /**
   * The most a face's mesh area may gain or lose from its boundary's chords, a fraction of its area (part.h's
   * PartOptions::areaBalance: a face narrower than its chords' sag, past it, has the spans whose slivers point its
   * way split, matched on its other side); default 0.02, 0 for no limit.
   */
  areaBalance?: number;
  /**
   * How far over its patch a face's mesh may be (its triangles' 3D area over their (u, v) area times |S_u x S_v|, less
   * 1) before it's meshed again with its triangles thinner than the refinement floor held to the angle too (part.h's
   * PartOptions::thinTiltLimit: their facets, waived, tilt by up to the angle and add area); default 0.02, 0 for never.
   */
  thinTiltLimit?: number;
  /**
   * Collapse each face's needles once meshed (part.h's PartOptions::collapseNeedles: thinner than the refinement
   * floor, the corners' normals agreeing, the facet against all three); default true.
   */
  collapseNeedles?: boolean;
  /**
   * Fan a face smaller than the part's tolerance (one loop, its samples within it of each other) from its boundary's
   * own samples rather than mesh it, so the part stays watertight (part.h's PartOptions::fanUnderTolerance), said in a
   * warning; default true. False meshes it as any face.
   */
  fanUnderTolerance?: boolean;
  /**
   * Mesh a face whose loop crosses itself in 3D, two of its edges' curves meeting within the part's tolerance and the
   * loop curling round inside itself, as its two loops, the curl covered twice as the model gives it, watertight
   * (part.h's PartOptions::meshCurls), said in a warning; default true. False leaves such a face failed.
   */
  meshCurls?: boolean;
  /**
   * Keep a face whose defect is small rather than fail it (part.h's PartOptions::keepDefects: a few triangles turned,
   * a little past its deflection, at its point cap), the defect said in a warning (KEPT_HEAD); default true.
   */
  keepDefects?: boolean;
  /**
   * Fail a face whose pole's fan folds over itself, its output welded at shipped positions not manifold there
   * (part.h's PartOptions::failFoldedFans); default true. False keeps them as meshed, for measuring.
   */
  failFoldedFans?: boolean;
  /**
   * The rules against such folds (part.h's PartOptions::consistentFans, apexCorners); default true each. False, for
   * tests and measuring, leaves a pole's fans as their normals choose them, or an apex's needle corners in.
   */
  consistentFans?: boolean;
  apexCorners?: boolean;
  /**
   * Steiner points per face at most (part.h's PartOptions::maxPointsPerFace), in place of each face's cap below: a
   * refinement that reaches it stops there, the face failed (failCapped). For tests and tuning; default none.
   */
  maxPointsPerFace?: number;
  /**
   * Each face's point cap (part.h's PartOptions::capFloor, capMultiple, capCeiling): max(capFloor, capMultiple x the
   * triangles its size metric expects over its domain) triangles, at most capCeiling. Defaults 200,000, 64 and 10M;
   * a phone's or tablet's host passes a ceiling of 2M.
   */
  capFloor?: number;
  capMultiple?: number;
  capCeiling?: number;
  /**
   * The smallest angle refinement aims for in each face's triangles, in radians (part.h's PartOptions::minAngle;
   * default 10 degrees, pi / 18; at most 30 degrees, more clamped; 0 none): the triangles' shape, which neither
   * deflection asks for. A request's minAngle (TessellationRequest) takes its place for that request.
   */
  minAngle?: number;
  /**
   * The longest a triangle's edge may be, as a fraction of each part's size (criteria.h's Deflections::maxEdge,
   * part_size.h's partSize: its box's diagonal, faces' surfaces included); 0 or absent: no limit. A request's maxEdge
   * takes its place for that request.
   */
  maxEdge?: number;
  /**
   * Elementary faces' size metric's stretch capped at this from their first meshing (part.h's PartOptions::
   * elementaryStretchCap); 0 or absent: none. A request's elementaryStretchCap takes its place for that request.
   */
  elementaryStretchCap?: number;
  /**
   * Elementary faces' size held to this times their width (part.h's PartOptions::elementaryWidthSize); 0 or absent:
   * none. A request's elementaryWidthSize takes its place for that request.
   */
  elementaryWidthSize?: number;
  /**
   * Free-form faces' size metric's stretch capped at this from their first meshing, their point cap then 8 x their
   * expected triangles (part.h's PartOptions::freeFormStretchCap); 0 or absent: none. A request's freeFormStretchCap
   * takes its place for that request.
   */
  freeFormStretchCap?: number;
  /**
   * Expected triangles past which an elementary face's stretch cap is raised (to at most 1.5) and a free-form face
   * keeps its own stretch, with a warning naming it (part.h's PartOptions::elementaryStretchBudget,
   * freeFormStretchBudget); absent: 200,000 each; 0: none. A request's take their place for that request.
   */
  elementaryStretchBudget?: number;
  freeFormStretchBudget?: number;
  /**
   * Each face's interior sides flipped where that lowers its facets' tilt off the surface, then raises their least
   * angle (part.h's PartOptions::flipShape); default false. A request's flipShape takes its place for that request.
   */
  flipShape?: boolean;
  /**
   * The part's memory budget in bytes, against which each face's point cap is lowered to fit what the part holds
   * and its meshing takes, with a warning naming the faces (part.h's PartOptions::memoryBudget); 0: none; absent: the
   * module's, WebAssembly's 4 GB less half a GB. Lower on phones. A request's memoryBudget takes its place for that
   * request.
   */
  memoryBudget?: number;
}

async function fetchBytes(url: URL): Promise<Uint8Array> {
  if (url.protocol === 'file:') return new Uint8Array(await (await import('node:fs/promises')).readFile(url));
  return new Uint8Array(await (await fetch(url)).arrayBuffer());
}

const toBytes = (b: BufferSource): Uint8Array => b instanceof Uint8Array ? b
  : ArrayBuffer.isView(b) ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength) : new Uint8Array(b);

/** The faces that failed, as every backend says it (cad-scene's failedMessage: the ids, at most 10). */
function failedMessage(ids: readonly number[], rows: number): string {
  const named = ids.filter((i) => i !== 0);
  return `${rows} faces failed to mesh${named.length ? ': ' : ''}${named.slice(0, 10).map((i) => `#${i}`).join(', ')}`
    + (named.length > 10 ? ', ...' : '');
}

export class KerneTessellator implements Tessellator {
  private project = true;
  private checkDeviation = true;
  private countInsertions = false;
  private countAngles = false;
  private countRounds = false;
  private listPoles = false;
  private countExpected = false;
  private failCapped = true;
  private develop = true;
  private areaBalance = -1;
  private thinTiltLimit = -1;
  private collapseNeedles = true;
  private fanUnderTolerance = true;
  private meshCurls = true;
  private failTurnedOver = true;
  private keepDefects = true;
  private failFoldedFans = true;
  private fanRules: [number, number] = [1, 1];
  private maxPoints = 0;
  private cap: [number, number, number] = [0, 0, 0];
  private minAngle = -1;
  private maxEdge = 0;
  private elementaryStretchCap = 0;
  private elementaryWidthSize = 0;
  private freeFormStretchCap = 0;
  private elementaryStretchBudget = STRETCH_BUDGET;
  private freeFormStretchBudget = STRETCH_BUDGET;
  /** The last configure's free-form budget, for its warnings. */
  private lastFreeFormBudget = STRETCH_BUDGET;
  private flipShape = false;
  private memoryBudget: number | undefined;
  readonly info: TessellatorInfo = {
    name: 'tess-kerne', version: VERSION, license: 'AGPL-3.0-only', formats: ['cad-brep'], supportsFaceIds: true,
    supportsEdges: true, supportsCurves: true, readsAnalysis: true,
  };
  private m: KerneExports | undefined;

  async init(opts: KerneInitOptions = {}): Promise<void> {
    const { glue, wasm, version } = opts;
    this.project = opts.projectMissingPcurves ?? true;
    this.checkDeviation = opts.checkDeviation ?? true;
    this.countInsertions = opts.countInsertions ?? false;
    this.countAngles = opts.countAngles ?? false;
    this.countRounds = opts.countRounds ?? false;
    this.listPoles = opts.listPoles ?? false;
    this.countExpected = opts.countExpected ?? false;
    this.failCapped = opts.failCapped ?? true;
    this.develop = opts.develop ?? true;
    this.areaBalance = opts.areaBalance ?? -1;
    this.thinTiltLimit = opts.thinTiltLimit ?? -1;
    this.collapseNeedles = opts.collapseNeedles ?? true;
    this.fanUnderTolerance = opts.fanUnderTolerance ?? true;
    this.meshCurls = opts.meshCurls ?? true;
    this.failTurnedOver = opts.failTurnedOver ?? true;
    this.keepDefects = opts.keepDefects ?? true;
    this.failFoldedFans = opts.failFoldedFans ?? true;
    this.fanRules = [opts.consistentFans ?? true ? 1 : 0, opts.apexCorners ?? true ? 1 : 0];
    this.maxPoints = opts.maxPointsPerFace ?? 0;
    this.cap = [opts.capFloor ?? 0, opts.capMultiple ?? 0, opts.capCeiling ?? 0];
    this.minAngle = opts.minAngle ?? -1;
    this.maxEdge = opts.maxEdge ?? 0;
    this.elementaryStretchCap = opts.elementaryStretchCap ?? 0;
    this.elementaryWidthSize = opts.elementaryWidthSize ?? 0;
    this.freeFormStretchCap = opts.freeFormStretchCap ?? 0;
    this.elementaryStretchBudget = opts.elementaryStretchBudget ?? STRETCH_BUDGET;
    this.freeFormStretchBudget = opts.freeFormStretchBudget ?? STRETCH_BUDGET;
    this.flipShape = opts.flipShape ?? false;
    this.memoryBudget = opts.memoryBudget;
    // (In its info, for a cache's key: a mesh made under one budget isn't another's.)
    if (opts.memoryBudget !== undefined) this.info.memoryBudget = opts.memoryBudget;
    else delete this.info.memoryBudget;
    if (wasm instanceof WebAssembly.Module && version === undefined) throw new TypeError(
      'tess-kerne: init({wasm}) with a compiled WebAssembly.Module needs a version, since it has no bytes to hash');
    const glueUrl = glue === undefined ? new URL('../dist/tess_kerne.mjs', import.meta.url).href : String(glue);
    const factory = typeof glue === 'function' ? glue : (await import(glueUrl)).default as KerneFactory;
    let bytes: Uint8Array | undefined, module: WebAssembly.Module;
    if (wasm instanceof WebAssembly.Module) {
      module = wasm;
    } else {
      bytes = wasm !== undefined && typeof wasm !== 'string' && !(wasm instanceof URL) ? toBytes(wasm)
        : await fetchBytes(wasm === undefined ? new URL('../dist/tess_kerne.wasm', import.meta.url) : new URL(wasm));
      module = await WebAssembly.compile(bytes as BufferSource);
    }
    let fail!: (e: unknown) => void;
    const failed = new Promise<never>((_, reject) => (fail = reject));
    const m = (await Promise.race([factory({
      instantiateWasm: (imports, done) => {
        WebAssembly.instantiate(module, imports).then(done, fail);
        return {};
      },
      print: () => {},
      printErr: () => {},
    }), failed])) as KerneExports;
    if (typeof m._tc_api_version !== 'function' || m._tc_api_version() !== API_VERSION) {
      throw new Error(`tess-kerne: the module's API isn't version ${API_VERSION}: rebuild it (packages/tess-kerne/`
        + 'build.sh module), with its glue from the same build');
    }
    // (The module's first 6 bytes of SHA-256 as hex, as kerne-smlib names its builds.)
    const id = version ?? (bytes ? Array.from((await sha256(bytes as BufferSource)).subarray(0, 6),
      (b) => b.toString(16).padStart(2, '0')).join('') : undefined);
    this.info.version = `${VERSION}${id ? `, wasm ${id}` : ''}`;
    this.m = m;
  }

  async tessellate(req: TessellationRequest, onProgress?: (p: TessellationProgress) => void):
    Promise<TessellationResult> {
    const m = this.m;
    if (!m) throw new Error('KerneTessellator: call init() first');
    if (req.format !== 'cad-brep') throw new Error(`KerneTessellator: format '${req.format}' isn't taken`);
    const origin = req.origin ?? [0, 0, 0];
    // (Pointers come back as signed 32-bit numbers: unsigned, as the module's memory may pass 2 GB.)
    const ptr = m._malloc(req.data.length) >>> 0;
    m.HEAPU8.set(req.data, ptr);
    const an = this.configure(req);
    let rc: number;
    m.tcProgress = onProgress ? progressReporter(onProgress) : undefined;
    try {
      // (Edges always, to judge the mesh by; left out of the result unless asked for.)
      rc = m._tc_tessellate(ptr, req.data.length, req.linearDeflection, req.angularDeflection, origin[0], origin[1],
        origin[2], 1);
    } finally {
      m._free(ptr);
      if (an) m._free(an);
      m._tc_set_analysis(0, 0);
      m.tcProgress = undefined;
    }
    const diag = JSON.parse(m.UTF8ToString(m._tc_diag() >>> 0)) as Record<string, unknown>;
    const diagnostics: TessellationResult['diagnostics'] = [];
    if (rc !== 0) {
      m._tc_free();
      diagnostics.push({ severity: 'error', message: `tess-kerne: ${String(diag.error)}` });
      return { origin, positions: new Float32Array(), indices: new Uint32Array(), faces: [], diagnostics };
    }
    const f32 = (p: number, n: number) => m.HEAPF32.slice((p >>> 0) >>> 2, ((p >>> 0) >>> 2) + n);
    const u32 = (p: number, n: number) => m.HEAPU32.slice((p >>> 0) >>> 2, ((p >>> 0) >>> 2) + n);
    const id = (x: number) => (x === 0 ? null : x);
    const nv = m._tc_num_vertices();
    const positions = f32(m._tc_positions(), nv * 3), normals = f32(m._tc_normals(), nv * 3);
    const indices = u32(m._tc_indices(), m._tc_num_indices());
    const fd = u32(m._tc_faces(), m._tc_num_faces() * 3);
    const faces: TessellationResult['faces'] = [];
    for (let i = 0; i < fd.length; i += 3) faces.push({ entityId: id(fd[i]!), start: fd[i + 1]!, count: fd[i + 2]! });
    const result: TessellationResult = { origin, positions, normals, indices, faces, diagnostics };
    // What the meshing measured of each meshed face, for its triage record (records.ts): 6 numbers each.
    const nr = m._tc_num_reported();
    if (nr) {
      const at = (m._tc_reported() >>> 0) >>> 3, x = m.HEAPF64.slice(at, at + 6 * nr);
      result.reported = [];
      for (let i = 0; i < nr; i++) result.reported.push({ entityId: x[6 * i]!, deviationCheck: x[6 * i + 1]!,
        deviation: x[6 * i + 2]!, normalCheck: x[6 * i + 3]!, normalAngle: x[6 * i + 4]!, expected: x[6 * i + 5]! });
    }
    // With measures, the area oracle's areas (cad-scene's oracleMeasures; this backend measures none of its own),
    // through the projections this mesh made of the uses without p-curves where it made them (tc_projections),
    // so the oracle needn't make them again; they aren't kept in the result.
    if (req.measures) {
      const n = m._tc_num_projections(), at = (m._tc_projections() >>> 0) >>> 3;
      result.oracle = oracleMeasures(req.data, req.analysis, n ? m.HEAPF64.slice(at, at + n) : undefined);
    }
    const ne = m._tc_num_edges();
    const ed = u32(m._tc_edges(), ne * 4), angles = f32(m._tc_edge_angles(), ne);
    const edgePositions = f32(m._tc_edge_positions(), m._tc_num_edge_points() * 3);
    const edges: NonNullable<TessellationResult['edges']> = [];
    for (let i = 0; i < ne; i++) {
      const e: NonNullable<TessellationResult['edges']>[number] = { entityId: id(ed[4 * i]!), start: ed[4 * i + 1]!,
        count: ed[4 * i + 2]!, kind: KINDS[ed[4 * i + 3]!]! };
      if (angles[i]! >= 0) e.dihedral = angles[i]!;
      edges.push(e);
    }
    if (req.edges) Object.assign(result, { edgePositions, edges });
    // Faces' meshes that miss each other along an edge they share (a face's corner off the edge's end, ...): an error
    // where they do, as OCCT's adapter says it, so the scene's join is tried and the records count them.
    const open = openEdgesDiagnostic(req.data, { positions, indices, faces, edges, edgePositions });
    if (open) diagnostics.push(open);
    // The model's loose items: curve items and wire bodies' edges as polylines, point items as points.
    const nc = m._tc_num_curves();
    if (nc) {
      const cd = u32(m._tc_curves(), nc * 3);
      result.curvePositions = f32(m._tc_curve_positions(), m._tc_num_curve_points() * 3);
      result.curves = [];
      for (let i = 0; i < cd.length; i += 3) result.curves.push({ entityId: id(cd[i]!), start: cd[i + 1]!,
        count: cd[i + 2]! });
    }
    const np = m._tc_num_points();
    if (np) {
      result.points = f32(m._tc_points(), np * 3);
      result.pointIds = Array.from(u32(m._tc_point_ids(), np), id);
    }
    m._tc_free();
    const list = (k: string) => (Array.isArray(diag[k]) ? diag[k] as number[] : []);
    const failedIds = list('failed');
    if (failedIds.length) {
      diagnostics.push({ severity: 'error', message: failedMessage(failedIds, failedIds.length) });
      // Why, per face: result.h's Status and the backend's cause (FaceMesh::cause).
      const by = new Map<string, number[]>(), st = list('failedStatus');
      const causes = Array.isArray(diag.failedCause) ? diag.failedCause as string[] : [];
      failedIds.forEach((id, i) => {
        const k = `${STATUS[st[i] ?? -1] ?? 'unknown'}: ${causes[i] ?? 'cause not given'}`;
        by.set(k, [...(by.get(k) ?? []), id]);
      });
      diagnostics.push({ severity: 'info', message: CAUSES_HEAD + [...by].map(([k, ids]) =>
        `${k} ${ids.length} (${ids.map((i) => `#${i}`).join(', ')})`)
        .join('; ') });
    }
    const note = (k: string, what: string) => {
      const ids = list(k);
      if (ids.length) diagnostics.push({ severity: 'warning', message: `${ids.length} faces ${what}` });
    };
    const refused = list('refused');
    if (refused.length) {
      // (By why, criteria.h's Refusal in order: [0] unused.)
      const by = list('refusedBy');
      const why = ['', 'deviation in closed form', 'deviation sampled', 'deviation bounded', 'deviation near a pole',
        'a normal against the facet', 'normals apart'];
      const reasons = why.map((w, k) => (k && by[k] ? `${w} ${by[k]}` : '')).filter(Boolean).join(', ');
      diagnostics.push({ severity: 'warning', message: `${refused.length} faces meshed with triangles their criteria `
        + `still refuse: ${Number(diag.refusedTriangles)} triangles, ${Number(diag.poleSlivers)} of them slivers in a `
        + `pole's fan${reasons ? `; by why: ${reasons}` : ''}` });
    }
    const inserted = list('inserted');
    if (this.countInsertions && inserted.length === INSERTED_KINDS.length) {
      diagnostics.push({ severity: 'info', message: INSERTED_HEAD + INSERTED_KINDS.map((k, i) => `${k} ${inserted[i]}`)
        .join(', ') });
    }
    // (Per face, 13 numbers: id, count, 6 bins by angle, boundary, frozen, floor, beside, exempt.)
    const thin = list('thin'), thinArea = list('thinArea');
    if (this.countAngles && thin.length) {
      const sum = (k: number) => thin.filter((_, i) => i % 13 === k).reduce((a, x) => a + x, 0);
      const bins = ['under 1', '1-2', '2-5', '5-8', '8-10', '10 and up'].map((b, k) => `${b} ${sum(2 + k)}`).join(', ');
      diagnostics.push({ severity: 'info', message: `${thin.length / 13} faces with triangles under the minimum angle: `
        + `${sum(1)} triangles (by degrees: ${bins}), ${+thinArea.reduce((a, x) => a + x, 0).toPrecision(4)} mm^2; `
        + `every corner on the boundary ${sum(8)}, an edge frozen ${sum(9)}, within the floor ${sum(10)}, refused `
        + `beside a segment within the size ${sum(11)}; exempt (the boundary's own angle, between two of its `
        + `segments) ${sum(12)}` });
    }
    const leftOut = list('curvesLeftOut'), unconverged = list('curvesUnconverged');
    if (leftOut.length) {
      diagnostics.push({ severity: 'warning', message: `${leftOut.length} wireframe curves left out, or a `
        + `composite's segments (unbounded, or not made): ${leftOut.map((i) => (i ? `#${i}` : 'no id')).join(', ')}` });
    }
    if (unconverged.length) {
      diagnostics.push({ severity: 'warning', message: `${unconverged.length} wireframe curves sampled past the `
        + `deflection where refinement ran out: ${unconverged.map((i) => (i ? `#${i}` : 'no id')).join(', ')}` });
    }
    note('unsplit', 'still wanting their edges split when the rounds ran out');
    if (this.countRounds && typeof diag.rounds === 'number') {
      diagnostics.push({ severity: 'info', message: `${ROUNDS_HEAD}${diag.rounds}` });
    }
    if (this.listPoles && Array.isArray(diag.poles)) {
      diagnostics.push({ severity: 'info', message: `${POLES_HEAD}${JSON.stringify(diag.poles)}` });
    }
    if (this.countExpected && Array.isArray(diag.expected)) {
      diagnostics.push({ severity: 'info', message: `${EXPECTED_HEAD}${JSON.stringify(diag.expected)}` });
    }
    // (Faces whose refinement asked for a pole ring's segment to be split, which a ring's never is: their triangles
    // there refused for good. With the rounds it asked in.)
    const blocked = list('ringBlocked'), blockedRounds = list('ringBlockedRounds');
    if (blocked.length) {
      diagnostics.push({ severity: 'warning', message: `${blocked.length} faces with refinement blocked by a fixed `
        + `ring segment: ${blocked.map((id, i) => `#${id} (${blockedRounds[i]} rounds)`).join(', ')}` });
    }
    // (Faces whose refinement asked for a split no edge, crease or ring segment takes: a bug, said.)
    // (PartOptions::freeFormStretchBudget: each face its own warning, for the user, who must choose.)
    const overBudget = list('overBudget'), overBudgetExpected = list('overBudgetExpected');
    overBudget.forEach((id, i) => diagnostics.push({ severity: 'warning', message: overBudgetMessage(id,
      overBudgetExpected[i]!, this.lastFreeFormBudget) }));
    // (PartOptions::memoryBudget: one warning naming every face it held back.)
    const memoryCapped = list('memoryCapped');
    if (memoryCapped.length) {
      diagnostics.push({ severity: 'warning', message: memoryCappedMessage(memoryCapped, list('memoryCappedFrom'),
        list('memoryCappedTo'), Number(diag['memoryBudget'])) });
    }
    const graded = list('graded'), gradedStretch = list('gradedStretch');
    if (graded.length) {
      diagnostics.push({ severity: 'info', message: `${graded.length} elementary faces whose size metric expected `
        + 'more triangles than the budget meshed at a larger stretch cap (elementaryStretchBudget): '
        + graded.map((id, i) => `#${id} (${gradedStretch[i]})`).join(', ') });
    }
    const dropped = list('splitsDropped'), droppedCount = list('splitsDroppedCount');
    if (dropped.length) {
      diagnostics.push({ severity: 'warning', message: `${dropped.length} faces with split requests dropped (no `
        + `edge's, crease's or ring's segment): ${dropped.map((id, i) => `#${id} (${droppedCount[i]})`).join(', ')}` });
    }
    // (Faces kept with a defect rather than failed: [id, turned, deviation over max(d, tol), capped, past the
    // limits, its edges off its surface (1 an edge, 2 a vertex, 0 none), that one's id, its distance in mm] each; in
    // the result's `defects` too.)
    type Kept = [number, number, number, number, number, number, number, number];
    const kept = Array.isArray(diag['kept']) ? diag['kept'] as Kept[] : [];
    if (kept.length) {
      const what = ([, turned, dev, capped, past, offKind, offId, off]: Kept) => [
        turned ? `${turned} triangles turned` : '', dev ? `${past && !offKind ? 'at least ' : ''}${dev} x the larger `
          + 'of d and tol' : '', offKind ? `${offKind === 1 ? 'edge' : 'vertex'} #${offId} ${off} mm off its surface`
          : '', capped ? 'at its point cap' : '', past ? 'past the limits' : '',
      ].filter(Boolean).join(', ');
      result.defects = kept.map((k) => ({ entityId: k[0], pastLimits: k[4] === 1, what: what(k) }));
      diagnostics.push({ severity: 'warning', message: `${KEPT_HEAD}${kept.length} (`
        + `${kept.map((k) => `#${k[0]} (${what(k)})`).join(', ')})` });
    }
    const sampled = list('sampled');
    if (sampled.length) {
      diagnostics.push({ severity: 'info', message: `${sampled.length} faces meshed with their deviation from the `
        + 'surface sampled, not bounded (their surfaces\' derivative bounds not yet tight)' });
    }
    note('unsettled', 'with a seam whose side in (u, v) their neighbours didn\'t settle');
    const fanned = list('fanned');
    if (fanned.length) {
      diagnostics.push({ severity: 'warning', message: `${fanned.length} faces smaller than the part's tolerance `
        + `fanned from their boundary's samples, not meshed, their triangles not judged (fanUnderTolerance): `
        + fanned.map((i) => `#${i}`).join(', ') });
    }
    const curled = list('curled');
    if (curled.length) {
      diagnostics.push({ severity: 'warning', message: `${curled.length} faces overlapping themselves, a loop crossing `
        + `itself in 3D past the part's tolerance, meshed as its two loops, the curl covered twice (meshCurls): `
        + curled.map((i) => `#${i}`).join(', ') });
    }
    note('capped', 'failed with refinement stopped at their point cap');
    // The uses without p-curves, by how they were sampled: [within 0.05 x the deflection, within more than that,
    // by inversion]; said where any isn't the first.
    const pc = list('projections');
    if (pc.length === 3 && pc[1]! + pc[2]! > 0) {
      diagnostics.push({ severity: 'info', message: `${pc[0]! + pc[1]! + pc[2]!} uses without p-curves: ${pc[0]} `
        + `projected within 0.05 x the deflection, ${pc[1]} past it (the curve farther off its surface), ${pc[2]} `
        + 'by inversion (no projection ok)' });
    }
    const loosened = list('loosened');
    if (loosened.length) {
      diagnostics.push({ severity: 'info', message: `${loosened.length} faces whose boundary crossed itself in `
        + `(u, v), their uses projected past 0.05 x the deflection fitted again at their edges' tolerance: faces `
        + `${loosened.slice(0, 10).join(', ')}${loosened.length > 10 ? ', ...' : ''}` });
    }
    // The local steps of uses traced sample by sample that fell back on the global search (edges.h's TraceFallback):
    // said with the first few, [edge id, t, distance, why].
    const fallbacks = Array.isArray(diag['traceFallbacks']) ? diag['traceFallbacks'] as [number, number, number,
      string][] : [];
    if (fallbacks.length) {
      const tr = list('traces');
      const shown = fallbacks.slice(0, 5).map(([e, t, d, why]) => `edge ${e} at ${t} (${d} off): ${why}`).join('; ');
      diagnostics.push({ severity: 'info', message: `${fallbacks.length} samples of uses traced sample by sample fell `
        + `back on the global search (${tr[0] ?? 0} traced locally): ${shown}${fallbacks.length > 5 ? '; ...' : ''}` });
    }
    const folded = list('folded');
    if (folded.length) {
      const folds = typeof diag['folds'] === 'number' ? diag['folds'] : 0;
      diagnostics.push({ severity: 'info', message: `${folds} boundary folds repaired in ${folded.length} faces`
        + ' (a point convex in (u, v) turning the other way in 3D, its (u, v) moved onto its '
        + 'neighbours\' chord within the face\'s tolerance)' });
    }
    const holes = list('holesOnly');
    if (holes.length) {
      diagnostics.push({ severity: 'info', message: `${holes.length} faces bounded by holes only, meshed as their `
        + `surface's natural extent less them: faces ${holes.slice(0, 10).join(', ')}`
        + `${holes.length > 10 ? ', ...' : ''}` });
    }
    const against = list('againstSense');
    if (against.length) {
      diagnostics.push({ severity: 'warning', message: `${against.length} faces with a loop against the face's sense `
        + '(a seam use\'s side, or a jump along a pole line, by the face\'s sense contradicts its loop: cad-geom\'s '
        + 'loopSense), meshed as the face\'s sense has it: faces '
        + `${against.slice(0, 10).join(', ')}${against.length > 10 ? ', ...' : ''}` });
    }
    return result;
  }

  /**
   * The module set to mesh as `req` asks (this tessellator's options, the request's minAngle, maxEdge,
   * elementaryStretchCap, elementaryWidthSize, freeFormStretchCap, the budgets and analysis), for tc_tessellate and
   * tc_expected_counts alike: the analysis's copy in the module's memory (0: none), to free.
   */
  private configure(req: Pick<TessellationRequest, 'angularDeflection' | 'edgeAngularDeflection' | 'minAngle'
    | 'maxEdge' | 'elementaryStretchCap' | 'elementaryWidthSize' | 'freeFormStretchCap' | 'elementaryStretchBudget'
    | 'freeFormStretchBudget' | 'flipShape' | 'memoryBudget' | 'analysis' | 'measures'>):
    number {
    const m = this.m!;
    // (The part's analysis where healing gave one: its healed p-curves placed as projected, edges and vertices grown
    // past repair judged at their starting tolerances. malloc's blocks are 8-byte aligned, as the analysis's columns
    // need.)
    const an = req.analysis?.length ? m._malloc(req.analysis.length) >>> 0 : 0;
    if (an) m.HEAPU8.set(req.analysis!, an);
    m._tc_set_analysis(an, an ? req.analysis!.length : 0);
    m._tc_set_project(this.project ? 1 : 0);
    m._tc_set_check_deviation(this.checkDeviation ? 1 : 0);
    m._tc_set_count_insertions(this.countInsertions ? 1 : 0);
    m._tc_set_count_angles(this.countAngles ? 1 : 0);
    m._tc_set_list_poles(this.listPoles ? 1 : 0);
    m._tc_set_give_projections(req.measures ? 1 : 0);
    m._tc_set_count_expected(this.countExpected ? 1 : 0);
    m._tc_set_fail_capped(this.failCapped ? 1 : 0);
    m._tc_set_develop(this.develop ? 1 : 0);
    m._tc_set_area_balance(this.areaBalance);
    m._tc_set_thin_tilt_limit(this.thinTiltLimit);
    m._tc_set_collapse_needles(this.collapseNeedles ? 1 : 0);
    m._tc_set_fan_under_tolerance(this.fanUnderTolerance ? 1 : 0);
    m._tc_set_mesh_curls(this.meshCurls ? 1 : 0);
    m._tc_set_fail_turned_over(this.failTurnedOver ? 1 : 0);
    m._tc_set_keep_defects(this.keepDefects ? 1 : 0);
    m._tc_set_fail_folded_fans(this.failFoldedFans ? 1 : 0);
    m._tc_set_fan_rules(...this.fanRules);
    m._tc_set_max_points(this.maxPoints);
    m._tc_set_cap(...this.cap);
    // (A request's own minAngle first: cad-scene's TessellationRequest; else init's.)
    m._tc_set_min_angle(req.minAngle ?? this.minAngle);
    m._tc_set_max_edge(req.maxEdge ?? this.maxEdge);
    m._tc_set_elementary_stretch_cap(req.elementaryStretchCap ?? this.elementaryStretchCap);
    m._tc_set_elementary_width_size(req.elementaryWidthSize ?? this.elementaryWidthSize);
    m._tc_set_free_form_stretch_cap(req.freeFormStretchCap ?? this.freeFormStretchCap);
    this.lastFreeFormBudget = req.freeFormStretchBudget ?? this.freeFormStretchBudget;
    m._tc_set_stretch_budgets(req.elementaryStretchBudget ?? this.elementaryStretchBudget, this.lastFreeFormBudget);
    m._tc_set_flip_shape((req.flipShape ?? this.flipShape) ? 1 : 0);
    m._tc_set_memory_budget(req.memoryBudget ?? this.memoryBudget ?? -1);
    m._tc_set_edge_angle(edgeAngle(req));
    return an;
  }

  /**
   * Each face's expected triangles, by id, as tess-kerne would cap its first meshing of the part for `req` with this
   * tessellator's options (expected_counts.h): the count triage judges any backend's mesh of the face by (its h).
   * Faces that fail before the count (their boundary) are left out: no count, not 0.
   */
  expectedCounts(req: Pick<TessellationRequest, 'data' | 'linearDeflection' | 'angularDeflection'
    | 'edgeAngularDeflection' | 'minAngle' | 'maxEdge' | 'elementaryStretchCap' | 'elementaryWidthSize'
    | 'freeFormStretchCap' | 'elementaryStretchBudget' | 'freeFormStretchBudget' | 'analysis'>): Map<number, number> {
    const m = this.m;
    if (!m) throw new Error('KerneTessellator: call init() first');
    const ptr = m._malloc(req.data.length) >>> 0;
    m.HEAPU8.set(req.data, ptr);
    const an = this.configure(req);
    try {
      const n = m._tc_expected_counts(ptr, req.data.length, req.linearDeflection, req.angularDeflection);
      if (n < 0) throw new Error('KerneTessellator.expectedCounts: not a cad-brep model');
      const at = (m._tc_expected_out() >>> 0) >>> 3, x = m.HEAPF64.slice(at, at + 2 * n);
      const out = new Map<number, number>();
      for (let i = 0; i < n; i++) if (x[2 * i]! && x[2 * i + 1]! > 0) out.set(x[2 * i]!, x[2 * i + 1]!);
      return out;
    } finally {
      m._free(ptr);
      if (an) m._free(an);
      m._tc_set_analysis(0, 0);
    }
  }

  /**
   * The part's size as tess-kerne estimates it from the model (part_size.h's partSize, about its box's diagonal): the
   * length init's maxEdge is a fraction of, to judge any backend's mesh of the part by the same limit.
   */
  partSize(data: Uint8Array): number {
    const m = this.m;
    if (!m) throw new Error('KerneTessellator: call init() first');
    const ptr = m._malloc(data.length) >>> 0;
    m.HEAPU8.set(data, ptr);
    try {
      const size = m._tc_part_size(ptr, data.length);
      if (size < 0) throw new Error('KerneTessellator.partSize: not a cad-brep model');
      return size;
    } finally {
      m._free(ptr);
    }
  }

  memoryBytes(): number {
    return this.m?.HEAPU8.buffer.byteLength ?? 0;
  }

  dispose(): void {
    this.m = undefined;
  }
}
