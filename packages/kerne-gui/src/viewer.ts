// The viewer's 3D view: renderer, orthographic camera, trackball controls, lights, and the model
// (docs/dev-notes.md):
//
//   scene -> display (the model's place in the scene, kept from one model to the next) -> the model's root (its
//     scene graph, scene-graph.ts, in the world's millimetres and Z up whatever the format: the importers convert)
//
// One model at a time; loading another replaces it, and cancels the meshing of the last if it's still going. Every
// format is imported (and STEP meshed) in a worker (model-worker.ts), through the library's importers into the scene
// model (one path for every format). Zoom all, zoom selected and the views fly the camera there, eased over a second;
// zooming while a model loads doesn't (load-fit.ts).

import { VIEW_BACKGROUNDS, type Theme } from './theme.ts';
import * as THREE from 'three';
import { TrackballControls } from 'three/addons/controls/TrackballControls.js';
import { around, chooseLod, describeStretched, meshDeflections, type Diagnostic, type Mesh, type Properties,
  type Vec3 } from '@ncotb/cad-scene';
import { AXIS_VIEWS, clipTo, cornerView, cubeLook, fitCamera, fitSphere, interpolateCamera, legCamera, lookLegs,
  setAspect, smoothstep, turnOf, viewCamera, VIEWS, type Leg, type Look, type LookMotion, type ViewName }
  from './camera.ts';
import type { CameraState } from './view-state.ts';
import { formatOf, type Format } from './formats.ts';
import { Frames } from './frames.ts';
import { NodeModel, type Looks } from './model.ts';
import { hitsAlong, PICK_PIXELS, pickOfHit, pickOfTarget, viewRay, type Pick } from './pick.ts';
import { choose, IdPass, type IdTarget } from './pick-ids.ts';
import { Highlights, type Highlight } from './outline.ts';
import { Composer, RevealPass } from './render.ts';
import { Sections, type SectionSettings } from './section.ts';
import { SceneGraph } from './scene-graph.ts';
import { faceEdges } from './geometry-info.ts';
import { Marks } from './marks.ts';
import { alertForNode, type Piece } from './selection.ts';
import { FatEdges } from './fat-edges.ts';
import { LoadFit } from './load-fit.ts';
import { biasFor, depthBias, dotBias, EDGE_BIAS_PIXELS } from './depth-bias.ts';
import { modelInput, type Source } from './sources.ts';
import { DEFAULT_RENDER, EDGES, REVEAL, VERTICES, type RenderSettings } from './style.ts';
import { TriangleEdges } from './triangle-edges.ts';
import { dotPixels, setDotSize, vertexDiameter, type DiscMaterial } from './vertex-points.ts';
import { LONG_PRESS_MS } from './context-menu.ts';
import { matte, scaledCanvas, type Circle, type Rect } from './screenshot.ts';
import type { FromModelWorker, ToModelWorker } from './model-worker.ts';
import { DEFAULT_DETECTION, type EdgeDetection } from './edges.ts';
import type { EdgeAnswer, EdgeRequest } from './edge-worker.ts';
import type { Meshing, ModelEvent, ModelInput } from './model-load.ts';
import { partModelBuffers, type PartModel } from './part-model.ts';
import type { Exported } from './export-model.ts';
import type { ExportRequest } from './export-formats.ts';

import type { ImportProgress } from '@ncotb/step-import';
import { capCeilingOf, clearCache, defaultSettings, deflectionsOf, wantedOf, workerCount, type TessellationSettings }
  from './tessellation.ts';
import { classifyDevice, DEVICE_PROFILES, deviceOverride, deviceSignals, type DeviceClass } from './device.ts';
import { axisView, Gnomon, sameTurn, type GnomonTarget } from './gnomon.ts';

/**
 * An export ended without its meshes coming back: the model worker died, hung or failed outside the export
 * (Viewer.exportModel). The page's meshes are gone with them; the model must be loaded again (ui.ts does).
 */
export class WorkerLost extends Error {
  override name = 'WorkerLost';
}

/** The default for Viewer.exportSilenceMs (ms). */
export const EXPORT_SILENCE_MS = 60_000;

/** A mesh's typed arrays (lent to the model worker to export, and taken back: Viewer.exportModel). */
const MESH_ARRAYS = ['positions', 'normals', 'indices', 'edgePositions', 'curvePositions', 'points',
  'faceOutlinePositions'] as const;

/** The model worker's messages about a load. */
type LoadMessage = Exclude<FromModelWorker, { type: 'exported' | 'export-error' | 'beat' | 'cancelled' }>;

/** How long to wait for the model worker to take a cancel before going on without (ms): it may be lost. */
const CANCEL_WAIT_MS = 10_000;

export interface ModelInfo {
  name: string;
  format: Format;
  /** The file's metadata (Scene.properties: the source's, for ours with extras). */
  properties: Properties;
  /** Its parts a placement's mirror, scale or shear was baked into, in words (cad-scene's describeStretched). */
  stretched: string;
  /** The B-rep parts to mesh (none but in STEP), and how many are done and failed so far. */
  parts?: { total: number; done: number; failed: number };
  /** The importer's and the tessellation's diagnostics. */
  diagnostics?: Diagnostic[];
  /** What meshed it, once done (none without B-rep parts). */
  meshing?: Meshing;
  /** The meshing settings it was meshed with (the controls' may have changed since, until Mesh again). */
  meshedWith?: MeshedWith;
  /** Its load's (or last Mesh again's) summary, once it's done (ui.ts: load-summary.ts). */
  summary?: string;
}

/** The meshing settings that decide a model's meshes. */
export interface MeshedWith {
  backend: TessellationSettings['backend'];
  fallback: TessellationSettings['fallback'];
  profile: TessellationSettings['profile'];
  linearDeflection: number;
  angularDeflection: number;
  /** Absent: an older recording's, from before edges had an angle of their own (tessellation.ts's withEdgeAngle). */
  edgeAngularDeflection?: number;
  /** Seconds a part could take (which decides which parts time out). */
  timeout: number;
  /** Whether the models were healed, and with which fixes. */
  heal: boolean;
  healFixes: TessellationSettings['healFixes'];
  healFit: number;
  /** tess-kerne's smallest angle (degrees) and its debugging switch (each read only where tess-kerne meshed). */
  minAngle: number;
  keepFailing: boolean;
  /** What the meshes were judged for (absent: an older recording's, the rendering target). */
  target?: TessellationSettings['target'];
}

/** The settings' MeshedWith (copies). */
export function meshedWithOf(s: TessellationSettings): MeshedWith {
  const { backend, fallback, profile, linearDeflection, angularDeflection, edgeAngularDeflection, timeout, heal,
    healFixes, healFit, minAngle, keepFailing, target } = s;
  return { backend, fallback, profile, linearDeflection, angularDeflection, edgeAngularDeflection, timeout, heal,
    healFixes: { ...healFixes }, healFit, minAngle, keepFailing, target };
}

/** How long zoom all, zoom selected and the views take to get there, in milliseconds. */
export const FLIGHT_MS = 1000;

/** Wheel events further apart than this begin a new zoom gesture (a new orbit centre at the cursor). */
export const ZOOM_GESTURE_MS = 300;

/** How long the page works on a load's meshes before letting the browser draw and answer (ms). */
export const SLICE_MS = 30;

/** A touchpad pinch's zoom: e^(this x the wheel's pixels). */
export const PINCH_ZOOM = 0.01;

export interface Stats { objects: number; meshes: number; triangles: number; segments: number; points: number }

const drawable = (o: THREE.Object3D): o is THREE.Mesh | THREE.Line | THREE.Points =>
  (o as THREE.Mesh).isMesh === true || (o as THREE.Line).isLine === true || (o as THREE.Points).isPoints === true;

/** The world box of what's drawn: visible objects whose ancestors are visible too. */
/**
 * An import's phase in the status line: `reading`, `reading its structure`, `making parts, 40 %`, `assembling`,
 * `healed 3 of 12 parts` (the parts already healed).
 */
export function importPhase(p: ImportProgress): string {
  switch (p.phase) {
    case 'reading': return 'reading';
    case 'structure': return 'reading its structure';
    case 'parts': return `making parts${p.total ? `, ${Math.floor(100 * (p.done ?? 0) / p.total)} %` : ''}`;
    case 'assembly': return 'assembling';
    case 'healing':
      return p.total ? `healed ${p.done ?? 0} of ${p.total} parts` : 'healing';
  }
}

export function visibleBox(root: THREE.Object3D): THREE.Box3 {
  const box = new THREE.Box3();
  const part = new THREE.Box3();
  const visit = (o: THREE.Object3D) => {
    if (!o.visible) return;
    if (drawable(o)) {
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      part.copy(o.geometry.boundingBox!);
      if (!part.isEmpty()) box.union(part.applyMatrix4(o.matrixWorld));
    }
    for (const c of o.children) visit(c);
  };
  root.updateWorldMatrix(true, true);
  visit(root);
  return box;
}

export function stats(root: THREE.Object3D): Stats {
  const s: Stats = { objects: 0, meshes: 0, triangles: 0, segments: 0, points: 0 };
  root.traverse((o) => {
    s.objects++;
    if (!drawable(o)) return;
    const g = o.geometry;
    const n = g.index ? g.index.count : (g.getAttribute('position')?.count ?? 0);
    if ((o as THREE.Mesh).isMesh) { s.meshes++; s.triangles += Math.floor(n / 3); }
    else if ((o as THREE.LineSegments).isLineSegments) s.segments += Math.floor(n / 2);
    else if ((o as THREE.Line).isLine) s.segments += Math.max(0, n - 1);
    else s.points += n;
  });
  return s;
}

function dispose(root: THREE.Object3D): void {
  root.traverse((o) => {
    if (!drawable(o)) return;
    o.geometry.dispose();
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) m.dispose();
  });
}

export class Viewer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);
  readonly controls: TrackballControls;
  readonly frames: Frames;
  /** The model's place in the scene: its root's parent. */
  readonly display = new THREE.Group();
  model?: ModelInfo;
  /** The model's scene graph (its parts' meshes and materials), once the scene has come. */
  graph?: SceneGraph;
  private root?: THREE.Object3D;
  /** What the near and far planes are kept around (clipTo), in the world: all that's drawn. */
  private bounds = new THREE.Sphere(new THREE.Vector3(), 1);
  /** The model's sphere (zoom all fits it), and zooming to it while it loads (load-fit.ts). */
  private readonly fit = new LoadFit((s) => this.fitWorld(s), () => this.moved);
  private interacting = false;
  /** The model's materials changed (meshes arrived, a model loaded): is anything transparent? (at the next draw) */
  private transparencyStale = true;
  private changed = false;
  /**
   * Zoom all, zoom selected and the views fly the camera there: in legs (camera.ts's lookLegs), each eased by
   * smoothstep over its share of `flightMs` (0: at once), a frame at a time, stopped by the user's own input or a
   * camera set exactly. `turn`: the destination's, for the gnomon, whose labels follow the legs that turn.
   */
  private flight?: { legs: { at: (f: number) => CameraState; to: CameraState; ms: number; turns: boolean }[];
    to: CameraState; start: number; turn: THREE.Quaternion };
  flightMs = FLIGHT_MS;
  /** How long the page works on a load's meshes before yielding (SLICE_MS; the browser check shortens it). */
  sliceMs = SLICE_MS;
  private covered = 0;
  /** Where the zoom in progress is about (client pixels), and whether its orbit centre is yet to be found there. */
  private zoomAnchor?: { x: number; y: number; fresh: boolean };
  private lastWheel = -Infinity;
  /** The last wheel events were a touchpad's pinch (ctrl held, as browsers send them). */
  private pinching = false;
  /** The pan, in millimetres along the view's right and up (cameraState's `pan`). */
  private readonly pan = new THREE.Vector2();
  /** The user has moved the view since the load began: no more automatic zooming. */
  private moved = false;
  /** Counts loads, so a superseded one's late results are dropped. */
  private generation = 0;
  private meshing = false;
  /**
   * The scene's parts (by index) a load or Mesh again is still to mesh, and a count of its changes (the tree's
   * spinners: NodeModel.loading); none once it ends.
   */
  private readonly pending = new Set<number>();
  private pendingVersion = 0;
  /** The scene's parts healing is still to heal (the tree's healing spinners: NodeModel.loadingPhase), by index. */
  private readonly unhealed = new Set<number>();
  /** A load's settings heal: its parts' rows healing's from the scene, before healing names them. */
  private healExpected = false;
  private phase: 'loading' | 'healing' | 'meshing' = 'loading';
  /**
   * What a load or Mesh again is doing, for the status line's spinner (ui.ts, told by onPhase): `loading` (reading
   * the file, until healing or meshing begins: a file without B-rep parts throughout), `healing`, `meshing`.
   */
  get loadPhase(): 'loading' | 'healing' | 'meshing' {
    return this.phase;
  }
  /** The load whose scene is shown whole (every part added): what Mesh again meshes in place. */
  private shown = 0;
  /** Whether a model is loading or being meshed (Export waits for it). */
  get loading(): boolean {
    return this.meshing;
  }
  private readonly container: HTMLElement;
  private worker?: Worker;
  private readonly loadListeners = new Map<number, (m: LoadMessage) => void>();
  private abortLoad?: () => void;
  private readonly composer: Composer;
  /** The section planes and their caps. */
  readonly sections: Sections;
  /** Every triangle's edges, when the rendering settings say so. */
  readonly triangleEdges = new TriangleEdges();
  readonly fatEdges = new FatEdges(EDGES);
  /** Picking's ids (pick-ids.ts), drawn off screen when wanted: for a pick, the pointer's hover, a silhouette. */
  private readonly idPass = new IdPass();
  /**
   * Whether the id pass holds what the last frame drew (its camera `idCamera`; anything else changed since asks for a
   * frame: redraw).
   */
  private idFresh = false;
  private readonly idCamera = new THREE.Matrix4();
  /** The highlight (outline.ts): what the pointer is over, at the pick level (ui.ts sets it, from onHover). */
  readonly highlights = new Highlights();
  /**
   * Alerts: the failed faces' outlines, parts' mesh edges at a defect in error and the nodes `alertNodes` gives,
   * their lines (a vertex's or point's dot) drawn again in the alert colour over everything, after the model (neither
   * depth test nor write); made again when meshes or models change, following their sources' visibility and placement
   * each frame.
   */
  readonly alerts = new Marks('alerts', { grow: 0, onTop: true });
  /** The nodes `alertNodes` gives (Pick...'s cursor's): drawn as the alerts are, in the highlight's colour. */
  readonly nodeAlerts = new Marks('node alerts', { grow: 0, onTop: true });
  private alerted: readonly number[] = [];
  private alertsStale = true;
  /** Where the mouse is over the view, no button down (client pixels); undefined elsewhere. */
  private hoverAt?: { x: number; y: number };
  /** Where a mouse (or pen) last was over the view, pressed or not (client pixels); undefined once it leaves. */
  private mouseAt?: { x: number; y: number };
  /** What the pointer was last found over (a key: hoverKey), so onHover is told of changes only. */
  private hovered = '';
  private hoverQueued = false;
  private drawing = false;
  /** What the pointer is over changed (undefined: nothing, or it left the view). */
  onHover?: (hit: Pick | undefined) => void;
  /**
   * The file's axes and the view cube (gnomon.ts; each shown or not by its showAxes and showCube), drawn over the view
   * where `gnomonBox` is while a model is shown and `showGnomon`.
   */
  readonly gnomon = new Gnomon();
  showGnomon = true;
  private gnomonElement?: HTMLElement;
  /** Where the gnomon was last drawn (setViewport's terms), for clicks on it; undefined when it wasn't. */
  private gnomonDrawn?: { x: number; y: number; width: number; height: number };
  /** A click on the gnomon asks for a view (the View menu's own button, so recordings have it); else setView. */
  onGnomonView?: (view: ViewName, shift: boolean) => void;
  /** A click on a corner or an edge of the view cube asks for a view along it (camera.ts's cubeLook); else setView. */
  onCubeLook?: (look: { dir: readonly [number, number, number]; up: readonly [number, number, number] },
    shift: boolean) => void;
  /** What loads and Mesh again wait for before the model worker hears of them (waitBeforeMeshing); none, at once. */
  private meshGate?: Promise<void>;
  /** A right-click or a long press on the gnomon (one of its targets, as a click or a tap would hit), not a pick. */
  onGnomonMenu?: (at: { clientX: number; clientY: number }) => void;
  /** The view cube's tooltip (cubeTip), made when first shown. */
  private tip?: HTMLElement;

  /** The element that places the gnomon (its lower left corner; sized here to hold it). */
  get gnomonBox(): HTMLElement | undefined {
    return this.gnomonElement;
  }

  set gnomonBox(el: HTMLElement | undefined) {
    this.gnomonElement = el;
    if (el) Object.assign(el.style, { width: `${Gnomon.size.width}px`, height: `${Gnomon.size.height}px` });
  }

  /**
   * Holds every load and Mesh again until `p` settles (however it settles): the mesh cache emptied for a new build
   * (tessellation.ts's clearCacheForBuild), before the worker can read it.
   */
  waitBeforeMeshing(p: Promise<unknown>): void {
    const gate: Promise<void> = p.then(() => {}, () => {}).then(() => {
      if (this.meshGate === gate) this.meshGate = undefined;
    });
    this.meshGate = gate;
  }

  private readonly ambient = new THREE.AmbientLight(0xffffff, DEFAULT_RENDER.ambient);
  private readonly headlight = new THREE.DirectionalLight(0xffffff, DEFAULT_RENDER.light);
  /** The rendering settings; apply changes with setRender. */
  /** The device's class as detected (device.ts). */
  readonly detectedDevice: DeviceClass = classifyDevice(deviceSignals());
  /** The class used: detected, or the user's choice; it caps the workers (from the next load). */
  device: DeviceClass = deviceOverride() ?? this.detectedDevice;
  /** The meshing settings: the device's profile at first. */
  settings: TessellationSettings = defaultSettings(DEVICE_PROFILES[this.device]);
  /**
   * Rendering: the defaults, with thin edges on phones and tablets (fat ones, 18 ms a frame against 6-9 thin for the
   * bicycle on an Apple M4, would cost their GPUs more).
   */
  render: RenderSettings = { ...DEFAULT_RENDER, ...(this.device === 'desktop' ? {} : { edgeStyle: 'thin' as const }) };
  /** Progress messages while loading. */
  onStatus?: (text: string) => void;
  /** The node model of the model just shown (its tree, hiding). */
  nodes?: NodeModel;
  /** A new model is shown (its node model is `nodes`). */
  onModel?: (nodes: NodeModel) => void;
  /** Meshes arrived: parts' detail in the node model changed. */
  onMeshes?: () => void;
  /** `loadPhase` changed (the status line's spinner). Not onMeshes: nothing meshed has changed. */
  onPhase?: () => void;
  /** A click or tap that didn't move the view: what's under it (or nothing), and the keys held. */
  /** A click or tap on the view (where, in client coordinates), and what's under it. */
  onPick?: (hit: Pick | undefined, keys: { add: boolean; clientX: number; clientY: number }) => void;
  /**
   * A context menu asked for on the view (a right-click that didn't move it, or a long press with a finger): what's
   * under it (or nothing), and where (client coordinates).
   */
  onContextPick?: (hit: Pick | undefined, at: { clientX: number; clientY: number }) => void;
  /** Whether a world point is cut away (by the section planes): not pickable. */
  clipped?: (p: THREE.Vector3) => boolean;

  /** The ghosts' pass (render.ts), and the twins in the scene now (showGhosts). */
  private readonly revealPass: RevealPass;
  private twinsShown?: THREE.Group;

  /** `pixelRatio`: fixed (deterministic screenshots: ?deterministic), else the screen's, at most 2. */
  constructor(container: HTMLElement, opts: { pixelRatio?: number } = {}) {
    this.container = container;
    // No multisampling: SMAA smooths the composed frame. A stencil buffer, for the section caps.
    this.renderer = new THREE.WebGLRenderer({ antialias: false, stencil: true });
    this.renderer.setPixelRatio(opts.pixelRatio ?? Math.min(window.devicePixelRatio, 2));
    this.composer = new Composer(this.renderer, this.scene, this.camera, 1, 1);
    this.revealPass = new RevealPass(this.scene, this.camera, { place: () => this.graph?.placeTwins(),
      pass: (depth) => this.graph?.ghostPass(depth) });
    this.sections = new Sections(this.renderer);
    this.clipped = (p) => this.sections.clipped(p);
    container.appendChild(this.renderer.domElement);
    this.scene.background = new THREE.Color(VIEW_BACKGROUNDS.dark);
    this.scene.add(this.ambient);
    // (The lights on the ghosts' layer too, which RevealPass draws alone: render.ts.)
    this.ambient.layers.enable(REVEAL);
    this.headlight.layers.enable(REVEAL);
    // A headlight: the light comes from over the viewer's shoulder, whatever the view: (1, 1, 2) in the camera's frame,
    // 35 degrees off the line of sight. Its target in the camera too: three.js's default target is the world's origin
    // (outside the scene), which turned the light along the line of sight wherever the camera is far from the origin,
    // so faces square to the view reflected the whole specular highlight.
    this.headlight.position.set(1, 1, 2);
    this.camera.add(this.headlight, this.headlight.target);
    this.scene.add(this.camera, this.display);
    this.scene.add(this.sections.group, this.triangleEdges.group, this.fatEdges.group, this.highlights.group,
      this.alerts.group, this.nodeAlerts.group);
    this.composer.setFinal(this.highlights.pass);
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(1, -1, 1);

    this.controls = new TrackballControls(this.camera, this.renderer.domElement);
    this.controls.rotateSpeed = 4;
    this.controls.staticMoving = true;
    // Our own pan (panBy) in place of TrackballControls': the drag it measured, in pixels (its private state, three.js
    // 0.186, pinned; mouse and two-finger touch alike).
    const tc = this.controls as unknown as { _panStart: THREE.Vector2; _panEnd: THREE.Vector2; _panCamera(): void;
      screen: { width: number; height: number }; _zoomCamera(): void; _zoomStart: THREE.Vector2;
      _zoomEnd: THREE.Vector2; _touchZoomDistanceStart: number; _touchZoomDistanceEnd: number; state: number;
      zoomSpeed: number; minZoom: number; maxZoom: number };
    tc._panCamera = () => {
      const dx = (tc._panEnd.x - tc._panStart.x) * tc.screen.width, dy = (tc._panEnd.y - tc._panStart.y) *
        tc.screen.height;
      tc._panStart.copy(tc._panEnd);
      if (dx || dy) this.panBy(dx, dy);
    };
    // And our own zoom (zoomAt), at the cursor, its factor as the controls reckon it (their state 4 a pinch).
    tc._zoomCamera = () => {
      let factor: number;
      if (tc.state === 4) {
        factor = tc._touchZoomDistanceStart / tc._touchZoomDistanceEnd;
        tc._touchZoomDistanceStart = tc._touchZoomDistanceEnd;
      } else {
        // A touchpad's pinch comes as wheel events with ctrl, a pixel or a few each (the controls' 0.00025 a pixel):
        // eased as pinch zooms are elsewhere, e^(pixels / 100), at most e^0.3 a frame (so ctrl with a mouse wheel's
        // 100-pixel notches isn't a leap); else the controls' own (a mouse wheel's notch about 3 %).
        const d = tc._zoomEnd.y - tc._zoomStart.y;
        factor = this.pinching ? Math.exp(Math.max(-0.3, Math.min(0.3, d / 0.00025 * PINCH_ZOOM)))
          : 1 + d * tc.zoomSpeed;
        tc._zoomStart.copy(tc._zoomEnd);
      }
      if (factor !== 1 && factor > 0) this.zoomAt(factor, tc.minZoom, tc.maxZoom);
    };
    this.controls.addEventListener('start', () => {
      this.interacting = this.moved = true;
      this.flight = undefined;
      this.frames.request();
    });
    this.controls.addEventListener('end', () => { this.interacting = false; this.frames.request(); });
    this.controls.addEventListener('change', () => { this.changed = true; });
    // TrackballControls applies its input in update(), so a frame must follow every input event.
    for (const e of ['pointerdown', 'pointermove', 'wheel'] as const) {
      this.renderer.domElement.addEventListener(e, () => {
        if (this.interacting || e === 'wheel') this.frames.request();
      }, { passive: true });
    }

    // A click or tap: one pointer, down and up within a few pixels and a moment, so not a drag of the view. A context
    // menu: the right button down and up within a few pixels (a right-drag pans), or one finger held still for
    // LONG_PRESS_MS (its lift then no tap).
    const canvas = this.renderer.domElement;
    const down = new Map<number, { x: number; y: number; t: number }>();
    let many = false;
    let press: { timer: ReturnType<typeof setTimeout>; id: number; fired: boolean } | undefined;
    const stopPress = () => {
      if (press) clearTimeout(press.timer);
      press = undefined;
    };
    const contextPick = (x: number, y: number, touch: boolean) => {
      if (this.gnomonTarget(x, y, touch)) return this.onGnomonMenu?.({ clientX: x, clientY: y });
      this.onContextPick?.(this.pickAt(x, y), { clientX: x, clientY: y });
    };
    canvas.addEventListener('pointerdown', (e) => {
      down.set(e.pointerId, { x: e.clientX, y: e.clientY, t: performance.now() });
      if (down.size > 1) many = true;
      stopPress();
      if (e.pointerType === 'touch' && !many) {
        const { clientX: x, clientY: y } = e;
        press = { id: e.pointerId, fired: false, timer: setTimeout(() => {
          if (press) press.fired = true;
          contextPick(x, y, true);
        }, LONG_PRESS_MS) };
      }
    });
    canvas.addEventListener('pointermove', (e) => {
      const d = down.get(e.pointerId);
      if (press && !press.fired && press.id === e.pointerId && d && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 8) {
        stopPress();
      }
    });
    canvas.addEventListener('pointerup', (e) => {
      const d = down.get(e.pointerId);
      down.delete(e.pointerId);
      const single = !many;
      if (!down.size) many = false;
      const pressed = press?.id === e.pointerId && press.fired;
      if (press?.id === e.pointerId) stopPress();
      if (!d || !single || pressed || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5) return;
      if (e.button === 2 && e.pointerType === 'mouse') return contextPick(e.clientX, e.clientY, false);
      if (e.button > 0 || performance.now() - d.t > 600) return;
      // On the gnomon: its view (or nothing, if the view is that already), not a pick.
      const target = this.gnomonTarget(e.clientX, e.clientY, e.pointerType === 'touch');
      if (target) {
        const view = this.gnomonView(target);
        if (view) {
          if (this.onGnomonView) this.onGnomonView(view, e.shiftKey);
          else this.setView(view);
        } else if (typeof target === 'object') {
          // A corner or an edge of the view cube.
          const look = cubeLook(target.cube, this.gnomon.axesInWorld);
          if (this.onCubeLook) this.onCubeLook(look, e.shiftKey);
          else this.setView(look);
        }
        return;
      }
      this.onPick?.(this.pickAt(e.clientX, e.clientY), { add: e.ctrlKey || e.metaKey || e.shiftKey,
        clientX: e.clientX, clientY: e.clientY });
    });
    canvas.addEventListener('pointercancel', (e) => {
      down.delete(e.pointerId);
      if (press?.id === e.pointerId) stopPress();
    });
    // A hand over the gnomon's targets; over a face of the view cube, its view's name and key in a tooltip; what of the
    // cube a click there takes highlighted (a mouse's or a pen's: a finger moves only while down).
    canvas.addEventListener('pointermove', (e) => {
      if (e.buttons) {
        this.gnomonPointer();
        return this.cubeTip();
      }
      this.gnomonPointer(e.clientX, e.clientY);
      const target = this.gnomonTarget(e.clientX, e.clientY);
      canvas.style.cursor = target ? 'pointer' : '';
      // (A face's view, or the view a corner looks as: Look Along an Axis's, with its key.)
      const view = typeof target === 'object' ? this.gnomonView(target) ?? cornerView(target.cube,
        this.gnomon.axesInWorld) : undefined;
      this.cubeTip(e.pointerType === 'touch' ? undefined : view, e.clientX, e.clientY);
    });
    for (const type of ['pointerleave', 'pointerdown', 'wheel'] as const) {
      canvas.addEventListener(type, () => {
        this.cubeTip();
        this.gnomonPointer();
      }, { passive: true });
    }
    // What a mouse (or pen) is over, while no button is down: nothing while dragging, nothing for touch.
    canvas.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch' || e.buttons) return this.leaveHover();
      this.hoverAt = { x: e.clientX, y: e.clientY };
      this.hoverSoon();
    });
    canvas.addEventListener('pointerdown', () => this.leaveHover());
    canvas.addEventListener('pointerleave', () => this.leaveHover());
    // Where the mouse is, for centreUnderMouse (c): not touch, whose finger isn't over anything once lifted.
    for (const type of ['pointermove', 'pointerdown'] as const) {
      canvas.addEventListener(type, (e) => {
        this.mouseAt = e.pointerType === 'touch' ? undefined : { x: e.clientX, y: e.clientY };
      });
    }
    canvas.addEventListener('pointerleave', () => { this.mouseAt = undefined; });
    // Where each zoom gesture begins (zoomAt): a run of wheel (or touchpad) events, a middle-button drag, two fingers
    // down (their midpoint).
    canvas.addEventListener('wheel', (e) => {
      const now = performance.now();
      if (now - this.lastWheel > ZOOM_GESTURE_MS) this.zoomAnchor = { x: e.clientX, y: e.clientY, fresh: true };
      this.lastWheel = now;
      this.pinching = e.ctrlKey;
    });
    const touches = new Map<number, [number, number]>();
    canvas.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button === 1) this.zoomAnchor = { x: e.clientX, y: e.clientY, fresh: true };
      if (e.pointerType !== 'touch') return;
      touches.set(e.pointerId, [e.clientX, e.clientY]);
      if (touches.size !== 2) return;
      const [p, q] = [...touches.values()] as [[number, number], [number, number]];
      this.zoomAnchor = { x: (p[0] + q[0]) / 2, y: (p[1] + q[1]) / 2, fresh: true };
    });
    for (const type of ['pointerup', 'pointercancel'] as const) {
      canvas.addEventListener(type, (e) => touches.delete(e.pointerId));
    }
    // Safari's pinch on a Mac's touchpad: WebKit's gesture events, not Chrome's wheel events with ctrl, each with the
    // fingers' scale since the gesture began, so zoomed by its change, 1:1 with the fingers, about the point under
    // them. Ctrl-wheel events during one are let go, in case a browser sends both; on iPhone and iPad the gesture comes
    // with two touches, which the controls already zoom by. Page zoom is prevented either way.
    let gestureScale = 0;
    type Gesture = Event & { scale?: number; clientX?: number; clientY?: number };
    canvas.addEventListener('gesturestart', (e: Gesture) => {
      e.preventDefault();
      if (touches.size || !e.scale) return;
      gestureScale = e.scale;
      this.zoomAnchor = { x: e.clientX ?? 0, y: e.clientY ?? 0, fresh: true };
      this.moved = true;
      this.flight = undefined;
    });
    canvas.addEventListener('gesturechange', (e: Gesture) => {
      e.preventDefault();
      if (!gestureScale || touches.size || !e.scale) return;
      const factor = gestureScale / e.scale;
      gestureScale = e.scale;
      this.zoomAt(factor, this.controls.minZoom, this.controls.maxZoom);
      this.frames.request();
    });
    canvas.addEventListener('gestureend', (e) => {
      e.preventDefault();
      gestureScale = 0;
    });
    container.addEventListener('wheel', (e) => {
      if (gestureScale && e.ctrlKey) {
        e.stopPropagation();
        e.preventDefault();
      }
    }, { capture: true, passive: false });

    this.frames = new Frames(() => this.draw(true));
    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    // The rendering settings applied once now: the alerts' and the highlight's colours are set only here (their
    // materials start white), and a page whose address sets none would otherwise draw a failed face's outline white
    // until a setting changed.
    this.setRender(this.render);
  }

  private aspect(): number {
    return Math.max(1, this.container.clientWidth) / Math.max(1, this.container.clientHeight);
  }

  /**
   * The width zoom all and zoom selected fit in: the view less what the tree panel covers at its left (setCovered: on
   * narrow screens it lies over the view; elsewhere the view starts beside it), unless that would leave less than half
   * of it. The controls at the right aren't left out: fits use the width up to the window's edge.
   */
  private freeWidth(): number {
    const w = Math.max(1, this.container.clientWidth);
    return w - this.covered >= w / 2 ? w - this.covered : w;
  }

  /** The free width's centre, in CSS pixels from the view's left. */
  private freeCentre(): number {
    const w = Math.max(1, this.container.clientWidth), free = this.freeWidth();
    return w - free + free / 2;
  }

  /** The aspect ratio fits use: the free width's (freeWidth). */
  fitAspect(): number {
    return this.freeWidth() / Math.max(1, this.container.clientHeight);
  }

  /** The CSS pixels at the view's left that the tree panel covers: fits leave them out. */
  setCovered(px: number): void {
    if (px === this.covered) return;
    this.covered = px;
    this.resize();
  }

  /**
   * The projection shifted: by half what the tree panel covers, so the camera's axis (where the orbit centre is drawn)
   * is at the free width's centre and a fitted model sits centred beside it; and by the pan, in the view's plane
   * (panning slides the view, the orbit centre staying where it is on the model). Again before each frame and pick, as
   * the pan is in millimetres and the zoom changes how many pixels that is.
   */
  private shift(): void {
    const w = Math.max(1, this.container.clientWidth), h = Math.max(1, this.container.clientHeight);
    const mmPerPixel = (this.camera.top - this.camera.bottom) / this.camera.zoom / h;
    const x = w / 2 - this.freeCentre() - this.pan.x / mmPerPixel, y = this.pan.y / mmPerPixel;
    const v = this.camera.view;
    if (x === 0 && y === 0) {
      if (v?.enabled) this.camera.clearViewOffset();
    } else if (!v?.enabled || v.offsetX !== x || v.offsetY !== y || v.fullWidth !== w || v.fullHeight !== h) {
      this.camera.setViewOffset(w, h, x, y, w, h);
    }
  }

  /**
   * Pans by a drag of `dx`, `dy` CSS pixels (right, down): the view follows the pointer one to one, whatever the zoom
   * (TrackballControls' own pan scaled by the camera's distance, which an orthographic view doesn't show: after zoom
   * selected, a crawl), and the orbit centre stays where it is on the model.
   */
  private panBy(dx: number, dy: number): void {
    const mmPerPixel = (this.camera.top - this.camera.bottom) / this.camera.zoom /
      Math.max(1, this.container.clientHeight);
    this.pan.x += dx * mmPerPixel;
    this.pan.y -= dy * mmPerPixel;
    this.shift();
    this.changed = true;
  }

  /**
   * Zooms by `factor` (the view's height times it) at the zoom's anchor, the line of sight through it staying under it:
   * when the gesture begins, the orbit centre moves onto that line where something's drawn there (centreAt), the view
   * unchanged; without an anchor, about the orbit centre where it's drawn.
   */
  private zoomAt(factor: number, min = 0, max = Infinity): void {
    const a = this.zoomAnchor;
    if (a?.fresh) {
      a.fresh = false;
      this.centreAt(a.x, a.y);
    }
    const c = this.camera, mmBefore = this.pixelSize(), before = c.zoom;
    c.zoom = Math.min(max, Math.max(min, before / factor));
    // Screen distances from the anchor scale by k; the pan (where the orbit centre is drawn, from the free width's
    // centre, in pixels: right and up) with them, about the anchor.
    const k = c.zoom / before, panPx = this.pan.clone().divideScalar(mmBefore);
    const r = this.renderer.domElement.getBoundingClientRect();
    const anchor = a ? new THREE.Vector2(a.x - (r.left + this.freeCentre()), -(a.y - (r.top + r.height / 2)))
      : panPx.clone();
    this.pan.copy(anchor.addScaledVector(panPx.sub(anchor), k)).multiplyScalar(mmBefore / k);
    c.updateProjectionMatrix();
    this.shift();
    this.changed = true;
  }

  /**
   * Moves the orbit centre onto the line of sight through a point of the view (client pixels), leaving the view as it
   * is: the nearest of what's drawn along it (hitsAlong; first midway between the nearest and the farthest), or with
   * nothing there, the orbit centre left where it is.
   */
  centreAt(clientX: number, clientY: number): boolean {
    const r = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2((clientX - r.left) / r.width * 2 - 1, -((clientY - r.top) / r.height * 2 - 1));
    this.display.updateWorldMatrix(true, true);
    this.shift();
    clipTo(this.camera, this.bounds);
    const { hits } = hitsAlong(this.camera, this.display, ndc, this.pixelSize(), this.clipped,
      (q) => this.sections.capHits(q));
    if (hits.length) this.orbitAbout(hits[0]!.point);
    return hits.length > 0;
  }

  /**
   * The orbit centre onto the nearest of what's drawn under the mouse (centreAt), the view as it is, nothing selected
   * or zoomed (the c key: a click selects, a right-click or a trackpad's long press opens the menu, and a middle
   * button may be missing). Told to the controls' `end` listeners (the recorder's camera event), as a drag's end is.
   * False with the mouse elsewhere, over the gnomon, or nothing drawn there.
   */
  centreUnderMouse(): boolean {
    const at = this.mouseAt;
    if (!at || this.gnomonTarget(at.x, at.y) || !this.centreAt(at.x, at.y)) return false;
    this.controls.dispatchEvent({ type: 'end' });
    return true;
  }

  /**
   * Makes a world point the orbit centre, leaving the view as it is: the camera moved with the target, the pan keeping
   * the point drawn where it is (zooming at the cursor; a pick).
   */
  orbitAbout(point: THREE.Vector3): void {
    this.flight = undefined;
    this.shift();
    this.camera.updateMatrixWorld();
    const r = this.renderer.domElement.getBoundingClientRect(), q = point.clone().project(this.camera);
    const [x, y] = [r.left + (q.x + 1) / 2 * r.width, r.top + (1 - q.y) / 2 * r.height];
    const back = new THREE.Vector3().subVectors(this.camera.position, this.controls.target);
    this.controls.target.copy(point);
    this.camera.position.copy(point).add(back);
    const mmPerPixel = this.pixelSize();
    this.pan.set((x - (r.left + this.freeCentre())) * mmPerPixel, -(y - (r.top + r.height / 2)) * mmPerPixel);
    this.shift();
    this.redraw();
  }

  private resize(): void {
    this.renderer.setSize(this.container.clientWidth, this.container.clientHeight);
    this.composer.setSize(this.container.clientWidth, this.container.clientHeight, this.renderer.getPixelRatio());
    setAspect(this.camera, this.aspect());
    this.shift();
    this.controls.handleResize();
    this.frames.request();
  }

  /** `gnomon`: the axes too, if shown (not in pictures of the model alone). */
  private draw(gnomon = true): boolean {
    this.drawing = true;
    try {
      return this.drawNow(gnomon);
    } finally {
      this.drawing = false;
    }
  }

  private drawNow(gnomon: boolean): boolean {
    this.changed = false;
    this.idFresh = false;
    if (this.transparencyStale) {
      this.transparencyStale = false;
      let any = false;
      this.display.traverse((o) => {
        const m = (o as THREE.Mesh).material;
        // (Not the vertices' dots: vertex-points.ts.)
        if (!any && m) any = (Array.isArray(m) ? m : [m]).some((x) => x.transparent && x.visible && !x.userData.dots);
      });
      this.composer.setTransparent(any);
    }
    let flying = false;
    // The flight this frame shows, for the gnomon's labels (which blend to the destination's places as it goes).
    const flight = this.flight;
    let progress = 0;
    if (flight) {
      // The leg under way, how far along it, and how far the turning legs have come (the gnomon's progress).
      let t = performance.now() - flight.start, turned = 0, turning = 0;
      for (const l of flight.legs) if (l.turns) turning += l.ms;
      let camera = flight.to;
      for (const l of flight.legs) {
        if (t < l.ms) {
          const e = smoothstep(t / l.ms);
          camera = l.at(e);
          if (l.turns) turned += e * l.ms;
          flying = true;
          break;
        }
        t -= l.ms;
        if (l.turns) turned += l.ms;
      }
      progress = turning ? turned / turning : 1;
      this.place(camera);
      if (!flying) this.flight = undefined;
    }
    this.controls.update();
    this.shift();
    clipTo(this.camera, this.bounds);
    const deflection = meshDeflections(deflectionsOf(this.settings)).linearDeflection;
    depthBias.value = biasFor(EDGE_BIAS_PIXELS, this.pixelSize(), deflection);
    dotBias.value = biasFor(this.render.depthOffset, this.pixelSize(), deflection);
    this.sections.update(this.root ? this.display : undefined, () => this.nodes?.nodes.flatMap((n) =>
      n.kind === 'part' && n.object ? [n.object] : []) ?? []);
    const fat = this.render.edges && this.render.edgeStyle === 'fat';
    const tri = this.render.triangleEdges !== 'off' || this.triangleEdgesOverridden;
    if ((tri || fat) && this.root) this.display.updateWorldMatrix(true, true);
    this.triangleEdges.update(this.root ? this.display : undefined, this.render.triangleEdges,
      this.triangleEdgesOverridden);
    this.fatEdges.update(this.root ? this.display : undefined, fat, this.render.edgeWidth);
    const ratio = this.renderer.getPixelRatio();
    setDotSize(vertexDiameter(this.render.edgeStyle, this.render.edgeWidth, ratio), ratio);
    // The vertices' dots (a selected one's highlight is on the default layer: shown whatever this is).
    if (this.render.vertices) this.camera.layers.enable(VERTICES);
    else this.camera.layers.disable(VERTICES);
    // The ids, when the pointer's over the view or a silhouette wants their depth; then what the pointer's over.
    const buffer = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    this.idPass.setSize(buffer.x, buffer.y);
    this.highlights.setSize(buffer.x, buffer.y, ratio, this.render.highlightWidth,
      (fat ? this.render.edgeWidth : 1) + 2);
    if (this.root && (this.hoverAt || this.highlights.outlined)) this.renderIds();
    if (this.hoverAt && this.idFresh) this.resolveHover();
    this.highlights.update(this.renderer, this.camera, this.idFresh ? this.idPass.target : undefined,
      this.idFresh ? this.idPass.ids.idsOf(this.highlights.outlinePieces) : [], (m) => this.pointPixels(m));
    if (this.alertsStale) this.makeAlerts();
    for (const marks of [this.alerts, this.nodeAlerts]) {
      marks.setWidth(fat ? this.render.edgeWidth : 1);
      marks.update();
    }
    // Fat edges drawn instead of the thin ones, which stay shown (to the camera's layers, which picking follows) for
    // picking.
    if (fat) this.camera.layers.disable(EDGES);
    try {
      this.showGhosts();
      this.composer.render();
    } finally {
      if (fat) this.camera.layers.enable(EDGES);
    }
    const box = gnomon && this.showGnomon && this.root ? this.gnomonViewport() : undefined;
    // (Antialiased as the view is: Rendering's SMAA.)
    if (box) this.gnomon.draw(this.renderer, this.camera, box, this.scene.background as THREE.Color, {
      now: performance.now(), ...(flight ? { flight: { id: flight, to: flight.turn, s: progress } } : {}) },
    this.render.smaa);
    // (A picture without it keeps the last drawn layout's targets: the screen still shows it.)
    if (gnomon) this.gnomonDrawn = box;
    // (Labels still gliding to their places want frames too.)
    return this.interacting || this.changed || flying || (box !== undefined && this.gnomon.moving);
  }

  /** Where `gnomonBox` is over the canvas, as setViewport takes it (CSS pixels from its bottom left); none hidden. */
  private gnomonViewport(): { x: number; y: number; width: number; height: number } | undefined {
    const b = this.gnomonBox?.getBoundingClientRect();
    if (!b || b.width <= 0) return undefined;
    const c = this.renderer.domElement.getBoundingClientRect();
    return { x: b.left - c.left, y: c.bottom - b.bottom, width: b.width, height: b.height };
  }

  /** The view's back (towards the viewer), a unit, in the world. */
  private back(): THREE.Vector3 {
    return this.camera.getWorldDirection(new THREE.Vector3()).negate();
  }

  /**
   * What of the gnomon is at a point (client pixels) as last drawn: a label, or the origin's box (iso); `touch`, a
   * finger's tap, which reaches further.
   */
  gnomonTarget(clientX: number, clientY: number, touch = false): GnomonTarget | undefined {
    const p = this.gnomonPoint(clientX, clientY);
    return p && this.gnomon.hit(p.x, p.y, touch);
  }

  /** A point (client pixels) in the gnomon's box as last drawn (CSS pixels from its lower left); none drawn, none. */
  private gnomonPoint(clientX: number, clientY: number): { x: number; y: number } | undefined {
    const box = this.gnomonDrawn;
    if (!box) return undefined;
    const c = this.renderer.domElement.getBoundingClientRect();
    return { x: clientX - c.left - box.x, y: c.bottom - clientY - box.y };
  }

  /**
   * Where the mouse is (client pixels) for the view cube's highlight (Gnomon.pointer); none, gone. Drawn again when
   * what it highlights changes.
   */
  private gnomonPointer(clientX?: number, clientY?: number): void {
    const p = clientX === undefined ? undefined : this.gnomonPoint(clientX, clientY!);
    this.gnomon.pointer = p;
    const t = p && this.gnomon.hit(p.x, p.y);
    if ((typeof t === 'object' ? t.cube.join() : '') !== (this.gnomon.lit?.join() ?? '')) this.redraw();
  }

  /**
   * The view a click on the gnomon asks for: along the axis clicked, that axis pointing at the viewer (away if it
   * already does), or from the origin's box Iso (top, front, right); undefined if the view is that already (iso) or
   * there's none.
   */
  gnomonView(target: GnomonTarget): ViewName | undefined {
    if (typeof target === 'object') return this.gnomon.cubeView(target.cube);
    if (target !== 'iso') return axisView('xyz'.indexOf(target), this.gnomon.axesInWorld, this.back());
    const iso: ViewName = 'isoFrontRight';
    const to = viewCamera(this.cameraState(), iso, this.gnomon.axesInWorld);
    const turn = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(
      new THREE.Vector3().fromArray(to.position), new THREE.Vector3().fromArray(to.target),
      new THREE.Vector3().fromArray(to.up)));
    return sameTurn(turn, this.camera.quaternion) ? undefined : iso;
  }

  /**
   * Shows the view cube's tooltip for a face's or a corner's view near a point (client pixels): the view's name and its
   * key, the key as the controls show theirs (.cv-key); no view, hidden.
   */
  private cubeTip(view?: ViewName, x = 0, y = 0): void {
    const i = view === undefined ? -1 : AXIS_VIEWS.findIndex((v) => v.view === view);
    if (i < 0) {
      if (this.tip) this.tip.hidden = true;
      return;
    }
    if (!this.tip) {
      this.tip = Object.assign(document.createElement('div'), { className: 'cv-tip', hidden: true });
      this.tip.setAttribute('role', 'tooltip');
      document.body.append(this.tip);
    }
    const t = this.tip;
    t.textContent = AXIS_VIEWS[i]!.name;
    t.append(Object.assign(document.createElement('span'), { className: 'cv-key',
      textContent: AXIS_VIEWS[i]!.key }));
    t.hidden = false;
    // (Above and right of the pointer, kept in the window.)
    const r = t.getBoundingClientRect();
    t.style.left = `${Math.max(0, Math.min(x + 12, innerWidth - r.width))}px`;
    t.style.top = `${Math.max(0, y - r.height - 8)}px`;
  }

  /**
   * The ghosts drawn while something is revealed (model.ts's Reveal): the model's twins in the scene (scene-graph.ts),
   * at Reveal alpha, and RevealPass in the composer; else neither.
   */
  private showGhosts(): void {
    const twins = this.graph?.twins;
    if (twins !== this.twinsShown) {
      if (this.twinsShown) this.scene.remove(this.twinsShown);
      if (twins) this.scene.add(twins);
      this.twinsShown = twins;
    }
    this.graph?.setRevealAlpha(this.render.revealAlpha);
    this.composer.setReveal(this.nodes?.revealing ? this.revealPass : undefined);
  }

  /** Applies rendering settings (shininess and specular to every Phong face in the model, the lights, the caps). */
  setRender(s: RenderSettings): void {
    this.render = { ...s };
    this.composer.set(this.render);
    this.ambient.intensity = s.ambient;
    this.headlight.intensity = s.light;
    this.sections.setStyle(s.capStyle);
    this.sections.setHatchWidth(s.hatchWidth);
    this.highlights.setColor(parseInt(s.highlightColor.slice(1), 16));
    this.gnomon.highlight.setHex(parseInt(s.highlightColor.slice(1), 16));
    this.alerts.setColor(parseInt(s.alertColor.slice(1), 16));
    this.nodeAlerts.setColor(parseInt(s.highlightColor.slice(1), 16));
    this.display.traverse((o) => {
      const m = (o as THREE.Mesh).material;
      if ((o as THREE.Mesh).isMesh) for (const x of Array.isArray(m) ? m : [m]) {
        const p = x as THREE.MeshPhongMaterial;
        if (!p.isMeshPhongMaterial) continue;
        p.shininess = s.shininess;
        p.specular.setScalar(s.specular);
      }
    });
    this.redraw();
  }

  /** Applies section settings. */
  setSections(s: SectionSettings): void {
    this.sections.set(s);
    this.redraw();
  }

  /** The model's drawn meshes changed (hidden or shown): the caps follow at the next draw. */
  drawnChanged(): void {
    this.sections.invalidate();
    this.redraw();
  }

  /** Materials changed (opacity set): transparency looked for again, fat edges' colours follow at the next draw. */
  materialsChanged(): void {
    this.transparencyStale = true;
    this.drawnChanged();
  }

  /** Whether some node's appearance override sets triangle edges (NodeModel.hasTriangleEdges), kept per change. */
  private triangleEdgesOverridden = false;

  /** The appearance overrides changed (model.ts): drawn, materials and triangle edges again. */
  appearanceChanged(): void {
    this.triangleEdgesOverridden = this.nodes?.hasTriangleEdges() ?? false;
    this.triangleEdges.invalidate();
    this.materialsChanged();
  }

  /** The world box of the whole model, hidden parts included (for the planes' ranges). */
  modelBox(): THREE.Box3 {
    this.display.updateWorldMatrix(true, true);
    return new THREE.Box3().setFromObject(this.display);
  }

  /** Empties the tessellation cache (IndexedDB, the model worker's, whose next load opens it afresh). */
  async clearCache(): Promise<void> {
    this.cancelRun();
    await clearCache();
  }

  /** Redraws soon (after any change to the scene). */
  private theme: Theme = 'dark';
  private background: number | undefined;

  /** The view's background for a theme (theme.ts). */
  setTheme(theme: Theme): void {
    this.theme = theme;
    this.applyBackground();
  }

  /** A background of the view's own, whatever the theme (`kerne-gui shot --background`), or undefined: the theme's. */
  setBackground(color: number | undefined): void {
    this.background = color;
    this.applyBackground();
  }

  private applyBackground(): void {
    (this.scene.background as THREE.Color).setHex(this.background ?? VIEW_BACKGROUNDS[this.theme]);
    this.redraw();
  }

  /** Something drawn changed: a frame soon, and the ids drawn again before a pick. */
  redraw(): void {
    this.idFresh = false;
    this.frames.request();
  }

  /** A points material's dots' size in device pixels, as drawn (vertices' dots, or a file's points). */
  private pointPixels(m: THREE.Material): number {
    if (m.userData.dots) return dotPixels(m as DiscMaterial);
    return ((m as THREE.PointsMaterial).size ?? 1) * this.renderer.getPixelRatio();
  }

  /** Draws the ids of what the camera shows now (pick-ids.ts). */
  private renderIds(): void {
    this.idPass.render(this.renderer, this.scene, this.camera, this.camera.layers.mask, this.root ? this.display
      : undefined, [this.fatEdges.group, this.triangleEdges.group, this.highlights.group, this.alerts.group,
        this.nodeAlerts.group],
      (m) => this.pointPixels(m));
    this.idCamera.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    this.idFresh = true;
  }

  /** Whether the id pass holds the view as the camera has it now. */
  private idsCurrent(): boolean {
    if (!this.idFresh) return false;
    this.camera.updateMatrixWorld();
    const now = new THREE.Matrix4().multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    return now.equals(this.idCamera);
  }

  /**
   * What's drawn at a point of the page (client pixels), by the id pass (drawn if it doesn't hold the view as it is):
   * the ids within reach of it, chosen (pick-ids.ts's choose).
   */
  private targetAt(clientX: number, clientY: number): IdTarget | undefined {
    const c = this.renderer.domElement.getBoundingClientRect();
    if (!c.width || !c.height) return undefined;
    const k = this.idPass.target.width / c.width;
    const x = Math.floor((clientX - c.left) * k), y = Math.floor((c.bottom - clientY) * k);
    const reach = PICK_PIXELS * k, r = Math.ceil(reach);
    if (x < 0 || y < 0 || x >= this.idPass.target.width || y >= this.idPass.target.height) return undefined;
    const read = (t: THREE.WebGLRenderTarget) => this.idPass.readWindow(this.renderer, t, x - r, y - r, 2 * r + 1,
      2 * r + 1);
    const ids = this.idPass.ids;
    const id = choose(read(this.idPass.target), read(this.idPass.lines), reach, (i) => ids.resolve(i));
    return id ? ids.resolve(id) : undefined;
  }

  /** A target's pick at a point of the page: where the ray there meets it (on a cap: the cap's plane). */
  private pickOf(t: IdTarget, clientX: number, clientY: number): Pick {
    const r = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2((clientX - r.left) / r.width * 2 - 1, -((clientY - r.top) / r.height * 2 - 1));
    const ray = viewRay(this.camera, ndc).clone();
    if (t.cap) {
      const hits = this.sections.capHits(ray).sort((a, b) => a.distance - b.distance);
      const h = hits.find((x) => x.object === t.placement) ?? hits[0];
      if (h) return { object: t.placement, point: h.point, distance: h.distance, cap: h.cap };
    }
    return pickOfTarget(t, ray) ?? { object: t.object, point: ray.origin.clone(), distance: 0 };
  }

  /** The pointer moved over the view: what it's over is found at the next animation frame. */
  private hoverSoon(): void {
    if (this.hoverQueued) return;
    this.hoverQueued = true;
    requestAnimationFrame(() => {
      this.hoverQueued = false;
      if (!this.hoverAt) return;
      // (A frame to draw them, if the ids are another view's: the frame finds it.)
      if (this.idsCurrent()) this.resolveHover();
      else this.redraw();
    });
  }

  /** What the pointer's over now, from the id pass; onHover told if it changed. */
  private resolveHover(): void {
    const at = this.hoverAt;
    const t = at && !this.interacting && !this.gnomonTarget(at.x, at.y) ? this.targetAt(at.x, at.y) : undefined;
    const key = t ? `${t.object.id}:${t.face ?? ''}:${t.item ?? ''}:${t.cap ? 'cap' : ''}` : '';
    if (key === this.hovered) return;
    this.hovered = key;
    this.onHover?.(t && at ? this.pickOf(t, at.x, at.y) : undefined);
  }

  /** The pointer's gone from the view (or pressed): nothing is under it. */
  private leaveHover(): void {
    this.hoverAt = undefined;
    if (!this.hovered) return;
    this.hovered = '';
    this.onHover?.(undefined);
  }

  /** Highlights these (outline.ts), in place of the last; none: nothing. */
  /** Alerts these nodes (in place of the last), in the highlight's colour (`nodeAlerts`). */
  alertNodes(ids: readonly number[]): void {
    this.alerted = [...ids];
    this.alertsStale = true;
    this.redraw();
  }

  /**
   * The alerts made again: every failed face's outline and every part's mesh edges at a defect in error (`alerts`), and
   * the alerted nodes' pieces (selection.ts; `nodeAlerts`).
   */
  private makeAlerts(): void {
    this.alertsStale = false;
    const pieces: Piece[] = [];
    this.root?.traverse((o) => {
      if (o.userData.outlineFace !== undefined || o.userData.defectEdges) {
        pieces.push({ object: o as THREE.LineSegments });
      }
    });
    const graph = this.graph, nodes = this.nodes;
    const edgesOf = (part: number, face: number) => {
      const d = graph?.modelOf(part);
      return d ? faceEdges(d, face) : [];
    };
    this.alerts.set(pieces);
    this.nodeAlerts.set(nodes ? this.alerted.flatMap((id) => alertForNode(nodes, id, edgesOf)) : []);
  }

  setHighlight(h: Highlight | undefined): void {
    this.highlights.set(h ?? { outline: [], marks: [] });
    if (!this.drawing) this.redraw();
  }

  /**
   * Replaces the model with the source's; for STEP, resolves once every part is meshed (or has failed). `keep`: the
   * same model again (meshed again), so the camera stays where it is.
   */
  async load(src: Source, opts: { keep?: boolean } = {}): Promise<void> {
    const format = formatOf(src.name);
    if (!format) throw new Error(`unknown format: ${src.name}`);
    const gen = ++this.generation;
    if (this.meshing) {
      // Stop the last load's meshing (wherever it runs), and end its events.
      this.cancelRun();
      this.meshing = false;
      this.abortLoad?.();
    }
    return this.loadModel(src, format, gen, !!opts.keep && !!this.model);
  }

  private show(root: THREE.Object3D, model: ModelInfo, looks: Looks | undefined, keep: boolean): void {
    this.clear();
    this.setHighlight(undefined);
    this.alerted = [];
    this.hovered = '';
    this.root = root;
    this.nodes = new NodeModel(root, looks);
    this.nodes.loadingParts = () => ({ parts: this.pending, healing: this.unhealed, version: this.pendingVersion });
    this.triangleEdgesOverridden = false;
    this.display.add(root);
    this.model = model;
    this.moved = keep;
    // A new model's view starts from the default pose, iso about the origin, which the fit while loading then centres
    // and zooms; meshing the same model again keeps the view.
    if (!keep) {
      this.flight = undefined;
      this.controls.target.set(0, 0, 0);
      this.camera.up.set(...VIEWS.iso.up);
      this.camera.position.set(...VIEWS.iso.dir).normalize();
      this.camera.lookAt(this.controls.target);
    }
    this.fit.start();
    this.triangleEdges.invalidate();
    this.fatEdges.invalidate();
    this.alertsStale = true;
    this.transparencyStale = true;
    this.sections.invalidate();
    this.onModel?.(this.nodes);
  }

  /**
   * A load's (or a mesh again's) events, from the model worker; they end with 'done', an error, or a newer load
   * (`abortLoad`).
   */
  private events(gen: number, msg: ToModelWorker, transfer: Transferable[] = []): AsyncIterable<ModelEvent> {
    const queue: ModelEvent[] = [];
    let wake: (() => void) | undefined;
    let error: Error | undefined;
    const push = (e: ModelEvent) => { queue.push(e); wake?.(); };
    const fail = (e: Error) => { error = e; wake?.(); };
    this.abortLoad = () => wake?.();
    this.loadListeners.set(gen, (m) => (m.type === 'error' ? fail(new Error(m.message)) : push(m)));
    // (After waitBeforeMeshing's promise, while there's one.)
    const post = () => this.modelWorker().postMessage(msg, transfer);
    if (this.meshGate) void this.meshGate.then(post);
    else post();
    const listeners = this.loadListeners;
    const latest = () => gen === this.generation;
    return { async *[Symbol.asyncIterator]() {
      try {
        for (;;) {
          while (queue.length) {
            const e = queue.shift()!;
            yield e;
            if (e.type === 'done') return;
          }
          if (error) throw error;
          if (!latest()) return;
          await new Promise<void>((r) => { wake = r; });
          wake = undefined;
        }
      } finally {
        listeners.delete(gen);
      }
    } };
  }

  /**
   * Which scene graph each load's (or Mesh again's) models go to, by its number, and models that came before the page
   * knew (a load's scene event still being shown). A part's model is taken as its mesh event arrives, whether or not
   * its run is still the latest: the worker gave it up, so one dropped (a Mesh again cancelled by another) would be
   * lost, and the next Mesh again would find it missing.
   */
  private readonly modelsTo = new Map<number, SceneGraph>();
  private readonly modelsEarly = new Map<number, [number, PartModel][]>();

  /** Cancels sent to the model worker and not yet taken, by number. */
  private readonly cancels = new Map<number, () => void>();
  private cancelCount = 0;
  /**
   * Settles once the model worker has taken the last cancel (or after CANCEL_WAIT_MS): the models the cancelled run
   * handed over have all come by then (the worker's messages keep their order), and no more will. What lends the
   * models back waits for it: one lent before would leave those still on their way out.
   */
  private quiet: Promise<void> = Promise.resolve();

  /** Stops the model worker's meshing (a load's or Mesh again's), its models' handing over with it. */
  private cancelRun(): void {
    if (!this.worker) return;
    const id = ++this.cancelCount;
    this.worker.postMessage({ type: 'cancel', id } satisfies ToModelWorker);
    this.quiet = new Promise<void>((r) => {
      const end = () => { this.cancels.delete(id); r(); };
      this.cancels.set(id, end);
      setTimeout(end, CANCEL_WAIT_MS);
    });
  }

  /** A load's (or Mesh again's) models go to `graph`: those already come, and those to come. */
  private modelsFor(gen: number, graph: SceneGraph): void {
    this.modelsTo.set(gen, graph);
    for (const [part, b] of this.modelsEarly.get(gen) ?? []) graph.holdModel(part, b);
    this.modelsEarly.delete(gen);
  }

  /** Exports waiting for the model worker's answer, by their number. */
  private readonly exports = new Map<number, (m: Extract<FromModelWorker, { type: 'exported' | 'export-error' }>)
    => void>();
  private exportCount = 0;
  /** Each export's last beat from the worker (performance.now). */
  private readonly beats = new Map<number, number>();
  /**
   * How long an export may go without a beat before the worker is taken for lost (ms): longer than the longest
   * stretch the exporters run without yielding (measured: docs/dev-notes.md).
   */
  exportSilenceMs = EXPORT_SILENCE_MS;
  /** The longest silence between beats of the last export (ms), for measuring. */
  lastExportSilence = 0;

  /**
   * The model exported by the model worker (export-model.ts), as it was imported and meshed: the files' pieces. The
   * worker handed its meshes' buffers to the page as they came (no copies), so the page lends them back for the export
   * (also the worker keeping copies, or the page copying them over), and they come back with the files: meanwhile the
   * page has no meshes on the CPU (picking, caps and the like would find none), so the caller blocks the page
   * (showBusy). Rejects when nothing's loaded there, or the exporter fails; the meshes come back either way.
   */
  async exportModel(request: ExportRequest): Promise<Exported> {
    // (A cancelled run's models all come first, as for Mesh again.)
    await this.quiet;
    return this.exportNow(request);
  }

  private exportNow(request: ExportRequest): Promise<Exported> {
    const id = ++this.exportCount;
    const graph = this.graph;
    const meshes = [...graph?.meshes ?? []];
    // (The B-rep models too, for STEP's exact geometry: handed back with the answer.)
    const models = graph?.lendModels() ?? [];
    const buffers = [...new Set(meshes.flatMap(([, m]) => MESH_ARRAYS.flatMap((k) => {
      const a = m[k] as ArrayBufferView | undefined;
      return a && a.buffer instanceof ArrayBuffer && a.buffer.byteLength ? [a.buffer] : [];
    })))];
    return new Promise((resolve, reject) => {
      this.beats.set(id, performance.now());
      this.lastExportSilence = 0;
      // The watchdog: no beat for exportSilenceMs, the worker's lost (it died, or hangs), the meshes with it.
      const watch = setInterval(() => {
        const silence = performance.now() - (this.beats.get(id) ?? 0);
        if (silence <= this.exportSilenceMs) return;
        end();
        this.loseWorker();
        reject(new WorkerLost(`the model worker stopped (nothing from it for ${Math.round(silence / 1000)} s)`));
      }, 250);
      const end = () => {
        clearInterval(watch);
        this.exports.delete(id);
        this.beats.delete(id);
      };
      const worker = this.modelWorker();
      this.exports.set(id, (m) => {
        this.beat(id);
        end();
        for (const [part, b] of m.models) if (graph?.holdModel(part, b).length) this.modelChanged(graph, part);
        if (m.meshes.length || !meshes.length) this.takeBack(meshes, m.meshes);
        else {
          // (Answered without the meshes: an error the worker didn't catch. They're lost with it.)
          this.loseWorker();
          return reject(new WorkerLost(m.type === 'export-error' ? m.message : 'the meshes didn\'t come back'));
        }
        if (m.type === 'exported') resolve(m.result);
        else reject(new Error(m.message));
      });
      worker.postMessage({ type: 'export', id, request, meshes, models } satisfies ToModelWorker,
        [...buffers, ...models.flatMap(([, b]) => partModelBuffers(b))]);
    });
  }

  /** A beat of an export (its answer counts as one), the longest silence between them kept. */
  private beat(id: number): void {
    const now = performance.now(), last = this.beats.get(id);
    if (last === undefined) return;
    this.lastExportSilence = Math.max(this.lastExportSilence, now - last);
    this.beats.set(id, now);
  }

  /** The model worker given up on (lost in an export: Viewer.exportModel): stopped; the next load starts another. */
  private loseWorker(): void {
    this.worker?.terminate();
    this.worker = undefined;
    for (const [id, l] of [...this.exports]) l({ type: 'export-error', id, message: 'the model worker stopped',
      meshes: [], models: [] });
  }

  /**
   * The lent meshes back: their arrays (new ones, on the buffers the worker returns) in place of the detached ones,
   * in the meshes themselves and in every three.js attribute that held them.
   */
  private takeBack(lent: [number, Mesh][], back: [number, Mesh][]): void {
    const now = new Map<unknown, ArrayLike<number>>();
    const returned = new Map(back);
    for (const [part, mesh] of lent) {
      const r = returned.get(part);
      if (!r) continue;
      for (const k of MESH_ARRAYS) {
        if (mesh[k] && r[k]) now.set(mesh[k], r[k] as ArrayLike<number>);
        (mesh as unknown as Record<string, unknown>)[k] = r[k];
      }
    }
    const swap = (a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | null | undefined) => {
      if (!a || !(a instanceof THREE.BufferAttribute)) return;
      const n = now.get(a.array);
      if (n) a.array = n as typeof a.array;
    };
    this.scene.traverse((o) => {
      const g = (o as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
      if (!g?.attributes) return;
      for (const a of Object.values(g.attributes)) swap(a as THREE.BufferAttribute);
      swap(g.index);
    });
    // (Geometries no object holds now: a part's other colourings, kept for reuse.)
    this.graph?.forEachGeometry((g) => {
      for (const a of Object.values(g.attributes)) swap(a as THREE.BufferAttribute);
      swap(g.index);
    });
  }

  /** A part's vertices' dots changed (its model handed over after its mesh): its detail is stale. */
  private modelChanged(graph: SceneGraph, part: number): void {
    if (graph !== this.graph) return;
    for (const p of graph.placements.get(part) ?? []) this.nodes?.invalidate(p.group);
    this.alertsStale = true;
    this.onMeshes?.();
    this.redraw();
  }

  /**
   * How edges are detected from the triangles of meshes without edges of their own, as every load and Mesh again
   * finds them (Mesh edge detection..., remembered in the browser: ui.ts).
   */
  edgeDetection: EdgeDetection = { ...DEFAULT_DETECTION };
  /** The edge worker (edge-worker.ts), started when first asked; its requests waiting, by id. */
  private edgeWorker?: Worker;
  private readonly edgeRequests = new Map<number, (a: EdgeAnswer) => void>();
  private edgeIds = 0;
  /** Counts detectEdges' runs, so a later one (or another model) stops the last. */
  private edgeRun = 0;

  /** A mesh's edges detected in the edge worker (copies of its positions and indices go). */
  private edgesIn(mesh: Mesh, d: EdgeDetection): Promise<Float32Array> {
    if (!this.edgeWorker) {
      const w = new Worker(new URL('./edge-worker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (e: MessageEvent<EdgeAnswer>) => {
        const f = this.edgeRequests.get(e.data.id);
        this.edgeRequests.delete(e.data.id);
        f?.(e.data);
      };
      this.edgeWorker = w;
    }
    const id = ++this.edgeIds;
    const req: EdgeRequest = { id, positions: mesh.positions.slice(), indices: mesh.indices.slice(),
      detection: { ...d } };
    return new Promise((resolve, reject) => {
      this.edgeRequests.set(id, (a) => a.positions ? resolve(a.positions) : reject(new Error(a.error ?? 'failed')));
      this.edgeWorker!.postMessage(req, [req.positions.buffer as ArrayBuffer, req.indices.buffer as ArrayBuffer]);
    });
  }

  /**
   * Edges detected again from the triangles of these parts (scene indices; every part with triangles if none given)
   * as `d` says, in the edge worker, part by part: each part's in place of any detected before, beside its B-rep
   * edges (the tree's detected mesh edges). `onProgress` after each part. Stops (`stopped`) once another run starts
   * or another model is shown; a part meshed again meanwhile is skipped (its new mesh's edges are as it came).
   */
  async detectEdges(parts: readonly number[] | undefined, d: EdgeDetection,
    onProgress?: (done: number, total: number) => void): Promise<{ parts: number; segments: number;
      stopped?: boolean }> {
    const graph = this.graph;
    const run = ++this.edgeRun;
    if (!graph) return { parts: 0, segments: 0 };
    const list = [...new Set(parts ?? graph.meshes.keys())].filter((p) =>
      (graph.meshes.get(p)?.indices.length ?? 0) > 0 && graph.placements.has(p));
    let done = 0, segments = 0;
    for (const p of list) {
      const mesh = graph.meshes.get(p)!;
      const found = await this.edgesIn(mesh, d);
      if (run !== this.edgeRun || graph !== this.graph) return { parts: done, segments, stopped: true };
      if (graph.meshes.get(p) !== mesh) continue;
      graph.setFoundEdges(p, found);
      this.partChanged(graph, p);
      done++;
      segments += found.length / 6;
      onProgress?.(done, list.length);
      this.redraw();
    }
    return { parts: done, segments };
  }

  /** The model worker, started when first needed and kept for later files. */
  private modelWorker(): Worker {
    if (!this.worker) {
      const w = new Worker(new URL('./model-worker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (e: MessageEvent<FromModelWorker>) => {
        const m = e.data;
        if (m.type === 'beat') return this.beat(m.id);
        if (m.type === 'cancelled') return this.cancels.get(m.id)?.();
        if (m.type === 'exported' || m.type === 'export-error') return this.exports.get(m.id)?.(m);
        if (m.type === 'mesh') {
          const graph = this.modelsTo.get(m.load);
          const held: PartModel = { model: m.model, ...(m.analysis ? { analysis: m.analysis } : {}) };
          if (graph?.holdModel(m.part, held).length) this.modelChanged(graph, m.part);
          else this.modelsEarly.set(m.load, [...this.modelsEarly.get(m.load) ?? [], [m.part, held]]);
        }
        this.loadListeners.get(m.load)?.(m);
      };
      w.onerror = (e) => {
        e.preventDefault();
        for (const l of this.loadListeners.values()) l({ type: 'error', message: e.message || 'the model worker '
          + 'failed', load: -1 });
        // (The lent meshes lost with it: the page's stay without their arrays, so a model should be loaded again.)
        for (const [id, l] of this.exports) l({ type: 'export-error', id, message: e.message || 'the model worker '
          + 'failed', meshes: [], models: [] });
      };
      this.worker = w;
    }
    return this.worker;
  }

  private async loadModel(src: Source, format: Format, gen: number, keep: boolean): Promise<void> {
    // (Another scene: the last's models, and any still coming, are dropped with it.)
    this.modelsTo.clear();
    this.modelsEarly.clear();
    const mb = src.size / 1e6;
    const importing = `${src.name}: importing${mb >= 1 ? ` ${Math.round(mb)} MB` : ''}`;
    // (Healing first, where the settings heal: its parts known once the scene comes.)
    this.healExpected = !!this.settings.heal;
    this.setUnhealed([]);
    this.setPhase('loading');
    this.onStatus?.(`${importing}...`);
    // Let the page show that first.
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
    if (gen !== this.generation) return;
    // The bytes go (transferred) to the worker, a .gltf's buffers with it; the source keeps none (read again when
    // needed: sources.ts's readAgain).
    const input = await modelInput(src, format);
    delete src.bytes;
    if (gen !== this.generation) return;
    // What it's meshed with: the settings now, which the model worker is given.
    const meshedWith = meshedWithOf(this.settings);
    let graph: SceneGraph | undefined;
    let model: ModelInfo | undefined;
    const edgesAdded = (part: number) => {
      for (const p of graph!.placements.get(part) ?? []) this.nodes?.invalidate(p.group);
      this.fatEdges.invalidate();
      this.alertsStale = true;
      this.onMeshes?.();
    };
    const added = (part: number, mesh: Mesh) => this.partChanged(graph!, part, mesh);
    // What the load is doing, always: meshing, finding edges, or read.
    const edges = { total: 0, done: 0 };
    const progress = () => {
      const p = model!.parts!;
      const meshing = p.total && p.done < p.total ? `meshed ${p.done} of ${p.total} parts${p.failed ? `, ${p.failed} ` +
        'failed' : ''}` : '';
      const finding = edges.done < edges.total ? `found edges for ${edges.done} of ${edges.total} parts` : '';
      this.onStatus?.(`${src.name}: ${[meshing, finding].filter(Boolean).join('; ') || (p.total ? `meshed ${p.done} ` +
        `of ${p.total} parts${p.failed ? `, ${p.failed} failed` : ''}` : 'read')}`);
    };
    let ended: Extract<ModelEvent, { type: 'done' }> | undefined;
    this.meshing = true;
    try {
      const msg: ToModelWorker = { type: 'load', load: gen, input, settings: { ...this.settings,
        capCeiling: capCeilingOf(this.device), handheld: this.device !== 'desktop' }, workers: workerCount(this.device),
        edges: { ...this.edgeDetection } };
      for await (const ev of this.events(gen, msg, [input.bytes.buffer as ArrayBuffer,
        ...Object.values(input.resources ?? {}).map((r) => r.buffer as ArrayBuffer)])) {
        if (gen !== this.generation) return;
        if (ev.type === 'healing' || ev.type === 'healed') {
          this.healed(ev);
          // (Said as healing begins: its progress comes only as parts are healed.)
          if (ev.type === 'healing' && ev.parts.length) {
            this.onStatus?.(`${src.name}: ${importPhase({ phase: 'healing', done: 0, total: ev.parts.length })}...`);
          }
          continue;
        }
        if (ev.type === 'importing') {
          // STEP's phases (a large file said only "importing" for seconds), and healing's after the scene.
          this.onStatus?.(ev.progress.phase === 'healing' && model ? `${src.name}: ${importPhase(ev.progress)}...`
            : `${importing}: ${importPhase(ev.progress)}...`);
          continue;
        }
        if (ev.type === 'scene') {
          const scene = ev.scene;
          graph = new SceneGraph(scene, src.name, this.render.shininess, this.render.specular);
          this.modelsFor(gen, graph);
          const brep = scene.parts.flatMap((p, i) => p.brep && graph!.placements.has(i) ? [i] : []);
          model = { name: src.name, format, properties: scene.properties,
            stretched: describeStretched(scene),
            parts: { total: brep.length, done: 0, failed: 0 },
            diagnostics: [...scene.diagnostics], meshedWith };
          // (Not told: the tree is new, drawn after, and nothing meshed has changed.)
          this.setPending(brep, false);
          if (this.healExpected) this.setUnhealed(brep, false);
          else if (brep.length) this.setPhase('meshing');
          this.show(graph.root, model, graph, keep);
          this.graph = graph;
          this.display.updateWorldMatrix(true, false);
          this.gnomon.set(scene.fileAxes, this.display.matrixWorld);
          // The model's sphere, the file's or the importer's estimate, fitted before any mesh is drawn.
          this.fit.start(scene.bounds);
          if (!this.fit.sphere.isEmpty()) this.bounds.copy(this.fit.sphere);
          // Parts with a level from the file (every part of a glTF or three.js file, STEP's tessellated geometry)
          // shown at once, the level for these settings (chooseLod); a B-rep part's until ours comes.
          edges.total = ev.edgeParts;
          const wanted = wantedOf(this.settings);
          // In slices of about 30 ms, the page drawing and answering in between (LMP1's 1,251 parts in one task took a
          // second), the status line counting.
          const parts = [...graph.placements.keys()];
          let slice = performance.now();
          for (const [k, i] of parts.entries()) {
            const lod = chooseLod(scene.parts[i]!, wanted);
            if (lod) {
              graph.addMesh(i, lod.mesh);
              added(i, lod.mesh);
            }
            if (performance.now() - slice > this.sliceMs && k + 1 < parts.length) {
              this.onStatus?.(`${src.name}: showing ${k + 1} of ${parts.length} parts`);
              this.redraw();
              await new Promise((r) => setTimeout(r, 0));
              if (gen !== this.generation) return;
              slice = performance.now();
            }
          }
          this.shown = gen;
          progress();
        } else if (ev.type === 'mesh') {
          const mesh = ev.mesh;
          model!.parts!.done++;
          const drawn = !!mesh && mesh.indices.length + (mesh.curvePositions?.length ?? 0) +
            (mesh.points?.length ?? 0) > 0;
          // A part that failed may still come with its faces' outlines (model-load.ts): shown, and counted failed,
          // unless the file's own tessellation of it is shown, which stays.
          // (Its measures, which the worker's scene gained in meshing, first: Details' areas.)
          if (ev.measures) graph!.scene.parts[ev.part]!.measures = ev.measures;
          if (mesh && (drawn || (mesh.faceOutlines?.length && !graph!.hasMesh(ev.part)))) {
            graph!.addMesh(ev.part, mesh);
            if (ev.foundEdges) graph!.setFoundEdges(ev.part, ev.foundEdges);
            added(ev.part, mesh);
          }
          if (!drawn) model!.parts!.failed++;
          this.partDone(ev.part);
          progress();
        } else if (ev.type === 'edges') {
          // Edges found for a level from the file (model-load.ts), after it was shown.
          if (graph!.setFoundEdges(ev.part, ev.positions).length) edgesAdded(ev.part);
          edges.done++;
          progress();
        } else {
          ended = ev;
          model?.diagnostics!.push(...ev.diagnostics);
          if (model && ev.meshing) model.meshing = ev.meshing;
          // Made again from the meshes alone: it may shrink, for the next zoom all (loading's zooms only go out).
        }
        this.redraw();
      }
    } finally {
      if (gen === this.generation) {
        this.meshing = false;
        this.setUnhealed([]);
        this.setPhase('loading');
        this.setPending([]);
      }
    }
    if (gen !== this.generation || !model) return;
    this.updateBounds();
    this.fit.end(ended?.bounds);
  }

  /** A part's mesh changed (`mesh` the new one, if any): what depends on it made again. */
  private partChanged(graph: SceneGraph, part: number, mesh?: Mesh): void {
    if (mesh) this.grow(graph, part, mesh);
    for (const p of graph.placements.get(part) ?? []) this.nodes?.invalidate(p.group);
    this.sections.invalidate();
    this.triangleEdges.invalidate();
    this.fatEdges.invalidate();
    this.alertsStale = true;
    this.transparencyStale = true;
    this.onMeshes?.();
  }

  /**
   * The model meshed again with the settings now, in place, from the model worker's scene (its B-rep models: no
   * import): each part keeps its mesh until its new one comes; one that fails is then shown as a load shows it (the
   * file's own level, else its faces' outlines, else nothing). The view stays. Resolves true once every part is meshed
   * or has failed (or a newer load replaced it); false, having done nothing, where it can't (no model shown whole):
   * load it again instead. Other healing heals the worker's models again in place (model-load.ts's healIn). Rejects if
   * the worker can't (it lost the model): load it again.
   */
  async meshAgain(): Promise<boolean> {
    const graph = this.graph, model = this.model;
    if (!graph || !model || !this.worker || this.shown !== this.generation) return false;
    const gen = ++this.generation;
    this.shown = gen;
    if (this.meshing) {
      this.cancelRun();
      this.meshing = false;
      this.abortLoad?.();
    }
    // (Every model the last run handed over come first: those it lends back are all there are.)
    await this.quiet;
    if (gen !== this.generation) return true;
    model.meshedWith = meshedWithOf(this.settings);
    const wanted = wantedOf(this.settings);
    const brep = graph.scene.parts.flatMap((p, i) => (p.brep && graph.placements.has(i) ? [i] : []));
    const parts = model.parts = { total: brep.length, done: 0, failed: 0 };
    // (Healing again only where the healing asked differs: told by the model worker if so.)
    this.healExpected = false;
    this.setUnhealed([], false);
    this.setPhase('meshing');
    this.setPending(brep);
    model.diagnostics = [...graph.scene.diagnostics];
    delete model.meshing;
    this.moved = true;
    const status = () => this.onStatus?.(`${model.name}: meshing again: meshed ${parts.done} of ${parts.total} parts`
      + (parts.failed ? `, ${parts.failed} failed` : ''));
    status();
    let ended: Extract<ModelEvent, { type: 'done' }> | undefined;
    this.meshing = true;
    try {
      // (The models the page holds lent back, each returned with its part's mesh.)
      this.modelsFor(gen, graph);
      const models = graph.lendModels();
      const msg: ToModelWorker = { type: 'remesh', load: gen, settings: { ...this.settings,
        capCeiling: capCeilingOf(this.device), handheld: this.device !== 'desktop' }, workers: workerCount(this.device),
        models, edges: { ...this.edgeDetection } };
      for await (const ev of this.events(gen, msg, models.flatMap(([, b]) => partModelBuffers(b)))) {
        if (gen !== this.generation) return true;
        if (ev.type === 'healing' || ev.type === 'healed') {
          this.healed(ev);
          if (ev.type === 'healing' && ev.parts.length) {
            this.onStatus?.(`${model.name}: meshing again: ${importPhase({ phase: 'healing', done: 0,
              total: ev.parts.length })}...`);
          }
        } else if (ev.type === 'importing') {
          // Healing again, with other settings.
          this.onStatus?.(`${model.name}: meshing again: ${importPhase(ev.progress)}...`);
        } else if (ev.type === 'mesh') {
          parts.done++;
          const mesh = ev.mesh, part = graph.scene.parts[ev.part]!;
          const drawn = !!mesh && mesh.indices.length + (mesh.curvePositions?.length ?? 0) +
            (mesh.points?.length ?? 0) > 0;
          if (ev.measures) part.measures = ev.measures;
          if (drawn) {
            graph.addMesh(ev.part, mesh);
            if (ev.foundEdges) graph.setFoundEdges(ev.part, ev.foundEdges);
            this.partChanged(graph, ev.part, mesh);
          } else {
            // Failed: as a load shows it.
            parts.failed++;
            const own = chooseLod(part, wanted);
            if (own) {
              graph.addMesh(ev.part, own.mesh);
              this.partChanged(graph, ev.part, own.mesh);
            } else if (mesh?.faceOutlines?.length) {
              graph.addMesh(ev.part, mesh);
              this.partChanged(graph, ev.part, mesh);
            } else {
              graph.clearMesh(ev.part);
              this.partChanged(graph, ev.part);
            }
          }
          this.partDone(ev.part);
          status();
        } else if (ev.type === 'done') {
          ended = ev;
          model.diagnostics.push(...ev.diagnostics);
          if (ev.meshing) model.meshing = ev.meshing;
        }
        this.redraw();
      }
    } finally {
      if (gen === this.generation) {
        this.meshing = false;
        this.setUnhealed([]);
        this.setPhase('loading');
        this.setPending([]);
      }
    }
    if (gen !== this.generation) return true;
    this.updateBounds();
    this.fit.end(ended?.bounds);
    return true;
  }

  /** The parts still to mesh are these (the tree told, by onMeshes, unless not `tell`). */
  private setPending(parts: readonly number[], tell = true): void {
    if (!parts.length && !this.pending.size) return;
    this.pending.clear();
    for (const p of parts) this.pending.add(p);
    this.pendingVersion++;
    if (tell) this.onMeshes?.();
  }

  /** The parts still to heal are these, the tree told by onMeshes unless not `tell`. */
  private setUnhealed(parts: readonly number[], tell = true): void {
    if (!parts.length && !this.unhealed.size) return;
    this.unhealed.clear();
    for (const p of parts) this.unhealed.add(p);
    this.pendingVersion++;
    if (tell) this.onMeshes?.();
  }

  /** The status line's phase (`loadPhase`), onPhase told when it changes. */
  private setPhase(phase: 'loading' | 'healing' | 'meshing'): void {
    if (phase === this.phase) return;
    this.phase = phase;
    this.onPhase?.();
  }

  /**
   * Healing's news (model-load.ts): the parts still to heal as it begins (healing), none as it ends (meshing next); a
   * part healed.
   */
  private healed(ev: Extract<ModelEvent, { type: 'healing' | 'healed' }>): void {
    if (ev.type === 'healing') {
      this.setUnhealed(ev.parts);
      this.setPhase(ev.parts.length ? 'healing' : 'meshing');
    } else if (this.unhealed.delete(ev.part)) {
      this.pendingVersion++;
      this.onMeshes?.();
    }
  }

  /** A part's mesh came (or its failure), and has been handled. */
  private partDone(part: number): void {
    if (!this.pending.delete(part)) return;
    this.pendingVersion++;
    this.onMeshes?.();
  }

  /** A part's new mesh grows the clipping sphere and, unless it's the file's, the model's (centres kept). */
  private grow(graph: SceneGraph, part: number, mesh: Mesh): void {
    const own = mesh.box && around({ min: mesh.box.min.map((x, k) => x + mesh.origin[k]!) as Vec3,
      max: mesh.box.max.map((x, k) => x + mesh.origin[k]!) as Vec3 });
    const box = new THREE.Box3();
    for (const p of graph.placements.get(part) ?? []) {
      // (Each placement's own world matrix, up its parents: the whole model's for every part was quadratic.)
      p.group.updateWorldMatrix(true, true);
      // Everything drawn, for the clipping planes: around the mesh's box (all it draws), placed; a mesh without one
      // (only failure outlines) by what's drawn (measuring every geometry anew took a fifth of a second on a large
      // file).
      const placed = own && new THREE.Sphere(new THREE.Vector3(...own.center), own.radius)
        .applyMatrix4(p.group.matrixWorld);
      if (placed) this.bounds.union(placed);
      else if (!box.setFromObject(p.group).isEmpty()) this.bounds.union(box.getBoundingSphere(new THREE.Sphere()));
      if (placed) this.fit.add(placed.clone());
    }
  }

  /** Fits a sphere at once (zooming while loading), ending any flight. */
  private fitWorld(s: THREE.Sphere): void {
    this.flight = undefined;
    this.pan.set(0, 0);
    fitSphere(this.camera, this.controls.target, s, this.aspect(), this.fitAspect());
    this.redraw();
  }

  /** Flies the camera to a state (or puts it there, with `flightMs` 0): in one blend, or in `legs`. */
  private fly(to: CameraState, legs?: Leg[]): void {
    const from = this.cameraState();
    const all = (legs ?? [{ kind: 'blend', from, to, ms: 1 } as Leg]).map((l) => ({ at: legCamera(l), to: l.to,
      ms: l.ms * this.flightMs, turns: l.kind !== 'zoom' }));
    if (this.flightMs > 0 && all.length) this.flight = { legs: all, to, start: performance.now(), turn: turnOf(to) };
    else {
      this.flight = undefined;
      this.place(to);
    }
    this.redraw();
  }

  /** The model's sphere in the world; without one (nothing loaded yet), around what's drawn. */
  modelSphere(): THREE.Sphere {
    if (!this.fit.sphere.isEmpty()) return this.fit.sphere.clone();
    const box = visibleBox(this.display);
    return box.isEmpty() ? new THREE.Sphere().makeEmpty() : box.getBoundingSphere(new THREE.Sphere());
  }

  private clear(): void {
    if (this.root) {
      this.display.remove(this.root);
      dispose(this.root);
    }
    this.root = undefined;
    this.model = undefined;
    this.nodes = undefined;
    this.graph = undefined;
  }

  private updateBounds(): void {
    this.display.updateWorldMatrix(true, true);
    const box = new THREE.Box3().setFromObject(this.display);
    if (box.isEmpty()) this.bounds.set(new THREE.Vector3(), 1);
    else box.getBoundingSphere(this.bounds);
  }

  /** The load that `load` was called for is still the latest (it wasn't replaced by another meanwhile). */
  latest(gen: number): boolean {
    return gen === this.generation;
  }

  /** The number the next load will have. */
  nextLoad(): number {
    return this.generation + 1;
  }

  stats(): Stats | undefined {
    return this.root ? stats(this.root) : undefined;
  }

  /** Fits what's drawn in the viewport, from the current direction. */
  /** A pixel's size in world units at the current zoom. */
  pixelSize(): number {
    return (this.camera.top - this.camera.bottom) / this.camera.zoom / Math.max(1, this.container.clientHeight);
  }

  /**
   * What's drawn under a point of the page (client coordinates), by the ids drawn off screen (pick-ids.ts): drawn
   * again unless they hold the view as it is.
   */
  pickAt(clientX: number, clientY: number): Pick | undefined {
    if (!this.root) return undefined;
    this.display.updateWorldMatrix(true, true);
    // The projection and near plane as the next frame will have them (the camera may have moved since the last),
    // where rays start.
    this.shift();
    clipTo(this.camera, this.bounds);
    if (!this.idsCurrent()) this.renderIds();
    const t = this.targetAt(clientX, clientY);
    return t && this.pickOf(t, clientX, clientY);
  }

  /**
   * Everything drawn along the line of sight through a point of the page (client coordinates), nearest first, by
   * rays (pick.ts's hitsAlong, not the ids: those see only the nearest): a triangle of each face, a segment or point
   * of each line or point object, a cap, wherever the ray meets them (Pick...: ui.ts).
   */
  picksAt(clientX: number, clientY: number): Pick[] {
    if (!this.root) return [];
    const r = this.renderer.domElement.getBoundingClientRect();
    if (!r.width || !r.height) return [];
    const ndc = new THREE.Vector2((clientX - r.left) / r.width * 2 - 1, -((clientY - r.top) / r.height * 2 - 1));
    this.display.updateWorldMatrix(true, true);
    this.shift();
    clipTo(this.camera, this.bounds);
    const { hits } = hitsAlong(this.camera, this.display, ndc, this.pixelSize(), this.clipped,
      (q) => this.sections.capHits(q));
    return hits.map(pickOfHit);
  }

  /** Fits a sphere (in the world) in the viewport, from the current direction; zoom all if it's empty. */
  zoomTo(sphere: THREE.Sphere): void {
    if (sphere.isEmpty()) return this.zoomAll();
    this.fly(fitCamera(this.cameraState(), sphere, this.fitAspect()));
  }

  /** Fits the model's sphere in the viewport, from the current direction. */
  zoomAll(): void {
    const s = this.modelSphere();
    if (!s.isEmpty()) this.fly(fitCamera(this.cameraState(), s, this.fitAspect()));
  }

  /** The camera exactly: position, target, up, and the viewport's height in world millimetres. */
  cameraState(): CameraState {
    const c = this.camera;
    return { position: c.position.toArray(), target: this.controls.target.toArray(), up: c.up.toArray(),
      height: (c.top - c.bottom) / c.zoom, ...(this.pan.x || this.pan.y ? { pan: [this.pan.x, this.pan.y] } : {}) };
  }

  /** Puts the camera exactly so (the aspect ratio stays the viewport's); no more automatic zooming this load. */
  setCamera(s: CameraState): void {
    this.flight = undefined;
    this.place(s);
    this.moved = true;
    this.redraw();
  }

  private place(s: CameraState): void {
    const c = this.camera;
    c.position.fromArray(s.position);
    c.up.fromArray(s.up).normalize();
    this.controls.target.fromArray(s.target);
    c.lookAt(this.controls.target);
    c.top = s.height / 2;
    c.bottom = -s.height / 2;
    c.zoom = 1;
    this.pan.set(s.pan?.[0] ?? 0, s.pan?.[1] ?? 0);
    setAspect(c, this.aspect());
    this.shift();
  }

  /** The view drawn now, as a PNG data URL (drawn and read in one task, so the buffer still holds it). */
  snapshot(): string {
    this.draw();
    return this.renderer.domElement.toDataURL('image/png');
  }

  /**
   * The model's sphere as the camera shows it, in the window's CSS pixels (an orthographic view: a circle), or
   * undefined with nothing to show.
   */
  modelCircle(): Circle | undefined {
    const s = this.modelSphere();
    if (s.isEmpty()) return undefined;
    this.draw();
    const r = this.renderer.domElement.getBoundingClientRect();
    const client = (p: THREE.Vector3) => {
      const q = p.clone().project(this.camera);
      return { x: r.left + (q.x + 1) / 2 * r.width, y: r.top + (1 - q.y) / 2 * r.height };
    };
    const c = client(s.center);
    const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0).normalize();
    const e = client(s.center.clone().addScaledVector(right, s.radius));
    return { x: c.x, y: c.y, r: Math.hypot(e.x - c.x, e.y - c.y) };
  }

  /**
   * Part of the view (`crop`, in the window's CSS pixels) drawn now, `width` pixels wide: read from the canvas at its
   * own resolution (device pixels) and scaled once, in the task that drew it.
   */
  viewImage(crop: Rect, width: number, opts: { transparent?: boolean } = {}): HTMLCanvasElement {
    const canvas = this.renderer.domElement, r = canvas.getBoundingClientRect();
    const k = canvas.width / r.width;
    const px = { left: Math.round((crop.left - r.left) * k), top: Math.round((crop.top - r.top) * k),
      width: Math.max(1, Math.round(crop.width * k)), height: Math.max(1, Math.round(crop.height * k)) };
    if (!opts.transparent) {
      this.draw(false);
      return scaledCanvas(canvas, px, width);
    }
    // Drawn on black and on white, each read in the task that drew it, the background put back after (matte).
    const bg = this.scene.background as THREE.Color, was = bg.getHex();
    const on = (hex: number) => {
      bg.setHex(hex);
      this.draw(false);
      const c = Object.assign(document.createElement('canvas'), { width: px.width, height: px.height });
      const g = c.getContext('2d', { willReadFrequently: true })!;
      g.drawImage(canvas, px.left, px.top, px.width, px.height, 0, 0, px.width, px.height);
      return g.getImageData(0, 0, px.width, px.height);
    };
    let black, white;
    try {
      black = on(0x000000);
      white = on(0xffffff);
    } finally {
      bg.setHex(was);
      this.draw();
    }
    const c = Object.assign(document.createElement('canvas'), { width: px.width, height: px.height });
    c.getContext('2d')!.putImageData(new ImageData(matte(black.data, white.data), px.width, px.height), 0, 0);
    return scaledCanvas(c, { left: 0, top: 0, width: px.width, height: px.height }, width);
  }

  /**
   * Looks along a view's axis (camera.ts's VIEWS: the world's, or the file's for the iso views), turning about the
   * orbit centre (zoom and pan kept): flying there, or with `instant` (a link's or a recording's view) at once.
   */
  setView(view: Look, opts: { instant?: boolean } = {}): void {
    const to = viewCamera(this.cameraState(), view, this.gnomon.axesInWorld);
    if (!opts.instant) return this.fly(to);
    this.flight = undefined;
    this.place(to);
    this.redraw();
  }

  /**
   * Looks along a view's axis and fits a sphere (the selection's, or the model's) as it goes: `steps` zooming out
   * until the model shows whole, orbiting along the screw motion to the view's pose about the sphere, then zooming to
   * fit it (each step left out where the camera is there already); `together` all of it in one blend (camera.ts's
   * lookLegs). An empty sphere: setView's turn alone.
   */
  lookAlong(view: Look, fit: THREE.Sphere, motion: LookMotion): void {
    if (fit.isEmpty()) return this.setView(view);
    const from = this.cameraState();
    const to = fitCamera(viewCamera(from, view, this.gnomon.axesInWorld), fit, this.fitAspect());
    this.fly(to, lookLegs(from, to, motion, this.modelSphere(), this.fitAspect()));
  }
}
