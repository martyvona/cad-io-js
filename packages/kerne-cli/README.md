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

## As functions

The two tools (see the kerne README's [Command-Line Tools](https://github.com/ncotb/kerne#command-line-tools), every option and what each format holds), also as functions: `step2json(argv, io)` and `stepconv(argv, io)` take the arguments as the command line has them and the streams to use (`{stdin, stdout, stderr}`), and return the exit code. The `bin/` scripts call them with the process's arguments and streams; tests and other programs can call them with their own.

```ts
import { stepconv, step2json } from '@ncotb/kerne-cli';

const io = { stdin: process.stdin, stdout: process.stdout, stderr: process.stderr };
const code = await stepconv(['assembly.stp', '-o', 'assembly.glb', '--with-edges', '-q'], io);   // 0
await step2json(['-m', 'semantic', 'assembly.stp', '-o', 'assembly.sem.json', '-q'], io);        // 0
```

## More

The [kerne README](https://github.com/ncotb/kerne#readme) documents the tools (its "Command-Line Tools"), the architecture and the other packages; each output format's package documents what it writes.

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/kerne-cli.
