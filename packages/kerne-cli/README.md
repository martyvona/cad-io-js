# @ncotb/kerne-cli

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

Command-line tools: step2json and stepconv.

## Install

```sh
npm install @ncotb/kerne-cli
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Commands

- `stepconv`: STEP to three.js JSON, glTF/GLB, 3MF or STEP (`stepconv model.step -o model.glb`; `stepconv --help`).
- `step2json`: STEP to JSON, lossless or semantic (`step2json model.step`).

## Documentation

The [kerne README](https://github.com/ncotb/kerne#readme) documents the packages (its "Package APIs" section), the tools and the architecture.

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/kerne-cli.
