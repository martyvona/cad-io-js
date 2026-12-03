# @ncotb/tess-kerne

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

Our own tessellator for kerne's B-rep models (edges meshed once, faces in (u, v) by constrained Delaunay refinement against a metric), as C++ compiled to WebAssembly.

## Install

```sh
npm install @ncotb/tess-kerne
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## WebAssembly

Its WebAssembly module (`dist/tess_kerne.{mjs,wasm}`) is built from the C++ in kerne's `packages/tess-kerne` and `packages/cad-geom` with Eigen's headers (MPL-2.0). In the repository, `./build.sh module` builds it, `./build.sh test` runs the C++ tests natively (under AddressSanitizer and UBSan) and as WebAssembly, and `./build.sh` alone builds the static library (`T=native` for the host's compiler).

## Architecture

tess-kerne meshes one part at a time. A request (cad-scene's `TessellationRequest`) carries the part's B-rep model as a `cad-brep` buffer, the deflections in millimetres, an origin and, where healing ran, the part's analysis buffer (healed p-curves, tolerances grown past repair). `KerneTessellator` (`src/index.ts`) copies them into the WebAssembly module and calls its C API (`native/src/tess_kerne_api.cpp`), which runs `PartMesher` (`native/include/tess_kerne/part.h`) on cad-geom's interrogation core, compiled into the same module: surfaces and curves with their derivative bounds, projection and inversion, point classification in (u, v), the shared tolerance function, the folds and creases of a surface.

### Its place among kerne's packages

```mermaid
flowchart TD
  imp["an importer (step-import, ...)<br/>a cad-brep model per part"] --> heal["cad-heal (optional)<br/>the healed model and its analysis"]
  imp --> ts
  heal --> ts["cad-scene's tessellateScene<br/>a request per part, the target's limits"]
  ts --> fb["cad-scene's FallbackTessellator<br/>judges, chooses per face, joins"]
  fb --> cache["tess-cache's CachedTessellator<br/>one per backend"]
  cache --> pool["tess-workers' WorkerTessellator<br/>a pool, time and CPU limits"]
  pool --> kt["KerneTessellator<br/>(src/index.ts), in each worker"]
  kt --> wasm["dist/tess_kerne.wasm<br/>tess_kerne_api.cpp -> PartMesher"]
  geom["cad-geom's C++<br/>(compiled in)"] --> wasm
  kt --> oracle["the thread's area oracle<br/>(cad-oracle, through cad-scene's oracleMeasures)"]
  wasm --> res["TessellationResult<br/>mesh, edges, loose items, diagnostics, reported checks"]
  oracle --> res
  fb -->|"faces in error, parts failed"| smlib["the fallback: kerne-smlib<br/>(or kerne-occt)"]
  res --> fb
```

How the layers around it compose (the cache's key, the pool's limits, the fallback's judge) is the kerne README's "Tessellation" section; how meshes are judged and chosen is "Judging meshes and the fallback (triage)" below.

### How a part is meshed

```mermaid
flowchart TD
  m["the part's model (and analysis)"] --> s["surfaces as they close in fact;<br/>poles and their rings, one reach per pole"]
  s --> e["edges sampled once in 3D, by derivative bounds;<br/>each use placed in its face's (u, v)"]
  e --> c["per face: criteria (a metric, accept()),<br/>creases as constraints"]
  c --> f["per face: constrained Delaunay triangulation<br/>in its developed plane, refined in the metric"]
  f --> q{"segments wanted split?"}
  q -->|"yes (48 rounds at most)"| sp["split those edges in 3D,<br/>for every face using them"]
  sp --> f
  q -->|"no"| r["retries: a stretch-capped meshing of faces far over their patch;<br/>uses fitted again at their tolerance"]
  r --> ab["area balance; thin facets held to the angle<br/>(each followed by more rounds)"]
  ab --> rep["repairs: turned triangles flipped or collapsed;<br/>needles collapsed"]
  rep --> j["checks: point cap, deviation, edges off the surface,<br/>facing, folded fans -> ok, kept with a defect, or failed"]
  j --> out["output: float32 minus the origin, surface normals,<br/>edges, loose curves and points, diagnostics"]
```

1. **Surfaces and poles.** Each face's surface is taken as it closes in fact (a direction whose opposite sides meet within the tolerance is periodic, a side collapsed within it a pole line). Each pole (a sphere's pole, a cone's apex, a B-spline's collapsed row) gets a ring at one reach shared by every face that reaches it (`native/src/poles.cpp`). Inside the ring the face is fans to the pole, made outside the 2D mesher; the ring is a fixed boundary for the mesher.
2. **Edges, once.** Every model edge is sampled once in 3D (`edges.h`) and every face using it gets the same samples in its (u, v), so faces meshed apart meet exactly. The spacing is guaranteed rather than sampled: over each span the curve's derivative bounds hold the chord within the linear deflection, its tangent's turn within the edges' angle (by default half the faces': cad-scene's `profiles.ts`) and its length within what the face's triangles beside it need. A use's (u, v) comes from the source's p-curve, else from a projection of the edge's curve onto the surface, else from inversion of each sample. A face whose loops wind round a period gets a cut (a pseudo-edge); a face with no loops is its surface's natural extent where that closes (a whole sphere or torus); a face whose loops are all holes is its surface's natural extent less them.
3. **Each face in (u, v).** The face's criteria (`criteria.h`) give a local, anisotropic metric (sizes from the principal curvatures, the deflection and the angle, graded over a grid on the face's box) and decide whether a triangle is good enough in 3D (its deviation from the surface, its corners' normals against each other and the facet). The 2D mesher (`mesh2d.h`) builds a constrained Delaunay triangulation of the domain, its boundary fixed, and refines it with Steiner points until every triangle passes, its edges are within the metric's size and its smallest angle (in the metric) reaches `minAngle`. The first triangulation runs in a plane the face develops to (a cone's exact development, else the affine map of the face's mean first fundamental form), so its Delaunay choices are about right in 3D.
4. **Split rounds.** The mesher never splits the boundary: it returns the segments it wanted split, the part splits those edges in 3D (once, for every face that uses them) and meshes the faces they bound again, up to 48 rounds, ending when no face asks. Nothing is refined below the refinement floor, the larger of the part's tolerance and a tenth of the deflection.
5. **After the rounds.** A face whose mesh is far over its surface patch (long triangles across a thin, curved band) is meshed again with its metric's stretch capped; a narrow face whose boundary chords put its area off by more than 2% has the spans responsible split; a face whose thin facets tilt it over its patch is meshed again holding them to the angle; each of these runs more rounds for the neighbours. Then triangles turned against the surface are collapsed away where that's safe (each meshing already flips them where it can), and needles thinner than the floor are collapsed.
6. **Verdicts.** Each face ends meshed, kept with a defect, or failed. A face past its deflection (the larger of the deflection and the face's tolerance), with a triangle turned against its surface, or at its point cap is kept as meshed (manifold, on its edges' shared samples) where the defect is small, and said in a warning; past the limits it is kept too but marked, so a fallback backend can replace it. Faces with no valid domain in (u, v), unsupported surfaces (curve-swept and fixed-reference swept), and pole fans that fold over themselves fail with their cause.
7. **Output.** Each face's points are its boundary's samples (exactly its edges') then the mesher's; normals are the surface's (turned where the face's sense is false); triangles run counterclockwise about the face's normal; positions are float32 minus the request's origin. The result has faces (with their ids), edges (with their kinds and dihedral angles) and the model's loose curve and point items; a model's surface items (a geometric set's surfaces) are faces of their own over their natural extent. With `measures` the area oracle's areas come too, reusing the projections the mesh made; tess-kerne measures none of its own.

The rules behind each step, with the alternatives considered, are in [`docs/dev-notes.md`](docs/dev-notes.md).

## API

The package has three entry points (`package.json`'s `exports`): `@ncotb/tess-kerne` (`src/index.ts`: the tessellator), `@ncotb/tess-kerne/options` (`src/options.ts`: option constants, importable without loading the module) and `@ncotb/tess-kerne/causes` (`src/causes.ts`: reading its diagnostics back, without the module).

```ts
import { KerneTessellator } from '@ncotb/tess-kerne';

const t = new KerneTessellator();
await t.init({ minAngle: Math.PI / 18 });
const result = await t.tessellate({ format: 'cad-brep', data: model, linearDeflection: 0.1,
  angularDeflection: Math.PI / 12, edgeAngularDeflection: Math.PI / 24, edges: true });
```

In kerne the tessellator is usually run in a worker pool behind a cache and a fallback (`tessellateScene`, `stepconv`), not called directly.

### `KerneTessellator`

cad-scene's `Tessellator` interface.

- **`info`**: `{ name: 'tess-kerne', version, license: 'AGPL-3.0-only', formats: ['cad-brep'], supportsFaceIds: true, supportsEdges: true, supportsCurves: true, readsAnalysis: true }`. After `init`, `version` is `VERSION` and the module's name, `"0.4.1, wasm <12 hex digits>"` (the first 6 bytes of the module's SHA-256) or `init`'s `version`; caches key on it, so a rebuilt module misses the cache.
- **`init(options?)`**: loads the module and keeps the options (below) for every later request. Throws a `TypeError` where `wasm` is a compiled `WebAssembly.Module` and no `version` is given (it has no bytes to hash), and an `Error` where the module's C API isn't the version this layer speaks (`tc_api_version`, 23: rebuild the module and its glue together); fetch and compile errors propagate. Calling it again loads a fresh module.
- **`tessellate(request, onProgress?)`**: meshes one part (below) and resolves to a `TessellationResult`. Throws where `init` wasn't called, or the request's `format` isn't `'cad-brep'`. A buffer that isn't a model gives no throw but a result with no triangles and the error diagnostic `tess-kerne: not a cad-brep model`. `onProgress` gets `TessellationProgress` reports (through `progressReporter`, at most one every 100 ms).
- **`expectedCounts(request)`**: each face's expected triangle count by id, as tess-kerne would cap its first meshing of the part with this tessellator's options and the request's deflections, limits and analysis (the cap's count, `PartOptions::expectedOnly`; triage's (h) for any backend's mesh). Faces that fail before the count are left out (no count, not 0). Throws where `init` wasn't called or the buffer isn't a model. Costs about the edge phase of a meshing.
- **`partSize(data)`**: the part's size as tess-kerne estimates it (`part_size.h`'s `partSize`: about its bounding box's diagonal, faces' surfaces included), the length `maxEdge` is a fraction of. Throws where `init` wasn't called or the buffer isn't a model.
- **`memoryBytes()`**: the module's memory in bytes (0 before `init`), for a pool to replace a worker that has grown.
- **`dispose()`**: drops the module; `init` again before further use.

### `init` options (`KerneInitOptions`)

Every option is set once for the tessellator and passed to the module before each call; each maps to a field of `PartOptions` in `native/include/tess_kerne/part.h`, which documents it in full.

| Option | Default | What |
|---|---|---|
| `glue` | `dist/tess_kerne.mjs` | the Emscripten glue: its factory (the `.mjs`'s default export, `KerneFactory`) or its URL |
| `wasm` | `dist/tess_kerne.wasm` | the module: its bytes, its URL, or a compiled `WebAssembly.Module` (then `version` is required) |
| `version` | the module's hash | names the build in `info.version` |
| `minAngle` | 10 degrees (pi / 18) | the smallest angle refinement aims for in each face's triangles, in radians, in the metric; at most 30 degrees (more is clamped); 0 none. A request's `minAngle` overrides it |
| `maxEdge` | none | the longest a triangle's edge may be, as a fraction of each part's size (`partSize`); 0 none. A request's `maxEdge` overrides it |
| `elementaryStretchCap` | none | planes', cylinders', cones', spheres' and tori's size metric's stretch (long size over short) capped at this from their first meshing; under 1 none. A request's overrides it |
| `flipShape` | false | each face's interior sides flipped where that lowers its facets' tilt off the surface, then raises their least angle. A request's overrides it |
| `capFloor`, `capMultiple`, `capCeiling` | 200,000, 64, 10M | each face's point cap: max(floor, multiple x the triangles its size metric expects), at most the ceiling (kerne-gui passes 2M on phones and tablets); 0 or less each its default |
| `maxPointsPerFace` | none | Steiner points per face at most, in place of the cap above (for tests and tuning) |
| `keepDefects` | true | keep a face with a small defect (a few turned triangles, a little past its deflection, at its point cap) rather than fail it, said in a warning; past the limits kept too, marked `pastLimits` |
| `checkDeviation` | true | after the rounds, a face farther from its surface than the larger of the deflection and its tolerance fails (or is kept, with `keepDefects`) |
| `failTurnedOver` | true | a face with a triangle turned against its surface fails (or is kept) |
| `failCapped` | true | a face whose refinement reached its point cap fails (or is kept) |
| `failFoldedFans` | true | a face whose pole fan folds over itself (not manifold once welded) fails |
| `consistentFans`, `apexCorners` | true, true | the rules that keep pole fans from folding: a fan's triangles all wound one way; at an apex, a far end's needle corner left out |
| `areaBalance` | 0.02 | the most a face's mesh area may gain or lose from its boundary's chords, a fraction of its area; 0 no limit |
| `thinTiltLimit` | 0.02 | how far over its patch a face's mesh may be (less 1) before it is meshed again with its thin triangles held to the angle; 0 never |
| `collapseNeedles` | true | collapse needles thinner than the refinement floor whose facet faces against all three corners' normals |
| `fanUnderTolerance` | true | fan a face smaller than the part's tolerance from its boundary's own samples, said in a warning; false meshes it as any face |
| `meshCurls` | true | mesh a face whose loop curls round inside itself (crossing itself in 3D past the tolerance) as its two loops, the curl covered twice, said in a warning; false fails it |
| `develop` | true | each face's first triangulation in its developed plane; false meshes in (u, v) |
| `projectMissingPcurves` | true | uses without p-curves projected from their edge's curve; false places each sample by inversion |
| `countInsertions` | false | count the mesher's insertions by what queued them, said in an info diagnostic (`INSERTED_HEAD`); the same mesh, up to 2 x the time |
| `countAngles` | false | count each face's triangles under `minAngle` in the metric, said in an info diagnostic; the same mesh |
| `countRounds` | false | say the part's split rounds (`ROUNDS_HEAD`); the same mesh |
| `listPoles` | false | list every face's poles (`POLES_HEAD`); the same mesh |
| `countExpected` | false | each meshed face's expected and meshed triangles (`EXPECTED_HEAD`); the same mesh |

`KEEP_FAILING` (from `./options`) is `{ failCapped: false, failTurnedOver: false, checkDeviation: false }`: init options that keep the faces tess-kerne would fail as meshed, for debugging (no fallback then meshes them). Meshes made so aren't to be cached beside normal ones: a cache keys on the request, not on init options.

`PartOptions` fields the TypeScript layer doesn't reach, at their defaults in the module: `maxSplitRounds` 48, `edgeAngle` (set from the request), `edgeSpacingScale` 1, `retryStretch` 16 and `retryRatio` 0.1, `retryNarrowSize` 2, `elementaryLensAngle` 0, `keepDeviation` 2, `keepTurned` 16, `keepTurnedShare` 0.01, `freezeCapped` true, `creases` true, `reuseVerdicts` true with `verdictBudget` 256 MiB, `keepSteiner` true, `flipTurned` true, `collapseTurned` true, `flipShapePasses` 8 and `flipShapeTail` 1e-3, `outputOrigin` (the request's origin), `expectedOnly` (`expectedCounts`), and the test switches (`turnFirstFanTriangleForTests`).

### The request

`tessellate` reads these of cad-scene's `TessellationRequest`: `format` (`'cad-brep'` only), `data` (the part's model), `linearDeflection` and `angularDeflection` (mm, radians), `edgeAngularDeflection` (the most an edge's tangent may turn across a chord; absent, half the faces' angle: cad-scene's `edgeAngle`), `origin` (default [0, 0, 0]), `edges` (return the edges' polylines), `measures` (add the area oracle's areas), `analysis` (the healed model's analysis buffer: healed p-curves, tolerances past repair; a cache keys on it since `readsAnalysis` is true), and `minAngle`, `maxEdge`, `elementaryStretchCap`, `flipShape` (a target's meshing limits; each overrides `init`'s). `records`, `recordExpected` and `target` are read by the layers around it (tess-workers, cad-scene), not by tess-kerne.

### The result

- **`positions`** (Float32, minus `origin`), **`normals`** (Float32, the surface's unit normals; at a pole its limit), **`indices`** (Uint32, three a triangle, counterclockwise about the face's normal), **`faces`** (`{ entityId, start, count }` per model face row, then the surface items' faces; a face that failed has `count` 0; `entityId` null where the source gave none). Each face has its own vertices (normals differ across edges); on a shared edge their positions are the same numbers.
- **`edges`** and **`edgePositions`** (with `edges`): a polyline per model edge, `{ entityId, start, count, kind, dihedral? }`, `kind` `'shared'`, `'seam'` or `'free'`, `dihedral` the angle between the faces' normals across it in radians where it has two faces. The edges are always meshed (the open-edges check needs them); `edges` only says whether they're returned.
- **`curves`** and **`curvePositions`**: the model's curve items and wire bodies' edges as polylines (`{ entityId, start, count }`), sampled within the deflections; a composite curve's segments each a polyline; unbounded curves left out, said in a warning. **`points`** and **`pointIds`**: the model's point items.
- **`defects`**: each face kept with a defect, `{ entityId, pastLimits, what }`, `what` in words (`"3 triangles turned, at its point cap"`, `"edge #2622 3.775 mm off its surface, past the limits"`).
- **`reported`**: each meshed face's own checks for its triage record, `{ entityId, deviationCheck, deviation, normalCheck, normalAngle, expected }` (cad-scene's `records.ts`: (c) and (d) passed, failed with a value, or failed unmeasured; `expected` the count its point cap meshed it to).
- **`oracle`** (with `measures`): the area oracle's area, perimeter and error per face, measured through the projections this mesh made of uses without p-curves (`tc_projections`), so the oracle needn't project them again.
- **`diagnostics`**, below.

### Diagnostics

Each `{ severity, message }`; none throws. In the order they're added:

| Severity | Message | When |
|---|---|---|
| error | `tess-kerne: <why>` | the call failed (`not a cad-brep model`); nothing else follows |
| error | `<n> faces failed to mesh: #id, ...` | faces left without triangles (the first 10 ids) |
| info | `faces failed to mesh, by cause: <status>: <cause> <n> (#id, ...); ...` (`CAUSES_HEAD`) | each failed face's status (`ok`, `unsupported`, `outOfDomain`, `singular`, `noConvergence`, `invalidModel`) and cause; `failedCauses` reads it back |
| warning | `<n> faces meshed with triangles their criteria still refuse: ...` | triangles left refused, by why (deviation in closed form, sampled, bounded or near a pole; a normal against the facet; normals apart), with those in a pole's fan |
| info | `points inserted, by what queued their triangle: ...` (`INSERTED_HEAD`, `INSERTED_KINDS`) | with `countInsertions` |
| info | `<n> faces with triangles under the minimum angle: ...` | with `countAngles` |
| warning | `<n> wireframe curves left out, ...` / `... sampled past the deflection ...` | loose curves unbounded, not made, or whose sampling ran out |
| warning | `<n> faces still wanting their edges split when the rounds ran out` | |
| info | `split rounds: <n>` (`ROUNDS_HEAD`) | with `countRounds` |
| info | `poles (face id, kind, x, y, z): [...]` (`POLES_HEAD`) | with `listPoles`: cad-geom's singularity kind, absolute coordinates |
| info | `expected triangles (face id, expected, meshed): [...]` (`EXPECTED_HEAD`) | with `countExpected` |
| warning | `<n> faces with refinement blocked by a fixed ring segment: ...` | a face asked a pole ring's segment split (rings never are) |
| warning | `<n> faces with split requests dropped ...` | a request no edge, crease or ring segment takes: a bug, said |
| warning | `faces kept with defects: <n> (#id (defects), ...)` (`KEPT_HEAD`) | `keepDefects`; `keptDefects` reads it back |
| info | `<n> faces meshed with their deviation from the surface sampled, not bounded ...` | faces whose surface's derivative bounds weren't used |
| warning | `<n> faces with a seam whose side in (u, v) their neighbours didn't settle` | |
| warning | `<n> faces smaller than the part's tolerance fanned ... (fanUnderTolerance): #id, ...` | |
| warning | `<n> faces overlapping themselves ... (meshCurls): #id, ...` | |
| warning | `<n> faces failed with refinement stopped at their point cap` | |
| info | `<n> uses without p-curves: ...` | where any use was projected at the edge's tolerance or inverted rather than projected within 0.05 x the deflection |
| info | `<n> samples of uses traced sample by sample fell back on the global search ...` | |
| info | `<n> boundary folds repaired in <m> faces ...` | a boundary point convex in (u, v) but turning the other way in 3D, moved onto its neighbours' chord within the tolerance |
| info | `<n> faces bounded by holes only, meshed as their surface's natural extent less them ...` | |
| warning | `<n> faces with a loop against the face's sense ...` | meshed as the face's sense has it |
| error | cad-scene's open-edges message | faces' meshes that don't meet along an edge they share |

### Other exports

- From `@ncotb/tess-kerne`: `VERSION` (`'0.4.1'`, the package's version); `progressReporter(onProgress, everyMs = 100, now?)`, which turns the module's progress (its phase: surfaces, edges, criteria, meshing, splitting, deviation; the face's id and row, the round, faces done of how many) into `TessellationProgress` messages at most every `everyMs`, so a timeout names the face it stopped in; the diagnostic heads `INSERTED_HEAD`, `INSERTED_KINDS`, `ROUNDS_HEAD`, `POLES_HEAD`, `EXPECTED_HEAD`; the types `KerneInitOptions` and `KerneFactory` (Emscripten's module factory).
- From `@ncotb/tess-kerne/options`: `DEFAULT_MIN_ANGLE_DEGREES` (10), `MAX_MIN_ANGLE_DEGREES` (30), `KEEP_FAILING`.
- From `@ncotb/tess-kerne/causes`: `CAUSES_HEAD` and `failedCauses(result)` (each failed face's id to its `"<status>: <cause>"`), `KEPT_HEAD` and `keptDefects(result)` (each kept face's id to its defects in words). Both read any object with `diagnostics`, so they work on cached results and other threads' results.

### The C API

The module (`native/src/tess_kerne_api.cpp`, its functions exported with a leading underscore) holds one result at a time, valid until the next `tc_tessellate` or `tc_free`; buffers are copied in (a model needs 8-byte alignment, so the module copies it again). Settings persist across calls until set again.

- **`int tc_api_version()`**: 23.
- **Settings for the next calls** (each maps to `PartOptions`): `tc_set_project(on)`, `tc_set_check_deviation(on)`, `tc_set_max_points(points)` (under 1: the cap below), `tc_set_cap(floor, multiple, ceiling)` (each not positive: its default), `tc_set_min_angle(radians)` (negative or not finite: the default), `tc_set_max_edge(fraction)` (of the part's size; 0, negative or not finite: none), `tc_set_elementary_stretch_cap(cap)` (under 1 or not finite: none), `tc_set_flip_shape(on)`, `tc_set_edge_angle(radians)` (0 none; negative or not finite: the faces' angle), `tc_set_count_insertions(on)`, `tc_set_count_angles(on)`, `tc_set_list_poles(on)`, `tc_set_give_projections(on)` (keep the projections made, for the oracle), `tc_set_count_expected(on)`, `tc_set_fail_capped(on)`, `tc_set_fail_turned_over(on)`, `tc_set_develop(on)`, `tc_set_area_balance(limit)` and `tc_set_thin_tilt_limit(limit)` (negative: the default), `tc_set_collapse_needles(on)`, `tc_set_fan_under_tolerance(on)`, `tc_set_mesh_curls(on)`, `tc_set_keep_defects(on)`, `tc_set_fail_folded_fans(on)`, `tc_set_fan_rules(consistent, corners)`, `tc_set_analysis(data, size)` (the analysis buffer, 8-byte aligned, held by the caller until set again; size 0 none).
- **`int tc_tessellate(data, size, linear, angular, ox, oy, oz, wantEdges)`**: meshes the part, positions minus (ox, oy, oz). 0, or -1 where the bytes aren't a model (`tc_diag` then `{"error": ...}`).
- **The result**: `tc_num_vertices`, `tc_positions` and `tc_normals` (float, 3 a vertex); `tc_num_indices`, `tc_indices`; `tc_num_faces`, `tc_faces` (3 uint32 a face row: id, first index, index count); `tc_num_edges`, `tc_edges` (4 a edge: id, first point, point count, kind 0 shared, 1 seam, 2 free), `tc_edge_angles` (a float an edge, -1 none), `tc_num_edge_points`, `tc_edge_positions`; `tc_num_curves`, `tc_curves` (3 a curve), `tc_num_curve_points`, `tc_curve_positions`; `tc_num_points`, `tc_points`, `tc_point_ids`; `tc_num_reported`, `tc_reported` (6 doubles a face, as `reported`); `tc_num_projections`, `tc_projections` (with `tc_set_give_projections`); `tc_diag()` (a JSON object: the failed faces, their statuses and causes, and every list the diagnostics above are made from; its keys are listed above the function); `tc_free()` drops the result.
- **`double tc_part_size(data, size)`**: `partSize`, -1 if not a model.
- **`int tc_expected_counts(data, size, linear, angular)`**: each face's expected count with the current settings, into `tc_expected_out()` (2 doubles a face: id, count; 0 none); the number of faces, or -1 if not a model. The last `tc_tessellate` result is kept.
- **Progress**: the module calls `Module.tcProgress(phase, id, row, round, done, total)` where the host has set it (in WebAssembly only).

## Judging meshes and the fallback (triage)

What follows is backend-neutral: cad-scene judges and chooses among meshes whoever made them, so it applies to kerne-smlib's and kerne-occt's results as much as to tess-kerne's. It lives in cad-scene (`targets.ts`, `records.ts`, `fallback.ts`, `tessellate.ts`), cad-oracle (`judge.ts`, the area oracle) and kerne-cli (`stepconv --target`); it's described here because tess-kerne is the default primary backend. What users see of it is its profile, the **target**: rendering, manufacturing or analysis (the viewer's B-Rep Meshing Target pulldown, `stepconv --target`).

### The rules

- **Triage only selects:** it picks among the meshes the backends deliver and never asks for another meshing; what a backend can do about its own failures (tess-kerne's retries, its point-cap freeze, its repairs of turned triangles) it does inside itself before it reports.
- **Backends are told the true limits:** the profile's deflections, and where a target sets them the smallest angle, the longest edge, elementary faces' stretch cap and shape flips, in each request; a backend that can't aim at a limit (OCCT and SMLib have no longest edge) is only judged by it.
- **A backend reports, it doesn't refuse:** tess-kerne delivers its best manifold mesh of every face it can mesh manifold, with its record; triage decides whether it's used. A face no backend meshes manifold is a hole.
- **A fallback mesh that meets every true limit is used.** The rest of the rules matter only where neither mesh does.

### The criteria

Each face's mesh is measured by these, in this order (the tie-break's order too). The true limit is what a mesh should meet; the target sets the multiple of it past which a mesh is warned of and the one past which it is an error.

| | Criterion | True limit | For OCCT and SMLib |
|---|---|---|---|
| k | Complete: the face has triangles (warned of where only the sliver fill meshed it, judged on the filled mesh) | | measured |
| a | Manifold: (a.1) within the face; (a.2) sewn into its shell after the exact join | | measured |
| j | Oriented: a closed shell's mesh faces out (turned over and warned of where it doesn't) | | measured |
| b | Area against the area oracle's, where it trusts one (its error within 1% of it, `JUDGE_RELATIVE`) | short by more than max(3% of A, d x P), over by more than max(10% of A, d x P); a face one shell uses, over by more than 10% but within d x P, over by more than 1.5 x its boundary chords' bulge where that can be measured (`MISSING_FRACTION`, `EXCESS_FRACTION`, `BULGE_FACTOR`) | measured |
| c | Distance from the surface | max(d, the face's tolerance) | unchecked by default |
| d | Angle between normals | the angular deflection | unchecked by default |
| e | Turned triangles: a facet against the mean of its corners' normals, as shipped | none | measured |
| m | Folds: two triangles sharing an edge, wound consistently, their facets more than 90 degrees apart; judged by the folded triangles' share of the face's mesh area | none | measured |
| f | Smallest triangle angle (in 3D) | the target's minAngle, 10 degrees | measured |
| g | Longest edge | none, or 5% of the part's size under analysis | measured |
| h | Triangles per face | min(ceiling, max(200,000, 64 x the face's expected count)); the ceiling 10M on desktops, 2M on phones and tablets (`H_FLOOR`, `H_MULTIPLE`) | where an expected count is known |
| l | Degenerate triangles (two corners at one position) | none | measured; dropped and counted |
| i | Geometric self-intersection | not checked | |

(c) and (d) of a backend other than tess-kerne are "unchecked", never "passed"; where the oracle trusts no area, (b) is "unverified", and "unmeasurable" (an error in every target) where besides the backend's own measure finds the face unsound (OCCT's `valid`). The expected count (h) is tess-kerne's size metric's (`expectedCounts`), computable for any backend's face; tess-kerne's own faces carry the count their cap meshed to, so they can't fail (h).

### The targets

| Criterion | Rendering | Manufacturing | Analysis |
|---|---|---|---|
| k, complete | error | error | error |
| a, manifold | warn | error | error |
| j, oriented | warn | warn | warn |
| b, area | warn past the true limit; error past 25% | warn; error past 15% | error past the true limit |
| c, distance | warn past 1 x; error past 10 x | warn past 1 x; error past 2 x | warn past 1 x; error past 2 x |
| d, angle | warn past 1 x | warn past 1 x; error past 2 x | warn past 1 x; error past 2 x |
| e, turned | warn | warn | warn |
| m, folds | warn past 0.1% of the area; error past 5% | warn; error past 1% | warn; error past 0.1% |
| f, smallest angle | not judged (10 degrees still asked of the backends) | warn | warn past 1 x; error past 1.5 x |
| g, longest edge | warn | warn | warn past 1 x; error past 1.5 x (true limit 5% of the part's size) |
| h, triangles | error past 1 x | error past 1 x | error past 1 x |
| l, degenerate | warn | warn | warn |
| i, self-intersection | not checked | not checked | not checked |
| meshing asked | minAngle 10 degrees | and elementary faces' stretch capped at 16 | and the longest edge 5%, shape flips |
| fallback asked | where a face is in error | where a face is in error | where a face misses any true limit |

Rendering is for interactive viewing (the viewer's default), collision meshes and offline rendering; manufacturing for slicers (3MF) and mesh booleans (such as Manifold); analysis for simulation (CFD, FEA), where the smallest angle and the longest edge matter. The targets are data, cad-scene's `TARGETS`; `stepconv --describe-target <name>` prints one's levels, each true limit's formula, its meshing limits and when it asks the fallback.

### Choosing a mesh

```mermaid
flowchart TD
  p["the primary's result (tess-kerne by default):<br/>joined, filled, oriented, its records classed under the target"] --> fail{"the part failed<br/>(an error, no triangles)?"}
  fail -->|"yes"| whole["the fallback's whole result,<br/>where it has triangles"]
  fail -->|"no"| want{"faces the trigger names?<br/>(in error; under analysis, missing any true limit)"}
  want -->|"none"| keep["the primary's mesh"]
  want -->|"some"| fbk["the fallback (SMLib by default) meshes the part"]
  fbk --> choose["per named face (chooseFace):<br/>1. a mesh meeting every true limit (the primary's first)<br/>2. else one with warnings, no errors<br/>3. else both warned: criterion by criterion, class then value<br/>4. else both in error: the primary's"]
  choose --> compose["the faces taken composed into the primary's:<br/>seam zip, exact join; a face in error once composed put back"]
  compose --> wh["tessellateScene: a face in error under the target withheld<br/>(no triangles), each bad face a diagnostic"]
  keep --> wh
  whole --> wh
```

Only the faces the trigger names choose between the two meshes; a face merely warned of under rendering or manufacturing keeps the primary's. The fallback's whole mesh is never taken where the primary has one. Without a target, `FallbackTessellator` uses the rules before targets (`judgeResult`, `compareVerdicts`: the kerne README's "Tessellation"), which the corpus checks still use.

### What users see

- **Diagnostics** (`tessellateScene`): each face in error an error, each face warned of a warning, its source the face and its message the criteria past their levels with their values and whose mesh it is (`"face #91425: its mesh can't be checked against its area (occt finds its geometry unsound) (occt's mesh; an error under the rendering target's limits, so withheld)"`; a face without triangles names who didn't mesh it); and a warning per part counting the faces withheld and warned of by criterion, (f) and (g) counted there alone unless the face is also warned of or in error for something else. A face the fallback mends has none; the fallback's own warning names the faces it took.
- **The viewer:** an error withholds the face's mesh and opens the problems dialog; a warning keeps the face, reachable later through the About box.
- **`stepconv`**: every mesh output has a target, by default manufacturing for 3MF, rendering for glTF and three.js, none for STEP (`--target` gives one, with `--step-meshes`). A part with a face withheld, or with no mesh, fails the target: the run exits 4 with nothing written, the summary naming the parts; `--exclude-failing` leaves those parts out and writes the rest (exit 0, or 3 with `--strict`), their errors still said. Under manufacturing and analysis a mesh that isn't a closed, oriented manifold fails the same way.
- **Levels and records:** a level records its target and its withheld faces (`Lod.target`, `Lod.withheld`) and answers only that target (`chooseLod`, `exportView`'s `target`). The per-face record behind the classes (`TessellationRequest.records`, `TessellationResult.records`, cad-scene's `records.ts`) is described in [`docs/dev-notes.md`](docs/dev-notes.md).

## Documentation

The [kerne README](https://github.com/ncotb/kerne#readme) documents the packages (its "Package APIs" section), the tools and the architecture. This package's design rules, with their alternatives, and the design of triage are in [`docs/dev-notes.md`](docs/dev-notes.md).

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/tess-kerne.
