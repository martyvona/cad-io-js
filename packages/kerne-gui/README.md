# @ncotb/kerne-gui

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

An interactive three.js viewer for debugging and inspecting models: STEP, glTF, three.js JSON and 3MF through kerne's importers.

## Install

```sh
npm install @ncotb/kerne-gui
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## What it is

kerne's GUI: a three.js viewer in the browser for STEP, glTF, three.js JSON and 3MF files, deployed at https://ncotb.github.io/kerne/. Its `kerne-gui` command serves it locally (`kerne-gui start`, `kerne-gui open <file>`, `kerne-gui shot <file>`). It is to become an extensible base for other GUIs; today its internals are not an API.

## Documentation

The [kerne README](https://github.com/ncotb/kerne#readme) documents the packages (its "Package APIs" section), the tools and the architecture.

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/kerne-gui.
