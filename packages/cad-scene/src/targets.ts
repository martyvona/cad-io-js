// Mesh triage's targets (the package's README.md): what each consumer tolerates of a face's mesh, criterion by
// criterion, as warn and error levels (multiples of the criterion's true limit), the meshing limits asked of the
// backends and when the fallback is asked; classify, which classes a face's triage record (records.ts) under a
// target; and chooseFace, the choice between two backends' meshes of a face by their classes (the same README).
// The one place the levels are defined.

import { AREA, CHECK, EXPECTED, ORIENTATION } from './records.ts';
import type { FaceRecords } from './tessellator.ts';

export type TargetName = 'rendering' | 'manufacturing' | 'analysis';
export const TARGET_NAMES: readonly TargetName[] = ['rendering', 'manufacturing', 'analysis'];

/** The criteria, in the package's README.md's order (the tie-break's too). */
export type Criterion = 'k' | 'a' | 'j' | 'b' | 'c' | 'd' | 'e' | 'm' | 'f' | 'g' | 'h' | 'l' | 'i';
export const CRITERIA: readonly Criterion[] = ['k', 'a', 'j', 'b', 'c', 'd', 'e', 'm', 'f', 'g', 'h', 'l', 'i'];

export type FaceClass = 'pass' | 'warn' | 'error' | 'unchecked' | 'unverified';

/**
 * A criterion's levels: past `warn` times its true limit a face is warned of, past `error` times it the face's mesh
 * is an error; absent, never. Criteria without a magnitude (k, a, j, e, l) are past their limit or not: a level of 1.
 * (b)'s and (m)'s error is a fraction of the face's area (`errorFraction`) where the target sets one, else their true
 * limit; (m)'s warning too (`warnFraction`: a fold covering no more is passed).
 */
export interface Level { warn?: number; error?: number; errorFraction?: number; warnFraction?: number }

export interface Target {
  name: TargetName;
  levels: Readonly<Record<Criterion, Level>>;
  /**
   * What the target asks of the backends' meshing (the package's README.md: backends are told the true limits):
   * the smallest angle (f's true limit too), the longest edge as a fraction of the part's size (g's; absent: none),
   * elementary faces' size metric's stretch capped from the start and their size held to a multiple of their width,
   * free-form faces' stretch capped from the start, the budgets past which those caps give way, shape flips after
   * meshing; sent in each request (TessellationRequest's minAngle, maxEdge, elementaryStretchCap,
   * elementaryWidthSize, freeFormStretchCap, elementaryStretchBudget, freeFormStretchBudget, flipShape), which
   * backends that can't aim at one ignore.
   */
  meshing: { minAngle: number; maxEdge?: number; elementaryStretchCap?: number; elementaryWidthSize?: number;
    freeFormStretchCap?: number; elementaryStretchBudget?: number; freeFormStretchBudget?: number;
    flipShape?: boolean };
  /**
   * Where FallbackTessellator asks the fallback for a part: wherever a primary face is in error under the target
   * (`error`), or wherever one misses any true limit, warned of or in error (`warn`); and wherever the part failed.
   */
  fallbackOn: 'error' | 'warn';
  /** (h)'s ceiling, triangles per face: 10M on desktops, 2M on phones and tablets. */
  ceiling: number;
  /**
   * The resources a part may take under it where they differ from the host's defaults: `timeoutMs` a part's meshing
   * in a worker (absent: the pool's, tess-workers' DEFAULT_TIMEOUT_MS). A host with a lower limit of its own keeps
   * it (targetTimeoutMs).
   */
  limits?: { timeoutMs?: number };
}

const deg = (d: number) => (d * Math.PI) / 180;
const DESKTOP_CEILING = 10_000_000;
/** (h)'s floor and multiple: min(ceiling, max(H_FLOOR, H_MULTIPLE x the face's expected count)). */
export const H_FLOOR = 200_000;
export const H_MULTIPLE = 64;

// (Rendering: (f) neither warned of nor an error, as thin triangles draw as well as any; its minAngle still asked.)
const common = { k: { error: 1 }, j: { warn: 1 }, e: { warn: 1 }, h: { error: 1 }, l: { warn: 1 }, i: {} };
export const TARGETS: Readonly<Record<TargetName, Target>> = {
  rendering: { name: 'rendering', ceiling: DESKTOP_CEILING, fallbackOn: 'error', meshing: { minAngle: deg(10) },
    levels: { ...common, a: { warn: 1 }, b: { warn: 1, errorFraction: 0.25 }, c: { warn: 1, error: 10 },
      d: { warn: 1 }, m: { warn: 1, warnFraction: 0.001, errorFraction: 0.05 }, f: {}, g: { warn: 1 } } },
  manufacturing: { name: 'manufacturing', ceiling: DESKTOP_CEILING, fallbackOn: 'error',
    meshing: { minAngle: deg(10), elementaryStretchCap: 16 }, levels: { ...common, a: { error: 1 },
      b: { warn: 1, errorFraction: 0.15 }, c: { warn: 1, error: 2 }, d: { warn: 1, error: 2 },
      m: { warn: 1, errorFraction: 0.01 }, f: { warn: 1 }, g: { warn: 1 } } },
  analysis: { name: 'analysis', ceiling: DESKTOP_CEILING, fallbackOn: 'warn', limits: { timeoutMs: 900_000 },
    meshing: { minAngle: deg(10), maxEdge: 0.05, elementaryStretchCap: 1, elementaryWidthSize: 1, freeFormStretchCap: 1,
      elementaryStretchBudget: 200_000, freeFormStretchBudget: 200_000, flipShape: true },
    levels: { ...common, a: { error: 1 },
      b: { error: 1 }, c: { warn: 1, error: 2 }, d: { warn: 1, error: 2 }, m: { warn: 1, errorFraction: 0.001 },
      f: { warn: 1, error: 1.5 },
      g: { warn: 1, error: 1.5 } } },
};

/**
 * A part's time limit in a worker under `target`, ms: the target's (Target.limits), the host's own (`hostMs`, where it
 * sets one) where lower; undefined where neither sets one (the pool's default). 0 is none, so higher than any.
 */
export function targetTimeoutMs(target: Target | undefined, hostMs?: number): number | undefined {
  const own = target?.limits?.timeoutMs;
  if (own === undefined) return hostMs;
  if (hostMs === undefined || hostMs === 0) return own;
  return Math.min(own, hostMs);
}

/** One criterion's class for a face: with the measured value, its true limit and their ratio where it has them. */
export interface CriterionClass {
  class: FaceClass;
  value?: number;
  limit?: number;
  ratio?: number;
  /**
   * Past the limit by an amount not measured: (c), (d) tess-kerne's "failed, unmeasured"; (b) unmeasurable (no value,
   * so the choice between two such meshes goes to the next criterion).
   */
  unmeasured?: boolean;
}

export interface FaceClasses {
  entityId: number;
  criteria: Record<Criterion, CriterionClass>;
  /** The worst of pass, warn and error over the criteria; unchecked and unverified ones don't make it worse. */
  overall: 'pass' | 'warn' | 'error';
}

/** What classify needs besides the record: the request's deflections (c's and d's true limits). */
export interface ClassifyContext { linearDeflection: number; angularDeflection: number }

/** A magnitude's class by its ratio to the true limit: past error, past warn, else passed. */
function byRatio(level: Level, ratio: number): FaceClass {
  if (level.error !== undefined && ratio > level.error) return 'error';
  if (level.warn !== undefined && ratio > level.warn) return 'warn';
  return 'pass';
}

/** A criterion without a magnitude, past its limit: its target's worst level for it, else passed. */
const past = (level: Level): FaceClass => (level.error !== undefined ? 'error' : level.warn !== undefined ? 'warn'
  : 'pass');

/** Face row `k` of `records` classed under `target`: each criterion as the package's README.md defines it. */
export function classify(records: FaceRecords, k: number, target: Target, ctx: ClassifyContext): FaceClasses {
  const L = target.levels;
  const r = <K extends keyof FaceRecords>(name: K) => (records[name] as unknown as ArrayLike<number>)[k]!;
  const c: Partial<Record<Criterion, CriterionClass>> = {};
  const triangles = r('triangles');
  // (k) complete: a warning where only the sliver fill meshed it.
  c.k = { class: triangles > 0 ? (r('filled') ? 'warn' : 'pass') : past(L.k), value: triangles };
  // (a) manifold: within the face (a.1; holes where known) and sewn into its shell (a.2, where joined).
  const within = r('nonManifoldEdges') + Math.max(0, r('holeEdges')), unsewn = r('unsewnEdges');
  c.a = within > 0 || unsewn > 0 ? { class: past(L.a), value: within + Math.max(0, unsewn) }
    : unsewn < 0 ? { class: 'unverified', value: 0 } : { class: 'pass', value: 0 };
  // (j) oriented: a shell turned over by orientResult (fixed, warned of).
  c.j = { class: r('orientation') === ORIENTATION.turned ? past(L.j) : 'pass' };
  // (b) area: the record's class against the true limit, an error past the target's fraction of the area; an error
  // where it can't be measured (the backend finds the face unsound and the oracle has no area).
  const cls = r('areaClass');
  if (cls === AREA.unverified) c.b = { class: 'unverified' };
  else if (cls === AREA.unmeasurable) c.b = { class: 'error', unmeasured: true };
  else if (cls === AREA.pass) c.b = { class: 'pass', value: r('area'), limit: r('oracleArea') };
  else {
    const a = r('oracleArea'), m = r('area'), off = Math.abs(m - a) / a;
    const lb = L.b;
    const cl: FaceClass = lb.errorFraction !== undefined ? (off > lb.errorFraction ? 'error' : lb.warn !== undefined
      ? 'warn' : 'pass') : past(lb);
    c.b = { class: cl, value: m, limit: a, ratio: off };
  }
  // (c) distance, (d) angle: the backend's own checks (tess-kerne's), else unchecked.
  const check = (which: 'c' | 'd', code: number, value: number, limit: number): CriterionClass => {
    if (code === CHECK.unchecked) return { class: 'unchecked' };
    if (code === CHECK.passed) return { class: 'pass', limit };
    // (Past the limit by an amount not measured: a warning, whatever the error level, which is a multiple we lack.)
    if (code === CHECK.failedUnmeasured) return { class: 'warn', limit, unmeasured: true };
    return { class: byRatio(L[which], value / limit), value, limit, ratio: value / limit };
  };
  const tol = r('tolerance');
  c.c = check('c', r('deviationCheck'), r('deviation'), Math.max(ctx.linearDeflection, Number.isFinite(tol) ? tol
    : 0));
  c.d = check('d', r('normalCheck'), r('normalAngle'), ctx.angularDeflection);
  // (e) turned against the shipped normals.
  const turned = r('turned');
  c.e = turned < 0 ? { class: 'unchecked' } : { class: turned > 0 ? past(L.e) : 'pass', value: turned };
  // (m) folds: neighbour facets facing away from each other, the folded triangles' share of the face's mesh area, an
  // error past the target's fraction, a warning past its warning's (any fold without one).
  const folds = r('folds'), meshArea = r('area'), share = meshArea > 0 ? r('foldArea') / meshArea : 0;
  if (folds === 0) c.m = { class: 'pass', value: 0 };
  else {
    const lm = L.m;
    const warned = lm.warn !== undefined && (lm.warnFraction === undefined || share > lm.warnFraction);
    c.m = { class: lm.errorFraction !== undefined ? (share > lm.errorFraction ? 'error' : warned ? 'warn' : 'pass')
      : past(lm), value: folds, ratio: share };
  }
  // (f) smallest angle: the ratio the limit over the angle (past 1 where smaller).
  const angle = r('minAngle'), fl = target.meshing.minAngle;
  c.f = Number.isNaN(angle) ? { class: 'pass' } : { class: byRatio(L.f, fl / angle), value: angle, limit: fl,
    ratio: fl / angle };
  // (g) longest edge, against the target's fraction of the part's size (none: passed).
  const frac = target.meshing.maxEdge, size = records.partSize, longest = r('longestEdge');
  c.g = frac === undefined ? { class: 'pass', value: longest } : !(size > 0) ? { class: 'unverified', value: longest }
    : { class: byRatio(L.g, longest / (frac * size)), value: longest, limit: frac * size,
      ratio: longest / (frac * size) };
  // (h) triangles: min(ceiling, max(floor, multiple x expected)); without a count, passed to the floor, an error past
  // the ceiling, unverified between.
  const expected = r('expectedSource') === EXPECTED.none ? NaN : r('expected');
  if (Number.isFinite(expected)) {
    const limit = Math.min(target.ceiling, Math.max(H_FLOOR, H_MULTIPLE * expected));
    c.h = { class: byRatio(L.h, triangles / limit), value: triangles, limit, ratio: triangles / limit };
  } else {
    c.h = triangles > target.ceiling ? { class: past(L.h), value: triangles, limit: target.ceiling }
      : triangles > H_FLOOR ? { class: 'unverified', value: triangles } : { class: 'pass', value: triangles };
  }
  // (l) degenerate triangles (dropped and counted).
  const degenerate = r('degenerate');
  c.l = { class: degenerate > 0 ? past(L.l) : 'pass', value: degenerate };
  // (i) self-intersection: not checked.
  c.i = { class: 'unchecked' };
  const criteria = c as Record<Criterion, CriterionClass>;
  const classes = CRITERIA.map((x) => criteria[x].class);
  const overall = classes.includes('error') ? 'error' : classes.includes('warn') ? 'warn' : 'pass';
  return { entityId: records.entityId[k]!, criteria, overall };
}

/** Every face of `records` classed (classify), with the count of faces per criterion and class. */
export function classifyAll(records: FaceRecords, target: Target, ctx: ClassifyContext): {
  faces: FaceClasses[]; counts: Record<Criterion, Record<FaceClass, number>>;
} {
  const faces = Array.from(records.entityId, (_, k) => classify(records, k, target, ctx));
  const counts = Object.fromEntries(CRITERIA.map((x) => [x, { pass: 0, warn: 0, error: 0, unchecked: 0,
    unverified: 0 }])) as Record<Criterion, Record<FaceClass, number>>;
  for (const f of faces) for (const x of CRITERIA) counts[x][f.criteria[x].class]++;
  return { faces, counts };
}

/** Each criterion's true limit, as a formula, for describeTarget. */
const FORMULAS: Readonly<Record<Criterion, string>> = {
  k: 'complete: the face has triangles (warned of where only the sliver fill meshed it)',
  a: 'manifold: within the face (no edge used 3+ times or twice one way, no hole) and sewn into its shell',
  j: 'oriented: a closed shell\'s mesh faces out (turned over where it faces in)',
  b: 'area: short by more than max(3 % of A, d x P), over by more than max(10 % of A, d x P) (within d x P, 1.5 x '
    + 'its boundary chords\' bulge where measured), A the oracle\'s; an error in every target where the backend '
    + 'finds the face unsound and the oracle has no area',
  c: 'distance from the surface: max(d, the face\'s tolerance) (unchecked for foreign backends)',
  d: 'angle between normals: the angular deflection (unchecked for foreign backends)',
  e: 'turned triangles (a facet against its corners\' normals): none',
  m: 'folds (neighbour facets, wound consistently, more than 90 degrees apart): none; the smaller triangles\' share '
    + 'of the face\'s mesh area',
  f: 'smallest triangle angle: the target\'s minAngle (the ratio the limit over the angle)',
  g: 'longest edge: the target\'s fraction of the part\'s size (partSize), where it sets one',
  h: `triangles per face: min(ceiling, max(${H_FLOOR.toLocaleString('en')}, ${H_MULTIPLE} x the face's expected `
    + 'count))',
  l: 'degenerate triangles (two corners at one position): none',
  i: 'self-intersection: not checked',
};

/** The criteria past their limit or not, without a magnitude. */
const BINARY: ReadonlySet<Criterion> = new Set(['k', 'a', 'j', 'e', 'l']);

/** A level in words: "warn past 1 x; error past 10 x", "error" (a criterion without a magnitude), "allowed". */
function levelWords(x: Criterion, l: Level): string {
  if (BINARY.has(x)) return l.error !== undefined ? 'error' : l.warn !== undefined ? 'warn' : 'allowed';
  const parts: string[] = [];
  if (l.warnFraction !== undefined) parts.push(`warn past ${100 * l.warnFraction} % of the area`);
  else if (l.warn !== undefined) parts.push(`warn past ${l.warn} x`);
  if (l.errorFraction !== undefined) parts.push(`error past ${100 * l.errorFraction} % of the area`);
  else if (l.error !== undefined) parts.push(`error past ${l.error} x`);
  return parts.length ? parts.join('; ') : x === 'i' ? 'allowed' : 'never';
}

/** The target's effective settings, a line per criterion with its true limit's formula, and its meshing limits. */
export function describeTarget(t: Target): string {
  const lines = [`target ${t.name}:`];
  for (const x of CRITERIA) lines.push(`  ${x}  ${FORMULAS[x]}: ${levelWords(x, t.levels[x])}`);
  const m = t.meshing;
  lines.push(`  ceiling (h): ${t.ceiling.toLocaleString('en')} triangles a face`);
  lines.push(`  meshing limits: smallest angle ${+(m.minAngle * 180 / Math.PI).toFixed(2)} deg`
    + `${m.maxEdge !== undefined ? `, longest edge ${100 * m.maxEdge} % of the part's size` : ''}`
    + `${m.elementaryStretchCap !== undefined ? `, elementary faces' stretch capped at ${m.elementaryStretchCap}`
      : ''}${m.elementaryWidthSize !== undefined ? `, their size at most ${m.elementaryWidthSize} x their width` : ''}`
    + `${m.freeFormStretchCap !== undefined ? `, free-form faces' stretch capped at ${m.freeFormStretchCap}` : ''}`
    + `${m.freeFormStretchBudget ? ` (their own where an even mesh would take over ${m.freeFormStretchBudget} `
      + 'triangles)' : ''}`
    + `${m.flipShape ? ', shape flips' : ''}`);
  lines.push(`  fallback: asked where a face ${t.fallbackOn === 'error' ? 'is in error'
    : 'misses a true limit (warned of or in error)'}, or the part failed`);
  return lines.join('\n') + '\n';
}

/** A class's rank in the choice: passing (or not judged) before warned before in error. */
const rank = (c: FaceClass) => (c === 'error' ? 2 : c === 'warn' ? 1 : 0);

/**
 * Two meshes of one face compared criterion by criterion in CRITERIA's order (the package's README.md's
 * tie-break): by class, then within the class by the measured amount past the limit (the ratio where both have one,
 * else the value: a count of edges, triangles turned or degenerate), the first criterion that differs deciding.
 * Negative where `a` is the better, positive where `b` is, 0 on a full tie. (k)'s value, the triangle count, is no
 * measure of a passing mesh and isn't compared.
 */
export function compareFaces(a: FaceClasses, b: FaceClasses): number {
  for (const x of CRITERIA) {
    const p = a.criteria[x], q = b.criteria[x];
    const d = rank(p.class) - rank(q.class);
    if (d) return d;
    if (x === 'k' || rank(p.class) === 0) continue;
    const u = p.ratio !== undefined && q.ratio !== undefined ? [p.ratio, q.ratio]
      : p.value !== undefined && q.value !== undefined ? [p.value, q.value] : undefined;
    if (u && u[0] !== u[1]) return u[0]! - u[1]!;
  }
  return 0;
}

/**
 * Which of a face's two meshes is used (the package's README.md, choosing a mesh): one passing every criterion,
 * the primary's first; else one warned of but in error under none; else, both warned of, the better by compareFaces
 * (the primary's on a tie); else (both in error) `withheld`, which the caller keeps the primary's for and withholds. A
 * face the fallback has no record of is in error there.
 */
export function chooseFace(primary: FaceClasses, fallback: FaceClasses | undefined): 'primary' | 'fallback'
  | 'withheld' {
  if (primary.overall === 'pass') return 'primary';
  if (!fallback) return primary.overall === 'warn' ? 'primary' : 'withheld';
  if (fallback.overall === 'pass') return 'fallback';
  if (primary.overall === 'warn' && fallback.overall === 'warn') return compareFaces(primary, fallback) <= 0
    ? 'primary' : 'fallback';
  if (primary.overall === 'warn') return 'primary';
  return fallback.overall === 'warn' ? 'fallback' : 'withheld';
}

/** Whether a face of the primary's sends the part to the fallback under `target` (Target.fallbackOn). */
export function wantsFallback(f: FaceClasses, target: Target): boolean {
  return f.overall === 'error' || (target.fallbackOn === 'warn' && f.overall === 'warn');
}

/** A target by name, or the target itself. */
export function resolveTarget(t: TargetName | Target): Target {
  return typeof t === 'string' ? TARGETS[t] : t;
}
