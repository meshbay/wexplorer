'use strict';
/**
 * The freedesktop.org Trash: the home trash and every mounted volume's
 * `.Trash-$uid` / `.Trash/$uid`. Files are trashed with shell.trashItem (gio),
 * so they are restorable from Nautilus; listing, restoring and purging are
 * done here because Electron has no API for them.
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { shell } = require('electron');
const mime = require('./mime');
const gnome = require('./gnome');
const { xdgDataHome, uniqueName } = require('./util');

function homeTrash() { return path.join(xdgDataHome(), 'Trash'); }

async function trashDirs() {
  const dirs = [{ dir: homeTrash(), top: null }];
  const uid = process.getuid();
  for (const v of await gnome.volumes()) {
    if (v.root) continue;
    for (const candidate of [path.join(v.path, '.Trash', String(uid)), path.join(v.path, `.Trash-${uid}`)]) {
      try {
        const st = await fsp.lstat(path.join(candidate, 'info'));
        if (st.isDirectory()) dirs.push({ dir: candidate, top: v.path });
      } catch {}
    }
  }
  return dirs;
}

function parseTrashInfo(text) {
  const p = text.match(/^Path=(.*)$/m);
  const d = text.match(/^DeletionDate=(.*)$/m);
  if (!p) return null;
  let original;
  try { original = decodeURIComponent(p[1].trim()); } catch { original = p[1].trim(); }
  return { original, deletedAt: d ? Date.parse(d[1].trim()) || 0 : 0 };
}

async function list() {
  const items = [];
  for (const { dir, top } of await trashDirs()) {
    let infos = [];
    try { infos = await fsp.readdir(path.join(dir, 'info')); } catch { continue; }
    for (const f of infos) {
      if (!f.endsWith('.trashinfo')) continue;
      const name = f.slice(0, -'.trashinfo'.length);
      const infoPath = path.join(dir, 'info', f);
      const filePath = path.join(dir, 'files', name);
      let info;
      try { info = parseTrashInfo(await fsp.readFile(infoPath, 'utf8')); } catch { continue; }
      if (!info) continue;
      let st;
      try { st = await fsp.lstat(filePath); } catch { continue; }
      const original = path.isAbsolute(info.original) ? info.original : path.join(top || '/', info.original);
      const isDir = st.isDirectory();
      const displayName = path.basename(original);
      const type = isDir ? 'inode/directory' : mime.fromName(displayName);
      items.push({
        name: displayName,
        path: filePath,
        trashName: name,
        infoPath,
        original,
        originalDir: path.dirname(original),
        deletedAt: info.deletedAt,
        kind: isDir ? 'dir' : 'file',
        size: isDir ? 0 : st.size,
        mtime: st.mtimeMs,
        mode: st.mode,
        mime: type,
        category: mime.category(type, displayName),
        hidden: false,
        trashed: true,
      });
    }
  }
  return items;
}

async function count() {
  let n = 0;
  for (const { dir } of await trashDirs()) {
    try { n += (await fsp.readdir(path.join(dir, 'info'))).filter((f) => f.endsWith('.trashinfo')).length; } catch {}
  }
  return n;
}

async function trash(p) {
  await shell.trashItem(p);
}

async function restore(items) {
  const restored = [];
  for (const it of items) {
    const destDir = path.dirname(it.original);
    await fsp.mkdir(destDir, { recursive: true });
    const name = await uniqueName(destDir, path.basename(it.original));
    const dest = path.join(destDir, name);
    try {
      await fsp.rename(it.path, dest);
    } catch (e) {
      if (e.code !== 'EXDEV') throw e;
      await fsp.cp(it.path, dest, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
      await fsp.rm(it.path, { recursive: true, force: true });
    }
    await fsp.unlink(it.infoPath).catch(() => {});
    restored.push(dest);
  }
  return restored;
}

async function purge(items) {
  for (const it of items) {
    await fsp.rm(it.path, { recursive: true, force: true });
    await fsp.unlink(it.infoPath).catch(() => {});
  }
}

async function empty() {
  await purge(await list());
  // Orphans: files without info (left behind by crashed tools).
  for (const { dir } of await trashDirs()) {
    try {
      for (const f of await fsp.readdir(path.join(dir, 'files'))) {
        await fsp.rm(path.join(dir, 'files', f), { recursive: true, force: true });
      }
    } catch {}
  }
}

/** The most recent trash entries for the given original paths (for Undo). */
async function findByOriginal(originals) {
  const all = await list();
  const out = [];
  for (const o of originals) {
    const matches = all.filter((it) => it.original === o).sort((a, b) => b.deletedAt - a.deletedAt);
    if (matches[0]) out.push(matches[0]);
  }
  return out;
}

function watch(cb) {
  const dir = path.join(homeTrash(), 'info');
  try {
    fs.mkdirSync(dir, { recursive: true });
    let t = null;
    const w = fs.watch(dir, { persistent: false }, () => { clearTimeout(t); t = setTimeout(cb, 250); });
    w.on('error', () => {});
    return w;
  } catch { return null; }
}

module.exports = { list, count, trash, restore, purge, empty, findByOriginal, watch, homeTrash };
