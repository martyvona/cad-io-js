// The order a scene's parts go out in to be healed or meshed several at once: as the file lists them, or the largest
// model first. The results don't depend on it (each part's is its own, gathered in the parts' order); only when each
// arrives does: largest first ends a run sooner where one large part would otherwise start last and finish alone, and
// shows the first meshes later.

/** File order, or the largest model (by its buffer's bytes) first. */
export type PartOrder = 'file' | 'largest';

/**
 * The indices into `sizes` (the parts' model bytes, in file order) in the order they're dispatched: as they are for
 * 'file', else by size, largest first, ties in file order.
 */
export function dispatchOrder(sizes: readonly number[], order: PartOrder = 'file'): number[] {
  const ks = sizes.map((_, k) => k);
  return order === 'largest' ? ks.sort((a, b) => sizes[b]! - sizes[a]! || a - b) : ks;
}
