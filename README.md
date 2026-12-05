<!--
This file is GitHub-flavoured Markdown: GitHub and browser Markdown viewers render it as it is, and `scripts/md2pdf.sh README.md` makes a PDF of it with Typst (see scripts/md2pdf.typ). The PDF gets a title page with a detailed table of contents from the comment that follows the title, and leaves out the short contents list below, which is between the two "typst-...-exclude" comments.
-->

# kerne

<!--raw-typst
#outline()
#pagebreak()
-->

<!--typst-begin-exclude-->
Contents:

* [Introduction](#introduction)
* [Building From Source](#building-from-source)
* [Installing](#installing)
* [Command-Line Tools](#command-line-tools)
* [Viewer](#viewer)
* [Architecture](#architecture)
* [Package APIs](#package-apis)
* [Testing](#testing)
* [Roadmap](#roadmap)
* [Backlog](#backlog)
* [Contributing](#contributing)
* [License](#license)
<!--typst-end-exclude-->


## Introduction

kerne is to be a foundation layer for mechanical CAD: it wraps MCAD kernels (today OCCT and SMLib, beside our own tessellator, tess-kerne) for use in Node.js and, as WebAssembly, in the browser, mediated by its own scene and B-rep data structures. It is the first codebase of [ncotb](https://github.com/ncotb) ("new CAD on the block"): we, and perhaps others, will build new open-source MCAD systems on it as their foundational dependency, possibly with kernels that can be swapped or combined.

Beside being a library with an API, kerne is itself a Swiss army knife for the file formats and kernels it supports, through two entry points with about the same features: the kerne command-line tool, to grow out of today's `stepconv`, and a GUI, to grow out of today's [viewer](#viewer), already named kerne in its package, `kerne-gui`. kerne-gui is usable on its own, and will also expose an extensibility API, so that it can be the foundation of new GUIs.

Today it reads CAD files into memory and converts them. That means [STEP](docs/step_tutorial.md) (ISO 10303-21 files including AP203, AP214 and AP242), glTF/GLB, three.js JSON and 3MF, read into the same scene model. **[Live demo](https://ncotb.github.io/kerne/)**: the [viewer](#viewer), in the browser, on your own STEP, glTF, three.js or 3MF files. Nothing is uploaded; it works offline once loaded. Or open one of the demo models there (click a picture): 

| [![ohmm-ap242.step](test_corpus/demo/ohmm-ap242.png)](https://ncotb.github.io/kerne/?model=demo/ohmm-ap242.step) | [![rpbp-ap242.step](test_corpus/demo/rpbp-ap242.png)](https://ncotb.github.io/kerne/?model=demo/rpbp-ap242.step) |
|:---:|:---:|
| [`ohmm-ap242.step`](https://ncotb.github.io/kerne/?model=demo/ohmm-ap242.step): 71 parts | [`rpbp-ap242.step`](https://ncotb.github.io/kerne/?model=demo/rpbp-ap242.step): 50 parts |

| [![The viewer showing an assembly: the model tree on the left with a part selected, the part's details over the view, and the controls on the right](kerne-vw.jpg)](./kerne-vw.jpg) |
| --- |
| Engine model by Christian Stark. |

In more detail:

- **a STEP parser and writer** in pure TypeScript with no runtime dependencies: lossless, schema-aware, tolerant of real-world files, and fast (about 230 MB/s to index, 140 MB/s to decode);
- **a scene model**: the assembly tree with transforms and instancing, names, part numbers, units, colours and layers, as the file states them and as well as they can be recovered from imperfect files;
- **a B-rep model**: each part's exact geometry (curves, surfaces, topology) in one format-neutral buffer, healed at import, with exact measures of it;
- **tessellation by WebAssembly backends** behind one per-part interface: our own tessellator, tess-kerne (the default), SMLib (NVIDIA's usd-brep, Apache-2.0; the default fallback, for the parts tess-kerne fails) and our own build of OCCT 8.1 (optional), run in a pool of workers with timeouts and an optional cache;
- **exporters** to three.js JSON, glTF/GLB, 3MF and STEP (each part's exact geometry, from its B-rep model, with its meshes beside it as an option), and **importers** of STEP, glTF/GLB, three.js JSON and 3MF: our own files with extras come back as the scene they were written from, other files as their own tree of parts and assemblies;
- **two command-line tools**, `step2json` (STEP to JSON, lossless or semantic) and `stepconv` (STEP to three.js, glTF, 3MF or STEP).

Version 0.4.1, alpha, on npm under `@ncotb` (see [Installing](#installing)), for Node 24.6 or later; a checkout runs the TypeScript sources directly (see [Building From Source](#building-from-source)). A browser-based [viewer](#viewer) shows models in three.js, and more input formats are on the [roadmap](#roadmap).

```sh
stepconv bracket.step -o bracket.glb          # STEP to GLB: tess-kerne, SMLib for what it fails, 0.1 mm, all cores
stepconv assembly.stp -o assembly.3mf --3mf-assembly
step2json -m semantic --instances --pretty part.stp -o part.json
```

```ts
import fs from 'node:fs';
import { exportView, tessellateScene } from '@ncotb/cad-scene';
import { glb } from '@ncotb/gltf-export';
import { importStep } from '@ncotb/step-import';
import { OcctTessellator } from '@ncotb/kerne-occt';

const { scene } = await importStep(fs.readFileSync('bracket.step'));   // the assembly, parts, colours, ...
const occt = new OcctTessellator();
await occt.init();
const { diagnostics } = await tessellateScene(scene, occt);   // the medium profile: 0.1 mm, 15 degrees
occt.dispose();
const { bytes } = await glb(scene, exportView(scene));     // each part's finest level: here, ours
fs.writeFileSync('bracket.glb', bytes);
```

(`npm install @ncotb/step-import @ncotb/cad-scene @ncotb/kerne-occt @ncotb/gltf-export`; in a checkout the workspace resolves the names.)

Each package's README documents it; [`CHANGELOG.md`](CHANGELOG.md) lists the releases; [`docs/step_tutorial.md`](docs/step_tutorial.md) is a tutorial on STEP AP203/214/242 in practice.

## Building From Source

On macOS or Linux (the build scripts are bash; Windows is untested).

### What You Need First

None of these comes with the repository. `source env.sh` (below) checks every one of them and prints the commands to install or update what's missing, for macOS (Homebrew) or Linux (apt or dnf).

| Tool | Version | Needed for |
|---|---|---|
| Node.js | 24.6 or later | everything: the sources run as TypeScript through Node's type stripping (24.6 for `Worker.cpuUsage`, by which `tess-workers` times a request) |
| npm | (with Node) | the workspace and the dev dependencies |
| git | 2.25+ | the fetch scripts |
| curl, unzip | any | the fetch scripts (the NIST corpus packages are zips) |
| CMake | 3.10+ | configuring the OCCT build |
| make | any | building OCCT |
| Emscripten (emsdk) | 6.0.12 exactly, fetched | compiling OCCT, SMLib, our wrappers and our own C++ to WebAssembly; it brings its own clang, so the OCCT build needs no other C++ compiler. Not installed on the system: `scripts/fetch-emsdk.sh` installs the pinned emsdk and Emscripten into `third_party/emsdk/` (about 1.7 GB), which `env.sh` and the build scripts use whatever `emcc` the shell has |
| a C/C++ toolchain for the host (Xcode command-line tools, or gcc) | any | `npm test`, which builds the C++ tests of `cad-geom`, `cad-oracle` and `tess-kerne` to run natively (under AddressSanitizer and UBSan), SMLib's native build (`T=native`), and the optional native test of the `VBernstein` patch (`packages/kerne-occt/occt_overlay/test/table_test.cpp`) |
| python3 with `venv` | 3.8+, optional | extracting the JT, QIF and IGES specifications' text; the `VBernstein` patch's tests |
| Typst | 0.15.1, fetched | `scripts/md2pdf.sh` (PDFs of the Markdown documents); not installed on the system: `scripts/fetch-typst.sh` fetches the official binary and the Typst packages it uses, pinned and checksummed, into `third_party/typst/` (`md2pdf.sh` does so itself on first use) |

The toolchains that make the WebAssembly modules are pinned exactly, so every host builds the same bytes from the same sources (each module's build: `packages/kerne-occt/README.md`, `packages/kerne-smlib/README.md`).

### Steps

```sh
git clone https://github.com/ncotb/kerne.git
cd kerne
source env.sh                        # checks the tools; sets up Emscripten's environment in this shell,
                                     # and puts node_modules/.bin (stepconv, step2json) on PATH
npm install                          # dev dependencies (TypeScript, three, the validators) and the workspace links
third_party/pull.sh                  # OCCT, stepcode, SMLib, Eigen and reference documents, at pinned versions
scripts/fetch-emsdk.sh               # the pinned Emscripten into third_party/emsdk/ (~1.7 GB)
packages/kerne-occt/build-occt.sh     # OCCT's static libraries for WebAssembly (~6-12 minutes, ~850 MB)
packages/kerne-occt/build.sh          # our OCCT wrapper, linked: packages/kerne-occt/dist/kerne_occt.{mjs,wasm}
packages/kerne-occt/build-probe.sh    # (for step_roundtrip.ts, native_route.ts) OCCT's points by id: dist/occt_probe.*
packages/kerne-smlib/build-smlib.sh   # SMLib's static library for WebAssembly (~1.5 minutes; T=native for the host)
packages/kerne-smlib/build.sh         # the SMLib backend, linked: packages/kerne-smlib/dist/kerne_smlib.{mjs,wasm}
packages/cad-geom/build.sh module    # the interrogation core: packages/cad-geom/dist/cad_geom.{mjs,wasm} (test: C++ tests)
packages/tess-kerne/build.sh module  # our tessellator, the default backend: packages/tess-kerne/dist/tess_kerne.{mjs,wasm}
packages/cad-oracle/build.sh module  # exact measures: packages/cad-oracle/dist/cad_oracle.{mjs,wasm} (test: C++ tests)
npm test                             # the C++ test binaries built (if changed), then the package tests
npm run typecheck
```

Every build script does nothing when what it builds is current, its inputs' contents unchanged since it was built (`scripts/check-dist.ts` keeps the records; `FORCE=1` rebuilds), so running them all again after a pull rebuilds only what the pull changed.

Then the tools run as commands: `stepconv model.step -o model.glb`. `npm install` links them into `node_modules/.bin`, which `env.sh` puts on your `PATH` (at its end, so the dev dependencies' tools there, such as `tsc`, don't shadow ones you have installed). Without `env.sh`, run them as `npx stepconv ...` from inside the repository, or as `node packages/kerne-cli/bin/stepconv.ts ...`. The parser, importer, scene and exporters need none of the native builds; only tessellation does (one backend is enough: `stepconv -b occt --fallback none` with OCCT alone, without tess-kerne and SMLib, the defaults otherwise); healing and the exact measures need `cad-geom`'s and `cad-oracle`'s modules.

To run the [corpus checks](docs/testing.md#corpus-checks) (scripts that run the code over 517 real-world STEP files, against OCCT and the output formats' own validators), also fetch the [test corpus](docs/testing.md#the-test-corpus) (about 1.5 GB):

```sh
test_corpus/third_party/pull.sh
```

One of the checks (`cache_check.ts`) tessellates per-part subsets of 30 corpus files instead of whole files. Make those once (a few seconds):

```sh
N=test_corpus/third_party/nist-pmi-models/NIST-PMI-STEP-Files/NIST-PMI-STEP-Files
G=test_corpus/third_party/gkv311-opencascade-dataset/step
for f in $N/*.stp $G/trj2_as1-id-203.stp $G/trj2_as1-tc-214.stp $G/bug21802_as1-oc-214.stp $G/trj7_k1-*-214.stp \
         $G/sp7_04-dx-242.stp $G/bug32049_sp7_10nx_242.stp $G/bug33569.stp; do
  node corpus_checks/make_subsets.ts "$f" test_corpus/subsets/out
done
node corpus_checks/make_subsets.ts $G/Median_cx-fs01_bicycle.stp test_corpus/subsets/out_bike
```

Then run any check, for example `node corpus_checks/writer_corpus.ts`; [`corpus_checks/README.md`](corpus_checks/README.md) describes each one.

**The documents** are GitHub-flavoured Markdown, readable as they are on GitHub and in browser Markdown viewers (such as [markdown-viewer](https://github.com/simov/markdown-viewer), with its MathJax option on). `scripts/md2pdf.sh README.md` (or any other document) makes a PDF with Typst, with no other tools: no pandoc, LaTeX or browser; it fetches Typst, pinned, the first time (`scripts/fetch-typst.sh`). PDFs are made by hand and not committed; nothing builds or publishes them today. Diagrams are SVG images made from Mermaid source kept in the Markdown beside them (`scripts/diagrams.ts`, which says how they're written; `npm run diagrams` renders what's changed, `npm run diagrams -- --watch` as you edit, and the pre-commit hook before each commit), so every viewer shows the same drawing; math is LaTeX (`$...$`, `$$...$$`); how a document is written for the PDF is in `scripts/md2pdf.typ`.

Details: [`third_party/README.md`](third_party/README.md) (the pinned dependencies), [`test_corpus/README.md`](test_corpus/README.md), [`corpus_checks/README.md`](corpus_checks/README.md).

**The OCCT build** (`build-occt.sh`: the toolkits it builds, its flags, our patches to OCCT in `occt_patches/`): [`packages/kerne-occt/README.md`](packages/kerne-occt/README.md#how-it-works).

## Installing

The packages are on npm under the `@ncotb` scope (`@ncotb/step-import`, `@ncotb/cad-scene`, `@ncotb/kerne-cli`, ...). **They are alpha**: no stable API, no compatibility between versions, not yet meant for others to depend on. ES modules only, Node 24.6 or later:

```sh
npm install @ncotb/kerne-cli     # stepconv and step2json
npx stepconv model.step -o model.glb
```

Each package holds its TypeScript sources (`src/`), the JavaScript and declarations compiled from them (`lib/`, with maps back to the sources) and its WebAssembly modules (`dist/`). A browser app bundles them with Vite and [`@ncotb/vite`](packages/vite/README.md), which kerne-gui uses too: it stubs `node:fs` and `node:path`, makes workers modules, keeps kerne's packages out of the dev server's pre-bundling (which breaks how they find their workers and modules), precaches the modules for offline use and writes a build's `licenses.md`. A repository working on kerne alongside its own links a local checkout (`npm link`, or a `file:` dependency): the repository's own `package.json` files point at the sources, so the linked packages run from them with no build.

**Publishing** (rare, apart from the viewer's deployment): `npm run publish-npm` from any machine with the full checkout, the modules built and the corpus, logged in to npm as an `@ncotb` publisher (`npm login`), giving npm's 2FA as it asks. It refuses unless the tree is clean and HEAD is the release's pushed tag (`V<version>`); stages every package (`scripts/npm-stage.ts`: `.npm/packages/`), runs the release check (`npm run npm-check`, `scripts/npm-check.ts`: the packages packed and installed into a scratch project, every export imported in Node, a consumer's TypeScript typechecked against the declarations, the installed `stepconv` and `step2json` run, and a page built with Vite and `@ncotb/vite` meshing a STEP file in a worker pool in headless Chrome), then publishes in dependency order, skipping versions already on npm. `-- --dry-run` does it all with `npm publish --dry-run`.

## Command-Line Tools

`stepconv` converts STEP to three.js JSON, glTF/GLB, 3MF or STEP, meshing B-reps with a backend in a pool of workers through a mesh cache; `step2json` writes a STEP file as JSON, lossless (raw) or semantic (products, placements, units, styles). Both are in [`packages/kerne-cli`](packages/kerne-cli/README.md), which documents every option, what each format holds, and the tools as functions.

```sh
npx stepconv model.step -o model.glb       # in a checkout, or with @ncotb/kerne-cli installed
npx step2json -m semantic model.step -o model.sem.json
```

## Viewer

`kerne-gui` (`packages/kerne-gui`) is kerne's interactive three.js viewer for debugging, prototyping and inspecting models: a single-page web app, usable offline once loaded, live at <https://ncotb.github.io/kerne/>. It opens STEP, glTF, GLB, three.js JSON and 3MF through kerne's own packages, meshing STEP in Web Workers part by part, with an assembly tree, picking and details, section planes, export to every format kerne writes, and an automation interface for scripts.

```sh
npm run viewer -- start              # a dev server in the background (http://localhost:5180/); or npx kerne-gui start
npm run viewer -- open part.glb      # starts it if needed, then opens the file in the default browser
```

Running, the keyboard shortcuts, driving it from links and scripts, recording and replaying, building and deploying, phones and https: [`packages/kerne-gui/README.md`](packages/kerne-gui/README.md).

## Architecture

### Package Dependencies

An npm workspace of 25 packages, in seven groups. Arrows point from a group to the groups it uses; the two diagrams after it open the larger groups, package by package.

<script type="text/x-mermaid">
flowchart TD
  apps["Applications: kerne-cli (step2json, stepconv),<br/>kerne-gui (the viewer), vite (@ncotb/vite)"]
  kin["cad-kinematics"]
  formats["Formats: step-import, step-export,<br/>gltf-import, gltf-export, threejs-import,<br/>threejs-export, 3mf-import, 3mf-export"]
  step["STEP reading: step-parser,<br/>step-schemas, lexical-json"]
  tess["Tessellation: tess-workers, tess-cache,<br/>tess-kerne, kerne-smlib, kerne-occt"]
  geom["Geometry: cad-heal, cad-oracle, cad-geom"]
  model["The data model: cad-scene, cad-brep"]
  apps --> kin & formats & tess & geom
  formats --> step & geom & model
  tess --> geom & model
  geom --> model
</script>

![The packages in seven groups](docs/diagrams/packages.svg)

**The formats and STEP reading.** Every importer makes a scene and every exporter writes one; STEP's read and write the parts' B-rep models too, and `step-import` heals them at the end of an import.

<script type="text/x-mermaid">
flowchart TD
  si["step-import"]
  se["step-export"]
  mesh["gltf-import, gltf-export,<br/>threejs-import, threejs-export,<br/>3mf-import, 3mf-export:<br/>glTF-Transform, fflate"]
  parser["step-parser"]
  schemas["step-schemas"]
  ljson["lexical-json"]
  heal["cad-heal"]
  cgeom["cad-geom"]
  scene["cad-scene"]
  brep["cad-brep"]
  si & se --> parser
  parser --> schemas & ljson
  si --> heal & cgeom
  si & se & mesh --> scene
  si & se --> brep
  scene --> brep
</script>

![The formats and STEP reading](docs/diagrams/formats-and-step-reading.svg)

**Tessellation and geometry.** The applications mesh through a cache and a worker pool, whose workers load the backends' modules and cad-oracle's (tess-workers itself depends on tess-kerne alone); dashed arrows are C++ compiled into a module (cad-geom's library in tess-kerne's and cad-oracle's).

<script type="text/x-mermaid">
flowchart TD
  apps["kerne-cli, kerne-gui"]
  cache["tess-cache"]
  workers["tess-workers"]
  backends["the backends: tess-kerne,<br/>kerne-smlib, kerne-occt"]
  heal["cad-heal"]
  oracle["cad-oracle"]
  cgeom["cad-geom"]
  scene["cad-scene"]
  brep["cad-brep"]
  apps --> cache & workers & backends & heal
  workers --> backends & oracle
  cache & backends --> scene
  heal --> oracle & cgeom & scene & brep
  workers & oracle --> brep
  backends -. "tess-kerne's" .-> cgeom
  oracle -.-> cgeom
  scene --> brep
</script>

![Tessellation and geometry](docs/diagrams/tessellation-and-geometry.svg)

- **`step-parser`:** Layers 1 to 3 of STEP reading, the Part 21 writer and raw JSON. **`step-schemas`:** the EXPRESS dictionaries, generated from stepcode's EXPRESS schemas. **`lexical-json`:** JSON that keeps integers and reals apart.
- **`cad-brep`:** a part's B-rep (curves, surfaces, topology) as one typed buffer, with its builder, views, validation, geometry and JSON, and a C header for backends and kernels ([its README](packages/cad-brep/README.md)); `step-import` builds it. **`step-export`:** a part's B-rep model written as STEP, what OCCT is to mesh from the model.
- **`cad-scene`:** the scene model, the tessellator interface, `tessellateScene`, `exportView`, the mesh helpers, and `sceneFromTree`, the core of the importers of glTF and three.js JSON (and of 3MF files with our extras). **`threejs-import`:** three.js JSON to a scene. **`gltf-import`:** glTF and GLB to a scene. **`3mf-import`:** 3MF to a scene.
- **`kerne-cli`:** `step2json` and `stepconv` (see [Command-Line Tools](#command-line-tools)). **`kerne-gui`:** the interactive viewer (see [Viewer](#viewer)), on the importers, the tessellation packages and three.js. **`vite`** (`@ncotb/vite`): the Vite preset browser apps build with. **`cad-kinematics`:** rigid motions (the exponential and logarithm maps of SO(3) and SE(3), screw interpolation), which the viewer's camera moves along.
- **The tessellation packages:** `tess-workers` runs any backend in a pool of workers with a time limit, `tess-cache` keeps a backend's results (memory, a directory or IndexedDB), and cad-scene's `FallbackTessellator` combines two backends.
- **The backends:** `tess-kerne` is our own tessellator, in C++ as WebAssembly; `kerne-occt` is our build of OCCT 8.1 (`third_party/OCCT`) as WebAssembly; `kerne-smlib` is our C++ wrapper over SMLib (NVIDIA's usd-brep, `third_party/usd-brep`), likewise, building each part's model into SMLib's B-rep.
- **`cad-geom`, `cad-oracle`, `cad-heal`:** shape interrogation in C++ (compiled into `tess-kerne`'s and `cad-oracle`'s modules too, and a module of its own), exact measures, and healing of B-rep models, which `step-import` runs at the end of an import.

- **No runtime dependencies** outside kerne in any package but these: `gltf-export` and `gltf-import` use glTF-Transform (MIT) and the Draco (Apache-2.0) and meshoptimizer (MIT) codecs, and `3mf-export` and `3mf-import` fflate (MIT), and `kerne-gui` three.js, Vite and their plugins.
- **The EXPRESS dictionaries** are generated by `step-schemas`' own EXPRESS parser from the AP203, AP214 and AP242 schemas in stepcode (`third_party/stepcode`, fetched by `third_party/pull.sh`), and committed as JSON (`packages/step-schemas/dict/`). Generating them is a development step (`npm run gen -w @ncotb/step-schemas`, needed only to change them); stepcode is needed neither to build nor to run. The dictionaries themselves are needed at run time, and ship in the `step-schemas` package: Layer 2 (`openModel`) loads the one a file's `FILE_SCHEMA` names, plus AP242 as the fallback for unknown entities, by dynamic JSON imports, so only those are fetched (in a browser, a bundler makes them separate chunks). Everything that binds names needs them: the semantic layer, the importer, `step2json -m semantic` and `stepconv`; Layer 1 (scanning, decoding, the writer, raw JSON) doesn't.
- **`cad-scene` is the hub:** the scene model, the tessellator interface, the tessellation driver and the export view. Importers produce scenes, backends implement its interface, exporters consume scenes; none of them knows the others.
- **Licenses:** everything is AGPL-3.0-only (versions and commits prior to 0.2.0 were Apache-2.0 except where noted) except `kerne-occt`, which keeps OCCT's LGPL-2.1 (with the Open CASCADE exception) isolated in one package (`kerne-smlib` includes Apache-2.0 code, SMLib, which AGPL allows), and the demo models in `test_corpus/demo/` (CC BY-SA 4.0).

### The Data Model: Scenes and B-rep Models

What kerne loads a file into, and what everything else works on, is two data structures in memory, independent of any file format and any kernel:

- **The scene** (`cad-scene`): the assembly tree (components defined once and placed by occurrences with rigid transforms), its parts (each one shape: exact geometry, meshes as levels of detail, or both), materials, layers, per-instance overrides, bounds and file metadata, all in millimetres. Importers produce it, exporters consume it, and `tessellateScene` drives a kernel backend over its parts. [`packages/cad-scene/README.md`](packages/cad-scene/README.md#the-scene-model).
- **The B-rep model** (`cad-brep`): each part's exact geometry, its curves, surfaces and topology parsed at import into one typed buffer, by ISO 10303-42's parameterizations in a canonical form, with each entity's source id; what every kernel backend (tess-kerne, OCCT, SMLib), healing, the exact measures and the STEP writer read, through TypeScript views or a C header. [`packages/cad-brep/README.md`](packages/cad-brep/README.md).

The two meet in a part's `brep`, and in the ids: faces' and edges' ids in the B-rep model are what meshes, colours, measures, picking and diagnostics name them by. Kernels connect through cad-scene's `Tessellator` interface, one request per part carrying its model's bytes; tessellation is the one kernel operation today.

How each format is read into the scene, how its parts are tessellated (the stack of fallback, cache, worker pool and backend, and the meshes' repairs and judging) and how scenes are written: [`packages/cad-scene/README.md`](packages/cad-scene/README.md#files-importing-and-exporting).

## Package APIs

All packages are ES modules with TypeScript types. Matrices are column-major `Float64Array`s (as three.js and glTF). Each is summarized here with a link to its README, which documents its API.

### `step-parser` (Part 21)

The parser in three layers, each usable alone: Layer 1 the file as Part 21 (an index of every instance, instances decoded on demand, the writer, raw JSON, subsets), Layer 2 the file against its schema, Layer 3 what the file means (products, assemblies and placements, units, styles, validation properties). [Its README](packages/step-parser/README.md).

### `step-schemas`

The EXPRESS dictionaries for AP203, AP214 and AP242, generated from stepcode's schemas: entities' attributes in Part 21 order, types, selects and enumerations. [Its README](packages/step-schemas/README.md).

### `lexical-json`

JSON that keeps integers and reals apart by how they are written, as Part 21 does (`5` and `5.0` differ): step-parser's raw JSON, and format-agnostic. [Its README](packages/lexical-json/README.md).

### `cad-brep`

One part's B-rep as one `ArrayBuffer` (curves, surfaces and topology as typed-array tables), its builder, views, validation, geometry and JSON, the analysis buffer beside it, and C headers for native readers. [Its README](packages/cad-brep/README.md).

### `cad-geom`

Shape interrogation on B-rep models in C++ compiled to WebAssembly: curves and surfaces evaluated, bounded, inverted and measured, p-curves projected, and the face queries (classification, nesting, creases) the mesher and the oracle share. [Its README](packages/cad-geom/README.md).

### `cad-oracle`

Exact measures of B-rep models (edge lengths, areas, moments, fluxes, point classification against shells) by integration over the exact geometry: see [`packages/cad-oracle/README.md`](packages/cad-oracle/README.md).

### `cad-kinematics`

Rigid motions: the exponential and logarithm maps of SO(3) and SE(3), and screw interpolation between poses, which the viewer's camera moves along. [Its README](packages/cad-kinematics/README.md).

### `cad-heal`

Healing of B-rep models before anything else sees them: see [packages/cad-heal/README.md](packages/cad-heal/README.md).

### `cad-scene`

The scene model every importer produces and every exporter consumes, the `Tessellator` interface backends implement, `tessellateScene` to drive one over a scene (the meshing profiles, the repairs, faces that fail to mesh), and `exportView` for exporters. [Its README](packages/cad-scene/README.md).

### `step-import`

STEP to a scene (`importStep`): components, occurrences, parts with their B-rep models, AP242 tessellated geometry, materials, layers, names, optionally healed. [Its README](packages/step-import/README.md), with what it does with files.

### `step-export`

A part's B-rep model as STEP (`stepPart`), and a whole scene as a STEP file (`exportStep`): what `step-import` reads, written back. [Its README](packages/step-export/README.md).

### `threejs-import`

three.js JSON (the Object Scene format) to a scene: our files with extras back as they were written, others as their own tree of parts and components. [Its README](packages/threejs-import/README.md).

### `gltf-import`

glTF 2.0 (GLB, or `.gltf` with its buffers) to a scene, through glTF-Transform, Draco and meshopt decoded: our files with extras back as they were written, others as their own tree. [Its README](packages/gltf-import/README.md).

### `3mf-import`

3MF (core, the Materials extension's colours, the Production extension's model parts) to a scene, by our own streaming zip and XML readers: our files with extras back as they were written, others as their build's items and components. [Its README](packages/3mf-import/README.md).

### `tess-kerne`

Our own tessellator, a `Tessellator` in C++ as WebAssembly on `cad-geom`'s interrogation: kerne's default backend. [Its README](packages/tess-kerne/README.md).

### `kerne-occt`, `kerne-smlib`

The backends, each a `Tessellator`: give it one part's model, get back its triangles with the face each came from, edges, wireframe curves and points, and measures. [`kerne-occt`](packages/kerne-occt/README.md) wraps OCCT 8.1 (LGPL-2.1, our build and patches; its native route builds OCCT's shapes from the model, its STEP route reads our written STEP as its oracle); [`kerne-smlib`](packages/kerne-smlib/README.md) wraps SMLib (NVIDIA's usd-brep, Apache-2.0: exact face areas, healed faces meshed again alone, faces meshed apart joined exactly), kerne's default fallback.

### `tess-workers`

Any backend in a pool of workers (`worker_threads` in Node, module Web Workers in browsers): a timeout per request on wall or CPU time, workers replaced after a trap or above a memory limit, results' buffers transferred; the same workers run jobs (cad-heal's healing, cad-scene's tidying). [Its README](packages/tess-workers/README.md).

### `tess-cache`

A `Tessellator` in front of another that keeps its results, keyed by a SHA-256 of the backend's version (with its module's hash), the request and the model: in memory, a directory (Node) or IndexedDB (browsers), compressed, evicted by GreedyDual-Size-Frequency, failures cached but not timeouts. [Its README](packages/tess-cache/README.md).

### `threejs-export`, `gltf-export`, `3mf-export`

Each takes the scene and its export view (`exportView`) and writes one format, in chunks, deterministically: [`threejs-export`](packages/threejs-export/README.md) three.js JSON, [`gltf-export`](packages/gltf-export/README.md) glTF/GLB (Draco or meshopt compression, GPU instancing), [`3mf-export`](packages/3mf-export/README.md) 3MF (an item per placed part or the assembly as components). What each format holds: [`kerne-cli`'s README](packages/kerne-cli/README.md), under `stepconv`.

### `cli` (`kerne-cli`)

The two tools (see [Command-Line Tools](#command-line-tools) and its README), also as functions (`step2json(argv, io)`, `stepconv(argv, io)`). [Its README](packages/kerne-cli/README.md).

### `vite` (`@ncotb/vite`)

The Vite preset a browser app bundles kerne's packages with (see [Installing](#installing)). [Its README](packages/vite/README.md).

## Testing

The package tests (`npm test`, `npm run typecheck`), the browser checks, and the corpus checks that run the code over 517 real-world STEP files against OCCT and each output format's own reader or validator: [`docs/testing.md`](docs/testing.md), with the test corpus.

## Roadmap

Done in 0.1.0: the STEP parser and writer, schema binding and semantic extraction, `step2json`; the scene model and STEP importer; the OCCT backend with workers and caching; the three.js, glTF and 3MF exporters and `stepconv`. Done in 0.2.0: the [viewer](#viewer); levels of detail in the scene model; importers of glTF/GLB, three.js JSON and 3MF, through which the viewer reads every format; AP242 tessellated geometry read as it is; B-rep face measures; leaf products as placed parts, so round trips keep the tree; exports in the input's frame. Done in 0.3.0: the B-rep model ([`packages/cad-brep`](packages/cad-brep/README.md)), each part's curves, surfaces and topology parsed into a format-neutral buffer at import, replacing STEP subsets, read natively by OCCT and SMLib and written back to STEP; millimetres throughout; rigid placements; the canonical model; the SMLib backend and the fallback backend, with the exact join, the per-face fallback and the sliver fill; the area oracle; reproducible WebAssembly modules from pinned toolchains, and Linux. Done in 0.4.0: the project renamed kerne, its packages under `@ncotb/` and published to npm (0.4.1); our own tessellator, tess-kerne, the default backend, with SMLib its fallback; the targets (rendering, manufacturing, analysis) by which meshes are judged.

Next, roughly in order:

1. **Large files in the browser:** reading instance bytes on demand instead of holding the file, 64-bit offsets.
2. **More of STEP:** PMI (semantic and graphical), user-defined attributes, materials, SHUOs, per-curve colours, named coordinate systems.
3. **Our own tessellator, healer and oracle, finished** (`packages/tess-kerne`, `cad-geom`, `cad-heal` and `cad-oracle`, each with its `docs/dev-notes.md`): no failed faces on modern CAD files without the fallback; meshes that meet the manufacturing and analysis targets (well-shaped triangles, not stretched ones, where analysis asks for them); healing that settles what real files still get wrong; exact measures the oracle trusts on every kind of face; and speed on the largest models.
4. **More formats** (the scene and tessellator interface were designed for them), by value:
   - **OCCT BREP** (`.brep`), OCCT documents (`.xbf`) and **FreeCAD** (`.FCStd`, whose `.brp` shapes OCCT reads).

Not planned for now: AP242 XML (`.stpx`); JT (ISO 14306), whose precise geometry is mostly Parasolid's and whose meshes a file may leave out; IGES, used mostly for legacy data whose unconnected trimmed surfaces need high-quality sewing (both in [`docs/file_format_research.md`](docs/file_format_research.md), their specifications in `third_party/`).

## Backlog

Known work not yet scheduled: each package's in its `docs/dev-notes.md` ("Backlog"), the rest (new formats, work across packages, the viewer, the tests, open questions) in [`docs/backlog.md`](docs/backlog.md).

## Contributing

Pull requests are welcome; see [`CONTRIBUTING.md`](CONTRIBUTING.md). Their authors sign the [Contributor License Agreement](CLA.md) once, by a comment on their first pull request, which a GitHub Action (`.github/workflows/cla.yml`) asks for and records.

## License

The GNU Affero General Public License, version 3 only (AGPL-3.0-only, [`LICENSE.txt`](LICENSE.txt), since 0.2.0: versions and commits prior to 0.2.0 were Apache-2.0 except where noted, and remain available under it), except `packages/kerne-occt`, which is LGPL-2.1 with the Open CASCADE exception, as OCCT is ([`packages/kerne-occt/LICENSE.txt`](packages/kerne-occt/LICENSE.txt)), and the demo models in `test_corpus/demo/`, which are Marsette Vona's under CC BY-SA 4.0 ([`test_corpus/demo/LICENSE.txt`](test_corpus/demo/LICENSE.txt); deployed with their license beside them, `content/demo/LICENSE.txt`). The other code we build against keeps its own license: OCCT LGPL-2.1, stepcode BSD-3-Clause, SMLib (usd-brep) Apache-2.0, glTF-Transform and fflate MIT. The code here is written independently, using OCCT as a reference and test oracle only, not translated from it.
