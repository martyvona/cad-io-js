# @ncotb/cad-heal

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

Healing for kerne's B-rep models: a pass making a healed model in the scene, each fix with its diagnostic and opt-out.

## Install

```sh
npm install @ncotb/cad-heal
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes. Two entry points: `@ncotb/cad-heal` (the pass, `src/index.ts`) and `@ncotb/cad-heal/options` (the fixes' names, the defaults and the constants without the geometry, `src/options.ts`: for a host's settings page or flags, importable without loading cad-geom's WebAssembly module).

## Documentation

This README is the package's documentation for its users: what healing is for, every export, every fix, what it writes and says. The [kerne README](https://github.com/ncotb/kerne#readme) documents the other packages, the tools and the whole architecture. For developers of this package: [`docs/dev-notes.md`](docs/dev-notes.md) (the rules behind each fix, with the alternatives, and what's open) and [`docs/reference-healers.md`](docs/reference-healers.md) (what OCCT's and SMLib's healers do, in detail).

## What healing is for

Files carry defects their CAD systems tolerate: p-curves off their edges or missing, tolerances smaller than the gaps they cover, stray B-spline poles, edges running within their tolerance of each other, vertices standing for two points, loops left open at a pole, shells facing into their material. Healing is a pass on each part's B-rep model (cad-brep's format) that makes a healed model and puts it in the scene in place of the imported one, so every consumer (the tessellators, cad-oracle's measures, the exporters, later B-rep operations) sees the same repairs. Each fix has its diagnostic and its opt-out; healing off leaves every model exactly as imported. What healing derived, and the source's values it replaced, go in the model's analysis buffer, so a healed model can be healed again with other options as if from its source.

<script type="text/x-mermaid">
flowchart TD
  CLI["kerne-cli: stepconv"] --> SI["step-import: importStep"]
  GUI["kerne-gui: load, heal again"] --> SI
  GUI --> HS
  SI -->|"healImported, at its end"| HS["cad-heal: healScene"]
  HS -->|"one part at a time"| HP["cad-heal: healPart"]
  HS -->|"poolHealer: healJob in workers"| TW["tess-workers: worker pool"]
  TW --> HP
  HP -->|"face API, projections, traces"| GEOM["cad-geom"]
  HP -->|"face measures, volumes, rays, nesting"| OR["cad-oracle"]
  HP -->|"healed model and its analysis"| BR["cad-brep: model buffer and analysis buffer"]
  BR --> SC["cad-scene: Part.brep.model, .analysis"]
  SC --> TS["tessellateScene: tess-kerne, kerne-smlib, kerne-occt; judging reads the analysis"]
  SC --> EX["exporters: STEP, glTF, three.js, 3MF"]
</script>

![What healing is for](diagrams/what-healing-is-for.svg)

## When it runs

- **step-import's `importStep`** heals at its end, after rigid placements, through `healImported(scene, opts)` (exported by step-import; `sceneFromStep` doesn't heal). Its `ImportOptions.heal` is a `HealSceneOptions`: healing runs where `heal.heal` is true, or where it's absent and `HEAL_BY_DEFAULT` is true; it then calls `healScene(scene, { ...heal, heal: true })`, its progress the import's `healing` phase (`done` and `total` parts with models, `detail` where healing is within a part). `ImportOptions.geomModule` gives cad-geom's module. Its diagnostics join the scene's.
- **`stepconv`** heals after the import, in the backend's worker pool (or one of its own where nothing is meshed; on its own thread with `-j 0`): `--heal`, `--no-heal`, `--heal-on <fixes>`, `--heal-off <fixes>`, `--heal-fit <mm>`.
- **kerne-gui** heals in its meshing pool's workers, largest part first: **Heal B-reps**, its fixes under **Healing fixes**, and `?heal=`, `?healOn=`, `?healOff=`, `?healFit=` in its address; changing the healing settings heals the models again in place, from the source's values their analyses keep, without loading the file again.
- **`healPart` and `healScene`** heal whenever called: `HEAL_BY_DEFAULT` is only what importers do unless told.

## The pass

`healPart` runs the fixes turned on in this order (`HEAL_FIXES` lists them in the analysis's bit order, which isn't the run order):

<script type="text/x-mermaid">
flowchart TD
  IN["model, options, its analysis if healed before"] --> BACK{"healed before?"}
  BACK -->|"same fixes, fit, HEAL_VERSION"| SAME["given back as it is, nothing said"]
  BACK -->|"other options"| SRC["start from the source: its values put back, or its source model"]
  BACK -->|"no"| SP
  SRC --> SP["strayPole: 3D curves"]
  SP --> TOP1["segmentJoin, vertexSplit, poleClose, shortEdgeCollapse, sliverCollapse, loopSense: rows or senses change"]
  TOP1 --> TIGHT["pcurveTight"]
  TIGHT --> CURVES["the curves' fixes, one walk over every coedge: pcurveMissingOn*, pcurveReparam, pcurveReplace, pcurveEnds, edgeTolerance, vertexTolerance; p-curves kept on their domain"]
  CURVES --> COMPACT1["unreferenced curve rows dropped"]
  COMPACT1 --> TOP2["coincidentEdges, trimOvershoot, vertexOnEdge"]
  TOP2 --> SETTLE["ends measured again where those acted"]
  SETTLE --> OS["orientShells: loops, faces, shells"]
  OS --> LS["looseSide"]
  LS --> JM["every face measured as judging measures it"]
  JM --> AN["the analysis written; healed model, analysis, diagnostics returned"]
</script>

![The pass](diagrams/the-pass.svg)

Steps whose fix is off are skipped; the analysis and the judging measures are written whenever any fix runs.

## The fixes

Each fix is on by default but those in `FIXES_OFF_BY_DEFAULT` (the three pcurveMissing fixes and `shortEdgeCollapse`). `fixes: { name: false }` turns one off, `{ name: true }` one on; `heal: false` turns all off. Source files are under `src/`.

| Fix | Default | Source | What it changes in the model |
|---|---|---|---|
| `strayPole` | on | `fix/poles.ts` | a 3D B-spline's pole lying more than 1,000 x the part's size outside it, inside a span under 1e-4 of the curve's knot range, its neighbours within the tolerance of each other: moved onto its neighbours' midpoint. Any other curve leaving its surface is reported, not repaired |
| `segmentJoin` | on | `fix/join.ts` | a curve-bounded face whose boundary segments (edges without vertices) don't join as the source orders and turns them (cad-brep's rule 10 left them as segments, said at import), but every loop chains by its segments' nearest ends within the part's uncertainty: the uses turned and reordered as they meet, each loop run the way the face's side says where its image in (u, v) tells (the outer loop with the face's sense about the normal, the others against it), then joined as rule 10 joins: a vertex at each join, between the ends, its tolerance the gap; each edge's range its ends' parameters, a trimmed curve's edge on its basis (rows added) |
| `loopSense` | on | `fix/sense.ts` | a face on a surface closed one way (cylinder, cone, sphere, revolution) whose loops wind round the period as no face can bound (twice or more, or once with no pole or apex that way: winding counted in its (u, v), steps between uses at a pole or apex as they are, others the nearest way round; not told where a use's (u, v) lies off its edge, a p-curve pcurveReparam has yet to mend), mended where exactly one edge of it alone, between two vertices on a circle or ellipse, taken the other way round its curve (its sense turned, its range and its use's p-curve dropped) makes them bound one; else left, said; and a face a shell uses whose loops cad-geom's `loopSense` says run against its sense (a seam use's side or a jump along a pole line) settled by its neighbours whose own loops agree with their senses: turned where they use the shared edges the other way, its loops reversed where they use them the same way or none counts, left where they're mixed (`faceBounds`; senses change, loops reverse) |
| `vertexSplit` | on | `fix/split.ts` | a vertex whose uses' joints each agree but fall in groups more than 0.1 x the tolerance apart: a vertex of its own for each group but the one nearest the vertex's point, at the group's curves' ends' mean, the group's edge ends moved to it (vertex rows added) |
| `poleClose` | on | `fix/close.ts` | a face whose one loop is one use of an edge between two vertices within their tolerance of a pole of its surface: closed through the pole by two lines (to a vertex at the pole and back), where both lie within the tolerance of the surface; the pole's vertex shared by every face closed through it, the lines by faces of one shell (vertex, edge and coedge rows added) |
| `shortEdgeCollapse` | off | `fix/collapse.ts` | an edge shorter than its tolerance: its uses dropped, its vertices merged (shortest first, only while a merged cluster stays within the tolerance), a loop left with no uses removed and a face left with no loop (rows removed) |
| `sliverCollapse` | on | `fix/sliver.ts` | a face narrower than its tolerance along its whole length and at least 10 x as long as wide: its long sides made one edge, its short ends collapsed to vertices, the face removed; refused where a neighbour's edge end would move past a quarter of its length or a neighbour would cross itself in (u, v) (rows removed) |
| `pcurveTight` | on | `fix/tight.ts` | a face whose bare uses' projections at the face API's tolerance collapse its loop in (u, v) while their exact feet bound a region: those uses given p-curves fitted within `pcurveFitTolerance`, tighter by tens down to 1e-7 mm where that still collapses it |
| `pcurveMissingOnPlane` | off | `fix/plane.ts` | a p-curve for every bare use on a plane: the exact image of its edge's curve by the plane's (u, v) map (lines, B-splines, polylines, conics turning the plane's way; other kinds left bare) |
| `pcurveMissingOnElementary` | off | `curves.ts` | a p-curve for every bare use on a cylinder, cone, sphere or torus: the face API's projection, fitted within `pcurveFitTolerance` where tighter than the edge's tolerance |
| `pcurveMissingOnFreeForm` | off | `curves.ts` | the same on every other surface (B-splines, swept, offset and trimmed surfaces) |
| `pcurveReparam` | on | `fix/reparam.ts` | a source p-curve whose image is right but whose parameter is an affine function of its edge's: rewritten in the edge's parameter, exactly (lines, B-splines); its range set to its edge's where rounding leaves them apart |
| `pcurveReplace` | on | `fix/replace.ts` | a source p-curve off its edge's curve (measured both ways): replaced by the projection where that's nearer; on a plane dropped instead (a plane's p-curve is exact for every consumer); kept otherwise, with the tolerance grown |
| `pcurveEnds` | on | `fix/ends.ts` | a vertex's and an edge's tolerance grown to bridge the gaps between the source's p-curves' ends (through the surface) and their vertices |
| `edgeTolerance` | on | `fix/tolerance.ts` | an edge's tolerance grown to 1.1 x what's measured: its p-curves' deviation from its curve, or for a bare use its curve's distance from the surface (by the face API's projection, a grid bound, else a trace, whose p-curve is stored where the edge grows) |
| `vertexTolerance` | on | `fix/ends.ts` | a vertex's tolerance grown to 1.1 x the gaps to its edges' curves' ends |
| `coincidentEdges` | on | `fix/coincident.ts` | two consecutive edges of a loop in trouble, leaving their vertex under 0.1 rad apart and within their tolerance of each other for over 10 x it and 0.005 mm (or whose images on the face retrace each other): merged up to where they part, both split there, the stretch one edge shared by the faces that used either, the spike removed, a face left with no area removed (rows added, removed, renumbered) |
| `trimOvershoot` | on | `fix/overshoot.ts` | two consecutive edges of a loop in trouble whose curves cross within the part's uncertainty near their vertex and run on past it: both trimmed at the crossing, their p-curves with them, the vertex moved there and its tolerance measured again |
| `vertexOnEdge` | on | `fix/touch.ts` | two loops of one face meeting at a point to rounding (1e-6 x the tolerance) without a shared vertex: the edge split at the other loop's vertex, or the two coincident vertices merged |
| `orientShells` | on | `fix/shells.ts` | faces turned whole where a shell uses an edge twice the same way; a face's sense flipped to its loops' where they run against it, its neighbours agree and the loops' 3D winding confirms; a solid's closed shell facing the wrong way for its nesting turned, by its exact signed volume and point classification |
| `looseSide` | on | `fix/side.ts` | a loose face (no shell uses it) with one loop on a sphere or torus: its loop reversed where its neighbours' regions put it on the side against Part 42's (its sense kept); a loose face on a surface not closed both ways whose loops run against its sense (the oracle's orientation flag): its loops reversed, the region they bound being its only bounded reading (its sense kept). Only loose faces are measured |

How they interact:

- **Order matters.** vertexSplit runs on the source's tolerances, before vertexTolerance would grow the vertex to cover the gap it splits. segmentJoin runs first of the topology fixes, since the face API derives no range for an edge with a curve and no vertices. poleClose, shortEdgeCollapse and sliverCollapse run before the curves' fixes so those measure the new lines and merged vertices. pcurveTight's fits are taken by the curves' walk. coincidentEdges, trimOvershoot and vertexOnEdge run on the curves' ranges and grown tolerances, in that order, each on the last one's rows; where any acted, every edge's curve's ends and every use's p-curve's ends are measured again and tolerances grown by vertexTolerance's and pcurveEnds' rules where those are on (`fix/settle.ts`, said as "after the topology fixes: ..."). orientShells runs on the healed model, and looseSide after it.
- **"A loop in trouble"** gates coincidentEdges and trimOvershoot: the face API sees the loop cross or overlap itself, or the pair crosses in the face's (u, v) away from its vertex. Elsewhere a merge or trim gains nothing and can break the face or a neighbour; a merge that makes another face cross itself more is left.
- **A bare use** (no p-curve) stays bare unless healing changes its edge: where the face API's projection finds its curve within the edge's tolerance, nothing is stored or traced; past it (or where it can't project), the trace's p-curve is stored and the edge grown to cover it. With `edgeTolerance` off, bare uses aren't measured at all. The pcurveMissing fixes store a p-curve for every bare use of their surface kind (independent of each other, so they compose) for consumers that want them all (B-rep operations, experiments).
- **Every p-curve a fix writes** (a trace's or a projection's fit, a reparameterized one) is kept on its surface's domain: where it's past a side of a direction that isn't periodic (a fit overshooting the iso-line it runs along, which the face API and every consumer refuse to evaluate), its poles are clamped onto it (`fix/domain.ts`), where that moves it by at most 10 x its edge's tolerance; the move is covered by the edge's tolerance and reported under that fix.
- **Topology changes** (segmentJoin, vertexSplit, poleClose, shortEdgeCollapse, sliverCollapse, loopSense, coincidentEdges, vertexOnEdge) and trimOvershoot's moved vertex make the analysis keep the source model whole, and healing again starts from it.
- **Meshes.** `tessellateScene` (cad-scene) still turns a mesh facing into the material (`orientResult`); on a model whose shells healing oriented, that's a warning naming the backend (`againstHealedMessage`). A face with a tolerance grown past its error limit (`toleranceError`) is meshed by tess-kerne at the tolerance healing started from, its deviation recorded.

## API

### `healPart(model, opts?, module?, source?, analysis?): Promise<HealedPart>`

Heals one part's model (structured-clonable in and out, for workers). `model` a `BrepData` (cad-brep); `opts` a `HealOptions`; `module` cad-geom's module (default: cad-geom's `init()`; cad-oracle's is loaded by its own `init()` where a fix or the measures need it); `source` the part's `SourceId`, set on every diagnostic; `analysis` the model's analysis, where it has one.

Returns a `HealedPart`: `model` (the healed model, or the one given where nothing changed), `changed` (whether any fix changed it), `analysis` (of `model`, tied to it by its hash; absent where no fix ran and the model wasn't a healed one), `diagnostics`, and `ms`, the call's wall time in milliseconds on the thread it ran on (outside the model and analysis, which are the same bytes for the same input).

- No fix on and no analysis: the model back unchanged, no analysis, nothing said.
- Given a healed model's analysis (its `healing` row): healed by these same fixes, fit tolerance and `HEAL_VERSION` already, the model and analysis come back as they are, nothing said; else healing starts from the source's values the analysis keeps (or its source model, where a fix changed the rows), so the result is what healing the source with these options gives, byte for byte, but for strayPole's moved poles, which stay moved, said in a warning in its diagnostic's place ("strayPole: N stray poles moved by an earlier healing kept"). With healing off, a healed model is put back as its source, its analysis the healing row alone.
- Throws (a caller's bug): an analysis of another model (its hash isn't the model's: cad-brep's `BrepFormatError`), or an unknown fix name in `opts.fixes`. Problems in the model are diagnostics, never throws.

### `healScene(scene, opts?, module?): Promise<void>`

Heals every part with a B-rep model in place: `part.brep.model` replaced where it changed, `part.brep.analysis` set, `part.brep.outline` redrawn from the healed model (a moved pole moves it), `part.brep.healMs` set to the part's `ms` (deleted where healing failed), and the parts' diagnostics appended to `scene.diagnostics` in the parts' order however many heal at once. With healing off, only the parts healed before (with an analysis) are visited, put back as their sources. `opts` a `HealSceneOptions`: `HealOptions` plus

- `healer`: a `PartHealer`, where each part heals (default: `healPart` here, with `module`);
- `concurrency`: parts at once (default 1);
- `order`: `'file'` (default) or `'largest'`, the largest model first (cad-scene's `dispatchOrder`); the result is the same;
- `onPart(done, total)`: told as each part is done.

`progress` (from `HealOptions`) is told `part i of n` as each part starts, then `part i of n: <where>` from within it. Healing on this thread throws what `healPart` throws; a part a `healer` fails on (its worker crashed, or past its time limit) keeps its model as it was, with a warning "healing failed (...): the model as imported".

### `HealOptions` (`@ncotb/cad-heal/options`)

| Option | Default | Meaning |
|---|---|---|
| `heal` | true | the master switch; false leaves every model as it is, but puts a healed one given its analysis back as its source |
| `fixes` | each on but `FIXES_OFF_BY_DEFAULT` | `Partial<Record<HealFix, boolean>>`, each fix on or off by its name in `HEAL_FIXES` (aliases aren't taken here) |
| `pcurveFitTolerance` | `PCURVE_FIT_TOLERANCE` | mm: what a p-curve healing makes for a bare use (a trace's, a pcurveMissing fix's) is fitted within where the curve allows and that's tighter than its edge's tolerance, else at the edge's |
| `progress` | none | `(what: string) => void`, told where healing is: each fix, every 200 coedges in the curves' walk, and at most every `PROGRESS_MS` within the long steps |

### Constants and helpers (`@ncotb/cad-heal/options`, re-exported by `@ncotb/cad-heal`)

- `HEAL_FIXES`: the 18 fix names, in the analysis's bit order (a new fix goes last); `HealFix` their type.
- `FIXES_OFF_BY_DEFAULT`: `pcurveMissingOnPlane`, `pcurveMissingOnElementary`, `pcurveMissingOnFreeForm`, `shortEdgeCollapse`.
- `FIX_ALIASES`: names a host's settings take for several fixes (`pcurveMissing`: the elementary and free-form ones); `fixesNamed(name)` the fixes a typed name means (itself, an alias's, or none for an unknown name).
- `fixesOn(opts)`: the fixes the options turn on, in `HEAL_FIXES` order (none where `heal` is false); throws on an unknown name. `fixesMask(fixes)`: the healing row's bitmask.
- `HEAL_BY_DEFAULT` (true): whether importers heal unless told (step-import, `stepconv`, kerne-gui).
- `PCURVE_FIT_TOLERANCE` (0.0025 mm): `MESH_FIT` (0.05, tess-kerne's own fraction of the deflection for projecting a bare use) x the fine profile's linear deflection, so a stored p-curve is as good as the mesher's own at every profile.
- `HEAL_VERSION` (15): bumped whenever the same model and options heal to other bytes, so a model healed by another version heals again from its source.

### Workers

- `healJob(req, progress)`: `healPart` for a worker, run by tess-workers' pool as the job `{ module: '@ncotb/cad-heal', export: 'healJob' }`; `req` a `HealRequest` (`model`, `options` without `progress`, `source?`, `analysis?`).
- `poolHealer(pool, module)`: a `PartHealer` running `healJob` in a pool (a `JobRunner`: tess-workers' `PoolTessellator.run`), `module` the specifier the workers import cad-heal by. Each part is limited to `HEAL_CPU_TIMEOUT_MS` (15 minutes) of its worker thread's CPU time, so a loaded host doesn't change which parts finish, with `HEAL_TIMEOUT_MS` (30 minutes) of wall time as the backstop where there's no thread CPU time (browsers); past either the worker is stopped and the part keeps its model as imported, with a warning naming where healing was. Healing on the caller's own thread has no limit.
- `PartHealer`: `(req: HealRequest, progress) => Promise<HealedPart>`; `PROGRESS_MS` (1000): the least time between progress messages from within a step, which is also when a pool checks the CPU limit.

```ts
import { importStep } from '@ncotb/step-import';
import { poolHealer } from '@ncotb/cad-heal';
import { WorkerTessellator } from '@ncotb/tess-workers';

const pool = new WorkerTessellator({ workers: 8 });   // no backend: it only runs jobs
await pool.init();
const { scene } = await importStep(bytes, { heal: { concurrency: 8,
  healer: poolHealer(pool, import.meta.resolve('@ncotb/cad-heal')),
  fixes: { pcurveMissingOnFreeForm: true } } });
pool.dispose();
```

### Lower level

- `compactCurves(model, sourceCurves)`: the model without the curve rows from `sourceCurves` on (healing's) that nothing references, references renumbered (itself where there are none); the source's rows are always kept. healPart calls it.
- `traceRows(traces)`: the analysis's trace rows from the curves' walk's record, in coedge order.

## What healing writes

The healed model holds the repairs themselves (p-curves made or reparameterized, tolerances grown, edges split and merged, faces turned, poles moved); healing only appends curve rows, so the source's stay. Its analysis (cad-brep's analysis buffer, `analysis-layout.ts`, tied to the healed model by its SHA-256) holds:

- **per coedge:** `pcurveFrom` (none, given, healed), `deviation` (its p-curve's measured deviation), `givenPcurve` and `givenRange` (the source's);
- **per edge and vertex:** `toleranceFrom`, `givenTolerance`, `toleranceError` (1 where healing grew the tolerance past its error limit: input beyond repair); per edge `rangeFrom` and `givenRange`;
- **trace rows:** the coedges healing traced, each with its status, the tolerance traced at, the curve's largest distance from the surface along it, and where and why a trace stopped;
- **per face:** the oracle's measure as judging takes it (cad-oracle's `JUDGE_REL_TOL` and `JUDGE_PROJECT`, recorded in the analysis row): area and error, status, perimeter, flags, boundary bound, method, the flux about its first solid shell's centre; and `turned`, how healing turned it (bit 1 its sense flipped by orientShells, 2 turned whole by orientShells, 4 its loop reversed by looseSide, 8 its side confirmed by looseSide as its loop ran: cad-oracle takes 4 or 8 as settled and doesn't flag the face `loose`). A judge given the analysis (cad-scene's fallback judging) reads these instead of measuring again;
- **per shell** (where orientShells ran): the signed volume and its error, how the shell faced as given (`facing`, `facingFrom`) and whether it was turned;
- **one `healing` row:** the fixes as a bitmask, `pcurveFitTolerance`, `HEAL_VERSION`, how many curve rows are the source's, how many poles strayPole moved;
- **the source model whole** (its `source` table), where a fix changed the rows or moved a vertex.

No other copy of the model as imported is kept.

## Diagnostics

Every diagnostic carries the part's `source`. Each fix says a warning per part with its count and up to a few examples (by the model's ids), and an info for what it looked at and left (a face no fit keeps, a shell left as built, a face with no neighbour to tell). The tolerances grown (by `edgeTolerance`, `vertexTolerance`, `pcurveEnds`) are said per part by how far they grew against the tolerance they started from (the part's, else 1e-5 mm or 1e-9 x the part's size where it states none: `fix/growth.ts`):

- an **info** where the grown tolerance is at most max(the part's tolerance, 1e-3 mm);
- an **error** past 5 x its start and past 0.01 x the part's size (its vertices' box diagonal): consumers stop on errors (kerne-gui shows them in a modal);
- a **warning** otherwise.

A source p-curve kept off its edge by at most max(the part's tolerance, 1e-3 mm) both ways is an info too. orientShells says each face or shell it turned (with whether by the volume, the classification or both), a shell its volume and classification disagree on (left as built, a warning), and one decided by one method alone (a warning).

## How it compares with OCCT's and SMLib's healers

Both backends heal on their own before meshing (OCCT on every STEP read and on kerne's native route, SMLib inside its builder): [`docs/reference-healers.md`](docs/reference-healers.md) has each operation. In short:

- **Where it acts.** Theirs act on each backend's own copy, so their repairs show only in their meshes and measures; ours acts on the scene's model, so every consumer, the exporters included, sees the same repairs, each said, with the source's values kept beside them.
- **Orientation.** Both decide a shell's side by one ray, OCCT per shell from inside a face (voids nested by classifying vertices), SMLib from outside the box; neither uses a volume. Ours takes the exact signed volume and point classification (with a second ray) and acts only where they agree or one is unsure, and nests shells to tell outer shells from voids.
- **Tolerances.** OCCT grows tolerances, uncapped in places; SMLib replaces them from measured gaps and a band set by the longest edge. Neither keeps the source's. Ours grows them without a cap too, but says each growth by how far it went and keeps the source's tolerance in the analysis.
- **Topology.** Neither sews (OCCT doesn't on STEP import, SMLib merges only vertices); both drop or squeeze small things (OCCT small wires on loose faces, SMLib degenerate faces and edges), which is how faces go missing from their meshes. Ours changes topology only by the named fixes above (segmentJoin, coincidentEdges, trimOvershoot, vertexOnEdge, vertexSplit, poleClose, sliverCollapse, shortEdgeCollapse, the last off by default), each narrow and said.
- **Missing p-curves.** OCCT recomputes a plane's exactly and projects the rest by interpolating 23 samples, unchecked between them; SMLib recomputes every one, exactly only on planes and iso-lines. Ours leaves a correct bare use bare (the meshers project it themselves) and stores a p-curve only where healing changes the edge or a pcurveMissing fix asks, fitted with its error bounded over the whole range.

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/cad-heal.
