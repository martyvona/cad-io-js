# @ncotb/threejs-import

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

three.js JSON importer: Object Scene format 4 to the cad-scene model.

## Install

```sh
npm install @ncotb/threejs-import
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Usage

three.js JSON (the Object Scene format, as `Object3D.toJSON` and `threejs-export` write it) to a scene. `importThreejs(input)` takes the text, its bytes or the parsed object, and returns the scene and its diagnostics (problems in the file are diagnostics, never throws).

The examples use `assembly.json`, three.js JSON; the numbers in their comments are from `as1-oc-214-mat.stp` (kerne's test corpus: [gkv311's OCCT dataset](https://github.com/gkv311/opencascade-dataset)).

```ts
import fs from 'node:fs';
import { exportView, viewDifferences } from '@ncotb/cad-scene';
import { threejsJson } from '@ncotb/threejs-export';
import { importThreejs } from '@ncotb/threejs-import';

const { scene, diagnostics } = importThreejs(fs.readFileSync('assembly.json'));
// Our own files read back as written: export, import, and nothing drawn differently.
const back = importThreejs(threejsJson(scene, exportView(scene), { extras: true })).scene;
console.log(viewDifferences({ scene, view: exportView(scene) }, { scene: back, view: exportView(back) }));  // []
```

- **Our files with extras** (`--extras`: the `Scene`'s `userData` says millimetres, Z up below each top object's turn; before 2026-11-01, a root group's) come back as the scene they were written from: components by their index, with their names, sources and properties, each placed by its occurrences; parts by theirs, each with one level of detail from the file (`from: 'source'`) holding its faces by STEP face id, its B-rep edges, curves and points, and `closed`; materials by their scene index; and the hidden placements and per-placement colours as overrides (one per placement where it differs from the part's first: `InstanceOverride.ref`). What `exportView` left out (empty nodes) stays out.
- **Other files** keep their own tree: an object holding meshes and nothing else (but its own `edges`, `curves` and `points`) a placed part, its meshes one part, and every other object a component placed once (its name and matrix), its own meshes parts; a part shared wherever the file reuses its geometry and materials, its geometry's groups (if more than one) its faces, numbered from 0, each with its material (a mesh of one group has no face ids); an instanced mesh a placement per instance; lines (segments, strips, loops) and points parts of curves and points, materials as their colour and opacity; the root from metres, Y up, to millimetres, Z up. A child named `edges` of only lines beside one mesh, as our exporters write B-rep edges without extras, is that mesh's edges. Our files with extras written before 2026-10-24 (millimetres, no up axis, no root matrix) are read in millimetres as they are, otherwise as other files are (their extras aren't read). Geometries other than `BufferGeometry` (made from parameters) are skipped, and textures ignored, each with a warning.
- **`cad-scene`'s `sceneFromTree`** does the work from a neutral tree of nodes and meshes (`TreeNode`, `TreeMesh`, `TreeMaterial`), which `gltf-import` uses too; `viewDifferences(a, b, {tolerance, skipHidden})` compares what two scenes' export views draw, placement by placement (paired by name along the path and the centre of what each draws): names, visibility, each triangle's corners in the world with its face id and colour, edges, curves and points, each matched to one within the tolerance.

## More

The [kerne README](https://github.com/ncotb/kerne#readme) has the architecture, the tools and the other packages; the scene model, `exportView`, placements, frames, units and our extras are [cad-scene's](https://github.com/ncotb/kerne/tree/main/packages/cad-scene).

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/threejs-import.
