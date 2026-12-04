# Licensing and provenance

Notes for anything touching licenses, contributions, or code that could derive from another project. *Not legal advice.*

## The project's licenses

- AGPL-3.0-only (version 3 only) for every package, the viewer and the tools, except `kerne-occt`, which stays LGPL-2.1 with the Open CASCADE exception, as OCCT is (it links OCCT itself, hence its own package). Versions before 0.2.0 were Apache-2.0.
- Told the user: AGPL's network clause makes a web application bundling the library AGPL as a whole; dual licensing needs the rights to all the code; the copyright status of AI-written code is unsettled.
- Contributions under a CLA (`CLA.md`, adapted from the Apache ICLA v2.2, the user as Maintainer with the right to sublicense; `CONTRIBUTING.md`). Signed by a pull request comment, recorded by `contributor-assistant/github-action` v2.6.1 (`.github/workflows/cla.yml`) in `signatures/cla.json` on the `cla-signatures` branch. No corporate CLA yet.
- The viewer's build writes `licenses.md` (what it bundles, under which licenses): `@ncotb/vite`'s `licenses()` (`packages/vite`), which kerne-gui's `vite.config.ts` uses, names each of kerne's WebAssembly modules found in the build with its license, the GUI's own bundled libraries passed as `extra`, then Vite's list of the npm packages and the licenses' texts. New bundled dependencies go in it (in `extra`, or in the preset's module list for a new kerne module), and in the README's list ("Building and Deploying").
- The npm packages (`scripts/npm-stage.ts`) each ship their license files, the root's `LICENSE.txt` where a package has none of its own; `@ncotb/kerne-occt` also ships the source LGPL asks for (its wrapper, the patches to OCCT and the build scripts), `@ncotb/kerne-smlib` SMLib's license beside its module (`LICENSE-SMLib.txt`). Each module's corresponding source is the repository at the release's tag, as each package's README says.
- The demo models (`test_corpus/demo/`) are the user's, CC BY-SA 4.0.

## OCCT and clean-room discipline

OCCT is LGPL-2.1 plus the Open CASCADE exception. A line-by-line translation of OCCT, including asking an AI to "port this function", is a derivative work and LGPL would apply. So:

- Treat OCCT as a behavioural reference and a test oracle (running it carries no obligation), never as source to translate. Copying enough of its special cases in the same order starts to look like copying expression; the risky areas are shape healing, p-curve and tolerance handling, and meshing.
- Have OCCT's behaviour described, then write fresh code from that and the specifications; keep a provenance note of the spec, paper or recommended practice behind each module; don't copy OCCT comments or identifiers (EXPRESS entity names are ISO's); be able to justify every constant independently.
- **Our own tessellator, oracle, healing and interrogation** (`packages/tess-kerne`, `cad-oracle`, `cad-heal` and `cad-geom`, each with its `docs/dev-notes.md`) are clean-room against OCCT and SMLib (usd-brep), though SMLib is Apache-2.0: so no future license is closed off by their expression. The *reference* side may read their source and writes behavioural summaries only (prose: what a backend does, its cases and constants; no code, no pseudocode following its structure, no comments or identifiers of theirs; `packages/cad-heal/docs/reference-healers.md` is one). The *implementing* side never reads their source, only those summaries, the specifications and the literature, and is a new session: one whose agents haven't read `third_party/OCCT` or `third_party/usd-brep`, told not to, and saying so in its commits. Running the backends as oracles in tests and checks is fine on both sides.
- Mirroring the entity model is fine (it is ISO's EXPRESS); NURBS math comes from the literature (Piegl & Tiller).
- Patches to OCCT itself (`packages/kerne-occt/occt_patches/`) are OCCT's code and stay under its license, in `kerne-occt`.

## Other sources

- SMLib (NVIDIA's usd-brep, `third_party/usd-brep`): Apache-2.0, which AGPL-3.0 code may include. `kerne-smlib` (AGPL-3.0-only) links it into its module and ships its license beside it (`packages/kerne-smlib/LICENSE-SMLib.txt`; usd-brep has no NOTICE file). The builder and wrapper are ours, written from SMLib's headers and its `.agents/` notes; usd-brep's own USD converter (`BREP_SM_USD/src/SmuConvert.cpp`) was read for how its API is used, not copied.
- Libraries for our own tessellator and oracle (`packages/cad-geom/docs/dev-notes.md`; the user's rule, 2026-11-14, keeping future licensing open): permissive licenses (MIT, BSD, ISC, Apache-2.0, Boost, zlib, public domain); MPL-2.0, a file of theirs we modify offered as source; LGPL only as a module a consumer could replace, as `kerne-occt` is (its own package and WebAssembly module, loaded through `init`). Not GPL or AGPL, nor non-commercial clauses (Shewchuk's Triangle). Apache-2.0 NOTICE files kept, dependency trees checked transitively.
- Eigen (headers only, MPL-2.0), in cad-geom's, cad-oracle's and tess-kerne's modules, unmodified; named in the viewer's `licenses.md`.
- stepcode: BSD-3 (keep its notices if code is copied).
- NIST's STP2X3D and SFA: US public domain.
- The MBx-IF recommended practices: free to implement.
- The ISO EXPRESS schemas, behind the generated dictionaries (`packages/step-schemas/dict/`): their terms are still to confirm.
- JT's specifications: see `file_format_research.md`.
