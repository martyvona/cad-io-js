import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { FileStore } from '@ncotb/tess-cache';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tess-cache-'));
const bytes = (n: number, fill = 0) => new Uint8Array(n).fill(fill);
/** Files under `dir`, relative, sorted; the entries' standings (`.gd`) with `standings`. */
const files = (dir: string, standings = false) => (fs.readdirSync(dir, { recursive: true }) as string[]).filter(
  (f) => fs.statSync(path.join(dir, f)).isFile() && (standings || !f.endsWith('.gd'))).sort();
const standing = (dir: string, key: string) => JSON.parse(fs.readFileSync(path.join(dir, key.slice(-2), `${key}.gd`),
  'utf8')) as { cost: number; uses: number; h: number };
/** Sets a file's times to `s` seconds after the epoch. */
const age = (dir: string, key: string, s: number) => fs.utimesSync(path.join(dir, key.slice(-2), key), s, s);

test('entries persist in the directory, one file per entry, and survive a new store', async (t) => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const a = new FileStore({ dir });
  await a.set('abc1', bytes(5, 7));
  await a.set('xyz2', bytes(3, 8));
  assert.deepEqual(files(dir), ['c1/abc1', 'z2/xyz2']);
  assert.equal(await a.size(), 8);
  const b = new FileStore({ dir });
  assert.equal(await b.size(), 8);
  assert.deepEqual(await b.get('abc1'), bytes(5, 7));
  assert.equal(await b.get('abc9'), undefined);
  await b.set('abc1', bytes(2, 9));
  assert.deepEqual(await a.get('abc1'), bytes(2, 9));
  await b.delete('xyz2');
  assert.deepEqual(files(dir), ['c1/abc1']);
  assert.equal(await b.size(), 2);
  assert.equal(new FileStore({ dir }).maxBytes, 2 ** 30);
  assert.throws(() => (b as unknown as { file(k: string): string }).file('../x'), /bad key/);
});

test('a new store ranks the entries by their standings, ties by recency (the files\' times, which reads update)',
  async (t) => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const a = new FileStore({ dir, maxBytes: 100 });
  for (const k of ['aaa', 'bbb', 'ccc']) await a.set(k, bytes(4));
  age(dir, 'aaa', 1000);
  age(dir, 'bbb', 2000);
  age(dir, 'ccc', 3000);
  await new FileStore({ dir }).get('aaa');
  assert.ok(fs.statSync(path.join(dir, 'aa/aaa')).mtimeMs > 3_000_000);
  // Lowered to 8 bytes: bbb and ccc rank alike (one use each, no cost), aaa above (read again); bbb, the older, goes.
  const b = new FileStore({ dir, maxBytes: 8 });
  assert.equal(await b.size(), 8);
  assert.deepEqual(files(dir), ['aa/aaa', 'cc/ccc']);
  await b.get('ccc');
  // ddd, stored once, ranks below both, which were used twice: it goes, not the least recently used aaa.
  await b.set('ddd', bytes(4));
  assert.deepEqual(files(dir), ['aa/aaa', 'cc/ccc']);
  // An entry larger than the new maximum goes too.
  await new FileStore({ dir, maxBytes: 100 }).set('eee', bytes(10));
  const c = new FileStore({ dir, maxBytes: 9 });
  assert.equal(await c.size(), 8);
  assert.deepEqual(files(dir), ['aa/aaa', 'cc/ccc']);
  await c.set('fff', bytes(10));
  assert.deepEqual(files(dir), ['aa/aaa', 'cc/ccc']);
});

test("an entry another process wrote is read and counted; clear removes only entries' files", async (t) => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const a = new FileStore({ dir, maxBytes: 10 });
  await a.set('aaa', bytes(4));
  const b = new FileStore({ dir, maxBytes: 10 });
  await b.set('bbb', bytes(4));
  assert.equal(await a.size(), 4);
  assert.deepEqual(await a.get('bbb'), bytes(4));
  assert.equal(await a.size(), 8);
  // b deleted aaa's file: a's read misses and stops counting it.
  await b.delete('aaa');
  assert.equal(await a.get('aaa'), undefined);
  assert.equal(await a.size(), 4);
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'mine');
  fs.writeFileSync(path.join(dir, 'bb', 'b.x'), 'mine');
  fs.mkdirSync(path.join(dir, 'other'));
  fs.writeFileSync(path.join(dir, 'other', 'other1'), 'mine');
  await a.clear();
  assert.equal(await a.size(), 0);
  assert.deepEqual(files(dir), ['bb/b.x', 'notes.txt', 'other/other1']);
});

test("deleteWhere deletes matching entries, other processes' included, and leaves other files alone", async (t) => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const a = new FileStore({ dir });
  await a.set('x_1_aa', bytes(4));
  await a.set('y_1_bb', bytes(4));
  await new FileStore({ dir }).set('x_2_cc', bytes(4));
  fs.writeFileSync(path.join(dir, 'aa', 'x_9.tmp'), 'partial');
  await a.deleteWhere((k) => k.startsWith('x_'));
  assert.deepEqual(files(dir), ['aa/x_9.tmp', 'bb/y_1_bb']);
  assert.equal(await a.size(), 4);
  await new FileStore({ dir, maxBytes: 0 }).deleteWhere(() => true);
  assert.deepEqual(files(dir), ['aa/x_9.tmp', 'bb/y_1_bb']);
});

test('temporary files are left alone while recent, and removed when an hour old', async (t) => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'aa'));
  for (const f of ['aaa.1-x.tmp', 'baa.2-y.tmp']) fs.writeFileSync(path.join(dir, 'aa', f), 'partial');
  const old = (Date.now() - 2 * 3600_000) / 1000;
  fs.utimesSync(path.join(dir, 'aa', 'baa.2-y.tmp'), old, old);
  const s = new FileStore({ dir });
  assert.equal(await s.size(), 0);
  assert.deepEqual(files(dir), ['aa/aaa.1-x.tmp']);
  await s.set('aac', bytes(3));
  assert.deepEqual(files(dir), ['aa/aaa.1-x.tmp', 'ac/aac']);
});

test('each entry\'s standing beside it (cost, uses, priority), written as it\'s stored and used, read by a new store '
  + 'and another process\'s; gone with its entry; the costly kept over the recent', async (t) => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const a = new FileStore({ dir, maxBytes: 12 });
  await a.set('aaa', bytes(4), 400);
  await a.set('bbb', bytes(4));
  assert.deepEqual(files(dir, true), ['aa/aaa', 'aa/aaa.gd', 'bb/bbb', 'bb/bbb.gd']);
  assert.deepEqual([standing(dir, 'aaa'), standing(dir, 'bbb')], [{ cost: 400, uses: 1, h: 100 },
    { cost: 4, uses: 1, h: 1 }]);
  await a.get('bbb');
  assert.deepEqual(standing(dir, 'bbb'), { cost: 4, uses: 2, h: 2 });
  // A new store (the costly aaa the least recent) ranks by the standings: ccc evicts bbb, not aaa.
  age(dir, 'aaa', 1000);
  const b = new FileStore({ dir, maxBytes: 12 });
  await b.set('ccc', bytes(4));
  await b.set('ddd', bytes(4));
  assert.deepEqual(files(dir, true), ['aa/aaa', 'aa/aaa.gd', 'cc/ccc', 'cc/ccc.gd', 'dd/ddd', 'dd/ddd.gd']);
  // Another process's entry read with its standing.
  await new FileStore({ dir }).set('eee', bytes(4), 4000);
  const c = new FileStore({ dir, maxBytes: 12 });
  await c.get('aaa');
  await new FileStore({ dir }).set('fff', bytes(4), 8000);
  await c.get('fff');
  assert.equal(standing(dir, 'fff').uses, 2);
  // fff, another process's, ranked by its own cost when read: two cheap entries evict others before it.
  await c.set('ggg', bytes(4));
  await c.set('hhh', bytes(4));
  assert.ok(await c.has('fff'));
  await c.delete('aaa');
  assert.deepEqual(files(dir, true).filter((f) => f.startsWith('aa/')), []);
});

test('has: an entry\'s file there, another process\'s included; not after delete; false with maxBytes 0',
  async (t) => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const a = new FileStore({ dir });
  assert.equal(await a.has('aaa'), false);
  await a.set('aaa', bytes(3));
  await new FileStore({ dir }).set('bbb', bytes(3));
  assert.deepEqual([await a.has('aaa'), await a.has('bbb'), await a.has('ccc')], [true, true, false]);
  await a.delete('aaa');
  assert.equal(await a.has('aaa'), false);
  assert.equal(await new FileStore({ dir, maxBytes: 0 }).has('bbb'), false);
});

test('a store with maxBytes 0 leaves its directory alone', async (t) => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await new FileStore({ dir }).set('aaa', bytes(4));
  const s = new FileStore({ dir, maxBytes: 0 });
  assert.equal(await s.get('aaa'), undefined);
  await s.set('bbb', bytes(1));
  await s.delete('zzz');
  assert.equal(await s.size(), 0);
  assert.deepEqual(files(dir), ['aa/aaa']);
  const missing = path.join(dir, 'missing');
  await new FileStore({ dir: missing, maxBytes: 0 }).set('ccc', bytes(1));
  assert.ok(!fs.existsSync(missing));
  await new FileStore({ dir: missing }).clear();
});

test("a failed write leaves no temporary file and isn't counted", async (t) => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const s = new FileStore({ dir });
  await s.set('aaa', bytes(4));
  // A directory where the entry's file would go: the rename fails.
  fs.mkdirSync(path.join(dir, 'bb', 'bbb'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'bb', 'bbb', 'x'), '');
  await assert.rejects(s.set('bbb', bytes(4)));
  assert.equal(await s.size(), 4);
  assert.deepEqual(files(dir), ['aa/aaa', 'bb/bbb/x']);
});
