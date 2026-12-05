# @ncotb/cad-geom

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

Shape interrogation for kerne's B-rep models (evaluation, inversion, projection, bounds, 2D classification), as a C++ library compiled to WebAssembly.

## Install

```sh
npm install @ncotb/cad-geom
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## WebAssembly

Its WebAssembly module (`dist/cad_geom.{mjs,wasm}`) is built from the C++ in kerne's `packages/cad-geom` with Eigen's headers (MPL-2.0).

## API

Shape interrogation on B-rep models, C++ compiled to WebAssembly (`build.sh module` builds `dist/cad_geom.{mjs,wasm}`; its design rules are in [`docs/dev-notes.md`](docs/dev-notes.md)): every curve kind evaluated to second derivatives, bounded, inverted globally and measured, surfaces at the level their lane has reached. `init()` loads the module (or a host's: `init({glue, wasm})`, as the backends take theirs); a `Geometry` holds one model's buffer, copied in once, and answers each query for a curve or surface row over a batch of parameters or points, results in typed arrays. Statuses and certainties are the contract's names (`STATUS`, `CERTAINTY`, per item as their codes); a row that can't be made says why in `status` rather than throwing. `dispose()` (or `using`) frees the model. `project(curve, surface, lo, hi, tol)` makes a 3D curve's p-curve on a surface, parameterized by the curve's own parameter: in closed form where a table allows (curves on planes, elementary surfaces' iso-lines), else traced and fitted with a 2D B-spline, its `error` measured in 3D between samples (status `ok` promises `error <= tol`), cut at poles, with the other copy where it lies on a seam (`seamTwin`). The face queries (`faceInfo`, `classifyOnFace`, `nestFace`, `selfIntersectFace`, `facePieces`) project the p-curves a model lacks (STEP files without them): each coedge's edge curve over its edge's range, the seam copy its use takes; `projectCoedge` and `evalCoedge` give a coedge's projection (at a tolerance given, `within` a looser one for how far the curve may lie off the surface, as tess-kerne projects) and the p-curve the face queries use, `setProjectMissingPcurves(false)` turns it off (those faces then `noPcurve`). `faceCreases(face, minAngle)` gives a face's C0 creases, for a mesher to meet as constraints: the iso-lines where its surface is only C0 by its form (a B-spline's knots of multiplicity at least its degree, an extrusion's or revolution's profile breaks, a closed surface's seam) and its normals jump by more than `minAngle`, clipped to the face, each piece `{isoU, at, lo, hi, jump}` with whether each end is on the face's boundary (past its loop by one to two (u, v) tolerances) or inside it, where the jump fades (C++: `creases.h`'s `findCreases` over a caller's own classification). C++ only so far: `intersectLine` (`surface.h`), a line against a surface within a tolerance, its crossings proven unique, tangencies and overlaps (a line lying in the surface) reported rather than resolved, for point classification.

```ts
import fs from 'node:fs';
import { Geometry, STATUS } from '@ncotb/cad-geom';

using g = await Geometry.open(fs.readFileSync('packages/cad-brep/test/reference/fixtures/curves-s1.cbr'));
const circle = 5;                                       // a circle of radius 2 in a tilted frame
const { lo, hi } = g.curveInfo(circle);                 // 0, 2 pi (period 2 pi)
const e = g.evalCurve(circle, [0, Math.PI / 2], 1);     // per parameter: the point, then C'
const inv = g.invertCurve(circle, e.values.subarray(0, 3), lo, hi, 1e-9);
inv.params[0], STATUS[inv.statuses[0]!], inv.flags[0];  // 0, 'ok', 1 (on the seam)
g.arcLength(circle, [0, Math.PI], 1e-12).value[0];      // 6.283185307179586
```

## Documentation

The design rules, with their alternatives, are in [`docs/dev-notes.md`](docs/dev-notes.md); the [kerne README](https://github.com/ncotb/kerne#readme) documents the other packages, the tools and the architecture.

## Architecture

cad-geom is kerne's interrogation core: the geometry every other piece of our own stack asks questions of. Given one part's B-rep model (cad-brep's buffer), it evaluates every curve and surface kind to second derivatives, bounds them, inverts points onto them globally, measures arc length, projects 3D curves to p-curves, and classifies points and loops in a face's (u, v). It is a C++20 library with no dependency but Eigen's headers (one source) and Shewchuk's predicates (vendored); `build.sh` builds it as a static library (`build/cad-geom-<target>/libcadgeom.a`) that other modules compile in (tess-kerne, cad-oracle), and as a WebAssembly module of its own (`dist/cad_geom.{mjs,wasm}`) for the TypeScript layer. It doesn't mesh, measure areas or heal: those are tess-kerne, cad-oracle and cad-heal, which build on it. Developers' notes (the rules as built, why, and what's open): [`docs/dev-notes.md`](docs/dev-notes.md), including how sound each query is and the libraries surveyed.

### The contracts

The headers in `native/include/cad_geom/` are the contracts; each has its implementation in `native/src/`.

| Header | What | Sources |
|---|---|---|
| `vec.h`, `result.h` | small vectors; what every query returns besides its value: `Status`, `Certainty` (unique, ambiguous, none), `Side` (in, out, on), `Estimate` (a value with an a posteriori error), `Provenance` | |
| `interval.h`, `dd.h` | interval arithmetic with outward rounding in software (WebAssembly has no rounding modes), for the bounds that must hold; double-double arithmetic by error-free transformations | header-only |
| `model.h` | a read-only, zero-copy view of a model buffer through cad-brep's generated `cad_brep.h` | header-only |
| `tolerance.h` | `Tolerances`: the 3D tolerance an edge or face is judged by, one rule for every consumer | `tolerance.cpp` |
| `curve.h` | `Curve` (evaluation, breaks, joints, bounds, derivative bounds, singular parameters), `makeCurve` for every curve kind, `invertCurve` (global), `arcLength`, `paramAtLength` | `curve.cpp`, `curve_conic.cpp`, `curve_spline.cpp`, `curve_compound.cpp` |
| `surface.h` | `Surface` (evaluation, normals, breaks, bounds, singularities), `makeSurface`, `closeInFact`, `invertSurface` (global), `localFoot`, `intersectLine` | `surface.cpp`, `surface_elementary.cpp`, `surface_spline.cpp`, `surface_compound.cpp`, `surface_closed.cpp`, `surface_line.cpp` |
| `numerics.h` | the B-spline toolkit (Piegl and Tiller: spans, basis, knot insertion, Bezier pieces, degree elevation), adaptive Gauss-Kronrod quadrature, Bernstein root isolation, 2D curve fitting with the error measured between samples | `numerics*.cpp` |
| `predicates.h` | exact `orient2d` and `incircle` | `predicates.cpp` over `native/third_party/predicates.c` |
| `geom2d.h` | 2D geometry in (u, v): curve-curve and self-intersection, signed area, a point against loops, loops' nesting, with periods and pole lines | `geom2d.cpp` |
| `project.h` | `projectCurve`: a 3D curve to a p-curve, exact by a table where it can be, else traced by continuation and fitted; `offSurfaceLimit`; p-curves as numbers between modules | `project.cpp`, `project_exact.cpp`, `project_trace.cpp` |
| `creases.h`, `folds.h` | a face's C0 creases (iso-lines where the normal jumps) and folds (where S_u x S_v passes through zero), for meshers | `creases.cpp`, `folds.cpp` |

`curve_impl.h`, `surface_impl.h` and `project_impl.h` are the implementations' shared internals (`CurveImpl`, `SurfaceImpl`), not contracts.

Three rules hold across them. No query hides an ambiguity or a failure in a single number: a foot comes with its certainty and alternatives, a point against a region can be on it, an intersection gives crossings, tangencies and overlaps. No derivative or difference is formed from absolute coordinates: each evaluator works relative to a local origin (a span's pole centroid, a placement's origin) and adds it to the point only, so parts far from the origin keep their precision. And a model is read as it is: a row that can't be made gives a status (`unsupported`, `invalidModel`), never a throw.

### Rigor

Floating point with a posteriori error estimates (`Estimate`: the error is expected, not guaranteed), interval arithmetic only for the bounds that prune global searches and guarantee deflections (`bound`, `derivBound`), and exact predicates where an answer is a sign. Global searches (`invertCurve`, `invertSurface`, `intersectLine`) are branch and bound on those bounds, then Newton or Gauss-Newton; `intersectLine` proves each crossing unique by interval Newton (Krawczyk's operator).

### The face API

On top of the contracts, `native/src/cad_geom_api.cpp` makes each face's loops in (u, v) the way every consumer is to see them: each coedge's p-curve range (derived from the edge's curve where the model gives none, as STEP never does), coedges without p-curves projected from their edges' curves (at the edge's tolerance, made once per coedge and kept, or given by another module), joints within the face's tolerance bridged, the surface closed as it closes in fact, its pole lines and periods. Classification, nesting, self-intersection and creases are asked of those loops. tess-kerne's mesher and cad-oracle (through `cad-oracle/native/src/geom_api.h`) call the same functions, so a mesh, an area and a ray see one face.

### The C API and the TypeScript layer

`cad_geom_api.cpp` is also the module's C API: `cg_*` functions (every one exported; `build.sh` reads the list from that file), a model's buffer copied in once (`cg_model_new` takes ownership) and its curves and surfaces made on first use per row, every query over a batch of parameters or points into flat arrays, statuses and certainties as one byte each, lists of varying length into one scratch array valid until the next call. `cg_api_version` names the API; `src/index.ts` checks it at `init`.

`src/index.ts` wraps it: `init()` loads the module (or a host's, `init({glue, wasm})`), a `Geometry` holds one model's handle and turns each query's arrays into typed arrays and named statuses (`STATUS`, `CERTAINTY`, `SIDE`, ...), and `dispose()` (or `using`) frees it. `src/deviation.ts` is a mesh's sampled distance from its faces' surfaces, a judge a host can give its fallback tessellator. The API is listed in the kerne README.

### Building and testing

`./build.sh` builds the library (`T=wasm`, `T=wasm-lto` for modules linked with `-flto`, or `T=native`), `./build.sh module` the WebAssembly module, `./build.sh test` the C++ tests in `native/test/` (our own harness, `check.h`; `fixtures.ts` embeds cad-brep's test models and reference shapes as a header) natively under AddressSanitizer and UBSan and again as WebAssembly (`./build.sh test-build` builds them without running them, as `npm test` does first). Each mode does nothing when what it builds is fresh, its inputs' contents unchanged (kerne's `scripts/check-dist.ts`; `FORCE=1` rebuilds). Every build is reproducible with the pinned Emscripten, passes `-ffp-contract=off`, and refuses Eigen headers outside an allow-list of MPL-2.0 modules. `test/*.test.ts` test the TypeScript layer and run the native tests.

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/cad-geom.
