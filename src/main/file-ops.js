'use strict';
/**
 * Long-running file operations: copy, move, delete, trash, plus the archive
 * jobs. Each runs in the main process, reports progress to the window that
 * started it, can be paused and cancelled, and asks the window when a
 * destination already exists (replace / skip / keep both, optionally for all).
 */

const EventEmitter = require('node:events');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const trash = require('./trash');
const { uniqueName, splitName, isInside } = require('./util');

const SMALL_FILE = 8 * 1024 * 1024;
const CHUNK = 1024 * 1024;

let nextId = 1;

class Cancelled extends Error { constructor() { super('cancelled'); this.code = 'ECANCELED'; } }

class Operation extends EventEmitter {
  constructor(kind, params) {
    super();
    this.id = nextId++;
    this.kind = kind;
    this.params = params;
    this.state = 'scanning';
    this.bytesTotal = 0;
    this.bytesDone = 0;
    this.filesTotal = 0;
    this.filesDone = 0;
    this.current = '';
    this.errors = [];
    this.result = { created: [], moved: [], trashed: [], removed: [] };
    this.cancelled = false;
    this.paused = false;
    this.pauseWaiters = [];
    this.applyAll = null;
    this.pendingConflict = null;
    this.startedAt = Date.now();
    this.lastEmit = 0;
    this.speedSamples = [];
  }

  snapshot() {
    const now = Date.now();
    this.speedSamples.push([now, this.bytesDone]);
    while (this.speedSamples.length > 2 && now - this.speedSamples[0][0] > 3000) this.speedSamples.shift();
    const [t0, b0] = this.speedSamples[0];
    const speed = now > t0 ? ((this.bytesDone - b0) * 1000) / (now - t0) : 0;
    return {
      id: this.id, kind: this.kind, state: this.state,
      bytesTotal: this.bytesTotal, bytesDone: this.bytesDone,
      filesTotal: this.filesTotal, filesDone: this.filesDone,
      current: this.current, speed,
      destDir: this.params.destDir || null,
      sources: (this.params.sources || []).slice(0, 3),
      sourceCount: (this.params.sources || []).length,
      errors: this.errors.slice(0, 50), errorCount: this.errors.length,
      result: this.state === 'done' || this.state === 'cancelled' || this.state === 'error' ? this.result : null,
      startedAt: this.startedAt,
    };
  }

  emitUpdate(force) {
    const now = Date.now();
    if (!force && now - this.lastEmit < 100) return;
    this.lastEmit = now;
    this.emit('update', this.snapshot());
  }

  async checkpoint() {
    if (this.cancelled) throw new Cancelled();
    if (this.paused) {
      await new Promise((r) => this.pauseWaiters.push(r));
      if (this.cancelled) throw new Cancelled();
    }
  }

  pause(on) {
    this.paused = on;
    if (!on) { const w = this.pauseWaiters; this.pauseWaiters = []; w.forEach((r) => r()); }
    this.state = on ? 'paused' : 'running';
    this.emitUpdate(true);
  }

  cancel() {
    this.cancelled = true;
    this.pause(false);
    if (this.pendingConflict) this.pendingConflict({ action: 'cancel' });
  }

  /** Ask the window what to do about an existing destination. */
  async conflict(src, dest, srcSt, destSt) {
    if (this.applyAll) return this.applyAll;
    const prev = this.state;
    this.state = 'conflict';
    const decision = await new Promise((resolve) => {
      this.pendingConflict = resolve;
      this.emit('conflict', {
        id: this.id,
        source: { path: src, name: path.basename(src), size: srcSt.size, mtime: srcSt.mtimeMs, dir: srcSt.isDirectory() },
        dest: { path: dest, name: path.basename(dest), size: destSt.size, mtime: destSt.mtimeMs, dir: destSt.isDirectory() },
      });
    });
    this.pendingConflict = null;
    this.state = prev;
    if (decision.action === 'cancel') throw new Cancelled();
    if (decision.applyAll) this.applyAll = { action: decision.action };
    return decision;
  }

  resolveConflict(decision) {
    if (this.pendingConflict) this.pendingConflict(decision);
  }
}

// ── Scanning ───────────────────────────────────────────────────────────────

async function scanTree(p, acc, op) {
  await op.checkpoint();
  let st;
  try { st = await fsp.lstat(p); } catch { return; }
  if (st.isDirectory()) {
    let names = [];
    try { names = await fsp.readdir(p); } catch { return; }
    for (const n of names) await scanTree(path.join(p, n), acc, op);
  } else {
    acc.files++;
    if (st.isFile()) acc.bytes += st.size;
  }
}

async function treeSize(p, op) {
  const acc = { files: 0, bytes: 0 };
  await scanTree(p, acc, op);
  return acc;
}

// ── Copy / move ────────────────────────────────────────────────────────────

async function copyFileWithProgress(op, src, dest, st) {
  if (st.size <= SMALL_FILE) {
    await fsp.copyFile(src, dest, fs.constants.COPYFILE_FICLONE);
    op.bytesDone += st.size;
  } else {
    const rh = await fsp.open(src, 'r');
    let wh;
    try {
      wh = await fsp.open(dest, 'w', st.mode & 0o777);
      const buf = Buffer.allocUnsafe(CHUNK);
      let pos = 0;
      for (;;) {
        await op.checkpoint();
        const { bytesRead } = await rh.read(buf, 0, CHUNK, pos);
        if (!bytesRead) break;
        let written = 0;
        while (written < bytesRead) {
          const { bytesWritten } = await wh.write(buf, written, bytesRead - written);
          written += bytesWritten;
        }
        pos += bytesRead;
        op.bytesDone += bytesRead;
        op.emitUpdate();
      }
    } catch (e) {
      await wh?.close().catch(() => {});
      wh = null;
      await fsp.unlink(dest).catch(() => {});
      throw e;
    } finally {
      await rh.close().catch(() => {});
      await wh?.close().catch(() => {});
    }
  }
  await fsp.chmod(dest, st.mode & 0o7777).catch(() => {});
  await fsp.utimes(dest, st.atime, st.mtime).catch(() => {});
}

async function copyTree(op, src, dest, st) {
  await op.checkpoint();
  op.current = src;
  if (st.isSymbolicLink()) {
    const target = await fsp.readlink(src);
    await fsp.symlink(target, dest);
    op.filesDone++;
  } else if (st.isDirectory()) {
    await fsp.mkdir(dest, { mode: st.mode & 0o7777 }).catch((e) => { if (e.code !== 'EEXIST') throw e; });
    const names = await fsp.readdir(src);
    for (const n of names) {
      await transfer(op, path.join(src, n), path.join(dest, n), false, false);
    }
    await fsp.chmod(dest, st.mode & 0o7777).catch(() => {});
    await fsp.utimes(dest, st.atime, st.mtime).catch(() => {});
  } else if (st.isFile()) {
    await copyFileWithProgress(op, src, dest, st);
    op.filesDone++;
  } else {
    op.errors.push({ path: src, code: 'ESPECIAL' });
    op.filesDone++;
  }
  op.emitUpdate();
}

/**
 * Move or copy `src` to `dest`. `top` marks the user's selection (what Undo
 * has to know about); nested items only report errors.
 */
async function transfer(op, src, dest, isMove, top) {
  await op.checkpoint();
  let st;
  try { st = await fsp.lstat(src); } catch (e) { op.errors.push({ path: src, code: e.code }); return null; }

  let destSt = null;
  try { destSt = await fsp.lstat(dest); } catch {}

  if (destSt) {
    if (destSt.ino === st.ino && destSt.dev === st.dev) return null; // same item
    if (st.isDirectory() && destSt.isDirectory()) {
      // Folders merge, as on Windows: conflicts are asked per file inside.
      for (const n of await fsp.readdir(src)) {
        await transfer(op, path.join(src, n), path.join(dest, n), isMove, false);
      }
      if (isMove) await fsp.rmdir(src).catch(() => {});
      if (top) (isMove ? op.result.moved.push({ from: src, to: dest, merged: true }) : op.result.created.push(dest));
      return dest;
    }
    const decision = await op.conflict(src, dest, st, destSt);
    if (decision.action === 'skip') {
      const sz = st.isDirectory() ? await treeSize(src, op) : { files: 1, bytes: st.isFile() ? st.size : 0 };
      if (!isMove || !op.sameDevice) op.bytesDone += sz.bytes;
      op.filesDone += sz.files;
      op.emitUpdate();
      return null;
    }
    if (decision.action === 'keepBoth') {
      dest = path.join(path.dirname(dest), await uniqueName(path.dirname(dest), path.basename(dest)));
    } else if (decision.action === 'replace') {
      await fsp.rm(dest, { recursive: true, force: true });
    }
  }

  if (isMove) {
    try {
      await fsp.rename(src, dest);
      if (op.sameDevice) op.filesDone++;
      else {
        const sz = st.isDirectory() ? await treeSize(dest, op) : { files: 1, bytes: st.size };
        op.bytesDone += sz.bytes; op.filesDone += sz.files;
      }
      if (top) op.result.moved.push({ from: src, to: dest });
      op.emitUpdate();
      return dest;
    } catch (e) {
      if (e.code !== 'EXDEV') { op.errors.push({ path: src, code: e.code }); return null; }
    }
    // Different filesystem: copy, then remove the source.
    try {
      await copyTree(op, src, dest, st);
      await fsp.rm(src, { recursive: true, force: true });
      if (top) op.result.moved.push({ from: src, to: dest });
      return dest;
    } catch (e) {
      if (e instanceof Cancelled) throw e;
      op.errors.push({ path: src, code: e.code });
      return null;
    }
  }

  try {
    await copyTree(op, src, dest, st);
    if (top) op.result.created.push(dest);
    return dest;
  } catch (e) {
    if (e instanceof Cancelled) {
      if (top) await fsp.rm(dest, { recursive: true, force: true }).catch(() => {});
      throw e;
    }
    op.errors.push({ path: src, code: e.code });
    return null;
  }
}

/** "name - Copy.ext", "name - Copy (2).ext"... for a copy into its own folder. */
async function copyName(dir, name, suffix) {
  const { stem, ext } = splitName(name);
  return uniqueName(dir, `${stem} - ${suffix}${ext}`);
}

async function runTransfer(op, isMove) {
  const { sources, destDir, pairs, copySuffix = 'Copy' } = op.params;
  const jobs = pairs ? pairs.map((p) => ({ src: p.from, dest: p.to }))
    : sources.map((src) => ({ src, dest: path.join(destDir, path.basename(src)) }));

  // Reject a folder into itself before doing anything at all.
  for (const j of jobs) {
    if (isInside(j.dest, j.src) && j.dest !== j.src) {
      throw Object.assign(new Error('into itself'), { code: 'EINTOSELF', path: j.src });
    }
  }

  let destDev = null;
  try { destDev = (await fsp.stat(destDir || path.dirname(jobs[0].dest))).dev; } catch {}
  op.sameDevice = false;
  if (isMove) {
    const devs = await Promise.all(jobs.map((j) => fsp.lstat(j.src).then((s) => s.dev).catch(() => null)));
    op.sameDevice = devs.every((d) => d === destDev);
  }
  if (op.sameDevice) {
    op.filesTotal = jobs.length;
  } else {
    for (const j of jobs) {
      const sz = await treeSize(j.src, op);
      op.filesTotal += sz.files;
      op.bytesTotal += sz.bytes;
      op.emitUpdate();
    }
  }
  op.state = 'running';
  op.emitUpdate(true);

  for (const j of jobs) {
    let dest = j.dest;
    if (path.resolve(j.src) === path.resolve(dest)) {
      if (isMove) { op.filesDone++; continue; } // moving into the same folder: nothing to do
      dest = path.join(path.dirname(dest), await copyName(path.dirname(dest), path.basename(dest), copySuffix));
    }
    await transfer(op, j.src, dest, isMove, true);
  }
}

// ── Delete / trash ─────────────────────────────────────────────────────────

async function runDelete(op) {
  const { sources } = op.params;
  op.filesTotal = sources.length;
  op.state = 'running';
  op.emitUpdate(true);
  for (const p of sources) {
    await op.checkpoint();
    op.current = p;
    try {
      await fsp.rm(p, { recursive: true, force: false });
      op.result.removed.push(p);
    } catch (e) { op.errors.push({ path: p, code: e.code }); }
    op.filesDone++;
    op.emitUpdate();
  }
}

async function runTrash(op) {
  const { sources } = op.params;
  op.filesTotal = sources.length;
  op.state = 'running';
  op.emitUpdate(true);
  for (const p of sources) {
    await op.checkpoint();
    op.current = p;
    try {
      await trash.trash(p);
      op.result.trashed.push(p);
    } catch (e) { op.errors.push({ path: p, code: e.code || 'ETRASH', message: String(e.message || e) }); }
    op.filesDone++;
    op.emitUpdate();
  }
}

// ── Manager ────────────────────────────────────────────────────────────────

const RUNNERS = {
  copy: (op) => runTransfer(op, false),
  move: (op) => runTransfer(op, true),
  delete: runDelete,
  trash: runTrash,
};

const ops = new Map();

function register(kind, fn) { RUNNERS[kind] = fn; }

/**
 * Start an operation. `sink` receives ('update', snapshot) and
 * ('conflict', payload) events.
 */
function start(kind, params, sink) {
  const runner = RUNNERS[kind];
  if (!runner) throw new Error(`unknown operation ${kind}`);
  const op = new Operation(kind, params);
  ops.set(op.id, op);
  op.on('update', (s) => sink('update', s));
  op.on('conflict', (c) => sink('conflict', c));
  (async () => {
    try {
      await runner(op);
      op.state = 'done';
    } catch (e) {
      if (e instanceof Cancelled) op.state = 'cancelled';
      else { op.state = 'error'; op.errors.push({ path: e.path || '', code: e.code || 'EUNKNOWN', message: String(e.message || e) }); }
    }
    op.current = '';
    op.emitUpdate(true);
    setTimeout(() => ops.delete(op.id), 60000).unref?.();
  })();
  return op.id;
}

function control(id, action, arg) {
  const op = ops.get(id);
  if (!op) return false;
  if (action === 'cancel') op.cancel();
  else if (action === 'pause') op.pause(true);
  else if (action === 'resume') op.pause(false);
  else if (action === 'resolve') op.resolveConflict(arg || { action: 'skip' });
  return true;
}

module.exports = { start, control, register, Operation, Cancelled };
