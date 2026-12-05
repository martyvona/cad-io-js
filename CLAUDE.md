# CLAUDE.md

Notes for working on kerne: how work is done here, the decisions every part depends on, and where the rest is. [`README.md`](README.md) is the user and developer documentation (building, the tools, the architecture, the packages, the roadmap); testing and the corpus are in [`docs/testing.md`](docs/testing.md), the backlog beyond each package's in [`docs/backlog.md`](docs/backlog.md); this file doesn't repeat it.

**Topic notes**, read the one for the work at hand:

| File | For work on |
|---|---|
| `packages/step-*/README.md` and `packages/step-*/docs/dev-notes.md` | STEP parsing, schemas, import and export: each package's README is its API and what it does with files; its dev notes (step-parser, step-schemas, step-import) the corpus's examples, the differences from OCCT and the backlog; STEP itself and what real files do is in [`docs/step_tutorial.md`](docs/step_tutorial.md) |
| `packages/kerne-occt/`, `packages/kerne-smlib/`, `packages/tess-workers/`, `packages/tess-cache/` (README and `docs/dev-notes.md` each) | the backends (OCCT: build, routes, patches, probing, quirks; SMLib: build, builder, retries, stitch, quirks), the worker pool (timeouts, limits, threads), the mesh cache (keys, eviction, limits); `tessellateScene`, profiles, faces that fail to mesh, the repairs, the fallback and the TypeScript area oracle are cad-scene's; BRL-CAD, Solid Core and SINTEF (evaluated, not taken) in `docs/backlog.md` |
| [`packages/cad-scene/README.md`](packages/cad-scene/README.md), [`packages/cad-scene/docs/dev-notes.md`](packages/cad-scene/docs/dev-notes.md) | the scene model and its API (`tessellateScene`, `exportView`, `sceneFromTree`), placements, frames, units, extras; the dev notes the rules' reasons and the round trips; triage, judging meshes and choosing a backend: the criteria per face, the targets (rendering, manufacturing, analysis), the choice between primary and fallback, what errors and warnings do, the records |
| `packages/{threejs,gltf,3mf}-{import,export}/` (README; `docs/dev-notes.md` for gltf-export and 3mf-export) | each format's importer and exporter: what it reads and writes, options, the libraries' quirks (glTF-Transform, the codecs, the validator, lib3mf, the 3MF spec), their backlog |
| [`packages/kerne-gui/README.md`](packages/kerne-gui/README.md), [`docs/dev-notes.md`](packages/kerne-gui/docs/dev-notes.md) | the viewer (the README: running, keyboard shortcuts, links and `cadViewer`, recording and replay, building and deploying, https; the dev notes): loading, export, rendering, sections, camera and input, picking, the tree and appearance overrides, updates, automation and replay, the browser check, three.js/Vite quirks |
| [`docs/file_format_research.md`](docs/file_format_research.md) | new formats (IGES, BREP, FreeCAD, QIF, JT and why it's not a priority): what each holds, how it maps onto the B-rep model, samples, the JT specifications |
| [`docs/backlog.md`](docs/backlog.md) | the backlog that isn't one package's (each package's is in its `docs/dev-notes.md`, "Backlog"): new formats, cross-package geometry and tessellation, the viewer, the tests, open questions; kernels and prior art evaluated and not taken |
| [`packages/cad-brep/README.md`](packages/cad-brep/README.md), [`docs/dev-notes.md`](packages/cad-brep/docs/dev-notes.md) | the B-rep model every part's exact geometry is held in: the buffer, the rules and the canonical model, every geometry and topology kind (definition, parameters, orientation), lengths and transforms, items, what real data looks like, what a backend does with a model, creating and editing models, the TypeScript geometry; the dev notes why the model is as it is, its open questions and backlog |
| [`packages/tess-kerne/README.md`](packages/tess-kerne/README.md), [`docs/dev-notes.md`](packages/tess-kerne/docs/dev-notes.md) | our tessellator: its architecture and API, the rules it's built by (edges, the 2D mesher, the criteria, poles, folds, platforms) |
| [`packages/cad-heal/README.md`](packages/cad-heal/README.md), [`docs/dev-notes.md`](packages/cad-heal/docs/dev-notes.md) | our healing: the pass, its fixes, options and diagnostics, and the rules it's built by (the analysis buffer, tolerances and their growth, curves on surfaces, topology, orientation) |
| [`packages/cad-heal/docs/reference-healers.md`](packages/cad-heal/docs/reference-healers.md) | what OCCT's and SMLib's shape healers do to a B-rep before meshing: when they run, each operation, tolerances, how they orient shells, how each backend makes missing p-curves, what our wrappers do around them |
| [`packages/cad-oracle/README.md`](packages/cad-oracle/README.md), [`docs/dev-notes.md`](packages/cad-oracle/docs/dev-notes.md) | the oracle (exact lengths, areas, volumes, point classification, judging meshes): its engines, rigor and stated errors, trust, how it's checked |
| [`packages/cad-geom/README.md`](packages/cad-geom/README.md), [`docs/dev-notes.md`](packages/cad-geom/docs/dev-notes.md) | the interrogation core: its contracts, rigor and arithmetic, results across platforms, tolerances, surfaces as they close in fact, projection, the face API, dependencies, clean room |
| [`packages/cad-brep/README.md`](packages/cad-brep/README.md), [`docs/dev-notes.md`](packages/cad-brep/docs/dev-notes.md) | the B-rep buffer's API (builder, views, validation, JSON, the analysis buffer) and its TypeScript geometry: evaluators, closed-form inverses, `nearestParam(s)`, outlines, and their limits (rigorous interrogation is cad-geom's) |
| [`docs/licensing.md`](docs/licensing.md) | the licenses, the CLA, and clean-room rules for code that could derive from OCCT or others |

**History:** every decision since 0.1.0 with its alternatives and measurements is in `git show V0.2.0:CLAUDE.md`; each phase's steps and phase 0's backend comparison in `git show V0.1.0:CLAUDE.md`. Look there before redoing a measurement or reopening a decision.

## Working here

### The repository

| Path | What |
|---|---|
| `docs/` | the topic notes above, `testing.md` (the corpus, the tests, the corpus checks), and `step_tutorial.md` (STEP AP203/214/242 in practice, for users too); new notes go here |
| `packages/*` | the 25 workspace packages (`packages/vite`: `@ncotb/vite`, the Vite preset) (each package's README for those that have their own documentation (the `step-*` packages, `cad-brep`, `cad-scene`, `kerne-occt`, `kerne-smlib`, `tess-workers`, `tess-cache`, the format packages, `kerne-cli`, the viewer `kerne-gui`), else the README's "Package APIs"); tests in each `test/` |
| `packages/cad-brep/` | `icons/` the viewer's geometry icons for its README, made from `kerne-gui`'s `tree-panel.ts` by `scripts/doc-icons.ts` (the pre-commit hook runs it when that file is staged); `src/layout.ts` (the B-rep buffer's format) and `src/analysis-layout.ts` (the analysis buffer's, its companion), `include/cad_brep.h` and `include/cad_analysis.h` (generated from them by `gen/header.ts`, its building blocks in `gen/common.ts`: run it after changing a layout; a test checks they're current); `src/columns.ts` the column format both share |
| `packages/cad-geom/` | the interrogation core in C++ (its `docs/dev-notes.md`): `native/include/cad_geom/` the contracts, `native/src/` their implementations, `native/test/` C++ tests on our own harness (`check.h`; `fixtures.ts` embeds test models and reference shapes); `build.sh` (`libcadgeom.a` for WebAssembly or `T=native`; `test` runs the tests natively under ASan and UBSan and as WebAssembly; `module` links `dist/cad_geom.{mjs,wasm}` from the C API in `native/src/cad_geom_api.cpp`, which `src/index.ts` wraps; a guard refuses Eigen headers outside its allow-list) |
| `packages/cad-oracle/` | exact measures (its `docs/dev-notes.md`): `native/include/cad_oracle/oracle.h` the contract, `native/src/` lengths, the engines for elementary faces (`closed.h`), extrusions and revolutions (`swept.h`) and free-form faces (`free.h`, its area there too), the numeric inner integral they share (`inner.h`), their areas (`area_closed.cpp`, `area_swept.cpp`) and other integrands (`integral.cpp`), on cad-geom's core and its face API's C functions (`geom_api.h`, declared there); `build.sh` as tess-kerne's (`module`: `dist/cad_oracle.{mjs,wasm}`; `test`: `native/test/` on cad-geom's harness and fixtures, natively under ASan and UBSan and as WebAssembly) |
| `packages/kerne-occt/` | `native/occt_tess.cpp` (the wrapper), `native/occt_build.cpp` (the native route's builder: a part's model into OCCT's shapes); `build-occt.sh` (OCCT into `build/occt-Os/`, applying `occt_patches/` to `build/occt-src/`); `build.sh` (links `dist/`); `build-probe.sh` (`dist/occt_probe.*`, for checks) |
| `packages/kerne-smlib/` | `native/smlib_build.cpp` (a part's model into SMLib's B-rep), `native/smlib_tess.cpp` (the wrapper), `native/tbb/` (oneTBB's serial stand-in); `build-smlib.sh` (SMLib into `build/smlib-wasm/`, or `T=native` `build/smlib-native/` for probes), `build.sh` (links `dist/`) |
| `packages/step-schemas/` | `dict/` the generated dictionaries (committed), `gen/` their generator |
| `corpus_checks/` | the corpus checks with committed logs (its README lists them) |
| `test_corpus/` | `files.txt` (517 files), `third_party/pull.sh` (fetches them), `models/` (the user's Onshape exports), `demo/` (the deployed demo models) |
| `third_party/` | `pull.sh`: OCCT, stepcode, usd-brep (SMLib), Eigen (cad-geom), the 3MF specifications, the MBx-IF practices, the JT specifications (all ignored) |
| `workdir/` | ignored: dated deep dives and measurement records; findings worth keeping go in this file, the notes or the README |
| `test/` | repository-wide tests (`ascii.test.ts`) |
| `env.sh` | `source env.sh`: checks and sets up the toolchain, and turns on the git hooks in `.githooks/` |
| `scripts/` | `deploy-viewer.sh` (to GitHub Pages, from a clean, pushed commit), `npm-stage.ts`, `npm-check.ts` and `publish-npm.ts` (npm: the packages staged in `.npm/`, tried as a dependent would, published), `deploy-demo.sh` (the demo models alone), `demo-catalog.ts` (their `catalog.json`), `md2pdf.sh` (Markdown to PDF with Typst), `check-dist.ts` and `fresh.sh` (what's built, against its inputs: build scripts skip fresh artifacts, `npm test` refuses stale ones), `build-tests.sh` (`npm test`'s C++ test binaries), `doc-icons.ts` (cad-brep's geometry icons from the viewer's), `diagrams.ts` and `diagram.typ` (the Markdown's diagrams as SVG, with Typst and merman), `fetch-emsdk.sh` (the pinned Emscripten into `third_party/emsdk/`, which `emsdk-env.sh` puts on PATH for `env.sh` and the build scripts) |

### Commands

- `npm test`; `npm run typecheck` (`tsc --noEmit`). **Never `npx tsc -b` at the root**: it writes a `.js` beside every `.ts`.
- A single package: `node --test packages/<p>/test/*.test.ts`, not `node --test <directory>` (that fails whatever the code, so a mutation run reports every mutant caught).
- Corpus checks: `node --max-old-space-size=8192 corpus_checks/<check>.ts test_corpus/files.txt 1000` (the list, then the maximum file size in MB); `roundtrip_corpus` needs `--max-old-space-size=12000` (about 16 min). Several at once sharing a fresh mesh cache: `node corpus_checks/round.ts <check> ...` (`corpus_checks/README.md`).
- `kerne-gui start|stop|status|open|shot|replay`: `packages/kerne-gui/README.md`; the viewer's browser check and Safari check: its `docs/dev-notes.md`.
- Rebuilding: every build script does nothing when its artifact is fresh, by the hash of its inputs' contents recorded when it was built (`scripts/check-dist.ts`, `scripts/fresh.sh`; `FORCE=1` rebuilds), and `npm test` builds the C++ test binaries first (`scripts/build-tests.sh`). The backends: `packages/kerne-occt/build-occt.sh` (12 minutes) then `build.sh` (seconds); `packages/kerne-smlib/build-smlib.sh` (1.5 minutes) then `build.sh` (seconds); `packages/cad-geom/build.sh module` (seconds). The toolchain is pinned exactly (`scripts/fetch-emsdk.sh`), so a module's bytes are the same on every host for the same sources: a module that differs means the sources or the pin differ (each module's README).

### Code conventions

- **Lines and indentation:** code lines at most 120 characters in every language, comments word-wrapped to fit; a long line folds at commas and brackets (or before `&&`, `||`, `?`, `+`, `.`) with a 2-space continuation, a long string splits into literals joined by `+`. Markdown is the opposite: each paragraph and list item one long line. 2-space indentation, never tabs. Data in template literals (test fixtures) as it is.
- **ASCII:** every tracked text file, enforced by `test/ascii.test.ts`; exceptions this file, the corpus checks' `.log` files and binaries. Non-ASCII test data as escapes (not inside `String.raw`). Markdown uses `->`, `x`, `-`, `...`, `+/-`, `^2`.
- TypeScript run directly by Node 24's type stripping: erasable syntax only (no enums, namespaces, parameter properties), `.ts` import extensions, `node:` built-ins. No build step.
- No runtime dependencies in the core packages; exact versions pinned where there are dependencies.
- **Comments:** say what someone working on the code needs to know, above all what they'd get wrong without it (an invariant, a quirk, why the obvious way fails, what depends on this); file-level comments say what a module is. Short. No provenance (who asked, when, which decision or phase) and no history ("was", "now", "no longer"), except where the code still handles the old way. Pointers name a file, never a section; no counts or measurements that drift unless they're why a constant has its value. When changing code, fix the comments it makes untrue, in other files too.
- Problems in input are diagnostics (`{severity, message, source}`), never throws; throws are for caller bugs.
- Large data: typed arrays, output in chunks (generators) with backpressure; nothing may need one string near V8's limit (2^29 − 24 characters; real models reach it).
- Deterministic output: the same input gives the same bytes (uuids, zip dates, ordering).
- **Markdown documents:** `#` the title, `##` top-level sections; diagrams Mermaid `flowchart TD`, written as `scripts/diagrams.ts` says (the source in a `<script type="text/x-mermaid">` block, then its SVG image, `diagrams/<name>.svg` beside the document; never a ` ```mermaid ` block: `test/diagrams.test.ts`), rendered by `npm run diagrams` (`-- --watch` while editing; the pre-commit hook too); math LaTeX. They must render on GitHub and in browsers as they are: PDF-only content in `<!--raw-typst ...-->`, Markdown-only between `<!--typst-begin-exclude-->` and `<!--typst-end-exclude-->` (`scripts/md2pdf.typ`). Identifiers of 30+ characters in table cells broken by hand into code spans of at most 24 characters after underscores, joined by `<br>`.
- The scene: millimetres; matrices column-major `Float64Array`; mesh positions `Float32Array` minus the part's origin.

### How the user wants work done

- **Decisions go to the user, one at a time**, each with the alternatives and their trade-offs; close calls are the user's, and in the docs two close options are presented without marking one recommended. Record the rule and its alternatives briefly in the topic note it belongs to (long records in `workdir/`).
- **Small choices made on the way** (a threshold, a default, a name) are listed in the end-of-task summary in chat for the user to object to, not recorded in this file or the notes, which state only the rule as built. This file and the notes are for Claude.
- **Commit only when the user says so.** Commit messages end with the attribution lines the session gives.
- **Verify before claiming:** run the test, check or measurement and say what wasn't checked; don't call something verified that no test covers (instrument and count if in doubt; run controls to tell defects from noise).
- **Check against OCCT** for anything geometric or semantic (`occt-import-js` in `test_corpus/third_party/occt-import-js/dist`, OCCT's source in `third_party/OCCT`). Where we differ, decide by the standard and the evidence (the corpus has the same models from many CAD systems: `trj*_s1-*`, `*as1-*`, the `k1` keys; `test_corpus/models/` a third opinion), record the divergence, and ask when it's a judgement call.
- **Mutation checks after each step:** plant bugs one at a time (the unmutated tests passing first); close every survivor with a test or explain it (equivalent mutants). Corpus checks get planted bugs too.
- **Record findings in the repository** (this file, the notes, the README), not only in chat.
- **No upstream reports or forks** of any project: workarounds go in our wrappers, understood OCCT bugs in `occt_patches/`.
- **Fixes for imperfect input go into the in-memory scene and meshes** (the importer, `tessellateScene`) so every consumer gets them, never into an exporter; each with a diagnostic and an opt-out. The library is for loading CAD data into memory with names, orientations, hierarchy and transforms recovered as well as possible, not only for converting files.
- **Ask before deleting** anything you didn't just create; prefer moving to the scratchpad. **Don't search the whole disk.**
- **Benchmarks in the host's standard power state**, the CPU otherwise idle: `node scripts/host.ts` prints the host's class, power state, load and speed (the line every log with timings starts with; record it with any other timings). macOS: low power mode off (`lowpowermode 0`; with High Power Mode, `powermode` 0 automatic, 1 low, 2 high), checked by the mode in effect, not the power source; low power mode about halves the speed. Linux desktop: intel_pstate's `powersave` governor (dynamic, the default) with turbo on; not `performance`. Compare A and B only back to back, on one host. After mutation runs with hanging fake backends, look for stray `node --test` processes.
- Long corpus runs print progress on standard error and run in the background; don't edit a script while it runs (run a copy). Edit scripts that assert several replacements write nothing if one fails: check the result.
- The shell is zsh on macOS (an unquoted `$VAR` of several words isn't split, `echo ====` is an error, an unmatched glob is an error), bash on Linux.

## History

| Phase | What | Released |
|---|---|---|
| 0 | the feasibility spike: WebAssembly backends reporting each triangle's face | |
| 1 | the parser, writer, raw JSON, binding, extraction, `step2json` | |
| 2 | the scene model, the STEP importer, the OCCT backend, checks against OCCT | |
| 3 | workers, caching, wireframe curves | |
| 4 | the export view, three.js, glTF, 3MF, `stepconv` | `V0.1.0` (2026-10-23) |
| after 4 | the viewer, the mesh and AP242 tessellated importers, face measures, leaf products as placed parts, exports in the input's frame, AGPL and a CLA | `V0.2.0` (2026-11-01) |
| after 0.2.0 | the B-rep model (its phases 1-14: the buffer, OCCT's native route and SMLib reading it, the STEP writer, millimetres, rigid placements, the canonical model), the SMLib backend, the fallback, the exact join, the sliver fill, the area oracle, reproducible modules, Linux | `V0.3.0` (2026-11-14) |
| after 0.3.0 | cad-io-js renamed kerne (ncotb), packages under `@ncotb/`; the default switch to tess-kerne with SMLib its fallback, the targets, the WebKit dispose fix, the mesh cache's order and limit | `V0.4.0` (2026-12-02) |

## Decisions

The ones every part depends on; the rest are in the topic notes, and the alternatives behind each in `V0.2.0`'s or `V0.1.0`'s version of this file.

- **Scope:** kerne is a foundation layer for mechanical CAD, the first codebase of ncotb ("new CAD on the block"), on which new open-source MCAD systems are to be built: it wraps MCAD kernels (OCCT, SMLib, our own tess-kerne) for Node and, as WebAssembly, the browser, mediated by its own scene and B-rep data structures (`cad-scene`, `cad-brep`), so kernels can be swapped or combined; tessellation is the first kernel operation, others (booleans, blends and other B-rep operations) to follow. Beside the library, two entry points with about the same features: the CLI (`kerne-cli`, growing out of `stepconv`) and the GUI (`kerne-gui`, growing out of the viewer, to expose an extensibility API so other GUIs can build on it). TypeScript as plain ESM, browsers and Node; AP242 XML (`.stpx`) out of scope; a package per format (`<format>-import`, `<format>-export`); every package under the `@ncotb/` scope. Viewing is one use among several: choices that only suffice for viewing (unsewn faces, approximate geometry) are judged against geometry processing on loaded B-reps and B-rep exports (such as STEP) too.
- **The B-rep model:** each part's exact geometry a parsed, format-neutral buffer built at import (Part 42's parameterizations, radians), replacing STEP subsets; backends, exporters and other kernels read it (`packages/cad-brep/README.md`).
- **License:** AGPL-3.0-only, except `kerne-occt` (LGPL-2.1 with the Open CASCADE exception); contributions under a CLA. **Never translate OCCT's source**, it's a reference and an oracle only: `docs/licensing.md`.
- **Units and frames:** the scene is millimetres, parts' B-rep models and meshes included (no unit per part: importers scale; cad-scene's and cad-brep's dev notes); a part is one shape representation, its positions `Float32` minus a per-part origin computed in double precision; placements are rigid, a rotation and a translation, a source's mirror, scale or shear baked into copies of what it places (decision 27, `cad-scene`'s `rigid.ts`), and a B-rep model holds no transforms (decisions 28, 35); the viewer's world is Z up. Every export takes a length unit, by default STEP's and 3MF's the source's (else mm), glTF's and three.js's metres (decision 31); each format's axes (glTF and three.js Y up, 3MF and STEP Z up), no root node of ours.
- **The tessellator interface is per part**; tess-kerne (ours) the default primary backend in stepconv, SMLib the default fallback for the parts it fails (whole parts, or faces of them, by the target where one is given: `packages/cad-scene/README.md`); the viewer's defaults its own; OCCT optional (building each model natively, the STEP route its oracle); backends take a host's module through `init`.
- **Importers for every format into the scene model**, one viewer path through them; textures not supported (warned of).
- **Extras off by default** in every exporter: exports are mostly for other systems.
- **Meshing profiles** coarse, medium (the default), fine, defined only in `cad-scene`'s `profiles.ts`; the viewer medium on desktops, coarse on phones and tablets.
- **SHA-256 everywhere**, our own implementation where Web Crypto is missing (a page over plain http, not from localhost: the viewer's build on such a server, or another app's page; our dev server's LAN mode is always https).
- **Markdown to PDF with Typst** (pinned and checksummed, with cmarker, mitex and merman; Typst's embedded fonts only); no pandoc, LaTeX or browser.
- **Releases** bump every workspace package to the release's version and tag it `V<version>`; the viewer shows it. Publishing to npm (`@ncotb`, alpha: no API stability) is separate and rare: `npm run publish-npm` at the pushed tag, from any machine with the full checkout, the user giving npm's 2FA (README, "Installing"); compiled JavaScript and declarations in each package's `lib/` beside its sources, the repository's own `package.json` files still pointing at the sources.

## Lessons learned

### Testing

- Mutation survivors are mostly weak fixtures (the first group also the largest, one component, no oriented shells, no seams, errors that cancel): read a survivor as a missing case.
- A check that takes its expectations from the code under test is blind to its bugs: write the expectation independently, and prove each check with planted bugs.
- A check that searches for a case where the code already works, then tests only that, proves nothing. Check against an independent oracle over many points, classify the oracle's own limits rather than loosening the tolerance, and vary conditions (units, scales), not only content.
- Matching with a tolerance must pair nearest first over all candidates, not first come.
- Unit tests in Node don't transfer buffers between threads: what depends on transfer needs the browser check.
- An expectation that encodes a difference without finding its cause can hide the other side's bug.
- Cross-checks against OCCT need classification, not counts: its healing, version, colour fallbacks and errors all show up as differences.
- Planted bugs in native code: after the last mutant, run the build scripts again (they rebuild what the restored sources change, by content, whatever the files' times), or later runs use the mutant's builds; `npm test` rebuilds the test binaries itself and refuses stale modules.
- Iteration over containers keyed by pointers (unordered_map, or map and set ordered by address) follows the heap's layout, which depends on what ran before in the same module: never let that order reach a sum, a choice or the output (kerne-smlib's faces were summed so, and differed in their last bits run alone and after other parts).

### JavaScript and Node

- Worker flags: passing `execArgv` makes Node reject process-wide flags (`--max-old-space-size`); let workers inherit, except under `--input-type` (`node -e`), which breaks a worker's file entry.
- A `Buffer` from `readFileSync` may view a pooled `ArrayBuffer`: pass a copy to libraries that read `.buffer`.
- What keeps a large object (a file) alive: closures made in one scope share its context, so a small closure kept in the result keeps whatever the scope's other closures use; and a suspended async function keeps its locals in its saved registers, even dead ones, until it ends. Touch the object only in a function that returns before the long work, and check with a heap snapshot (`v8.writeHeapSnapshot`: retainer paths) or a `WeakRef` test, not by reading the code.
