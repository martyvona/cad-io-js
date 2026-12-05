// loopSense: a face on a surface closed one way (a cylinder, cone, sphere, a surface of revolution) whose loops run
// round the period in a way no face can bound, mended where taking one edge the other way round its closed curve
// makes them bound one: an edge between two vertices on a circle or ellipse that this face alone uses, its sense
// turned (Checking_Fixture_Clamping #8400's free circle, running through the half the face doesn't cover). Loops
// against their face's sense (a source's FACE_BOUND .F. disagreeing with its seams and poles) aren't this fix's: which
// of the loop and the face to turn are the neighbours' (faceBounds, below).
//
// The test, per face: its loops' winding W round the period, in the face's (u, v): each use's travel in u (its steps
// each the nearest way round), the steps between uses the nearest way round too, but at a pole or apex as they are
// (the loop runs along the pole there, as a cap's seam uses meet it at u = 0 and at the period). A face fails where W
// is two periods or more, or one on a surface with no pole or apex that way (bounds() says what it leaves to the
// mesher). Faces that fail are tried with each candidate; a face with exactly one candidate that passes takes it,
// else it is left, said. No rows change; the analysis keeps the source whole (senses aren't in its given columns).
//
// faceBounds, on the faces as healed, before orientShells: a face a shell uses whose loops run against its sense by
// cad-geom's loopSense (Geometry.faceSense: a loop against, none agreeing; the rule tess-kerne's mesher reads too)
// takes its neighbours' reading. A neighbour (a face sharing an edge with it, each using the edge once) counts where
// its own loops agree with its sense: by loopSense on a periodic surface, else by the oracle's measure (as judging
// takes it: no orientation flag, its area's sign clear of its error). Where every one that counts uses the shared
// edges the other way from the face (its loops agree with them), the face is turned (its sense flipped); where every
// one uses them the same way, or none counts, its loops are reversed (its sense kept, the source's); where they
// disagree, it is left, said.

import { type BrepData, decode, LOOP_KIND, ORIENTATION, rowCount } from '@ncotb/cad-brep';
import { Geometry, type GeomModule } from '@ncotb/cad-geom';
import { type FaceMeasure, JUDGE_PROJECT, JUDGE_REL_TOL, Oracle, type OracleModule } from '@ncotb/cad-oracle';
import { Topo } from './coincident.ts';
import { flipSenses, turnFaces } from './shells.ts';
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

/** faceBounds' result: the model, its coedge rows' map (new to old, its own inverse) and the faces settled (rows). */
export interface BoundsResult {
  model: BrepData;
  perm: Int32Array;
  /** Faces turned (senses flipped, loops kept): their loops agree with their neighbours'. */
  turned: number[];
  /** Faces whose loops were reversed (senses kept): their neighbours use the shared edges as they do, or none counts. */
  reversed: number[];
  /** Of `reversed`, those with no neighbour that counts. */
  alone: number[];
  /** Faces left: their neighbours disagree. */
  left: number[];
}

/** faceBounds' options: where the faces' oracle measures are already made, and the cheap test that gates it. */
export interface BoundsOptions {
  /** A face's oracle measure (as JUDGE_REL_TOL and JUDGE_PROJECT make it), where one is made; else faceBounds's own. */
  measure?: (face: number) => FaceMeasure | undefined;
  /**
   * Whether a face may run against its sense, given whether a neighbour uses an edge of it the same way (`clash`):
   * only these are read by loopSense (its cost, on every face, a tenth of healing's). None: every face a shell uses.
   */
  gate?: (face: number, clash: boolean) => boolean;
}

/**
 * Faces a shell uses whose loops run against their sense settled by their neighbours (the module comment), or
 * undefined where there's none.
 */
export function faceBounds(module: GeomModule, om: OracleModule, d: BrepData,
  { measure, gate }: BoundsOptions = {}): BoundsResult | undefined {
  const nf = rowCount(d, 'face');
  const inShell = new Uint8Array(nf);
  for (const f of d.faceUse.face) inShell[f] = 1;
  // Each edge's uses by the faces' edge loops: the face and the use's orientation; and the faces with an edge a
  // neighbour uses the same way (a clash: loops reversed, here or there).
  const uses = new Map<number, { f: number; o: number }[]>();
  for (let f = 0; f < nf; f++) {
    for (let l = d.face.firstLoop[f]!; l < d.face.firstLoop[f]! + d.face.loopCount[f]!; l++) {
      if (d.loop.kind[l] !== LOOP_KIND.edge) continue;
      for (let c = d.loop.first[l]!; c < d.loop.first[l]! + d.loop.count[l]!; c++) {
        const e = d.coedge.edge[c]!;
        (uses.get(e) ?? uses.set(e, []).get(e)!).push({ f, o: d.coedge.orientation[c]! });
      }
    }
  }
  const clash = new Uint8Array(nf);
  for (const u of uses.values()) {
    for (const x of u) for (const y of u) if (x.f !== y.f && x.o === y.o) clash[x.f] = 1;
  }
  using g = new Geometry(module, new Uint8Array(d.buffer));
  let oracle: Oracle | undefined;
  try {
    // Each face's loops against its sense, with it, or neither (can't tell, mixed, undecided), periodic or not.
    const verdicts = new Map<number, { periodic: boolean; v: 1 | 0 | -1 }>();
    const sense = (f: number) => {
      let x = verdicts.get(f);
      if (!x) {
        const s = g.faceSense(f, d.face.loopCount[f]!);
        const against = s.against.some((k) => k > 0), agrees = s.against.some((k) => k === 0);
        x = { periodic: s.status === 'ok' && s.periodic, v: s.status !== 'ok' ? -1 : against ? agrees ? -1 : 1
          : agrees ? 0 : -1 };
        verdicts.set(f, x);
      }
      return x;
    };
    const candidates: number[] = [];
    for (let f = 0; f < nf; f++) {
      if (!inShell[f] || (gate && !gate(f, !!clash[f]))) continue;
      const s = sense(f);
      if (s.v === 1) candidates.push(f);  // (a surface not periodic is never against: faceSense)
    }
    if (!candidates.length) return undefined;
    // A neighbour's loops with its sense: loopSense's verdict on a periodic surface, else the oracle's sign.
    const agrees = (f: number) => {
      const s = sense(f);
      if (s.periodic) return s.v === 0;
      const m = measure?.(f) ?? (oracle ??= new Oracle(om, d.buffer, { relTol: JUDGE_REL_TOL,
        projectMissing: JUDGE_PROJECT })).face(f);
      return m.area.status === 'ok' && !m.flags.includes('orientation') && m.area.value > 4 * m.area.error;
    };
    const turned: number[] = [], reversed: number[] = [], alone: number[] = [], left: number[] = [];
    for (const f of candidates) {
      // Per neighbour, whether each shared edge (used once by each) runs the other way (true) or the same.
      const ways = new Map<number, Set<boolean>>();
      for (let l = d.face.firstLoop[f]!; l < d.face.firstLoop[f]! + d.face.loopCount[f]!; l++) {
        if (d.loop.kind[l] !== LOOP_KIND.edge) continue;
        for (let c = d.loop.first[l]!; c < d.loop.first[l]! + d.loop.count[l]!; c++) {
          const u = uses.get(d.coedge.edge[c]!)!, mine = u.filter((x) => x.f === f);
          if (mine.length !== 1 || d.coedge.orientation[c]! > ORIENTATION.reversed) continue;
          for (const x of u) {
            if (x.f === f || x.o > ORIENTATION.reversed || u.filter((y) => y.f === x.f).length !== 1) continue;
            (ways.get(x.f) ?? ways.set(x.f, new Set()).get(x.f)!).add(x.o !== mine[0]!.o);
          }
        }
      }
      const said = new Set<boolean | undefined>();
      for (const [n, w] of ways) if (agrees(n)) said.add(w.size === 1 ? [...w][0] : undefined);
      if (!said.size) reversed.push(f), alone.push(f);
      else if (said.size > 1 || said.has(undefined)) left.push(f);
      else (said.has(true) ? turned : reversed).push(f);
    }
    if (!turned.length && !reversed.length) {
      return { model: d, perm: Int32Array.from({ length: rowCount(d, 'coedge') }, (_, i) => i), turned, reversed,
        alone, left };
    }
    const flipped = turned.length ? flipSenses(d, turned) : d;
    const t = turnFaces(flipped, new Set(reversed), false);
    return { model: t.model, perm: t.perm, turned, reversed, alone, left };
  } finally {
    oracle?.dispose();
  }
}
