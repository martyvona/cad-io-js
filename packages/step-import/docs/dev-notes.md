# step-import: developer notes

For work on `step-import`. What it does with files is in its [`README.md`](../README.md); what `step-parser` does beneath it (lexical tolerances, binding, placements, styles) in [`step-parser`'s](../../step-parser/README.md) and its [dev notes](../../step-parser/docs/dev-notes.md); STEP itself, and what real files do in general, in [`docs/step_tutorial.md`](../../../docs/step_tutorial.md). The full record (alternatives, corpus counts, checks) is in `git show V0.2.0:CLAUDE.md` and `git show V0.1.0:CLAUDE.md`.

## How it's built

- Each B-rep part's model (`brep.ts`, `Part.brep.model`; [`docs/brep-model.md`](../../../docs/brep-model.md) for its rules) is built through a `Reader` of its own per part: the shared one's cache of bound instances would keep every part's geometry alive. Nothing the scene keeps refers to the file.
- AP242 tessellated geometry: `tessellated.ts` (`tessellatedItems`, `readTessellated`, `moveMesh`), always read (the option to leave it to the backend went with the STEP subset: `docs/brep-model.md`, decision 10). A representation with an item the reader doesn't take goes to the backend with a note naming the first such item (`CUBIC_BEZIER_TRIANGULATED_FACE`).
- Failed faces' outlines come from the model (`cad-brep`'s `faceOutlines`).

## The corpus's examples

What the importer does about real files, and where the corpus shows it (the parser's side: [`step-parser`'s dev notes](../../step-parser/docs/dev-notes.md)).

- **Origins:** `bug24383_224013.stp` has control points 30 km off a 32 mm part: an origin from all its points made its float32 positions step by 1.8 mm, hence the vertices' box.
- **Negative torus radii:** `bug25287_bad_tess_face_plus.step`, `bug30014.stp`, `bug32239.STEP` (OCCT's bug 26376). Kept as the absolute value without turning the faces over, the faces were the rest of the torus (85,598 mm^2 for 14.5). The corpus has no p-curves on such a torus.
- **Tessellated part geometry** in 5 files only (`bug33638.stp`, `bug33410.step`, `bug33100_window.step`, NIST FTC 08 `-tg` twice); the rest is graphical PMI. Our triangles meet OCCT's exactly, wound the other way (OCCT reverses strips and fans: `docs/step_tutorial.md`, [`kerne-occt`'s dev notes](../../kerne-occt/docs/dev-notes.md)).
- **Styles:** `bug31670_russian.stp` styles a representation and its faces plainly in different colours (the face wins); Unigraphics files colour solids only by `SURFACE_STYLE_BOUNDARY` (shown on faces). OCCT (`occt-import-js`) leaves a styled solid uncoloured when its representation holds loose curves or points beside it (the part a compound, the solid without a label of its own): `trj6_as1-td-214.stp`'s plate and bracket are coloured only through another representation of the solid alone, for validation properties, and OCCT leaves them uncoloured in our written file and in the original without it. OCCT reads a `CONTEXT_DEPENDENT_OVER_RIDING_STYLED_ITEM` only on a whole representation, so a face coloured in one instance (`bug25381_test_assembly_invisible.step`'s plane, read as OCCT writes it, then written by the practice) is lost to it. Styles by context are OCCT's: [`docs/brep-model.md`](../../../docs/brep-model.md), decision 21.
- **Names:** generic names (`NONE`, `#609`, blank) give way to the product's; `SOLID` and `SHELL` are kept.
- **Orientation:** surface models facing inward: the K1 key in the `trj*_k1*` files, `bug28366_fuselage.stp` (`tessellateScene` turns them over). Voids reversed twice: the 1998 ProSTEP round 8 BV1 blocks. Real voids: `bug24055_8MTF-75LS05.step`. `bug29979_firetherm_12.step` part 19 has two positive pieces inside its body: undecidable, left alone.
- **Open meshes are open shells:** nearly all open OCCT meshes have free B-rep edges in the file (`bug26451_Test_STEP.stp`); exact `float32` welding suffices, since OCCT gives a shared edge's nodes the same coordinates on both faces, and tolerances make things worse.
- **P-curves:** 373 of the corpus's 468 files with faces have none (94 % of faces): with OCCT's shape healing off, `BRepGProp` areas are 0.
- **Other:** external-reference assemblies (`cax_stepLib`) have no geometry; 25 files have nothing to draw; the same models exported by many CAD systems (`trj*_s1-*`, `*as1-*`, the `k1` keys) settle disagreements with OCCT.

## Backlog

- **PMI** (graphical and semantic: `docs/step_tutorial.md`): `rec_pracs_pmi_v41.pdf` and `rec_prac_polyline_pres_v23.pdf` in `third_party/mbx-if-recpractices/`. 2D drawings (`GEOMETRICALLY_BOUNDED_2D_WIREFRAME`, e.g. `trj2_d2-db-214.stp` #1032) need their sheets and placement, so they belong with presentation.
- **User-defined attributes** (`rec_prac_user_def_attributes_v18.pdf`): name/value properties on products, occurrences, shape aspects. **Materials:** AP214 material products (`dm1-pe-214.stp`'s Titanium 6-4), densities. **SHUO:** not read yet; per-instance colours come only from context-dependent styles (and OCCT's styles by context). **Kinematics:** where AP214 and AP242 differ most.
- **Per-instance styles:** no corpus file has context-dependent ones (unit tests only); four, all OCCT's (`trj12_is1-oc-214.stp`, `bug25167.stp`, `OCC23123-test.step`, `bug25381_test_assembly_invisible.step`), have OCCT's styles by context. `occt-import-js` finds an instance's colour only on components of top-level assemblies (`XCAFDoc_ShapeTool::Search`), so it shows `bug25381_test_assembly_invisible.step`'s box in a subassembly (#1405) uncoloured where OCCT's reader (by its source) colours the component. **Per-curve colours:** 81 curves beside solids in 24 parts show the part's colour; would need `curveMaterials`.
- **Named coordinate systems:** unused `AXIS2_PLACEMENT_3D`s ('MCS2' in `bug24383_224013.stp`) to list for a viewer.
- **Large files:** LMP1's STEP (271 MB) spends most of its import in `buildSubset`'s `closure` and garbage collection (not looked into). The parser's side: [`step-parser`'s dev notes](../../step-parser/docs/dev-notes.md).
- **Inferring a part's uncertainty from its file** (the nearest part by size that states one, else the file's median) where its context states none, marked as inferred in the model (a layout field, so exports don't write it as stated): no corpus file needs it (unstated contexts in the 55 mixed files hold no geometry; the 12 that state nothing get the 1e-5 mm default).
