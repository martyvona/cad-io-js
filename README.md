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

Then run any check, for example `node corpus_checks/writer_corpus.ts`; [Corpus Checks](#corpus-checks) below describes each one with its command line.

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

Both are in `packages/kerne-cli` (npm name `kerne-cli`), as `bin/step2json.ts` and `bin/stepconv.ts`. Both read a file or standard input (`-`), plain or gzipped (`.stpZ`, detected by content), write a summary and the diagnostics to standard error (`stepconv` the counts, then the first 20 errors and warnings, errors first, or with `-v` every one and the notes; `-q` silences it), and exit with 0 on success, 1 for a usage error, 2 when the input can't be read or the output can't be written. Problems in the file are diagnostics, not failures.

### `step2json`: STEP to JSON

```
Usage: step2json [options] <file.stp | file.stpZ | ->

  -o, --output <file>    write here instead of standard output
  -m, --mode <mode>      raw (default): every instance, losslessly
                         semantic: product structure, units, styles, validation properties
      --ndjson           raw mode: one JSON value per line
      --names            raw mode: annotate each record with its attribute names
      --instances        semantic mode: list every product instance with its transform
      --check            semantic mode: check every instance against the schema; adds diagnostics
      --pretty           semantic mode: indent the output
  -q, --quiet            no summary on standard error
  -h, --help             show this help
```

```sh
step2json part.stp -o part.json                       # raw: every instance, losslessly, streamed
step2json --ndjson --names part.stp > part.ndjson      # one instance per line, attribute names added
gunzip -c part.stpZ | step2json - -o part.json         # standard input (gzipped input is also read directly)
step2json -m semantic --instances --check --pretty assembly.stp -o assembly.json
```

**Raw mode** is the lossless form: the header and every instance, attributes in file order, numbers keeping their integer or real form (`5` against `5.0`), references, enumerations, `$` and `*` explicit. It loads back into exactly the parsed model and writes back to equivalent Part 21; the whole corpus round-trips with no differences. Format:

```
{"format":"kerne raw","version":1,"source":"step",
"header":[{"type":"FILE_DESCRIPTION","attrs":[["a test"],"2;1"]}, ...],
"data":[{"instances":[
{"id":1,"type":"CARTESIAN_POINT","attrs":["origin",[0.0,-1.5,1e-7]]},
{"id":3,"type":"AXIS2_PLACEMENT_3D","attrs":["",{"ref":1},{"ref":2},null]},
{"id":10,"parts":[{"type":"LENGTH_UNIT","attrs":[]},{"type":"NAMED_UNIT","attrs":[{"derived":true}]},{"type":"SI_UNIT","attrs":[{"enum":"MILLI"},{"enum":"METRE"}]}]},
...]}]}
```

| Part 21 | JSON |
|---|---|
| real `5.` | `5.0` |
| integer `5` | `5` |
| string | `"x"` (decoded Unicode) |
| `$` | `null` |
| list | `[...]` |
| typed `LENGTH_MEASURE(5.)` | `{"type":"LENGTH_MEASURE","value":5.0}` |
| reference `#12` | `{"ref":12}` |
| list of references | `{"refs":[1,2]}` |
| enumeration `.T.` | `{"enum":"T"}` |
| `*` | `{"derived":true}` |
| binary | `{"bin":"0FF"}` |

It is standard JSON (any parser reads it, though `JSON.parse` merges ints and reals); `lexical-json` reads it keeping the distinction. NDJSON: an envelope line with the header, a `{"data":{...}}` line opening each DATA section, then one instance per line. `--names` adds `"names":[...]` before each record's `"attrs"`; loading ignores it.

**Semantic mode** is what the file means, as standard JSON: `{"format":"kerne semantic","version":1, file, roots, products, occurrences, representations, instances?, styles, validation, diagnostics}`. Products carry part number, name, description, version, life-cycle stage, shape representations and documents; occurrences their placement matrices (16 numbers, column-major, units converted); representations their contexts and units; styles the styled items with colours, transparency, overrides and layers; validation the CAx-IF validation properties in SI units. `--check` binds every instance with value checks and adds what it finds to the diagnostics.

On the largest corpus file (59 MB, 537k instances), raw output takes 1.2 s and semantic 0.4 s.

### `stepconv`: STEP to three.js, glTF, 3MF or STEP

```
Usage: stepconv [options] <file.stp | file.stpZ | -> -o <output>

Formats:
  threejs    .json        three.js JSON Object Scene format 4 (THREE.ObjectLoader)
  glb        .glb         glTF 2.0, binary
  gltf       .gltf        glTF 2.0, JSON with its buffer in a .bin beside it (or embedded: --gltf-embed)
  step       .stp, .step  STEP AP242 (AP214: --step-schema), exact geometry; parts without it tessellated
  3mf        .3mf         3MF core, closed meshes (an item per placed part; colours as basematerials)

Options:
  -o, --output <file>      the output file
  -f, --format <format>    the output format, whatever the extension
  -b, --backend <name>     kerne (our own tessellator, tess-kerne; the default), occt or smlib
      --fallback <name>    the backend for parts the first fails (faces without triangles or wrong by their
                           measures, open edges, errors): occt, smlib, kerne or none (default smlib, kerne for
                           smlib); the part keeps the better mesh (a face missing worst)
      --min-angle <deg>    kerne: the smallest angle its refinement aims for in the triangles, in degrees, 0 to
                           30 (default its own, 10; 0 none)
      --keep-failing       kerne, for debugging: keep the faces it would fail for their mesh (past the deflection,
                           at the point cap, triangles turned against the surface) as meshed, so they're seen and no
                           fallback meshes them; not with --cache
      --coarse, --medium, --fine
                           the meshing profile (default medium), with its deflections:
                             coarse  0.2 mm, 30 deg, edges 15 deg
                             medium  0.1 mm, 15 deg, edges 7.5 deg
                             fine    0.05 mm, 7.5 deg, edges 3.75 deg
  -d, --deflection <mm>    maximum distance between mesh and surface, in millimetres (default the profile's)
      --angular-deflection <deg>
                           maximum angle between adjacent mesh normals, in degrees (default the profile's);
                           OCCT's one angle
      --edge-angular-deflection <deg>
                           maximum turn of an edge's tangent across a chord, in degrees (default the profile's, or
                           half --angular-deflection where that's given); SMLib's one angle
      --unit <mm|cm|m|in|ft>
                           the length unit written (default: STEP and 3MF the source's, else mm; glTF and three.js
                           m, their convention, which other readers assume whatever is written)
      --with-edges         write B-rep edges (not 3MF, which has no lines)
      --with-curves        write wireframe curves and points (not 3MF)
      --unlit-lines        edges, curves and points in a flat colour: glTF with KHR_materials_unlit (three.js
                           lines are always unlit; not 3MF)
      --double-sided       render faces from both sides (not 3MF)
      --keep-hidden        glTF: write hidden instances with KHR_node_visibility; 3MF: as ordinary parts
                           (default: left out); three.js always writes them hidden
      --keep-empty         keep assembly nodes with nothing to draw beneath them (default: left out; not 3MF,
                           which never writes them)
      --extras             our ids for picking and lookup: source ids, properties and face ranges (glTF extras,
                           three.js userData, 3MF metadata); default: left out, as other systems don't read them
      --gltf-compression <draco|meshopt|none>
                           glTF geometry compression (default draco: KHR_draco_mesh_compression, triangles only,
                           lossy; meshopt: EXT_meshopt_compression, every buffer, 16-bit positions)
      --gltf-draco-bits <n>
                           Draco's position quantization, bits over each part mesh's extent (default 14)
      --gltf-instancing    each part placed more than once as one node with EXT_mesh_gpu_instancing (required),
                           out of the assembly tree, losing its occurrence names (edges, curves and points stay
                           a node per placement)
      --gltf-embed         .gltf: the buffer embedded as base64 instead of a .bin beside it (a third bigger)
      --3mf-colorgroup     3MF: colours as the Materials extension's colorgroup (print colours, opaque) instead
                           of basematerials (display colours)
      --3mf-assembly       3MF: one build item, the assembly as components, instead of an item per placed part
      --3mf-surfaces       3MF: meshes that aren't closed manifolds, and parts the source says are open, as
                           surface objects instead of left out
      --step-schema <ap242|ap214>
                           STEP: the schema (default ap242; ap214 for older readers, without tessellated geometry)
      --step-meshes        STEP: B-rep parts meshed, and their meshes written as tessellated geometry beside their
                           exact geometry, for readers that can't mesh it (AP242)
      --heal, --no-heal    heal the parts' B-rep models before anything else reads them (cad-heal), or leave them
                           exactly as imported (default: as imported); what healing changed is
                           in the warnings, a tolerance grown past its limit an error
      --heal-on <fixes>, --heal-off <fixes>
                           these fixes on or off (comma-separated), healing on: strayPole, pcurveMissingOnPlane,
                           pcurveMissingOnElementary, pcurveMissingOnFreeForm, pcurveReparam, pcurveReplace,
                           pcurveEnds, edgeTolerance, vertexTolerance, orientShells, pcurveTight, coincidentEdges,
                           trimOvershoot, vertexOnEdge, vertexSplit, looseSide, poleClose, shortEdgeCollapse (all on
                           by default but shortEdgeCollapse and the pcurveMissing ones, which make a p-curve for
                           every bare use on planes, on cylinders, cones, spheres and tori, and on other surfaces;
                           pcurveMissing: the last two;
                           orientShells turns a solid's shell facing into its material; pcurveTight fits p-curves
                           tightly where the loose projections collapse a face; coincidentEdges merges consecutive
                           edges within their tolerance of each other, removing a face left with no area;
                           trimOvershoot trims two edges crossing near their vertex at the crossing; vertexOnEdge
                           gives two loops of a face meeting at a point a shared vertex there; vertexSplit gives a
                           vertex whose uses meet at points apart a vertex per point; looseSide gives a loose face
                           with one loop on a sphere or torus the side away from its neighbours; poleClose closes a
                           face's loop left open at a pole through the pole; shortEdgeCollapse collapses edges
                           shorter than their tolerance, merging their vertices, removing a face left with none)
      --heal-fit <mm>      the tolerance a p-curve healing makes for a bare use is fitted within, where tighter
                           than its edge's (default 0.0025: as fine as the fine profile meshes)
  -j, --workers <n>        parts tessellated (and healed) at once, each in a worker (default: cores - 1); 0: one at a time
                           on the main thread, without a timeout
      --timeout <s>        per part, in a worker (default 120); 0: none
      --cache <dir>        cache tessellations in this directory
      --cache-size <MB>    the cache's maximum size (default 1024)
      --strict             exit 3 if a part fails to tessellate or is excluded (the output is written all the
                           same)
      --target <name>      rendering, manufacturing, analysis or none: what the meshes are for (cad-scene's README):
                           the target's meshing limits asked of the backends, each face's mesh chosen between the
                           backend's and the fallback's by its levels, a face in error withheld and its part
                           failing the run: exit 4, nothing written (default: 3MF manufacturing, glTF and three.js
                           rendering, STEP none)
      --exclude-failing    with a target, the parts with a face in error (or that failed to tessellate) left out
                           and the rest written, their errors still said
      --describe-target <name>
                           print the target's levels, each criterion's true limit, its meshing limits and when
                           the fallback is asked; exit
  -v, --verbose            the summary lists every error, warning and note, not the first 20 errors and warnings
  -q, --quiet              no summary on standard error
  -h, --help               show this help
```

```sh
stepconv motor.step -o motor.glb                                        # OCCT, medium, faces only, Draco
stepconv --coarse motor.step -o motor.glb                               # fewer triangles (0.2 mm, 30 degrees)
stepconv --fine -d 0.02 part.stp -o part.glb                            # fine's angle, a 0.02 mm distance
stepconv motor.step -o motor.glb --gltf-compression meshopt --extras    # meshopt, with ids for picking
stepconv motor.step -o motor.glb --gltf-instancing                      # repeated parts as GPU instances
stepconv motor.step -o motor.json --with-edges --with-curves            # three.js with B-rep edges and wireframes
stepconv motor.step -o motor.gltf --with-edges --unlit-lines            # motor.gltf + motor.bin
stepconv motor.step -o motor.3mf --3mf-assembly --3mf-colorgroup        # one item, components following the tree
stepconv -b occt -d 0.05 --angular-deflection 15 part.stp -o part.glb   # OCCT, finer
stepconv --cache ~/.cache/kerne big.stp -o big.glb                  # a second run reads the meshes from the cache
cat part.stp | stepconv - -f glb -o - > part.glb                        # standard input to standard output
stepconv --strict part.stp -o part.glb || echo "some part failed"       # exit 3 if a part has no mesh
stepconv part.stp -o part.3mf --exclude-failing                         # parts failing manufacturing left out
stepconv part.stp -o part.glb --target none                             # no target: meshes as the backends give
```

The summary, for example:

```
1 parts (1 of 1 brep parts tessellated), 1 placed; 5628 triangles; 0.1 MB written
import 0.0 s, tessellation 0.5 s (medium: 0.1 mm, 15 deg), export 0.0 s
0 errors, 0 warnings, 1 notes
```

What each format holds:

| | three.js JSON | glTF / GLB | 3MF |
|---|---|---|---|
| Tree | an `Object3D` tree following the assembly; a `Mesh` per placed part | a node tree following the assembly; a node per placed part (with `--gltf-instancing`, a node per repeated part, under the root) | by default a build item per placed part at its world transform (slicers may rearrange them), the instance path as its part number; `--3mf-assembly`: one item, nested component objects |
| Sharing | geometries shared by the instances of a part (and look) | a mesh per look, shared across nodes | a mesh object per look |
| Units, axes | metres (or `--unit`'s, which readers take for metres) and Y up, in each top object's matrix (a `Scene` holds them; no root group of ours) | metres (or `--unit`'s, likewise) and Y up, in each top node's matrix (no root node of ours) | the source's unit where 3MF has a name for it (`unit="inch"`), else millimetres, or `--unit`'s |
| Colours | `MeshStandardMaterial`, sRGB | `pbrMetallicRoughness`, linear base colour, alpha blending | `basematerials` with alpha; `--3mf-colorgroup` the Materials extension (opaque) |
| Metadata | names; with `--extras`, STEP ids, properties (the file's too), per-face ranges in `userData` | names; the source's copyright in `asset.copyright`; with `--extras`, the same as three.js in `extras` (with Draco, faces as a `_FACE` vertex attribute) | names, part numbers, the instance path as the item's part number; the core spec's metadata from the source (`Designer`, `CreationDate`, and a 3MF source's `Title`, `Description`, `Copyright`, `LicenseTerms`, `Rating`); with `--extras`, its names in `kerne:path` and the file's properties |
| Compression | none | Draco (`KHR_draco_mesh_compression`, the triangles), or meshopt (`EXT_meshopt_compression` with `KHR_mesh_quantization`, every buffer), or none | deflate (zip) |
| Hidden instances | `visible: false` | left out (or `KHR_node_visibility` with `--keep-hidden`) | left out (or kept) |
| Edges, curves, points | `LineSegments`, `Points` children, on request (always unlit) | `LINES`, `POINTS` child nodes, on request (lit, or unlit with `--unlit-lines`) | none (3MF has no lines) |
| Open shells (meshes that aren't closed manifolds, and parts the STEP file says are open shells) | written | written | left out with a warning (or `surface` objects with `--3mf-surfaces`) |

**Empty assembly nodes**, those with nothing to draw beneath them (only parts that failed to tessellate, external references, hidden parts left out), are left out of three.js and glTF output unless `--keep-empty`; 3MF never writes them.

**glTF instancing** (`--gltf-instancing`) and **glTF compression** (`--gltf-compression`, `--gltf-draco-bits`): what each does, and what it costs, is in [`gltf-export`'s README](packages/gltf-export/README.md#what-it-writes).

Every mesh output has a target (`packages/cad-scene/README.md`, "Targets"): rendering for glTF and three.js, manufacturing for 3MF, none for STEP unless `--target` gives one. A face in error under it is withheld, and its part fails the run: exit 4, nothing written, the failing parts and faces in the summary; `--exclude-failing` writes the rest (with `--strict`, exit 3), `--target none` meshes as the backends give, as without a target. Faces warned of are counted in the summary per part. Without a target, parts that fail to tessellate don't fail the run; they are in the summary (with `--strict`, exit 3). OCCT's own messages are kept as warnings on their parts, not printed. Over the 517 corpus files, a run with the defaults takes about 200 s in all with 9 workers, nearly all of it tessellation; exporting is 6 s for glTF (with Draco), 15 s for three.js and 33 s for 3MF. The corpus's GLBs come to 34.5 MB with Draco, against 411 MB uncompressed; with edges and curves (which Draco leaves as they are), 90 MB with Draco and 109 MB with meshopt, against 461 MB.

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

JSON that keeps integers and reals apart by how they are written, as Part 21 does (`5` and `5.0` differ there, and a schema doesn't always say which a value is). Format-agnostic, for raw JSON of other CAD formats later.

```ts
import { parseJson, stringify, formatReal } from '@ncotb/lexical-json';

// Integers come back as bigint, reals as number, as they were written: 5 and 5.0 stay different.
const v = parseJson('{"count":5,"length":5.0,"big":12345678901234567890,"tiny":1e-7}') as Record<string, unknown>;
console.log(typeof v.count, typeof v.length, v.big);         // bigint number 12345678901234567890n
// And back: bigints as integers, numbers always as reals (shortest round-trip text, with '.0' or an exponent),
// typed arrays as lists.
console.log(stringify({ count: 5n, length: 5, list: new Float64Array([0.1, 2]) }));
// {"count":5,"length":5.0,"list":[0.1,2.0]}
console.log(formatReal(1e21), formatReal(-0));               // 1e+21 -0.0
```

`parseJson` takes bytes or a string; `formatInt` and `formatString` write single values.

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

Rigid motions in 3D, with no dependencies (`src/index.ts`): the exponential and logarithm maps of SO(3) (rotations) and SE(3) (rotations with translations), and the screw motion between two poses. By Chasles' theorem, any rigid displacement is a rotation about some axis combined with a translation along that same axis; moving along that screw at an even pace interpolates between two poses, each point of a body travelling on a helix. The viewer's camera moves this way (`camera.ts`'s `screwCamera`: the turn of Look and fit's three steps).

| Function | What |
|---|---|
| `so3Exp(w)`, `so3Log(R)` | a rotation vector to a 3x3 rotation matrix and back (the angle in $[0, \pi]$) |
| `se3Exp({w, v})`, `se3Log(T)` | a twist to a 4x4 pose and back (the angle in $[0, \pi]$) |
| `multiply(a, b)`, `invertPose(T)`, `scaleTwist(t, s)` | 4x4 products, a rigid pose's inverse, a twist scaled |
| `screwMotion(from, to)` | the twist taking pose `from` to pose `to` in `from`'s own frame, and `at(s)`, the pose a fraction `s` of the way |
| `screwInterpolate(from, to, s)` | one such pose |
| `screwOf(twist)` | the screw's geometry: its angle, axis direction, the axis's point nearest the origin, its pitch and slide |

#### Conventions

Matrices are column-major `Float64Array`s, as cad-scene's: a rotation is 3x3 (`R[c * 3 + r]`), a pose 4x4 (`T[c * 4 + r]`), a rotation $R$ and a translation $p$ with the last row $0\ 0\ 0\ 1$:

$$
T = \begin{bmatrix} R & p \\ 0 & 1 \end{bmatrix}
$$

A rotation vector $\omega$ is the rotation's unit axis $\hat\omega$ scaled by its angle $\theta$ in radians, so $\theta = \lVert\omega\rVert$. A twist $\xi = (\omega, v)$ (`{w, v}`) has an angular part $\omega$ and a linear part $v$, both already scaled by the angle: it is the matrix

$$
[\xi] = \begin{bmatrix} [\omega]_\times & v \\ 0 & 0 \end{bmatrix}, \qquad [\omega]_\times = \begin{bmatrix} 0 & -\omega_z & \omega_y \\ \omega_z & 0 & -\omega_x \\ -\omega_y & \omega_x & 0 \end{bmatrix}
$$

and $\exp([\xi])$ is the pose it moves to. Scaling a twist by $s$ moves a fraction $s$ of the way, so the usual separate unit screw $\mathcal{S}$ and angle $\theta$ (exp of $[\mathcal{S}]\theta$) are one vector here. A pure translation has $\omega = 0$ and $v$ the whole translation.

#### The exponential map

With $\theta = \lVert\omega\rVert$ and three coefficients

$$
a = \frac{\sin\theta}{\theta}, \qquad b = \frac{1 - \cos\theta}{\theta^2} = \frac{2\sin^2(\theta/2)}{\theta^2}, \qquad c = \frac{\theta - \sin\theta}{\theta^3},
$$

Rodrigues' formula gives the rotation and the left Jacobian of SO(3), $V$, the translation:

$$
R = I + a[\omega]_\times + b[\omega]_\times^2, \qquad p = V v, \qquad V = I + b[\omega]_\times + c[\omega]_\times^2 .
$$

`so3Exp` writes $R$ directly, using $[\omega]_\times^2 = \omega\omega^T - \theta^2 I$. `se3Exp` computes $p$ from cross products, $p = v + b\,(\omega \times v) + c\,\omega \times (\omega \times v)$, with no matrix built. These are the textbook formulas for a unit axis, rewritten for one scaled by $\theta$: the extra $\theta$ factors go into $a$, $b$ and $c$. For $\omega = 0$ they give $R = I$ and $p = v$ (the coefficients' limits are $1$, $1/2$, $1/6$), so a pure translation needs no special case.

#### The logarithm

`so3Log(R)` finds $\omega$ with $\theta \in [0, \pi]$, the shortest turn. With

$$
\cos\theta = \frac{\operatorname{tr}R - 1}{2}, \qquad s = \tfrac12 \operatorname{vee}(R - R^T) = \tfrac12 \begin{bmatrix} R_{32} - R_{23} \\ R_{13} - R_{31} \\ R_{21} - R_{12} \end{bmatrix} = \sin\theta\,\hat\omega,
$$

the angle is $\theta = \operatorname{atan2}(\lVert s\rVert, \cos\theta)$, which is well conditioned everywhere. The usual $\arccos$ loses about half the digits near $0$ and near $\pi$, where its slope is infinite.

- **Up to a right angle** ($\cos\theta > 0$): $\omega = (\theta / \sin\theta)\, s$.
- **Past a right angle**, $s$ shrinks to nothing as $\theta \to \pi$ and stops saying the axis, so the axis comes from the symmetric part. Since $\tfrac12(R + R^T) = I + b[\omega]_\times^2 = I + (1 - \cos\theta)(\hat\omega\hat\omega^T - I)$,

  $$
  M = \hat\omega\hat\omega^T = \frac{\tfrac12(R + R^T) - I}{1 - \cos\theta} + I .
  $$

  Take the largest diagonal entry $M_{ii}$: $\hat\omega_i = \sqrt{M_{ii}}$, and $\hat\omega_j = M_{ij} / \hat\omega_i$ for the others. The axis's sign comes from $s$, which still says it short of $\pi$: negate if $\hat\omega \cdot s < 0$. Normalize, and $\omega = \theta\hat\omega$. The common shortcut $\sqrt{(R_{ii}+1)/2}$ is the same at exactly $\pi$; this form holds over the whole branch.

At exactly $\pi$, $s = 0$: $\omega$ and $-\omega$ are equally short, and which one comes back is unspecified. A rotation past $\pi$ comes back as the shorter turn the other way.

`se3Log(T)` takes $\omega$ from `so3Log`, then inverts $V$ to find $v = V^{-1}p$:

$$
V^{-1} = I - \tfrac12[\omega]_\times + d\,[\omega]_\times^2, \qquad d = \frac{1}{\theta^2}\left(1 - \frac{\theta}{2}\cot\frac{\theta}{2}\right),
$$

again from cross products: $v = p - \tfrac12(\omega \times p) + d\,\omega \times (\omega \times p)$. For $\omega = 0$ it gives $v = p$ ($d \to 1/12$).

#### Screw motion between two poses

`screwMotion(from, to)` computes the relative pose in `from`'s own (body) frame and its twist,

$$
\xi = \log\left(T_{\mathrm{from}}^{-1} T_{\mathrm{to}}\right),
$$

once. Its `at(s)` gives

$$
T(s) = T_{\mathrm{from}} \exp(s\,\xi),
$$

which is `from` at 0 and `to` at 1. Each step of the same size is the same motion in the moving frame, $T(s)^{-1}T(s + h) = \exp(h\xi)$, so the pace is even. Taking the twist in the world (spatial) frame instead, $\xi_s = \log(T_{\mathrm{to}}T_{\mathrm{from}}^{-1})$ with $T(s) = \exp(s\,\xi_s)\,T_{\mathrm{from}}$, traces the same path, since $\xi_s$ is $\xi$ carried over by $T_{\mathrm{from}}$. `invertPose` inverts a rigid pose by transposing its rotation ($R^T$, $-R^Tp$), so its rotation must be orthonormal.

The decoupled alternative turns by SLERP while the translation goes straight. That is the viewer's Look and fit, Simultaneous (`interpolateCamera`), not this package.

#### The screw's geometry

`screwOf(twist)` gives the angle $\theta = \lVert\omega\rVert$, the axis direction $\hat\omega$, the slide along the axis $\hat\omega \cdot v$, the pitch (slide per radian) $h = \hat\omega \cdot v / \theta$, and the axis's point nearest the origin, $q = \omega \times v / \theta^2$. This holds because the screw about the line through $q$ along $\hat\omega$ with pitch $h$ has $v = -\omega \times q + h\theta\hat\omega$, so $\omega \times v = \theta^2 q_\perp$, where $q_\perp$ is $q$'s part perpendicular to the axis. Below an angle of $10^{-12}$ the twist counts as a pure translation: angle 0, direction $v/\lVert v\rVert$, pitch infinite, no point. A zero twist has direction 0 and pitch NaN.

#### Near zero: every denominator

Each division in the exponential and logarithm either has a guard where its denominator can reach zero, or can't get small.

| Where | Denominator | Near zero |
|---|---|---|
| $a = \sin\theta/\theta$ | $\theta$ | series $1 - \theta^2/6$ below $10^{-6}$ |
| $b = (1-\cos\theta)/\theta^2$ | $\theta^2$ | series $\tfrac12 - \theta^2/24$ below $10^{-6}$; above, computed as $2\sin^2(\theta/2)/\theta^2$, which doesn't cancel |
| $c = (\theta - \sin\theta)/\theta^3$ | $\theta^3$ | series to $\theta^8$ below $0.1$ |
| `so3Log` up to a right angle, $\theta/\sin\theta$ | $\sin\theta$ | series $1 + \theta^2/6$ below $10^{-6}$ (in this branch $\sin\theta$ is small only near 0) |
| `so3Log` past a right angle, $M$ | $1 - \cos\theta$ | at least 1 there: no guard needed |
| `so3Log` past a right angle, $\hat\omega_j$ | $\hat\omega_i = \sqrt{M_{ii}}$ | the largest diagonal entry of $\hat\omega\hat\omega^T$ (they sum to 1) is at least $1/3$: no guard needed |
| $d$ in $V^{-1}$ | $\theta^2$, $\tan(\theta/2)$ | series to $\theta^6$ below $0.05$; $\theta \le \pi$, so $\tan(\theta/2)$ grows rather than vanishes |
| `screwOf`: $\hat\omega$, $h$, $q$ | $\theta$, $\theta^2$ | below $10^{-12}$ a pure translation; a zero twist direction 0, pitch NaN |

In the logarithm, a square root's argument made slightly negative by rounding is clamped to 0, and $\hat\omega$ is normalized after it's built.

For $a$, $b$, $c$, $d$ and $\theta/\sin\theta$, the series matter only at the very bottom of their ranges, where the closed forms would divide 0 by 0. Above that, the closed forms are as accurate as the series to within double precision, since each of these terms is multiplied by $\theta^2$ or $\theta^3$. Planted bugs that moved the thresholds changed nothing measurable. The guards are still needed: without them, $\theta = 0$ gives NaN. The thresholds for $c$ and $d$ are wider than accuracy needs, which costs nothing.

**A soft spot:** in `screwOf`, for angles just above the $10^{-12}$ cutoff, the axis point $q$ is about the translation divided by the angle. That is right (the axis of a tiny turn with a slide really is that far away), but ill-conditioned: a small change in the pose moves it a long way. Interpolation never uses `screwOf`; only callers that need the axis itself should watch for it.

#### Tests

`test/kinematics.test.ts` checks exp against an independent matrix exponential: the Taylor series of the 4x4 twist matrix after scaling by $2^{-k}$, then squaring $k$ times, with no closed form and no special cases. It runs over angles from 0 to $\pi$, the series' switch points either side, and linear parts from $10^{-3}$ to $10^4$. It also checks:
- log against exp both ways (exp of log always, log of exp short of $\pi$), and turns past $\pi$;
- the axis past a right angle about each coordinate axis;
- the interpolation's ends, its even pace and its halves;
- a turn about a fixed point keeping it, and a translation going straight;
- `screwOf` recovering the axis, point, pitch and slide of known screws.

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

The two tools (see [Command-Line Tools](#command-line-tools)), also as functions (`step2json(argv, io)`, `stepconv(argv, io)`). [Its README](packages/kerne-cli/README.md).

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

They need the [test corpus](#test-corpus) (and some the backends built or the subsets made; see [Steps](#steps)), and run from any directory. Those that read the whole corpus take an optional list file first (default `test_corpus/files.txt`; paths relative to `test_corpus/third_party/`), and the tessellating ones a maximum file size in MB second, with a low default so a first run is quick; the committed logs used the values in the commands below. The longer ones print progress on standard error. Their timings vary widely with the machine and its power settings: the times quoted in this file and in `docs/` were measured on an Apple M4 Mac (10 cores: 4 performance, 6 efficiency) unless they name another host, and each log's first line is its host's (`host: ...`, from `scripts/host.ts`: CPU, cores and threads, memory, OS, Node, power state, load, and a fixed workload's speed on one thread and on all, which tells hosts, and one host's states, apart). `node scripts/host.ts` prints it for the machine at hand; record it with any timing. [`corpus_checks/README.md`](corpus_checks/README.md) has how to compare a run with its log.

Several checks run together as a **round** share one mesh cache: `node corpus_checks/round.ts [--list <file>] [--max-mb <n>] [--out <dir>] <check> ...` empties `workdir/mesh-cache/`, then runs the checks in the order given, each with the list and size (default `test_corpus/files.txt`, 1000 MB) and `--max-old-space-size=12000`, its log in `workdir/round-<time>/<check>.log`. The checks that only consume meshes (`export_view`, `gltf_corpus`, `threejs_corpus`, `threemf_corpus`, `weld_survey`, `roundtrip_corpus`, `stepconv_corpus`, through `stepconv --cache`) mesh through it, so the round's first one meshes the corpus and the rest read its meshes, timeouts included, as a user's cache would; `stepconv_corpus`'s medium profile has entries of its own. The checks of meshing itself never use it, and a check run on its own meshes as before. The six consumers at the coarse profile take about 11 min as a round (2 of them the first, which meshes), and `stepconv_corpus` 9 more; with the cache, the seven took 30 min at the old settings where they took 52 one by one, their logs the same but for times.

**Parsing and writing**

- `parser_corpus.ts` parses every file and decodes every instance, tallies the diagnostics and decode errors, and checks each instance's attributes against the schema dictionaries (slot counts, derived slots, unknown entities). About 12 s: `node corpus_checks/parser_corpus.ts`
- `parser_lenient_quotes.ts` lists the files and strings where the lenient end-of-string rule (a lone `'` ends a string only before `,` or `)`) reads differently from the strict one. About 4 s: `node corpus_checks/parser_lenient_quotes.ts`
- `parser_bench.ts` measures scan and decode speed and the index's memory for the files it's given (paths relative to `test_corpus/third_party/`). Seconds: `node corpus_checks/parser_bench.ts gkv311-opencascade-dataset/step/Median_cx-fs01_bicycle.stp`
- `writer_corpus.ts` parses every file, writes it, parses the output and compares every instance, the header and the DATA sections; then writes again (the bytes must be identical) and checks the fast path that copies instances' source bytes the same way. Expect 0 differences. About 1.5 min: `node corpus_checks/writer_corpus.ts`
- `json_corpus.ts` takes every file through raw JSON and back (parse, JSON, load, Part 21, parse), comparing every instance at each step; it also checks that `JSON.parse` accepts the JSON, that writing it again gives the same bytes, and that NDJSON loads back the same. Expect 0 differences. About 1 min: `node corpus_checks/json_corpus.ts`
- `number_kinds.ts` binds every integer and real to its schema slot and tallies what the schema says the slot holds (INTEGER, REAL, NUMBER, a SELECT, no context): context alone can't tell integers from reals, which is why raw JSON keeps the written form. About 1 min: `node corpus_checks/number_kinds.ts`

**Schemas and binding**

- `schema_corpus_check.ts`, the first dictionary check, with a crude tokenizer written before the parser existed; superseded by `parser_corpus.ts`, kept because `schema_xdict.ts` reads its log. About 7 s: `node corpus_checks/schema_corpus_check.ts > corpus_checks/schema_corpus_check.log`
- `schema_xdict.ts` compares the four dictionaries' attribute layouts with AP242's, and looks up in AP242 the entities that log reports as unknown to a file's own schema. Under a second: `node corpus_checks/schema_xdict.ts corpus_checks/schema_corpus_check.log`
- `bind_corpus.ts` binds every instance with value checks and tallies how instances bind and every diagnostic; it cross-checks each file's reverse references against its forward ones, and `instancesOf` against `isInstanceOf`. About 20 s: `node corpus_checks/bind_corpus.ts`

**Semantics and import**

- `semantic_corpus.ts` runs every semantic extractor on every file and tallies products, occurrences (and whether each got a placement), styles, layers, validation properties and diagnostics. About 5 s: `node corpus_checks/semantic_corpus.ts`
- `products_occt.ts` checks product structure and placements against OCCT's assembly reader (`occt-import-js`): every B-rep vertex of every product instance, placed with our transforms, must be among OCCT's mesh vertices. Many minutes, since OCCT tessellates every file: `node corpus_checks/products_occt.ts test_corpus/files.txt 30`
- `validation_occt.ts` compares the volume, area and centroid validation properties we extract with those computed from OCCT's meshes, for files with one root. Minutes: `node corpus_checks/validation_occt.ts test_corpus/files.txt 5`
- `subset_corpus.ts` builds a subset for every shape representation the product structure reaches, as the importer does, and checks that it parses cleanly, matches its source instance for instance, and lacks only references dangling in the source. About 10 s: `node corpus_checks/subset_corpus.ts`
- `import_corpus.ts` imports every file into a scene and checks it (`validate`, agreement with the semantic layer, every B-rep part's model holding items and without `validateBrep` errors), tallying parts, materials and layers; a second argument `none` skips the model checks. About 10 s: `node corpus_checks/import_corpus.ts`
- `dangling_refs.ts` lists the importer's warnings of dangling references and the scan's references beyond the largest instance id, to compare with OCCT's "Unresolved Reference" messages. About 16 s: `node corpus_checks/dangling_refs.ts`

**Tessellation**

- `scene_occt.ts` checks the whole path (import, our OCCT backend, placement) against `occt-import-js`'s import of the same file: sampled vertices must lie on OCCT's surfaces, and sampled triangles must have OCCT's colours. About 4 min: `node corpus_checks/scene_occt.ts test_corpus/files.txt 5`
- `backend_speed.ts` times tess-kerne and SMLib against OCCT as `stepconv` runs them: every file's brep parts through each backend's worker pool, back to back, with the defaults; it prints each backend's outcomes and run time, and, over the parts OCCT and another backend both mesh, the time and triangles of each by part size, then the slowest parts: `node --max-old-space-size=8192 corpus_checks/backend_speed.ts test_corpus/files.txt 1000`
- `cache_check.ts` checks `tess-cache` with OCCT and SMLib over the subsets: every result read back from a new file store, and from a memory store, equals the backend's own; it times the backend alone and a first and second cached run. About 2 min: `node corpus_checks/cache_check.ts`
- `native_route.ts` gives OCCT each B-rep part both ways the library can, the model built natively (`OcctTessellator({ route: 'native' })`) and written as STEP, and compares them face by face (ids, failures, triangles, OCCT's measures and validity, mesh area, orientation; curves and points by id; time), and, with the probe built (`build-probe.sh`), OCCT's points at the same parameters on every face and edge of the two routes' shapes before healing. `PLANT=angle`, `nudge` and `sense` plant bugs in the native route's model.
- `smlib_occt.ts` runs every B-rep part's model through the SMLib backend and our OCCT backend (its native route), each in a worker pool, at the medium profile with measures, and compares them face by face: SMLib's status, faces missing or added, mesh and exact areas against OCCT's and both against the area oracle, faces facing opposite to OCCT's (told apart by which departs from the model face's normal), `faceFailures` on each side, the faces SMLib meshes again alone, each mesh's open model edges (edges of two or more meshed faces whose meshes don't meet along them, vertices matched exactly; against SMLib's own error for them), triangles and time (`SMLIB_TIMES=1`: SMLib's own build, tessellation and measure times), the builder's warnings. `FACES=<dir>` writes every problem face as a JSON line (where, its problems, its surface and edge-curve kinds, both backends' mesh and exact areas and the oracle's), for sorting failures into causes. About 12 min: `SMLIB_TIMES=1 node --max-old-space-size=8192 corpus_checks/smlib_occt.ts test_corpus/files.txt 1000`
- `weld_survey.ts` welds every part's mesh by position (exactly, and within two tolerances), drops degenerate triangles, and classifies each mesh as closed, open, misoriented or non-manifold (3MF's rules for solids), split by whether the B-rep has free edges. About 4.5 min: `node --max-old-space-size=8192 corpus_checks/weld_survey.ts test_corpus/files.txt 1000`

**Export**

- `export_view.ts` checks the export view against `partInstances` for every file: each drawable part instance once at its path, world transforms with the mesh's origin, visibility, default materials, every triangle with the material the scene resolves for its face, equal instances sharing a look. About 3 min: `node corpus_checks/export_view.ts test_corpus/files.txt 1000`
- `roundtrip_corpus.ts` exports every file with extras as three.js JSON, as GLB (uncompressed, Draco, meshopt, instanced) and as 3MF (an item per placed part, and components), reads each back with `threejs-import`, `gltf-import` and `3mf-import`, and compares it with what was written (`viewDifferences`: placements, names, visibility, every triangle's world corners, face id and colour, every edge, curve and point; lossless forms to 1e-4 mm, the codecs within their step, instancing within float32 rounding, 3MF without lines and within its float32 text); `PLANT=` perturbs the imported scenes to show it fails. About 31 min: `node --max-old-space-size=12000 corpus_checks/roundtrip_corpus.ts test_corpus/files.txt 1000`
- `threejs_corpus.ts` exports every file to three.js JSON with edges, curves and extras, loads it with `THREE.ObjectLoader` and compares it with the export view: objects in tree order, world matrices, index counts, every triangle's colour and opacity. About 3.5 min: `node --max-old-space-size=8192 corpus_checks/threejs_corpus.ts test_corpus/files.txt 1000`
- `gltf_corpus.ts` exports every file as GLB with edges, curves, hidden instances and extras, uncompressed, validates it with the Khronos glTF-Validator (errors are problems), reads it back with glTF-Transform and compares it with the export view: a node per placed part in tree order, visibility, world matrices, triangles and colours, one mesh per look. It also writes each file with Draco and with meshopt and compares the decoded triangles with the view, face by face (Draco's by `_FACE`, meshopt's by range) within what quantization allows, and every line and point vertex; and with instancing, every placement as a tree node or an instance at its world matrix, and no empty nodes. About 4 min: `node --max-old-space-size=8192 corpus_checks/gltf_corpus.ts test_corpus/files.txt 1000`
- `threemf_corpus.ts` exports every file as 3MF (open meshes as surfaces, hidden instances kept), reads it back with lib3mf in strict mode and compares it with the export view: an item per placed part at its world transform, each object's type against lib3mf's manifold check and its volume's sign, every triangle's corners and colour; and the assembly form composed to the same objects and transforms. About 5.5 min: `node --max-old-space-size=8192 corpus_checks/threemf_corpus.ts test_corpus/files.txt 1000`
- `stepconv_corpus.ts` runs `stepconv` with its defaults on every file in each format, in process, and spawns the command for a sample (third argument, default 20 files), reading each output back with its format's tools (glTF through the Draco decoder) and comparing it with the export view (part names and triangle counts in tree order, and no extras); the command's outputs must be byte-identical to the in-process ones. About 20 min: `node --max-old-space-size=8192 corpus_checks/stepconv_corpus.ts test_corpus/files.txt 1000`
- `unit_scale.ts` reads every file twice, the second time with its length unit changed in its text, and holds every B-rep model, origin, mesh and placement to an oracle of what's a length ([cad-brep's README](packages/cad-brep/README.md#lengths)): the check that the scene is millimetres whatever the file's unit.
- `step_roundtrip.ts` takes every file through `exportStep` (AP242, or `SCHEMA=ap214`; `UNIT=` another unit than the source's) and reads it back, binding the written file with every value checked, in three layers: (1) the scenes (every placed part's path, names, world transform, visibility and face colours; every model, table by table); (2) OCCT (`occt-import-js`) on the written file: every placed B-rep vertex where our transforms put it, every mesh's face colours ours, and its reading of the original compared, told apart where OCCT reads that otherwise than we do; and OCCT's points on every face's surface and every edge's curve at the same parameters from both files (`kerne-occt`'s probe, `build-probe.sh`); (3) the area oracle on both files, face by face. `PLANT=move|colour|angle` plants a bug in about one file in 10, which the layers must see. About 5 min: `node --max-old-space-size=12000 corpus_checks/step_roundtrip.ts test_corpus/files.txt 1000`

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
