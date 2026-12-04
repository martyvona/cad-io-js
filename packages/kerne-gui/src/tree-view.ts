// The tree view as the viewer uses it: deliberately small, so that the library behind it (Headless Tree, in
// headless-tree-view.ts, the only file that imports it) could be replaced (docs/dev-notes.md). The viewer gives the
// tree's shape by ids and draws each row's content itself; the view keeps expansion, focus and selection, draws only
// the rows in view, and reports selection changes. Ids are strings.

export interface TreeViewData {
  /** The top-level nodes, in order. */
  roots(): readonly string[];
  /** A node's children, in order (computed on demand: called only for expanded nodes). */
  children(id: string): readonly string[];
  /** Whether a node can be expanded (cheap: called for every row drawn). */
  hasChildren(id: string): boolean;
  /** A node's name, for screen readers (and typing to find a node, later). */
  label(id: string): string;
  /** A node's parent, or undefined for a top-level node (for reveal). */
  parent(id: string): string | undefined;
}

export interface TreeViewOptions {
  /** The element the view fills (it scrolls inside it). */
  container: HTMLElement;
  data: TreeViewData;
  /** Pixels; every row has this height. */
  rowHeight: number;
  /** Fills a row's content element (after the indentation and the expander) for a node. */
  renderRow(id: string, content: HTMLElement): void;
  /** The selection changed by the user (clicks, ctrl/cmd-click, shift-click, keys). */
  onSelectionChange(ids: string[]): void;
  /** Whether multi-select is on: every click then adds or removes, as a ctrl/cmd-click does. */
  multi?(): boolean;
  /**
   * The row under the mouse changed (moved, or rows scrolled under it; not touch): its node, or undefined once the
   * mouse leaves the tree; `moved`: the mouse moved (or left), not the rows. The view marks that row `hovered`.
   */
  onHover?(id: string | undefined, moved: boolean): void;
  /**
   * The focus (the outlined row, the cursor) moved to another node by the user: keys, a click, a drag of the
   * focused row (not focus(), nor the move up out of a branch folded away).
   */
  onFocus?(id: string): void;
}

export interface TreeView {
  /** The shape changed (nodes added or removed, children computed differently): rebuild and redraw. */
  refresh(): void;
  /** Only the rows' appearance changed: draw the rows in view again. */
  redraw(): void;
  /** Sets the selection (from elsewhere, as picking in 3D), without reporting it back. */
  setSelection(ids: readonly string[]): void;
  /**
   * Moves the focus (the outlined row the arrow keys move from, the cursor) to a node, the selection left as it is;
   * undefined: the first row. There is always one, on a row drawn: where its node is folded away, its nearest
   * ancestor's.
   */
  focus(id: string | undefined): void;
  /** The focused node (none with no rows). */
  focused(): string | undefined;
  /** Expands these nodes (leaving others as they are). */
  expand(ids: readonly string[]): void;
  /** The expanded nodes. */
  expanded(): string[];
  /** Expands exactly these nodes. */
  setExpanded(ids: readonly string[]): void;
  /** The row at the top of the view, and how many pixels of it are scrolled past (none with no rows). */
  topRow(): { id: string; offset: number } | undefined;
  /** Scrolls so a row is at the top of the view, scrolled past by `offset` pixels (as `topRow` gave them). */
  scrollToRow(id: string, offset: number): void;
  /**
   * Expands a node's ancestors and scrolls it into view; given several, every one's ancestors, scrolled to the
   * topmost (a selection made outside the tree).
   */
  reveal(id: string | readonly string[]): void;
  /**
   * Marks a node's row `hovered` from elsewhere (what the 3D view highlights), or none: where the node is folded away,
   * the row of its nearest ancestor drawn; nothing unfolded or scrolled. The row under the mouse, if any, wins.
   */
  markHovered(id: string | undefined): void;
  expandAll(): void;
  collapseAll(): void;
  dispose(): void;
}
