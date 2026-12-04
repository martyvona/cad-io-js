# The B-rep model: a reference

What a part's B-rep model (`cad-brep`'s `BrepData`) can hold and what every row means: each geometry and topology kind with its definition, parameterization, orientation and the values a source may leave out, then what a tessellation backend must do with a model and what code that creates or edits models must keep true. Written so that a backend or an editor can be built from this note and `packages/cad-brep` alone, without reading an existing backend. Why the model is as it is (its decisions, phases and alternatives) is in [`brep-model.md`](brep-model.md); OCCT's native builder (`packages/kerne-occt/native/occt_build.cpp`) is one complete consumer, cited here only as a reference for how a kernel can take each kind.

The format itself is `packages/cad-brep/src/layout.ts` (tables, columns, kinds, pool layouts), mirrored for C and C++ by the generated `packages/cad-brep/include/cad_brep.h`. The rows as TypeScript objects are `packages/cad-brep/src/types.ts`; the evaluators that define the parameterizations in code are `packages/cad-brep/src/geometry.ts`. Where this note and those files disagree, the files are the format and this note is wrong.

## Where models live

- **One model per part.** A scene part (`cad-scene`'s `Part`) with exact geometry has `part.brep`: `{ model: BrepData, format, vertexBox?, outline? }`. `model` is the part's whole B-rep; `format` the source format (`'step'`, `'iges'`, `'brep'`); `vertexBox` the box of its vertices (an estimate of where the part is before meshing, not a bound); `outline` a function giving faces' outlines for display when meshing fails (`cad-brep`'s `faceOutlines`).
- **Coordinates:** the part's own, in millimetres whatever the source's unit (the importer scales: "Lengths" below). Placements of the part in the assembly are the scene's, outside the model. `part.origin` is a point near the geometry that backends subtract (in double precision) before converting positions to `Float32`.
- **Ids:** every row may carry its source's id (STEP: the `#` number), 1 to 2^32 - 1, 0 for none (an importer reads a source's id 0 as none, an error wherever the model is built from it: the part's geometry depends on that item). Faces' ids are what meshes, face colours (`part.faceMaterials`), measures (`part.measures`), picking and failure reports are keyed by, and edges' ids what meshing results name edge polylines and wireframe curves by, so they matter beyond the model.
- **Immutable by convention.** A `BrepData` is views over one `ArrayBuffer`; nothing writes into it after it's built. Caches key on its bytes (`tess-cache`), and pools copy it to workers. Editing means building a new buffer (see "Creating and editing models").

## The buffer

- **Layout:** `MAGIC` (`'CBR6'`, the digit the format's version), a column count, then per column its byte offset and element count, then the columns, each 8-byte aligned, in `TABLES` order (`packages/cad-brep/src/columns.ts`, the format the analysis buffer shares). Little-endian; cad-brep refuses big-endian platforms. `openBrep(buffer)` checks the header and gives typed-array views (`d.edge.curve[i]`); `rowCount(d, table)` the rows.
- **Tables** (one row per entity): `part` (exactly one row: `uncertainty`), `curve`, `surface`, `vertex`, `edge`, `coedge`, `loop`, `face`, `shell`, `body`, `faceUse`, `member`, `item`, `copy` (baked copies' fresh ids), and `pool`: independent arrays of variable-length data, a pair per owning table (`curveReal`, `curveInt`, `surfaceReal`, `surfaceInt`), `loopInt` (poly loops' corners, vertex rows), `itemReal` (point items' points) and `copyPath` (copies' instance ids).
- **Column types:** `u8` (kinds, flags, booleans 0/1), `i32` (references, offsets, counts), `u32` (ids), `f64` (everything else numeric).
- **References** are row indices into a named table, -1 for none. Curves refer only to earlier curves, surfaces to earlier surfaces and to any curve: no cycles, and a reader can build rows in order. Topology refers to rows that exist; the builder requires them added first.
- **Ranges owned by one row:** a face's loops (`firstLoop`, `loopCount` in `loop`), an edge loop's coedges (`first`, `count` in `coedge`), a shell's face uses (`first`, `count` in `faceUse`), a body's members (`first`, `count` in `member`) are contiguous and belong to exactly one owner. A face, an edge, a vertex or a curve can be shared by many users; a coedge, a loop, a face use or a member can't.
- **Absent values:** `NaN` for a number the source doesn't give (tolerances, ranges, a trim's parameter or point), 0 for an id, -1 for a reference. Nothing is computed at import that a consumer might compute differently (rule 7 below), so absence is common and backends must derive what they need.
- **Pools:** a curve or surface row's `real` and `int` are offsets into its table's pools; what follows is laid out by kind (`CURVE_LAYOUTS`, `SURFACE_LAYOUTS` in `layout.ts`; the same as text in `cad_brep.h`). Readers walk them through the decoders (`decode.curve(d, i)` etc.) or directly.
- **Deterministic:** the same rows give the same bytes; rows come in the order the source's structure was walked.

## Rules every model keeps

From [`brep-model.md`](brep-model.md), "Rules the model fixes"; every importer must produce them and every consumer may rely on them:

1. **Part 42's parameterizations, angles in radians.** Each curve and surface kind is parameterized as ISO 10303-42 defines it (given per kind below), whatever the source format used; trim parameters, p-curve coordinates and ranges are in those parameters. A consumer whose kernel parameterizes differently converts (see "Parameterizations other kernels use").
2. **Placements complete:** origin, axis and x direction orthonormal and right-handed, Part 42's defaults filled in; directions of unit length, with a magnitude kept where it parameterizes (lines, extrusions).
3. **Geometry in millimetres** ("Lengths" below says which reals are lengths); the part's uncertainty, in millimetres too, (the distance below which points are the same, STEP's context uncertainty) beside it, `NaN` if the source has none.
4. **Specialized B-spline forms explicit:** uniform, quasi-uniform, Bezier and piecewise Bezier knots are written out (as OCCT's STEP reader derives them), so every B-spline has knots and multiplicities.
5. **P-curves on coedges:** a curve in a face's surface's (u, v) belongs to the edge's use by that face, a seam's two p-curves to its two uses.
6. **Ids:** every face, edge and vertex has its source's id where the source has one, unique within the part (duplicates are kept and warned of by validation).
7. **What a source leaves out stays absent:** 3D curves, p-curves, edge ranges, tolerances.
8. **Deterministic.**

## The canonical model

What every model holds beyond the rules above, so consumers need not handle the forms a source may use for the same shape (`brep-model.md`, phase 14). Each is exact: the importer rewrites rows without a tolerance or an evaluation beyond what import does already (ends of curves at their trims, knot insertion), but for rules 10 and 12, which evaluate curves and take the part's uncertainty as the distance within which points are one; `validateBrep` reports a model that breaks one as an error, but those two (it doesn't evaluate). What would need a tolerance (sewing coincident edges, merging nearby vertices, removing small edges and slivers, orienting closed shells by volume) is healing, not here.

1. **Loops run as listed.** Every loop runs in the order of its coedges, each in its orientation; a source's loop used against itself (STEP's `FACE_BOUND.orientation` false) is written reversed: its coedges in reverse order, each orientation turned. There is no loop sense.
2. **Faces are used forward.** A face's normal (its surface's, turned where `sameSense` is false) is its normal in every shell and body that uses it: a source's reversed face use (`ORIENTED_FACE`) or reversed shell (`ORIENTED_CLOSED_SHELL`, a void's) is baked into its faces' `sameSense` and loops. A face a source uses both ways (a wall two solids share) becomes two faces, the second a copy with a fresh id in the copy table. There are no use or member senses.
3. **No poly loops.** A source's polygon is an edge loop of line edges, one edge per pair of corner vertices, shared by every face whose polygon has those two corners consecutive (either order).
4. **An edge's curve is a basis curve.** An edge with both vertices is never on a trimmed curve: on its basis instead, its vertices bounding it, its `sameSense` turned where the trim runs against the basis (the trim's parameters are the basis's, so its range and p-curves stand). An edge without vertices (a curve-bounded face's segment left unjoined, rule 10) keeps its trimmed curve, its only bound; one given vertices by rule 10 takes the trim's parameters as its range. Trimmed curves remain for curve items and as parts of other curves (an offset's basis, a surface's profile, a composite's segment). *Not yet* (in the README backlog, with the first importer that has one: none in the corpus): a composite edge curve split into an edge per segment.
5. **A face's surface is no wrapper.** A face with loops is never on a rectangular trimmed surface that keeps both its basis's directions: on its basis instead (its loops bound it; the trim's parameters are the basis's). One reversing a direction (`uSense` or `vSense` false) is kept: none in the corpus, so nothing to check a reading of it against. *Not yet* (in the README backlog, likewise): an offset of a plane, cylinder, cone, sphere or torus as the analytic surface it is.
6. **B-splines are clamped.** Every B-spline curve and surface has end knots of full multiplicity (degree + 1), unclamped ones clamped by knot insertion to their valid range (from the knot at index degree to the one at index n of the flat knot vector: the same curve there, so ranges and p-curves stand; `clamp.ts`); knots are otherwise as the source gives them. One whose knots don't fit its poles is left as given (validation's to say).
7. **No degenerate edges in loops.** An edge of no length (a pole's, an apex's) is left out of its loop; a loop of nothing else becomes a vertex loop at its point. Kernels that need them make their own. There is no degenerate flag.
8. **Shells by topology.** A shell's faces are connected through shared edges; a body's open shells sharing edges are one shell, and a shell its source calls closed is split into its connected pieces, never merged with another (by its `declared` kind where it has one, so a model given to a builder again comes out the same). A shell is `closed` exactly when every edge its faces use is used exactly twice within it, once each way; else `open`. A shell whose faces use no edges is `open` where one is on a plane, cylinder, cone or extrusion (a face bounded by nothing there is unbounded), else as its source says (a whole sphere or torus closed): so a STEP solid's shell of an unbounded face, written as a `CLOSED_SHELL` since STEP's solids take no other, reads back as it was (`bug33665.step`). The source's claim is kept as `shell.declared` (`SHELL_DECLARED`: closed, open, a face set, or none).
9. **The outer loop first.** Where exactly one of a face's loops is `outer`, it is the face's first; otherwise the source's labels stand (several outer on bands of closed surfaces, all unknown), and a consumer finds the outer loop where it needs one (decision 40).
10. **Curve-bounded faces joined where they meet.** Consecutive boundary segments of a curve-bounded face (edges without vertices) whose ends meet within the part's uncertainty share a vertex, at the point between the ends, its tolerance the gap; a segment's ends are its edge's range, else its trim's, else its p-curve's on the surface. The segments' curves keep their exact trims, as their edges' ranges (rule 4), and an untrimmed segment takes the parameters its ends were taken at as its range (a p-curve-only one, as its use's): the vertex is off each curve by up to half the gap, so a range found from it again, as a writer without one must, would move the ends, and a round trip's join with them. Left as segments, with a warning: a face with a join farther apart, or with a segment of no ends of its own (an untrimmed line); and, without one, a face whose loops are all inner (STEP's `implicit_outer`: the surface's extent its outer bound, which a face of edges with vertices can't say; decision 18). A tolerance decision (decision 41), though no geometry moves: the vertex is within the uncertainty of both ends, as any vertex may be of its edges' curves. In the corpus every curve-bounded face is loose (a geometric set's): consumers that build such faces their own way may (the OCCT builder builds a loose face as its STEP translator builds a `CURVE_BOUNDED_SURFACE`, each segment trimmed to its edge's range, a composite's flattened into its pieces), and the STEP writer writes every loose face as a `CURVE_BOUNDED_SURFACE` (a geometric set can hold no other face), its segments trimmed to their edges' ranges, except that a segment on a composite over its whole range is written untrimmed (a trim of a composite would measure it in the library's parameterization, and OCCT's reader can't make one), so a round trip comes back the same.
11. **Closed sheets are solids.** A sheet body whose shells are all closed (rule 8) is a solid; the source's kind is kept as `body.declared` (decision 42).
12. **No edge across a closed curve's junction.** An edge with two vertices on a curve that closes without a period (a closed B-spline, its knots not periodic: its ends within the largest of the part's uncertainty, its vertices' tolerances and $10^{-9}$ of its size, as `edgeParams` judges it) whose parameters run against `sameSense` (from near the curve's end round past the junction to near its start, its range given so or found from its vertices) is two edges, split at a new vertex at the junction (between the curve's two ends, its tolerance their gap): the first keeps the row and id, ending at the curve's end (its start against the curve), the second is added after the model's edges with a fresh id (the `copy` table naming the source's), from the curve's start (its end). Each use becomes two uses in the loop's order, the second with a fresh id; their p-curves are dropped (no parameter on them is known at the junction), so a consumer makes its own. A wire's edge is both halves. An edge that only ends at the junction is not split: its range is written with the end that runs it as `sameSense` says. A periodic curve (a circle, an ellipse) keeps an edge across its period, as consumers take a period. Said once per edge as a warning. Every edge's parameters then run as `sameSense` says, so no consumer needs to know a curve closes (the user's decision; cad-brep's dev notes).

Kept as sources give them: a face against its surface (`face.sameSense`) and an edge against its curve (`edge.sameSense`), since dropping them would reparameterize surfaces and curves and remap every p-curve; coedges' orientations; faces bounded by their surface alone; vertex loops at poles; edges with p-curves and no 3D curve.

## Geometry

### Conventions

- **A curve's `dim`** is 3 (a space curve: an edge's curve, a loose curve, a swept or revolved profile) or 2 (a p-curve's geometry, in a surface's (u, v)). Both use the same kinds and layouts with 2 or 3 numbers per point; a 2D curve refers only to 2D curves, a 3D one to 3D ones.
- **A 3D placement** is 9 reals: origin $o$, axis $z$, x direction $x$, orthonormal, with $y = z \times x$. **A 2D placement** is 4 reals: origin and $x$; $y$ is $x$ turned +90 degrees, $(-x_2, x_1)$.
- **LOGICAL** values (closed, self-intersecting) are 0 false, 1 true, 2 unknown: a source's claim, never computed.
- **Forms** (`CURVE_FORMS`, `SURFACE_FORMS`): Part 42's descriptive enumeration for a B-spline (`circular_arc`, `cylindrical_surf`, ...): a hint from the source, not a guarantee.
- **Natural range:** the parameter interval a curve or surface is defined on: infinite for lines, hyperbolas, parabolas, planes, a cylinder's or cone's v; $[0, 2\pi)$ periodic for circles, ellipses and angular coordinates; the knot interval for B-splines. `curveEvaluator(d, i)` and `surfaceEvaluator(d, i)` give it as `range` (curves) and `u`, `v` (surfaces), with `period`, `uPeriod`, `vPeriod` where periodic.
- **Direction:** a curve's direction is that of increasing parameter, except where a trimmed or composite curve says otherwise (below). A surface's normal is $S_u \times S_v$ (`normalAt`); a face's side is that normal turned by the face's `sameSense` (see "Orientation").
- **Evaluation:** `curveEvaluator` gives `point(t)`, `d1(t)` and `param(p)` (a point's parameter: closed form for lines and conics, nearest-point search otherwise); `surfaceEvaluator` gives `point(u, v)`, `d1(u, v)` (both partials) and, for elementary surfaces and trims and offsets of them, `params(p)`. These are the reference definitions; a backend may evaluate with its own kernel but must agree with them.

### Curves

Each kind with its pool layout (reals; ints), its definition $C(t)$, natural range and notes. Validation's value checks (`validateBrep`) are noted where they constrain a source. The icon before a kind is the viewer's for an edge or free curve on it, in its tree and context menu; the tree names the node for the kind with its id (`circle #40`, `B-spline curve #7`). A `trimmed` or `offset` curve has its basis's icon, and its name puts the wrapper first, outermost first, a word repeated in a row once (`trimmed circle #40`, `offset trimmed line #9`). Details describes the curve with its parameters (`packages/kerne-gui/src/geometry-info.ts`).

- ![line icon](icons/curve-line.svg) **`line`** (reals: point $p$ ($d$), unit direction $u$ ($d$), magnitude $m > 0$). $C(t) = p + t\,m\,u$: the parameter is distance along the line divided by the magnitude (Part 42's `LINE` with its `VECTOR`). Range infinite. A line used as an edge's curve is bounded by the edge's vertices or range.
- ![circle icon](icons/curve-circle.svg) **`circle`** (placement, radius $r > 0$). $C(t) = o + r\cos t\,x + r\sin t\,y$; range $[0, 2\pi)$, period $2\pi$; $t$ is the angle from the placement's $x$.
- ![ellipse icon](icons/curve-ellipse.svg) **`ellipse`** (placement, semi-axes $a$ along $x$, $b$ along $y$, both $> 0$). $C(t) = o + a\cos t\,x + b\sin t\,y$; period $2\pi$. Either semi-axis may be the longer (Part 42 allows it); kernels that need $x$ along the major axis must turn the frame and shift $t$ by $\pi/2$ (see "Parameterizations other kernels use").
- ![hyperbola icon](icons/curve-hyperbola.svg) **`hyperbola`** (placement, semi-axis $a > 0$, imaginary semi-axis $b > 0$). $C(t) = o + a\cosh t\,x + b\sinh t\,y$ (one branch); range infinite.
- ![parabola icon](icons/curve-parabola.svg) **`parabola`** (placement, focal distance $f \neq 0$). $C(t) = o + f(t^2 x + 2t\,y)$; range infinite. Part 42 and validation allow a negative $f$, the parabola opening along $-x$; some kernels require $f > 0$ (OCCT's `Geom_Parabola`), and a negative one can be made positive by turning the frame half a turn about $z$ ($x, y \to -x, -y$), which keeps $t$.
- ![bspline icon](icons/curve-bspline.svg) **`bspline`** (ints: degree $p \geq 1$, pole count $n$, knot count $k$, rational 0/1, closed (LOGICAL), self-intersecting (LOGICAL), form, then $k$ multiplicities; reals: $k$ knots, $n$ poles of $d$ numbers, then $n$ weights if rational). Knots are distinct and strictly increasing with multiplicities $m_i$; the full knot vector $U$ repeats each knot by its multiplicity and has $n + p + 1$ entries. $C(t) = \sum_i N_{i,p}(t)\,w_i P_i / \sum_i N_{i,p}(t)\,w_i$ (all $w_i = 1$ if not rational; Piegl and Tiller's definitions, `geometry.ts`). Range $[U_p, U_n]$ (zero-based: the $(p+1)$-th knot to the $(n+1)$-th of the full vector). Interior multiplicities are at most $p$, the end ones at most $p + 1$: Part 42 allows **unclamped** ends (end multiplicity below $p + 1$; the uniform form has every multiplicity 1), where the curve doesn't start at its first pole; kernels that need clamped curves must clamp them, keeping the range. Weights are positive. There is no periodic flag: a source's periodic B-spline arrives as a closed curve with its knots written out; whether to treat it as periodic (OCCT does when its knots are in periodic form, or when said closed, of degree 2 or more, and closed in fact) is the consumer's choice.
- ![polyline icon](icons/curve-polyline.svg) **`polyline`** (ints: point count $n \geq 2$; reals: the points). Segment $k$ runs from point $k$ to point $k+1$ over $t \in [k, k+1]$; range $[0, n-1]$. (Part 42 doesn't define a polyline's parameterization; this one is OCCT's, and the library's.)
- **`trimmed`** (ints: basis curve, sense agreement 0/1, master representation (`TRIM_PREFERENCES`: unspecified, parameter, cartesian); reals: trim 1 parameter, trim 2 parameter, trim 1 point ($d$), trim 2 point ($d$), each `NaN` if not given). A piece of the basis curve from trim 1 to trim 2. Each trim may be given by a parameter on the basis, a point on it, or both; where both are given they should agree, and the master representation says which to believe (unspecified: either; OCCT's reader takes the parameter where given). A point is turned into a parameter by projection onto the basis. With sense agreement true the trimmed curve runs from trim 1 to trim 2 in the basis's direction (on a closed basis, the arc reached by increasing parameter, $t_2$ taken one period on if $t_2 \leq t_1$); with false it runs from trim 1 to trim 2 against the basis's direction (the other arc on a closed basis), and the trimmed curve's own direction is the basis's reversed. Parameters on a trimmed curve (an edge's range) are the basis's: `geometry.ts`'s evaluator keeps the basis's parameter and gives the range sorted, $[\min(t_1, t_2), \max(t_1, t_2)]$, so its `d1` points along the basis even when the trimmed curve runs against it. Equal trims on a closed basis mean the whole curve once round. Trims on circles and ellipses are in radians.
- ![composite icon](icons/curve-composite.svg) **`composite`** (ints: segment count $n \geq 1$, self-intersecting (LOGICAL), then per segment: curve, same sense 0/1, transition (`TRANSITIONS`: discontinuous, continuous, same gradient, same curvature)). Segments joined end to end, each run with or against its own direction as `same sense` says. Part 42 requires each segment to be a bounded curve; the library requires only that each has a finite range (see "Curves and surfaces made of others"). The library parameterizes segment $k$ over $[k, k+1]$, mapped linearly onto the segment's own range (reversed where it runs against itself); range $[0, n]$. (The library's choice, `geometry.ts`, not taken from Part 42; it is not affine in any segment's parameter, so p-curves and trims can't refer to a composite through a fixed parameter map.) Transitions are the source's claims. In the corpus, composites occur as loose curves and as the boundaries of curve-bounded surfaces, never as an edge's curve.
- **`offset`** (ints: basis curve, self-intersecting (LOGICAL); reals: distance $\delta$, then in 3D a unit reference direction $V$). 3D: $C(t) = B(t) + \delta\,\widehat{B'(t) \times V}$; 2D: $C(t) = B(t) + \delta\,\widehat{(B'_2(t), -B'_1(t))}$ (the tangent turned -90 degrees, to the right). Parameter and range the basis's; the library's derivative is numerical. (Part 42's `OFFSET_CURVE_3D` and `OFFSET_CURVE_2D`; the formulas are OCCT's, which the library follows.)

### Surfaces

Each kind with its pool layout, its definition $S(u, v)$, natural ranges and normal $N = S_u \times S_v$ (before a face's sense turns it). All placements are 3D. The icon before a kind is the viewer's for a face on it, named as curves are (`cylinder #12`, `B-spline surface #30`; an `offset` or `rectangularTrimmed` one by its basis's icon, `offset cylinder #12`, `trimmed plane #5`); the swept kinds have a plain face's icon and are named `swept surface`.

- ![plane icon](icons/surface-plane.svg) **`plane`** (placement). $S(u, v) = o + u\,x + v\,y$; ranges infinite; normal $z$. A plane face always has loops (no natural bounds).
- ![cylinder icon](icons/surface-cylinder.svg) **`cylinder`** (placement, radius $r > 0$). $S(u, v) = o + r(\cos u\,x + \sin u\,y) + v\,z$; $u \in [0, 2\pi)$ periodic, $v$ infinite; normal outward from the axis.
- ![cone icon](icons/surface-cone.svg) **`cone`** (placement, radius $r \geq 0$ at $v = 0$, semi-angle $\alpha$, $0 < |\alpha| < \pi/2$ in radians). $S(u, v) = o + (r + v\tan\alpha)(\cos u\,x + \sin u\,y) + v\,z$: $v$ runs along the axis (not along the slant), the apex at $v = -r/\tan\alpha$. $u$ periodic, $v$ infinite; normal outward where $r + v\tan\alpha > 0$. Faces with an apex usually reach it by a degenerate edge or a vertex loop (see "Poles and apexes").
- ![sphere icon](icons/surface-sphere.svg) **`sphere`** (placement, radius $R > 0$). $S(u, v) = o + R\cos v(\cos u\,x + \sin u\,y) + R\sin v\,z$; $u \in [0, 2\pi)$ periodic, $v \in [-\pi/2, \pi/2]$ (latitude); poles at $v = \pm\pi/2$; normal outward.
- ![torus icon](icons/surface-torus.svg) **`torus`** (placement, major radius $R > 0$, minor radius $r > 0$; ints: degenerate 0/1, select outer 0/1). $S(u, v) = o + (R + r\cos v)(\cos u\,x + \sin u\,y) + r\sin v\,z$; both periodic, $[0, 2\pi)$; normal outward from the tube. **Degenerate** (Part 42's `DEGENERATE_TOROIDAL_SURFACE`): $R < r$, the tube crossing the axis (a spindle torus), with `select outer` choosing the outer or inner part; validation requires $R < r$ when degenerate and select outer 0 when not. OCCT's reader ignores `select outer` and reads a degenerate torus as a plain one. The parameterization reaches each point of either part once (off the axis), so a face's loops settle which part it's on and `select outer` matters only for a face bounded by the surface alone, which OCCT bounds by both parts (its builder warns of such a face).
- ![bspline icon](icons/surface-bspline.svg) **`bspline`** (ints: u degree $p$, v degree $q$, pole counts $n_u$, $n_v$, knot counts $k_u$, $k_v$, rational 0/1, u closed, v closed, self-intersecting (LOGICAL each), form, then $k_u$ u multiplicities, $k_v$ v multiplicities; reals: $k_u$ u knots, $k_v$ v knots, poles $n_u \times n_v \times 3$ u-major (pole $(i, j)$ at $i\,n_v + j$), then weights $n_u \times n_v$ if rational). $S(u, v) = \sum_{i,j} N_{i,p}(u)N_{j,q}(v)\,w_{ij}P_{ij} / \sum_{i,j} N_{i,p}(u)N_{j,q}(v)\,w_{ij}$; ranges the knot intervals as for curves; the same multiplicity rules (unclamped allowed), positive weights, no periodic flag. A surface closed in u or v (said so, or in fact) has a seam there; some kernels need it in periodic form to treat the seam as one (OCCT does: `ConvertToPeriodic`).
- ![extrusion icon](icons/surface-extrusion.svg) **`extrusion`** (ints: swept curve (3D); reals: unit direction $D$, magnitude $m$). $S(u, v) = C(u) + v\,m\,D$: $u$ the curve's parameter (its range and period), $v$ in units of the magnitude; normal $C'(u) \times m D$.
- ![revolution icon](icons/surface-revolution.svg) **`revolution`** (ints: swept curve (3D); reals: axis point $A$, unit axis direction $a$). $S(u, v)$ is $C(v)$ turned by angle $u$ about the axis through $A$ along $a$ (right-handed about $a$, Rodrigues' formula in `geometry.ts`): $u \in [0, 2\pi)$ periodic, $v$ the curve's parameter. Note the roles: u is the angle, v the profile's parameter.
- **`offset`** (ints: basis surface, self-intersecting (LOGICAL); reals: distance $\delta$). $S(u, v) = B(u, v) + \delta\,\widehat{B_u \times B_v}$: the basis's parameters and ranges, moved along its unit normal. The basis's parameter map (if a kernel needs one) carries over unchanged. Where the basis's normal vanishes (a pole) the offset is undefined.
- **`rectangularTrimmed`** (ints: basis surface, u sense 0/1, v sense 0/1; reals: $u_1, u_2, v_1, v_2$, with $u_1 \neq u_2$, $v_1 \neq v_2$). The basis restricted to $[u_1, u_2] \times [v_1, v_2]$ in its own parameters (angles in radians); `u sense` and `v sense` say whether the trimmed surface's parameters run with the basis's (Part 42's `RECTANGULAR_TRIMMED_SURFACE`; the library's evaluator keeps the basis's parameters and sorts the bounds). A face on one may have loops or none (then the rectangle bounds it).
- ![swept surface icon](icons/node-face.svg) **`curveSwept`** (ints: swept curve, directrix curve, reference surface) and **`fixedReferenceSwept`** (ints: swept curve, directrix curve; reals: fixed reference direction): Part 42's `SURFACE_CURVE_SWEPT_SURFACE` and `FIXED_REFERENCE_SWEPT_SURFACE`, a profile moved along a directrix with a frame from a reference surface or direction. Held but **not evaluated** by the library (their evaluators are undefined); OCCT has no counterpart, and OCCT's STEP reader and our native builder drop faces on them (the builder with a warning). None in the corpus. A backend may support them from Part 42's definitions or drop their faces with a warning.

### Curves and surfaces made of others

Some kinds are built from other rows:

- trimmed curves (from a basis);
- composite curves (from segments);
- offset curves and surfaces (from a basis);
- rectangular trimmed surfaces (from a basis);
- extrusions and revolutions (from a swept curve);
- the swept kinds.

These can nest. The standard, the library and the corpus each allow or contain a different set of nestings, given in turn below. The standard's rules come from AP242's EXPRESS schema (`third_party/stepcode/data/ap242/242_mim_lf.exp`, the source of `packages/step-schemas/dict/ap242.json`). The rules quoted are its WHERE rules, which the dictionaries don't carry.

**What the standard allows:**

- **Trimmed curve:** the basis (`basis_curve`) may be any curve, including trimmed, composite and offset curves and surface curves. The schema's rules for it constrain only the trims: each trim gives at most one parameter and one point.
- **Composite curve segment:** the segment (`parent_curve`) is typed `CURVE`, but WR1 requires a `BOUNDED_CURVE`. The bounded curves are:
  - polyline
  - B-spline curve
  - trimmed curve
  - bounded p-curve
  - bounded surface curve
  - composite curve
  - locally refined spline curve

  So a composite may contain composites. These may not be segments as they are and must be wrapped in a trimmed curve:
  - an offset curve, even of a bounded basis, since it is a plain `CURVE`;
  - a line, conic or plain surface curve, even a whole circle or ellipse.

  Wrapped kinds have their own rules: a `BOUNDED_SURFACE_CURVE` needs a bounded 3D curve, and a `BOUNDED_PCURVE` a bounded 2D curve.
- **Composite curve:** WR1 requires exactly one discontinuous transition in an open composite (the last) and none in a closed one. A `REPARAMETRISED_COMPOSITE_CURVE_SEGMENT` gives its segment a `param_length` of its own. The composite's subtypes are:
  - `COMPOSITE_CURVE_ON_SURFACE`;
  - `BOUNDARY_CURVE` and `OUTER_BOUNDARY_CURVE`, the boundaries of a `CURVE_BOUNDED_SURFACE`.
- **Offset curve:** the basis may be any curve of the same dimension (WR1 of `OFFSET_CURVE_2D` and `_3D`), including a trimmed, composite or offset curve.
- **Offset surface:** the basis may be any surface.
- **Rectangular trimmed surface:** the basis may be any surface, so these can nest too. WR3 and WR4 require each sense to match its bounds' order (`usense` = $u_2 > u_1$). The exceptions are u on revolutions and on elementary surfaces other than planes, and v on spheres and tori.
- **Curve-bounded surface:** the basis may be any surface.
- **Swept surfaces:** the swept curve may be any curve.

**What the library allows (it accepts more than the standard):**

- **Validation:** a trimmed or offset curve's basis and a composite's segment may be any earlier curve row of the same dimension (`validateBrep`). Likewise an offset or rectangular trimmed surface's basis may be any earlier surface row, and a swept surface's curve any earlier 3D curve. Every reference points to an earlier row, so nesting can't form a cycle. Nothing requires a composite's segment to be bounded.
- **The STEP importer** reads any nesting of these:
  - A `SURFACE_CURVE` or one of its subtypes becomes the row of its 3D curve.
  - It refuses a composite that mixes 2D and 3D segments.
  - It ignores a reparametrised segment's `param_length`.
  - A cycle in the file leaves the curve unread, with a warning.
  - A `CURVE_BOUNDED_SURFACE` is not a surface row. It becomes a face on its basis: each boundary is a loop, and each segment is an edge without vertices, whose curve is the segment's 3D curve and whose p-curve goes to the coedge. A segment that is itself a composite becomes an edge on a composite curve.
  - **Angle units through wrappers:** a trim parameter is converted from the file's angle unit wherever the curve underneath is a circle or ellipse, however many trimmed, offset and surface curves wrap it, since each keeps its basis's parameter. A rectangular trim's bounds likewise take their unit from the surface underneath, through any number of trims and offsets. OCCT's translator (`StepToGeom::MakeTrimmedCurve`) converts only where the basis is itself the circle or ellipse, and likewise applies a line's magnitude and an ellipse's shift only to a direct basis. It misreads the wrapped cases, which we read by Part 42. None of these cases is in the corpus.
- **Evaluation (`geometry.ts`):**
  - **Trimmed curve:** its parameter is its basis's, so a trim of a trim is in the innermost curve's parameter. Its trims replace the basis's range.
  - **Trimmed curve on a composite:** the trims are read in the library's parameterization of the composite. A source that measured them in another parameterization is misread, and none is in the corpus.
  - **Composite:** evaluated when each segment has a finite range. That covers nested composites (range $[0, n]$), trimmed curves, B-splines, polylines, circles and ellipses, and offsets of those. A composite with any segment of infinite range (an untrimmed line, hyperbola or parabola, or an offset of one) has no evaluator.
  - **Offset:** takes its basis's range and period, so it is bounded exactly when its basis is.
- **Canonicalization:** rule 4 unwraps every level of trimmed curve from an edge with both vertices, down to the first curve that isn't trimmed. Rule 5 likewise unwraps rectangular trims that keep both senses from a face with loops.
- **Backends:**
  - **OCCT's native builder:**
    - builds a trimmed or offset curve on any curve it can build, mapping trim parameters to OCCT's through any trims and offsets between (`curveParam`);
    - builds a composite as OCCT's translator does (`StepToTopoDS_TranslateCompositeCurve`): as a loose curve item, or as a curve-bounded face's boundary segment, one edge per piece. A segment that is itself a composite is flattened into its own segments, last first where it runs against itself. A piece it can't bound, such as an untrimmed line, is left out with a warning;
    - fails the part with an error for a composite anywhere else: as an edge's curve (with vertices), as the basis of a trim or offset, or as a profile. OCCT's translator can't make a composite into a curve either.
  - **The STEP writer** writes a curve-bounded face's segment on a composite over its whole range untrimmed, so OCCT's translator flattens it as the native builder does. A segment over only part of a composite's range is still written as a trim of it, which OCCT's translator can't make: it drops the segment, and healing closes the wire without it. The importer never makes such a segment.
  - **SMLib:**
    - draws loose composites to any depth, nested ones included (up to 8 levels);
    - leaves out, with a warning, the faces of edges on composite or offset curves.
- **The viewer:** names composites as themselves (`composite curve #n`). A trimmed or offset curve or surface on any basis stacks its wrapper words (`trimmed composite curve #n`, `offset trimmed circle #n`); see "Curves" and "Surfaces".

**What the corpus has:** the 517 STEP files and the 31 model files, scanned as raw STEP entities. No wrapper in them ever wraps a wrapper of its own kind, and no offset curve or surface appears at all.

- **`TRIMMED_CURVE`:**
  - Bases, all plain curves, never a trimmed, composite, offset or surface curve or a polyline:
    - lines: 7,676, in 117 files;
    - circles: 4,019, in 58 files;
    - B-splines: 259, in 15 files;
    - ellipses: 9, in 3 files.
  - Used as:
    - composite segments;
    - loose curves (geometric sets and curve sets);
    - p-curves: 1,895, in 13 files;
    - the 3D curves of the boundary segments of curve-bounded surfaces;
    - profiles of extrusions and revolutions: 17, in 2 files;
    - edge curves: only 2, in `bug29478.stp`.
- **`COMPOSITE_CURVE`:** 303, in 30 files.
  - Segments:
    - trimmed lines: 447;
    - trimmed circles: 209;
    - B-splines: 86;
    - trimmed B-splines: 49, all in `OCC5099.stp`;
    - untrimmed lines: 5, all in `OCC22459-TEST2.stp`, against WR1.
  - The composites with untrimmed lines have no evaluator, and OCCT's builder leaves those lines out with a warning.
  - No segment is a composite, an offset, a polyline or a surface curve.
  - Every composite is a loose curve, in geometric sets, curve sets and constructive geometry. None is an edge's curve, a segment of another composite, a basis, a p-curve or a profile.
- **Curve-bounded surface boundaries:** `BOUNDARY_CURVE` (427 in 11 files) and `OUTER_BOUNDARY_CURVE` (3,012 in 11 files).
  - Segments:
    - bounded surface curves, all written as complex instances of `SURFACE_CURVE` and `BOUNDED_CURVE`, whose 3D curves are trimmed curves or B-splines;
    - trimmed lines and circles, and B-splines;
    - 42 plain `SURFACE_CURVE`s, all in `bm2_pe_t4-B.stp`. These are not bounded curves, so they break WR1.
  - No segment is a composite.
- **Curve-bounded surfaces' bases:** planes, cylinders, cones, spheres, tori, B-splines, extrusions, and rectangular trimmed surfaces (22, in `trj4_k1_geo-tc-214.stp`).
- **`RECTANGULAR_TRIMMED_SURFACE`:** only on surfaces of revolution (22, in the same file). None is nested.
- **Absent:**
  - offset curves and offset surfaces;
  - `BOUNDED_PCURVE` and `BOUNDED_SURFACE_CURVE` by name;
  - `COMPOSITE_CURVE_ON_SURFACE`;
  - reparametrised segments.

### Parameterizations other kernels use

A kernel whose curves and surfaces are parameterized otherwise must convert every parameter that refers to one: trim parameters, edge ranges, coedge ranges, p-curves (2D points in (u, v)) and rectangular trims. For the kinds below the conversion is affine, $t' = f\,t + s$ per coordinate; OCCT's, as the native builder converts them (`curveParam`, `surfaceParams` in `occt_build.cpp`):

| Kind | Part 42 | OCCT | Map |
|---|---|---|---|
| line | distance / magnitude | distance | $t' = m\,t$ |
| ellipse with $a < b$ | $x$ along $a$ | $x$ along the major axis | frame turned ($x' = x \times z$), $t' = t + \pi/2$ |
| parabola | $o + f(t^2x + 2ty)$ | $o + \frac{u^2}{4f}x + u\,y$ | $u = 2f\,t$ |
| cone | $v$ along the axis | $v$ along the slant | $v' = v / \cos\alpha$ |
| extrusion | $v$ in units of $m$ | $v$ distance | $u$ as the curve's map, $v' = m\,v$ |
| revolution | | | $u$ unchanged, $v$ as the profile curve's map |
| offset, rectangular trimmed | | | the basis's map |
| trimmed curve | | | the basis's map |
| composite | not affine | | no fixed map: a kernel needs the segment |

The other kinds (circle, hyperbola, B-splines, polyline, plane, cylinder, sphere, torus) agree with OCCT. A negative factor (a parabola with negative $f$) would reverse a coordinate, turning normals and the sides of p-curves over; a kernel that takes such a case must account for it (open: OCCT's builder passes a negative focal distance to `Geom_Parabola`, which documents a construction error for it, and OCCT is built with exceptions compiled out; untested).

### Lengths

Which reals are lengths, in millimetres in every model: what an importer scales from its source's length unit (`step-import`: the representation's), and what an exporter divides to write another (`step-export`'s `unit`). Corpus check `unit_scale.ts` holds the importer to this list. Everything else (directions, angles, weights, knots, parameters, LOGICALs) stays as it is.

- **Topology and the part:** vertex points; every tolerance (vertices, edges, faces); the part's uncertainty.
- **Placements:** the origin; not the axis or $x$ direction.
- **Curves (3D):** a line's point and magnitude; radii, semi-axes and focal distances of conics; B-spline poles (not knots or weights); polyline points; trim points (not trim parameters); an offset curve's distance (not its reference direction).
- **Surfaces:** radii (cylinder, cone, sphere, both of a torus's; not a cone's semi-angle); B-spline poles; an extrusion's magnitude (not its direction); a revolution's axis point; an offset surface's distance; a rectangular trim's bounds on the basis's length coordinates (below).
- **Items:** point items' coordinates.
- **No curve's parameter is a length.** A line's and an extrusion's $v$ are in units of their magnitude (which scales instead), conics' and tori's are angles or dimensionless, B-splines' are their knots, polylines' and composites' indices. So edge ranges, coedge ranges and trim parameters never scale.
- **Surface parameters that are lengths:** a plane's $u$ and $v$; a cylinder's and a cone's $v$; an offset's and a rectangular trim's as their basis's. No others: spheres' and tori's are angles, B-splines' knots, an extrusion's $u$ its curve's and $v$ in units of its magnitude, a revolution's $u$ an angle and $v$ its profile's parameter, the swept surfaces' their curves'.
- **P-curves** are points in (u, v), so a 2D curve on a surface scales by $(s_u, s_v)$, $s$ the length factor on a length coordinate and 1 on another (as angles in degrees scale on angular ones, with which it combines). On a plane the scale is uniform and every kind scales exactly (2D points, radii, magnitudes, offset distances times $s$). On a cylinder or cone it isn't, $(1, s)$: lines (the direction renormalized, the magnitude taking its change of length, so the parameter stays), B-splines and polylines (per coordinate) and trimmed curves (their points per coordinate) scale exactly; a conic or a 2D offset curve has no exact form under a non-uniform scale: `step-import` leaves such a p-curve out with a warning (the coedge without it, for a backend to compute), and `step-export` likewise when writing another unit (`brep-model.md`, decision 34). None in the corpus: its p-curves on cylinders and cones are lines and B-splines in every unit, its conic p-curves all on planes.
- The same 2D curve used on surfaces with different scales is a row per scale (`step-import` makes one per scale; `step-export` writes one per scale its uses need, the first under the row's id).
- Transforms between a part's model and the scene carry no unit: placements are millimetres to millimetres.

### Transforms

What baking a similarity $T(p) = s\,Q\,p + t$ ($Q$ orthogonal, $s > 0$; a mirror where $\det Q = -1$) into a model's rows does, kind by kind: the rule the builder's baking of instances and transforms follows, and the scene's baking of a placement's mirror or even scale into a part (`brep-model.md`, phase 13; a non-uniform scale or a shear is refused on a B-rep). Throughout, **every curve keeps its parameter** and **every surface its $(u, v)$ up to a factor per coordinate** (negative where a mirror reverses one), so edge ranges, coedge ranges and trim parameters never change and p-curves take the per-coordinate map phase 12's units use ("Lengths"), now with signs.

- **Points** (vertices, poles, a polyline's, trim points, point items) map by $T$; **directions** by $Q$; **lengths** ("Lengths") times $s$; tolerances and the uncertainty times $s$.
- **3D placements** of curves: origin $T(o)$, $x' = Qx$, and $z' = Qz$, or $-Qz$ under a mirror (so $y' = z' \times x' = Qy$ and every in-plane formula keeps its parameter). So **circles, ellipses, hyperbolas, parabolas** keep $t$, their radii, semi-axes and focal distances times $s$; **lines** their point mapped, direction $Qu$, magnitude times $s$; **B-splines** their poles mapped (knots and weights kept); **trimmed** and **composite** curves their bases' and segments'; a 3D **offset** curve its basis, $V' = QV$ and $\delta' = s\,\delta \det Q$.
- **Surfaces**, each with the map of its $(u, v)$ and whether a mirror turns its own normal against the mapped one ($\sigma = -1$: the face's `sameSense` toggles):
  - **plane:** origin $T(o)$, $x' = Qx$, $z' = Qz \det Q$; $(u, v) \to (s u, s v)$; $\sigma = \det Q$.
  - **cylinder:** origin $T(o)$, $x' = Qx$, $z' = Qz \det Q$, radius times $s$; $(u, v) \to (u, s v \det Q)$; $\sigma = +1$ (outward stays outward; a mirror reflects $v$).
  - **cone:** as the cylinder, radius times $s$, semi-angle times $\det Q$; $(u, v) \to (u, s v \det Q)$; $\sigma = +1$.
  - **sphere, torus:** origin $T(o)$, $x' = Qx$, $z' = Qz \det Q$, radii times $s$; $(u, v) \to (u, v \det Q)$; $\sigma = +1$.
  - **B-spline:** poles mapped; $(u, v)$ kept; $\sigma = \det Q$.
  - **extrusion:** curve baked, $D' = QD$, magnitude times $s$; $(u, v)$ kept; $\sigma = \det Q$.
  - **revolution:** curve baked, axis point $T(A)$, axis $a' = Qa \det Q$ (a rotation by $u$ about $a$ mirrors to one by $-u$ about $Qa$); $(u, v)$ kept; $\sigma = \det Q$.
  - **offset:** basis baked, $\delta' = s\,\delta\,\sigma_{basis}$; its basis's map and $\sigma$. **rectangular trim:** basis baked, its bounds by the basis's map (the senses kept); its basis's map and $\sigma$.
  - **curve-swept, fixed-reference-swept:** directrix, reference surface and direction baked; the profile, held in the moving frame, times $s$ about the frame's origin; under a mirror the face is left out with an error (the moving frame's handedness changes; not evaluated by the library, none in the corpus; `brep-model.md`, decision 37).
- **P-curves** take their surface's map per coordinate: 2D lines (point mapped, direction renormalized, magnitude taking the change of length), B-splines, polylines, trimmed and composite curves exactly; a 2D offset with $\delta$ times the map's factor where uniform and negated where the map reverses orientation; a 2D conic where the map is uniform and keeps orientation; otherwise ("Lengths"; under a mirror, a conic on a cylinder, cone, sphere or torus, which would run the other way round) left out with a warning, the coedge without it (`brep-model.md`, decisions 34 and 36).
- **Topology:** edges keep `sameSense` and range; coedges keep orientation and range. Under a mirror every edge loop runs the other way round, its coedges in reverse order, each turned (a mirror turns "the face to the left" to the right; vertex loops unchanged), and each face toggles `sameSense` where its surface's $\sigma$ is $-1$. Shells, face uses, bodies and members are unchanged: faces keep facing out of the material.

## Topology

### The entities

- **`vertex`** (point (3), tolerance, id): a point. Its tolerance (`NaN` if not given) is the radius within which the edges meeting there may miss it. A vertex is an edge's end, a vertex loop's point or a poly loop's corner, or several of these; from STEP its id is the `VERTEX_POINT`'s, or for a corner of no `VERTEX_POINT` the `CARTESIAN_POINT`'s.
- **`edge`** (curve, start, end, sameSense, range (2), tolerance, id): a bounded piece of a 3D curve, from its start vertex to its end vertex.
  - `curve`: a 3D curve row, or -1 where the source gives trims in parameter space only (the edge is then defined by its coedges' p-curves).
  - `start`, `end`: vertex rows, or both -1 (a curve-bounded surface's boundary segment, which the curve bounds itself); a closed edge (a full circle) has `start == end`. One without the other is warned of.
  - `sameSense`: whether start to end runs with the curve's direction (as Part 42 orients it: a trimmed curve's own sense included).
  - `range`: the curve's parameters at start and at end (in that order, so decreasing where `sameSense` is false), `NaN` both where the source doesn't give them. STEP never does: its edges are bounded by vertices only. `edgeParams(d, e, evaluator)` derives a range from the vertices by projection, handling closed and periodic curves; a backend needs one before it can sample an edge.
  - `tolerance`: how far the edge's curve may be from the true boundary (`NaN`: none given).
  - An edge with neither a curve nor vertices must have uses, each with a p-curve (validation).
- **`coedge`** (edge, orientation, pcurve, range (2), id): an edge's use by one loop of one face.
  - `orientation` (`ORIENTATION`): `forward` (the loop runs the edge from start to end), `reversed` (end to start), `internal` (an edge inside the face, bounding nothing: a slit or a curve embedded in it), `external` (an edge outside the face, touching it). Internal and external uses needn't join their neighbours in the loop.
  - `pcurve`: a 2D curve in the face's surface's (u, v), or -1. Its parameter is the 3D curve's: a point at parameter $t$ on the p-curve maps through the surface onto the edge's curve at $t$ (Part 42's `SURFACE_CURVE`), so the edge's range applies to it. Usually absent on planes; often absent elsewhere (a backend must then compute p-curves by projecting the edge onto the surface).
  - `range`: the p-curve's parameters at the use's two ends, in the edge's start-to-end order, `NaN` if not given.
- **`loop`** (kind, bound, first, count, id): one boundary of a face. `kind` (`LOOP_KIND`):
  - `edge`: `count` coedges from `first`, in order round the loop as it runs, each ending where the next starts (where both vertices are known and both uses are forward or reversed: validation checks it), the last back to the first.
  - `vertex`: a single vertex (`first`; `count` 1): a loop degenerated to a point, as at a cone's apex or a sphere's pole bounding a face that reaches it.
  - `bound` (`BOUND`): `outer`, `inner` (a hole) or `unknown`. Sources mark at most one outer bound (Part 42 allows one; validation warns of more), and the one outer loop is the face's first; where a face has an outer bound the importer marks the others inner; where it has none, every bound is `unknown` and the consumer must find which loop is outer, if any (by containment in (u, v), or area).
  - A source's loop that runs against its listing (STEP's `FACE_BOUND.orientation` false) and its polygons (STEP's `POLY_LOOP`) are given to the builder as such and written as edge loops that run as listed ("The canonical model").
- **`face`** (surface, sameSense, firstLoop, loopCount, tolerance, id): a bounded region of a surface. `sameSense`: whether the face's normal is the surface's ($S_u \times S_v$) or its opposite. `loopCount` 0: no loops, the face is bounded by the surface's own extent (natural bounds: a whole sphere or torus, a closed B-spline surface, a rectangular trimmed surface; meaningless on an unbounded surface such as a plane).
- **`shell`** (kind, declared, first, count, id): faces used together, connected through shared edges, `count` face uses from `first` in `faceUse`. `kind` (`SHELL_KIND`), by topology: `closed` (every edge its faces bound with used exactly twice within it, once each way) or `open`; `declared` (`SHELL_DECLARED`): what the source said, `closed`, `open` or `faceSet` (STEP's `CONNECTED_FACE_SET`). Closed by topology says nothing of geometry: real shells have gaps, and faces whose normals disagree.
- **`faceUse`** (face): a face in a shell, used as it is (a source's reversed uses, STEP's `ORIENTED_FACE`, are baked into the faces). A face may appear in several shells (AP209 models share faces between solids).
- **`body`** (kind, declared, first, count, id): `count` members from `first` in `member`. `kind` (`BODY_KIND`): `solid` (shells: the outer first, then voids; validation warns of non-closed shells in a solid), `sheet` (shells: a surface model), `wire` (edges: a wireframe model); a sheet of one closed shell is a solid; `declared` the source's kind.
- **`member`** (ref): a body's shell (solids and sheets) or edge (wires). A source's shell used reversed (STEP's `ORIENTED_CLOSED_SHELL`, a void's usually) has its faces turned over: a void's faces face into the void.
- **`item`** (kind, ref, transform, id): the part's roots; see "Items".

### Orientation

How the flags combine; everything a backend needs to put each face on the right side and its loops the right way round.

- **An edge's direction** is from its start vertex to its end vertex. On its curve that is the curve's direction if `sameSense`, else against it.
- **A coedge's direction** (its direction of travel round its loop) is the edge's if `forward`, the opposite if `reversed`; loops run in their coedges' order.
- **A face's normal** is the surface's normal $S_u \times S_v$ if the face's `sameSense`, else its opposite, wherever it's used. In a solid, the normals point out of the material: outward on the outer shell, into the void on a void's shell.
- **Loops and sides (Part 42):** travelling a loop in its direction, with the face's normal pointing at the viewer, the face lies to the left: an outer loop runs counter-clockwise about the face's normal, holes clockwise. In (u, v), where $S_u \times S_v$ points at the viewer: the face lies to the left of each coedge's direction when the face's `sameSense` is true, to the right when it's false.
- **Seams:** an edge used twice in one loop of a face (once forward, once reversed) is a seam: the face's boundary along a closed surface's period line (a cylinder's $u = 0$). Each use has its own p-curve (one at $u = 0$, one at $u = 2\pi$ on a cylinder), the face lying to the left of each in (u, v) as above. Where the source gives the seam's two p-curves but they can't be told apart, the importer gives neither use one (`step-import`, with an info diagnostic). An example: `packages/cad-brep/test/models.ts`'s `seamCylinder` (two circles, a seam line used forward with $u = 2\pi$ and reversed with $u = 0$).
- **Real data breaks these rules.** Loops wound against Part 42's rule, faces whose `sameSense` disagrees with their shell, shells turned inside out: the corpus has all of them (the area oracle flags loops wound the wrong way, `orientation`, `packages/cad-scene/README.md`). A backend shouldn't trust loop direction alone to tell a face's inside on a closed surface; OCCT's healing reorients wires and faces. After meshing, the host turns over closed shells whose meshes are inside out (`tessellateScene`'s `orient`), so a backend may leave that to it.

### Poles, apexes and degenerate edges

- A face reaching a sphere's pole or a cone's apex has, in (u, v), a boundary segment along $v = \pm\pi/2$ (sphere) or the apex's $v$ (cone) that is a single point in space. Sources show it three ways: a **degenerate edge** (start and end at the pole, with a p-curve along the pole line: formats that have them), a **vertex loop** at the pole (STEP's `VERTEX_LOOP`), or nothing (the loop jumps along the pole line between two edges' ends, which in space is no jump). The builder leaves degenerate edges out of loops (a loop of nothing else a vertex loop at the pole: "The canonical model"), so a model has the last two: a backend must close the (u, v) boundary along the pole line itself where a loop jumps along it. OCCT's healing makes its own degenerate edges there (OCCT's analysis of a face fails with one built from a source's p-curve and range: `brep-model.md`, decision 25).
- A vertex loop on its own (the face's only loop) on a sphere or B-spline surface means the face is the surface's natural extent with the point marked (OCCT takes natural bounds); on a plane or torus it bounds nothing and OCCT leaves it out with a warning.
- `models.ts`'s `spheres` builds a whole sphere with no loops and a hemisphere bounded by its equator and a vertex loop at the pole.

### Edges without curves or vertices

- **No 3D curve** (`curve` -1): the edge exists only in parameter space (sources with 2D trims; IGES and JT). Its geometry is any of its coedges' p-curve mapped through that face's surface; validation requires every use to have a p-curve when there are also no vertices.
- **No vertices** (`start`, `end` -1): the boundary segments of a **curve-bounded face** (STEP's `CURVE_BOUNDED_SURFACE`: a surface with boundary curves rather than edge loops) where the builder couldn't join them ("The canonical model", rule 10). The importer makes a face on the basis surface with one loop per boundary, one edge per segment (its 3D curve and its p-curve where the source has them, `sameSense` true, the coedge `forward` or `reversed` by the segment's sense), segments in order; the builder joins them where it can; a consumer joins the rest by their end points (OCCT: `ShapeFix_Wire`). With STEP's `implicit_outer` every boundary is an inner loop and the surface's own extent is the outer bound; otherwise the outer boundary is marked `outer`. The edges carry the segments' ids, so a backend that keeps them can name every boundary segment.

### Tolerances and gaps

The model keeps the source's coordinates: vertices are not projected onto their curves, nor curves trimmed to their vertices. Over the corpus, vertices sit off their edges' curves and loops fail to close by up to the part's uncertainty and sometimes more; p-curves map onto their 3D curves only within some distance; edges' curves stop short of or run past their vertices. A backend must tolerate it: OCCT's builder raises each vertex's tolerance to its distance from its edges' curves before healing, and its healing then fixes the rest. The part's uncertainty (`part.uncertainty`, in millimetres) is the scale to work at; where absent, a backend picks its own (OCCT's builder takes its STEP reader's default precision, `DESTEP_Parameters().ReadPrecisionVal`).

## Items

The `item` table is what the part contains, in the model's one coordinate system; each row is drawn (and meshed) once:

- **`body`**: a solid, sheet or wire body (`ref`: a body row). A wire body's edges are wireframe curves.
- **`curve`**: a loose 3D curve (a geometric set's or wireframe's element), drawn over its natural range: unbounded curves (lines, hyperbolas, parabolas and offsets of them) can't be drawn and are left out by OCCT with a warning. A composite curve is drawn as its segments, each with the composite's id.
- **`surface`**: a loose bounded surface (a geometric set's), as a face over its natural bounds; unbounded ones can't be drawn.
- **`face`**: a face in no shell (a geometric set's `FACE_SURFACE` or `CURVE_BOUNDED_SURFACE`).
- **`point`**: a loose point; `ref` is the offset of its 3 reals in `pool.itemReal`.
- **No transforms or instances** (`brep-model.md`, decisions 28 and 35): a source's are baked into copies of the rows. The builder takes them as input: an item with a `transform` (12 numbers, column-major: the $x$, $y$, $z$ columns, then the translation) or of kind `instance` (another item, added before it, drawn again at its transform; nested ones compose, the inner first), and `finish` bakes each into the rows it reaches ("Transforms"): rows draws at one transform reach are shared (two items sharing an edge keep sharing it), a row drawn at one transform keeps its id, and every copy of a row reached at several gets a fresh id, from the builder's `firstFreshId` (default: one above the largest id given). A transform that isn't a similarity (a non-uniform scale, a shear) leaves its item out with an error; rows no item reaches are left out. No importer makes them today (STEP's mapped items are placed by the scene); the builder has them for sources that instance within a part (OCCT BREP's located shapes). `transformBrep(d, transform)` bakes a whole model at a transform (the scene's stretched copies of a part).
- **`copy`** (id, source, first, count): each fresh id, the source id it copies, and the instances it came through (their ids, outermost first, `count` from `first` in `pool.copyPath`): decision 29's table, by which consumers reach a copy's file ids.
- Items in parts that have face or surface items (geometric sets) are surface models without a solid's guarantees: OCCT's builder turns off healing's natural-bounds fix for them, as OCCT's STEP reader does.

## What real data looks like

From the corpus (517 STEP files, 3,258 parts; `brep-model.md`, "Coverage"): faces on planes, cylinders, cones, spheres, tori (a few degenerate), B-splines (plain, rational, quasi-uniform), extrusions, revolutions, rectangular trims and curve-bounded surfaces; edge curves lines, circles, ellipses, hyperbolas, parabolas, B-splines, polylines, trimmed curves, and edges with p-curves only; p-curves as 2D lines, B-splines and trimmed curves; loose curves (composites among them) and points; solids, voids, sheets, wire bodies, faceted B-reps with poly loops. Not in the corpus but in the format: offset curves and surfaces, Bezier and uniform B-splines, swept surfaces, oriented faces and shells in use, internal and external coedges, per-entity tolerances. Points a backend will meet:

- Edge ranges are absent in every STEP model; p-curves are absent on planes and on many other faces.
- Seams with one p-curve or none; seams whose two p-curves coincide (CATIA writes an edge between two faces on one closed surface so).
- Closed B-spline curves and surfaces whose seam a kernel must recognize (closed but not periodic in form).
- Loops with no outer bound marked; faces with several outer bounds.
- Faces of no area, edges shorter than the uncertainty, vertices off their curves.
- A few parts that defeat OCCT entirely (`bug24024_slow_import.stp` #76247 runs out of WebAssembly's memory at the medium profile).

## Implementing a tessellation backend

### The contract

A backend implements `cad-scene`'s `Tessellator` (`packages/cad-scene/src/tessellator.ts`): `info` (name, version, license, `formats` including `'cad-brep'`, and whether it supports face ids, edges and curves), `init`, `tessellate(request)`, `dispose`, optionally `memoryBytes` and `timeoutMs`. One request is one part:

- **Request:** `format: 'cad-brep'`, `data` (the model's bytes: `openBrep(data)` reads them; copy if you keep them), `origin` (subtract it from every position in double precision before converting to `Float32`), `linearDeflection` (maximum distance between mesh and surface) and `angularDeflection` (radians, maximum angle between adjacent normals), the distance in millimetres as the model is; `edges` (also return the faces' edges as polylines), `measures` (also return each face's area, perimeter and soundness on the exact geometry, if the backend can).
- **Result:** `positions` (minus origin) and `indices`, optional `normals`; `faces`: index ranges that partition `indices`, each with `entityId` the face row's id (null where it has none; a face split into pieces may have several ranges); `edges` and `edgePositions` when asked (each edge's id or null, its kind: `shared`, `seam`, `free` or `degenerate`, and for shared edges the largest dihedral angle along it; points on mesh vertices); `curves` and `curvePositions` for wireframe curves (curve items and wire bodies' edges: edges in no face) with their ids; `points` and `pointIds` for loose points (point items: vertices in no edge); `measures` if asked, and with them `oracle: oracleMeasures(data)` (cad-scene's area oracle, which the fallback judges meshes by); `outlines` for faces that produced no triangles, if the backend can; `diagnostics` (warnings for what it left out; errors for faces that failed to mesh, for model edges along which its faces' meshes don't meet (`openEdgesDiagnostic(data, result)` gives the error every backend gives, from the model and the result's mesh and edges, so compute the edges even when they weren't asked for), and for a part it couldn't build or mesh, which returns no triangles: cad-scene's `failedPart`). Problems in the model are diagnostics, never throws; throw only for caller bugs (a format the backend doesn't take).
- **What the host does** (`tessellateScene`, `packages/cad-scene/src/tessellate.ts`): sends each part (with the deflections asked for: the model's millimetres are theirs), caches results by the model's bytes and the backend's version (so `info.version` must change whenever output could), joins faces along the model edges where only their points differ (`joinEdges`; it asks for edges to do so), drops degenerate triangles, turns over inside-out closed shells, judges each face's triangles against its measures (`faceFailures`; a face several shells use against its area times its uses, since a backend meshes it once in each under its one id) and draws outlines from the model (`faceOutlines`) for faces and parts that fail. A pool (`tess-workers`) runs backends in workers with a timeout.

### What a backend must handle

For each face: its surface (every kind above, or the face dropped with a warning naming the kind), its loops (edge and vertex, `bound` unknown included, no loops), each coedge with or without a p-curve and a range, edges with or without a 3D curve or vertices, seams, poles (where a loop jumps along a pole line), the orientation rules, and the tolerances of real data. In practice, per face:

1. Evaluate the surface (`surfaceEvaluator`'s definitions) and, for each coedge, get the boundary in (u, v): the p-curve where given (over the coedge's range, else the edge's range), else the 3D edge (its range from `edgeParams` if absent) projected onto the surface (`params` for elementary surfaces, nearest-point search otherwise: `nearestParams`). Handle periodic coordinates: on a cylinder, a p-curve may cross $u = 2\pi$; keep the boundary continuous across the period, and use seams' two p-curves for the two sides.
2. Close the loop in (u, v): join consecutive coedges' ends within tolerance, add the pole line where a loop jumps along one, and orient each loop by the rules above (or by its area in (u, v) where the data is wrong).
3. Triangulate the region in (u, v) and refine until the deflections hold in space; shared edges must be sampled identically by both faces (sample each edge once, in space, and map the samples into each face's (u, v)), so the mesh is watertight where the B-rep is.
4. Emit triangles wound so their normals point along the face's normal (surface normal times `sameSense`: every use is forward; the host's orientation passes turn over solids' shells the source gives facing into the material, and inside-out closed shells).

A kernel with its own B-rep (as OCCT) instead builds its shapes from the rows and lets its own healing and mesher do this; `occt_build.cpp` shows one complete mapping.

### Checking a new backend

- Unit tests on `packages/cad-brep/test/models.ts`'s models (a cube, a box with a void, the seam cylinder, the spheres) and every curve and surface kind.
- Over the corpus, against OCCT face by face, as `corpus_checks/native_route.ts` compares OCCT's two routes (ids, triangles, areas, orientation, edge points on the other's mesh); and against the area oracle (`corpus_checks/area_oracle.ts`: exact face areas on elementary surfaces by Green's theorem in (u, v), independent of any backend).
- Planted bugs (a semi-angle converted twice, a surface nudged, a face turned over) that the comparison must see.

## Creating and editing models

### The API

- **`BrepBuilder`** (`packages/cad-brep/src/builder.ts`): `new BrepBuilder({ uncertainty? })` (millimetres), then `addCurve`, `addSurface`, `addVertex`, `addEdge`, `addFace` (a face with its loops and their coedges inline), `addShell`, `addBody`, `addItem`, each taking a row as the plain object of `types.ts` and returning its row index; `finish()` gives the `BrepData` (deterministic; the builder can go on after it). It throws on what would make the buffer unreadable (a reference to a row not added yet, wrong dimensions, missing values): those are the caller's bugs. Values a source can get wrong (radii, knot vectors, loops that don't join) it accepts; `validateBrep` reports them.
- **`decode`** (`decode.curve(d, i)`, `decode.face(d, i)`, ...): rows back as the objects the builder took, so `builder.addX(decode.x(d, i))` copies a row (references then need remapping if rows move).
- **`brepToJson` / `brepFromJson`**: every row as JSON and back, for tests and debugging (not an exchange format).
- **`validateBrep(d)`**: the format's rules and Part 42's value constraints as diagnostics (errors and warnings, at most `MAX_DIAGNOSTICS`): references and pool ranges, ownership of every range, placements orthonormal, directions of unit length, positive radii and magnitudes, cone semi-angles in $(0, \pi/2)$ in absolute value, torus degeneracy, knot vectors fitting their poles and degrees, positive weights, trims given, loops joined, at most one outer bound, solids' shells closed, transforms non-singular, duplicate source ids. It doesn't evaluate: vertices on curves and p-curves on their edges are checked by `corpus_checks/brep_geometry.ts`, not here.

### Building a model

Add rows in dependency order: curves (a curve before any curve that refers to it), surfaces (after their curves and basis surfaces), vertices, edges, faces (each with its loops and coedges), shells, bodies, items (an instance after the item it places). Then:

- **Keep the rules:** Part 42's parameterizations, radians, millimetres, complete orthonormal placements, unit directions; knots explicit and distinct with multiplicities; orientation as above (an outer loop counter-clockwise about the face's normal, holes clockwise; closed shells' normals outward); shared edges shared (one edge row used by both faces, once each way), not duplicated.
- **Give what you know:** edge ranges, p-curves and tolerances where the creator has them exactly (a modeller usually does); a consumer then needn't derive them. Leave them `NaN` or absent rather than guessing.
- **Ids:** face, edge and vertex ids unique within the part. Keep source ids on rows that survive an edit (meshes, colours, measures and picks are keyed by face id, edge polylines and wireframe curves by edge id); give new rows new ids (above the part's largest, as the STEP writer numbers new entities), or none (`NaN`: such faces mesh but can't be coloured, measured or picked by id).
- **Validate** the result (`validateBrep`) and treat errors as bugs.

`packages/cad-brep/test/models.ts` builds a box shell (8 vertices, 12 line edges with ranges, 6 plane faces with outer loops counter-clockwise from outside, one closed shell), a solid with a void (its shell given as a member with `sense` false, its faces turned over by the builder), the seam cylinder and the spheres: the patterns to copy (`canonical.test.ts` has each of the builder's normalizations).

### Editing a part in a scene

A model can't be changed in place. To edit: decode the rows, change them, build a new buffer with `BrepBuilder` (remapping row references where rows are added or removed; geometry must still come before what refers to it), validate it, then update the part:

- `part.brep.model` the new buffer; `part.brep.vertexBox` recomputed from the vertices; `part.brep.outline` rebuilt over the new model (a closure over `faceOutlines`; build it in a function that holds nothing else large, see `CLAUDE.md`, "What keeps a large object").
- The part's tessellated levels (`lods` with `from: 'tessellated'`) and `measures` are stale: drop them and mesh the part again (`tessellateScene` with `parts`). The mesh cache keys on the model's bytes, so it can't return stale meshes.
- `faceMaterials` and anything else keyed by face or edge id (the viewer's overrides, edge picks) follow the ids: keep ids stable across edits, and drop entries for faces and edges that are gone.
- `part.closed` (whether the faces bound solids) if the edit changes it; `part.origin` if the geometry moved far.
- Exporters (`step-export` writes Part 42 entities from the model) and backends read the new model as they read an imported one; nothing refers to the source file.

A creator making a part from nothing does the same with a new `Part`: a name, an `origin` near the geometry, `brep` with the model, and empty `lods` for `tessellateScene` to fill. `Brep.format` names an import format today (`'step'`, `'iges'`, `'brep'`); a model made by an editor has none of its own yet (open).
