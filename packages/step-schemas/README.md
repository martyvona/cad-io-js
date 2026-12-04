# @ncotb/step-schemas

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

Schema dictionaries for STEP AP203, AP214 and AP242, generated from EXPRESS.

## Install

```sh
npm install @ncotb/step-schemas
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Usage

`Schema` dictionaries for AP203 (editions 1 and 2), AP214 (edition 3) and AP242, generated from the EXPRESS long forms in stepcode and committed as JSON (`dict/*.json`, 1.1 MB, 143 kB gzipped; see [Package Dependencies](https://github.com/ncotb/kerne#package-dependencies) in the kerne README for when they are needed). Each holds the entities with their attribute slots in Part 21 order (supertypes first, redeclarations and derived attributes applied), the defined types, selects and enumerations: enough to bind a Part 21 instance's values to names and check their types, not the schemas' rules (WHERE clauses aren't checked).

```ts
import { DICTIONARIES, dictionaryForFileSchema, loadSchema } from '@ncotb/step-schemas';

console.log(DICTIONARIES.map((d) => d.id));                  // [ 'ap203', 'ap203e2', 'ap214e3', 'ap242' ]
// A FILE_SCHEMA entry to a dictionary, by the schema's name (case and the object identifier ignored).
const id = dictionaryForFileSchema(['AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'])!;   // 'ap214e3'
const ap214 = await loadSchema(id);                           // a dynamic JSON import: only what's used is loaded

// An entity's attribute slots in Part 21 order, inherited ones first; `derived` slots hold '*' in Part 21.
console.log(ap214.instanceAttributes('ADVANCED_FACE').map((a) => a.name));
// [ 'name', 'bounds', 'face_geometry', 'same_sense' ]
console.log(ap214.ancestors('ADVANCED_FACE'));               // the supertypes from the top down, then itself
// [ 'REPRESENTATION_ITEM', 'TOPOLOGICAL_REPRESENTATION_ITEM', 'FACE', 'GEOMETRIC_REPRESENTATION_ITEM',
//   'FACE_SURFACE', 'ADVANCED_FACE' ]
console.log(ap214.isSubtypeOf('ADVANCED_FACE', 'FACE'), ap214.subtypes('FACE_SURFACE'));   // true [ 'ADVANCED_FACE' ]
console.log([...ap214.enumValues('SI_PREFIX')].slice(0, 4));  // [ 'EXA', 'PETA', 'TERA', 'GIGA' ]
// A complex instance's partial: the slots NAMED_UNIT contributes to (LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(...)).
console.log(ap214.partialAttributes('NAMED_UNIT', ['LENGTH_UNIT', 'NAMED_UNIT', 'SI_UNIT']).map((a) => a.name));
// [ 'dimensions' ]
```

Also `selectLeaves(type)` (the entities and types a SELECT can hold, through nested selects), `entity(name)` and `type(name)` (the raw definitions) and `loadDictionary(id)` (the JSON itself).

## More

The [kerne README](https://github.com/ncotb/kerne#readme) has the architecture, the tools and the other packages. Notes for working on this package (the test corpus's examples, how we differ from OCCT, the backlog): [`docs/dev-notes.md`](https://github.com/ncotb/kerne/blob/main/packages/step-schemas/docs/dev-notes.md), in the repository.

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/step-schemas.
