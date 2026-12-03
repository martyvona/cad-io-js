# @ncotb/3mf-import

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

3MF importer: core, Materials colours and Production model parts to the cad-scene model, read in pieces.

## Install

```sh
npm install @ncotb/3mf-import
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Usage

3MF to a scene: the core specification, the Materials extension's colours (`basematerials`, `colorgroup`, per-triangle properties) and the Production extension's model parts (objects in other `.model` parts of the package, by `p:path`). `import3mf(bytes, { creaseAngle })` returns the scene and its diagnostics, as the other importers do. The package is read by our own zip reader (fflate's streaming inflater) and XML tokenizer, the model part in 1 MB pieces, so a model of hundreds of megabytes of XML (a file of 377 MB, 4.4 M triangles: about 6 s on an Apple M4) is never held as one string; nothing else is needed, and it runs in a worker (no `DOMParser`).

```ts
import fs from 'node:fs';
import { exportView, viewDifferences } from '@ncotb/cad-scene';
import { threemf } from '@ncotb/3mf-export';
import { import3mf } from '@ncotb/3mf-import';

const { scene, diagnostics } = import3mf(fs.readFileSync('assembly.3mf'));
// Our own 3MF with extras read back as written (3MF has no lines; hidden placements kept): no differences, but
// for triangles with two corners at one position, which the exporter drops (4 of 96,566 in one model).
const r = threemf(scene, exportView(scene), { extras: true, hidden: 'keep' });
const back = import3mf(Buffer.concat(r.chunks)).scene;
console.log(viewDifferences({ scene, view: exportView(scene) }, { scene: back, view: exportView(back) },
  { lines: false }));   // [] for a model with no such triangles
```

- **Every file:** a mesh object is a part (`closed` true for `type="model"`, which 3MF requires to be a closed manifold, false for `surface`, unknown otherwise), with one level of detail from the file; a components object a component, placed by its components; the build's items the roots (a components object's a root occurrence, a mesh object's a root part, the item's part number, UUID and metadata its properties); a components object of one mesh object and nothing else is that part placed (`leafParts`). Faces: all of a mesh object's triangles of one colour are one face, numbered from 0, with that colour as its material. Normals are computed, smooth across edges where the triangles' normals differ by less than the crease angle (default 30 degrees, `DEFAULT_CREASE_ANGLE`) and split above it. Units are converted to millimetres; Z stays up. An object's or item's type, part number, Production UUID and metadata become its properties. Textures, beam lattices, slices, displacement and volumetric data are skipped with a warning, as is anything in an unknown namespace; a `requiredextensions` naming one we don't read is warned of and the file read anyway.
- **Our files with extras** (`extras`; `stepconv --extras`): the tree, names, components and their sharing, per-placement colours and hidden placements kept (`--keep-hidden`) come back as the scene was, through `sceneFromTree` (from the `kerne:tree` and `kerne:materials` metadata), and faces by their STEP ids (each object's `kerne:faces` metadata); edges, curves and points don't (3MF has no lines), nor hidden placements left out. With `--3mf-assembly` the components are read as written, with their face ids (but not the parts' measures nor the model's sphere, which only the default form's `kerne:tree` carries). Our files without extras are read as anyone's: with the default build, a flat list of placed parts.

## Notes

- The reader: fflate's streaming `Inflate` (zip64 included) and a streaming XML tokenizer over the decoded text (sticky regexes); no `DOMParser`, so it runs in workers.
- Vertices are read as doubles (Onshape writes more digits than float32 holds); unused objects are dropped; normals with the crease angle are angle-weighted.
- lib3mf (2.5.0) is the test oracle, through 3mf-export's tests: its quirks are in [3mf-export's dev notes](https://github.com/ncotb/kerne/blob/main/packages/3mf-export/docs/dev-notes.md).

## More

The [kerne README](https://github.com/ncotb/kerne#readme) has the architecture, the tools and the other packages; the scene model, `exportView`, placements, frames, units and our extras are [cad-scene's](https://github.com/ncotb/kerne/tree/main/packages/cad-scene).

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/3mf-import.
