// poleClose: a face whose only loop is one use of an edge between two different vertices, both within their tolerance
// of a pole of the face's surface: a loop left open, its closure through the pole missing (trj3_s1-al-214 #6704's
// eight half-caps #1311 to #1330, each a half circle 0.81 and 0.82 mm from its pole at the file's 1.0 mm; each pair of
// faces is one cap split along a diameter through the pole). The loop is closed through the pole: a line from its end
// vertex to a vertex at the pole, and one from there to its start vertex, the face API's pole line joining them in
// (u, v) as it joins any two uses meeting at a pole. The pole's vertex is shared by every face closed through the
// same pole, and the lines by every face of one shell closed through the same vertices, so a cap's two halves meet
// along them (faces of two shells get lines of their own: two shells sharing an edge would be one). Only where both
// lines lie within the
// tolerance of the surface along their length (sampled, each point inverted onto it), not only at their ends: a chord
// across a curved cap can sag away from it.
//
// Runs before the curves' fixes, so they measure the lines (edgeTolerance grows a line's tolerance to its distance from
// the surfaces, vertexTolerance the pole vertex's). Rows are added; the result carries each row's given row, as
// coincidentEdges' does.

import { type BrepData, CURVE_KIND, LOOP_KIND, ORIENTATION, rowCount } from '@ncotb/cad-brep';
import { Geometry, type GeomModule } from '@ncotb/cad-geom';
import { ModelEdit } from '../edit.ts';
import { tolerances } from '../measure.ts';
import { type CoincidentResult, Topo } from './coincident.ts';

/** One face closed, as said in the diagnostic (ids). */
export interface Closed {
  face: number;
  edge: number;
  /** The two vertices' distances from the pole (mm), the lines' largest distances from the surface (from the end
   * vertex to the pole, then on to the start), and the tolerance they're within. */
  distances: [number, number];
  offSurface: [number, number];
  tolerance: number;
}

export type CloseResult = Pick<CoincidentResult, 'model' | 'vertexFrom' | 'edgeFrom' | 'coedgeFrom' | 'faceFrom'>
  & { closed: Closed[] };

type Vec = [number, number, number];
const dist = (a: Vec, b: Vec) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

interface Open {
  f: number;
  /** The loop's one coedge, its edge, and the vertices it runs from and to. */
  c: number;
  e: number;
  from: number;
  to: number;
  pole: Vec;
  distances: [number, number];
  off: [number, number];
  tol: number;
}

/** Points along each line, for its distance from the surface. */
const LINE_SAMPLES = 17;

/** The largest distance from the surface of the segment p to q (sampled, inverted over the surface's domain). */
function lineOff(g: Geometry, surface: number, dom: { u: [number, number]; v: [number, number] }, p: Vec, q: Vec):
  number {
  const pts = Array.from({ length: LINE_SAMPLES }, (_, i) => [0, 1, 2].map((k) => p[k]! + (q[k]! - p[k]!) * i /
    (LINE_SAMPLES - 1))).flat();
  const x = g.invertSurface(surface, pts, [dom.u[0], dom.u[1], dom.v[0], dom.v[1]], 1e-9);
  if (x.status !== 'ok') return Infinity;
  let worst = 0;
  for (let i = 0; i < LINE_SAMPLES; i++) worst = Math.max(worst, x.statuses[i] === 0 ? x.distance[i]! : Infinity);
  return worst;
}

/** The faces left open at a pole, each with its pole's point. */
function openAtPoles(g: Geometry, d: BrepData): Open[] {
  const tol = tolerances(d), out: Open[] = [];
  const point = (v: number): Vec => [d.vertex.point[3 * v]!, d.vertex.point[3 * v + 1]!, d.vertex.point[3 * v + 2]!];
  for (let f = 0; f < rowCount(d, 'face'); f++) {
    const l = d.face.firstLoop[f]!;
    if (d.face.loopCount[f] !== 1 || d.loop.kind[l] !== LOOP_KIND.edge || d.loop.count[l] !== 1) continue;
    const c = d.loop.first[l]!, e = d.coedge.edge[c]!, s = d.edge.start[e]!, en = d.edge.end[e]!;
    if (s < 0 || en < 0 || s === en) continue;
    const [from, to] = d.coedge.orientation[c] === ORIENTATION.reversed ? [en, s] : [s, en];
    const info = g.faceInfo(f);
    if (info.status !== 'ok' || !info.poles.length) continue;
    const surface = d.face.surface[f]!, dom = g.surfaceInfo(surface);
    if (dom.status !== 'ok') continue;
    const near = Math.max(tol.edge(e), tol.vertex(from), tol.vertex(to));
    for (const p of info.poles) {
      const [lo, hi] = p.isoU ? dom.v : dom.u;
      const mid = Number.isFinite(lo) && Number.isFinite(hi) ? (lo + hi) / 2 : 0;
      const S = g.evalSurface(surface, p.isoU ? [p.at, mid] : [mid, p.at], 0);
      if (S.status !== 'ok' || S.statuses[0] !== 0) continue;
      const pole: Vec = [S.values[0]!, S.values[1]!, S.values[2]!];
      const a = dist(point(from), pole), b = dist(point(to), pole);
      if (!(a <= near && b <= near)) continue;
      const off: [number, number] = [lineOff(g, surface, dom, point(to), pole), lineOff(g, surface, dom, pole,
        point(from))];
      if (off[0] <= near && off[1] <= near) out.push({ f, c, e, from, to, pole, distances: [a, b], off, tol: near });
      break;
    }
  }
  return out;
}

/** poleClose on a model: every face left open at a pole closed through it, or undefined where there's none. */
export function closeAtPoles(module: GeomModule, given: BrepData): CloseResult | undefined {
  const g = new Geometry(module, new Uint8Array(given.buffer));
  let open: Open[];
  try {
    open = openAtPoles(g, given);
  } finally {
    g.dispose();
  }
  if (!open.length) return undefined;
  // The poles' vertices (one per point, within the tolerance) and the lines (one per pair of vertices), then the
  // lines' curves appended before the topology's rows are.
  const poles: { point: Vec; row: number }[] = [], lines = new Map<string, { a: number; b: number; curve: number;
    length: number; row: number }>();
  // (Each face's first shell; -1 where none uses it.)
  const shellOf = new Int32Array(rowCount(given, 'face')).fill(-1);
  for (let k = rowCount(given, 'shell') - 1; k >= 0; k--) {
    for (let j = given.shell.first[k]!; j < given.shell.first[k]! + given.shell.count[k]!; j++) {
      shellOf[given.faceUse.face[j]!] = k;
    }
  }
  const edit = new ModelEdit(given), nv = rowCount(given, 'vertex');
  const vertexAt = (v: number): Vec => v >= nv ? poles[v - nv]!.point
    : [given.vertex.point[3 * v]!, given.vertex.point[3 * v + 1]!, given.vertex.point[3 * v + 2]!];
  const poleOf = (p: Vec, near: number) => {
    let k = poles.findIndex((q) => dist(q.point, p) <= near);
    if (k < 0) k = poles.push({ point: p, row: nv + poles.length }) - 1;
    return poles[k]!.row;
  };
  const line = (shell: number, a: number, b: number) => {
    const key = a < b ? `${shell}:${a}:${b}` : `${shell}:${b}:${a}`;
    let x = lines.get(key);
    if (!x) {
      const P = vertexAt(a), Q = vertexAt(b), length = dist(P, Q);
      const dir = [0, 1, 2].map((k) => (Q[k]! - P[k]!) / length);
      const curve = edit.addCurve3({ kind: CURVE_KIND.line, reals: [...P, ...dir, 1], ints: [] });
      lines.set(key, x = { a, b, curve, length, row: -1 });
    }
    return x;
  };
  const plan = open.map((o) => {
    const p = poleOf(o.pole, o.tol);
    return { o, p, out: line(shellOf[o.f]!, o.to, p), back: line(shellOf[o.f]!, p, o.from) };
  }).filter((x) => x.out.length > 0 && x.back.length > 0);
  if (!plan.length) return undefined;
  const t = new Topo(edit.finish());
  for (const q of poles) t.v.push({ point: q.point, tol: NaN, id: 0, from: -1 });
  for (const x of lines.values()) {
    x.row = t.e.length;
    t.e.push({ curve: x.curve, start: x.a, end: x.b, sameSense: 1, range: [0, x.length], tol: NaN, id: 0, from: -1 });
  }
  const closed: Closed[] = [];
  for (const { o, p, out, back } of plan) {
    const loop = t.l.find((L) => L.coedges.includes(o.c))!;
    // Each line run from the loop's end toward its start: forward where it was made that way.
    for (const [x, from] of [[out, o.to], [back, p]] as const) {
      t.c.push({ edge: x.row, orientation: x.a === from ? ORIENTATION.forward : ORIENTATION.reversed, pcurve: -1,
        range: [NaN, NaN], id: 0, from: -1 });
      loop.coedges.push(t.c.length - 1);
    }
    closed.push({ face: given.face.id[o.f]!, edge: given.edge.id[o.e]!, distances: o.distances, offSurface: o.off,
      tolerance: o.tol });
  }
  return { ...t.write(), closed };
}
