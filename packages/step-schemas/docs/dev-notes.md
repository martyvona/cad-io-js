# step-schemas: developer notes

For work on `step-schemas`. What it holds and its API are in its [`README.md`](../README.md).

- **Generating:** `npm run gen -w step-schemas` regenerates `dict/` from the EXPRESS long forms in `third_party/stepcode` (`third_party/pull.sh`) with the package's own EXPRESS parser (`gen/`); a test checks that the committed dictionaries are what the generator makes.
- The AP242 dictionary (stepcode's, WG12 N11521) declares 2,407 entities, though its header claims 2,404.
- **Open:** whether stepcode's AP242 schema (N11521) is edition 2 or 3; the ISO EXPRESS redistribution terms; whether to ship more dictionaries (AP209, AP214 edition 1).
