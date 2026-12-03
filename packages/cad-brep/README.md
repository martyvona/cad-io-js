# @ncotb/cad-brep

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

A part's B-rep (curves, surfaces, topology) as one typed buffer: the builder, views, validation and JSON, and a C header for backends and kernels.

## Install

```sh
npm install @ncotb/cad-brep
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Documentation

The [kerne README](https://github.com/ncotb/kerne#readme) documents the packages (its "Package APIs" section), the tools and the architecture.

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/cad-brep.
