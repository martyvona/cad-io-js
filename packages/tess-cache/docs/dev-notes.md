# tess-cache: developer notes

For work on `tess-cache`. What it does is in its [`README.md`](../README.md). The full record of the measurements summarized here is in `git show V0.4.1:docs/backends.md`.

## Decisions

- **Failures cached, timeouts not** (the user, 2026-11-29, of the alternatives: timeouts cached, answering while the limit is no longer; timeouts kept for the session only): a part slow on a laptop timed out once, and every later load replayed it. The viewer also clears its cache on each new build.
- Only the same backend's other versions are deleted; the cache is a wrapper (a `Tessellator`), not a `tessellateScene` option; edges and measures aren't in the key (a backend's triangles don't depend on them, which each backend's tests check).
- **When a model doesn't fit** (the user, 2026-11-30, all four of: the parts a cache holds dispatched first; eviction that keeps costly meshes; entries compressed; the limit from the device's storage): a cache smaller than a model, asked in file order on a reload, evicts on each miss the part asked next (a scan) and hits nothing. Simulated on LMP1's entries (the store half the model, a cold load then reloads; `workdir/t5-cache/`), the meshing time a reload spends against a cold load's: LRU in file order all of it; cached first about half; GreedyDual-Size-Frequency with cached first under a third; with entries compressed (about half the size, compressing about 1 % of the meshing time) almost none. The class itself, run on the same entries, matched the simulation. Compression is lossless (no quantized positions).
