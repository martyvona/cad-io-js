# @ncotb/cad-brep

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

A part's B-rep (curves, surfaces, topology) as one typed buffer: the builder, views, validation and JSON, and a C header for backends and kernels.

## Install

```sh
npm install @ncotb/cad-brep
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Usage

One part's B-rep as one `ArrayBuffer`: the tables and columns of `src/layout.ts`, read in TypeScript as typed arrays, in C or C++ through `include/cad_brep.h` (generated from the layout by `node packages/cad-brep/gen/header.ts`; a test checks it's current). Curves and surfaces are parameterized as ISO 10303-42 defines them, angles in radians; references are row indices; the same rows give the same bytes. The model's rules and the plan around it: [`docs/brep-model.md`](https://github.com/ncotb/kerne/blob/main/docs/brep-model.md).

```ts
import { BrepBuilder, decode, openBrep, validateBrep } from '@ncotb/cad-brep';

// A disc: a plane bounded by a circle, as one face (in millimetres).
const b = new BrepBuilder();  // millimetres
const position = { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] };
const circle = b.addCurve({ kind: 'circle', position, radius: 5, id: 12 });
const v = b.addVertex({ point: [5, 0, 0] });
const edge = b.addEdge({ curve: circle, start: v, end: v, sameSense: true });
const plane = b.addSurface({ kind: 'plane', position });
const face = b.addFace({ surface: plane, sameSense: true, id: 30,
  loops: [{ kind: 'edge', bound: 'outer', sense: true, coedges: [{ edge, orientation: 'forward' }] }] });
b.addItem({ kind: 'face', ref: face });

const d = b.finish();                                // one ArrayBuffer: transfer it, hash it, copy it into WebAssembly
console.log(d.buffer.byteLength, validateBrep(d));  // 1032 []
console.log(d.face.id[0], d.edge.curve[0]);         // 30 0 (the columns, as typed arrays)
console.log(decode.curve(d, 0));                    // { kind: 'circle', position: {...}, radius: 5, id: 12 }
const again = openBrep(d.buffer.slice(0));          // views of a buffer from elsewhere (a worker, a file)
console.log(decode.face(again, 0).loops.length);    // 1
```

A model holds no transforms (one coordinate system: [`docs/brep-model.md`](https://github.com/ncotb/kerne/blob/main/docs/brep-model.md), decisions 28 and 35): an item given to the builder with a `transform` (12 numbers, column-major: the x, y and z columns, then the translation), or of kind `instance` (another item drawn again at its transform), is baked by `finish` into copies of the rows it reaches, kind by kind as [`docs/brep-reference.md`](https://github.com/ncotb/kerne/blob/main/docs/brep-reference.md)'s "Transforms" says (mirrors and even scales exactly; a non-uniform scale or a shear leaves the item out, said in `b.diagnostics`). A row drawn at one transform keeps its id; every copy of a row drawn at several gets a fresh one (from the option `firstFreshId`, by default one above the largest id given), the `copy` table (`decode.copy(d, k)`) saying which source id each copies and through which instances. `transformBrep(d, transform)` bakes a whole model.

`finish` writes the topology in the canonical model's forms ([`docs/brep-reference.md`](https://github.com/ncotb/kerne/blob/main/docs/brep-reference.md)'s "The canonical model", rules 1-12), so consumers see one form for each shape. One rule adds rows: an edge across the junction of a closed curve without a period (a closed B-spline) is split there into two edges at a new vertex, the second with a fresh id in the `copy` table, said in `b.diagnostics`.

Geometry: `curveEvaluator(d, i)` and `surfaceEvaluator(d, i)` give a row's points and derivatives by Part 42's parameterizations (B-splines rational or not), its ranges and periods, and a point's parameters (in closed form for lines, conics and the elementary surfaces, else `nearestParam` / `nearestParams`); `edgeParams` an edge's parameters from start to end; `faceOutlines(d, origin, { linearDeflection, angularDeflection })` its faces' edges as polylines, for faces that fail to mesh. `brepToJson` and `brepFromJson` give every row as JSON and back (the same bytes); `validateBrep` checks the format's rules and Part 42's constraints on values (knot vectors, unit directions, radii, joined loops), as diagnostics; `rowCount(d, table)` counts rows. The builder throws on what would make the buffer unreadable (a reference to a row not yet added, a 2D curve as an edge's), its caller's bugs.

The analysis buffer is a model's companion: what's derived from the model rather than given by its source (measured tolerances, derived parameter ranges, outer loops, adjacency, continuity, surface facts, areas and volumes with their errors, and where each value came from: [cad-heal's dev notes](https://github.com/ncotb/kerne/blob/main/packages/cad-heal/docs/dev-notes.md)), in the tables of `src/analysis-layout.ts`, in the model's column format with its own magic. Its per-entity tables (vertex, edge, coedge, face, surface, shell) are empty or have the model's rows, and it holds the model buffer's SHA-256 (`modelHash(d)`), so an analysis of another model, or of this one before an edit, is refused. `writeAnalysis(rows)` writes one from plain or typed column arrays (a table left out is empty; the same values give the same bytes), `openAnalysis(buffer)` gives its views as `openBrep` does (`a.edge.range`, `analysisRowCount(a, table)`), and `await analysisFor(d, a)` returns it once it's known to be of `d` (else a `BrepFormatError`). C and C++ read it through `include/cad_analysis.h` (`cba_open`, the `cba_` enums), generated by the same script.

## Geometry on exact curves and surfaces

The evaluators and inverses (`src/geometry.ts`) are kerne's TypeScript layer of shape interrogation; the rigorous one, in C++, is [cad-geom](https://github.com/ncotb/kerne/tree/main/packages/cad-geom).

- **Evaluation:** every curve and surface kind by Part 42's parameterizations; B-splines by Piegl and Tiller's basis functions (*The NURBS Book*; not Bernstein form), rational ones through their weights; `normalAt`.
- **Inversion in closed form** (`param`, `params`) for lines, conics and the elementary surfaces, with their second branches (past a cone's apex, inside a spindle torus, a sphere's (u + pi, pi - v)).
- **`nearestParam`:** a point's parameter on a curve without a closed form (B-splines and the rest): 256 samples over the range, then bisection on the derivative of the squared distance around the best 4 sampled minima. Used through the evaluators' `param` by `edgeParams` (a vertex's parameter on its edge's curve, closed curves' periods fixed) and by trimmed curves' trims given as points, so by `faceOutlines` whenever a face fails to mesh, and by cad-scene's area oracle.
- **`nearestParams`:** a point's parameters on a surface: each knot span's control-point box, the spans searched nearest box first (a tree over the boxes past 256 spans), each with a grid of samples (8 a knot span each way on B-splines, at least 24) and Gauss-Newton steps clamped to the ranges from the best 4 local minima, until the next box can't hold anything nearer.
- **`faceOutlines`:** curves subdivided until their chords are within the deflections, p-curves mapped through their surfaces; sampling, no inversion beyond `edgeParams`.

None of these is guaranteed: a sampling stage can miss the global minimum between samples, Newton and bisection can converge to the wrong local minimum or not at all, near-singular systems aren't detected, and everything is ordinary floating point.

## More

The [kerne README](https://github.com/ncotb/kerne#readme) has the architecture, the tools and the other packages; what the model holds, row by row, is [`docs/brep-reference.md`](https://github.com/ncotb/kerne/blob/main/docs/brep-reference.md), why it is as it is [`docs/brep-model.md`](https://github.com/ncotb/kerne/blob/main/docs/brep-model.md). Notes for working on this package (the interrogation's limits, where it's used): [`docs/dev-notes.md`](https://github.com/ncotb/kerne/blob/main/packages/cad-brep/docs/dev-notes.md), in the repository.

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/cad-brep.
