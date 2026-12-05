// stepconv: STEP (Part 21, or gzipped .stpZ) to a tessellated format, or to STEP again. See the package's README.md
// and each output format's package README.
//
//   import (step-import) -> heal the parts' models (cad-heal, --heal: in the pool's workers, or one without a backend
//   when nothing is meshed) -> tessellate each part (a backend, in a tess-workers pool unless --workers 0, cached with
//   tess-cache when --cache names a directory; a fallback backend, its own pool and cache, for the parts the first
//   fails: cad-scene's FallbackTessellator, its results tidied in the first's pool) -> the export view (cad-scene)
//   -> an exporter, chosen by the output's extension or --format. STEP output writes the exact geometry, so nothing
//   is meshed unless --step-meshes asks for B-rep parts' meshes beside it. A summary and the diagnostics go to
//   standard error.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable, type Writable } from 'node:stream';
import { parseArgs } from 'node:util';
import { DEFAULT_MESH_PROFILE, describeTarget, edgeAngle, exportView, FallbackTessellator,
  MESH_PROFILE_NAMES, MESH_PROFILES, meshDeflections, meshProfileOf, partInstances, LENGTH_UNITS, poolTidier,
  TARGET_NAMES, TARGETS, targetTimeoutMs,
  tessellateScene, type Deflections, type Diagnostic, type ExportView, type LengthUnitName,
  type Scene, type TargetName, type Tessellator } from '@ncotb/cad-scene';
import { threemf } from '@ncotb/3mf-export';
import { glb, gltfJson, type Compression, type GltfOptions } from '@ncotb/gltf-export';
import { threejsChunks } from '@ncotb/threejs-export';
import { fixesNamed, HEAL_BY_DEFAULT, HEAL_FIXES, type HealFix, type HealSceneOptions, PCURVE_FIT_TOLERANCE,
  poolHealer } from '@ncotb/cad-heal';
import { healImported, importStep } from '@ncotb/step-import';
import { KEEP_FAILING, MAX_MIN_ANGLE_DEGREES } from '@ncotb/tess-kerne/options';
import { readStep } from '@ncotb/step-parser';
import { CachedTessellator, FileStore, DEFAULT_FILE_BYTES } from '@ncotb/tess-cache';
import { DEFAULT_TIMEOUT_MS, WorkerTessellator } from '@ncotb/tess-workers';
import { exportStep, StepTessellator, type StepSchema } from '@ncotb/step-export';
import type { Io } from './step2json.ts';

interface Format {
  extensions: string[];
  description: string;
  /** Needs a file beside the output (so can't write standard output), unless --gltf-embed. */
  sidecar?: string;
  /** Takes the --gltf-* options. */
  gltf?: boolean;
  /** Takes the --3mf-* options; has no lines (no --with-edges, --with-curves, --unlit-lines), no double-sided faces. */
  threemf?: boolean;
  /** STEP: the exact geometry, so meshed only with --step-meshes; takes the --step-* options, not the mesh ones. */
  step?: boolean;
  /** The target its meshes are judged by unless --target says otherwise (cad-scene's README); absent: none. */
  target?: TargetName;
  write(scene: Scene, view: ExportView, opts: FormatOptions): Promise<Written> | Written;
}

interface FormatOptions {
  name: string;
  doubleSided: boolean;
  keepHidden: boolean;
  /** The sidecar's file name, beside the output, for formats with one; empty: embedded. */
  sidecar: string;
  unlitLines: boolean;
  colorgroup: boolean;
  assembly: boolean;
  surfaces: boolean;
  extras: boolean;
  compression: Compression;
  dracoBits: number;
  instancing: boolean;
  keepEmpty: boolean;
  stepSchema: StepSchema;
  stepMeshes: boolean;
  /** Millimetres per unit written; absent: the format's default. */
  unit?: number;
}

interface Written {
  chunks: Iterable<string | Uint8Array>;
  /** The sidecar's contents, for formats with one. */
  sidecar?: Uint8Array;
  /** Complete once `chunks` has been read through. */
  diagnostics?: Diagnostic[];
}

const FORMATS: Record<string, Format> = {
  threejs: {
    extensions: ['.json'],
    description: 'three.js JSON Object Scene format 4 (THREE.ObjectLoader)',
    target: 'rendering',
    write: (scene, view, o) => ({ chunks: threejsChunks(scene, view, { name: o.name, doubleSided: o.doubleSided,
      extras: o.extras, keepEmpty: o.keepEmpty, ...(o.unit !== undefined ? { unit: o.unit } : {}) }) }),
  },
  glb: {
    extensions: ['.glb'],
    description: 'glTF 2.0, binary',
    gltf: true,
    target: 'rendering',
    write: async (scene, view, o) => {
      const r = await glb(scene, view, gltfOptions(o));
      return { chunks: [r.bytes], diagnostics: r.diagnostics };
    },
  },
  gltf: {
    extensions: ['.gltf'],
    description: 'glTF 2.0, JSON with its buffer in a .bin beside it (or embedded: --gltf-embed)',
    sidecar: '.bin',
    gltf: true,
    target: 'rendering',
    write: async (scene, view, o) => {
      const r = await gltfJson(scene, view, o.sidecar || undefined, gltfOptions(o));
      return { chunks: [r.json], sidecar: r.bin, diagnostics: r.diagnostics };
    },
  },
  step: {
    extensions: ['.stp', '.step'],
    description: 'STEP AP242 (AP214: --step-schema), exact geometry; parts without it tessellated',
    step: true,
    write: (scene, _view, o) => {
      const x = exportStep(scene, { name: o.name, schema: o.stepSchema, meshes: o.stepMeshes,
        ...(o.unit !== undefined ? { unit: o.unit } : {}) });
      return { chunks: x.chunks, diagnostics: x.diagnostics };
    },
  },
  '3mf': {
    extensions: ['.3mf'],
    description: '3MF core, closed meshes (an item per placed part; colours as basematerials)',
    threemf: true,
    target: 'manufacturing',
    write: (scene, view, o) => {
      const r = threemf(scene, view, {
        name: o.name, colors: o.colorgroup ? 'colorgroup' : 'basematerials', build: o.assembly ? 'assembly' : 'parts',
        nonManifold: o.surfaces ? 'surface' : 'omit', hidden: o.keepHidden ? 'keep' : 'omit', extras: o.extras,
        ...(o.unit !== undefined ? { unit: o.unit } : {}),
      });
      return { chunks: r.chunks, diagnostics: r.diagnostics };
    },
  },
};

function gltfOptions(o: FormatOptions): GltfOptions {
  return { name: o.name, doubleSided: o.doubleSided, hidden: o.keepHidden ? 'extension' : 'omit',
    unlitLines: o.unlitLines, extras: o.extras, compression: o.compression, dracoPositionBits: o.dracoBits,
    instancing: o.instancing, keepEmpty: o.keepEmpty, ...(o.unit !== undefined ? { unit: o.unit } : {}) };
}

const BACKENDS: Record<string, { module: string; export: string }> = {
  occt: { module: '@ncotb/kerne-occt', export: 'OcctTessellator' },
  smlib: { module: '@ncotb/kerne-smlib', export: 'SmlibTessellator' },
  kerne: { module: '@ncotb/tess-kerne', export: 'KerneTessellator' },
};

/** A backend made here (--workers 0) given its init options, as a pool's workers give them. */
class WithOptions implements Tessellator {
  private readonly inner: Tessellator;
  private readonly options: Record<string, unknown>;
  constructor(inner: Tessellator, options: Record<string, unknown>) {
    this.inner = inner;
    this.options = options;
  }
  get info() { return this.inner.info; }
  init() { return this.inner.init(this.options); }
  tessellate(...a: Parameters<Tessellator['tessellate']>) { return this.inner.tessellate(...a); }
  dispose() { this.inner.dispose(); }
}


const defaultWorkers = () => Math.max(1, os.availableParallelism() - 1);
const degrees = (rad: number) => (rad * 180) / Math.PI;
/** Deflections as the summary and the usage show them: millimetres, and degrees to at most 2 decimals. */
const describe = (d: Deflections) => `${d.linearDeflection} mm, ${+degrees(d.angularDeflection).toFixed(2)} deg, `
  + `edges ${+degrees(edgeAngle(d)).toFixed(2)} deg`;

const FORMAT_LINES = Object.entries(FORMATS)
  .map(([k, f]) => `  ${k.padEnd(10)} ${f.extensions.join(', ').padEnd(12)} ${f.description}`).join('\n');
const PROFILE_LINES = MESH_PROFILE_NAMES.map((n) => `${' '.repeat(29)}${n.padEnd(8)}${describe(MESH_PROFILES[n])}`)
  .join('\n');

const USAGE = `Usage: stepconv [options] <file.stp | file.stpZ | -> -o <output>

Converts a STEP file to a tessellated format, or to STEP again, chosen by the output's extension or --format. '-'
reads standard input; '-o -' writes standard output (with --format).

Formats:
${FORMAT_LINES}

Options:
  -o, --output <file>      the output file
  -f, --format <format>    the output format, whatever the extension
  -b, --backend <name>     kerne (our own tessellator, tess-kerne; the default), occt or smlib
      --fallback <name>    the backend for parts the first fails (faces without triangles or wrong by their
                           measures, open edges, errors): occt, smlib, kerne or none (default smlib, kerne for
                           smlib); the part keeps the better mesh (a face missing worst)
      --min-angle <deg>    kerne: the smallest angle its refinement aims for in the triangles, in degrees, 0 to
                           ${MAX_MIN_ANGLE_DEGREES} (default its own, 10; 0 none)
      --keep-failing       kerne, for debugging: keep the faces it would fail for their mesh (past the deflection,
                           at the point cap, triangles turned against the surface) as meshed, so they're seen and no
                           fallback meshes them; not with --cache
      --coarse, --medium, --fine
                           the meshing profile (default ${DEFAULT_MESH_PROFILE}), with its deflections:
${PROFILE_LINES}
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
                           exactly as imported (default: ${HEAL_BY_DEFAULT ? 'healed' : 'as imported'}); what healing changed is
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
                           than its edge's (default ${PCURVE_FIT_TOLERANCE}: as fine as the fine profile meshes)
  -j, --workers <n>        parts tessellated (and healed) at once, each in a worker (default ${defaultWorkers()}); 0: one at a time
                           on the main thread, without a timeout
      --timeout <s>        per part, in a worker (default ${DEFAULT_TIMEOUT_MS / 1000}; under the analysis target
                           ${TARGETS.analysis.limits!.timeoutMs! / 1000}); 0: none
      --cache <dir>        cache tessellations in this directory
      --cache-size <MB>    the cache's maximum size (default ${DEFAULT_FILE_BYTES / 2 ** 20})
      --strict             exit 3 if a part fails to tessellate or is excluded (the output is written all the
                           same)
      --target <name>      rendering, manufacturing, analysis or none: what the meshes are for (cad-scene's README):
                           the target's meshing limits asked of the backends, each face's mesh chosen between the
                           backend's and the fallback's by its levels, a face in error withheld and its part
                           failing the run, as does a mesh not a closed manifold under manufacturing and analysis:
                           exit 4, nothing written (default: 3MF manufacturing, glTF and three.js rendering, STEP
                           none)
      --exclude-failing    with a target, the parts failing it (a face in error, a mesh not a closed manifold
                           under manufacturing or analysis, or a part that failed to tessellate) left out and the
                           rest written, their errors still said
      --describe-target <name>
                           print the target's levels, each criterion's true limit, its meshing limits and when
                           the fallback is asked; exit
  -v, --verbose            the summary lists every error, warning and note, not the first 20 errors and warnings,
                           and says the time per part in a worker
  -q, --quiet              no summary on standard error
  -h, --help               show this help
`;

/**
 * Run stepconv with these arguments; returns the exit code: 0 success, 1 usage error, 2 failure (nothing written), 3
 * with --strict, parts that failed to tessellate or were excluded (--exclude-failing), 4 parts failing the target
 * (nothing written).
 */
/**
 * The scene of a STEP file, the file dropped. In a function of its own: a local of stepconv's, though dead, stays in
 * its suspended frame's registers across the awaits that follow, keeping the file (bytes and index) for the whole run.
 */
async function importScene(source: Parameters<typeof readStep>[0]): Promise<Scene> {
  return (await importStep(await readStep(source), { heal: { heal: false } })).scene;
}

/** --heal-on's or --heal-off's fixes (an alias, cad-heal's FIX_ALIASES, as its fixes), or the usage error. */
function fixList(flag: string, text: string | undefined): HealFix[] | string {
  if (text === undefined) return [];
  const names = text.split(',').map((s) => s.trim()).filter(Boolean);
  const bad = names.find((n) => !fixesNamed(n).length);
  if (bad !== undefined || !names.length) return `--${flag} takes fixes from ${HEAL_FIXES.join(', ')}, not `
    + `'${bad ?? text}'`;
  return [...new Set(names.flatMap((n) => fixesNamed(n)))];
}

export async function stepconv(argv: string[], io: Io): Promise<number> {
  let args;
  try {
    args = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        output: { type: 'string', short: 'o' },
        format: { type: 'string', short: 'f' },
        backend: { type: 'string', short: 'b', default: 'kerne' },
        fallback: { type: 'string' },
        'min-angle': { type: 'string' },
        'keep-failing': { type: 'boolean', default: false },
        coarse: { type: 'boolean', default: false },
        medium: { type: 'boolean', default: false },
        fine: { type: 'boolean', default: false },
        deflection: { type: 'string', short: 'd' },
        'angular-deflection': { type: 'string' },
        'edge-angular-deflection': { type: 'string' },
        'with-edges': { type: 'boolean', default: false },
        'with-curves': { type: 'boolean', default: false },
        'unlit-lines': { type: 'boolean', default: false },
        'double-sided': { type: 'boolean', default: false },
        'keep-hidden': { type: 'boolean', default: false },
        'keep-empty': { type: 'boolean', default: false },
        extras: { type: 'boolean', default: false },
        'gltf-compression': { type: 'string' },
        'gltf-draco-bits': { type: 'string' },
        'gltf-embed': { type: 'boolean', default: false },
        'gltf-instancing': { type: 'boolean', default: false },
        '3mf-colorgroup': { type: 'boolean', default: false },
        '3mf-assembly': { type: 'boolean', default: false },
        '3mf-surfaces': { type: 'boolean', default: false },
        'step-schema': { type: 'string' },
        'step-meshes': { type: 'boolean', default: false },
        heal: { type: 'boolean', default: false },
        'no-heal': { type: 'boolean', default: false },
        'heal-on': { type: 'string' },
        'heal-off': { type: 'string' },
        'heal-fit': { type: 'string' },
        unit: { type: 'string' },
        workers: { type: 'string', short: 'j' },
        timeout: { type: 'string' },
        cache: { type: 'string' },
        'cache-size': { type: 'string' },
        strict: { type: 'boolean', default: false },
        target: { type: 'string' },
        'exclude-failing': { type: 'boolean', default: false },
        'describe-target': { type: 'string' },
        verbose: { type: 'boolean', short: 'v', default: false },
        quiet: { type: 'boolean', short: 'q', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
  } catch (e) {
    io.stderr.write(`stepconv: ${(e as Error).message}\n\n${USAGE}`);
    return 1;
  }
  const o = args.values;
  if (o.help) { io.stdout.write(USAGE); return 0; }
  const usage = (msg: string) => { io.stderr.write(`stepconv: ${msg}\n\n${USAGE}`); return 1; };
  const isTarget = (x: string | undefined): x is TargetName => TARGET_NAMES.includes(x as TargetName);
  if (o['describe-target'] !== undefined) {
    if (!isTarget(o['describe-target'])) return usage(`--describe-target takes ${TARGET_NAMES.join(', ')}`);
    io.stdout.write(describeTarget(TARGETS[o['describe-target']]));
    return 0;
  }
  if (o.target !== undefined && o.target !== 'none' && !isTarget(o.target)) return usage(
    `--target takes ${TARGET_NAMES.join(', ')} or none`);
  if (args.positionals.length !== 1) return usage('expected one input file');
  if (o.output === undefined) return usage('expected an output file (-o)');
  let formatName = o.format;
  if (formatName === undefined) {
    if (o.output === '-') return usage('writing standard output needs --format');
    const ext = path.extname(o.output).toLowerCase();
    formatName = Object.keys(FORMATS).find((k) => FORMATS[k]!.extensions.includes(ext));
    if (!formatName) return usage(`can't tell the format from '${ext || o.output}'; use --format`);
  }
  const format = FORMATS[formatName];
  if (!format) return usage(`unknown format '${formatName}'`);
  const targetName = o.target === 'none' ? undefined : (o.target as TargetName | undefined) ?? format.target;
  const target = targetName === undefined ? undefined : TARGETS[targetName];
  if (o['exclude-failing'] && !target) return usage('--exclude-failing needs a target (--target)');
  const gltfGiven = (['gltf-embed', 'gltf-compression', 'gltf-draco-bits', 'gltf-instancing'] as const).find(
    (f) => o[f] !== undefined && o[f] !== false);
  if (gltfGiven && !format.gltf) return usage(`--${gltfGiven} applies to glb and gltf output`);
  const compression = (o['gltf-compression'] ?? 'draco') as Compression;
  if (!['draco', 'meshopt', 'none'].includes(compression)) return usage(
    `--gltf-compression must be draco, meshopt or none, not '${compression}'`);
  if (o['gltf-draco-bits'] !== undefined && compression !== 'draco') return usage(
    '--gltf-draco-bits applies to Draco compression');
  const dracoBits = Number(o['gltf-draco-bits'] ?? 14);
  if (!(Number.isInteger(dracoBits) && dracoBits >= 1 && dracoBits <= 30)) return usage(
    '--gltf-draco-bits must be a whole number from 1 to 30');
  const threemfGiven = (['3mf-colorgroup', '3mf-assembly', '3mf-surfaces'] as const).find((f) => o[f]);
  if (threemfGiven && !format.threemf) return usage(`--${threemfGiven} applies to 3mf output`);
  const notThreemf = (['with-edges', 'with-curves', 'unlit-lines', 'double-sided', 'keep-empty'] as const).find(
    (f) => o[f]);
  if (notThreemf && format.threemf) return usage(`--${notThreemf} doesn't apply to 3mf output`);
  if (o['gltf-embed'] && !format.sidecar) return usage('--gltf-embed applies to gltf output (GLB holds its buffer)');
  const stepGiven = (['step-schema', 'step-meshes'] as const).find((f) => o[f] !== undefined && o[f] !== false);
  if (stepGiven && !format.step) return usage(`--${stepGiven} applies to step output`);
  const meshOnly = ['with-edges', 'with-curves', 'unlit-lines', 'double-sided', 'keep-hidden', 'keep-empty',
    'extras'] as const;
  const notStep = meshOnly.find((f) => o[f]);
  if (notStep && format.step) return usage(`--${notStep} doesn't apply to step output`);
  const stepSchema = (o['step-schema'] ?? 'ap242') as StepSchema;
  if (!['ap242', 'ap214'].includes(stepSchema)) return usage(
    `--step-schema must be ap242 or ap214, not '${stepSchema}'`);
  if (o['step-meshes'] && stepSchema === 'ap214') return usage('--step-meshes needs ap242 (AP214 has no tessellated '
    + 'geometry)');
  const unitName = o.unit;
  if (unitName !== undefined && !Object.hasOwn(LENGTH_UNITS, unitName)) return usage(
    `--unit must be one of ${Object.keys(LENGTH_UNITS).join(', ')}, not '${unitName}'`);
  const unit = unitName === undefined ? undefined : LENGTH_UNITS[unitName as LengthUnitName];
  // Whether parts are meshed: always, but for STEP without --step-meshes.
  const meshing = !format.step || o['step-meshes'];
  if (target && !meshing) return usage('--target applies to meshes: STEP output meshes nothing without --step-meshes');
  const embed = o['gltf-embed'];
  if (format.sidecar && !embed && o.output === '-') return usage(
    `${formatName} writes a ${format.sidecar} file beside the output, so not to standard output`);
  const backend = BACKENDS[o.backend];
  if (!backend) return usage(`unknown backend '${o.backend}'`);
  const fallbackName = o.fallback ?? (o.backend === 'smlib' ? 'kerne' : 'smlib');
  const fallback = fallbackName === 'none' ? undefined : BACKENDS[fallbackName];
  if (fallbackName !== 'none' && !fallback) return usage(`unknown fallback backend '${fallbackName}'`);
  if (fallbackName === o.backend) {
    return usage(`the fallback backend can't be the backend (${o.backend}); none for none`);
  }
  let bad: string | undefined;
  const number = (name: string, text: string | undefined, fallback: number, positive: boolean) => {
    const v = text === undefined ? fallback : Number(text);
    if (!(Number.isFinite(v) && (
      positive ? v > 0 : v >= 0))) bad ??= `--${name} must be a ${positive ? 'positive' : 'non-negative'} number`;
    return v;
  };
  // A profile's values, each replaced by --deflection, --angular-deflection or --edge-angular-deflection if given
  // (meshDeflections: each independently, so --angular-deflection alone keeps the profile's edges' angle).
  const named = MESH_PROFILE_NAMES.filter((n) => o[n]);
  if (named.length > 1) bad ??= `${named.map((n) => `--${n}`).join(', ')}: one meshing profile at most`;
  const profile = MESH_PROFILES[named[0] ?? DEFAULT_MESH_PROFILE];
  const deflection = number('deflection', o.deflection, profile.linearDeflection, true);
  const angularText = o['angular-deflection'];
  const angularDegrees = number('angular-deflection', angularText, degrees(profile.angularDeflection), true);
  if (angularDegrees > 180) bad ??= '--angular-deflection must be at most 180 degrees';
  const edgeText = o['edge-angular-deflection'];
  const edgeDegrees = number('edge-angular-deflection', edgeText, degrees(profile.edgeAngularDeflection), true);
  if (edgeDegrees > 180) bad ??= '--edge-angular-deflection must be at most 180 degrees';
  const deflections = meshDeflections({ profile: named[0] ?? DEFAULT_MESH_PROFILE, linearDeflection: deflection,
    ...(angularText !== undefined ? { angularDeflection: (angularDegrees * Math.PI) / 180 } : {}),
    ...(edgeText !== undefined ? { edgeAngularDeflection: (edgeDegrees * Math.PI) / 180 } : {}) });
  const workers = number('workers', o.workers, defaultWorkers(), false);
  const minAngleText = o['min-angle'];
  const minAngleDegrees = number('min-angle', minAngleText, 0, false);
  if (minAngleDegrees > MAX_MIN_ANGLE_DEGREES) bad ??= `--min-angle must be at most ${MAX_MIN_ANGLE_DEGREES} degrees`;
  const minAngle = minAngleText === undefined ? undefined : (minAngleDegrees * Math.PI) / 180;
  const timeout = number('timeout', o.timeout, DEFAULT_TIMEOUT_MS / 1000, false);
  const cacheMb = number('cache-size', o['cache-size'], DEFAULT_FILE_BYTES / 2 ** 20, false);
  const healFit = number('heal-fit', o['heal-fit'], PCURVE_FIT_TOLERANCE, true);
  if (bad) return usage(bad);
  if (!Number.isInteger(workers)) return usage('--workers must be a whole number');
  if (o['cache-size'] !== undefined && o.cache === undefined) return usage('--cache-size needs --cache');
  const kerne = o.backend === 'kerne' || fallbackName === 'kerne';
  for (const f of ['min-angle', 'keep-failing'] as const) {
    if (o[f] !== undefined && o[f] !== false && !kerne) return usage(`--${f} applies to the kerne backend (-b or `
      + '--fallback)');
  }
  if (o['keep-failing'] && o.cache !== undefined) return usage('--keep-failing with --cache: its meshes aren\'t '
    + 'to be cached as normal ones');
  if (o.verbose && o.quiet) return usage('--verbose and --quiet together');
  if (o.heal && o['no-heal']) return usage('--heal and --no-heal together');
  const healOn = fixList('heal-on', o['heal-on']), healOff = fixList('heal-off', o['heal-off']);
  if (typeof healOn === 'string') return usage(healOn);
  if (typeof healOff === 'string') return usage(healOff);
  if (o['no-heal'] && (healOn.length || healOff.length || o['heal-fit'] !== undefined)) return usage(
    `--no-heal and --heal-${healOn.length ? 'on' : healOff.length ? 'off' : 'fit'} together`);
  const both = healOn.find((f) => healOff.includes(f));
  if (both) return usage(`${both} both in --heal-on and --heal-off`);
  const healing = !o['no-heal'] && (o.heal || healOn.length > 0 || healOff.length > 0 || o['heal-fit'] !== undefined
    || HEAL_BY_DEFAULT);
  const fixes = Object.fromEntries([...healOn.map((f) => [f, true]), ...healOff.map((f) => [f, false])]);

  const input = args.positionals[0]!;
  const name = input === '-' ? 'stdin' : path.basename(input).replace(/\.(stp|step|p21|stpz)$/i, '');
  const times = { import: 0, heal: 0, tessellate: 0, export: 0 };
  let t = performance.now();
  const lap = (k: keyof typeof times) => { const now = performance.now(); times[k] += now - t; t = now; };

  let scene: Scene;
  try {
    scene = await importScene(input === '-' ? (Readable.toWeb(io.stdin) as ReadableStream<Uint8Array>)
      : fs.readFileSync(input));
  } catch (e) {
    io.stderr.write(`stepconv: can't read ${input}: ${(e as Error).message}\n`);
    return 2;
  }
  lap('import');

  // The output is opened before the long part, so a bad path fails at once.
  let out: Writable;
  let outError: Error | undefined;
  try {
    out = o.output === '-' ? io.stdout : fs.createWriteStream(o.output, { fd: fs.openSync(o.output, 'w') });
  } catch (e) {
    io.stderr.write(`stepconv: can't write ${o.output}: ${(e as Error).message}\n`);
    return 2;
  }
  if (out !== io.stdout) out.on('error', (e: Error) => { outError = e; out.emit('drain'); });
  // The sidecar (glTF's .bin): beside the output, named after it.
  const sidecar = format.sidecar && !embed ? `${path.basename(o.output, path.extname(o.output))}${format.sidecar}` : '';
  const sidecarPath = path.join(path.dirname(o.output), sidecar);
  let sidecarWritten = false;
  // On a failure after this, no partial file is left (and nothing removed that this run didn't write).
  const abandon = () => {
    if (out === io.stdout) return;
    out.destroy();
    fs.rmSync(o.output!, { force: true });
    if (sidecarWritten) fs.rmSync(sidecarPath, { force: true });
  };

  let tess: Tessellator | undefined;
  // (A --timeout given is the user's, above or below the target's; else the target's, else the pool's default.)
  const timeoutMs = o.timeout !== undefined ? timeout * 1000 : targetTimeoutMs(target);
  // Each backend's cache, by its name; one store for both.
  const cached = new Map<string, CachedTessellator>();
  // The first backend's pool, which heals too, and tidies FallbackTessellator's results.
  let pool: WorkerTessellator | undefined;
  if (meshing) try {
    const store = o.cache === undefined ? undefined : new FileStore({ dir: o.cache, maxBytes: cacheMb * 2 ** 20 });
    const make = async (name: string, b: { module: string; export: string }): Promise<Tessellator> => {
      let t: Tessellator;
      const options = name === 'kerne' && o['keep-failing'] ? { ...KEEP_FAILING } : undefined;
      if (workers > 0) {
        t = new WorkerTessellator(
          { backend: { module: import.meta.resolve(b.module), export: b.export, ...(options ? { options } : {}) },
            workers, ...(timeoutMs === undefined ? {} : { timeoutMs }) });  // else the pool's default
        pool ??= t as WorkerTessellator;
      } else {
        const mod = (await import(b.module)) as Record<string, new () => Tessellator>;
        t = new mod[b.export]!();
        if (options) t = new WithOptions(t, options);
      }
      // (Every backend here takes models, which StepTessellator passes through, adding the open-edge error and the
      // oracle's areas; OCCT's STEP route would get them written as STEP. After the cache, which keys on the model.)
      t = new StepTessellator(t);
      if (store) {
        const c = new CachedTessellator(t, store);
        cached.set(name, c);
        t = c;
      }
      return t;
    };
    tess = await make(o.backend, backend);
    // (Results tidied in the primary's pool, so a large part's tidy doesn't hold up the others' dispatch.)
    if (fallback) {
      tess = new FallbackTessellator(tess, await make(fallbackName, fallback),
        pool ? { tidier: poolTidier(pool, import.meta.resolve('@ncotb/cad-scene')) } : {});
    }
    await tess.init();
  } catch (e) {
    io.stderr.write(`stepconv: can't start the ${o.backend}${fallback ? ` or ${fallbackName}` : ''} backend: `
      + `${(e as Error).message}\n`);
    abandon();
    return 2;
  }

  const progress = !o.quiet && (io.stderr as { isTTY?: boolean }).isTTY === true;
  lap('tessellate');
  if (healing) {
    // In the backend's pool, or (nothing meshed) one of its own; on this thread with --workers 0.
    const own = !pool && workers > 0 ? new WorkerTessellator({ workers }) : undefined;
    const healer = pool ?? own;
    try {
      await own?.init();
      const heal: HealSceneOptions = { heal: true, fixes, pcurveFitTolerance: healFit,
        ...(healer ? { concurrency: workers, healer: poolHealer(healer, import.meta.resolve('@ncotb/cad-heal')) }
          : {}) };
      await healImported(scene, { heal, onProgress: progress ? (p) => io.stderr.write(
        `\rhealing ${p.done}/${p.total}`) : undefined });
      if (progress) io.stderr.write('\r\x1b[K');
    } catch (e) {
      io.stderr.write(`stepconv: can't heal: ${(e as Error).message}\n`);
      tess?.dispose();
      abandon();
      return 2;
    } finally {
      own?.dispose();
    }
  }
  lap('heal');

  const diagnostics: Diagnostic[] = [...scene.diagnostics];
  let meshes = new Map<number, unknown>();
  if (tess) try {
    const r = await tessellateScene(scene, tess, {
      ...deflections, ...(minAngle !== undefined ? { minAngle } : {}), edges: o['with-edges'],
      concurrency: Math.max(1, workers), ...(target ? { target } : {}),
      onPart: progress ? (_p, _m, done, total) => io.stderr.write(`\rtessellating ${done}/${total}`) : undefined,
    });
    if (progress) io.stderr.write('\r\x1b[K');
    meshes = r.meshes;
    diagnostics.push(...r.diagnostics);
  } finally {
    tess.dispose();
  }
  lap('tessellate');

  // With a target, the parts failing it: a face withheld (in error under it), or no mesh. The run fails unless
  // --exclude-failing, which leaves them out of the view.
  const asked = minAngle ?? target?.meshing.minAngle;
  const wanted = { ...deflections, ...(asked !== undefined ? { minAngle: asked } : {}),
    ...(target ? { target: target.name } : {}), edges: o['with-edges'], curves: o['with-curves'] };
  const failing = target ? failingParts(scene, meshes, target.name, deflections, asked) : [];
  if (failing.length && !o['exclude-failing']) {
    const n = failing.length;
    diagnostics.unshift({ severity: 'error', message: `${n} ${n === 1 ? 'part fails' : 'parts fail'} the `
      + `${target!.name} target (a face in error, a mesh not a closed manifold where the target says so, or no mesh), `
      + `so nothing is written (--exclude-failing writes the rest): `
      + `${failing.slice(0, 10).map((i) => `#${scene.parts[i]!.sources[0]?.id ?? `part ${i}`}`).join(', ')}`
      + (n > 10 ? ', ...' : '') });
    abandon();
    // (The summary's placed parts and triangles those the output would have had.)
    if (!o.quiet) io.stderr.write(summary(scene, meshes.size, exportView(scene, wanted), diagnostics, times, 0,
      cached, deflections, o.verbose, healing, o['keep-failing'], pool?.timeoutMs));
    return 4;
  }
  for (const i of failing) scene.parts[i]!.lods = [];
  // Each part's level made at these deflections and target (the scene holds them, its parts' levels).
  const view = exportView(scene, wanted);
  let written = 0;
  try {
    const w = await format.write(scene, view, {
      name, doubleSided: o['double-sided'], keepHidden: o['keep-hidden'], sidecar, unlitLines: o['unlit-lines'],
      colorgroup: o['3mf-colorgroup'], assembly: o['3mf-assembly'], surfaces: o['3mf-surfaces'], extras: o.extras,
      compression, dracoBits, instancing: o['gltf-instancing'], keepEmpty: o['keep-empty'], stepSchema,
      stepMeshes: o['step-meshes'], ...(unit !== undefined ? { unit } : {}),
    });
    // (None when embedded, or when there's no buffer: a scene with nothing to draw.)
    if (sidecar && w.sidecar?.length) {
      fs.writeFileSync(sidecarPath, w.sidecar);
      sidecarWritten = true;
      written += w.sidecar.length;
    }
    for (const c of w.chunks) {
      written += typeof c === 'string' ? Buffer.byteLength(c) : c.length;
      if (!out.write(c)) await new Promise<void>((resolve) => out.once('drain', () => resolve()));
      if (outError) throw outError;
    }
    if (out !== io.stdout) await new Promise<void>((resolve) => out.end(() => resolve()));
    if (outError) throw outError;
    diagnostics.push(...(w.diagnostics ?? []));
  } catch (e) {
    io.stderr.write(`stepconv: can't write ${o.output}: ${(e as Error).message}\n`);
    abandon();
    return 2;
  }
  lap('export');

  if (!o.quiet) {
    io.stderr.write(summary(scene, meshing ? meshes.size : undefined, view, diagnostics, times, written, cached,
      deflections, o.verbose, healing, o['keep-failing'], pool?.timeoutMs));
  }
  const failed = scene.parts.filter((p, i) => p.brep && !meshes.has(i)).length + failing.filter((i) =>
    meshes.has(i)).length;
  return o.strict && failed ? 3 : 0;
}

/**
 * The brep parts failing the target named: meshed with a face withheld (Lod.withheld) at these deflections, smallest
 * angle and target, or, under a target whose (a) is an error (manufacturing, analysis), not a closed, oriented
 * manifold over its closed shells (Mesh.defectFaces); or not meshed at all; by index.
 */
export function failingParts(scene: Scene, meshes: ReadonlyMap<number, unknown>, target: string, d: Deflections,
  minAngle?: number): number[] {
  const out: number[] = [];
  const manifold = TARGETS[target as TargetName]?.levels.a.error !== undefined;
  scene.parts.forEach((part, i) => {
    if (!part.brep) return;
    if (!meshes.has(i)) { out.push(i); return; }
    const lod = part.lods.find((l) => l.from === 'tessellated' && l.target === target
      && l.linearDeflection === d.linearDeflection && l.angularDeflection === d.angularDeflection
      && l.edgeAngularDeflection === edgeAngle(d) && l.minAngle === minAngle);
    if (lod?.withheld?.length || (manifold && lod?.mesh.defectFaces?.length)) out.push(i);
  });
  return out;
}

/**
 * The run's summary; `meshed` undefined when nothing was (STEP output); `timeoutMs` the backend's pool's time per part
 * (--verbose says it; absent: no pool).
 */
function summary(scene: Scene, meshed: number | undefined, view: ExportView, diagnostics: readonly Diagnostic[],
  times: Record<string, number>, written: number, cached: ReadonlyMap<string, CachedTessellator>,
  deflections: Deflections, verbose: boolean, healed: boolean, keptFailing = false, timeoutMs?: number): string {
  const brep = scene.parts.filter((p) => p.brep).length;
  let placed = 0, triangles = 0;
  const walk = (n: ExportView['roots'][number]) => {
    for (const p of n.parts) { placed++; triangles += view.looks[p.look]!.indices.length / 3; }
    n.children.forEach(walk);
  };
  // (The scene's root parts too: a file of one part has nothing else.)
  walk({ parts: view.parts, children: view.roots } as unknown as ExportView['roots'][number]);
  const s = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
  let text: string;
  if (meshed === undefined) {
    text = `${scene.parts.length} parts (${brep} brep parts, not tessellated), ${[...partInstances(scene)].length} `
      + `placed; ${(written / 1e6).toFixed(1)} MB written\n`
      + `import ${s(times.import!)}, ${healed ? `healing ${s(times.heal!)}, ` : ''}export ${s(times.export!)}\n`;
  } else {
    text = `${scene.parts.length} parts (${meshed} of ${brep} brep parts tessellated), ${placed} placed; `
      + `${triangles} triangles; `
      + `${(written / 1e6).toFixed(1)} MB written\n`;
    const meshing = `${meshProfileOf(deflections) ?? 'custom'}: ${describe(deflections)}`;
    text += `import ${s(times.import!)}, ${healed ? `healing ${s(times.heal!)}, ` : ''}tessellation `
      + `${s(times.tessellate!)} (${meshing}), `
      + `export ${s(times.export!)}\n`;
  }
  for (const [name, t] of cached) {
    const c = t.stats();
    text += `cache${cached.size > 1 ? ` (${name})` : ''}: ${c.hits} hits (${c.failureHits} failures), ${c.misses} `
      + `misses${c.errors ? `, ${c.errors} errors` : ''}\n`;
  }
  if (keptFailing) text += 'debugging (--keep-failing): kerne kept the faces it would fail for their mesh\n';
  if (verbose && timeoutMs !== undefined) {
    text += `time per part in a worker: ${timeoutMs > 0 ? `${timeoutMs / 1000} s` : 'none'}\n`;
  }
  const count = (sev: Diagnostic['severity']) => diagnostics.filter((d) => d.severity === sev).length;
  text += `${count('error')} errors, ${count('warning')} warnings, ${count('info')} notes\n`;
  return text + listed(diagnostics, verbose);
}

/**
 * The summary's list of problems: the first 20 errors and warnings, errors first (a file's warnings, one or more a
 * part, can be many), each kind in the order found, "..." where there are more; `all` (--verbose) every one, the notes
 * last.
 */
export function listed(diagnostics: readonly Diagnostic[], all = false): string {
  const kinds: Diagnostic['severity'][] = all ? ['error', 'warning', 'info'] : ['error', 'warning'];
  const listing = kinds.flatMap((k) => diagnostics.filter((d) => d.severity === k));
  const shown = all ? listing : listing.slice(0, 20);
  let text = '';
  // (A face's own diagnostic names it first: its id not said twice.)
  const id = (d: Diagnostic) => d.source && !d.message.startsWith(`face #${d.source.id}:`) ? `#${d.source.id}: ` : '';
  for (const d of shown) text += `  ${d.severity}: ${id(d)}${d.message}\n`;
  return shown.length < listing.length ? `${text}  ...\n` : text;
}
