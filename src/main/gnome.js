'use strict';
/**
 * The pieces of a GNOME session a file manager is expected to share:
 * localised user folders, GTK bookmarks (Nautilus' sidebar), recent files,
 * mounted volumes, the terminal, the colour scheme, the wallpaper.
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { HOME, run, which, launchDetached, xdgConfigHome, xdgDataHome, pathToUri, uriToPath } = require('./util');
const mounts = require('./mounts');

// ── XDG user directories ───────────────────────────────────────────────────

const USER_DIR_KEYS = ['DESKTOP', 'DOWNLOAD', 'DOCUMENTS', 'PICTURES', 'MUSIC', 'VIDEOS', 'TEMPLATES', 'PUBLICSHARE'];

function userDirs() {
  const out = {};
  let text = '';
  try { text = fs.readFileSync(path.join(xdgConfigHome(), 'user-dirs.dirs'), 'utf8'); } catch {}
  for (const line of text.split('\n')) {
    const m = line.match(/^XDG_([A-Z]+)_DIR="(.*)"\s*$/);
    if (!m) continue;
    const value = m[2].replace(/^\$HOME/, HOME).replace(/\\(.)/g, '$1');
    // XDG says a directory equal to $HOME means "disabled".
    if (value !== HOME && value !== HOME + '/') out[m[1]] = value;
  }
  const defaults = { DESKTOP: 'Desktop', DOWNLOAD: 'Downloads', DOCUMENTS: 'Documents',
    PICTURES: 'Pictures', MUSIC: 'Music', VIDEOS: 'Videos', TEMPLATES: 'Templates', PUBLICSHARE: 'Public' };
  for (const k of USER_DIR_KEYS) {
    if (!out[k]) {
      const p = path.join(HOME, defaults[k]);
      if (fs.existsSync(p)) out[k] = p;
    }
  }
  return out;
}

// ── GTK bookmarks ──────────────────────────────────────────────────────────

function bookmarksFile() { return path.join(xdgConfigHome(), 'gtk-3.0', 'bookmarks'); }

async function readBookmarks() {
  let text = '';
  try { text = await fsp.readFile(bookmarksFile(), 'utf8'); } catch { return []; }
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const sp = line.indexOf(' ');
    const uri = sp < 0 ? line : line.slice(0, sp);
    const label = sp < 0 ? null : line.slice(sp + 1).trim() || null;
    const p = uriToPath(uri);
    if (p) out.push({ path: p, label, uri });
    else out.push({ path: null, label, uri }); // remote (sftp://...): kept, not shown
  }
  return out;
}

async function writeBookmarks(list) {
  const file = bookmarksFile();
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const text = list.map((b) => (b.label ? `${b.uri} ${b.label}` : b.uri)).join('\n') + (list.length ? '\n' : '');
  const tmp = file + '.explorer-tmp';
  await fsp.writeFile(tmp, text);
  await fsp.rename(tmp, file);
}

async function addBookmark(p) {
  const list = await readBookmarks();
  if (list.some((b) => b.path === p)) return;
  list.push({ uri: pathToUri(p), label: null, path: p });
  await writeBookmarks(list);
}

async function addBookmarkUri(uri) {
  const list = await readBookmarks();
  if (list.some((b) => b.uri === uri)) return;
  list.push({ uri, label: null, path: uriToPath(uri) });
  await writeBookmarks(list);
}

async function removeBookmarkUri(uri) {
  const list = await readBookmarks();
  const next = list.filter((b) => b.uri !== uri);
  if (next.length !== list.length) await writeBookmarks(next);
}

async function removeBookmark(p) {
  const list = await readBookmarks();
  const next = list.filter((b) => b.path !== p);
  if (next.length !== list.length) await writeBookmarks(next);
}

function watchBookmarks(cb) {
  const dir = path.dirname(bookmarksFile());
  try {
    fs.mkdirSync(dir, { recursive: true });
    let t = null;
    const w = fs.watch(dir, { persistent: false }, (_ev, name) => {
      if (name && name !== 'bookmarks') return;
      clearTimeout(t);
      t = setTimeout(cb, 200);
    });
    w.on('error', () => {});
    return w;
  } catch { return null; }
}

// ── Recent files (recently-used.xbel) ──────────────────────────────────────

function recentFile() { return path.join(xdgDataHome(), 'recently-used.xbel'); }

async function recent(limit = 40) {
  let xml = '';
  try { xml = await fsp.readFile(recentFile(), 'utf8'); } catch { return []; }
  const items = [];
  // `\s`, not `\b`: <bookmark:groups>, <bookmark:application> are other elements.
  const re = /<bookmark\s([^>]*)>/g;
  let m;
  while ((m = re.exec(xml))) {
    const attrs = {};
    for (const a of m[1].matchAll(/(\w+)="([^"]*)"/g)) attrs[a[1]] = a[2];
    if (!attrs.href || !attrs.href.startsWith('file://')) continue;
    const p = uriToPath(attrs.href.replace(/&amp;/g, '&'));
    if (!p) continue;
    const when = Date.parse(attrs.visited || attrs.modified || attrs.added || '') || 0;
    items.push({ path: p, when });
  }
  items.sort((a, b) => b.when - a.when);
  const out = [];
  const seen = new Set();
  for (const it of items) {
    if (out.length >= limit) break;
    if (seen.has(it.path)) continue;
    seen.add(it.path);
    try {
      const st = await fsp.stat(it.path);
      if (st.isFile()) out.push(it);
    } catch {}
  }
  return out;
}

// The history is GNOME's (GtkRecentManager), shared by every application:
// only entries of this file are ever removed, never the files they point to.
const XBEL_EMPTY = `<?xml version="1.0" encoding="UTF-8"?>
<xbel version="1.0"
      xmlns:bookmark="http://www.freedesktop.org/standards/desktop-bookmarks"
      xmlns:mime="http://www.freedesktop.org/standards/shared-mime-info"
>
</xbel>
`;
const BOOKMARK_BLOCK = /[ \t]*<bookmark\s[^>]*?href="([^"]*)"[^>]*?(?:\/>|>[\s\S]*?<\/bookmark>)[ \t]*\r?\n?/g;

async function writeRecent(xml) {
  const file = recentFile();
  let mode = 0o600;
  try { mode = (await fsp.stat(file)).mode & 0o777; } catch {}
  const tmp = `${file}.explorer-${process.pid}.tmp`;
  await fsp.writeFile(tmp, xml, { mode });
  await fsp.rename(tmp, file);
}

async function recentCount() {
  try { return ((await fsp.readFile(recentFile(), 'utf8')).match(/<bookmark\s/g) || []).length; } catch { return 0; }
}

/** Forget the whole history (GNOME Settings › Privacy › "Clear history" does the same). */
async function clearRecent() {
  try { await fsp.access(recentFile()); } catch { return 0; }
  const n = await recentCount();
  await writeRecent(XBEL_EMPTY);
  return n;
}

/** Remove some paths from the history. */
async function removeRecent(paths) {
  let xml;
  try { xml = await fsp.readFile(recentFile(), 'utf8'); } catch { return 0; }
  const drop = new Set(paths);
  let removed = 0;
  const next = xml.replace(BOOKMARK_BLOCK, (block, href) => {
    const p = uriToPath(href.replace(/&amp;/g, '&').replace(/&apos;/g, "'").replace(/&quot;/g, '"'));
    if (p && drop.has(p)) { removed++; return ''; }
    return block;
  });
  if (removed) await writeRecent(next);
  return removed;
}

// ── Volumes ────────────────────────────────────────────────────────────────

const PSEUDO_FS = new Set(['proc', 'sysfs', 'devtmpfs', 'devpts', 'tmpfs', 'securityfs', 'cgroup', 'cgroup2',
  'pstore', 'bpf', 'debugfs', 'tracefs', 'hugetlbfs', 'mqueue', 'configfs', 'fusectl', 'autofs', 'efivarfs',
  'binfmt_misc', 'squashfs', 'overlay', 'nsfs', 'ramfs', 'rpc_pipefs', 'fuse.portal', 'fuse.gvfsd-fuse',
  'fuse.snapfuse', 'fuse.lxcfs', 'fuse.xdg-document-portal', 'nfsd']);

function unescapeMount(s) { return s.replace(/\\(\d{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8))); }

async function volumes() {
  let text = '';
  try { text = await fsp.readFile('/proc/self/mountinfo', 'utf8'); } catch { return []; }
  const out = [];
  const seen = new Set();
  for (const line of text.split('\n')) {
    if (!line) continue;
    const [pre, post] = line.split(' - ');
    if (!post) continue;
    const f = pre.split(' ');
    const mountPoint = unescapeMount(f[4]);
    const [fstype, source] = post.split(' ');
    if (PSEUDO_FS.has(fstype)) continue;
    const isRoot = mountPoint === '/';
    const isUser = /^\/(media|run\/media|mnt)\//.test(mountPoint) || (mountPoint.startsWith(HOME + '/') && fstype.startsWith('fuse'));
    if (!isRoot && !isUser) continue;
    if (seen.has(mountPoint)) continue;
    seen.add(mountPoint);
    let usage = null;
    try {
      const s = await fsp.statfs(mountPoint);
      usage = { total: s.blocks * s.bsize, free: s.bavail * s.bsize };
    } catch {}
    // GVfs knows what can be ejected / stopped ("safely removed"), as Nautilus shows it.
    const flags = isRoot ? null : await mounts.flagsFor(mountPoint).catch(() => null);
    const removable = flags ? flags.removable : /^\/(media|run\/media)\//.test(mountPoint);
    out.push({
      path: mountPoint,
      label: isRoot ? null : path.basename(mountPoint),
      root: isRoot,
      fstype,
      source,
      removable,
      usb: removable && await isUsb(source),
      usage,
      canUnmount: !isRoot && (flags ? flags.canUnmount : removable),
      canEject: !!(flags && (flags.canEject || flags.canStop)),
      drive: flags ? flags.drive : null,
    });
  }
  return out;
}

async function isUsb(source) {
  if (!source || !source.startsWith('/dev/')) return false;
  try {
    const real = await fsp.realpath(source);
    const name = path.basename(real).replace(/p?\d+$/, '');
    const link = await fsp.realpath(`/sys/block/${name}`);
    return link.includes('/usb');
  } catch { return false; }
}

// ── Terminal ───────────────────────────────────────────────────────────────

function openTerminal(dir) {
  const candidates = [
    ['ptyxis', ['--new-window', '--working-directory', dir]],
    ['kgx', ['--working-directory', dir]],
    ['gnome-terminal', ['--working-directory', dir]],
    ['konsole', ['--workdir', dir]],
    ['xfce4-terminal', ['--working-directory', dir]],
    ['tilix', ['-w', dir]],
    ['alacritty', ['--working-directory', dir]],
    ['kitty', ['--directory', dir]],
    ['x-terminal-emulator', []],
    ['xterm', []],
  ];
  for (const [cmd, args] of candidates) {
    if (which(cmd)) { launchDetached(cmd, args, { cwd: dir }); return true; }
  }
  return false;
}

// ── Desktop settings ───────────────────────────────────────────────────────

async function gsetting(schema, key) {
  if (!which('gsettings')) return null;
  const r = await run('gsettings', ['get', schema, key], { timeout: 3000 });
  if (!r.ok) return null;
  return r.stdout.trim().replace(/^'(.*)'$/, '$1');
}

// Ubuntu's Yaru variants carry the accent in the theme name.
const YARU_ACCENTS = {
  '': '#E95420', bark: '#787859', sage: '#657B69', olive: '#4B8501', viridian: '#03875B',
  prussiangreen: '#308280', blue: '#0073E5', purple: '#7764D8', magenta: '#B34CB3', red: '#DA3450',
};
const GNOME_ACCENTS = {
  blue: '#3584E4', teal: '#2190A4', green: '#3A944A', yellow: '#C88800', orange: '#ED5B00',
  red: '#E62D42', pink: '#D56199', purple: '#9141AC', slate: '#6F8396',
};

async function desktopAccent() {
  const accent = await gsetting('org.gnome.desktop.interface', 'accent-color');
  if (accent && GNOME_ACCENTS[accent]) return GNOME_ACCENTS[accent];
  const theme = await gsetting('org.gnome.desktop.interface', 'gtk-theme');
  if (theme && theme.startsWith('Yaru')) {
    const variant = theme.replace(/^Yaru-?/, '').replace(/-?dark$/, '');
    return YARU_ACCENTS[variant] || YARU_ACCENTS[''];
  }
  return null;
}

async function wallpaper(dark) {
  const key = dark ? 'picture-uri-dark' : 'picture-uri';
  let uri = await gsetting('org.gnome.desktop.background', key);
  if (!uri && dark) uri = await gsetting('org.gnome.desktop.background', 'picture-uri');
  if (!uri) return null;
  const p = uri.startsWith('file://') ? uriToPath(uri) : uri;
  if (!p || !/\.(png|jpe?g)$/i.test(p)) return null;
  return p;
}

async function iconThemeName() {
  return (await gsetting('org.gnome.desktop.interface', 'icon-theme')) || 'Adwaita';
}

module.exports = {
  userDirs, readBookmarks, addBookmark, removeBookmark, addBookmarkUri, removeBookmarkUri, watchBookmarks, recent, recentCount, clearRecent, removeRecent, volumes,
  openTerminal, desktopAccent, wallpaper, iconThemeName, gsetting,
};
