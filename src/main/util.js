'use strict';

const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const HOME = os.homedir();

/** Run a program and collect its output. Never goes through a shell. */
function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, {
      encoding: opts.encoding || 'utf8',
      maxBuffer: opts.maxBuffer || 32 * 1024 * 1024,
      timeout: opts.timeout || 30000,
      cwd: opts.cwd,
      // C.UTF-8: untranslated tool output (stable to parse) without losing
      // non-ASCII names, which plain C replaces with '?'.
      env: { ...process.env, LC_ALL: 'C.UTF-8', LANGUAGE: 'C', ...(opts.env || {}) },
    }, (error, stdout, stderr) => {
      resolve({ ok: !error, code: error ? (error.code ?? 1) : 0, stdout, stderr, error });
    });
  });
}

/** Start a program detached from us (an application, a terminal). */
function launchDetached(cmd, args, opts = {}) {
  const child = spawn(cmd, args, {
    cwd: opts.cwd || HOME,
    detached: true,
    stdio: 'ignore',
    env: opts.env || process.env,
  });
  child.on('error', () => {});
  child.unref();
  return child;
}

const whichCache = new Map();
/** Locate an executable on PATH, cached. */
function which(name) {
  if (whichCache.has(name)) return whichCache.get(name);
  let found = null;
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    const p = path.join(dir, name);
    try { fs.accessSync(p, fs.constants.X_OK); if (fs.statSync(p).isFile()) { found = p; break; } } catch {}
  }
  whichCache.set(name, found);
  return found;
}

function xdgDataHome() { return process.env.XDG_DATA_HOME || path.join(HOME, '.local', 'share'); }
function xdgConfigHome() { return process.env.XDG_CONFIG_HOME || path.join(HOME, '.config'); }
function xdgCacheHome() { return process.env.XDG_CACHE_HOME || path.join(HOME, '.cache'); }
function xdgDataDirs() {
  const dirs = (process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':').filter(Boolean);
  // Flatpak exports are only on XDG_DATA_DIRS when the session was started
  // with flatpak installed; add them explicitly so "Open with" finds them.
  for (const extra of [path.join(xdgDataHome(), 'flatpak', 'exports', 'share'),
    '/var/lib/flatpak/exports/share']) {
    if (!dirs.includes(extra)) dirs.push(extra);
  }
  return dirs;
}

/** GLib's g_filename_to_uri escaping (path component, UTF-8). */
const URI_SAFE = /[A-Za-z0-9!$&'()*+,\-./:=@_~]/;
function pathToUri(p) {
  let out = 'file://';
  for (const byte of Buffer.from(p, 'utf8')) {
    const ch = String.fromCharCode(byte);
    out += byte < 128 && URI_SAFE.test(ch) ? ch : '%' + byte.toString(16).toUpperCase().padStart(2, '0');
  }
  return out;
}

function uriToPath(uri) {
  if (!uri.startsWith('file://')) return null;
  let rest = uri.slice(7);
  if (!rest.startsWith('/')) rest = rest.slice(rest.indexOf('/')); // file://host/path
  try {
    return Buffer.from(rest.replace(/%([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))), 'latin1').toString('utf8');
  } catch { return null; }
}

/** Parse an ini-like file (.desktop, .thumbnailer, .trashinfo). */
function parseIni(text) {
  const sections = {};
  let cur = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const sec = line.match(/^\[(.+)\]$/);
    if (sec) { cur = sections[sec[1]] = sections[sec[1]] || {}; continue; }
    const eq = line.indexOf('=');
    if (eq < 0 || !cur) continue;
    cur[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return sections;
}

/** A name that does not exist yet in `dir`: "name (2).ext", "name (3).ext"... */
async function uniqueName(dir, name, existsFn) {
  const exists = existsFn || (async (p) => { try { await fsp.lstat(p); return true; } catch { return false; } });
  if (!(await exists(path.join(dir, name)))) return name;
  const { stem, ext } = splitName(name);
  for (let i = 2; i < 10000; i++) {
    const candidate = `${stem} (${i})${ext}`;
    if (!(await exists(path.join(dir, candidate)))) return candidate;
  }
  return `${stem} (${Date.now()})${ext}`;
}

/** Split a file name into stem and extension, keeping .tar.gz-like doubles together. */
function splitName(name) {
  if (name.startsWith('.') && name.indexOf('.', 1) < 0) return { stem: name, ext: '' };
  const m = name.match(/^(.+?)(\.tar\.(?:gz|bz2|xz|zst|lz|lzma|Z))$/i) || name.match(/^(.+)(\.[^.]+)$/);
  return m ? { stem: m[1], ext: m[2] } : { stem: name, ext: '' };
}

function isInside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (!!rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

module.exports = {
  HOME, run, launchDetached, which, xdgDataHome, xdgConfigHome, xdgCacheHome, xdgDataDirs,
  pathToUri, uriToPath, parseIni, uniqueName, splitName, isInside,
};
