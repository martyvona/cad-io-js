# @ncotb/gltf-import

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

glTF 2.0 importer: GLB or .gltf (with Draco or meshopt) to the cad-scene model, read with glTF-Transform.

## Install

```sh
npm install @ncotb/gltf-import
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Usage

glTF 2.0 to a scene, read with glTF-Transform: `await importGltf(bytes)` for a GLB, `await importGltf({ json, resources })` for a `.gltf` and the files its buffers name (data URIs need none; one not given is an error). Draco and meshopt are decoded on reading (their decoders imported only for files that use them); in a bundled page, `importGltf(input, { draco: { locateFile: () => wasmUrl } })` tells Draco's decoder where its WebAssembly is (or `wasmBinary`, its bytes), as the viewer's model worker does. It returns the scene and its diagnostics, as `threejs-import` does, through the same `sceneFromTree`.

```ts
import fs from 'node:fs';
import { exportView, viewDifferences } from '@ncotb/cad-scene';
import { glb } from '@ncotb/gltf-export';
import { importGltf } from '@ncotb/gltf-import';

const { scene, diagnostics } = await importGltf(fs.readFileSync('assembly.glb'));
// Our own GLBs read back as written, within the codec's quantization.
const { bytes } = await glb(scene, exportView(scene), { extras: true, hidden: 'extension' });
const back = (await importGltf(bytes)).scene;
console.log(viewDifferences({ scene, view: exportView(scene) }, { scene: back, view: exportView(back) },
  { tolerance: 0.05 }));   // []
```

- **Our files with extras**, beyond what three.js JSON's give: faces by Draco's `_FACE` attribute (Draco reorders triangles); hidden placements written with `KHR_node_visibility` hidden, and those left out (the default) back as hidden where another instance of their component has them, else absent (compare with `viewDifferences`' `skipHidden`); GPU instances (`EXT_mesh_gpu_instancing`) put back in the tree where their extras' `path` says, with their edges, curves and points, the tree nodes the export left empty made again from the names along the path (tree nodes carry their `path` in their extras since 2026-10-29).
- **Other files**, as three.js JSON's: a node of meshes alone a placed part, every other node a component, the scene's nodes the roots, a part shared wherever the file reuses it, its triangle primitives (if more than one) its faces, numbered from 0, each with its material (Onshape writes a primitive per face, so its parts close up for section caps); line strips and loops as segments, triangle strips and fans as triangles; base colour factors converted from linear (glTF's) to sRGB, except Onshape's (`srgbFactorsFrom(generator)`), which are sRGB already; GPU instances a placement per instance; textures ignored (a warning). glTF-Transform's own messages (an optional extension it doesn't know) become diagnostics.

## Notes

- It reads with glTF-Transform 4.5.1's `WebIO` and `ALL_EXTENSIONS`; the draco3dgltf and meshoptimizer decoders are imported only when a file uses them.
- glTF-Transform replaces `asset.generator`, so the generator is read from the file's JSON: that's how Onshape's files are told apart (Onshape writes sRGB in `baseColorFactor`: its GLB's factors equal its STEP's).
- A `.gltf` whose `.bin` isn't given is an error (`files not given: ...`), not an empty scene.
- glTF-Transform's warnings become info diagnostics, its errors warnings.

## More

The [kerne README](https://github.com/ncotb/kerne#readme) has the architecture, the tools and the other packages; the scene model, `exportView`, placements, frames, units and our extras are [cad-scene's](https://github.com/ncotb/kerne/tree/main/packages/cad-scene).

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/gltf-import.
