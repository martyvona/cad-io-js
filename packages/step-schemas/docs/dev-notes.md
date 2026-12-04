# step-schemas: developer notes

For work on `step-schemas`. What it holds and its API are in its [`README.md`](../README.md).

- **Generating:** `npm run gen -w step-schemas` regenerates `dict/` from the EXPRESS long forms in `third_party/stepcode` (`third_party/pull.sh`) with the package's own EXPRESS parser (`gen/`); a test checks that the committed dictionaries are what the generator makes.
- The AP242 dictionary (stepcode's, WG12 N11521) declares 2,407 entities, though its header claims 2,404.

## Backlog

- More dictionaries (AP209, AP214 edition 1).
- WHERE rules and complex-instance validity are not checked.

## Open questions

- Which AP242 edition stepcode's schema (N11521) is (later than edition 1; it binds files of editions 1-4 alike).
- The ISO EXPRESS schemas' redistribution terms, for the generated dictionaries (names and structure only).
