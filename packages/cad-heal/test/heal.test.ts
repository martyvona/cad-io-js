import assert from 'node:assert/strict';
import test from 'node:test';
import { BrepBuilder } from '../../cad-brep/src/index.ts';
import { box } from '../../cad-brep/test/models.ts';
import { fixesOn, HEAL_FIXES, healPart, healScene } from '../src/index.ts';

test('fixesOn: every fix but the pcurveMissing ones and shortEdgeCollapse by default, none with heal false, each '
  + 'one off by name, unknown names refused', () => {
  const byDefault = HEAL_FIXES.filter((f) => !f.startsWith('pcurveMissing') && f !== 'shortEdgeCollapse');
  assert.deepEqual(fixesOn(), byDefault);
  assert.deepEqual(fixesOn({ heal: true }), byDefault);
  assert.deepEqual(fixesOn({ heal: false }), []);
  assert.deepEqual(fixesOn({ heal: false, fixes: { pcurveMissingOnFreeForm: true } }), []);
  for (const f of HEAL_FIXES) {
    const all = { pcurveMissingOnPlane: true, pcurveMissingOnElementary: true, pcurveMissingOnFreeForm: true,
      shortEdgeCollapse: true, sliverCollapse: true };
    assert.deepEqual(fixesOn({ fixes: { ...all, [f]: false } }),
      HEAL_FIXES.filter((g) => g !== f), f);
  }
  assert.deepEqual(fixesOn({ fixes: { edgeTolerance: true } }), byDefault);
  assert.throws(() => fixesOn({ fixes: { noSuchFix: false } as never }), /no fix named noSuchFix/);
});

test('healPart with heal false gives the model as it is', async () => {
  const b = new BrepBuilder();
  box(b);
  const d = b.finish();
  const r = await healPart(d, { heal: false });
  assert.equal(r.model, d);
  assert.equal(r.changed, false);
  assert.deepEqual(r.diagnostics, []);
});

test('progress: each part, each step, and every PROGRESS_EVERY coedges through the curves', async () => {
  const { PROGRESS_EVERY } = await import('../src/curves.ts');
  const { cylinderSide } = await import('./models.ts');
  const said: string[] = [];
  const scene = { parts: [{ brep: { model: cylinderSide().finish(), format: 'step' }, sources: [] }],
    diagnostics: [] } as unknown as import('@ncotb/cad-scene').Scene;
  await healScene(scene, { progress: (w) => said.push(w) }, await (await import('@ncotb/cad-geom')).init());
  assert.deepEqual(said, ['part 0 of 1', 'part 0 of 1: strayPole', 'part 0 of 1: segmentJoin',
    'part 0 of 1: vertexSplit', 'part 0 of 1: poleClose', 'part 0 of 1: sliverCollapse', 'part 0 of 1: loopSense',
    'part 0 of 1: pcurveTight',
    'part 0 of 1: ranges and vertexTolerance', 'part 0 of 1: coincidentEdges', 'part 0 of 1: trimOvershoot',
    'part 0 of 1: vertexOnEdge', 'part 0 of 1: loopSense: face bounds',
    'part 0 of 1: orientShells', 'part 0 of 1: orientShells: faces',
    'part 0 of 1: loopSense: face bounds (the faces flagged)', 'part 0 of 1: orientShells: shells',
    'part 0 of 1: looseSide', 'part 0 of 1: judging measures', 'part 0 of 1: the healed model and its analysis'],
    `fewer than ${PROGRESS_EVERY} coedges: no coedge line`);
});

test('progress through a part of more than PROGRESS_EVERY coedges: a line every PROGRESS_EVERY, naming where', async () => {
  const { PROGRESS_EVERY } = await import('../src/curves.ts');
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  // Enough boxes for a few hundred coedges (24 each).
  for (let k = 0; k < Math.ceil(2.5 * PROGRESS_EVERY / 24); k++) box(b, [1, 2, 3], [3 * k, 0, 0], 100 * k);
  const said: string[] = [], d = b.finish();
  await healPart(d, { progress: (w) => said.push(w) }, await (await import('@ncotb/cad-geom')).init());
  const lines = said.filter((w) => w.startsWith('curves: coedge'));
  assert.equal(lines.length, Math.floor(d.coedge.edge.length / PROGRESS_EVERY));
  assert.match(lines[0]!, new RegExp(`^curves: coedge ${PROGRESS_EVERY} of ${d.coedge.edge.length} \\(face \\d+, `
    + `coedge #\\d+ \\(edge #\\d+\\)\\)$`));
});

test('progress within the faces and shells steps: at most every PROGRESS_MS, saying how far they are', async () => {
  const { PROGRESS_MS } = await import('../src/index.ts');
  const { cube } = await import('../../cad-brep/test/models.ts');
  const d = cube().finish(), said: string[] = [];
  const geom = await (await import('@ncotb/cad-geom')).init();
  // A clock that moves PROGRESS_MS at every reading: every face measured or asked for is past the last message.
  const real = performance.now;
  let t = 0;
  performance.now = () => (t += PROGRESS_MS);
  try {
    await healPart(d, { progress: (w) => said.push(w) }, geom);
  } finally {
    performance.now = real;
  }
  const faces = said.filter((w) => w.startsWith('orientShells: faces, '));
  assert.deepEqual(faces, Array.from({ length: 6 }, (_, k) => `orientShells: faces, ${k} of 6 measured`));
  const shells = said.filter((w) => w.startsWith('orientShells: shells, '));
  assert.ok(shells.length > 0);
  assert.match(shells[0]!, /^orientShells: shells, 0 faces' measures asked$/);
  // Each after its step's own line, before the next step's.
  const at = (w: string) => said.indexOf(w);
  assert.ok(at('orientShells: faces') < at(faces[0]!) && at(faces[5]!) < at('orientShells: shells'));
  assert.ok(at('orientShells: shells') < at(shells[0]!));
  // With the real clock a quick part sends none.
  const quick: string[] = [];
  await healPart(d, { progress: (w) => quick.push(w) }, geom);
  assert.deepEqual(quick.filter((w) => w.includes(', ')), []);
});

test("healScene: a changed part's outline drawn from its healed model, an unchanged part's kept", async () => {
  const { healTestScene } = await import('./scene.ts');
  const { faceOutlines } = await import('../../cad-brep/src/index.ts');
  const scene = healTestScene(), kept = () => ({ faces: [], positions: new Float32Array(), outlines: [] });
  for (const p of scene.parts) [p.brep!.outline, p.origin] = [kept, [1, 2, 3]];
  await healScene(scene);
  const [stray, , , solid] = scene.parts;
  assert.equal(solid!.brep!.outline, kept);
  assert.notEqual(stray!.brep!.outline, kept);
  const o = { linearDeflection: 0.1, angularDeflection: 0.5 };
  assert.deepEqual(stray!.brep!.outline!(o), faceOutlines(stray!.brep!.model, stray!.origin, o));
  assert.deepEqual(stray!.brep!.outline!({ ...o, faces: new Set([8]) }),
    faceOutlines(stray!.brep!.model, stray!.origin, o, new Set([8])));
});

test('healScene with parts healing at once: diagnostics in the parts\' order however they finish, each part its own '
  + 'result, at most `concurrency` at a time', async () => {
  const { healTestScene } = await import('./scene.ts');
  const serial = healTestScene(), parallel = healTestScene();
  await healScene(serial);
  let running = 0, most = 0;
  await healScene(parallel, { concurrency: 3, healer: async (req, progress) => {
    most = Math.max(most, ++running);
    // The first part last.
    await new Promise((r) => setTimeout(r, req.source!.id === 100 ? 60 : 10));
    const r = await healPart(req.model, { ...req.options, progress }, undefined, req.source);
    running--;
    return r;
  } });
  assert.equal(most, 3);
  assert.deepEqual(parallel.diagnostics, serial.diagnostics);
  assert.ok(serial.diagnostics.length >= 3);
  for (const [i, p] of parallel.parts.entries()) {
    assert.deepEqual(new Uint8Array(p.brep!.model.buffer), new Uint8Array(serial.parts[i]!.brep!.model.buffer));
  }
});

for (const concurrency of [1, 3]) {
  test(`healScene, concurrency ${concurrency}, order 'largest': the parts healed largest model first (ties in file `
    + 'order), every model, analysis and diagnostic the same as in file order', async () => {
    const { healTestScene } = await import('./scene.ts');
    const file = healTestScene(), largest = healTestScene();
    const sizes = largest.parts.map((p) => p.brep!.model.buffer.byteLength);
    assert.ok(new Set(sizes).size > 1, `${sizes}`);
    const started: number[] = [];
    await healScene(file, { concurrency });
    await healScene(largest, { concurrency, order: 'largest', healer: async (req, progress) => {
      started.push(req.source!.id - 100);
      return healPart(req.model, { ...req.options, progress }, undefined, req.source);
    } });
    // (Each started no smaller than the one before, an equal one after it in file order.)
    assert.equal(started.length, sizes.length);
    for (let j = 1; j < started.length; j++) {
      const a = started[j - 1]!, b = started[j]!;
      assert.ok(sizes[a]! > sizes[b]! || (sizes[a] === sizes[b] && a < b), `${started} by ${sizes}`);
    }
    assert.notDeepEqual(started, sizes.map((_, k) => k));
    assert.deepEqual(largest.diagnostics, file.diagnostics);
    for (const [i, p] of largest.parts.entries()) {
      const q = file.parts[i]!.brep!;
      assert.deepEqual(new Uint8Array(p.brep!.model.buffer), new Uint8Array(q.model.buffer));
      assert.deepEqual(p.brep!.analysis && new Uint8Array(p.brep!.analysis.buffer),
        q.analysis && new Uint8Array(q.analysis.buffer));
    }
  });
}

test('healScene: a throw healing here propagates (a caller bug or a trap), unlike a healer elsewhere', async () => {
  const { healTestScene } = await import('./scene.ts');
  const scene = healTestScene();
  scene.parts[1]!.brep!.model = { ...scene.parts[1]!.brep!.model, buffer: new ArrayBuffer(3) };
  await assert.rejects(healScene(scene));
});

test('poolHealer: healJob in the pool by the module given, its progress passed, within HEAL_CPU_TIMEOUT_MS of CPU '
  + 'and HEAL_TIMEOUT_MS of wall time', async () => {
  const { HEAL_CPU_TIMEOUT_MS, HEAL_TIMEOUT_MS, poolHealer } = await import('../src/index.ts');
  const calls: unknown[][] = [];
  const said: string[] = [];
  const pool = { run: async <T>(...a: unknown[]) => {
    calls.push(a);
    (a[2] as { onProgress: (m: string) => void }).onProgress('half way');
    return 'healed' as T;
  } };
  const req = { model: {} as never, options: {} };
  assert.equal(await poolHealer(pool, 'the-module')(req, (m) => said.push(m)), 'healed');
  assert.deepEqual(calls[0]!.slice(0, 2), [{ module: 'the-module', export: 'healJob' }, req]);
  const opts = calls[0]![2] as { timeoutMs: number; cpuTimeoutMs: number };
  assert.deepEqual([opts.timeoutMs, opts.cpuTimeoutMs], [HEAL_TIMEOUT_MS, HEAL_CPU_TIMEOUT_MS]);
  assert.ok(HEAL_TIMEOUT_MS > HEAL_CPU_TIMEOUT_MS);
  assert.deepEqual(said, ['half way']);
});

test('healing time: healPart\'s wall ms, set on each part healScene heals (healMs), cleared where its healing fails',
  async () => {
  const geom = await (await import('@ncotb/cad-geom')).init();
  const { cylinderSide } = await import('./models.ts');
  const t0 = performance.now(), r = await healPart(cylinderSide().finish(), {}, geom), t1 = performance.now();
  assert.ok(r.ms > 0 && r.ms <= t1 - t0, `${r.ms} within ${t1 - t0}`);
  // (Its early returns timed too: healing off.)
  assert.ok((await healPart(cylinderSide().finish(), { heal: false })).ms >= 0);
  const part = () => ({ brep: { model: cylinderSide().finish(), format: 'step', healMs: 7 }, sources: [] });
  const scene = { parts: [part(), part(), { sources: [] }], diagnostics: [] } as unknown as
    import('@ncotb/cad-scene').Scene;
  let n = 0;
  await healScene(scene, { healer: async (req) => {
    if (n++ === 1) throw new Error('worker died');
    return { model: req.model, changed: false, diagnostics: [], ms: 42 };
  } });
  assert.deepEqual(scene.parts.map((p) => p.brep?.healMs), [42, undefined, undefined]);
  // Healed here, healScene's own healPart: its time.
  const here = { parts: [part()], diagnostics: [] } as unknown as import('@ncotb/cad-scene').Scene;
  await healScene(here, {}, geom);
  assert.ok(here.parts[0]!.brep!.healMs! > 0 && here.parts[0]!.brep!.healMs !== 7);
});
