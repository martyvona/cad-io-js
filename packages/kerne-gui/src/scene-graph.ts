// A model's three.js graph, from its scene whatever the file's format (docs/dev-notes.md): the assembly tree from
// the scene at once, mesh parts' levels with it, then each B-rep part's mesh attached to every placement of the part as
// tessellation delivers it, so the model appears part by part.
//
//   root -> a Group per component instance (its occurrence's transform) -> ... -> a Group per placed part (the part
//     reference's transform: the part's own unit to millimetres) -> a Mesh at the mesh's origin, with its B-rep
//     edges, wireframe curves and points as children (LineSegments, LineSegments, Points)
//
// A part's geometry is shared by its placements: one set of attributes, and one geometry (its groups) per distinct
// colouring of the faces. Edges are the B-rep's where the backend gave them (shared and free ones, as the exporters
// write them, and our glTF and three.js files hold); a part with triangles and no edges (a foreign file's) gets edges
// found from its triangles instead.
//
// For the node model (model.ts): component groups have `userData.cad` 'assembly', placed parts' groups 'part', and
// each placement's Mesh its faces' source ids in `userData.faces` (and their index ranges in `faceRanges`, for
// picking and selection). Each placement's look (Looks: the node model's overrides resolved, model.ts) sets its faces'
// materials: a hidden face's triangles get a geometry group of their own with an invisible material, a transparent
// face's or placement's a material at that opacity. A ghost's faces (model.ts's Reveal) are invisible in the mesh and
// drawn by its twin, a Mesh sharing its geometry on the REVEAL layer alone, whose materials are the ghost faces' at
// Reveal alpha (the rest invisible), for render.ts's RevealPass. Twins live in `twins`, outside the model (so nothing
// that walks the model, selection, measures, picking, counts them twice), placed from their meshes by `placeTwins`; a
// mesh whose faces are all ghosts is `userData.ghost` (no section caps).

import { openAnalysis, openBrep, type BrepAnalysis, type BrepData } from '@ncotb/cad-brep';
import * as THREE from 'three';
import { faceFailures, instances, partInstances, placedName, stretchWords, type FaceFailure, type Mat4, type Measures,
  type Mesh, type PartInstance, type Scene, type SourceId } from '@ncotb/cad-scene';
import type { Looks, PlacementLook } from './model.ts';
import type { PartModel } from './part-model.ts';
import type { DetailSources } from './details.ts';
import { geometryOf, type Geometry } from './geometry-info.ts';
import { DETECTED_EDGES, setItems, type Item } from './items.ts';
import { faceIndexAttribute, PICK_INDEX } from './pick-ids.ts';
import { DEFAULT_RENDER, EDGES, REVEAL, VERTICES } from './style.ts';
import { DiscMaterial } from './vertex-points.ts';

/** sRGB, as the exporters' default: faces, curves and points without a material. */
export const DEFAULT_COLOR: readonly [number, number, number] = [0.8, 0.8, 0.8];
/** The angle between faces (degrees) above which a part without B-rep edges gets an edge drawn. */

const EDGE_KINDS = new Set(['shared', 'free']);

const matrix = (m: Mat4) => new THREE.Matrix4().fromArray(m);
/** The STEP entities among sources, each once. */
const stepIds = (sources: readonly SourceId[]) => [...new Set(sources.flatMap((s) => (s.format === 'step' ? [s.id]
  : [])))];

function setMatrix(o: THREE.Object3D, m: Mat4): void {
  o.matrix.copy(matrix(m));
  o.matrix.decompose(o.position, o.quaternion, o.scale);
}

/** Each polyline's range of polylineSegments's index, with its source. */
export function polylineItems(lines: readonly { source: number | null; start: number; count: number }[]): Item[] {
  let at = 0;
  return lines.map((l) => {
    const n = 2 * Math.max(0, l.count - 1);
    const item = { source: l.source, start: at, count: n };
    at += n;
    return item;
  });
}

/** Segment pairs for polylines given as point ranges. */
export function polylineSegments(lines: readonly { start: number; count: number }[]): Uint32Array {
  let n = 0;
  for (const l of lines) n += Math.max(0, l.count - 1);
  const index = new Uint32Array(2 * n);
  let k = 0;
  for (const l of lines) for (let i = 0; i < l.count - 1; i++) {
    index[k++] = l.start + i;
    index[k++] = l.start + i + 1;
  }
  return index;
}

/** A placed part: its group in the tree, and its appearance as the scene resolves it. */
export interface Placement {
  group: THREE.Group;
  instance: PartInstance;
}

/**
 * A part's mesh's attributes: with each vertex's face (pick-ids.ts's `pickIndex`), or, where faces share vertices, a
 * copy of the positions and index for picking alone in which they don't (`split`).
 */
interface Attributes {
  position: THREE.BufferAttribute;
  normal?: THREE.BufferAttribute;
  index: THREE.BufferAttribute;
  pickIndex?: THREE.BufferAttribute;
  split?: { position: THREE.BufferAttribute; pickIndex: THREE.BufferAttribute; index: THREE.BufferAttribute };
}

/** A meshed part: what assigning faces to geometry groups and materials needs again when faces are hidden. */
interface MeshedPart {
  mesh: Mesh;
  attrs: Attributes;
  /** Geometries by grouping (runs of faces and their materials). */
  geometries: Map<string, THREE.BufferGeometry>;
  objects: { obj: THREE.Mesh; instance: PartInstance }[];
}

/**
 * Faces that failed to mesh: their outlines (Mesh.faceOutlines, from the file), objects drawn as nothing here, kept
 * for picking (pick-ids.ts draws their ids) and highlights: the Viewer's alerts draw them, over everything (so where
 * they should be can be found). The tree marks their nodes red (tree-panel.ts).
 */
export const OUTLINE = new THREE.LineBasicMaterial({ colorWrite: false, depthWrite: false });

/** Hidden faces' triangles: drawn with nothing. */
const HIDDEN = new THREE.MeshBasicMaterial({ visible: false });

export class SceneGraph implements Looks {
  readonly root = new THREE.Group();
  readonly scene: Scene;
  /** Each part's placements, by part index. */
  readonly placements = new Map<number, Placement[]>();
  /**
   * The parts' B-rep models the page holds, with their analyses where they have one (healing's), by part
   * (model-load.ts's handOver: each with its part's mesh, whether it meshed or failed); absent while lent to the model
   * worker (Mesh again, export) or not yet handed over.
   */
  private readonly models = new Map<number, { model: BrepData; analysis?: BrepAnalysis }>();
  /**
   * Each part's B-rep vertices (its model's vertex table's points, mm, and ids), copied, so they stay while it's
   * lent.
   */
  private readonly vertices = new Map<number, { points: Float64Array; ids: Uint32Array }>();
  /** The vertices' dots' material (vertex-points.ts), black as the edges. */
  private readonly vertexMaterial = new DiscMaterial();
  private readonly materials = new Map<string, THREE.Material>();
  /** The ghosts' materials (`ghost`), by their faces' material, and the opacity they draw at. */
  private readonly ghosts = new Map<THREE.Material, THREE.MeshPhongMaterial>();
  private revealAlpha = DEFAULT_RENDER.revealAlpha;
  /** The ghosts' twins (the file's comment), and each mesh's. */
  readonly twins = new THREE.Group();
  private readonly twinOf = new Map<THREE.Mesh, THREE.Mesh>();
  private readonly lineMaterial = new THREE.LineBasicMaterial({ color: 0x000000 });
  private readonly meshed = new Map<number, MeshedPart>();
  /**
   * Each placement's look (the node model's overrides resolved: hidden and transparent faces), by its PartInstance, so
   * it holds for meshes that arrive later.
   */
  private readonly looks = new Map<PartInstance, PlacementLook>();
  /** Each part's mesh drawn, as addMesh was given it (lent to the model worker to export: viewer.ts). */
  readonly meshes = new Map<number, Mesh>();
  /** The objects addMesh made for each part, one per placement (replaced by its next mesh). */
  private readonly made = new Map<number, THREE.Object3D[]>();

  private readonly shininess: number;
  private readonly specular: number;

  /** A part's B-rep model, where the page holds it now (see `models`). */
  modelOf(part: number): BrepData | undefined {
    return this.models.get(part)?.model;
  }

  /** A part's B-rep model's analysis, where the page holds the model and it has one (see `models`). */
  analysisOf(part: number): BrepAnalysis | undefined {
    return this.models.get(part)?.analysis;
  }

  /**
   * A part's model and analysis handed over by the model worker (their buffers, transferred). Returns the objects
   * whose vertices' dots it changed (a mesh's drawn already, a model with other vertices: the node model's detail is
   * stale), none when they're the same (a model back from an export).
   */
  holdModel(part: number, m: PartModel): THREE.Object3D[] {
    const model = openBrep(m.model);
    this.models.set(part, { model, ...(m.analysis ? { analysis: openAnalysis(m.analysis) } : {}) });
    // (Healed again, its surfaces and curves may be others.)
    this.kinds.delete(part);
    const was = this.vertices.get(part);
    const now = { points: Float64Array.from(model.vertex.point), ids: Uint32Array.from(model.vertex.id) };
    const same = (a: ArrayLike<number>, b: ArrayLike<number>) => a.length === b.length &&
      Array.prototype.every.call(a, (x: number, i: number) => Object.is(x, b[i]));
    if (was && same(was.points, now.points) && same(was.ids, now.ids)) return [];
    this.vertices.set(part, now);
    const objs = this.made.get(part) ?? [];
    for (const obj of objs) this.addVertices(part, obj);
    return [...objs];
  }

  /**
   * A face's surface or an edge's or curve's curve, its kind and name (the tree's icons and names), from the part's
   * model; kept once found, so it stays while the model is lent; none while it's never been held.
   */
  geometry(part: number, kind: 'face' | 'edge' | 'curve', id: number): Geometry | undefined {
    const key = `${kind}#${id}`;
    const kinds = this.kinds.get(part);
    if (kinds?.has(key)) return kinds.get(key) ?? undefined;
    const model = this.modelOf(part);
    if (!model) return undefined;
    const g = geometryOf(model, kind, id);
    (kinds ?? this.kinds.set(part, new Map()).get(part)!).set(key, g ?? null);
    return g;
  }

  /** geometry's answers by part (null: none), until the part's model changes. */
  private readonly kinds = new Map<number, Map<string, Geometry | null>>();

  /** What Details reads of a part (details.ts): its model and analysis where held, its mesh, its measures. */
  readonly sources: DetailSources = {
    modelOf: (part) => this.modelOf(part),
    analysisOf: (part) => this.analysisOf(part),
    meshOf: (part) => this.meshes.get(part),
    measuresOf: (part) => this.scene.parts[part]?.measures,
  };

  /** The objects drawn for a part's placements (its mesh's, one per placement), none without a mesh. */
  madeFor(part: number): readonly THREE.Object3D[] {
    return this.made.get(part) ?? [];
  }

  /**
   * A placement's B-rep vertices as dots (vertex-points.ts: drawn on the VERTICES layer, which the Viewer shows with
   * Rendering's Vertices), in place of any it had; an item each (items.ts), by its id. Picked while shown.
   */
  private addVertices(part: number, obj: THREE.Object3D): void {
    for (const old of obj.children.filter((c) => c.name === 'vertices')) obj.remove(old);
    const v = this.vertices.get(part);
    if (!v || !v.ids.length) return;
    const o = obj.position, n = v.ids.length;
    const positions = new Float32Array(3 * n);
    for (let i = 0; i < 3 * n; i += 3) {
      positions[i] = v.points[i]! - o.x;
      positions[i + 1] = v.points[i + 1]! - o.y;
      positions[i + 2] = v.points[i + 2]! - o.z;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    g.setIndex(new THREE.BufferAttribute(Uint32Array.from({ length: n }, (_, i) => i), 1));
    const dots = Object.assign(new THREE.Points(g, this.vertexMaterial), { name: 'vertices' });
    dots.layers.set(VERTICES);
    dots.raycast = () => {};
    setItems(dots, Array.from({ length: n }, (_, i) => ({ source: v.ids[i] || null, start: i, count: 1 })));
    obj.add(dots);
  }

  /**
   * Every model the page holds, lent to the model worker with its analysis: their buffers by part, to transfer
   * (partModelBuffers); none held after.
   */
  lendModels(): [number, PartModel][] {
    const out = [...this.models].map(([part, m]): [number, PartModel] =>
      [part, { model: m.model.buffer, ...(m.analysis ? { analysis: m.analysis.buffer } : {}) }]);
    this.models.clear();
    return out;
  }

  constructor(scene: Scene, name: string, shininess = DEFAULT_RENDER.shininess, specular = DEFAULT_RENDER.specular) {
    this.scene = scene;
    this.shininess = shininess;
    this.specular = specular;
    this.root.name = name;
    const groups = new Map<string, THREE.Group>();
    for (const inst of instances(scene)) {
      const parent = inst.path.length === 1 ? undefined : groups.get(inst.path.slice(0, -1).join('/'));
      const occ = parent ? scene.components[parent.userData.component as number]!.children[inst.path.at(-1)!]!
        : scene.roots[inst.path[0]!]!;
      const g = new THREE.Group();
      g.name = occ.name ?? scene.components[inst.component]!.name;
      // (Its STEP ids: the occurrence's, then its component's; step-ids.ts.)
      const sources = stepIds([...occ.sources, ...scene.components[inst.component]!.sources]);
      g.userData = { cad: 'assembly', component: inst.component, path: inst.path, sources };
      setMatrix(g, occ.transform);
      (parent ?? this.root).add(g);
      groups.set(inst.path.join('/'), g);
    }
    for (const pi of partInstances(scene)) {
      const g = new THREE.Group();
      // (A placed part a node of its own, named as its placement.)
      g.name = placedName(scene, pi.ref);
      // Its STEP ids: its placement's (a NAUO), its product's, its part's (the shape representation), as an
      // assembly's are its occurrence's then its component's; its faces' ids STEP's when the part comes from STEP (a
      // foreign file's are numbers of its own).
      const own = stepIds(scene.parts[pi.part]!.sources);
      const sources = stepIds([...pi.ref.sources ?? [], ...pi.ref.product?.sources ?? [],
        ...scene.parts[pi.part]!.sources]);
      // What a placement's stretch baked into its part made it (cad-scene's rigid.ts), for Details.
      const st = scene.parts[pi.part]!.stretched, words = st ? stretchWords(st.stretch).join(' and ') : '';
      const stretched = !words ? undefined : st!.of === undefined ? words
        : `a ${words} copy of ${scene.parts[st!.of]?.name || 'a part'}`;
      g.userData = { cad: 'part', part: pi.part, path: pi.path, sources, stepFaces: own.length > 0,
        ...(stretched ? { stretched } : {}) };
      g.visible = pi.visible;
      setMatrix(g, pi.ref.transform);
      // (A root part's at the top.)
      (pi.path.length ? groups.get(pi.path.join('/'))! : this.root).add(g);
      let list = this.placements.get(pi.part);
      if (!list) this.placements.set(pi.part, (list = []));
      list.push({ group: g, instance: pi });
    }
    // (The root parts first, as a component's parts come before its children and the exporters write them.)
    const tops = this.root.children;
    tops.splice(0, tops.length, ...tops.filter((o) => o.userData.cad === 'part'),
      ...tops.filter((o) => o.userData.cad !== 'part'));
  }

  /**
   * The three.js material for a scene material (or the default) and a kind of object; `opacity` in place of the
   * material's own (the viewer's transparency: setLook).
   */
  private material(index: number | undefined, kind: 'face' | 'curve' | 'point', alpha?: number): THREE.Material {
    const key = `${kind}:${index ?? 'default'}${alpha === undefined ? '' : `@${alpha}`}`;
    let m = this.materials.get(key);
    if (m) return m;
    const sm = index === undefined ? undefined : this.scene.materials[index];
    const [r, g, b] = sm?.color ?? DEFAULT_COLOR;
    const color = new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace);
    const opacity = alpha ?? sm?.opacity ?? 1;
    const common = { color, opacity, transparent: opacity < 1 };
    m = kind === 'face' ? new THREE.MeshPhongMaterial({ ...common, specular: new THREE.Color().setScalar(this.specular),
      shininess: this.shininess,
      // Faces a little behind their edges, so edges draw on top.
      polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 })
      : kind === 'curve' ? new THREE.LineBasicMaterial(common) : new THREE.PointsMaterial({ ...common, size: 4,
        sizeAttenuation: false });
    if (sm?.name) m.name = sm.name;
    this.materials.set(key, m);
    return m;
  }

  /**
   * A part's edges detected from its mesh's triangles (edges.ts: in the model worker for a mesh without edges of its
   * own, model-load.ts; or asked for, Viewer.detectEdges), as segments in the mesh's coordinates, added to each
   * placement of its mesh as a line object of their own (DETECTED_EDGES, beside any B-rep edges), in place of any
   * detected before. Nothing if the part has no mesh with triangles now. Returns the objects they were added to.
   */
  setFoundEdges(part: number, positions: Float32Array): THREE.Object3D[] {
    const meshed = this.meshed.get(part);
    if (!meshed) return [];
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const n = positions.length / 3;
    g.setIndex(new THREE.BufferAttribute(Uint32Array.from({ length: n }, (_, i) => i), 1));
    for (const { obj } of meshed.objects) {
      for (const old of obj.children.filter((c) => c.name === DETECTED_EDGES)) obj.remove(old);
      const e = Object.assign(new THREE.LineSegments(g, this.lineMaterial), { name: DETECTED_EDGES });
      e.layers.set(EDGES);
      // (One item, all of them: they're no B-rep edges.)
      e.userData.found = true;
      setItems(e, [{ source: null, start: 0, count: n }]);
      obj.add(e);
    }
    return meshed.objects.map((o) => o.obj);
  }

  /**
   * Attaches a part's mesh to each of its placements, in place of any it had (the file's own tessellation of a B-rep,
   * shown until ours comes); nothing for a part without one (it failed, or is empty). Returns the objects made, one
   * per placement.
   */
  addMesh(part: number, mesh: Mesh): THREE.Object3D[] {
    const placements = this.placements.get(part) ?? [];
    if (!placements.length) return [];
    this.removeMesh(part);
    this.meshes.set(part, mesh);
    const triangles = mesh.indices.length > 0;
    let attrs: Attributes | undefined;
    const geometries = new Map<string, THREE.BufferGeometry>();
    let edges: THREE.BufferGeometry | undefined;
    let edgeItems: Item[] | undefined;
    if (triangles) {
      attrs = { position: new THREE.BufferAttribute(mesh.positions, 3), index: new THREE.BufferAttribute(mesh.indices,
        1) };
      if (mesh.normals) attrs.normal = new THREE.BufferAttribute(mesh.normals, 3);
      const n = mesh.positions.length / 3;
      const faces = faceIndexAttribute(mesh.indices, mesh.faces, n);
      if (!faces.split) attrs.pickIndex = new THREE.BufferAttribute(faces.pickIndex, 1);
      else {
        const { index, copies } = faces.split;
        const position = new Float32Array(3 * (n + copies.length));
        position.set(mesh.positions);
        copies.forEach((v, i) => position.set(mesh.positions.subarray(3 * v, 3 * v + 3), 3 * (n + i)));
        attrs.split = { position: new THREE.BufferAttribute(position, 3), index: new THREE.BufferAttribute(index, 1),
          pickIndex: new THREE.BufferAttribute(faces.pickIndex, 1) };
      }
      const kept = (mesh.edges ?? []).filter((e) => EDGE_KINDS.has(e.kind));
      // (A mesh without edges of its own gets edges found from its triangles later: setFoundEdges.)
      if (mesh.edgePositions && kept.length) {
        edges = new THREE.BufferGeometry();
        edges.setAttribute('position', new THREE.BufferAttribute(mesh.edgePositions, 3));
        edges.setIndex(new THREE.BufferAttribute(polylineSegments(kept), 1));
        edgeItems = polylineItems(kept);
      }
    }
    let curves: THREE.BufferGeometry | undefined;
    if (mesh.curvePositions && mesh.curves?.length) {
      curves = new THREE.BufferGeometry();
      curves.setAttribute('position', new THREE.BufferAttribute(mesh.curvePositions, 3));
      curves.setIndex(new THREE.BufferAttribute(polylineSegments(mesh.curves), 1));
    }
    let points: THREE.BufferGeometry | undefined;
    let pointItems: Item[] | undefined;
    if (mesh.points?.length) {
      points = new THREE.BufferGeometry();
      points.setAttribute('position', new THREE.BufferAttribute(mesh.points, 3));
      const n = mesh.points.length / 3;
      points.setIndex(new THREE.BufferAttribute(Uint32Array.from({ length: n }, (_, i) => i), 1));
      pointItems = Array.from({ length: n }, (_, i) => ({ source: mesh.pointSources?.[i] ?? null, start: i,
        count: 1 }));
    }

    const meshed: MeshedPart | undefined = attrs ? { mesh, attrs, geometries, objects: [] } : undefined;
    if (meshed) this.meshed.set(part, meshed);
    const faceSources = [...new Set(mesh.faces.flatMap((f) => f.source === null ? [] : [f.source]))];
    // Faces that failed: no triangles (cad-scene's faceFailures, not by area: tessellateScene's target judges meshes,
    // and withholds a face in error, with an error naming it; model-load.ts), drawn as failed (red); an outline
    // geometry for each that has outlines. The part's measures give Details its areas alone.
    const p = this.scene.parts[part]!;
    const failures = faceFailures(mesh);
    const failedFaces = faceSources.filter((s) => failures.has(s));
    // Faces at a defect that keeps the mesh from being a closed, oriented manifold (cad-scene's Mesh.defectFaces):
    // marked as partly failed in the tree, drawn as meshed.
    const defects = new Set(mesh.defectFaces ?? []);
    const defectFaces = faceSources.filter((s) => defects.has(s));
    // (Each face's areas only when Details asks: measuring every face of a large file took a quarter second.)
    let report: Record<number, FaceReport> | undefined;
    const faceReport = () => (report ??= reportOf(mesh, failures, p.measures));
    const outlines = new Map<number, THREE.BufferGeometry>();
    if (mesh.faceOutlinePositions && mesh.faceOutlines?.length) {
      const position = new THREE.BufferAttribute(mesh.faceOutlinePositions, 3);
      const bySource = new Map<number, { start: number; count: number }[]>();
      // (Only faces that failed: a mesh from elsewhere could outline a sliver.)
      for (const o of mesh.faceOutlines) {
        if (failures.has(o.source)) bySource.set(o.source, [...bySource.get(o.source) ?? [], o]);
      }
      for (const [source, lines] of bySource) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', position);
        g.setIndex(new THREE.BufferAttribute(polylineSegments(lines), 1));
        outlines.set(source, g);
      }
    }
    // Mesh edges at a defect in error (Mesh.defectEdgePositions; a warning's are dropped: model-load.ts's
    // defectsInError): drawn as nothing here, the Viewer's alerts drawing them over everything, as failed faces'.
    let defectEdges: THREE.BufferGeometry | undefined;
    if (mesh.defectEdgePositions?.length) {
      defectEdges = new THREE.BufferGeometry();
      defectEdges.setAttribute('position', new THREE.BufferAttribute(mesh.defectEdgePositions, 3));
    }
    const made: THREE.Object3D[] = [];
    for (const { group, instance } of placements) {
      let obj: THREE.Object3D;
      if (meshed) {
        const m = new THREE.Mesh();
        this.assign(part, meshed, m, instance);
        meshed.objects.push({ obj: m, instance });
        obj = m;
      } else {
        obj = new THREE.Group();
      }
      const closed = this.scene.parts[part]!.closed;
      obj.userData = { faces: faceSources, faceRanges: mesh.faces, failedFaces, defectFaces,
        ...(closed === undefined ? {} : { closed }) };
      Object.defineProperty(obj.userData, 'faceReport', { get: faceReport, enumerable: true });
      obj.name = group.name;
      obj.position.set(...mesh.origin);
      if (edges) {
        const e = Object.assign(new THREE.LineSegments(edges, this.lineMaterial), { name: 'edges' });
        e.layers.set(EDGES);
        setItems(e, edgeItems!);
        obj.add(e);
      }
      if (curves) {
        const c = Object.assign(new THREE.LineSegments(curves, this.material(instance.material, 'curve')),
          { name: 'curves' });
        setItems(c, polylineItems(mesh.curves!));
        obj.add(c);
      }
      if (points) {
        const d = Object.assign(new THREE.Points(points, this.material(instance.material, 'point')),
          { name: 'points' });
        setItems(d, pointItems!);
        obj.add(d);
      }
      this.addVertices(part, obj);
      // (Picked as their face.)
      for (const [source, g] of outlines) {
        const l = Object.assign(new THREE.LineSegments(g, OUTLINE), { name: 'outline' });
        l.userData.outlineFace = source;
        l.visible = !faceHidden(this.looks.get(instance), source);
        obj.add(l);
      }
      if (defectEdges) {
        const l = Object.assign(new THREE.LineSegments(defectEdges, OUTLINE), { name: 'defect edges' });
        l.userData.defectEdges = true;
        obj.add(l);
      }
      group.add(obj);
      made.push(obj);
    }
    this.made.set(part, made);
    return made;
  }

  /** Every geometry made for parts' faces (each colouring's, shown or not). */
  forEachGeometry(f: (g: THREE.BufferGeometry) => void): void {
    for (const m of this.meshed.values()) for (const g of m.geometries.values()) f(g);
  }

  /** Whether a part has a mesh drawn. */
  hasMesh(part: number): boolean {
    return this.made.has(part);
  }

  /** Takes a part's mesh away from its placements, its geometries disposed. */
  /** A part drawn with nothing (a part meshed again that failed, with nothing else to show). */
  clearMesh(part: number): void {
    this.removeMesh(part);
  }

  private removeMesh(part: number): void {
    const made = this.made.get(part);
    if (!made) return;
    for (const obj of made) {
      obj.removeFromParent();
      obj.traverse((o) => { if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments || o instanceof THREE.Points)
        o.geometry.dispose(); });
    }
    for (const g of this.meshed.get(part)?.geometries.values() ?? []) {
      g.dispose();
      (g.userData.pick as THREE.BufferGeometry | undefined)?.dispose();
    }
    this.made.delete(part);
    this.meshes.delete(part);
    this.meshed.delete(part);
  }

  /** Sets a placement's geometry (shared by grouping) and materials: runs of faces by material, hidden faces apart. */
  private assign(part: number, meshed: MeshedPart, obj: THREE.Mesh, instance: PartInstance): void {
    const look = this.looks.get(instance);
    const runs: { start: number; count: number; material: number | undefined | 'hidden'; alpha?: number;
      ghost?: boolean }[] = [];
    // (A mesh without faces, a foreign file's of one material: all its triangles in the part's.)
    const faces = meshed.mesh.faces.length ? meshed.mesh.faces : [{ source: null, start: 0,
      count: meshed.mesh.indices.length }];
    for (const f of faces) {
      const own = f.source !== null ? look?.faces?.get(f.source) : undefined;
      const m = (own ?? look)?.hidden ? 'hidden' as const
        : (f.source !== null ? instance.faceMaterials.get(f.source) : undefined) ?? instance.material;
      const alpha = own ? own.alpha : look?.alpha;
      const ghost = (own ? own.ghost : look?.ghost) === true;
      const last = runs.at(-1);
      if (last && last.material === m && last.alpha === alpha && !!last.ghost === ghost &&
        last.start + last.count === f.start) {
        last.count += f.count;
      } else {
        runs.push({ start: f.start, count: f.count, material: m, ...(alpha === undefined ? {} : { alpha }),
          ...(ghost ? { ghost } : {}) });
      }
    }
    const key = runs.map((r) => `${r.start}:${r.material}${r.alpha === undefined ? '' : `@${r.alpha}`}`).join(',');
    let g = meshed.geometries.get(key);
    if (!g) {
      g = new THREE.BufferGeometry();
      g.setAttribute('position', meshed.attrs.position);
      if (meshed.attrs.normal) g.setAttribute('normal', meshed.attrs.normal);
      g.setIndex(meshed.attrs.index);
      runs.forEach((r, i) => g!.addGroup(r.start, r.count, i));
      if (meshed.attrs.pickIndex) g.setAttribute(PICK_INDEX, meshed.attrs.pickIndex);
      const split = meshed.attrs.split;
      if (split) {
        // (Drawn for picking in place of this one: pick-ids.ts.)
        const pick = new THREE.BufferGeometry();
        pick.setAttribute('position', split.position);
        pick.setAttribute(PICK_INDEX, split.pickIndex);
        pick.setIndex(split.index);
        runs.forEach((r, i) => pick.addGroup(r.start, r.count, i));
        g.userData.pick = pick;
      }
      meshed.geometries.set(key, g);
    }
    obj.geometry = g;
    const made = runs.map((r) => r.material === 'hidden' ? HIDDEN : this.material(r.material, 'face', r.alpha));
    const ghosts = runs.map((r, i) => r.ghost && made[i] !== HIDDEN);
    obj.material = made.map((m, i) => ghosts[i] ? HIDDEN : m);
    // The ghosts' faces drawn by the twin (the file's comment).
    let twin = this.twinOf.get(obj);
    obj.userData.ghost = ghosts.some(Boolean) && made.every((m, i) => m === HIDDEN || ghosts[i]);
    if (!ghosts.some(Boolean)) {
      if (twin) {
        this.twins.remove(twin);
        this.twinOf.delete(obj);
      }
      return;
    }
    if (!twin) {
      twin = new THREE.Mesh();
      twin.matrixAutoUpdate = false;
      twin.layers.set(REVEAL);
      this.twins.add(twin);
      this.twinOf.set(obj, twin);
    }
    twin.geometry = g;
    twin.material = made.map((m, i) => ghosts[i] ? this.ghost(m) : HIDDEN);
  }

  /**
   * Each twin where its mesh is drawn (its world matrix, updated first), shown while the mesh is (it and every
   * ancestor visible); the twins of meshes no longer in the model gone (a part meshed again).
   */
  placeTwins(): void {
    for (const [mesh, twin] of [...this.twinOf]) {
      let shown = true, p: THREE.Object3D | null = mesh;
      for (; p && p !== this.root; p = p.parent) shown &&= p.visible;
      if (p !== this.root) {
        this.twins.remove(twin);
        this.twinOf.delete(mesh);
        continue;
      }
      twin.visible = shown;
      mesh.updateWorldMatrix(true, false);
      twin.matrix.copy(mesh.matrixWorld);
      twin.matrixWorldNeedsUpdate = true;
    }
  }

  /** Whether any twin is drawn (a ghost shown). */
  get ghostsShown(): boolean {
    return [...this.twins.children].some((t) => t.visible);
  }

  /** A ghost's material for a face's: a copy at Reveal alpha, drawn by RevealPass (`ghostPass`). */
  private ghost(m: THREE.Material): THREE.MeshPhongMaterial {
    let g = this.ghosts.get(m);
    if (g) return g;
    g = (m as THREE.MeshPhongMaterial).clone();
    g.transparent = true;
    g.opacity = this.revealAlpha;
    this.ghosts.set(m, g);
    return g;
  }

  /** Reveal alpha: the ghosts' opacity. */
  setRevealAlpha(alpha: number): void {
    if (alpha === this.revealAlpha) return;
    this.revealAlpha = alpha;
    for (const g of this.ghosts.values()) g.opacity = alpha;
  }

  /**
   * Sets the ghosts' materials for one of RevealPass's draws: `depth`, the nearest depth alone (no colour, depth
   * written where nearer); else their colour, blended, only where they're that nearest (depth equal, not written).
   */
  ghostPass(depth: boolean): void {
    for (const g of this.ghosts.values()) {
      g.colorWrite = !depth;
      g.depthWrite = depth;
      g.depthFunc = depth ? THREE.LessDepth : THREE.EqualDepth;
    }
  }

  /**
   * The file's own opacity of a placement (its part group's), or of one of its faces: its material's (1 without one).
   */
  fileOpacity(group: THREE.Object3D, source?: number): number {
    const part = group.userData.part as number | undefined;
    const p = part === undefined ? undefined : this.placements.get(part)?.find((q) => q.group === group);
    if (!p) return 1;
    const m = (source === undefined ? undefined : p.instance.faceMaterials.get(source)) ?? p.instance.material;
    return m === undefined ? 1 : this.scene.materials[m]?.opacity ?? 1;
  }

  /**
   * A placement's look (its part group's: model.ts resolves it), its faces' materials and failed outlines set by it;
   * a group that's hidden whole keeps its materials until it's shown.
   */
  setLook(group: THREE.Object3D, look: PlacementLook): void {
    const part = group.userData.part as number | undefined;
    const p = part === undefined ? undefined : this.placements.get(part)?.find((q) => q.group === group);
    if (!p) return;
    this.looks.set(p.instance, look);
    for (const obj of group.children) for (const l of obj.children) {
      if (l.name === 'outline') l.visible = !faceHidden(look, l.userData.outlineFace as number);
    }
    if (!group.visible) return;
    const meshed = this.meshed.get(part!);
    for (const o of meshed?.objects ?? []) {
      if (o.instance === p.instance) this.assign(part!, meshed!, o.obj, o.instance);
    }
  }
}

/** Whether a face is hidden by a placement's look. */
const faceHidden = (look: PlacementLook | undefined, source: number) => (look?.faces?.get(source) ?? look)?.hidden
  ?? false;

/**
 * What Details says of a face: how it failed (faceFailures), its measured and meshed areas in mm^2, and the area
 * oracle's area with its error estimate where it measured the face (FaceMeasures.oracle).
 */
export interface FaceReport { failure?: FaceFailure; area?: number; meshArea: number;
  oracle?: { area: number; error: number } }

/** Each face's report, by source id (faces with a source only). */
function reportOf(mesh: Mesh, failures: ReadonlyMap<number, FaceFailure>,
  measures: Measures | undefined): Record<number, FaceReport> {
  const p = mesh.positions, ix = mesh.indices, out: Record<number, FaceReport> = {};
  for (const f of mesh.faces) {
    if (f.source === null) continue;
    const r = out[f.source] ??= { meshArea: 0 };
    for (let t = f.start; t < f.start + f.count; t += 3) {
      const [i, j, k] = [3 * ix[t]!, 3 * ix[t + 1]!, 3 * ix[t + 2]!];
      const u = [p[j]! - p[i]!, p[j + 1]! - p[i + 1]!, p[j + 2]! - p[i + 2]!];
      const v = [p[k]! - p[i]!, p[k + 1]! - p[i + 1]!, p[k + 2]! - p[i + 2]!];
      r.meshArea += Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!,
        u[0]! * v[1]! - u[1]! * v[0]!) / 2;
    }
  }
  for (const [s, r] of Object.entries(out)) {
    const m = measures?.faces.get(Number(s)), failure = failures.get(Number(s));
    if (m) r.area = m.area;
    if (m?.oracle) r.oracle = m.oracle;
    if (failure) r.failure = failure;
  }
  return out;
}
