'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const mime = require('./mime');
const { run, uniqueName, splitName } = require('./util');

const BATCH = 256;

function kindOf(st) {
  if (st.isDirectory()) return 'dir';
  if (st.isFile()) return 'file';
  return 'other';
}

/** Names listed in a directory's `.hidden` file (a Nautilus convention). */
async function readDotHidden(dir) {
  try {
    const text = await fsp.readFile(path.join(dir, '.hidden'), 'utf8');
    return new Set(text.split('\n').map((s) => s.trim()).filter(Boolean));
  } catch { return new Set(); }
}

async function entryFor(dir, name, dotHidden) {
  const full = path.join(dir, name);
  let lst;
  try { lst = await fsp.lstat(full); } catch (e) {
    return { name, path: full, kind: 'other', error: e.code };
  }
  let st = lst;
  let isLink = lst.isSymbolicLink();
  let broken = false;
  let target;
  if (isLink) {
    try { target = await fsp.readlink(full); } catch {}
    try { st = await fsp.stat(full); } catch { broken = true; }
  }
  const kind = broken ? 'file' : kindOf(st);
  const type = kind === 'dir' ? 'inode/directory'
    : broken ? 'inode/symlink'
    : kind === 'other' ? specialMime(st)
    : mime.fromName(name);
  return {
    name,
    path: full,
    kind,
    isLink,
    broken,
    target,
    size: kind === 'file' && !broken ? st.size : 0,
    mtime: st.mtimeMs,
    btime: st.birthtimeMs || st.ctimeMs,
    atime: st.atimeMs,
    mode: st.mode,
    uid: st.uid,
    gid: st.gid,
    dev: st.dev,
    mime: type,
    category: broken ? 'link' : mime.category(type, name),
    hidden: name.startsWith('.') || name.endsWith('~') || dotHidden.has(name),
    executable: kind === 'file' && (st.mode & 0o111) !== 0,
  };
}

function specialMime(st) {
  if (st.isSocket()) return 'inode/socket';
  if (st.isFIFO()) return 'inode/fifo';
  if (st.isBlockDevice()) return 'inode/blockdevice';
  if (st.isCharacterDevice()) return 'inode/chardevice';
  return 'application/octet-stream';
}

/** List a directory. Hidden entries are flagged, not dropped: the view filters. */
async function listDir(dir) {
  const names = [];
  let handle;
  try {
    handle = await fsp.opendir(dir, { bufferSize: 128 });
    for await (const d of handle) names.push(d.name);
  } catch (e) {
    return { path: dir, entries: [], error: e.code || String(e) };
  }
  const dotHidden = await readDotHidden(dir);
  const entries = [];
  for (let i = 0; i < names.length; i += BATCH) {
    const chunk = names.slice(i, i + BATCH);
    entries.push(...await Promise.all(chunk.map((n) => entryFor(dir, n, dotHidden))));
  }
  let writable = true;
  try { await fsp.access(dir, fs.constants.W_OK); } catch { writable = false; }
  return { path: dir, entries, writable };
}

/** Only the sub-directories, for the navigation tree. */
async function listSubdirs(dir) {
  const out = [];
  try {
    const dotHidden = await readDotHidden(dir);
    for (const d of await fsp.readdir(dir, { withFileTypes: true })) {
      let isDir = d.isDirectory();
      if (d.isSymbolicLink()) {
        try { isDir = (await fsp.stat(path.join(dir, d.name))).isDirectory(); } catch { isDir = false; }
      }
      if (isDir) {
        out.push({ name: d.name, path: path.join(dir, d.name),
          hidden: d.name.startsWith('.') || dotHidden.has(d.name), isLink: d.isSymbolicLink() });
      }
    }
  } catch (e) { return { entries: [], error: e.code }; }
  return { entries: out };
}

async function statEntry(p) {
  return entryFor(path.dirname(p), path.basename(p), await readDotHidden(path.dirname(p)));
}

async function exists(p) {
  try { await fsp.lstat(p); return true; } catch { return false; }
}

async function isDirectory(p) {
  try { return (await fsp.stat(p)).isDirectory(); } catch { return false; }
}

function validateName(name) {
  if (typeof name !== 'string') return 'invalid';
  if (!name || name === '.' || name === '..') return 'invalid';
  if (name.includes('/') || name.includes('\0')) return 'slash';
  if (Buffer.byteLength(name) > 255) return 'tooLong';
  return null;
}

async function mkdir(parent, name) {
  const bad = validateName(name);
  if (bad) throw Object.assign(new Error(bad), { code: 'EINVALNAME' });
  const finalName = await uniqueName(parent, name);
  const p = path.join(parent, finalName);
  await fsp.mkdir(p);
  return p;
}

async function newFile(parent, name, templatePath) {
  const bad = validateName(name);
  if (bad) throw Object.assign(new Error(bad), { code: 'EINVALNAME' });
  const finalName = await uniqueName(parent, name);
  const p = path.join(parent, finalName);
  if (templatePath) await fsp.copyFile(templatePath, p, fs.constants.COPYFILE_EXCL);
  else await fsp.writeFile(p, '', { flag: 'wx' });
  return p;
}

async function rename(p, newName) {
  const bad = validateName(newName);
  if (bad) throw Object.assign(new Error(bad), { code: 'EINVALNAME' });
  const dest = path.join(path.dirname(p), newName);
  if (dest === p) return p;
  // A case-only change on a case-insensitive volume reports the destination as
  // existing; it is the same inode, so the rename is still safe.
  if (await exists(dest)) {
    const [a, b] = await Promise.all([fsp.lstat(p), fsp.lstat(dest)]);
    if (a.ino !== b.ino || a.dev !== b.dev) throw Object.assign(new Error('exists'), { code: 'EEXIST' });
  }
  await fsp.rename(p, dest);
  return dest;
}

async function chmod(p, mode) {
  await fsp.chmod(p, mode);
  return (await fsp.stat(p)).mode;
}

// ── Users and groups ───────────────────────────────────────────────────────

const idNames = { user: new Map(), group: new Map() };
async function idName(kind, id) {
  const cache = idNames[kind];
  if (cache.has(id)) return cache.get(id);
  let name = String(id);
  const r = await run('getent', [kind === 'user' ? 'passwd' : 'group', String(id)], { timeout: 3000 });
  if (r.ok && r.stdout) name = r.stdout.split(':')[0] || name;
  cache.set(id, name);
  return name;
}

/** Everything the Properties dialog shows for one path. */
async function details(p) {
  const e = await statEntry(p);
  let lst;
  try { lst = await fsp.lstat(p); } catch {}
  const st = e.kind && lst ? (e.isLink && !e.broken ? await fsp.stat(p) : lst) : null;
  let writable = true;
  try { await fsp.access(p, fs.constants.W_OK); } catch { writable = false; }
  return {
    ...e,
    owner: st ? await idName('user', st.uid) : '',
    group: st ? await idName('group', st.gid) : '',
    blocks: st ? st.blocks : 0,
    nlink: st ? st.nlink : 0,
    ino: st ? st.ino : 0,
    writable,
    isOwner: st ? st.uid === process.getuid() : false,
    mimeComment: null,
  };
}

/** Recursive size of a set of paths; reports progress and can be cancelled. */
async function measure(paths, onProgress, signal) {
  const acc = { size: 0, onDisk: 0, files: 0, dirs: 0 };
  let last = 0;
  const report = (force) => {
    const now = Date.now();
    if (force || now - last > 150) { last = now; onProgress({ ...acc, done: !!force }); }
  };
  const seen = new Set();
  async function walk(p, top) {
    if (signal.aborted) return;
    let st;
    try { st = await fsp.lstat(p); } catch { return; }
    const key = `${st.dev}:${st.ino}`;
    if (st.nlink > 1 && !st.isDirectory()) { if (seen.has(key)) return; seen.add(key); }
    if (st.isDirectory()) {
      if (!top) acc.dirs++;
      let names = [];
      try { names = await fsp.readdir(p); } catch { return; }
      for (const n of names) { await walk(path.join(p, n), false); if (signal.aborted) return; }
    } else {
      acc.files++;
      acc.size += st.size;
      acc.onDisk += st.blocks * 512;
    }
    report(false);
  }
  for (const p of paths) await walk(p, paths.length === 1);
  report(true);
  return acc;
}

/** Disk usage of the volume containing `p`. */
async function volumeUsage(p) {
  try {
    const s = await fsp.statfs(p);
    return { total: s.blocks * s.bsize, free: s.bavail * s.bsize, type: s.type };
  } catch { return null; }
}

/** Templates from ~/Templates (XDG_TEMPLATES_DIR) for the "New" menu. */
async function templates(dir) {
  if (!dir) return [];
  const out = [];
  try {
    for (const d of await fsp.readdir(dir, { withFileTypes: true })) {
      if (d.isFile() && !d.name.startsWith('.')) {
        const type = mime.fromName(d.name);
        out.push({ name: d.name, label: splitName(d.name).stem, path: path.join(dir, d.name),
          mime: type, category: mime.category(type, d.name) });
      }
    }
  } catch {}
  return out.sort((a, b) => a.label.localeCompare(b.label));
}

module.exports = {
  listDir, listSubdirs, statEntry, exists, isDirectory, validateName,
  mkdir, newFile, rename, chmod, details, measure, volumeUsage, templates,
};
