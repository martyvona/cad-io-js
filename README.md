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
* [Installing](#installing)
* [Command-Line Tools](#command-line-tools)
* [Viewer](#viewer)
* [Architecture](#architecture)
* [Package APIs](#package-apis)
* [Test Corpus](#test-corpus)
* [Tests](#tests)
* [Roadmap](#roadmap)
* [Backlog](#backlog)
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
- **tessellation by WebAssembly backends** behind one per-part interface: our own tessellator, tess-kerne (the default, SMLib its fallback), our own build of OCCT 8.1 (robust) and SMLib (NVIDIA's usd-brep, Apache-2.0: half OCCT's size, exact face areas, a quarter of OCCT's triangles; it leaves 0.3% of the corpus's faces unmeshed, and needs about 6 kB of memory a triangle), run in a pool of workers with timeouts and an optional cache;
- **exporters** to three.js JSON, glTF/GLB, 3MF and STEP (each part's exact geometry, from its B-rep model, with its meshes beside it as an option), and **importers** of STEP, glTF/GLB, three.js JSON and 3MF: our own files with extras come back as the scene they were written from, other files as their own tree of parts and assemblies;
- **two command-line tools**, `step2json` (STEP to JSON, lossless or semantic) and `stepconv` (STEP to three.js, glTF or 3MF).

Version 0.4.1, alpha, on npm under `@ncotb` (see [Installing](#installing)), for Node 24.6 or later; a checkout runs the TypeScript sources directly (see [Building From Source](#building-from-source)). A browser-based [viewer](#viewer) shows models in three.js, and more input formats are on the [roadmap](#roadmap).

```sh
stepconv bracket.step -o bracket.glb          # STEP to GLB, OCCT, 0.1 mm, all cores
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

(Until the packages are on npm, code like this runs inside the repository, where the workspace resolves the package names.)

The decisions behind the design and the lessons learned are in [`CLAUDE.md`](CLAUDE.md) and its topic notes in [`docs/`](docs/) (the detailed history is in `CLAUDE.md`'s versions at tags `V0.2.0` and `V0.1.0`); [`CHANGELOG.md`](CHANGELOG.md) lists the releases; [`docs/step_tutorial.md`](docs/step_tutorial.md) is a tutorial on STEP AP203/214/242 in practice.

## Building From Source

On macOS or Linux (the build scripts are bash; Windows is untested).

### What You Need First

None of these comes with the repository. `source env.sh` (below) checks every one of them and prints the commands to install or update what's missing, for macOS (Homebrew) or Linux (apt or dnf).

| Tool | Version | Needed for |
|---|---|---|
| Node.js | 24 or later | everything: the sources run as TypeScript through Node's type stripping |
| npm | (with Node) | the workspace and the dev dependencies |
| git | 2.25+ | the fetch scripts |
| curl, unzip | any | the fetch scripts (the NIST corpus packages are zips) |
| CMake | 3.10+ | configuring the OCCT build |
| make | any | building OCCT |
| Emscripten (emsdk) | 6.0.12 exactly, fetched | compiling OCCT, SMLib, our wrappers and our own C++ to WebAssembly; it brings its own clang, so the OCCT build needs no other C++ compiler. Not installed on the system: `scripts/fetch-emsdk.sh` installs the pinned emsdk and Emscripten into `third_party/emsdk/` (about 1.7 GB), which `env.sh` and the build scripts use whatever `emcc` the shell has |
| a C/C++ toolchain for the host (Xcode command-line tools, or gcc) | any | the optional native test of the `VBernstein` patch (`packages/kerne-occt/occt_overlay/test/table_test.cpp`, which checks a computed table against the one OCCT stores) |
| python3 with `venv` | 3.8+, optional | extracting the JT, QIF and IGES specifications' text; the `VBernstein` patch's tests |
| Typst | 0.15.1, fetched | `scripts/md2pdf.sh` (PDFs of the Markdown documents); not installed on the system: `scripts/fetch-typst.sh` fetches the official binary and the Typst packages it uses, pinned and checksummed, into `third_party/typst/` (`md2pdf.sh` does so itself on first use) |

The toolchains that make the WebAssembly modules are pinned exactly, so every host builds the same bytes from the same sources (each module's build: `packages/kerne-occt/README.md`, `packages/kerne-smlib/README.md`). It needs Node 24.6 or later (`tess-workers` reads a worker's CPU time with `Worker.cpuUsage`). The project was built and tested with Node 26.13 on an M-series Mac, and with Node 24.22 on Debian 13 (x86-64). On Linux without root, Node and CMake run from their official tarballs unpacked anywhere on `PATH`, and Debian's python3 lacks `ensurepip` (package `python3-venv`), so the optional PDF text step is skipped.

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
packages/cad-oracle/build.sh module  # exact measures: packages/cad-oracle/dist/cad_oracle.{mjs,wasm} (test: C++ tests)
npm test                             # the package tests
npm run typecheck
```

Then the tools run as commands: `stepconv model.step -o model.glb`. `npm install` links them into `node_modules/.bin`, which `env.sh` puts on your `PATH` (at its end, so the dev dependencies' tools there, such as `tsc`, don't shadow ones you have installed). Without `env.sh`, run them as `npx stepconv ...` from inside the repository, or as `node packages/kerne-cli/bin/stepconv.ts ...`. The parser, importer, scene and exporters need none of the native builds; only tessellation does (one backend is enough: `stepconv -b occt --fallback none` with OCCT alone, without tess-kerne and SMLib, the defaults otherwise).

To run the [corpus checks](#corpus-checks) (scripts that run the code over 517 real-world STEP files, against OCCT and the output formats' own validators), also fetch the [test corpus](#test-corpus) (about 1.5 GB):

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

**The documents** are GitHub-flavoured Markdown, readable as they are on GitHub and in browser Markdown viewers (such as [markdown-viewer](https://github.com/simov/markdown-viewer), with its Mermaid and MathJax options on). `scripts/md2pdf.sh README.md` (or any other document) makes a PDF with Typst, with no other tools: no pandoc, LaTeX or browser; it fetches Typst, pinned, the first time (`scripts/fetch-typst.sh`). PDFs are made by hand and not committed; nothing builds or publishes them today. Diagrams are Mermaid (` ```mermaid ` blocks), math is LaTeX (`$...$`, `$$...$$`); how a document is written for the PDF is in `scripts/md2pdf.typ`.

Details: [`third_party/README.md`](third_party/README.md) (the pinned dependencies), [`test_corpus/README.md`](test_corpus/README.md), [`corpus_checks/README.md`](corpus_checks/README.md).

**OCCT build notes:** `build-occt.sh` builds only the `TKDESTEP` and `TKMesh` toolkits and their dependencies, with `-Os` (`-O2`, `-O3` and LTO buy no speed), `-fwasm-exceptions` and `-UOCC_CONVERT_SIGNALS` (without it the link produces invalid WebAssembly), into `packages/kerne-occt/build/occt-Os/`. A build directory can't be moved (CMake keeps absolute paths); delete it and build again. The module is 7.2 MB (2.18 MB brotli). An optional patch, `packages/kerne-occt/occt_overlay/`, computes a table OCCT stores and brings it to 1.71 MB brotli; it isn't used (see its README). **Our patches to OCCT:** `build-occt.sh` builds from `packages/kerne-occt/build/occt-src/`, a git worktree of the pinned `third_party/OCCT` checkout that each run resets and patches afresh with `packages/kerne-occt/occt_patches/*.patch` (unified diffs, applied in name order; one that no longer applies stops the build), so `third_party/OCCT` stays as fetched and a changed patch rebuilds only the files it touches. Each patch's header says what it fixes, the evidence, and how it's checked. The backend's version names the patches it was built with (`OCCT 8.1 (3d097a0328) + patches 0001-...`), so caches tell patched builds apart. Today: `0001-brepmesh-cone-seam-pcurves` (a cone whose seam pcurves have the slightest slope was left unmeshed). They aren't reported upstream.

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

An npm workspace of 25 packages. Arrows point from a package to what it uses.

```mermaid
flowchart TD
  cli["cli: step2json, stepconv"]
  viewer["viewer (kerne-gui):<br/>three.js, Vite"]
  imp["step-import, threejs-import,<br/>gltf-import, 3mf-import"]
  sexp["step-export"]
  exp["threejs-export, gltf-export, 3mf-export:<br/>glTF-Transform, fflate"]
  tess["tess-cache, tess-workers, kerne-occt, kerne-smlib:<br/>OCCT 8.1 and SMLib as WebAssembly"]
  scene["cad-scene"]
  brep["cad-brep"]
  parser["step-parser"]
  schemas["step-schemas"]
  ljson["lexical-json"]
  cli & viewer --> imp & sexp & exp & tess
  cli --> parser
  imp & sexp --> parser & brep
  imp & sexp & exp & tess --> scene
  scene --> brep
  parser --> schemas & ljson
```

- **`step-parser`:** Layers 1 to 3 of STEP reading, the Part 21 writer and raw JSON. **`step-schemas`:** the EXPRESS dictionaries, generated from stepcode's EXPRESS schemas. **`lexical-json`:** JSON that keeps integers and reals apart.
- **`cad-brep`:** a part's B-rep (curves, surfaces, topology) as one typed buffer, with its builder, views, validation, geometry and JSON, and a C header for backends and kernels ([its README](packages/cad-brep/README.md)); `step-import` builds it. **`step-export`:** a part's B-rep model written as STEP, what OCCT is to mesh from the model.
- **`cad-scene`:** the scene model, the tessellator interface, `tessellateScene`, `exportView`, the mesh helpers, and `sceneFromTree`, the core of the importers of glTF and three.js JSON (and of 3MF files with our extras). **`threejs-import`:** three.js JSON to a scene. **`gltf-import`:** glTF and GLB to a scene. **`3mf-import`:** 3MF to a scene.
- **`viewer`:** the interactive viewer (see [Viewer](#viewer)), on the importer, the tessellation packages and three.js. **`cad-kinematics`:** rigid motions (the exponential and logarithm maps of SO(3) and SE(3), screw interpolation), which the viewer's camera moves along.
- **The backends:** `kerne-occt` is our build of OCCT 8.1 (`third_party/OCCT`) as WebAssembly; `kerne-smlib` is our C++ wrapper over SMLib (NVIDIA's usd-brep, `third_party/usd-brep`), likewise, building each part's model into SMLib's B-rep.

- **No runtime dependencies** in `step-schemas`, `lexical-json`, `step-parser`, `cad-brep`, `cad-kinematics`, `cad-scene`, `step-import`, `step-export`, `threejs-import`, the tessellation packages and `threejs-export`. `gltf-export` and `gltf-import` use glTF-Transform (MIT) and the Draco (Apache-2.0) and meshoptimizer (MIT) codecs, and `3mf-export` and `3mf-import` fflate (MIT).
- **The EXPRESS dictionaries** are generated by `step-schemas`' own EXPRESS parser from the AP203, AP214 and AP242 schemas in stepcode (`third_party/stepcode`, fetched by `third_party/pull.sh`), and committed as JSON (`packages/step-schemas/dict/`). Generating them is a development step (`npm run gen -w step-schemas`, needed only to change them); stepcode is needed neither to build nor to run. The dictionaries themselves are needed at run time, and ship in the `step-schemas` package: Layer 2 (`openModel`) loads the one a file's `FILE_SCHEMA` names, plus AP242 as the fallback for unknown entities, by dynamic JSON imports, so only those are fetched (in a browser, a bundler makes them separate chunks). Everything that binds names needs them: the semantic layer, the importer, `step2json -m semantic` and `stepconv`; Layer 1 (scanning, decoding, the writer, raw JSON) doesn't.
- **`cad-scene` is the hub:** the scene model, the tessellator interface, the tessellation driver and the export view. Importers produce scenes, backends implement its interface, exporters consume scenes; none of them knows the others.
- **Licenses:** everything is AGPL-3.0-only (versions and commits prior to 0.2.0 were Apache-2.0 except where noted) except `kerne-occt`, which keeps OCCT's LGPL-2.1 (with the Open CASCADE exception) isolated in one package (`kerne-smlib` includes Apache-2.0 code, SMLib, which AGPL allows), and the demo models in `test_corpus/demo/` (CC BY-SA 4.0).

### From a STEP File to a Mesh File

```mermaid
flowchart TD
  file["file.stp or .stpZ"] --> parser["step-parser: Layers 1-3"]
  parser -.-> json["Part 21, raw JSON,<br/>semantic JSON"]
  parser --> scene["step-import: the scene"]
  scene --> tess["tessellateScene:<br/>cache, workers, backend"]
  tess --> meshes["meshes, repaired in memory"]
  meshes --> view["exportView"]
  view --> out["three.js, glTF, 3MF exporters"]
```

1. **Layer 1** (`step-parser`) scans the bytes once into an `InstanceIndex` (ids, byte ranges, types, references, in typed arrays) and decodes an instance only when asked for it. The writer and raw JSON work at this level.
2. **Layer 2** (`openModel`) adds the `FILE_SCHEMA`'s dictionary (and AP242's as the fallback): names, types, reverse references, value checks.
3. **Layer 3** (`extractSemantics`) reads products, occurrences and their placements, units, styles, layers and validation properties; `step2json -m semantic` writes them.
4. **`step-import`** builds the scene: components placed by occurrences, parts (one per shape representation, each with its B-rep model, the geometry and topology parsed into one buffer, and an origin), materials resolved from styles, layers, overrides, names and properties.
5. **`tessellateScene`** sends one request per brep part, carrying its model (millimetres, as the deflection is), through the cache, the STEP writer, the worker pool and a backend (`CachedTessellator`, `StepTessellator`, `WorkerTessellator`, `OcctTessellator` or `SmlibTessellator`, each building the model itself), and gets back meshes: `Float32` positions minus the part's origin, face ranges with STEP face ids, edges, curves and points. It repairs them in memory: degenerate triangles dropped, inside-out shells turned over. It also asks for each face's measures on the exact geometry (OCCT: area, perimeter, and whether the face is sound), keeps them on the part, and judges each face's triangles by them (`faceFailures`). With `outlines: true` (the viewer's choice), faces that fail to mesh (no triangles, too little or too much area, no sound area to judge by) get outlines drawn from the model (`cad-brep`'s `faceOutlines`: their edges along their curves), and a part that fails altogether (an error, a timeout) a mesh of its faces with only their outlines, whatever the backend.
6. **`exportView`** computes the looks (a part and its materials), the triangle groups by material and the instance tree with transforms; the exporters write `.json`, `.glb` or `.gltf` and `.bin`, or `.3mf` (all of it is what `stepconv` runs).

### From glTF, three.js JSON or 3MF to the Scene

```mermaid
flowchart TD
  gltf["file.glb, .gltf and .bin"] --> gi["gltf-import: glTF-Transform,<br/>Draco, meshopt decoded"]
  json["file.json (three.js)"] --> ti["threejs-import"]
  gi --> tree["a neutral tree:<br/>TreeNode, TreeMesh"]
  ti --> tree
  tmf["file.3mf"] --> mi["3mf-import: zip and XML<br/>read in pieces"]
  mi -- "our extras" --> tree
  mi -- "other files" --> scene
  tree --> sft["sceneFromTree (cad-scene)"]
  sft --> scene["the scene: parts with a level<br/>from the file"]
```

Each importer reads its format into a neutral tree of nodes, meshes and materials, and `cad-scene`'s `sceneFromTree` makes the scene from it. With our extras (`--extras`), the scene is the one the file was written from: components, parts, materials, faces by STEP id, edges, hidden placements and per-placement colours, GPU instances put back in the tree. Without them, a node holding meshes and nothing else (but its own `edges`, `curves` and `points`, as our exporters write a placed part) is a placed part, a part reference in its parent's component, its meshes merged into one part (shared where the file reuses them), and every other node is a component, its own meshes parts; a mesh's primitives or groups are its part's faces. glTF's scene and a three.js `Scene` object hold the roots, and our exporters write no root node of their own (the turn to metres and Y up in each top node; with extras, the glTF scene's extras and the three.js `Scene`'s `userData` say what's below it), so a file read, written and read again keeps its tree, and its top nodes their frames, however many times it goes round (the user, 2026-11-01: an export's root frame is the input's, as far as the format allows: glTF and three.js keep metres and Y up, 3MF the source's unit, `Scene.sourceUnit`). Parts get their meshes as a level of detail from the file (`from: 'source'`, with the deflections it was made at where our extras say) and no B-rep, so there is nothing to tessellate, and our extras also bring back each part's unit and its faces' measures (so its faces are judged as they were) and the model's bounding sphere; the viewer, `exportView` and the exporters treat them as they treat a STEP part once it is meshed. 3MF already separates definitions (mesh and components objects) from uses (components and build items), so `3mf-import` builds the scene from them directly, a mesh object a part and a components object a component; only our own files with extras go through `sceneFromTree`, which rebuilds the tree they were written from. `corpus_checks/roundtrip_corpus.ts` takes every corpus file from STEP through each exported form and back, and finds every one drawn the same.

The mesh repairs fix what imperfect files give the backends (shells written inside out, faces that mesh to slivers), so they belong to the scene's meshes rather than to any one exporter: every consumer of `tessellateScene`'s meshes, a viewer included, gets them, each with a diagnostic, and each can be turned off.

### step-parser

The parser's layers and files, and what it does with real files: [`packages/step-parser/README.md`](packages/step-parser/README.md#how-it-works).

### The Data Model: Scenes and B-rep Models

What kerne loads a file into, and what everything else works on, is two data structures in memory, independent of any file format and any kernel:

- **The scene** (`cad-scene`): the assembly tree (components defined once and placed by occurrences with rigid transforms), its parts (each one shape: exact geometry, meshes as levels of detail, or both), materials, layers, per-instance overrides, bounds and file metadata, all in millimetres. Importers produce it, exporters consume it, and `tessellateScene` drives a kernel backend over its parts. [`packages/cad-scene/README.md`](packages/cad-scene/README.md#the-scene-model).
- **The B-rep model** (`cad-brep`): each part's exact geometry, its curves, surfaces and topology parsed at import into one typed buffer, by ISO 10303-42's parameterizations in a canonical form, with each entity's source id; what every kernel backend (tess-kerne, OCCT, SMLib), healing, the exact measures and the STEP writer read, through TypeScript views or a C header. [`packages/cad-brep/README.md`](packages/cad-brep/README.md).

The two meet in a part's `brep`, and in the ids: faces' and edges' ids in the B-rep model are what meshes, colours, measures, picking and diagnostics name them by. Kernels connect through cad-scene's `Tessellator` interface, one request per part carrying its model's bytes; tessellation is the one kernel operation today.

### Tessellation

```mermaid
flowchart TD
  ts["tessellateScene"] -->|"a request per brep part"| fb["FallbackTessellator<br/>(cad-scene, optional)"]
  fb -->|"the primary, then the fallback<br/>if the primary's result fails"| cache["CachedTessellator<br/>(tess-cache), one per backend"]
  cache -->|miss| step["StepTessellator<br/>(step-export: STEP for OCCT's STEP route)"]
  step --> pool["WorkerTessellator<br/>(tess-workers)"]
  pool --> backend["OcctTessellator<br/>or SmlibTessellator, in each worker"]
  backend --> result["TessellationResult"]
```

- **The request** (`TessellationRequest`): the payload's format and data (a part's B-rep model as `cad-brep`; OCCT's STEP route gets it written by `step-export`'s `StepTessellator`), a root id for STEP, the origin, and the deflections, in millimetres as the model is; `tessellateScene` takes the deflections, whether to return edges, and how many requests to keep in flight.
- **The cache** keys each result by a SHA-256 of the backend's name and version (with its module's hash and the STEP writer's version), the request and the payload (the model); its stores are memory, a directory (Node) or IndexedDB (browsers), within a maximum size by GreedyDual-Size-Frequency (0 turns it off), compressed; failures are cached, timeouts not.
- **The worker pool** runs one request per worker (`worker_threads` or Web Workers), terminates a worker whose request runs over the time limit, and replaces a worker after a trap or above 256 MiB; results' buffers are transferred, not copied.
- **The result:** positions, normals, indices, faces (index ranges with STEP face ids), edges (polylines with ids, their kinds (shared, seam, free, degenerate) and dihedral angles), and wireframe curves and points with their ids. Every backend says when its mesh is open along a model edge (an error: the faces' meshes don't meet there), OCCT's by `cad-scene`'s `openEdges` on the result (in `kerne-occt`'s adapter, and in `StepTessellator` for backends reading STEP), SMLib's by its own joining; and, in `tessellateScene`, when its mesh isn't a closed, oriented manifold over the model's closed shells (an error naming the edges and faces: `cad-scene`'s `shellDefects`).
- **The fallback** (`FallbackTessellator`, `stepconv --fallback`, the viewer's Fallback; by default SMLib, for tess-kerne in `stepconv`): a part whose result from the first backend, joined (`joinResult`), fails (`judgeResult`: the request threw or timed out, no triangles, an error diagnostic, a face of the model without triangles, or short or over its area) is meshed by the other, and keeps the better result (`compareVerdicts`, kind by kind: a request that threw, a part without triangles, faces without triangles, faces short of or over their area, open edges, other errors), the primary's on a tie; before that, the faces the first backend meshes wrongly (or a face it leaves an edge open for) are taken from the other where it meshes them right, the rest kept, and that mix joined and kept where better than the first's and as good as the other's whole mesh (`perFace: false` turns it off); the result names its backend (`TessellationResult.backend`), which the part's level and measures record. Results are tidied (zipped, joined, filled, oriented) on the calling thread, or in a pool's workers with a `tidier` (`poolTidier`; `stepconv` tidies in the primary's pool). A face's area is the area oracle's where it trusts one (planes, cylinders, cones, spheres, tori: `TessellationResult.oracle`, which the backends' adapters add to results with measures), else the backend's own measure, since a backend can mesh a face wrongly and measure it as wrongly (OCCT's sphere faces meshed as their complements).

Each layer is itself a `Tessellator`, so they compose, and each can be used alone (a backend on the main thread, a pool without a cache).

How each backend works: [`kerne-occt`](packages/kerne-occt/README.md#how-it-works), [`kerne-smlib`](packages/kerne-smlib/README.md#how-it-works); the fallback, the repairs and the judging of faces: [`cad-scene`](packages/cad-scene/README.md#tessellating-tessellatescene).

tess-kerne's architecture and API: [packages/tess-kerne/README.md](packages/tess-kerne/README.md); how meshes are judged and chosen by target: [cad-scene's README](packages/cad-scene/README.md#targets-judging-meshes-and-the-fallback-triage).

### Exporters

`exportView(scene, {edges, curves, linearDeflection, angularDeflection})` computes what every format needs once: **looks** (a part plus the material of each of its faces, so instances that look alike share one mesh), each look's triangles **grouped** by material, and the **instance tree**. Each exporter then only writes its format, in chunks, so a model's output never has to fit in one string.

A placed part's transform in the tree is the one exporters write as the mesh's node or item transform: the part reference's transform (from the part's coordinates to its component's, both millimetres) times a translation by the mesh's origin. The translation is there because a mesh's positions aren't stored in the part's coordinates as they are, but minus a point near the part (`Mesh.origin`), so that `Float32` keeps its precision for parts modelled far from their coordinate system's origin; adding the origin back in the transform, in double precision, puts the vertices where the part's coordinates have them.

## Package APIs

All packages are ES modules with TypeScript types. Matrices are column-major `Float64Array`s (as three.js and glTF). Packages whose documentation is in their own README are summarized here with a link. The examples below run inside the repository (`node example.ts`), with `assembly.stp` a STEP assembly (they were run on `test_corpus/third_party/gkv311-opencascade-dataset/step/as1-oc-214-mat.stp`, whose numbers the comments show).

### `step-parser` (Part 21)

The parser in three layers, each usable alone: Layer 1 the file as Part 21 (an index of every instance, instances decoded on demand, the writer, raw JSON, subsets), Layer 2 the file against its schema, Layer 3 what the file means (products, assemblies and placements, units, styles, validation properties). [Its README](packages/step-parser/README.md).

### `step-schemas`

The EXPRESS dictionaries for AP203, AP214 and AP242, generated from stepcode's schemas: entities' attributes in Part 21 order, types, selects and enumerations. [Its README](packages/step-schemas/README.md).

### `lexical-json`

JSON that keeps integers and reals apart by how they are written, as Part 21 does (`5` and `5.0` differ): step-parser's raw JSON, and format-agnostic. [Its README](packages/lexical-json/README.md).

### `cad-brep`

One part's B-rep as one `ArrayBuffer` (curves, surfaces and topology as typed-array tables), its builder, views, validation, geometry and JSON, the analysis buffer beside it, and C headers for native readers. [Its README](packages/cad-brep/README.md).

### `cad-geom`

Shape interrogation on B-rep models, C++ compiled to WebAssembly (`packages/cad-geom/build.sh module` builds `dist/cad_geom.{mjs,wasm}`; its design rules are in `packages/cad-geom/docs/dev-notes.md`): every curve kind evaluated to second derivatives, bounded, inverted globally and measured, surfaces at the level their lane has reached. `init()` loads the module (or a host's: `init({glue, wasm})`, as the backends take theirs); a `Geometry` holds one model's buffer, copied in once, and answers each query for a curve or surface row over a batch of parameters or points, results in typed arrays. Statuses and certainties are the contract's names (`STATUS`, `CERTAINTY`, per item as their codes); a row that can't be made says why in `status` rather than throwing. `dispose()` (or `using`) frees the model. `project(curve, surface, lo, hi, tol)` makes a 3D curve's p-curve on a surface, parameterized by the curve's own parameter: in closed form where a table allows (curves on planes, elementary surfaces' iso-lines), else traced and fitted with a 2D B-spline, its `error` measured in 3D between samples (status `ok` promises `error <= tol`), cut at poles, with the other copy where it lies on a seam (`seamTwin`). The face queries (`faceInfo`, `classifyOnFace`, `nestFace`, `selfIntersectFace`, `facePieces`) project the p-curves a model lacks (STEP files without them): each coedge's edge curve over its edge's range, the seam copy its use takes; `projectCoedge` and `evalCoedge` give a coedge's projection (at a tolerance given, `within` a looser one for how far the curve may lie off the surface, as tess-kerne projects) and the p-curve the face queries use, `setProjectMissingPcurves(false)` turns it off (those faces then `noPcurve`). `faceCreases(face, minAngle)` gives a face's C0 creases, for a mesher to meet as constraints: the iso-lines where its surface is only C0 by its form (a B-spline's knots of multiplicity at least its degree, an extrusion's or revolution's profile breaks, a closed surface's seam) and its normals jump by more than `minAngle`, clipped to the face, each piece `{isoU, at, lo, hi, jump}` with whether each end is on the face's boundary (past its loop by one to two (u, v) tolerances) or inside it, where the jump fades (C++: `creases.h`'s `findCreases` over a caller's own classification). C++ only so far: `intersectLine` (`surface.h`), a line against a surface within a tolerance, its crossings proven unique, tangencies and overlaps (a line lying in the surface) reported rather than resolved, for point classification.

```ts
import fs from 'node:fs';
import { Geometry, STATUS } from '@ncotb/cad-geom';

using g = await Geometry.open(fs.readFileSync('packages/cad-brep/test/reference/fixtures/curves-s1.cbr'));
const circle = 5;                                       // a circle of radius 2 in a tilted frame
const { lo, hi } = g.curveInfo(circle);                 // 0, 2 pi (period 2 pi)
const e = g.evalCurve(circle, [0, Math.PI / 2], 1);     // per parameter: the point, then C'
const inv = g.invertCurve(circle, e.values.subarray(0, 3), lo, hi, 1e-9);
inv.params[0], STATUS[inv.statuses[0]!], inv.flags[0];  // 0, 'ok', 1 (on the seam)
g.arcLength(circle, [0, Math.PI], 1e-12).value[0];      // 6.283185307179586
```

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

### `kerne-occt`, `kerne-smlib`

The backends, each a `Tessellator`: give it one part's model, get back its triangles with the face each came from, edges, wireframe curves and points, and measures. [`kerne-occt`](packages/kerne-occt/README.md) wraps OCCT 8.1 (LGPL-2.1, our build and patches; its native route builds OCCT's shapes from the model, its STEP route reads our written STEP as its oracle); [`kerne-smlib`](packages/kerne-smlib/README.md) wraps SMLib (NVIDIA's usd-brep, Apache-2.0: exact face areas, healed faces meshed again alone, faces meshed apart joined exactly), kerne's default fallback. tess-kerne, our own, is the third.

### `tess-workers`

Any backend in a pool of workers (`worker_threads` in Node, module Web Workers in browsers): a timeout per request on wall or CPU time, workers replaced after a trap or above a memory limit, results' buffers transferred; the same workers run jobs (cad-heal's healing, cad-scene's tidying). [Its README](packages/tess-workers/README.md).

### `tess-cache`

A `Tessellator` in front of another that keeps its results, keyed by a SHA-256 of the backend's version (with its module's hash), the request and the model: in memory, a directory (Node) or IndexedDB (browsers), compressed, evicted by GreedyDual-Size-Frequency, failures cached but not timeouts. [Its README](packages/tess-cache/README.md).

### `threejs-export`, `gltf-export`, `3mf-export`

Each takes the scene and its export view (`exportView`) and writes one format, in chunks, deterministically: [`threejs-export`](packages/threejs-export/README.md) three.js JSON, [`gltf-export`](packages/gltf-export/README.md) glTF/GLB (Draco or meshopt compression, GPU instancing), [`3mf-export`](packages/3mf-export/README.md) 3MF (an item per placed part or the assembly as components). What each format holds: [Command-Line Tools](#command-line-tools), under `stepconv`.

### `cli` (`kerne-cli`)

The two tools (see [Command-Line Tools](#command-line-tools) and its README), also as functions (`step2json(argv, io)`, `stepconv(argv, io)`). [Its README](packages/kerne-cli/README.md).

## Test Corpus

517 real-world Part 21 files, 421 MB, 4.9 M instances, listed in `test_corpus/files.txt` and fetched by `test_corpus/third_party/pull.sh` (not in the repository):

| Files | Source |
|---|---|
| 438 | the gkv311 OCCT dataset (https://github.com/gkv311/opencascade-dataset): OCCT's test data plus files from public OCCT bug reports, including the CAx-IF and ProSTEP test rallies' models from many CAD systems (`trj*`, `tr8_*`, `tr9_*`) and the bicycle assembly (`Median_cx-fs01_bicycle.stp`, 25 MB, 802 occurrences) |
| 60 | NIST's MBE PMI models (CTC, FTC, STC, D2MI; AP203 and AP242 editions 1-4) |
| 19 | the test files of `occt-import-js` |

By schema, as each file's `FILE_SCHEMA` names it:

| Application protocol | Schema names in the files | Files | Bound with |
|---|---|---|---|
| AP203 edition 1: Configuration controlled 3D design of mechanical parts and assemblies | `CONFIG_CONTROL_DESIGN`, alone or with CAx-IF modules (`GEOMETRIC_VALIDATION_`<br>`PROPERTIES_MIM`, `SHAPE_APPEARANCE_LAYER_MIM`, `SHAPE_APPEARANCE_LAYERS_`<br>`GROUPS`, `COLORS_AND_LAYERS`) | 62 | `ap203` |
| AP203 edition 1 as extended for the CAx-IF test rounds (by the names: colours and layers, validation properties, associative text) | `CCD_CLA_GVP_AST`, `CCD_CLA_GVP_AST_ASD`, `CCD_CLA_CVP_AST` | 13 | `ap242` (no dictionary) |
| AP203 edition 2: Configuration controlled 3D design of mechanical parts and assemblies | `AP203_CONFIGURATION_`<br>`CONTROLLED_3D_DESIGN_OF_`<br>`MECHANICAL_PARTS_AND_`<br>`ASSEMBLIES_MIM_LF`, `CONFIGURATION_CONTROL_`<br>`3D_DESIGN_ED2_MIM_LF` | 45 | `ap203e2` |
| AP214: Core data for automotive mechanical design processes | `AUTOMOTIVE_DESIGN`, and its conformance classes `AUTOMOTIVE_DESIGN_CC1`, `_CC2`, `_CC02`, `_CC04`, `_CC6` | 345 | `ap214e3` |
| AP242: Managed model-based 3D engineering | `AP242_MANAGED_MODEL_`<br>`BASED_3D_ENGINEERING_`<br>`MIM_LF`: edition 1 (28 files), 2 (5), 3 (9) and 4 (4), by the object identifier | 46 | `ap242` |
| AP209 edition 1: Composite and metallic structural analysis and related design | `STRUCTURAL_ANALYSIS_DESIGN` | 4 | `ap242` (no dictionary) |
| AP227: Plant spatial configuration | `PLANT_SPATIAL_CONFIGURATION` | 1 | `ap242` (no dictionary) |
| A construction history test of the CAx-IF (parametric and procedural models) | `CONSTRUCTION_HISTORY_SCHEMA` | 1 | `ap242` (no dictionary) |
| | | 517 | |

A file whose schema has no dictionary is bound with AP242's, with a diagnostic: geometry, topology, products and presentation are common to all of these, and entities AP242 doesn't know are bound by position. The files include deliberately broken ones (unbalanced quotes, dangling and out-of-range references), files from writers with known quirks, wireframes, surface models, tessellated geometry, voids, external references and files over 50 MB. `test_corpus/subsets/` holds per-part subsets of 30 of them (188 parts), made by `corpus_checks/make_subsets.ts` (see [Steps](#steps)). See [`test_corpus/README.md`](test_corpus/README.md) for versions.

## Tests

- **`npm test`**: the package tests, 719 of them (`node:test`, in each package's `test/`), on small inline fixtures and a few corpus files. Tests that need a built backend or the corpus skip when it's missing; with everything built, they take about 20 s on the M4 and 23 s on the i9-9940X. `node --test` runs the test files at once, one process each, as many as the machine has threads but one, and the tests within a file one after another: a long file holds up the run (as long as its tests take together), so slow work is split across files or put in a worker pool sized to the machine (`tess-workers`' default). Each test may take at most `TEST_TIMEOUT` seconds of wall time (600 by default, 0 for no limit): a test that hangs fails with its name and the run goes on, except one spinning inside a WebAssembly call, which no timer interrupts and which holds its file up until it's killed. Before any test, `scripts/check-dist.ts` checks each built module (the packages' `dist/`, not committed) against the sources it's built from: each build script records a hash of its module's inputs (the tracked files under the paths `check-dist.ts` lists, as they are in the working tree) beside it as `<module>.inputs`, and the run stops, naming the packages to rebuild, if a module has no record or its inputs have changed since (`SKIP_DIST_CHECK=1` runs it anyway). A checkout without a package's build tree (OCCT's or SMLib's) refreshes that module by copying the package's `dist/`, records included, from a checkout whose sources hash the same (`node scripts/check-dist.ts --hash <module>` in each): the modules are reproducible, so the same inputs give the same bytes. The slowest, the native `part_test` and `surface_test` binaries, take about 2 minutes on the M5 Max at a load of about 5.
- **`npm run typecheck`**: `tsc` over the packages (no output; the sources run as they are).
- **Browser checks**, run by hand: `node packages/tess-workers/test/browser-check.ts` and `node packages/tess-cache/test/browser-check.ts` serve the sources and run the pool's and IndexedDB's scenarios in headless Chrome; `node packages/kerne-gui/test/browser-check.ts` runs the viewer on models in each format (see [Viewer](#viewer)).
- **Corpus checks** (`corpus_checks/`, 28 scripts, each with its last output committed as a `.log` beside it): every corpus file through each stage of the pipeline (parsing, writing, raw JSON, binding, semantic extraction, import, tessellation, export, and import back from each exported form), compared with OCCT (through `occt-import-js`) and with each output format's own reader or validator. Below.

The code was also checked by deliberately breaking it (a few dozen planted bugs for each piece of work, one at a time) and confirming the tests fail; the gaps found that way became tests.

### Corpus Checks

Scripts that run kerne against the real-world corpus, each with its committed log: what each checks, how long it takes, and how to run them, alone, several files at once, or as a round sharing one mesh cache, is in [`corpus_checks/README.md`](corpus_checks/README.md). They need the [test corpus](#test-corpus) (and some the backends built; see [Steps](#steps)). The usual form: `node --max-old-space-size=8192 corpus_checks/<check>.ts test_corpus/files.txt 1000` (the list, then the maximum file size in MB); several in a round: `node corpus_checks/round.ts <check> ...`.

## Roadmap

Done in 0.1.0: the STEP parser and writer, schema binding and semantic extraction, `step2json`; the scene model and STEP importer; the OCCT backend with workers and caching; the three.js, glTF and 3MF exporters and `stepconv`. Done in 0.2.0: the [viewer](#viewer); levels of detail in the scene model; importers of glTF/GLB, three.js JSON and 3MF, through which the viewer reads every format; AP242 tessellated geometry read as it is; B-rep face measures; leaf products as placed parts, so round trips keep the tree; exports in the input's frame. Done in 0.3.0: the B-rep model ([`packages/cad-brep`](packages/cad-brep/README.md)), each part's curves, surfaces and topology parsed into a format-neutral buffer at import, replacing STEP subsets, read natively by OCCT and SMLib and written back to STEP; millimetres throughout; rigid placements; the canonical model; the SMLib backend and the fallback backend, with the exact join, the per-face fallback and the sliver fill; the area oracle; reproducible WebAssembly modules from pinned toolchains, and Linux. Done in 0.4.0: the project renamed kerne, its packages under `@ncotb/` and published to npm (0.4.1); our own tessellator, tess-kerne, the default backend, with SMLib its fallback; the targets (rendering, manufacturing, analysis) by which meshes are judged.

Next, roughly in order:

1. **Large files in the browser:** reading instance bytes on demand instead of holding the file, 64-bit offsets.
2. **More of STEP:** PMI (semantic and graphical), user-defined attributes, materials, SHUOs, per-curve colours, named coordinate systems.
3. **Our own tessellator and a full oracle** (`packages/tess-kerne`, `cad-geom`, `cad-heal` and `cad-oracle`, each with its `docs/dev-notes.md`): shape interrogation (inversion, projection to p-curves, fitting, intersection, bounds), analysis and healing, exact lengths, areas and volumes for every kind, then a mesher that meshes each edge once and every face against it.
4. **More formats** (the scene and tessellator interface were designed for them), by value:
   - **OCCT BREP** (`.brep`), OCCT documents (`.xbf`) and **FreeCAD** (`.FCStd`, whose `.brp` shapes OCCT reads).

Not planned for now: AP242 XML (`.stpx`); JT (ISO 14306), whose precise geometry is mostly Parasolid's and whose meshes a file may leave out; IGES, used mostly for legacy data whose unconnected trimmed surfaces need high-quality sewing (both in [`docs/file_format_research.md`](docs/file_format_research.md), their specifications in `third_party/`).

## Backlog

Known work not yet scheduled: each package's in its `docs/dev-notes.md` ("Backlog"), the rest (new formats, work across packages, the viewer, the tests, open questions) in [`docs/backlog.md`](docs/backlog.md).

## Contributing

Pull requests are welcome; see [`CONTRIBUTING.md`](CONTRIBUTING.md). Their authors sign the [Contributor License Agreement](CLA.md) once, by a comment on their first pull request, which a GitHub Action (`.github/workflows/cla.yml`) asks for and records.

## License

The GNU Affero General Public License, version 3 only (AGPL-3.0-only, [`LICENSE.txt`](LICENSE.txt), since 0.2.0: versions and commits prior to 0.2.0 were Apache-2.0 except where noted, and remain available under it), except `packages/kerne-occt`, which is LGPL-2.1 with the Open CASCADE exception, as OCCT is ([`packages/kerne-occt/LICENSE.txt`](packages/kerne-occt/LICENSE.txt)), and the demo models in `test_corpus/demo/`, which are Marsette Vona's under CC BY-SA 4.0 ([`test_corpus/demo/LICENSE.txt`](test_corpus/demo/LICENSE.txt); deployed with their license beside them, `content/demo/LICENSE.txt`). The other code we build against keeps its own license: OCCT LGPL-2.1, stepcode BSD-3-Clause, SMLib (usd-brep) Apache-2.0, glTF-Transform and fflate MIT. The code here is written independently, using OCCT as a reference and test oracle only, not translated from it.
