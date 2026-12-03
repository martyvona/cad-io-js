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

kerne is to be a Swiss army knife for CAD files, STEP above all: tools on the command line and a GUI in the browser for reading, inspecting, checking, converting and working with them, and the foundational libraries they're built on, in TypeScript for Node.js and browsers. It is the first codebase of [ncotb](https://github.com/ncotb) ("new CAD on the block"), a family of codebases, and its libraries (`@ncotb/...`) are what the later ones will build on. Formerly cad-io-js (see the [changelog](CHANGELOG.md)).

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

The toolchains that make the WebAssembly modules are pinned exactly, so every host builds the same bytes from the same sources (`docs/backends.md`). It needs Node 24.6 or later (`tess-workers` reads a worker's CPU time with `Worker.cpuUsage`). The project was built and tested with Node 26.13 on an M-series Mac, and with Node 24.22 on Debian 13 (x86-64). On Linux without root, Node and CMake run from their official tarballs unpacked anywhere on `PATH`, and Debian's python3 lacks `ensurepip` (package `python3-venv`), so the optional PDF text step is skipped.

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

**The documents** are GitHub-flavoured Markdown, readable as they are on GitHub and in browser Markdown viewers (such as [markdown-viewer](https://github.com/simov/markdown-viewer), with its Mermaid and MathJax options on). `scripts/md2pdf.sh README.md` (or `docs/step_tutorial.md`) makes a PDF with Typst, with no other tools: no pandoc, LaTeX or browser. The PDFs aren't committed: each viewer build makes both, and the deployment publishes them beside the viewer. Diagrams are Mermaid (` ```mermaid ` blocks), math is LaTeX (`$...$`, `$$...$$`); how a document is written for the PDF is in `scripts/md2pdf.typ`.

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
      --target <name>      rendering, manufacturing, analysis or none: what the meshes are for (docs/triage.md):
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

**glTF instancing** (`--gltf-instancing`) draws each part placed more than once (with the same colours, and visible or hidden alike) as one node under the root with `EXT_mesh_gpu_instancing`, its placements as per-instance transforms; viewers draw them with one call per mesh. Those placements leave the assembly tree, so the tree loses their occurrence names (and the assembly nodes left empty, unless `--keep-empty`); with `--extras`, the instanced node's `extras.instances` lists each instance's tree path, names and occurrence ids, in instance order. The extension is required, since a viewer without it would draw each such part once, misplaced. Edges, curves and points of instanced parts stay ordinary nodes, one per placement under the root: three.js's `GLTFLoader` (0.186) instances only triangles. Meshes are shared between instances either way, so files barely shrink; the gain is in nodes and draw calls (over the corpus, 2,157 of 5,027 placed parts go into 425 instanced nodes, leaving 3,295 part nodes).

**glTF compression** is lossy either way, and a viewer needs the codec's decoder (three.js: `DRACOLoader`, `MeshoptDecoder`). Draco, the default, quantizes positions to 14 bits over each part mesh's extent (a step of 0.05 mm on a part 785 mm across; `--gltf-draco-bits` for more), normals to 10 bits, and reorders triangles; edges, curves and points aren't compressed. meshopt quantizes positions to 16 bits over each part mesh's extent (its edges, curves and points included; the scale and offset are in the part's node), normals to 8 bits, and compresses every buffer; it reorders triangles only within each face. With `--extras`, faces stay findable for picking: with meshopt as index ranges, as uncompressed; with Draco as a `_FACE` vertex attribute, the index of the vertex's face in the primitive's `extras.faces` (16 bits, so at most 65,535 faces in one primitive, else the run fails; the corpus's largest has 4,660).

Every mesh output has a target (`docs/triage.md`): rendering for glTF and three.js, manufacturing for 3MF, none for STEP unless `--target` gives one. A face in error under it is withheld, and its part fails the run: exit 4, nothing written, the failing parts and faces in the summary; `--exclude-failing` writes the rest (with `--strict`, exit 3), `--target none` meshes as the backends give, as without a target. Faces warned of are counted in the summary per part. Without a target, parts that fail to tessellate don't fail the run; they are in the summary (with `--strict`, exit 3). OCCT's own messages are kept as warnings on their parts, not printed. Over the 517 corpus files, a run with the defaults takes about 200 s in all with 9 workers, nearly all of it tessellation; exporting is 6 s for glTF (with Draco), 15 s for three.js and 33 s for 3MF. The corpus's GLBs come to 34.5 MB with Draco, against 411 MB uncompressed; with edges and curves (which Draco leaves as they are), 90 MB with Draco and 109 MB with meshopt, against 461 MB.

## Viewer

`kerne-gui` (`packages/kerne-gui`, private) is an interactive three.js viewer for debugging, prototyping and inspecting models, not for end users: a single-page web app built with Vite, served by any static server, and usable offline once loaded (a progressive web app); a build is live at <https://ncotb.github.io/kerne/>. It opens every format through our own packages, off the page's thread: STEP files parsed and meshed (by tess-kerne, OCCT or SMLib in Web Workers, cached in IndexedDB, appearing part by part), and glTF, GLB, three.js JSON and 3MF read by `gltf-import`, `threejs-import` and `3mf-import` into the same scene model, so our own exports' extras (names, STEP ids, faces, hidden and instanced placements, closed parts) come back as they were written. It has an orthographic camera with trackball controls (mouse and touch: the left button turns about the orbit centre, the right pans with the pointer one to one, leaving the orbit centre where it is on the model, the wheel, touchpad, pinch or middle button zooms at the cursor: the point under it stays put, and the orbit centre moves to the nearest thing under the cursor, and stays where it is when there's nothing there (a Mac touchpad's pinch in Chrome comes as wheel events, in Safari as its own gesture events, zoomed one to one with the fingers); a click or tap that picks something makes the point picked the orbit centre, one that misses leaves it), an assembly tree with hiding, picking and selection with details, a CAD rendering style, section planes, and works on phones and tablets. The plan it was built to, in nine phases, and the decisions behind it are in `CLAUDE.md` ("The viewer").

### Running It

```sh
npm run viewer -- start              # a dev server in the background (http://localhost:5180/); or npx kerne-gui start
npm run viewer -- open part.glb      # starts it if needed, then opens the file in the default browser
npm run viewer -- shot part.stp -o part.png --view iso   # starts it if needed; renders headlessly to a PNG
npm run viewer -- status
npm run viewer -- stop
```

The dev server serves a **content root**, by default the repository's `test_corpus/`, at `/content/`: `open` takes a file below it (`--content-root <dir>` to serve another directory; stop the server first if it is running with another). `start` and `open` also take `--port <n>`, `--lan` and `--https self|mkcert` (see [Phones, Tablets and https](#phones-tablets-and-https)). The server's process and URL are in `packages/kerne-gui/.run/server.json`, its output in `.run/server.log`.

### Using It

The controls (lil-gui, top right) are in folders, all closed at first:

- **File** opens local files (STEP as `.stp`, `.step` or `.stpZ`, glTF, GLB, three.js JSON, 3MF) with the browser's file picker (pick a `.gltf` together with its `.bin`), or **Load URL...** asks for a URL (the same server, or another that allows cross-origin requests), a path on the page's server (`/content/as1.stp`) or a relative path, which is a path within the content root (`demo/rpbp-ap242.step`; `..` and `.` refused). When a file or URL can't be opened (not found, a server that can't be reached or won't let the page read it, a file that isn't a model, a typed address that's neither a URL nor a content path), an error dialog says why, as does the status line. **Save original...** saves the open model's file (not an export) wherever you choose, read again from disk or from its URL (the viewer keeps no copy of it; if it has changed since it was opened you're asked whether to save it anyway, and if it can't be read any more you're told), its name suggested (the file's, or the URL's last segment), through the browser's save dialog where it has one (desktop Chrome, over https or localhost), else as a download by that name; a `.gltf` is saved without its `.bin` and images. **Export...** writes the model as it was imported and meshed in another format: a dialog asks for the format (GLB, `.gltf`, three.js JSON, 3MF, STEP) and its options, `stepconv`'s with the same defaults (B-rep edges, curves and points, double-sided faces, unlit lines, GPU instancing, glTF's compression and Draco's position bits, the buffer embedded in a `.gltf` or saved as a `.bin` beside it, 3MF's colours, build and open meshes, STEP's schema and the meshes beside its exact geometry, hidden instances kept, empty nodes kept, our extras), and whether to apply the viewer's hiding and opacity (each placement shown or hidden as the viewer draws it, its opacity and its faces' as materials, what isn't revealed while something is at Reveal alpha; a face hidden in a placement still shown, and triangle edges, can't be written: the status line says so, and once it's saved a dialog lists the export's warnings); then the save dialog (or a download), its name the model's with the format's extension; a `.gltf` with its buffer beside it asks for the `.bin` in a second step. The file is made in the model worker; the view is paused meanwhile (its meshes are lent to the worker). Every format holds the model's placements (they're rigid: a mirror, scale or shear is baked into its parts on reading). If the worker stops answering (it sends a heartbeat each second while it exports; a minute without one), the export fails, said in a dialog, and the model is loaded and meshed again as it was, the view kept. The choices are remembered in the browser. **Screenshot...** saves an image (PNG or JPEG) of the model alone, or of the whole window with the tree and the controls. The model alone is the view cropped to the on-screen box of the model's bounding sphere, cut to what's visible between the tree panel and the controls, with a transparent background as an option for PNG. The whole window is redrawn from the page (any browser), or taken by the browser's own tab capture where it has one (desktop browsers; the browser asks first). The dialog's width starts at the size on screen in CSS pixels, and the height follows in proportion; the format and what's shown are remembered. **Link to this view...** opens a dialog with the link to what you see (see [Driving It](#driving-it)): **Include device defaults**, the link in a box you can select (one line, scrolling sideways), and **Copy**, which copies it to the clipboard and leaves the dialog open. **Enter fullscreen** puts the page full screen (then reading **Exit fullscreen**, which leaves it; disabled where the browser can't, as on iPhone). **About...** says the version (also in the controls' title: the root `package.json`'s, and in a build such as the deployment the commit's first 7 hex digits, `0.2.0-fd8a1c1`), who made the viewer (Marsette Vona, then Claude), its license and where its source is, a **Client details** link (this browser, device and GPU as text to copy, as a recording carries them) (and in a build, **PDF documentation and STEP tutorial**: this README and `docs/step_tutorial.md` as PDFs beside the page, made by each build), and the current model: its file's name with its author where the file names one (`engine.step (A. Designer)`; not a placeholder such as `Author`), its objects and its triangles. Its **details** link opens **Model Details** over About: its parts a placement's mirror, scale or shear was baked into (`Stretched parts: 1 mirrored, 1 sheared`: placements are rigid, cad-scene's `rigidPlacements`), everything the file says of itself (see [Scene Model](#scene-model-cad-scene), file metadata; for our files with extras, the source's), read-only, its text selectable for copying, closed by its x or Escape. Its **errors/warnings** link opens the model's errors and warnings dialog over About (below), at any time, while it loads too. **Load demo model...** closes About and lists the demo models (each with its size: `8.2k`, `23.4M`), fetching their catalog (`content/demo/catalog.json`) from the server each time it opens; **Load** loads the one chosen, as `demo/<path>` in Load URL... would, and it's chosen again next time. When the server has another version than the one running (a new deployment), a badge (circling arrows) appears after the version in the controls' title, its tooltip saying which version and to reload to update; clicking it opens About, which says the same with a **Reload** button. The address follows the model open (a URL's as `?model=`, a local file's none), so a reload never brings back a model that was replaced; About's **Reload** keeps a URL's model and its view, and after a local file (or any reload of the page with one open) asks in a dialog to open it again, with an **Open file...** button of its own (no copy of a local file is kept). Nothing is polled: the page fetches the server's `version.json` (beside the page in every build) only when its tab becomes active again (after another tab, another window or the browser minimized), never at load, and About's **Check for updates** fetches it when pressed. Seeing a new version, it has the service worker fetch the new build at once (the badge dim meanwhile, About and the badge's tooltip saying how much of it has come, `downloading it: 42%`: of the new build's files by size, the share of those it didn't already have), so that one reload shows it. Offline, or with no answer within 10 s, a check from the badge does nothing and About says why. A download that fails (the network lost midway, a file missing) changes nothing, since the browser discards a service worker whose files couldn't all be fetched: the badge goes (a later check tries again), and if About started or joined it, About says so. Last, **Theme**: **Auto** (the default: the system's light or dark setting, followed as it changes), **Light** or **Dark** (remembered in the browser). Files can also be dropped on the page, and `?model=` in the address loads one at startup, read as Load URL... reads what's typed (`?model=demo/rpbp-ap242.step`, `?model=/content/as1.stp`, `?model=https://...`; `?url=` is the same, for older links, and `model` wins if both are given). The content root is `content/` beside the page: the dev server's `/content/`, and in the GitHub Pages deployment the demo models (`content/demo/`).
- **View** (each new model starts looking along the iso direction, fitted, however the last was turned; **Mesh again** keeps the view) has zoom all (fits the model's bounding sphere, so the framing is the same from any direction; while a model loads, the view zooms to it as soon as the model is read, before any mesh, and then out as meshes arrive, at most once a second, until you move the view), **Zoom selected** (fits the selection's bounding sphere; disabled with nothing selected), **Axes** (a gnomon in the 3D view's lower left, just above the status line (on phones, beside the tree while it's open over the view), turning with the model: the file's own axes, X red, Y green, Z blue, each labelled with its letter beyond its tip on a translucent, round-cornered backing (labels that would overlap each other or the point where the axes meet are nudged sideways, gliding there rather than jumping, and when the view flies to another the labels move smoothly to where they'll end up; the label of an axis along the line of sight goes beside its symbol on the side away from the other two labels), an axis along the line of sight shows where the axes meet as a ringed dot when it points at you (an arrow's head) or a ringed cross when it points away (its tail), the ring filled with the view's background so nothing behind shows through, fading in as the view comes within 10 degrees of it; so a glTF or three.js file shows its Y up where the viewer's Z is; it turns about the centre of the smallest sphere holding its origin and three tips; clicking a letter looks along that axis with it pointing at you (Right, Back or Top for STEP's x, y and z), or away from you if it already does, and clicking where the axes meet looks along Iso (top, front, right), unless the view is that already (a finger's tap reaches further than the drawn boxes: anywhere within 20 pixels of a target's centre, the nearest one); antialiased as the view is (with Rendering's SMAA, so on standard screens too); shown by default, remembered in the browser, left out of pictures of the model alone, and off in `kerne-gui shot` and browser-check pages unless `?gnomon=1`), **Cube** (under Axes, on by default, shown with or without the axes, remembered in the browser; off in shots and browser-check pages unless `?cube=1`): a view cube nestled in the gnomon's axes with a small gap from them, turning with them (the axes' labels move aside so they don't cover it, or, where they'd have to move far from their axis's tip, hide until they fit again), its faces lettered **F**, **K** (back), **L**, **R**, **T** and **M** (bottom) for the views that face them; clicking a face does what that view's button in Look Along an Axis does (the mouse over a face names its view and key, `Front 1`, and over a top corner its iso view's, `Iso (top, front, right) 7`), clicking a corner looks from that corner so its three faces show alike, and clicking an edge looks from that edge with its two faces above and below it or either side (in both, the file's up axis points up the screen; the corner from which Iso (top, front, right) looks gives that view), each fitting as the view buttons do (shift-click the other way); the mouse highlights the face, edge or corner a click would take, and a finger's tap takes only faces (the face it lands on, even by an edge or a corner, which are too small to aim at with a finger), and while the cube is shown a finger's tap takes nothing of the axes (their labels' wide reach would cover the cube); right-clicking or long-pressing the cube or an axis's label opens a menu of View's Zoom all and Zoom selected and the Look Along an Axis views; **Look and fit** (how a view that fits moves: **Sequential**, the default, zooming out, turning, then zooming in, or **Simultaneous**, all at once), and **Look Along an Axis**: **Fit** (on by default), then the views along the world's axes (front looks along +Y with Z up; top has +Y up, bottom -Y) and four isos, each looking down on the top from above one of its corners with Z up and named for the faces it shows: **Iso (top, front, right)** (the view every new model starts from), **Iso (top, right, back)**, **Iso (top, back, left)** and **Iso (top, left, front)**. With Fit off, a view turns the camera about the point it orbits, keeping the zoom and pan. With Fit on, it also fits the selection (or, with nothing selected, the whole model) as zoom selected would from the new direction: in three steps, zooming out until the whole model shows (without moving or turning), then turning and moving along a screw (the one rotation about an axis, with a slide along it, that takes the view where it's going: Chasles' theorem, as `cad-kinematics` computes it), then zooming in to the fit, each step left out where it has nothing to do (the zoom out too when there's nothing to turn); or, with Simultaneous, turning, moving and zooming together. Shift-clicking a view's button (or shift with its key) does it as if Fit were the other way. Zoom all, zoom selected and the views move the camera there over a second, easing in and out (a fit's three steps about two seconds; dragging or zooming stops it where it is); zoom all and zoom selected fit what they show in the width between the tree and the controls, centred there, however folded the controls are (the point the camera turns and zooms about is there too), except where the controls would leave less than half the view (phones), when they use the whole view.
- **Tree** (**Show the tree**, **Faces, edges, curves, vertices**, **Expand all**, **Collapse all**; hiding and transparency are at the end of **Selection**): the tree (on the left, from when a model loads, unless you've closed it; over the view on phones, closed at first) shows the assembly from the file's own roots (no node for the file itself; a file with several roots shows them all at the top), each placement of a part separately, as placed, down to parts by default. "Faces, edges, curves, vertices" shows below each part up to three groups (the parts left folded, as is everything in them each time it's turned on or off), each only where the part has any: **faces**, a node for each face (for glTF and three.js files without our extras, its faces are the mesh's primitives or groups, numbered from 0); **edges**, a node for each B-rep edge and then each free curve; right after it, beside the groups, **detected mesh edges**, one node for the edges detected from the part's triangles (a mesh file's, or any part's after **Mesh edge detection...**), shown and hidden apart from the B-rep edges; and **vertices**, a node for each B-rep vertex (once its B-rep model has reached the page) and then each isolated point. Each can be selected, hidden and shown on its own; a selected edge or curve is drawn in the selection's tint over its line, and a selected vertex as a dot in the tint, even while Rendering's **Vertices** is off. A face's or edge's icon shows its surface or curve as the part's B-rep has it (plane, cylinder, cone, sphere, torus, B-spline, extrusion, revolution; line, circle, ellipse, hyperbola, parabola, B-spline, polyline, composite; a trimmed or offset one as its basis), and the node is named for it with its id (the icon's tooltip gives the name alone; `cylinder #12`, `circle #40`; a trimmed or offset one with those words before its basis's name, outermost first, a word repeated in a row once: `trimmed cylinder #12`, `offset trimmed plane #7`; `face #12` or `edge #40` where the B-rep doesn't say, as in mesh files); the view's context menu heads with the same icon. With **Multi-select** on (the default) a click on a row adds it to the selection and a shift-click adds the range from the row last clicked; with it off a click selects the row alone and a shift-click the range alone, ctrl/cmd-click adding or removing the row; either way, with nothing selected a shift-click selects the row alone, a click on a selected row takes it out of the selection, and a shift-click on one the rows from it to the row last clicked. The arrow keys move the focus (the outlined row) through the tree without selecting: up and down to the previous and next row at the same level, up from the first to its parent, down from the last to its parent's next (or the next of the nearest ancestor that has one); right to the first child, unfolding the row; left to the parent. Shift-up and shift-down select as they move, row by row. Enter and shift-enter do what a click and a shift-click on the outlined row would. The outlined row is the tree's cursor: there's always one, on the first top node when a model opens, where it was when a click or tap in the 3D view lands on nothing (only its highlight goes), and on the nearest row shown when its node's branch is folded away; dragging the cursor's row (with a finger or the mouse) takes it up and down the rows, which scroll while you drag past the tree's top or bottom (a press elsewhere scrolls and clicks as before, and a drag selects nothing). Every move of the cursor to another node (a drag, the arrows, a click, a pick) highlights that node in the 3D view as the mouse would, until the mouse highlights something else: on a touch screen, where there's no hover, dragging the cursor shows which geometry each row is. With a mouse, the row under it is drawn in Rendering's **Highlight colour** and what it stands for is highlighted in the 3D view as hovering there would (a part, assembly or face outlined, an edge, curve, vertex or point, or a part's edges or vertices, marked), until the mouse leaves the tree; the other way round, what the mouse highlights in the 3D view has its row drawn so too, or, where that row is folded away, its nearest ancestor's row that's shown (the tree isn't unfolded or scrolled for it; a face picked while the tree shows no faces marks its part). Hiding and transparency are overrides on the tree's nodes, each holding for everything below the node that doesn't override it in turn: **Hide selected** and **Show selected** set it on the selection (on its assembly instead where all of an assembly's children are selected; **Reveal selected**, after them, reveals the selection likewise: see Tree's Reveal; while anything is revealed it's **Exit reveal**, which takes every reveal away), leaving what was set below as it is, so a part can be shown inside a hidden assembly and stays shown when the assembly is hidden again; **Show all** clears every hiding (also what the file hid); **Hide others** hides everything but the selection and what holds it, and **Show others** shows those again (the selection keeps its own hiding). **Make transparent** (in Selection's **Transparency**, folded at first, with **Opacity** and **Restore opacity**) gives the selection the **Opacity** set beside it (the slider only sets what the next press writes), and **Restore opacity** puts back the file's, also inside an assembly made transparent; edges, curves, vertices and points keep theirs. A node with an override of its own has an eye after its name in the tree (crossed out when it hides the node; its tooltip says what's overridden). Right-click a row (a long press on a touch screen) for **Hide** and **Show**, which set that node's own visibility at once (as Override Appearance... would, the rest of its override kept; Hide takes away a reveal of its own first), **Reveal**, which reveals it (see below), Hide and Show greyed where they would change nothing (Hide on what's hidden already, by itself or something above it; Show on what's shown), and Reveal, on what's revealed already, **Exit reveal** in its place, which clears every reveal, **Remove Appearance Override** (for a node with one), which clears it at once, **Hide others**, **Show others** and **Show all** (as in Selection: Hide others and Show others on the node right-clicked, or the selection it's in; these three, and Selection's, also take away every reveal), and **Override Appearance...**; when the row right-clicked is selected along with others, Hide, Show and Remove act on the whole selection and say how many (`Hide 5`, `Hide 8.5k` past 999; Remove counting those with an override, and offered if any has one), and Override Appearance... still on the row right-clicked alone. Below them are Selection's actions: **Select parent** and **Select children** on the same nodes as Hide, **Select none**, **Select all**, **Invert selection** and **Select by ID...**, **Hide selected**, **Show selected** and **Reveal selected** (on the selection, whatever was right-clicked; **Exit reveal** while anything is revealed) as in Selection; then, where it has any, the node's errors and warnings, **2 Errors, 1 Warning...** (for the node right-clicked, not the selection), which opens the errors and warnings dialog with those alone: an assembly's own and everything's below it, a part's own and those of everything in its B-rep model (its faces, edges, curves, ...), a face's, edge's, curve's, vertex's or point's own and its part's that name it (a face that failed to mesh); a top node's include the file's own, which no node holds. Right-clicking a row moves the tree's focus (the outlined row the arrow keys move from) to it, leaving the selection as it is. a panel that floats over the page without blocking it (the view and the tree keep working; drag it by its title, close it with its x or Escape; right-clicking another row, or selecting one node alone, shows that node in the same panel: it shows whichever came last, and selecting several nodes or none leaves it as it is): **Visibility** (Inherit, Hide, Show), **Opacity** (Inherit, Transparent, Default: the file's own) and **Triangle edges** (Inherit, On, Off: where nothing sets them, Rendering's Triangle edges decides) and **Reveal** (Inherit, Reveal, None). While anything is revealed, what's revealed (itself or through something above it) draws as it would, and everything else is a ghost: its faces at Rendering's **Reveal alpha** (0.25 by default, whatever their own opacity or override), only the nearest ghost layer at each pixel blended over what's behind (so ghosts don't pile up into a fog over what's revealed), their edges, curves and points not drawn, no section caps, and not picked (clicks reach what's revealed behind them), each Inherit when the node has no override of its own, with a slider and a box for the alpha, which take input only while Opacity is Transparent and otherwise show the opacity the node draws with (inherited, or the file's); every change takes effect at once, on exactly that node's override (there's no OK or Cancel). Dialogs can be dragged by their title. Hidden rows stay in the tree, greyed, as does everything below them. Hiding a face, or making it transparent, does so in that placement of its part only. A tab at the middle of the tree's right edge, always on screen (at the window's left edge while the tree is closed), opens and closes the tree with a click or tap, eased (its chevron points the way it will move; **Show the tree** and t do the same), and drags its width, down to nothing: let go narrower than 24 pixels and the tree closes, opening again at the width it had. With a mouse the whole right edge drags it too, and a double click there goes back to the default width. The width is remembered in the browser. Names are never cut short: when they don't fit, the tree scrolls sideways. While a model loads or is meshed again, a spinner after a row's name marks a part still to be healed or meshed and every assembly holding one but the top one (its tooltip says still healing or still meshing), so the last stragglers are easy to find: a green cross in a ring while the part is still to be healed (an assembly's while any part in it is), then a blue triangle until it's meshed (every part is healed before any is meshed); a part's faces, edges and vertices have none of their own, as a backend meshes the part whole. The status line's spinner is a plain ring while the file is read, the healing one while healing (the status saying how many parts are healed), then the meshing one. Faces that failed to mesh, and parts that did (an error or a timeout), are shown in red with a broken icon, as is each assembly holding such a part (in red with its own icon, the top node excepted), and in the 3D view their faces' outlines, taken from the STEP file, are drawn where the faces should be in Rendering's **Alert colour** (red by default), over everything, even what's in front of them; clicking an outline picks its face. Each face's mesh is judged for its use (B-Rep Meshing's **Target**, rendering by default, `docs/triage.md`: complete, sewn, its area against the area on the exact geometry, folds, and the rest); a face whose mesh is in error is withheld, left without triangles, with an error naming it, and a face with no triangles is red (Details gives the error's reason as its cause); a face only warned of keeps its mesh and isn't red; the tree marks failed, without outlining in red, a face at a defect of its part's mesh (where the mesh isn't a closed, oriented manifold: an edge used once, twice the same way or more than twice, or a vertex whose triangles aren't one fan; Details says so), and for a part only some of whose faces failed or are at such a defect, and the 3D view draws the mesh edges at the defect in red over everything, both only where the defect is an error (under Manufacturing or Analysis; the Rendering target only warns of it, and nothing is marked or drawn); the red outlines are drawn in front of the black edges along them. Details says which, with the face's area and its mesh's.
- **Selection**: a click or tap on the model (one that doesn't move the view) picks what's under it at the **Pick** level: an assembly, a part (the default), or (**Face, edge, curve, vertex**, which shows them in the tree) a face, edge, curve, vertex or point. With **Multi-select** on (the default) a click or tap adds what's under it to the selection; with it off it selects that alone, and ctrl/cmd/shift-click adds; either way a click or tap on something selected takes it out of the selection, and a click on nothing clears the selection only with Multi-select off (**Space** or **Select none** clears it). A right-click on the model (one that doesn't move the view: a right-drag pans) or a long press with a finger picks the same way but leaves the selection as it is, and opens the tree's context menu for what it picked (see **Tree**), headed by what was clicked as its tree row shows it (its icon and name), with **Pick...** above Select parent: a panel that floats over the page without blocking it (the view can be turned and clicked while it's open; drag it by its title; asked for again, it shows the new list in place, one at a time) listing everything drawn along the line of sight through the point right-clicked, at the Pick level, nearest first, each once (what's hidden, cut away, or a vertex while Vertices is off isn't listed; edges and vertices within 4 pixels of the line are), as the tree's rows (icon and name), scrolling through any number of them (only the rows in view are drawn). The mouse over a row highlights it and its node as in the tree; clicks, shift-clicks, ctrl/cmd-clicks and multi-select select as on the tree's rows, the rows drawn selected and the tree following. A cursor (outlined) starts on the first row and stays on one until the dialog closes, its row and its node in the view drawn in the highlight colour (the node's lines over everything, as alerts are, so it shows behind what's in front of it); the up and down arrows move it, a click moves it to the row clicked, dragging its row takes it along the rows (as the tree's cursor), Enter and Shift+Enter click and shift-click its row; Escape or its x closes it, as does opening another model; and its selections are recorded as the selections they made; every click, left or right, moves the tree's focus (the outlined row) to what it picked, its branches unfolded, or back to the first top node on nothing. What's hidden, or cut away, isn't picked, nor are vertices while **Vertices** is off. The face under the pointer decides, except that its own part's edges, curves, vertices and points within 4 pixels win over it (so they can be picked; a vertex or point before a line), as do wireframes in front of it; off the model, a vertex, point or edge within 4 pixels is picked. With a mouse, what the pointer is over is highlighted at the **Pick** level in Rendering's **Highlight colour** (yellow by default), apart from the selection: an assembly, a part or a face by a silhouette around it (**Highlight width**, 2.5 pixels by default) (its faces, edges and vertices), dimmed where something else is in front of it; an edge or curve drawn fatter, a vertex or point larger; nothing while a button is down, or on a touch screen. The selection is the tree's too, and is tinted in Rendering's **Selection colour** (orange by default; a selected face by an overlay); **All instances** also tints, in blue, every other placement of the selected parts. **Selected details** (in **Selection**, just after All instances; on by default) shows what's selected: for one node its name, its place in the tree and, for a part, which of its part's placements it is ("Placement 3 of 8") and what a placement's stretch baked into it made it ("Stretched: a mirrored copy of nut"); for a face or edge its surface or curve with its parameters (a cylinder's radius and axis, a cone's half-angle, a torus's radii, a circle's radius, centre and axis, ...; for a B-spline its degree, control points and knot spans), for a vertex or point where it is in its part's frame; for faces, parts and assemblies the area on the exact geometry (the oracle's, with its error estimate, where it measured the faces); for parts and assemblies the volume of their solids, outer shells less voids, on the exact geometry (the oracle's, measured by **Heal B-reps**, with its error) and of the mesh, each placement counted; then the triangles and their area, the line segments (edges, curves) and their length, and points, in millimetres (in the view's top left; with nothing selected, it describes what the mouse highlights, in the 3D view or the tree, headed "Highlighted" instead of "Selected", for as long as it's highlighted; it fades 5 s after it last changed while it says "Nothing selected."). **Select parent** selects the selection's parents, **Select children** their children as the tree shows them (an assembly's placements; a part's groups, and a group's faces, edges or vertices, only while **Faces, edges, curves, vertices** is on; where there are none, the selection stays as it is), **Select none** nothing, and **Select all** everything a click could select at the **Pick** level and isn't hidden: every part, every part's assembly, or every face and every part's edges and vertices groups; **Invert selection** selects what Select all would, less what's selected now. Every selection made outside the tree (picks, these buttons, Select by ID) shows in the tree, its branches unfolded. **Select by ID...** asks for STEP instance ids, typed or pasted (separated by spaces, commas or lines, each `#123` or `123`), and selects what has them: an assembly by its occurrence or product, a placed part by its occurrence (NAUO), every placement of a part by its product or its shape representation, a face, edge, curve, vertex or point by its own (turning on the tree's detail), each shown selected in the tree, its branches unfolded; the status line says which weren't found. Details lists the selection's STEP ids too (cut short past about 50 characters), and for a face that failed to mesh, why, where its backend said (our own tessellator, kerne, does: "Cause: noConvergence: meshed past its deflection ..."). The status line (bottom left) says what a load is doing (importing, with a STEP file's phases: reading, reading its structure, making parts with a percentage, assembling; then the parts shown, edges found and parts meshed, counted) and fades 5 s after it last changed.
- **Section**: up to three planes, one across each world axis, each at a position along it (the sliders span the model) with the side above it cut away (**Flip** for the side below). Where they cut a closed part, a cap shows the cut, hatched with lines at an angle and spacing of the part's own (one of 6 angles and 3 spacings, the widest 1/60 of the model's size), fixed on the model as if painted on it, in a **Cap style**: **Part colours** (each part's colour, lines a darker shade of it, as Onshape draws them; the default) or **Drawing** (beige, two beiges alternating between part colours, black lines, as in a drawing). **Hatch width** sets the lines' width in pixels, the same at any zoom (1.33 by default, as the cadrender prototype draws them). A part is closed as the file says (STEP: every face of the part in a closed shell, a solid's; not if one is in an open shell), or where it doesn't say (glTF and three.js files, a STEP geometric set's surfaces), as its triangles close up (a glTF mesh's primitives are one part, as Onshape writes a primitive per face), up to gaps narrower than 0.1 % of the part's size. Picks skip what's cut away, and a pick on a cap picks the part it cuts (at the point on the plane; `cadViewer.pickAt` says `cap`), as does the zoom at the cursor. Each model loaded starts with every plane off.
- **Rendering** (in order: **Antialiasing (SMAA)**, **Edges**, **Vertices**, **Triangle edges**, **Mesh edge detection...**, then three folders, folded at first: **Appearances**, with Highlight colour, Highlight width, Reveal alpha, Selection colour, Alert colour, Custom background and Background, Edge lines and Edge width; **Lighting**, with Shininess, Specular, Ambient light, Headlight and Reset lighting to defaults; **Ambient Occlusion**, with Ambient occlusion and its intensity, radius and quality): Phong faces with their edges, the edges as **Edge lines** **Fat** (three.js's fat lines, **Edge width** CSS pixels wide, 1.5 by default) or **Thin** (WebGL's own, one device pixel; the default on phones and tablets, whose GPUs fat ones would cost more), **Vertices** (off by default; `&vertices=1` in the address: each B-rep vertex as a round, antialiased dot in its edges' colour, a selection's tint too, 1.5 times the edge width across with fat edges but at least 3 pixels more than the line, and 2 pixels more than the line with thin ones; hidden parts and section cuts apply; none for mesh files, which have no B-rep), **Shininess** and **Specular** (the faces' highlights), the **Ambient light** and the **Headlight** (a light from over the viewer's shoulder, turning with the view), **Reset lighting to defaults** (those four only), **Highlight colour**, **Highlight width** and **Selection colour** (see **Selection**), **Alert colour** (what's drawn over everything to stand out, red by default: the outlines of faces that failed to mesh), **Triangle edges** for inspecting the tessellation (every triangle's edges over the faces: off, the selection's only, following it, or all; hidden parts and faces and section cuts apply to them too; `&triangleEdges=selected` or `all` in the address), **Reveal alpha** (the opacity of what isn't revealed while something is: see Tree's Reveal; `&revealAlpha=` in the address), **Mesh edge detection...** (a panel that floats over the page without blocking it, dragged by its title: detects edges again from the meshes' triangles, every part's or with **Selection only** the selected parts', where the triangles on either side meet at more than the **Angle threshold** (10 degrees by default) or the edge has one triangle, positions within the **Weld tolerance** (1 um by default) being one vertex; each part's go to its **detected mesh edges** in the tree, beside any B-rep edges, so they can be compared; the values are remembered in the browser and used by every later load's own detection too, **Defaults** restoring them), ambient occlusion (N8AO, its radius in screen pixels as models are viewed at every scale; intensity, radius and quality adjustable) and SMAA antialiasing, each of which can be turned off. Every format gets the same Phong materials (glTF's and three.js's own materials give only their colour and opacity; textures aren't read, and a warning says so). Colours: STEP's are sRGB (the convention every writer follows), glTF's linear as its specification says, except Onshape's glTF files (their `asset.generator`), whose colours are the same sRGB numbers as its STEP files' and are read so, so a model looks the same either way, and as in Onshape. Transparent materials are drawn as three.js does, sorted whole objects at a time. **Custom background** with **Background**, a colour picker, for a 3D view background of your own instead of the theme's (the picker is enabled only while it's on; both remembered in the browser).
- **B-Rep Meshing** starts with **Device**: the kind of device the viewer thinks it's on, **Auto (phone)**, **Auto (tablet)** or **Auto (desktop)**, from the screen's size (not the window's), the primary pointer and the touch points, which you can override (remembered in this browser) with **Phone**, **Tablet** or **Desktop**. Phones and tablets mesh **coarse** by default, with at most 3 workers; desktops **medium**, the library's default. Then the backend (kerne, our own tessellator, the default, OCCT or SMLib; the deployed viewer keeps every backend's module for offline use, so each is there when chosen), the **Fallback** (the backend that meshes again the faces the first meshes in error under the rendering target, and the parts it fails, each face's better mesh kept: SMLib by default, any other backend, or none; the backend itself means none; a part meshed by it has a warning saying why), the **Target** (what the meshes are for, `docs/triage.md`: **Rendering**, the default, **Manufacturing** or **Analysis**, each with its own limits for a face's mesh: a face past its error levels is withheld, red, with an error saying why, and is meshed again by the fallback, which analysis also asks for a face that only misses a limit; `target=` in the address), the **Profile** (coarse, medium, fine, as `stepconv`'s, or custom: moving the deflection or either angle makes it custom; **Defaults** goes back to the device's profile), the deflections (**Deflection (mm)**; **Angle (degrees)** between faces' normals and **Edge angle (degrees)** along edges, independent, the edges' half the faces' in every profile), **Timeout** (the seconds a part may take before its worker is stopped and the part counted failed, 60 by default, 0 for no limit; a part that timed out is tried again with a longer limit, even from the cache), the IndexedDB cache (on by default; its limit 5% of the browser's storage quota, from 256 MiB to 1 GiB, 256 MiB on phones and tablets; it can be cleared, and each new build of the viewer empties it the first time it runs, before meshing anything; the parts it holds are meshed first, so they show at once, then the rest largest first, healing too going largest first), and **Heal B-reps** (cad-heal's healing of each part's model, in the meshing workers before it's meshed, so what's meshed and exported is the healed model; off by default while healing costs far more than the import it follows, cad-heal's `HEAL_BY_DEFAULT`), with **Healing fixes** (each fix on or off, and **Fit (mm)**, the tolerance p-curves healing makes for bare uses are fitted within; closed at first), and **tess-kerne** (closed at first; read only where kerne is the backend or the fallback): **Min angle (degrees)**, the smallest angle its refinement aims for in the triangles (10 by default, its own; 0 none; at most 30), and under **Debugging**, **Keep faces that would fail**: faces it would fail for their mesh (past the deflection, at its point cap, triangles turned against the surface) kept as meshed, so their triangles can be seen and no fallback meshes them, not judged by the Target, never cached, the model's backend then saying so (`(debugging: tess-kerne keeps the faces it would fail)`); **Mesh again** meshes the model again with them from its B-rep models (no reading of the file again; where the healing settings changed, the models are healed again in place from the source's values healing kept, as healing the file afresh would, but a stray pole moved before stays moved, said; each part keeps its mesh until its new one arrives, and a part that fails this time is shown as a fresh load would show it), keeping the view: the camera, section planes, what's hidden and selected, and the tree's expanded rows and scroll position (the status line says how many hidden or selected nodes weren't found again, such as the faces of a part that failed this time; once it's done, a dialog lists their paths; where the models already read can't be meshed again, the file is read and meshed again, and a dialog says why). Files are always read (and STEP files healed, meshed and exported) in a worker, the model worker, off the page's thread; each part's exact geometry (its B-rep model, with healing's analysis of it) is handed to the page once that part is meshed, and lent back to the worker to mesh again or export, never copied. Once a file is meshed (or meshed again), its errors (from reading it, from healing it (tolerances grown past their limit) and from meshing: parts that failed to build or mesh, or ran out of time, faces that failed to mesh or whose meshes were in error under the target and withheld, which are outlined in red, and edges along which the mesh is open), if any, are listed in a dialog with its warnings (OCCT's messages, shells turned over, ...) and, apart, the target's warnings (faces whose meshes are kept but miss one of its limits, such as triangles' smallest angle, and how many per part; not counted in the dialog's title or the status line, as nearly every mesh has some), after a line saying how many parts were meshed by the primary backend, by the fallback (the whole part) and by the primary with some faces by the fallback, naming each backend, and how many of the last load's or Mesh again's mesh requests (a part's, or the fallback's for a part or some of its faces) the mesh cache answered and how many were meshed anew, by each backend (with the cache on): a list of each kind, scrolling on its own, or "None.", each row with the STEP instance it came from and, for faces that failed to mesh with kerne, their causes on a line after the message, each with its faces; **Copy error IDs** and **Copy warning IDs** (both lists of warnings) copy each kind's instances' ids (`#12 #345`), for Select by ID, each disabled when that kind has none. The dialog opens by itself only when there are errors; warnings alone are only counted, and the status line ends with the counts (`2 errors, 1 warning (details from the About box)`; nothing for none). None of this goes to the browser's console: what an operation has to say beyond the status line (an export's warnings, what Mesh again didn't find again, a replay's divergences, a file that can't be opened) is in a dialog once it's done.

#### Keyboard Shortcuts

| Key | Where | Does |
|---|---|---|
| **f** | the page | zoom selected (zoom all with nothing selected) |
| **1** to **6** | the page | look along an axis: front, back, left, right, top, bottom |
| **7**, **8**, **9**, **0** | the page | the isos: top, front, right; top, right, back; top, back, left; top, left, front |
| **shift** + **1** to **0** | the page | the same view, as if Fit were the other way |
| **h** | the page | hide selected |
| **s** | the page | show selected |
| **t** | the page | show or hide the tree |
| **g** | the page | cycle triangle edges (selected or all to off; off to selected where something is selected, else all) |
| **e** | the page | pick faces, edges, curves and vertices (with the tree's detail and Vertices), or back to parts |
| **r** | the page | reveal selected, or exit reveal while anything is revealed |
| **Space** | the page | select none |
| **up**, **down** | the tree | the focus (outlined row) to the previous or next row at the same level, or to the parent's |
| **right**, **left** | the tree | the focus to the first child (unfolding the row), or to the parent |
| **shift** + **up**, **down** | the tree | move the focus, selecting row by row |
| **Home**, **End** | the tree | the focus to the first or last row |
| **ctrl** + **Space** | the tree | toggle the focused row's selection |
| **Enter**, **shift** + **Enter** | the tree | click, shift-click the focused row |
| **up**, **down** | Pick... | move the cursor |
| **Enter**, **shift** + **Enter** | Pick... | click, shift-click the cursor's row |
| **Enter** | a dialog's one-line field (Load URL...) | its main button |
| **ctrl**/**cmd** + **Enter** | Select by ID...'s box | Select |
| **Escape** | a dialog, panel or menu | close it |

The page's keys act anywhere but in a form field (text, checkbox, pulldown), a dialog or a panel, and not with a modifier held (but shift with a digit); each does what its control does and is recorded as it. Each control shows its key, greyed, after its name: where there's a mouse or trackpad, and on a touch screen once a key has been pressed outside a text field (a keyboard attached; remembered in the browser).

### Driving It

**Links**: a page's address carries the view, so **Link to this view...** (File) shows a link that shows someone else exactly what you see, and a link can be written by hand; the model is linked as `model=`, by its path within the content root where it's below it, so the link works wherever the viewer is served with that content (the dev server, the deployment's demo models), else by its path on the server or its URL. The view follows after `#`, which browsers never send to the server, so a link can be as long as a view needs (servers refuse long queries: GitHub Pages one over about 8 KB, the dev server about 16 KB); the same parameters in the query, as older links have them, are read too (the fragment's first where both give one); `deterministic` and `controls=0` are the page's own options and go in the query. A link leaves out what is the device's own default (the meshing profile, medium on desktops and coarse on phones and tablets; the edge style, fat on desktops and thin on phones and tablets), so the same link meshes and draws as each device would; **Include device defaults** (in the same dialog, off by default, remembered in this browser) puts them in anyway (`profile=`, or the deflections where custom, and `edgeStyle=`), so it shows the same on any device. All optional, applied once the model has loaded:

| Parameter | Meaning |
|---|---|
| `view=iso` | an axis view, turned about the target (at once): front, back, left, right, top, bottom, iso (the world's: +X -Y +Z, Z up), isoX, isoY, isoZ (the file's axes) |
| `camera=px,py,pz,tx,ty,tz,ux,uy,uz,h[,x,y]` | the camera exactly: position, target, up, the view's height in world millimetres, and the pan (millimetres along the view's right and up) |
| `cut=x:12.5`, `cut=y:-3:flip`, `cut=none`; `caps=0` | section planes (repeated; `flip` cuts away the side below); caps off |
| `ao=0`, `smaa=0`, `edges=0`, `shininess=50`, `aoIntensity=3`, `aoRadius=16`, `aoQuality=Low` | rendering |
| `tree=0`, `detail=1`, `pick=assembly\|part\|detail`, `instances=1` | the tree panel, its faces/edges/curves, the pick level, all instances |
| `hide=<path>`, `show=<path>`, `alpha=0.3:<path>`, `alpha=default:<path>`, `tri=on:<path>`, `tri=off:<path>`, `reveal=<path>`, `unreveal=<path>` | (repeated) the appearance overrides, exactly these: nodes hidden, nodes shown inside something hidden, opacities (`default` the file's own), triangle edges, and nodes revealed or not revealed inside something revealed, each holding for what's below the node unless overridden there |
| `select=<path>` | (repeated) these selected |
| `face=445`, `part=453` (`#445`, several by spaces or commas, or repeated) | once the model has meshed (with the address's `backend=`, `keepFailing=`, `heal=`, `linearDeflection=`), the faces and parts with these STEP ids selected as Select by ID selects them (faces through the tree's detail, turned on), revealed in the tree and zoomed to; an id that matches nothing said with the address's problems in the status line |
| `deterministic` | one pixel per CSS pixel whatever the screen, so screenshots compare across machines |
| `heal=1`, `heal=0`; `healOff=strayPole,pcurveEnds`, `healOn=pcurveMissingOnFreeForm`; `healFit=0.001` | **Heal B-reps** for the model the address opens (address only, not in links made); fixes off or on from cad-heal's defaults (`pcurveMissing`: the elementary and free-form ones), and the fit tolerance in mm (**Fit (mm)** under **Healing fixes**), which turn healing on |
| `backend=kerne`, `fallback=none`; `minAngle=0`, `keepFailing=1` | the backend and fallback (`occt`, `smlib`, `kerne`; the fallback also `none`) for the model the address opens, and tess-kerne's **Min angle (degrees)** and **Keep faces that would fail**, those two only where kerne is the backend or the fallback (address only, as healing) |
| `profile=fine`; `linearDeflection=0.01`, `angularDeflection=10`, `edgeAngularDeflection=5` | the meshing's **Profile** (`coarse`, `medium`, `fine`, `custom`) for the model the address opens, or its **Deflection (mm)**, **Angle (degrees)** (between faces' normals) and **Edge angle (degrees)** (along edges), any of them making it custom (the others as the controls have them: the two angles are independent); any positive deflection, below the control's least too (address only, as healing; links made carry the open model's where it isn't the device's profile) |
| `controls=0` | the controls hidden (`kerne-gui shot` asks for it: its picture is of the view alone, so fits centre in the whole view) |

What can't be applied (an unknown path, a malformed value) is said in the status line. Nodes are named by **paths** that stay the same from one load to the next: occurrence names from one of the file's roots down (a placed part's its placement's, else its product's, else its part's: one node, so `as1/l-bracket-assembly:2/nut_3`, not `.../nut_3/nut` as before 2026-11-01), joined by `/`, each followed by `:k` for the k-th sibling of that name (k > 1), with `%`, `/` and `:` in names escaped as in URLs; below a part, its groups `faces`, `edges` and `vertices`, and below those `face#<STEP id>` (in glTF and three.js files without our extras, `face#<k>`, the primitive's or group's number), `edge#<id>`, `curve#<id>`, `vertex#<id>` and `point#<id>` (the kind alone where there's no id; `found` for a mesh file's found edges), as in `as1/plate_1/faces/face#123`. Older paths are still read: a face's straight below its part (`as1/plate_1/face#123`), and `curves` and `points`, read as the edges and vertices groups.

**`window.cadViewer`**, for scripts and the browser's console (`src/automation.ts`; version 5, which changes only by additions: version 1 had centring, removed 2026-10-30; in version 2 a state's `hidden` was every hidden node, and a face's hiding its part's in every placement, until hiding became the overrides below, 2026-10-31; in version 3 a leaf product's placement was two nodes, its occurrence and its part, until 2026-11-01; in version 4 the tree's top node was the file, so every path began with its name, until 2026-11-06): `ready` (a promise: the start, `model=` and the view in the address, done), `load(url)` (resolves with the load's report once every part is meshed), `idle()` (nothing loading and the last frame drawn), `state()` (the view as the link has it, plus the model's name, URL, counts, bounding sphere and parts), `apply(state)` (returns what couldn't be applied), `link()`, `nodes()` (paths, kinds, names, hidden), `select(paths, {add})`, `hide(paths)`, `show(paths)` (each returns the paths that name nothing), `showAll()`, `view(name)`, `zoomAll()`, `zoomSelected()`, `pickAt(x, y)` (fractions of the view from its top left: the path and the point), `screenshot()` (a PNG data URL, drawn then). The controls follow whatever it does.

**`kerne-gui shot <file>`** renders a file below the content root headlessly (Chrome, `$CHROME` or `--chrome`; through the page's `cadViewer`) to a PNG of the view only (the tree closed, unless `--state` opens it; `?deterministic`): `-o <png>`, `--size <w>x<h>` (default 1200x800), `--view <name>`, `--state "<query>"` (more of the view, as in a link: `"cut=x:10&hide=as1/plate_1&ao=0"`), `--json <file|->` (the page's state, the view's link and its status line), `--theme dark|light|auto` (dark by default; auto is headless Chrome's own preference, light), `--background <#rrggbb>` (the view's background instead of the theme's: the pictures above are on `#ffffff`, trimmed), `--heal` or `--no-heal` (Heal B-reps, as `heal=1` or `heal=0`; the fixes by `--state "healOff=..."`). It starts the dev server if needed and leaves it running; it prints the PNG's path, size, the model and its triangles, and the link.

### Recording and Replaying

To reproduce a bug, record what you do: **Recording**, **Record** (or `?record` in the address, from the page's start), then **Download recording**: a JSON file of timed events (`t`, milliseconds from the start): pointer presses, drags and releases on the view and wheel turns, with their positions in CSS pixels from the view's top left; each pick (its pixel, the node picked and the point); selections (from the tree, a pick or the API); controls changed and buttons pressed; Mesh edge detection's values set and each Detect (its values, Selection only, and what it said); the camera after each drag or zoom; files opened (a URL with the size and SHA-256 of what it gave, or a local file's name, size and SHA-256: never its contents); calls to `cadViewer`; the status line, errors, the view's size; and the whole view at the start and at the end (camera, the planes cutting, caps, every rendering setting, the tree, the pick level, the appearance overrides (hidden, shown, opacities) and the selected nodes, faces' included whether or not the tree shows them, the meshing settings, Mesh edge detection's values, and the model with the settings it was meshed with; the address's view too, for a recording begun with the page), with the browser, the window and its pixel ratio, the tree panel's width (replay sets it, so the view is as wide as it was), and what it was recorded on (`client`, as About's **Client details** shows it: the device class detected and in use, the browser, its engine and the OS, the screen, the input, display preferences, CPU threads and memory, WebGL's version, the GPU, its limits and extensions, and the web features the viewer uses; nothing that identifies you, such as your language, time zone or the page's address). Replay meshes the model as it was meshed then (its settings set before it loads, whatever this browser's device would choose; the device remembered here is left alone; Mesh edge detection's values too, remembered in this browser as the panel remembers them), then sets the view as it was; not recorded: planes that are off, the theme, the Details and Multi-select switches, which folders are open, and the tree's expansion and scroll.

**Replay recording...** asks for the recording alone. If the model open is the one the recording was made with (the same SHA-256), the replay starts; else a dialog names the recorded model (name, size, SHA-256, and its URL if it came from one) and offers **Open file...** and **Open URL...** (the recorded URL filled in). A file whose hash differs isn't loaded: an error dialog shows both files' names, sizes and hashes, and the replay stops. Then it replays in the page at the recording's pace, so you can watch it: each step waits for its recorded gap after the last (pauses longer than 3 seconds are cut to 3), drags turn the camera over the drag's time with a marker where the pointer was pressed, each control is shown as it changes (its folder opened, the control flashed; the folders close again at the end), and **Stop replay** ends it. Order comes first: a step starts only once the last is done (a load meshed, Mesh again finished), so a step slower than it was makes the replay slower, never out of order. Replayed are controls, selections, loads, Mesh edge detection's values and runs (each run compared with what it said then), the camera after each drag or zoom (pointer moves themselves aren't replayed: the controls capture the pointer), and each pick at its recorded pixel through the view's own picking, compared with what was picked then. It reports divergences: a pick landing elsewhere, a file not given, a control gone, a view of another size at a pick, an end state that differs (the page's **Replay recording...** counts them in the status line and lists them in a dialog once it's done). `cadViewer.record(on)`, `recording()` and `replay(recording, { files, urls, openModel, realtime, maxPause, signal })` do the same from scripts (`openModel(model)` opening each recorded model, as the dialogs do; as fast as the viewer allows unless `realtime`, as are `kerne-gui replay`'s).

**`kerne-gui replay <recording.json>`** replays headlessly at the recorded window's size and pixel ratio, finds local files below the content root by name and size, writes the view at the end (`-o`, `--json` for the report and state, `--theme` as for `shot`), prints the divergences, and exits 3 if there were any. Timing-dependent behaviour (a click while a model is still meshing) replays only approximately, as each step waits for the viewer; the timestamps say when things happened.

### What the Viewer Does with Files

**STEP files**: a STEP file is parsed in a worker, so the page stays responsive (the bicycle's longest task on the page: 64-116 ms, against 410 ms parsing on the page). Its assembly appears at once and its parts as they are meshed, by a pool of workers (one less than the cores, at most 8; at most 3 on phones and tablets, as **Device** says); the view zooms to the first part, and to the whole when the last is done, unless it has been moved meanwhile. Opening another file while one is meshing stops the meshing. Parts are drawn with their B-rep edges (in glTF and three.js files, ours written with or without extras, their `edges`); parts without any get edges detected from their triangles, where faces meet at more than 10 degrees (or the angle **Mesh edge detection...** last set).

**Units and axes**: the world is millimetres with Z up. STEP files load as they are (most CAD systems model with Z up, some with Y); glTF and three.js JSON files (metres and Y up at their root, ours included) are turned and scaled to it by their importers; 3MF files are Z up already (the build platform's) and scaled from their unit. The page draws only when something changes, at most 30 frames a second.

**Phones and tablets**: on a narrow screen the tree and the controls start closed (each opens over the view; the tree 140 pixels wide by default, dragged by its tab to as little as 40 pixels from the screen's edge); one finger rotates, two zoom and pan, a tap picks; the page doesn't scroll, bounce or offer its long-press menu over the model; meshing uses at most three workers. iOS (Safari's engine, whichever browser) is supported as far as it goes, and has no full screen on iPhone.

### Building and Deploying

```sh
npm run build -w kerne-gui          # writes packages/kerne-gui/dist/ (about 12 MB, most of it OCCT's module)
```

`packages/kerne-gui/dist/` is the whole app, to copy to any web server, at any path (its URLs are relative: the browser check serves it from `/kerne/` by a plain static server). The server needs nothing special beyond content types: JavaScript for `.js` and `.mjs` (module scripts refuse anything else) and `application/wasm` for `.wasm`. A build has no `/content/`: it loads files by URL (its own server's, or another's that allows cross-origin requests) or from the device.

**GitHub Pages**: `npm run deploy-viewer` (`scripts/deploy-viewer.sh`) builds the viewer and force-pushes the build as the only commit of the `gh-pages` branch, so it is served at `https://<owner>.github.io/<repository>/`. The first deploy creates the branch; then, once, in the repository's Settings, Pages, choose to deploy from the `gh-pages` branch, its root (it can't be chosen before the branch exists). It deploys only a clean commit that is already on the remote (so the source `licenses.md` points to is public), with the backends' modules as built on this machine (git doesn't hold them); `--dry-run` builds and commits in a temporary directory without pushing. Each build also holds this README and the STEP tutorial as PDFs (`README.pdf`, `step_tutorial.pdf`, made with `scripts/md2pdf.sh`, which fetches Typst the first time; linked from About, not precached), so they're published on the `gh-pages` branch, its one commit, rather than committed to `main`. The demo models in `test_corpus/demo/` are copied into the build's `content/demo/` (not precached by the service worker), so `https://ncotb.github.io/kerne/?model=demo/rpbp-ap242.step` loads one, as does `demo/ohmm-ap242.step` in **Load URL...**, or About's **Load demo model...**. That lists the models in `content/demo/catalog.json`: `node scripts/demo-catalog.ts` writes it (every file below `test_corpus/demo/` the viewer reads, by its extension, with its path and size in bytes; not dot files), and the deploy commits it when it changes (and pushes it). The deploy takes the demo models as committed, and refuses to run while any are added, changed or removed but not committed. **Demo models alone**: `npm run deploy-demo` (`scripts/deploy-demo.sh`) updates the catalog, commits `test_corpus/demo/` (only it) when anything there changed and pushes it, then force-pushes `gh-pages` with its `content/demo/` replaced, the app as deployed (its version unchanged, so viewers see no update badge); it refuses while the branch has other unpushed commits, and `--dry-run` builds the site in a temporary directory from the demo directory as it is, committing and pushing nothing.

**Offline**: a build is a progressive web app. Its service worker (in builds only, and only over https or on localhost) caches everything the app needs on the first visit, every backend's module included (about 17 MB in all, OCCT's 7), so the device can use it with no network afterwards, opening local files and meshing STEP. A new build is picked up at the next load when online, or, once the update badge has appeared and turned bright, at the first reload. Browsers can also install it as an app.

**Licenses**: a build bundles OCCT (LGPL-2.1 with the Open CASCADE exception, in `kerne-occt`'s module), SMLib (Apache-2.0), our own tessellator (`tess-kerne`, with Eigen's headers, MPL-2.0), three.js, Draco's and meshoptimizer's decoders, Headless Tree and N8AO; `dist/licenses.md` says what's under which license, with the license texts (the npm packages' as Vite collects them, then ours, OCCT's and SMLib's in full). Serve it with the app.

### Phones, Tablets and https

`--lan` makes the server listen on every interface, and `start` prints its LAN addresses: open one on the phone or tablet (same network). On the LAN it always serves https, since over plain http a LAN address isn't a *secure context* and the browser would withhold what needs one (the service worker, so offline use; the File System Access picker; Web Crypto; cross-origin isolation). On localhost it serves plain http unless `--https` asks otherwise (localhost is a secure context anyway). A deployment to GitHub Pages (`npm run deploy-viewer`, above) is often the easier way to try a change on a phone. The certificates:

- **`--https self`** (what `--lan` takes alone): a self-signed certificate made on first use (`@vitejs/plugin-basic-ssl`). Each browser warns once and must be told to proceed (Chrome: "Advanced", then "Proceed"); Chrome still refuses to register a service worker under a certificate error.
- **`--https mkcert`**: a certificate from a local certificate authority that each device trusts; everything works, at the cost of installing the authority on each device. Once, on the computer running the server:

  ```sh
  brew install mkcert                  # or see https://github.com/FiloSottile/mkcert
  mkcert -install                      # trusts the local authority on this computer
  mkdir -p packages/kerne-gui/.cert
  mkcert -cert-file packages/kerne-gui/.cert/cert.pem -key-file packages/kerne-gui/.cert/key.pem \
    localhost 127.0.0.1 "$(hostname)" "$(ipconfig getifaddr en0)"   # the LAN address (macOS); add any others
  ```

  Then on each phone or tablet, install the authority's certificate, `rootCA.pem` in the directory `mkcert -CAROOT` prints (send it by mail, AirDrop or a USB cable). **Android**: Settings, Security, Encryption and credentials, Install a certificate, CA certificate (the menu names vary by maker). **iOS and iPadOS**: open the file to download the profile, install it in Settings, General, VPN and Device Management, then turn on full trust for it in Settings, General, About, Certificate Trust Settings. If the computer's LAN address changes, make the certificate again with the new one. The `.cert` directory is ignored by git.

### Checks

Its unit tests run with `npm test`. `node packages/kerne-gui/test/browser-check.ts` (by hand; needs `kerne-occt` built and the corpus) loads a corpus assembly in headless Chrome as STEP (meshed in the page's workers) and converted to GLB with Draco, glTF with meshopt, three.js JSON and 3MF (each with and without extras), served by the dev server, comparing the triangles, the B-rep edges' segments, and the world box in millimetres with what the scene says; it also checks edges found for a GLB without them, a phone (emulated: closed panels, a tap with touch events), and camera flights (zoom all, zoom selected and the views eased over a second, a view turning about the target, input stopping a flight), fitting beside the controls (open and folded, in a wide window and the whole view in a narrow one; picks checked against what's drawn there too), zooming while the bicycle (`Median_cx-fs01_bicycle.stp`) loads (fitted to its estimated sphere before any mesh, then only out, at most once a second, everything inside the sphere at the end; not after the view is moved), replacing the bicycle while it meshes (the meshing stops, the cache answers the next load, OCCT and SMLib mesh when chosen); `SHOTS=<dir>` saves a screenshot of each page, `ONLY=<check>,...` runs only the checks named (each check's name and time go to standard error as it runs), `EXTRA=<file>,...` also loads those files and prints what the page reports (the bicycle: 3.8 s from opening to the last part, 875,317 triangles, in headless Chrome on an Apple M4, cache empty), hover highlights (a part's silhouette in sight and dimmed behind another part, by pixels; a part hidden whole outlined dim only; a face's; an edge's and a vertex's marks wider than they are; nothing while dragging or once the mouse is gone; hidden edges not drawn as ids; a part hidden and picked at once not picked; a part cut, alone, outlined in sight along its cap), hovering in the tree (the row in the highlight's colour, its node highlighted in the 3D view; rows scrolled under the mouse; none once it leaves, nor for touch), dragging the tree's cursor (real mouse and touch input: the node reached highlighted, nothing selected, the rows scrolling past an edge; Pick...'s list's alert following), the automation interface (nodes by path, select, hide, a pick, a screenshot; a view taken as a link and opened in another page gives the same state, and the controls follow), `?deterministic` (one pixel per CSS pixel at a screen scale of 2, screenshots that repeat) and `kerne-gui shot` (a PNG of the size asked for, the scene's triangles in its JSON; dev server only), recording (a session driven by real input and controls, recorded with timed, pixel-placed events, replayed in a fresh page with nothing diverging; a tampered pick, a wrong file said; `kerne-gui replay`), and `BUILD=1` checks a build (`vite build`) instead of the dev server, served at `/kerne/` by a plain static server (the models at `/content/`), what the build holds (one Draco decoder, `licenses.md`, `version.json` and its absence from the precache), a new deployment (the build on the server changed under a controlled page: the update seen, ready once the new service worker has taken over, and shown after one reload), and then offline use: the server stopped, the page reloaded from its service worker's cache and the assembly meshed.

The browser check's Chrome isn't the engine of iOS's browsers, WebKit (where every part once failed while Chrome passed: WebKit had no `Symbol.dispose`). `node packages/kerne-gui/test/safari-check.ts` (by hand, on macOS; needs the backends built and the corpus) builds the viewer, serves it as deployed, and drives Safari through `safaridriver` (WebDriver; Safari opens a window while it runs): the assembly healed and meshed by tess-kerne with SMLib its fallback, and by each backend unhealed, every part meshed with no error; the mesh cache (IndexedDB) answering a reload; a GLB; a pick, a non-blank screenshot and a GLB exported through the model worker. `ONLY=<check>,...` runs only those. On any other host it says it's skipped and exits 0, and so it does, with a warning that Safari wasn't checked, while the screen is locked (Safari stops drawing its page then; unlock it and run it again). Once per Mac, Safari must allow it: Settings, Advanced, Show features for web developers, then Developer, Allow remote automation (the check says so when it isn't). Run it with the full browser checks before a deployment.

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
- **`cad-brep`:** a part's B-rep (curves, surfaces, topology) as one typed buffer, with its builder, views, validation, geometry and JSON, and a C header for backends and kernels (`docs/brep-model.md`); `step-import` builds it. **`step-export`:** a part's B-rep model written as STEP, what OCCT is to mesh from the model.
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

```mermaid
flowchart TD
  bytes --> scan["scan.ts: pass 1"]
  scan --> index["InstanceIndex"]
  index --> decode["decode.ts, strings.ts: pass 2"]
  index --> file["file.ts: StepFile"]
  file --> write["write.ts: Part 21"]
  file --> json["json.ts: raw JSON, NDJSON"]
  file --> subset["subset.ts: subsets"]
  file --> bind["bind.ts: StepModel"]
  bind --> extract["extract/: semantics"]
```

- **`scan.ts`** (pass 1, about 230 MB/s) finds the sections, the header and every instance: per instance its id, start, end and type, and all references in one `Uint32Array`; ids are looked up in a dense table or by binary search.
- **`decode.ts`, `strings.ts`** (pass 2, about 140 MB/s, on demand): an `Instance` is `{id, type, attrs: Value[]}`, a `Value` one of `int`, `real`, `str`, `enum`, `ref`, `bin`, `unset`, `derived`, `list`, `reals`, `ints`, `refs`, `typed` (lists of one kind of number, or of references, are typed arrays from 16 elements).
- **`file.ts`:** `StepFile`, with the header, schemas, data sections, `instance(id)` and `sourceBytesAt(p)`.
- **`write.ts`:** a `StepDocument` to Part 21 byte chunks (subsets copy instances' bytes as they are). **`json.ts`:** raw JSON and NDJSON, both ways (numbers through `lexical-json`). **`subset.ts`:** `closure(roots)`, `buildSubset` (bytes copied, original `#` ids kept), `danglingRefs`.
- **`bind.ts`:** `StepModel`, over the `step-schemas` dictionaries: `types`, `isInstanceOf`, `instancesOf`, `referrers`, and `bind(p)` for named, typed attributes with optional value checks.
- **`extract/`:** a `Reader` over the model for units, placements (ISO 10303-42), products (the tree, placements, representations, instances), styles (`effectiveStyle`) and properties, and `semanticJson`.

Every problem is a diagnostic: lexical tolerances in Layer 1 (lone apostrophes, OCCT's escape leniencies, empty parameters), unknown entities and schema violations in Layer 2 (bound by position), odd placements and units in Layer 3. Nothing fails a whole file but unreadable input.

### Scene Model (cad-scene)

```mermaid
flowchart TD
  scene["Scene (millimetres)"] --> roots["roots: Occurrence[]"]
  scene --> rootParts["rootParts: PartRef[]"]
  rootParts --> parts
  roots --> comp["Component"]
  comp -->|"children: Occurrence[]"| comp
  comp --> refs["parts: PartRef[]"]
  refs --> parts["parts: Part[]<br/>B-rep, levels of detail"]
  scene --> parts
  scene --> mats["materials, layers, overrides"]
  scene --> props["properties, diagnostics"]
```

- **A component** is one product definition, stored once and placed by any number of occurrences (each with the component, a transform and a name); it has its part references, its child occurrences, and optionally an external reference, a material, a name, sources and properties.
- **A part reference** places a part: its transform, material and visibility, and where it places a leaf product, the placement's own name, sources and properties and the product's (`product`). A leaf product, a product whose only content is one shape (STEP: a product and its shape representation), is no component of its own: each placement of it is a part reference in its parent's component, or among the scene's root parts (`rootParts`), so a placed part is one node in a tree, as CAD systems and 3MF show it, not an assembly holding a part of the same name. Every importer ends with `leafParts`, which makes them so (also in files we wrote before this); `placedName` names a placed part (its own name, else its product's, else its part's).
- **A part** has exact geometry (`brep`: its B-rep model, the format it came from, and `outline` for faces that fail to mesh; nothing in it refers to the source file), meshes (`lods`, levels of detail, finest first: each a mesh of triangles, edges, curves and points, from the source file or made by a tessellator, with its deflections and maker where known, and its box), or both; it is in its own unit, with an origin near its geometry, a material and per-face materials, and (`measures`) its faces' areas and perimeters on the exact geometry, by face id, which its meshes are judged by. `tessellateScene` adds its meshes as levels; `chooseLod` picks the one the viewer and the exporters use (one at a time, for now).
- **File metadata** (`Scene.properties`): each importer's `format` and what the file says of itself: STEP's header (`name`, `timeStamp`, `authors` and `organizations` as written, `originatingSystem`, `preprocessorVersion`, `authorization`, `description`, `implementationLevel`, `schemas`), glTF's `asset`, three.js's `metadata`, 3MF's metadata by name (`unit`, `uuid`); and `author`, the author it names where the format has one (STEP's `FILE_NAME` authors, 3MF's `Designer`), leaving out names writers put where there's none (blank, `Author`, `none`, `User`, `Konstrukteur`, converters' `---` stamps: `cad-scene`'s `AUTHOR_PLACEHOLDERS`). Our files with extras give back the source's, with the file's own as `container`. Exporters write the fields each format has a place for, with or without extras (`standardMetadata`: 3MF's `Designer`, `CreationDate` from STEP's time stamp, a 3MF source's `Title`, `Description`, `Copyright`, `LicenseTerms` and `Rating`; glTF's `asset.copyright`), and with extras all of it.
- **Bounds:** each mesh has its box (`Mesh.box`, in its own coordinates, over all it draws), and the scene its bounding sphere (`Scene.bounds`, in millimetres: the file's, or estimated by the importer before meshing, or made from the meshes), for fitting a view.
- **Materials** are sRGB with opacity; **layers** name parts and faces; **overrides** change one instance's material or visibility, by its occurrence path (and a part reference's index; a root part's path is empty).
- **`instances(scene)` and `partInstances(scene)`** expand the tree: each placed part's world transform, material, per-face materials and visibility, resolved top down as the CAx-IF practice has it.

A part is one shape representation with geometry, the unit of tessellation and caching; a product spanning several representations has several part references. Lengths are millimetres, parts' geometry included: importers scale what they read in other units, so a part has no unit and transforms carry none (`Scene.sourceUnit` keeps the file's, for exports). Meshes (`Mesh`) are `Float32` positions minus the part's origin, chosen from the part's own points so that parts far from their origin keep their precision.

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
- **The cache** keys each result by a SHA-256 of the backend's name and version (with its module's hash and the STEP writer's version), the request and the payload (the model); its stores are memory, a directory (Node) or IndexedDB (browsers), least-recently-used within a maximum size (0 turns it off), and failures and timeouts are cached too.
- **The worker pool** runs one request per worker (`worker_threads` or Web Workers), terminates a worker whose request runs over the time limit, and replaces a worker after a trap or above 256 MiB; results' buffers are transferred, not copied.
- **The result:** positions, normals, indices, faces (index ranges with STEP face ids), edges (polylines with ids, their kinds (shared, seam, free, degenerate) and dihedral angles), and wireframe curves and points with their ids. Every backend says when its mesh is open along a model edge (an error: the faces' meshes don't meet there), OCCT's by `cad-scene`'s `openEdges` on the result (in `kerne-occt`'s adapter, and in `StepTessellator` for backends reading STEP), SMLib's by its own joining; and, in `tessellateScene`, when its mesh isn't a closed, oriented manifold over the model's closed shells (an error naming the edges and faces: `cad-scene`'s `shellDefects`).
- **The fallback** (`FallbackTessellator`, `stepconv --fallback`, the viewer's Fallback; by default SMLib, for tess-kerne in `stepconv`): a part whose result from the first backend, joined (`joinResult`), fails (`judgeResult`: the request threw or timed out, no triangles, an error diagnostic, a face of the model without triangles, or short or over its area) is meshed by the other, and keeps the better result (`compareVerdicts`, kind by kind: a request that threw, a part without triangles, faces without triangles, faces short of or over their area, open edges, other errors), the primary's on a tie; before that, the faces the first backend meshes wrongly (or a face it leaves an edge open for) are taken from the other where it meshes them right, the rest kept, and that mix joined and kept where better than the first's and as good as the other's whole mesh (`perFace: false` turns it off); the result names its backend (`TessellationResult.backend`), which the part's level and measures record. Results are tidied (zipped, joined, filled, oriented) on the calling thread, or in a pool's workers with a `tidier` (`poolTidier`; `stepconv` tidies in the primary's pool). A face's area is the area oracle's where it trusts one (planes, cylinders, cones, spheres, tori: `TessellationResult.oracle`, which the backends' adapters add to results with measures), else the backend's own measure, since a backend can mesh a face wrongly and measure it as wrongly (OCCT's sphere faces meshed as their complements).

Each layer is itself a `Tessellator`, so they compose, and each can be used alone (a backend on the main thread, a pool without a cache).

**The OCCT backend** (`native/occt_tess.cpp`, C ABI, Emscripten): reads the STEP (a part's model as `step-export` writes it) from memory with product mode off (a bare shape representation is a root), sets the system length unit from the root's context so output is in file units, transfers, maps every resulting face back to its `ADVANCED_FACE` through the transfer bindings (faces ShapeFix split included), meshes with `BRepMesh_IncrementalMesh`, subtracts the origin in double precision, and returns faces, edges (each with its polyline on the face triangulation, so edge points are mesh vertices), wireframe curves and points, plus OCCT's printed messages as warnings.

### Exporters

`exportView(scene, {edges, curves, linearDeflection, angularDeflection})` computes what every format needs once: **looks** (a part plus the material of each of its faces, so instances that look alike share one mesh), each look's triangles **grouped** by material, and the **instance tree**. Each exporter then only writes its format, in chunks, so a model's output never has to fit in one string.

A placed part's transform in the tree is the one exporters write as the mesh's node or item transform: the part reference's transform (from the part's coordinates to its component's, both millimetres) times a translation by the mesh's origin. The translation is there because a mesh's positions aren't stored in the part's coordinates as they are, but minus a point near the part (`Mesh.origin`), so that `Float32` keeps its precision for parts modelled far from their coordinate system's origin; adding the origin back in the transform, in double precision, puts the vertices where the part's coordinates have them.

## Package APIs

All packages are ES modules with TypeScript types. Matrices are column-major `Float64Array`s (as three.js and glTF). The examples below run inside the repository (`node example.ts`), with `assembly.stp` a STEP assembly (they were run on `test_corpus/third_party/gkv311-opencascade-dataset/step/as1-oc-214-mat.stp`, whose numbers the comments show).

### `step-parser` (Part 21)

The parser in three layers, each usable alone: Layer 1 is the file as Part 21 (an index of every instance, instances decoded on demand, the writer, raw JSON, subsets), Layer 2 the file against its schema (names, types, attributes by name, reverse references), Layer 3 what the file means (products, assemblies and placements, units, styles, validation properties).

```ts
import fs from 'node:fs';
import {
  readStep, openModel, extractSemantics, productInstances, writeStep, fileDocument, writeJson, readJson, buildSubset,
} from '@ncotb/step-parser';

// Layer 1: the bytes (plain or gzipped; a Uint8Array, ArrayBuffer, Blob or ReadableStream) scanned once into an
// index of every instance. Nothing is decoded yet. (parseStep(bytes) does the same for bytes already in memory.)
const file = await readStep(fs.readFileSync('assembly.stp'));
console.log(file.schemaNames, file.count);                  // [ 'AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }' ] 6484
for (const d of file.diagnostics) console.log(d.severity, d.message);  // problems are diagnostics, never throws

// One instance decoded on demand, by its #id: {id, type, attrs}, each value tagged by its kind.
const rep = file.instance(10);
console.log(rep?.type, JSON.stringify(rep?.attrs));
// SHAPE_REPRESENTATION [{"k":"str","v":""},{"k":"refs","v":[11,15,19,23,27]},{"k":"ref","v":31}]

// Layer 2: the dictionary FILE_SCHEMA names (and AP242 for entities it doesn't know): types, attributes by name,
// subtype tests, reverse references. Instances are addressed by their position in the index, not their #id.
const model = await openModel(file);
const faces = model.instancesOf('ADVANCED_FACE');           // every instance of the entity or its subtypes
const face = model.bind(faces[0]!);                          // bind(p, {check: true}) also checks every value
console.log(faces.length, `#${face.id}`, face.get('face_geometry'));   // 53 #65 { k: 'ref', v: 80 }
console.log([...model.referrers(faces[0]!)].map((p) => `#${file.index.ids[p]}`));   // [ '#64' ] (the shell)

// Layer 3: products, the assembly tree with placements, units, styles and layers, validation properties.
const { structure, styles } = extractSemantics(model);
for (const inst of productInstances(structure).slice(0, 3)) {
  const product = structure.products[inst.product]!;
  console.log(product.partNumber, [...inst.transform.slice(12, 15)]);   // the translation, in the root's unit
}                                                            // as1 [0, 0, 0], rod-assembly [-10, 75, 60], nut ...
console.log(styles.styled.length, 'styled items,', styles.layers.length, 'layers');

// Writing: Part 21 (equivalent to the input) and raw JSON (lossless: it loads back to the same instances).
const step = writeStep(fileDocument(file));                  // or writeChunks(doc), for output in pieces
const json = writeJson(fileDocument(file));                  // or jsonChunks; NDJSON with writeJsonLines
console.log(step.length, json.length, readJson(json).data[0]!.instances.length);   // 407839 642989 6484

// A subset: one shape representation and everything it references, original #ids kept, as a file of its own.
const shape = [...structure.representations.keys()][0]!;
const subset = buildSubset(file, [file.index.position(shape)]);
console.log(`#${shape}`, subset.positions.length, subset.bytes.length);   // #3812 2392 168061
```

Also: `file.instanceAt(p)` and `file.sourceBytesAt(p)` (an instance by position, or its bytes as written), `file.header` and `file.dataSections`; `model.types(p)`, `model.isInstanceOf(p, entity)`, `model.resolve(id)` (an id to its position); `makeHeader({...})` for a new file's header; `closure(file, roots)` and `danglingRefs(file, positions)` (what a subset would hold, and its references to instances the file doesn't define); `effectiveStyle` and `semanticJson` (what `step2json -m semantic` writes). The raw model (`model.ts`): `Instance` is `{id, type, attrs: Value[]}` or, for a complex instance, `{id, parts: [{type, attrs}]}`; `Value` is one of `int` (number or bigint), `real`, `str`, `enum`, `ref`, `bin`, `unset`, `derived`, `list`, `typed`, and the homogeneous lists `reals`, `ints`, `refs` (canonical: `makeList` picks the kind).

### `step-schemas`

`Schema` dictionaries for AP203 (editions 1 and 2), AP214 (edition 3) and AP242, generated from the EXPRESS long forms in stepcode and committed as JSON (`dict/*.json`, 1.1 MB, 143 kB gzipped; see [Package Dependencies](#package-dependencies) for when they are needed). Each holds the entities with their attribute slots in Part 21 order (supertypes first, redeclarations and derived attributes applied), the defined types, selects and enumerations: enough to bind a Part 21 instance's values to names and check their types, not the schemas' rules (WHERE clauses aren't checked).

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

Also `selectLeaves(type)` (the entities and types a SELECT can hold, through nested selects), `entity(name)` and `type(name)` (the raw definitions) and `loadDictionary(id)` (the JSON itself). `npm run gen -w step-schemas` regenerates the dictionaries from `third_party/stepcode`, and a test checks that the committed ones are what the generator makes.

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

One part's B-rep as one `ArrayBuffer`: the tables and columns of `src/layout.ts`, read in TypeScript as typed arrays, in C or C++ through `include/cad_brep.h` (generated from the layout by `node packages/cad-brep/gen/header.ts`; a test checks it's current). Curves and surfaces are parameterized as ISO 10303-42 defines them, angles in radians; references are row indices; the same rows give the same bytes. The model's rules and the plan around it: `docs/brep-model.md`.

```ts
import { BrepBuilder, decode, openBrep, validateBrep } from '@ncotb/cad-brep';

// A disc: a plane bounded by a circle, as one face (in millimetres).
const b = new BrepBuilder();  // millimetres
const position = { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] };
const circle = b.addCurve({ kind: 'circle', position, radius: 5, id: 12 });
const v = b.addVertex({ point: [5, 0, 0] });
const edge = b.addEdge({ curve: circle, start: v, end: v, sameSense: true });
const plane = b.addSurface({ kind: 'plane', position });
const face = b.addFace({ surface: plane, sameSense: true, id: 30,
  loops: [{ kind: 'edge', bound: 'outer', sense: true, coedges: [{ edge, orientation: 'forward' }] }] });
b.addItem({ kind: 'face', ref: face });

const d = b.finish();                                // one ArrayBuffer: transfer it, hash it, copy it into WebAssembly
console.log(d.buffer.byteLength, validateBrep(d));  // 1032 []
console.log(d.face.id[0], d.edge.curve[0]);         // 30 0 (the columns, as typed arrays)
console.log(decode.curve(d, 0));                    // { kind: 'circle', position: {...}, radius: 5, id: 12 }
const again = openBrep(d.buffer.slice(0));          // views of a buffer from elsewhere (a worker, a file)
console.log(decode.face(again, 0).loops.length);    // 1
```

A model holds no transforms (one coordinate system: `docs/brep-model.md`, decisions 28 and 35): an item given to the builder with a `transform` (12 numbers, column-major: the x, y and z columns, then the translation), or of kind `instance` (another item drawn again at its transform), is baked by `finish` into copies of the rows it reaches, kind by kind as `docs/brep-reference.md`'s "Transforms" says (mirrors and even scales exactly; a non-uniform scale or a shear leaves the item out, said in `b.diagnostics`). A row drawn at one transform keeps its id; every copy of a row drawn at several gets a fresh one (from the option `firstFreshId`, by default one above the largest id given), the `copy` table (`decode.copy(d, k)`) saying which source id each copies and through which instances. `transformBrep(d, transform)` bakes a whole model.

Geometry: `curveEvaluator(d, i)` and `surfaceEvaluator(d, i)` give a row's points and derivatives by Part 42's parameterizations (B-splines rational or not), its ranges and periods, and a point's parameters (in closed form for lines, conics and the elementary surfaces, else `nearestParam` / `nearestParams`); `edgeParams` an edge's parameters from start to end; `faceOutlines(d, origin, { linearDeflection, angularDeflection })` its faces' edges as polylines, for faces that fail to mesh. `brepToJson` and `brepFromJson` give every row as JSON and back (the same bytes); `validateBrep` checks the format's rules and Part 42's constraints on values (knot vectors, unit directions, radii, joined loops), as diagnostics; `rowCount(d, table)` counts rows. The builder throws on what would make the buffer unreadable (a reference to a row not yet added, a 2D curve as an edge's), its caller's bugs.

The analysis buffer is a model's companion: what's derived from the model rather than given by its source (measured tolerances, derived parameter ranges, outer loops, adjacency, continuity, surface facts, areas and volumes with their errors, and where each value came from: `docs/own-tessellator.md`, "The input"), in the tables of `src/analysis-layout.ts`, in the model's column format with its own magic. Its per-entity tables (vertex, edge, coedge, face, surface, shell) are empty or have the model's rows, and it holds the model buffer's SHA-256 (`modelHash(d)`), so an analysis of another model, or of this one before an edit, is refused. `writeAnalysis(rows)` writes one from plain or typed column arrays (a table left out is empty; the same values give the same bytes), `openAnalysis(buffer)` gives its views as `openBrep` does (`a.edge.range`, `analysisRowCount(a, table)`), and `await analysisFor(d, a)` returns it once it's known to be of `d` (else a `BrepFormatError`). C and C++ read it through `include/cad_analysis.h` (`cba_open`, the `cba_` enums), Rust through `include/cad_analysis.rs` (`Analysis::open`), generated by the same scripts.

### `cad-geom`

Shape interrogation on B-rep models, C++ compiled to WebAssembly (`packages/cad-geom/build.sh module` builds `dist/cad_geom.{mjs,wasm}`; the design is `docs/own-tessellator.md`): every curve kind evaluated to second derivatives, bounded, inverted globally and measured, surfaces at the level their lane has reached. `init()` loads the module (or a host's: `init({glue, wasm})`, as the backends take theirs); a `Geometry` holds one model's buffer, copied in once, and answers each query for a curve or surface row over a batch of parameters or points, results in typed arrays. Statuses and certainties are the contract's names (`STATUS`, `CERTAINTY`, per item as their codes); a row that can't be made says why in `status` rather than throwing. `dispose()` (or `using`) frees the model. `project(curve, surface, lo, hi, tol)` makes a 3D curve's p-curve on a surface, parameterized by the curve's own parameter: in closed form where a table allows (curves on planes, elementary surfaces' iso-lines), else traced and fitted with a 2D B-spline, its `error` measured in 3D between samples (status `ok` promises `error <= tol`), cut at poles, with the other copy where it lies on a seam (`seamTwin`). The face queries (`faceInfo`, `classifyOnFace`, `nestFace`, `selfIntersectFace`, `facePieces`) project the p-curves a model lacks (STEP files without them): each coedge's edge curve over its edge's range, the seam copy its use takes; `projectCoedge` and `evalCoedge` give a coedge's projection (at a tolerance given, `within` a looser one for how far the curve may lie off the surface, as tess-kerne projects) and the p-curve the face queries use, `setProjectMissingPcurves(false)` turns it off (those faces then `noPcurve`). `faceCreases(face, minAngle)` gives a face's C0 creases, for a mesher to meet as constraints: the iso-lines where its surface is only C0 by its form (a B-spline's knots of multiplicity at least its degree, an extrusion's or revolution's profile breaks, a closed surface's seam) and its normals jump by more than `minAngle`, clipped to the face, each piece `{isoU, at, lo, hi, jump}` with whether each end is on the face's boundary (past its loop by one to two (u, v) tolerances) or inside it, where the jump fades (C++: `creases.h`'s `findCreases` over a caller's own classification). C++ only so far: `intersectLine` (`surface.h`), a line against a surface within a tolerance, its crossings proven unique, tangencies and overlaps (a line lying in the surface) reported rather than resolved, for point classification (`docs/own-tessellator.md`, lane 4).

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

Exact measures of a part's B-rep model by integration over its exact geometry, never from a mesh, so they can judge any tessellator, ours included: C++ compiled to WebAssembly on cad-geom's core (`packages/cad-oracle/build.sh module` builds `dist/cad_oracle.{mjs,wasm}`; the design is `docs/own-tessellator.md`, the contract `native/include/cad_oracle/oracle.h`). `init()` loads the module (or a host's: `init({glue, wasm})`); an `Oracle` holds one model's buffer, copied in once (with `{ analysis }`, a healed model's analysis: its p-curves' deviations, healing's). `edgeLength(edge)` is the edge's curve's length between its parameters at its start and end (as the face API takes them: its range, else its vertices inverted onto its curve). `face(face)` gives the face's area and perimeter (every edge of every edge loop, a seam twice), each an estimate with its error and status, the method (`closedForm`: planes, cylinders, cones, spheres, tori, by Green's theorem with the area element's antiderivative in closed form and the 3D edge curves mapped by the surface's closed-form inverse; `extrusion`, `revolution`: the same closed in the profile, over the face API's loops; `freeForm`: B-splines, offsets and rectangular trims, the same with the area element's antiderivative numeric, an inner integral along the direction that isn't periodic, over the face API's loops), and flags saying why an area may be wrong though computed: `orientation` (loops against the face's sense: the absolute value given), `sphereSide` (past half a sphere, or of a revolution closed by two poles: the area is known modulo the whole), `loose` (a face in no shell), `winds` (a loop winding a period: round a torus's minor circle or a revolution's closed profile, a band round a tube, the area takes the seam's term, J (the area of a strip one period of v wide and one unit of u) times the loop's winding times u at its start, summed over the loops and known modulo the whole surface's, as `seamTerm` in `oracle_impl.h` derives; a face against its sense then gives its complement, unflagged; moments and flux are unsupported there, their J depending on u; where the windings don't cancel, or a loop winds a revolution's angle with no pole on the face's side or a free-form face's outer direction with no pole, the area too is unsupported, with the reason, since the term left out is in no error), `noLoops` (a face bounded by nothing on an open surface: 0; a whole sphere, torus or closed revolution gets its whole area), `offSurface` (an edge farther than 1e-2 of the loops' size from the surface), `projectedBoundary` (the loops from the face API's projection, not the model's p-curves: said, not refused), `cells` (a free-form face taken in bands of its inner direction, the surface not sound across the face: an offset folding there). Each face's `boundary` is how far its area can be off for its loops' p-curves not being their edges' curves: the sum over its uses of the p-curve's deviation (a given one's measured as the face API measures a projection's, a healed one's the analysis's, a projected one's the projection's error) times the edge's length; 0 on closed forms, which integrate along the 3D curves. Rely on an area only where `trusted(m, relative)` (computed, no flags but `projectedBoundary`, `edgesPlaced` and `winds`, its error plus `boundary` within `relative` of it). Curve-swept surfaces are unsupported, with the reason. `faceMoments(face, { center, degree })` gives, for every monomial (p - c)^(a, b, c) of degree at most `degree` (0 to `MAX_MOMENT_DEGREE`, 4), its integral times each component of the area vector n (the face's sense applied): summed over a closed shell's faces, the volume is (x n_x + y n_y + z n_z) / 3 over the degree-1 monomials, the first moments x^2 n_x / 2 and so on (the divergence theorem); unsupported where the area is. `dispose()` (or `using`) frees the model. In C++, `faceIntegral(face, integrand)` (what `faceMoments` calls) integrates `components` reals of the surface's point p and its area vector n (turned by the face's sense) over the face, on the same faces and by the same methods as the area, with H numeric (a Gauss-Legendre rule along v, each span between the surface's breaks its panels doubled until it settles, adaptive past 64): the volume about a point c is the sum over a closed shell's faces of (p - c) . n / 3. Each component's absolute tolerance is relTol times its `scale` (|f| per unit area; by default the integrand's size near the face) times the face's size squared. Point classification by rays: `classify(shell, p)` is a point against a closed shell by parity (`inside`, `outside`, `on`, `unknown`, with the deciding ray and the rays set aside: boundary, tangency, overlap, budget, near); `shellSide(shell, face, eps)` which side of its shell a point just outside a face lies on (`outside`: the face's normal points out of the shell; a void's faces rightly `inside`), from a point well inside the face moved `eps` along its normal; `nesting(body)` a body's shells nested (the smallest shell holding each, -1 none, -2 unknown); `{ checkSecondRay: true }` has a second ray agree (for checks). `cad-oracle/shell-side` exports the `ShellSide` interface (`side(model, shell, face, eps)`: outside, inside or unknown, why, the evidence) that orients shells on the model, and `RayShellSide`, its implementation by rays; the exact volume's sign is the other. In C++, `rayFace(face, o, d, t)` is a line against a trimmed face (crossings, boundary hits, tangencies, overlaps).

```ts
import { init, Oracle, trusted } from '@ncotb/cad-oracle';

using o = new Oracle(await init(), part.brep.model.buffer);
const m = o.face(0);       // { area: { value, error, status }, perimeter, method, flags, offSurface, why }
if (trusted(m)) console.log(m.area.value);
o.edgeLength(3).value;     // the edge's curve's length between its vertices' parameters
o.faceMoments(0, { center: [0, 0, 0], degree: 1 });  // [{ exponent: [0, 0, 0], n: [est, est, est] }, ...]
```

`areaOracle(module, { project? })` is cad-scene's `AreaOracle` on cad-oracle, for judging meshes: per model, the faces trusted within `JUDGE_RELATIVE` (1e-2, a third of the judge's 3 % short limit; the boundary's bound included) at the quadrature tolerance `JUDGE_REL_TOL` (1e-6), by face id, with each area's error; by default without projecting coedges that have no p-curves (`JUDGE_PROJECT`, `OracleOptions.projectMissing`), so faces with such coedges stay unjudged. Given a healed model's analysis (`areas(model, analysis)`: the request's, which OCCT's native route's, SMLib's and tess-kerne's adapters and the fallback's judge pass), it reads the measures healing stored there (the analysis's face rows: each face's area, error, status, flags, perimeter, boundary and its flux about its solid shell's centre, taken with the options its analysis row records) instead of measuring, where the analysis is of that model (its hash) and those options are the judge's (`storedMeasures`); elsewhere it measures. tess-workers' workers set it as their area oracle (`setAreaOracle`) on their first request with measures, so every backend's results carry its areas, and a pool's backend version ends with `AREA_ORACLE_ID`.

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

Healing of B-rep models before anything else sees them (`docs/own-tessellator.md`, `docs/healing.md`): `healPart(model, opts, module?, source?, analysis?)` gives the healed model (or the one given, where nothing changed), its analysis (cad-brep's analysis buffer: where each p-curve and tolerance came from, the source's values healing replaced, how it healed, the traces' measures) and diagnostics: a warning per fix per part with what it did, and one for the part's grown tolerances, an error where one grew past 5 x its starting tolerance and 0.01 x the part's size. `healScene(scene, opts)` heals every part in place, its analysis and outline set from the healed model, its diagnostics added in the parts' order, one part at a time or through a `healer` (`healJob`, for a worker) `concurrency` at once, in file order or with `order: 'largest'` the largest model first (cad-scene's `dispatchOrder`; the result the same); `poolHealer(pool, module)` is that healer on a tess-workers pool, each part limited to `HEAL_CPU_TIMEOUT_MS` of its worker's CPU time, with `HEAL_TIMEOUT_MS` of wall time as the backstop where there's no thread CPU time (past either, the part keeps its model as imported, with a warning naming where healing was; healing on the caller's own thread has no limit). A result's `ms` is its `healPart` call's wall time in milliseconds (in the worker it healed in, under a healer; not the time it waited for one), which `healScene` sets on the part's `brep.healMs` for hosts to show (absent where healing failed); it isn't part of the model or the analysis, which stay the same bytes for the same input. Given a healed model's analysis (`healScene` passes each part's), healing starts from the source's values it records: with the options it was healed by, the model comes back as it is, nothing said; with others, the result is healing the source with them, byte for byte, but for strayPole's moved poles (`docs/own-tessellator.md`; where `coincidentEdges` changed the topology, the analysis keeps the source model itself, and healing starts from it, poles and all). Curve rows healing appended that nothing references are dropped (`compactCurves`). The fixes (`HEAL_FIXES`, in order): `strayPole`, `pcurveMissingOnPlane`, `pcurveMissingOnElementary` and `pcurveMissingOnFreeForm` (off by default: `FIXES_OFF_BY_DEFAULT`), `pcurveReparam`, `pcurveReplace`, `pcurveEnds`, `edgeTolerance`, `vertexTolerance`, `orientShells`, `pcurveTight` (which runs with the curves' fixes: a face whose bare uses, projected at the face API's tolerance, give a loop that bounds next to nothing in (u, v) while the exact feet of its points bound a region gets those uses p-curves fitted within `pcurveFitTolerance`, tighter by tens down to 1e-7 mm where that still collapses the loop: `fix/tight.ts`), `coincidentEdges` (after the curves' fixes, before `orientShells`: two consecutive edges of a loop leaving their vertex together and within their tolerance of each other over more than 10 x it and 0.005 mm merged up to where they truly part (farther apart than a tenth of the tolerance, or their last crossing in (u, v) if that's farther), both split there, the stretch one edge shared by the faces that used either, its tolerance grown to its measured distance from their surfaces, the loop's spike removed, and a face left with no area removed; where the curves aren't within the tolerance, a pair whose uses' images on the face retrace each other from the vertex, to rounding (`RETRACE`, 1e-6 x the tolerance) for over 0.005 mm, merged the same way up to where the images part: `fix/coincident.ts`; healing's only change of topology, so the analysis then keeps the source model whole, its `source` table, and healing again starts from it), `trimOvershoot` (after `coincidentEdges`, gated the same way to loops in trouble: two consecutive edges whose curves cross within the part's uncertainty and within their vertex's tolerance of it, and run on past the crossing to ends more than the uncertainty apart, both trimmed at the crossing, their uses' p-curves with them (at the edge's parameter, else at the point nearest it; dropped where neither), the vertex moved there and its tolerance measured again over every end there, only where each other edge at the vertex ends within its own tolerance of the crossing: `fix/overshoot.ts`; no rows change, but the vertex moves, so the analysis keeps the source model as for `coincidentEdges`) and `vertexOnEdge` (after `trimOvershoot`: two loops of one face meeting at a point to rounding, within `TOUCH` (1e-6) x the tolerance, without a shared vertex there given one, the edge split at the other loop's vertex lying on it mid-span or two coincident vertices of the two loops merged into the first's, its tolerance grown to reach the other's: `fix/touch.ts`; rows change, so the analysis keeps the source model), `vertexSplit` (after `strayPole`, before the curves' fixes: a vertex whose uses' joints each agree, their curves' ends within `AGREE` (0.1) x the tolerance, but fall in groups more than `APART` (0.1) x it apart given a vertex per group but the one nearest its point, at the group's curves' ends' mean: `fix/split.ts`; vertex rows are added, so the analysis keeps the source model), `looseSide` (after `orientShells`: a loose face with one loop on a sphere or torus given the side across its loop from its neighbours' regions, its loop reversed where Part 42's side is the other, its sense kept; neighbours found geometrically, those with one contractible loop on a plane, cylinder, cone, extrusion or open B-spline patch voting: `fix/side.ts`; coedge rows reversed in place, the analysis's `face.turned` bit 4); `heal: false` turns all off, `fixes: { name: false }` one. `orientShells` runs last, in three steps (`fix/shells.ts`): in a shell using an edge twice the same way, the fewer faces turned whole (sense and loops) so each edge is used once each way; a face whose loops run against its sense (the oracle's orientation flag) flipped to its loops' where its neighbours agree with them and their winding in 3D about its normal confirms it (`loopWinding`; closed shells and sheets; a face with no neighbour to tell, or whose winding refuses or can't confirm the flip, left with a note); then a solid's shell facing the wrong way turned, by its exact signed volume (cad-oracle's `shellVolumes`) and point classification (`RayShellSide`, with its second ray) reconciled (agreeing: by them; one unsure: the other, with a warning; disagreeing: left as built, with a warning), the way it must face by its nesting (out for an outer shell, in for a void). Each with a warning naming what it turned; the analysis's face and shell rows say what was turned, so healing again turns it back first. `tessellateScene` still turns a mesh facing into the material (`orientResult`), but on a model whose shells healing oriented, as a warning naming the backend (`againstHealedMessage`). A use without a p-curve stays so unless healing changes its edge: where the face API's projection finds its curve within the edge's tolerance, nothing is stored or traced; past it (or where the face API can't project it), the trace's p-curve is stored and the edge grown to cover it. The pcurveMissing fixes make a p-curve for every such use, each on its surfaces: `pcurveMissingOnPlane` on planes (the exact image of its edge's curve by the plane's map), `pcurveMissingOnElementary` on cylinders, cones, spheres and tori, `pcurveMissingOnFreeForm` on the rest (independent, so they compose), for consumers that want them all (B-rep operations, experiments): the viewer's **Healing fixes** checkboxes, `stepconv --heal --heal-on pcurveMissingOnFreeForm`, `healOn=` in the viewer's address, `fixes: { pcurveMissingOnFreeForm: true }`; where people type fixes, `pcurveMissing` means the elementary and free-form ones (`FIX_ALIASES`, `fixesNamed`). A p-curve healing makes for a bare use is fitted within `pcurveFitTolerance` (default `PCURVE_FIT_TOLERANCE`, 0.0025 mm: `MESH_FIT`, tess-kerne's own 0.05, x the fine profile's deflection; `stepconv --heal-fit`, the viewer's `healFit=`) where that's tighter than the edge's tolerance, else at it. A p-curve a fix writes (a trace's or a projection's fit, a reparameterized one) has its poles clamped onto its surface's domain where they're past a side of a direction that isn't periodic (a fit overshooting the iso-line it runs along or ends on, which the face API and every consumer refuse to evaluate), the move covered by its edge's tolerance and reported under that fix. `HEAL_BY_DEFAULT` is whether importers heal unless told (step-import, `stepconv`, the viewer). `cad-heal/options` holds the names and defaults without the geometry, for hosts' settings.

### `cad-scene`

The scene model every importer produces and every exporter consumes (see [Scene Model](#scene-model-cad-scene)), the `Tessellator` interface backends implement, `tessellateScene` to drive one over a scene, and `exportView` for exporters (see [Exporters](#exporters)). The model's types: `Scene`, `Component`, `Occurrence`, `PartRef`, `Part` (with `Brep`, `Lod` and `Measures`), `Mesh`, `Box`, `Sphere`, `SceneBounds`, `Material`, `Layer`, `InstanceOverride`, `Diagnostic`, `SourceId`; the interface's: `Tessellator`, `TessellatorInfo`, `TessellationRequest`, `TessellationResult`.

Placements are rigid: `rigidPlacements(scene)`, which every importer calls before `dropEmptyAssemblies(scene)` (components with nothing drawn beneath them removed, overrides renumbered: `dropEmptyComponents` without the diagnostic), splits each occurrence's and part reference's transform into its rotation and its stretch (`rigidPart`: the polar decomposition, a mirror put in the stretch), keeps the rotation and bakes the stretch into copies of what it places: a component per distinct stretch reaching it, a part per distinct stretch at its references (its meshes exactly, by `stretchMesh`; its B-rep by `cad-brep`'s `transformBrep` where the stretch is a mirror or an even scale, else left out with an error); a part placed at one stretch only is stretched in place. `Part.stretched` says what was baked (`stretchWords`: mirrored, scaled, scaled unevenly, sheared) and, for a copy, of which part; `describeStretched(scene)` counts them (`1 mirrored, 1 sheared`). A scene built by hand must hold rigid placements too: `validate` reports one that isn't (`isRigid`, to `TRANSFORM_TOLERANCE`), and every exporter throws on it (`exportView`, so the glTF, three.js and 3MF writers, which also check, and `exportStep`; `assertRigid` is their check); run `rigidPlacements` first, or build the scene with `SceneBuilder` (`addPart`, `addComponent`, `addPartRef`, `addOccurrence`, `addMaterial`, `addLayer`, `addOverride`, then `finish`), which throws on a placement that isn't rigid or a reference to a row not added yet.

```ts
import fs from 'node:fs';
import { importStep } from '@ncotb/step-import';
import { instances, partInstances, tessellateScene, validate } from '@ncotb/cad-scene';
import { OcctTessellator } from '@ncotb/kerne-occt';

const { scene } = await importStep(fs.readFileSync('assembly.stp'));
console.log(scene.components.length, scene.parts.length, scene.materials.length);   // 9 5 5
console.log(validate(scene));                                 // [] (indices in range, transforms finite, ...)

// Components are stored once and placed by occurrences; instances() expands the tree, with world transforms (mm).
for (const c of instances(scene)) console.log('  '.repeat(c.path.length) + scene.components[c.component]!.name);
//   as1
//     rod-assembly
//       nut ...

// Every placed part: its transform from its own coordinates to the scene's, its material and
// per-face materials as the styles resolve for that instance, and whether it's visible.
const placed = [...partInstances(scene)];
const first = placed[0]!;
const part = scene.parts[first.part]!;
console.log(placed.length, part.name, part.brep?.format, scene.materials[first.material!]);
// 18 nut step { color: [ 1, 0, 0 ], opacity: 1, sources: [] }

// Tessellation: one request per part with B-rep (its model), up to `concurrency` at once
// (set it to a worker pool's size), in file order, with `order: 'largest'` the largest model first, or with
// `order: 'cached'` the parts a caching tessellator `holds` first (the same meshes); here the backend runs on this
// thread. Each mesh becomes a level of its part.
const occt = new OcctTessellator();
await occt.init();
const { meshes, diagnostics } = await tessellateScene(scene, occt, {
  linearDeflection: 0.1,            // millimetres, as every model is
  angularDeflection: 0.5,           // radians
  edges: true,                      // B-rep edges as polylines too, with their kinds and dihedral angles
  onPart: (part, mesh, done, total) => {},   // progress
});
occt.dispose();
const mesh = part.lods[0]!.mesh;  // positions minus mesh.origin, in millimetres; faces by STEP face id
console.log(mesh.positions.length / 3, mesh.indices.length / 3, mesh.faces.length, mesh.faces[0]!.source,
  mesh.origin, diagnostics.length);  // 168 156 8 65 [ 5, 10, 1.5 ] 0
```

The deflections come from a meshing profile (`MESH_PROFILES` in `cad-scene`, the one place they're defined), each a distance, an angle between faces' normals and an angle along edges (the turn of an edge's tangent across a chord):

| Profile | Distance | Faces' angle | Edges' angle |
|---|---|---|---|
| `coarse` | 0.2 mm | 30 degrees | 15 degrees |
| `medium` (`DEFAULT_MESH_PROFILE`, used when nothing is given) | 0.1 mm | 15 degrees | 7.5 degrees |
| `fine` | 0.05 mm | 7.5 degrees | 3.75 degrees |

`linearDeflection`, `angularDeflection` and `edgeAngularDeflection`, as in the example, replace the profile's values, any of them; the two angles are independent, so an `angularDeflection` given alone keeps the profile's edges' angle (only deflections with no edges' angle at all, such as a backend's request made without a profile, get edges at half the faces' angle: `EDGE_ANGLE_RATIO`, `edgeAngle(d)`; `meshDeflections(opts)` gives the result, `meshProfileOf(deflections)` the profile they match, if any, `edgeAngle(d)` a request's or deflections' edges' angle). tess-kerne takes both angles; OCCT the faces' angle and SMLib the edges', each backend's one angle (`docs/backends.md`, "The profiles' angles"). Over the corpus with OCCT, against 0.1 mm and 28.6 degrees (the default before 2026-10-26): coarse has 0.59 times the triangles, medium 1.25 times (the median part 1.7 times), fine 3.3 times, and fine's tight angle makes 14 parts time out at 60 s.

`tessellateScene` repairs what it can in every mesh, with a diagnostic each time, so every consumer of the scene gets the repaired mesh: faces whose meshes don't meet along a model edge but each reach the whole edge are joined exactly (`joinEdges`: the faces' points along it moved onto the edge's polyline where within the deflection of it (kept where they are if moving would turn a triangle over), their corners onto its ends where within half of it, points within 1% of the deflection made one, T-junctions split; the backend is asked for edges to join by, kept only if `edges` asks), triangles with two corners at one position are dropped, solids' shells whose closed meshes enclose volume of the wrong sign (an outer shell's negative, a void's positive: the source gives them facing into the material) are turned over in the mesh, the B-rep keeping the source's orientation (`orientResult`), and closed shells that are inside out and enclosed by nothing else (so can't be voids) are turned over; faces no backend meshed that are narrower than the deflection are filled from their rim's points (`fillFaces`: their neighbours' points along their edges, so the fill meets them; kept where its area agrees with the face's exact one), `join: false`, `fill: false`, `orient: false` and `dropDegenerate: false` keep the backend's meshes as they are, and `parts` limits it to some parts. Also: `identity()`, `multiply(a, b)`, `scaling(s)` for matrices, and `Y_UP_METRES` (millimetres and Z up to metres and Y up, the glTF and three.js exporters' root); `sha256(bytes)` (Web Crypto's, or our own `sha256Js` where Web Crypto is missing, as in pages that aren't a secure context); `weld(positions)` (vertices merged by exact position), `manifoldProblems(positions, triangles)`, `orientShells(mesh)` and `dropDegenerate(mesh)`, the mesh helpers behind the repairs and the 3MF exporter; `addLod(part, lod)` and `chooseLod(part, {linearDeflection, angularDeflection})` (a part's levels: added finest first, and the one used: ours at those settings, else the nearest not coarser, else the finest); `TessellationError`, which a backend throws for a failure that is the part's, not the host's; `FallbackTessellator(primary, fallback, { join, perFace, fill, orient })`, `judgeResult(result, model, deflection)`, `badFaces` (the faces a result meshes wrongly) and `composeResults(model, a, b, faces)` (one result with some faces another's: the per-face fallback's) (see [Tessellation](#tessellation)); `openEdges(model, result)` (the model edges a result's mesh is open along, from the result and the model alone), `openEdgesDiagnostic`, `openEdgesMessage` and `openEdgesCount`, which a backend reading models uses to give the same error as the others, and `edgeUsers(model)` (each edge's faces); `joinEdges(model, result, deflection)` (the exact join: the result joined, the edges joined, those left open and why each wasn't joined) and `joinResult` (the same with the result's diagnostics made to say what's left: `tessellateScene` and `FallbackTessellator` use it), `JOIN_SNAP`, `JOIN_CORNER`; `fillFaces(model, result, deflection)` and `fillResult` (the sliver fill, its diagnostics), `FILL_WIDTH`; `wrongShells(model, result, deflection)` (solids' shells whose meshes face into the material) and `orientResult` (those turned over, with a warning), `turnedMessage`; the area oracle on the model (`modelFaceArea(model, faceRow, opts)`, `trustedArea`, `oracleAreas(model)` and `oracleMeasures(model)`, by face id where it trusts its area: `docs/backends.md`).

**Faces that fail to mesh.** `tessellateScene` (`measures`, default true) asks the backend for each face's measures where the part has none, and keeps them as `Part.measures` (`by`, who measured; `faces`, by face source id: `area`, `perimeter`, in millimetres, `valid`, whether the backend found the face sound, and `oracle`, the area oracle's area and error estimate where it trusts the face, which the viewer's Details shows as the area on the exact geometry). The area oracle is the thread's (`setAreaOracle`; `oracleAreas`, `oracleMeasures`): in a worker pool's workers cad-oracle's (planes, quadrics, extrusions, revolutions and free-form faces), else cad-scene's own (planes and quadrics). `faceFailures(mesh, { expected, measured: { measures, deflection } })` judges each face: `failed` (no triangles, for a face with something to mesh at that deflection), `partly` (its triangles short of its area), `excess` (well over it) or `unverified` (no sound area to judge by). With M the mesh's area, A the face's, d the deflection and P its perimeter, a face is partly when A - M > max(3 % of A, d x P) and excess when M - A > max(10 % of A, d x P) (`MISSING_FRACTION`, `EXCESS_FRACTION`, `BOUNDARY_SLACK`): the fractions are relative tolerances, and d x P allows the strip along its boundary that a legitimate mesh, up to d inside the surface, may lose. Without measures, a face fails only with no triangles. Over the corpus the median face's mesh is 0.9994 of its area; OCCT measures every face for about 3 % of its meshing time. With measures, the backends also give the area oracle's areas (`oracle`, where it trusts them: planes, cylinders, cones, spheres and tori), and `tessellateScene` keeps those in place of the backend's where the backend's are unsound, or more than 1 % off an area within 1e-3 of it (`ORACLE_REPLACE`), with a warning (`oracle: false` keeps the backend's), since a backend can mesh a face wrongly and measure it as wrongly; and faces meshed short of or over their area (`partly`, `excess`) are errors, as faces without triangles are.

**Bounding volumes.** Every mesh gets its box when it's made (`meshBox`, `Mesh.box`: the importers through `boundScene`, `tessellateScene` for its own), never read from a file (every importer holds the whole mesh, and a file's box can disagree with it: codecs' quantization, writers' errors); exporters write it where the format has a slot (glTF's accessors' `min` and `max`) and else in our extras (`box` on three.js and 3MF part nodes). The scene's sphere (`Scene.bounds`, `sceneBounds`) is our extras' where the file has them (for the whole scene: glTF's scene's extras, three.js's `Scene`'s `userData`, 3MF's `kerne:tree`), else estimated by the importer from each placed part's mesh box, or for a B-rep part the box of its vertices (STEP's `VERTEX_POINT`s, `Brep.vertexBox`: no bound, as curved faces bulge past their vertices), each box's 8 corners placed in the world, the centre the middle of their box and the radius the farthest corner (`boxesSphere`). `tessellateScene` makes it again from the meshes alone when it's done, which can shrink an estimate. On six models (as1, the bicycle, `bug24383_224013.stp`, ohmm, rpbp and an Onshape assembly) the estimate's radius was within 0-5 % of the meshes', and the meshes' within 0-3 % of the farthest vertex from the box's centre on as1, rpbp and ohmm, 13 % on the bicycle (its turned parts' boxes reach further). Zoom selected makes the selection's sphere the same way.

### `step-import`

STEP to a scene. `importStep(input)` reads, binds and extracts (the three layers of `step-parser`), then builds the scene; `sceneFromStep(model, semantics)` does the last step for a model already opened. It returns the scene with the model and semantics it came from, and `partOf`, the part index of each shape representation id. `onProgress` is told each phase as it begins (`reading`, `structure`, `parts`, `assembly`, `healing`), and through `parts` how many of the file's shape representations it has looked at (`done` of `total`): most of a large file's time (a 271 MB file: reading 0.9 s, structure 1 s, parts 12.5 s, assembly under 0.1 s in Node, Apple M4); through `healing`, how many parts are healed, and between those where healing is within a part (`detail`, as cad-heal's `healScene` tells it: `part i of n: <step>`, at least about every second through a slow part).

`heal` (cad-heal's `HealSceneOptions`) heals the parts' models at the end of `importStep`, so every consumer, exports included, sees the healed scene: on with `heal: { heal: true }`, else as cad-heal's `HEAL_BY_DEFAULT` says (on; `heal: { heal: false }` leaves the models as imported); `fixes` turns fixes on or off by name, `progress` is told where healing is; `healer` and `concurrency` heal parts elsewhere at once (a pool's workers, below), the same result byte for byte. `geomModule` gives cad-geom's module (default its `init()`). `healImported(scene, opts)` is that step alone; `sceneFromStep` doesn't heal.

```ts
const { scene } = await importStep(bytes, { heal: { heal: true, fixes: { pcurveMissingOnFreeForm: true } } });
// In a pool's workers, 8 at once (tess-workers' run with cad-heal's healJob):
const pool = new WorkerTessellator({ workers: 8 });   // no backend: it only runs jobs
await pool.init();
const job = { module: import.meta.resolve('@ncotb/cad-heal'), export: 'healJob' };
await importStep(bytes, { heal: { heal: true, concurrency: 8,
  healer: (req, progress) => pool.run(job, req, { onProgress: progress }) } });
pool.dispose();
```

```ts
import fs from 'node:fs';
import { importStep } from '@ncotb/step-import';

const { scene, model, semantics, partOf } = await importStep(fs.readFileSync('assembly.stp'));
for (const d of scene.diagnostics.slice(0, 5)) console.log(d.severity, d.message, d.source?.id);
console.log(partOf.size, 'representations as parts,', semantics.structure.products.length, 'products');   // 5, 9
for (const c of scene.components) console.log(c.name, c.properties);   // { partNumber: 'nut', lifeCycleStage: ... }
```

What it does with the file:

- **Components** from product definitions, with their name, part number, version and description as properties; **occurrences** from the assembly's usage occurrences (and mapped items), with their placements converted to millimetres. Writers' known placement errors are corrected as OCCT does (swapped representations, swapped items), with Alibre's exception.
- **Parts** from shape representations with geometry (B-rep solids, shells, surface models, wireframes, tessellated geometry); annotations and 2D drawings are skipped with a note. Each part's geometry is its B-rep model (below), its origin the centre of its vertices' bounding box (of all its points when it has no vertices: control points can lie far off), its unit its representation's.
- **Tessellated geometry** (AP242's, as the CAx-IF's practice describes it): a representation holding only tessellated items is read as it is, into a level of detail from the file (`from: 'source'`) with no B-rep, so nothing is meshed: tessellated solids, shells and faces (triangle strips and fans included), triangulated surface sets (a face each), with every face's STEP id; the file's normals, else computed per face; edges from the file's tessellated edges, else each face's boundary, shared where two faces meet; curve sets, wires and edges as curves, vertices and point sets as points; geometric sets with repositioned items, placed; `closed` for solids and for shells linked to a closed or open shell; AP242 edition 2's accuracy parameters as the level's deflections. A product's tessellation of its B-rep becomes a level of the B-rep's part (paired by its links to the B-rep, else with the product's one B-rep part with faces), its linked faces taking their B-rep face's id: shown at once, replaced by the backend's mesh when meshed, kept if that fails. Curved (`CUBIC_BEZIER_...`) triangles and other items it doesn't read are left out, with a note (the B-rep model holds no tessellated geometry, and nothing keeps the file for a backend to read them from; the corpus has none).
- **Materials** from styles: per part when every face resolves to one colour, else per face; boundary colours when nothing else colours a face; context-dependent overrides per instance; invisibility.
- **Layers**, external references (components whose geometry is in another file).
- **Names**: generic part names (`NONE`, `#123`, blank) take their product's; blank product names their part number.
- **Diagnostics**: parts with references to instances the file doesn't define get a warning naming them; representations without a length unit are read as millimetres, with a warning.
- **The B-rep model:** each B-rep part's geometry and topology parsed into a `cad-brep` buffer, `Part.brep.model`, by the rules of `docs/brep-model.md` (angles in radians, placements complete, implicit knots made explicit, p-curves on the uses of edges, STEP ids kept), with diagnostics for what it can't read: what backends mesh (through `step-export`'s `StepTessellator` for those that read STEP) and exporters write. Nothing in the scene refers to the file, which the caller can drop once `importStep` returns.

### `step-export`

A part's B-rep model (`cad-brep`) as STEP: `stepPart(model)` writes it as a Part 21 file holding one shape representation of its items, with its context (millimetres, or `{ unit }`'s, radians, the uncertainty), in chunks as they are pulled; `stepPartBytes` as one array; `stepGeometry` gives the instances themselves. It is what a backend that reads STEP (OCCT) meshes in place of the source file's subset, and the geometry the STEP exporter writes (`docs/brep-model.md`, phases 4 and 6). The model's rows keep their source `#` ids; new entities (points, placements, surface curves, loops, units) are numbered after the largest; Part 42's general forms are written (explicit knots, `SURFACE_CURVE` and `SEAM_CURVE` where edges' uses have p-curves, `ADVANCED_FACE` where its rules hold, else `FACE_SURFACE`, `CURVE_BOUNDED_SURFACE` for faces whose edges have no vertices). What the source lacked (an edge's vertex or curve) is written unset, as it had it; what STEP can't hold (tolerances per entity, parameter ranges) is a diagnostic; a baked copy is written as entities of its own. The same model gives the same bytes.

```ts
import { stepPartBytes } from '@ncotb/step-export';

// `d`: the disc of the cad-brep example above.
const { data, rootId, diagnostics } = stepPartBytes(d);
console.log(rootId, data.length, diagnostics);  // 31 1187 []
// #12=CIRCLE('',#33,5.);
// #30=ADVANCED_FACE('',(#47),#37,.T.);
// #31=GEOMETRICALLY_BOUNDED_SURFACE_SHAPE_REPRESENTATION('',(#48),#32);
```

`exportStep(scene, opts)` writes a whole scene as a STEP file, what `step-import` reads written back, so a file read, written and read again keeps its tree, names, placements, colours and hidden placements: AP242 (`schema: 'ap214'` for older readers), a product per component and per leaf product, placements as assembly occurrences (`NEXT_ASSEMBLY_USAGE_OCCURRENCE`, its `CONTEXT_DEPENDENT_SHAPE_REPRESENTATION` and an `ITEM_DEFINED_TRANSFORMATION`), each part's B-rep model with its source ids, everything in one length unit (`unit`, millimetres per unit: by default the scene's `sourceUnit`, else millimetres), colours as the CAx-IF practices have them (parts', faces', transparency, per-placement colours and visibility as context-dependent styles, layers, `INVISIBILITY`), external references, the header from the scene's file metadata; parts without a B-rep (from a mesh format, or a STEP file's tessellated geometry) as AP242 tessellated geometry, and with `meshes: true` each B-rep part's mesh beside it. Placements are rigid in STEP: a mirror or a scale is written as its rotation, with a warning. In chunks, deterministic (no time stamp unless given); its diagnostics complete once the chunks are read. Its rules and checks: `docs/brep-model.md`, phase 6.

```ts
import fs from 'node:fs';
import { exportStep } from '@ncotb/step-export';
import { importStep } from '@ncotb/step-import';

const { scene } = await importStep(new Uint8Array(fs.readFileSync('as1-oc-214-mat.stp')));
const { chunks, diagnostics } = exportStep(scene);  // or { schema: 'ap214' }, { meshes: true } once meshed
fs.writeFileSync('as1.stp', Buffer.concat([...chunks]));
console.log(diagnostics);  // []
```

### `threejs-import`

three.js JSON (the Object Scene format, as `Object3D.toJSON` and `threejs-export` write it) to a scene. `importThreejs(input)` takes the text, its bytes or the parsed object, and returns the scene and its diagnostics (problems in the file are diagnostics, never throws).

```ts
import fs from 'node:fs';
import { exportView, viewDifferences } from '@ncotb/cad-scene';
import { threejsJson } from '@ncotb/threejs-export';
import { importThreejs } from '@ncotb/threejs-import';

const { scene, diagnostics } = importThreejs(fs.readFileSync('assembly.json'));
// Our own files read back as written: export, import, and nothing drawn differently.
const back = importThreejs(threejsJson(scene, exportView(scene), { extras: true })).scene;
console.log(viewDifferences({ scene, view: exportView(scene) }, { scene: back, view: exportView(back) }));  // []
```

- **Our files with extras** (`--extras`: the `Scene`'s `userData` says millimetres, Z up below each top object's turn; before 2026-11-01, a root group's) come back as the scene they were written from: components by their index, with their names, sources and properties, each placed by its occurrences; parts by theirs, each with one level of detail from the file (`from: 'source'`) holding its faces by STEP face id, its B-rep edges, curves and points, and `closed`; materials by their scene index; and the hidden placements and per-placement colours as overrides (one per placement where it differs from the part's first: `InstanceOverride.ref`). What `exportView` left out (empty nodes) stays out.
- **Other files** keep their own tree: an object holding meshes and nothing else (but its own `edges`, `curves` and `points`) a placed part, its meshes one part, and every other object a component placed once (its name and matrix), its own meshes parts; a part shared wherever the file reuses its geometry and materials, its geometry's groups (if more than one) its faces, numbered from 0, each with its material (a mesh of one group has no face ids); an instanced mesh a placement per instance; lines (segments, strips, loops) and points parts of curves and points, materials as their colour and opacity; the root from metres, Y up, to millimetres, Z up. A child named `edges` of only lines beside one mesh, as our exporters write B-rep edges without extras, is that mesh's edges. Our files with extras written before 2026-10-24 (millimetres, no up axis, no root matrix) are read in millimetres as they are, otherwise as other files are (their extras aren't read). Geometries other than `BufferGeometry` (made from parameters) are skipped, and textures ignored, each with a warning.
- **`cad-scene`'s `sceneFromTree`** does the work from a neutral tree of nodes and meshes (`TreeNode`, `TreeMesh`, `TreeMaterial`), which `gltf-import` uses too; `viewDifferences(a, b, {tolerance, skipHidden})` compares what two scenes' export views draw, placement by placement (paired by name along the path and the centre of what each draws): names, visibility, each triangle's corners in the world with its face id and colour, edges, curves and points, each matched to one within the tolerance.

### `gltf-import`

glTF 2.0 to a scene, read with glTF-Transform: `await importGltf(bytes)` for a GLB, `await importGltf({ json, resources })` for a `.gltf` and the files its buffers name (data URIs need none; one not given is an error). Draco and meshopt are decoded on reading (their decoders imported only for files that use them); in a bundled page, `importGltf(input, { draco: { locateFile: () => wasmUrl } })` tells Draco's decoder where its WebAssembly is (or `wasmBinary`, its bytes), as the viewer's model worker does. It returns the scene and its diagnostics, as `threejs-import` does, through the same `sceneFromTree`.

```ts
import fs from 'node:fs';
import { exportView, viewDifferences } from '@ncotb/cad-scene';
import { glb } from '@ncotb/gltf-export';
import { importGltf } from '@ncotb/gltf-import';

const { scene, diagnostics } = await importGltf(fs.readFileSync('assembly.glb'));
// Our own GLBs read back as written, within the codec's quantization.
const { bytes } = await glb(scene, exportView(scene), { extras: true, hidden: 'extension' });
const back = (await importGltf(bytes)).scene;
console.log(viewDifferences({ scene, view: exportView(scene) }, { scene: back, view: exportView(back) },
  { tolerance: 0.05 }));   // []
```

- **Our files with extras**, beyond what three.js JSON's give: faces by Draco's `_FACE` attribute (Draco reorders triangles); hidden placements written with `KHR_node_visibility` hidden, and those left out (the default) back as hidden where another instance of their component has them, else absent (compare with `viewDifferences`' `skipHidden`); GPU instances (`EXT_mesh_gpu_instancing`) put back in the tree where their extras' `path` says, with their edges, curves and points, the tree nodes the export left empty made again from the names along the path (tree nodes carry their `path` in their extras since 2026-10-29).
- **Other files**, as three.js JSON's: a node of meshes alone a placed part, every other node a component, the scene's nodes the roots, a part shared wherever the file reuses it, its triangle primitives (if more than one) its faces, numbered from 0, each with its material (Onshape writes a primitive per face, so its parts close up for section caps); line strips and loops as segments, triangle strips and fans as triangles; base colour factors converted from linear (glTF's) to sRGB, except Onshape's (`srgbFactorsFrom(generator)`), which are sRGB already; GPU instances a placement per instance; textures ignored (a warning). glTF-Transform's own messages (an optional extension it doesn't know) become diagnostics.

### `3mf-import`

3MF to a scene: the core specification, the Materials extension's colours (`basematerials`, `colorgroup`, per-triangle properties) and the Production extension's model parts (objects in other `.model` parts of the package, by `p:path`). `import3mf(bytes, { creaseAngle })` returns the scene and its diagnostics, as the other importers do. The package is read by our own zip reader (fflate's streaming inflater) and XML tokenizer, the model part in 1 MB pieces, so a model of hundreds of megabytes of XML (a file of 377 MB, 4.4 M triangles: about 6 s on an Apple M4) is never held as one string; nothing else is needed, and it runs in a worker (no `DOMParser`).

```ts
import fs from 'node:fs';
import { exportView, viewDifferences } from '@ncotb/cad-scene';
import { threemf } from '@ncotb/3mf-export';
import { import3mf } from '@ncotb/3mf-import';

const { scene, diagnostics } = import3mf(fs.readFileSync('assembly.3mf'));
// Our own 3MF with extras read back as written (3MF has no lines; hidden placements kept): no differences, but
// for triangles with two corners at one position, which the exporter drops (4 of 96,566 in one model).
const r = threemf(scene, exportView(scene), { extras: true, hidden: 'keep' });
const back = import3mf(Buffer.concat(r.chunks)).scene;
console.log(viewDifferences({ scene, view: exportView(scene) }, { scene: back, view: exportView(back) },
  { lines: false }));   // [] for a model with no such triangles
```

- **Every file:** a mesh object is a part (`closed` true for `type="model"`, which 3MF requires to be a closed manifold, false for `surface`, unknown otherwise), with one level of detail from the file; a components object a component, placed by its components; the build's items the roots (a components object's a root occurrence, a mesh object's a root part, the item's part number, UUID and metadata its properties); a components object of one mesh object and nothing else is that part placed (`leafParts`). Faces: all of a mesh object's triangles of one colour are one face, numbered from 0, with that colour as its material. Normals are computed, smooth across edges where the triangles' normals differ by less than the crease angle (default 30 degrees, `DEFAULT_CREASE_ANGLE`) and split above it. Units are converted to millimetres; Z stays up. An object's or item's type, part number, Production UUID and metadata become its properties. Textures, beam lattices, slices, displacement and volumetric data are skipped with a warning, as is anything in an unknown namespace; a `requiredextensions` naming one we don't read is warned of and the file read anyway.
- **Our files with extras** (`stepconv --extras`): the tree, names, components and their sharing, per-placement colours and hidden placements kept (`--keep-hidden`) come back as the scene was, through `sceneFromTree` (from the `kerne:tree` and `kerne:materials` metadata), and faces by their STEP ids (each object's `kerne:faces` metadata); edges, curves and points don't (3MF has no lines), nor hidden placements left out. With `--3mf-assembly` the components are read as written, with their face ids (but not the parts' measures nor the model's sphere, which only the default form's `kerne:tree` carries). Our files without extras are read as anyone's: with the default build, a flat list of placed parts.

### `kerne-occt`, `kerne-smlib`

The backends, each a `Tessellator`: give it one part's model (OCCT takes STEP too: a part's model as `step-export` writes it, or a subset of a file), get back its triangles with the face each came from. OCCT's STEP route (`route: 'step'`) takes STEP only, kept as its native route's oracle: put `step-export`'s `StepTessellator` in front of it (after any cache), since `tessellateScene` sends models; in front of a backend taking models it passes them through.

```ts
import fs from 'node:fs';
import { buildSubset, parseStep } from '@ncotb/step-parser';
import { OcctTessellator } from '@ncotb/kerne-occt';

const file = parseStep(fs.readFileSync('assembly.stp'));
const data = buildSubset(file, [file.index.position(3812)]).bytes;   // a shape representation and its closure
{
  const tess = new OcctTessellator();
  await tess.init();                 // loads and compiles the module: from the file system in Node, by fetch elsewhere
  console.log(tess.info);            // name, version (with the module's hash), license, what it supports
  const r = await tess.tessellate({ format: 'step', data, rootId: 3812, linearDeflection: 0.1,
    angularDeflection: 0.5, edges: true, origin: [0, 0, 0] });   // deflection and origin in the file's units
  console.log(r.positions.length / 3, r.indices.length / 3, r.faces.length, r.edges?.length, r.diagnostics);
  console.log(tess.memoryBytes?.());  // the WebAssembly heap, which never shrinks
  tess.dispose();
}
```

OCCT returns face and edge ids, edges, wireframe curves and points. Each backend says, as an error, where its mesh is open along a model edge: OCCT's native route itself (its edges read whether asked for or not), backends reading STEP through `StepTessellator` (which asks them for edges and drops them after if they weren't asked for).

**SMLib** (`SmlibTessellator`, `kerne-smlib`) takes models only (`format: 'cad-brep'`), like OCCT's native route: its builder (`native/smlib_build.cpp`) makes SMLib's B-rep from the model, SMLib rebuilds the trims from the 3D edges and heals it (`new SmlibTessellator({ heal: false })` doesn't), and its tessellator meshes it. It returns face and edge ids, edges with kinds and dihedral angles, wireframe curves and points, and exact face measures (SMLib's areas). A face that meshes badly in its healed shell (by its exact area: failing as `faceFailures` judges, or over 5% off), or that the healer removes, is meshed again alone and unhealed, with shorter edges if need be, then healed and with the model 1024 times larger while it still fails (SMLib has absolute constants), the closest mesh kept (an info diagnostic says how many); faces meshed apart are then joined along the edges they share, each side's boundary split at the other's points so that both have the same vertices, and an edge that can't be joined is an error diagnostic (the mesh is open there); `new SmlibTessellator({ scale })` builds whole parts larger by a power of two, results at their own size; what the builder doesn't build yet is left out with a warning (`docs/backends.md`, SMLib). Its init options are OCCT's (`glue`, `wasm`, `version`).

**OCCT's routes** (`docs/brep-model.md` phase 7 and decision 8): by default (`route: 'native'`) `OcctTessellator` takes models (`format: 'cad-brep'`, the part's buffer) and builds OCCT's shapes from them directly, without writing or reading STEP, then heals and meshes them as OCCT's STEP reader does; it takes STEP too. A part with a kind it doesn't build (a composite curve as an edge's curve, which OCCT's reader doesn't read either; none in the corpus) fails with an error naming it. `new OcctTessellator({ route: 'step' })` takes STEP only (models through `StepTessellator`): OCCT's reader on our writer's output, kept as the native route's oracle (`corpus_checks/native_route.ts`) and for a host's OCCT build without the builder.

**A host's own build.** By default each backend loads the module beside its package (`dist/`). A host that already loads WebAssembly of its own can hand a backend its build instead (a sketch: `compiledModule` and `glueUrl` are the host's):

```ts
// OCCT: the Emscripten glue (its factory, or the .mjs's URL) and the module (bytes, URL or compiled), from one build.
await occt.init({ glue: 'https://example.com/occt/host_occt.mjs', wasm: compiledModule,
  version: 'host-occt 2026.10' });
// In a worker pool, the same as the backend's options (URLs or a compiled module; a function can't be posted).
new WorkerTessellator({ backend: { module: import.meta.resolve('@ncotb/kerne-occt'), export: 'OcctTessellator',
  options: { glue: glueUrl, wasm: compiledModule, version: 'host-occt 2026.10' } } });
```

- **An OCCT build must link our wrapper**, `native/occt_tess.cpp`, with the exports and settings [`third_party/README.md`](third_party/README.md#a-custom-occt-build-for-tess-occt) lists (OCCT 8, `-fwasm-exceptions`, `-UOCC_CONVERT_SIGNALS`, a modular ES-module build, the wrapper's functions exported). An OCCT module without it (`occt-import-js`, `opencascade.js`) can't be used: the backend calls the wrapper, not OCCT's classes. `init` checks the exports and fails naming what's missing. truck's module is likewise our wrapper (`native/`) and truck built as one.
- **The cache key:** `info.version`, which `tess-cache` keys include, names the module by a hash of its bytes, so a cache never answers from another build's results. A compiled `WebAssembly.Module` has no bytes to hash, so `version` is then required, and must change whenever the module does; with bytes, `version` replaces the default name and the hash is kept.
- **What's shared** is the download and the compilation, not a running instance: each tessellator (each worker's, in a pool) instantiates the module with its own memory.

### `tess-workers`

Any backend in a pool of workers: `worker_threads` in Node, module Web Workers in browsers (the package's export conditions choose). Each worker loads the backend from `backend.module` (a URL or resolvable specifier) and `backend.export` (the class name), with `backend.options` passed to its `init`. A request that takes longer than `timeoutMs` terminates its worker and fails with a `TessellationError`; the part fails alone, and a fresh worker takes its place. A backend that reports progress (`tessellate(req, onProgress)`, a `TessellationProgress`: a message and, where it can say, the face it's on and how many of the round's faces are done; tess-kerne does, throttled to one report per 100 ms) has its last report passed to the caller's `onProgress` and named in the timeout's message (`... timed out after 120000 ms (last: face #812 (row 40), split round 2, 3 of 9 faces done)`). `cpuTimeoutMs` limits a request by its worker thread's CPU time instead (none in browsers), so a loaded host doesn't change which parts time out: it's checked at each progress report (the worker's `process.threadCpuUsage`) and every `cpuPollMs` (default 1 s) from outside the worker (Node's `Worker#cpuUsage`), so a long step that reports nothing is stopped too, by at most about a poll past the limit; `timeoutMs` stays the backstop for a worker that waits rather than computes, and for browsers (set it to a multiple). `timesOf(result)` gives a result's wall time from its start in a worker and its CPU time. Workers are also replaced after a backend trap, after `maxPartsPerWorker` parts, or when the backend's memory grows beyond `maxMemoryBytes` (WebAssembly memory never shrinks). Defaults: cores - 1 workers, 120 s timeout, recycling above 256 MiB, no limit on parts. The same workers run jobs: `run(job, input, { onProgress, timeoutMs })` calls the function `job.export` of `job.module` on `input` (structured-clonable) in a worker, queued with the tessellation requests, resolving to its output (its typed arrays' buffers transferred); progress is the job's messages; no timeout unless given (`timeoutMs` on wall time, `cpuTimeoutMs` on the worker thread's CPU time, checked at each progress message the job sends and every `cpuPollMs`, so only on hosts that give thread CPU time); a job that throws rejects with its message and its worker is replaced. A pool made without `backend` only runs jobs (its `info` is `NO_BACKEND`). cad-heal's `healJob` heals a part this way (step-import's `heal`, above).

```ts
import fs from 'node:fs';
import { tessellateScene } from '@ncotb/cad-scene';
import { importStep } from '@ncotb/step-import';
import { WorkerTessellator } from '@ncotb/tess-workers';

const { scene } = await importStep(fs.readFileSync('assembly.stp'));
const pool = new WorkerTessellator({
  backend: { module: import.meta.resolve('@ncotb/kerne-occt'), export: 'OcctTessellator' },
  workers: 4, timeoutMs: 30_000, maxMemoryBytes: 512 * 2 ** 20,
});
await pool.init();                   // starts the workers, each loading the backend
const { meshes } = await tessellateScene(scene, pool,
  { linearDeflection: 0.1, angularDeflection: 0.5, concurrency: 4 });   // as many in flight as there are workers
pool.dispose();                      // terminates the workers
```

In a browser, the backend's module is fetched by each worker, and the pool's results' buffers are transferred, not copied. A bundled application (the viewer, with Vite) can't have its workers import a backend by a URL known only at run time: it gives the pool its own worker entry instead, which imports the backends statically and passes them to `serveWebWorker` (from `tess-workers/web-worker`), and spawns it with `webWorkerHandle(new Worker(new URL('./tess-worker.ts', import.meta.url), { type: 'module' }))` and `PoolTessellator` (from `tess-workers/browser`); `backend.module` then names one of the modules it passed (see `packages/kerne-gui/src/tess-worker.ts`).

### `tess-cache`

A `Tessellator` in front of another that keeps its results, keyed by a SHA-256 of the backend's name and version (which includes its module's hash, and the STEP writer's version behind a `StepTessellator`), the request and the payload (a part's model): a part asked for again, with the same deflections, is answered from the store. Whether a request asks for edges or measures isn't in the key: a result asked for them also answers requests without them (edges taken off), and one asked without them is meshed again for a request with them. Entries are stored compressed (deflate-raw, lossless: `packEntry`, `unpackEntry`). `storageLimit(handheld)` is a browser store's limit by the storage the browser grants (5 % of the quota, 256 MiB to 1 GiB, 256 MiB on phones and tablets). A store holding entries of an older cache format is cleared when a `CachedTessellator` first uses it. Stores: `MemoryStore(maxBytes)`, `FileStore({dir, maxBytes})` (Node; a directory, so it survives the process) and `IndexedDbStore({name, maxBytes})` (browsers; `tess-cache/browser` names the browser entry for type checking under Node), each within its maximum size by GreedyDual-Size-Frequency (tess-cache's `Gdsf`: each entry ranked by its uses times its cost, the request's time, per byte, aged; the least evicted), 0 disabling it. `CachedTessellator.holds(req)` says whether the store has a request's key (`tessellateScene`'s `order: 'cached'` sends such parts first).

```ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { tessellateScene } from '@ncotb/cad-scene';
import { importStep } from '@ncotb/step-import';
import { CachedTessellator, FileStore } from '@ncotb/tess-cache';
import { WorkerTessellator } from '@ncotb/tess-workers';

const { scene } = await importStep(fs.readFileSync('assembly.stp'));
const pool = new WorkerTessellator(
  { backend: { module: import.meta.resolve('@ncotb/kerne-occt'), export: 'OcctTessellator' } });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tess-cache-'));
const tess = new CachedTessellator(pool, new FileStore({ dir, maxBytes: 256 * 2 ** 20 }));
await tess.init();
for (const run of [1, 2]) {
  await tessellateScene(scene, tess, { linearDeflection: 0.1, angularDeflection: 0.5, concurrency: 4 });
  console.log(tess.stats());         // run 1: { hits: 0, failureHits: 0, misses: 5, errors: 0 }; run 2: 5 hits
}
tess.dispose();
```

Failures are cached too (failed parts' results, an error and no triangles, as cad-scene's `failedPart` says; and backend traps), timeouts not: how long a part takes depends on the machine and its load; `retryFailures: true` sends them to the backend again. The first time a cache sees a backend version, it deletes that backend's entries for other versions, which would never be read again (`keepOtherVersions: true` keeps them); other backends' entries are kept. A store's failures never fail a request: the backend answers instead, and `stats().errors` counts them. A miss costs nothing measurable, a hit about 0.4 ms.

### `threejs-export`, `gltf-export`, `3mf-export`

Each takes the scene and its export view, and writes one format (see what each format holds, under `stepconv` in [Command-Line Tools](#command-line-tools)). The output is deterministic: the same scene gives the same bytes.

```ts
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { exportView, tessellateScene } from '@ncotb/cad-scene';
import { threemf } from '@ncotb/3mf-export';
import { glb, gltfDocument } from '@ncotb/gltf-export';
import { threejsChunks } from '@ncotb/threejs-export';
import { importStep } from '@ncotb/step-import';
import { OcctTessellator } from '@ncotb/kerne-occt';

const { scene } = await importStep(fs.readFileSync('assembly.stp'));
const occt = new OcctTessellator();
await occt.init();
const meshing = { linearDeflection: 0.1, angularDeflection: 0.5 };
await tessellateScene(scene, occt, { ...meshing, edges: true });
occt.dispose();

// The export view, computed once for any number of exporters (each part's level at these settings); edges and
// curves only if asked for.
const view = exportView(scene, { ...meshing, edges: true });
console.log(view.looks.length, 'looks');                      // 5

// three.js JSON in chunks, so a large model never has to be one string; THREE.ObjectLoader reads the result.
await pipeline(Readable.from(threejsChunks(scene, view, { name: 'as1', edgeColor: [0.2, 0.2, 0.2] })),
  fs.createWriteStream('assembly.json'));               // or threejsJson(scene, view, opts) for one string

// GLB (metres and Y up, as glTF has it), Draco-compressed, with hidden instances kept as KHR_node_visibility; or the
// glTF-Transform document, to process further (merge, ...) before writing it with glTF-Transform's own tools (which
// compress it with the encoder registered: `draco3d.encoder` from draco3dgltf, `meshopt.encoder` from meshoptimizer).
const { bytes, diagnostics } = await glb(scene, view, { hidden: 'extension', unlitLines: true });
fs.writeFileSync('assembly.glb', bytes);
const { document } = await gltfDocument(scene, view, { compression: 'none', extras: true });
console.log(document.getRoot().listMeshes().length, 'glTF meshes');   // 10 (5 of faces, 5 of edges)

// 3MF: closed meshes only (or open ones as surface objects), an item per placed part or the assembly as components.
const r = threemf(scene, view, { build: 'assembly', colors: 'colorgroup', nonManifold: 'surface' });
await pipeline(Readable.from(r.chunks), fs.createWriteStream('assembly.3mf'));
```

Options:

- **three.js** (`threejsChunks`, `threejsJson`): `name` (the root object's), `doubleSided`, `defaultColor` (faces without a material; sRGB), `edgeColor`, `edgeKinds` (which B-rep edges to write: by default shared and free ones, not seams or degenerate edges), `extras` (our `userData`: source ids, properties, parts and `closed` where the source says whether a part's faces bound solids, scene material indices, face, edge, curve and point sources, and on the root the unit and up axis below it, millimetres and Z; default false); the root is a `Scene` holding the top objects, each turning millimetres and Z up into metres and Y up in its own matrix, as glTF's top nodes do, `keepEmpty` (keep tree nodes with nothing to draw beneath them; default false), `unit` (millimetres per the unit written, default 1000: metres, three.js's convention; any other scales the top objects' turn, which applications take for metres all the same, said in our extras as `fileUnit` so ours read back as written).
- **glTF** (`glb`, `gltfJson`, `gltfDocument`): the same, with `extras` for glTF's `extras`, plus `hidden` (`'omit'`, the default, or `'extension'` for `KHR_node_visibility`), `unlitLines` (`KHR_materials_unlit` on edges, curves and points), `exclude` (leave edges, curves or points out even when the view has them), `compression` (`'draco'`, the default, `'meshopt'` or `'none'`), `dracoPositionBits` (default 14), `instancing` (`EXT_mesh_gpu_instancing`; default false), `keepEmpty` and `unit` (as three.js's: default metres, glTF's convention). A primitive with more faces than `MAX_DRACO_FACES` (65,535) with Draco and extras throws a `GltfError`. The encoders (WebAssembly) are imported when first used. `gltfJson(scene, view, 'model.bin', opts)` gives the JSON and the buffer it names; with `undefined` for the name, the buffer is embedded as base64.
- **3MF** (`threemf`): `name`, `defaultColor`, `colors` (`'basematerials'`, the default, or the Materials extension's `'colorgroup'`), `build` (`'parts'`, an item per placed part, or `'assembly'`), `nonManifold` (`'omit'` or `'surface'`: for meshes that aren't closed manifolds, and parts whose `closed` is false), `hidden` (`'omit'` or `'keep'`), `extras` (each item's names as `kerne:path` metadata; default false). The model is in `unit` (millimetres per unit, one of 3MF's six: micron 0.001 to metre 1000), by default the scene's source unit (`Scene.sourceUnit`: a STEP file's root product's, a 3MF's, glTF's metres) where 3MF has a name for it, else millimetres: vertices divided by it, transforms' translations too. Meshes are welded by exact position (3MF wants shared vertices), and a mesh that isn't a closed, consistently oriented manifold isn't written as a solid.

### `cli` (`kerne-cli`)

The two tools (see [Command-Line Tools](#command-line-tools)), also as functions: `step2json(argv, io)` and `stepconv(argv, io)` take the arguments as the command line has them and the streams to use (`{stdin, stdout, stderr}`), and return the exit code. The `bin/` scripts call them with the process's arguments and streams; tests and other programs can call them with their own.

```ts
import { stepconv, step2json } from '@ncotb/kerne-cli';

const io = { stdin: process.stdin, stdout: process.stdout, stderr: process.stderr };
const code = await stepconv(['assembly.stp', '-o', 'assembly.glb', '--with-edges', '-q'], io);   // 0
await step2json(['-m', 'semantic', 'assembly.stp', '-o', 'assembly.sem.json', '-q'], io);        // 0
```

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
- `unit_scale.ts` reads every file twice, the second time with its length unit changed in its text, and holds every B-rep model, origin, mesh and placement to an oracle of what's a length (`docs/brep-reference.md`): the check that the scene is millimetres whatever the file's unit.
- `step_roundtrip.ts` takes every file through `exportStep` (AP242, or `SCHEMA=ap214`; `UNIT=` another unit than the source's) and reads it back, binding the written file with every value checked, in three layers: (1) the scenes (every placed part's path, names, world transform, visibility and face colours; every model, table by table); (2) OCCT (`occt-import-js`) on the written file: every placed B-rep vertex where our transforms put it, every mesh's face colours ours, and its reading of the original compared, told apart where OCCT reads that otherwise than we do; and OCCT's points on every face's surface and every edge's curve at the same parameters from both files (`kerne-occt`'s probe, `build-probe.sh`); (3) the area oracle on both files, face by face. `PLANT=move|colour|angle` plants a bug in about one file in 10, which the layers must see. About 5 min: `node --max-old-space-size=12000 corpus_checks/step_roundtrip.ts test_corpus/files.txt 1000`

## Roadmap

Done in 0.1.0: the STEP parser and writer, schema binding and semantic extraction, `step2json`; the scene model and STEP importer; the OCCT and truck backends with workers and caching (truck removed since, after 0.3.0); the three.js, glTF and 3MF exporters and `stepconv`. Done in 0.2.0: the [viewer](#viewer); levels of detail in the scene model; importers of glTF/GLB, three.js JSON and 3MF, through which the viewer reads every format; AP242 tessellated geometry read as it is; B-rep face measures; leaf products as placed parts, so round trips keep the tree; exports in the input's frame. Done in 0.3.0: the B-rep model (phases 1-14, `docs/brep-model.md`), each part's curves, surfaces and topology parsed into a format-neutral buffer at import, replacing STEP subsets, read natively by OCCT, truck and SMLib and written back to STEP; millimetres throughout; rigid placements; the canonical model; the SMLib backend and the fallback backend, with the exact join, the per-face fallback and the sliver fill; the area oracle; reproducible WebAssembly modules from pinned toolchains, and Linux.

Next, roughly in order:

1. **Publishing to npm:** emit JavaScript (`rewriteRelativeImportExtensions` is already on), package names and scope, per-package READMEs and licenses, the prebuilt WebAssembly modules in their packages.
2. **Large files in the browser:** reading instance bytes on demand instead of holding the file, 64-bit offsets.
3. **More of STEP:** PMI (semantic and graphical), user-defined attributes, materials, SHUOs, per-curve colours, named coordinate systems.
4. **Our own tessellator and a full oracle** (`docs/own-tessellator.md`): shape interrogation (inversion, projection to p-curves, fitting, intersection, bounds), analysis and healing, exact lengths, areas and volumes for every kind, then a mesher that meshes each edge once and every face against it.
5. **More formats** (the scene and tessellator interface were designed for them), by value:
   - **OCCT BREP** (`.brep`), OCCT documents (`.xbf`) and **FreeCAD** (`.FCStd`, whose `.brp` shapes OCCT reads).

Not planned for now: AP242 XML (`.stpx`); JT (ISO 14306), whose precise geometry is mostly Parasolid's and whose meshes a file may leave out; IGES, used mostly for legacy data whose unconnected trimmed surfaces need high-quality sewing (both in `docs/future.md`, their specifications in `third_party/`).

## Backlog

Known work not yet scheduled; the detail behind each is in the topic notes in `docs/`.

**Parser and extraction**

- PMI, semantic and graphical (`rec_pracs_pmi_v41.pdf` in `third_party/mbx-if-recpractices/`); 2D drawings (`GEOMETRICALLY_BOUNDED_2D_WIREFRAME`, skipped today) go with it.
- User-defined attributes; materials and densities; kinematics; SHUOs (specified higher-usage occurrences: a style, visibility or replacement that applies to one instance deep in an assembly, named by its path of occurrences; the importer doesn't read them yet, though it does apply per-instance styles given in the context of a chain of occurrences).
- AP242 tessellated geometry beyond the CAx-IF practice: curved triangles (`CUBIC_BEZIER_TRIANGULATED_FACE`), tessellated faces in B-rep shells (`TESSELLATED_FACE_SURFACE`), per-vertex and per-triangle colours (`STYLED_TESSELLATED_ITEM_WITH_COLOURS`): left to the backend, or ignored; tessellated validation properties not checked.
- Per-instance style resolution beyond what the importer does; per-curve colours in mixed parts.
- Named coordinate systems: placements among a representation's items that nothing uses (shown, not applied).
- Part 21 edition 3 constant references and anchors (sections skipped with a warning today; no corpus file has any).
- Files over 4 GiB (64-bit offsets); on-demand range reading; streaming raw conversion.
- More dictionaries (AP209, AP214 ed1); WHERE rules and complex-instance validity not checked.

**Tessellation**

- An on-demand check for geometric self-intersection, of meshes and of B-reps (faces crossing each other or themselves), apart from meshing; meshing checks topology only (oriented manifold per closed shell).
- A strict mode for bit-identical results across platforms, at a cost in speed and complexity (`docs/own-tessellator.md`, "Platform differences": what differs and the fixes measured).
- An adaptive meshing mode: the deflections driven by each part's size (its bounding box's diagonal, say) rather than absolute (absolute 0.1 mm gives a 32 m torus 3.9 M triangles), perhaps as a fourth profile beside coarse, medium and fine.
- A maximum chord (edge) length, as another CAD system's meshing profiles have (10 m in each); neither backend has one.
- tess-kerne's split rounds that run long: 115 of the corpus's 7,172 parts reached the cap at 24, 225 took 16 to 23. Meshed from scratch each round, a face's leftover refusals landed somewhere new each time, so its asks wandered; with keepSteiner (a face meshed again from its fourth meshing on starts from its last mesh's points) they settle: Kuka #4099 (the user's model) ends in 30 rounds of 48. What's left at the cap (3 of the 656 parts) and the corpus count again at 48 rounds are open. Tried and dropped: no split for a triangle refused only for its angle, or only splits that can change it, several pieces a span, edgeSpacingScale 0.7 and 0.5, a per-face progress stop. Probes in `workdir/lanes/t4-criteria/HANDOFF.md`.
- tess-kerne's snap of a turned sliver's apex onto its long edge, for slivers neither the flip nor the collapse mends (`docs/own-tessellator.md`'s turned slivers): its apex C, one of the mesher's own points, moved to its projection onto the longest edge AB. With AB interior: C re-placed on the surface there, the neighbour across AB split at C, the sliver gone. With AB a boundary span longer than twice the refinement floor: the edge split on its curve at the point nearest C's projection (AP and PB each at least the floor, EdgeMesh::split exact), every face's triangle on the span split there topologically, C taking the new sample's point. Either way every triangle touched, in every face, rechecked for facing as shipped and for its deviation (max(d, tol)), the step undone where any fails. Built and dropped: on a9's 656 parts (with keepSteiner, the flip and the collapse) the interior snap fired 9 times and mended no face (each in a face mended otherwise or failing anyway), the boundary one never; no fixture reached either (a plane strip with its edge offset in-plane within its tolerance gets no Steiner point near it), so neither could be tested. For models in the wild that need them.
- tess-kerne's placement of healed p-curves as its own projections (EdgeOptions::placeHealedPcurves, off): it mends healed faces whose given p-curves miss their points (OCC22962 #1231, bug33261 #23887, the bicycle's #2022) and turns others, by two mechanisms on the bicycle's #2763 (healed): its inside samples moved to their points' feet one by one zigzag along a boundary nearly straight in (u, v), the edge's curve 8e-4 mm off the surface (#20155 and #16263 8 triangles turned each, #20837 and #16057 4, across a knot line); and its ends moved to their vertices' feet where the edge's curve ends short of its vertex, healing's 13 x tolerance gap covered by growing the edge (#16389, #16371 3; an end kept where the vertex is past the use's tolerance doesn't apply, the tolerance grown to cover it). bug25287 #2134 worse with it too. The probes and notes in `workdir/lanes/t4-criteria/healed-placement/`.
- tess-kerne's metric on free-form surfaces: a term for the surface's twist (how fast the principal directions turn along a direction), so the 1000:1 size ratio can hold in 3D there as it does on elementary surfaces. The ratio in 3D on every surface, without it, made B-splines slow and turned: projector-lift #1677/#1685's B-spline faces #12889 and #12890 (35k triangles each, 13 and 44 turned against the surface inside the face, the part 5 s to 96 s), bug32239 #109721 (8 s to 269 s), sit-stand #1620/#1628 (13 s to 219 s, 2 faces turned) (`docs/own-tessellator.md`). The 3D floor and refinement's worst-point fallback (a refused sliver broken where it strays farthest) are both limited to elementary surfaces until free-form ones have a metric that models twist: the fallback on B-splines turned projector-lift's #12889, #12890, #12897 and #12898 against the surface (1 to 6 triangles each). Tried: a term from nabla II (totally symmetric, by Codazzi) along the principal directions e1, e2, by central differences of II with the Christoffel terms, each size capped where the cubic's share passes the deflection: h1 <= sqrt(8 d / (|c1| h2)), c1 = nabla II(e1; e1, e2) (the normal turning sideways), and h1 <= (16 d / |a1|)^(1/3), a1 = nabla II(e1; e1, e1). On a9's 656-part list (medium, 10 degrees, interleaved), against the head's 317 failed faces and 13.67M triangles: the fallback on every surface alone 331 failed (turned 132 -> 143; projector-lift's three parts 0 -> 2 each); with the term at every point as well 333 failed, +13% triangles, +13% CPU; with it at the grid's nodes only (the points between take it through the grid) 331 failed, +13% triangles, +6% CPU. The term mends projector-lift's faces (0 failed, 3.1 s) but refines broadly elsewhere (faces at the point cap 29 -> 35) and adds turned faces on LMP1 and VW, so it doesn't pay as it stands; a term that binds only where the fallback or the floor would act is untried. With the split rounds' cap at 48 the named parts no longer fail with the floor and the fallback on (projector-lift, sit-stand and bug32239 meshed, 1.3 to 1.6 x their CPU), but on the 656 (the head's criteria otherwise, interleaved, 300 s of CPU a part, each against the head over the parts both finished), against 233 failed faces: the 3D floor on every surface 234 failed (turned 72 -> 75, past d 16 -> 15), +6.7% triangles, +58% CPU, 3 more parts past 300 s (sit-stand #1663 and #1655); the fallback on every surface 246 failed (turned 72 -> 84), -0.7% triangles, CPU the same; both 238 failed, +6% triangles, +56% CPU, the same 3 parts past 300 s; on the user's models (248 parts, 59 failed) 60, 68 and 61 failed, the floor +125% CPU. So both stay limited to elementary surfaces.
- tess-kerne: a certified bound on a triangle's true distance from its B-spline surface, rather than on the parametric gap |S(u, v) - L(u, v)| that every bound in the criteria bounds today: where a surface's parameterization runs very unevenly most of that gap lies along the surface, so faces truly within d (`bm2_ec_exhaust-A.stp` #9's #1944 and #3228) refine to their point cap. dist(L(x), S) is 1-Lipschitz in L(x), so cells of radius r inverted at their centres bound it soundly, at a cost that needs a second-order form (a Newton step with the cells' bounds on S's second partials) to be affordable; until then such a face's finished mesh is verified by dense sampling and kept with a warning (`docs/triage.md`).
- Healing's fit of a p-curve for a curve already off its surface: to a tenth of how far off it is rather than a quarter of the fit tolerance, which healing then covers by growing the edge's tolerance anyway; most of `bug29979_firetherm_12.step` #206858's 57 s of fits, nothing on the user's models (LMP1's curves step is thousands of cheap edges), at the cost of p-curve errors and some edge tolerances growing by up to that tenth.
- tess-kerne's deviation bound on free-form surfaces along the triangle, the precondition for the 3D floor there: the normal part of D2S[d, d] along each edge direction d, over a region that follows the triangle rather than its (u, v) box. `Local::bounds()` bounds the parametric deviation |S(x) - L(x)| from max |S_uu|, |S_uv|, |S_vv| over the box (or its pieces), and a sliver the 3D floor allows (1000:1) laid diagonally in (u, v) along a direction of low curvature has a box about 1000 times its area: the bound takes the curvature across the sliver from points far off it, and the parameterization's tangential acceleration (which moves points along the surface, not off it), so such triangles are refused whatever the metric says and refined round after round. Elementary surfaces escape it by their closed-form distances. Measured with the floor in 3D on every surface (a9's sweep probe, the head's criteria otherwise): projector-lift-ap242 #1677 4 s to 96 s with faces #12889 and #12890 past d, sit-stand-ap203 #1628 10 s to 175 s with 2 faces turned, bug32239 #109721 7 s to 214 s; with a twist term in the metric as well (sizes capped by nabla II along the principal directions) no better (195 s, 38 turned on #1677), so the metric isn't the floor's obstacle there. What makes the bound loose, measured on those parts' refusals that dense samples put within d (their free-form faces all rational B-splines): bounds each at most the one before, from the box's (B0) to the partials' sampled maxima in the same formula (B1), their exact form over the triangle in place of the cross term's AM-GM and the enclosing circle (B2), the directional |D2S(y)[d_i, d_i]| at its sampled maximum per corner (B3), and its normal part (B4); the first within d B1 for 30 to 73% of them, B3 for 17 to 56%, B4 for 8 to 15%. Each step's factor: the boxes 1.4 to 11.6 x (across knots 2.2 to 18 x), the cross term and circle 1.00, the magnitudes against the directional form 1.1 to 1.2 x, the remainder against the error about 2 x. So the derivative boxes come first, the normal part last. A bound over a cover of the triangle by its sub-triangles' boxes (halved at their longest side, up to 32), cut at the surface's breaks, mends nothing on the 656: 233 -> 239 failed faces, -0.65% triangles, +31% CPU (uncut 234, +17%). The rational boxes about each rectangle's own origin (cad-geom) took sit-stand's from 11.6 x to 2.6 x, neutral on the 656's meshes; what's left on rational strips is S_uv's term w_u S_v, which intervals don't cancel.
- OCCT at tighter angles: `bug30790.step`'s parts #11-21 and #24 take 0.5 s each at 28.6 degrees, 24-44 s at 15 (medium) and time out at 12.5 and below, whatever the distance; find out why (the same file has the corpus's most unmeshed faces).
- **The SMLib backend** (`kerne-smlib`, `docs/backends.md`, SMLib): built for what it leaves out (edges with p-curves only, Part 42's swept surfaces, composite and offset edge curves); its memory (6 kB a triangle; parts past 2 GB fail); the faces its tessellator still fails or meshes off (`corpus_checks/smlib_occt.log`; `docs/backends.md` has the causes found, and a triangulator defect a patch didn't safely fix); the edges its meshes are still open along (an error per part: SMLib putting a corner off the model's vertex, chains of different shapes; edges a closed shell shares with another shell are left unjoined, for the importer to normalize such shells); the scale option and the larger retries to measure again once lengths are millimetres at load; its exact areas as a second area oracle for B-spline and swept faces, once those are trusted.
- OCCT: ShapeFix's split of a face whose hole touches its seam (bicycle #23723, left as is); Delabella for faces with thousands of holes (6 times as fast on `bug24024_slow_import.stp`); size cuts (CJK code-page tables, writer code).
- SMLib crashes on `as1_motor.step` #7316 ("memory access out of bounds"), as imported and healed alike when run alone, yet has meshed it as imported in a pool worker that ran other parts first: an outcome that depends on the worker's history, which matters for the default fallback (a part's result shouldn't depend on what its worker did before; `corpus_checks/README.md`'s `heal_effect` row counts its 20 faces as noise). Not looked into.
- `backend_speed.ts` and `cache_check.ts` run again and their logs committed (the last were with truck, removed since: `git show V0.3.0:corpus_checks/backend_speed.log`), with low power mode off and the CPU idle.

**Geometry** (`docs/shape-interrogation.md`)

- Our own shape interrogation made rigorous and centralized: the audit list in `shape-interrogation.md` (`nearestParam`, at runtime through `edgeParams` and outlines; `nearestParams`; `edgeParams`; `step-import`'s seam and coinciding p-curve judgements; the area oracle's own `nearestParam`; the evaluators' numerics) revisited, and curve and surface evaluation, manipulation and interrogation brought into one implementation built as that note says (branch and bound on conservative bounds with a tree, knot insertion, the objective in Bernstein form, interval or exact arithmetic where needed, guarded Newton, IPP), likely C++. First, SISL (`s1954`) prototyped as an independent oracle for the corpus checks, compared with `brep_geometry`'s results.
- cad-geom's projection along a side of its surface's domain, where the curve is far past it: the trace's march stops partway along a long stretch whose feet are clamped to the side (on a unit square, a circle of radius 0.6 about its centre, 0.1 past a side at most, stops about 0.07 along the stretch on y = 1), since its predicted step is the unclamped foot's rate, which the clamped corrector then disagrees with by more than its tolerance. The rate along the side alone (its free parameter's) would follow it. The corpus's curves past a side are within about 1e-2 of it and trace whole; `project_test.cpp`'s cases keep to ranges that do.
- cad-geom's trace drifting where the feet are barely determined (beside a nearly collapsed direction of the surface), by an end the trace's interior checks don't reach: `bug26451_Test_STEP.stp` #15955 face #20441. Edge #77404: its surface's v nearly collapsed near u = 1 (|S_v| about 0.08: v from 0 to 0.92 spans 0.07 mm), the march drifts to v = 0 by its end, 0.072 off where the curve is 0.0054 off (dense inversion), its end vertex's unique foot (0.994, 0.916) 4e-6 off. Edge #77406: seeded at its start vertex's foot (0.9869, 0, 8.4e-4 off) the trace took a spurious branch through the interior (9.88 off: fixed by the retrace from a global foot), but retraced from the interior it drifts near that start to (0.9789, 0), 0.0256 off against the curve's 0.0088. Both are invalidModel either way (tol 1e-6), but healing grows their tolerances by up to 14 x what their gaps need. Tried and dropped: the ends' vertex feet as retrace candidates (fixed #77404, but replaced the trough test's genuine second branch, whose end must stay different), and that gated on Newton from the traced end reaching the vertex's foot (kept the trough, lost #77404). What's needed is a test that tells a drift along a barely determined direction from a genuine second branch.

**Import**

- The canonical model's rules with no example yet (`brep-reference.md`, "The canonical model", rules 4 and 5; none in the corpus or in `test_corpus/models/`, 31 STEP files and 205,297 faces), each with the first importer that brings one (IGES's composite curves and offset surfaces, OCCT BREP's offset surfaces): a composite edge curve split into an edge per segment (a vertex at each join, the coedges a run in segment order, fresh ids for the pieces after the first; p-curves re-parameterized per segment where that's exact, lines and B-splines, else dropped, said), so no edge is on a composite curve and OCCT's builder (which fails the part on one) loses the case; an offset of a plane, cylinder, cone, sphere or torus as the analytic surface it is (a radius changed, a plane or apex moved; through the axis the face turned and its p-curves' u shifted by pi, transform.ts's per-coordinate maps), so offsets remain only over other surfaces; a rectangular trim reversing a direction unwrapped with its face's sense turned, once a file shows how other readers take one. No format change: each adds a check to `validateBrep` and removes a case from every backend.
- Healing as a pass on the B-rep model, on by default with one switch to turn all of it off (`docs/own-tessellator.md`; what OCCT's and SMLib's healers do: `docs/healing.md`; `brep-model.md`, phase 14, kept out of the canonical model since each needs a tolerance or geometry): closed shells oriented outward by their signed volume (the k1 key's seven closed sheets, solids by rule 11, face into the material: OCCT's healing turns its meshes of them outward, SMLib's stay inside out, though `tessellateScene`'s orientation passes turn every backend's meshes of them, and of voids facing into the material: `orientResult`, `orientShells`); sewing coincident edges, merging nearby vertices, small edges and sliver faces.
- Healing, as an opt-in: an edge far off its face's surface (a use without a p-curve, its curve past 100 edge tolerances and 10 deflections off; the face fails by default) projected anyway, the face's loop following the projected feet, with a warning (`docs/own-tessellator.md`, "An edge far off its face").
- Healing's near-tangent merge: faces whose boundary in (u, v) crosses itself or runs through its own point where two edges leave a vertex under 2 degrees apart (the boundary nearly doubling back, as VW #2407), which merging the two edges' near-tangent stretches could fix. 32 such faces in the coverage run of 2026-11-20 with healing off (`LMP1.step` 8, `trj4_s1-ec-214.stp` 8, `Median_cx-fs01_bicycle.stp` 7, `trj4_k1_top-ec-214.stp` 2, the three lightarm files 1 each, `VW.step`, `Checking_Fixture_Clamping.STEP`, `bug24383_224013.stp`, `trj10_b2-oc-214.stp` 1 each), none meshed with healing on as it is; their sizes against their tolerances not yet checked (a face within its tolerance is another case).
- Healing's fishtail cut: a face's two edges whose curves cross each other just short of their shared vertex, within its tolerance, so the face's boundary in (u, v) crosses itself there; the vertex moved to the crossing and both edges' ranges ended there. Built and set aside (2026-11-21, its patch in `workdir/2026-11-20_free-form/cornerCrossing.patch` with `cornerCrossing-crossing.ts`): of 5 candidate faces (`VW.step` #2478 face #302055, `OCC5099.stp` #14343 #18100, `bug24383_224013.stp` #11 #10152 and #10172, `trj7_b1-ec-214.stp` #10 #18168) it brought back 1 (OCC5099's). Faces about their tolerance's size (`bug24383_224013.stp`'s 15 of 0.039 mm at 0.0508) cross mid-face, not at a fishtail, and are another case.
- Baked copies' consumers (`brep-model.md`, decision 29), with the first importer that instances within a part (OCCT BREP's located shapes) or the first file with a face used both ways (the builder copies it: none in the corpus): Details naming a copy's fresh id and its source's (`#91234: a copy of #123, through #456`), Select by ID with a source id selecting every copy, colours and diagnostics by source id through the `copy` table. The builder fills the table; nothing reads it yet.
- OCCT BREP and FreeCAD import and export through the B-rep model: our BREP parser into the model, BREP written by our own writer or by OCCT after the native builder (`brep-model.md`, Exporters; `future.md`); then QIF; IGES MSBO when taken up.
- Levels of detail in use: the scene holds several per part, but the viewer and the exporters use one at a time (`chooseLod`); no level is chosen by distance yet.
- Conic p-curves on surfaces whose parameters scale unequally (a cylinder's or cone's in a file not in millimetres; an angular surface's in degrees) converted exactly, in place of dropped with a warning: a stretched conic is still a conic, an ellipse or hyperbola with its parameter shifted, a parabola's mapped affinely, the map carried into trim parameters on it (`brep-model.md`, decision 34; none in the corpus).

**Export**

- `roundtrip_corpus`'s 3MF forms of `bug25381_test_assembly_invisible.step`: placement 4 (`/ASSEMBLY/=>[0:1:1:5]`, a box in a subassembly) read back with its 2 triangles unmatched; the log of `acadb1b` had none, `6a0f062` has it; the cause not found.
- The 3MF Production extension.
- Exporting STL and OBJ (the mesh helpers are there).

**Viewer**

- An option to switch ambient occlusion from N8AO to three.js's `GTAOPass` (no dependency), to compare.
- The browser check's "step ids" (select by id) failed once in a full run on a build (`BUILD=1`) under load from another checkout's work, and passed twice alone; found 2026-11-12, cause not looked into.
- Optional `three-mesh-bvh` for faster raycasting on large meshes, now only where a zoom gesture turns about (picking is by ids drawn off screen) (more complexity; less reliable on some mobile GPUs).
- Several files open at once, each a top node of the tree named after its file (the viewer opens one model at a time).
- Layers in use: `Scene.layers` is read from STEP (names, visibility, member parts and faces) but nothing uses it yet. The viewer showing layers, hiding the members of invisible layers (as OCCT and CAD viewers do), and the exporters carrying layers in our own extras, so they survive round trips (the importers of glTF, three.js JSON and 3MF give none today).

- The viewer's healing limited to the parts it meshes: Heal B-reps heals every part with a B-rep (cad-heal's `healScene`), while the model worker meshes only the parts placed in the tree (`model-load.ts`'s `meshable`), so a part no product places would be healed and never drawn (its B-rep model also stays in the worker, never handed to the page). The STEP importer makes a part of every shape representation with geometry, placed or not; none of the corpus's 486 STEP files under 30 MB has one (3,184 parts, all placed, 2026-11-23).
**Tests**

- Checks that pass or fail with the machine's load, to be made deterministic (a condition waited for, not a time; or timings measured relative to a calibration): the viewer's browser check "zoom while loading" ("zoomed more than once a second") and "step ids" ("select by id") failed in a full run under load and passed alone; "replay in real time" ("the pause cut", its steps late against the recording's times) failed alone under load, at `6a0f062` too, not yet run on an idle machine. Corpus checks whose meshing times out under load give other counts from run to run (`roundtrip_corpus`'s `bug24024_slow_import.stp` "nothing to export", `truck_occt`'s timeouts).
- The viewer on iOS itself: Mobile Safari in the iOS Simulator (Xcode and its iOS runtimes, macOS only), driven by safaridriver or Appium, running `safari-check.ts`'s checks and phone-specific ones (touch, the phone's viewport, a phone's memory and worker limits); today's Safari check runs desktop Safari, the same WebKit engine.

**Open questions**

- Which AP242 edition stepcode's schema is (later than edition 1; it binds files of editions 1-4 alike).
- The ISO EXPRESS schemas' redistribution terms, for the generated dictionaries (names and structure only).
- JT's "combining formats" clause, as it applies to converting JT to glTF or 3MF.

## Contributing

Pull requests are welcome; see [`CONTRIBUTING.md`](CONTRIBUTING.md). Their authors sign the [Contributor License Agreement](CLA.md) once, by a comment on their first pull request, which a GitHub Action (`.github/workflows/cla.yml`) asks for and records.

## License

The GNU Affero General Public License, version 3 only (AGPL-3.0-only, [`LICENSE.txt`](LICENSE.txt), since 0.2.0: versions and commits prior to 0.2.0 were Apache-2.0 except where noted, and remain available under it), except `packages/kerne-occt`, which is LGPL-2.1 with the Open CASCADE exception, as OCCT is ([`packages/kerne-occt/LICENSE.txt`](packages/kerne-occt/LICENSE.txt)), and the demo models in `test_corpus/demo/`, which are Marsette Vona's under CC BY-SA 4.0 ([`test_corpus/demo/LICENSE.txt`](test_corpus/demo/LICENSE.txt); deployed with their license beside them, `content/demo/LICENSE.txt`). The other code we build against keeps its own license: OCCT LGPL-2.1, stepcode BSD-3-Clause, SMLib (usd-brep) Apache-2.0, glTF-Transform and fflate MIT. The code here is written independently, using OCCT as a reference and test oracle only, not translated from it.
