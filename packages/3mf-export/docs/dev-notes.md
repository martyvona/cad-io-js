# 3mf-export: developer notes

For work on `3mf-export` (and `3mf-import`, whose tests share its oracle). What it writes is in its [`README.md`](../README.md).

## lib3mf, the test oracle

lib3mf 2.5.0 (a dev dependency; `test/read3mf.ts`): refuses numeric character references (hence names with line breaks written with spaces); ignores a triangle's `p1` without `pid`; reads transforms as float32; `IsManifoldAndOriented` passes an inside-out mesh; `ReadFromBuffer` needs a pointer (use its file system); Embind objects must be `.delete()`d.

## The specification's rules we write by

- `basematerials` colours are display-only; print intent needs `colorgroup`.
- An object with triangle properties needs `pid`/`pindex`; component objects mustn't have them.
- Items' `partnumber` unique per item; metadata names outside the spec's list need a namespace (`kerne:`).
- Triangles' indices distinct; a `model` needs 4 or more triangles, manifold and facing out.
- Transforms are affine matrices of any kind but singular (core spec 3.3, `third_party/3mf/`).

## Backlog

- The Production extension, and whether to use its UUIDs.
- `roundtrip_corpus`'s 3MF forms of `bug25381_test_assembly_invisible.step`: placement 4 (`/ASSEMBLY/=>[0:1:1:5]`, a box in a subassembly) read back with its 2 triangles unmatched (the exporter's or the importer's: the cause not found).
