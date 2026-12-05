// The viewer's controls, in lil-gui (docs/dev-notes.md): opening a local file or a URL (also by dropping files on
// the page, or ?model= in the page's address), full screen, zoom all, the views along the axes, the tree panel and
// hiding; a status line for what's loading and what went wrong. Every folder starts closed.

import * as THREE from 'three';
import { GUI } from 'three/addons/libs/lil-gui.module.min.js';
import { AXIS_VIEWS, type Look, type LookMotion, type ViewName } from './camera.ts';
import { details } from './details.ts';
import { showAbout } from './about.ts';
import { askDemo } from './demo.ts';
import { VERSION } from './version.ts';
import { documentActivity, onReactivated, UpdateCheck, updateText } from './update-check.ts';
import { applyCustomBackground, applyTheme, customBackground, hexColour, onSystemTheme, themeChoice, type ThemeChoice,
  VIEW_BACKGROUNDS } from './theme.ts';
import { askUrl, showBusy, showDialog } from './dialog.ts';
import { formatIds, modelIds, nodesWithIds, parseIds, partsWithFaces, stepIdsOf } from './step-ids.ts';
import { count, faceCausesOf, itemDiagnostics, ofKind, problemCounts, showProblems, targetWarning }
  from './problems.ts';
import { loadSummary } from './load-summary.ts';
import { AXES, DEFAULT_SECTIONS, type SectionSettings } from './section.ts';
import { highlightForNode, highlightForPick, Highlighter, instancesOf, nodeForPick, nodesAlong, piecesOf, sphereOf,
  type PickLevel } from './selection.ts';
import { addSideHandle } from './side-handle.ts';
import { DEFAULT_RENDER, type RenderSettings } from './style.ts';
import { DEVICE_PROFILES, setDeviceOverride, type DeviceClass } from './device.ts';
import { HEAL_FIXES } from '@ncotb/cad-heal/options';
import { BACKEND_NAMES, defaultSettings, knownBackends, profileSettings, TARGET_NAMES, type TessellationSettings }
  from './tessellation.ts';
import { MAX_MIN_ANGLE_DEGREES } from '@ncotb/tess-kerne/options';
import { nodeLabel, TreePanel } from './tree-panel.ts';
import { closePickList, showPickList } from './pick-list.ts';
import { clientInfo, showClientInfo } from './client-info.ts';
import { formatOf } from './formats.ts';
import { gnomonShown } from './gnomon.ts';
import { contentUrl, fromFiles, fromUrl, hashOf, pickFiles, readAgain, saveFile, saveTarget, typedUrl,
  type Source } from './sources.ts';
import { askExport, rememberedExport } from './export-dialog.ts';
import { EXPORT_FORMATS } from './export-formats.ts';
import { shownEdits } from './export-shown.ts';
import { visibleBox, WorkerLost, type Viewer } from './viewer.ts';
import { isLineKind, type AppearanceOverride, type NodeModel, type PathOverride, type Slot } from './model.ts';
import type { Pick } from './pick.ts';
import { appearanceOpen, closeAppearance, refreshAppearance, showAppearance } from './appearance-dialog.ts';
import { edgeRunShown, edgeValuesShown, showEdgeDetection, type EdgeRun } from './edge-dialog.ts';
import { detectionFrom, type EdgeDetection } from './edges.ts';
import { compact } from './compact.ts';
import { closeMenu, showMenu } from './context-menu.ts';
import { fromKeyboard, nextTriangleEdges, shortcutOf } from './shortcuts.ts';
import { askScreenshot } from './screenshot-dialog.ts';
import { showLink } from './link-dialog.ts';
import { canCaptureTab, captureTab, encode, freeArea, modelRect, redrawWindow, snapped, type Rect }
  from './screenshot.ts';

/** What the browser check reaches through `globalThis.ui`. */
export interface Ui {
  /** Whether the server has another version (the title's badge, About). */
  updates: UpdateCheck;
  panel(): TreePanel | undefined;
  /** The selected nodes. */
  selected(): readonly number[];
  /** Selects nodes; `source`: the select event's, recorded (`id`: Select by ID's, when replaying it). */
  select(ids: readonly number[], source?: 'api' | 'id'): void;
  /** The selection settings. */
  selection: { level: PickLevel; multi: boolean; instances: boolean };
  hideSelected(): void;
  showSelected(): void;
  /** Reveals the selection (model.ts's Reveal), as Override Appearance's Reveal would, node by node. */
  revealSelected(): void;
  /** Hides everything but the selection and what holds it (NodeModel.others). */
  hideOthers(): void;
  /** Shows what Hide others hides (NodeModel.others), however it was hidden. */
  showOthers(): void;
  showAll(): void;
  /**
   * The selection made transparent at an opacity, or with `undefined` back to the file's: an override of opacity on
   * the nodes covering it (NodeModel.setOpacity).
   */
  setOpacity(alpha: number | undefined): void;
  zoomSelected(): void;
  /** Selects the parents of `ids` (by default the selection). */
  selectParent(ids?: readonly number[]): void;
  /**
   * Selects the children of `ids` (by default the selection): an assembly's placements, a part's faces, edges and
   * vertices groups, a group's faces, edges or vertices (turning on the tree's detail).
   */
  selectChildren(ids?: readonly number[]): void;
  /** Selects everything a click could at the pick level: every part, assembly or face, edge and curve shown. */
  selectAll(): void;
  /**
   * Inverts the selection at the pick level: selects what Select all would, less what's selected now (what's selected
   * that Select all wouldn't, at another level or hidden, is let go).
   */
  invertSelection(): void;
  /**
   * Selects the nodes with any of the STEP ids in the text (step-ids.ts's parseIds: `#12 345`), every placement;
   * faces through the tree's detail, turned on when an id is a face's. Says what wasn't found.
   */
  selectByIds(text: string): { selected: number; found: number[]; missing: number[]; bad: string[] };
  /** The details panel's lines. */
  details(): string[];
  /** Opens a model by URL; resolves with what the browser check's report has (`error` if it failed). */
  /** Loads a model by URL; `fetched`: its bytes already fetched (from `fromUrl`), not fetched again. */
  openUrl(url: string, fetched?: Source): Promise<Record<string, unknown>>;
  /** Opens a model from local files (with a .gltf's .bin), as picked or dropped; `read`: already read (fromFiles). */
  openFiles(files: File[], read?: Source): Promise<Record<string, unknown>>;
  /** The current model's URL, if it came from one. */
  currentUrl(): string | undefined;
  /** Settles once the tree, the highlight and the restored state have caught up with the meshes that arrived. */
  refreshed(): Promise<void>;
  /** Settles once the tree panel is done opening or closing. */
  treeSettled(): Promise<void>;
  /** Settles once the last model opened, by any means, has loaded or failed. */
  opened(): Promise<unknown>;
  /** The current model's source: its name, size, SHA-256, and its File or URL. */
  source(): Source | undefined;
  /** These settings take effect through the controls (which follow). */
  setSections(s: SectionSettings): void;
  setRender(r: Partial<RenderSettings>): void;
  /** The meshing settings (B-Rep Meshing's), for the next model meshed or Mesh again; the controls follow. */
  setMeshing(s: Partial<TessellationSettings>): void;
  setTree(t: { open?: boolean; detail?: boolean }): void;
  setPickLevel(level: PickLevel): void;
  setInstances(on: boolean): void;
  /** Hides or shows nodes: an override of hiding on the nodes covering them (NodeModel.setHidden). */
  setHidden(ids: readonly number[], hidden: boolean): void;
  /** Exactly these overrides of these slots, by path (a state's: NodeModel.setOverrides); the paths not found. */
  setOverrides(list: readonly PathOverride[], slots?: readonly Slot[]): string[];
  /** One node's override exactly (the tree's Override Appearance...: NodeModel.setOverride), recorded. */
  setOverride(id: number, o: AppearanceOverride): void;
  /** The tree panel's state. */
  tree(): { open: boolean; detail: boolean };
  /** Look Along an Axis's Fit, and View's Look and fit (how a view that fits moves). */
  views(): { fit: boolean; motion: LookMotion };
  /** Sets them (the controls follow). */
  setViews(v: Partial<{ fit: boolean; motion: LookMotion }>): void;
  /**
   * Looks along a direction with an up (the world's), as a click on the view cube's corner or edge does: fitting as
   * Fit says, the other way with `shift`; recorded.
   */
  lookToward(dir: readonly number[], up: readonly number[], shift: boolean): void;
  /** Mesh edge detection's values (edge-dialog.ts), for every load's detection too. */
  edgeDetection(): EdgeDetection;
  /** Mesh edge detection's values set, remembered in this browser (valid ones: edges.ts's detectionProblem). */
  setEdgeDetection(d: EdgeDetection): void;
  /**
   * Mesh edge detection's Detect: edges detected again on every part with triangles, or (`selectionOnly`) the
   * selection's parts; what it did, or why it didn't.
   */
  detectEdges(d: EdgeDetection, selectionOnly: boolean): Promise<EdgeRun>;
  /** No model to open at start: says how to open one. */
  empty(): void;
  /** Says something in the status line. */
  say(text: string, error?: boolean): void;
  /**
   * What an operation that finished has to say beyond the status line, in a modal with a list of `items` (not in the
   * browser check's plain ?check pages); resolves when it's closed. Never the console.
   */
  notice(title: string, intro: string, items?: readonly string[], error?: boolean): Promise<void>;
  /**
   * Whether Link to this view... spells out the settings whose defaults depend on the device (its Include device
   * defaults: the meshing profile and the edge style), even where they're this device's.
   */
  linkDeviceDefaults(): boolean;
  /** The view's address, for "Link to this view..." (set by the automation layer). */
  link?: () => string;
  /** Called with each model's source as an open (not Mesh again) reads it (set by the automation layer). */
  onSource?: (src: Source) => void;
  /** About's Reload (set by the automation layer; else a plain reload). */
  reload?: () => void;
  /** The controls (for the recorder, recorder.ts, and replay). */
  readonly gui: GUI;
  /** What happens, as it happens (for the recorder). */
  onEvent?: (e: UiEvent) => void;
  /** A click at a point of the page (client coordinates), as the view's own click handling does it. */
  pickAt(clientX: number, clientY: number, add: boolean): void;
}

/** What the UI reports as it happens: loads, selections (and where they came from), picks, the status line. */
export type UiEvent =
  | { type: 'load'; url?: string; files?: File[] }
  | { type: 'loaded'; report: Record<string, unknown> }
  | { type: 'select'; source: 'tree' | 'pick' | 'api' | 'id' | 'list'; ids: readonly number[] }
  | { type: 'pick'; clientX: number; clientY: number; add: boolean; id?: number; point?: number[] }
  | { type: 'status'; text: string; error: boolean }
  | { type: 'appearance'; id: number; override: AppearanceOverride }
  /** Mesh edge detection's values set. */
  | { type: 'detection'; detection: EdgeDetection }
  /** A view along a corner or an edge of the view cube (Viewer.onCubeLook), shift-clicked or not. */
  | { type: 'look'; dir: number[]; up: number[]; shift: boolean }
  /** A run of Mesh edge detection, as it begins; `done` with what it did. */
  | { type: 'detect'; detection: EdgeDetection; selectionOnly: boolean; done: Promise<EdgeRun> };

/** How long the status line, and the details while nothing is selected, stay after they last changed. */
const HIDE_AFTER = 5000;
/** A status line longer than this many characters stays twice as long (a load's summary takes a while to read). */
const LONG_STATUS = 80;

/**
 * Shows an element again (fading it out after HIDE_AFTER with no change, by its `faded` class, unless `stay`): call it
 * whenever its content changes. `long`: a text longer than that, as it is when the time is up (the call may come
 * before the text is set), stays HIDE_AFTER more.
 */
function autoHide(el: HTMLElement, long = Infinity): (stay?: boolean) => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return (stay = false) => {
    clearTimeout(timer);
    el.classList.remove('faded');
    timer = stay ? undefined : setTimeout(() => {
      if ((el.textContent ?? '').length > long) timer = setTimeout(() => el.classList.add('faded'), HIDE_AFTER);
      else el.classList.add('faded');
    }, HIDE_AFTER);
  };
}

const GNOMON_KEY = 'kerne-gui.gnomon';
/** View's Cube, as remembered in this browser ('0' hidden). */
const CUBE_KEY = 'kerne-gui.cube';
/** '1' once a physical keyboard has been seen in this browser (shortcuts.ts's fromKeyboard): the keys' hints shown. */
const KEYBOARD_KEY = 'kerne-gui.keyboard';
/** Link to this view...'s Include device defaults, as remembered in this browser ('1' on; else off). */
const LINK_DEFAULTS_KEY = 'kerne-gui.linkDeviceDefaults';
/** Mesh edge detection's values (edge-dialog.ts), as JSON: every load's detection too. */
const EDGE_DETECTION_KEY = 'kerne-gui.edgeDetection';
/** The remembered choice (off where storage can't be read). */
function linkDefaultsRemembered(): boolean {
  try {
    return localStorage.getItem(LINK_DEFAULTS_KEY) === '1';
  } catch {
    return false;
  }
}

/** What this browser remembers of View's Axes (or `key`'s: Cube), if anything. */
function gnomonRemembered(key = GNOMON_KEY): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function buildUi(viewer: Viewer, status: HTMLElement, treeElement: HTMLElement, detailsElement: HTMLElement):
  Ui {
  const gui = new GUI({ title: `kerne ${VERSION}`.trim() });
  // A badge after the version in the title while the server has another (update-check.ts: checked when the tab becomes
  // active again), saying which in its tooltip; a click on it opens About (which says so too, as touch screens have no
  // tooltips) and doesn't fold the controls as the title does. Set lil-gui's title only by this: its title() replaces
  // the badge.
  const updates = new UpdateCheck();
  const badge = document.createElement('span');
  badge.className = 'update-badge';
  badge.setAttribute('role', 'button');
  badge.hidden = true;
  badge.innerHTML = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" '
    + 'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M13.5 6.5A5.5 5.5 0 0 0 3.2 4.6"/>'
    + '<path d="M2.5 9.5a5.5 5.5 0 0 0 10.3 1.9"/><path d="M3 1.8v3h3"/><path d="M13 14.2v-3h-3"/></svg>';
  (gui as unknown as { $title: HTMLElement }).$title.append(badge);
  badge.addEventListener('click', (e) => {
    e.stopPropagation();
    void about();
  });
  updates.listeners.add((s) => {
    const t = updateText(s);
    badge.hidden = !t;
    badge.title = t ?? '';
    badge.setAttribute('aria-label', t ?? '');
    badge.classList.toggle('ready', s.ready);
  });
  onReactivated(documentActivity(), () => void updates.check());
  // What the tree panel covers of the view's left (on narrow screens it lies over the view; elsewhere the view starts
  // at its edge, past its 1-pixel border): zoom all and zoom selected fit between it and the window's right edge, the
  // controls not left out (Viewer.setCovered).
  const side = document.getElementById('side');
  const covered = () => {
    const v = viewer.renderer.domElement.getBoundingClientRect(), t = side?.getBoundingClientRect();
    const over = t && !document.body.classList.contains('tree-closed') ? Math.min(t.right, v.right) - v.left : 0;
    viewer.setCovered(over > 1 ? Math.round(over) : 0);
  };
  if (side) new ResizeObserver(covered).observe(side);
  new ResizeObserver(covered).observe(viewer.renderer.domElement);
  // Where events go (ui.onEvent), usable before `ui` exists (say is called while the controls are being built).
  const hooks: { onEvent?: (e: UiEvent) => void } = {};
  const statusShown = autoHide(status, LONG_STATUS);
  // Opens under way (a load, Mesh again): the status line stays while there are any (meshing can go quiet for longer
  // than HIDE_AFTER on one slow part), with a spinner (its `busy` class), fading only after the last ends: a plain one
  // while the file is read, healing's while healing is under way, meshing's while meshing is (its `healing` and
  // `meshing` classes: Viewer.loadPhase, told by onPhase; index.html).
  let opens = 0;
  const phase = () => {
    status.classList.toggle('healing', viewer.loadPhase === 'healing');
    status.classList.toggle('meshing', viewer.loadPhase === 'meshing');
  };
  const say = (text: string, error = false) => {
    if (text !== status.textContent) statusShown(opens > 0);
    status.textContent = text;
    status.classList.toggle('error', error);
    hooks.onEvent?.({ type: 'status', text, error });
  };
  let last: Source | undefined;
  viewer.onStatus = (text) => say(text);

  // With ?check in the address, what happened goes into the body's data-report for the browser check
  // (test/browser-check.ts), which reads the DOM.
  const check = new URLSearchParams(location.search).has('check');
  // A load's errors in a modal once it's done (problems.ts; its warnings only counted), but not in the browser check's
  // pages, whose input it would block, unless one asks for it (?check=dialogs).
  const problemsDialog = !check || new URLSearchParams(location.search).get('check') === 'dialogs';
  /**
   * A model that couldn't be opened: said in the status line and in an error modal (not in the browser check's plain
   * ?check pages, as the problems dialog).
   */
  const failed = (what: string, message: string) => {
    say(`${what}: ${message}`, true);
    if (problemsDialog) void showDialog({ title: `Could not open ${what}`, error: true, body: [message],
      buttons: [{ label: 'OK', value: 'ok', primary: true }] });
  };
  /**
   * What an operation that finished has to say beyond the status line (export's warnings, what Mesh again didn't find
   * again, replay's divergences...), in a modal, a list scrolling on its own; never in the console. Gated as the
   * problems dialog (?check pages: only with ?check=dialogs). Resolves when it's closed (at once where not shown).
   */
  const notice = async (title: string, intro: string, items: readonly string[] = [], error = false):
    Promise<void> => {
    if (!problemsDialog) return;
    await showDialog({ title, error, body: [intro, ...(items.length ? [items.map((i) => [i])] : [])],
      buttons: [{ label: 'OK', value: 'ok', primary: true }] });
  };
  const report = (r: object) => { if (check) document.body.dataset.report = JSON.stringify(r); };
  // Meshing again (the same model, other settings) keeps the view: the camera and the planes (Viewer.load's `keep`),
  // the appearance overrides by their paths (set with the tree: a part's detail's by its path below the part, before
  // its mesh is there), and the selected nodes, restored as the nodes they name arrive (faces, edges and vertices only
  // with their part's mesh or model); what never arrives (a node gone, or a selected face, edge or vertex of a part
  // that fails this time) is counted in the status line, its paths in a modal once done (notice). The new tree is
  // expanded as the last was, and scrolled to the same row at its top, again as rows arrive above it, until the user
  // scrolls or clicks in it.
  let restore: { overrides: PathOverride[]; lost: string[]; selected: string[]; expanded: string[];
    top?: { path: string; offset: number } } | undefined;
  const restoreNodes = () => {
    const nodes = viewer.nodes;
    if (!restore || !nodes) return;
    if (!restore.selected.length) return;
    const sel = restore.selected.flatMap((p) => nodes.find(p) ?? []);
    if (sel.length !== selected.length) select(sel, 'api', false);
  };
  const anchorTree = () => {
    const id = restore?.top && viewer.nodes?.find(restore.top.path);
    if (id !== undefined && panel) panel.scrollToRow(id, restore!.top!.offset);
  };
  // The open model's file, for Save original... and Export... (their controls made with the File folder, below).
  let saving: Source | undefined;
  let saveControl: { enable(on?: boolean): unknown; disable(): unknown } | undefined;
  let exportControl: { enable(on?: boolean): unknown; disable(): unknown } | undefined;
  let screenshotControl: { enable(on?: boolean): unknown; disable(): unknown } | undefined;
  /**
   * The model meshed again, the view kept (Mesh again): from the model worker's models in place (healed again there
   * where the healing changed), or by loading the file again where the worker hasn't them; `as` the settings to mesh
   * with instead of the controls' (a model lost with the model worker, made again as it was: the controls back
   * after).
   */
  const meshAgain = async (as?: Partial<TessellationSettings>) => {
    if (!last) return;
    const nodes = viewer.nodes;
    const top = panel?.topRow();
    restore = { overrides: nodes?.overrides() ?? [], lost: [], selected: nodes ? selected.map((id) =>
      nodes.pathOf(id)) : [], expanded: nodes && panel ? panel.expanded().map((id) => nodes.pathOf(id)) : [],
      ...(nodes && top ? { top: { path: nodes.pathOf(top.id), offset: top.offset } } : {}) };
    const before = as ? Object.fromEntries(Object.keys(as).map((k) => [k, viewer.settings[k as keyof
      TessellationSettings]])) as Partial<TessellationSettings> : undefined;
    if (as) ui.setMeshing(as);
    const done = open(async () => last, last.name, true);
    if (before) void done.finally(() => ui.setMeshing(before));
    return done;
  };
  // The model's box on screen: its sphere's, where it can be seen between the tree panel (when open) and the
  // controls, in whole pixels; undefined when none of it can.
  const modelBox = (): Rect | undefined => {
    const circle = viewer.modelCircle();
    if (!circle) return undefined;
    const rect = (e: Element | null) => {
      const r = e?.getBoundingClientRect();
      return r ? { left: r.left, top: r.top, width: r.width, height: r.height } : undefined;
    };
    const tree = document.body.classList.contains('tree-closed') ? undefined : rect(document.getElementById('side'));
    const box = modelRect(circle, freeArea(rect(viewer.renderer.domElement)!, tree, rect(gui.domElement)));
    return box && snapped(box);
  };
  // Screenshot...: what to take (screenshot-dialog.ts), where to save it asked while the dialog's click still lets
  // the page open the save dialog, then taken (the dialog gone) and written. Tab capture asks the browser first, so
  // it's taken first; if the save dialog then needs a click of its own, a second dialog asks for one.
  const screenshot = async () => {
    const model = viewer.model;
    if (!model) return;
    const box = modelBox();
    const choice = await askScreenshot({ model: box, window: { width: window.innerWidth, height: window.innerHeight },
      tab: canCaptureTab() });
    if (!choice) return;
    const ext = choice.format === 'png' ? '.png' : '.jpg';
    const name = `${model.name.replace(/\.[^.]*$/, '') || 'model'}${ext}`;
    const type = { description: choice.format === 'png' ? 'PNG image' : 'JPEG image', mime: `image/${choice.format}`,
      ext };
    const target = async () => {
      try {
        return await saveTarget(name, type);
      } catch (e) {
        if (!['SecurityError', 'NotAllowedError'].includes((e as Error).name)) throw e;
        const r = await showDialog({ title: 'Save the screenshot', body: [`${name} is taken.`],
          buttons: [{ label: 'Save...', value: 'save', primary: true }, { label: 'Cancel', value: 'cancel' }] });
        return r.button === 'save' ? saveTarget(name, type) : undefined;
      }
    };
    try {
      const tab = choice.what === 'window' && choice.how === 'tab';
      let image = tab ? await captureTab(choice.width) : undefined;
      const t = await target();
      if (!t) return;
      if (!image) {
        // (The dialog gone from the page before it's taken.)
        await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
        if (choice.what === 'model') {
          const now = modelBox();
          if (!now) throw new Error('the model is out of view');
          image = viewer.viewImage(now, choice.width, { transparent: choice.transparent && choice.format === 'png' });
        } else image = await redrawWindow(viewer.renderer.domElement, () => viewer.snapshot(), choice.width);
      }
      const bg = getComputedStyle(document.documentElement).getPropertyValue('--view-bg').trim() || '#404040';
      const blob = await encode(image, choice.format, bg);
      await t.write([blob]);
      say(`${t.how} ${name} (${image.width} x ${image.height})`);
    } catch (e) {
      say(`screenshot ${name}: ${(e as Error).message}`, true);
      void showDialog({ title: `Could not take ${name}`, error: true, body: [(e as Error).message],
        buttons: [{ label: 'OK', value: 'ok', primary: true }] });
    }
  };
  // (With the model open: its file and author, objects and triangles, as they are now; its metadata.)
  const about = () => {
    const m = viewer.model, s = m && viewer.stats();
    const author = typeof m?.properties.author === 'string' ? ` (${m.properties.author})` : '';
    return showAbout(m && s ? { rows: [['File', m.name + author],
      ['Objects', `${s.objects.toLocaleString()} (${s.meshes.toLocaleString()} meshes)`],
      ['Triangles', s.triangles.toLocaleString()]], properties: m.properties, stretched: m.stretched,
    problems: () => void showProblems(m.name, m.diagnostics ?? [], undefined, m.meshing, m.summary) } : undefined,
    updates, () => void loadDemo(), () => ui.reload ? ui.reload() : location.reload(),
    () => void showClientInfo(clientInfo(viewer.renderer, viewer.device)));
  };
  const loadDemo = async () => {
    const p = await askDemo();
    const url = p && contentUrl(p);
    if (url) await openUrl(url);
  };
  const exportFile = async () => {
    const src = saving;
    const nodes = viewer.nodes, graph = viewer.graph;
    if (!src || !nodes || !graph) return;
    if (viewer.loading) return say(`${src.name}: still loading; export once it's meshed`, true);
    const choice = await askExport(rememberedExport());
    if (!choice) return;
    const { shown, ...options } = choice;
    const f = EXPORT_FORMATS[choice.format];
    // The model's name without its extension (.stpZ, .glb, ...).
    const base = src.name.replace(/\.[^.]*$/, '') || 'model';
    const name = `${base}${f.ext}`;
    const fail = (e: unknown) => {
      say(`exporting ${name}: ${(e as Error).message}`, true);
      void showDialog({ title: `Could not export ${name}`, error: true, body: [(e as Error).message,
        ...(e instanceof WorkerLost ? [`The model's meshes were with it, so ${src.name} is being loaded and meshed ` +
          'again, the view as it was.'] : [])], buttons: [{ label: 'OK', value: 'ok', primary: true }] });
    };
    try {
      const target = await saveTarget(name, { description: f.label, mime: f.mime, ext: f.ext });
      if (!target) return;
      say(`exporting ${name}...`);
      const edits = shown ? shownEdits(graph.scene, nodes, graph, viewer.render.revealAlpha) : undefined;
      // (The page blocked meanwhile: its meshes are lent to the model worker, Viewer.exportModel.)
      const done = showBusy(`Exporting ${name}`, 'The view is paused until the file is made.');
      let r;
      try {
        r = await viewer.exportModel({ ...options, name: base, bin: `${base}.bin`,
          ...(edits ? { shown: { materials: edits.materials, overrides: edits.overrides } } : {}) });
      } finally {
        done();
      }
      await target.write(r.chunks as BlobPart[]);
      const size = r.chunks.reduce((n, c) => n + (typeof c === 'string' ? new Blob([c]).size : c.length), 0);
      const warnings = [...edits?.warnings ?? [], ...r.diagnostics.filter((d) => d.severity !== 'info')
        .map((d) => d.message)];
      let bin = '';
      if (r.bin) {
        // (A second click, for the save dialog of its .bin.)
        const again = await showDialog({ title: `Save ${base}.bin`, body: [`${name} names its buffer ${base}.bin: ` +
          'save it beside it, in the same folder.'], buttons: [{ label: 'Save .bin...', value: 'save', primary: true },
          { label: 'Skip', value: 'skip' }] });
        const t = again.button === 'save' ? await saveTarget(`${base}.bin`, { description: 'glTF buffer',
          mime: 'application/octet-stream', ext: '.bin' }) : undefined;
        if (t) {
          await t.write([r.bin as BlobPart]);
          bin = ` and ${base}.bin`;
        } else bin = ` (not its ${base}.bin)`;
      }
      const amount = size < 1e6 ? `${Math.max(1, Math.round(size / 1e3))} KB` : `${(size / 1e6).toFixed(1)} MB`;
      say(`${target.how === 'saved' ? 'exported' : 'downloaded'} ${name}${bin}, ${amount}` +
        (warnings.length ? `; ${count(warnings.length, 'warning')}: ${warnings[0]}` : ''), warnings.length > 0);
      if (warnings.length) void notice(`Exported ${name}: ${count(warnings.length, 'warning')}`, 'What couldn\'t be '
        + 'written as the view shows it, and the exporter\'s warnings:', warnings);
    } catch (e) {
      fail(e);
      // The model worker lost with the page's meshes (Viewer.exportModel): the model made again as it was.
      // (The error dialog says so; the status line then follows the load.)
      if (e instanceof WorkerLost) void meshAgain(viewer.model?.meshedWith);
    }
  };
  // The last open's, however it began (a control, a dialog, a dropped file, cadViewer), for cadViewer.idle.
  let opening: Promise<unknown> = Promise.resolve();
  const open = (get: () => Promise<Source | undefined>, what: string, keep = false):
    Promise<Record<string, unknown>> => (opening = opened(get, what, keep));
  const opened = async (get: () => Promise<Source | undefined>, what: string, keep: boolean):
    Promise<Record<string, unknown>> => {
    if (opens++ === 0) status.classList.add('busy');
    try {
      say(`loading ${what}...`);
      const src = await get();
      if (!src) {
        say('');
        return { cancelled: true };
      }
      const t = performance.now();
      let gen = viewer.nextLoad();
      last = src;
      if (!keep) {
        restore = undefined;
        ui.onSource?.(src);
      }
      // Mesh again: the model worker's scene meshed again in place where it can, else the file loaded again.
      let inPlace = false;
      // (Why Mesh again loaded the file again instead, said once it's done.)
      let fellBack = '';
      if (keep) {
        try {
          inPlace = await viewer.meshAgain();
        } catch (e) {
          fellBack = (e as Error).message;
          gen = viewer.nextLoad();
        }
      }
      // (A file loaded again has no bytes kept: read again, checked against what it was when it loaded.)
      let changed = '';
      if (!inPlace && !src.bytes) {
        const again = await readAgain(src);
        if (!again.same) {
          changed = '; the file had changed since it was loaded: meshed as it is now';
          Object.assign(src, { size: again.bytes.byteLength, sha256: await hashOf(again.bytes) });
        }
        src.bytes = again.bytes;
      }
      if (!inPlace) await viewer.load(src, { keep });
      if (!viewer.latest(gen)) return { superseded: true };
      restoreNodes();
      panel?.refresh();
      anchorTree();
      const lost = restore ? { overrides: restore.lost, selected: restore.selected.filter((p) =>
        viewer.nodes?.find(p) === undefined) } : { overrides: [], selected: [] };
      restore = undefined;
      fitPlanes();
      const s = viewer.stats()!;
      const m = viewer.model!;
      // The summary (load-summary.ts; nothing of meshing for a model with nothing to mesh: a glTF's, a STEP file's
      // tessellated geometry), kept for the problems dialog.
      const diagnostics = m.diagnostics ?? [];
      const problems = problemCounts(diagnostics);
      const w = m.meshedWith;
      m.summary = loadSummary({ ms: performance.now() - t, triangles: s.triangles,
        ...(m.parts ? { parts: { total: m.parts.total, failed: m.parts.failed } } : {}),
        ...(m.meshing ? { meshing: m.meshing } : {}), ...(w ? { profile: w.profile } : {}),
        ...(w?.target ? { target: w.target } : {}),
        errors: ofKind(diagnostics, 'error').length, warnings: ofKind(diagnostics, 'warning').length });
      const errors = (m.diagnostics ?? []).some((d) => d.severity === 'error');
      const counts = [];
      if (lost.overrides.length) {
        counts.push(`${lost.overrides.length} appearance override${lost.overrides.length === 1 ? '' : 's'}`);
      }
      if (lost.selected.length) counts.push(`${lost.selected.length} selected`);
      const notRestored = counts.length ? `; ${counts.join(' and ')} not found again` : '';
      say(`${src.name}: ${m.summary}` + (problems ? ' (details from the About box)' : '') + notRestored + changed,
        !!changed);
      // Then the modals, one after another: the problems dialog by itself for errors only (warnings are only counted
      // here, and listed from About), what Mesh again didn't find again, and why it loaded the file again.
      const modals: (() => Promise<void>)[] = [];
      if (errors && problemsDialog) {
        modals.push(() => showProblems(src.name, m.diagnostics ?? [], undefined, m.meshing, m.summary));
      }
      if (notRestored) modals.push(() => notice(`${src.name}: not found again`, 'Meshed again, these weren\'t found '
        + 'in the new meshes (such as the faces of a part that failed this time), so they were let go:',
      [...lost.overrides.map((p) => `appearance override: ${p}`), ...lost.selected.map((p) => `selected: ${p}`)]));
      if (fellBack) modals.push(() => notice(`${src.name}: loaded again`, 'Meshing again from the models already '
        + `read failed, so the file was read and meshed again: ${fellBack}`));
      void modals.reduce((p, f) => p.then(f), Promise.resolve());
      const box = visibleBox(viewer.display);
      const r: Record<string, unknown> = { name: src.name, seconds: (performance.now() - t) / 1000, parts: m.parts,
        stats: s, box: [box.min.toArray(), box.max.toArray()],
        camera: { top: viewer.camera.top, target: viewer.controls.target.toArray() },
        ...(notRestored ? { notRestored: lost } : {}) };
      report(r);
      hooks.onEvent?.({ type: 'loaded', report: r });
      return r;
    } catch (e) {
      failed(what, (e as Error).message);
      report({ error: (e as Error).message });
      hooks.onEvent?.({ type: 'loaded', report: { error: (e as Error).message } });
      return { error: (e as Error).message };
    } finally {
      if (--opens === 0) {
        status.classList.remove('busy');
        statusShown();
      }
    }
  };
  const openFiles = (files: File[], read?: Source) => files.length ? (hooks.onEvent?.({ type: 'load', files }),
    open(async () => {
    const src = read ?? await fromFiles(files);
    if (!src) throw new Error('no model among the files (.stp, .step, .stpz, .glb, .gltf, .json, .3mf)');
    return src;
  }, files.map((f) => f.name).join(', '))) : undefined;
  // Link to this view...'s option, off by default, remembered in this browser: the device's defaults spelled out in
  // the link (the profile, the edge style), so it shows the same on a phone as on a desktop.
  const linkDefaults = { on: linkDefaultsRemembered() };
  // The view's address in a dialog (link-dialog.ts), with the option and Copy.
  const linkDialog = () => {
    const link = ui.link;
    if (!link) return;
    return showLink({ link, defaults: linkDefaults.on, setDefaults: (on) => {
      linkDefaults.on = on;
      try {
        localStorage.setItem(LINK_DEFAULTS_KEY, on ? '1' : '0');
      } catch {
        // Not remembered; it still applies now.
      }
    } });
  };
  // A model's URL (fetched here, unless the caller has fetched it already: replay checks its hash first).
  let lastUrl = '';
  const openUrl = (url: string, fetched?: Source) => {
    lastUrl = url;
    hooks.onEvent?.({ type: 'load', url });
    return open(async () => fetched ?? fromUrl(url), url);
  };

  const file = gui.addFolder('File');
  file.add({ open: async () => {
    let files: File[];
    try {
      files = await pickFiles();
    } catch (e) {
      return failed('a file', (e as Error).message);
    }
    return openFiles(files);
  } }, 'open').name('Open file...');
  // What was typed is shown again next time; what's loaded (and recorded) is the URL it names.
  let lastTyped = '';
  file.add({ load: async () => {
    const typed = await askUrl({ value: lastTyped || lastUrl });
    if (!typed) return;
    lastTyped = typed;
    const url = typedUrl(typed);
    if (url) await openUrl(url);
    else failed(typed, 'not a URL, nor a path within the content root');
  } }, 'load').name('Load URL...');
  // The open model's file (not an export), read again from its File or URL, where the user chooses, its name
  // suggested (the file's, or the URL's last segment); a .gltf's .bin and images aren't saved with it.
  saveControl = file.add({ save: async () => {
    const src = saving;
    if (!src) return;
    try {
      // Read again (no copy is kept), and saved as it is now only if it's what was loaded, or once confirmed.
      let again;
      try {
        again = await readAgain(src);
      } catch (e) {
        say(`saving ${src.name}: ${(e as Error).message}`, true);
        void showDialog({ title: `Could not read ${src.name}`, error: true, body: [(e as Error).message],
          buttons: [{ label: 'OK', value: 'ok', primary: true }] });
        return;
      }
      if (!again.same) {
        const r = await showDialog({ title: `${src.name} has changed`, error: true, body: [`${src.name} isn't what ` +
          `was loaded: ${src.file ? 'the file has changed on disk' : 'the server now gives another file'} since ` +
          '(another size or SHA-256). The model shown is the one loaded; saving writes the file as it is now.'],
          buttons: [{ label: 'Save anyway', value: 'save' }, { label: 'Cancel', value: 'cancel', primary: true }] });
        if (r.button !== 'save') return say(`${src.name}: not saved (it has changed since it was loaded)`);
      }
      const how = await saveFile(src.name, again.bytes);
      if (how === 'cancelled') return;
      const others = formatOf(src.name) === 'gltf' ? ' (only the .gltf: not its .bin or images)' : '';
      say(`${how === 'saved' ? 'saved' : 'downloaded'} ${src.name}${others}`);
    } catch (e) {
      say(`saving ${src.name}: ${(e as Error).message}`, true);
      void showDialog({ title: `Could not save ${src.name}`, error: true, body: [(e as Error).message],
        buttons: [{ label: 'OK', value: 'ok', primary: true }] });
    }
  } }, 'save').name('Save original...').disable();
  // The model exported: a format and its options (export-dialog.ts), where to save it asked at once (the dialog's click
  // lets the page open the save dialog), then made in the model worker (export-model.ts) and written; a .gltf with its
  // buffer beside it asks again for the .bin.
  exportControl = file.add({ export: () => exportFile() }, 'export').name('Export...').disable();
  screenshotControl = file.add({ shot: () => screenshot() }, 'shot').name('Screenshot...').disable();
  file.add({ link: () => linkDialog() }, 'link').name('Link to this view...');

  const view = gui.addFolder('View');
  const zoomAll = view.add({ all: () => viewer.zoomAll() }, 'all').name('Zoom all');
  // Enabled while something is selected.
  const zoomSelected = view.add({ zoom: () => ui.zoomSelected() }, 'zoom').name('Zoom selected').disable();
  // The file's axes over the view (gnomon.ts), shown or not as remembered in this browser (gnomonShown).
  const axes = { on: gnomonShown(location.search, gnomonRemembered()) };
  // The view cube in the gnomon (gnomon.ts), the same way, shown with or without the axes.
  const cube = { on: gnomonShown(location.search, gnomonRemembered(CUBE_KEY), 'cube') };
  const showGnomon = () => {
    viewer.gnomon.showAxes = axes.on;
    viewer.gnomon.showCube = cube.on;
    viewer.showGnomon = axes.on || cube.on;
  };
  showGnomon();
  view.add(axes, 'on').name('Axes').onChange((on: boolean) => {
    showGnomon();
    try {
      localStorage.setItem(GNOMON_KEY, on ? '1' : '0');
    } catch { /* not remembered */ }
    viewer.redraw();
  });
  view.add(cube, 'on').name('Cube').onChange((on: boolean) => {
    showGnomon();
    try {
      localStorage.setItem(CUBE_KEY, on ? '1' : '0');
    } catch { /* not remembered */ }
    viewer.redraw();
  });
  // How a view that fits moves (Viewer.lookAlong): zooming out to the whole model, orbiting, zooming in; or at once.
  const looking: { fit: boolean; motion: LookMotion } = { fit: true, motion: 'steps' };
  const motionControl = view.add(looking, 'motion', { Sequential: 'steps', Simultaneous: 'together' })
    .name('Look and fit');
  const views = view.addFolder('Look Along an Axis');
  // Fit: each view fits the selection (else the model) as it turns; a shift-click (or shift with the key) the other
  // way.
  const fitControl = views.add(looking, 'fit').name('Fit');
  // (Whether the button's click is shifted: seen on the way down to it, before lil-gui's own handler calls it.)
  let shifted = false;
  views.domElement.addEventListener('click', (e) => { shifted = e.shiftKey; }, { capture: true });
  const lookAlong = (v: Look) => {
    const fit = looking.fit !== shifted;
    shifted = false;
    if (!fit) return viewer.setView(v);
    const s = selected.length && viewer.nodes ? sphereOf(piecesOf(viewer.nodes, selected)) : undefined;
    viewer.lookAlong(v, s && !s.isEmpty() ? s : viewer.modelSphere(), looking.motion);
  };
  const viewButtons = new Map<ViewName, HTMLElement>(), viewControls = new Map<ViewName, unknown>();
  for (const { view: v, name } of AXIS_VIEWS) {
    const c = views.add({ [v]: () => lookAlong(v) }, v).name(name);
    viewButtons.set(v, (c as unknown as { $button: HTMLElement }).$button);
    viewControls.set(v, c);
  }
  // A view's button pressed as a click would (shifted or not), so it's recorded as that control.
  const pressView = (v: ViewName, shiftKey: boolean) => viewButtons.get(v)!.dispatchEvent(new MouseEvent('click',
    { bubbles: true, cancelable: true, shiftKey }));
  // A click on the gnomon presses the view's button, as the user would (recorded as that control).
  viewer.onGnomonView = pressView;
  // A click on a corner or an edge of the view cube: a view along it, as a button's (Fit, shift the other way).
  viewer.onCubeLook = (look, shift) => {
    hooks.onEvent?.({ type: 'look', dir: [...look.dir], up: [...look.up], shift });
    shifted = shift;
    lookAlong(look);
  };
  const setTheme = (c: ThemeChoice) => {
    const t = applyTheme(c);
    viewer.setTheme(t);
    return t;
  };
  // One button, saying which way it goes (as the page is now).
  const full = { toggle: () => void (document.fullscreenElement ? document.exitFullscreen().catch(() => {})
    : document.documentElement.requestFullscreen().catch((e: Error) => say(e.message, true))) };
  const fullControl = file.add(full, 'toggle').name('Enter fullscreen');
  const fullscreen = () => {
    fullControl.name(document.fullscreenElement ? 'Exit fullscreen' : 'Enter fullscreen');
    // Disabled where the page can't go full screen (iPhone, some embedded browsers).
    fullControl.enable(document.fullscreenEnabled || !!document.fullscreenElement);
    // Leaving full screen, a phone's browser can leave the page scrolled as its toolbar comes back, the top of the view
    // (the details box) under it (seen on a phone): back to the top, once now and once the toolbar has settled.
    if (!document.fullscreenElement) for (const t of [0, 400]) setTimeout(() => window.scrollTo(0, 0), t);
  };
  document.addEventListener('fullscreenchange', fullscreen);
  const theme = { choice: themeChoice() };
  const first = setTheme(theme.choice);
  // Auto follows the system as it changes.
  onSystemTheme(() => { if (theme.choice === 'auto') setTheme('auto'); });
  fullscreen();
  file.add({ about: () => about() }, 'about').name('About...');
  // Last in File.
  file.add(theme, 'choice', { Auto: 'auto', Light: 'light', Dark: 'dark' }).name('Theme')
    .onChange((c: ThemeChoice) => setTheme(c));
  // Filled once what they drive exists (below).
  const treeFolder = gui.addFolder('Tree');
  const selFolder = gui.addFolder('Selection');

  // Section planes: the sliders span the model's box (with a margin); planes that are off start at its middle. A new
  // model starts with the defaults, every plane off (resetPlanes).
  const cut = viewer.sections.get();
  const sectionFolder = gui.addFolder('Section');
  const sliders = new Map<string, { min(v: number): unknown; max(v: number): unknown; updateDisplay(): unknown }>();
  const recut = () => viewer.setSections(cut);
  for (const a of AXES) {
    sectionFolder.add(cut[a], 'on').name(`Cut along ${a.toUpperCase()}`).onChange(recut);
    sliders.set(a, sectionFolder.add(cut[a], 'at', -100, 100, 0.01).name(`${a.toUpperCase()} position (mm)`)
      .onChange(recut));
    sectionFolder.add(cut[a], 'flip').name(`Flip ${a.toUpperCase()}`).onChange(recut);
  }
  sectionFolder.add(cut, 'caps').name('Caps on closed parts').onChange(recut);
  const resetPlanes = () => {
    const d = DEFAULT_SECTIONS();
    for (const a of AXES) Object.assign(cut[a], d[a]);
    cut.caps = d.caps;
    for (const c of sectionFolder.controllersRecursive()) c.updateDisplay();
    recut();
  };
  const fitPlanes = () => {
    const box = viewer.modelBox();
    if (box.isEmpty()) return;
    const margin = 0.05 * box.getSize(new THREE.Vector3()).length();
    for (const a of AXES) {
      const lo = box.min[a] - margin, hi = box.max[a] + margin;
      if (!cut[a].on) cut[a].at = (box.min[a] + box.max[a]) / 2;
      const s = sliders.get(a)!;
      s.min(lo);
      s.max(hi);
      s.updateDisplay();
    }
    recut();
  };

  const rendering = gui.addFolder('Rendering');
  const look = viewer.render;
  // (The selection's colour is the Highlighter's, made below.)
  let recolour = () => {};
  // A row under the mouse (the tree's, Pick...'s list's) and the list's cursor's row outlined in the highlight's
  // colour (the cursor's node alerted in it too: Viewer.nodeAlerts).
  const rowColours = (el: HTMLElement) => {
    for (const name of ['hovered', 'alert']) el.style.setProperty(`--row-${name}`, look.highlightColor);
  };
  const hoverColours = () => rowColours(treeElement);
  hoverColours();
  const restyle = () => {
    recolour();
    hoverColours();
    viewer.setRender(look);
  };
  rendering.add(look, 'smaa').name('Antialiasing (SMAA)').onChange(restyle);
  rendering.add(look, 'edges').name('Edges').onChange(restyle);
  // The B-rep vertices, in the edges' colour, a little wider than them (vertex-points.ts).
  const verticesControl = rendering.add(look, 'vertices').name('Vertices').onChange(restyle);
  const triangleEdges = rendering.add(look, 'triangleEdges', { Off: 'off', Selected: 'selected', All: 'all' })
    .name('Triangle edges').onChange(restyle);
  // Mesh edge detection... (edge-dialog.ts): its values remembered in this browser, every load's detection too.
  try {
    viewer.edgeDetection = detectionFrom(localStorage.getItem(EDGE_DETECTION_KEY));
  } catch { /* the defaults */ }
  // The scene parts a selection covers: a selected node's part, every part below a selected assembly.
  const partsOf = (ids: readonly number[]) => {
    const m = viewer.nodes, out = new Set<number>();
    if (!m) return [];
    const walk = (id: number) => {
      const n = m.nodes[id]!;
      if (n.kind === 'assembly') return (n.children ?? []).forEach(walk);
      const p = m.nodes[m.partOf(id)]!;
      if (p.kind === 'part') out.add(p.object!.userData.part as number);
    };
    ids.forEach(walk);
    return [...out];
  };
  const setEdgeDetection = (d: EdgeDetection) => {
    viewer.edgeDetection = { ...d };
    try {
      localStorage.setItem(EDGE_DETECTION_KEY, JSON.stringify(d));
    } catch { /* not remembered; it still applies now */ }
    edgeValuesShown(d);
    hooks.onEvent?.({ type: 'detection', detection: { ...d } });
  };
  const runDetection = async (d: EdgeDetection, selectionOnly: boolean): Promise<EdgeRun> => {
    if (!viewer.model) return { text: 'No model open.', error: true };
    if (viewer.loading) return { text: 'Still loading: detect once it\'s meshed.', error: true };
    const parts = selectionOnly ? partsOf(selected) : undefined;
    if (parts && !parts.length) return { text: 'Nothing selected.', error: true };
    const r = await viewer.detectEdges(parts, d, (k, n) => say(`detecting edges: ${k} of ${n} parts`));
    if (r.stopped) return { text: `Stopped after ${r.parts} parts (another run, or another model).` };
    const text = `Detected ${r.segments.toLocaleString()} edge segments on ${r.parts.toLocaleString()} ` +
      `${r.parts === 1 ? 'part' : 'parts'}.`;
    say(text.toLowerCase().replace(/\.$/, ''));
    return { text };
  };
  // (Shown in the panel and recorded as it begins, so what's selected meanwhile comes after it in a recording.)
  const detectEdges = (d: EdgeDetection, selectionOnly: boolean) => {
    const done = runDetection({ ...d }, selectionOnly);
    edgeRunShown(d, selectionOnly, done);
    hooks.onEvent?.({ type: 'detect', detection: { ...d }, selectionOnly, done });
    return done;
  };
  rendering.add({ detect: () => showEdgeDetection({
    values: () => ({ ...viewer.edgeDetection }),
    remember: setEdgeDetection,
    run: detectEdges,
  }) }, 'detect').name('Mesh edge detection...');
  // Colours, widths and the background (folded, as every folder starts).
  const appearances = rendering.addFolder('Appearances');
  // What the pointer's over (outline.ts) and the selection (selection.ts).
  appearances.addColor(look, 'highlightColor').name('Highlight colour').onChange(restyle);
  appearances.add(look, 'highlightWidth', 0.5, 8, 0.25).name('Highlight width (pixels)').onChange(restyle);
  // What isn't revealed while something is (model.ts's Reveal): its opacity, whatever its own.
  appearances.add(look, 'revealAlpha', 0, 1, 0.01).name('Reveal alpha').onChange(restyle);
  appearances.addColor(look, 'selectionColor').name('Selection colour').onChange(restyle);
  // Alerts (Viewer.alerts: failed faces' outlines) drawn over everything.
  appearances.addColor(look, 'alertColor').name('Alert colour').onChange(restyle);
  // The view's background: the theme's, or the picker's while Custom background is on (the picker starting at the
  // theme's colour); remembered in this browser.
  const background = customBackground(hexColour(VIEW_BACKGROUNDS[first]));
  const backdrop = () => {
    picker.enable(background.on);
    applyCustomBackground(background);
    viewer.setBackground(background.on ? parseInt(background.color.slice(1), 16) : undefined);
  };
  appearances.add(background, 'on').name('Custom background').onChange(backdrop);
  const picker = appearances.addColor(background, 'color').name('Background').onChange(backdrop);
  backdrop();
  // Fat lines (fat-edges.ts) or WebGL's own, one device pixel; the width only for fat ones.
  appearances.add(look, 'edgeStyle', { Fat: 'fat', Thin: 'thin' }).name('Edge lines')
    .onChange((s: string) => {
      edgeWidth.show(s === 'fat');
      restyle();
    });
  const edgeWidth = appearances.add(look, 'edgeWidth', 0.5, 6, 0.25).name('Edge width (pixels)').onChange(restyle);
  edgeWidth.show(look.edgeStyle === 'fat');
  const lighting = rendering.addFolder('Lighting');
  const lights = [lighting.add(look, 'shininess', 0, 100, 1).name('Shininess').onChange(restyle),
    lighting.add(look, 'specular', 0, 1, 0.05).name('Specular').onChange(restyle),
    lighting.add(look, 'ambient', 0, 5, 0.05).name('Ambient light').onChange(restyle),
    lighting.add(look, 'light', 0, 6, 0.05).name('Headlight').onChange(restyle)];
  // The four above back to their defaults, nothing else.
  lighting.add({ reset: () => {
    for (const k of ['shininess', 'specular', 'ambient', 'light'] as const) look[k] = DEFAULT_RENDER[k];
    for (const c of lights) c.updateDisplay();
    restyle();
  } }, 'reset').name('Reset lighting to defaults');
  const occlusion = rendering.addFolder('Ambient Occlusion');
  occlusion.add(look, 'ao').name('Ambient occlusion').onChange(restyle);
  occlusion.add(look, 'aoIntensity', 0, 10, 0.1).name('AO intensity').onChange(restyle);
  occlusion.add(look, 'aoRadius', 4, 128, 1).name('AO radius (pixels)').onChange(restyle);
  occlusion.add(look, 'aoQuality', ['Performance', 'Low', 'Medium', 'High', 'Ultra']).name('AO quality')
    .onChange(restyle);
  const capStyle = sectionFolder.add(look, 'capStyle', { 'Drawing (beige)': 'drawing', 'Part colours': 'parts' })
    .name('Cap style').onChange(restyle);
  const hatchWidth = sectionFolder.add(look, 'hatchWidth', 0.25, 4, 0.01).name('Hatch width (pixels)')
    .onChange(restyle);

  const step = gui.addFolder('B-Rep Meshing');
  const settings = viewer.settings;
  const shown = () => step.controllersRecursive().forEach((c) => c.updateDisplay());
  // Settings set at once: the fixes' values into the object their checkboxes are bound to.
  const assign = (m: Partial<TessellationSettings>) => {
    const { healFixes, ...rest } = m;
    Object.assign(settings, rest);
    if (healFixes) Object.assign(settings.healFixes, healFixes);
    shown();
  };
  // The device's class (device.ts), detected or chosen: choosing one also sets its profile.
  const device = { choice: (viewer.device === viewer.detectedDevice ? 'auto' : viewer.device) as DeviceClass | 'auto' };
  step.add(device, 'choice', { [`Auto (${viewer.detectedDevice})`]: 'auto', Phone: 'phone', Tablet: 'tablet',
    Desktop: 'desktop' }).name('Device').onChange((c: DeviceClass | 'auto') => {
    setDeviceOverride(c === 'auto' ? undefined : c);
    viewer.device = c === 'auto' ? viewer.detectedDevice : c;
    Object.assign(settings, profileSettings(DEVICE_PROFILES[viewer.device]));
    shown();
  });
  step.add(settings, 'backend', [...BACKEND_NAMES]).name('Backend');
  // (For the parts the backend fails; the backend itself counts as none.)
  step.add(settings, 'fallback', ['none', ...BACKEND_NAMES]).name('Fallback');
  // What the meshes are for: each face judged by it, the fallback asked and a face in error withheld (tessellation.ts).
  step.add(settings, 'target', Object.fromEntries(TARGET_NAMES.map((t) => [t[0]!.toUpperCase() + t.slice(1), t])))
    .name('Target');
  step.add(settings, 'profile', { Coarse: 'coarse', Medium: 'medium', Fine: 'fine', Custom: 'custom' })
    .name('Profile').onChange((p: typeof settings.profile) => {
      if (p !== 'custom') Object.assign(settings, profileSettings(p));
      shown();
    });
  // Any deflection moved: custom (the others as they were: the angles are independent).
  const custom = () => {
    settings.profile = 'custom';
    shown();
  };
  step.add(settings, 'linearDeflection', 0.001, 10).name('Deflection (mm)').onChange(custom);
  step.add(settings, 'angularDeflection', 1, 90).name('Angle (degrees)').onChange(custom);
  step.add(settings, 'edgeAngularDeflection', 1, 90).name('Edge angle (degrees)').onChange(custom);
  step.add(settings, 'timeout', 0, 600, 1).name('Timeout (s, 0: none)');
  step.add(settings, 'cache').name('Cache (IndexedDB)');
  // Healing (cad-heal), before meshing; its fixes under a disclosure, closed.
  step.add(settings, 'heal').name('Heal B-reps');
  const fixes = step.addFolder('Healing fixes').close();
  for (const f of HEAL_FIXES) fixes.add(settings.healFixes, f);
  fixes.add(settings, 'healFit').name('Fit (mm)');
  // tess-kerne's own settings (read only where it's the backend or the fallback), under a disclosure, closed; its
  // debugging switch in a folder of its own, named so.
  const kerne = step.addFolder('tess-kerne').close();
  kerne.add(settings, 'minAngle', 0, MAX_MIN_ANGLE_DEGREES, 0.5).name('Min angle (degrees)');
  kerne.addFolder('Debugging').close().add(settings, 'keepFailing').name('Keep faces that would fail');
  step.add({ reload: () => meshAgain() }, 'reload').name('Mesh again');
  step.add({ defaults: () => assign(defaultSettings(DEVICE_PROFILES[viewer.device])) }, 'defaults').name('Defaults');
  step.add({ clear: () => viewer.clearCache().then(() => say('cache cleared'),
    (e: Error) => say(`cache: ${e.message}`, true)) }, 'clear').name('Clear cache');

  // The tree panel: a new one for each model; refreshed (at most once a frame) as meshes arrive.
  let panel: TreePanel | undefined;
  // The tree is closed until there's a model, then opens, unless the user has closed it (or on narrow screens,
  // phones, where it would cover the view: there it and these controls start closed, over the view when opened).
  const narrow = matchMedia('(max-width: 700px)').matches;
  if (narrow) gui.close();
  const tree = { open: false, detail: false, closedByHand: false };
  let openControl: { setValue(v: boolean): unknown } | undefined;
  // Opened and closed eased when the user does it (the control, its key, the panel's tab), at once otherwise (a link,
  // the API, a model opening it).
  let instantly = false;
  const instant = (f: () => void) => {
    instantly = true;
    try { f(); } finally { instantly = false; }
  };
  const sidePanel = addSideHandle(treeElement.parentElement!, (open) => openControl?.setValue(open));
  const setOpen = (open: boolean) => sidePanel.show(open, instantly);
  sidePanel.show(tree.open, true);
  // The panel's width changed (opened, closed, dragged): drawn again, for the gnomon, which follows its edge where the
  // panel lies over the view (narrow screens: the view's size unchanged, nothing else would draw it).
  new ResizeObserver(() => viewer.redraw()).observe(treeElement.parentElement!);
  // The selection: the tree's and the 3D view's, one; highlighted, described, zoomed to.
  let selected: readonly number[] = [];
  /**
   * The node of the tree's row under the mouse, or Pick...'s list's, if any (highlighted as the 3D view's hover is).
   */
  let treeHovered: number | undefined;
  /**
   * The node the tree's cursor moved to (tree-panel.ts's onCursor: a drag of it with a finger, keys, clicks, picks),
   * highlighted until the mouse moves onto something else (the latest wins; not rows scrolled under a still mouse, as
   * a key's move scrolls them): where touch screens have no hover, a drag of the cursor shows which geometry each
   * row is.
   */
  let cursorNode: number | undefined;
  // The node highlighted (the tree's cursor's, else under the mouse: the tree's row, else the view's pick at the pick
  // level), which Details describes while nothing is selected.
  let hoveredNode: number | undefined;
  /** Pick...'s list, while it's open (pick-list.ts). */
  let pickListShown: { redraw(): void } | undefined;
  // Reveal selected's name as the reveals now are, and the controls that act on the selection enabled only while
  // something is selected (set once the Selection folder is made).
  let selectionControls = () => {};
  // (Fat edges made again when its overlays change: a selected edge's are drawn fat too.)
  const highlighter = new Highlighter(() => viewer.fatEdges.invalidate());
  // (The caps of a part tinted as its faces are.)
  viewer.sections.tintOf = (mesh) => highlighter.tintOf(mesh);
  recolour = () => highlighter.setColor(parseInt(look.selectionColor.slice(1), 16));
  recolour();
  // Multi-select and Details on by default.
  const selection = { level: 'part' as PickLevel, multi: true, instances: false, details: true };
  // The objects the highlight covered: a selected part's or face's mesh may arrive after it was selected (always so
  // when meshing again restores the selection: the selection comes back with the tree, the meshes later, each in a
  // new object); it's then highlighted (and described) again.
  let lit: readonly object[] = [];
  const litChanged = (pieces: readonly { object: object }[]) => pieces.length !== lit.length ||
    pieces.some((p, i) => p.object !== lit[i]);
  const highlight = () => {
    const nodes = viewer.nodes;
    lit = [];
    if (!nodes) return highlighter.clear();
    const others = selection.instances ? selected.filter((id) => nodes.nodes[id]!.kind === 'part').flatMap(
      (id) => instancesOf(nodes, id)) : [];
    const pieces = piecesOf(nodes, selected);
    lit = pieces.map((p) => p.object);
    highlighter.apply(pieces, piecesOf(nodes, others));
    viewer.triangleEdges.select(pieces);
    viewer.redraw();
  };
  // The failed faces' causes (problems.ts), read again only when the model's diagnostics change (a new list, or more
  // pushed onto it as meshing ends).
  let causesFor: { of: unknown; n: number; map: Map<number, string> } | undefined;
  const causes = () => {
    const d = viewer.model?.diagnostics ?? [];
    if (causesFor?.of !== d || causesFor.n !== d.length) causesFor = { of: d, n: d.length, map: faceCausesOf(d) };
    return causesFor.map;
  };
  // The details stay while they describe a selection, and fade as the status line does while there's none.
  const detailsShown = autoHide(detailsElement);
  const describe = () => {
    const was = detailsElement.hidden;
    detailsElement.hidden = !selection.details;
    if (!selection.details || !viewer.nodes) return;
    // (Nothing selected: what's highlighted, kept shown while it is.)
    const lit = !selected.length && hoveredNode !== undefined;
    const ids = lit ? [hoveredNode!] : selected;
    const text = details(viewer.nodes, ids, causes(), viewer.graph?.sources, lit ? 'Highlighted' : 'Selected')
      .join('\n');
    if (text !== detailsElement.textContent || was) detailsShown(ids.length > 0);
    detailsElement.textContent = text;
  };
  /** Sets the selection; from the 3D view (or code), the tree follows. */
  const select = (ids: readonly number[], source: 'tree' | 'pick' | 'api' | 'id' | 'list' = 'api', reveal = true) => {
    selected = [...new Set(ids)];
    // A selection made while meshing again replaces the one being restored.
    if (source !== 'api' && restore) restore.selected = [];
    if (source !== 'tree') panel?.select(selected, reveal);
    // Override Appearance..., if open, follows a selection of one node: it shows the node last right-clicked or last
    // selected alone, whichever came last; none or several selected leave it as it is.
    if (selected.length === 1 && appearanceOpen()) editAppearance(selected[0]!, false);
    hooks.onEvent?.({ type: 'select', source, ids: selected });
    // (Pick...'s list, if open, drawing the selection as the tree does.)
    pickListShown?.redraw();
    zoomSelected.enable(selected.length > 0);
    selectionControls();
    highlight();
    describe();
  };
  // A node's context menu, from a right-click or long press on its row in the tree or on it in the view. Hide and Show
  // set each node's own override's visibility, as Override Appearance... would, keeping the rest of it; Hide others and
  // Show others hide and show what those of Selection do (NodeModel.others); Remove Appearance Override (when one has
  // an override) clears them. Each on the node, or on the whole selection when the node is in it with others; Show all
  // as its button; Override Appearance... on the node alone. At once, recorded node by node (Hide and Show others as
  // the overrides they changed), the open panel following. Then Selection's actions: Select parent and Select children
  // on the same nodes as Hide, the rest (Hide selected and Show selected last) as their buttons.
  // Hide others or Show others of `ids` (NodeModel.others, by setHidden's rules), recorded as the overrides that
  // changed, node by node (a removed one as none), so a replay sets exactly those.
  const othersRecorded = (hidden: boolean, ids: readonly number[]) => {
    const nodes = viewer.nodes;
    if (!nodes) return;
    const text = (o: object) => JSON.stringify(o);
    const before = new Map(nodes.overrides().map(({ path, ...o }) => [path, text(o)]));
    hideOthers(hidden, nodes.others(ids));
    const changed: [string, AppearanceOverride][] = [];
    const after = new Set<string>();
    for (const { path, ...o } of nodes.overrides()) {
      after.add(path);
      if (before.get(path) !== text(o)) changed.push([path, o]);
    }
    for (const path of before.keys()) if (!after.has(path)) changed.push([path, {}]);
    for (const [path, override] of changed) {
      const t = nodes.find(path);
      if (t !== undefined) hooks.onEvent?.({ type: 'appearance', id: t, override });
    }
  };
  // A node's menu (the tree's row's, or the view's for what was clicked: `header` then, the node as its row shows it).
  const nodeMenu = (id: number, x: number, y: number, header = false, pick?: () => void) => {
    const nodes = viewer.nodes, graph = viewer.graph;
    if (!nodes) return;
    // Its errors and warnings, and everything's in it (problems.ts's itemDiagnostics): an item only if there are any.
    const mine = graph ? itemDiagnostics(nodes, id, viewer.model?.diagnostics ?? [], (part) => {
      const m = graph.modelOf(part);
      return m && modelIds(m);
    }) : [];
    const errors = mine.filter((d) => d.severity === 'error').length;
    // (The target's warnings not counted, as the problems dialog's title doesn't: problems.ts.)
    const warnings = mine.filter((d) => d.severity === 'warning' && !targetWarning(d)).length;
    const name = nodes.nodes[id]!.name;
    const targets = selected.length > 1 && selected.includes(id) ? [...selected] : [id];
    const each = (o: (t: number) => AppearanceOverride) => {
      const list = targets.map((t) => [t, o(t)] as const);
      appearance((m) => { for (const [t, v] of list) m.setOverride(t, v); });
      for (const [t, v] of list) hooks.onEvent?.({ type: 'appearance', id: t, override: v });
    };
    // (On several: how many, `Hide 5`; Remove's those with an override, which it changes.)
    const many = (label: string, n: number) => (targets.length > 1 ? `${label} ${compact(n)}` : label);
    const overridden = targets.filter((t) => nodes.ownOverride(t)).length;
    // (Hide and Show greyed where they'd change nothing: every node already hidden or shown, itself or inherited.
    // Every node revealed already: Exit reveal in Reveal's place, every reveal gone, as Selection's.)
    const looks = targets.map((t) => nodes.look(t));
    showMenu(x, y, [
      // Hide takes away a reveal first (a node can't be both).
      { label: many('Hide', targets.length), disabled: looks.every((l) => l.hidden), action: () => each((t) => {
        const { reveal: _, ...own } = nodes.ownOverride(t) ?? {};
        return { ...own, hidden: true };
      }) },
      { label: many('Show', targets.length), disabled: looks.every((l) => !l.hidden),
        action: () => each((t) => ({ ...nodes.ownOverride(t), hidden: false })) },
      looks.every((l) => l.reveal === true) ? { label: 'Exit reveal', action: () => press(revealControl) }
        : { label: many('Reveal', targets.length),
          action: () => each((t) => ({ ...nodes.ownOverride(t), reveal: true })) },
      { label: 'Hide others', action: () => othersRecorded(true, targets) },
      { label: 'Show others', action: () => othersRecorded(false, targets) },
      { label: 'Show all', action: () => press(showAllControl) },
      { label: 'Override Appearance...', action: () => editAppearance(id) },
      ...(overridden ? [{ label: many('Remove Appearance Override', overridden),
        action: () => each(() => ({})) }] : []),
      ...(pick ? [{ label: 'Pick...', divider: true, action: pick }] : []),
      { label: 'Select parent', divider: !pick, action: () => ui.selectParent(targets) },
      { label: 'Select children', action: () => ui.selectChildren(targets) },
      // (Those acting on the selection greyed while nothing is selected, as their buttons are; Exit reveal not.)
      { label: 'Select none', disabled: !selected.length, action: selectNone },
      { label: 'Select all', action: () => ui.selectAll() },
      { label: 'Invert selection', disabled: !selected.length, action: () => ui.invertSelection() },
      { label: 'Select by ID...', action: () => void selectById() },
      { label: 'Hide selected', disabled: !selected.length, action: () => press(hideControl) },
      { label: 'Show selected', disabled: !selected.length, action: () => press(showControl) },
      { label: revealName(), disabled: !selected.length && !nodes.revealing, action: () => press(revealControl) },
      ...(errors + warnings ? [{ label: `${count(errors, 'Error')}, ${count(warnings, 'Warning')}...`,
        divider: true, action: () => void showProblems(name, mine, nodes.nodes[id]!.face ? name
          : `${name} and everything in it`) }] : []),
    ], header ? nodeLabel(nodes, id) : undefined);
  };
  viewer.onModel = (nodes) => {
    // Save... saves the file of the model shown (a load that fails before showing its model leaves the last one).
    saving = last;
    saveControl?.enable(!!saving);
    exportControl?.enable(!!saving);
    screenshotControl?.enable(!!saving);
    panel?.dispose();
    closeMenu();
    closeAppearance();
    closePickList();
    highlighter.clear();
    selected = [];
    viewer.triangleEdges.select([]);
    zoomSelected.disable();
    panel = new TreePanel(treeElement, nodes);
    panel.multi = () => selection.multi;
    panel.onSelect = (ids) => select(ids, 'tree');
    panel.onContextMenu = nodeMenu;
    panel.onHover = (id, moved) => {
      treeHovered = id;
      if (moved) cursorNode = undefined;
      hover();
    };
    panel.onCursor = (id) => {
      cursorNode = id;
      hover();
    };
    treeHovered = undefined;
    cursorNode = undefined;
    hoveredNode = undefined;
    if (tree.detail) panel.setDetail(true);
    if (restore) {
      // Exactly the overrides before (the file's own hiding giving way to them).
      restore.lost = ui.setOverrides(restore.overrides);
      panel.setExpanded(restore.expanded.flatMap((p) => nodes.find(p) ?? []));
      restoreNodes();
      anchorTree();
    } else resetPlanes();
    if (!narrow && !tree.closedByHand && !tree.open) instant(() => openControl?.setValue(true));
    selectionControls();
    describe();
  };
  let detailControl: { updateDisplay(): unknown; setValue(v: boolean): unknown } | undefined;
  /** The node picked at the pick level, or none (picking faces turns the tree's detail on). */
  const picked = (nodes: NodeModel, p: TreePanel, hit: Pick | undefined) => {
    detailToPick(nodes, p);
    return hit && nodeForPick(nodes, hit.object, hit.faceIndex, selection.level, hit.item);
  };
  /** Picking faces needs their nodes: the tree shows detail from then on. */
  const detailToPick = (nodes: NodeModel, p: TreePanel) => {
    if (selection.level !== 'detail' || nodes.hasDetail()) return;
    tree.detail = true;
    p.setDetail(true);
    detailControl?.updateDisplay();
  };
  // What the pointer's over, highlighted at the pick level (the last kept, for a change of level); or the tree's row
  // under the mouse, its node; or before both the tree's cursor's node.
  let hovering: Pick | undefined;
  const hover = () => {
    const nodes = viewer.nodes;
    const node = cursorNode ?? treeHovered;
    viewer.setHighlight(!nodes ? undefined : node !== undefined ? highlightForNode(nodes, node)
      : hovering ? highlightForPick(nodes, hovering, selection.level) : undefined);
    // The tree marks what the view highlights (its node at the pick level; the tree's detail left as it is, so a face
    // without its node is its part's), on its row or its nearest ancestor's drawn.
    const picked = nodes && hovering && node === undefined ? nodeForPick(nodes, hovering.object,
      hovering.faceIndex, selection.level, hovering.item) : undefined;
    panel?.markHovered(cursorNode ?? picked);
    const now = nodes ? node ?? picked : undefined;
    if (now === hoveredNode) return;
    hoveredNode = now;
    if (!selected.length) describe();
  };
  viewer.onHover = (hit) => {
    hovering = hit;
    cursorNode = undefined;
    hover();
  };
  // A right-click or long press on the view: the node there gets the tree's menu and the tree's focus (outlined), the
  // selection left as it is; on nothing, no menu, the cursor where it was, its node's highlight gone.
  const cursorOff = () => {
    cursorNode = undefined;
    hover();
  };
  viewer.onContextPick = (hit, at) => {
    const nodes = viewer.nodes;
    if (!nodes || !panel) return;
    const id = picked(nodes, panel, hit);
    if (id === undefined) {
      cursorOff();
      return;
    }
    panel.setFocus(id);
    nodeMenu(id, at.clientX, at.clientY, true, () => pickList(at.clientX, at.clientY));
  };
  // Pick...: everything along the line of sight through the point the view's menu was asked for, at the pick level
  // (pick-list.ts), the nodes there selected as the tree's rows are (recorded as the list's selections), the row
  // under the mouse highlighted as the tree's is, its cursor's node drawn as an alert until it closes.
  const pickList = (clientX: number, clientY: number) => {
    const nodes = viewer.nodes;
    if (!nodes || !panel) return;
    const picks = viewer.picksAt(clientX, clientY);
    detailToPick(nodes, panel);
    const ids = nodesAlong(nodes, picks, selection.level);
    if (!ids.length) {
      void showDialog({ title: 'Pick', body: ['Nothing is drawn along the line of sight there.'],
        buttons: [{ label: 'OK', value: 'ok', primary: true }] });
      return;
    }
    // (The highlight the menu's press left on its node, in the view and the tree, goes: the list's rows highlight.)
    cursorOff();
    pickListShown = showPickList({ model: nodes, ids, selected: () => selected, multi: () => selection.multi,
      style: rowColours,
      onSelect: (s) => {
        select(s, 'list', true);
        pickListShown?.redraw();
      },
      onHover: (h) => {
        treeHovered = h;
        cursorNode = undefined;
        hover();
      },
      onCursor: (c) => viewer.alertNodes([c]),
      onClose: () => {
        pickListShown = undefined;
        viewer.alertNodes([]);
      } });
  };
  viewer.onPick = (hit, keys) => {
    const nodes = viewer.nodes;
    if (!nodes || !panel) return;
    const id = picked(nodes, panel, hit);
    // The tree's focus (outlined) on what was clicked; on nothing, where it was, its node's highlight gone.
    if (id !== undefined) panel.setFocus(id);
    else cursorOff();
    // What's picked is what the view then turns about, the view as it is.
    if (hit) viewer.orbitAbout(hit.point);
    const add = keys.add || selection.multi;
    hooks.onEvent?.({ type: 'pick', clientX: keys.clientX, clientY: keys.clientY, add, ...(id !== undefined ? { id }
      : {}), ...(hit ? { point: hit.point.toArray() } : {}) });
    if (id === undefined) return add ? undefined : select([], 'pick');
    // (Something selected, clicked again, comes out of the selection, adding or not.)
    select(selected.includes(id) ? selected.filter((s) => s !== id) : add ? [...selected, id] : [id], 'pick');
  };
  // Once a frame while meshes arrive; `refreshed` settles after (for cadViewer.idle).
  let refresh = false;
  let refreshed = Promise.resolve();
  viewer.onPhase = phase;
  viewer.onMeshes = () => {
    if (refresh) return;
    refresh = true;
    let done!: () => void;
    refreshed = new Promise((resolve) => { done = resolve; });
    requestAnimationFrame(() => {
      refresh = false;
      // Settled first, so a throw below can't leave idle() waiting; what awaits it runs after this callback anyway.
      done();
      restoreNodes();
      if (selected.length && viewer.nodes && litChanged(piecesOf(viewer.nodes, selected))) {
        highlight();
        describe();
      }
      panel?.refresh();
      anchorTree();
    });
  };
  // Scrolling or clicking in the tree while meshing again ends keeping its top row.
  for (const e of ['wheel', 'pointerdown', 'keydown', 'touchstart'] as const) {
    treeElement.addEventListener(e, () => { if (restore) delete restore.top; }, { passive: true });
  }
  // Hiding faces changes materials: the highlight comes off first, and goes back on after.
  const transparency = { opacity: 0.3 };
  /**
   * Override Appearance... (appearance-dialog.ts): one node's override set exactly, as chosen, in a panel that stays
   * open (its node the last asked for).
   */
  let fromPanel = false;
  const editAppearance = (id: number, focus = true) => {
    const nodes = viewer.nodes, graph = viewer.graph;
    const n = nodes?.nodes[id];
    if (!nodes || !n) return;
    showAppearance({
      describe: () => {
        // The file's opacity of what it draws: its part's or its face's material's; below an assembly, the first
        // part's (and whether its parts differ).
        const parts: number[] = [];
        const under = (m: number): void => {
          const k = nodes.nodes[m]!;
          if (k.kind === 'part') parts.push(m);
          else if (k.kind === 'assembly') for (const c of nodes.children(m)) under(c);
        };
        under(nodes.partOf(id));
        const alphas = parts.map((p) => graph?.fileOpacity(nodes.nodes[p]!.object!, n.face?.source) ?? 1);
        return { name: n.name, own: nodes.ownOverride(id), inherited: nodes.inherited(id),
          file: { alpha: alphas[0] ?? 1, varies: alphas.some((a) => a !== alphas[0]) },
          lines: isLineKind(n.kind) };
      },
      // As the slider moves, shown only; once made, set and recorded.
      set: (o, final) => {
        if (viewer.nodes !== nodes) return;
        fromPanel = true;
        try {
          if (final) ui.setOverride(id, o);
          else appearance((m) => m.setOverride(id, o));
        } finally {
          fromPanel = false;
        }
      },
    }, focus);
  };
  // A change of the appearance overrides: hiding (what's drawn) or opacity (materials).
  const appearance = (change: (model: NodeModel) => void) => {
    if (!panel) return;
    highlighter.clear();
    change(panel.model);
    viewer.appearanceChanged();
    selectionControls();
    panel.redraw();
    highlight();
    describe();
    // (The open Override Appearance... shows its node's override as it now is.)
    if (!fromPanel) refreshAppearance();
  };
  const hide = (hidden: boolean, ids: readonly number[] = selected) => appearance((m) => m.setHidden(ids, hidden));
  // Hide others and Show others (Selection's, and the menu's): every reveal gone, then the others hidden or shown.
  const hideOthers = (hidden: boolean, others: readonly number[]) => appearance((m) => {
    m.clearReveal();
    m.setHidden(others, hidden);
  });
  /**
   * What a click could select at the pick level (Select all): every part or assembly shown, or every face and edges and
   * vertices group shown (a line or point picked is its group: selection.ts's nodeForPick).
   */
  const everything = (): number[] | undefined => {
    const nodes = viewer.nodes;
    if (!nodes || !panel) return undefined;
    // Faces, edges and vertices need their nodes, as picking them does.
    if (selection.level === 'detail' && !nodes.hasDetail()) {
      tree.detail = true;
      panel.setDetail(true);
      detailControl?.updateDisplay();
    }
    // What's hidden can't be clicked, so it isn't selected.
    const shown = (id: number) => !nodes.hiddenInTree(id);
    const parts = nodes.nodes.filter((n) => n.kind === 'part' && shown(n.id)).map((n) => n.id);
    const ids = selection.level === 'part' ? parts : selection.level === 'assembly'
      ? parts.map((id) => nodes.nodes[id]!.parent >= 0 ? nodes.nodes[id]!.parent : id)
      : parts.flatMap((id) => nodes.children(id).flatMap((g) => nodes.nodes[g]!.kind === 'faces'
        ? nodes.children(g) : [g])).filter(shown);
    return ids;
  };
  const selectNone = () => select([]);
  // STEP ids typed or pasted (as the problems dialog's Copy IDs copies them).
  const selectById = async () => {
    const r = await showDialog({ title: 'Select by ID', body: ['STEP instance ids, separated by spaces: #123 or ' +
      '123. Every placement of a part is selected, and faces through the tree\'s detail.'],
    input: { label: 'IDs', placeholder: '#123 #456 789', lines: 4 },
    buttons: [{ label: 'Select', value: 'select', primary: true }, { label: 'Cancel', value: 'cancel' }] });
    if (r.button === 'select' && r.input) ui.selectByIds(r.input);
  };
  const ui: Ui = {
    updates,
    panel: () => panel,
    selected: () => selected,
    select: (ids, source = 'api') => select(ids, source),
    selection,
    hideSelected: () => hide(true),
    showSelected: () => hide(false),
    // (Exit reveal while anything is revealed: every reveal gone.)
    revealSelected: () => {
      if (viewer.nodes?.revealing) appearance((m) => m.clearReveal());
      else if (selected.length) appearance((m) => m.setRevealed(selected));
    },
    hideOthers: () => {
      const nodes = viewer.nodes;
      if (nodes && selected.length) hideOthers(true, nodes.others(selected));
    },
    showOthers: () => {
      const nodes = viewer.nodes;
      if (nodes && selected.length) hideOthers(false, nodes.others(selected));
    },
    // (Edges, curves and points aren't made transparent: a wireframe stays as it is.)
    setOpacity: (alpha) => {
      if (selected.length) appearance((m) => m.setOpacity(selected, alpha ?? 'default'));
    },
    // (Every reveal gone too, as with Hide others and Show others.)
    showAll: () => appearance((m) => {
      m.clearReveal();
      m.showAll();
    }),
    zoomSelected: () => {
      if (!viewer.nodes || !selected.length) return viewer.zoomAll();
      viewer.zoomTo(sphereOf(piecesOf(viewer.nodes, selected)));
    },
    selectParent: (ids = selected) => {
      const nodes = viewer.nodes;
      if (!nodes) return;
      select([...new Set(ids.map((id) => nodes.nodes[id]!.parent).filter((p) => p >= 0))]);
    },
    selectChildren: (ids = selected) => {
      const nodes = viewer.nodes;
      if (!nodes) return;
      // What the tree shows below each: a part's faces, edges and vertices only with its detail on (children() gives
      // none without). None at all: the selection as it was.
      const children = [...new Set(ids.flatMap((id) => nodes.children(id)))];
      if (children.length) select(children);
    },
    selectAll: () => {
      const ids = everything();
      // Shown in the tree, every branch it needs unfolded (before, nothing was revealed).
      if (ids) select(ids);
    },
    invertSelection: () => {
      const now = new Set(selected), ids = everything();
      if (ids) select([...new Set(ids)].filter((id) => !now.has(id)));
    },
    selectByIds: (text) => {
      const { ids, bad } = parseIds(text);
      const nodes = viewer.nodes;
      if (!nodes || !panel) return { selected: 0, found: [], missing: ids, bad };
      const wanted = new Set(ids);
      let found = nodesWithIds(nodes, wanted);
      const has = new Set(stepIdsOf(nodes, found));
      // Faces have nodes only with the tree's detail, made per part when first asked for: the detail turned on, and
      // the nodes made, for the parts with faces of the ids not found.
      const parts = partsWithFaces(nodes, new Set(ids.filter((id) => !has.has(id))));
      if (parts.length) {
        if (!nodes.hasDetail()) {
          tree.detail = true;
          panel.setDetail(true);
          detailControl?.updateDisplay();
        }
        for (const p of parts) nodes.children(p);
        found = nodesWithIds(nodes, wanted);
      }
      const hit = new Set(stepIdsOf(nodes, found));
      select(found, 'id');
      const missing = ids.filter((id) => !hit.has(id));
      say(`selected ${found.length} for ${ids.length - missing.length} of ${ids.length} IDs` +
        (missing.length ? `; not found: ${formatIds(missing, 60)}` : '') +
        (bad.length ? `; not IDs: ${bad.slice(0, 5).join(' ')}${bad.length > 5 ? ' ...' : ''}` : ''),
      !!(missing.length || bad.length) && !found.length);
      return { selected: found.length, found: [...hit], missing, bad };
    },
    details: () => (viewer.nodes ? details(viewer.nodes, selected, causes(), viewer.graph?.sources) : []),
    openUrl,
    openFiles: async (files, read) => (await openFiles(files, read)) ?? { error: 'no files' },
    currentUrl: () => last?.url,
    refreshed: () => refreshed,
    treeSettled: () => sidePanel.settled(),
    opened: () => opening,
    source: () => last,
    linkDeviceDefaults: () => linkDefaults.on,
    setSections: (s) => {
      for (const a of AXES) Object.assign(cut[a], s[a]);
      cut.caps = s.caps;
      for (const c of sectionFolder.controllersRecursive()) c.updateDisplay();
      recut();
    },
    setMeshing: (m) => assign(knownBackends(m)),
    setRender: (r) => {
      Object.assign(look, r);
      for (const c of rendering.controllersRecursive()) c.updateDisplay();
      capStyle.updateDisplay();
      hatchWidth.updateDisplay();
      edgeWidth.show(look.edgeStyle === 'fat');
      restyle();
    },
    setTree: (t) => {
      if (t.detail !== undefined && t.detail !== tree.detail) detailControl?.setValue(t.detail);
      const open = t.open;
      if (open !== undefined && open !== tree.open) instant(() => openControl?.setValue(open));
    },
    setPickLevel: (level) => {
      selection.level = level;
      for (const c of selFolder.controllersRecursive()) c.updateDisplay();
      hover();
    },
    setInstances: (on) => {
      selection.instances = on;
      for (const c of selFolder.controllersRecursive()) c.updateDisplay();
      highlight();
    },
    setHidden: (ids, hidden) => hide(hidden, ids),
    setOverride: (id, o) => {
      appearance((m) => m.setOverride(id, o));
      hooks.onEvent?.({ type: 'appearance', id, override: o });
    },
    setOverrides: (list, slots) => {
      let missing: string[] = [];
      appearance((m) => { missing = m.setOverrides(list, slots); });
      return missing;
    },
    tree: () => ({ open: tree.open, detail: tree.detail }),
    views: () => ({ ...looking }),
    lookToward: (dir, up, shift) => viewer.onCubeLook!({ dir: [dir[0]!, dir[1]!, dir[2]!],
      up: [up[0]!, up[1]!, up[2]!] }, shift),
    setViews: (v) => {
      Object.assign(looking, v);
      fitControl.updateDisplay();
      motionControl.updateDisplay();
    },
    edgeDetection: () => ({ ...viewer.edgeDetection }),
    setEdgeDetection,
    detectEdges,
    empty: () => {
      say('Open a file (or drop one here), or load one by URL');
      report({ empty: true });
    },
    say,
    notice,
    gui,
    get onEvent() { return hooks.onEvent; },
    set onEvent(f) { hooks.onEvent = f; },
    pickAt: (clientX, clientY, add) => viewer.onPick?.(viewer.pickAt(clientX, clientY), { add, clientX, clientY }),
  };
  // Selection: picking and selecting, then Details, hiding and showing, transparency. Tree: the panel.
  const pickControl = selFolder.add(selection, 'level', { 'Assembly': 'assembly', 'Part': 'part',
    'Face, edge, curve, vertex': 'detail' }).name('Pick').onChange(hover);
  // (Its name short, its longest choice not: the pulldown more of the row than lil-gui's 55%, whose shown choice wraps
  // out of sight past its width, so "Face, edge, curve, vertex" lost "vertex".)
  pickControl.domElement.style.setProperty('--name-width', '30%');
  selFolder.add(selection, 'multi').name('Multi-select');
  selFolder.add(selection, 'instances').name('All instances').onChange(highlight);
  selFolder.add(selection, 'details').name('Selected details').onChange(describe);
  const parentControl = selFolder.add({ parent: () => ui.selectParent() }, 'parent').name('Select parent');
  const childrenControl = selFolder.add({ children: () => ui.selectChildren() }, 'children').name('Select children');
  const noneControl = selFolder.add({ none: selectNone }, 'none').name('Select none');
  selFolder.add(ui, 'selectAll').name('Select all');
  const invertControl = selFolder.add(ui, 'invertSelection').name('Invert selection');
  selFolder.add({ byId: selectById }, 'byId').name('Select by ID...');
  const hideControl = selFolder.add(ui, 'hideSelected').name('Hide selected');
  const showControl = selFolder.add(ui, 'showSelected').name('Show selected');
  const revealControl = selFolder.add(ui, 'revealSelected').name('Reveal selected');
  // Reveal selected, or Exit reveal while anything is revealed (the name recorded as pressed); its key's hint kept.
  const revealName = () => viewer.nodes?.revealing ? 'Exit reveal' : 'Reveal selected';
  const nameReveal = () => {
    const name = revealName();
    if (revealControl._name === name) return;
    const key = revealControl.$name.querySelector('.cv-key');
    revealControl.name(name);
    if (key) revealControl.$name.append(key);
  };
  const hideOthersControl = selFolder.add(ui, 'hideOthers').name('Hide others');
  const showOthersControl = selFolder.add(ui, 'showOthers').name('Show others');
  const showAllControl = selFolder.add(ui, 'showAll').name('Show all');
  // Transparency: the selection at this opacity, or back to the file's (folded, as every folder starts).
  const transparent = selFolder.addFolder('Transparency');
  transparent.add(transparency, 'opacity', 0.05, 1, 0.05).name('Opacity');
  const makeControl = transparent.add({ make: () => ui.setOpacity(transparency.opacity) }, 'make')
    .name('Make transparent');
  const restoreControl = transparent.add({ restore: () => ui.setOpacity(undefined) }, 'restore')
    .name('Restore opacity');
  // Greyed while nothing is selected: each would do nothing (Invert selection would select all, as Select all does).
  // Exit reveal, Reveal selected's name while anything is revealed, stays enabled.
  selectionControls = () => {
    nameReveal();
    const any = selected.length > 0;
    for (const c of [parentControl, childrenControl, noneControl, invertControl, hideControl, showControl,
      hideOthersControl, showOthersControl, makeControl, restoreControl]) c.enable(any);
    revealControl.enable(any || !!viewer.nodes?.revealing);
  };
  selectionControls();
  openControl = treeFolder.add(tree, 'open').name('Show the tree').onChange((open: boolean) => {
    setOpen(open);
    if (!open && viewer.nodes) tree.closedByHand = true;
  });
  detailControl = treeFolder.add(tree, 'detail').name('Faces, edges, curves, vertices')
    .onChange((on: boolean) => {
      panel?.setDetail(on);
      // (What the view highlights may now have its own row.)
      hover();
    });
  treeFolder.add({ expand: () => panel?.expandAll() }, 'expand').name('Expand all');
  treeFolder.add({ collapse: () => panel?.collapseAll() }, 'collapse').name('Collapse all');

  for (const f of gui.foldersRecursive()) f.close();

  // The keyboard shortcuts (shortcuts.ts): each presses its control, or sets it and finishes the change, as a click
  // would (recorded as that control).
  const press = (c: unknown) => (c as { $button: HTMLElement }).$button.click();
  const set = (c: { setValue(v: unknown): unknown }, v: unknown) => {
    c.setValue(v);
    (c as unknown as { _callOnFinishChange(): void })._callOnFinishChange();
  };
  // Each control's key, greyed after its name (index.html's .cv-key; not on touch screens).
  const hint = (c: unknown, key: string) => (c as { $name: HTMLElement }).$name.append(Object.assign(
    document.createElement('span'), { className: 'cv-key', textContent: key }));
  // The gnomon's menu (a right-click or a long press on its axes or its cube): View's zoom buttons and Look Along an
  // Axis's views, each pressing its button (recorded as that control).
  viewer.onGnomonMenu = ({ clientX, clientY }) => showMenu(clientX, clientY, [
    { label: 'Zoom all', action: () => press(zoomAll) },
    { label: 'Zoom selected', disabled: !selected.length, action: () => press(zoomSelected) },
    ...AXIS_VIEWS.map(({ view: v, name }, i) => ({ label: name, divider: i === 0, action: () => pressView(v, false) })),
  ]);
  hint(zoomAll, 'f');
  hint(zoomSelected, 'f');
  for (const v of AXIS_VIEWS) hint(viewControls.get(v.view), v.key);
  hint(hideControl, 'h');
  hint(showControl, 's');
  hint(openControl, 't');
  hint(triangleEdges, 'g');
  hint(noneControl, 'Space');
  for (const c of [pickControl, detailControl, verticesControl]) hint(c, 'e');
  hint(revealControl, 'r');
  // The hints show where there's a mouse or trackpad (index.html), and once a physical keyboard has been seen (a class
  // on the page, remembered in this browser): a tablet's keyboard alone isn't told to the page any other way.
  const keyboardSeen = () => document.documentElement.classList.add('cv-keyboard');
  try {
    if (localStorage.getItem(KEYBOARD_KEY) === '1') keyboardSeen();
  } catch { /* not remembered */ }
  window.addEventListener('keydown', (e) => {
    if (!document.documentElement.classList.contains('cv-keyboard') && fromKeyboard(e)) {
      keyboardSeen();
      try {
        localStorage.setItem(KEYBOARD_KEY, '1');
      } catch { /* not remembered */ }
    }
    const s = shortcutOf(e);
    if (!s) return;
    e.preventDefault();
    if (s.type === 'zoom') press(selected.length ? zoomSelected : zoomAll);
    else if (s.type === 'view') pressView(s.view, s.shift);
    else if (s.type === 'hide') press(hideControl);
    else if (s.type === 'show') press(showControl);
    else if (s.type === 'tree') set(openControl!, !tree.open);
    else if (s.type === 'selectNone') press(noneControl);
    else if (s.type === 'reveal') press(revealControl);
    else if (s.type === 'centre') viewer.centreUnderMouse();
    else if (s.type === 'detail') {
      // Faces, edges, curves and vertices picked, shown in the tree and drawn; or parts, and neither.
      const on = selection.level !== 'detail';
      set(pickControl, on ? 'detail' : 'part');
      if (tree.detail !== on) set(detailControl!, on);
      if (look.vertices !== on) set(verticesControl, on);
    }
    else set(triangleEdges, nextTriangleEdges(look.triangleEdges, selected.length > 0));
  });

  // Dropped files, anywhere on the page.
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    void openFiles([...e.dataTransfer?.files ?? []]);
  });

  // Opening ?model= at start is the automation layer's (automation.ts), which then applies the view in the address.
  return ui;
}
