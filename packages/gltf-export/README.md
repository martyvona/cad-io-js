# @ncotb/gltf-export

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

Scene model to glTF 2.0 (GLB, or .gltf with a .bin), written with glTF-Transform.

## Install

```sh
npm install @ncotb/gltf-export
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Usage

Takes a scene (cad-scene) and its export view (`exportView`), and writes glTF 2.0 (GLB, or `.gltf` JSON with its buffer), through glTF-Transform, in chunks so a large model never has to be one string. The output is deterministic: the same scene gives the same bytes. Hidden instances are left out by default; edges, curves and points only where the view has them.

The examples use `assembly.stp`, a STEP assembly; the numbers in their comments are from `as1-oc-214-mat.stp` (kerne's test corpus: [gkv311's OCCT dataset](https://github.com/gkv311/opencascade-dataset)).

```ts
import fs from 'node:fs';
import { exportView, tessellateScene } from '@ncotb/cad-scene';
import { importStep } from '@ncotb/step-import';
import { OcctTessellator } from '@ncotb/kerne-occt';
import { glb, gltfDocument } from '@ncotb/gltf-export';

const { scene } = await importStep(fs.readFileSync('assembly.stp'));
const occt = new OcctTessellator();
await occt.init();
const meshing = { linearDeflection: 0.1, angularDeflection: 0.5 };
await tessellateScene(scene, occt, { ...meshing, edges: true });
occt.dispose();

// The export view, computed once for any number of exporters (each part's level at these settings); edges and
// curves only if asked for.
const view = exportView(scene, { ...meshing, edges: true });

// GLB (metres and Y up, as glTF has it), Draco-compressed, with hidden instances kept as KHR_node_visibility; or the
// glTF-Transform document, to process further (merge, ...) before writing it with glTF-Transform's own tools (which
// compress it with the encoder registered: `draco3d.encoder` from draco3dgltf, `meshopt.encoder` from meshoptimizer).
const { bytes, diagnostics } = await glb(scene, view, { hidden: 'extension', unlitLines: true });
fs.writeFileSync('assembly.glb', bytes);
const { document } = await gltfDocument(scene, view, { compression: 'none', extras: true });
console.log(document.getRoot().listMeshes().length, 'glTF meshes');   // 10 (5 of faces, 5 of edges)
```

Options (`glb`, `gltfJson`, `gltfDocument`): (`glb`, `gltfJson`, `gltfDocument`): the same, with `extras` for glTF's `extras`, plus `hidden` (`'omit'`, the default, or `'extension'` for `KHR_node_visibility`), `unlitLines` (`KHR_materials_unlit` on edges, curves and points), `exclude` (leave edges, curves or points out even when the view has them), `compression` (`'draco'`, the default, `'meshopt'` or `'none'`), `dracoPositionBits` (default 14), `instancing` (`EXT_mesh_gpu_instancing`; default false), `keepEmpty` and `unit` (as three.js's: default metres, glTF's convention). A primitive with more faces than `MAX_DRACO_FACES` (65,535) with Draco and extras throws a `GltfError`. The encoders (WebAssembly) are imported when first used. `gltfJson(scene, view, 'model.bin', opts)` gives the JSON and the buffer it names; with `undefined` for the name, the buffer is embedded as base64.

## What it writes

- A node tree following the assembly, a node per placed part, a mesh per look shared across nodes; metres (or `unit`'s, which readers take for metres) and Y up in each top node's matrix (no root node of ours); `pbrMetallicRoughness` (metallic 0, roughness 1), linear base colour, alpha blending; the source's copyright in `asset.copyright`; 16-bit indices up to 65,535 vertices. TRS written back exactly; the GLB packed by our own code.
- Hidden instances left out, or with `hidden: 'extension'` kept with `KHR_node_visibility`. Edges and curves, each behind an option, as `LINES` and `POINTS` child nodes with their own meshes (lit, or unlit with `unlitLines`).
- **Compression** is lossy either way, and a viewer needs the codec's decoder (three.js: `DRACOLoader`, `MeshoptDecoder`). Draco (edgebreaker), the default, quantizes positions to 14 bits over each part mesh's extent (a step of 0.05 mm on a part 785 mm across; `dracoPositionBits` for more), normals to 10 bits, and reorders triangles; edges, curves and points aren't compressed. meshopt (`EXT_meshopt_compression` with `KHR_mesh_quantization`) quantizes positions to 16 bits over each part mesh's extent by our own quantization (edges, curves and points included; the scale and offset in the part's node), normals to 8 bits, and compresses every buffer; it reorders triangles only within each face. With `extras`, faces stay findable for picking: with meshopt and uncompressed as index ranges; with Draco as a `_FACE` uint16 vertex attribute, the index of the vertex's face in the primitive's `extras.faces` (so at most 65,535 faces in one primitive, else a `GltfError`).
- **Instancing** (`instancing`) draws each part placed more than once (with the same colours, and visible or hidden alike) as one node under the root with `EXT_mesh_gpu_instancing`, its placements as per-instance transforms; viewers draw them with one call per mesh. The extension is required, since a viewer without it would draw each such part once, misplaced. Those placements leave the assembly tree, so the tree loses their occurrence names (and assembly nodes left empty, unless `keepEmpty`); with `extras`, the instanced node's `extras.instances` lists each instance's tree path, names and occurrence ids, in instance order. Edges, curves and points of instanced parts, and root parts, stay ordinary nodes, one per placement: three.js's `GLTFLoader` instances only triangles. Meshes are shared between instances either way, so files barely shrink; the gain is in nodes and draw calls.

## More

The [kerne README](https://github.com/ncotb/kerne#readme) has the architecture, the tools and the other packages; the scene model, `exportView`, placements, frames, units and our extras are [cad-scene's](https://github.com/ncotb/kerne/tree/main/packages/cad-scene). Notes for working on this package (glTF-Transform's, the validator's and the codecs' quirks, the backlog): [`docs/dev-notes.md`](https://github.com/ncotb/kerne/blob/main/packages/gltf-export/docs/dev-notes.md), in the repository.

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/gltf-export.
