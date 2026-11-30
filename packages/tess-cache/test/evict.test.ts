import assert from 'node:assert/strict';
import test from 'node:test';
import { Gdsf } from '../src/evict.ts';

test('Gdsf: the entry costing least per byte evicted first, not the least recently used', () => {
  const g = new Gdsf(12);
  g.add('costly', 4, 400);
  g.add('cheap', 4, 4);
  g.add('mid', 4, 40);
  // (H: costly 100, cheap 1, mid 10.) A fourth evicts cheap, though costly is the least recently used.
  assert.deepEqual(g.add('new', 4, 8), ['cheap']);
  assert.deepEqual(g.keys(), ['costly', 'mid', 'new']);
  assert.equal(g.total, 12);
  // L is now cheap's H (1): new's H 3 ranks below mid's 10, so another evicts new.
  assert.deepEqual(g.add('next', 4, 20), ['new']);
  assert.deepEqual(g.standing('next'), { size: 4, cost: 20, uses: 1, h: 1 + 20 / 4 });
});

test('Gdsf: uses raise an entry; ties go to the least recently used; no cost ranks by uses alone', () => {
  const g = new Gdsf(8);
  g.add('a', 4);
  g.add('b', 4);
  g.touch('a');
  assert.deepEqual(g.standing('a'), { size: 4, cost: 4, uses: 2, h: 2 });
  // b (one use) goes rather than a (two), though a was stored first.
  assert.deepEqual(g.add('c', 4), ['b']);
  // (c ranked from L as it was when stored, 0: H 1, under a's 2. L is now b's H, 1.)
  assert.deepEqual(g.add('d', 4), ['c']);
  // d at 2 and a at 2: a tie, a the less recently used.
  assert.deepEqual(g.add('e', 4), ['a']);
  // A cost of 0 or none is the size.
  assert.equal(g.standing('d')!.cost, 4);
  g.add('f', 2, 0);
  assert.equal(g.standing('f')!.cost, 2);
});

test('Gdsf: aging: L, raised to each evicted entry\'s H, lifts later ones past an entry left unused', () => {
  const g = new Gdsf(8);
  g.add('old', 4, 40);
  // A scan of cheap entries (cost/size 1), each evicting the one before: a new one ties the one it evicts, so L
  // climbs by 1 every two; old (H 10) outlasts the first 19 of them, the 20th's H past it.
  const evicted: string[] = [];
  for (let i = 0; i < 19; i++) evicted.push(...g.add(`s${i}`, 4, 4));
  assert.ok(g.has('old'));
  assert.equal(evicted.length, 18);
  assert.deepEqual(g.add('s19', 4, 4), ['old']);
});

test('Gdsf: an entry larger than the maximum is refused; remove and clear keep the total; a key stored again '
  + 'replaces its size', () => {
  const g = new Gdsf(10);
  assert.deepEqual(g.add('big', 11, 1000), ['big']);
  assert.equal(g.total, 0);
  g.add('a', 3, 9);
  g.add('a', 5, 9);
  assert.equal(g.total, 5);
  g.remove('a');
  g.remove('zzz');
  assert.equal(g.total, 0);
  g.add('b', 4);
  g.clear();
  assert.deepEqual([g.total, g.keys()], [0, []]);
});

test('Gdsf: standings kept by a store taken as they were, the least of them L, so new entries rank against them',
  () => {
  const g = new Gdsf(12);
  g.add('x', 4, undefined, { size: 4, cost: 400, uses: 3, h: 50 });
  g.add('y', 4, undefined, { size: 4, cost: 8, uses: 1, h: 20 });
  assert.deepEqual(g.standing('x'), { size: 4, cost: 400, uses: 3, h: 50 });
  // L is 20: a new entry of cost/size 1 ranks 21, above none of them; a fourth evicts it.
  g.add('z', 4, 4);
  assert.equal(g.standing('z')!.h, 21);
  assert.deepEqual(g.add('w', 4, 4), ['y']);
  // (y at 20 was the least; L is 20 still, w at 21 and z at 21: z, the older, next.)
  assert.deepEqual(g.add('v', 4, 4), ['z']);
  // A standing restored below L lowers it (L is the least restored).
  const h = new Gdsf(100);
  h.add('p', 4, undefined, { size: 4, cost: 4, uses: 1, h: 30 });
  h.add('q', 4, undefined, { size: 4, cost: 4, uses: 1, h: 10 });
  h.add('r', 4, 4);
  assert.equal(h.standing('r')!.h, 11);
  // touch: from L, not from its own H.
  h.touch('p');
  assert.equal(h.standing('p')!.h, 10 + 2);
});
