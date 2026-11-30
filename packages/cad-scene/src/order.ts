// The order a scene's parts go out in to be healed or meshed several at once: as the file lists them, the largest
// model first, or those a cache holds first. The results don't depend on it (each part's is its own, gathered in the
// parts' order); only when each arrives does: largest first ends a run sooner where one large part would otherwise
// start last and finish alone, and shows the first meshes later; cached first shows the held parts at once, and asks
// for them before any miss can evict them (a cache smaller than the model, asked in file order, evicts each time the
// part asked next and hits nothing).

/** File order; the largest model (by its buffer's bytes) first; or the parts held first, then the largest first. */
export type PartOrder = 'file' | 'largest' | 'cached';

/**
 * The indices into `sizes` (the parts' model bytes, in file order) in the order they're dispatched: as they are for
 * 'file'; by size, largest first, ties in file order, for 'largest'; for 'cached' those `held` says first, in file
 * order, then the rest largest first (without `held`, none held).
 */
export function dispatchOrder(sizes: readonly number[], order: PartOrder = 'file', held?: readonly boolean[]):
  number[] {
  const ks = sizes.map((_, k) => k);
  const largest = (xs: number[]) => xs.sort((a, b) => sizes[b]! - sizes[a]! || a - b);
  if (order === 'largest') return largest(ks);
  if (order === 'cached') return [...ks.filter((k) => held?.[k]), ...largest(ks.filter((k) => !held?.[k]))];
  return ks;
}
