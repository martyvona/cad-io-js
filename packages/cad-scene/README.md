# @ncotb/cad-scene

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

The format-independent scene model and tessellator interface shared by kerne importers, backends and exporters.

## Install

```sh
npm install @ncotb/cad-scene
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Usage

The scene model every importer produces and every exporter consumes (see [The model](#the-model), below), the `Tessellator` interface backends implement, `tessellateScene` to drive one over a scene, and `exportView` for exporters (see the kerne README's [Exporters](https://github.com/ncotb/kerne#exporters)). The model's types: `Scene`, `Component`, `Occurrence`, `PartRef`, `Part` (with `Brep`, `Lod` and `Measures`), `Mesh`, `Box`, `Sphere`, `SceneBounds`, `Material`, `Layer`, `InstanceOverride`, `Diagnostic`, `SourceId`; the interface's: `Tessellator`, `TessellatorInfo`, `TessellationRequest`, `TessellationResult`.

Placements are rigid: `rigidPlacements(scene)`, which every importer calls before `dropEmptyAssemblies(scene)` (components with nothing drawn beneath them removed, overrides renumbered: `dropEmptyComponents` without the diagnostic), splits each occurrence's and part reference's transform into its rotation and its stretch (`rigidPart`: the polar decomposition, a mirror put in the stretch), keeps the rotation and bakes the stretch into copies of what it places: a component per distinct stretch reaching it, a part per distinct stretch at its references (its meshes exactly, by `stretchMesh`; its B-rep by `cad-brep`'s `transformBrep` where the stretch is a mirror or an even scale, else left out with an error); a part placed at one stretch only is stretched in place. `Part.stretched` says what was baked (`stretchWords`: mirrored, scaled, scaled unevenly, sheared) and, for a copy, of which part; `describeStretched(scene)` counts them (`1 mirrored, 1 sheared`). A scene built by hand must hold rigid placements too: `validate` reports one that isn't (`isRigid`, to `TRANSFORM_TOLERANCE`), and every exporter throws on it (`exportView`, so the glTF, three.js and 3MF writers, which also check, and `exportStep`; `assertRigid` is their check); run `rigidPlacements` first, or build the scene with `SceneBuilder` (`addPart`, `addComponent`, `addPartRef`, `addOccurrence`, `addMaterial`, `addLayer`, `addOverride`, then `finish`), which throws on a placement that isn't rigid or a reference to a row not added yet.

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

The deflections come from a meshing profile (`MESH_PROFILES` in `cad-scene`, the one place they're defined), each a distance, an angle between faces' normals and an angle along edges (the turn of an edge's tangent across a chord):

| Profile | Distance | Faces' angle | Edges' angle |
|---|---|---|---|
| `coarse` | 0.2 mm | 30 degrees | 15 degrees |
| `medium` (`DEFAULT_MESH_PROFILE`, used when nothing is given) | 0.1 mm | 15 degrees | 7.5 degrees |
| `fine` | 0.05 mm | 7.5 degrees | 3.75 degrees |

`linearDeflection`, `angularDeflection` and `edgeAngularDeflection`, as in the example, replace the profile's values, any of them; the two angles are independent, so an `angularDeflection` given alone keeps the profile's edges' angle (only deflections with no edges' angle at all, such as a backend's request made without a profile, get edges at half the faces' angle: `EDGE_ANGLE_RATIO`, `edgeAngle(d)`; `meshDeflections(opts)` gives the result, `meshProfileOf(deflections)` the profile they match, if any, `edgeAngle(d)` a request's or deflections' edges' angle). tess-kerne takes both angles; OCCT the faces' angle and SMLib the edges', each backend's one angle ([`docs/backends.md`](https://github.com/ncotb/kerne/blob/main/docs/backends.md), "The profiles' angles").

`tessellateScene` repairs what it can in every mesh, with a diagnostic each time, so every consumer of the scene gets the repaired mesh: faces whose meshes don't meet along a model edge but each reach the whole edge are joined exactly (`joinEdges`: the faces' points along it moved onto the edge's polyline where within the deflection of it (kept where they are if moving would turn a triangle over), their corners onto its ends where within half of it, points within 1% of the deflection made one, T-junctions split; the backend is asked for edges to join by, kept only if `edges` asks), triangles with two corners at one position are dropped, solids' shells whose closed meshes enclose volume of the wrong sign (an outer shell's negative, a void's positive: the source gives them facing into the material) are turned over in the mesh, the B-rep keeping the source's orientation (`orientResult`), and closed shells that are inside out and enclosed by nothing else (so can't be voids) are turned over; faces no backend meshed that are narrower than the deflection are filled from their rim's points (`fillFaces`: their neighbours' points along their edges, so the fill meets them; kept where its area agrees with the face's exact one), `join: false`, `fill: false`, `orient: false` and `dropDegenerate: false` keep the backend's meshes as they are, and `parts` limits it to some parts. Also: `identity()`, `multiply(a, b)`, `scaling(s)` for matrices, and `Y_UP_METRES` (millimetres and Z up to metres and Y up, the glTF and three.js exporters' root); `sha256(bytes)` (Web Crypto's, or our own `sha256Js` where Web Crypto is missing, as in pages that aren't a secure context); `weld(positions)` (vertices merged by exact position), `manifoldProblems(positions, triangles)`, `orientShells(mesh)` and `dropDegenerate(mesh)`, the mesh helpers behind the repairs and the 3MF exporter; `addLod(part, lod)` and `chooseLod(part, {linearDeflection, angularDeflection})` (a part's levels: added finest first, and the one used: ours at those settings, else the nearest not coarser, else the finest); `TessellationError`, which a backend throws for a failure that is the part's, not the host's; `FallbackTessellator(primary, fallback, { join, perFace, fill, orient })`, `judgeResult(result, model, deflection)`, `badFaces` (the faces a result meshes wrongly) and `composeResults(model, a, b, faces)` (one result with some faces another's: the per-face fallback's) (see the kerne README's [Tessellation](https://github.com/ncotb/kerne#tessellation)); `openEdges(model, result)` (the model edges a result's mesh is open along, from the result and the model alone), `openEdgesDiagnostic`, `openEdgesMessage` and `openEdgesCount`, which a backend reading models uses to give the same error as the others, and `edgeUsers(model)` (each edge's faces); `joinEdges(model, result, deflection)` (the exact join: the result joined, the edges joined, those left open and why each wasn't joined) and `joinResult` (the same with the result's diagnostics made to say what's left: `tessellateScene` and `FallbackTessellator` use it), `JOIN_SNAP`, `JOIN_CORNER`; `fillFaces(model, result, deflection)` and `fillResult` (the sliver fill, its diagnostics), `FILL_WIDTH`; `wrongShells(model, result, deflection)` (solids' shells whose meshes face into the material) and `orientResult` (those turned over, with a warning), `turnedMessage`; the area oracle on the model (`modelFaceArea(model, faceRow, opts)`, `trustedArea`, `oracleAreas(model)` and `oracleMeasures(model)`, by face id where it trusts its area: [`docs/backends.md`](https://github.com/ncotb/kerne/blob/main/docs/backends.md)).

**Faces that fail to mesh.** `tessellateScene` (`measures`, default true) asks the backend for each face's measures where the part has none, and keeps them as `Part.measures` (`by`, who measured; `faces`, by face source id: `area`, `perimeter`, in millimetres, `valid`, whether the backend found the face sound, and `oracle`, the area oracle's area and error estimate where it trusts the face, which the viewer's Details shows as the area on the exact geometry). The area oracle is the thread's (`setAreaOracle`; `oracleAreas`, `oracleMeasures`): in a worker pool's workers cad-oracle's (planes, quadrics, extrusions, revolutions and free-form faces), else cad-scene's own (planes and quadrics). `faceFailures(mesh, { expected, measured: { measures, deflection } })` judges each face: `failed` (no triangles, for a face with something to mesh at that deflection), `partly` (its triangles short of its area), `excess` (well over it) or `unverified` (no sound area to judge by). With M the mesh's area, A the face's, d the deflection and P its perimeter, a face is partly when A - M > max(3 % of A, d x P) and excess when M - A > max(10 % of A, d x P) (`MISSING_FRACTION`, `EXCESS_FRACTION`, `BOUNDARY_SLACK`): the fractions are relative tolerances, and d x P allows the strip along its boundary that a legitimate mesh, up to d inside the surface, may lose. Without measures, a face fails only with no triangles. With measures, the backends also give the area oracle's areas (`oracle`, where it trusts them: planes, cylinders, cones, spheres and tori), and `tessellateScene` keeps those in place of the backend's where the backend's are unsound, or more than 1 % off an area within 1e-3 of it (`ORACLE_REPLACE`), with a warning (`oracle: false` keeps the backend's), since a backend can mesh a face wrongly and measure it as wrongly; and faces meshed short of or over their area (`partly`, `excess`) are errors, as faces without triangles are.

**Bounding volumes.** Every mesh gets its box when it's made (`meshBox`, `Mesh.box`: the importers through `boundScene`, `tessellateScene` for its own), never read from a file (every importer holds the whole mesh, and a file's box can disagree with it: codecs' quantization, writers' errors); exporters write it where the format has a slot (glTF's accessors' `min` and `max`) and else in our extras (`box` on three.js and 3MF part nodes). The scene's sphere (`Scene.bounds`, `sceneBounds`) is our extras' where the file has them (for the whole scene: glTF's scene's extras, three.js's `Scene`'s `userData`, 3MF's `kerne:tree`), else estimated by the importer from each placed part's mesh box, or for a B-rep part the box of its vertices (STEP's `VERTEX_POINT`s, `Brep.vertexBox`: no bound, as curved faces bulge past their vertices), each box's 8 corners placed in the world, the centre the middle of their box and the radius the farthest corner (`boxesSphere`). `tessellateScene` makes it again from the meshes alone when it's done, which can shrink an estimate. Zoom selected makes the selection's sphere the same way.

## The model

```mermaid
flowchart TD
  scene["Scene (millimetres)"] --> roots["roots: Occurrence[]"]
  scene --> rootParts["rootParts: PartRef[]"]
  rootParts --> parts
  roots --> comp["Component"]
  comp -->|"children: Occurrence[]"| comp
  comp --> refs["parts: PartRef[]"]
  refs --> parts["parts: Part[]<br/>B-rep, levels of detail"]
  scene --> parts
  scene --> mats["materials, layers, overrides"]
  scene --> props["properties, diagnostics"]
```

- **A component** is one product definition, stored once and placed by any number of occurrences (each with the component, a transform and a name); it has its part references, its child occurrences, and optionally an external reference, a material, a name, sources and properties.
- **A part reference** places a part: its transform, material and visibility, and where it places a leaf product, the placement's own name, sources and properties and the product's (`product`). A leaf product, a product whose only content is one shape (STEP: a product and its shape representation), is no component of its own: each placement of it is a part reference in its parent's component, or among the scene's root parts (`rootParts`), so a placed part is one node in a tree, as CAD systems and 3MF show it, not an assembly holding a part of the same name. Every importer ends with `leafParts`, which makes them so (also in files we wrote before this); `placedName` names a placed part (its own name, else its product's, else its part's).
- **A part** has exact geometry (`brep`: its B-rep model, the format it came from, and `outline` for faces that fail to mesh; nothing in it refers to the source file), meshes (`lods`, levels of detail, finest first: each a mesh of triangles, edges, curves and points, from the source file or made by a tessellator, with its deflections and maker where known, and its box), or both; it is in its own unit, with an origin near its geometry, a material and per-face materials, and (`measures`) its faces' areas and perimeters on the exact geometry, by face id, which its meshes are judged by. `tessellateScene` adds its meshes as levels; `chooseLod` picks the one the viewer and the exporters use (one at a time, for now).
- **File metadata** (`Scene.properties`): each importer's `format` and what the file says of itself: STEP's header (`name`, `timeStamp`, `authors` and `organizations` as written, `originatingSystem`, `preprocessorVersion`, `authorization`, `description`, `implementationLevel`, `schemas`), glTF's `asset`, three.js's `metadata`, 3MF's metadata by name (`unit`, `uuid`); and `author`, the author it names where the format has one (STEP's `FILE_NAME` authors, 3MF's `Designer`), leaving out names writers put where there's none (blank, `Author`, `none`, `User`, `Konstrukteur`, converters' `---` stamps: `cad-scene`'s `AUTHOR_PLACEHOLDERS`). Our files with extras give back the source's, with the file's own as `container`. Exporters write the fields each format has a place for, with or without extras (`standardMetadata`: 3MF's `Designer`, `CreationDate` from STEP's time stamp, a 3MF source's `Title`, `Description`, `Copyright`, `LicenseTerms` and `Rating`; glTF's `asset.copyright`), and with extras all of it.
- **Bounds:** each mesh has its box (`Mesh.box`, in its own coordinates, over all it draws), and the scene its bounding sphere (`Scene.bounds`, in millimetres: the file's, or estimated by the importer before meshing, or made from the meshes), for fitting a view.
- **Materials** are sRGB with opacity; **layers** name parts and faces; **overrides** change one instance's material or visibility, by its occurrence path (and a part reference's index; a root part's path is empty).
- **`instances(scene)` and `partInstances(scene)`** expand the tree: each placed part's world transform, material, per-face materials and visibility, resolved top down as the CAx-IF practice has it.

A part is one shape representation with geometry, the unit of tessellation and caching; a product spanning several representations has several part references. Lengths are millimetres, parts' geometry included: importers scale what they read in other units, so a part has no unit and transforms carry none (`Scene.sourceUnit` keeps the file's, for exports). Meshes (`Mesh`) are `Float32` positions minus the part's origin, chosen from the part's own points so that parts far from their origin keep their precision.

## What it does

### The scene

- **Units and frames:** millimetres; Z up in the viewer's world; matrices column-major `Float64Array`; mesh positions `Float32Array` minus the part's origin (computed in double precision). A part has no unit: every importer scales meshes to millimetres as it reads them (3MF's model unit, STEP's AP242 tessellated geometry, glTF's and three.js's metres by the top nodes' turn), and our files of earlier versions that carry a part's `unit` in their extras are read with that part scaled to millimetres (`scalePart`, its placements scaled back to match).
- **`Scene.sourceUnit`** (millimetres per the source's length unit): STEP's, 3MF's model unit, glTF's and three.js's metres (ours: the source's, from our extras); what STEP and 3MF exports default to.
- **`Scene.fileAxes`:** the file's own axes in the scene's, a rotation alone, set by `sceneFromTree` from its `frame` (`axesOf`): glTF's and three.js's Y up; absent for STEP, 3MF and our three.js files from before their up axis. It's the file read, not the source exported from, so it isn't in our extras (unlike `sourceUnit`).
- **Parts:** one `Part` type, with an optional `brep` (`model`, the B-rep model's buffer; `format: 'step' | 'iges' | 'brep'`, the source's, a closed union so the compiler shows what a new format must handle; `outline`, `vertexBox`) and `lods` (meshes, finest first: `{ mesh, from: 'source' | 'tessellated', linearDeflection?, angularDeflection?, backend? }`). Curves-only parts are a level with curves. A part with a B-rep is tessellated whatever source levels it has. `Part.closed` is true, false, or absent where the source doesn't say; `Part.measures` its faces' areas and perimeters (mm^2 and mm).
- **Levels of detail** (`chooseLod`): ours at the requested settings, else the level nearest the requested linear deflection without being coarser where possible, else the finest; a level without a deflection goes after those with one. One level is used at a time.
- **Placed parts:** `PartRef` carries the placement's own `name`, `sources`, `properties` and the product's (`product`); `placedName` is its own name, else its product's, else its part's. `Scene.rootParts` are placed parts at the top, before the roots in every walk. Leaf products (`leafParts`, run by every importer): a component whose only content is one part reference (no children, external reference or material of its own) is folded into its parents, overrides' paths following.
- **Overrides:** `InstanceOverride.ref` targets one part reference of the component at its path, so what a format says per placed part round-trips exactly; `validate` checks overrides.
- **Bounds:** `Mesh.box` in mesh coordinates over everything drawn, computed whenever a mesh is made, never read from a file; `Scene.bounds` one sphere ("Bounding volumes", under Usage).
- **Degenerate triangles** (`dropDegenerate`, default true, `dropSourceDegenerate`): every mesh importer drops triangles with two corners at one position from source levels (codecs' quantization makes many); slivers with three distinct corners stay.
- **Empty assemblies** (`dropEmptyAssemblies`, run by every importer): each component with nothing drawn beneath it (no parts, no external reference, every child such a component) is removed with its occurrences, the rest and the overrides' paths renumbered (overrides inside a removed one dropped), with an info diagnostic saying how many. A part that mixes a body with loose geometry stays one part. Exporters' `keepEmpty` still keeps nodes that meshing or instancing leaves with nothing to draw.
- **Fixes for imperfect input** are made here (in the importers and `tessellateScene`), each with a diagnostic and an opt-out, never in an exporter, so every consumer of the scene gets them.

### Importing a tree (`sceneFromTree`)

glTF and three.js JSON (and our 3MF files with extras) are read into a neutral tree (`TreeNode`, `TreeMesh`, `TreeMaterial`), and `sceneFromTree` makes the scene from it. Every importer ends with `leafParts` and `boundScene`, then `rigidPlacements` and `dropEmptyAssemblies`. Textures aren't supported: warned of and ignored.

- **With our extras** the tree comes back as written: components by our index, sharing, placements an exporter left out (hidden where another instance has them), per-placement colours, GPU instances put back by their extras' `path` and `names`, empty pruned nodes made again (a node under a component placed twice is the component of its slot, `parent/k`, shared by every instance). Transforms are matched to 1e-5 relative to the matrix's largest entry (float32 TRS; models in feet), each instance's references and children matched once each. Parts' measures are kept as read (`keepMeasures`).
- **Without extras** (anyone's files): a node holding meshes and nothing else but its own `edges`, `curves`, `points` children is a placed part (its meshes merged into one part, each mesh's groups or triangle primitives its faces, numbered on, `faceMaterials` per face; an `edges` child of lines is that mesh's B-rep edges); other nodes are components; GPU instances (`EXT_mesh_gpu_instancing`, `InstancedMesh`) a placement each; glTF's scene nodes are the roots, three.js's root `Scene` object a container.

### Placements and transforms

- **Rigid placements** (`rigidPlacements`, above): placements within `TRANSFORM_TOLERANCE` of a rotation are left as they are. A part's copy is stretched exactly: positions mapped, normals by the inverse transpose, triangles turned over under a mirror so they face out; its B-rep where the stretch is a similarity, else left out with an error. An even scale alone (a file's unit) isn't kept in `Part.stretched`: it's a conversion. So glTF's and three.js's metres end up in the meshes, which are millimetres like every other.
- **Transforms in files** (`transforms.ts`): every format we read and the scene are right-handed. STEP's placements are rigid, but a mapped item's `CARTESIAN_TRANSFORMATION_OPERATOR_3D` can mirror (`base_axis` keeps `axis2`'s direction) with an even scale; glTF's nodes are TRS, uneven and negative scales allowed, no shear (a `matrix` must decompose: glTF-Transform decomposes it on reading and on `setMatrix`, so a shear is lost, said both ways); three.js stores raw matrices, but its `ObjectLoader` decomposes them unless `matrixAutoUpdate` is false (our importer reads as written, saying when three.js wouldn't); 3MF's are affine matrices of any kind but singular, mirrors included (a consumer keeps a mirrored shape's volume positive, its triangles' winding read turned over, as three.js draws it). Read, they're made rigid, so a scene never holds them, and the exporters refuse a scene that does.
- **Frames:** each format keeps its convention. glTF and three.js are metres, Y up, with no root node of ours: each top node's matrix holds the turn (`yUpFrame(unit)`), so a file read and written again keeps its top matrices; with extras the scene-level data is on the glTF scene's `extras` or the three.js `Scene` object's `userData`. Older files with a root node of ours still read. 3MF is Z up, its vertices in the model's unit, its transforms' translations in it and their linear parts as they are.

### Exporting (`exportView`)

- `exportView(scene, opts)` chooses each part's level with `opts`' deflections; `pruneView` (called by each exporter) leaves out nodes with nothing to draw (hidden parts left out count as nothing); `keepEmpty` keeps them (refused for 3MF).
- **The unit written** (`unit` in every exporter's options, millimetres per unit; `LENGTH_UNITS`): STEP and 3MF default to `Scene.sourceUnit`, else millimetres (STEP snaps one within 1e-9 of a unit it names, so a file's 25.400000000000002 is written as INCH; 3MF takes only its six units: micron, millimetre, centimetre, inch, foot, metre); glTF and three.js to metres, their convention, any other written by scaling the top nodes' turn, which other readers take for metres all the same (our extras say it as `fileUnit`, so ours read it back as written).
- **File metadata** (`Scene.properties`, `file-metadata.ts`, above): `sceneJson` never writes the file's own as `container`, so a chain of conversions keeps the original. Exporters write the standard fields (`standardMetadata`) with or without extras, the rest only with them. Our own `kerne:` metadata isn't kept as the file's.
- **Extras** are off by default in every exporter (`extras`): glTF `extras`, three.js `userData`, 3MF `kerne:` metadata only. They carry `closed`, measures, the level's settings, placements, bounds, the source's unit, and the unit written where it isn't the format's (`fileUnit`); `measures.ts` writes and reads them.
- **Comparing:** `viewDifferences(a, b, opts)` compares two export views placement by placement: names along the path, visibility, triangles (world corners, face id, colour), edges, curves, points. Placements are paired by the world centroid of what they draw, nearest first; triangles and lines matched one to one within the tolerance (default 1e-4 mm) through a spatial hash, every candidate pair nearest first; `skipHidden`, `faceIds: false`, `lines: false`; an unmatched triangle with two corners within tolerance is ignored.

## More

The [kerne README](https://github.com/ncotb/kerne#readme) has the architecture, the tools and the other packages; what each format's importer and exporter does, its library quirks and backlog, are in [`docs/scene-formats.md`](https://github.com/ncotb/kerne/blob/main/docs/scene-formats.md). Notes for working on this package (round trips, the corpus, the decisions behind the rules): [`docs/dev-notes.md`](https://github.com/ncotb/kerne/blob/main/packages/cad-scene/docs/dev-notes.md), in the repository.

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/cad-scene.
