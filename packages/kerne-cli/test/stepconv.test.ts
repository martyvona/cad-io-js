// Needs the built backends (packages/kerne-occt/build.sh, packages/kerne-smlib/build.sh)
// and the corpus (test_corpus/third_party/pull.sh); skipped without them.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import diagnostics_channel from 'node:diagnostics_channel';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import * as THREE from 'three';
import { exportView, meshDeflections, tessellateScene } from '@ncotb/cad-scene';
import { threejsJson } from '@ncotb/threejs-export';
import { exportStep, StepTessellator } from '@ncotb/step-export';
import { importStep } from '@ncotb/step-import';
import { OcctTessellator } from '@ncotb/kerne-occt';
import { KerneTessellator } from '@ncotb/tess-kerne';
import { SmlibTessellator } from '@ncotb/kerne-smlib';
import { failingParts, listed } from '../src/stepconv.ts';
import { assembly, kerneBuilt, cube, load, root, run, skip, smlibBuilt, tmp, triangles, wireframe }
  from './stepconv-helpers.ts';

test('stepconv: the same file as the library pipeline, in a worker pool and on the main thread', { skip }, async () => {
  const out = path.join(tmp, 'as1.json');
  // The library's own pipeline, for comparison.
  const tess = new OcctTessellator();
  await tess.init();
  const { scene } = await importStep(fs.readFileSync(assembly));
  // stepconv's default meshing is the library's (medium).
  await tessellateScene(scene, new StepTessellator(tess), { edges: true });
  tess.dispose();
  const expected = threejsJson(scene, exportView(scene, { ...meshDeflections({}), edges: true, curves: true }),
    { name: 'as1-oc-214-mat' });
  for (const workers of ['2', '0']) {
    const r = await run([assembly, '-o', out, '-b', 'occt', '--with-edges', '--with-curves', '--target', 'none',
      '-j', workers]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(fs.readFileSync(out, 'utf8'), expected, `workers ${workers}`);
    // (Healed by default: healing's time; on the five parts, their tolerances grown and p-curves kept off by at most
    // 1e-3 mm, notes, not warnings.)
    assert.match(r.stderr, new RegExp(String.raw`^5 parts \(5 of 5 brep parts tessellated\), 18 placed; `
      + String.raw`8048 triangles; 0\.2 MB written\nimport [\d.]+ s, healing [\d.]+ s, tessellation [\d.]+ s `
      + String.raw`\(medium: 0\.1 mm, 15 deg, edges 7\.5 deg\), export [\d.]+ s\n`
      + String.raw`0 errors, 0 warnings, 10 notes\n$`));
  }
  const loaded = load(expected);
  assert.equal(loaded.name, 'as1-oc-214-mat');
  assert.equal(triangles(loaded), 8048);
  let lines = 0;
  loaded.traverse((x) => { if (x instanceof THREE.LineSegments) lines++; });
  assert.ok(lines > 0);
  // The defaults: no edges, single-sided; --double-sided.
  const plain = await run([assembly, '-o', out]);
  assert.equal(plain.code, 0);
  const p = load(fs.readFileSync(out, 'utf8'));
  let sides = new Set<number>(), noLines = true;
  p.traverse((x) => {
    if (x instanceof THREE.LineSegments) noLines = false;
    if (x instanceof THREE.Mesh) for (const m of [x.material].flat()) sides.add((m as THREE.Material).side);
  });
  assert.ok(noLines);
  assert.deepEqual([...sides], [THREE.FrontSide]);
  assert.equal((await run([assembly, '-o', out, '-b', 'occt', '--double-sided', '-q'])).stderr, '');
  sides = new Set();
  load(fs.readFileSync(out, 'utf8')).traverse(
    (x) => { if (x instanceof THREE.Mesh) for (const m of [x.material].flat()) sides.add(
    (m as THREE.Material).side); });
  assert.deepEqual([...sides], [THREE.DoubleSide]);
});

test('stepconv: --coarse, --medium, --fine, each value replaced by -d or --angular-deflection', { skip }, async () => {
  const out = path.join(tmp, 'profile.json');
  const tess = new OcctTessellator();
  await tess.init();
  const { scene } = await importStep(fs.readFileSync(assembly));
  const cases: [string[], Parameters<typeof tessellateScene>[2], string][] = [
    [['--coarse'], { profile: 'coarse' }, 'coarse: 0.2 mm, 30 deg, edges 15 deg'],
    [['--medium'], { profile: 'medium' }, 'medium: 0.1 mm, 15 deg, edges 7.5 deg'],
    [['--fine'], { profile: 'fine' }, 'fine: 0.05 mm, 7.5 deg, edges 3.75 deg'],
    [['--fine', '-d', '0.03'], { profile: 'fine', linearDeflection: 0.03 },
      'custom: 0.03 mm, 7.5 deg, edges 3.75 deg'],
    // (An angle given alone: the profile's edges' angle kept, so this is coarse's edges with medium's other values.)
    [['--coarse', '--angular-deflection', '15', '-d', '0.1'], { profile: 'coarse', linearDeflection: 0.1,
      angularDeflection: Math.PI / 12 }, 'custom: 0.1 mm, 15 deg, edges 15 deg'],
    [['--edge-angular-deflection', '10'], { profile: 'medium', edgeAngularDeflection: (10 * Math.PI) / 180 },
      'custom: 0.1 mm, 15 deg, edges 10 deg'],
    [['--angular-deflection', '20', '--edge-angular-deflection', '15'], { angularDeflection: (20 * Math.PI) / 180,
      edgeAngularDeflection: (15 * Math.PI) / 180 }, 'custom: 0.1 mm, 20 deg, edges 15 deg'],
  ];
  const counts: number[] = [];
  for (const [flags, opts, label] of cases) {
    await tessellateScene(scene, new StepTessellator(tess), opts);
    // (The scene keeps every level made: the one at these settings.)
    const expected = threejsJson(scene, exportView(scene, meshDeflections(opts)), { name: 'as1-oc-214-mat' });
    const r = await run([assembly, '-o', out, '-b', 'occt', ...flags, '-j', '2']);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(fs.readFileSync(out, 'utf8'), expected, flags.join(' '));
    assert.ok(r.stderr.includes(`(${label})`), `${flags.join(' ')}: ${r.stderr}`);
    counts.push(triangles(load(expected)));
  }
  tess.dispose();
  assert.ok(counts[0]! < counts[1]! && counts[1]! < counts[2]!, `coarse < medium < fine: ${counts}`);
});

test('stepconv: --angular-deflection in degrees', { skip }, async () => {
  const out = path.join(tmp, 'angular.json');
  const tess = new OcctTessellator();
  await tess.init();
  const { scene } = await importStep(fs.readFileSync(assembly));
  const ten = { linearDeflection: 0.1, angularDeflection: (10 * Math.PI) / 180 };
  await tessellateScene(scene, new StepTessellator(tess), ten);
  tess.dispose();
  const expected = threejsJson(scene, exportView(scene, ten), { name: 'as1-oc-214-mat' });
  assert.equal((await run([assembly, '-o', out, '-b', 'occt', '--angular-deflection', '10', '-j', '2'])).code, 0);
  const fine = fs.readFileSync(out, 'utf8');
  assert.equal(fine, expected);
  assert.equal((await run([assembly, '-o', out, '-b', 'occt', '-j', '2'])).code, 0);
  assert.ok(triangles(load(fine)) > triangles(load(fs.readFileSync(out, 'utf8'))));
});

test('stepconv: AP242 tessellated geometry read as it is', { skip }, async () => {
    // A cube of complex triangulated faces (strips): read, nothing meshed.
    const cubeTess = path.join(root, 'test_corpus/third_party/gkv311-opencascade-dataset/step/bug33638.stp');
    const out = path.join(tmp, 'tess.json');
    const read = await run([cubeTess, '-o', out, '-j', '0']);
    assert.equal(read.code, 0);
    assert.match(read.stderr, /^1 parts \(0 of 0 brep parts tessellated\), 1 placed; 12 triangles/);
    assert.match(read.stderr, /0 errors, 0 warnings/);
    assert.equal(triangles(load(fs.readFileSync(out, 'utf8'))), 12);
  });

test('stepconv: --strict exits 3 when a part fails, with the output written', { skip }, async () => {
  // The cube with its shell's faces replaced by a reference to nothing: OCCT makes no shape.
  const broken = path.join(tmp, 'broken.stp');
  const text = fs.readFileSync(cube, 'latin1');
  fs.writeFileSync(broken, text.replace(/CLOSED_SHELL\('',\([^)]*\)\)/, "CLOSED_SHELL('',(#999999))"), 'latin1');
  const out = path.join(tmp, 'broken.json');
  const lax = await run([broken, '-o', out, '--target', 'none', '-j', '0']);
  assert.equal(lax.code, 0);
  assert.match(lax.stderr, /^1 parts \(0 of 1 brep parts tessellated\)/);
  fs.rmSync(out);
  assert.equal((await run([broken, '-o', out, '--target', 'none', '-j', '0', '--strict'])).code, 3);
  // Nothing to draw: a .gltf without a buffer, so no .bin.
  assert.equal((await run([broken, '-o', path.join(tmp, 'empty.gltf'), '--target', 'none', '-j', '0'])).code, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, 'empty.gltf'), 'utf8')).buffers, undefined);
  assert.ok(!fs.existsSync(path.join(tmp, 'empty.bin')));
  // (Without extras, a Scene of the tops.)
  assert.equal(load(fs.readFileSync(out, 'utf8')).type, 'Scene');
  const whole = await run([cube, '-o', out, '-j', '0', '--strict']);
  assert.equal(whole.code, 0);
  // (A file of one part: a root part, counted placed.)
  assert.match(whole.stderr, /^1 parts \(1 of 1 brep parts tessellated\), 1 placed; 12 triangles/);
});

test('stepconv: wireframe curves on request; --workers 0 starts no worker, -j 1 one per backend',
  { skip: skip || (!fs.existsSync(wireframe) && 'corpus not fetched') }, async () => {
  const out = path.join(tmp, 'wire.json');
  const names = () => { const n: string[] = [];
    load(fs.readFileSync(out, 'utf8')).traverse((x) => { if (x instanceof THREE.LineSegments) n.push(x.name); });
    return n; };
  let started = 0;
  const count = () => started++;
  diagnostics_channel.subscribe('worker_threads', count);
  try {
    assert.equal((await run([wireframe, '-o', out, '-j', '0'])).code, 0);
    assert.deepEqual(names(), []);
    assert.equal(started, 0);
    assert.equal((await run([wireframe, '-o', out, '--with-curves', '-j', '1'])).code, 0);
    assert.ok(names().length > 0 && names().every((n) => n === 'curves'));
    // (A pool starts one worker at first, the backend's and the fallback's.)
    assert.equal(started, 2);
    assert.equal((await run([wireframe, '-o', out, '--fallback', 'none', '-j', '1'])).code, 0);
    assert.equal(started, 3);
  } finally {
    diagnostics_channel.unsubscribe('worker_threads', count);
  }
});

test('stepconv: --timeout reaches the pool: at 1 ms every part times out, and the run still writes its output',
  { skip }, async () => {
  const out = path.join(tmp, 'timeout.json');
  const r = await run([assembly, '-o', out, '--timeout', '0.001', '--target', 'none', '-j', '2']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stderr, /^5 parts \(0 of 5 brep parts tessellated\)/);
  assert.match(r.stderr, /timed out after 1 ms/);
});

test('stepconv -v says the pool\'s time per part: the analysis target\'s 900 s, else the pool\'s 120 s; --timeout '
  + 'wins over the target\'s', { skip }, async () => {
  const out = path.join(tmp, 'limit.json');
  const said = async (args: string[]) => {
    const r = await run([cube, '-o', out, '-j', '1', '-v', ...args]);
    assert.equal(r.code, 0, r.stderr);
    return /\ntime per part in a worker: ([^\n]*)\n/.exec(r.stderr)?.[1];
  };
  assert.equal(await said(['--target', 'analysis']), '900 s');
  assert.equal(await said(['--target', 'rendering']), '120 s');
  assert.equal(await said(['--target', 'none']), '120 s');
  assert.equal(await said(['--target', 'analysis', '--timeout', '30']), '30 s');
  assert.equal(await said(['--target', 'analysis', '--timeout', '0']), 'none');
  const quiet = await run([cube, '-o', out, '-j', '1', '--target', 'analysis']);
  assert.doesNotMatch(quiet.stderr, /time per part/);
});

test('stepconv: the cache answers a second run', { skip }, async () => {
  const cache = path.join(tmp, 'cache');
  const out = path.join(tmp, 'cached.json');
  const first = await run([assembly, '-o', out, '--cache', cache, '-j', '1']);
  assert.match(first.stderr, /\ncache \(kerne\): 0 hits \(0 failures\), 5 misses\n/);
  const bytes = fs.readFileSync(out);
  const second = await run([assembly, '-o', out, '--cache', cache, '--cache-size', '64', '-j', '1']);
  assert.match(second.stderr, /\ncache \(kerne\): 5 hits \(0 failures\), 0 misses\n/);
  assert.deepEqual(fs.readFileSync(out), bytes);
  // A different deflection, linear or either angle, is a different request.
  assert.match((await run([assembly, '-o', out, '--cache', cache, '-d', '0.05', '-j', '1'])).stderr,
    /\ncache \(kerne\): 0 hits \(0 failures\), 5 misses\n/);
  assert.match((await run([assembly, '-o', out, '--cache', cache, '--angular-deflection', '20', '-j', '1'])).stderr,
    /\ncache \(kerne\): 0 hits \(0 failures\), 5 misses\n/);
  // So is a different edges' angle alone.
  assert.match((await run([assembly, '-o', out, '--cache', cache, '--edge-angular-deflection', '10', '-j', '1']))
    .stderr, /\ncache \(kerne\): 0 hits \(0 failures\), 5 misses\n/);
  // Size 0 disables the cache.
  assert.match((await run([assembly, '-o', out, '--cache', cache, '--cache-size', '0', '-j', '1'])).stderr,
    /\ncache \(kerne\): 0 hits \(0 failures\), 0 misses\n/);
});

const opensUp = path.join(root, 'test_corpus/third_party/gkv311-opencascade-dataset/step/bug28118_18547.stp');
const overArea = path.join(root, 'test_corpus/third_party/gkv311-opencascade-dataset/step/cax_stepLib/s1-c5-214/'
  + 'HEAD_BACK.stp');
test('stepconv: --fallback: a part OCCT meshes badly meshed by SMLib (the default), or not with none; bad choices',
  { skip: skip || (!smlibBuilt && 'kerne-smlib not built') || (!fs.existsSync(overArea) && 'corpus not fetched') },
  async () => {
  const out = path.join(tmp, 'fallback.json');
  // HEAD_BACK.stp #593: OCCT meshes face #314 over its area, SMLib meshes it right.
  const fell = new RegExp('warning: #593: meshed by the fallback backend \\(smlib\\), since occt\'s mesh had problems: '
    + '1 face meshed over its area');
  const over = /error: #593: 1 face meshed short of or over its measured area: #314/;
  const r = await run([overArea, '-o', out, '-b', 'occt', '--target', 'none', '-j', '1']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stderr, fell);
  assert.doesNotMatch(r.stderr, over);
  const none = await run([overArea, '-o', out, '-b', 'occt', '--target', 'none', '-j', '1', '--fallback', 'none']);
  assert.match(none.stderr, over);
  assert.doesNotMatch(none.stderr, fell);
  // Its notes listed only with --verbose.
  assert.doesNotMatch(none.stderr, /\n {2}info: /);
  const verbose = await run([overArea, '-o', out, '-b', 'occt', '--target', 'none', '-j', '1', '--fallback', 'none',
    '-v']);
  // (Healed by default: its grown tolerance among the warnings.)
  assert.match(verbose.stderr, new RegExp(String.raw`1 errors, 2 warnings, 1 notes\n {2}error: #593: .*\n`
    + String.raw` {2}warning: #593: tolerances grown: .*\n {2}warning: .*\n {2}info: .*\n$`));
  // bug28118_18547.stp #11: OCCT leaves 2 edges open that the join closes, so it isn't sent to the fallback.
  const joined = await run([opensUp, '-o', out, '-b', 'occt', '--target', 'none', '-j', '1', '-v']);
  assert.match(joined.stderr, /\n {2}info: #11: 2 edges joined exactly/);
  assert.doesNotMatch(joined.stderr, /error:|fallback/);
  // SMLib's fallback is tess-kerne by default; a fallback that is the backend, or unknown, is refused.
  const sm = await run([overArea, '-o', out, '--target', 'none', '-j', '1', '-b', 'smlib']);
  assert.equal(sm.code, 0, sm.stderr);
  assert.doesNotMatch(sm.stderr, /error:|fallback/);
  for (const [args, msg] of [[['--fallback', 'kerne'], /the fallback backend can't be the backend \(kerne\)/],
    [['--fallback', 'nope'], /unknown fallback backend 'nope'/], [['-b', 'gone'], /unknown backend 'gone'/],
    [['-v', '-q'], /--verbose and --quiet together/]] as const) {
    const u = await run([cube, '-o', out, ...args]);
    assert.equal(u.code, 1);
    assert.match(u.stderr, msg);
  }
});

// SMLib in a worker pool and on the main thread: the library's pipeline with SMLib, not OCCT's (8048 triangles).
test('stepconv: smlib', { skip: skip || (!smlibBuilt && 'kerne-smlib not built') }, async () => {
  const tess = new SmlibTessellator();
  await tess.init();
  const { scene } = await importStep(fs.readFileSync(assembly));
  await tessellateScene(scene, new StepTessellator(tess), { edges: true });
  tess.dispose();
  const expected = threejsJson(scene, exportView(scene, { ...meshDeflections({}), edges: true }),
    { name: 'as1-oc-214-mat' });
  const n = triangles(load(expected));
  assert.ok(n > 0 && n !== 8048, `${n} triangles`);
  const out = path.join(tmp, 'as1-smlib.json');
  for (const workers of ['1', '0']) {
    const r = await run([assembly, '-o', out, '--with-edges', '-b', 'smlib', '-j', workers]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stderr, /^5 parts \(5 of 5 brep parts tessellated\)/);
    assert.equal(fs.readFileSync(out, 'utf8'), expected, `workers ${workers}`);
  }
});

// Our own tessellator: the library's pipeline with it, in a pool and on the main thread; --min-angle as the request's
// minAngle; --keep-failing keeps a face failed by construction, seen as meshed: conical-surface's face #77 at a
// deflection of 1.2e-6 mm, past its point cap (it meshes within the cap from 3e-6 up), whatever the mesher's other
// failures.
test('stepconv: kerne, --min-angle, --keep-failing', { skip: skip || (!kerneBuilt && 'tess-kerne not built') },
  async () => {
  const expected = async (minAngle?: number) => {
    const tess = new KerneTessellator();
    await tess.init();
    const { scene } = await importStep(fs.readFileSync(assembly));
    const a = minAngle === undefined ? {} : { minAngle };
    await tessellateScene(scene, new StepTessellator(tess), { edges: true, ...a });
    tess.dispose();
    return threejsJson(scene, exportView(scene, { ...meshDeflections({}), ...a, edges: true }),
      { name: 'as1-oc-214-mat' });
  };
  const out = path.join(tmp, 'as1-kerne.json');
  const plain = await expected(), none = await expected(0);
  assert.ok(triangles(load(none)) < triangles(load(plain)), 'min angle 0: fewer triangles');
  for (const workers of ['1', '0']) {
    const r = await run([assembly, '-o', out, '--with-edges', '-b', 'kerne', '--target', 'none', '-j', workers]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stderr, /^5 parts \(5 of 5 brep parts tessellated\)/);
    assert.equal(fs.readFileSync(out, 'utf8'), plain, `workers ${workers}`);
    const m = await run([assembly, '-o', out, '--with-edges', '-b', 'kerne', '--min-angle', '0', '--target', 'none',
      '-j', workers]);
    assert.equal(m.code, 0, m.stderr);
    assert.equal(fs.readFileSync(out, 'utf8'), none, `--min-angle 0, workers ${workers}`);
  }
  const failing = path.join(root,
    'test_corpus/third_party/occt-import-js/test/testfiles/conical-surface/conical-surface.step');
  if (!fs.existsSync(failing)) return;
  // (At 1.2e-6 its face #77 reaches its point cap: kept with its defects said, past keepDefects' limits or not, as
  // tess-kerne keeps every face it has a manifold mesh of, with no fallback to prefer.)
  const kept = /warning: #12: faces kept with defects: 1 \(#77 \([^()]*at its point cap[^()]*\)\)\n/;
  for (const workers of ['2', '0']) {
    const r = await run([failing, '-o', out, '-d', '1.2e-6', '-b', 'kerne', '--fallback', 'none', '--target', 'none',
      '-j', workers]);
    assert.match(r.stderr, kept);
    assert.doesNotMatch(r.stderr, /failed to mesh/);
    assert.doesNotMatch(r.stderr, /debugging/);
    const k = await run([failing, '-o', out, '-d', '1.2e-6', '-b', 'kerne', '--fallback', 'none', '--keep-failing',
      '--target', 'none', '-j', workers]);
    assert.equal(k.code, 0, k.stderr);
    assert.doesNotMatch(k.stderr, /failed to mesh/);
    assert.match(k.stderr,
      /\ndebugging \(--keep-failing\): kerne kept the faces it would fail for their mesh\n0 errors/);
    // As the fallback too: occt first, kerne keeping what it meshes.
    const f = await run([failing, '-o', out, '-d', '1.2e-6', '-b', 'occt', '--fallback', 'kerne', '--keep-failing',
      '--target',
      'none', '-j', workers]);
    assert.equal(f.code, 0, f.stderr);
  }
});

test('stepconv: standard input and output, gzipped input', { skip }, async () => {
  const stdin = new PassThrough();
  stdin.end(gzipSync(fs.readFileSync(cube)));
  const r = await run(['-', '-o', '-', '-f', 'threejs', '-j', '0'], stdin);
  assert.equal(r.code, 0, r.stderr);
  const o = load(r.stdout);
  assert.equal(o.name, 'stdin');
  assert.equal(triangles(o), 12);
});

test('stepconv: usage errors and failures', async () => {
  // Outputs in the temporary directory, so a broken check that goes on to convert writes nothing elsewhere.
  const scratch = path.join(tmp, 'usage.json');
  const usage = async (args: string[], message: RegExp) => {
    const r = await run(args);
    assert.equal(r.code, 1, args.join(' '));
    assert.match(r.stderr, message);
    assert.match(r.stderr, /Usage: stepconv/);
  };
  await usage([], /expected one input file/);
  await usage([cube], /expected an output file/);
  await usage([cube, '-o', '-'], /standard output needs --format/);
  await usage([cube, '-o', path.join(tmp, 'x.obj')], /can't tell the format from '\.obj'/);
  await usage([cube, '-o', scratch, '-f', 'stl'], /unknown format 'stl'/);
  await usage([cube, '-o', scratch, '-b', 'nope'], /unknown backend 'nope'/);
  await usage([cube, '-o', scratch, '-d', '0'], /--deflection must be a positive number/);
  await usage([cube, '-o', scratch, '--angular-deflection', 'x'], /--angular-deflection must be a positive number/);
  await usage([cube, '-o', scratch, '--angular-deflection', '181'], /--angular-deflection must be at most 180 degrees/);
  await usage([cube, '-o', scratch, '--edge-angular-deflection', '0'],
    /--edge-angular-deflection must be a positive number/);
  await usage([cube, '-o', scratch, '--edge-angular-deflection', '181'],
    /--edge-angular-deflection must be at most 180 degrees/);
  await usage([cube, '-o', scratch, '--fine', '--coarse'], /--coarse, --fine: one meshing profile at most/);
  await usage([cube, '-o', scratch, '--unit', 'furlong'], /--unit must be one of mm, cm, m, in, ft, not 'furlong'/);
  // Options renamed or removed since 0.1.0 are unknown.
  for (const old of ['--edges', '--curves', '--gltf-no-edges', '--gltf-faces-only', '--gltf-unlit-lines']) {
    await usage([cube, '-o', scratch, old], new RegExp(`Unknown option '${old}'`));
  }
  await usage([cube, '-o', scratch, '--angular', '10'], /Unknown option '--angular'/);
  await usage([cube, '-o', scratch, '--workers=-1'], /--workers must be a non-negative number/);
  await usage([cube, '-o', scratch, '-j', '1.5'], /--workers must be a whole number/);
  await usage([cube, '-o', scratch, '--timeout=-3'], /--timeout must be a non-negative number/);
  await usage([cube, '-o', scratch, '--cache-size', '5'], /--cache-size needs --cache/);
  for (const f of [['--min-angle', '5'], ['--keep-failing']]) {
    await usage([cube, '-o', scratch, '-b', 'occt', ...f], new RegExp(`${f[0]} applies to the kerne backend`));
    // (SMLib's fallback is tess-kerne by default, which takes them.)
    await usage([cube, '-o', scratch, '-b', 'smlib', '--fallback', 'none', ...f],
      new RegExp(`${f[0]} applies to the kerne backend`));
  }
  assert.equal((await run([cube, '-o', scratch, '-b', 'smlib', '--min-angle', '5', '--target', 'none', '-j', '0']))
    .code, 0);
  await usage([cube, '-o', scratch, '-b', 'kerne', '--min-angle', '31'], /--min-angle must be at most 30 degrees/);
  await usage([cube, '-o', scratch, '-b', 'kerne', '--min-angle=-1'], /--min-angle must be a non-negative number/);
  await usage([cube, '-o', scratch, '-b', 'kerne', '--keep-failing', '--cache', tmp], /--keep-failing with --cache/);
  await usage([cube, '-o', scratch, '-b', 'kerne', '--fallback', 'kerne'], /the fallback backend can't be the /);
  await usage([cube, '-o', scratch, '--bogus'], /Unknown option '--bogus'/);
  const stp = path.join(tmp, 'usage.stp');
  await usage([cube, '-o', scratch, '--step-meshes'], /--step-meshes applies to step output/);
  await usage([cube, '-o', scratch, '--step-schema', 'ap214'], /--step-schema applies to step output/);
  await usage([cube, '-o', stp, '--step-schema', 'ap203'], /--step-schema must be ap242 or ap214, not 'ap203'/);
  await usage([cube, '-o', stp, '--step-schema', 'ap214', '--step-meshes'], /--step-meshes needs ap242/);
  for (const o of ['--with-edges', '--with-curves', '--unlit-lines', '--double-sided', '--keep-hidden',
    '--keep-empty', '--extras']) await usage([cube, '-o', stp, o], new RegExp(`${o} doesn't apply to step output`));
  const help = await run(['-h']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /^Usage: stepconv/);
  assert.match(help.stdout, /--timeout <s> +per part, in a worker \(default 120; under the analysis target\n +900\); 0: none/);
  assert.match(help.stdout, /threejs +\.json/);
  assert.match(help.stdout, /glb +\.glb/);
  assert.match(help.stdout, /gltf +\.gltf/);
  assert.match(help.stdout, /3mf +\.3mf/);
  assert.match(help.stdout, /step +\.stp, \.step/);
  // Failures: an unreadable input; an output that can't be opened (nothing written).
  const missing = await run([path.join(tmp, 'missing.stp'), '-o', path.join(tmp, 'x.json')]);
  assert.equal(missing.code, 2);
  assert.match(missing.stderr, /^stepconv: can't read .*missing\.stp/);
  if (fs.existsSync(cube)) {
    const bad = await run([cube, '-o', path.join(tmp, 'no/such/dir/x.json'), '-j', '0']);
    assert.equal(bad.code, 2);
    assert.match(bad.stderr, /^stepconv: can't write .*x\.json: ENOENT/);
  }
});

test('stepconv: STEP, the same as the library, nothing meshed; --step-meshes meshes; --step-schema ap214', { skip },
  async () => {
    const concat = (cs: Iterable<Uint8Array>) => Buffer.concat([...cs]);
    const { scene } = await importStep(new Uint8Array(fs.readFileSync(assembly)));
    for (const [ext, schema] of [['.stp', 'ap242'], ['.step', 'ap214']] as const) {
      const out = path.join(tmp, `as1${ext}`);
      const r = await run([assembly, '-o', out, ...(schema === 'ap214' ? ['--step-schema', 'ap214'] : []), '-j', '0']);
      assert.equal(r.code, 0, r.stderr);
      assert.equal(r.stdout, '');
      assert.match(r.stderr,
        new RegExp(String.raw`^5 parts \(5 brep parts, not tessellated\), 18 placed; [\d.]+ MB written\n`
          + String.raw`import [\d.]+ s, healing [\d.]+ s, export `));
      assert.deepEqual(fs.readFileSync(out), concat(exportStep(scene, { name: 'as1-oc-214-mat', schema }).chunks));
    }
    // With meshes: tessellated (a worker pool), each B-rep part's mesh beside it, read back as a source level.
    const out = path.join(tmp, 'as1-meshes.stp');
    const r = await run([assembly, '-o', out, '--step-meshes', '--coarse']);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stderr, /^5 parts \(5 of 5 brep parts tessellated\), 18 placed;/);
    const back = (await importStep(new Uint8Array(fs.readFileSync(out)))).scene;
    assert.ok(back.parts.every((p) => p.brep && p.lods.length === 1 && p.lods[0]!.from === 'source'));
    assert.equal(back.parts[0]!.lods[0]!.linearDeflection, 0.2);
  });

test('stepconv: --unit, as the library writes it; the format\'s default without it', { skip }, async () => {
  const concat = (cs: Iterable<Uint8Array>) => Buffer.concat([...cs]);
  const { scene } = await importStep(new Uint8Array(fs.readFileSync(assembly)));
  const out = path.join(tmp, 'as1-in.stp');
  const r = await run([assembly, '-o', out, '--unit', 'in', '-j', '0']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(fs.readFileSync(out), concat(exportStep(scene, { name: 'as1-oc-214-mat', unit: 25.4 }).chunks));
  assert.match(fs.readFileSync(out, 'latin1'), /CONVERSION_BASED_UNIT\('INCH'/);
  // glTF in millimetres: its top nodes scale by 1 / 1 instead of 1 / 1000.
  const glbOut = path.join(tmp, 'cube-mm.glb');
  assert.equal((await run([cube, '-o', glbOut, '--unit', 'mm', '-j', '0', '--gltf-compression', 'none'])).code, 0);
  const bytes = fs.readFileSync(glbOut);
  const json = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString('utf8')) as
    { nodes: { matrix?: number[]; scale?: number[] }[]; scenes: { nodes: number[] }[] };
  const top = json.nodes[json.scenes[0]!.nodes[0]!]!;
  const scale = top.matrix ? Math.hypot(top.matrix[0]!, top.matrix[1]!, top.matrix[2]!) : top.scale?.[0] ?? 1;
  assert.ok(Math.abs(scale - 1) < 1e-9, JSON.stringify(top));
});

test('stepconv: the bin script', { skip }, () => {
  const out = path.join(tmp, 'bin.json');
  const stderr = execFileSync(process.execPath,
    [path.join(import.meta.dirname, '../bin/stepconv.ts'), cube, '-o', out, '-j', '1'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  assert.equal(stderr, '');
  assert.equal(triangles(load(fs.readFileSync(out, 'utf8'))), 12);
});

// A broken file (references to instances it doesn't define): its problems warnings in the summary, never on standard
// output (which holds the JSON) or printed as OCCT prints them (`*** ERR ...`). (OCCT reads each part's model as
// written STEP, which has no dangling references, so it prints nothing for this file; kerne-occt's tests check that
// what it prints comes back as warnings.)
const noisy = path.join(root, 'test_corpus/third_party/gkv311-opencascade-dataset/step/bug32314_corrupted.stp');

test("stepconv: a broken file's problems are warnings, nothing printed but the output",
  { skip: skip || (!fs.existsSync(noisy) && 'corpus not fetched') }, () => {
  for (const workers of ['0', '2']) {
    const r = spawnSync(process.execPath,
      [path.join(import.meta.dirname, '../bin/stepconv.ts'), noisy, '-o', '-', '-f', 'threejs', '-b', 'occt',
        '--target', 'none',
        '-j', workers],
      { encoding: 'utf8', maxBuffer: 2 ** 28 });
    assert.equal(r.status, 0);
    assert.ok(JSON.parse(r.stdout).object, `workers ${workers}`);
    assert.doesNotMatch(r.stderr, /\*\*\*/);
    // (Healed by default: healing's warnings among them.)
    assert.match(r.stderr, /\n3 errors, 39 warnings, 0 notes\n/);
    assert.match(r.stderr,
      /\n  warning: #392938: 13 references to instances the file doesn't define: #11, #393036, .*, #393179, \.\.\.\n/);
  }
});

test('stepconv: the summary lists the first 20 errors and warnings, errors first, each in the order found', () => {
  const d = (severity: 'error' | 'warning' | 'info', n: number, id?: number) => ({ severity,
    message: `${severity} ${n}`, ...(id ? { source: { format: 'step' as const, id } } : {}) });
  assert.equal(listed([d('warning', 1, 5), d('info', 1), d('error', 1), d('warning', 2), d('error', 2, 7)]),
    '  error: error 1\n  error: #7: error 2\n  warning: #5: warning 1\n  warning: warning 2\n');
  // A face's own diagnostic names it first: its id not said again; another id still said.
  const face = (id: number, named: number) => ({ severity: 'error' as const, message: `face #${named}: why`,
    source: { format: 'step' as const, id } });
  assert.equal(listed([face(9, 9), face(9, 90), face(90, 9)]),
    '  error: face #9: why\n  error: #9: face #90: why\n  error: #90: face #9: why\n');
  // 20 shown, then "..." for the rest; the errors among them all.
  const many = [...Array.from({ length: 25 }, (_, i) => d('warning', i)), d('error', 0)];
  const lines = listed(many).split('\n');
  assert.deepEqual([lines[0], lines[19], lines[20], lines.length],
    ['  error: error 0', '  warning: warning 18', '  ...', 22]);
  assert.equal(listed(many.slice(0, 19)).split('\n').length, 20);
  assert.equal(listed(many.slice(6)).includes('...'), false);
  assert.equal(listed(many.slice(5)).includes('...'), true);
  assert.equal(listed([]), '');
  // Every one (--verbose): errors, warnings, then the notes, no "...".
  const all = listed([d('info', 1), ...many], true).split('\n');
  assert.deepEqual([all[0], all[1], all[25], all[26], all.length], ['  error: error 0', '  warning: warning 0',
    '  warning: warning 24', '  info: info 1', 28]);
});

test('stepconv: --describe-target prints a target\'s levels, meshing limits and fallback trigger; bad names refused',
  async () => {
  const d = await run(['--describe-target', 'manufacturing']);
  assert.equal(d.code, 0);
  assert.match(d.stdout, /^target manufacturing:\n {2}k /);
  assert.match(d.stdout, /\n {2}meshing limits: smallest angle 10 deg, elementary faces' stretch capped at 16\n/);
  assert.match(d.stdout, /\n {2}fallback: asked where a face is in error, or the part failed\n$/);
  for (const bad of [['--describe-target', 'cad'], ['--describe-target', 'manifold'], ['--describe-target', 'none'],
    ['--target', 'manifold', cube, '-o', path.join(tmp, 'x.glb')]]) {
    assert.equal((await run(bad)).code, 1, bad.join(' '));
  }
  // A target for STEP's exact geometry meshes nothing; --exclude-failing needs a target.
  assert.match((await run([cube, '-o', path.join(tmp, 'x.stp'), '--target', 'rendering'])).stderr,
    /--target applies to meshes/);
  assert.match((await run([cube, '-o', path.join(tmp, 'x.glb'), '--target', 'none', '--exclude-failing'])).stderr,
    /--exclude-failing needs a target/);
});

test('stepconv: the target by format (glTF and three.js rendering, 3MF manufacturing); a part failing it fails the '
  + 'run, nothing written, unless --exclude-failing', { skip }, async () => {
  const out = path.join(tmp, 'target.glb'), plain = path.join(tmp, 'plain.glb');
  for (const workers of ['2', '0']) {
    // The cube in 2 triangles a face passes rendering: the default the same as asking for it.
    const r = await run([cube, '-o', out, '-b', 'occt', '-j', workers, '-v']);
    assert.equal(r.code, 0, r.stderr);
    assert.doesNotMatch(r.stderr, /withheld|warned of/);
    assert.equal((await run([cube, '-o', plain, '-b', 'occt', '--target', 'rendering', '-j', workers])).code, 0);
    assert.deepEqual(fs.readFileSync(out), fs.readFileSync(plain));
    // Analysis: its 14 mm diagonals past 5 % of its size where a worker has the part's size (tess-kerne's), on
    // every face and in SMLib's mesh too: each withheld, the part failing, nothing written; on the main thread no
    // part's size, (g) unverified, passing.
    fs.rmSync(out);
    const a = await run([cube, '-o', out, '-b', 'occt', '--target', 'analysis', '-j', workers]);
    if (workers === '0') { assert.equal(a.code, 0, a.stderr); continue; }
    assert.equal(a.code, 4, a.stderr);
    assert.ok(!fs.existsSync(out));
    assert.match(a.stderr, /error: 1 part fails the analysis target \(a face in error, a mesh not a closed manifold /);
    assert.match(a.stderr, new RegExp('warning: #\\d+: 6 faces withheld as errors under the analysis target\'s '
      + 'limits \\([^)]*\\ban edge longer than 5 % of the part\'s size 6\\b'));
    assert.equal([...a.stderr.matchAll(/^ {2}error: face #\d+: .*longest edge.* an error under the analysis /gm)]
      .length, 6, a.stderr);
    // (A foreign backend's distance and angle unchecked: never in error.)
    assert.doesNotMatch(a.stderr, /withheld as errors[^(]*\([^)]*(off its surface|normals off)/);
    const x = await run([cube, '-o', out, '-b', 'occt', '--target', 'analysis', '--exclude-failing', '-j', workers]);
    assert.equal(x.code, 0, x.stderr);
    assert.match(x.stderr, /^1 parts \(1 of 1 brep parts tessellated\), 0 placed; 0 triangles/);
    assert.match(x.stderr, /6 faces withheld/);
    assert.equal((await run([cube, '-o', out, '-b', 'occt', '--target', 'analysis', '--exclude-failing', '--strict',
      '-j',
      workers])).code, 3);
  }
  // A part with no mesh fails every target; --target none as before.
  const broken = path.join(tmp, 'broken-target.stp');
  fs.writeFileSync(broken, fs.readFileSync(cube, 'latin1').replace(/CLOSED_SHELL\('',\([^)]*\)\)/,
    "CLOSED_SHELL('',(#999999))"), 'latin1');
  const json = path.join(tmp, 'broken-target.json');
  const b = await run([broken, '-o', json, '-j', '0']);
  assert.equal(b.code, 4);
  assert.ok(!fs.existsSync(json));
  assert.match(b.stderr, /error: 1 part fails the rendering target/);
  assert.equal((await run([broken, '-o', json, '-j', '0', '--exclude-failing'])).code, 0);
  assert.ok(fs.existsSync(json));
  const m = await run([broken, '-o', path.join(tmp, 'broken-target.3mf'), '-j', '0']);
  assert.equal(m.code, 4);
  assert.match(m.stderr, /error: 1 part fails the manufacturing target/);
  const g = await run([broken, '-o', path.join(tmp, 'broken-target.glb'), '-j', '0']);
  assert.equal(g.code, 4);
  assert.match(g.stderr, /error: 1 part fails the rendering target/);
  // --exclude-failing leaves out the parts failing, whatever faces of them pass: the assembly under analysis on the
  // main thread (no part's size, so (g) unverified), each of its 5 parts with a few faces under 6.7 degrees (f past
  // 1.5 x) and the rest passing.
  const placed = (x: string) => Number(/, (\d+) placed;/.exec(x)![1]);
  assert.equal(placed((await run([assembly, '-o', out, '-b', 'occt', '--target', 'none', '-j', '0'])).stderr), 18);
  // (-v: each face in error an error of its own, listed before the parts' summaries.)
  const x = await run([assembly, '-o', out, '-b', 'occt', '--target', 'analysis', '--exclude-failing', '-j', '0',
    '-v']);
  assert.equal(x.code, 0, x.stderr);
  assert.equal((x.stderr.match(new RegExp('warning: #\\d+: \\d+ faces? withheld as (an error|errors) under the analysis [^\\n]*a '
    + 'triangle angle under 10 deg \\d', 'g')) ?? []).length, 5);
  assert.equal(placed(x.stderr), 0);
});

test('failingParts: a part withholding faces at these deflections, not at another edges\' angle', () => {
  const lod = (edge: number) => ({ mesh: { origin: [0, 0, 0] as [number, number, number],
    positions: new Float32Array(), indices: new Uint32Array(), faces: [] }, from: 'tessellated' as const,
    linearDeflection: 0.1, angularDeflection: 0.4, edgeAngularDeflection: edge, target: 'analysis', withheld: [7] });
  const part = (edge: number) => ({ name: 'p', sources: [], properties: {}, origin: [0, 0, 0] as [number, number,
    number], lods: [lod(edge)], brep: { format: 'step', model: new DataView(new ArrayBuffer(8)) } });
  const scene = { parts: [part(0.2), part(0.3)] } as unknown as Parameters<typeof failingParts>[0];
  const meshes = new Map([[0, 1], [1, 1]]);
  assert.deepEqual(failingParts(scene, meshes, 'analysis', { linearDeflection: 0.1, angularDeflection: 0.4 }), [0]);
  assert.deepEqual(failingParts(scene, meshes, 'analysis', { linearDeflection: 0.1, angularDeflection: 0.4,
    edgeAngularDeflection: 0.3 }), [1]);
});

test('failingParts: a mesh not a closed manifold (Mesh.defectFaces) fails manufacturing and analysis, not rendering',
  () => {
  const d = { linearDeflection: 0.1, angularDeflection: 0.4, edgeAngularDeflection: 0.2 };
  const part = (target: string, defectFaces?: number[]) => ({ name: 'p', sources: [], properties: {},
    origin: [0, 0, 0], brep: { format: 'step', model: new DataView(new ArrayBuffer(8)) }, lods: [{ from: 'tessellated',
      ...d, target, mesh: { origin: [0, 0, 0], positions: new Float32Array(), indices: new Uint32Array(), faces: [],
        ...(defectFaces ? { defectFaces } : {}) } }] });
  const meshes = new Map([[0, 1], [1, 1]]);
  for (const [target, failing] of [['rendering', []], ['manufacturing', [0]], ['analysis', [0]]] as const) {
    const scene = { parts: [part(target, [21]), part(target)] } as unknown as Parameters<typeof failingParts>[0];
    assert.deepEqual(failingParts(scene, meshes, target, d), failing, target);
  }
});
