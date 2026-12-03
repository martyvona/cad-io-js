# @ncotb/tess-kerne

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

Our own tessellator for kerne's B-rep models (edges meshed once, faces in (u, v) by constrained Delaunay refinement against a metric), as C++ compiled to WebAssembly.

## Install

```sh
npm install @ncotb/tess-kerne
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## WebAssembly

Its WebAssembly module (`dist/tess_kerne.{mjs,wasm}`) is built from the C++ in kerne's `packages/tess-kerne` and `packages/cad-geom` with Eigen's headers (MPL-2.0).

## Documentation

The [kerne README](https://github.com/ncotb/kerne#readme) documents the packages (its "Package APIs" section), the tools and the architecture.

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/tess-kerne.
