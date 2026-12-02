// A result tidied before it's judged (FallbackTessellator's): a composite's faces from the fallback zipped where the
// join would leave them open (zipJoin), joined (joinResult), its sliver faces filled (fillResult) and its solids'
// shells facing into the material turned over (orientResult). On a large part that takes seconds, which on the thread
// that hands parts out holds every worker up: a Tidier runs it elsewhere (poolTidier: a pool's workers, tidyJob).

import { openBrep, type BrepData } from '@ncotb/cad-brep';
import { fillResult } from './fill.ts';
import { joinResult } from './join.ts';
import { orientResult } from './orient.ts';
import type { TessellationResult } from './tessellator.ts';
import { zipJoin } from './zip.ts';

export interface TidyOptions {
  /** The request's linear deflection. */
  deflection: number;
  zip: boolean;
  join: boolean;
  fill: boolean;
  /** fillResult's byTolerance. */
  fillTolerance: boolean;
  orient: boolean;
  /** A composite's faces from the fallback (zipped where the join would leave them open); none, nothing zipped. */
  taken?: readonly number[];
  /** orientResult's `healed`: where the part's healing oriented its shells, the backend whose mesh is turned. */
  healed?: { backend: string };
}

/** `r` tidied, for model `d`. */
export function tidyResult(d: BrepData, r: TessellationResult, o: TidyOptions): TessellationResult {
  const z = o.zip && o.taken ? zipJoin(d, r, o.deflection, new Set(o.taken)) : { result: r };
  const j = o.join ? joinResult(d, z.result, o.deflection, z.joined) : z.result;
  const f = o.fill ? fillResult(d, j, o.deflection, { byTolerance: o.fillTolerance }) : j;
  return o.orient ? orientResult(d, f, o.deflection, o.healed) : f;
}

/** What a Tidier is given: the part's model (its buffer, as a request's `data`), the result, how. */
export interface TidyRequest {
  model: Uint8Array;
  result: TessellationResult;
  options: TidyOptions;
}

/** Tidies a result somewhere (tidyResult's work, the same output). */
export type Tidier = (req: TidyRequest) => Promise<TessellationResult>;

/** tidyResult as a pool's job (tess-workers' `run`): the request's model opened in the worker. */
export function tidyJob(req: TidyRequest): TessellationResult {
  return tidyResult(openBrep(req.model), req.result, req.options);
}

/** What poolTidier needs of a pool: tess-workers' PoolTessellator.run. */
export interface TidyRunner {
  run<T>(job: { module: string; export: string }, input: unknown): Promise<T>;
}

/**
 * A Tidier running tidyJob in `pool`'s workers; `module` the specifier the workers import cad-scene by (a URL, or the
 * key a bundled worker entry gives it).
 */
export function poolTidier(pool: TidyRunner, module: string): Tidier {
  const job = { module, export: 'tidyJob' };
  return (req) => pool.run<TessellationResult>(job, req);
}
