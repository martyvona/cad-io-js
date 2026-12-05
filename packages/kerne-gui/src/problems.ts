// The errors and warnings of loading or meshing a model again (the importer's and the meshing's: parts that failed to
// build or mesh, or timed out, faces that failed to mesh; OCCT's messages, shells turned over, ...), in a modal with a
// list of each: shown once meshing is done when there are errors, and from About at any time; each failed face's cause
// where its backend said one (tess-kerne's by-cause diagnostic, an info: tess-kerne/causes). The target's warnings
// (meshes kept that miss one of its limits: cad-scene's judgeByTarget and FallbackTessellator) are listed apart and not
// counted: nearly every mesh has some. Never in the console.

import { TARGET_NAMES, type Diagnostic } from '@ncotb/cad-scene';
import { CAUSES_HEAD, failedCauses } from '@ncotb/tess-kerne/causes';
import { showDialog } from './dialog.ts';
import type { CacheRun, MeshedBy, Meshing } from './model-load.ts';
import type { NodeModel } from './model.ts';
import { formatIds, nodeStepIds } from './step-ids.ts';

/** `n` of a thing, plural unless one: `3 warnings`, `1 error`. */
export const count = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;

/**
 * Whose meshes a model's parts have, in words (the dialog's): `12 parts meshed: 9 by tess-kerne (the primary backend),
 * 2 by smlib (the fallback backend), 1 by tess-kerne with some of its faces by smlib`; without a fallback, all the
 * primary's; '' with none meshed.
 */
export function meshedByText(m: MeshedBy): string {
  const { primary, fallback, parts } = m, n = parts.primary + parts.fallback + parts.mixed;
  if (!n) return '';
  if (!fallback) return `${count(n, 'part')} meshed, by ${primary} (no fallback backend).`;
  return `${count(n, 'part')} meshed: ${parts.primary} by ${primary} (the primary backend), ${parts.fallback} by ` +
    `${fallback} (the fallback backend), ${parts.mixed} by ${primary} with some of ${parts.mixed === 1 ? 'its'
      : 'their'} faces by ${fallback}.`;
}

/**
 * The mesh cache over the last load or Mesh again in words: its requests answered from the cache and meshed anew, each
 * backend's (the cached failures among the answers said); '' with no requests.
 */
export function cacheRunText(run: readonly CacheRun[]): string {
  const sum = (k: 'hits' | 'misses' | 'failures') => run.reduce((n, r) => n + r[k], 0);
  const hits = sum('hits'), misses = sum('misses'), failures = sum('failures');
  if (!hits && !misses) return '';
  const each = (k: 'hits' | 'misses') => run.length > 1 ? ` (${run.map((r) => `${r[k]} ${r.backend}`).join(', ')})`
    : ` (${run[0]!.backend})`;
  return `The last meshing's ${count(hits + misses, 'mesh request')}: ${hits} answered by the mesh cache${each('hits')}`
    + `${failures ? `, ${failures} of them cached failures` : ''}, ${misses} meshed anew${each('misses')}.`;
}

/** What the dialog lists, each kind in a list of its own: `target` the target's warnings, the other warnings apart. */
export type Problem = 'error' | 'warning' | 'target';

const UNDER_TARGET = new RegExp(`\\bunder the (${TARGET_NAMES.join('|')}) target\\b`);

/** A warning of a target's judge: its message says it's under the target. */
export const targetWarning = (d: Diagnostic) => d.severity === 'warning' && UNDER_TARGET.test(d.message);

/** The diagnostics of one kind: errors, warnings (the target's not), or the target's warnings. */
export const ofKind = (diagnostics: readonly Diagnostic[], kind: Problem) => diagnostics.filter((d) => kind === 'error'
  ? d.severity === 'error' : kind === 'warning' ? d.severity === 'warning' && !targetWarning(d) : targetWarning(d));

/** How many errors and warnings (the target's not), as the status line and the dialog's title say them: '' for none. */
export function problemCounts(diagnostics: readonly Diagnostic[]): string {
  const e = ofKind(diagnostics, 'error').length, w = ofKind(diagnostics, 'warning').length;
  return [e ? count(e, 'error') : '', w ? count(w, 'warning') : ''].filter(Boolean).join(', ');
}

/**
 * The diagnostics of one kind, in the order met, as rows: where, and the message, a failed-faces error's causes
 * (faceCausesOf), each with its faces, on a line after it (the cell keeps line breaks), as a warning names its faces'
 * defects in its message: errors and warnings alike two columns.
 */
export function problemRows(diagnostics: readonly Diagnostic[], kind: Problem = 'error'): [string, string][] {
  return ofKind(diagnostics, kind).map((d) => {
    const causes = causesText(diagnostics, d);
    return [`${d.severity}${d.source ? ` #${d.source.id}` : ''}`, causes ? `${d.message}\n${causes}` : d.message];
  });
}

/** Whether a sorted array holds a value. */
function holds(sorted: Uint32Array, v: number): boolean {
  let lo = 0, hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid]! < v) lo = mid + 1;
    else hi = mid;
  }
  return sorted[lo] === v;
}

/**
 * The diagnostics pertaining to a node (its context menu's errors and warnings), in order, infos among them (a failed
 * face's cause): an assembly's own (its occurrence's and component's STEP ids) and those of everything below it; a
 * part's own (its placement's, product's and shape representation's) and those of everything in its B-rep model (its
 * faces', edges', vertices', curves', ... ids: `idsOf`, by part index, sorted: step-ids.ts's modelIds, where the page
 * holds the model) or its mesh's faces; a face's, edge's, curve's, vertex's or point's own, and its part's that name
 * it (`#id`: failed faces); the faces, edges and vertices groups none. A top node's include the file's own too: those
 * no node covers (no STEP source, or one outside every part and assembly: a unit, a style, a reference beyond the
 * file).
 */
export function itemDiagnostics(model: NodeModel, id: number, diagnostics: readonly Diagnostic[],
  idsOf: (part: number) => Uint32Array | undefined): Diagnostic[] {
  const n = model.nodes[id]!;
  const step = (d: Diagnostic) => d.source?.format === 'step' ? d.source.id : undefined;
  const item = n.face?.source ?? n.item?.source;
  if (item !== undefined) {
    if (item === null) return [];
    const face = item, own = new Set(nodeStepIds(model, model.partOf(id)));
    if (!nodeStepIds(model, id).length) return [];
    const named = new RegExp(`#${face}(?!\\d)`);
    return diagnostics.filter((d) => {
      const s = step(d);
      return s === face || s !== undefined && own.has(s) && named.test(d.message);
    });
  }
  if (n.kind !== 'assembly' && n.kind !== 'part') return [];
  // Whether an id is under a node: its own and its descendants', its parts' models' and meshes' faces'.
  const covers = (top: number) => {
    const ids = new Set<number>(), parts = new Set<number>();
    const walk = (k: number) => {
      const m = model.nodes[k]!;
      for (const i of nodeStepIds(model, k)) ids.add(i);
      if (m.kind !== 'part') {
        for (const c of m.children ?? []) walk(c);
        return;
      }
      parts.add(m.object!.userData.part as number);
      if (!m.object!.userData.stepFaces) return;
      m.object!.traverse((o) => {
        for (const key of ['faces', 'failedFaces']) {
          for (const f of (o.userData[key] as number[] | undefined) ?? []) ids.add(f);
        }
      });
    };
    walk(top);
    return (i: number) => ids.has(i) || [...parts].some((p) => {
      const a = idsOf(p);
      return !!a && holds(a, i);
    });
  };
  const inside = covers(id);
  const top = n.parent < 0;
  const anywhere = top ? model.roots.map(covers) : [];
  return diagnostics.filter((d) => {
    const s = step(d);
    return s === undefined ? top : inside(s) || top && !anywhere.some((f) => f(s));
  });
}

/**
 * Each failed face's cause, by its STEP id: as its backend said it (tess-kerne's), else as the target's judge did (its
 * error naming the face, `face #ID: <why> (...)`, the why and after).
 */
export function faceCausesOf(diagnostics: readonly Diagnostic[]): Map<number, string> {
  const out = failedCauses({ diagnostics });
  for (const d of diagnostics) {
    const m = d.severity === 'error' && d.source ? /^face #(\d+): ([^]*)$/.exec(d.message) : null;
    if (m && Number(m[1]) === d.source!.id && !out.has(d.source!.id)) out.set(d.source!.id, m[2]!);
  }
  return out;
}

/**
 * A failed-faces error's causes, as "<status>: <cause> (#id, ...)" joined by "; ": its part's by-cause diagnostic
 * (the same source), which names every face the error does (the error at most 10); '' for another error or where
 * none was said.
 */
function causesText(diagnostics: readonly Diagnostic[], error: Diagnostic): string {
  if (!error.source || !/faces failed to mesh/.test(error.message)) return '';
  const by = new Map<string, number[]>();
  for (const d of diagnostics) {
    if (d.source?.id !== error.source.id || !d.message.startsWith(CAUSES_HEAD)) continue;
    for (const [id, cause] of failedCauses({ diagnostics: [d] })) by.set(cause, [...(by.get(cause) ?? []), id]);
  }
  return [...by].map(([cause, ids]) => `${cause} (${ids.map((i) => `#${i}`).join(', ')})`).join('; ');
}

/** The STEP ids diagnostics of one kind came from, each once, in the rows' order (what its Copy button copies). */
export function problemIds(diagnostics: readonly Diagnostic[], kind: Problem = 'error'): number[] {
  return [...new Set(ofKind(diagnostics, kind).flatMap((d) => d.source ? [d.source.id] : []))];
}

/** Text to the clipboard where the page may write it (a secure context), else shown in a prompt to copy. */
export async function copyText(text: string, what: string): Promise<boolean> {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch { /* shown instead */ }
  }
  window.prompt(what, text);
  return false;
}

/**
 * Shows a model's errors and warnings in a modal (a load's once meshed, when it has errors; About's link at any time),
 * or with `item` (a node in words, `nut_1 and everything in it`: its context menu) those pertaining to it
 * (itemDiagnostics):
 * a list of each, scrolling on its own, or "None."; a Copy button for each kind's ids; from `meshing`, whose meshes
 * the model's parts have (meshedByText) and the mesh cache's part in the last meshing (cacheRunText); `summary` first,
 * the load's (load-summary.ts), for the whole model's. Resolves when it's closed.
 */
export async function showProblems(name: string, diagnostics: readonly Diagnostic[], item?: string,
  meshing?: Pick<Meshing, 'meshedBy' | 'cacheRun'>, summary?: string): Promise<void> {
  const meshed = [meshing?.meshedBy ? meshedByText(meshing.meshedBy) : '',
    meshing?.cacheRun ? cacheRunText(meshing.cacheRun) : ''].filter(Boolean).join(' ');
  const section = (kind: Problem, heading: string) => {
    const rows = problemRows(diagnostics, kind);
    const h = document.createElement('h3');
    h.textContent = `${heading} (${rows.length})`;
    const box = document.createElement('div');
    box.className = `table ${kind}s`;
    if (rows.length) {
      const table = document.createElement('table');
      for (const cells of rows) {
        const row = table.insertRow();
        for (const c of cells) row.insertCell().textContent = c;
      }
      box.append(table);
    } else {
      const p = document.createElement('p');
      p.className = 'none';
      p.textContent = 'None.';
      box.append(p);
    }
    const div = document.createElement('div');
    div.append(h, box);
    return div;
  };
  const copy = (kinds: Problem[], label: string) => {
    const ids = [...new Set(kinds.flatMap((k) => problemIds(diagnostics, k)))];
    return { label, value: `copy-${kinds[0]}s`, disabled: !ids.length,
      // The ids, as Selection's Select by ID reads them; the dialog stays open.
      action: (b: HTMLButtonElement) => void copyText(formatIds(ids), 'The STEP ids:').then((copied) => {
        if (!copied) return;
        b.textContent = `Copied ${count(ids.length, 'ID')}`;
        setTimeout(() => { b.textContent = label; }, 2000);
      }) };
  };
  const errors = ofKind(diagnostics, 'error').length;
  await showDialog({ title: `${name}: ${problemCounts(diagnostics) || 'no errors or warnings'}`, error: errors > 0,
    body: [...(summary ? [summary] : []), `${item ? `Those of ${item}, f` : 'F'}rom reading the file, healing it and meshing ` +
      'it; #n is the STEP instance (the part\'s shape ' +
      'representation, or the entity itself) it came from; the Copy buttons copy them, for Selection\'s Select by ' +
      'ID. The target\'s warnings, meshes kept that miss one of its limits, aren\'t counted.',
    ...(meshed ? [meshed] : []),
    section('error', 'Errors'), section('warning', 'Warnings'), section('target', 'Target warnings')],
    // (Drawn right to left from the primary: Copy error IDs, Copy warning IDs, OK.)
    buttons: [{ label: 'OK', value: 'ok', primary: true }, copy(['warning', 'target'], 'Copy warning IDs'),
      copy(['error'], 'Copy error IDs')] });
}

