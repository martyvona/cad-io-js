// Our Markdown's diagrams as SVG images, so GitHub, npmjs.com, browser Markdown viewers and the PDFs (md2pdf.sh) all
// show the same drawing. A diagram's Mermaid source is written in the Markdown, in a script block that nothing shows
// (GitHub and npm drop scripts with their contents, browsers don't run or show one of an unknown type, and Markdown
// ends the block only at `</script>`, so Mermaid's `-->` can't end it as it would a comment), followed by the image:
//
//   <script type="text/x-mermaid">
//   flowchart TD
//     a --> b
//   </script>
//
//   ![What it shows](diagrams/name.svg)
//
// Each image is rendered from its source by Typst and merman (scripts/diagram.typ: the pinned Typst of
// fetch-typst.sh, no browser), and starts with a comment holding the SHA-256 of what it was made from (the source,
// the template, the Typst pin), so only a diagram whose source changed is rendered again. A package README's
// relative image becomes its raw GitHub URL at the release's tag when it's staged for npm (npm-stage.ts).
//
//   node scripts/diagrams.ts            render what's out of date, remove our images no Markdown names any more;
//                                       prints each path written or removed (the pre-commit hook stages them)
//   node scripts/diagrams.ts --watch    that, then again whenever a Markdown file changes: to preview a diagram
//                                       being edited (a browser Markdown viewer showing the image), uncommitted
//
// The Markdown files are the repository's, tracked or not (git's ignores honoured). test/diagrams.test.ts checks
// every image is current.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const ROOT = path.join(import.meta.dirname, '..');
const TEMPLATE = path.join(ROOT, 'scripts/diagram.typ');
const PIN = path.join(ROOT, 'scripts/fetch-typst.sh');
const TYPST = path.join(ROOT, 'third_party/typst');
/** The comment our images start with: what made them. */
const MARK = /^<!-- kerne diagram sha256:([0-9a-f]{64}) -->\n/;

export interface Diagram {
  /** The Markdown file (from the repository's root) and the image (likewise). */
  markdown: string;
  image: string;
  source: string;
}

/** A Markdown file's diagrams: each script block of Mermaid and the image after it. Throws on one malformed. */
export function diagramsIn(text: string, markdown: string): Diagram[] {
  const out: Diagram[] = [];
  // (Blocks on lines of their own: a document may name the tag in its text.)
  const re = /^<script type="text\/x-mermaid">\n([\s\S]*?)\n<\/script>\n\n?(.*)/gm;
  for (const m of text.matchAll(re)) {
    const img = /^!\[[^\]]*\]\(([^)\s]+)\)$/.exec(m[2]!);
    const line = text.slice(0, m.index).split('\n').length;
    if (!img) throw new Error(`${markdown}:${line}: a diagram's source must be followed by its image, ![...](x.svg)`);
    const rel = img[1]!;
    if (!rel.endsWith('.svg') || /^[a-z]+:|^\//.test(rel)) {
      throw new Error(`${markdown}:${line}: a diagram's image must be a relative .svg path: ${rel}`);
    }
    out.push({ markdown, image: path.posix.normalize(path.posix.join(path.posix.dirname(markdown), rel)),
      source: m[1]! });
  }
  if (out.length !== (text.match(/^<script type="text\/x-mermaid">$/gm) ?? []).length) {
    throw new Error(`${markdown}: a diagram's script block isn't closed by </script> on a line of its own`);
  }
  return out;
}

/** The repository's Markdown files, tracked or not, git's ignores honoured. */
export function markdownFiles(root = ROOT): string[] {
  return execFileSync('git', ['ls-files', '-co', '--exclude-standard', '--', '*.md'], { cwd: root, encoding: 'utf8' })
    .split('\n').filter((f) => f && fs.existsSync(path.join(root, f)));
}

/** Every diagram in the repository's Markdown; an image two diagrams name is an error. */
export function allDiagrams(root = ROOT): Diagram[] {
  const all = markdownFiles(root).flatMap((f) => diagramsIn(fs.readFileSync(path.join(root, f), 'utf8'), f));
  const seen = new Map<string, string>();
  for (const d of all) {
    const other = seen.get(d.image);
    if (other) throw new Error(`${d.image}: named by two diagrams (${other} and ${d.markdown})`);
    seen.set(d.image, d.markdown);
  }
  return all;
}

/** What an image is made from: its source, the template and the Typst pin (merman's version is the template's). */
export function hashOf(source: string): string {
  return createHash('sha256').update(fs.readFileSync(TEMPLATE)).update('\0').update(fs.readFileSync(PIN))
    .update('\0').update(source).digest('hex');
}

/** The hash an image on disk was made from, or undefined (missing, or not ours). */
export function madeFrom(file: string): string | undefined {
  try {
    return MARK.exec(fs.readFileSync(file, 'utf8').slice(0, 200))?.[1];
  } catch {
    return undefined;
  }
}

/** Our images (marked) in the repository, tracked or not. */
export function ourImages(root = ROOT): string[] {
  return execFileSync('git', ['ls-files', '-co', '--exclude-standard', '--', '*.svg'], { cwd: root, encoding: 'utf8' })
    .split('\n').filter((f) => f && madeFrom(path.join(root, f)) !== undefined);
}

/**
 * A diagram's source drawn as an SVG file's text, marked with what it was made from: merman's SVG (diagram.typ, read
 * by `typst eval`), sized as its viewBox (merman's is 100% wide, which gives an image no size of its own).
 */
export function render(source: string): string {
  if (!fs.existsSync(path.join(TYPST, 'bin/typst'))) execFileSync(path.join(ROOT, 'scripts/fetch-typst.sh'));
  const json = execFileSync(path.join(TYPST, 'bin/typst'), ['eval', 'query(<svg>).first().value', '--in', TEMPLATE,
    '--root', ROOT, '--package-cache-path', path.join(TYPST, 'packages'), '--ignore-system-fonts', '--input',
    `src=${source}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 });
  const svg = JSON.parse(json) as string;
  const box = /<svg [^>]*viewBox="[-\d.]+ [-\d.]+ ([\d.]+) ([\d.]+)"/.exec(svg);
  if (!box) throw new Error('merman gave no viewBox');
  const sized = svg.replace(/^<svg ([^>]*?)width="100%"/, `<svg $1width="${Math.ceil(Number(box[1]))}" height="${
    Math.ceil(Number(box[2]))}"`).replace(/max-width:[\d.]+px;?/, '');
  return `<!-- kerne diagram sha256:${hashOf(source)} -->\n${sized.trimEnd()}\n`;
}

/** Renders what's out of date and removes our images nothing names; the paths changed (from the root). */
export function update(root = ROOT): string[] {
  const all = allDiagrams(root), changed: string[] = [];
  for (const d of all) {
    const file = path.join(root, d.image);
    if (madeFrom(file) === hashOf(d.source)) continue;
    let svg: string;
    try {
      svg = render(d.source);
    } catch (e) {
      const err = (e as { stderr?: Buffer }).stderr?.toString().trim();
      throw new Error(`${d.markdown}: ${d.image}: ${err || (e as Error).message}`);
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, svg);
    changed.push(d.image);
  }
  const named = new Set(all.map((d) => d.image));
  for (const f of ourImages(root)) {
    if (named.has(f)) continue;
    fs.rmSync(path.join(root, f));
    changed.push(f);
  }
  return changed;
}

if (import.meta.main) {
  const run = () => {
    try {
      for (const f of update()) console.log(f);
      return true;
    } catch (e) {
      console.error((e as Error).message);
      return false;
    }
  };
  const ok = run();
  if (!process.argv.includes('--watch')) process.exit(ok ? 0 : 1);
  console.error('watching the Markdown files (ctrl-C to stop)');
  let timer: ReturnType<typeof setTimeout> | undefined;
  fs.watch(ROOT, { recursive: true }, (_event, name) => {
    if (!name?.endsWith('.md') || /(^|\/)(node_modules|third_party|\.git|\.npm)\//.test(name)) return;
    clearTimeout(timer);
    timer = setTimeout(run, 150);
  });
}
