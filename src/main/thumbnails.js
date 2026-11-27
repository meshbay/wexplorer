'use strict';
/**
 * Freedesktop thumbnails, shared with Nautilus.
 *
 * Lookup follows the Thumbnail Managing Standard: the cache file is the MD5 of
 * the file's URI (escaped exactly as GLib escapes it), and a thumbnail is only
 * valid while its Thumb::MTime matches the file. When none exists we run the
 * same thumbnailers GNOME runs (/usr/share/thumbnailers/*.thumbnailer) and
 * store the result with the standard tEXt keys, so Nautilus reuses ours too.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawn } = require('node:child_process');
const mime = require('./mime');
const { pathToUri, xdgCacheHome, xdgDataDirs, xdgDataHome, parseIni, which } = require('./util');

const SIZES = { normal: 128, large: 256, 'x-large': 512, 'xx-large': 1024 };
const ORDER = ['normal', 'large', 'x-large', 'xx-large'];
const CACHE = path.join(xdgCacheHome(), 'thumbnails');
const FAIL_DIR = path.join(CACHE, 'fail', 'explorer-0.1');
const MAX_PARALLEL = 4;
const TIMEOUT_MS = 15000;

// ── PNG text chunks ────────────────────────────────────────────────────────

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function readPngText(buf) {
  const out = {};
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIG)) return null;
  let off = 8;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('latin1', off + 4, off + 8);
    if (type === 'IDAT' || type === 'IEND') break;
    if (type === 'tEXt') {
      const data = buf.subarray(off + 8, off + 8 + len);
      const z = data.indexOf(0);
      if (z > 0) out[data.toString('latin1', 0, z)] = data.toString('latin1', z + 1);
    } else if (type === 'iTXt') {
      const data = buf.subarray(off + 8, off + 8 + len);
      const z = data.indexOf(0);
      if (z > 0 && data[z + 1] === 0) {
        // keyword\0 compression-flag compression-method lang\0 translated\0 text
        let p = z + 3;
        p = data.indexOf(0, p) + 1;
        p = data.indexOf(0, p) + 1;
        if (p > 0) out[data.toString('latin1', 0, z)] = data.toString('utf8', p);
      }
    }
    off += 12 + len;
  }
  return out;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typeBuf = Buffer.from(type, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(Buffer.concat([typeBuf, data])) >>> 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

/** Return `png` with its text chunks replaced by `keys` (inserted after IHDR). */
function withPngText(png, keys) {
  if (!png.subarray(0, 8).equals(PNG_SIG)) throw new Error('not a PNG');
  const parts = [PNG_SIG];
  let off = 8;
  let inserted = false;
  while (off + 8 <= png.length) {
    const len = png.readUInt32BE(off);
    const type = png.toString('latin1', off + 4, off + 8);
    const whole = png.subarray(off, off + 12 + len);
    off += 12 + len;
    if (type === 'tEXt' || type === 'iTXt' || type === 'zTXt') {
      const data = whole.subarray(8, 8 + len);
      const z = data.indexOf(0);
      const key = z > 0 ? data.toString('latin1', 0, z) : '';
      if (key.startsWith('Thumb::') || key === 'Software') continue;
    }
    parts.push(whole);
    if (type === 'IHDR' && !inserted) {
      inserted = true;
      for (const [k, v] of Object.entries(keys)) {
        // Thumb::URI is ASCII by construction (percent-escaped); others are too.
        parts.push(chunk('tEXt', Buffer.concat([Buffer.from(k, 'latin1'), Buffer.from([0]), Buffer.from(String(v), 'latin1')])));
      }
    }
    if (type === 'IEND') break;
  }
  return Buffer.concat(parts);
}

// ── Thumbnailers ───────────────────────────────────────────────────────────

let thumbnailers = null;
function loadThumbnailers() {
  if (thumbnailers) return thumbnailers;
  thumbnailers = new Map(); // mime -> {exec}
  const dirs = [path.join(xdgDataHome(), 'thumbnailers'), ...xdgDataDirs().map((d) => path.join(d, 'thumbnailers'))];
  for (const dir of dirs.reverse()) {
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.thumbnailer')); } catch { continue; }
    for (const f of files) {
      let ini;
      try { ini = parseIni(fs.readFileSync(path.join(dir, f), 'utf8'))['Thumbnailer Entry']; } catch { continue; }
      if (!ini || !ini.Exec || !ini.MimeType) continue;
      const tryExec = ini.TryExec || ini.Exec.split(/\s+/)[0];
      if (!path.isAbsolute(tryExec) ? !which(tryExec) : !fs.existsSync(tryExec)) continue;
      for (const m of ini.MimeType.split(';').filter(Boolean)) thumbnailers.set(m, { exec: ini.Exec, name: f });
    }
  }
  return thumbnailers;
}

function thumbnailerFor(type) {
  const map = loadThumbnailers();
  if (map.has(type)) return map.get(type);
  const canon = mime.canonical(type);
  if (map.has(canon)) return map.get(canon);
  for (const [m, t] of map) if (mime.isA(type, m)) return t;
  return null;
}

function canThumbnail(type) {
  return !!thumbnailerFor(type);
}

function expandExec(exec, vars) {
  // Tokenise first so a path with spaces stays one argument.
  const tokens = exec.match(/"[^"]*"|\S+/g) || [];
  return tokens.map((t) => t.replace(/^"|"$/g, '').replace(/%([uiosf%])/g, (_, c) => {
    if (c === '%') return '%';
    if (c === 'u') return vars.uri;
    if (c === 'i' || c === 'f') return vars.input;
    if (c === 'o') return vars.output;
    if (c === 's') return String(vars.size);
    return '';
  }));
}

function runThumbnailer(t, vars) {
  return new Promise((resolve) => {
    const [cmd, ...args] = expandExec(t.exec, vars);
    let done = false;
    const child = spawn(cmd, args, { stdio: 'ignore' });
    const timer = setTimeout(() => { if (!done) { child.kill('SIGKILL'); } }, TIMEOUT_MS);
    child.on('error', () => { done = true; clearTimeout(timer); resolve(false); });
    child.on('exit', (code) => { done = true; clearTimeout(timer); resolve(code === 0); });
  });
}

// ── Cache ──────────────────────────────────────────────────────────────────

function hashFor(uri) { return crypto.createHash('md5').update(uri).digest('hex'); }

async function readValid(file, mtimeSec, uri) {
  let buf;
  try { buf = await fsp.readFile(file); } catch { return null; }
  const text = readPngText(buf);
  if (!text) return null;
  if (text['Thumb::MTime'] && parseInt(text['Thumb::MTime'], 10) !== mtimeSec) return null;
  if (text['Thumb::URI'] && text['Thumb::URI'] !== uri) return null;
  return buf;
}

async function hasFailed(hash, mtimeSec) {
  for (const dir of [FAIL_DIR, path.join(CACHE, 'fail', 'gnome-thumbnail-factory')]) {
    let buf;
    try { buf = await fsp.readFile(path.join(dir, hash + '.png')); } catch { continue; }
    const text = readPngText(buf);
    if (text && parseInt(text['Thumb::MTime'], 10) === mtimeSec) return true;
  }
  return false;
}

// A 1x1 transparent PNG, the body of a "failed" marker.
const EMPTY_PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000' +
  '1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');

async function writeAtomic(dir, name, data) {
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, `.${name}.${process.pid}.tmp`);
  await fsp.writeFile(tmp, data, { mode: 0o600 });
  await fsp.rename(tmp, path.join(dir, name));
}

let active = 0;
const queue = [];
const inflight = new Map();
function schedule(fn) {
  return new Promise((resolve, reject) => {
    queue.push({ fn, resolve, reject });
    pump();
  });
}
function pump() {
  while (active < MAX_PARALLEL && queue.length) {
    const job = queue.pop(); // LIFO: what scrolled into view last is what the user looks at
    active++;
    job.fn().then(job.resolve, job.reject).finally(() => { active--; pump(); });
  }
}

/**
 * Return a PNG buffer for `p` at least `want` ('normal' | 'large' | ...),
 * reading the shared cache first and generating if allowed. null if none.
 */
async function get(p, want = 'normal', { generate = true, maxFileSize = 200 * 1024 * 1024 } = {}) {
  let st;
  try { st = await fsp.stat(p); } catch { return null; }
  if (!st.isFile()) return null;
  if (p.startsWith(CACHE + path.sep)) return null; // never thumbnail the thumbnail cache
  const uri = pathToUri(p);
  const hash = hashFor(uri);
  const mtimeSec = Math.floor(st.mtimeMs / 1000);
  const start = Math.max(0, ORDER.indexOf(want));
  // Prefer the requested size, then larger, then smaller.
  const order = [...ORDER.slice(start), ...ORDER.slice(0, start).reverse()];
  for (const size of order) {
    const buf = await readValid(path.join(CACHE, size, hash + '.png'), mtimeSec, uri);
    if (buf) return buf;
  }
  if (!generate || st.size > maxFileSize) return null;
  const type = mime.fromName(path.basename(p));
  const t = thumbnailerFor(type);
  if (!t) return null;
  if (await hasFailed(hash, mtimeSec)) return null;
  const key = `${hash}:${want}`;
  if (inflight.has(key)) return inflight.get(key);
  const job = schedule(() => generateOne(p, uri, hash, st, want, t));
  inflight.set(key, job);
  try { return await job; } finally { inflight.delete(key); }
}

async function generateOne(p, uri, hash, st, want, t) {
  const size = want in SIZES ? want : 'normal';
  const tmpOut = path.join(os.tmpdir(), `explorer-thumb-${process.pid}-${hash}-${size}.png`);
  const mtimeSec = Math.floor(st.mtimeMs / 1000);
  try {
    const ok = await runThumbnailer(t, { uri, input: p, output: tmpOut, size: SIZES[size] });
    let png = null;
    if (ok) { try { png = await fsp.readFile(tmpOut); } catch {} }
    if (!png || !png.subarray(0, 8).equals(PNG_SIG)) {
      await writeAtomic(FAIL_DIR, hash + '.png', withPngText(EMPTY_PNG, {
        'Thumb::URI': uri, 'Thumb::MTime': mtimeSec, Software: 'WExplorer' })).catch(() => {});
      return null;
    }
    const out = withPngText(png, {
      'Thumb::URI': uri, 'Thumb::MTime': mtimeSec, 'Thumb::Size': st.size, Software: 'WExplorer',
    });
    await writeAtomic(path.join(CACHE, size), hash + '.png', out).catch(() => {});
    return out;
  } finally {
    fsp.unlink(tmpOut).catch(() => {});
  }
}

module.exports = { get, canThumbnail, readPngText, withPngText, hashFor, CACHE };
