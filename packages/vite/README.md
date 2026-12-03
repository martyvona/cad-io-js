# @ncotb/vite

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

The Vite setup for apps built on kerne's packages: browser stubs, module workers, no pre-bundling of kerne, precaching of its WebAssembly modules, a licenses.md.

## Install

```sh
npm install @ncotb/vite
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Use

```ts
// vite.config.ts
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { kerne, kerneWorkbox, licenses, VITE_LICENSES } from '@ncotb/vite';

export default defineConfig({
  plugins: [...kerne(), licenses({ app: 'my-app' }), VitePWA({ workbox: { ...kerneWorkbox } })],
  build: { license: { fileName: VITE_LICENSES } },
});
```

`kerne()` stubs `node:fs` and `node:path` for the browser, makes workers modules, keeps kerne's packages out of the dev server's pre-bundling (which breaks how they find their workers and WebAssembly modules) and handles their JSON imports; `kerneWorkbox` precaches the WebAssembly modules for offline use; `licenses()` writes a build's `licenses.md`.

## Documentation

The [kerne README](https://github.com/ncotb/kerne#readme) documents the packages (its "Package APIs" section), the tools and the architecture.

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/vite.
