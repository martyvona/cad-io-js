// A load's or Mesh again's summary in one line (the status line's when it's done, and the top of the problems
// dialog's): the time with healing's and meshing's shares, the profile and target, triangles, parts and faces, the
// backends and what the fallback meshed, the meshes asked for and how many the mesh cache answered, errors and
// warnings. Compact (6m10s, 2.1M tris), and only what says something: no fallback counts where it meshed nothing, no
// cached count where the cache answered none, no errors or warnings where there are none.

import { compact } from './compact.ts';
import type { Meshing } from './model-load.ts';

/** What a summary says. */
export interface LoadFacts {
  /** Milliseconds from the start to the model shown, meshed. */
  ms: number;
  triangles: number;
  /** The B-rep parts meshed and how many failed (none: a file with nothing to mesh, a glTF's). */
  parts?: { total: number; failed: number };
  /** What meshed them (model-load.ts). */
  meshing?: Pick<Meshing, 'meshedBy' | 'faces' | 'fallbackFaces' | 'healMs' | 'meshMs' | 'cacheRun'>;
  /** The meshing profile (a name, or custom) and the target, said where parts were meshed. */
  profile?: string;
  target?: string;
  /** Errors and warnings, the target's warnings not counted (problems.ts's problemCounts). */
  errors: number;
  warnings: number;
}

/** A duration in a few characters: 0.4s, 4.2s, 42s, 6m10s, 1h02m. */
export function duration(ms: number): string {
  const s = Math.max(0, ms) / 1000;
  if (Number(s.toFixed(1)) < 10) return `${s.toFixed(1)}s`;
  if (Math.round(s) < 60) return `${Math.round(s)}s`;
  const whole = Math.round(s);
  if (whole < 3600) return `${Math.floor(whole / 60)}m${String(whole % 60).padStart(2, '0')}s`;
  const min = Math.round(s / 60);
  return `${Math.floor(min / 60)}h${String(min % 60).padStart(2, '0')}m`;
}

/** `n` compacted with its noun, plural but for 1. */
const many = (n: number, one: string, more = `${one}s`) => `${compact(n)} ${n === 1 ? one : more}`;

/**
 * The summary: `6m10s (import 12s, heal 1m02s, mesh 4m56s); medium/rendering tess-kerne/smlib; 120 parts (2 failed),
 * 5.4k faces (smlib: 3 parts, 41 faces); 130 meshes (100 cached), 2.1M tris; 2 errors, 15 warnings` (the profile and
 * target, then the primary backend and the fallback; the fallback's share of the parts and faces where it meshed
 * any). A share of the time under a hundredth of it is left out (import, what's left: reading, importing,
 * handing the meshes over; healing with healing off), and the breakdown with it where one share is all of it. The
 * meshes: the backends' requests (the primary's for each part, the fallback's where it was asked), as the mesh
 * cache counted them (`cacheRun`; none said with the cache off).
 */
export function loadSummary(f: LoadFacts): string {
  const out: string[] = [];
  const m = f.meshing, meshed = !!f.parts?.total;
  let time = duration(f.ms);
  if (meshed && m && m.healMs !== undefined && m.meshMs !== undefined) {
    const heal = m.healMs, mesh = m.meshMs, rest = Math.max(0, f.ms - heal - mesh);
    const shares = ([['import', rest], ['heal', heal], ['mesh', mesh]] as const).filter(([, v]) => v >= f.ms / 100);
    if (shares.length > 1) time += ` (${shares.map(([k, v]) => `${k} ${duration(v)}`).join(', ')})`;
  }
  out.push(time);
  const by = m?.meshedBy;
  if (meshed) {
    const how = [f.profile, f.target].filter(Boolean).join('/');
    const backends = by ? (by.fallback ? `${by.primary}/${by.fallback}` : by.primary) : '';
    if (how || backends) out.push([how, backends].filter(Boolean).join(' '));
    let parts = many(f.parts!.total, 'part') + (f.parts!.failed ? ` (${compact(f.parts!.failed)} failed)` : '');
    if (m?.faces) parts += `, ${many(m.faces, 'face')}`;
    const toFallback = by ? by.parts.fallback + by.parts.mixed : 0, faces = m?.fallbackFaces ?? 0;
    if (by?.fallback && (toFallback || faces)) {
      parts += ` (${by.fallback}: ${[toFallback ? many(toFallback, 'part') : '', faces ? many(faces, 'face') : '']
        .filter(Boolean).join(', ')})`;
    }
    out.push(parts);
  }
  // The meshes asked for (where the cache counted them) beside the triangles they made.
  const run = m?.cacheRun;
  let tris = `${compact(f.triangles)} tris`;
  if (meshed && run?.length) {
    const hits = run.reduce((n, r) => n + r.hits, 0), all = hits + run.reduce((n, r) => n + r.misses, 0);
    if (all) tris = `${many(all, 'mesh', 'meshes')}${hits ? ` (${compact(hits)} cached)` : ''}, ${tris}`;
  }
  out.push(tris);
  const problems = [f.errors ? many(f.errors, 'error') : '', f.warnings ? many(f.warnings, 'warning') : '']
    .filter(Boolean).join(', ');
  if (problems) out.push(problems);
  return out.join('; ');
}
