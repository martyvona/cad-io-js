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

`linearDeflection`, `angularDeflection` and `edgeAngularDeflection`, as in the example, replace the profile's values, any of them; the two angles are independent, so an `angularDeflection` given alone keeps the profile's edges' angle (only deflections with no edges' angle at all, such as a backend's request made without a profile, get edges at half the faces' angle: `EDGE_ANGLE_RATIO`, `edgeAngle(d)`; `meshDeflections(opts)` gives the result, `meshProfileOf(deflections)` the profile they match, if any, `edgeAngle(d)` a request's or deflections' edges' angle). tess-kerne takes both angles; OCCT the faces' angle and SMLib the edges', each backend's one angle ("Tessellating", below; why, in the dev notes).

`tessellateScene` repairs what it can in every mesh, with a diagnostic each time, so every consumer of the scene gets the repaired mesh: faces whose meshes don't meet along a model edge but each reach the whole edge are joined exactly (`joinEdges`: the faces' points along it moved onto the edge's polyline where within the deflection of it (kept where they are if moving would turn a triangle over), their corners onto its ends where within half of it, points within 1% of the deflection made one, T-junctions split; the backend is asked for edges to join by, kept only if `edges` asks), triangles with two corners at one position are dropped, solids' shells whose closed meshes enclose volume of the wrong sign (an outer shell's negative, a void's positive: the source gives them facing into the material) are turned over in the mesh, the B-rep keeping the source's orientation (`orientResult`), and closed shells that are inside out and enclosed by nothing else (so can't be voids) are turned over; faces no backend meshed that are narrower than the deflection are filled from their rim's points (`fillFaces`: their neighbours' points along their edges, so the fill meets them; kept where its area agrees with the face's exact one), `join: false`, `fill: false`, `orient: false` and `dropDegenerate: false` keep the backend's meshes as they are, and `parts` limits it to some parts. Also: `identity()`, `multiply(a, b)`, `scaling(s)` for matrices, and `Y_UP_METRES` (millimetres and Z up to metres and Y up, the glTF and three.js exporters' root); `sha256(bytes)` (Web Crypto's, or our own `sha256Js` where Web Crypto is missing, as in pages that aren't a secure context); `weld(positions)` (vertices merged by exact position), `manifoldProblems(positions, triangles)`, `orientShells(mesh)` and `dropDegenerate(mesh)`, the mesh helpers behind the repairs and the 3MF exporter; `addLod(part, lod)` and `chooseLod(part, {linearDeflection, angularDeflection})` (a part's levels: added finest first, and the one used: ours at those settings, else the nearest not coarser, else the finest); `TessellationError`, which a backend throws for a failure that is the part's, not the host's; `FallbackTessellator(primary, fallback, { join, perFace, fill, orient })`, `judgeResult(result, model, deflection)`, `badFaces` (the faces a result meshes wrongly) and `composeResults(model, a, b, faces)` (one result with some faces another's: the per-face fallback's) (see the kerne README's [Tessellation](https://github.com/ncotb/kerne#tessellation)); `openEdges(model, result)` (the model edges a result's mesh is open along, from the result and the model alone), `openEdgesDiagnostic`, `openEdgesMessage` and `openEdgesCount`, which a backend reading models uses to give the same error as the others, and `edgeUsers(model)` (each edge's faces); `joinEdges(model, result, deflection)` (the exact join: the result joined, the edges joined, those left open and why each wasn't joined) and `joinResult` (the same with the result's diagnostics made to say what's left: `tessellateScene` and `FallbackTessellator` use it), `JOIN_SNAP`, `JOIN_CORNER`; `fillFaces(model, result, deflection)` and `fillResult` (the sliver fill, its diagnostics), `FILL_WIDTH`; `wrongShells(model, result, deflection)` (solids' shells whose meshes face into the material) and `orientResult` (those turned over, with a warning), `turnedMessage`; the area oracle on the model (`modelFaceArea(model, faceRow, opts)`, `trustedArea`, `oracleAreas(model)` and `oracleMeasures(model)`, by face id where it trusts its area: "The area oracle", below).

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


### Tessellating (`tessellateScene`)

- **Levels:** each mesh is added to its part's levels (`from: 'tessellated'`, deflections in millimetres and radians, the backend's name and version), replacing one from the same backend and settings (equal to 1e-9 relative); the scene is changed in place. Vertices aren't merged.
- **The order parts go out in** (`dispatchOrder`, `PartOrder`; `tessellateScene`'s and cad-heal's `healScene`'s `order`): `'file'` (the default), `'largest'` (the largest model, its buffer's bytes, first; ties in file order), or `'cached'` (the parts a caching tessellator `holds` first, in file order, then the rest largest first; the viewer's). The meshes, healed models and diagnostics are the same either way; only when each arrives changes.
- **The profiles' angles:** each profile has a faces' angle (between adjacent normals) and an edges' angle, half of it (the turn of an edge's tangent across a chord). tess-kerne takes both; OCCT is given the faces' angle and SMLib the edges' (each has one angle for both). Every key on deflections has both: the levels (`Lod.edgeAngularDeflection`, our extras' level), the cache's key, `stepconv --edge-angular-deflection`. Faces are judged against the faces' angle.
- **Shells facing into the material:** sources give some (voids' closed shells already facing into the void and then used reversed; closed sheets made solids), and the model takes them as given, so a backend that follows the model's normals (SMLib) meshes them inside out, while OCCT's healing turns them. `orientResult` turns the meshes (a warning naming the shells; `orient: false` opts out), judged by the sign of a closed, consistently wound shell mesh's volume (a solid's first shell positive, the rest negative; not judged where the volume is within the shell's area times the deflection, a face of it is another shell's too, or a later shell's box isn't inside the first's). Then closed shells that are inside out and enclosed by nothing else are turned over (`orientShells`, by the mesh alone). The B-rep and its exports keep the source's orientation.
- **Wireframe curves and points** come in the result (a model's curve items, wire bodies' edges, point items); `tessellateScene` warns, per part, of any no backend delivered.

### Faces that fail to mesh

- **`faceFailures`** judges each face's triangles against its measures: `failed` (no triangles, for a face over d x d), `partly` (short by more than max(3 % of A, d x P)), `excess` (over by more than max(10 % of A, d x P)), `unverified` (no sound area, or over 1e20: `MAX_PLAUSIBLE_AREA`), with A the face's area, d the linear deflection and P the perimeter. A mesh can't legitimately be over its face by d x P, only by its boundary chords cutting past concave edges, so where the judge has the model and A is the area oracle's, the excess allowance is max(10 % of A, 1.5 x B) instead, B the bulge of the face's boundary chords past its edge curves within the surface (`bulge.ts`, `BULGE_FACTOR`; for faces one shell uses, over by more than 10 % but within d x P). A face several shells use (AP209's solids sharing faces) is meshed once in each under its one id and judged against its measures times its uses (`FaceMeasures.uses`).
- **The area oracle in the measures** (`oracle`, default on): where the result has the oracle's area for a face and the backend's measure is unsound or missing, or more than 1 % off it (`ORACLE_DISAGREE`) where the oracle's area is within 1e-3 of it (`ORACLE_REPLACE`), `Part.measures` keeps the oracle's area and perimeter, with a warning per part counting those replaced and `by` saying so (`occt ..., the area oracle's for 2 faces`).
- **Errors** (each a warning instead under a target whose (a) only warns, rendering's): faces meshed short of or over their area ("N faces meshed short of or over their measured area: #ids"), beside the backends' "N faces failed to mesh"; **open edges** from every backend ("N edges along which the meshes of the faces they join don't meet": `openEdges`, the model edges two or more meshed faces use with a polyline segment only one triangle has, vertices matched by exact position; a free edge isn't counted); and **meshes that aren't a closed, oriented manifold** over the model's closed shells whose faces all have triangles (`shellDefects`, `manifold.ts`; `manifold: false` opts out): the mesh welded at exact positions, every mesh edge used exactly twice, once each way, every vertex's triangles one closed fan; topology only, no self-intersection test; degenerate triangles not judged. Its message names the first three bad edges (the model edge each lies on and each face's uses), and the faces it names go on the mesh as `Mesh.defectFaces` (with those edges' segments as `Mesh.defectEdgePositions`) for consumers that mark them. It sees what no other check does: a face meshed as its complement with its area right, or wound against its neighbours.
- Failed faces' outlines (`outlines`): the backend's polylines for a wholly failed face, else the model's (`faceOutlines`).

### The repairs

- **The exact join** (`joinEdges`, `joinResult`; in `tessellateScene` by default, `join: false` opting out, and in `FallbackTessellator` before it judges): along each open edge, each face's own boundary is walked along its loop from its point nearest the edge's start to its point nearest the end, both ways round, every point within the linear deflection of the edge's polyline: the way that gets there. Where every face's walk reaches the end, its points off the polyline by more than `JOIN_SNAP` are moved onto it (where moving would turn a triangle over, all the faces' points stay and the others split at them), its ends within `JOIN_CORNER` (half the deflection) of the edge's ends onto them; then the points of all the faces in order along the edge are the joined edge's: points within `JOIN_SNAP` (1 % of the deflection) made one, each face's boundary segments split at the points it lacks (the triangle on the segment a fan from its third corner), the edge's polylines one. Not joined, said why (`skipped`, and `culprits` naming the face to blame): a face's corner off the edge's end, a boundary leaving the edge, corners too far apart, polylines that don't chain, a split or move that would turn a triangle over. The open-edge error becomes one for the edges left.
- **The seam zip** (`zipFaces`, `zipResult`; in `FallbackTessellator` before the join, on the per-face fallback's composite, `zip: false` opting out): a face taken from the fallback with an edge to the primary's faces the join would leave open is made again along every edge whose polyline its own mesh lacks: along each run of such edges (each shared with one primary face whose mesh has the edge's polyline, or lies within the width of it), its triangles with a boundary segment along the run are dropped and the band between the run's polylines (never moved) and the dropped triangles' inner side is zipped, each step the triangle facing as the face's vertex normals say, the shorter new edge where both do. A ring (two loops, each all open) is zipped between its loops; a face of one loop from its loop's polylines alone, split where farthest from its first point, else at two of its corners (up to `ZIP_SPLIT_CORNERS`, every pair tried, the split whose longest new edge is shortest). Only where every segment of the face's boundary is along a joined edge or within `ZIP_WIDTH` (1) x the deflection of a run, and the result an oriented manifold whose boundary is its edges' polylines; else the face is left as it was, said why. An open edge of three or more faces isn't zipped (an info diagnostic says how far apart its polylines are).
- **The sliver fill** (`fillFaces`, `fillResult`; in `tessellateScene` by default, `fill: false` opting out, and in `FallbackTessellator` after the join, before judging): a face without triangles, of one loop of edges each with a polyline, its rim those polylines chained into a loop, split at its two corners farthest apart (its two points farthest apart where it has fewer than two corners), the two sides within `FILL_WIDTH` (1) x the deflection of each other, or within the face's own tolerance (`faceTolerance`: the largest of the face's, its edges' and their vertices'; `fillTolerance: false` opts out): a strip of triangles between them, wound against its neighbours' use of the rim, kept where its area agrees with the face's exact area. Its points are the rim's, the neighbours' own, so it meets them exactly. Where two consecutive triangles face apart (a fold), the strip is made again taking at each step only a triangle facing as the one before it; a face filled for its tolerance whose sides cross, so that no strip faces one way, is kept folded as a last resort (`Filled.byTolerance`, `Filled.folded`). A warning names the faces filled; the faces-failed error counts those left.

### The fallback (`FallbackTessellator`)

- **The rule** (`FallbackTessellator(primary, fallback)`; `stepconv --fallback`, the viewer's Fallback): each part goes to the primary; where its result, tidied, fails `judgeResult`, the whole part goes to the fallback, and the part keeps the better result, the primary's on a tie. The result names its backend (`TessellationResult.backend`, which the level and the measures' `by` record), with a warning saying what was wrong with the primary's, or an info diagnostic where the fallback's was no better. Both are asked for measures (to judge by), kept only if the request asked. A face a backend's builder leaves out counts as failed.
- **The judge** (`judgeResult`): a result fails where the request threw or timed out (worst), the part has no triangles (next), or else by, in this order, its faces without triangles, short of or over their area (`faceFailures`; unverified not counted), its open edges with the mesh edges and vertices that keep a closed shell's mesh from being an oriented manifold, faces the backend kept with a defect past its own limits (the result's `defects`), and other errors. Two results are compared kind by kind in that order (`compareVerdicts`: a face missing outweighs any number of faces off their area or edges open). A face's area is the area oracle's where it trusts one (the result's `oracle`), else the backend's own measure, which can be as wrong as its mesh.
- **The per-face fallback** (on by default, `perFace: false` the whole-part rule alone): where the primary's joined result fails, its faces meshed wrongly (`badFaces`) and the faces its join named for the edges it couldn't close (`culprits`) are taken from the fallback's joined result where the fallback meshes them right (`composeResults`: their triangles, measures, and the polylines of edges only they use), and the composite zipped, joined, filled and judged. It's kept where better than the primary's and at least as good as the fallback's whole mesh, with a warning per face taken (`face #12 meshed by the fallback backend (smlib), since ...`). A face the primary kept past its limits (`defects`, `pastLimits`) is a candidate too, the fallback's mesh of it taken only where it's matched at every edge once joined, and, with `judgeDeviation` (off by default), within the deflection by the thread's deviation judge (`setDeviationJudge`: cad-geom's `meshDeviationJudge`); else the primary's stays, its defect said.
- **By target** (`TessellationRequest.target`, `tessellateScene`'s `target`; stepconv's default for mesh formats): the choice is triage's instead ("Targets", below). The rules above hold for requests without a target.
- **Wireframe curves and points** the chosen result lacks are taken from the fallback's (the one made for the faces, else asked for them alone), with a warning each; where the fallback meshed all of a part, one warning for the part.
- **Where results are tidied** (`tidier`; `tidyResult`, `tidyJob`, `poolTidier`): each result's zip, join, fill and orientation run on the calling thread by default, or in a pool's workers through a `Tidier` (`poolTidier(pool, module)`; `stepconv` tidies in the primary's pool), the output byte for byte the same either way; where the tidier fails (its worker lost), on the calling thread with a warning. On a large part a tidy takes seconds, which on the thread that dispatches parts holds every worker idle. The join's and the zip's nearest points on a polyline go through a tree of its segments' boxes (`nearest.ts`), the scan's answer exactly.
- **`holds(req)`** is the primary's (tess-cache's `CachedTessellator.holds`), for `order: 'cached'`.

### The area oracle

An area and a perimeter for a face from the model's own geometry alone, independent of every kernel (`area-oracle.ts`: `modelFaceArea`, `trustedArea`, `oracleAreas`, `oracleMeasures`; its geometry through cad-brep's evaluators and `edgeParams`), on planes, cylinders, cones, spheres and tori. The judge and the measures above use it; a worker pool's workers use cad-oracle's instead, which covers swept and free-form faces too.

- **Method:** Green's theorem in the surface's own (u, v): area = oint P(v) du with dP/dv = -\|S_u x S_v\| (plane P = -(v - v0); cylinder -r v; cone -rho \|rho\| / (2 sin a), rho = r + v tan a; sphere -R^2 (sin v - 1); torus -r (R v + r sin v)). Each edge is sampled on its 3D curve between its vertices, each sample mapped to (u, v) in closed form, u unwrapped along the loop, the loops' senses from the model. Trapezoid sums at N, 2N and 4N samples, Richardson-extrapolated; `error` is the difference from the extrapolation from N and 2N, a bound in practice far above the real error. P is zero at a cone's apex and a sphere's north pole, so a loop through either needs no jump term; at a sphere's south pole the jump in u is ambiguous by 2 pi, which changes the sum by exactly 4 pi R^2, so sphere areas are reduced modulo the sphere's. On planes v is measured from the face's first vertex, so small faces far from their plane's origin don't cancel.
- **Trusted** (`trustedArea`): no flags, and `error` within the relative tolerance of the area (`ORACLE_RELATIVE`, 1e-4, at `ORACLE_DENSITY`, 1/8 of the full samples). Flags: `orientation` (the loops' signed sum negative), `sphere-side` (a sphere's area over a hemisphere: the reduction modulo 4 pi R^2 turns reversed loops into the complement, so the smaller side, the likelier face, is all it can trust), `loose` (a face in no shell: its side is Part 42's as its loop runs, which some files write backwards), `minor-winding` (a torus loop winding the minor circle), `no-loops`, `off-surface` (a loop's point farther from the surface than 1e-2 of the loops' size: a file's topology error).
- **Unsupported:** other surfaces (B-splines, swept, offset), degenerate, horn and spindle tori, cones with a zero semi-angle, edges on hyperbolas, parabolas, composite or offset curves, B-spline edges whose vertices run against the curve's sense.
- **Where it can still be wrong** (no flag says so): it trusts the 3D curves, vertices and surface and ignores p-curves; it trusts Part 42's orientation (on a sphere, see `sphere-side`); a B-spline edge's vertex parameters by nearest-point search can pick the wrong branch on a curve that comes back near itself; and it checks an area and a perimeter, not a shape: a mesh of the wrong region with the right area agrees with it.
- **At runtime:** the backends' adapters add the thread's oracle's areas to results with measures (`oracleMeasures`, `TessellationResult.oracle`, each with its error), in the workers beside the meshing, and the caches keep them. The oracle is injected (`setAreaOracle`): a pool's workers use cad-oracle's (`areaOracle`: trusted within 1e-2, `JUDGE_RELATIVE`, a third of the judge's 3 % short limit; coedges without p-curves not projected, so such faces stay unjudged by area), loaded on a worker's first request with measures, the pool's backend version naming it (`AREA_ORACLE_ID`) so cached results miss when it changes; a tessellator on the calling thread uses this one.


### Targets: judging meshes and the fallback (triage)

What follows is backend-neutral: cad-scene judges and chooses among meshes whoever made them, so it applies to kerne-smlib's and kerne-occt's results as much as to tess-kerne's. Its code is here (`targets.ts`, `records.ts`, `fallback.ts`, `tessellate.ts`), with cad-oracle's judge (`judge.ts`, the area oracle) and kerne-cli's `stepconv --target`. What users see of it is its profile, the **target**: rendering, manufacturing or analysis (the viewer's B-Rep Meshing Target pulldown, `stepconv --target`).

#### The rules

- **Triage only selects:** it picks among the meshes the backends deliver and never asks for another meshing; what a backend can do about its own failures (tess-kerne's retries, its point-cap freeze, its repairs of turned triangles) it does inside itself before it reports.
- **Backends are told the true limits:** the profile's deflections, and where a target sets them the smallest angle, the longest edge, elementary faces' stretch cap and shape flips, in each request; a backend that can't aim at a limit (OCCT and SMLib have no longest edge) is only judged by it.
- **A backend reports, it doesn't refuse:** tess-kerne delivers its best manifold mesh of every face it can mesh manifold, with its record; triage decides whether it's used. A face no backend meshes manifold is a hole.
- **A fallback mesh that meets every true limit is used.** The rest of the rules matter only where neither mesh does.

#### The criteria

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

#### The targets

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

#### Choosing a mesh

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

Only the faces the trigger names choose between the two meshes; a face merely warned of under rendering or manufacturing keeps the primary's. The fallback's whole mesh is never taken where the primary has one. Without a target, `FallbackTessellator` uses the rules before targets (`judgeResult`, `compareVerdicts`: "The fallback", above), which the corpus checks still use.

#### What users see

- **Diagnostics** (`tessellateScene`): each face in error an error, each face warned of a warning, its source the face and its message the criteria past their levels with their values and whose mesh it is (`"face #91425: its mesh can't be checked against its area (occt finds its geometry unsound) (occt's mesh; an error under the rendering target's limits, so withheld)"`; a face without triangles names who didn't mesh it); and a warning per part counting the faces withheld and warned of by criterion, (f) and (g) counted there alone unless the face is also warned of or in error for something else. A face the fallback mends has none; the fallback's own warning names the faces it took.
- **The viewer:** an error withholds the face's mesh and opens the problems dialog; a warning keeps the face, reachable later through the About box.
- **`stepconv`**: every mesh output has a target, by default manufacturing for 3MF, rendering for glTF and three.js, none for STEP (`--target` gives one, with `--step-meshes`). A part with a face withheld, or with no mesh, fails the target: the run exits 4 with nothing written, the summary naming the parts; `--exclude-failing` leaves those parts out and writes the rest (exit 0, or 3 with `--strict`), their errors still said. Under manufacturing and analysis a mesh that isn't a closed, oriented manifold fails the same way.
- **Levels and records:** a level records its target and its withheld faces (`Lod.target`, `Lod.withheld`) and answers only that target (`chooseLod`, `exportView`'s `target`). The per-face record behind the classes (`TessellationRequest.records`, `TessellationResult.records`, cad-scene's `records.ts`) is described in [`docs/dev-notes.md`](https://github.com/ncotb/kerne/blob/main/packages/cad-scene/docs/dev-notes.md).

## More

The [kerne README](https://github.com/ncotb/kerne#readme) has the architecture, the tools and the other packages; what each format's importer and exporter does is in its package's README. Notes for working on this package (round trips, the corpus, the decisions behind the rules): [`docs/dev-notes.md`](https://github.com/ncotb/kerne/blob/main/packages/cad-scene/docs/dev-notes.md), in the repository.

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/cad-scene.
