// Tessellation for our loader: a pool of Web Workers running OCCT, SMLib or our own tessellator (tess-kerne)
// (the viewer's own worker entry, tess-worker.ts, so Vite bundles the backends), behind the IndexedDB cache by default
// (never for tess-kerne's debugging switch, whose meshes the cache can't tell apart); in the model worker (its workers
// nested in it). With a fallback backend, a second pool and cache, for the parts the first fails (cad-scene's
// FallbackTessellator), each face's mesh chosen and judged by the settings' target (rendering by default: cad-scene's
// targets.ts), a face in error withheld. The pools are made when first needed and kept for later files; changing a
// backend, the cache or the workers' count makes new ones. Cancelling (a new file while one is meshing) terminates the
// workers, which fails the requests still pending. The meshing settings are a profile of the library's (cad-scene's
// profiles.ts), or custom deflections.

import { EDGE_ANGLE_RATIO, FallbackTessellator, MESH_PROFILES, meshDeflections, poolTidier, TARGET_NAMES, TARGETS,
  type Deflections, type FullDeflections, type MeshProfile, type TargetName, type Tessellator } from '@ncotb/cad-scene';
import { FIXES_OFF_BY_DEFAULT, HEAL_BY_DEFAULT, HEAL_FIXES, type HealFix, PCURVE_FIT_TOLERANCE } from
  '@ncotb/cad-heal/options';
import { DEFAULT_MIN_ANGLE_DEGREES, KEEP_FAILING } from '@ncotb/tess-kerne/options';
import type { DeviceClass } from './device.ts';
import { CachedTessellator, IndexedDbStore, storageLimit, type CacheStats } from '@ncotb/tess-cache/browser';
import { DEFAULT_TIMEOUT_MS, PoolTessellator, webWorkerHandle } from '@ncotb/tess-workers/browser';
import { StepTessellator } from '@ncotb/step-export';

export type Backend = 'occt' | 'smlib' | 'kerne';

/** The backends, in the controls' order. */
export const BACKEND_NAMES: readonly Backend[] = ['occt', 'smlib', 'kerne'];

/**
 * Settings with a backend or fallback the viewer no longer has (an older recording's truck) given the default's
 * instead, quietly; the rest as they are.
 */
export function knownBackends<T extends Partial<Pick<TessellationSettings, 'backend' | 'fallback'>>>(m: T): T {
  const known = (b: unknown) => (BACKEND_NAMES as readonly unknown[]).includes(b);
  const d = defaultSettings('medium');
  return { ...m, ...(m.backend !== undefined && !known(m.backend) ? { backend: d.backend } : {}),
    ...(m.fallback !== undefined && m.fallback !== 'none' && !known(m.fallback) ? { fallback: d.fallback } : {}) };
}

export interface TessellationSettings {
  backend: Backend;
  /** Meshes the parts `backend` fails, keeping the result with fewer problems; none, or `backend` itself: none. */
  fallback: Backend | 'none';
  /** A profile (meshed with its values exactly), or the deflections below. */
  profile: MeshProfile | 'custom';
  /** Millimetres: the profile's, or custom. */
  linearDeflection: number;
  /** Degrees, between faces' normals: the profile's, or custom. */
  angularDeflection: number;
  /** Degrees an edge's tangent may turn across a chord: the profile's, or custom (independent of the faces' angle). */
  edgeAngularDeflection: number;
  /**
   * What the meshes are for (cad-scene's targets.ts, packages/tess-kerne/README.md): its meshing limits asked of the
   * backends, the fallback asked where it says (a face in error; under analysis, any face missing a true limit), and a
   * face in error under it withheld (no triangles: drawn as failed) with an error naming it.
   */
  target: TargetName;
  /** The IndexedDB cache. */
  cache: boolean;
  /**
   * Seconds a part may take before its worker is stopped and the part counted failed; 0: no limit. The pool's default,
   * 120. A timeout cached answers only while the limit is no longer than the one that ran out, so a longer limit tries
   * the part again.
   */
  timeout: number;
  /**
   * Heal B-reps: each model healed (cad-heal) in the pool's workers before it's meshed, the scene's (and exports')
   * models then the healed ones; off, the models as imported.
   */
  heal: boolean;
  /** Under `heal`, each fix on or off (cad-heal's HEAL_FIXES). */
  healFixes: Record<HealFix, boolean>;
  /** Under `heal`, the tolerance (mm) healing's p-curves for bare uses are fitted within (cad-heal's
   * pcurveFitTolerance). */
  healFit: number;
  /**
   * tess-kerne's smallest angle in its triangles, degrees (the request's minAngle; 0 none); only asked where tess-kerne
   * is the backend or the fallback, and its own default (DEFAULT_MIN_ANGLE_DEGREES) not asked at all, so those meshes
   * and cache entries are the ones made without it.
   */
  minAngle: number;
  /**
   * Debugging: tess-kerne keeps the faces it would fail for their mesh (tess-kerne/options' KEEP_FAILING), so a
   * failing face's triangles can be seen (and no fallback meshes it); its meshes never cached.
   */
  keepFailing: boolean;
  /**
   * tess-kerne's most triangles a face may take (init's capCeiling), or its own default (10M): set by the page from its
   * device for each load (capCeilingOf), never in the address or a recording. Meshes are cached under the request, not
   * this, which is the same for every load in one browser.
   */
  capCeiling?: number;
  /**
   * A phone or tablet: the mesh cache's limit a handheld's (tess-cache's storageLimit); set by the page from its device
   * for each load, as capCeiling, never in the address or a recording.
   */
  handheld?: boolean;
}

/** The fixes as cad-heal has them by default. */
export function defaultFixes(): Record<HealFix, boolean> {
  return Object.fromEntries(HEAL_FIXES.map((f) => [f, !FIXES_OFF_BY_DEFAULT.includes(f)])) as Record<HealFix, boolean>;
}

/** The default timeout, seconds: the pool's. */
export const DEFAULT_TIMEOUT = DEFAULT_TIMEOUT_MS / 1000;

/** A profile's settings: its deflections shown in millimetres and degrees. */
export function profileSettings(profile: MeshProfile): Pick<TessellationSettings, 'profile' | 'linearDeflection' |
  'angularDeflection' | 'edgeAngularDeflection'> {
  const p = MESH_PROFILES[profile];
  // (Rounded back to the degrees the profile is defined in: 15, not 14.999999999999998.)
  const degrees = (r: number) => Number((r * 180 / Math.PI).toPrecision(12));
  return { profile, linearDeflection: p.linearDeflection, angularDeflection: degrees(p.angularDeflection),
    edgeAngularDeflection: degrees(p.edgeAngularDeflection) };
}

/**
 * An older recording's meshing settings (from before edges had an angle of their own), with the edges' angle they were
 * meshed with where they give the faces' without it: a profile's own, or custom, the faces' angle times
 * EDGE_ANGLE_RATIO, as meshing such deflections would (cad-scene's edgeAngle). Only for settings with no edges' angle
 * at all: settings set now keep the one in effect (the angles are independent).
 */
export function withEdgeAngle<T extends Partial<Pick<TessellationSettings, 'profile' | 'angularDeflection' |
  'edgeAngularDeflection'>>>(m: T): T {
  if (m.angularDeflection === undefined || m.edgeAngularDeflection !== undefined) return m;
  const edge = m.profile !== undefined && m.profile !== 'custom' ? profileSettings(m.profile).edgeAngularDeflection
    : EDGE_ANGLE_RATIO * m.angularDeflection;
  return { ...m, edgeAngularDeflection: edge };
}

/** The targets, in the control's order (cad-scene's TARGET_NAMES). */
export { TARGET_NAMES };

/** The default target, and an older recording's (from before there was one). */
export const TARGET: TargetName = 'rendering';

/** cad-scene's module in the pool's workers: the key the viewer's tess-worker.ts gives it (for its tidyJob). */
export const TIDY_MODULE = '@ncotb/cad-scene';

/**
 * The target the settings mesh for: TARGET where they have none (an older recording's); none while tess-kerne's
 * debugging switch is on (keepsFailing), whose faces kept as meshed would otherwise be withheld unseen.
 */
export const targetOf = (s: Pick<TessellationSettings, 'backend' | 'fallback'> & Partial<Pick<TessellationSettings,
  'target' | 'keepFailing'>>): TargetName | undefined => keepsFailing(s) ? undefined : s.target ?? TARGET;

/**
 * The defaults: a profile (the device's: device.ts), tess-kerne with SMLib its fallback, cached, healed or not by
 * cad-heal's HEAL_BY_DEFAULT.
 */
export function defaultSettings(profile: MeshProfile): TessellationSettings {
  return { backend: 'kerne', fallback: 'smlib', ...profileSettings(profile), target: TARGET, cache: true,
    timeout: DEFAULT_TIMEOUT,
    heal: HEAL_BY_DEFAULT, healFixes: defaultFixes(), healFit: PCURVE_FIT_TOLERANCE,
    minAngle: DEFAULT_MIN_ANGLE_DEGREES, keepFailing: false };
}

/** Whether tess-kerne meshes with these settings: as the backend or the fallback. */
export const usesKerne = (s: Pick<TessellationSettings, 'backend' | 'fallback'>) =>
  s.backend === 'kerne' || fallbackOf(s) === 'kerne';

/**
 * The request's minAngle the settings ask (radians), or none: tess-kerne not meshing, the setting absent (an older
 * recording's) or tess-kerne's own default.
 */
export function minAngleOf(s: Pick<TessellationSettings, 'backend' | 'fallback'> & Partial<Pick<TessellationSettings,
  'minAngle'>>): number | undefined {
  if (!usesKerne(s) || s.minAngle === undefined || s.minAngle === DEFAULT_MIN_ANGLE_DEGREES) return undefined;
  return s.minAngle * Math.PI / 180;
}

/** Whether tess-kerne's debugging switch is on and tess-kerne meshes. */
export const keepsFailing = (s: Pick<TessellationSettings, 'backend' | 'fallback'> &
  Partial<Pick<TessellationSettings, 'keepFailing'>>) => !!s.keepFailing && usesKerne(s);

/**
 * The healing the settings ask for, as a key: '' for none (heal off, or an older recording's settings without it),
 * else the fixes on, in HEAL_FIXES's order, then the fit tolerance where it isn't the default (absent in an older
 * recording's).
 */
export function healingOf(s: Partial<Pick<TessellationSettings, 'heal' | 'healFixes' | 'healFit'>>): string {
  if (!s.heal) return '';
  const fixes = { ...defaultFixes(), ...s.healFixes }, fit = s.healFit ?? PCURVE_FIT_TOLERANCE;
  return HEAL_FIXES.filter((f) => fixes[f]).join(',') + (fit === PCURVE_FIT_TOLERANCE ? '' : `;fit=${fit}`);
}

/** The fallback the settings mean: none where it's the backend itself (or absent, as in an older recording). */
export function fallbackOf(s: Pick<TessellationSettings, 'backend' | 'fallback'>): Backend | undefined {
  return !s.fallback || s.fallback === 'none' || s.fallback === s.backend ? undefined : s.fallback;
}

/**
 * The level the settings make, as chooseLod is asked for it: their deflections (radians), the smallest angle they ask
 * (minAngleOf, else their target's, which tessellateScene asks then) and their target (targetOf), where they have
 * them.
 */
export function wantedOf(s: TessellationSettings): Deflections & { minAngle?: number; target?: TargetName } {
  const target = targetOf(s), min = minAngleOf(s) ?? (target && TARGETS[target].meshing.minAngle);
  return { ...meshDeflections(deflectionsOf(s)), ...(min !== undefined ? { minAngle: min } : {}),
    ...(target ? { target } : {}) };
}

/**
 * What tessellateScene takes for the settings: the profile by name, or the custom deflections (in radians), both
 * angles given (the faces' alone would keep the default profile's edges' angle).
 */
export function deflectionsOf(s: TessellationSettings): { profile: MeshProfile } | FullDeflections {
  return s.profile !== 'custom' ? { profile: s.profile } : { linearDeflection: s.linearDeflection,
    angularDeflection: s.angularDeflection * Math.PI / 180,
    edgeAngularDeflection: s.edgeAngularDeflection * Math.PI / 180 };
}

export const CACHE_NAME = 'kerne-gui';

/** What describe() adds to the backend's name while tess-kerne keeps the faces it would fail. */
export const KEPT_FAILING = '(debugging: tess-kerne keeps the faces it would fail)';

const BACKENDS: Record<Backend, { module: string; export: string }> = {
  occt: { module: '@ncotb/kerne-occt', export: 'OcctTessellator' },
  smlib: { module: '@ncotb/kerne-smlib', export: 'SmlibTessellator' },
  kerne: { module: '@ncotb/tess-kerne', export: 'KerneTessellator' },
};

/**
 * Workers: one less than the cores, at most 8; at most 3 on phones and tablets (device.ts: they have less memory, and
 * each worker holds its own backend heap).
 */
export function workerCount(device: DeviceClass, cores = navigator.hardwareConcurrency || 2): number {
  return Math.max(1, Math.min(cores - 1, device === 'desktop' ? 8 : 3));
}

/** tess-kerne's ceiling on a face's triangles on phones and tablets (they have less memory); desktops its own. */
export const MOBILE_CAP_CEILING = 2e6;

/** The capCeiling the device asks, or none for tess-kerne's default. */
export function capCeilingOf(device: DeviceClass): number | undefined {
  return device === 'desktop' ? undefined : MOBILE_CAP_CEILING;
}

export class Tessellation {
  private current?: { key: string; tess: Tessellator; pool: PoolTessellator; caches: CachedTessellator[];
    debug: boolean; limit?: number };
  /** Pools made so far. */
  private pools = 0;

  /**
   * A tessellator for the settings, ready (its workers started), with `workers` workers (the page's workerCount: this
   * runs in the model worker, which can't see the screen); `pool` the backend's, whose workers also heal.
   */
  async get(s: TessellationSettings, workers: number): Promise<{ tess: Tessellator; workers: number;
    pool: Pick<PoolTessellator, 'run'> }> {
    // (A new pool for another timeout too: a pool's is fixed.)
    const timeout = s.timeout ?? DEFAULT_TIMEOUT;
    const fallback = fallbackOf(s);
    const debug = keepsFailing(s);
    const key = `${s.backend}:${fallback ?? 'none'}:${s.cache}:${workers}:${timeout}:${debug}:${s.capCeiling ?? ''}:`
      + `${!!s.handheld}`;
    if (this.current?.key !== key) {
      this.dispose();
      // (Its limit a share of the browser's storage quota, a handheld's smaller: tess-cache's storageLimit.)
      const store = s.cache ? new IndexedDbStore({ name: CACHE_NAME, maxBytes: await storageLimit(!!s.handheld) })
        : undefined;
      const caches: CachedTessellator[] = [];
      const make = (b: Backend) => {
        const kept = debug && b === 'kerne';
        const options = b !== 'kerne' ? undefined : { ...(kept ? KEEP_FAILING : {}),
          ...(s.capCeiling !== undefined ? { capCeiling: s.capCeiling } : {}) };
        const pool = new PoolTessellator(
          () => webWorkerHandle(new Worker(new URL('./tess-worker.ts', import.meta.url), { type: 'module' })),
          { backend: { ...BACKENDS[b], ...(options && Object.keys(options).length ? { options } : {}) }, workers,
            timeoutMs: Math.max(0, timeout) * 1000 });
        // (Every backend here takes models, which StepTessellator passes through, adding the open-edge error and the
        // oracle's areas; OCCT's STEP route would get them written as STEP. After the cache, which keys on the model.)
        const step = new StepTessellator(pool);
        const cached = store && !kept ? new CachedTessellator(step, store) : undefined;
        if (cached) caches.push(cached);
        return { pool, tess: cached ?? step };
      };
      const first = make(s.backend);
      // (The fallback's tidying of a part (join, zip, fill, orient: seconds for some) in the primary's pool, not this
      // worker, which would stop handing out parts meanwhile.)
      const tess = fallback ? new FallbackTessellator(first.tess, make(fallback).tess,
        { tidier: poolTidier(first.pool, TIDY_MODULE) }) : first.tess;
      this.current = { key, tess, pool: first.pool, caches, debug, ...(store ? { limit: store.maxBytes } : {}) };
      this.pools++;
      try {
        await tess.init();
      } catch (e) {
        this.dispose();
        throw e;
      }
    }
    return { tess: this.current!.tess, workers: this.current!.pool.workers, pool: this.current!.pool };
  }

  /**
   * The backend's name and version (and the fallback's), the cache's counts (if it's on: both backends' summed, and
   * each's) and its limit in bytes, and the times new pools were made, once a pool exists.
   */
  describe(): { backend: string; cache?: CacheStats; caches?: { backend: string; stats: CacheStats }[];
    cacheLimit?: number; pools: number } | undefined {
    const c = this.current;
    if (!c) return undefined;
    const backend = `${c.tess.info.name} ${c.tess.info.version}${c.debug ? ` ${KEPT_FAILING}` : ''}`;
    if (!c.caches.length) return { backend, pools: this.pools };
    // (Each backend's cache's, the primary's first: counted since the pool was made.)
    const caches = c.caches.map((t) => ({ backend: t.info.name, stats: t.stats() }));
    const sum = (k: keyof CacheStats) => caches.reduce((n, x) => n + x.stats[k], 0);
    const cache: CacheStats = { hits: sum('hits'), failureHits: sum('failureHits'), misses: sum('misses'),
      errors: sum('errors') };
    return { backend, cache, caches, ...(c.limit !== undefined ? { cacheLimit: c.limit } : {}), pools: this.pools };
  }

  /** Stops the workers; pending requests fail. */
  dispose(): void {
    this.current?.tess.dispose();
    this.current = undefined;
  }
}

/** Empties the IndexedDB cache. */
export async function clearCache(): Promise<void> {
  await new IndexedDbStore({ name: CACHE_NAME }).clear();
}

/** Where the page remembers the build that last used the mesh cache (clearCacheForBuild). */
export const CACHE_BUILD_KEY = 'kerne-gui.cache-build';

/**
 * Empties the mesh cache the first time a build runs (`version`, the running one's: a new build has taken over),
 * before anything is meshed (Viewer.waitBeforeMeshing), as a safety net against entries an older build stored wrongly
 * (a timeout once kept a part on the fallback in every later load); remembered in `storage` once emptied. Whether it
 * emptied it. No version (tests, a page without one): nothing. Storage that can't be read or written: emptied each
 * time; a cache that can't be emptied: left, and tried again next time.
 */
export async function clearCacheForBuild(version: string, storage: Pick<Storage, 'getItem' | 'setItem'> | undefined,
  clear: () => Promise<void> = clearCache): Promise<boolean> {
  if (!version) return false;
  let last: string | null = null;
  try {
    last = storage?.getItem(CACHE_BUILD_KEY) ?? null;
  } catch { /* unknown: emptied */ }
  if (last === version) return false;
  try {
    await clear();
  } catch {
    return false;
  }
  try {
    storage?.setItem(CACHE_BUILD_KEY, version);
  } catch { /* not remembered: emptied again next time */ }
  return true;
}
