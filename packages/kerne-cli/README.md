# @ncotb/kerne-cli

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

Command-line tools: step2json and stepconv.

## Install

```sh
npm install @ncotb/kerne-cli
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Commands

- `stepconv`: STEP to three.js JSON, glTF/GLB, 3MF or STEP (`stepconv model.step -o model.glb`; `stepconv --help`).
- `step2json`: STEP to JSON, lossless or semantic (`step2json model.step`).

Both tools (`bin/step2json.ts`, `bin/stepconv.ts`) read a file or standard input (`-`), plain or gzipped (`.stpZ`, detected by content), write a summary and the diagnostics to standard error (`stepconv` the counts, then the first 20 errors and warnings, errors first, or with `-v` every one and the notes; `-q` silences it), and exit with 0 on success, 1 for a usage error, 2 when the input can't be read or the output can't be written. Problems in the file are diagnostics, not failures.

## `step2json`: STEP to JSON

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

## `stepconv`: STEP to three.js, glTF, 3MF or STEP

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
                           trimOvershoot, vertexOnEdge, vertexSplit, looseSide, poleClose, shortEdgeCollapse,
                           sliverCollapse, segmentJoin, loopSense (all on by default but shortEdgeCollapse and
                           the pcurveMissing ones, which make a p-curve for
                           every bare use on planes, on cylinders, cones, spheres and tori, and on other surfaces;
                           pcurveMissing: the last two;
                           orientShells turns a solid's shell facing into its material; pcurveTight fits p-curves
                           tightly where the loose projections collapse a face; coincidentEdges merges consecutive
                           edges within their tolerance of each other, removing a face left with no area;
                           trimOvershoot trims two edges crossing near their vertex at the crossing; vertexOnEdge
                           gives two loops of a face meeting at a point a shared vertex there; vertexSplit gives a
                           vertex whose uses meet at points apart a vertex per point; looseSide gives a loose face
                           with one loop on a sphere or torus the side away from its neighbours, and reverses the
                           loops of a loose face on a surface not closed both ways that run against its sense;
                           poleClose closes a face's loop left open at a pole through the pole; shortEdgeCollapse
                           collapses edges shorter than their tolerance, merging their vertices, removing a face
                           left with none;
                           sliverCollapse removes a face narrower than its tolerance along its whole length, its
                           sides made one edge; segmentJoin joins a curve-bounded face's boundary segments that meet
                           in another order or sense than the source gives; loopSense takes a face's free edge on
                           a circle the other way round where its loops would otherwise wind round its surface as
                           no face can)
      --heal-fit <mm>      the tolerance a p-curve healing makes for a bare use is fitted within, where tighter
                           than its edge's (default 0.0025: as fine as the fine profile meshes)
  -j, --workers <n>        parts tessellated (and healed) at once, each in a worker (default: cores - 1); 0: one at a time
                           on the main thread, without a timeout
      --timeout <s>        per part, in a worker (default 120; under the analysis target
                           900); 0: none
      --cache <dir>        cache tessellations in this directory
      --cache-size <MB>    the cache's maximum size (default 1024)
      --strict             exit 3 if a part fails to tessellate or is excluded (the output is written all the
                           same)
      --target <name>      rendering, manufacturing, analysis or none: what the meshes are for (cad-scene's README):
                           the target's meshing limits asked of the backends, each face's mesh chosen between the
                           backend's and the fallback's by its levels, a face in error withheld and its part
                           failing the run: exit 4, nothing written (default: 3MF manufacturing, glTF and three.js
                           rendering, STEP none)
      --exclude-failing    with a target, the parts with a face in error (or that failed to tessellate) left out
                           and the rest written, their errors still said
      --describe-target <name>
                           print the target's levels, each criterion's true limit, its meshing limits and when
                           the fallback is asked; exit
  -v, --verbose            the summary lists every error, warning and note, not the first 20 errors and warnings,
                           and says the time per part in a worker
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

**glTF instancing** (`--gltf-instancing`) and **glTF compression** (`--gltf-compression`, `--gltf-draco-bits`): what each does, and what it costs, is in [`gltf-export`'s README](https://github.com/ncotb/kerne/blob/main/packages/gltf-export/README.md#what-it-writes).

Every mesh output has a target (`packages/cad-scene/README.md`, "Targets"): rendering for glTF and three.js, manufacturing for 3MF, none for STEP unless `--target` gives one. A face in error under it is withheld, and its part fails the run: exit 4, nothing written, the failing parts and faces in the summary; `--exclude-failing` writes the rest (with `--strict`, exit 3), `--target none` meshes as the backends give, as without a target. Faces warned of are counted in the summary per part. Without a target, parts that fail to tessellate don't fail the run; they are in the summary (with `--strict`, exit 3). OCCT's own messages are kept as warnings on their parts, not printed. Over the 517 corpus files, a run with the defaults takes about 200 s in all with 9 workers, nearly all of it tessellation; exporting is 6 s for glTF (with Draco), 15 s for three.js and 33 s for 3MF. The corpus's GLBs come to 34.5 MB with Draco, against 411 MB uncompressed; with edges and curves (which Draco leaves as they are), 90 MB with Draco and 109 MB with meshopt, against 461 MB.

## As functions

The two tools (above), also as functions: `step2json(argv, io)` and `stepconv(argv, io)` take the arguments as the command line has them and the streams to use (`{stdin, stdout, stderr}`), and return the exit code. The `bin/` scripts call them with the process's arguments and streams; tests and other programs can call them with their own.

```ts
import { stepconv, step2json } from '@ncotb/kerne-cli';

const io = { stdin: process.stdin, stdout: process.stdout, stderr: process.stderr };
const code = await stepconv(['assembly.stp', '-o', 'assembly.glb', '--with-edges', '-q'], io);   // 0
await step2json(['-m', 'semantic', 'assembly.stp', '-o', 'assembly.sem.json', '-q'], io);        // 0
```

## More

The [kerne README](https://github.com/ncotb/kerne#readme) has the architecture and the other packages; each output format's package documents what it writes.

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/kerne-cli.
