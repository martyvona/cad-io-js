// BrepBuilder: what importers write a part's B-rep with, a row at a time (each add returns the row's index), packed
// into one buffer by `finish`, which writes the topology in the canonical model's forms (canonical.ts) whatever forms
// it was given in. It checks what would make the buffer unreadable (references forward or out of range,
// wrong dimensions, missing values) and throws, those being its caller's bugs; values a source can get wrong (radii,
// knots, unit directions, closed loops) are validateBrep's.

import { canonical } from './canonical.ts';
import { clampCurve, clampSurface } from './clamp.ts';
import { acrossJunction, curveEvaluator, surfaceEvaluator } from './geometry.ts';
import { writeColumns } from './columns.ts';
import { Copier, type Draw } from './copy.ts';
import { COLUMNS, type BrepData, MODEL_LAYOUT, openBrep, rowCount } from './data.ts';
import * as dec from './decode.ts';
import {
  BODY_KIND, BOUND, CURVE_FORMS, CURVE_KIND, ITEM_KIND, LOGICAL, LOOP_KIND, ORIENTATION, SHELL_DECLARED,
  SHELL_KIND, SURFACE_FORMS, SURFACE_KIND, TRANSITIONS, TRIM_PREFERENCES, type ColumnType, type TableName,
} from './layout.ts';
import { compose, IDENTITY, type Similarity, similarity } from './transform.ts';
import type { Body, Copy, Curve, Edge, Face, Item, Logical, PartInfo, Placement, Point, Shell, Surface, Vertex } from
  './types.ts';
import type { BrepDiagnostic } from './validate.ts';

type Typed = Uint8Array | Int32Array | Uint32Array | Float64Array;
const CTORS: Record<ColumnType, new (n: number) => Typed> = { u8: Uint8Array, i32: Int32Array, u32: Uint32Array,
  f64: Float64Array };

/** A typed array that grows by doubling. */
class Growable {
  readonly type: ColumnType;
  a: Typed;
  n = 0;
  constructor(type: ColumnType) {
    this.type = type;
    this.a = new CTORS[type](64);
  }
  private room(k: number) {
    if (this.n + k <= this.a.length) return;
    const b = new CTORS[this.type](Math.max(this.a.length * 2, this.n + k));
    b.set(this.a.subarray(0, this.n));
    this.a = b;
  }
  push(x: number) { this.room(1); this.a[this.n++] = x; }
  pushAll(xs: ArrayLike<number>) {
    this.room(xs.length);
    for (let i = 0; i < xs.length; i++) this.a[this.n++] = xs[i]!;
  }
}

const logical = (x: Logical) => x === null ? LOGICAL.unknown : x ? LOGICAL.true : LOGICAL.false;
const bool = (x: boolean) => x ? 1 : 0;
const opt = (x: number | undefined) => x ?? NaN;
const ref = (x: number | undefined) => x ?? -1;
/** A source id as stored (0: none); one a u32 can't hold, or 0 itself, is the caller's to have left out. */
function sourceId(x: number | undefined): number {
  if (x === undefined) return 0;
  if (!Number.isInteger(x) || x < 1 || x > 0xffffffff) throw new RangeError(`source id ${x}: not 1 to 2^32 - 1`);
  return x;
}

export interface BuilderOptions {
  /**
   * The first fresh id for baked copies (above the file's largest id, so never a real entity's);
   * default one above the largest id this builder was given.
   */
  firstFreshId?: number;
}

/** How far apart a curve-bounded face's segments' ends may be and be joined in a part without an uncertainty, in mm. */
const DEFAULT_JOIN = 1e-6;

/** A builder item: written as a row, or (a transform or an instance) kept to be baked by `finish`. */
type ItemInfo = { row: number } | { pending: Item };

export class BrepBuilder {
  /** What `finish` said of the source while baking (a transform it refused, a p-curve left out); set by each call. */
  diagnostics: BrepDiagnostic[] = [];
  private readonly cols = new Map<string, Growable>(
    COLUMNS.map((c) => [`${c.table}.${c.column}`, new Growable(c.type)]));
  private readonly counts: Record<TableName, number> = {
    part: 0, pool: 0, curve: 0, surface: 0, vertex: 0, edge: 0, coedge: 0, loop: 0, face: 0, shell: 0, body: 0,
    faceUse: 0, member: 0, item: 0, copy: 0,
  };
  /** Each curve's dimension, for the checks. */
  private readonly dims: number[] = [];
  /** The pools the row being added writes to (its table's). */
  private real: Growable;
  private int: Growable;
  private readonly part: PartInfo;
  private readonly options: BuilderOptions;
  private readonly items: ItemInfo[] = [];
  private maxId = 0;
  /** The topology as given, written (canonical) by `finish`: rows keep these indices. */
  private readonly edges: Edge[] = [];
  private readonly faces: Face[] = [];
  private readonly shells: Shell[] = [];
  private readonly bodies: Body[] = [];
  /** Curves and surfaces as written (B-splines clamped), for `finish`'s rules on them. */
  private readonly curveRows: Curve[] = [];
  private readonly surfaceRows: Surface[] = [];
  /** The first fresh id after those `write` gave faces it copied. */
  private nextFresh = 0;

  constructor(part: PartInfo = {}, options: BuilderOptions = {}) {
    this.part = part;
    this.options = options;
    this.real = this.col('pool', 'curveReal');
    this.int = this.col('pool', 'curveInt');
    this.row('part', { uncertainty: opt(part.uncertainty) });
  }

  /** A source id as stored, the largest kept for fresh ids. */
  private sid(x: number | undefined): number {
    const id = sourceId(x);
    if (id > this.maxId) this.maxId = id;
    return id;
  }

  private pools(real: string, int = 'curveInt') {
    this.real = this.col('pool', real);
    this.int = this.col('pool', int);
  }

  private col(table: TableName, column: string): Growable { return this.cols.get(`${table}.${column}`)!; }

  /** One row; every column of the table must be given (a number, or `width` numbers). */
  private row(table: TableName, values: Record<string, number | readonly number[]>): number {
    for (const c of COLUMNS) {
      if (c.table !== table) continue;
      const v = values[c.column];
      if (v === undefined) throw new Error(`${table}.${c.column} not given`);
      if (typeof v === 'number') this.col(table, c.column).push(v);
      else this.col(table, c.column).pushAll(v);
    }
    return this.counts[table]++;
  }

  /** Rows added so far: the topology's as given. */
  private added(table: TableName): number {
    return table === 'edge' ? this.edges.length : table === 'face' ? this.faces.length
      : table === 'shell' ? this.shells.length : table === 'body' ? this.bodies.length : this.counts[table];
  }

  private check(table: TableName, i: number | undefined, what: string) {
    if (i === undefined) return;
    if (!Number.isInteger(i) || i < 0 || i >= this.added(table)) {
      throw new RangeError(`${what}: ${table} ${i} not added yet (${this.added(table)} so far)`);
    }
  }

  private curveRef(i: number, dim: number | undefined, what: string): number {
    this.check('curve', i, what);
    const d = this.dims[i]!;
    if (dim !== undefined && d !== dim) throw new RangeError(`${what}: curve ${i} is ${d}D, not ${dim}D`);
    return d;
  }

  private points(ps: readonly Point[], dim: number, what: string) {
    for (const p of ps) {
      if (p.length !== dim) throw new RangeError(`${what}: a point of ${p.length} numbers, not ${dim}`);
      this.real.pushAll(p);
    }
  }

  private placement(p: Placement, what: string): number {
    const dim = p.origin.length;
    if (dim !== 2 && dim !== 3) throw new RangeError(`${what}: a placement of ${dim} dimensions`);
    if (dim === 3 && !p.axis) throw new RangeError(`${what}: a 3D placement without an axis`);
    if (dim === 2 && p.axis) throw new RangeError(`${what}: a 2D placement with an axis`);
    this.points(dim === 3 ? [p.origin, p.axis!, p.xDir] : [p.origin, p.xDir], dim, what);
    return dim;
  }

  private trimPoint(t: Point | undefined, dim: number, what: string) {
    if (t) this.points([t], dim, what);
    else for (let k = 0; k < dim; k++) this.real.push(NaN);
  }

  /** A curve; a B-spline one clamped (canonical.ts, clamp.ts). */
  addCurve(given: Curve): number {
    const c = given.kind === 'bspline' && given.poles.length && given.knots.length === given.multiplicities.length
      ? { ...given, ...clampCurve(given) } : given;
    const what = `curve ${this.counts.curve} (${c.kind})`, id = this.sid(c.id);
    this.pools('curveReal', 'curveInt');
    const real = this.real.n, int = this.int.n;
    let dim: number;
    switch (c.kind) {
      case 'line':
        dim = c.point.length;
        this.points([c.point, c.direction], dim, what);
        this.real.push(c.magnitude);
        break;
      case 'circle': dim = this.placement(c.position, what); this.real.push(c.radius); break;
      case 'ellipse': dim = this.placement(c.position, what); this.real.pushAll([c.semiAxis1, c.semiAxis2]); break;
      case 'hyperbola': dim = this.placement(c.position, what); this.real.pushAll([c.semiAxis, c.semiImagAxis]); break;
      case 'parabola': dim = this.placement(c.position, what); this.real.push(c.focalDist); break;
      case 'bspline': {
        if (!c.poles.length) throw new RangeError(`${what}: no poles`);
        if (c.knots.length !== c.multiplicities.length) {
          throw new RangeError(`${what}: knots and multiplicities differ`);
        }
        if (c.weights && c.weights.length !== c.poles.length) throw new RangeError(`${what}: weights and poles differ`);
        dim = c.poles[0]!.length;
        this.int.pushAll([c.degree, c.poles.length, c.knots.length, c.weights ? 1 : 0, logical(c.closed),
          logical(c.selfIntersect), CURVE_FORMS.indexOf(c.form), ...c.multiplicities]);
        this.real.pushAll(c.knots);
        this.points(c.poles, dim, what);
        if (c.weights) this.real.pushAll(c.weights);
        break;
      }
      case 'polyline':
        if (!c.points.length) throw new RangeError(`${what}: no points`);
        dim = c.points[0]!.length;
        this.int.push(c.points.length);
        this.points(c.points, dim, what);
        break;
      case 'trimmed':
        dim = this.curveRef(c.basis, undefined, what);
        this.real.pushAll([opt(c.trim1.parameter), opt(c.trim2.parameter)]);
        this.trimPoint(c.trim1.point, dim, what);
        this.trimPoint(c.trim2.point, dim, what);
        this.int.pushAll([c.basis, bool(c.sense), TRIM_PREFERENCES.indexOf(c.preference)]);
        break;
      case 'composite':
        if (!c.segments.length) throw new RangeError(`${what}: no segments`);
        dim = this.curveRef(c.segments[0]!.curve, undefined, what);
        this.int.pushAll([c.segments.length, logical(c.selfIntersect)]);
        for (const s of c.segments) {
          this.curveRef(s.curve, dim, what);
          this.int.pushAll([s.curve, bool(s.sameSense), TRANSITIONS.indexOf(s.transition)]);
        }
        break;
      case 'offset':
        dim = this.curveRef(c.basis, undefined, what);
        if ((dim === 3) !== (c.refDirection !== undefined)) {
          throw new RangeError(`${what}: a reference direction is for 3D offsets only, and needed there`);
        }
        this.real.push(c.distance);
        if (c.refDirection) this.points([c.refDirection], 3, what);
        this.int.pushAll([c.basis, logical(c.selfIntersect)]);
        break;
      default: throw new RangeError(`${what}: unknown kind`);
    }
    if (dim !== 2 && dim !== 3) throw new RangeError(`${what}: ${dim} dimensions`);
    this.dims.push(dim);
    this.curveRows.push(c);
    return this.row('curve', { kind: CURVE_KIND[c.kind], dim, real, int, id });
  }

  private surfaceRef(i: number, what: string) { this.check('surface', i, what); }

  /** A surface; a B-spline one clamped (clamp.ts). */
  addSurface(given: Surface): number {
    const s = given.kind === 'bspline' && given.poles.length && given.poles[0]?.length
      && given.uKnots.length === given.uMultiplicities.length && given.vKnots.length === given.vMultiplicities.length
      && given.poles.every((r) => r.length === given.poles[0]!.length) ? { ...given, ...clampSurface(given) } : given;
    const what = `surface ${this.counts.surface} (${s.kind})`, id = this.sid(s.id);
    this.pools('surfaceReal', 'surfaceInt');
    const real = this.real.n, int = this.int.n;
    const place = (p: Placement) => {
      if (this.placement(p, what) !== 3) throw new RangeError(`${what}: a 2D placement`);
    };
    switch (s.kind) {
      case 'plane': place(s.position); break;
      case 'cylinder': case 'sphere': place(s.position); this.real.push(s.radius); break;
      case 'cone': place(s.position); this.real.pushAll([s.radius, s.semiAngle]); break;
      case 'torus':
        place(s.position);
        this.real.pushAll([s.majorRadius, s.minorRadius]);
        this.int.pushAll([s.selectOuter === undefined ? 0 : 1, s.selectOuter ? 1 : 0]);
        break;
      case 'bspline': {
        const nu = s.poles.length, nv = s.poles[0]?.length ?? 0;
        if (!nu || !nv) throw new RangeError(`${what}: no poles`);
        if (s.poles.some((r) => r.length !== nv)) throw new RangeError(`${what}: pole rows of different lengths`);
        if (s.uKnots.length !== s.uMultiplicities.length || s.vKnots.length !== s.vMultiplicities.length) {
          throw new RangeError(`${what}: knots and multiplicities differ`);
        }
        if (s.weights && (s.weights.length !== nu || s.weights.some((r) => r.length !== nv))) {
          throw new RangeError(`${what}: weights and poles differ`);
        }
        this.int.pushAll([s.uDegree, s.vDegree, nu, nv, s.uKnots.length, s.vKnots.length, s.weights ? 1 : 0,
          logical(s.uClosed), logical(s.vClosed), logical(s.selfIntersect), SURFACE_FORMS.indexOf(s.form),
          ...s.uMultiplicities, ...s.vMultiplicities]);
        this.real.pushAll(s.uKnots);
        this.real.pushAll(s.vKnots);
        for (const r of s.poles) this.points(r, 3, what);
        if (s.weights) for (const r of s.weights) this.real.pushAll(r);
        break;
      }
      case 'extrusion':
        this.curveRef(s.curve, 3, what);
        this.points([s.direction], 3, what);
        this.real.push(s.magnitude);
        this.int.push(s.curve);
        break;
      case 'revolution':
        this.curveRef(s.curve, 3, what);
        this.points([s.axisOrigin, s.axisDirection], 3, what);
        this.int.push(s.curve);
        break;
      case 'offset':
        this.surfaceRef(s.basis, what);
        this.real.push(s.distance);
        this.int.pushAll([s.basis, logical(s.selfIntersect)]);
        break;
      case 'rectangularTrimmed':
        this.surfaceRef(s.basis, what);
        this.real.pushAll([s.u1, s.u2, s.v1, s.v2]);
        this.int.pushAll([s.basis, bool(s.uSense), bool(s.vSense)]);
        break;
      case 'curveSwept':
        this.curveRef(s.curve, 3, what);
        this.curveRef(s.directrix, undefined, what);
        this.surfaceRef(s.referenceSurface, what);
        this.int.pushAll([s.curve, s.directrix, s.referenceSurface]);
        break;
      case 'fixedReferenceSwept':
        this.curveRef(s.curve, 3, what);
        this.curveRef(s.directrix, 3, what);
        this.points([s.fixedReference], 3, what);
        this.int.pushAll([s.curve, s.directrix]);
        break;
      default: throw new RangeError(`${what}: unknown kind`);
    }
    this.surfaceRows.push(s);
    return this.row('surface', { kind: SURFACE_KIND[s.kind], real, int, id });
  }

  addVertex(v: Vertex): number {
    if (v.point.length !== 3) throw new RangeError(`vertex ${this.counts.vertex}: a point of ${v.point.length}`);
    return this.row('vertex', { point: v.point, tolerance: opt(v.tolerance), id: this.sid(v.id) });
  }

  addEdge(e: Edge): number {
    const what = `edge ${this.edges.length}`;
    if (e.curve !== undefined) this.curveRef(e.curve, 3, what);
    this.check('vertex', e.start, what);
    this.check('vertex', e.end, what);
    this.sid(e.id);
    this.edges.push({ ...e });
    return this.edges.length - 1;
  }

  /** A face, its loops and their coedges. */
  addFace(f: Face): number {
    const what = `face ${this.faces.length}`;
    // (Every id first: a refused one adds nothing.)
    this.sid(f.id);
    for (const l of f.loops) {
      this.sid(l.id);
      if (l.kind === 'edge') for (const c of l.coedges) this.sid(c.id);
    }
    this.surfaceRef(f.surface, what);
    for (const l of f.loops) {
      if (l.kind === 'edge') {
        for (const c of l.coedges) {
          this.check('edge', c.edge, what);
          if (ORIENTATION[c.orientation] === undefined) throw new RangeError(`${what}: orientation ${c.orientation}`);
          if (c.pcurve !== undefined) this.curveRef(c.pcurve, 2, `${what}, a p-curve`);
        }
      } else if (l.kind === 'vertex') this.check('vertex', l.vertex, what);
      else if (l.kind === 'poly') for (const v of l.vertices) this.check('vertex', v, what);
      else throw new RangeError(`${what}: a loop of kind ${(l as { kind: string }).kind}`);
    }
    this.faces.push({ ...f, loops: f.loops.map((l) => l.kind === 'edge' ? { ...l, coedges: l.coedges.map((c) =>
      ({ ...c })) } : l.kind === 'poly' ? { ...l, vertices: [...l.vertices] } : { ...l }) });
    return this.faces.length - 1;
  }

  addShell(s: Shell): number {
    for (const u of s.faces) this.check('face', u.face, `shell ${this.shells.length}`);
    if (SHELL_DECLARED[s.declared ?? s.kind] === undefined) {
      throw new RangeError(`shell ${this.shells.length}: kind ${s.declared ?? s.kind}`);
    }
    this.sid(s.id);
    this.shells.push({ ...s, faces: s.faces.map((u) => ({ ...u })) });
    return this.shells.length - 1;
  }

  addBody(b: Body): number {
    for (const m of b.members) this.check(b.kind === 'wire' ? 'edge' : 'shell', m.ref, `body ${this.bodies.length}`);
    if (BODY_KIND[b.kind] === undefined) throw new RangeError(`body ${this.bodies.length}: kind ${b.kind}`);
    this.sid(b.id);
    this.bodies.push({ ...b, members: b.members.map((m) => ({ ...m })) });
    return this.bodies.length - 1;
  }

  /**
   * An item; one with a transform, or an instance (another item, before it, drawn again at its transform), is baked
   * by `finish` into copies of the rows it reaches (README.md, "Transforms"), the model itself holding no
   * transforms. The index is the item's among those added.
   */
  addItem(it: Item): number {
    const what = `item ${this.items.length} (${it.kind})`;
    if (it.kind === 'point') {
      if (it.point.length !== 3) throw new RangeError(`${what}: a point of ${it.point.length} numbers, not 3`);
    } else if (it.kind === 'instance') {
      if (!Number.isInteger(it.ref) || it.ref < 0 || it.ref >= this.items.length) {
        throw new RangeError(`${what}: item ${it.ref} not added yet (${this.items.length} so far)`);
      }
    } else {
      this.check(it.kind, it.ref, what);
      if (it.kind === 'curve') this.curveRef(it.ref, 3, what);
    }
    if (it.transform && it.transform.length !== 12) {
      throw new RangeError(`${what}: a transform of ${it.transform.length} numbers`);
    }
    if (it.transform || it.kind === 'instance') {
      this.sid(it.id);
      this.items.push({ pending: it });
      return this.items.length - 1;
    }
    this.pools('itemReal');
    let target: number;
    if (it.kind === 'point') {
      target = this.real.n;
      this.points([it.point], 3, what);
    } else target = it.ref;
    this.items.push({ row: this.row('item', { kind: ITEM_KIND[it.kind], ref: target, id: this.sid(it.id) }) });
    return this.items.length - 1;
  }

  /** A baked copy's fresh id: the source id it copies and the instances it came through. */
  addCopy(c: Copy): number {
    const id = this.sid(c.id), source = this.sid(c.source);
    if (!id || !source) throw new RangeError('a copy without its id or its source\'s');
    const path = c.path.map((p) => this.sid(p)), pool = this.col('pool', 'copyPath'), first = pool.n;
    pool.pushAll(path);
    return this.row('copy', { id, source, first, count: path.length });
  }

  /**
   * The buffer, deterministic: the same rows give the same bytes. The builder can go on after it. With transformed or
   * instance items, a new model: each item's rows copied at its transform (draws in item order), a row reached by one
   * draw keeping its id, every copy of a row several reach a fresh id (`copyTable`); rows no item reaches left out.
   */
  finish(): BrepData {
    this.diagnostics = [];
    if (this.items.some((x) => 'pending' in x)) return this.bake();
    return this.write();
  }

  /**
   * The buffer: the rows as added, the topology written canonical (canonical.ts) into the columns and packed, then
   * taken back out, so the builder can go on.
   */
  private write(): BrepData {
    const ns = new Map([...this.cols].map(([k, g]) => [k, g.n])), counts = { ...this.counts }, dims = this.dims.length;
    const maxId = this.maxId;
    let next = this.options.firstFreshId ?? this.maxId + 1, exhausted = false;
    const fresh = (id: number | undefined) => {
      if (!id) return undefined;
      if (next > 0xffffffff) {
        if (!exhausted) {
          this.diagnostics.push({ severity: 'warning', message: 'copies past id 2^32 - 1 left without ids' });
        }
        exhausted = true;
        return undefined;
      }
      this.addCopy({ id: next, source: id, path: [] });
      return next++;
    };
    const points = this.col('vertex', 'point');
    // (The geometry, packed as it stands, to evaluate curve-bounded faces' segments' ends.)
    let geo: BrepData | undefined;
    const geometry = () => (geo ??= this.pack());
    const ends = (e: Edge, pcurve: number | undefined, surface: number):
      { points: [Point, Point]; range: [number, number] } | undefined => {
      const d = geometry();
      const at = e.curve !== undefined ? curveEvaluator(d, e.curve) : undefined;
      const pc = e.curve === undefined && pcurve !== undefined ? curveEvaluator(d, pcurve) : undefined;
      const se = pc ? surfaceEvaluator(d, surface) : undefined;
      const ev = at ?? pc;
      if (!ev || (pc && !se)) return undefined;
      // (The edge runs along its curve as Part 42 orients it, a trim's sense included; an evaluator's range is the
      // basis's parameters, in increasing order.)
      let same = e.sameSense;
      for (let k = e.curve, c = k === undefined ? undefined : this.curveRows[k]; c?.kind === 'trimmed';
        k = c.basis, c = this.curveRows[k]) if (!c.sense) same = !same;
      const r = e.range ?? (same ? ev.range : [ev.range[1], ev.range[0]]);
      if (!r.every(Number.isFinite)) return undefined;
      const point = (t: number) => {
        if (at) return at.point(t);
        const q = pc!.point(t);
        return se!.point(q[0]!, q[1]!);
      };
      const out = [point(r[0]), point(r[1])] as [Point, Point];
      return out.every((q) => q.every(Number.isFinite)) ? { points: out, range: [r[0], r[1]] } : undefined;
    };
    const itemFaces = this.items.flatMap((x) => {
      if ('pending' in x) return x.pending.kind === 'face' ? [x.pending.ref] : [];
      return this.col('item', 'kind').a[x.row] === ITEM_KIND.face ? [this.col('item', 'ref').a[x.row]!] : [];
    });
    const c = canonical({ edges: this.edges, faces: this.faces, shells: this.shells, bodies: this.bodies, itemFaces,
      vertexPoint: (v) => Array.from(points.a.subarray(3 * v, 3 * v + 3)),
      addLine: (a, b) => {
        const d = b.map((x, i) => x - a[i]!), n = Math.hypot(...d);
        return this.addCurve({ kind: 'line', point: a, direction: n ? d.map((x) => x / n) : [1, 0, 0],
          magnitude: n || 1 });
      }, fresh, curve: (k) => this.curveRows[k]!, surface: (k) => this.surfaceRows[k]!,
      curveRange: (k) => curveEvaluator(geometry(), k)?.range, ends,
      addVertex: (point, tolerance) => this.addVertex({ point, ...(tolerance === undefined ? {} : { tolerance }) }),
      junction: (e) => {
        const c = e.curve === undefined ? undefined : curveEvaluator(geometry(), e.curve);
        if (!c || e.start === undefined || e.end === undefined) return undefined;
        const tol = this.col('vertex', 'tolerance');
        return acrossJunction(c, e.range, Array.from(points.a.subarray(3 * e.start, 3 * e.start + 3)),
          Array.from(points.a.subarray(3 * e.end, 3 * e.end + 3)), e.sameSense,
          [this.part.uncertainty ?? NaN, tol.a[e.start]!, tol.a[e.end]!]);
      },
      joinTolerance: Number.isFinite(this.part.uncertainty) ? this.part.uncertainty! : DEFAULT_JOIN,
      note: (message) => this.diagnostics.push({ severity: 'warning', message }) });
    for (const e of c.edges) {
      this.row('edge', { curve: ref(e.curve), start: ref(e.start), end: ref(e.end), sameSense: bool(e.sameSense),
        range: e.range ?? [NaN, NaN], tolerance: opt(e.tolerance), id: sourceId(e.id) });
    }
    for (const f of c.faces) {
      const firstLoop = this.counts.loop;
      for (const l of f.loops) {
        let first: number, count: number;
        if (l.kind === 'edge') {
          first = this.counts.coedge;
          count = l.coedges.length;
          for (const k of l.coedges) {
            this.row('coedge', { edge: k.edge, orientation: ORIENTATION[k.orientation], pcurve: ref(k.pcurve),
              range: k.range ?? [NaN, NaN], id: sourceId(k.id) });
          }
        } else {
          first = l.vertex;
          count = 1;
        }
        this.row('loop', { kind: LOOP_KIND[l.kind], bound: BOUND[l.bound], first, count, id: sourceId(l.id) });
      }
      this.row('face', { surface: f.surface, sameSense: bool(f.sameSense), firstLoop, loopCount: f.loops.length,
        tolerance: opt(f.tolerance), id: sourceId(f.id) });
    }
    for (const sh of c.shells) {
      const first = this.counts.faceUse;
      for (const face of sh.faces) this.row('faceUse', { face });
      this.row('shell', { kind: SHELL_KIND[sh.kind], declared: SHELL_DECLARED[sh.declared], first,
        count: sh.faces.length, id: sourceId(sh.id) });
    }
    for (const b of c.bodies) {
      const first = this.counts.member;
      for (const m of b.members) this.row('member', { ref: m });
      this.row('body', { kind: BODY_KIND[b.kind], declared: BODY_KIND[b.declared], first, count: b.members.length,
        id: sourceId(b.id) });
    }
    const d = this.pack();
    this.nextFresh = next;
    for (const [k, g] of this.cols) g.n = ns.get(k)!;
    Object.assign(this.counts, counts);
    this.dims.length = dims;
    this.curveRows.length = counts.curve;
    this.maxId = maxId;
    return d;
  }

  private bake(): BrepData {
    const base = this.write(), notes: BrepDiagnostic[] = [...this.diagnostics];
    type Resolved = Draw & { path: number[] };
    const resolved: (Resolved | null)[] = [];
    const target = (it: Item) => it.kind === 'point' ? { point: it.point } : { ref: it.ref };
    for (const info of this.items) {
      if ('row' in info) {
        const it = dec.item(base, info.row);
        resolved.push({ kind: it.kind, ...target(it), T: IDENTITY, path: [], ...(it.id ? { id: it.id } : {}) });
        continue;
      }
      const it = info.pending, what = `item${it.id ? ` #${it.id}` : ''} (${it.kind})`;
      let T: Similarity = IDENTITY;
      if (it.transform) {
        const s = similarity(it.transform);
        if (!s) {
          notes.push({ severity: 'error', message: `${what}: a transform that isn't a similarity (a non-uniform `
            + 'scale or a shear, which a B-rep can\'t hold exactly), left out' });
          resolved.push(null);
          continue;
        }
        T = s;
      }
      const own = it.id ? [it.id] : [];
      if (it.kind === 'instance') {
        const r = resolved[it.ref];
        if (!r) {
          notes.push({ severity: 'error', message: `${what}: an instance of an item left out, left out` });
          resolved.push(null);
          continue;
        }
        resolved.push({ ...r, T: compose(T, r.T), path: [...own, ...r.path], ...(it.id ? { id: it.id } : {}) });
      } else resolved.push({ kind: it.kind, ...target(it), T, path: own, ...(it.id ? { id: it.id } : {}) });
    }
    // Draws at one transform share their rows (items sharing an edge keep sharing it): a copier per transform, the
    // first draw's path its copies'. Rows the copiers of several transforms reach are instanced: their every copy
    // takes a fresh id.
    const keyOf = (T: Similarity) => `${T.m.join()}|${T.t.join()}`;
    const uses = new Map<string, number>(), dry = new Map<string, Copier>();
    for (const r of resolved) {
      if (!r) continue;
      const k = keyOf(r.T);
      if (!dry.has(k)) dry.set(k, new Copier(base, new BrepBuilder(), r.T, (_t, _row, id) => id, []));
      dry.get(k)!.item(r);
    }
    for (const c of dry.values()) for (const k of c.reached) uses.set(k, (uses.get(k) ?? 0) + 1);
    // The uncertainty is a length, so it scales with the items; items at different scales share one part row, which
    // takes the largest scale (never too tight for any item, looser than the smaller copies need).
    const info = dec.part(base), scale = Math.max(0, ...resolved.map((r) => r?.T.s ?? 0));
    const out = new BrepBuilder(info.uncertainty !== undefined && scale > 0
      ? { uncertainty: info.uncertainty * scale } : info);
    // (Copies the model already had, its rows' fresh ids among those copied again.)
    for (let k = 0; k < rowCount(base, 'copy'); k++) out.addCopy(dec.copy(base, k));
    let next = this.nextFresh, exhausted = false;
    const copiers = new Map<string, Copier>();
    for (const r of resolved) {
      if (!r) continue;
      const k = keyOf(r.T);
      let copier = copiers.get(k);
      if (!copier) {
        const fresh = new Map<string, number>(), path = r.path;
        copier = new Copier(base, out, r.T, (table, row, id) => {
          const key = `${table}:${row}`;
          if (!id || (uses.get(key) ?? 0) <= 1) return id;
          let f = fresh.get(key);
          if (f === undefined) {
            if (next > 0xffffffff) {
              if (!exhausted) notes.push({ severity: 'warning', message: 'copies past id 2^32 - 1 left without ids' });
              exhausted = true;
              f = 0;
            } else {
              f = next++;
              out.addCopy({ id: f, source: id, path });
            }
            fresh.set(key, f);
          }
          return f || undefined;
        }, notes);
        copiers.set(k, copier);
      }
      copier.item(r);
    }
    const d = out.finish();
    this.diagnostics = notes;
    return d;
  }

  private pack(): BrepData {
    const buffer = writeColumns(MODEL_LAYOUT, (c) => {
      const g = this.col(c.table, c.column);
      return g.a.subarray(0, g.n);
    });
    return openBrep(buffer);
  }
}
