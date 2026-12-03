# @ncotb/kerne-smlib

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

SMLib tessellation backend for kerne (B-rep models to meshes with face and edge ids), as WebAssembly.

## Install

```sh
npm install @ncotb/kerne-smlib
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## WebAssembly

Its WebAssembly module (`dist/kerne_smlib.{mjs,wasm}`) holds kerne's wrapper (AGPL-3.0-only) and SMLib, from NVIDIA's usd-brep (Apache-2.0: `LICENSE-SMLib.txt`). Today it wraps SMLib's tessellation; it is to grow into a wrapper of more of SMLib.

## Documentation

The [kerne README](https://github.com/ncotb/kerne#readme) documents the packages (its "Package APIs" section), the tools and the architecture.

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/kerne-smlib.
