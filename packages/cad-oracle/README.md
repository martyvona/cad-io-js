# @ncotb/cad-oracle

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

Exact measures of kerne's B-rep models (edge lengths, face perimeters, areas and moments) by integration over the exact geometry, independent of every mesher, as C++ compiled to WebAssembly.

## Install

```sh
npm install @ncotb/cad-oracle
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## WebAssembly

Its WebAssembly module (`dist/cad_oracle.{mjs,wasm}`) is built from the C++ in kerne's `packages/cad-oracle` with Eigen's headers (MPL-2.0).

## Documentation

This README documents the package's API and architecture; [`docs/dev-notes.md`](docs/dev-notes.md) the rules it's built by, why, and what's open, for its developers. The [kerne README](https://github.com/ncotb/kerne#readme) documents the other packages, the tools and kerne's architecture.

## What it is

cad-oracle measures a part's B-rep model (cad-brep's buffer, millimetres) by integrating over its exact curves and surfaces, never over a mesh, so its measures can judge any tessellator, ours included. Every value is an estimate with an a posteriori error and a status; a face's area also carries flags saying why it may be wrong although computed, and a bound on how far its boundary may be off. It also classifies points against closed shells by rays, tells which side of its shell a face's normal points to, and nests a body's shells: what healing needs to orient shells on the model.

It is C++ on cad-geom's interrogation core (compiled in, not called across modules), with a TypeScript layer over its WebAssembly module. It shares cad-geom with tess-kerne but never tess-kerne's code: a check that shares the code under test is blind to its bugs.

<script type="text/x-mermaid">
flowchart TD
  brep["cad-brep: the part's model buffer (and its analysis buffer)"] --> oracle
  geom["cad-geom: evaluation, inversion, projection, the face API (libcadgeom.a, compiled in)"] --> oracle
  oracle["cad-oracle: lengths, areas, moments, fluxes, rays"]
  oracle --> workers["tess-workers: areaOracle set as cad-scene's area oracle (setAreaOracle)"]
  workers --> judge["cad-scene: judging meshes (faceFailures, the fallback, Part.measures)"]
  judge --> users["stepconv, the viewer's face measures"]
  oracle --> heal["cad-heal: measures kept in the analysis, shellVolumes, RayShellSide, nesting (orientShells)"]
  oracle --> checks["corpus checks: oracle_corpus, classify_corpus, heal_effect"]
  tk["tess-kerne: its projections of bare coedges"] -.->|"OracleOptions.projections"| oracle
</script>

![What it is](diagrams/what-it-is.svg)

## Usage

```ts
import { init, Oracle, trusted } from '@ncotb/cad-oracle';

using o = new Oracle(await init(), part.brep.model.buffer);
const m = o.face(0);       // { area: { value, error, status }, perimeter, method, flags, offSurface, boundary, why }
if (trusted(m)) console.log(m.area.value);
o.edgeLength(3).value;     // the edge's curve's length between its vertices' parameters
o.faceMoments(0, { center: [0, 0, 0], degree: 1 });  // [{ exponent: [0, 0, 0], n: [est, est, est] }, ...]
```

Rows, not ids: every face, edge, shell and body argument is a row of the model's table, as everywhere in kerne's B-rep APIs.

## API

The package exports `.` (`src/index.ts`, with `src/judge.ts`'s and `src/shells.ts`'s exports) and `./shell-side` (`src/shell-side.ts`).

### Loading

- **`init(opts?: { glue?, wasm? }): Promise<OracleModule>`** loads the module. With no options, the package's `dist/cad_oracle.{mjs,wasm}`, loaded once and shared (a failed load is retried on the next call); with `glue` (the Emscripten factory, or its URL) and/or `wasm` (bytes, a URL, or a compiled `WebAssembly.Module`), a host's (a bundler's URLs), loaded each call. The glue and the module must come from the same build. Rejects where the module doesn't load or its C API version (`co_api_version`) isn't the one the layer speaks (8): rebuild with `packages/cad-oracle/build.sh module`.
- **`new Oracle(module, buffer, opts?)`** copies the model's bytes into the module (an `ArrayBuffer` or a view) and opens it; throws `Error('cad-oracle: not a B-rep model buffer')` where it isn't one. `Oracle.of(buffer, opts?)` does the same on the default module. `dispose()` (or `using`) frees it; a call after that throws. One module serves any number of oracles.
- **`OracleOptions`** (all optional):

| Option | Default | What |
|---|---|---|
| `relTol` | `1e-10` | the quadrature's relative tolerance on each edge's and loop's integral |
| `checkSecondRay` | `false` | `classify` and `shellSide` need a second usable ray to agree, else unknown ("rays disagree"): for checks |
| `analysis` | none | the model's analysis buffer (cad-brep's): the deviations of p-curves healing made, which `boundary` takes instead of measuring them; the caller pairs it with its model |
| `projectMissing` | `true` | the face API projects coedges without p-curves (their faces then flagged `projectedBoundary`); `false`: such a face's area isn't computed (status not ok, why "a coedge without a p-curve"), the projections' cost spared |
| `projections` | none | projections of coedges without p-curves made elsewhere (tess-kerne's, as cad-geom's `writePcurve` records: a coedge's row, the count of numbers that follow, those), taken in place of the face API's own whatever `projectMissing` says |
| `refuseRelative` | `0` (off) | above 0, a free-form face whose boundary bound alone is past this fraction of an upper estimate of its area isn't integrated: area `NaN`, error `Infinity`, status ok, why "the boundary's error past the limit" (`trusted` at that fraction would refuse it anyway) |

### Measures

Every measure is an **`Estimate`** `{ value, error, status }`: `error` an a posteriori estimate (expected, not guaranteed, to bound `|value - exact|`), `status` one of `STATUS` (`ok`, `unsupported`, `outOfDomain`, `singular`, `noConvergence`, `invalidModel`). A face's integrals state at least 1e-7 of their |value| as error (a margin, `docs/dev-notes.md`). Nothing throws for a bad model: a row out of range gives status `invalidModel` (a face's why "no such face").

- **`edgeLength(edge): Estimate`** the length of the edge's curve between its parameters at its start and end, as the face API takes them (its range, else its vertices inverted onto its curve; cad-geom's `arcLength`: closed forms for lines and circles, else adaptive Gauss-Kronrod span by span). `unsupported` for an edge with no 3D curve; 0 for a degenerate one; `invalidModel` where the parameters can't be had.
- **`face(face): FaceMeasure`** the face's area, perimeter, method and flags:

| Field | What |
|---|---|
| `area` | mm^2; its `error` the quadrature's plus `boundary` where that's known; `unsupported` with `why` where the oracle can't (a surface kind: curve-swept surfaces; a coedge without a p-curve; a loop winding a period it has no term for) |
| `perimeter` | every edge of every edge loop, a seam twice (as OCCT and the corpus checks count it) |
| `method` | one of `METHOD`: `closedForm` (planes, cylinders, cones, spheres, tori), `extrusion`, `revolution`, `freeForm` (B-splines, offsets, rectangular trims), `none` |
| `flags` | names from `FLAGS`, below |
| `offSurface` | the largest distance of a loop's point from the surface over the loops' size (closed forms; free-form faces: a coedge's ends on the surface from its edge's vertices); else `NaN` |
| `boundary` | how far the area can be off for its loops not being where its edges' curves are (mm^2): over the edge loops' uses, each p-curve's deviation from its edge's curve plus the edge's vertex gap, times the edge's length; `NaN` where a deviation couldn't be had (then `trusted` refuses the face) |
| `why` | a short phrase where the area isn't computed or not ok; else `''` |

- **The flags** (`FLAGS`, bit values; `flagsOf(bits)` names them):

| Flag | Bit | Meaning |
|---|---|---|
| `orientation` | 1 | the loops' signed integral came out negative (loops against the face's sense): the absolute value is reported |
| `sphereSide` | 2 | past half a sphere, or of a revolution closed by two poles: the area is known modulo the whole surface's, so loops the other way round give the complement; the smaller side is the likelier face |
| `loose` | 4 | a face in no shell (a face item) on a surface closed both ways (by periods, or by pole lines or apexes at both ends: a sphere, a torus), where its loops bound two regions and nothing fixes which is the face, unless healing's looseSide settled it (the analysis's face `turned` bit 4 or 8, read where `OracleOptions.analysis` is given); a loose face on any other surface bounds one region and is measured and trusted as a shelled one |
| `winds` | 8 | a loop winds a period (round a torus's minor circle, a revolution's closed profile, a band round a tube). Where the surface is closed in the direction wound and the windings cancel, the area takes the seam's term and is a value, known modulo the whole surface's (a face against its sense then gives its complement, unflagged); elsewhere, and for moments and fluxes, unsupported with the reason |
| `noLoops` | 16 | no edge loops: 0 on an open surface; a whole sphere, torus or closed revolution gets its whole area |
| `offSurface` | 32 | a loop's point farther from the surface than 1e-2 of the loops' size (an edge not on its face) |
| `projectedBoundary` | 64 | the loops come in part from the face API's projection, not given or healed p-curves: said, not refused; the projection's error is in `boundary` |
| `cells` | 128 | a free-form face integrated in bands of its inner direction, the surface not sound across the face (an offset folding) |
| `edgesPlaced` | 256 | a projected p-curve isn't within its edge's tolerance (its curve off the surface within cad-geom's `offSurfaceLimit`): the face API placed it on its feet, as the mesher does; said, not refused, the deviation in `boundary` |

- **`trusted(m, relative = 1e-6): boolean`** whether to rely on an area: status ok, no flags but `projectedBoundary`, `edgesPlaced` and `winds`, `boundary` finite, and `area.error` (the boundary's included) within `relative` of the value. False says only that: an untrusted measure is still a value or not. What users are shown is the value and its error, with the flags no estimate covers (`sphereSide`, `loose`, `orientation`, `noLoops`) beside it.
- **`faceMoments(face, { center = [0, 0, 0], degree = 1 }): Moment[]`** for every monomial (p - c)^(a, b, c) of degree at most `degree` (by degree, then a, then b, descending), its integral times each component of the area vector n (the face's sense applied): `{ exponent: [a, b, c], n: [Estimate, Estimate, Estimate] }`. Over a closed shell's faces the divergence theorem gives the volume as (x n_x + y n_y + z n_z) / 3 summed over the degree-1 monomials, first moments as x^2 n_x / 2 and so on. `degree` is 0 to `MAX_MOMENT_DEGREE` (4); another throws. Unsupported where the area is, and on faces flagged `winds`.
- **`faceFlux(face, center = [0, 0, 0]): [Estimate, Estimate, Estimate]`** the integrals of (p - c)_j n_j for j = x, y, z, the three of `faceMoments`' degree 1 a volume needs (a closed shell's signed volume is their sum over its faces / 3), integrated alone, so cheaper.
- **`faceAndFlux(face, center = [0, 0, 0]): { measure, flux? }`** `face(face)` with `faceFlux(face, center)` from the same pass where the face is free-form (about half the cost of the two; the flux the same bits as `faceFlux`'s); elsewhere the measure alone, `flux` absent.

### Point classification

- **`classify(shell, p): PointClass`** point `p` against a closed shell by parity: rays from `p` in a fixed set of directions (a cube's 26 face, edge and corner directions turned off the model's axes, at most 16 tried), the first whose every hit is a clean crossing of a face beyond 2 x the tolerance from `p` deciding (with `checkSecondRay`, a second must agree). `side`: `inside`, `outside`, `on` (within the tolerance of the shell on 3 or more rays and every ray), or `unknown` (no usable ray, rays disagreeing, no finite box), with `why`; `ray` the deciding ray (`direction`, `length`, `crossings`), `tried`, `rejected` counts by reason (`boundary`, `tangency`, `overlap`, `budget`, `near`), `checked`.
- **`shellSide(shell, face, eps): FaceSide`** which side of its closed shell a point just outside the face lies on: a point well inside the face moved `eps` along the face's normal (its sense applied; negative: against it; at least 10 x the face's tolerance, less taken as that), classified. `outside`: the face's normal points out of the shell; `inside`: into it (rightly so for a void's faces); `unknown` with `why`. Also `from` (the point on the face), `point`, `eps` (as taken) and `classified`.
- **`nesting(body): number[]`** per shell of body row `body`, in order, the index among them of the smallest shell holding it, -1 for none, -2 where it can't be told (an open shell; points of it on both sides of another, or inside and on; a point unknown). `[]` for a bad body.

### Judging meshes (`src/judge.ts`)

- **`areaOracle(module, { relative?, relTol?, project?, projectBare?, refuse? })`** cad-scene's `AreaOracle` (matched structurally: cad-oracle doesn't depend on cad-scene), `{ name: 'cad-oracle', areas(model, analysis?, projections?) }`. `areas` gives, by face id, `{ area, perimeter, error }` for each face trusted within `relative` (default `JUDGE_RELATIVE`), measured at `relTol` (default `JUDGE_REL_TOL`), coedges without p-curves projected where `project` (default `JUDGE_PROJECT`); faces sharing an id are left out. Given a healed model's analysis, it reads the measures healing stored there where the analysis is of that model (its hash) and was measured with these options, else it measures (the analysis then supplying healed p-curves' deviations). Faces left untrusted are measured again through `projections` where given (a backend's own of the coedges without p-curves), then, where `projectBare` (default `JUDGE_PROJECT_BARE`), those still wanting a p-curve with the oracle's own projections. Unless `refuse` is `false`, `refuseRelative` is `relative`: the faces trusted and their areas are the same either way. tess-workers' workers set it as cad-scene's area oracle (`setAreaOracle`) on their first request with measures, so every backend's results carry its areas (OCCT's native route, SMLib, tess-kerne and the fallback's judge pass the request's analysis and, for tess-kerne, its projections), and a pool's backend version ends with `AREA_ORACLE_ID`.
- **`JUDGE_RELATIVE`** `1e-2`: a third of `faceFailures`' smallest limit (3 % short), so a mesh judged short is short of every area the bound allows.
- **`JUDGE_REL_TOL`** `1e-6`: judging's quadrature tolerance, about a quarter faster than 1e-10, its areas within a few 1e-6 of those.
- **`JUDGE_PROJECT`** `false`; **`JUDGE_PROJECT_BARE`** `true` (`docs/dev-notes.md`).
- **`AREA_ORACLE_ID`** `` `cad-oracle 8 (${JUDGE_RELATIVE}, relTol ${JUDGE_REL_TOL}, no projections)` ``: names the judging areas in a worker pool's backend version, so a cache keyed on it misses when they change; its number is bumped whenever the module's areas, or which faces it trusts, change for some model.
- Types: `JudgedArea`, `ModelLike` (`{ buffer, face: { id } }`).

### Shell volumes (`src/shells.ts`)

- **`shellVolumes(module, model, { sides?, eps?, relTol?, faces?, flux? }): ShellVolume[]`** for every shell of the model's solids (`solidShells`): its signed volume by the divergence theorem (`faceFlux` about the shell's vertex box centre) and error, `known` where the shell is closed, every face's area trusted within 1e-3 and |V| > 4 x the error (else `why`); and `side`, the answer of `sides` (a `ShellSide`; none: `'unknown'`) for its first face with loops at `eps` (default 10 x that face's tolerance, else 1e-2). Positive: the shell faces out of what it encloses. The error is the fluxes' plus, per face, `boundary` x the box's half-diagonal / 3. `relTol` defaults to `JUDGE_REL_TOL`; `faces` and `flux` let a caller reuse measures already taken at that `relTol`.
- **`solidShells(model)`** the shells of the model's solids, each once; **`shellBox(model, shell)`** a shell's faces, its first face with loops, its vertices' box centre `c` and half-diagonal `reach`.
- Types: `ShellModel` (the tables these read), `ShellVolume`.

### Shell sides (`./shell-side`)

- **`ShellSide`** the interface that orients shells: `side(model, shell, face, eps): { side: 'outside' | 'inside' | 'unknown', why?, evidence? }`.
- **`RayShellSide`** its implementation by the oracle's rays (`shellSide`), an `Oracle` kept per model buffer until `dispose()` (or `using`); `new RayShellSide(module, { checkSecondRay?, relTol? })` or `await RayShellSide.create(opts)`. Give it `JUDGE_REL_TOL`: at the default 1e-10 the orientation measures of the faces the rays meet can take minutes on some free-form faces.

### Constants and types

`STATUS`, `METHOD`, `FLAGS` and `flagsOf`, `MAX_MOMENT_DEGREE`; types `Estimate`, `FaceMeasure`, `OracleFlag`, `Method`, `Status`, `Moment`, `PointClass`, `FaceSide`, `Vec3`, `OracleModule`, `OracleInitOptions`, `OracleOptions`.

## How a face's area is computed

<script type="text/x-mermaid">
flowchart TD
  F["face(f)"] --> K{"surface kind"}
  K -->|"plane, cylinder, cone, sphere, torus"| C["closed engine (closed.h, area_closed.cpp): Green's theorem, H closed form, edges' 3D curves mapped by the closed-form inverse"]
  K -->|"extrusion, revolution"| S["swept engine (swept.h, area_swept.cpp): H closed in the profile, over the face API's loops"]
  K -->|"B-spline, offset, rectangular trim"| R{"refuseRelative and boundary past it?"}
  R -->|yes| X["area NaN, not integrated"]
  R -->|no| FF["free-form engine (free.h, free.cpp): H numeric, the inner integral (inner.h) along the direction that isn't periodic, bands where the surface isn't sound (cells)"]
  K -->|"other"| U["unsupported"]
  C --> Q["each loop piece: adaptive Gauss-Kronrod per span (quad.h), errors summed"]
  S --> Q
  FF --> Q
  Q --> M["sign: orientation flag, modulo the whole surface where known so (sphere, torus, two poles, winds)"]
  M --> FL["floor: error at least 1e-7 of the value (kFaceRelFloor)"]
  FL --> B["boundary: p-curve deviations and vertex gaps x edge lengths, added to the error"]
  B --> T["trusted(m, relative)"]
</script>

![How a face's area is computed](diagrams/how-a-face-s-area-is-computed.svg)

All three engines integrate the area element over the face by Green's theorem in the surface's (u, v): the area is the loop integral $\oint H\,du$ with $\partial H / \partial v = -\lVert S_u \times S_v \rVert$, so a face integral becomes one integral along its boundary.

- **Closed forms** (planes, cylinders, cones, spheres, tori): H in closed form; the boundary is each edge's 3D curve between its vertices' parameters, mapped to (u, v) by the surface's closed-form inverse (each point to its nearest on the surface), so these faces don't depend on p-curves at all.
- **Extrusions and revolutions:** H closed in the profile (an extrusion's area element doesn't depend on v, a revolution's on u); the boundary is the face API's loops in (u, v) (given p-curves, else its projection).
- **Free-form** (B-splines, offsets, rectangular trims): H numeric, $H(u, v) = -\int_{v_0}^{v} \lVert S_u \times S_v \rVert\,dt$ by a composite Gauss-Legendre rule along the direction that isn't periodic, its panels doubled until H settles; $v_0$ a pole row the face holds, else the face's lowest v; where both directions are periodic, a cut just below the face. Where the surface isn't sound between $v_0$ and the boundary (an offset folding, a singular evaluation), the inner direction is taken in bands, each band's H from its own bottom row (flagged `cells`).

Integrands other than the area (moments, fluxes: `faceIntegral` in C++) go through the same engines with the integrand in place of the area element. Each component's absolute tolerance is `relTol` times its size near the face times the face's size squared, since an integrand can vanish on a face but for rounding (a flux on a plane through its centre). The rules behind each choice, and the alternatives: `docs/dev-notes.md`.

## Architecture

| File | What |
|---|---|
| `native/include/cad_oracle/oracle.h` | the contract: `Oracle`, `Options`, `FaceMeasure`, `Flag`, `Method`, `trusted`, `Integrand`, `FaceHit`, `RayFace`, `PointClass`, `ShellSide`, `kOffSurface` |
| `native/src/oracle.cpp` | the oracle: edge lengths, perimeters, the face's engine by surface kind, the boundary bound, the floor |
| `native/src/oracle_impl.h` | `Oracle::Impl`: the model's views, the face API handle, curves and surfaces made once, `seamTerm` |
| `native/src/closed.h`, `area_closed.cpp` | the closed-form engine and its areas |
| `native/src/swept.h`, `area_swept.cpp` | the extrusion and revolution engine and its areas |
| `native/src/free.h`, `free.cpp` | the free-form engine (frames, pole rows, cuts, bands), its areas, `freeUpper` |
| `native/src/inner.h` | the numeric inner integral the free-form engine and `faceIntegral` share, and each component's floor |
| `native/src/integral.cpp` | `faceIntegral`: integrands other than the area on every engine |
| `native/src/quad.h` | quadrature the sources share: `integrateSplit` (Gauss-Kronrod bisected where it doesn't converge), 16-point Gauss-Legendre, `kFaceRelFloor` |
| `native/src/classify.cpp` | `rayFace`, `classify`, `shellSide`, `nesting` |
| `native/src/geom_api.h` | the cad-geom C API functions the oracle calls (the face API), declared, since cad-geom keeps its C API in one source file |
| `native/src/cad_oracle_api.cpp` | the module's C API |
| `src/index.ts`, `judge.ts`, `shells.ts`, `shell-side.ts` | the TypeScript layer, above |

The oracle reads the model buffer in place through cad-geom's `Model` (it must outlive the `Oracle`), and opens its own face API handle on a copy (`cg_model_new`), so edges' parameters, p-curves, projections and classification are exactly what tess-kerne and cad-heal see. Curves and surfaces are made once per row, edge lengths once per edge.

### The C API

For embedders of the WebAssembly module (or of `libcadoracle.a` with cad-geom's library): every function is `extern "C"` in `native/src/cad_oracle_api.cpp`, a model by handle, results into the caller's arrays of doubles, an `Estimate` as three doubles (value, error, status code), status, method, flag, side and rejection codes those of `oracle.h` and cad-geom's `result.h`. A bad handle returns -1 and writes nothing.

| Function | What |
|---|---|
| `int32_t co_api_version()` | 8 |
| `int32_t co_model_new(uint8_t* buffer, uint32_t size, double relTol, const uint8_t* analysis, uint32_t analysisSize, int32_t flags, const double* projections, uint32_t projectionsSize, double refuseRelative)` | an oracle on the model at `buffer` (from `malloc`; owned from then on, freed by `co_model_free`, or here if it isn't a model); `relTol` 0 for the default; `analysis` and `projections` read here, the caller's to free (none: null, 0); `flags` bit 1 no projections (`projectMissing` false), bit 2 `checkSecondRay`; `refuseRelative` 0 off. Its handle, or -1 |
| `void co_model_free(int32_t h)` | frees the oracle and its buffer |
| `int32_t co_edge_length(int32_t h, int32_t edge, double* out)` | `out[0..2]`: the length's estimate |
| `int32_t co_face(int32_t h, int32_t face, double* out, const char** why)` | `out[0..9]`: area (3), perimeter (3), method, flags, offSurface, boundary; `*why` a static string |
| `int32_t co_face_moments(int32_t h, int32_t face, double cx, double cy, double cz, int32_t degree, double* out)` | per exponent of degree at most `degree` (ordered as `faceMoments`) and j = x, y, z, an estimate at `out[3 (3 m + j)]`; -2 for a degree outside 0 to 4 |
| `int32_t co_face_flux(int32_t h, int32_t face, double cx, double cy, double cz, double* out)` | `out[0..8]`: the three flux components' estimates |
| `int32_t co_face_and_flux(int32_t h, int32_t face, double cx, double cy, double cz, double* out, const char** why)` | `co_face`'s `out[0..9]`, the flux at `out[10..18]` and `out[19]` 1 where it came with the area's pass, else `out[19]` 0 |
| `int32_t co_classify(int32_t h, int32_t shell, double px, double py, double pz, double* out, const char** why)` | `out[0..12]`: side, direction (3), length, crossings, tried, rejected (5: boundary, tangency, overlap, budget, near), checked |
| `int32_t co_shell_side(int32_t h, int32_t shell, int32_t face, double eps, double* out, const char** why)` | `out[0..20]`: side, from (3), point (3), eps, then the classification as `co_classify`'s |
| `int32_t co_nesting(int32_t h, int32_t body, int32_t* out, int32_t max)` | up to `max` parents into `out`; returns the count (more than `max`: call again with room) |

In C++, `cadoracle::Oracle` (`oracle.h`) is the same over a buffer it views without copying, with `faceIntegral(face, Integrand)` for any integrand of the point and the area vector and `rayFace(face, o, d, range)` for a line against a trimmed face.

### Building and testing

`./build.sh` builds the library against cad-geom's (`T=wasm` or `T=native`), `./build.sh module` the WebAssembly module `src/index.ts` loads, `./build.sh test` the C++ tests in `native/test/` on cad-geom's harness and fixtures, natively under AddressSanitizer and UBSan and as WebAssembly (`./build.sh test-build` builds them without running them, as `npm test` does first); each does nothing when what it builds is fresh (kerne's `scripts/check-dist.ts`; `FORCE=1` rebuilds). `test/*.test.ts` test the TypeScript layer on built faces and cad-brep's reference shapes, and run the native tests. Over the corpus: `corpus_checks/oracle_corpus.ts` (areas against OCCT's and SMLib's measures, classified by their meshes) and `classify_corpus.ts` (point classification, against OCCT's with `OCCT=1`).

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/cad-oracle.
