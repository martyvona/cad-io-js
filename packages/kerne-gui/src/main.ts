// The viewer's entry point. See README.md and docs/dev-notes.md.

import './dispose-symbols.ts';
import { buildAutomation } from './automation.ts';
import { clearCacheForBuild } from './tessellation.ts';
import { buildUi } from './ui.ts';
import { VERSION } from './version.ts';
import { Viewer } from './viewer.ts';

// ?deterministic: one pixel per CSS pixel whatever the screen, so screenshots compare across machines.
const deterministic = new URLSearchParams(location.search).has('deterministic');
const viewer = new Viewer(document.getElementById('view')!, deterministic ? { pixelRatio: 1 } : {});
viewer.gnomonBox = document.getElementById('gnomon') ?? undefined;
// A new build: the mesh cache emptied before anything is meshed (tessellation.ts's clearCacheForBuild).
let storage: Storage | undefined;
try {
  storage = localStorage;
} catch { /* none: emptied each time */ }
viewer.waitBeforeMeshing(clearCacheForBuild(VERSION, storage));
const ui = buildUi(viewer, document.getElementById('status')!, document.getElementById('tree')!,
  document.getElementById('details')!);
// ?controls=0: the controls hidden (kerne-gui shot, which renders the view alone: nothing then covers it, so fits
// centre in the whole view rather than beside the controls).
if (new URLSearchParams(location.search).get('controls') === '0') ui.gui.hide();
// The automation interface (automation.ts); viewer and ui for the browser check and the console.
const cadViewer = buildAutomation(viewer, ui, location);
Object.assign(globalThis, { viewer, ui, cadViewer });
