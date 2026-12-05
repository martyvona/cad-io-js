// The keyboard shortcuts (docs/dev-notes.md): single keys, no modifiers, each pressing the control it stands for
// (ui.ts), so it does what a click does and is recorded as that control (c, which has none, as the camera). Not while typing (a text field, a dialog) or
// with a modifier held (the browser's and the tree's own keys: headless-tree-view.ts uses the arrows, Enter and
// modified keys), but shift with a view's digit: a shift-click on its button (the other way round from Fit).

import { AXIS_VIEWS, type ViewName } from './camera.ts';
import type { TriangleEdgesMode } from './triangle-edges.ts';

/** What a key does. */
export type Shortcut =
  /** Zoom selected where anything is selected, else Zoom all. */
  | { type: 'zoom' }
  /** Look along an axis; `shift`, as a shift-click on its button does (Fit the other way). */
  | { type: 'view'; view: ViewName; shift: boolean }
  | { type: 'hide' }
  | { type: 'show' }
  /** Show the tree, or not. */
  | { type: 'tree' }
  /** Triangle edges, the next of its values (nextTriangleEdges). */
  | { type: 'triangleEdges' }
  /** Select none (Space). */
  | { type: 'selectNone' }
  /** The orbit centre onto what's under the mouse (c; Viewer.centreUnderMouse): no control, recorded as the camera. */
  | { type: 'centre' }
  /** Reveal selected, or Exit reveal while anything is revealed (r). */
  | { type: 'reveal' }
  /**
   * Pick faces, edges, curves and vertices, or back to parts if it already does: the tree's detail and Vertices
   * following.
   */
  | { type: 'detail' };

/** The views by their keys, 1 to 9 then 0, in Look Along an Axis's order (AXIS_VIEWS' keys). */
export const VIEW_KEYS: readonly ViewName[] = AXIS_VIEWS.map((v) => v.view);

/** Where keys are typed (an on-screen keyboard's too). */
const TEXT = 'input, textarea, select, [contenteditable]:not([contenteditable=false])';

const within = (target: EventTarget | null, selector: string) => {
  const t = target as Element | null;
  return !!t && typeof t.closest === 'function' && !!t.closest(selector);
};

/**
 * Whether a key press says there's a physical keyboard: one outside a text field, where an on-screen keyboard can't
 * be (it shows only for one). The keys' hints then show on touch screens too (ui.ts; index.html's .cv-key).
 */
export const fromKeyboard = (e: Pick<KeyboardEvent, 'target'>): boolean => !within(e.target, TEXT);

/** A key's shortcut, if it has one and nothing else should have it: undefined to leave the key alone. */
export function shortcutOf(e: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' |
  'repeat' | 'defaultPrevented' | 'target'>): Shortcut | undefined {
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || e.defaultPrevented) return undefined;
  if (within(e.target, `${TEXT}, dialog`)) return undefined;
  // (Shifted, a digit is another character, layout by layout: its key's code says which.)
  // (A digit's view: AXIS_VIEWS' key, 1 to 9 then 0.)
  const byKey = (d: string | undefined) => AXIS_VIEWS.find((v) => v.key === d)?.view;
  const digit = /^Digit([0-9])$/.exec(e.code ?? '')?.[1];
  if (e.shiftKey) {
    const view = byKey(digit);
    return view ? { type: 'view', view, shift: true } : undefined;
  }
  const k = e.key;
  if (k === 'f') return { type: 'zoom' };
  if (k === 'h') return { type: 'hide' };
  if (k === 's') return { type: 'show' };
  if (k === 't') return { type: 'tree' };
  if (k === 'g') return { type: 'triangleEdges' };
  if (k === 'e') return { type: 'detail' };
  if (k === 'r') return { type: 'reveal' };
  if (k === 'c') return { type: 'centre' };
  if (k === ' ') return { type: 'selectNone' };
  const view = /^[0-9]$/.test(k) ? byKey(k) : undefined;
  return view ? { type: 'view', view, shift: false } : undefined;
}

/** Triangle edges' next value for g: selected or all to off; off to selected where anything's selected, else all. */
export function nextTriangleEdges(now: TriangleEdgesMode, anySelected: boolean): TriangleEdgesMode {
  if (now !== 'off') return 'off';
  return anySelected ? 'selected' : 'all';
}
