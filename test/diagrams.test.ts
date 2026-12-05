// The Markdown's diagrams (scripts/diagrams.ts): every image made from its source as it is now (run `npm run
// diagrams`; the pre-commit hook does), none of ours left that nothing names, no diagram as a ```mermaid block (only
// some viewers draw those, each its own way); the source's form; and npm-stage's README images at the release's tag.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import { allDiagrams, diagramsIn, hashOf, madeFrom, ourImages, ROOT } from '../scripts/diagrams.ts';
import { rawImages } from '../scripts/npm-stage.ts';

test('diagrams: every image is current (else `npm run diagrams`), and none of ours is left unnamed', () => {
  const all = allDiagrams();
  assert.ok(all.length > 0);
  const stale = all.filter((d) => madeFrom(path.join(ROOT, d.image)) !== hashOf(d.source))
    .map((d) => `${d.markdown}: ${d.image}`);
  assert.deepEqual(stale, [], 'out of date or missing: run `npm run diagrams`');
  const named = new Set(all.map((d) => d.image));
  assert.deepEqual(ourImages().filter((f) => !named.has(f)), [], 'named by no Markdown: run `npm run diagrams`');
});

test('diagrams: no Markdown file draws one as a ```mermaid block', () => {
  // (git grep exits 1 when nothing matches.)
  const r = spawnSync('git', ['grep', '-l', '-e', '^```mermaid', '--', '*.md'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(r.status, 1, r.stdout || r.stderr);
});

test('diagramsIn: each script block of Mermaid and its image, the path from the root; a block without an image, '
  + 'an absolute or non-SVG image, or a block left open, an error', () => {
  const block = (img: string, gap = '\n') => `<script type="text/x-mermaid">\nflowchart TD\n  a --> b\n</script>\n${
    gap}${img}\n`;
  assert.deepEqual(diagramsIn(`# T\n\n${block('![A](diagrams/a.svg)')}\ntext\n\n${block('![B](../x/b.svg)', '')}`,
    'packages/p/docs/notes.md'), [
    { markdown: 'packages/p/docs/notes.md', image: 'packages/p/docs/diagrams/a.svg', source: 'flowchart TD\n  a --> b' },
    { markdown: 'packages/p/docs/notes.md', image: 'packages/p/x/b.svg', source: 'flowchart TD\n  a --> b' }]);
  assert.throws(() => diagramsIn(block('text'), 'a.md'), /a\.md:1: .*followed by its image/);
  assert.throws(() => diagramsIn(block('![A](/abs.svg)'), 'a.md'), /relative \.svg/);
  assert.throws(() => diagramsIn(block('![A](https://x/a.svg)'), 'a.md'), /relative \.svg/);
  assert.throws(() => diagramsIn(block('![A](a.png)'), 'a.md'), /relative \.svg/);
  assert.throws(() => diagramsIn('<script type="text/x-mermaid">\nflowchart TD\n</script> x\n', 'a.md'),
    /isn't closed/);
  // (Named in the text, not a block.)
  assert.deepEqual(diagramsIn('Write `<script type="text/x-mermaid">` blocks.\n', 'a.md'), []);
});

test('hashOf: the source decides it', () => {
  assert.equal(hashOf('flowchart TD\n  a'), hashOf('flowchart TD\n  a'));
  assert.notEqual(hashOf('flowchart TD\n  a'), hashOf('flowchart TD\n  b'));
});

test('rawImages: a package README\'s relative images at the release\'s tag; absolute ones and links as they are', () => {
  assert.equal(rawImages('x ![D](diagrams/a.svg) ![E](./docs/diagrams/b.svg) ![F](https://e/c.png) [link](g.md) '
    + '![G](../h.svg)', 'cad-scene', '0.4.1'),
  'x ![D](https://raw.githubusercontent.com/ncotb/kerne/V0.4.1/packages/cad-scene/diagrams/a.svg) '
    + '![E](https://raw.githubusercontent.com/ncotb/kerne/V0.4.1/packages/cad-scene/docs/diagrams/b.svg) '
    + '![F](https://e/c.png) [link](g.md) ![G](https://raw.githubusercontent.com/ncotb/kerne/V0.4.1/packages/h.svg)');
});
