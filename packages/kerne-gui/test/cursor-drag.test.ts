import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rowAt, scrollSpeed } from '../src/cursor-drag.ts';

test('the row under a dragged cursor: by the scroll, rows of 18, clamped to the rows in view and to the rows', () => {
  // (The list's top at 100, 180 pixels shown, scrolled 36: rows 2 to 11 in view.)
  assert.equal(rowAt(100, 100, 180, 36, 18, 50), 2);
  assert.equal(rowAt(117, 100, 180, 36, 18, 50), 2);
  assert.equal(rowAt(118, 100, 180, 36, 18, 50), 3);
  assert.equal(rowAt(279, 100, 180, 36, 18, 50), 11);
  assert.equal(rowAt(40, 100, 180, 36, 18, 50), 2);
  assert.equal(rowAt(500, 100, 180, 36, 18, 50), 11);
  assert.equal(rowAt(279, 100, 180, 36, 18, 5), 4);
  assert.equal(rowAt(150, 100, 180, 0, 18, 0), 0);
});

test('the rows scroll while a dragged cursor is past the list: 8 pixels a second for each pixel past, at most 1500',
  () => {
    assert.equal(scrollSpeed(100, 100, 180), 0);
    assert.equal(scrollSpeed(279, 100, 180), 0);
    assert.equal(scrollSpeed(90, 100, 180), -80);
    assert.equal(scrollSpeed(289, 100, 180), 80);
    assert.equal(scrollSpeed(-1000, 100, 180), -1500);
    assert.equal(scrollSpeed(5000, 100, 180), 1500);
  });
