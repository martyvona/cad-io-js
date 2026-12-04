# @ncotb/kerne-smlib

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

SMLib tessellation backend for kerne: a part's B-rep model to meshes with face and edge ids and exact face areas, as WebAssembly.

## Install

```sh
npm install @ncotb/kerne-smlib
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## WebAssembly

Its WebAssembly module (`dist/kerne_smlib.{mjs,wasm}`) holds kerne's wrapper (AGPL-3.0-only) and SMLib, Solid Modeling Solutions' kernel on Piegl and Tiller's NLib, as NVIDIA publishes it in USD BRep (https://github.com/NVIDIA-Omniverse/usd-brep, 1.0.1, Apache-2.0: `LICENSE-SMLib.txt`): booleans, fillets, sweeps, offsets, a healer, exact mass properties and a tessellator, and no STEP or IGES reader. Today it wraps SMLib's tessellation; it is to grow into a wrapper of more of SMLib. The module is about 3.2 MB.

## Usage

`SmlibTessellator` is a backend, a cad-scene `Tessellator`, used as [`@ncotb/kerne-occt`](https://github.com/ncotb/kerne/tree/main/packages/kerne-occt)'s `OcctTessellator` is (its README has an example, and how a host hands a backend its own build: the init options are the same, `glue`, `wasm`, `version`). It takes models only (`format: 'cad-brep'`), so `StepTessellator` passes them through. It's kerne's default fallback backend, for the parts tess-kerne fails (`stepconv --fallback`, the viewer's Fallback), and a backend of its own (`stepconv -b smlib`, the viewer's Backend; a pool by its module and export, `@ncotb/kerne-smlib`, `SmlibTessellator`).

It returns face and edge ids (as the model has them, `uint32` with 0 for none), edges with kinds and dihedral angles, wireframe curves and points, and with `measures` exact face measures: SMLib's areas (`SmApiFaceComputeArea`, to 1e-6 relative) and perimeters (`SmApiEdgeComputeLength`, seams counted twice); faces without an id aren't measured. Options:

- `heal` (default true): SMLib's healer runs as the B-rep is built (what it does: [cad-heal's `docs/reference-healers.md`](https://github.com/ncotb/kerne/blob/main/packages/cad-heal/docs/reference-healers.md)).
- `scale` (a power of two from 1 up): the whole part built with its lengths times the scale, results at the part's own size (measures divided back, the transforms carrying the inverse). SMLib has absolute constants, so which faces mesh depends on the size of the numbers; not a default.

**Diagnostics:** "N faces failed to mesh" is an error, counting the faces the builder left out too (the builder's warnings say why), and so is "N edges along which the meshes of the faces they join don't meet"; a part with triangles isn't failed by either (cad-scene's `failedPart`). What the builder doesn't build yet is left out with a warning: edges with p-curves only, faces SMLib refuses on degenerate or unplaceable edges, unbounded geometry (a plane face without loops, loose planes and lines), and kinds no file we've seen has (edges on composite or offset curves, Part 42's swept surfaces, offset surfaces SMLib refuses).

**Memory:** about 6 kB a triangle (the tessellator's own B-rep copy and poly B-rep): a part of 450,000 triangles takes 2.8 GB. The module may grow to 4 GB; past that, or past about 2 GB where SMLib isn't sound in WebAssembly (it traps), the part fails with "out of memory". At the fine profile a few very large parts run out.

## How it works

- **The builder** (`native/smlib_build.cpp`) fills SMLib's flattened B-rep tables and calls `SmBrep::MakeTopologyFromData`, which links the topology and heals, the healer's last steps making each coedge's (u, v) trim from its 3D edge and the surface; the model's p-curves aren't passed. One SMLib B-rep per shell (in SMLib's open-sheet form, which takes faces whatever their orientation), face item, natural-bounds face or loose surface. Each surface is built from the model's placement and radii, the face's domain from its boundary's box in Part 42's (u, v) (`AdjustSTEPUVDomain`, `ConvertDomainFromSTEPToNURBS`); edges take their intervals from their vertices. Where SMLib can't take a kind as the model has it, the builder converts it exactly (spindle tori as revolutions, hyperbolas and parabolas as rational Bezier arcs, closed B-splines extended across their seams, a cone face round its axis closed by its apex) or builds the face around the limitation (a sphere whose boundary passes a pole built about another axis).
- **Orientation:** SMLib winds polygons about its surface's normal; the builder records per face whether to turn its triangles over, by the model face's sense against SMLib's normal.
- **The retry:** the healer is needed but spoils some faces' meshes in their shells, so every face's mesh area is judged against SMLib's exact area, and a face that fails (as `faceFailures` judges, or over 5 % off), or that the healer removes, is built again alone and unhealed, then with SMLib's edge-length target at a half, a quarter and an eighth of its size, then healed, then with the model's lengths times 1024, healed and unhealed, until one passes, the closest mesh kept (an info diagnostic counts them).
- **Joining faces meshed apart** (`stitch`): SMLib's tessellator has no fixed-boundary mode, so a face meshed alone has other points along its edges than its neighbours. The wrapper joins them afterwards, a placed item at a time, by topology and exact copies: each edge's ends take the earliest meshing's vertex, then the meshings' points along the edge are put in one order and each side's boundary segments split at the points it lacks (the triangle on each into a fan). Every point is one meshing's own, copied, so both sides have the same numbers; nothing moves but corners. A closed shell is never joined to another shell along an edge they share. Open edges are counted by position over the whole mesh, in single precision minus the origin, as output. Pairs of triangles on the same three points wound opposite ways (folds) are removed, with an info diagnostic. Each edge's polyline is the earliest meshing's side alone, so cad-scene's join gets one path.
- **The build** (`build-smlib.sh`, about 1.5 minutes, then `build.sh`, seconds): SMLib and SM_API (235 files) into one static library, for Emscripten (`-Os -fwasm-exceptions`) or natively (`T=native`, for probes); oneTBB, its only dependency, replaced by a serial stand-in (`native/tbb/`). Each library's `inc/` must come first for its own files (both have a `StdAfx.h`). Reproducible: `LC_ALL=C` (its objects are archived in a glob's order) and the repository mapped to `kerne/` (`-ffile-prefix-map`), with the pinned Emscripten. The builder resets SMLib's shared tolerance context before each build and B-rep, so a part's mesh doesn't depend on what its worker built before.

## More

The [kerne README](https://github.com/ncotb/kerne#readme) has the architecture, the tools and the other packages. Notes for working on this package (SMLib's quirks and the builder's workarounds, tolerances and scale, the triangulator, what isn't built, how it does on the corpus): [`docs/dev-notes.md`](https://github.com/ncotb/kerne/blob/main/packages/kerne-smlib/docs/dev-notes.md), in the repository. SMLib's own `.agents/` notes (`skills/smlib-brep-model/references/brep-format.md` above all) document its B-rep model.

## License

AGPL-3.0-only (`LICENSE.txt`), with SMLib's Apache-2.0 license beside the module (`LICENSE-SMLib.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/kerne-smlib.
