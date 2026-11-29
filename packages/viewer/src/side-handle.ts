// The tree panel's width and its opening and closing. Two CSS variables (index.html): --side, the width it has when
// open (the default, or as dragged, remembered in this browser: a convenience, without storage it simply starts at the
// default), and --side-now, the width shown, set only while closed (0) or moving (opening or closing, or dragged);
// the panel and the view follow --side-now, else --side (each watches its own size). body.tree-closed is set once it's
// shut (the tree hidden, out of reach of focus), cleared as it starts to open.
//
// Two handles: a tab at the middle of the panel's right edge, always on screen (at the window's edge while closed),
// whose tap or click opens or closes the panel (its chevron pointing the way it would move) and which drags its
// width; and on mouse screens a thin strip down that edge, which drags it too and whose double click goes back to the
// default width. Dragged narrower than CLOSE_BELOW, the panel closes, and opens again at the width it had before.
// On narrow screens (phones; index.html) the panel lies over the view, 140 pixels by default, and may be dragged to 40
// pixels from the window's right edge.

const KEY = 'cad-viewer.side';
/** As index.html's narrow layout. */
const NARROW = 700;
/** Released narrower than this, a drag closes the panel. */
export const CLOSE_BELOW = 24;
/** How long opening or closing takes, in milliseconds. */
export const DURATION = 250;
/** A press that moves less than this many pixels is a tap (a toggle), not a drag. */
const TAP = 4;

/** Eased from 0 to 1 as t goes from 0 to 1 (clamped): 3t^2 - 2t^3. */
export function smoothstep(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
}

/**
 * The width the panel may have in a window this wide: at least 0, leaving at least 200 pixels of view beside it, or
 * on narrow screens, where it lies over the view, 40; whole pixels.
 */
export function clampWidth(width: number, windowWidth: number): number {
  return Math.round(Math.max(0, Math.min(width, windowWidth - (windowWidth <= NARROW ? 40 : 200))));
}

/** The open width set by dragging (as --side has it; the panel's box adds its border), or undefined for the default. */
export function sideWidth(): number | undefined {
  const s = document.documentElement.style.getPropertyValue('--side');
  return s ? parseFloat(s) : undefined;
}

/** Sets the open width (undefined: the default), not remembered: for replaying a recording. */
export function setSideWidth(width: number | undefined): void {
  const root = document.documentElement;
  if (width === undefined) root.style.removeProperty('--side');
  else root.style.setProperty('--side', `${clampWidth(width, window.innerWidth)}px`);
}

/** The open width in pixels, as laid out (the default's too). */
const openWidth = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--side')) || 0;

/** The panel's opening and closing, for ui.ts. */
export interface SidePanel {
  /** Opens or closes it: eased over DURATION unless `instant` (or the user prefers reduced motion). */
  show(open: boolean, instant?: boolean): void;
  /** Settles once it's done opening or closing (at once when it isn't moving). */
  settled(): Promise<void>;
}

/**
 * Adds the handles to the panel. `toggle` is called with the state a tap or a drag asks for; the caller then calls
 * show (as for its own control), so the panel's state has one owner.
 */
export function addSideHandle(side: HTMLElement, toggle: (open: boolean) => void): SidePanel {
  const root = document.documentElement;
  const remember = (width: number | undefined) => {
    try {
      if (width === undefined) localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, String(width));
    } catch { /* no storage: not remembered */ }
  };
  try {
    const saved = Number(localStorage.getItem(KEY));
    if (saved >= CLOSE_BELOW) setSideWidth(saved);
  } catch { /* no storage: the default */ }
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');

  const strip = document.createElement('div');
  strip.id = 'side-handle';
  strip.title = 'Drag to resize the tree; double-click for the default width';
  const tab = document.createElement('div');
  tab.id = 'side-tab';
  tab.innerHTML = '<svg width="8" height="12" viewBox="0 0 8 12" aria-hidden="true"><polyline points="6,1 1.5,6 6,11"' +
    ' fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  side.append(strip, tab);

  // Where it's heading (open or not), and the animation taking it there.
  let open = true;
  let frame = 0;
  const waiting: (() => void)[] = [];
  const shown = () => {
    const now = root.style.getPropertyValue('--side-now');
    return now ? parseFloat(now) : open ? openWidth() : 0;
  };
  const mark = () => {
    tab.classList.toggle('opens', !open);
    tab.title = open ? 'Close the tree (t); drag to resize it' : 'Open the tree (t)';
  };
  const finish = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    if (open) root.style.removeProperty('--side-now');
    else root.style.setProperty('--side-now', '0px');
    document.body.classList.toggle('tree-closed', !open);
    for (const f of waiting.splice(0)) f();
  };
  // Takes the shown width from `from` to where it's heading: eased, or at once.
  const go = (instant: boolean, from = shown()) => {
    mark();
    if (open) document.body.classList.remove('tree-closed');
    const start = performance.now();
    cancelAnimationFrame(frame);
    frame = 0;
    if (instant || reduced.matches || Math.abs((open ? openWidth() : 0) - from) < 0.5) return finish();
    const step = (now: number) => {
      const t = (now - start) / DURATION;
      if (t >= 1) return finish();
      // (The open width read each frame: a window resized meanwhile.)
      const w = from + ((open ? openWidth() : 0) - from) * smoothstep(t);
      root.style.setProperty('--side-now', `${w}px`);
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
  };
  const show = (to: boolean, instant = false) => {
    if (to === open) return;
    // (Where it is read before it turns: shown() goes by where it's heading.)
    const from = shown();
    open = to;
    go(instant, from);
  };

  // A drag from either handle: the shown width follows the pointer (from 0 to the window's limit); a tab's press that
  // barely moves is a tap. Released narrower than CLOSE_BELOW, closed (the open width as it was); else open at that.
  const press = (handle: HTMLElement, tapToggles: boolean) => (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    // (Held where it is meanwhile.)
    cancelAnimationFrame(frame);
    frame = 0;
    const start = shown();
    let moved = false;
    const move = (m: PointerEvent) => {
      if (!moved && Math.abs(m.clientX - e.clientX) < TAP && Math.abs(m.clientY - e.clientY) < TAP) return;
      if (!moved) {
        moved = true;
        handle.classList.add('dragging');
        document.body.classList.remove('tree-closed');
      }
      root.style.setProperty('--side-now', `${clampWidth(start + m.clientX - e.clientX, window.innerWidth)}px`);
    };
    const up = (u: PointerEvent) => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      handle.classList.remove('dragging');
      if (!moved) {
        // A tap toggles (the caller calls show); anything else carries on where it was heading.
        if (tapToggles && u.type === 'pointerup') toggle(!open);
        else go(false);
        return;
      }
      const w = shown(), was = open;
      open = w >= CLOSE_BELOW;
      if (open) {
        setSideWidth(w);
        remember(sideWidth());
      }
      go(false);
      if (open !== was) toggle(open);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  };
  strip.addEventListener('pointerdown', press(strip, false));
  tab.addEventListener('pointerdown', press(tab, true));
  strip.addEventListener('dblclick', () => {
    setSideWidth(undefined);
    remember(undefined);
  });
  mark();
  return {
    show,
    settled: () => frame ? new Promise((r) => waiting.push(r)) : Promise.resolve(),
  };
}
