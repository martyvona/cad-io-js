// The viewer's tree icons for B-rep geometry kinds (packages/kerne-gui/src/tree-panel.ts) as SVG files in
// packages/cad-brep/icons/, which cad-brep's README shows beside each kind. The pre-commit hook (.githooks/) runs this
// when tree-panel.ts or this file is staged; by hand:
//
//   node scripts/doc-icons.ts
//
// Writes every icon and removes the directory's other SVG files. In a fixed colour, legible on light and dark pages
// (an image has no text colour to follow).
import { readdirSync, rmSync, writeFileSync } from 'node:fs';
import { GEOMETRY_ICONS, ICONS } from '../packages/kerne-gui/src/tree-panel.ts';

const DIR = new URL('../packages/cad-brep/icons/', import.meta.url);
const COLOUR = '#5b85b0';

/** An icon as a file: a standalone SVG, 16 pixels, in COLOUR. */
function iconFile(svg: string): string {
  return svg.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ').replace('width="14" height="14"',
    'width="16" height="16"').replace(' aria-hidden="true"', '').replaceAll('currentColor', COLOUR) + '\n';
}

/** Each file's name and text. */
export function iconFiles(): Map<string, string> {
  const out = new Map<string, string>();
  for (const [kind, svg] of Object.entries(GEOMETRY_ICONS)) {
    out.set(`${kind.startsWith('curve:') ? kind.replace(':', '-') : `surface-${kind}`}.svg`, iconFile(svg!));
  }
  // (The swept surfaces' icon: a face's.)
  out.set('node-face.svg', iconFile(ICONS.face));
  return out;
}

if (import.meta.main) {
  const files = iconFiles();
  for (const name of readdirSync(DIR)) if (name.endsWith('.svg') && !files.has(name)) rmSync(new URL(name, DIR));
  for (const [name, text] of files) writeFileSync(new URL(name, DIR), text);
}
