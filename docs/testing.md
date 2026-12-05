# Testing

How kerne is tested: the real-world test corpus, the package tests and other checks, and the corpus checks that run the code over the corpus. Building and fetching what they need: the [README](../README.md#building-from-source).

## The test corpus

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

A file whose schema has no dictionary is bound with AP242's, with a diagnostic: geometry, topology, products and presentation are common to all of these, and entities AP242 doesn't know are bound by position. The files include deliberately broken ones (unbalanced quotes, dangling and out-of-range references), files from writers with known quirks, wireframes, surface models, tessellated geometry, voids, external references and files over 50 MB. `test_corpus/subsets/` holds per-part subsets of 30 of them (188 parts), made by `corpus_checks/make_subsets.ts` (see [Steps](../README.md#steps)). See [`test_corpus/README.md`](../test_corpus/README.md) for versions.

## Tests

- **`npm test`**: the package tests (`node:test`, in each package's `test/`), on small inline fixtures and a few corpus files. Tests that need a built backend or the corpus skip when it's missing. `node --test` runs the test files at once, one process each, as many as the machine has threads but one, and the tests within a file one after another: a long file holds up the run (as long as its tests take together), so slow work is split across files or put in a worker pool sized to the machine (`tess-workers`' default). Each test may take at most `TEST_TIMEOUT` seconds of wall time (600 by default, 0 for no limit): a test that hangs fails with its name and the run goes on, except one spinning inside a WebAssembly call, which no timer interrupts and which holds its file up until it's killed. Before any test, `scripts/build-tests.sh` builds the C++ test binaries of `cad-geom`, `cad-oracle` and `tess-kerne` (`build.sh test-build`: nothing to do when they're fresh), so every C++ case of the working tree runs and the count of tests is the commit's; then `scripts/check-dist.ts` checks each built module (the packages' `dist/`, not committed) and the test binaries against the sources they're built from: each build script records a hash of its artifact's inputs (the files under the paths `check-dist.ts` lists that git tracks or would track, by their contents in the working tree, committed or not) beside it (`<module>.inputs` for a module), and the run stops, naming what to rebuild, if one has no record or its inputs have changed since (`SKIP_DIST_CHECK=1` runs it anyway). The build scripts skip their work by the same records, so running one again is nothing when nothing it reads has changed (`FORCE=1` rebuilds). A checkout without a package's build tree (OCCT's or SMLib's) refreshes that module by copying the package's `dist/`, records included, from a checkout whose sources hash the same (`node scripts/check-dist.ts --hash <module>` in each): the modules are reproducible, so the same inputs give the same bytes. The slowest, the native `part_test` and `surface_test` binaries, take about 2 minutes on the M5 Max at a load of about 5.
- **`npm run typecheck`**: `tsc` over the packages (no output; the sources run as they are).
- **Browser checks**, run by hand: `node packages/tess-workers/test/browser-check.ts` and `node packages/tess-cache/test/browser-check.ts` serve the sources and run the pool's and IndexedDB's scenarios in headless Chrome; `node packages/kerne-gui/test/browser-check.ts` runs the viewer on models in each format, and `packages/kerne-gui/test/safari-check.ts` the same in desktop Safari ([kerne-gui's dev notes](../packages/kerne-gui/docs/dev-notes.md)).
- **Corpus checks** (`corpus_checks/`, each with its last output committed as a `.log` beside it): every corpus file through each stage of the pipeline (parsing, writing, raw JSON, binding, semantic extraction, import, tessellation, export, and import back from each exported form), compared with OCCT (through `occt-import-js`) and with each output format's own reader or validator. Below.

The code was also checked by deliberately breaking it (a few dozen planted bugs for each piece of work, one at a time) and confirming the tests fail; the gaps found that way became tests.

## Corpus checks

Scripts that run kerne against the real-world corpus, each with its committed log: what each checks, how long it takes, and how to run them, alone, several files at once, or as a round sharing one mesh cache, is in [`corpus_checks/README.md`](../corpus_checks/README.md). They need the [test corpus](#the-test-corpus) (and some the backends built; see [Steps](../README.md#steps)). The usual form: `node --max-old-space-size=8192 corpus_checks/<check>.ts test_corpus/files.txt 1000` (the list, then the maximum file size in MB); several in a round: `node corpus_checks/round.ts <check> ...`.
