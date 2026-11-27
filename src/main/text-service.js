'use strict';
/**
 * Text files of any size for the viewer. A sparse index keeps the byte offset
 * of every BLOCK-th line, so a multi-gigabyte log costs a few hundred KB of
 * memory and any line can be reached by reading at most one block. The index
 * is built in the background (lines become reachable as it grows) and can
 * follow a growing file like `tail -f`.
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');

const BLOCK = 512;               // lines per index entry
const READ = 4 * 1024 * 1024;    // indexing read size
const MAX_LINE = 20000;          // characters shown per line
const SNIFF = 64 * 1024;

const docs = new Map();
let nextId = 1;

function looksBinary(buf) {
  if (buf.length >= 2 && ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff))) return false;
  let control = 0;
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i];
    if (b === 0) return true;
    if (b < 7 || (b > 13 && b < 27 && b !== 0x1b)) control++;
  }
  return buf.length > 0 && control / buf.length > 0.1;
}

function detectEncoding(buf) {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return { encoding: 'utf-8', bom: 3 };
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return { encoding: 'utf-16le', bom: 2 };
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return { encoding: 'utf-16be', bom: 2 };
  // Trim a possibly cut multibyte sequence at the end of the sample.
  let end = buf.length;
  for (let k = 0; k < 4 && end > 0 && (buf[end - 1] & 0xc0) === 0x80; k++) end--;
  if (end > 0 && buf[end - 1] >= 0xc0) end--;
  try { new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, end)); return { encoding: 'utf-8', bom: 0 }; } catch {}
  return { encoding: 'windows-1252', bom: 0 };
}

async function open(p, sink) {
  const fh = await fsp.open(p, 'r');
  const st = await fh.stat();
  const head = Buffer.alloc(Math.min(SNIFF, st.size));
  if (head.length) await fh.read(head, 0, head.length, 0);
  const { encoding, bom } = detectEncoding(head);
  const doc = {
    id: nextId++, path: p, fh, size: st.size, mtime: st.mtimeMs, encoding, bom,
    binary: looksBinary(head), sparse: [bom], lines: 0, indexed: bom, indexing: false,
    lastByteNewline: true, sink, watcher: null, closed: false,
  };
  docs.set(doc.id, doc);
  indexMore(doc);
  return info(doc);
}

function info(doc) {
  return { id: doc.id, size: doc.size, encoding: doc.encoding, binary: doc.binary,
    lineCount: lineCount(doc), indexing: doc.indexed < doc.size };
}

function lineCount(doc) {
  if (doc.size <= doc.bom) return 1;
  return doc.lines + (doc.lastByteNewline ? 0 : 1) || 1;
}

const NL_16LE = Buffer.from([0x0a, 0x00]);
const NL_16BE = Buffer.from([0x00, 0x0a]);

/** Find newlines from doc.indexed to doc.size, extending the sparse index. */
async function indexMore(doc) {
  if (doc.indexing || doc.closed) return;
  doc.indexing = true;
  const wide = doc.encoding.startsWith('utf-16');
  const nl = doc.encoding === 'utf-16le' ? NL_16LE : NL_16BE;
  const buf = Buffer.allocUnsafe(READ);
  let lastReport = Date.now();
  try {
    while (doc.indexed < doc.size && !doc.closed) {
      const len = Math.min(READ, doc.size - doc.indexed);
      const { bytesRead } = await doc.fh.read(buf, 0, len, doc.indexed);
      if (!bytesRead) break;
      const view = buf.subarray(0, bytesRead);
      let pos = 0;
      for (;;) {
        const i = wide ? view.indexOf(nl, pos) : view.indexOf(10, pos);
        if (i < 0) break;
        if (wide && (i & 1)) { pos = i + 1; continue; }
        doc.lines++;
        pos = i + (wide ? 2 : 1);
        if (doc.lines % BLOCK === 0) doc.sparse.push(doc.indexed + pos);
      }
      doc.lastByteNewline = view[bytesRead - 1] === 10 || (wide && view[bytesRead - (doc.encoding === 'utf-16le' ? 2 : 1)] === 10);
      doc.indexed += bytesRead;
      if (Date.now() - lastReport > 250) {
        lastReport = Date.now();
        doc.sink('progress', { id: doc.id, lineCount: lineCount(doc), indexed: doc.indexed, size: doc.size });
      }
    }
  } catch {}
  doc.indexing = false;
  if (!doc.closed) doc.sink('progress', { id: doc.id, lineCount: lineCount(doc), indexed: doc.indexed, size: doc.size, done: true });
}

function decode(doc, buf) {
  return new TextDecoder(doc.encoding).decode(buf);
}

/** Lines [start, start+count), as strings (long lines truncated). */
async function lines(id, start, count) {
  const doc = docs.get(id);
  if (!doc) return { lines: [], truncated: [] };
  start = Math.max(0, start | 0);
  const block = Math.floor(start / BLOCK);
  if (block >= doc.sparse.length) return { start, lines: [], truncated: [] };
  let offset = doc.sparse[block];
  let skip = start - block * BLOCK;
  const out = [];
  const truncated = [];
  const end = doc.indexed; // never read beyond what has been indexed
  let carry = Buffer.alloc(0);
  const CH = 256 * 1024;
  const buf = Buffer.allocUnsafe(CH);
  const wide = doc.encoding.startsWith('utf-16');
  const nl = doc.encoding === 'utf-16le' ? NL_16LE : NL_16BE;
  const push = (raw) => {
    if (skip > 0) { skip--; return; }
    let s = decode(doc, raw);
    if (s.endsWith('\r')) s = s.slice(0, -1);
    if (s.length > MAX_LINE) { truncated.push(out.length); s = s.slice(0, MAX_LINE); }
    out.push(s);
  };
  while (out.length < count && offset < end) {
    const { bytesRead } = await doc.fh.read(buf, 0, Math.min(CH, end - offset), offset);
    if (!bytesRead) break;
    offset += bytesRead;
    let data = carry.length ? Buffer.concat([carry, buf.subarray(0, bytesRead)]) : Buffer.from(buf.subarray(0, bytesRead));
    let pos = 0;
    for (;;) {
      let i = wide ? data.indexOf(nl, pos) : data.indexOf(10, pos);
      while (wide && i >= 0 && ((i - pos) & 1)) i = data.indexOf(nl, i + 1);
      if (i < 0) break;
      push(data.subarray(pos, i));
      pos = i + (wide ? 2 : 1);
      if (out.length >= count) break;
    }
    if (out.length >= count) break;
    carry = data.subarray(pos);
    // A pathological line (no newline for megabytes) is cut rather than
    // accumulated; the rest of it is skipped up to the next newline.
    if (carry.length > MAX_LINE * 4) {
      push(carry.subarray(0, MAX_LINE * 4));
      carry = Buffer.alloc(0);
      const next = await nextNewline(doc, offset, end);
      if (next < 0) { offset = end; break; }
      offset = next;
    }
  }
  if (out.length < count && offset >= doc.size && carry.length) push(carry);
  return { start, lines: out, truncated };
}

async function nextNewline(doc, from, end) {
  const buf = Buffer.allocUnsafe(1024 * 1024);
  while (from < end) {
    const { bytesRead } = await doc.fh.read(buf, 0, Math.min(buf.length, end - from), from);
    if (!bytesRead) return -1;
    const i = buf.subarray(0, bytesRead).indexOf(10);
    if (i >= 0) return from + i + 1;
    from += bytesRead;
  }
  return -1;
}

/** The whole text, for small files (syntax highlighting). */
async function readAll(id, max = 2 * 1024 * 1024) {
  const doc = docs.get(id);
  if (!doc || doc.size > max) return null;
  const buf = Buffer.alloc(doc.size - doc.bom);
  await doc.fh.read(buf, 0, buf.length, doc.bom);
  return decode(doc, buf);
}

/** Next line (from `from`, wrapping) containing `query`, case-insensitive. */
async function find(id, query, from, backwards) {
  const doc = docs.get(id);
  if (!doc || !query) return -1;
  const q = query.toLowerCase();
  const total = lineCount(doc);
  const STEP = 2000;
  if (!backwards) {
    for (let pass = 0; pass < 2; pass++) {
      const begin = pass === 0 ? from + 1 : 0;
      const stop = pass === 0 ? total : from + 1;
      for (let s = begin; s < stop; s += STEP) {
        const { lines: ls } = await lines(id, s, Math.min(STEP, stop - s));
        const i = ls.findIndex((l) => l.toLowerCase().includes(q));
        if (i >= 0) return s + i;
        if (!ls.length) break;
      }
    }
  } else {
    for (let pass = 0; pass < 2; pass++) {
      const top = pass === 0 ? from - 1 : total - 1;
      const bottom = pass === 0 ? 0 : from;
      for (let e = top; e >= bottom; e -= STEP) {
        const s = Math.max(bottom, e - STEP + 1);
        const { lines: ls } = await lines(id, s, e - s + 1);
        for (let i = ls.length - 1; i >= 0; i--) if (ls[i].toLowerCase().includes(q)) return s + i;
      }
    }
  }
  return -1;
}

/** Follow a growing file. A shrink (rotation, truncation) re-indexes from the start. */
function follow(id, on) {
  const doc = docs.get(id);
  if (!doc) return false;
  if (!on) { doc.watcher?.close(); doc.watcher = null; return true; }
  if (doc.watcher) return true;
  let timer = null;
  const check = async () => {
    let st;
    try { st = await fsp.stat(doc.path); } catch { return; }
    if (st.size < doc.size || st.ino !== (doc.ino ??= st.ino)) {
      try { await doc.fh.close(); } catch {}
      doc.fh = await fsp.open(doc.path, 'r');
      doc.ino = st.ino;
      doc.size = st.size; doc.sparse = [doc.bom]; doc.lines = 0; doc.indexed = doc.bom; doc.lastByteNewline = true;
      doc.sink('reset', { id: doc.id });
    } else if (st.size > doc.size) {
      doc.size = st.size;
    } else return;
    await indexMore(doc);
    doc.sink('grew', { id: doc.id, lineCount: lineCount(doc), size: doc.size });
  };
  try {
    doc.watcher = fs.watch(doc.path, { persistent: false }, () => { clearTimeout(timer); timer = setTimeout(check, 80); });
    doc.watcher.on('error', () => {});
  } catch { return false; }
  // inotify misses writes through some paths (NFS, bind mounts): poll as well.
  doc.poll = setInterval(check, 1500);
  const prevClose = doc.watcher.close.bind(doc.watcher);
  doc.watcher.close = () => { clearInterval(doc.poll); prevClose(); };
  return true;
}

async function close(id) {
  const doc = docs.get(id);
  if (!doc) return;
  doc.closed = true;
  doc.watcher?.close();
  docs.delete(id);
  await doc.fh.close().catch(() => {});
}

function closeAllFor(sink) {
  for (const doc of docs.values()) if (doc.sink === sink) close(doc.id);
}

module.exports = { open, lines, readAll, find, follow, close, closeAllFor, looksBinary, detectEncoding };
