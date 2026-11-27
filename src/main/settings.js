'use strict';
/**
 * Settings, in $XDG_CONFIG_HOME/wexplorer/settings.json. The main process owns
 * them; every window receives the full object on change.
 */

const EventEmitter = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { xdgConfigHome } = require('./util');

const DIR = require('./config-dir').resolve(xdgConfigHome());
const FILE = path.join(DIR, 'settings.json');
const THEMES_DIR = path.join(DIR, 'themes');

const DEFAULTS = {
  theme: 'system',            // system | light | dark | <user theme id>
  accent: 'windows',          // windows | system | #rrggbb
  mica: true,
  compact: false,
  fontSize: 'normal',         // small | normal | large | xlarge
  language: 'system',         // system | en | fr
  doubleClick: 'viewer',      // viewer | default
  showHidden: false,
  showExtensions: true,
  foldersFirst: true,
  confirmDelete: false,       // Windows 11 does not confirm a move to the Recycle Bin
  confirmPermanentDelete: true,
  thumbnails: true,
  thumbnailMaxSize: 200 * 1024 * 1024,
  iconSource: 'fluent',       // fluent | system
  systemTitleBar: false,
  checkboxes: false,
  previewPane: false,
  previewWidth: 360,
  sidebarWidth: 248,
  defaultView: 'details',
  folderViews: {},            // path -> { view, sortKey, sortDir }
  columns: { name: 320, mtime: 170, type: 170, size: 110, location: 300, original: 300, deletedAt: 170 },
  restoreTabs: true,
  lastTabs: null,
  window: null,
  hiddenQuickAccess: [],      // XDG folders the user unpinned
  startLocation: 'explorer:home',
  recentServers: [],          // network locations connected to recently
};

const emitter = new EventEmitter();
let current = null;

function load() {
  if (current) return current;
  let stored = {};
  try { stored = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch {}
  current = { ...DEFAULTS, ...stored, columns: { ...DEFAULTS.columns, ...(stored.columns || {}) } };
  return current;
}

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 300);
}

function flush() {
  clearTimeout(saveTimer);
  if (!current) return;
  try {
    fs.mkdirSync(DIR, { recursive: true });
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(current, null, 2));
    fs.renameSync(tmp, FILE);
  } catch (e) { console.error('settings: cannot save', e); }
}

function get() { return load(); }

function set(patch) {
  load();
  const next = { ...current };
  for (const [k, v] of Object.entries(patch || {})) {
    if (!(k in DEFAULTS)) continue;
    next[k] = v;
  }
  // Keep the per-folder view memory bounded.
  const fv = Object.keys(next.folderViews || {});
  if (fv.length > 500) {
    const trimmed = {};
    for (const k of fv.slice(-400)) trimmed[k] = next.folderViews[k];
    next.folderViews = trimmed;
  }
  current = next;
  save();
  emitter.emit('change', current);
  return current;
}

/** User themes: { id, name, base: 'light'|'dark', vars: { '--token': 'value' } } */
function userThemes() {
  const out = [];
  let files = [];
  try { files = fs.readdirSync(THEMES_DIR).filter((f) => f.endsWith('.json')); } catch { return out; }
  for (const f of files) {
    try {
      const t = JSON.parse(fs.readFileSync(path.join(THEMES_DIR, f), 'utf8'));
      const vars = {};
      for (const [k, v] of Object.entries(t.vars || {})) {
        // Only custom properties with plain values: a theme is data, not CSS.
        if (/^--[a-z0-9-]+$/i.test(k) && typeof v === 'string' && !/[;{}<>]|url\(|expression|@import/i.test(v)) vars[k] = v;
      }
      out.push({ id: 'user:' + f.replace(/\.json$/, ''), name: String(t.name || f), base: t.base === 'dark' ? 'dark' : 'light', vars });
    } catch {}
  }
  return out;
}

module.exports = { get, set, flush, onChange: (cb) => emitter.on('change', cb), userThemes, DIR, THEMES_DIR, DEFAULTS };
