// Dragging a list's cursor (the tree's focus outline, Pick...'s list's cursor: headless-tree-view.ts, pick-list.ts):
// a press on the cursor's row, then a move, takes the cursor to the row under the pointer, the rows scrolling while the
// pointer is above or below the list. Only the cursor's row starts a drag; elsewhere a press scrolls and clicks as
// before. A press that never left its row is a click; after a drag the click that follows is swallowed (it would
// select the row pressed). Touch screens need the cursor's row `touch-action: none` (index.html), or the browser takes
// the finger for a scroll and cancels the pointer.

/** Pixels per second the rows scroll for each pixel the pointer is past the list's edge, and at most. */
const SCROLL_PER_PIXEL = 8;
const MAX_SCROLL = 1500;

export interface CursorDragOptions {
  /** The element that scrolls, holding rows of `rowHeight` from its top (row i at i x rowHeight). */
  scroller: HTMLElement;
  rowHeight: number;
  /** Whether this row (a `.tree-row`) is the cursor's. */
  isCursor(row: HTMLElement): boolean;
  /** The number of rows. */
  count(): number;
  /** Moves the cursor to row i (in range), scrolling it into view. */
  moveTo(i: number): void;
}

/**
 * The row under a pointer at `y` (client pixels) in a list whose top is at `top` and shows `height` pixels scrolled
 * `scrollTop`: clamped to the rows in view (the pointer above or below the list: the first or last), and to the rows.
 */
export function rowAt(y: number, top: number, height: number, scrollTop: number, rowHeight: number,
  count: number): number {
  const inside = Math.max(top, Math.min(top + height - 1, y));
  return Math.max(0, Math.min(count - 1, Math.floor((inside - top + scrollTop) / rowHeight)));
}

/** How fast the rows scroll (pixels per second, up negative) with the pointer at `y` (client pixels). */
export function scrollSpeed(y: number, top: number, height: number): number {
  const past = y < top ? y - top : y >= top + height ? y - (top + height - 1) : 0;
  return Math.sign(past) * Math.min(MAX_SCROLL, SCROLL_PER_PIXEL * Math.abs(past));
}

/** Makes a list's cursor draggable; returns what removes it. */
export function cursorDrag(o: CursorDragOptions): () => void {
  const { scroller } = o;
  // (`index`: the row the cursor is on, from the press; `moved`: it left the row pressed.)
  let drag: { id: number; row: HTMLElement; y: number; index: number; moved: boolean; frame?: number; at?: number }
    | undefined;
  let swallow = false;

  const at = (y: number) => {
    const r = scroller.getBoundingClientRect();
    return rowAt(y, r.top, scroller.clientHeight, scroller.scrollTop, o.rowHeight, o.count());
  };
  const follow = () => {
    if (!drag) return;
    const i = at(drag.y);
    if (i === drag.index) return;
    drag.index = i;
    drag.moved = true;
    o.moveTo(i);
  };
  // While the pointer is past an edge, the rows scroll a frame at a time, the cursor following.
  const tick = (now: number) => {
    if (!drag) return;
    const r = scroller.getBoundingClientRect();
    const v = scrollSpeed(drag.y, r.top, scroller.clientHeight);
    if (!v) {
      drag.frame = drag.at = undefined;
      return;
    }
    if (drag.at !== undefined) scroller.scrollTop += v * Math.min(0.1, (now - drag.at) / 1000);
    drag.at = now;
    follow();
    drag.frame = requestAnimationFrame(tick);
  };
  const end = () => {
    if (!drag) return;
    if (drag.frame !== undefined) cancelAnimationFrame(drag.frame);
    if (drag.row.hasPointerCapture(drag.id)) drag.row.releasePointerCapture(drag.id);
    drag = undefined;
  };

  const down = (e: PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const row = (e.target as HTMLElement).closest?.<HTMLElement>('.tree-row');
    if (!row || !scroller.contains(row) || !o.isCursor(row)) return;
    end();
    drag = { id: e.pointerId, row, y: e.clientY, index: at(e.clientY), moved: false };
    // (On the row, not the scroller: a click without a drag then still reaches the row.)
    row.setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag.y = e.clientY;
    follow();
    if (drag && drag.frame === undefined) drag.frame = requestAnimationFrame(tick);
  };
  const up = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return;
    // (The click comes at once, in this event's dispatch; the flag goes after it.)
    if (drag.moved && e.type === 'pointerup') {
      swallow = true;
      setTimeout(() => { swallow = false; }, 0);
    }
    end();
  };
  const click = (e: MouseEvent) => {
    if (!swallow) return;
    swallow = false;
    e.stopPropagation();
    e.preventDefault();
  };
  scroller.addEventListener('pointerdown', down);
  scroller.addEventListener('pointermove', move);
  scroller.addEventListener('pointerup', up);
  scroller.addEventListener('pointercancel', up);
  scroller.addEventListener('click', click, true);
  return () => {
    end();
    scroller.removeEventListener('pointerdown', down);
    scroller.removeEventListener('pointermove', move);
    scroller.removeEventListener('pointerup', up);
    scroller.removeEventListener('pointercancel', up);
    scroller.removeEventListener('click', click, true);
  };
}
