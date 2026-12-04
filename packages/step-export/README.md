# @ncotb/step-export

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

STEP writer: a part's B-rep model (cad-brep) as Part 42 geometry and topology in Part 21.

## Install

```sh
npm install @ncotb/step-export
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Usage

A part's B-rep model (`cad-brep`) as STEP: `stepPart(model)` writes it as a Part 21 file holding one shape representation of its items, with its context (millimetres, or `{ unit }`'s, radians, the uncertainty), in chunks as they are pulled; `stepPartBytes` as one array; `stepGeometry` gives the instances themselves. It is what a backend that reads STEP (OCCT's STEP route) meshes, and the geometry the STEP exporter writes ([the dev notes](https://github.com/ncotb/kerne/blob/main/packages/step-export/docs/dev-notes.md)). The model's rows keep their source `#` ids; new entities (points, placements, surface curves, loops, units) are numbered after the largest; Part 42's general forms are written (explicit knots, `SURFACE_CURVE` and `SEAM_CURVE` where edges' uses have p-curves, `ADVANCED_FACE` where its rules hold, else `FACE_SURFACE`, `CURVE_BOUNDED_SURFACE` for faces whose edges have no vertices). What the source lacked (an edge's vertex or curve) is written unset, as it had it; what STEP can't hold (tolerances per entity, parameter ranges) is a diagnostic; a baked copy is written as entities of its own. The same model gives the same bytes.

```ts
import { stepPartBytes } from '@ncotb/step-export';

// `d`: a part's model (cad-brep), such as the disc of [cad-brep's README](https://github.com/ncotb/kerne/blob/main/packages/cad-brep/README.md)'s example.
const { data, rootId, diagnostics } = stepPartBytes(d);
console.log(rootId, data.length, diagnostics);  // 31 1187 []
// #12=CIRCLE('',#33,5.);
// #30=ADVANCED_FACE('',(#47),#37,.T.);
// #31=GEOMETRICALLY_BOUNDED_SURFACE_SHAPE_REPRESENTATION('',(#48),#32);
```

`exportStep(scene, opts)` writes a whole scene as a STEP file, what `step-import` reads written back, so a file read, written and read again keeps its tree, names, placements, colours and hidden placements: AP242 (`schema: 'ap214'` for older readers), a product per component and per leaf product, placements as assembly occurrences (`NEXT_ASSEMBLY_USAGE_OCCURRENCE`, its `CONTEXT_DEPENDENT_SHAPE_REPRESENTATION` and an `ITEM_DEFINED_TRANSFORMATION`), each part's B-rep model with its source ids, everything in one length unit (`unit`, millimetres per unit: by default the scene's `sourceUnit`, else millimetres), colours as the CAx-IF practices have them (parts', faces', transparency, per-placement colours and visibility as context-dependent styles, layers, `INVISIBILITY`), external references, the header from the scene's file metadata; parts without a B-rep (from a mesh format, or a STEP file's tessellated geometry) as AP242 tessellated geometry, and with `meshes: true` each B-rep part's mesh beside it. Placements are rigid in STEP: a mirror or a scale is written as its rotation, with a warning. In chunks, deterministic (no time stamp unless given); its diagnostics complete once the chunks are read. Its rules and checks: [the dev notes](https://github.com/ncotb/kerne/blob/main/packages/step-export/docs/dev-notes.md).

```ts
import fs from 'node:fs';
import { exportStep } from '@ncotb/step-export';
import { importStep } from '@ncotb/step-import';

const { scene } = await importStep(new Uint8Array(fs.readFileSync('as1-oc-214-mat.stp')));
const { chunks, diagnostics } = exportStep(scene);  // or { schema: 'ap214' }, { meshes: true } once meshed
fs.writeFileSync('as1.stp', Buffer.concat([...chunks]));
console.log(diagnostics);  // []
```

## More

The [kerne README](https://github.com/ncotb/kerne#readme) has the architecture, the tools and the other packages. Notes for working on this package (why it writes as it does, its checks): [`docs/dev-notes.md`](https://github.com/ncotb/kerne/blob/main/packages/step-export/docs/dev-notes.md), in the repository.

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/step-export.
