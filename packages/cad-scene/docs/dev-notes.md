# cad-scene: developer notes

For work on `cad-scene`. Its API, the model and the rules it keeps are in its [`README.md`](../README.md); what each format's importer and exporter does in [`docs/scene-formats.md`](../../../docs/scene-formats.md). The full record (each decision's alternatives, the phases, corpus counts, checks) is in `git show V0.2.0:CLAUDE.md` under "Decisions"; the B-rep model's decisions cited here are in [`docs/brep-model.md`](../../../docs/brep-model.md).

## The rules' reasons

- **No unit per part** (`brep-model.md`, decision 32): every importer scales to millimetres. A placement that scales (a 3MF or glTF file's) is made rigid, its stretch baked into copies (`rigid.ts`, decision 27); a scene built by hand is held to the same (decisions 38, 39). What STEP and 3MF exports default to: decision 31.
- **Empty assemblies** (`empty.ts`): decision 44; a part mixing a body with loose geometry stays one part: decision 45.
- **Degenerate triangles:** codecs' quantization makes many (the fuselage's Draco GLB: 146,748 of 3.9 M).
- **The scene's sphere** (`boxesSphere`): every placed box's 8 world corners, centre the middle of their box, radius the farthest corner: tighter than Ritter's on placed spheres.
- **Transforms:** none of our STEP APs has a non-uniform `CARTESIAN_TRANSFORMATION_OPERATOR_3D` (`operator()`'s `scale2` and `scale3` are defensive). 3MF's core spec (3.3, `third_party/3mf/`) allows any non-singular affine matrix; our 3MF importer and exporter keep a mirrored mesh as it is with its transform. three.js draws and raycasts a mirrored mesh correctly (its winding turned with the ray: `mirrored-pick.test.ts`).
- **3MF's unit:** vertices are divided as written, so an inch mesh written back in inches can be off in float32's last place.
- **Without extras:** Onshape writes a glTF primitive per face, hence a part per mesh, not per primitive.

## Round trips

- `viewDifferences` (`compare.ts`): placements are paired by the world centroid of what they draw because meshopt's dequantization changes matrices. Matching pairs every candidate nearest first: greedy matching grows mismatches with the tolerance (the same lesson came back in the 3MF oracle).
- `corpus_checks/roundtrip_corpus.ts` (STEP -> scene -> each form -> import -> compare, 7 forms: three.js, GLB uncompressed, Draco, meshopt, instanced, 3MF, 3MF assembly): 517 of 517. Tolerances: 1e-4 mm lossless; twice the codec's step over the largest placed mesh's extent; instancing 8 float32 steps at the model's reach; 3MF 4 steps of the farthest a mesh's coordinates reach from its origin (`trj4_k1_geo-pe-*.stp`'s origin is 176 inches from its geometry). About 31 min, `--max-old-space-size=12000`.
- What round trips lose by design: nodes pruned for having nothing to draw; 3MF's flat items without extras; 3MF's assembly form carries no measures or sphere.

## Measurements

- **The meshing profiles,** over the corpus with OCCT, against 0.1 mm and 28.6 degrees (the default before 2026-10-26): coarse has 0.59 times the triangles, medium 1.25 times (the median part 1.7 times), fine 3.3 times, and fine's tight angle makes 14 parts time out at 60 s.
- **Faces that fail to mesh:** over the corpus the median face's mesh is 0.9994 of its area; OCCT measures every face for about 3 % of its meshing time.
- **The scene's sphere:** on six models (as1, the bicycle, `bug24383_224013.stp`, ohmm, rpbp and an Onshape assembly) the importer's estimate's radius was within 0-5 % of the meshes', and the meshes' within 0-3 % of the farthest vertex from the box's centre on as1, rpbp and ohmm, 13 % on the bicycle (its turned parts' boxes reach further).
