// loopSense: a face on a surface closed one way (a cylinder, cone, sphere, a surface of revolution) whose loops run
// round the period in a way no face can bound, mended where taking one edge the other way round its closed curve
// makes them bound one: an edge between two vertices on a circle or ellipse that this face alone uses, its sense
// turned (Checking_Fixture_Clamping #8400's free circle, running through the half the face doesn't cover). Loops
// against their face's sense (a source's FACE_BOUND .F. disagreeing with its seams and poles) aren't this fix's: which
// of the loop and the face to turn is open (the dev notes).
//
// The test, per face: its loops' winding W round the period, in the face's (u, v): each use's travel in u (its steps
// each the nearest way round), the steps between uses the nearest way round too, but at a pole or apex as they are
// (the loop runs along the pole there, as a cap's seam uses meet it at u = 0 and at the period). A face fails where W
// is two periods or more, or one on a surface with no pole or apex that way (bounds() says what it leaves to the
// mesher). Faces that fail are tried with each candidate; a face with exactly one candidate that passes takes it,
// else it is left, said. No rows change; the analysis keeps the source whole (senses aren't in its given columns).

import { type BrepData, decode, LOOP_KIND, ORIENTATION, rowCount } from '@ncotb/cad-brep';
import { Geometry, type GeomModule } from '@ncotb/cad-geom';
import { Topo } from './coincident.ts';
import type { RowsFrom } from './touch.ts';

/** One face mended or left, as said (ids). */
export interface Sensed {
  face: number;
  /** The edge taken the other way round its curve. */
  edge: number;
  /** The face's winding round the period before, in periods. */
  winding: number;
}

export type SenseResult = RowsFrom & { sensed: Sensed[]; refused: { face: number; why: string }[] };

/** Samples per use for its travel. */
const SAMPLES = 32;
/**
 * How far a use's (u, v) may lie from its edge's point before its winding isn't told, in the largest of the part's
 * tolerance, the edge's and the face API's own error placing uses it projects (a line projected onto a cylinder).
 */
const OFF = 10;

/**
 * The winding of face f's loops round the surface's period P (in periods), or undefined where it can't be told (not
 * closed exactly one way, a use not evaluated, or its (u, v) off its edge: a p-curve in another parameter than its
 * edge's, which pcurveReparam mends later).
 */
export function faceWinding(g: Geometry, d: BrepData, f: number): { w: number; period: number; poles: number }
  | undefined {
  const s = d.face.surface[f]!, si = g.surfaceInfo(s), u0 = d.part.uncertainty[0]!;
  const fi = g.faceInfo(f), tol = Math.max(Number.isFinite(u0) && u0 > 0 ? u0 : 1e-6,
    fi.status === 'ok' && Number.isFinite(fi.placedError) ? fi.placedError : 0);
  if (si.status !== 'ok' || (si.uPeriod > 0) === (si.vPeriod > 0)) return undefined;
  // (c: the periodic coordinate; o: the other.)
  const c = si.uPeriod > 0 ? 0 : 1, o = 1 - c, P = c ? si.vPeriod : si.uPeriod;
  const sing = g.surfaceSingularities(s);
  if (sing.status !== 'ok') return undefined;
  // (Poles and apexes along the periodic coordinate: lines of constant `o`; a half cone's loop runs along its apex as
  // a cap's along its pole.)
  const poles = sing.singularities.filter((x) => (x.kind === 'pole' || x.kind === 'apex') && x.isoU === (c === 1))
    .map((x) => x.at);
  const atPole = (x: number) => poles.some((p) => Math.abs(x - p) <= 1e-7 * Math.max(1, Math.abs(p)));
  const round = (x: number) => x - P * Math.round(x / P);
  let w = 0;
  for (let l = d.face.firstLoop[f]!; l < d.face.firstLoop[f]! + d.face.loopCount[f]!; l++) {
    if (d.loop.kind[l] !== LOOP_KIND.edge) continue;
    const ends: [number[], number[]][] = [];
    for (let k = d.loop.first[l]!; k < d.loop.first[l]! + d.loop.count[l]!; k++) {
      const r = g.edgeParams(d.coedge.edge[k]!);
      if (r.status !== 'ok') return undefined;
      const ts = Array.from({ length: SAMPLES + 1 }, (_, i) => i === SAMPLES ? r.t1
        : r.t0 + (r.t1 - r.t0) * i / SAMPLES);
      if (d.coedge.orientation[k] === ORIENTATION.reversed) ts.reverse();
      const q = g.evalCoedge(k, ts, 0);
      if (q.status !== 'ok' || q.statuses.some((x) => x)) return undefined;
      const st = q.values.length / ts.length, at = (i: number) => [q.values[st * i]!, q.values[st * i + 1]!];
      const E = d.coedge.edge[k]!, curve = d.edge.curve[E]!, off = OFF * Math.max(tol, d.edge.tolerance[E]! || 0);
      if (curve >= 0) {
        const xyz = g.evalCurve(curve, ts, 0), uv = g.evalSurface(s, Float64Array.from(ts.flatMap((_, i) => at(i))), 0);
        if (xyz.status !== 'ok' || uv.status !== 'ok') return undefined;
        const cs = xyz.values.length / ts.length, ss = uv.values.length / ts.length;
        for (let i = 0; i < ts.length; i++) {
          if (Math.hypot(xyz.values[cs * i]! - uv.values[ss * i]!, xyz.values[cs * i + 1]! - uv.values[ss * i + 1]!,
            xyz.values[cs * i + 2]! - uv.values[ss * i + 2]!) > off) return undefined;
        }
      }
      // (A use through a pole, not only to it: a meridian, its u turning half a period there; not told.)
      for (let i = 1; i < ts.length - 1; i++) if (atPole(at(i)[o]!)) return undefined;
      for (let i = 1; i < ts.length; i++) {
        // (A step from or to a pole: its u isn't the curve's, so it says nothing.)
        if (atPole(at(i)[o]!) || atPole(at(i - 1)[o]!)) continue;
        w += round(at(i)[c]! - at(i - 1)[c]!);
      }
      ends.push([at(0), at(ts.length - 1)]);
    }
    for (let i = 0; i < ends.length; i++) {
      const a = ends[i]![1], b = ends[(i + 1) % ends.length]![0], step = b[c]! - a[c]!;
      w += atPole(a[o]!) && atPole(b[o]!) ? step : round(step);
    }
  }
  return { w: w / P, period: P, poles: poles.length };
}

/**
 * Whether a face's winding can bound it, as far as healing can tell without the mesher's rules for the side a pole
 * is on: twice or more round can't; once round can't on a surface with no pole or apex that way (a cylinder's); a
 * winding not near a whole number, or once round with a pole (a cap, or a loop against its face's sense, the
 * mesher's to judge), is taken as bounding.
 */
function bounds(x: NonNullable<ReturnType<typeof faceWinding>>): boolean {
  const n = Math.round(x.w);
  if (Math.abs(x.w - n) > 0.25 || n === 0) return true;
  return Math.abs(n) === 1 && x.poles > 0;
}

/** loopSense on a model: its faces mended, or undefined where none fails the test. */
export function senseLoops(module: GeomModule, d: BrepData): SenseResult | undefined {
  const faces = rowCount(d, 'face');
  const uses = new Map<number, number[]>();
  for (let k = 0; k < rowCount(d, 'coedge'); k++) {
    const e = d.coedge.edge[k]!;
    uses.set(e, [...uses.get(e) ?? [], k]);
  }
  let failing: { f: number; w: number }[] = [];
  {
    using g = new Geometry(module, new Uint8Array(d.buffer));
    for (let f = 0; f < faces; f++) {
      const x = faceWinding(g, d, f);
      if (x && !bounds(x)) {
        failing.push({ f, w: x.w });
      }
    }
  }
  if (!failing.length) return undefined;
  const t = new Topo(d), sensed: Sensed[] = [], refused: SenseResult['refused'] = [];
  for (const { f, w } of failing) {
    const loops = t.f[f]!.loops.filter((l) => t.l[l]!.kind === LOOP_KIND.edge);
    const cands: number[] = [];
    for (const l of loops) {
      for (const k of t.l[l]!.coedges) {
        const e = t.c[k]!.edge;
        // (A closed edge has no other arc: turning it turns its use, as a loop reversed does.)
        const E = t.e[e]!;
        if (uses.get(e)!.length !== 1 || E.curve < 0 || E.start < 0 || E.start === E.end) continue;
        const kind = decode.curve(d, E.curve).kind;
        if (kind === 'circle' || kind === 'ellipse') cands.push(e);
      }
    }
    const pass = cands.filter((e) => {
      const m = turned(new Topo(d), e).write().model;
      using g = new Geometry(module, new Uint8Array(m.buffer));
      const x = faceWinding(g, m, f);
      return !!x && bounds(x);
    });
    const id = d.face.id[f]!;
    if (pass.length !== 1) {
      refused.push({ face: id, why: pass.length ? `${pass.length} edges each make it bound a region taken the other way`
        : 'no edge of it alone on a closed curve makes it bound a region taken the other way' });
      continue;
    }
    turned(t, pass[0]!);
    sensed.push({ face: id, winding: w, edge: t.e[pass[0]!]!.id });
  }
  if (!sensed.length) {
    const ident = (n: number) => Int32Array.from({ length: n }, (_, i) => i);
    return { model: d, vertexFrom: ident(rowCount(d, 'vertex')), edgeFrom: ident(rowCount(d, 'edge')),
      coedgeFrom: ident(rowCount(d, 'coedge')), faceFrom: ident(faces), sensed, refused };
  }
  return { ...t.write(), sensed, refused };
}

/**
 * Edge e on t taken the other way round its closed curve between its vertices, t given back: its sense turned, its
 * range dropped (the face API derives it from the vertices, the sense choosing the arc), its use's p-curve and range
 * dropped (an exact one holds on either arc, but a fitted one only over the arc it had).
 */
function turned(t: Topo, e: number): Topo {
  const E = t.e[e]!;
  E.sameSense = E.sameSense ? 0 : 1;
  E.range = [NaN, NaN];
  for (const C of t.c) if (C.edge === e) C.pcurve = -1, C.range = [NaN, NaN];
  return t;
}
