import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { AXIS_PIXELS, axisSymbol, axisView, backingColour, bandSpan, besideSide, CORNER_MARK, CUBE_GAP, CUBE_REACH,
  CUBE_SIZE, cubeFaces, cubeFeatureAt, cubeMark, Gnomon, GNOMON_EXTENT, gnomonShown, hull, LABEL_BOX, LABEL_GAP,
  labelsLayout, layoutLabels, MAX_CUBE_NUDGE, NUDGE_SPEED, nudgesOf, project, sameTurn, stepNudges, SYMBOL, TOUCH_REACH }
  from '../src/gnomon.ts';

const near = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) < 1e-12, `${what}: ${a} vs ${b}`);

/**
 * The smallest sphere holding the origin and three tips is centred where the gnomon turns (its scene's origin): the
 * tips equally far from it, in their own plane (a centre off it is farther from all three), the origin no farther.
 */
function assertCentred(g: Gnomon): void {
  const [o, x, y, z] = g.points as [THREE.Vector3, THREE.Vector3, THREE.Vector3, THREE.Vector3];
  const r = x.length();
  near(r, Math.sqrt(6) / 3, 'radius');
  near(y.length(), r, 'Y tip');
  near(z.length(), r, 'Z tip');
  const normal = new THREE.Vector3().subVectors(y, x).cross(new THREE.Vector3().subVectors(z, x)).normalize();
  near(normal.dot(x), 0, 'centre in the tips\' plane');
  assert.ok(o.length() <= r + 1e-12, `origin inside: ${o.length()}`);
}

test('the gnomon: the world\'s axes where the file has none, centred on the smallest sphere round its points', () => {
  const g = new Gnomon();
  g.set(undefined, new THREE.Matrix4());
  assertCentred(g);
  const [o, x, y, z] = g.points as THREE.Vector3[];
  // Each tip one unit from the origin along its axis.
  for (const [tip, axis] of [[x, [1, 0, 0]], [y, [0, 1, 0]], [z, [0, 0, 1]]] as const) {
    const d = new THREE.Vector3().subVectors(tip!, o!);
    for (let i = 0; i < 3; i++) near(d.getComponent(i), axis[i]!, `${tip === x ? 'X' : tip === y ? 'Y' : 'Z'}[${i}]`);
  }
});

test('the gnomon: a file\'s Y up as the scene\'s Z, under the model\'s turn; its scale and place dropped', () => {
  const g = new Gnomon();
  // glTF's axes in the scene's: X -> X, Y -> Z, Z -> -Y.
  const yUp = [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1];
  g.set(yUp, new THREE.Matrix4());
  assertCentred(g);
  const dir = (k: number) => new THREE.Vector3().subVectors(g.points[k]!, g.points[0]!);
  assert.deepEqual(dir(2).toArray().map((v) => Math.round(v)), [0, 0, 1]);
  assert.deepEqual(dir(3).toArray().map((v) => Math.round(v)), [0, -1, 0]);
  // The model turned 90 degrees about Z, scaled by 3 and moved: the file's X along the world's Y, lengths 1.
  const world = new THREE.Matrix4().compose(new THREE.Vector3(10, 20, 30),
    new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2), new THREE.Vector3(3, 3, 3));
  g.set(yUp, world);
  assertCentred(g);
  const x = dir(1);
  near(x.x, 0, 'X.x');
  near(x.y, 1, 'X.y');
  near(x.z, 0, 'X.z');
  near(dir(3).x, 1, 'Z.x');
});

test('the gnomon starts shown, unless remembered hidden; off in check and shot pages; ?gnomon= decides', () => {
  assert.equal(gnomonShown('', null), true);
  assert.equal(gnomonShown('?model=a.stp', '1'), true);
  assert.equal(gnomonShown('', '0'), false);
  assert.equal(gnomonShown('?check', null), false);
  assert.equal(gnomonShown('?controls=0', null), false);
  assert.equal(gnomonShown('?controls=1', null), true);
  assert.equal(gnomonShown('?check&gnomon=1', '0'), true);
  assert.equal(gnomonShown('?gnomon=0', '1'), false);
  // The view cube's the same way, by ?cube.
  assert.equal(gnomonShown('', null, 'cube'), true);
  assert.equal(gnomonShown('', '0', 'cube'), false);
  assert.equal(gnomonShown('?check', null, 'cube'), false);
  assert.equal(gnomonShown('?check&cube=1&gnomon=0', null, 'cube'), true);
  assert.equal(gnomonShown('?cube=0', '1', 'cube'), false);
});

test("the view cube's corners and edges: within CUBE_REACH of where they're drawn, either side, seen ones alone",
  () => {
  // Looking down Z (its high face toward the viewer alone), the cube a 20-pixel square: the corners at z = 1 over those
  // at z = 0, which are behind.
  const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((c) => ({ x: (c & 1) * 20, y: (c >> 1 & 1) * 20 }));
  const front = [false, false, false, false, false, true];
  const at = (x: number, y: number) => cubeFeatureAt({ x, y }, corners, front);
  // A corner: the seen one (z = 1), inside the cube or outside it alike.
  assert.deepEqual(at(0, 0), [-1, -1, 1]);
  assert.deepEqual(at(3, 3), [-1, -1, 1]);
  assert.deepEqual(at(-4, -4), [-1, -1, 1]);
  assert.deepEqual(at(20 + CUBE_REACH.corner - 0.5, 20), [1, 1, 1]);
  // An edge: along X at y = 0 (z = 1), either side of it; along Y at x = 20.
  assert.deepEqual(at(10, 3), [0, -1, 1]);
  assert.deepEqual(at(10, -3), [0, -1, 1]);
  assert.deepEqual(at(10, -CUBE_REACH.edge + 0.1), [0, -1, 1]);
  assert.deepEqual(at(23, 10), [1, 0, 1]);
  // Neither: a face's middle, or beyond reach.
  assert.equal(at(10, 10), undefined);
  assert.equal(at(10, -CUBE_REACH.edge - 0.1), undefined);
  assert.equal(at(-6, -6), undefined);
  // Nothing seen (every face away): nothing.
  assert.equal(cubeFeatureAt({ x: 0, y: 0 }, corners, front.map(() => false)), undefined);
});

test("the view cube's faces: each lettered for the world's view facing it, upright as that view has it", () => {
  const key = (m: Map<string, { view: string; up: THREE.Vector3 }>) => Object.fromEntries([...m].map(([k, v]) =>
    [k, `${v.view} ${v.up.toArray().map((x) => Math.round(x) || 0).join(',')}`]));
  // The world's axes: front looks along +Y, so its face is -Y; top and bottom have Y up and down.
  assert.deepEqual(key(cubeFaces(new THREE.Matrix4())), { '1-': 'front 0,0,1', '1+': 'back 0,0,1',
    '0-': 'left 0,0,1', '0+': 'right 0,0,1', '2+': 'top 0,1,0', '2-': 'bottom 0,-1,0' });
  // A Y-up file (X -> X, Y -> Z, Z -> -Y): the world's -Y its +Z, the world's up its +Y.
  const yUp = new THREE.Matrix4().fromArray([1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1]);
  assert.deepEqual(key(cubeFaces(yUp)), { '2+': 'front 0,1,0', '2-': 'back 0,1,0', '0-': 'left 0,1,0',
    '0+': 'right 0,1,0', '1+': 'top 0,0,-1', '1-': 'bottom 0,0,1' });
  const g = new Gnomon();
  g.set(yUp.toArray(), new THREE.Matrix4());
  assert.equal(g.cubeView([0, 0, 1]), 'front');
  assert.equal(g.cubeView([0, -1, 0]), 'bottom');
  assert.equal(g.cubeView([1, 0, 1]), undefined);
  assert.equal(g.cubeView([1, 1, 1]), undefined);
  g.set(undefined, new THREE.Matrix4());
  assert.equal(g.cubeView([0, -1, 0]), 'front');
  assert.equal(g.cubeView([0, 0, -1]), 'bottom');
});

test('the view cube clear of an axis\'s symbol where the axes meet, looking along that axis', () => {
  // Its nearest corner CUBE_GAP along each other axis: past the symbol's ring and its stroke's outer half.
  assert.ok(CUBE_GAP * AXIS_PIXELS > SYMBOL.ring + SYMBOL.stroke / 2 + 1);
  assert.ok(CUBE_GAP + CUBE_SIZE < 1 + LABEL_GAP);
});

/**
 * Turns of the axes relative to the view: random ones (a fixed sequence), and views along every axis and diagonal at
 * every 15 degrees of roll, each also mirrored.
 */
function sampledTurns(): THREE.Matrix4[] {
  let seed = 1;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const turns: THREE.Matrix4[] = [];
  for (let i = 0; i < 50000; i++) {
    const q = new THREE.Quaternion(rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1).normalize();
    turns.push(new THREE.Matrix4().makeRotationFromQuaternion(q));
  }
  for (const a of [-1, 0, 1]) for (const b of [-1, 0, 1]) for (const c of [-1, 0, 1]) {
    if (!a && !b && !c) continue;
    const z = new THREE.Vector3(a, b, c).normalize();
    const up = Math.abs(z.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
    for (let r = 0; r < 24; r++) {
      const m = new THREE.Matrix4().lookAt(z, new THREE.Vector3(), up)
        .premultiply(new THREE.Matrix4().makeRotationAxis(z, r * Math.PI / 12));
      turns.push(m.invert());
    }
  }
  return turns.flatMap((t) => [t, t.clone().multiply(new THREE.Matrix4().makeScale(-1, 1, 1))]);
}

test('the labels: no two boxes overlap, nor the view cube (a label it would move far hidden), the origin\'s never '
  + 'moved, every layout inside GNOMON_EXTENT', () => {
  const reach = { left: 0, right: 0, down: 0, up: 0 };
  let overlap = 0, rose = 0, onCube = 0, moved = 0, hiddenTurns = 0;
  for (const t of sampledTurns()) for (const withCube of [false, true]) {
    const p = project(t), { tips, placements, origin, cube } = p;
    const { nudges, hidden } = labelsLayout(p, undefined, withCube);
    const without = layoutLabels(placements, origin, LABEL_BOX);
    // (The labels shown; a hidden one counts nowhere.)
    const labels = placements.flatMap((q, k) => hidden[k] ? [] : [{ x: q.x + nudges[k]!.x, y: q.y + nudges[k]!.y,
      k }]);
    if (hidden.some(Boolean)) hiddenTurns++;
    assert.ok(withCube || !hidden.some(Boolean), 'a label hidden without the cube');
    for (const l of labels) moved = Math.max(moved, Math.hypot(l.x - without[l.k]!.x, l.y - without[l.k]!.y));
    const all = [...labels, origin];
    if (withCube) {
      for (const l of labels) {
        const span = bandSpan(cube, l.y - LABEL_BOX / 2, l.y + LABEL_BOX / 2);
        if (span) onCube = Math.max(onCube, Math.min(l.x + LABEL_BOX / 2 - span.lo, span.hi - (l.x - LABEL_BOX / 2)));
      }
      for (const p of cube) {
        reach.left = Math.max(reach.left, -p.x);
        reach.right = Math.max(reach.right, p.x);
        reach.down = Math.max(reach.down, -p.y);
        reach.up = Math.max(reach.up, p.y);
      }
    }
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
      overlap = Math.max(overlap, Math.min(LABEL_BOX - Math.abs(all[i]!.x - all[j]!.x),
        LABEL_BOX - Math.abs(all[i]!.y - all[j]!.y)));
    }
    // (Labels only move sideways.)
    for (const l of labels) rose = Math.max(rose, Math.abs(l.y - placements[l.k]!.y));
    // The lines' ends and origin with their width, the boxes' edges.
    for (const [p, r] of [...[...tips, origin].map((q) => [q, 1] as const), ...labels.map((q) =>
      [q, LABEL_BOX / 2] as const)]) {
      reach.left = Math.max(reach.left, r - p.x);
      reach.right = Math.max(reach.right, p.x + r);
      reach.down = Math.max(reach.down, r - p.y);
      reach.up = Math.max(reach.up, p.y + r);
    }
  }
  console.log('reach', reach);
  assert.ok(overlap <= 1e-6, `boxes overlap by ${overlap}`);
  assert.ok(onCube <= 1e-6, `a label overlaps the cube by ${onCube}`);
  // No label shown moved far by the cube; some hidden for it.
  assert.ok(moved <= MAX_CUBE_NUDGE + 1e-6 && hiddenTurns > 0, `moved ${moved}, hidden in ${hiddenTurns} turns`);
  assert.equal(rose, 0, 'labels moved up or down');
  for (const k of ['left', 'right', 'down', 'up'] as const) {
    assert.ok(reach[k] <= GNOMON_EXTENT[k], `${k}: ${reach[k]} past ${GNOMON_EXTENT[k]}`);
    // (Not much room to spare: the box is the gnomon's.)
    assert.ok(reach[k] > GNOMON_EXTENT[k] - 2, `${k}: ${reach[k]} well inside ${GNOMON_EXTENT[k]}`);
  }
});

test('the labels: a pair nudged apart evenly, the way their points lie; one off the origin\'s box alone', () => {
  const o = { x: 100, y: 100 };
  // x a little right of y, both well away from the origin: each moves half, x to the right.
  const [x, y, z] = layoutLabels([{ x: 3, y: 0 }, { x: 0, y: 5 }, { x: 50, y: 50 }], o, 14);
  assert.deepEqual([x!.x, y!.x, z!.x], [3 + 5.5, 0 - 5.5, 50]);
  // Level: the lower index left.
  const [a, b] = layoutLabels([{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 50, y: 50 }], o, 14);
  assert.deepEqual([a!.x, b!.x], [-7, 7]);
  // On the origin's box: the label moves the whole way, the way it lies (or left, level), the box not at all.
  const [p] = layoutLabels([{ x: 2, y: 1 }, { x: -50, y: 0 }, { x: 50, y: 0 }], { x: 0, y: 0 }, 14);
  assert.deepEqual([p!.x, p!.y], [14, 1]);
  const [q] = layoutLabels([{ x: 0, y: 0 }, { x: -50, y: 0 }, { x: 50, y: 0 }], { x: 0, y: 0 }, 14);
  assert.equal(q!.x, -14);
});

test('the labels: beside the symbol, the side farthest from the other two, however its point lies', () => {
  const o = { x: 0, y: 0 };
  // z's point a little right of the origin, x's label off to the right, y's up: the old way right, now left.
  const pts = [{ x: 44, y: 0 }, { x: 0, y: 44 }, { x: 2, y: 1 }];
  assert.equal(layoutLabels(pts, o, 14)[2]!.x, 14);
  assert.equal(besideSide(pts, o, 14, 2), -1);
  assert.deepEqual(layoutLabels(pts, o, 14, 2)[2], { x: -14, y: 1 });
  // Mirrored: x's to the left, z's point a little left: right.
  const mirrored = [{ x: -44, y: 0 }, { x: 0, y: 44 }, { x: -2, y: 1 }];
  assert.deepEqual(layoutLabels(mirrored, o, 14, 2)[2], { x: 14, y: 1 });
  // By the nearer of the two: x's far right, y's near on the left: right, away from y, though x is farther from the
  // left side.
  assert.equal(besideSide([{ x: 300, y: 0 }, { x: -20, y: 20 }, { x: 0, y: 0 }], o, 14, 2), 1);
  // A tie (the two level either side): as the point lies.
  const level = [{ x: -44, y: 0 }, { x: 44, y: 0 }, { x: 2, y: 1 }];
  assert.equal(besideSide(level, o, 14, 2), 0);
  assert.equal(layoutLabels(level, o, 14, 2)[2]!.x, 14);
  // Only the label beside: another on the origin's box keeps the way its point lies.
  assert.equal(layoutLabels([{ x: 2, y: 1 }, { x: 0, y: 44 }, { x: 60, y: 60 }], o, 14, 2)[0]!.x, 14);
  // Only from the origin's box: overlapping another label, the label beside parts the way their points lie.
  const [p0, , p2] = layoutLabels([{ x: 30, y: 0 }, { x: 0, y: 44 }, { x: 33, y: 0 }], { x: -100, y: -100 }, 14, 2);
  assert.ok(p2!.x > p0!.x, JSON.stringify([p0, p2]));
  const [q0, q1] = layoutLabels([{ x: 33, y: 0 }, { x: 30, y: 0 }, { x: 0, y: 44 }], { x: -100, y: -100 }, 14, 0);
  assert.ok(q0!.x > q1!.x, JSON.stringify([q0, q1]));
});

test('the gnomon: the label beside a fading symbol away from the others, whichever way the axis leans', () => {
  // From the top, Y up (x's label right, y's up, z at the origin), tilted 6 degrees either way: the symbol partly
  // shown; z's label left of it both ways (the way its tip lies would flip it).
  for (const lean of [-0.1, 0.1]) {
    const g = new Gnomon();
    g.set(undefined, new THREE.Matrix4());
    g.advance(looking([lean, 0, 1], [0, 1, 0]), { now: 0 });
    const [x, , z, origin] = g.layout;
    assert.ok(g.symbol?.axis === 2 && g.symbol.opacity > 0 && g.symbol.opacity < 1, JSON.stringify(g.symbol));
    assert.ok(x!.x > origin!.x && Math.abs(z!.x - (origin!.x - LABEL_BOX)) < 1e-6, `${lean}: ${JSON.stringify(
      g.layout)}`);
  }
});

test('the gnomon: a flight\'s destination laid out with its symbol\'s label beside it, as settled there', () => {
  for (const lean of [-0.1, 0.1]) {
    const to = looking([lean, 0, 1], [0, 1, 0]);
    const g = new Gnomon();
    g.set(undefined, new THREE.Matrix4());
    g.advance(ISO, { now: 0 });
    g.advance(to, { now: 16, flight: { id: {}, to, s: 1 } });
    assert.ok(far(g.layout, settled(to)) < 1e-9, `${lean}: ${JSON.stringify([g.layout, settled(to)])}`);
  }
});

test('the labels: nudged again until nothing overlaps (a pair pushed onto the origin\'s box)', () => {
  // x and y overlap; parting them pushes x onto the origin's box, which pushes x back into y: more than one pass.
  const o = { x: -14, y: 0 };
  const [x, y, z] = layoutLabels([{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 80, y: 0 }], o, 14);
  const all = [x!, y!, z!, o];
  for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) {
    assert.ok(Math.abs(all[i]!.x - all[j]!.x) >= 14 - 1e-6, `${i} and ${j} overlap: ${JSON.stringify(all)}`);
  }
  assert.ok(o.x < x!.x && x!.x < y!.x, 'their order as their points lie');
});

test('a label\'s view: its axis at the viewer, or away if it already is; the same turn', () => {
  const world = new THREE.Matrix4();
  const back = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).normalize();
  assert.equal(axisView(0, world, back(0, -1, 0)), 'right');
  assert.equal(axisView(0, world, back(1, 0, 0)), 'left');
  assert.equal(axisView(1, world, back(0, -1, 0)), 'back');
  assert.equal(axisView(1, world, back(0, 1, 0)), 'front');
  assert.equal(axisView(2, world, back(1, -1, 1)), 'top');
  assert.equal(axisView(2, world, back(0, 0, 1)), 'bottom');
  // Within a degree counts as already; two degrees off doesn't.
  const tilt = (deg: number) => back(0, -Math.sin(deg * Math.PI / 180), Math.cos(deg * Math.PI / 180));
  assert.equal(axisView(2, world, tilt(0.9)), 'bottom');
  assert.equal(axisView(2, world, tilt(2)), 'top');
  // glTF's axes: its y the world's Z, its z the world's -Y.
  const yUp = new THREE.Matrix4().fromArray([1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1]);
  assert.equal(axisView(1, yUp, back(0, -1, 0)), 'top');
  assert.equal(axisView(2, yUp, back(1, 0, 0)), 'front');
  const q = new THREE.Quaternion().setFromAxisAngle(back(1, 2, 3), 0.7);
  assert.ok(sameTurn(q, q.clone().multiply(new THREE.Quaternion().setFromAxisAngle(back(0, 1, 0), 0.015))));
  assert.ok(!sameTurn(q, q.clone().multiply(new THREE.Quaternion().setFromAxisAngle(back(0, 1, 0), 0.03))));
  // (q and -q are one turn.)
  assert.ok(sameTurn(q, new THREE.Quaternion(-q.x, -q.y, -q.z, -q.w)));
});

test('a label\'s backing: a shade lighter than a dark background, darker than a light one', () => {
  const dark = new THREE.Color(0x404040), light = new THREE.Color(0xffffff);
  const [d, l] = [backingColour(dark), backingColour(light)];
  assert.ok(d.r > dark.r && d.g > dark.g && d.b > dark.b && d.r < 1, `dark: ${d.getHexString()}`);
  assert.ok(l.r < 1 && l.g < 1 && l.b < 1 && l.r > 0.5, `light: ${l.getHexString()}`);
  // (The background itself left as it was.)
  assert.equal(dark.getHex(), 0x404040);
});

/** A camera's turn looking from `dir` (from the target) with `up`. */
const looking = (dir: number[], up: number[]) => new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4()
  .lookAt(new THREE.Vector3().fromArray(dir), new THREE.Vector3(), new THREE.Vector3().fromArray(up)));
const ISO = looking([1, -1, 1], [0, 0, 1]), FRONT = looking([0, -1, 0], [0, 0, 1]);

/** The labels' layout as a fresh gnomon gives it at once for a turn (nothing to glide from). */
function settled(q: THREE.Quaternion): { x: number; y: number }[] {
  const g = new Gnomon();
  g.set(undefined, new THREE.Matrix4());
  g.advance(q, { now: 0 });
  return g.layout;
}

const far = (a: { x: number; y: number }[], b: { x: number; y: number }[]) =>
  Math.max(...a.map((p, k) => Math.hypot(p.x - b[k]!.x, p.y - b[k]!.y)));

test('nudges: stepped at most so far towards their places; the layout\'s less the placement points', () => {
  assert.deepEqual(stepNudges([{ x: 0, y: 0 }, { x: 1, y: 1 }], [{ x: 6, y: 8 }, { x: 1.5, y: 1 }], 5),
    [{ x: 3, y: 4 }, { x: 1.5, y: 1 }]);
  const p = { placements: [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 60, y: 60 }], origin: { x: -60, y: -60 } };
  assert.deepEqual(nudgesOf(p), [{ x: -5.5, y: 0 }, { x: 5.5, y: 0 }, { x: 0, y: 0 }]);
});

test('the labels turning freely: their nudges change at most NUDGE_SPEED, frames wanted till they\'re placed', () => {
  const g = new Gnomon();
  g.set(undefined, new THREE.Matrix4());
  g.advance(ISO, { now: 0 });
  assert.equal(g.moving, false);
  // At once to the front (as a fast drag might): the y label, now on the origin, glides aside.
  let t = 1000;
  g.advance(FRONT, { now: t });
  // (The placement points jump with the turn; the nudges, from the first frame after a pause, MAX_STEP's worth.)
  assert.ok(g.moving, 'placed at once');
  let last = g.layout;
  const want = settled(FRONT);
  let frames = 0;
  while (g.moving && frames < 100) {
    t += 33;
    g.advance(FRONT, { now: t });
    const step = far(g.layout, last);
    assert.ok(step <= NUDGE_SPEED * 0.033 + 1e-9, `frame ${frames}: moved ${step}`);
    last = g.layout;
    frames++;
  }
  assert.ok(frames >= 3 && frames < 100, `${frames} frames`);
  assert.ok(far(g.layout, want) < 1e-9, 'not where the layout puts them');
  // A new model: placed at once.
  g.set(undefined, new THREE.Matrix4());
  g.advance(ISO, { now: t + 33 });
  assert.equal(g.moving, false);
});

test('the labels with the view cube, gliding or in a flight: none drawn on the cube, each shown again once placed',
  () => {
  // (Pseudo-random turns, the same every run.)
  let seed = 7;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const turn = () => new THREE.Quaternion(rand() - 0.5, rand() - 0.5, rand() - 0.5, rand() - 0.5).normalize();
  let frames = 0, hiddenOnTheWay = 0;
  const check = (g: Gnomon, q: THREE.Quaternion) => {
    const { cube } = project(new THREE.Matrix4().makeRotationFromQuaternion(q).invert());
    const drawn = cube.map((c) => ({ x: c.x + GNOMON_EXTENT.left, y: c.y + GNOMON_EXTENT.down }));
    for (const [k, l] of g.layout.slice(0, 3).entries()) {
      if (g.hiddenLabels[k]) continue;
      const span = bandSpan(drawn, l.y - LABEL_BOX / 2, l.y + LABEL_BOX / 2);
      const depth = span ? Math.min(l.x + LABEL_BOX / 2 - span.lo, span.hi - (l.x - LABEL_BOX / 2)) : 0;
      assert.ok(depth <= 1e-3, `label ${k} on the cube by ${depth} in frame ${frames}`);
    }
    frames++;
  };
  for (let n = 0; n < 200; n++) {
    const a = turn(), b = turn();
    for (const flying of [false, true]) {
      const g = new Gnomon();
      g.set(undefined, new THREE.Matrix4());
      g.advance(a, { now: 0 });
      check(g, a);
      const id = {};
      let t = 0;
      for (let i = 1; i <= 20; i++) {
        const s = i / 20;
        t += 33;
        const q = flying ? a.clone().slerp(b, s) : b;
        g.advance(q, flying ? { now: t, flight: { id, to: b, s } } : { now: t });
        check(g, q);
        const laid = labelsLayout(project(new THREE.Matrix4().makeRotationFromQuaternion(q).invert()), undefined,
          true);
        if (g.hiddenLabels.some((h, k) => h && !laid.hidden[k])) hiddenOnTheWay++;
      }
      for (let i = 0; i < 100 && g.moving; i++) {
        t += 33;
        g.advance(b, { now: t });
        check(g, b);
      }
      // Placed: hidden only where the layout hides it.
      const laid = labelsLayout(project(new THREE.Matrix4().makeRotationFromQuaternion(b).invert()), g.symbol?.axis,
        true);
      assert.deepEqual(g.hiddenLabels, laid.hidden);
    }
  }
  // Without the cube, none hidden.
  const g = new Gnomon();
  g.set(undefined, new THREE.Matrix4());
  g.showCube = false;
  for (let n = 0; n < 50; n++) {
    g.advance(turn(), { now: n * 33 });
    assert.deepEqual(g.hiddenLabels, [false, false, false]);
  }
  // (Some label was hidden on its way that the layout alone shows.)
  assert.ok(hiddenOnTheWay > 0, 'none hidden on the way');
});

test('the labels in a flight: from where they were to the destination\'s places as it goes; a new flight anew', () => {
  const g = new Gnomon();
  g.set(undefined, new THREE.Matrix4());
  g.advance(ISO, { now: 0 });
  const start = g.layout;
  const id = {};
  const at = (s: number) => {
    const q = ISO.clone().slerp(FRONT, s);
    g.advance(q, { now: s * 1000, flight: { id, to: FRONT, s } });
    return g.layout;
  };
  assert.ok(far(at(0), start) < 1e-9, 'not from where they were');
  // Each label its placement point plus its nudge a fraction s of the way (y's from none to its final one).
  const end = settled(FRONT);
  const mid = at(0.5);
  assert.ok(far(at(1), end) < 1e-9, 'not at the destination\'s places');
  // A smooth path: small steps all the way.
  let last = at(0), most = 0;
  for (let s = 0.02; s <= 1 + 1e-9; s += 0.02) { const l = at(s); most = Math.max(most, far(l, last)); last = l; }
  assert.ok(most < 3, `a step of ${most}`);
  assert.ok(far(mid, start) > 1 && far(mid, end) > 1, 'half way, between');
  // Another flight (another id) starts from where the labels are, not from the first's start.
  const now = g.layout, other = {};
  g.advance(FRONT, { now: 2000, flight: { id: other, to: ISO, s: 0 } });
  assert.ok(far(g.layout, now) < 1e-9, 'a new flight jumped');
});

test("the view cube's highlight lines: an edge whole, a corner's three edges a part of the way, a face none", () => {
  const n = CUBE_SIZE, c = n * CORNER_MARK;
  // The front (low y) face's top edge, along x.
  assert.deepEqual(cubeMark([0, -1, 1]), [0, 0, n, n, 0, n]);
  // A vertical edge, along z.
  assert.deepEqual(cubeMark([1, -1, 0]), [n, 0, 0, n, 0, n]);
  // The corner at +x -y +z: a stub along each axis, toward the cube.
  const corner = cubeMark([1, -1, 1]);
  assert.equal(corner.length, 18);
  const near = (p: number[], q: number[]) => p.every((x, i) => Math.abs(x - q[i]!) < 1e-12);
  assert.ok(near(corner, [n, 0, n, n - c, 0, n, n, 0, n, n, c, n, n, 0, n, n, 0, n - c]), JSON.stringify(corner));
  assert.deepEqual(cubeMark([0, 0, 1]), []);
  assert.deepEqual(cubeMark([0, 0, 0]), []);
});

test('hits: a drawn box for a mouse, TOUCH_REACH for a finger, the nearest centre where reaches overlap', () => {
  const g = new Gnomon();
  // (Without the cube: a finger hits the labels only then.)
  g.showCube = false;
  g.set(undefined, new THREE.Matrix4());
  g.advance(FRONT, { now: 0 });
  const [, y, z, o] = g.layout as { x: number; y: number }[];
  // Inside the drawn box, or just off it.
  assert.equal(g.hit(z!.x + 6, z!.y + 6), 'z');
  // A label hidden (the view cube in its way): no click on it.
  g.hiddenLabels = [false, false, true];
  assert.notEqual(g.hit(z!.x, z!.y), 'z');
  g.hiddenLabels = [false, false, false];
  assert.equal(g.hit(z!.x, z!.y + 8), undefined);
  // A finger reaches further, but not past TOUCH_REACH.
  assert.equal(g.hit(z!.x, z!.y + 8, true), 'z');
  assert.equal(g.hit(z!.x, z!.y + TOUCH_REACH + 1, true), undefined);
  // The origin's box in a view along an axis too.
  assert.equal(g.hit(o!.x, o!.y), 'iso');
  // Between the origin's box and y's beside it (both in a finger's reach): the nearer.
  assert.ok(Math.abs(Math.abs(y!.x - o!.x) - LABEL_BOX) < 1e-9 && Math.abs(y!.y - o!.y) < 1e-9,
    `y beside the origin's box: ${JSON.stringify([y, o])}`);
  const mid = (o!.x + y!.x) / 2, toward = Math.sign(o!.x - y!.x);
  assert.equal(g.hit(mid + toward, o!.y, true), 'iso');
  assert.equal(g.hit(mid - toward, o!.y, true), 'y');
});

test('hits with the view cube shown: no label nor the origin for a finger; with the axes hidden, for nothing', () => {
  const g = new Gnomon();
  g.set(undefined, new THREE.Matrix4());
  g.advance(FRONT, { now: 0 });
  const [, , z, o] = g.layout as { x: number; y: number }[];
  // (No cube drawn here, so nothing at all where a label is.)
  assert.equal(g.hit(z!.x, z!.y), 'z');
  assert.equal(g.hit(o!.x, o!.y), 'iso');
  assert.equal(g.hit(z!.x, z!.y, true), undefined);
  assert.equal(g.hit(o!.x, o!.y, true), undefined);
  g.showCube = false;
  assert.equal(g.hit(z!.x, z!.y, true), 'z');
  g.showAxes = false;
  assert.equal(g.hit(z!.x, z!.y), undefined);
  assert.equal(g.hit(z!.x, z!.y, true), undefined);
  assert.equal(g.hit(o!.x, o!.y), undefined);
});

test('an axis along the line of sight: a ringed dot at the viewer, a cross away, faded in from 10 to 3 degrees', () => {
  const along = (deg: number, sign: number) => {
    const c = Math.cos(deg * Math.PI / 180);
    return [0.1, sign * c, Math.sqrt(Math.max(0, 1 - c * c - 0.01))];
  };
  assert.deepEqual(axisSymbol([0, 1, 0]), { axis: 1, head: true, opacity: 1 });
  assert.deepEqual(axisSymbol([0, 0, -1]), { axis: 2, head: false, opacity: 1 });
  assert.equal(axisSymbol(along(2, -1))!.opacity, 1);
  const half = axisSymbol(along(6.5, 1))!;
  assert.ok(half.head && half.opacity > 0.2 && half.opacity < 0.8, `6.5 degrees: ${half.opacity}`);
  assert.equal(axisSymbol(along(11, 1)), undefined);
  assert.equal(axisSymbol([Math.SQRT1_2, 0, Math.SQRT1_2]), undefined);
  // Within the origin's box, which every label clears (the sampled layouts' test): never under a label.
  assert.ok(SYMBOL.ring + SYMBOL.stroke / 2 <= LABEL_BOX / 2);
  // The gnomon's: in the front, y away from the viewer; iso, none.
  const g = new Gnomon();
  g.set(undefined, new THREE.Matrix4());
  g.advance(FRONT, { now: 0 });
  assert.deepEqual(g.symbol, { axis: 1, head: false, opacity: 1 });
  g.advance(ISO, { now: 0 });
  assert.equal(g.symbol, undefined);
});

test("an obstacle (the view cube's outline): its hull, its span between two heights, labels pushed off it sideways",
  () => {
  // A diamond, its hull in order (the inner point dropped).
  const diamond = hull([{ x: 0, y: -10 }, { x: 10, y: 0 }, { x: 0, y: 10 }, { x: -10, y: 0 }, { x: 1, y: 1 }]);
  assert.equal(diamond.length, 4);
  assert.ok(!diamond.some((p) => p.x === 1 && p.y === 1));
  assert.deepEqual(bandSpan(diamond, -1, 1), { lo: -10, hi: 10 });
  assert.deepEqual(bandSpan(diamond, 5, 20), { lo: -5, hi: 5 });
  assert.equal(bandSpan(diamond, 11, 20), undefined);
  // A label on it goes to the side its point lies; one clear of it stays.
  const far = { x: 500, y: 500 };
  const [a, b, c] = layoutLabels([{ x: 1, y: 5 }, { x: -1, y: -5 }, { x: 40, y: 0 }], far, 14, undefined, diamond);
  assert.deepEqual([a!.x, b!.x, c!.x], [10 + 7, -10 - 7, 40]);
  // Level with the origin's box, the side it clears that box to, though its point lies the other side of the middle.
  const [d] = layoutLabels([{ x: -1, y: 0 }, far, { x: 600, y: 600 }], { x: -30, y: 0 }, 14, undefined, diamond);
  assert.equal(d!.x, 10 + 7);
  // A pair, one against it: the other moves the whole way.
  const [e, f] = layoutLabels([{ x: 18, y: 0 }, { x: 20, y: 0 }, far], far, 14, undefined, diamond);
  assert.deepEqual([e!.x, f!.x], [18, 32]);
});
