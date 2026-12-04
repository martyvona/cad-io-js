// The tree view (tree-view.ts) on Headless Tree (`@headless-tree/core`; after a spike: see docs/dev-notes.md, and
// workdir/2026-10-24_tree_spike/NOTES.md). The library keeps expansion, focus, selection and keys, and gives
// React-style props per item; this file draws the rows in view itself (a fixed row height, rows absolutely placed over
// a spacer) and applies the props to them. The only file that imports the library. What the spike taught: set the
// expanded items at once and rebuild (its expandAll is quadratic); its container props set the element's position,
// hence an inner scroller; a plain click on a folder would toggle it. Rows are as wide as their content, with no
// ellipsis, and all of them as wide as the widest drawn since this view was made (a horizontal scroll bar when names
// don't fit): only the rows in view are drawn, so that's the widest known, kept so the scroll range doesn't jump as
// rows scroll in and out of view. The focus is always on a row drawn (the first, at the start), dragged by its row
// (cursor-drag.ts).

import { createTree, hotkeysCoreFeature, selectionFeature, syncDataLoaderFeature, type FeatureImplementation,
  type HotkeyConfig, type ItemInstance, type TreeInstance } from '@headless-tree/core';
import { cursorDrag } from './cursor-drag.ts';
import type { TreeView, TreeViewOptions } from './tree-view.ts';

const ROOT = '\u0000root';
const INDENT = 14;
/** Rows drawn above and below those in view. */
const OVERSCAN = 5;
/** Space after a row's content. */
const END = 6;

/** What the library keeps between clicks (`selectUpToAnchorId`: the row last clicked without shift), and ours. */
type ClickData = { selectUpToAnchorId?: string | null; holdSelection?: boolean; multi?: () => boolean };

// Plain clicks select and focus; only the expander expands and collapses. A shift-click with nothing selected (a
// click on nothing in the 3D view may have cleared it) is a plain click: the library's range would start at the row
// last clicked, no longer selected, so its anchor is dropped first (with none, selectUpTo selects the row alone).
// A click on a selected row takes it out of the selection, a shift-click the rows from it to the anchor (as a
// shift-click selects them), instead of what the library does; its selection changes on the way aren't reported
// (`holdSelection`), only the result. A ctrl/cmd-click is the library's toggle. With multi-select on (`multi`) every
// click is taken as ctrl/cmd held: a plain click toggles the row, a shift-click adds the span to the selection.
const clickSelectsOnly: FeatureImplementation<string> = {
  key: 'click-selects-only',
  itemInstance: {
    getProps: ({ tree, item, itemId, prev }) => {
      const p = prev?.() ?? {};
      return { ...p, onClick: (clicked: MouseEvent) => {
        const data = tree.getDataRef().current as ClickData;
        // (A plain object, as Enter's click is: the library reads only the keys.)
        const e = data.multi?.() && !clicked.ctrlKey && !clicked.metaKey ? { shiftKey: clicked.shiftKey,
          ctrlKey: true, metaKey: false } as MouseEvent : clicked;
        const before = tree.getState().selectedItems ?? [];
        if (e.shiftKey && before.length === 0) data.selectUpToAnchorId = null;
        const deselect = item.isSelected() && (e.shiftKey || !(e.ctrlKey || e.metaKey));
        let span = [itemId];
        if (deselect && e.shiftKey && data.selectUpToAnchorId) {
          const ids = tree.getItems().map((i) => i.getId());
          const a = ids.indexOf(data.selectUpToAnchorId), b = ids.indexOf(itemId);
          if (a >= 0) span = ids.slice(Math.min(a, b), Math.max(a, b) + 1);
        }
        const was = item.isExpanded();
        data.holdSelection = deselect;
        try {
          (p.onClick as ((e: MouseEvent) => void) | undefined)?.(e);
        } finally {
          data.holdSelection = false;
        }
        if (deselect) {
          const out = new Set(span);
          tree.setSelectedItems(before.filter((id) => !out.has(id)));
        }
        if (item.isExpanded() !== was) {
          if (was) item.expand();
          else item.collapse();
        }
      } };
    },
  },
};

type Handlers = HTMLElement & { _handlers?: Map<string, EventListener> };

/** React-style props onto an element: event handlers (replacing those set last time), attributes, the ref. */
function applyProps(el: HTMLElement, props: Record<string, unknown>): void {
  const h = el as Handlers;
  for (const [type, f] of h._handlers ?? []) el.removeEventListener(type, f);
  const handlers = new Map<string, EventListener>();
  for (const [k, v] of Object.entries(props)) {
    if (k === 'ref') (v as (e: HTMLElement) => void)(el);
    else if (k.startsWith('on') && typeof v === 'function') {
      const type = k.slice(2).toLowerCase();
      handlers.set(type, v as EventListener);
      el.addEventListener(type, v as EventListener);
    } else if (k === 'style' || k === 'className') continue;
    else {
      const name = k === 'tabIndex' ? 'tabindex' : k;
      if (v === undefined || v === null || v === false) el.removeAttribute(name);
      else el.setAttribute(name, String(v));
    }
  }
  h._handlers = handlers;
}

export class HeadlessTreeView implements TreeView {
  private readonly opts: TreeViewOptions;
  private readonly tree: TreeInstance<string>;
  private readonly scroller = document.createElement('div');
  private readonly spacer = document.createElement('div');
  private readonly rows: HTMLElement[] = [];
  private selected: readonly string[] = [];
  /** The focused node last reported (onFocus), and whether a move isn't the user's (focus(), kept drawn). */
  private reported: string | null = null;
  private quiet = false;
  /** The rows the focus was last kept on (the library's list, new on each rebuild). */
  private kept: readonly ItemInstance<string>[] | undefined;
  private readonly undrag: () => void;
  /** The focused row to be given the page's focus when it's next drawn (focusRow). */
  private domFocus = false;
  private scheduled = false;
  /** Where the mouse is over the tree (client pixels), and the node of the row there. */
  private pointer: { x: number; y: number } | undefined;
  private hovered: string | undefined;
  /** The node marked from elsewhere (markHovered); its row, or its nearest ancestor's drawn, as the tree is now. */
  private marked: string | undefined;
  /** The widest row drawn so far (pixels). */
  private width = 0;

  constructor(opts: TreeViewOptions) {
    this.opts = opts;
    const { data } = opts;
    this.scroller.className = 'tree-scroller';
    this.scroller.style.cssText = 'position: absolute; inset: 0; overflow: auto;';
    this.spacer.style.width = '1px';
    this.scroller.append(this.spacer);
    opts.container.append(this.scroller);
    this.tree = createTree<string>({
      rootItemId: ROOT,
      getItemName: (item) => item.getId() === ROOT ? '' : data.label(item.getId()),
      isItemFolder: (item) => item.getId() === ROOT || data.hasChildren(item.getId()),
      dataLoader: { getItem: (id) => id, getChildren: (id) => [...(id === ROOT ? data.roots() : data.children(id))] },
      scrollToItem: (item) => this.scrollTo(this.tree.getItems().indexOf(item)),
      setState: (state) => {
        const sel = (state as { selectedItems?: string[] }).selectedItems ?? [];
        if (sel !== this.selected && !(this.tree.getDataRef().current as ClickData).holdSelection) {
          this.selected = sel;
          opts.onSelectionChange([...sel]);
        }
        const focused = (state as { focusedItem?: string | null }).focusedItem ?? null;
        if (focused !== this.reported) {
          this.reported = focused;
          if (!this.quiet && focused !== null) opts.onFocus?.(focused);
        }
        this.schedule();
      },
      features: [syncDataLoaderFeature, selectionFeature, hotkeysCoreFeature, clickSelectsOnly],
      // The arrows move the focus through the tree's structure, not its rows (the library's, replaced): up and down
      // to the previous and next sibling, past the first to the parent, past the last to the next sibling of the
      // nearest ancestor that has one; right to the first child, unfolding the node; left to the parent. (Right and
      // left would otherwise scroll the tree sideways. Each entry whole: the library matches keys against ours alone.)
      hotkeys: {
        focusPreviousItem: this.arrow('ArrowUp', (id) => this.sibling(id, -1) ?? data.parent(id)),
        focusNextItem: this.arrow('ArrowDown', (id) => {
          for (let a: string | undefined = id; a !== undefined; a = data.parent(a)) {
            const next = this.sibling(a, 1);
            if (next !== undefined) return next;
          }
          return undefined;
        }),
        expandOrDown: this.arrow('ArrowRight', (id) => {
          const first = data.hasChildren(id) ? data.children(id)[0] : undefined;
          if (first !== undefined) this.expand([id]);
          return first;
        }),
        collapseOrUp: this.arrow('ArrowLeft', (id) => data.parent(id)),
        // Enter and shift-enter: a click and a shift-click on the focused row (outlined), if any.
        customClick: { hotkey: 'Enter', preventDefault: true, handler: (_e, tree) => this.clickFocused(tree, false) },
        customShiftClick: { hotkey: 'Shift+Enter', preventDefault: true,
          handler: (_e, tree) => this.clickFocused(tree, true) },
      },
    });
    (this.tree.getDataRef().current as ClickData).multi = () => opts.multi?.() ?? false;
    this.tree.setMounted(true);
    this.tree.rebuildTree();
    applyProps(this.scroller, this.tree.getContainerProps('Model tree'));
    this.scroller.addEventListener('scroll', () => this.schedule());
    this.scroller.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') return;
      this.pointer = { x: e.clientX, y: e.clientY };
      this.hoverAt(true);
    });
    this.scroller.addEventListener('pointerleave', () => {
      this.pointer = undefined;
      this.hoverAt(true);
    });
    new ResizeObserver(() => this.schedule()).observe(this.scroller);
    this.undrag = cursorDrag({ scroller: this.scroller, rowHeight: opts.rowHeight,
      isCursor: (row) => row.classList.contains('focused'), count: () => this.tree.getItems().length,
      moveTo: (i) => {
        this.tree.getItems()[i]?.setFocused();
        this.scrollTo(i);
      } });
    this.draw();
  }

  /** An arrow key's hotkey: the focus moved by `to` (step), held down to repeat, the page's default prevented. */
  private arrow(key: string, to: (id: string) => string | undefined): HotkeyConfig<string> {
    return { hotkey: key, canRepeat: true, preventDefault: true, handler: (_e, tree) => this.step(tree, to) };
  }

  /** A node's sibling `by` places along (-1 the previous), or none. */
  private sibling(id: string, by: number): string | undefined {
    const p = this.opts.data.parent(id);
    const list = p === undefined ? this.opts.data.roots() : this.opts.data.children(p);
    const i = list.indexOf(id);
    return i < 0 ? undefined : list[i + by];
  }

  /** An arrow key: the focus moved to `to(focused)`, if anything. */
  private step(tree: TreeInstance<string>, to: (id: string) => string | undefined): void {
    if (!tree.getItems().length) return;
    const target = to(tree.getFocusedItem().getId());
    if (target === undefined) return;
    tree.getItemInstance(target).setFocused();
    this.focusRow();
  }

  /**
   * The focused row scrolled into view, and given the page's focus once drawn (the keys' target). Not the library's
   * updateDomFocus: a row not drawn within half a second (a slow frame) makes it focus the first row instead.
   */
  private focusRow(): void {
    this.domFocus = true;
    this.scrollTo(this.tree.getItems().indexOf(this.tree.getFocusedItem()));
    this.schedule();
  }

  /** The focused row clicked (its props' handler, as a click on it would be), shift held or not; none, nothing. */
  private clickFocused(tree: TreeInstance<string>, shiftKey: boolean): void {
    if (!tree.getItems().length) return;
    const onClick = tree.getFocusedItem().getProps().onClick as (e: Partial<MouseEvent>) => void;
    onClick({ shiftKey, ctrlKey: false, metaKey: false });
    this.focusRow();
  }

  /** The scroller's height for the rows now (drawing sets it too, but only at the next frame). */
  private fitSpacer(): void {
    this.spacer.style.height = `${this.tree.getItems().length * this.opts.rowHeight}px`;
  }

  private scrollTo(index: number): void {
    const h = this.opts.rowHeight;
    if (index < 0) return;
    // So the new rows can be scrolled to before they're drawn.
    this.fitSpacer();
    if (index * h < this.scroller.scrollTop) this.scroller.scrollTop = index * h;
    else if ((index + 1) * h > this.scroller.scrollTop + this.scroller.clientHeight) {
      this.scroller.scrollTop = (index + 1) * h - this.scroller.clientHeight;
    }
  }

  private schedule(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    requestAnimationFrame(() => { this.scheduled = false; this.draw(); });
  }

  private row(slot: number): HTMLElement {
    let el = this.rows[slot];
    if (el) return el;
    el = document.createElement('div');
    el.className = 'tree-row';
    el.style.cssText = `position: absolute; left: 0; min-width: 100%; height: ${this.opts.rowHeight}px; ` +
      'display: flex; align-items: center; white-space: nowrap; box-sizing: border-box;';
    const exp = document.createElement('span');
    exp.className = 'tree-expander';
    exp.addEventListener('click', (e) => {
      e.stopPropagation();
      const item = (el as HTMLElement & { _item?: ItemInstance<string> })._item;
      if (!item?.isFolder()) return;
      if (item.isExpanded()) item.collapse();
      else item.expand();
    });
    const content = document.createElement('span');
    content.className = 'tree-content';
    el.append(exp, content);
    this.scroller.append(el);
    this.rows[slot] = el;
    return el;
  }

  private draw(): void {
    const h = this.opts.rowHeight;
    const items = this.tree.getItems();
    if (items !== this.kept) this.keepFocus(items);
    const hovered = this.hoveredRow();
    this.fitSpacer();
    const first = Math.max(0, Math.floor(this.scroller.scrollTop / h) - OVERSCAN);
    const last = Math.min(items.length, Math.ceil((this.scroller.scrollTop + this.scroller.clientHeight) / h) +
      OVERSCAN);
    let slot = 0;
    for (let i = first; i < last; i++, slot++) {
      const item = items[i]!;
      const el = this.row(slot);
      (el as HTMLElement & { _item?: ItemInstance<string> })._item = item;
      el.style.display = 'flex';
      el.style.top = `${i * h}px`;
      el.style.paddingLeft = `${item.getItemMeta().level * INDENT}px`;
      applyProps(el, item.getProps());
      el.classList.toggle('selected', item.isSelected());
      el.classList.toggle('hovered', item.getId() === hovered);
      el.classList.toggle('focused', item.isFocused());
      el.dataset.id = item.getId();
      const exp = el.firstElementChild as HTMLElement;
      exp.className = `tree-expander${item.isFolder() ? (item.isExpanded() ? ' open' : ' closed') : ''}`;
      this.opts.renderRow(item.getId(), el.lastElementChild as HTMLElement);
    }
    for (let s = slot; s < this.rows.length; s++) this.rows[s]!.style.display = 'none';
    // Measured once all rows are written (one layout).
    let widest = this.width;
    for (let s = 0; s < slot; s++) {
      const content = this.rows[s]!.lastElementChild as HTMLElement;
      widest = Math.max(widest, Math.ceil(content.offsetLeft + content.offsetWidth + END));
    }
    this.width = widest;
    // (The rows, absolutely placed, make the scroller as wide; at least as wide as it, for the selection's colour.)
    for (let s = 0; s < slot; s++) this.rows[s]!.style.width = `${this.width}px`;
    if (this.domFocus) {
      this.domFocus = false;
      const id = this.tree.getState().focusedItem;
      for (let s = 0; s < slot; s++) if (this.rows[s]!.dataset.id === id) this.rows[s]!.focus({ preventScroll: true });
    }
    // (Rows drawn again may have moved under a still mouse: scrolled, or the tree's shape changed.)
    this.hoverAt();
  }

  /** Focus moved by the code, not the user: not reported. */
  private setFocusQuietly(id: string | null): void {
    this.quiet = true;
    try {
      this.tree.applySubStateUpdate('focusedItem', id);
    } finally {
      this.quiet = false;
    }
  }

  /**
   * The focus kept on a row of these (the tree's rows after a rebuild): where its node is folded away, its nearest
   * ancestor's; gone from the tree, or none yet, the first row's.
   */
  private keepFocus(items: readonly ItemInstance<string>[]): void {
    this.kept = items;
    const ids = new Set(items.map((i) => i.getId()));
    let f: string | undefined = this.tree.getState().focusedItem ?? undefined;
    while (f !== undefined && !ids.has(f)) f = this.opts.data.parent(f);
    const to = f ?? items[0]?.getId() ?? null;
    if (to !== this.tree.getState().focusedItem) this.setFocusQuietly(to);
  }

  /** The node of the row under the mouse, marked and reported if it changed (`moved`: by the mouse, not the rows). */
  private hoverAt(moved = false): void {
    const p = this.pointer;
    const el = p && document.elementFromPoint(p.x, p.y)?.closest<HTMLElement>('.tree-row');
    const id = el && this.scroller.contains(el) && el.style.display !== 'none' ? el.dataset.id : undefined;
    if (id === this.hovered) return;
    this.hovered = id;
    this.markRows();
    this.opts.onHover?.(id, moved);
  }

  /** The row drawn hovered: the one under the mouse, else the marked node's or its nearest ancestor's drawn. */
  private hoveredRow(): string | undefined {
    if (this.hovered !== undefined || this.marked === undefined) return this.hovered;
    // (From the top down: the deepest of the node's line whose ancestors are all unfolded.)
    const line: string[] = [];
    for (let a: string | undefined = this.marked; a !== undefined; a = this.opts.data.parent(a)) line.unshift(a);
    const expanded = new Set(this.tree.getState().expandedItems ?? []);
    let shown = line[0];
    for (let k = 1; k < line.length && expanded.has(line[k - 1]!); k++) shown = line[k];
    return shown;
  }

  private markRows(): void {
    const id = this.hoveredRow();
    for (const row of this.rows) row.classList.toggle('hovered', id !== undefined && row.dataset.id === id);
  }

  markHovered(id: string | undefined): void {
    if (id === this.marked) return;
    this.marked = id;
    this.markRows();
  }

  refresh(): void {
    this.tree.rebuildTree();
    this.schedule();
  }

  redraw(): void {
    this.schedule();
  }

  focus(id: string | undefined): void {
    // (Through setState, which draws again, keeping it on a row drawn.)
    this.setFocusQuietly(id ?? this.tree.getItems()[0]?.getId() ?? null);
    this.kept = undefined;
  }

  focused(): string | undefined {
    return this.tree.getState().focusedItem ?? undefined;
  }

  setSelection(ids: readonly string[]): void {
    const sel = [...ids];
    this.selected = sel;
    this.tree.applySubStateUpdate('selectedItems', sel);
    this.tree.rebuildTree();
    this.schedule();
  }

  expand(ids: readonly string[]): void {
    const expanded = new Set([...this.tree.getState().expandedItems ?? [], ...ids]);
    this.tree.applySubStateUpdate('expandedItems', [...expanded]);
    this.tree.rebuildTree();
    this.schedule();
  }

  expanded(): string[] {
    return [...this.tree.getState().expandedItems ?? []];
  }

  setExpanded(ids: readonly string[]): void {
    this.tree.applySubStateUpdate('expandedItems', [...ids]);
    this.tree.rebuildTree();
    this.schedule();
  }

  topRow(): { id: string; offset: number } | undefined {
    const h = this.opts.rowHeight;
    const index = Math.floor(this.scroller.scrollTop / h);
    const item = this.tree.getItems()[index];
    return item && { id: item.getId(), offset: this.scroller.scrollTop - index * h };
  }

  scrollToRow(id: string, offset: number): void {
    const index = this.tree.getItems().findIndex((i) => i.getId() === id);
    if (index < 0) return;
    this.fitSpacer();
    this.scroller.scrollTop = index * this.opts.rowHeight + offset;
    this.schedule();
  }

  reveal(id: string | readonly string[]): void {
    const ids = typeof id === 'string' ? [id] : id;
    if (!ids.length) return;
    const up = new Set<string>();
    for (const i of ids) {
      for (let p = this.opts.data.parent(i); p !== undefined && !up.has(p); p = this.opts.data.parent(p)) up.add(p);
    }
    const expanded = new Set(this.tree.getState().expandedItems ?? []);
    if ([...up].some((p) => !expanded.has(p))) {
      for (const p of up) expanded.add(p);
      this.tree.applySubStateUpdate('expandedItems', [...expanded]);
      this.tree.rebuildTree();
    }
    // (The topmost row of them.)
    const wanted = new Set(ids);
    this.scrollTo(this.tree.getItems().findIndex((i) => wanted.has(i.getId())));
    this.schedule();
  }

  expandAll(): void {
    const ids: string[] = [];
    const visit = (id: string) => {
      if (!this.opts.data.hasChildren(id)) return;
      ids.push(id);
      for (const c of this.opts.data.children(id)) visit(c);
    };
    for (const r of this.opts.data.roots()) visit(r);
    this.tree.applySubStateUpdate('expandedItems', ids);
    this.tree.rebuildTree();
    this.schedule();
  }

  collapseAll(): void {
    this.tree.applySubStateUpdate('expandedItems', []);
    this.tree.rebuildTree();
    this.schedule();
  }

  dispose(): void {
    this.undrag();
    this.pointer = undefined;
    this.hoverAt();
    this.tree.setMounted(false);
    this.scroller.remove();
  }
}
