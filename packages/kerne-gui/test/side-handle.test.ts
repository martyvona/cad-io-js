import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clampWidth, smoothstep } from '../src/side-handle.ts';

test('the tree panel width: down to 0, leaving the view 200, whole pixels', () => {
  assert.equal(clampWidth(350.4, 1200), 350);
  assert.equal(clampWidth(50, 1200), 50);
  assert.equal(clampWidth(0, 1200), 0);
  assert.equal(clampWidth(-30, 1200), 0);
  assert.equal(clampWidth(1100, 1200), 1000);
  assert.equal(clampWidth(1100, 701), 501);
});

test('the tree panel width on narrow screens (over the view): leaving 40 pixels of the window', () => {
  assert.equal(clampWidth(1000, 700), 660);
  assert.equal(clampWidth(500, 390), 350);
  assert.equal(clampWidth(300, 250), 210);
  assert.equal(clampWidth(300, 30), 0);
});

test('opening and closing eased: smoothstep, 0 to 1, flat at both ends, clamped', () => {
  assert.equal(smoothstep(0), 0);
  assert.equal(smoothstep(1), 1);
  assert.equal(smoothstep(0.5), 0.5);
  assert.equal(smoothstep(0.25), 0.15625);
  assert.equal(smoothstep(0.75), 0.84375);
  assert.equal(smoothstep(-1), 0);
  assert.equal(smoothstep(2), 1);
  // (Flat at the ends: a small step moves it far less than a linear one would.)
  assert.ok(smoothstep(0.01) < 0.001 && 1 - smoothstep(0.99) < 0.001);
});
