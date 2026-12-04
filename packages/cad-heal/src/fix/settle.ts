// The ends' gaps measured again after the fixes that change topology or move vertices (coincidentEdges,
// trimOvershoot, vertexOnEdge): they split edges and their p-curves at new or moved vertices, which the curves' fixes
// measured before they were there. Each edge's curve's ends against its vertices (vertexTolerance's rule) and each
// use's p-curve's ends through its surface (pcurveEnds' rule), tolerances grown to cover them where they're past, as
// the curves' fixes grow them: else healing the healed model again, as a fresh source, finds that work left.

import { type BrepData, LOOP_KIND, rowCount } from '@ncotb/cad-brep';
import { Geometry, type GeomModule } from '@ncotb/cad-geom';
import { ModelEdit } from '../edit.ts';
import type { HealFix } from '../options.ts';
import { edgeRange, givenEndGaps, measureGiven, pcurveImage, tolerances } from '../measure.ts';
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
          const [vs, ve] = [d.edge.start[e]!, d.edge.end[e]!];
          let gaps = [vs >= 0 ? gapTo(d, vs, P, 0) : NaN, ve >= 0 ? gapTo(d, ve, P, 1) : NaN];
          // Past a tolerance: measured as the curves' fixes measure a kept p-curve (measure.ts), since one not in
          // its curve's parameter is read at its own ends (the face API's too, while its edge's range is off it by
          // more than the tolerance): growing the tolerance to cover the range's gap would change how it's read.
          if (gaps.some((x, i) => x > Math.min(tol.edge(e), tol.vertex(i ? ve : vs)))) {
            // (The p-curve's parameters at the use's ends as the curves' fixes take them: the use's range, else its
            // finite domain, then the face API's travel; its ends the last of them.)
            const candidates = function* (): Generator<[number, number]> {
              if (Number.isFinite(r0) && Number.isFinite(r1)) return yield [r0, r1];
              const i = g.curveInfo(d.coedge.pcurve[c]!);
              if (Number.isFinite(i.lo) && Number.isFinite(i.hi)) yield [i.lo, i.hi];
              const p = g.facePieces(f), k = p.status === 'ok' ? p.coedge.indexOf(c) : -1;
              if (k >= 0 && p.coedge.lastIndexOf(c) === k) yield [p.travel[2 * k]!, p.travel[2 * k + 1]!];
            };
            const ends = () => {
              let last: [number, number] | undefined;
              for (const x of candidates()) last = x;
              return last;
            };
            const periodsOf = (): [number, number] => {
              const info = g.faceInfo(f);
              return info.status === 'ok' ? [info.uPeriod, info.vPeriod] : [0, 0];
            };
            const range = at(e), surface = d.face.surface[f]!;
            const m = range && measureGiven(g, d, c, surface, range, candidates, tol.edge(e), periodsOf);
            if (range && m && m.kind !== 'unmeasured') gaps = givenEndGaps(g, d, c, surface, range, m, ends, periodsOf);
          }
          need(e, vs, gaps[0]!, 2), need(e, ve, gaps[1]!, 2);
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
