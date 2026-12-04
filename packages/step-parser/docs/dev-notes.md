# step-parser: developer notes

For work on `step-parser`. What it does with files is in its [`README.md`](../README.md); the dictionaries it binds against in [`step-schemas`](../../step-schemas/README.md) and its [dev notes](../../step-schemas/docs/dev-notes.md); STEP itself, and what real files do in general, in [`docs/step_tutorial.md`](../../../docs/step_tutorial.md). The full record (alternatives, corpus counts, checks) is in `git show V0.2.0:CLAUDE.md` and `git show V0.1.0:CLAUDE.md`.

## The corpus's examples

- **Lexical:** `bug25171.stp`'s `'l'bracket-assembly'` (an apostrophe ends a string only before `,` or `)`); OCCT's test `bugs/step/bug28454_2` has 15 escape cases (its printed comment for case 13 is a typo); `bug32314_corrupted.stp` has an unbalanced quote (we resynchronize at `\n#<digits>=`); `bug31292.stp` (OCCT's broken-references file) has references beyond 2^32 - 1 (read as `$`); `bug26451_Test_STEP.stp` has `#0` references and syntax errors; `bug25013_25013faces.stp` duplicates two instances.
- **Schemas:** values in derived slots (`NAMED_UNIT(#568)` beside `CONVERSION_BASED_UNIT`) and `*` in explicit ones, partials out of order, reals in INTEGER slots, `$` in mandatory attributes, all bound by position with a diagnostic. `corpus_checks/number_kinds.ts` decided raw JSON's lexical numbers (context alone can't type every number).
- **Binding:** the one repair, a complex instance's `REPRESENTATION_ITEM()` without its name, follows OCCT's test `bugs/step/bug29478` (`bug29478.stp`'s only face is on such a B-spline surface). The corpus's other mismatches (`bind_corpus.log`: `DOCUMENT_FILE`, `DESCRIPTIVE_REPRESENTATION_ITEM`, `POSITION_TOLERANCE`) are outside the geometry and stay unbound.
- **Placements:** Alibre (`trj4_s1-ai-214.stp`) swaps representations and items, and its files assemble only read as written. `2.stp` maps products into others with no NAUO (we make occurrences, as OCCT's XCAF does); `bug25167.stp` has `relating_product_definition` pointing at a `PRODUCT_DEFINITION_SHAPE`. OCCT's formula (`M1^-1 * M2`) agrees with the definition only when one frame is the identity, which is every corpus assembly but `OCC22238_test.stp`; a left-handed y axis passes every relative transform test, so the tests check one placement absolutely.
- **Units:** `trj7_k1-id-214` mixes cm and inch; `trj2_as1-pe-203.stp` declares an 'INCH' area unit (read as squared).
- **Validation properties:** zero volumes in the 'hc' files; `sp7_08_nx-242.stp`'s part values contradict its shape-aspect values by (1/0.0254)^3. Centroids and boxes are never taken from files.

## Backlog

- **Large files:** byte offsets are `Uint32Array` (4 GiB); 64-bit costs about 8 bytes per instance. On-demand range reading (`Blob.slice`, `fs.read` at an offset) would bound memory, with pass 1 chunked; the user wants large files in the browser as far as possible. Raw conversion (`step2json`) streaming too.
- **Part 21 edition 3:** anchors, references and signatures are skipped with a warning; `@name` and `<uri>` values fail their instance's decode.
