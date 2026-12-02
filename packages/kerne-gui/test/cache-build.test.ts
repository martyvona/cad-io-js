import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CACHE_BUILD_KEY, clearCacheForBuild } from '../src/tessellation.ts';

/** A storage over a map, counting writes; `broken`, every call throwing. */
function storage(broken = false) {
  const m = new Map<string, string>();
  return { m, getItem: (k: string) => { if (broken) throw new Error('no'); return m.get(k) ?? null; },
    setItem: (k: string, v: string) => { if (broken) throw new Error('no'); m.set(k, v); } };
}

test('the mesh cache emptied the first time a build runs, remembered; the same build again, kept', async () => {
  const s = storage();
  let cleared = 0;
  const clear = async () => { cleared++; };
  assert.equal(await clearCacheForBuild('0.3.0-a', s, clear), true);
  assert.equal(cleared, 1);
  assert.equal(s.m.get(CACHE_BUILD_KEY), '0.3.0-a');
  assert.equal(await clearCacheForBuild('0.3.0-a', s, clear), false);
  assert.equal(cleared, 1);
  // Another build (older too): emptied again.
  assert.equal(await clearCacheForBuild('0.3.0-b', s, clear), true);
  assert.equal(await clearCacheForBuild('0.3.0-a', s, clear), true);
  assert.equal(cleared, 3);
});

test('the mesh cache for a build: no version, nothing; storage unusable, emptied each time; a failed clear, tried '
  + 'again', async () => {
  let cleared = 0;
  const clear = async () => { cleared++; };
  const s = storage();
  assert.equal(await clearCacheForBuild('', s, clear), false);
  assert.equal(cleared, 0);
  assert.equal(s.m.size, 0);
  const broken = storage(true);
  assert.equal(await clearCacheForBuild('v', broken, clear), true);
  assert.equal(await clearCacheForBuild('v', broken, clear), true);
  assert.equal(await clearCacheForBuild('v', undefined, clear), true);
  assert.equal(cleared, 3);
  // The clear failing: not remembered, so the next run empties it.
  assert.equal(await clearCacheForBuild('w', s, async () => { throw new Error('blocked'); }), false);
  assert.equal(s.m.get(CACHE_BUILD_KEY), undefined);
  assert.equal(await clearCacheForBuild('w', s, clear), true);
});
