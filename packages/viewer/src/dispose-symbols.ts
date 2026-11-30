// Symbol.dispose and Symbol.asyncDispose where the engine has neither (WebKit: every browser on iOS, Safari): set to
// the symbols the build's `using` helper falls back to (Symbol.for('Symbol.dispose')), so the [Symbol.dispose] methods
// of cad-geom's and cad-oracle's classes are the ones it looks for. Without it their methods are keyed "undefined" and
// every `using` throws "Object is not disposable" (healing, the oracle, meshing). It must run before any module
// defining such a class: the first import of every entry (main.ts and each worker).

/** Sets the two symbols on `symbol` (the global Symbol) where it lacks them. */
export function addDisposeSymbols(symbol: object): void {
  const s = symbol as Record<string, symbol | undefined>;
  s.dispose ??= Symbol.for('Symbol.dispose');
  s.asyncDispose ??= Symbol.for('Symbol.asyncDispose');
}

addDisposeSymbols(Symbol);
