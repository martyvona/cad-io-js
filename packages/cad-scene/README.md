# @ncotb/cad-scene

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

kerne's in-memory scene: a CAD model as a tree of components and placed parts, each part with its exact geometry (a B-rep model), its meshes, or both, and with names, materials, layers and per-instance overrides. Every kerne importer produces a scene, every exporter writes one, and the kernel backends work on its parts through one interface (today tessellation alone). This package holds the scene's types, the functions that build, walk and check it, the `Tessellator` interface and `tessellateScene`, which meshes a scene's B-rep parts, judges the meshes and repairs what it can.

## Install

```sh
npm install @ncotb/cad-scene
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Usage

The examples use `assembly.stp`, a STEP assembly; the numbers in their comments are from `as1-oc-214-mat.stp` (kerne's test corpus: [gkv311's OCCT dataset](https://github.com/gkv311/opencascade-dataset)).

```ts
import fs from 'node:fs';
import { importStep } from '@ncotb/step-import';
import { instances, partInstances, tessellateScene, validate } from '@ncotb/cad-scene';
import { OcctTessellator } from '@ncotb/kerne-occt';

const { scene } = await importStep(fs.readFileSync('assembly.stp'));
console.log(scene.components.length, scene.parts.length, scene.materials.length);   // 9 5 5
console.log(validate(scene));                                 // [] (indices in range, transforms finite, ...)

// Components are stored once and placed by occurrences; instances() expands the tree, with world transforms (mm).
for (const c of instances(scene)) console.log('  '.repeat(c.path.length) + scene.components[c.component]!.name);
//   as1
//     rod-assembly
//       nut ...

// Every placed part: its transform from its own coordinates to the scene's, its material and
// per-face materials as the styles resolve for that instance, and whether it's visible.
const placed = [...partInstances(scene)];
const first = placed[0]!;
const part = scene.parts[first.part]!;
console.log(placed.length, part.name, part.brep?.format, scene.materials[first.material!]);
// 18 nut step { color: [ 1, 0, 0 ], opacity: 1, sources: [] }

// Tessellation: one request per part with B-rep (its model), up to `concurrency` at once
// (set it to a worker pool's size), in file order, with `order: 'largest'` the largest model first, or with
// `order: 'cached'` the parts a caching tessellator `holds` first (the same meshes); here the backend runs on this
// thread. Each mesh becomes a level of its part.
const occt = new OcctTessellator();
await occt.init();
const { meshes, diagnostics } = await tessellateScene(scene, occt, {
  linearDeflection: 0.1,            // millimetres, as every model is
  angularDeflection: 0.5,           // radians
  edges: true,                      // B-rep edges as polylines too, with their kinds and dihedral angles
  onPart: (part, mesh, done, total) => {},   // progress
});
occt.dispose();
const mesh = part.lods[0]!.mesh;  // positions minus mesh.origin, in millimetres; faces by STEP face id
console.log(mesh.positions.length / 3, mesh.indices.length / 3, mesh.faces.length, mesh.faces[0]!.source,
  mesh.origin, diagnostics.length);  // 168 156 8 65 [ 5, 10, 1.5 ] 0
```

### The API

Each name below is exported by the package; the sections after say what each does.

- **The model's types:** `Scene`, `Component`, `Occurrence`, `PartRef`, `Product`, `ExternalReference`, `Part`, `Brep`, `BrepFormat`, `Measures`, `FaceMeasures`, `Lod`, `Mesh`, `EdgeKind`, `Material`, `Layer`, `InstanceOverride`, `SourceId`, `Diagnostic`, `Properties`, `Box`, `Sphere`, `SceneBounds`, `Mat4`, `Vec3` ([The scene model](#the-scene-model)).
- **Building and checking a scene:** `SceneBuilder`; `validate(scene)`; `isRigid(matrix)`, `assertRigid(scene)`, `TRANSFORM_TOLERANCE`.
- **Walking it:** `instances(scene)`, `partInstances(scene)`, `placedName(scene, ref)`; `addLod(part, lod)`, `chooseLod(part, wanted)`.
- **What importers run:** `leafParts(scene)` and `isLeaf(component)`; `rigidPlacements(scene)`, `rigidPart`, `stretchMesh`, `stretchWords`, `describeStretched(scene)`, `transformKinds`, `describeTransforms`; `dropEmptyAssemblies(scene)` and `dropEmptyComponents(scene)`; `dropSourceDegenerate(scene)`; `boundScene(scene)`, `boxMeshes`, `meshBox(mesh)`, `sceneBounds(scene)`, `boxesSphere`, `around`, `grow`; `scaleMesh`, `scalePart`; `sceneFromTree(tree)` with `TreeNode`, `TreeMesh`, `TreeMaterial`, `isOurTree`; `authorOf`, `AUTHOR_PLACEHOLDERS`, `propertiesFrom`.
- **The tessellator interface:** `Tessellator`, `TessellatorInfo`, `TessellationRequest`, `TessellationResult`, `TessellationProgress`, `PayloadFormat`, `FaceRecords`; `TessellationError`, `failedPart(result)` ([Backends](#backends-the-tessellator-interface)).
- **Tessellation and its options:** `tessellateScene(scene, tessellator, opts)`, `toMesh(result)`; `MESH_PROFILES`, `MESH_PROFILE_NAMES`, `DEFAULT_MESH_PROFILE`, `meshDeflections(opts)`, `meshProfileOf(deflections)`, `edgeAngle(d)`, `EDGE_ANGLE_RATIO`; `dispatchOrder`; the fallback `FallbackTessellator(primary, fallback, opts)`, `judgeResult`, `compareVerdicts`, `badFaces`, `pastLimits`, `composeResults(model, a, b, faces)`, `setDeviationJudge`; where results are tidied `tidyResult`, `tidyJob`, `poolTidier`; the targets `TARGETS`, `TARGET_NAMES`, `resolveTarget`, `describeTarget`, `classify`, `classifyAll`, `chooseFace`, `compareFaces`, `wantsFallback`, `CRITERIA`, `H_FLOOR`, `H_MULTIPLE`; the records `faceRecords`, `RECORDS_VERSION`, `DEFAULT_MIN_ANGLE`, `recordsJson`, `recordsFromJson`.
- **Mesh repairs and judging:** the exact join `joinEdges(model, result, deflection)`, `joinResult`, `JOIN_SNAP`, `JOIN_CORNER`; the seam zip `zipFaces`, `zipResult`, `ZIP_WIDTH`, `ZIP_SPLIT_CORNERS`; the sliver fill `fillFaces(model, result, deflection)`, `fillResult`, `FILL_WIDTH`, `faceTolerance`; orientation `wrongShells(model, result, deflection)`, `orientResult`, `turnedMessage`, `orientShells(mesh)`; `dropDegenerate(mesh)`, `weld(positions)`, `manifoldProblems(positions, triangles)`; open edges `openEdges(model, result)`, `openEdgesDiagnostic`, `openEdgesMessage`, `openEdgesCount`, `edgeUsers(model)`; closed shells `shellDefects(model, mesh)`, `shellsManifold`, `notManifoldDiagnostic`; faces against their areas `faceFailures(mesh, opts)`, `MISSING_FRACTION`, `EXCESS_FRACTION`, `BOUNDARY_SLACK`, `MAX_PLAUSIBLE_AREA`.
- **The area oracle:** `modelFaceArea(model, faceRow, opts)`, `trustedArea`, `oracleAreas(model)`, `oracleMeasures(model)`, `setAreaOracle`, `areaOracle`, `TS_AREA_ORACLE`, `ORACLE_RELATIVE`, `ORACLE_DENSITY`, `ORACLE_DISAGREE`, `ORACLE_REPLACE`, `OFF_SURFACE`.
- **Exporting:** `exportView(scene, opts)`, `pruneView(view)`; `viewDifferences(a, b, opts)`; our extras' JSON `sceneJson`, `partExtras`, `measuresJson` and `measuresFrom`, `levelJson` and `levelFrom`, `placementJson` and `placementFrom`, `boundsJson` and `boundsFrom`, `unitFrom`; `standardMetadata(properties)`; `drain` and `paced` (work in steps, for exporters that pause).
- **Matrices and units:** `identity()`, `multiply(a, b)`, `scaling(s)`, `closeTransforms(a, b)`; `Y_UP_METRES` (millimetres and Z up to metres and Y up, the glTF and three.js exporters' top nodes' turn), `yUpFrame(unit)`, `MM_Z_UP` (its inverse, what `sceneFromTree` reads by default); `LENGTH_UNITS` (`mm`, `cm`, `m`, `in`, `ft` in millimetres).
- **Hashing:** `sha256(bytes)` (Web Crypto's, or our own `sha256Js` where Web Crypto is missing, as in pages that aren't a secure context).

## The scene model

The types are in `src/scene.ts`. A scene is a tree of **components** (product and assembly definitions), each stored once and placed by any number of **occurrences**; the leaves are **part references**, each placing a **part**, which holds geometry. Materials, layers and overrides are tables the rest refer to by index.

<script type="text/x-mermaid">
flowchart TD
  scene["Scene (millimetres)"] --> roots["roots: Occurrence[]"]
  scene --> rootParts["rootParts: PartRef[]"]
  scene --> comps["components: Component[]"]
  scene --> parts["parts: Part[]"]
  scene --> tables["materials, layers, overrides"]
  scene --> meta["properties, diagnostics,<br/>bounds, sourceUnit, fileAxes"]
  roots -->|"component (index)"| comps
  comps -->|"children: Occurrence[]"| comps
  comps -->|"parts: PartRef[]"| refs["PartRef<br/>transform, material, visible, product"]
  rootParts --> refs
  refs -->|"part (index)"| parts
  parts --> brep["brep: Brep<br/>model (cad-brep), analysis"]
  parts --> lods["lods: Lod[]<br/>a Mesh each, finest first"]
  parts --> measures["measures: by face id"]
</script>

![The scene model](diagrams/the-scene-model.svg)

### Units and frames

- **Lengths are millimetres** everywhere: transforms' translations, parts' B-rep models and meshes, measures (mm^2 and mm), bounds. A part has no unit of its own: importers scale what they read in other units (`Scene.unit` is always `'millimetre'`). Angles are radians (deflections, dihedral angles, the B-rep model's parameters).
- **Matrices** (`Mat4`) are 4 x 4, column-major `Float64Array`s, as three.js and glTF hold them: element (row r, column c) is `m[c * 4 + r]`. An occurrence's transform takes its component's coordinates to its parent component's (or the scene's, for a root); a part reference's takes its part's coordinates to its component's (or the scene's, for a root part).
- **Mesh positions** are `Float32Array`s holding each point minus the mesh's `origin` (a `Vec3` in double precision, in the part's coordinates): a point is `origin + positions[i..i+2]`. A part's `origin` is a point near its geometry, which tessellators subtract in double precision before converting to `Float32`, so parts modelled far from their coordinates' origin keep their precision.
- **Z is up** in the scene, as in STEP and 3MF. glTF and three.js are metres and Y up: their importers turn and scale their top nodes into the scene's millimetres and Z up, and their exporters turn them back (`Y_UP_METRES`). `Scene.fileAxes` records the file's axes in the scene's where they differ, and `Scene.sourceUnit` the file's length unit.

### Ids: what ties meshes and styles to the B-rep

Every face, edge, curve and point of a part keeps an id from its source: for STEP, the instance number of its entity (`#65`, an `ADVANCED_FACE`), held in the B-rep model's rows (`id`) and carried by every result made from it. One face id names the same face everywhere:

| Where | Field |
|---|---|
| a mesh's triangles | `Mesh.faces[k].source` (a range of `indices`; a face may have several ranges, as when a backend splits it or several shells use it) |
| a mesh's edges, curves, points | `Mesh.edges[k].source` (an edge id), `Mesh.curves[k].source`, `Mesh.pointSources[k]` |
| faces that failed, defects | `Mesh.faceOutlines[k].source`, `Mesh.defectFaces`, `Lod.withheld` |
| materials of faces | `Part.faceMaterials[k].face`, `InstanceOverride.faceMaterials[k].face`, `PartInstance.faceMaterials` (keys) |
| measures | `Measures.faces` (keys) |
| layers | `Layer.faces[k].face` |
| a tessellator's result | `entityId` in `TessellationResult.faces`, `edges`, `measures`, `oracle`, `records` |

An id is `null` (or absent) where nothing in the source names the thing (a seam a backend made). Meshes read from files without our extras have no source ids: their importers number each mesh's faces from 0 (glTF's primitives, three.js's groups, 3MF's colours). Whole entities (components, occurrences, parts, materials, layers) carry their source ids as `sources: SourceId[]`, each `{ format, id }` (`format` `'step'` and the STEP instance number, say).

### What importers guarantee

Every importer leaves its scene in this form, and every consumer may count on it. A scene built by hand must keep the first rule; the rest it may break, at the cost of a scene the importers would never give.

- **Placements are rigid:** every occurrence's and part reference's transform is a rotation and a translation, to `TRANSFORM_TOLERANCE` (1e-5; `isRigid`). A source's mirror, scale or shear is baked into copies of what it places (`rigidPlacements`, below), and `validate` reports a placement that isn't rigid, every exporter throws on one (`assertRigid`).
- **Leaf products are placed parts:** a product whose only content is one shape (STEP: a product and its shape representation) is no component of its own; each placement of it is a part reference in its parent's component, or among the scene's root parts, carrying the placement's name and the product's (`product`). So a placed part is one node in a tree, as CAD systems and 3MF show it, not an assembly holding a part of the same name (`leafParts`).
- **No empty assemblies:** a component with nothing drawn beneath it (no part references, no external reference, every child such a component) is removed with its occurrences, the overrides' paths renumbered (`dropEmptyAssemblies`, with an info diagnostic saying how many).
- **No unit per part:** every mesh and model is in millimetres.
- **Bounds:** every mesh has its box and the scene its sphere, where it has anything to bound (`boundScene`).
- **No degenerate source triangles:** triangles with two corners at one position are dropped from the levels read from the file (`dropSourceDegenerate`; each importer's `dropDegenerate: false` keeps them). Slivers with three distinct corners stay.
- **Nothing refers to the source file:** a part's B-rep model is a buffer of its own, so the caller can drop the file and its parse.

### The types

#### `Scene`

| Field | Type | What |
|---|---|---|
| `unit` | `'millimetre'` | always |
| `components` | `Component[]` | the component definitions, referred to by index |
| `roots` | `Occurrence[]` | the top of the tree |
| `rootParts` | `PartRef[]`, optional | parts placed at the top, beside the roots (a file of one part), in the scene's coordinates; before the roots in every walk |
| `parts` | `Part[]` | the part definitions, referred to by index |
| `materials` | `Material[]` | referred to by index from components, part references, parts and overrides |
| `layers` | `Layer[]` | named groups of parts and faces |
| `overrides` | `InstanceOverride[]` | changes to single instances in the expanded tree |
| `bounds` | `SceneBounds`, optional | the whole model's bounding sphere ([Bounds](#bounds)) |
| `sourceUnit` | number, optional | the source file's length unit in millimetres (25.4 for inches, 1000 for glTF's metres); absent, millimetres. What the STEP and 3MF exporters write by default |
| `fileAxes` | `Mat4`, optional | the file's own axes in the scene's, a rotation alone, where they differ (glTF's and three.js's Y up); absent for STEP and 3MF. It's the file read, not the source it was exported from, so our extras don't carry it (unlike `sourceUnit`) |
| `properties` | `Properties` | the file's metadata ([File metadata](#file-metadata)) |
| `diagnostics` | `Diagnostic[]` | what the importer and the passes after it said |

#### `Component` and `Occurrence`

A **component** is one product or assembly definition, stored once and placed by any number of occurrences.

| `Component` field | What |
|---|---|
| `name`, `sources`, `properties` | its name, source ids (STEP: its product definition) and metadata (STEP: part number, life-cycle stage, ...) |
| `parts: PartRef[]` | the parts placed in it, in its coordinates |
| `children: Occurrence[]` | the components placed in it |
| `external?: ExternalReference` | its geometry is in another file: `uri`, as the source names it (often a bare file name, relative to the source), and optionally its `format` |
| `material?` | a material index: the whole subtree's colour ([Walking the tree](#walking-the-tree)) |

An **occurrence** is one placement of a component: `component` (its index), `transform` (component to parent, rigid), an optional `name` (STEP: its `NEXT_ASSEMBLY_USAGE_OCCURRENCE`'s), `sources` and `properties`.

#### `PartRef` and `Product`

A **part reference** places a part in a component (or at the top, in `rootParts`).

| Field | What |
|---|---|
| `part` | the part's index |
| `transform` | part to component (or to the scene, for a root part), rigid |
| `material?` | a material index for this placement |
| `visible?` | `false`: hidden (STEP: an invisible style) |
| `name?`, `sources?`, `properties?` | the placement's own, where it places a leaf product (STEP: its occurrence's) |
| `product?: Product` | the leaf product it places, where the source has one: `name`, `sources`, `properties`, what its component would have held |

A placed part's name (`placedName`) is its own name, else its product's, else its part's.

#### `Part`

A **part** is one shape representation with geometry: the unit of tessellation and caching. A product spanning several representations has several part references. A part holds exact geometry (`brep`), meshes (`lods`), or both; curves and points alone are a level whose mesh has no triangles; a part with neither is empty. A part with a B-rep is tessellated whatever source levels it has.

| Field | What |
|---|---|
| `name`, `sources`, `properties` | its name, source ids (STEP: its shape representation) and metadata |
| `origin: Vec3` | a point near its geometry, in its coordinates, subtracted from its meshes' positions |
| `material?` | its material index |
| `faceMaterials?` | `{ face, material }[]`: materials of single faces, by face id, over `material` |
| `closed?` | whether its faces bound solids as the source states it (STEP: every face in a closed shell; false if any is in an open shell); absent where the source doesn't say (faces in no shell, tessellated faces, meshes). What a section can be capped on |
| `brep?: Brep` | its exact geometry |
| `lods: Lod[]` | its meshes, finest first |
| `measures?: Measures` | its faces' areas and perimeters on the exact geometry, which its meshes are judged by; kept when the B-rep isn't (read back from our extras) |
| `stretched?` | `{ stretch, of? }`: a placement's mirror, scale or shear baked into it (`stretch`, column-major, about the part's coordinates' origin), and `of`, the part it's a copy of where that one is placed too; absent where the part was only scaled evenly (a conversion, such as a file's unit). `stretchWords` names it (mirrored, scaled, scaled unevenly, sheared); `describeStretched(scene)` counts a scene's (`1 mirrored, 1 sheared`) |

#### `Brep`

A part's exact geometry: its B-rep model, parsed at import into one buffer, which backends mesh and exporters write. What the model holds (geometry, topology, ids, tolerances) is documented with [`@ncotb/cad-brep`](https://github.com/ncotb/kerne/blob/main/packages/cad-brep/README.md).

| Field | What |
|---|---|
| `model: BrepData` | the model (cad-brep): Part 42's parameterizations, millimetres, radians, no transforms |
| `analysis?: BrepAnalysis` | the model's analysis (cad-brep's analysis buffer: what was measured of it and where each value came from), where healing (cad-heal's `healScene`) made one of the healed model. Tied to `model` by its hash: whatever replaces `model` must replace or drop it (a rigid copy drops it) |
| `healMs?` | how long healing the part took, in milliseconds of wall time, where it was healed; not part of the model (it changes with the host's load) |
| `format: BrepFormat` | the format it came from: `'step' \| 'iges' \| 'brep'`, a closed union so the compiler shows what a new format must handle |
| `vertexBox?: Box` | the box of its vertices (STEP: its `VERTEX_POINT`s), in its coordinates: no bound (curved faces bulge past their vertices), an estimate of where the part is before it's meshed |
| `outline?` | a function giving the outlines of its faces from the source (its edges along their curves) at given deflections, for faces that fail to mesh: every face's id, and the outlines of the faces asked for (all if none named), minus the part's origin. A function, since it's work only needed on demand |

#### `Measures` and `FaceMeasures`

`Part.measures` is `{ by, faces }`: `by`, who measured (a backend's name and version, with `the area oracle's for N faces` where the oracle replaced some, or `source` for a file that stated them), and `faces`, a `Map` from face id to `FaceMeasures`:

| Field | What |
|---|---|
| `area` | its surface area, mm^2, summed over the pieces a backend's healing split it into |
| `perimeter` | its boundary's length, mm (every edge of every loop, a seam twice) |
| `valid` | whether the measuring backend found its geometry sound (OCCT: `BRepCheck_Analyzer`); false, not to be trusted |
| `uses?` | how many times it's meshed, where more than once: a face several shells use (AP209's solids sharing faces) is meshed once in each under its one id, so its triangles are judged against `area` times this |
| `oracle?` | `{ area, error }`: the area oracle's area and its error estimate, where it trusts the face: what a user is shown beside `area` ([The area oracle](#the-area-oracle)) |

#### `Lod`

One level of detail: a mesh, where it came from and how fine it is.

| Field | What |
|---|---|
| `mesh: Mesh` | the mesh |
| `from` | `'source'` (the file's) or `'tessellated'` (made from the B-rep) |
| `linearDeflection?` | maximum distance from the surface, mm: as tessellated, or as the source states it |
| `angularDeflection?` | maximum angle between adjacent normals, radians: likewise |
| `edgeAngularDeflection?` | maximum turn of an edge's tangent across a chord, radians: as tessellated (sources state none) |
| `minAngle?` | the smallest triangle angle asked, radians, where one was given |
| `backend?` | the tessellator that made it: its name and version |
| `records?` | its faces' triage records, where `tessellateScene` was asked for them ([Targets](#targets-judging-meshes-and-the-fallback-triage)) |
| `target?` | the target it was made for, by name: its meshing limits asked and its faces in error withheld |
| `withheld?` | the faces withheld from `mesh` as errors under `target`, by id |

`addLod(part, lod)` adds a level finest first: before the first level whose linear deflection is coarser or unstated, a level without one after all those with one. A tessellated level replaces one from the same backend at the same deflections, smallest angle and target (equal to 1e-9 relative). `chooseLod(part, wanted)` picks the level to use: one tessellated at the wanted deflections, smallest angle and target (the last added, of several backends); else, of the levels with a linear deflection, the coarsest not coarser than wanted, or if all are coarser the finest of them; else the first. The viewer and the exporters use one level at a time.

#### `Mesh` and `EdgeKind`

A triangle mesh, with any wireframe edges, curves and points, in the part's coordinates minus `origin`. Ranges (`start`, `count`) count indices into `indices` for faces, and points into their position array for the rest.

| Field | What |
|---|---|
| `origin: Vec3` | subtracted from every position |
| `box?: Box` | the box of everything it draws, in its own coordinates (the positions' frame); none if it draws nothing |
| `positions`, `normals?` | `Float32Array`s, 3 per vertex; normals per vertex |
| `indices: Uint32Array` | 3 per triangle |
| `faces` | `{ source, start, count }[]`: index ranges per face, partitioning `indices`; a face may repeat, `source` null where unknown |
| `edgePositions?`, `edges?` | the B-rep's edges as polylines, all concatenated: each `{ source, start, count, kind, dihedral? }`, `kind` an `EdgeKind` (`'shared'`, `'seam'`, `'free'` or `'degenerate'`), `dihedral` for shared edges the largest angle between the two faces' normals along it (radians) |
| `curvePositions?`, `curves?` | wireframe curves (not faces' edges: STEP's geometric sets' and wireframe models' curves) as polylines, all concatenated, each `{ source, start, count }` |
| `points?`, `pointSources?` | isolated points, and each one's source id or null |
| `faceOutlinePositions?`, `faceOutlines?` | outlines of faces that failed to mesh, from the backend (a failed piece's edges) or else the source (`Brep.outline`): polylines, one or more a face, each `{ source, start, count }` |
| `defectFaces?` | the faces at a defect that keeps the mesh from being a closed, oriented manifold over its model's closed shells (those the shell check names, then those along the open edges it counts), for consumers that mark them; none if it is one, or wasn't checked |
| `defectEdgePositions?` | those defects' mesh edges (used once, twice the same way, or more than twice) as segments, 6 numbers each |

#### `Material`, `Layer` and `InstanceOverride`

- **`Material`:** `color` (RGB in [0, 1], sRGB: STEP's colours are, and glTF's linear factors are converted on reading), `opacity` (1 opaque, 0 invisible), an optional `name`, and `sources`.
- **`Layer`:** `name`, optional `description`, `visible`, and its members: `parts` (part indices) and `faces` (`{ part, face }`, a face by id), with `sources`. STEP's presentation layers are read into them.
- **`InstanceOverride`:** a change to one instance in the expanded tree. `path` names it by indices from the root: into `Scene.roots`, then into each component's `children` (empty, with `ref`, for a root part: `ref` then indexes `Scene.rootParts`). With `ref`, only that part reference of the component at `path` changes (so what a format says per placed part round-trips exactly); without, everything beneath. It sets `material`, `visible` and per-face materials (`faceMaterials`: `{ part, face, material }`, STEP's context-dependent overriding styles on faces), with `sources`.

#### `SourceId`, `Diagnostic` and `Properties`

- **`SourceId`:** `{ format, id }`, where something came from (`'step'` and a STEP instance number).
- **`Diagnostic`:** `{ severity: 'error' | 'warning' | 'info', message, source? }`. Problems in input are diagnostics, never throws: importers and `tessellateScene` return them (and importers put theirs in `Scene.diagnostics`); a throw is a caller's bug.
- **`Properties`:** free-form metadata as JSON values (`string`, `number`, `boolean`, `null`, arrays and objects of them), filled in by each importer and carried through to exporters.

#### `Box`, `Sphere` and `SceneBounds`

`Box` is `{ min, max }` (`Vec3`s); `Sphere` is `{ center, radius }`; `SceneBounds` is a sphere with `from`: `'source'` (the file's, our extras'), `'estimated'` (some parts by their B-rep's vertices) or `'meshes'` (every placed part's mesh box).

### Bounds

Every mesh gets its box when it's made (`meshBox`, `Mesh.box`: the importers through `boundScene`, `tessellateScene` for its own), never read from a file (every importer holds the whole mesh, and a file's box can disagree with it: codecs' quantization, writers' errors); exporters write it where the format has a slot (glTF's accessors' `min` and `max`) and else in our extras (`box` on three.js and 3MF part nodes). The scene's sphere (`Scene.bounds`, `sceneBounds`) is our extras' where the file has them (glTF's scene's extras, three.js's `Scene`'s `userData`, 3MF's `kerne:tree`), else estimated by the importer from each placed part (hidden ones too): its mesh box, or for a B-rep part without a mesh the box of its vertices (`Brep.vertexBox`, no bound), each box's 8 corners placed in the world, the centre the middle of their box and the radius the farthest corner (`boxesSphere`). `tessellateScene` makes it again from the meshes alone when it's done, which can shrink an estimate; a sphere from the file is kept. It's for fitting a view; approximate.

### File metadata

`Scene.properties` holds each importer's `format` and what the file says of itself: STEP's header (`name`, `timeStamp`, `authors` and `organizations` as written, `originatingSystem`, `preprocessorVersion`, `authorization`, `description`, `implementationLevel`, `schemas`), glTF's `asset`, three.js's `metadata`, 3MF's metadata by name (`unit`, `uuid`); and `author`, the author it names where the format has one (STEP's `FILE_NAME` authors, 3MF's `Designer`), leaving out names writers put where there's none (blank, `Author`, `none`, `User`, `Konstrukteur`, converters' `---` stamps: `AUTHOR_PLACEHOLDERS`, `authorOf`). Our files with extras give back the source's, with the file's own as `container`. Exporters write the fields each format has a place for, with or without extras (`standardMetadata`: 3MF's `Designer`, `CreationDate` from STEP's time stamp, a 3MF source's `Title`, `Description`, `Copyright`, `LicenseTerms` and `Rating`; glTF's `asset.copyright`), and with extras all of it.

### Walking the tree

- **`instances(scene)`** yields every component instance depth first, in order: `{ path, component, transform }`, `path` the indices from the root (into `roots`, then each component's `children`), `transform` from the component's coordinates to the scene's. A component that (through a cycle) contains itself isn't expanded again inside itself.
- **`partInstances(scene)`** yields every placed part: the root parts first (with an empty path), then each component instance's part references before its children's. Each is `{ path, part, ref, transform, material?, faceMaterials, visible }`: `transform` from the part's coordinates to the scene's, `faceMaterials` a `Map` from face id to material. Materials resolve top down, as the CAx-IF styling practice has it (an assembly's style applies to everything in it, whatever the parts' own styles):
  1. an instance override with a material, the deepest on the path first, recolours the whole part instance;
  2. otherwise the topmost component on the path with a material does;
  3. otherwise the part reference's material, else the part's, with the part's per-face materials on top.

  Overrides' per-face materials apply last. A part instance is hidden where an override on its path, or its part reference, says so. `material` undefined means the consumer's default.
- **`validate(scene)`** lists structural problems as strings: indices out of range (components, parts, materials), transforms that aren't 16 finite numbers or aren't rigid, overrides whose path leads nowhere or whose part reference is out of range, components that contain themselves. An empty list: none.

### Building a scene

The scene is plain objects, which importers build directly and anyone may change. `SceneBuilder` is a checked way to build one a row at a time, as cad-brep's `BrepBuilder` builds a model:

```ts
import { SceneBuilder, identity } from '@ncotb/cad-scene';

const b = new SceneBuilder({ properties: { format: 'mine' }, sourceUnit: 25.4 });
const red = b.addMaterial({ color: [1, 0, 0], opacity: 1, sources: [] });
const bolt = b.addPart({ name: 'bolt', sources: [], properties: {}, origin: [0, 0, 0], material: red, lods: [] });
const asm = b.addComponent({ name: 'assembly', sources: [], properties: {} });
b.addPartRef(asm, { part: bolt, transform: identity() });
b.addOccurrence('root', { component: asm, transform: identity(), sources: [], properties: {} });
const scene = b.finish();
```

`addPart`, `addComponent` (its parts and children added after it), `addPartRef(into, ref)` and `addOccurrence(into, occ)` (`into` a component's index or `'root'`), `addMaterial`, `addLayer`, `addOverride` and `addDiagnostic` return the new row's index where it has one; each throws (a `RangeError`) on a placement that isn't rigid or a reference to a part, component or material not added yet. `finish()` gives the scene, its lists copied (parts and materials shared), so the builder can go on.

## Files: importing and exporting

Each format has a package that reads it into a scene and one that writes scenes to it:

| Format | Read by | Written by |
|---|---|---|
| STEP (AP203, AP214, AP242; Part 21) | [`@ncotb/step-import`](https://github.com/ncotb/kerne/tree/main/packages/step-import): `importStep` | [`@ncotb/step-export`](https://github.com/ncotb/kerne/tree/main/packages/step-export): `exportStep` |
| glTF 2.0 (GLB, `.gltf`; Draco, meshopt) | [`@ncotb/gltf-import`](https://github.com/ncotb/kerne/tree/main/packages/gltf-import): `importGltf` | [`@ncotb/gltf-export`](https://github.com/ncotb/kerne/tree/main/packages/gltf-export): `glb`, `gltfJson`, `gltfDocument` |
| three.js JSON (Object Scene format 4) | [`@ncotb/threejs-import`](https://github.com/ncotb/kerne/tree/main/packages/threejs-import): `importThreejs` | [`@ncotb/threejs-export`](https://github.com/ncotb/kerne/tree/main/packages/threejs-export): `threejsJson`, `threejsChunks` |
| 3MF (core, Materials, Production) | [`@ncotb/3mf-import`](https://github.com/ncotb/kerne/tree/main/packages/3mf-import): `import3mf` | [`@ncotb/3mf-export`](https://github.com/ncotb/kerne/tree/main/packages/3mf-export): `threemf`, `threemfAsync` |

STEP's parts get their B-rep models (and source levels where the file has AP242 tessellated geometry); the mesh formats' parts have source levels alone. What each package reads and writes in detail is in its README.

### Reading

<script type="text/x-mermaid">
flowchart TD
  step["file.stp or .stpZ"] --> si["step-import, through step-parser:<br/>scanned, bound to its schema,<br/>products and placements read"]
  si --> heal["healed (cad-heal)"]
  heal --> scene
  gltf["file.glb, .gltf and .bin"] --> gi["gltf-import: glTF-Transform,<br/>Draco, meshopt decoded"]
  json["file.json (three.js)"] --> ti["threejs-import"]
  gi & ti --> tree["a neutral tree:<br/>TreeNode, TreeMesh"]
  tmf["file.3mf"] --> mi["3mf-import: zip and XML<br/>read in pieces"]
  mi -- "our extras" --> tree
  mi -- "other files" --> scene
  tree --> sft["sceneFromTree"]
  sft --> scene["the scene"]
</script>

![Reading](diagrams/reading.svg)

- **STEP** (`step-import`, through `step-parser`'s layers: the bytes scanned once into an index, bound to the `FILE_SCHEMA`'s dictionary, then products, occurrences and placements, units, styles, layers and properties read) builds the scene directly: components placed by occurrences, parts (one per shape representation, each with its B-rep model, the geometry and topology parsed into one buffer, and an origin), materials resolved from styles, layers, overrides, names and properties; then it heals the parts' models (cad-heal, on by default). Its parts have no meshes until they're tessellated, but where the file has AP242 tessellated geometry, a level from it.
- **glTF and three.js JSON** are read into a neutral tree of nodes, meshes and materials, which `sceneFromTree` makes the scene from (below). **3MF** already separates definitions (mesh and components objects) from uses (components and build items), so `3mf-import` builds the scene from them directly, a mesh object a part and a components object a component; only our own files with extras go through `sceneFromTree`, which rebuilds the tree they were written from.
- **The mesh formats' parts** get their meshes as a level from the file (`from: 'source'`, with the deflections it was made at where our extras say) and no B-rep, so there is nothing to tessellate; our extras also bring back each part's unit, its faces' measures (so its faces are judged as they were) and the model's bounding sphere. Consumers treat them as they treat a STEP part once it's meshed. A file read, written and read again keeps its tree, and its top nodes their frames, however many times it goes round ([Placements and transforms](#placements-and-transforms)); `corpus_checks/roundtrip_corpus.ts` takes every corpus file from STEP through each exported form and back, and finds every one drawn the same.

Every importer builds its scene, then runs the same passes in this order, so every file reads alike: `leafParts` (leaf products as placed parts, also in our files written before them), `rigidPlacements` (with `keepMeasures` for the mesh formats: our extras' measures are of the parts as placed already), `dropEmptyAssemblies`, `dropSourceDegenerate` (unless `dropDegenerate: false`) and `boundScene`. Textures aren't supported: warned of and ignored. Fixes for imperfect input are made here and in `tessellateScene`, each with a diagnostic and an opt-out, never in an exporter, so every consumer of the scene gets them.

**Importing a tree (`sceneFromTree`).** glTF and three.js JSON (and our 3MF files with extras, through their `kerne:tree`) are read into a neutral tree (`TreeNode`, `TreeMesh`, `TreeMaterial`), and `sceneFromTree(tree, { frame })` makes the scene from it, `frame` taking the root's frame to millimetres and Z up (default `MM_Z_UP`: metres and Y up).

- **With our extras** the tree comes back as written: components by our index, sharing, placements an exporter left out (hidden where another instance has them), per-placement colours, GPU instances put back by their extras' `path` and `names`, empty pruned nodes made again (a node under a component placed twice is the component of its slot, `parent/k`, shared by every instance). Transforms are matched to 1e-5 relative to the matrix's largest entry (float32 TRS; models in feet), each instance's references and children matched once each. Our files of earlier versions that carry a part's `unit` are read with that part scaled to millimetres (`scalePart`, its placements scaled back to match).
- **Without extras** (anyone's files): a node holding meshes and nothing else but its own `edges`, `curves`, `points` children is a placed part (its meshes merged into one part, each mesh's groups or triangle primitives its faces, numbered on, `faceMaterials` per face; an `edges` child of lines is that mesh's B-rep edges); other nodes are components; GPU instances (`EXT_mesh_gpu_instancing`, `InstancedMesh`) a placement each; glTF's scene nodes are the roots, three.js's root `Scene` object a container.

### Placements and transforms

- **Rigid placements** (`rigidPlacements(scene)`): each occurrence's and part reference's transform is split into its rotation and its stretch (`rigidPart`: the polar decomposition, a mirror put in the stretch); the rotation is kept and the stretch baked into copies of what it places: a component per distinct stretch reaching it (its own placements then take the stretch in turn), a part per distinct stretch at its references, added after the others. A part's copy is stretched exactly (`stretchMesh`): positions mapped, normals by the inverse transpose, triangles turned over under a mirror so they face out; its B-rep by cad-brep's `transformBrep` where the stretch is a similarity (a mirror, an even scale; its analysis dropped), else left out with an error. A part placed at one stretch only is stretched in place. Placements within `TRANSFORM_TOLERANCE` of a rotation are left as they are. An even scale alone (a file's unit) isn't kept in `Part.stretched`: it's a conversion, so glTF's and three.js's metres end up in the meshes, which are millimetres like every other.
- **A scene built by hand** must hold rigid placements too: `validate` reports one that isn't, and every exporter throws on it (`exportView`, so the glTF, three.js and 3MF writers, and `exportStep`; `assertRigid` is their check). Run `rigidPlacements` first, or build the scene with `SceneBuilder`.
- **Transforms in files** (`transforms.ts`): every format we read and the scene are right-handed. STEP's placements are rigid, but a mapped item's `CARTESIAN_TRANSFORMATION_OPERATOR_3D` can mirror (`base_axis` keeps `axis2`'s direction) with an even scale; glTF's nodes are TRS, uneven and negative scales allowed, no shear (a `matrix` must decompose: glTF-Transform decomposes it on reading and on `setMatrix`, so a shear is lost, said both ways); three.js stores raw matrices, but its `ObjectLoader` decomposes them unless `matrixAutoUpdate` is false (our importer reads as written, saying when three.js wouldn't); 3MF's are affine matrices of any kind but singular, mirrors included (a consumer keeps a mirrored shape's volume positive, its triangles' winding read turned over, as three.js draws it). Read, they're made rigid, so a scene never holds them.
- **Frames:** each format keeps its convention. glTF and three.js are metres, Y up, with no root node of ours: each top node's matrix holds the turn (`yUpFrame(unit)`), so a file read and written again keeps its top matrices; with extras the scene-level data is on the glTF scene's `extras` or the three.js `Scene` object's `userData`. Older files with a root node of ours still read. 3MF and STEP are Z up, 3MF's vertices in the model's unit, its transforms' translations in it and their linear parts as they are.

### Writing (`exportView`)

`exportView` computes once what every format needs, and each exporter then only writes its format, in chunks, so a model's output never has to fit in one string.

- **The export view:** `exportView(scene, opts)` is what the glTF, three.js and 3MF writers take beside the scene (`exportStep` takes the scene alone). It chooses each part's level with `chooseLod` at `opts`' deflections (and `target`), resolves each placed part's materials into looks (instances whose resolved materials are equal share one, their triangles grouped by material), and keeps the tree with local transforms; `edges` and `curves` keep B-rep edges, curves and points (default false). `pruneView` (called by each exporter) leaves out nodes with nothing to draw (hidden parts left out count as nothing); the writers' `keepEmpty` keeps them (refused for 3MF).
- **A placed part's transform** as exporters write it (the mesh's node or item transform): the part reference's transform (from the part's coordinates to its component's, both millimetres) times a translation by the mesh's origin. A mesh's positions are stored minus a point near the part (`Mesh.origin`), so that `Float32` keeps its precision for parts modelled far from their coordinate system's origin; adding the origin back in the transform, in double precision, puts the vertices where the part's coordinates have them.
- **The unit written** (`unit` in every exporter's options, millimetres per unit; `LENGTH_UNITS`): STEP and 3MF default to `Scene.sourceUnit`, else millimetres (STEP snaps one within 1e-9 of a unit it names, so a file's 25.400000000000002 is written as INCH; 3MF takes only its six units: micron, millimetre, centimetre, inch, foot, metre); glTF and three.js to metres, their convention, any other written by scaling the top nodes' turn, which other readers take for metres all the same (our extras say it as `fileUnit`, so ours read it back as written).
- **File metadata:** `sceneJson` never writes the file's own as `container`, so a chain of conversions keeps the original. Exporters write the standard fields (`standardMetadata`) with or without extras, the rest only with them. Our own `kerne:` metadata isn't kept as the file's.
- **Extras** are off by default in every exporter (`extras`): glTF `extras`, three.js `userData`, 3MF `kerne:` metadata. They carry source ids, properties, component indices, `closed`, measures, the level's settings, placements, bounds, the source's unit, and the unit written where it isn't the format's (`fileUnit`); `measures.ts` writes and reads the parts' (`partExtras`, `measuresJson`, `levelJson`, `placementJson`, `boundsJson`, `sceneJson`).

### Round trips

| Written as | What comes back |
|---|---|
| STEP (`exportStep`) | the tree, names, placements, colours (parts', faces', per placement), hidden placements, layers, external references, the header, each part's B-rep model with its source ids; parts without a B-rep as AP242 tessellated geometry, and B-rep parts' meshes only with `meshes: true` |
| glTF, three.js JSON or 3MF with extras | the tree with its sharing, names, sources and properties, per-placement colours, hidden placements (glTF with `hidden: 'extension'`, 3MF with `hidden: 'keep'`; else back as hidden where another instance of their component has them), faces by id, B-rep edges, curves and points (not 3MF, which has no lines), `closed`, measures (area, perimeter, soundness and uses; not the oracle's area), the level's settings, the scene's sphere and source unit, the file metadata; 3MF's assembly form carries no measures or sphere |
| the same without extras | the tree, names, transforms, meshes and colours as the format holds them; faces numbered from 0 |

Lost in every mesh format: the B-rep model (the chosen level's mesh is written, not the exact geometry), the other levels, layers, records, targets and withheld faces, and nodes with nothing to draw (unless `keepEmpty`). Draco and meshopt quantize positions.

**Comparing:** `viewDifferences(a, b, opts)` compares two export views placement by placement: names along the path, visibility, triangles (world corners, face id, colour), edges, curves, points. Placements are paired by the world centroid of what they draw, nearest first; triangles and lines matched one to one within the tolerance (default 1e-4 mm) through a spatial hash, every candidate pair nearest first; `skipHidden`, `faceIds: false`, `lines: false`; an unmatched triangle with two corners within tolerance is ignored.

## Backends: the Tessellator interface

A kernel backend works on one part at a time: the interface is per part, the part's B-rep model its payload. Tessellation is the only kernel operation today (`src/tessellator.ts`); the interface is to grow with the others (healing runs through cad-heal's own jobs for now). tess-kerne (`@ncotb/tess-kerne`), kerne-smlib and kerne-occt implement it; tess-workers runs any of them in a pool of workers with a timeout, tess-cache in front of one keeps its results, and `FallbackTessellator` combines two.

### The stack: fallback, cache, pool and backend

<script type="text/x-mermaid">
flowchart TD
  ts["tessellateScene"] -->|"a request per brep part"| fb["FallbackTessellator<br/>(optional)"]
  fb -->|"the primary, then the fallback<br/>if the primary's result fails"| cache["CachedTessellator<br/>(tess-cache), one per backend"]
  cache -->|miss| pool["WorkerTessellator<br/>(tess-workers)"]
  pool --> backend["KerneTessellator, SmlibTessellator<br/>or OcctTessellator, in each worker"]
  backend --> result["TessellationResult"]
</script>

![The stack: fallback, cache, pool and backend](diagrams/the-stack-fallback-cache-pool-and-backend.svg)

Each layer is itself a `Tessellator`, so they compose, and each can be used alone (a backend on the main thread, a pool without a cache). A backend that reads STEP (OCCT's STEP route) goes behind step-export's `StepTessellator`, between the cache and the pool, which writes the model as STEP.

- **The cache** (tess-cache's `CachedTessellator`) keys each result by a SHA-256 of the backend's name and version (with its module's hash and the STEP writer's version), the request and the payload (the model); its stores are memory, a directory (Node) or IndexedDB (browsers), within a maximum size by GreedyDual-Size-Frequency (0 turns it off), compressed; failures are cached, timeouts not.
- **The worker pool** (tess-workers' `WorkerTessellator`) runs one request per worker (`worker_threads` or Web Workers), terminates a worker whose request runs over the time limit, and replaces a worker after a trap or above 256 MiB; results' buffers are transferred, not copied.
- **The fallback** ([below](#the-fallback-fallbacktessellator)) judges the primary's result, joined, and asks the fallback for the part, or for its faces the primary meshes wrongly, where it fails.

How each backend works: [tess-kerne](https://github.com/ncotb/kerne/blob/main/packages/tess-kerne/README.md), [kerne-occt](https://github.com/ncotb/kerne/blob/main/packages/kerne-occt/README.md#how-it-works), [kerne-smlib](https://github.com/ncotb/kerne/blob/main/packages/kerne-smlib/README.md#how-it-works).

### `Tessellator` and `TessellatorInfo`

| Member | What |
|---|---|
| `info` | `TessellatorInfo`: `name`, `version` (must change whenever output could: caches key on it), `license`, `formats` (the payloads it takes, `PayloadFormat`: `'cad-brep'`, `'step'`, `'iges'`, `'brep'`), `supportsFaceIds`, `supportsEdges`, `supportsCurves` (wireframe curves and points), and `readsAnalysis` (whether its meshes depend on a request's `analysis`, so a cache keys on it) |
| `init(opts?)` | loads and compiles the backend (WebAssembly) |
| `tessellate(req, onProgress?)` | one part's request to its result; `onProgress` is told where the backend is (`TessellationProgress`: a phrase, and where it can say them the face, the round and how many faces it has done), so a host that stops a request can say how far it got; backends may ignore it |
| `memoryBytes?()` | the backend's memory (WebAssembly's linear memory, which never shrinks), so a host can recycle an instance grown too large |
| `holds?(req)` | whether it would answer `req` without meshing it (a cache holding it), for `tessellateScene`'s `order: 'cached'`; absent, never |
| `timeoutMs?` | the time limit per request it enforces (0: none) |
| `dispose()` | frees it |

### The request (`TessellationRequest`)

- **The payload:** `format` (`'cad-brep'`: the model's bytes, `BrepData.buffer`, which cad-brep's `openBrep(data)` reads; copy them to keep them), `data`, `rootId` (the root entity, for a STEP payload), `origin` (subtracted from every position in double precision before the conversion to `Float32`; default 0, 0, 0), and `analysis` (the part's analysis buffer, of `data`'s model, present only for a healed part and possibly absent even then: a backend that reads it takes what it says of the model, healed p-curves' provenance and tolerances, and must mesh the model as given without it).
- **The deflections**, in the payload's units (millimetres for a model) and radians: `linearDeflection` (the maximum distance between mesh and surface), `angularDeflection` (between adjacent normals), `edgeAngularDeflection` (the turn of an edge's tangent across a chord; absent, half `angularDeflection`, `edgeAngle`). A backend with one angle takes the one its wrapper says.
- **Shape limits**, which a backend that can't aim at them ignores (it's only judged by them): `minAngle` (the smallest triangle angle aimed for), `maxEdge` (the longest edge, a fraction of the part's size), `elementaryStretchCap` (elementary faces' size metric's stretch capped from their first meshing), `elementaryWidthSize` (elementary faces' size, a triangle's target edge length, at most this times the face's width, the median distance across it), `flipShape` (interior sides flipped for the facets' shape). tess-kerne aims at all five.
- **What to return besides the triangles:** `edges` (the B-rep's edges as polylines), `measures` (each face's area, perimeter and soundness, and the area oracle's areas), `records` (each face's triage record, measured where the request runs), `recordExpected` (a foreign backend's faces' expected triangle counts by tess-kerne's first meshing).
- **`target`:** the target a tessellator choosing among backends chooses each face's mesh by (`FallbackTessellator`); backends ignore it, and it isn't in a cache's key (its meshing limits, the fields above, are).

### The result (`TessellationResult`)

- **The mesh:** `origin` (echoed), `positions` (minus `origin`) and `indices`, optional `normals`; `faces`, index ranges partitioning `indices`, each with `entityId`, the face's id (null where it has none; a face split into pieces may have several ranges).
- **Lines and points:** `edges` and `edgePositions` when asked (each edge's id or null, its `kind`, and for shared edges the largest `dihedral` angle along it; points on mesh vertices); `curves` and `curvePositions` for wireframe curves (curve items and wire bodies' edges: edges in no face), whenever the part has them; `points` and `pointIds` for loose points (point items); `outlines` and `outlinePositions`, the edges of faces (or pieces of faces) with no triangles, where the backend can give them.
- **Measures:** `measures` when asked and the backend can (`{ entityId, area, perimeter, valid }`, summed over a face's pieces), and with them `oracle`, the thread's area oracle's areas where it trusts them (`oracleMeasures(data)`, each with its `error`), which the judge and the fallback go by.
- **What the backend says of its faces:** `defects` (faces kept with a defect rather than failed, each with `pastLimits` where it's past the backend's own limits, so a fallback's mesh of it is to replace it), `reported` (its own deviation and normal checks and expected counts, for the records), `records` (with `request.records`).
- **From a tessellator choosing among backends:** `backend` (the one that made the result; absent, the tessellator's own), `meshedBy` and `fallbackErrors` (which faces are whose, and how a withheld face's fallback mesh fails).
- **`diagnostics`:** warnings for what it left out; errors for faces that failed to mesh, for model edges along which its faces' meshes don't meet (`openEdgesDiagnostic(data, result)` gives the error every backend gives, from the model and the result's mesh and edges, so compute the edges even when they weren't asked for), and for a part it couldn't build or mesh, which has no triangles (`failedPart(result)` says so).

Problems in the model are diagnostics, never throws. A backend throws only for a caller's bug (a format it doesn't take), or `TessellationError` for a request that failed because of its part (a trap, a time limit reached): the same request would fail the same way, so a cache may keep it.

What a backend must do with each face of the model (its surface, loops, p-curves, seams, poles, orientation and tolerances) is described with the model, in [`@ncotb/cad-brep`](https://github.com/ncotb/kerne/blob/main/packages/cad-brep/README.md). A kernel with its own B-rep (as OCCT) instead builds its shapes from the model's rows and lets its own healing and mesher do it; kerne-occt's `occt_build.cpp` shows one complete mapping.

### What the host does

`tessellateScene` (below) sends each B-rep part as `'cad-brep'` (a backend that takes none gets nothing, with an error saying so; one that reads STEP goes behind step-export's `StepTessellator`, which writes the model as STEP), with the part's origin, the deflections asked for, the target's meshing limits, the part's analysis where it has one, edges whenever it joins or fills, and measures where the part has none. It then joins faces along the model edges where only their points differ, fills sliver faces no backend meshed, turns over shells that face into the material, drops degenerate triangles, checks the mesh is a closed, oriented manifold over the closed shells, judges each face's triangles against its measures (a face several shells use against its area times its uses), and draws outlines from the model for faces and parts that fail when asked (`outlines`). Caching is tess-cache's (`CachedTessellator`, keyed by the backend's name and version, the request and the model's bytes); the pool and its timeouts are tess-workers'.

### Checking a new backend

- Unit tests on cad-brep's test models (`packages/cad-brep/test/models.ts`: a cube, a box with a void, the seam cylinder, the spheres) and every curve and surface kind.
- Over kerne's corpus, against OCCT face by face, as `corpus_checks/native_route.ts` compares OCCT's two routes (ids, triangles, areas, orientation, edge points on the other's mesh); and against the area oracle (`corpus_checks/area_oracle.ts`: exact face areas on elementary surfaces, independent of any backend).
- Planted bugs (a semi-angle converted twice, a surface nudged, a face turned over) that the comparison must see.

## Tessellating (`tessellateScene`)

`tessellateScene(scene, tessellator, opts)` meshes the scene's B-rep parts (`parts` limits it to some), `concurrency` requests at a time (set it to a worker pool's size), and returns `{ meshes, diagnostics }`: the meshes by part index, each also added as a level of its part (the scene is changed in place), and every part's diagnostics. `onPart(part, mesh, done, total)` is called as each part finishes.

The deflections come from a meshing profile (`MESH_PROFILES`, the one place they're defined), each a distance, an angle between faces' normals and an angle along edges (the turn of an edge's tangent across a chord):

| Profile | Distance | Faces' angle | Edges' angle |
|---|---|---|---|
| `coarse` | 0.2 mm | 30 degrees | 15 degrees |
| `medium` (`DEFAULT_MESH_PROFILE`, used when nothing is given) | 0.1 mm | 15 degrees | 7.5 degrees |
| `fine` | 0.05 mm | 7.5 degrees | 3.75 degrees |

`profile` names one; `linearDeflection`, `angularDeflection` and `edgeAngularDeflection`, as in the example, replace the profile's values, any of them; the two angles are independent, so an `angularDeflection` given alone keeps the profile's edges' angle (only deflections with no edges' angle at all, such as a backend's request made without a profile, get edges at half the faces' angle: `EDGE_ANGLE_RATIO`, `edgeAngle(d)`). `meshDeflections(opts)` gives the result, `meshProfileOf(deflections)` the profile they match, if any. `minAngle` and `target` add the shape limits. `memoryBudget` (bytes) goes with every part's request to a backend that counts it: tess-kerne lowers a face's point cap to fit what the part holds and its meshing takes, with a warning naming the faces (its default WebAssembly's 4 GB less half a GB; lower on phones).

The options, each on by default unless said: `edges` (keep B-rep edges in the meshes; off), `measures` (ask for faces' measures where the part has none, kept as `Part.measures`), `oracle` (the area oracle's areas in the measures where the backend's are off), `records` (each face's triage record with the level; off, on with a target), `target` (judge by a target, withholding faces in error; none), `join`, `fill` and `fillTolerance` (the repairs), `orient` (turn shells that face into the material), `dropDegenerate`, `manifold` (the closed-shell check), `outlines` (outlines of faces that fail; off), `order`.

- **Levels:** each mesh is added to its part's levels (`from: 'tessellated'`, deflections in millimetres and radians, the backend's name and version, its target and withheld faces), replacing one from the same backend and settings (equal to 1e-9 relative); a part that fails loses such a level. Vertices aren't merged.
- **The order parts go out in** (`dispatchOrder`, `PartOrder`; `tessellateScene`'s and cad-heal's `healScene`'s `order`): `'file'` (the default), `'largest'` (the largest model, its buffer's bytes, first; ties in file order), or `'cached'` (the parts a caching tessellator `holds` first, in file order, then the rest largest first; the viewer's). The meshes, healed models and diagnostics are the same either way; only when each arrives changes.
- **The profiles' angles:** each profile has a faces' angle (between adjacent normals) and an edges' angle, half of it (the turn of an edge's tangent across a chord). tess-kerne takes both; OCCT is given the faces' angle and SMLib the edges' (each has one angle for both). Every key on deflections has both: the levels (`Lod.edgeAngularDeflection`, our extras' level), the cache's key, `stepconv --edge-angular-deflection`. Faces are judged against the faces' angle.
- **Repairs, in every mesh,** each with a diagnostic, so every consumer of the scene gets the repaired mesh: faces whose meshes don't meet along a model edge but each reach the whole edge are joined exactly (`joinEdges`; the backend is asked for edges to join by, kept only if `edges` asks), faces no backend meshed that are narrower than the deflection are filled from their rim's points (`fillFaces`), solids' shells whose meshes face into the material are turned over in the mesh (`orientResult`), and so are closed shells that are inside out and enclosed by nothing else (`orientShells`), and triangles with two corners at one position are dropped. `join: false`, `fill: false`, `orient: false` and `dropDegenerate: false` keep the backend's meshes as they are. Details in [The repairs](#the-repairs).
- **Shells facing into the material:** sources give some (voids' closed shells already facing into the void and then used reversed; closed sheets made solids), and the model takes them as given, so a backend that follows the model's normals (SMLib) meshes them inside out, while OCCT's healing turns them. `orientResult` turns the meshes (a warning naming the shells; `orient: false` opts out), judged by the sign of a closed, consistently wound shell mesh's volume (a solid's first shell positive, the rest negative; not judged where the volume is within the shell's area times the deflection, a face of it is another shell's too, or a later shell's box isn't inside the first's). Then closed shells that are inside out and enclosed by nothing else are turned over (`orientShells`, by the mesh alone). The B-rep and its exports keep the source's orientation.
- **Wireframe curves and points** come in the result (a model's curve items, wire bodies' edges, point items); `tessellateScene` warns, per part, of any no backend delivered.
- **The sphere:** when it's done, `tessellateScene` makes the scene's sphere again from the meshes, unless it's the file's.

## Faces that fail to mesh

`tessellateScene` (`measures`, default true) asks the backend for each face's measures where the part has none, and keeps them as `Part.measures`, which the viewer's Details shows (the oracle's area as the area on the exact geometry). The area oracle is the thread's (`setAreaOracle`; `oracleAreas`, `oracleMeasures`): in a worker pool's workers cad-oracle's (planes, quadrics, extrusions, revolutions and free-form faces), else cad-scene's own (planes and quadrics). Without measures, a face fails only with no triangles.

- **`faceFailures(mesh, { expected, measured: { measures, deflection } })`** judges each face's triangles against its measures: `failed` (no triangles, for a face over d x d), `partly` (short by more than max(3 % of A, d x P)), `excess` (over by more than max(10 % of A, d x P)), `unverified` (triangles but no sound area: the backend found it unsound, or over 1e20: `MAX_PLAUSIBLE_AREA`), with A the face's area, d the linear deflection and P the perimeter (`MISSING_FRACTION`, `EXCESS_FRACTION`, `BOUNDARY_SLACK`). The fractions are relative tolerances, and d x P allows the strip along its boundary that a legitimate mesh, up to d inside the surface, may lose. A mesh can't legitimately be over its face by d x P, only by its boundary chords cutting past concave edges, so where the judge has the model and A is the area oracle's, the excess allowance is max(10 % of A, 1.5 x B) instead, B the bulge of the face's boundary chords past its edge curves within the surface (`bulge.ts`, `BULGE_FACTOR`; for faces one shell uses, over by more than 10 % but within d x P). A face several shells use (AP209's solids sharing faces) is meshed once in each under its one id and judged against its measures times its uses (`FaceMeasures.uses`).
- **The area oracle in the measures** (`oracle`, default on): where the result has the oracle's area for a face and the backend's measure is unsound or missing, or more than 1 % off it (`ORACLE_DISAGREE`) where the oracle's error is within 1e-3 of its area (`ORACLE_REPLACE`), `Part.measures` keeps the oracle's area and perimeter, with a warning per part counting those replaced and `by` saying so (`occt ..., the area oracle's for 2 faces`): a backend can mesh a face wrongly and measure it as wrongly. `oracle: false` keeps the backend's.
- **Errors** (each a warning instead under a target whose (a) only warns, rendering's): faces meshed short of or over their area ("N faces meshed short of or over their measured area: #ids"), beside the backends' "N faces failed to mesh"; **open edges** from every backend ("N edges along which the meshes of the faces they join don't meet": `openEdges`, the model edges two or more meshed faces use with a polyline segment only one triangle has, vertices matched by exact position; a free edge isn't counted); and **meshes that aren't a closed, oriented manifold** over the model's closed shells whose faces all have triangles (`shellDefects`, `manifold.ts`; `manifold: false` opts out): the mesh welded at exact positions, every mesh edge used exactly twice, once each way, every vertex's triangles one closed fan; topology only, no self-intersection test; degenerate triangles not judged. Its message names the first three bad edges (the model edge each lies on and each face's uses), and the faces it names go on the mesh as `Mesh.defectFaces` (with those edges' segments as `Mesh.defectEdgePositions`) for consumers that mark them. It sees what no other check does: a face meshed as its complement with its area right, or wound against its neighbours.
- **Failed faces' outlines** (`outlines`): the backend's polylines for a wholly failed face, else the model's (`Brep.outline`); for a part that failed, a mesh of its faces' outlines alone.

## The repairs

- **The exact join** (`joinEdges`, `joinResult`; in `tessellateScene` by default, `join: false` opting out, and in `FallbackTessellator` before it judges): along each open edge, each face's own boundary is walked along its loop from its point nearest the edge's start to its point nearest the end, both ways round, every point within the linear deflection of the edge's polyline: the way that gets there. Where every face's walk reaches the end, its points off the polyline by more than `JOIN_SNAP` are moved onto it (where moving would turn a triangle over, all the faces' points stay and the others split at them), its ends within `JOIN_CORNER` (half the deflection) of the edge's ends onto them; then the points of all the faces in order along the edge are the joined edge's: points within `JOIN_SNAP` (1 % of the deflection) made one, each face's boundary segments split at the points it lacks (the triangle on the segment a fan from its third corner), the edge's polylines one. Not joined, said why (`skipped`, and `culprits` naming the face to blame): a face's corner off the edge's end, a boundary leaving the edge, corners too far apart, polylines that don't chain, a split or move that would turn a triangle over. The open-edge error becomes one for the edges left.
- **The seam zip** (`zipFaces`, `zipResult`; in `FallbackTessellator` before the join, on the per-face fallback's composite, `zip: false` opting out): a face taken from the fallback with an edge to the primary's faces the join would leave open is made again along every edge whose polyline its own mesh lacks: along each run of such edges (each shared with one primary face whose mesh has the edge's polyline, or lies within the width of it), its triangles with a boundary segment along the run are dropped and the band between the run's polylines (never moved) and the dropped triangles' inner side is zipped, each step the triangle facing as the face's vertex normals say, the shorter new edge where both do. A ring (two loops, each all open) is zipped between its loops; a face of one loop from its loop's polylines alone, split where farthest from its first point, else at two of its corners (up to `ZIP_SPLIT_CORNERS`, every pair tried, the split whose longest new edge is shortest). Only where every segment of the face's boundary is along a joined edge or within `ZIP_WIDTH` (1) x the deflection of a run, and the result an oriented manifold whose boundary is its edges' polylines; else the face is left as it was, said why. An open edge of three or more faces isn't zipped (an info diagnostic says how far apart its polylines are).
- **The sliver fill** (`fillFaces`, `fillResult`; in `tessellateScene` by default, `fill: false` opting out, and in `FallbackTessellator` after the join, before judging): a face without triangles, of one loop of edges each with a polyline, its rim those polylines chained into a loop, split at its two corners farthest apart (its two points farthest apart where it has fewer than two corners), the two sides within `FILL_WIDTH` (1) x the deflection of each other, or within the face's own tolerance (`faceTolerance`: the largest of the face's, its edges' and their vertices'; `fillTolerance: false` opts out): a strip of triangles between them, wound against its neighbours' use of the rim, kept where its area agrees with the face's exact area. Its points are the rim's, the neighbours' own, so it meets them exactly. Where two consecutive triangles face apart (a fold), the strip is made again taking at each step only a triangle facing as the one before it; a face filled for its tolerance whose sides cross, so that no strip faces one way, is kept folded as a last resort (`Filled.byTolerance`, `Filled.folded`). A warning names the faces filled; the faces-failed error counts those left.
- **Orientation and degenerate triangles:** `orientResult` and `orientShells` ([Tessellating](#tessellating-tessellatescene)); `dropDegenerate(mesh)` drops triangles with two corners at one position, which cover nothing and would join pieces that only touch there; slivers with three distinct corners stay. `weld(positions)` merges vertices by exact position and `manifoldProblems(positions, triangles)` says what keeps a welded mesh from being a closed, oriented manifold of positive volume (a 3MF `model`), the helpers behind the checks and the 3MF exporter.

## The fallback (`FallbackTessellator`)

- **The rule** (`FallbackTessellator(primary, fallback, { join, perFace, fill, fillTolerance, zip, orient, judgeDeviation, tidier })`; `stepconv --fallback`, the viewer's Fallback): each part goes to the primary; where its result, tidied, fails `judgeResult`, the whole part goes to the fallback, and the part keeps the better result, the primary's on a tie. The result names its backend (`TessellationResult.backend`, which the level and the measures' `by` record), with a warning saying what was wrong with the primary's, or an info diagnostic where the fallback's was no better. Both are asked for measures (to judge by), kept only if the request asked. A face a backend's builder leaves out counts as failed.
- **The judge** (`judgeResult(result, model, deflection)`): a result fails where the request threw or timed out (worst), the part has no triangles (next), or else by, in this order, its faces without triangles, short of or over their area (`faceFailures`; unverified not counted), its open edges with the mesh edges and vertices that keep a closed shell's mesh from being an oriented manifold, faces the backend kept with a defect past its own limits (the result's `defects`), and other errors. Two results are compared kind by kind in that order (`compareVerdicts`: a face missing outweighs any number of faces off their area or edges open). A face's area is the area oracle's where it trusts one (the result's `oracle`), else the backend's own measure, which can be as wrong as its mesh.
- **The per-face fallback** (on by default, `perFace: false` the whole-part rule alone): where the primary's joined result fails, its faces meshed wrongly (`badFaces`) and the faces its join named for the edges it couldn't close (`culprits`) are taken from the fallback's joined result where the fallback meshes them right (`composeResults(model, a, b, faces)`: their triangles, measures, and the polylines of edges only they use), and the composite zipped, joined, filled and judged. It's kept where better than the primary's and at least as good as the fallback's whole mesh, with a warning per face taken (`face #12 meshed by the fallback backend (smlib), since ...`). A face the primary kept past its limits (`defects`, `pastLimits`) is a candidate too, the fallback's mesh of it taken only where it's matched at every edge once joined, and, with `judgeDeviation` (off by default), within the deflection by the thread's deviation judge (`setDeviationJudge`: cad-geom's `meshDeviationJudge`); else the primary's stays, its defect said.
- **By target** (`TessellationRequest.target`, `tessellateScene`'s `target`; stepconv's default for mesh formats): the choice is triage's instead ([Targets](#targets-judging-meshes-and-the-fallback-triage)). The rules above hold for requests without a target.
- **Wireframe curves and points** the chosen result lacks are taken from the fallback's (the one made for the faces, else asked for them alone), with a warning each; where the fallback meshed all of a part, one warning for the part.
- **Where results are tidied** (`tidier`; `tidyResult`, `tidyJob`, `poolTidier`): each result's zip, join, fill and orientation run on the calling thread by default, or in a pool's workers through a `Tidier` (`poolTidier(pool, module)`; `stepconv` tidies in the primary's pool), the output byte for byte the same either way; where the tidier fails (its worker lost), on the calling thread with a warning. On a large part a tidy takes seconds, which on the thread that dispatches parts holds every worker idle. The join's and the zip's nearest points on a polyline go through a tree of its segments' boxes (`nearest.ts`), the scan's answer exactly.
- **`holds(req)`** is the primary's (tess-cache's `CachedTessellator.holds`), for `order: 'cached'`.

## The area oracle

An area and a perimeter for a face from the model's own geometry alone, independent of every kernel (`area-oracle.ts`: `modelFaceArea`, `trustedArea`, `oracleAreas`, `oracleMeasures`; its geometry through cad-brep's evaluators and `edgeParams`), on planes, cylinders, cones, spheres and tori. The judge and the measures above use it; a worker pool's workers use cad-oracle's instead, which covers swept and free-form faces too.

- **Method:** Green's theorem in the surface's own (u, v): area = oint P(v) du with dP/dv = -\|S_u x S_v\| (plane P = -(v - v0); cylinder -r v; cone -rho \|rho\| / (2 sin a), rho = r + v tan a; sphere -R^2 (sin v - 1); torus -r (R v + r sin v)). Each edge is sampled on its 3D curve between its vertices, each sample mapped to (u, v) in closed form, u unwrapped along the loop, the loops' senses from the model. Trapezoid sums at N, 2N and 4N samples, Richardson-extrapolated; `error` is the difference from the extrapolation from N and 2N, a bound in practice far above the real error. P is zero at a cone's apex and a sphere's north pole, so a loop through either needs no jump term; at a sphere's south pole the jump in u is ambiguous by 2 pi, which changes the sum by exactly 4 pi R^2, so sphere areas are reduced modulo the sphere's. On planes v is measured from the face's first vertex, so small faces far from their plane's origin don't cancel.
- **Trusted** (`trustedArea`): no flags, and `error` within the relative tolerance of the area (`ORACLE_RELATIVE`, 1e-4, at `ORACLE_DENSITY`, 1/8 of the full samples). Flags: `orientation` (the loops' signed sum negative), `sphere-side` (a sphere's area over a hemisphere: the reduction modulo 4 pi R^2 turns reversed loops into the complement, so the smaller side, the likelier face, is all it can trust), `loose` (a face in no shell: its side is Part 42's as its loop runs, which some files write backwards), `minor-winding` (a torus loop winding the minor circle), `no-loops`, `off-surface` (a loop's point farther from the surface than 1e-2 of the loops' size, `OFF_SURFACE`: a file's topology error).
- **Unsupported:** other surfaces (B-splines, swept, offset), degenerate, horn and spindle tori, cones with a zero semi-angle, edges on hyperbolas, parabolas, composite or offset curves, B-spline edges whose vertices run against the curve's sense.
- **Where it can still be wrong** (no flag says so): it trusts the 3D curves, vertices and surface and ignores p-curves; it trusts Part 42's orientation (on a sphere, see `sphere-side`); a B-spline edge's vertex parameters by nearest-point search can pick the wrong branch on a curve that comes back near itself; and it checks an area and a perimeter, not a shape: a mesh of the wrong region with the right area agrees with it.
- **At runtime:** the backends' adapters add the thread's oracle's areas to results with measures (`oracleMeasures`, `TessellationResult.oracle`, each with its error), in the workers beside the meshing, and the caches keep them. The oracle is injected (`setAreaOracle`): a pool's workers use cad-oracle's (`areaOracle`: trusted within 1e-2, `JUDGE_RELATIVE`, a third of the judge's 3 % short limit; a coedge without a p-curve measured through the projection tess-kerne's mesher hands over, else through the oracle's own), loaded on a worker's first request with measures, the pool's backend version naming it (`AREA_ORACLE_ID`) so cached results miss when it changes; a tessellator on the calling thread uses this one (`TS_AREA_ORACLE`).

## Targets: judging meshes and the fallback (triage)

What follows is backend-neutral: cad-scene judges and chooses among meshes whoever made them, so it applies to kerne-smlib's and kerne-occt's results as much as to tess-kerne's. Its code is here (`targets.ts`, `records.ts`, `fallback.ts`, `tessellate.ts`), with cad-oracle's judge (`judge.ts`, the area oracle) and kerne-cli's `stepconv --target`. What users see of it is its profile, the **target**: rendering, manufacturing or analysis (the viewer's B-Rep Meshing Target pulldown, `stepconv --target`).

### The rules

- **Triage only selects:** it picks among the meshes the backends deliver and never asks for another meshing; what a backend can do about its own failures (tess-kerne's retries, its point-cap freeze, its repairs of turned triangles) it does inside itself before it reports.
- **Backends are told the true limits:** the profile's deflections, and where a target sets them the smallest angle, the longest edge, elementary faces' stretch cap and width, and shape flips, in each request; a backend that can't aim at a limit (OCCT and SMLib have no longest edge) is only judged by it.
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
| meshing asked | minAngle 10 degrees | and elementary faces' stretch capped at 16 | elementary faces' stretch capped at 1 (1.5 past 200,000 expected triangles) and their size at their width, free-form faces' stretch capped at 1 (their point cap 8 x their expected count; their own past 200,000 expected triangles, with a warning: `freeFormStretchBudget`), the longest edge 5%, shape flips |
| time per part (in a worker) | the pool's (tess-workers' 120 s) | the pool's | 15 minutes (`limits.timeoutMs`; a host's lower limit wins: `targetTimeoutMs`) |
| fallback asked | where a face is in error | where a face is in error | where a face misses any true limit |

Rendering is for interactive viewing (the viewer's default), collision meshes and offline rendering; manufacturing for slicers (3MF) and mesh booleans (such as Manifold); analysis for simulation (CFD, FEA), where the smallest angle and the longest edge matter. The targets are data, cad-scene's `TARGETS`; `stepconv --describe-target <name>` prints one's levels, each true limit's formula, its meshing limits and when it asks the fallback.

### Choosing a mesh

<script type="text/x-mermaid">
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
</script>

![Choosing a mesh](diagrams/choosing-a-mesh.svg)

Only the faces the trigger names choose between the two meshes; a face merely warned of under rendering or manufacturing keeps the primary's. The fallback's whole mesh is never taken where the primary has one. Without a target, `FallbackTessellator` uses the rules before targets (`judgeResult`, `compareVerdicts`: [The fallback](#the-fallback-fallbacktessellator)), which the corpus checks still use.

### What users see

- **Diagnostics** (`tessellateScene`): each face in error an error, each face warned of a warning, its source the face and its message the criteria past their levels with their values and whose mesh it is (`"face #91425: its mesh can't be checked against its area (occt finds its geometry unsound) (occt's mesh; an error under the rendering target's limits, so withheld)"`; a face without triangles names who didn't mesh it); and a warning per part counting the faces withheld and warned of by criterion, (f) and (g) counted there alone unless the face is also warned of or in error for something else. A face the fallback mends has none; the fallback's own warning names the faces it took.
- **The viewer:** an error withholds the face's mesh and opens the problems dialog; a warning keeps the face, reachable later through the About box.
- **`stepconv`**: every mesh output has a target, by default manufacturing for 3MF, rendering for glTF and three.js, none for STEP (`--target` gives one, with `--step-meshes`). A part with a face withheld, or with no mesh, fails the target: the run exits 4 with nothing written, the summary naming the parts; `--exclude-failing` leaves those parts out and writes the rest (exit 0, or 3 with `--strict`), their errors still said. Under manufacturing and analysis a mesh that isn't a closed, oriented manifold fails the same way.
- **Levels and records:** a level records its target and its withheld faces (`Lod.target`, `Lod.withheld`); `chooseLod`'s exact match, and so `exportView`'s `target`, wants the same target. The per-face record behind the classes (`TessellationRequest.records`, `TessellationResult.records`, `FaceRecords`, cad-scene's `records.ts`) is described in [`docs/dev-notes.md`](https://github.com/ncotb/kerne/blob/main/packages/cad-scene/docs/dev-notes.md).

## More

The [kerne README](https://github.com/ncotb/kerne#readme) has the architecture, the tools and the other packages; what each format's importer and exporter does is in its package's README, and what a part's B-rep model holds in [`@ncotb/cad-brep`'s](https://github.com/ncotb/kerne/blob/main/packages/cad-brep/README.md). Notes for working on this package (the reasons behind the rules, round trips, the corpus, triage's design): [`docs/dev-notes.md`](https://github.com/ncotb/kerne/blob/main/packages/cad-scene/docs/dev-notes.md), in the repository.

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/cad-scene.
