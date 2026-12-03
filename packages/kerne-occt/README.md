# @ncotb/kerne-occt

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

OCCT tessellation backend for kerne (STEP subsets to meshes with face and edge ids), as WebAssembly.

## Install

```sh
npm install @ncotb/kerne-occt
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## WebAssembly

Its WebAssembly module (`dist/kerne_occt.{mjs,wasm}`) holds kerne's wrapper and Open CASCADE Technology, under LGPL-2.1 with the Open CASCADE exception (`LICENSE.txt`). This package carries the source needed to rebuild and relink the module: the wrapper (`native/`), the patches to OCCT (`occt_patches/`, `occt_overlay/`) and the build scripts (`build-occt.sh`, `build.sh`); OCCT's own source is at https://github.com/Open-Cascade-SAS/OCCT. Today it wraps OCCT's tessellation; it is to grow into a wrapper of more of OCCT.

## Documentation

The [kerne README](https://github.com/ncotb/kerne#readme) documents the packages (its "Package APIs" section), the tools and the architecture.

## License

LGPL-2.1-only with the Open CASCADE exception (`LICENSE.txt`); the rest of kerne is AGPL-3.0-only. Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/kerne-occt.
