import assert from 'node:assert/strict';
import test from 'node:test';
import { STORAGE_CAP, STORAGE_CAP_HANDHELD, STORAGE_FLOOR, storageLimit } from '@ncotb/tess-cache';

const MiB = 2 ** 20, GiB = 2 ** 30;
const quota = (q?: number) => async () => (q === undefined ? undefined : { quota: q });

test('storageLimit: 5 % of the quota, at least 256 MiB, at most 1 GiB on desktops and 256 MiB on handhelds',
  async () => {
  assert.deepEqual([STORAGE_FLOOR, STORAGE_CAP, STORAGE_CAP_HANDHELD], [256 * MiB, GiB, 256 * MiB]);
  // 5 % of 10 GiB: 512 MiB on a desktop; the cap on a phone or tablet.
  assert.equal(await storageLimit(false, quota(10 * GiB)), 512 * MiB);
  assert.equal(await storageLimit(true, quota(10 * GiB)), 256 * MiB);
  // 5 % of 100 GiB past the cap; of 2 GiB under the floor.
  assert.equal(await storageLimit(false, quota(100 * GiB)), GiB);
  assert.equal(await storageLimit(false, quota(2 * GiB)), 256 * MiB);
  assert.equal(await storageLimit(false, quota(6 * GiB)), Math.floor(0.05 * 6 * GiB));
  // No estimate, none with a quota, a failing one, a nonsense one: the floor.
  for (const e of [quota(), async () => ({}), async () => { throw new Error('denied'); }, quota(NaN), quota(-1),
    quota(Infinity)]) {
    assert.equal(await storageLimit(false, e), 256 * MiB);
  }
  // Under Node, no navigator.storage: the floor.
  assert.equal(await storageLimit(false), 256 * MiB);
});
