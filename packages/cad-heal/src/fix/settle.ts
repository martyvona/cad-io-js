// The ends' gaps measured again after the fixes that change topology or move vertices (coincidentEdges,
// trimOvershoot, vertexOnEdge): they split edges and their p-curves at new or moved vertices, which the curves' fixes
// measured before they were there. Each edge's curve's ends against its vertices (vertexTolerance's rule) and each
// use's p-curve's ends through its surface (pcurveEnds' rule), tolerances grown to cover them where they're past, as
// the curves' fixes grow them: else healing the healed model again, as a fresh source, finds that work left.

import { type BrepData, LOOP_KIND, rowCount } from '@ncotb/cad-brep';
import { Geometry, type GeomModule } from '@ncotb/cad-geom';
import { ModelEdit } from '../edit.ts';
import type { HealFix } from '../options.ts';
import { edgeRange, pcurveImage, tolerances } from '../measure.ts';
import { curveEndGaps, gapTo } from './ends.ts';
import { Growth } from './growth.ts';
import { GROWTH } from './tolerance.ts';

/** The model with its tolerances grown where its ends' gaps are past them, and the growth said; none where none. */
export function settleEnds(geom: GeomModule, d: BrepData, fixes: ReadonlySet<HealFix>):
  { model: BrepData; growth: Growth } | undefined {
  const byV = fixes.has('vertexTolerance'), byEnds = fixes.has('pcurveEnds');
  if (!byV && !byEnds) return undefined;
  using g = new Geometry(geom, new Uint8Array(d.buffer));
  const tol = tolerances(d), nv = rowCount(d, 'vertex'), ne = rowCount(d, 'edge');
  const needV = new Float64Array(nv), needE = new Float64Array(ne);
  const whyV = new Uint8Array(nv), whyE = new Uint8Array(ne);
  const at = (e: number): [number, number] | undefined => {
    const r0 = d.edge.range[2 * e]!, r1 = d.edge.range[2 * e + 1]!;
    return Number.isFinite(r0) && Number.isFinite(r1) ? [r0, r1] : edgeRange(g, e);
  };
  // (Bit 1 vertexTolerance's, bit 2 pcurveEnds'.)
  const need = (e: number, v: number, gap: number, bit: number) => {
    if (!(gap > 0) || v < 0) return;
    if (gap > needV[v]!) needV[v] = gap;
    if (gap > needE[e]!) needE[e] = gap;
    whyV[v]! |= bit, whyE[e]! |= bit;
  };
  if (byV) {
    for (let e = 0; e < ne; e++) {
      const r = d.edge.curve[e]! >= 0 ? at(e) : undefined;
      if (!r) continue;
      const [a, b] = curveEndGaps(g, d, e, r);
      need(e, d.edge.start[e]!, a, 1), need(e, d.edge.end[e]!, b, 1);
    }
  }
  if (byEnds) {
    for (let f = 0; f < rowCount(d, 'face'); f++) {
      for (let l = d.face.firstLoop[f]!; l < d.face.firstLoop[f]! + d.face.loopCount[f]!; l++) {
        if (d.loop.kind[l] !== LOOP_KIND.edge) continue;
        for (let c = d.loop.first[l]!; c < d.loop.first[l]! + d.loop.count[l]!; c++) {
          const e = d.coedge.edge[c]!;
          if (d.coedge.pcurve[c]! < 0) continue;
          // (The use's range: the p-curve's parameters at the edge's start and end, else the edge's own.)
          const r0 = d.coedge.range[2 * c]!, r1 = d.coedge.range[2 * c + 1]!;
          const r = Number.isFinite(r0) && Number.isFinite(r1) ? [r0, r1] as [number, number] : at(e);
          if (!r) continue;
          const P = pcurveImage(g, d, c, d.face.surface[f]!, r);
          if (!P) continue;
          need(e, d.edge.start[e]!, gapTo(d, d.edge.start[e]!, P, 0), 2);
          need(e, d.edge.end[e]!, gapTo(d, d.edge.end[e]!, P, 1), 2);
        }
      }
    }
  }
  const growth = new Growth(tol.size, tol.part), edit = new ModelEdit(d);
  const fixesOf = (bits: number) => [...bits & 1 ? ['vertexTolerance' as const] : [],
    ...bits & 2 ? ['pcurveEnds' as const] : []];
  let grew = false;
  for (let v = 0; v < nv; v++) {
    if (!(needV[v]! > tol.vertex(v))) continue;
    edit.set('vertex', 'tolerance', v, GROWTH * needV[v]!);
    growth.add('vertex', d.vertex.id[v]!, tol.vertex(v), GROWTH * needV[v]!, fixesOf(whyV[v]!)), grew = true;
  }
  for (let e = 0; e < ne; e++) {
    if (!(needE[e]! > tol.edge(e))) continue;
    edit.set('edge', 'tolerance', e, GROWTH * needE[e]!);
    growth.add('edge', d.edge.id[e]!, tol.edge(e), GROWTH * needE[e]!, fixesOf(whyE[e]!)), grew = true;
  }
  return grew ? { model: edit.finish(), growth } : undefined;
}
