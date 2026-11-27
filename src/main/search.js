'use strict';
/**
 * Recursive search by name, streamed in batches and cancellable. Matching is
 * case- and accent-insensitive ("ete" finds "Été"); `*` and `?` are
 * wildcards, otherwise the query matches anywhere in the name.
 */

const fsp = require('node:fs/promises');
const path = require('node:path');
const mime = require('./mime');

const SKIP = new Set(['/proc', '/sys', '/dev', '/run', '/snap']);
const MAX_RESULTS = 20000;

function fold(s) {
  return s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
}

function matcher(query) {
  const q = fold(query.trim());
  if (/[*?]/.test(q)) {
    const re = new RegExp('^' + q.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
    return (name) => re.test(fold(name));
  }
  const terms = q.split(/\s+/).filter(Boolean);
  return (name) => { const f = fold(name); return terms.every((t) => f.includes(t)); };
}

const searches = new Map();
let nextId = 1;

function start(root, query, { showHidden = false } = {}, sink) {
  const id = nextId++;
  const state = { cancelled: false };
  searches.set(id, state);
  const match = matcher(query);
  let batch = [];
  let count = 0;
  let scanned = 0;
  let lastFlush = Date.now();
  const flush = (force) => {
    if (!batch.length && !force) return;
    if (!force && Date.now() - lastFlush < 120 && batch.length < 500) return;
    sink('results', { id, entries: batch, scanned });
    batch = [];
    lastFlush = Date.now();
  };

  (async () => {
    // Breadth-first: shallow results arrive first, which feels faster.
    const queue = [root];
    let head = 0;
    while (head < queue.length && !state.cancelled && count < MAX_RESULTS) {
      const dir = queue[head++];
      if (head > 4096) { queue.splice(0, head); head = 0; }
      let handle;
      try { handle = await fsp.opendir(dir); } catch { continue; }
      try {
        for await (const d of handle) {
          if (state.cancelled) break;
          scanned++;
          if (!showHidden && d.name.startsWith('.')) continue;
          const full = path.join(dir, d.name);
          const isDir = d.isDirectory();
          if (isDir && !SKIP.has(full)) queue.push(full);
          if (match(d.name)) {
            let st = null;
            try { st = await fsp.lstat(full); } catch {}
            const type = isDir ? 'inode/directory' : mime.fromName(d.name);
            batch.push({
              name: d.name, path: full, kind: isDir ? 'dir' : d.isFile() ? 'file' : d.isSymbolicLink() ? 'file' : 'other',
              isLink: d.isSymbolicLink(), size: st && !isDir ? st.size : 0, mtime: st ? st.mtimeMs : 0,
              btime: st ? st.birthtimeMs : 0, mode: st ? st.mode : 0, mime: type,
              category: mime.category(type, d.name), hidden: d.name.startsWith('.'), location: dir,
            });
            count++;
          }
          flush(false);
        }
      } catch {}
    }
    flush(true);
    sink('done', { id, cancelled: state.cancelled, count, scanned, truncated: count >= MAX_RESULTS });
    searches.delete(id);
  })();
  return id;
}

function cancel(id) {
  const s = searches.get(id);
  if (s) s.cancelled = true;
}

module.exports = { start, cancel, matcher, fold };
