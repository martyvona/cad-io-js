// Where models come from: a URL (the dev server's /content/, the same server, or another that allows CORS), or local
// files, picked with the File System Access API where the browser has it (desktop Chrome, in a secure context) and an
// <input type="file"> elsewhere, or dropped on the page (docs/dev-notes.md). No copy of a file is kept: a local file as
// its File (read from disk again when needed), a URL fetched again, each checked against the SHA-256 it had when it
// loaded (readAgain). No file system handles are stored. Models
// below the content root (content/ beside the page: the dev server's /content/, and the demo models in a deployment)
// can be named by their path within it: a relative path in `?model=` and in Load URL..., which read what they're given
// alike (typedUrl).

import { sha256 } from '@ncotb/cad-scene';
import { formatOf, type Format } from './formats.ts';
import type { ModelInput } from './model-load.ts';

/**
 * A model's file: where it's read from (a local File, or a URL), its size and SHA-256 as it loaded, and where the files
 * it names (a .gltf's .bin) are found. Its bytes only while it's being loaded: they go to the model worker (moved, not
 * copied), and are read again from the file or URL when needed (readAgain).
 */
export interface Source {
  /** The file's name (for messages and its format). */
  name: string;
  /** Its size in bytes, and its SHA-256 (hex), as it loaded. */
  size: number;
  sha256: string;
  /** The local file (read again from disk), or undefined for one from a URL. */
  file?: File;
  /** Where it's fetched again and relative references resolve: the file's URL, or undefined for a local file. */
  url?: string;
  /** Local files given with it, by name (a .gltf's .bin), read when it's loaded. */
  siblings?: Map<string, Blob>;
  /** Its bytes, from its reading until they're handed to the model worker (then detached). */
  bytes?: ArrayBuffer;
}

/** A SHA-256 in hex. */
export const hashOf = async (bytes: ArrayBuffer): Promise<string> =>
  Array.from(await sha256(new Uint8Array(bytes)), (x) => x.toString(16).padStart(2, '0')).join('');

/** The content root's URL: content/ beside the page. */
export const contentRoot = (): string => new URL('content/', document.baseURI).href;

/**
 * The URL of a path within the content root (`demo/part.step`, a plain path, not URL-encoded), or undefined if it
 * isn't one: empty, absolute (`/...`, `//host/...`), or with empty, `.` or `..` segments. Each segment is encoded, so
 * `:` (a scheme), `\`, `?`, `#` and `%` are characters of a name.
 */
export function contentUrl(p: string): string | undefined {
  const segments = p.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) return undefined;
  const url = new URL(segments.map(encodeURIComponent).join('/'), contentRoot()).href;
  // Always below the root, given the above: a guard.
  return url.startsWith(contentRoot()) ? url : undefined;
}

/** A URL's path within the content root, or undefined if it isn't below it (for links: `?model=`). */
export function contentPath(url: string): string | undefined {
  const root = contentRoot();
  if (!url.startsWith(root) || /[?#]/.test(url)) return undefined;
  try {
    return url.slice(root.length).split('/').map(decodeURIComponent).join('/');
  } catch {
    return undefined;
  }
}

/**
 * What `?model=` and Load URL... load for what they're given: a URL (`https://...`, `//host/...`) or a path on the
 * page's server (`/content/...`) as it is, a relative path within the content root; undefined if it's neither.
 */
export function typedUrl(typed: string): string | undefined {
  if (/^[a-z][a-z0-9+.-]*:/i.test(typed) || typed.startsWith('/')) return typed;
  return contentUrl(typed);
}

export async function fromUrl(url: string): Promise<Source> {
  const { name, bytes, url: abs } = await fetchBytes(url);
  return { name, bytes, size: bytes.byteLength, sha256: await hashOf(bytes), url: abs };
}

/** A URL's bytes, its name (the path's last segment) and its absolute URL; throws, saying why, if it can't be had. */
async function fetchBytes(url: string): Promise<{ name: string; bytes: ArrayBuffer; url: string }> {
  const abs = new URL(url, document.baseURI).href;
  let r: Response;
  try {
    r = await fetch(abs);
  } catch (e) {
    // (The browser says only "Failed to fetch": the server unreachable, or not letting this page read it.)
    throw new Error(`could not fetch ${abs} (${(e as Error).message}): the server can't be reached, or doesn't let ` +
      'this page read it (CORS)');
  }
  if (!r.ok) throw new Error(`${r.status === 404 ? 'not found' : 'the server refused it'} (${r.status} ` +
    `${r.statusText}): ${abs}`);
  const name = decodeURIComponent(new URL(abs).pathname.split('/').pop() || abs);
  return { name, bytes: await r.arrayBuffer(), url: abs };
}

/**
 * The model among local files (the first whose format is known: .bin and images are only referred to) with the
 * others as its siblings, or undefined if none is a model.
 */
export async function fromFiles(files: readonly File[]): Promise<Source | undefined> {
  const model = files.find((f) => formatOf(f.name) !== undefined);
  if (!model) return undefined;
  const siblings = new Map(files.filter((f) => f !== model).map((f) => [f.name, f as Blob] as const));
  const bytes = await model.arrayBuffer();
  return { name: model.name, bytes, size: bytes.byteLength, sha256: await hashOf(bytes), file: model, siblings };
}

/**
 * The file read again (its File from disk, its URL fetched), and whether it's what loaded (the same size and
 * SHA-256). Throws, saying so, where it can't be read: a local file moved, deleted or changed since (the browser then
 * refuses it), a URL the server no longer gives or that can't be reached.
 */
export async function readAgain(src: Source): Promise<{ bytes: ArrayBuffer; same: boolean }> {
  let bytes: ArrayBuffer;
  if (src.file) {
    try {
      bytes = await src.file.arrayBuffer();
    } catch (e) {
      throw new Error(`${src.name} can't be read again (${(e as Error).message}): it was moved, deleted or changed ` +
        'since it was opened; open it again');
    }
  } else if (src.url) bytes = (await fetchBytes(src.url)).bytes;
  else throw new Error(`${src.name}: nowhere to read it again from`);
  return { bytes, same: bytes.byteLength === src.size && await hashOf(bytes) === src.sha256 };
}

/**
 * What the model worker is given for a model: its bytes (the source's own, to be transferred: the source keeps none),
 * and for a .gltf the buffers it names by URI (not data URIs, which it holds), from the local files given with it
 * (by the URI's last segment) or beside its URL. Images aren't fetched: textures aren't read. Throws if a buffer
 * can't be found, or the source has no bytes (read it again first).
 */
export async function modelInput(src: Source, format: Format): Promise<ModelInput> {
  if (!src.bytes || !src.bytes.byteLength && src.size) throw new Error(`${src.name}: not read (read it again first)`);
  const bytes = new Uint8Array(src.bytes);
  if (format !== 'gltf') return { format, bytes };
  let json: { buffers?: { uri?: string }[] };
  try {
    json = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    // (The importer says it isn't glTF.)
    return { format, bytes };
  }
  const resources: Record<string, Uint8Array> = {};
  for (const uri of (json.buffers ?? []).flatMap((b) => (b.uri && !b.uri.startsWith('data:') ? [b.uri] : []))) {
    const local = src.siblings?.get(decodeURIComponent(uri.split('/').pop() ?? ''));
    if (local) resources[uri] = new Uint8Array(await local.arrayBuffer());
    else if (src.url) resources[uri] = new Uint8Array((await fetchBytes(new URL(uri, src.url).href)).bytes);
    else throw new Error(`${src.name} needs ${uri}: open it together with the .gltf`);
  }
  return { format, bytes, resources };
}

interface SaverWindow {
  showSaveFilePicker?(o: { suggestedName?: string; types?: { description: string; accept: Record<string,
    string[]> }[] }): Promise<{ createWritable(): Promise<{ write(data: Blob): Promise<void>; close(): Promise<void> }> }>;
}

/** Where a file goes once it's made: written by the save dialog's choice, or downloaded. */
export interface SaveTarget {
  how: 'saved' | 'downloaded';
  write(parts: BlobPart[]): Promise<void>;
}

/**
 * Asks where a file goes (File's Save... and Export...): the browser's save dialog (File System Access, as Open file
 * uses: desktop Chrome in a secure context), its name suggested and, given a type, its extension kept; elsewhere a
 * download by that name when it's written (the browser's downloads folder, or its asking, as its settings say). Asked
 * first, so a file made afterwards (an export, seconds later) can still be saved: the dialog needs the page's click.
 * Undefined if cancelled; the target's write throws if writing fails.
 */
export async function saveTarget(name: string, type?: { description: string; mime: string; ext: string }):
  Promise<SaveTarget | undefined> {
  const w = window as SaverWindow;
  if (w.showSaveFilePicker && window.isSecureContext) {
    let handle;
    try {
      handle = await w.showSaveFilePicker({ suggestedName: name,
        ...(type ? { types: [{ description: type.description, accept: { [type.mime]: [type.ext] } }] } : {}) });
    } catch (e) {
      if ((e as Error).name === 'AbortError') return undefined;
      throw e;
    }
    return { how: 'saved', write: async (parts) => {
      const out = await handle.createWritable();
      await out.write(new Blob(parts));
      await out.close();
    } };
  }
  return { how: 'downloaded', write: async (parts) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(parts));
    a.download = name;
    a.click();
    // (Revoked once the download has surely begun.)
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  } };
}

/** Saves a file's bytes where the user chooses (saveTarget). */
export async function saveFile(name: string, bytes: ArrayBuffer): Promise<'saved' | 'downloaded' | 'cancelled'> {
  const t = await saveTarget(name);
  if (!t) return 'cancelled';
  await t.write([bytes]);
  return t.how;
}

interface PickerWindow { showOpenFilePicker?(o: { multiple: boolean }): Promise<{ getFile(): Promise<File> }[]> }

/** Asks for local files: the browser's file picker, several allowed (a .gltf with its .bin). Empty if cancelled. */
export async function pickFiles(): Promise<File[]> {
  const w = window as PickerWindow;
  if (w.showOpenFilePicker && window.isSecureContext) {
    try {
      return await Promise.all((await w.showOpenFilePicker({ multiple: true })).map((h) => h.getFile()));
    } catch (e) {
      if ((e as Error).name === 'AbortError') return [];
      throw e;
    }
  }
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.addEventListener('change', () => resolve([...input.files ?? []]));
    input.addEventListener('cancel', () => resolve([]));
    input.click();
  });
}
