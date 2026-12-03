# kerne-occt: developer notes

For work on `kerne-occt`. What it does is in its [`README.md`](../README.md); OCCT's healing in [cad-heal's `docs/reference-healers.md`](../../cad-heal/docs/reference-healers.md); the B-rep model and its routes' decisions (phases 4, 6 and 7, decisions 8, 15 and 19) in [`docs/brep-model.md`](../../../docs/brep-model.md). The full record of the measurements summarized here is in `git show V0.4.1:docs/backends.md`.

## OCCT's quirks, and what we do about them

- **OCCT 8.1 against 7.6.1** (`occt-import-js`): 8.1's `ShapeFix_Face` adds natural bounds to a lone wire on a doubly closed surface, right for `ADVANCED_FACE`s (`bug28414_bug_toroidal_surface.stp`, `bug29564.stp`) but wrong for curve-bounded spheres and tori in geometric sets (`trj4_k1_geo-pe-203.stp`), so it's off for geometrically bounded surfaces only. `occt-import-js` is itself wrong on some parts (bicycle #1170) and drops faces' fill colours in `2.stp`.
- **BRepMesh's cone seam amplifier** (patch `0001`, `conical-surface.step`): `SeamEdgeAmplifier` matches p-curves by the point at `FirstParameter()`, -2e100 for a `Geom2d_Line`, so a seam line with any u slope swaps them and the face fails. Found with a probe build running the mesher's stages one at a time through `BRepMesh_Context` (initialize parameters as `BRepMesh_IncrementalMesh::initParameters` does, or the healer crashes on `MinSize` 0).
- **An unbounded p-curve hangs the mesher:** a `Geom2d_Line` given to `BRep_Builder::Range` with its own +/-2e100 bounds makes shape processing and meshing run without end. Healing's p-curves carry no coedge range, so the builder gives an unbounded p-curve its coedge's range, else its edge curve's (before it, OCCT lost 2,187 faces and 9 parts to healing over the corpus; after, 5 and none).
- **A 2D offset p-curve crashes the STEP route** ("null function or function signature mismatch" inside the module, on an `OFFSET_CURVE_2D` as a p-curve); the native route builds the same model. No corpus file has one.
- **ShapeFix at a seam:** a hole whose vertices lie on a closed B-spline's seam (bicycle #23723) projects open by one period; `FixMissingSeam` and `ShapeFix_ComposeShell` then make an overlapping face and a zero-area one, slowly. No ShapeFix mode helps. Left as is.
- **A band of a tube with two outer bounds and a hole** (`Median_cx-fs01_bicycle.stp` #21557: a B-spline tube closed in u, two `FACE_OUTER_BOUND`s run opposite ways, and a lens-shaped `FACE_BOUND`): the only consistent reading is the band less the lens, 3,512.20 mm^2 (cad-oracle; tess-kerne's mesh 3,509.86), confirmed independently by its 312-face shell closing (the sum of n dA 0.16 against an area of 119,063; open by 149 with OCCT's mesh). OCCT meshes something else (401 mm^2, its measure 132, invalid). Recorded, not worked around.
- **Tessellated strips and fans:** OCCT 8.1 (`StepToTopoDS_TranslateFace`) winds them the reverse of Part 42, gives no face ids and no edges; step-import reads them itself.
- **Placements without a reference direction:** OCCT's STEP reader completes them with `gp_Ax2(P, N)`'s own x, not Part 42's `build_axes`, so a surface's u can be the opposite of the standard's (`bug27693_cornetta-step.stp`'s plane #1559) and p-curves or trims on it are read against the wrong x. From the B-rep model OCCT gets Part 42's x written out.
- **`ORIENTED_FACE` isn't read:** OCCT's shell translation takes only `FACE_SURFACE`s, so a face used through an `ORIENTED_FACE` is left out; our writer writes a reversed face turned over instead (`brep-model.md`, decision 19).
- **Faces against their closed shell:** shape healing turns them back, so OCCT's meshes can't show a face's sense there.
- **Last bits:** BRepMesh's triangulation and BRepGProp's areas of faces off their surfaces change with directions' last bits (normalized again, x made orthogonal to the axis): from the model, about one face in a thousand gets other triangles, and such areas move by a few 1e-6.
- **The face classifier** (`BRepClass_FaceClassifier`, the probe's `occt_probe_classify`) doesn't reduce a point by the surface's period (a point a period from the face's p-curves is out), and calls in some points outside a B-spline's (u, v) domain in a direction without a period.
- **Ellipse lengths run long:** BRepGProp's linear properties of ellipse edges exceed the exact length (0.2 % on `trj7_k1-ec`'s), the cause not looked for; `geom_curves.ts` classifies such faces apart.
- **Messages:** "Unresolved Reference" can come from the header alone; in the corpus a part prints at most two messages.
- **The probe's `occt_probe_build`** needs STEP's controller initialized (`STEPControl_Controller::Init()`) as `occt_probe_read` does; both share one initialization.
- **OCCT's measures on B-spline faces aren't a reference:** `BRepGProp::SurfaceProperties` without its precision argument is more than 2 % off on about 4 in 10 of the B-spline faces of four corpus files where OCCT's own mesh agrees with an independent boundary integral (`bug25166_piston.stp` #1529: 48 % under). So a check against OCCT's measures classifies each disagreement by OCCT's mesh of the face, and SMLib's measures as a second opinion, rather than counting it (`corpus_checks/oracle_corpus.ts`).
- **Errors OCCT can't see:** `faceFailures` judging a mesh by OCCT's own measure misses faces where both are wrong: `bug30790.step`'s 148 B-spline tubes (healing collapses them: empty mesh, area 1e-17 mm^2) and sphere faces meshed and measured as their complements (`trj3_s1-ct-203.stp` #1939, `trj3_s1-ct-214.stp` #1905, `HEAD_BACK.stp` #314). The fallback's judge catches the analytic ones by the area oracle; `Part.measures` keeps OCCT's.
- **Slow parts:** by size at an absolute deflection (`bug28366_fuselage.stp` #368, `as1_motor.step` #6322), or faces with thousands of holes (`bug24024_slow_import.stp` #76247, about a minute at medium with measures on an M4). `bug30790.step`'s parts #11-21 and #24 get far slower at tighter angles (seconds at 28.6 degrees, timeouts at 12.5): not investigated.

## The build

- The data segment is mostly TKernel's CJK code-page tables and `AdvApp2Var` tables.
- **The `VBernstein` patch** (`occt_overlay/`, unused): computes the 840 kB Bernstein table instead of storing it (-468 kB under brotli); reached only by `AppCont_LeastSquare`, never by the corpus. If adopted, check the upstream header's hash in the build.

## Probing

Copy `occt_tess.cpp` to the scratchpad, add probes switched by environment variables (through `Module.ENV` in `preRun`; Node's `process.env` isn't seen), link against `build/occt-Os` (compile 1 s, link 7 s). A probe's `printf` reaches the adapter's messages, not the terminal. Healing changes shapes in place, shared edges included: dump a shape as built before shape processing runs, or it shows healing's p-curves.

## Backlog

- Moving the seam away from a hole before ShapeFix, or dropping the bad face; Delabella for faces with many holes (faster on `bug24024_slow_import.stp` but leaves more faces untriangulated over the corpus); a deep dive into both first.
- Size: stub the CJK tables (a source patch); a reader-only controller (about 150 kB).
- The errors OCCT can't see (above): the sphere (orientation through ShapeFix?), `ec_turbine-A.stp` #11034's short mesh, the tubes' collapse (a tolerance against the face's size?).
- **Tighter angles:** `bug30790.step`'s parts #11-21 and #24 take 0.5 s each at 28.6 degrees, 24-44 s at 15 (medium) and time out at 12.5 and below, whatever the distance; find out why (the same file has the corpus's most unmeshed faces).
- Not tested: a module that compiles but fails to instantiate; a part needing more than 2 GB.
