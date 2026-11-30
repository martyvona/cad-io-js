import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addDisposeSymbols } from '../src/dispose-symbols.ts';

test("the dispose symbols: Symbol.for's where an engine has none (the `using` helper's fallback), kept where it has",
  () => {
    const none: Record<string, symbol> = {};
    addDisposeSymbols(none);
    assert.equal(none.dispose, Symbol.for('Symbol.dispose'));
    assert.equal(none.asyncDispose, Symbol.for('Symbol.asyncDispose'));
    const own = Symbol('own'), ownAsync = Symbol('ownAsync');
    const has: Record<string, symbol> = { dispose: own, asyncDispose: ownAsync };
    addDisposeSymbols(has);
    assert.deepEqual([has.dispose, has.asyncDispose], [own, ownAsync]);
    // (This engine's own, a real symbol, left.)
    const before = Symbol.dispose;
    addDisposeSymbols(Symbol);
    assert.equal(Symbol.dispose, before);
  });
