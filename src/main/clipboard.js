'use strict';
/**
 * Cut/copy/paste shared with Nautilus and other GTK apps: files travel as
 * `x-special/gnome-copied-files` ("copy|cut\nuri\nuri…"), plus `text/uri-list`
 * and plain paths for everything else (editors, terminals, browsers).
 */

const { clipboard, ClipboardItem } = require('electron');
const { pathToUri, uriToPath } = require('./util');

const GNOME = 'electron application/osclipboard;format="x-special/gnome-copied-files"';
const KDE_CUT = 'electron application/osclipboard;format="application/x-kde-cutselection"';

async function writeFiles(paths, mode) {
  const uris = paths.map(pathToUri);
  const items = {
    [GNOME]: new Blob([`${mode === 'cut' ? 'cut' : 'copy'}\n${uris.join('\n')}`]),
    'text/uri-list': new Blob([uris.join('\r\n') + '\r\n']),
    'text/plain': paths.join('\n'),
  };
  if (mode === 'cut') items[KDE_CUT] = new Blob(['1']);
  await clipboard.write([new ClipboardItem(items)]);
}

async function readText(item, type) {
  try {
    const v = await item.getType(type);
    return typeof v === 'string' ? v : await v.text();
  } catch { return null; }
}

/** { mode: 'copy'|'cut', paths } or null when the clipboard holds no files. */
async function readFiles() {
  let items;
  try { items = await clipboard.read(); } catch { return null; }
  for (const item of items) {
    if (item.types.includes(GNOME)) {
      const text = await readText(item, GNOME);
      if (text) {
        const [mode, ...rest] = text.split('\n').map((s) => s.trim()).filter(Boolean);
        const paths = rest.map(uriToPath).filter(Boolean);
        if (paths.length && (mode === 'copy' || mode === 'cut')) return { mode, paths };
      }
    }
    if (item.types.includes('text/uri-list')) {
      const text = await readText(item, 'text/uri-list');
      const paths = (text || '').split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#'))
        .map(uriToPath).filter(Boolean);
      const cut = item.types.includes(KDE_CUT) && (await readText(item, KDE_CUT)) === '1';
      if (paths.length) return { mode: cut ? 'cut' : 'copy', paths };
    }
  }
  return null;
}

async function hasFiles() {
  try { return (await clipboard.has(GNOME)) || (await clipboard.has('text/uri-list')); } catch { return false; }
}

async function writeText(text) { await clipboard.writeText(String(text)); }

async function clear() { try { await clipboard.clear(); } catch {} }

module.exports = { writeFiles, readFiles, hasFiles, writeText, clear };
