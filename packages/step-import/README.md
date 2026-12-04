# @ncotb/step-import

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

STEP importer: a parsed STEP file to the cad-scene model.

## Install

```sh
npm install @ncotb/step-import
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Usage

STEP to a scene. `importStep(input)` reads, binds and extracts (the three layers of `step-parser`), then builds the scene; `sceneFromStep(model, semantics)` does the last step for a model already opened. It returns the scene with the model and semantics it came from, and `partOf`, the part index of each shape representation id. `onProgress` is told each phase as it begins (`reading`, `structure`, `parts`, `assembly`, `healing`), and through `parts` how many of the file's shape representations it has looked at (`done` of `total`): most of a large file's time (a 271 MB file: reading 0.9 s, structure 1 s, parts 12.5 s, assembly under 0.1 s in Node, Apple M4); through `healing`, how many parts are healed, and between those where healing is within a part (`detail`, as cad-heal's `healScene` tells it: `part i of n: <step>`, at least about every second through a slow part).

The examples use `assembly.stp`, a STEP assembly; the numbers in their comments are from `as1-oc-214-mat.stp` (kerne's test corpus: [gkv311's OCCT dataset](https://github.com/gkv311/opencascade-dataset)).

```ts
import fs from 'node:fs';
import { importStep } from '@ncotb/step-import';

const { scene, model, semantics, partOf } = await importStep(fs.readFileSync('assembly.stp'));
for (const d of scene.diagnostics.slice(0, 5)) console.log(d.severity, d.message, d.source?.id);
console.log(partOf.size, 'representations as parts,', semantics.structure.products.length, 'products');   // 5, 9
for (const c of scene.components) console.log(c.name, c.properties);   // { partNumber: 'nut', lifeCycleStage: ... }
```

`heal` (cad-heal's `HealSceneOptions`) heals the parts' models at the end of `importStep`, so every consumer, exports included, sees the healed scene: on with `heal: { heal: true }`, else as cad-heal's `HEAL_BY_DEFAULT` says (on; `heal: { heal: false }` leaves the models as imported); `fixes` turns fixes on or off by name, `progress` is told where healing is; `healer` and `concurrency` heal parts elsewhere at once (a pool's workers, below), the same result byte for byte. `geomModule` gives cad-geom's module (default its `init()`). `healImported(scene, opts)` is that step alone; `sceneFromStep` doesn't heal.

```ts
const { scene } = await importStep(bytes, { heal: { heal: true, fixes: { pcurveMissingOnFreeForm: true } } });
// In a pool's workers, 8 at once (tess-workers' run with cad-heal's healJob):
const pool = new WorkerTessellator({ workers: 8 });   // no backend: it only runs jobs
await pool.init();
const job = { module: import.meta.resolve('@ncotb/cad-heal'), export: 'healJob' };
await importStep(bytes, { heal: { heal: true, concurrency: 8,
  healer: (req, progress) => pool.run(job, req, { onProgress: progress }) } });
pool.dispose();
```

## What it does with files

- **Components** from product definitions, with their name, part number, version and description as properties; **occurrences** from the assembly's usage occurrences (and mapped items), with their placements converted to millimetres. Writers' known placement errors are corrected as OCCT does, with Alibre's exception ([step-parser](https://github.com/ncotb/kerne/tree/main/packages/step-parser#what-it-does-with-files)). Placements among a representation's items that nothing uses are coordinate systems, not transforms (unlike OCCT). A component whose only content is one part reference (a leaf product) becomes a part reference in its parent (cad-scene's `leafParts`); a placed part's STEP ids are its usage occurrence's, its product's, then its shape representation's.
- **Parts** from shape representations with geometry (B-rep solids, shells, surface models, wireframes, tessellated geometry); annotations and 2D drawings are skipped with a note. Each part's geometry is its B-rep model (below), its origin the centre of its vertices' bounding box (of all its points when it has no vertices: control points can lie far off), that box its `brep.vertexBox` (the model's bounding sphere before it's meshed). `Part.closed` is true when every face is in a `CLOSED_SHELL`, false when one is in an `OPEN_SHELL` (or another face set), absent when the file doesn't say (geometric sets, loose faces, tessellated faces without a shell link).
- **Millimetres throughout:** each representation's lengths are scaled by its unit as they're read (the B-rep model, tessellated meshes, origins and boxes, the uncertainty), so part references' and occurrences' transforms go from millimetres to millimetres (the scalings at either end folded into one ratio; a transform between representations of one unit kept to the bit). `Scene.sourceUnit` is the first root product's main shape representation's length unit, else its first part's.
- **The B-rep model:** each B-rep part's geometry and topology parsed into a `cad-brep` buffer, `Part.brep.model`, by the rules of [`docs/brep-model.md`](https://github.com/ncotb/kerne/blob/main/docs/brep-model.md) (angles in radians, placements complete, implicit knots made explicit, p-curves on the uses of edges, STEP ids kept), with diagnostics for what it can't read: what backends mesh (through `step-export`'s `StepTessellator` for those that read STEP) and exporters write. Nothing in the scene refers to the file, which the caller can drop once `importStep` returns. Its diagnostics are the part's, prefixed `B-rep model:`, a repeated one said once with a count. A torus with a negative major radius is read with the radius' absolute value and its faces turned over, as OCCT reads it (SolidWorks and Pro/E write such faces): the same points come from (u + pi, pi - v), a reflection, so the normal points the other way; p-curves on such a torus aren't read. Outlines of faces that fail to mesh (`Brep.outline`) come from the model, whatever the backend.
- **Nested oriented edges:** where an `ORIENTED_EDGE`'s `edge_element` is another `ORIENTED_EDGE` (Part 42's rule wr1 forbids it) and its loop doesn't chain there, the model takes instead the one `EDGE_CURVE` no oriented edge uses that joins the end of the edge before it to the start of the edge after it, in the direction that closes the loop, with a warning naming both; where there's no such edge or several, or the gap is at one vertex, the chain is read as the file gives it. `repairNestedEdges: false` turns this off. Only the reading of a nested oriented edge looks for it, so files without one pay nothing.
- **Tessellated geometry** (AP242's, as the CAx-IF's practice describes it): a representation holding only tessellated items is read as it is, into a level of detail from the file (`from: 'source'`) with no B-rep, so nothing is meshed: tessellated solids, shells and faces (triangle strips and fans included), triangulated surface sets (a face each), with every face's STEP id; the file's normals, else smooth within each face; edges from the file's tessellated edges, else each face's boundary, shared where two faces meet; curve sets, wires and edges as curves, vertices and point sets as points; geometric sets with repositioned items, placed; `closed` for solids and for shells linked to a closed or open shell; AP242 edition 2's accuracy parameters as the level's deflections. A product's tessellation of its B-rep becomes a level of the B-rep's part (paired by its links to the B-rep, else with the product's one B-rep part with faces), its linked faces taking their B-rep face's id: shown at once, replaced by the backend's mesh when meshed, kept if that fails. Curved (`CUBIC_BEZIER_...`) triangles and other items it doesn't read are left out, with a note (the B-rep model holds no tessellated geometry, and nothing keeps the file for a backend to read them from; the corpus has none). A representation counts as tessellated when every item but placements, mapped items and annotations is a tessellated item, and is read only when the reader takes every item it reaches. Triangles with a repeated corner are skipped, bad indices skipped with a warning; a shell's `topological_link` decides `closed`.
- **Materials** from styles: per part when every face resolves to one colour, else per face; boundary colours when nothing else colours a face; context-dependent overrides per instance; invisibility. A part is hidden when every item it draws is invisible (placements among its items aside).
- **Layers**, external references (components whose geometry is in another file).
- **Names**: generic part names (`NONE`, `#123`, blank) take the name of the first product placing the part; blank product names give way to the part number.
- **Diagnostics**: parts with references to instances the file doesn't define get a warning naming them; representations without a length unit are read as millimetres, with a warning.
- **Not read:** annotations (PMI, graphical and semantic), skipped with one info diagnostic for the file naming how many items in which representations; 2D drawings, skipped with a note.

## More

The [kerne README](https://github.com/ncotb/kerne#readme) has the architecture, the tools and the other packages. Notes for working on this package (the test corpus's examples, how we differ from OCCT, the backlog): [`docs/dev-notes.md`](https://github.com/ncotb/kerne/blob/main/packages/step-import/docs/dev-notes.md), in the repository.

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/step-import.
