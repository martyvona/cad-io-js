# Backlog

Known work not yet scheduled. What is planned, in order, is the README's Roadmap. Work that belongs to one package is in that package's `docs/dev-notes.md`, under "Backlog"; this list holds the rest: new formats, work across packages, the tests', and open questions.

## Each package's

- STEP: [step-parser](../packages/step-parser/docs/dev-notes.md) (large files, Part 21 edition 3), [step-schemas](../packages/step-schemas/docs/dev-notes.md) (dictionaries, WHERE rules), [step-import](../packages/step-import/docs/dev-notes.md) (PMI, attributes, materials, SHUOs, tessellated extras, styles).
- The model and the scene: [cad-brep](../packages/cad-brep/docs/dev-notes.md) (the canonical model's rules not built, baked copies' consumers), [cad-scene](../packages/cad-scene/docs/dev-notes.md) (adaptive deflection, maximum chord, levels of detail in use).
- Our kernel: [tess-kerne](../packages/tess-kerne/docs/dev-notes.md), [cad-heal](../packages/cad-heal/docs/dev-notes.md), [cad-geom](../packages/cad-geom/docs/dev-notes.md), [cad-oracle](../packages/cad-oracle/docs/dev-notes.md).
- The other backends: [kerne-occt](../packages/kerne-occt/docs/dev-notes.md), [kerne-smlib](../packages/kerne-smlib/docs/dev-notes.md).
- Exporters: [gltf-export](../packages/gltf-export/docs/dev-notes.md), [3mf-export](../packages/3mf-export/docs/dev-notes.md).
- The viewer: [kerne-gui](../packages/kerne-gui/docs/dev-notes.md).

## Formats

The research behind these is in [`file_format_research.md`](file_format_research.md).

- **OCCT BREP and FreeCAD**, import and export through the B-rep model: our BREP parser into the model, BREP written by our own writer or by OCCT after the native builder (file_format_research.md, "OCCT BREP"); OCCT documents (`.xbf`) with them; then QIF; IGES's MSBO form if IGES is taken up.
- **Exporting STL and OBJ** (the mesh helpers are there).

## Geometry and tessellation

- An on-demand check for geometric self-intersection, of meshes and of B-reps (faces crossing each other or themselves), apart from meshing; meshing checks topology only (oriented manifold per closed shell).
- Native backends for Node (the CLI and other Node consumers), beside the WebAssembly modules every host runs today: a Node-API binding over each backend's C API (the functions the WebAssembly glue calls), lifting WebAssembly's 4 GB limit on a part and and running at native speed (tess-kerne keeps about 160-190 bytes per triangle, so a part past roughly 15-20M triangles fits only natively). What it takes: prebuilt binaries per platform for npm, the WebAssembly modules the fallback where none is prebuilt; the backends in child processes rather than worker threads, since a native crash ends the process where a WebAssembly trap is caught (tess-workers); a native OCCT build beside the WebAssembly one; the mesh cache's key naming the build, as native and WebAssembly results may differ in their last bits; the corpus checks run on both.
- A strict mode for bit-identical results across platforms, at a cost in speed and complexity ([tess-kerne's dev notes](../packages/tess-kerne/docs/dev-notes.md): what differs and the fixes measured; [cad-geom's](../packages/cad-geom/docs/dev-notes.md)).
- The TypeScript interrogation still sampled, moved onto cad-geom or kept with its limits stated: cad-brep's `nearestParam` (at runtime through `edgeParams` and trims, so `faceOutlines`), `nearestParams`, step-import's seam and coinciding p-curve judgements, cad-scene's area oracle and the corpus checks' `area_oracle.ts` (where each is used and how it fails: cad-brep's dev notes). cad-geom is the rigorous core these would call (inversion and projection with stated certainty, the face API, point classification through cad-oracle; what it still lacks for full rigour: its dev notes).

## Tests and checks

- Corpus checks whose meshing times out under load give other counts from run to run (`roundtrip_corpus`'s `bug24024_slow_import.stp` "nothing to export"): to be made deterministic. (The viewer's load-sensitive checks: kerne-gui's dev notes.)
- `backend_speed.ts` and `cache_check.ts` run again and their logs committed, with low power mode off and the CPU idle.

## Documentation

- A live documentation site: a subset of the Markdown documents published, with PDFs of them made by `scripts/md2pdf.sh` (Typst, pinned) as the viewer's builds once made the README's and the STEP tutorial's.

## Open questions

- JT's "combining formats" clause, as it applies to converting JT to glTF or 3MF (`file_format_research.md`, which has the formats' other open questions).
- The STEP schemas' open questions are in [step-schemas' dev notes](../packages/step-schemas/docs/dev-notes.md).

## Evaluated, not taken

**Kernels as tessellation backends.** Each was read (and BRL-CAD run) and not taken; the full evaluations are in `git show V0.4.1:docs/backends.md`.

- **BRL-CAD** (`libbrep`'s CDT through `step-g`; LGPL-2.1 only, usable as `kerne-occt` is, a separate LGPL package): not pursued. A native spike over the corpus: its fast mesher meshes most of the faces OCCT fails, but `step-g` loses 18 % of faces in conversion, gets over a thousand analytic faces' geometry wrong (as `ON_RevSurface`s), and the fast mesher doesn't honour the requested tolerance; the rigorous one meshes all or nothing per B-rep and refused most. No clean subsystem compiles alone (STEPcode, `libbu` and its base libraries). What would reopen it: a wrapper building openNURBS B-reps from our model (skipping `step-g` and STEPcode), with the fast mesher holding the tolerance; its `trim_sample` callbacks let a host give two backends the same edge discretization, for a per-face fallback without cracks.
- **Solid Core** (tangency-labs, a Rust port of SMLib, Apache-2.0): about 900 k lines of safe Rust checked against the C++, `wasm32-unknown-unknown` a target, its own STEP reader and tessellator, API 0.0.x; its builder keeps faces' STEP ids but doesn't expose them. Undecided, not measured on our corpus (it would need face ids exposed, or our model's builder ported to it). Its log of SMLib defects (over a thousand entries) is worth reading for kerne-smlib.
- **SINTEF's GoTools, SISL and TTL** (read, nothing built): SISL has NURBS curves and surfaces but no trimmed faces, B-rep or meshing; GoTools has trimmed faces (`CurveOnSurface`, a home for p-curve-only edges) but meshes for viewing only (a grid in (u, v), no chord height or angle, faces not sharing boundary points); TTL is a 2D constrained Delaunay building block with plain floating-point predicates and no refinement. All three are AGPL-3.0-or-later with a section 7(b) term requiring "the producer line" in every data file made with them, which would reach every mesh and export: a question for counsel before any use beyond an oracle in checks. Reopen for an oracle (cad-geom's dev notes), not a backend.

**Prior art** (commits in `third_party/README.md`); none is a dependency except OCCT and stepcode.

- **web-ifc** (C++ -> WASM, MPL-2.0): fast browser Part 21 parser for IFC and trimmed NURBS; the closest architectural analogue.
- **verb** (MIT): NURBS, no trimmed surfaces. **tinyspline** (MIT), **tinynurbs** (BSD-3): NURBS evaluation. **SolveSpace** (GPL): reference only. **cdt2d**, **poly2tri.js**, **earcut**: 2D triangulation.
- **SFA** (NIST, Tcl) walks product structure through closed IFCsvr and tessellates through STP2X3D (OCCT).
- Other OCCT WASM packages: `occt-wasm`, `@bitbybit-dev/occt`, `opencascade.js`.
- Not obtainable: the CAx-IF round-robin files (members only) and the ISO standards; the corpus stands in for the first, the EXPRESS schemas and OCCT's behaviour for the second.
