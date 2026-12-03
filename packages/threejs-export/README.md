# @ncotb/threejs-export

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

Scene model to three.js JSON Object Scene format 4, loadable with THREE.ObjectLoader.

## Install

```sh
npm install @ncotb/threejs-export
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Usage

Takes a scene (cad-scene) and its export view (`exportView`), and writes three.js JSON (the Object Scene format 4, which `THREE.ObjectLoader` reads), in chunks so a large model never has to be one string. The output is deterministic: the same scene gives the same bytes. Hidden instances are left out by default; edges, curves and points only where the view has them.

The examples use `assembly.stp`, a STEP assembly; the numbers in their comments are from `as1-oc-214-mat.stp` (kerne's test corpus: [gkv311's OCCT dataset](https://github.com/gkv311/opencascade-dataset)).

```ts
import fs from 'node:fs';
import { exportView, tessellateScene } from '@ncotb/cad-scene';
import { importStep } from '@ncotb/step-import';
import { OcctTessellator } from '@ncotb/kerne-occt';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { threejsChunks } from '@ncotb/threejs-export';

const { scene } = await importStep(fs.readFileSync('assembly.stp'));
const occt = new OcctTessellator();
await occt.init();
const meshing = { linearDeflection: 0.1, angularDeflection: 0.5 };
await tessellateScene(scene, occt, { ...meshing, edges: true });
occt.dispose();

// The export view, computed once for any number of exporters (each part's level at these settings); edges and
// curves only if asked for.
const view = exportView(scene, { ...meshing, edges: true });

// three.js JSON in chunks; THREE.ObjectLoader reads the result.
await pipeline(Readable.from(threejsChunks(scene, view, { name: 'as1', edgeColor: [0.2, 0.2, 0.2] })),
  fs.createWriteStream('assembly.json'));               // or threejsJson(scene, view, opts) for one string
```

Options (`threejsChunks`, `threejsJson`): (`threejsChunks`, `threejsJson`): `name` (the root object's), `doubleSided`, `defaultColor` (faces without a material; sRGB), `edgeColor`, `edgeKinds` (which B-rep edges to write: by default shared and free ones, not seams or degenerate edges), `extras` (our `userData`: source ids, properties, parts and `closed` where the source says whether a part's faces bound solids, scene material indices, face, edge, curve and point sources, and on the root the unit and up axis below it, millimetres and Z; default false); the root is a `Scene` holding the top objects, each turning millimetres and Z up into metres and Y up in its own matrix, as glTF's top nodes do, `keepEmpty` (keep tree nodes with nothing to draw beneath them; default false), `unit` (millimetres per the unit written, default 1000: metres, three.js's convention; any other scales the top objects' turn, which applications take for metres all the same, said in our extras as `fileUnit` so ours read back as written).

## What it writes

- An `Object3D` tree following the assembly, a `Mesh` per placed part, geometries shared by the instances of a part (and look); the root a `Scene` holding the top objects, each turning millimetres and Z up into metres and Y up in its own matrix (no root group of ours).
- `MeshStandardMaterial` (roughness 1, metalness 0), sRGB hex colours, grey 0.8 where a face has no material; single-sided faces by default; black edges, as `LineSegments` and `Points` children (always unlit).
- Hidden instances as `visible: false`; names; with `extras`, STEP ids, properties (the file's too) and per-face ranges in `userData`. Our files from before their up axis (2026-10-24: millimetres, no up) still read back in millimetres.
- Numbers as the shortest text that reads back as the same float32 (`formatFloat32`; `String(x)` is the shortest for doubles only).

## More

The [kerne README](https://github.com/ncotb/kerne#readme) has the architecture, the tools and the other packages; the scene model, `exportView`, placements, frames, units and our extras are [cad-scene's](https://github.com/ncotb/kerne/tree/main/packages/cad-scene).

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/threejs-export.
