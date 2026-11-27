'use strict';
/**
 * Applications: "Open with", default application, application icons.
 *
 * The default and recommended applications come from `gio mime`, which applies
 * GNOME's own rules (mimeapps.list in every XDG directory, mimeinfo.cache,
 * subclass fallback). The .desktop files are read here only for their names
 * and icons, and launched through `gio launch` so Exec field codes, D-Bus
 * activation and Flatpak wrappers behave exactly as they do from Nautilus.
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { shell } = require('electron');
const { run, which, launchDetached, parseIni, xdgDataDirs, xdgDataHome, HOME } = require('./util');
const gnome = require('./gnome');

let desktopIndex = null; // id -> {id, file, name, icon, exec, noDisplay, mimeTypes}

function appDirs() {
  return [path.join(xdgDataHome(), 'applications'), ...xdgDataDirs().map((d) => path.join(d, 'applications'))];
}

function localizedKey(entry, key, lang) {
  if (!lang) return entry[key];
  return entry[`${key}[${lang}]`] || entry[`${key}[${lang.split('_')[0]}]`] || entry[key];
}

function indexApps(lang) {
  if (desktopIndex && desktopIndex.lang === lang) return desktopIndex.map;
  const map = new Map();
  const walk = (base, dir, prefix) => {
    let items = [];
    try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const it of items) {
      const full = path.join(dir, it.name);
      if (it.isDirectory()) { walk(base, full, prefix + it.name + '-'); continue; }
      if (!it.name.endsWith('.desktop')) continue;
      const id = prefix + it.name;
      if (map.has(id)) continue; // earlier directories take precedence
      let ini;
      try { ini = parseIni(fs.readFileSync(full, 'utf8'))['Desktop Entry']; } catch { continue; }
      if (!ini || ini.Type !== 'Application') { map.set(id, null); continue; }
      map.set(id, {
        id,
        file: full,
        name: localizedKey(ini, 'Name', lang) || id,
        comment: localizedKey(ini, 'Comment', lang) || '',
        icon: ini.Icon || '',
        noDisplay: ini.NoDisplay === 'true' || ini.Hidden === 'true',
        mimeTypes: (ini.MimeType || '').split(';').filter(Boolean),
        terminal: ini.Terminal === 'true',
      });
    }
  };
  for (const d of appDirs()) walk(d, d, '');
  desktopIndex = { lang, map };
  return map;
}

/** Parse `LC_ALL=C gio mime <type>`. */
async function gioMime(type) {
  if (!which('gio')) return { def: null, recommended: [], registered: [] };
  const r = await run('gio', ['mime', type], { timeout: 5000 });
  const out = { def: null, recommended: [], registered: [] };
  let section = null;
  for (const line of r.stdout.split('\n')) {
    const d = line.match(/^Default application for .*: (.+\.desktop)\s*$/);
    if (d) { out.def = d[1]; continue; }
    if (/^Registered applications/.test(line)) { section = 'registered'; continue; }
    if (/^Recommended applications/.test(line)) { section = 'recommended'; continue; }
    if (/^No /.test(line)) { section = null; continue; }
    const item = line.match(/^\t(.+\.desktop)\s*$/);
    if (item && section) out[section].push(item[1]);
  }
  return out;
}

function publicApp(a, isDefault) {
  return { id: a.id, name: a.name, comment: a.comment, icon: a.icon, isDefault: !!isDefault };
}

/** Applications able to open `type`, default first, then recommended, then the rest. */
async function forType(type, lang) {
  const map = indexApps(lang);
  const info = await gioMime(type);
  const ids = [];
  const push = (id) => { if (id && !ids.includes(id)) ids.push(id); };
  push(info.def);
  info.recommended.forEach(push);
  info.registered.forEach(push);
  const out = [];
  for (const id of ids) {
    const a = map.get(id);
    if (a && !(a.noDisplay && id !== info.def)) out.push(publicApp(a, id === info.def));
  }
  return { default: info.def, apps: out, recommendedCount: Math.max(1, info.recommended.length || out.length) };
}

/** Every visible application, for "Choose another application". */
function all(lang) {
  const out = [];
  for (const a of indexApps(lang).values()) if (a && !a.noDisplay) out.push(publicApp(a, false));
  return out.sort((x, y) => x.name.localeCompare(y.name, lang));
}

async function launch(appId, paths) {
  const a = indexApps(desktopIndex ? desktopIndex.lang : null).get(appId);
  if (!a) throw new Error('unknown application');
  if (which('gio')) {
    launchDetached('gio', ['launch', a.file, ...paths], { cwd: paths[0] ? path.dirname(paths[0]) : HOME });
    return true;
  }
  if (which('gtk-launch')) {
    launchDetached('gtk-launch', [appId.replace(/\.desktop$/, ''), ...paths]);
    return true;
  }
  throw new Error('no launcher');
}

async function setDefault(appId, type) {
  const r = await run('gio', ['mime', type, appId], { timeout: 5000 });
  return r.ok;
}

async function openDefault(p) {
  const err = await shell.openPath(p);
  if (err) throw new Error(err);
  return true;
}

// ── Icon theme lookup ──────────────────────────────────────────────────────

const iconCache = new Map();
let themeChain = null;

async function themes() {
  if (themeChain) return themeChain;
  const roots = [path.join(HOME, '.icons'), path.join(xdgDataHome(), 'icons'),
    ...xdgDataDirs().map((d) => path.join(d, 'icons'))];
  const chain = [];
  const visit = (name) => {
    if (!name || chain.some((t) => t.name === name)) return;
    const dirs = roots.map((r) => path.join(r, name)).filter((d) => fs.existsSync(d));
    if (!dirs.length) return;
    chain.push({ name, dirs });
    for (const d of dirs) {
      try {
        const ini = parseIni(fs.readFileSync(path.join(d, 'index.theme'), 'utf8'))['Icon Theme'];
        if (ini && ini.Inherits) ini.Inherits.split(',').forEach((n) => visit(n.trim()));
      } catch {}
    }
  };
  visit(await gnome.iconThemeName());
  visit('Adwaita');
  visit('hicolor');
  themeChain = chain;
  return chain;
}

const SUBDIRS = ['scalable/apps', '256x256/apps', '128x128/apps', '96x96/apps', '64x64/apps', '48x48/apps',
  '48x48@2x/apps', '32x32@2x/apps', '512x512/apps', '32x32/apps', 'apps/scalable', 'apps/256', 'apps/128', 'apps/64',
  'apps/48', 'scalable/mimetypes', '48x48/mimetypes', 'scalable/places', '48x48/places', 'symbolic/apps'];

/** Resolve an icon name from a .desktop file to an image file path. */
async function resolveIcon(name) {
  if (!name) return null;
  if (iconCache.has(name)) return iconCache.get(name);
  let found = null;
  if (path.isAbsolute(name)) {
    found = fs.existsSync(name) ? name : null;
  } else {
    outer: for (const t of await themes()) {
      for (const d of t.dirs) {
        for (const sub of SUBDIRS) {
          for (const ext of ['.svg', '.png']) {
            const p = path.join(d, sub, name + ext);
            try { await fsp.access(p); found = p; break outer; } catch {}
          }
        }
      }
    }
    if (!found) {
      for (const ext of ['.svg', '.png', '.xpm']) {
        const p = path.join('/usr/share/pixmaps', name + ext);
        if (fs.existsSync(p) && ext !== '.xpm') { found = p; break; }
      }
    }
  }
  iconCache.set(name, found);
  return found;
}

module.exports = { forType, all, launch, setDefault, openDefault, resolveIcon };
