// The About dialog (File's About...): who made the viewer, its license, where its source is; and the model open, its
// file, objects and triangles, with links to its metadata and its errors and warnings.

/// <reference types="vite/client" />

import type { Properties } from '@ncotb/cad-scene';
import { showDialog, type DialogResult } from './dialog.ts';
import { showFileDetails } from './file-details.ts';
import { updateText, type UpdateCheck } from './update-check.ts';
import { VERSION } from './version.ts';

export const REPOSITORY = 'https://github.com/ncotb/kerne';

/**
 * Shows it, with the model open (rows of a table, its metadata behind a details link: file-details.ts, and its
 * errors and warnings behind another: `problems`, problems.ts's dialog), if any, and with `updates` Check for updates
 * (only when pressed: update-check.ts), saying whether the server has another version (`updates`' state, shared with
 * the controls' badge) with Reload (`reload`, by default a plain reload); and with `demo` Load demo model..., which
 * closes it and then calls `demo`; with `client`, a Client details link (client-info.ts's dialog). Resolves when it's
 * closed.
 */
export async function showAbout(model?: { rows: [string, string][]; properties: Properties;
  stretched?: string; problems: () => void }, updates?: UpdateCheck,
  demo?: () => void, reload: () => void = () => location.reload(), client?: () => void): Promise<void> {
  let r: DialogResult | undefined;
  const update = document.createElement('p');
  update.className = 'update';
  update.hidden = !updates;
  const text = document.createElement('span');
  const button = (label: string, f: () => void) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.addEventListener('click', f);
    return b;
  };
  // What the last check here found, when it wasn't another version (that's said by the state), or that it's checking.
  let said = '';
  let failed = false;
  let checking = false;
  const show = () => {
    const t = updates && updateText(updates.state);
    text.textContent = checking ? 'Checking...' : failed ? said : t ?? said;
    text.classList.toggle('available', !checking && !failed && !!t);
    text.classList.toggle('failed', !checking && failed);
    reloadButton.hidden = checking || !t;
    reloadButton.disabled = !updates?.state.ready;
  };
  const check = button('Check for updates', () => {
    checking = check.disabled = true;
    show();
    void updates?.check(true).then((r) => {
      // (An error is said even with another version seen, which stays when the server isn't reached: Reload with it.)
      failed = typeof r === 'object';
      said = typeof r === 'object' ? r.error : r === 'same' ? 'This is the latest version.' : '';
      checking = check.disabled = false;
      show();
    });
  });
  const reloadButton = button('Reload', reload);
  // The button first and the result beside it (index.html), so the button never moves as the result changes.
  update.append(check, text, reloadButton);
  show();
  // (Another version found ends Checking... before its check resolves, which waits for the worker to download it; a
  // change, by this check or the badge's, replaces an error said.)
  const changed = () => {
    checking = failed = false;
    show();
  };
  updates?.listeners.add(changed);
  try {
    r = await showDialog({
      title: 'kerne',
      body: [
        'Views STEP, glTF, three.js and 3MF models in the browser: kerne\'s GUI. kerne is a toolkit for working with ' +
          'CAD files, STEP above all, from the command line and in the browser, and the libraries beneath it, in ' +
          'TypeScript. Nothing you open is uploaded.',
        ...(VERSION ? [`Version ${VERSION}.`] : []),
        update,
        'By Marsette Vona and Claude (Anthropic).',
        [{ text: 'Licensed under AGPL-3.0-only, except the OCCT tessellation backend, LGPL-2.1 with the Open ' +
          'CASCADE exception; the demo models are CC BY-SA 4.0.' },
        // A build has licenses.md beside the page (vite.config.ts); the dev server doesn't.
        ...(import.meta.env.PROD ? [{ text: ' What the viewer bundles, and under which licenses: ' },
          { text: 'licenses.md', href: new URL('licenses.md', document.baseURI).href }, { text: '.' }] : [])],
        [{ text: 'Source: ' }, { text: REPOSITORY.replace('https://', ''), href: REPOSITORY }],
        ...(client ? [[{ text: 'Client details', action: client }]] : []),
        // (A build has the README's and the STEP tutorial's PDFs beside the page too: vite.config.ts.)
        ...(import.meta.env.PROD ? [[{ text: 'PDF documentation', href: new URL('README.pdf', document.baseURI).href },
          { text: ' and ' }, { text: 'STEP tutorial', href: new URL('step_tutorial.pdf', document.baseURI).href },
          { text: '.' }]] : []),
        ...(model ? [[{ text: 'Current model (' }, { text: 'details', action: () => void showFileDetails(
          model.properties, model.stretched) }, { text: ', ' }, { text: 'errors/warnings', action: model.problems },
        { text: '):' }], model.rows] : ['No model open.']),
      ],
      buttons: [{ label: 'Close', value: 'close', primary: true },
        ...(demo ? [{ label: 'Load demo model...', value: 'demo' }] : [])],
    });
  } finally {
    updates?.listeners.delete(changed);
  }
  if (r?.button === 'demo') demo?.();
}
