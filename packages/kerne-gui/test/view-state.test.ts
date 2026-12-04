import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_RENDER } from '../src/style.ts';
import { fromQuery, renderChanges, toQuery, type ViewState } from '../src/view-state.ts';

const roundTrip = (s: ViewState) => fromQuery(new URLSearchParams(toQuery(s)));

test('view state: every field through the query and back; numbers to 6 decimals; repeated paths kept in order', () => {
  const s: ViewState = {
    view: 'top',
    camera: { position: [1.23456789, -2, 3], target: [0, 0, 0.5], up: [0, 0, 1], height: 125.5 },
    cut: { x: { at: 12.5, flip: false }, z: { at: -3, flip: true } }, caps: false,
    render: { ao: false, smaa: true, edges: false, vertices: true, shininess: 50, aoIntensity: 2.5,
      aoRadius: 16, aoQuality: 'Low', edgeStyle: 'thin', edgeWidth: 2.5, specular: 0.25, ambient: 0.8, light: 3,
      capStyle: 'parts', hatchWidth: 2.25, depthOffset: 0, highlightWidth: 5, highlightColor: '#00ff7f',
      selectionColor: '#a0b1c2', alertColor: '#c00000', revealAlpha: 0.25 },
    tree: { open: false, detail: true }, pick: 'detail', instances: true,
    hidden: ['as1/plate', 'as1/a%2Fb:2/nut'], shown: ['as1/plate/edges'],
    opacity: [{ path: 'as1/a%2Fb:2/nut', alpha: 0.3 }, { path: 'as1/rod', alpha: 'default' },
      { path: 'as1/bolt', alpha: 1 }], triangleEdges: [{ path: 'as1/a%2Fb:2/nut', on: true },
      { path: 'as1/rod', on: false }], revealed: ['as1/rod', 'as1/a%2Fb:2/nut'], unrevealed: ['as1/rod/face#78'],
    selected: ['as1/rod/face#78'],
  };
  const { state, problems } = roundTrip(s);
  assert.deepEqual(problems, []);
  assert.deepEqual(state, { ...s, camera: { ...s.camera!, position: [1.234568, -2, 3] } });
  // Through a real address and back (paths with %, /, : survive the URL's own encoding).
  const url = new URL('http://h/?model=as1.stp');
  for (const [k, v] of toQuery(s)) url.searchParams.append(k, v);
  assert.deepEqual(fromQuery(new URL(url.href).searchParams).state.hidden, s.hidden);
  assert.deepEqual(fromQuery(new URL(url.href).searchParams).state.opacity, s.opacity);
  // Absent fields stay absent; an empty cut list says every plane is off.
  assert.deepEqual(roundTrip({}).state, {});
  assert.deepEqual(roundTrip({ cut: {} }).state, { cut: {} });
  // The camera's pan: two more numbers, read back; ten still read (no pan).
  const panned = roundTrip({ camera: { ...s.camera!, pan: [12.5, -3] } }).state.camera!;
  assert.deepEqual(panned.pan, [12.5, -3]);
  assert.equal(roundTrip({ camera: s.camera! }).state.camera!.pan, undefined);
  assert.equal(fromQuery(new URLSearchParams('camera=1,2,3,4,5,6,7,8,9,10,11')).problems.length, 1);
  // Older links' centring (removed) is passed over.
  assert.deepEqual(fromQuery(new URLSearchParams('centered=1&caps=0')), { state: { caps: false }, problems: [] });
});

test('view state: malformed values left out, each with a message', () => {
  const { state, problems } = fromQuery(new URLSearchParams('view=sideways&camera=1,2,3&cut=w:1&cut=x:a&cut=y:1:up'
    + '&aoQuality=Best&shininess=-1&pick=face&tree=0&edgeStyle=bold&capStyle=onshape&specular=-1&hatchWidth=x'
    + '&highlightColor=%23ffe100&selectionColor=fff&alertColor=red'));
  assert.deepEqual(state, { cut: {}, tree: { open: false } });
  assert.equal(problems.length, 15, problems.join('\n'));
  // Colours: six hex digits, either case, kept as `#` and lower case.
  assert.deepEqual(fromQuery(new URLSearchParams('highlightColor=FFE100')).state, { render: { highlightColor:
    '#ffe100' } });
  assert.deepEqual(fromQuery(new URLSearchParams('camera=0,0,1,0,0,0,0,1,0,0')).problems.length, 1);
  // Opacities: a number from 0 to 1, or default (the file's), then a path.
  const alpha = fromQuery(new URLSearchParams('alpha=2:a&alpha=x:a&alpha=0.5:&alpha=a&alpha=-0.1:a&alpha=0:a:2' +
    '&alpha=default:b&alpha=Default:b'));
  assert.deepEqual([alpha.state.opacity, alpha.problems.length], [[{ path: 'a:2', alpha: 0 },
    { path: 'b', alpha: 'default' }], 6]);
  // The views by name, the iso views in the file's axes too.
  for (const view of ['front', 'iso', 'isoX', 'isoY', 'isoZ']) {
    assert.deepEqual(fromQuery(new URLSearchParams(`view=${view}`)), { state: { view }, problems: [] });
  }
  const tri = fromQuery(new URLSearchParams('tri=on:a:2&tri=yes:a&tri=off:&tri=a'));
  assert.deepEqual([tri.state.triangleEdges, tri.problems.length], [[{ path: 'a:2', on: true }], 3]);
});

test('render changes: only what differs from the defaults', () => {
  assert.deepEqual(renderChanges(DEFAULT_RENDER), {});
  assert.deepEqual(renderChanges({ ...DEFAULT_RENDER, ao: false, shininess: 10 }), { ao: false, shininess: 10 });
  // Caps in part colours by default, so a link to the drawing style says so.
  assert.deepEqual(renderChanges({ ...DEFAULT_RENDER, capStyle: 'drawing' }), { capStyle: 'drawing' });
  assert.equal(DEFAULT_RENDER.capStyle, 'parts');
});

test('backendsFromQuery: backend= and fallback= by name, minAngle= and keepFailing= only where tess-kerne meshes; '
  + 'what\'s malformed said and left out', async () => {
  const { backendsFromQuery } = await import('../src/view-state.ts');
  const occt = { backend: 'occt', fallback: 'smlib' } as const;
  const kerne = { backend: 'kerne', fallback: 'smlib' } as const;
  const q = (s: string, cur: { backend: 'occt' | 'kerne'; fallback: 'smlib' } = occt) =>
    backendsFromQuery(new URLSearchParams(s), cur);
  assert.deepEqual(q(''), { problems: [] });
  assert.deepEqual(q('backend=kerne'), { meshing: { backend: 'kerne' }, problems: [] });
  assert.deepEqual(q('backend=occt&fallback=none'), { meshing: { backend: 'occt', fallback: 'none' }, problems: [] });
  assert.deepEqual(q('backend=gone'), { problems: ['backend: not one of occt, smlib, kerne: gone'] });
  assert.deepEqual(q('backend=kerne&minAngle=0&keepFailing=1'), { meshing: { backend: 'kerne', minAngle: 0,
    keepFailing: true }, problems: [] });
  // The fallback's tess-kerne counts; so do the settings' backends where the address names none.
  assert.deepEqual(q('fallback=kerne&minAngle=20.5'), { meshing: { fallback: 'kerne', minAngle: 20.5 }, problems: [] });
  assert.deepEqual(q('keepFailing=1', kerne), { meshing: { keepFailing: true }, problems: [] });
  assert.deepEqual(q('keepFailing=0'), { meshing: { keepFailing: false }, problems: [] });
  // The target: one of the three, else said and left out.
  assert.deepEqual(q('target=analysis'), { meshing: { target: 'analysis' }, problems: [] });
  assert.deepEqual(q('target=print'), { problems: ['target: not one of rendering, manufacturing, analysis: print'] });
  assert.deepEqual(q('minAngle=5&keepFailing=1'), { problems: [
    'minAngle: only tess-kerne (backend=kerne or fallback=kerne) reads it: ignored',
    'keepFailing: only tess-kerne (backend=kerne or fallback=kerne) has it: ignored'] });
  // A backend of the address's own replaces the settings' tess-kerne.
  assert.deepEqual(q('backend=occt&minAngle=5', kerne), { meshing: { backend: 'occt' }, problems: [
    'minAngle: only tess-kerne (backend=kerne or fallback=kerne) reads it: ignored'] });
  for (const v of ['31', '-1', 'x', '']) {
    assert.deepEqual(q(`minAngle=${v}`, kerne), { problems: [`minAngle: not a number of degrees from 0 to 30: ${v}`] });
  }
  assert.deepEqual(q('backend=ours&fallback=cad'), { problems: ['backend: not one of occt, smlib, kerne: ours',
    'fallback: not one of occt, smlib, kerne, none: cad'] });
});

test('deflectionFromQuery: profile= by name, linearDeflection=, angularDeflection= and edgeAngularDeflection= making '
  + 'it custom (the others the settings\': the angles independent), what\'s malformed said and left out; '
  + 'deflectionQuery writes what it reads back', async () => {
  const { deflectionFromQuery, deflectionQuery } = await import('../src/view-state.ts');
  const { profileSettings } = await import('../src/tessellation.ts');
  const cur = { linearDeflection: 0.1, angularDeflection: 17, edgeAngularDeflection: 6 };
  const q = (s: string) => deflectionFromQuery(new URLSearchParams(s), cur);
  assert.deepEqual(q(''), { problems: [] });
  assert.deepEqual(q('profile=fine'), { meshing: profileSettings('fine'), problems: [] });
  assert.deepEqual(q('profile=coarse'), { meshing: profileSettings('coarse'), problems: [] });
  assert.deepEqual(q('profile=custom'), { meshing: { profile: 'custom', ...cur }, problems: [] });
  // Below the control's least (0.001 mm): a deflection that fails a face by construction.
  assert.deepEqual(q('linearDeflection=1.2e-6'), { meshing: { profile: 'custom', linearDeflection: 1.2e-6,
    angularDeflection: 17, edgeAngularDeflection: 6 }, problems: [] });
  // The faces' angle alone keeps the edges', and the edges' alone the faces'.
  assert.deepEqual(q('angularDeflection=90'), { meshing: { profile: 'custom', linearDeflection: 0.1,
    angularDeflection: 90, edgeAngularDeflection: 6 }, problems: [] });
  assert.deepEqual(q('edgeAngularDeflection=2.5'), { meshing: { profile: 'custom', linearDeflection: 0.1,
    angularDeflection: 17, edgeAngularDeflection: 2.5 }, problems: [] });
  assert.deepEqual(q('linearDeflection=0.5&angularDeflection=20&edgeAngularDeflection=90&profile=custom'), { meshing: {
    profile: 'custom', linearDeflection: 0.5, angularDeflection: 20, edgeAngularDeflection: 90 }, problems: [] });
  assert.deepEqual(q('profile=fine&linearDeflection=0.5'), { meshing: { profile: 'custom', linearDeflection: 0.5,
    angularDeflection: 17, edgeAngularDeflection: 6 }, problems: ['profile=fine with a deflection: custom'] });
  assert.deepEqual(q('profile=fine&edgeAngularDeflection=3'), { meshing: { profile: 'custom', linearDeflection: 0.1,
    angularDeflection: 17, edgeAngularDeflection: 3 }, problems: ['profile=fine with a deflection: custom'] });
  assert.deepEqual(q('profile=best'), { problems: ['profile: not one of coarse, medium, fine, custom: best'] });
  for (const v of ['0', '-1', 'x', '', 'Infinity']) {
    assert.deepEqual(q(`linearDeflection=${v}`), { problems: [
      `linearDeflection: not a positive number of millimetres: ${v}`] });
  }
  for (const k of ['angularDeflection', 'edgeAngularDeflection']) {
    for (const v of ['0', '91', 'x']) {
      assert.deepEqual(q(`${k}=${v}`), { problems: [`${k}: not a number of degrees above 0, at most 90: ${v}`] });
    }
  }
  // A bad deflection beside a good one: the good one, custom.
  assert.deepEqual(q('linearDeflection=x&angularDeflection=30'), { meshing: { profile: 'custom', linearDeflection: 0.1,
    angularDeflection: 30, edgeAngularDeflection: 6 }, problems: ['linearDeflection: not a positive number of '
    + 'millimetres: x'] });
  assert.deepEqual(q('edgeAngularDeflection=-2&angularDeflection=30'), { meshing: { profile: 'custom',
    linearDeflection: 0.1, angularDeflection: 30, edgeAngularDeflection: 6 }, problems: ['edgeAngularDeflection: not '
    + 'a number of degrees above 0, at most 90: -2'] });
  // Written back: the device's profile not at all, another by name, custom by its deflections; each read back.
  assert.deepEqual(deflectionQuery(profileSettings('medium'), 'medium'), []);
  assert.deepEqual(deflectionQuery(profileSettings('medium'), 'coarse'), [['profile', 'medium']]);
  // No device profile (Include device defaults): always written, the device's too.
  assert.deepEqual(deflectionQuery(profileSettings('medium')), [['profile', 'medium']]);
  assert.deepEqual(deflectionQuery({ profile: 'custom', linearDeflection: 0.5, angularDeflection: 20,
    edgeAngularDeflection: 4 }), [['linearDeflection', '0.5'], ['angularDeflection', '20'],
    ['edgeAngularDeflection', '4']]);
  // An older model's, meshed without the edges' angle: the one it was meshed with, half the faces'.
  assert.deepEqual(deflectionQuery({ profile: 'custom', linearDeflection: 0.5, angularDeflection: 20 }),
    [['linearDeflection', '0.5'], ['angularDeflection', '20'], ['edgeAngularDeflection', '10']]);
  for (const m of [profileSettings('fine'), { profile: 'custom' as const, linearDeflection: 1.2e-6,
    angularDeflection: 22.5, edgeAngularDeflection: 40 }]) {
    const back = deflectionFromQuery(new URLSearchParams(deflectionQuery(m, 'medium')), cur);
    assert.deepEqual(back, { meshing: m, problems: [] });
  }
});

test('withEdgeAngle: the faces\' angle given without the edges\' (an older recording\'s): a profile\'s own, custom '
  + 'half the faces\'; anything else as given', async () => {
  const { profileSettings, withEdgeAngle } = await import('../src/tessellation.ts');
  assert.deepEqual(withEdgeAngle({ profile: 'custom', angularDeflection: 20 }), { profile: 'custom',
    angularDeflection: 20, edgeAngularDeflection: 10 });
  assert.deepEqual(withEdgeAngle({ angularDeflection: 20 }), { angularDeflection: 20, edgeAngularDeflection: 10 });
  // (A profile's own edges' angle, not half the angle given: here they differ.)
  assert.deepEqual(withEdgeAngle({ profile: 'coarse', angularDeflection: 20 }), { profile: 'coarse',
    angularDeflection: 20, edgeAngularDeflection: profileSettings('coarse').edgeAngularDeflection });
  assert.equal(profileSettings('coarse').edgeAngularDeflection, 15);
  assert.equal(profileSettings('fine').edgeAngularDeflection, 3.75);
  const given = { profile: 'custom' as const, angularDeflection: 20, edgeAngularDeflection: 30 };
  assert.equal(withEdgeAngle(given), given);
  const none = { profile: 'custom' as const, backend: 'occt' };
  assert.equal(withEdgeAngle(none), none);
});

test('the settings\' tess-kerne: its minAngle asked (radians) only where it meshes and not its own default; the '
  + 'level wanted with it, else the rendering target\'s, and the target; its debugging switch only where it meshes',
async () => {
  const { defaultSettings, keepsFailing, minAngleOf, usesKerne, wantedOf } = await import('../src/tessellation.ts');
  const { DEFAULT_MIN_ANGLE_DEGREES } = await import('@ncotb/tess-kerne/options');
  const { TARGETS } = await import('@ncotb/cad-scene');
  const d = defaultSettings('medium');
  assert.equal(d.backend, 'kerne');
  assert.equal(d.fallback, 'smlib');
  assert.equal(d.minAngle, DEFAULT_MIN_ANGLE_DEGREES);
  assert.equal(d.keepFailing, false);
  const s = (o: object) => ({ ...d, ...o });
  const occt = s({ backend: 'occt' });
  assert.ok(usesKerne(d) && !usesKerne(occt) && usesKerne(s({ backend: 'occt', fallback: 'kerne' })));
  // (A fallback that is the backend is none.)
  assert.ok(!usesKerne(s({ backend: 'occt', fallback: 'none' })));
  assert.equal(minAngleOf(s({ backend: 'occt', minAngle: 5 })), undefined);
  assert.equal(minAngleOf(d), undefined);
  assert.equal(minAngleOf(s({ backend: 'kerne', minAngle: 0 })), 0);
  assert.equal(minAngleOf(s({ backend: 'occt', fallback: 'kerne', minAngle: 18 })), Math.PI / 10);
  assert.equal(minAngleOf({ backend: 'kerne', fallback: 'none' }), undefined, 'an older recording\'s settings');
  // (The rendering target's smallest angle where none is asked: tessellateScene asks that then.)
  const own = TARGETS.rendering.meshing.minAngle;
  // (Edges at half the faces' angle: meshDeflections fills it in.)
  const angles = { angularDeflection: Math.PI / 12, edgeAngularDeflection: Math.PI / 24 };
  assert.deepEqual(wantedOf(d), { linearDeflection: 0.1, ...angles, minAngle: own, target: 'rendering' });
  assert.deepEqual(wantedOf(occt), wantedOf(d));
  assert.deepEqual(wantedOf(s({ minAngle: 0 })), { linearDeflection: 0.1, ...angles, minAngle: 0,
    target: 'rendering' });
  // Another target: asked for, its smallest angle where none is asked; an older recording's settings, rendering.
  assert.equal(d.target, 'rendering');
  assert.deepEqual(wantedOf(s({ target: 'analysis' })), { linearDeflection: 0.1, ...angles,
    minAngle: TARGETS.analysis.meshing.minAngle, target: 'analysis' });
  const { target: _, ...older } = d;
  assert.equal(wantedOf(older as typeof d).target, 'rendering');
  // The debugging switch on: no target (its kept faces shown, not withheld), so no smallest angle but one asked.
  assert.deepEqual(wantedOf(s({ keepFailing: true })), { linearDeflection: 0.1, ...angles });
  assert.deepEqual(wantedOf(s({ keepFailing: true, minAngle: 0 })), { linearDeflection: 0.1, ...angles,
    minAngle: 0 });
  assert.equal(wantedOf(s({ backend: 'occt', keepFailing: true })).target, 'rendering');
  // A backend the viewer no longer has (in an older recording): the default's, quietly; the rest kept.
  const { knownBackends } = await import('../src/tessellation.ts');
  assert.deepEqual(knownBackends({ backend: 'gone', fallback: 'gone', profile: 'fine' } as unknown as Partial<typeof d>),
    { backend: 'kerne', fallback: 'smlib', profile: 'fine' });
  assert.deepEqual(knownBackends({ backend: 'occt', fallback: 'none' }), { backend: 'occt', fallback: 'none' });
  assert.deepEqual(knownBackends({ profile: 'coarse' } as Partial<typeof d>), { profile: 'coarse' });
  assert.ok(!keepsFailing(s({ backend: 'occt', keepFailing: true })) && keepsFailing(s({ keepFailing: true }))
    && !keepsFailing(d));
});

test('healingFromQuery: heal=1 or 0, healOn and healOff from the defaults turning healing on, what\'s malformed '
  + 'said and left out', async () => {
  const { healingFromQuery } = await import('../src/view-state.ts');
  const { defaultFixes } = await import('../src/tessellation.ts');
  const q = (s: string) => healingFromQuery(new URLSearchParams(s));
  const d = defaultFixes();
  assert.deepEqual(q(''), { problems: [] });
  assert.deepEqual(q('heal=1'), { meshing: { heal: true, healFixes: d }, problems: [] });
  assert.deepEqual(q('heal=0'), { meshing: { heal: false, healFixes: d }, problems: [] });
  assert.deepEqual(q('healOff=strayPole,pcurveEnds'), { meshing: { heal: true, healFixes: { ...d, strayPole: false,
    pcurveEnds: false } }, problems: [] });
  // pcurveMissing: an alias of elementary and free-form.
  const both = { pcurveMissingOnElementary: true, pcurveMissingOnFreeForm: true };
  assert.deepEqual(q('heal=1&healOn=pcurveMissing'), { meshing: { heal: true, healFixes: { ...d, ...both } },
    problems: [] });
  assert.deepEqual(q('healOn=pcurveMissingOnFreeForm'), { meshing: { heal: true, healFixes: { ...d,
    pcurveMissingOnFreeForm: true } }, problems: [] });
  assert.deepEqual(q('healOn=nope,pcurveMissing'), { meshing: { heal: true, healFixes: { ...d, ...both } },
    problems: [`healOn: not one of strayPole, pcurveMissingOnPlane, pcurveMissingOnElementary, `
      + 'pcurveMissingOnFreeForm, pcurveReparam, pcurveReplace, pcurveEnds, edgeTolerance, vertexTolerance, '
      + 'orientShells, pcurveTight, coincidentEdges, trimOvershoot, vertexOnEdge, vertexSplit, looseSide, poleClose, '
      + 'shortEdgeCollapse, sliverCollapse, segmentJoin, loopSense: nope'] });
  assert.deepEqual(q('healOn=strayPole,pcurveMissing&healOff=strayPole'), { meshing: { heal: true, healFixes: { ...d,
    ...both } }, problems: ['healOn and healOff: strayPole in both, left as it is'] });
  assert.deepEqual(q('heal=0&healOff=strayPole'), { meshing: { heal: false, healFixes: d },
    problems: ['heal=0 with healOn, healOff or healFit: ignored'] });
  assert.deepEqual(q('healFit=0.01'), { meshing: { heal: true, healFixes: d, healFit: 0.01 }, problems: [] });
  assert.deepEqual(q('heal=1&healFit=0'), { meshing: { heal: true, healFixes: d },
    problems: ['healFit: not a positive number of mm: 0'] });
  assert.deepEqual(q('healFit=x'), { problems: ['healFit: not a positive number of mm: x'] });
  assert.deepEqual(q('heal=0&healFit=1'), { meshing: { heal: false, healFixes: d },
    problems: ['heal=0 with healOn, healOff or healFit: ignored'] });
  assert.deepEqual(q('healOff=nope'), { problems: ['healOff: not one of strayPole, pcurveMissingOnPlane, '
    + 'pcurveMissingOnElementary, pcurveMissingOnFreeForm, pcurveReparam, pcurveReplace, pcurveEnds, edgeTolerance, '
    + 'vertexTolerance, orientShells, pcurveTight, coincidentEdges, trimOvershoot, vertexOnEdge, '
    + 'vertexSplit, looseSide, poleClose, shortEdgeCollapse, sliverCollapse, segmentJoin, loopSense: nope'] });
});

test('healingOf: the fixes on, and the fit tolerance where it isn\'t cad-heal\'s default (an older recording\'s none)',
  async () => {
  const { defaultFixes, healingOf } = await import('../src/tessellation.ts');
  const { PCURVE_FIT_TOLERANCE } = await import('@ncotb/cad-heal/options');
  const on = { heal: true, healFixes: defaultFixes() };
  assert.equal(healingOf(on), healingOf({ ...on, healFit: PCURVE_FIT_TOLERANCE }), 'the default: no fit said');
  assert.equal(healingOf({ ...on, healFit: 0.01 }), `${healingOf(on)};fit=0.01`);
  assert.equal(healingOf({ heal: false, healFit: 0.01 }), '');
});
