# cad-brep: developer notes

For work on `cad-brep`. What it does is in its [`README.md`](../README.md); the model's rules in [`docs/brep-reference.md`](../../../docs/brep-reference.md) and [`docs/brep-model.md`](../../../docs/brep-model.md).

## The TypeScript interrogation: where it's used, and its limits

- **Where:** at runtime, `nearestParam` through `edgeParams` and trimmed curves' trims (so `faceOutlines`, whenever a face fails to mesh) and cad-scene's area oracle; `nearestParams` only in the `brep_geometry` corpus check (a vertex's (u, v) on a B-spline face), though exported. step-import judges two things from evaluations (its dev notes). The corpus checks' `area_oracle.ts` has its own evaluators and `nearestParam`.
- **Seen failing:** off a surface, `nearestParams`'s Gauss-Newton can stop at its first sample, since a full step that increases the distance ends it (no damping): on a wavy bicubic surface, a point 1.37 from it was left 2e-4 farther than a dense search finds (the geometry tests).
- **The patch search** (2026-11): `brep_geometry.ts` took 79 minutes over the corpus, 65 of them on `OCC5157.stp`, whose B-spline surface of 146 x 118 knot spans made the whole-range grid sample about 1.1 M points per lookup. Searched by patches, the check takes 5.5 minutes and its results only improved (vertices the grid left over 1e-3 mm off their B-spline surfaces found within 1e-7 mm). The tree's threshold, 256 spans, wasn't measured.
- **Rigour** (branch and bound on conservative bounds, Bernstein form, interval arithmetic, guarded Newton) is cad-geom's, in C++; this layer stays sampled. Making it rigorous, or delegating it to cad-geom, is in the kerne README's backlog (Geometry).
