# Backlog

Known work not yet scheduled. What is planned, in order, is the README's Roadmap. Work that belongs to one package is in that package's `docs/dev-notes.md`, under "Backlog"; this list holds the rest: new formats, work across packages, the viewer's, the tests', and open questions.

## Each package's

- STEP: [step-parser](../packages/step-parser/docs/dev-notes.md) (large files, Part 21 edition 3), [step-schemas](../packages/step-schemas/docs/dev-notes.md) (dictionaries, WHERE rules), [step-import](../packages/step-import/docs/dev-notes.md) (PMI, attributes, materials, SHUOs, tessellated extras, styles).
- The model and the scene: [cad-brep](../packages/cad-brep/docs/dev-notes.md) (the canonical model's rules not built, baked copies' consumers), [cad-scene](../packages/cad-scene/docs/dev-notes.md) (adaptive deflection, maximum chord, levels of detail in use).
- Our kernel: [tess-kerne](../packages/tess-kerne/docs/dev-notes.md), [cad-heal](../packages/cad-heal/docs/dev-notes.md), [cad-geom](../packages/cad-geom/docs/dev-notes.md), [cad-oracle](../packages/cad-oracle/docs/dev-notes.md).
- The other backends: [kerne-occt](../packages/kerne-occt/docs/dev-notes.md), [kerne-smlib](../packages/kerne-smlib/docs/dev-notes.md).
- Exporters: [gltf-export](../packages/gltf-export/docs/dev-notes.md), [3mf-export](../packages/3mf-export/docs/dev-notes.md).

## Formats

The research behind these is in [`file_format_research.md`](file_format_research.md).

- **OCCT BREP and FreeCAD**, import and export through the B-rep model: our BREP parser into the model, BREP written by our own writer or by OCCT after the native builder (file_format_research.md, "OCCT BREP"); OCCT documents (`.xbf`) with them; then QIF; IGES's MSBO form if IGES is taken up.
- **Exporting STL and OBJ** (the mesh helpers are there).

## Geometry and tessellation

- An on-demand check for geometric self-intersection, of meshes and of B-reps (faces crossing each other or themselves), apart from meshing; meshing checks topology only (oriented manifold per closed shell).
- A strict mode for bit-identical results across platforms, at a cost in speed and complexity ([tess-kerne's dev notes](../packages/tess-kerne/docs/dev-notes.md): what differs and the fixes measured; [cad-geom's](../packages/cad-geom/docs/dev-notes.md)).
- Our own shape interrogation made rigorous and centralized: the audit list (cad-brep's dev notes: `nearestParam`, at runtime through `edgeParams` and outlines; `nearestParams`; `edgeParams`; `step-import`'s seam and coinciding p-curve judgements; the area oracle's own `nearestParam`; the evaluators' numerics) revisited, and curve and surface evaluation, manipulation and interrogation brought into one implementation (cad-geom's: branch and bound on conservative bounds with a tree, knot insertion, the objective in Bernstein form, interval or exact arithmetic where needed, guarded Newton, IPP). First, SISL (`s1954`) prototyped as an independent oracle for the corpus checks, compared with `brep_geometry`'s results.
- cad-geom's projection along a side of its surface's domain, where the curve is far past it: the trace's march stops partway along a long stretch whose feet are clamped to the side (on a unit square, a circle of radius 0.6 about its centre, 0.1 past a side at most, stops about 0.07 along the stretch on y = 1), since its predicted step is the unclamped foot's rate, which the clamped corrector then disagrees with by more than its tolerance. The rate along the side alone (its free parameter's) would follow it. The corpus's curves past a side are within about 1e-2 of it and trace whole; `project_test.cpp`'s cases keep to ranges that do.
- cad-geom's trace drifting where the feet are barely determined (beside a nearly collapsed direction of the surface), by an end the trace's interior checks don't reach: `bug26451_Test_STEP.stp` #15955 face #20441. Edge #77404: its surface's v nearly collapsed near u = 1 (|S_v| about 0.08: v from 0 to 0.92 spans 0.07 mm), the march drifts to v = 0 by its end, 0.072 off where the curve is 0.0054 off (dense inversion), its end vertex's unique foot (0.994, 0.916) 4e-6 off. Edge #77406: seeded at its start vertex's foot (0.9869, 0, 8.4e-4 off) the trace took a spurious branch through the interior (9.88 off: fixed by the retrace from a global foot), but retraced from the interior it drifts near that start to (0.9789, 0), 0.0256 off against the curve's 0.0088. Both are invalidModel either way (tol 1e-6), but healing grows their tolerances by up to 14 x what their gaps need. Tried and dropped: the ends' vertex feet as retrace candidates (fixed #77404, but replaced the trough test's genuine second branch, whose end must stay different), and that gated on Newton from the traced end reaching the vertex's foot (kept the trough, lost #77404). What's needed is a test that tells a drift along a barely determined direction from a genuine second branch.

## Viewer

- An option to switch ambient occlusion from N8AO to three.js's `GTAOPass` (no dependency), to compare.
- Optional `three-mesh-bvh` for faster raycasting on large meshes, now only where a zoom gesture turns about (picking is by ids drawn off screen) (more complexity; less reliable on some mobile GPUs).
- Several files open at once, each a top node of the tree named after its file (the viewer opens one model at a time).
- Layers in use: `Scene.layers` is read from STEP (names, visibility, member parts and faces) but nothing uses it yet. The viewer showing layers, hiding the members of invisible layers (as OCCT and CAD viewers do), and the exporters carrying layers in our own extras, so they survive round trips (the importers of glTF, three.js JSON and 3MF give none today).
- The viewer's healing limited to the parts it meshes: Heal B-reps heals every part with a B-rep (cad-heal's `healScene`), while the model worker meshes only the parts placed in the tree (`model-load.ts`'s `meshable`), so a part no product places would be healed and never drawn (its B-rep model also stays in the worker, never handed to the page). The STEP importer makes a part of every shape representation with geometry, placed or not; none of the corpus's STEP files under 30 MB has one.

## Tests and checks

- Checks that pass or fail with the machine's load, to be made deterministic (a condition waited for, not a time; or timings measured relative to a calibration): the viewer's browser check "zoom while loading" ("zoomed more than once a second") and "step ids" ("select by id") have failed in full runs under load and passed alone; "replay in real time" ("the pause cut", its steps late against the recording's times) has failed alone under load, not yet run on an idle machine. Corpus checks whose meshing times out under load give other counts from run to run (`roundtrip_corpus`'s `bug24024_slow_import.stp` "nothing to export").
- The viewer on iOS itself: Mobile Safari in the iOS Simulator (Xcode and its iOS runtimes, macOS only), driven by safaridriver or Appium, running `safari-check.ts`'s checks and phone-specific ones (touch, the phone's viewport, a phone's memory and worker limits); today's Safari check runs desktop Safari, the same WebKit engine.
- `backend_speed.ts` and `cache_check.ts` run again and their logs committed, with low power mode off and the CPU idle.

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
