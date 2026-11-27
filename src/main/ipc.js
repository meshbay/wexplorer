'use strict';
/**
 * Every channel the interface can call, in one place. Arguments that name a
 * path must be absolute strings; anything else is refused before it reaches
 * a service.
 */

const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, dialog, ipcMain, nativeImage, nativeTheme, shell } = require('electron');
const fsService = require('./fs-service');
const fileOps = require('./file-ops');
const archive = require('./archive');
const mime = require('./mime');
const trash = require('./trash');
const clip = require('./clipboard');
const apps = require('./apps');
const gnome = require('./gnome');
const search = require('./search');
const text = require('./text-service');
const media = require('./media');
const settings = require('./settings');
const mounts = require('./mounts');
const credentials = require('./credentials');
const i18n = require('./i18n');
const { HOME } = require('./util');

let windows = null; // set by main.js: { createExplorer, createViewer, focusedExplorer, broadcast }

function fromOurPage(event) {
  const frame = event.senderFrame;
  if (!frame || frame.parent) return false;
  try {
    const u = new URL(frame.url);
    return u.protocol === 'app:' && u.host === 'explorer';
  } catch { return false; }
}

function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!fromOurPage(event)) throw new Error('refused');
    try {
      return await fn(event, ...args);
    } catch (e) {
      // Errors cross IPC as plain messages; keep the code so the page can translate.
      const err = new Error(e && e.code ? `${e.code}: ${e.message}` : String(e && e.message || e));
      throw err;
    }
  });
}

function abs(p) {
  if (typeof p !== 'string' || !path.isAbsolute(p) || p.includes('\0')) throw Object.assign(new Error('bad path'), { code: 'EBADPATH' });
  return path.normalize(p);
}
function absList(list) {
  if (!Array.isArray(list) || list.length > 100000) throw new Error('bad list');
  return list.map(abs);
}

const sinks = new WeakMap();
function sinkFor(wc, prefix) {
  let byPrefix = sinks.get(wc);
  if (!byPrefix) { byPrefix = {}; sinks.set(wc, byPrefix); }
  if (!byPrefix[prefix]) {
    byPrefix[prefix] = (kind, payload) => { if (!wc.isDestroyed()) wc.send(`${prefix}:${kind}`, payload); };
  }
  return byPrefix[prefix];
}

function lang() { return i18n.resolve(settings.get().language); }

// ── Watchers ───────────────────────────────────────────────────────────────

const watchers = new Map();
let nextWatch = 1;
function watchDir(wc, dir) {
  const id = nextWatch++;
  let timer = null;
  let w;
  try {
    w = fs.watch(dir, { persistent: false }, () => {
      clearTimeout(timer);
      timer = setTimeout(() => { if (!wc.isDestroyed()) wc.send('fs:changed', { id, path: dir }); }, 200);
    });
    w.on('error', () => {});
  } catch { return null; }
  watchers.set(id, { w, wc });
  wc.once('destroyed', () => unwatch(id));
  return id;
}
function unwatch(id) {
  const x = watchers.get(id);
  if (x) { try { x.w.close(); } catch {} watchers.delete(id); }
}

// ── Measure (folder sizes in Properties) ───────────────────────────────────

const measures = new Map();
let nextMeasure = 1;

// ── Viewer init data ───────────────────────────────────────────────────────

const viewerInit = new Map(); // webContents id -> {path, list}

function register(win) {
  windows = win;

  handle('app:info', async () => ({
    platform: process.platform,
    home: HOME,
    uid: process.getuid ? process.getuid() : 0,
    version: app.getVersion(),
    language: lang(),
    userDirs: gnome.userDirs(),
    media: media.available(),
    archiveFormats: archive.formats(),
    dev: !app.isPackaged,
  }));

  handle('settings:get', () => settings.get());
  handle('settings:set', (_e, patch) => settings.set(patch));
  handle('themes:list', () => settings.userThemes());
  handle('theme:get', async () => ({
    dark: nativeTheme.shouldUseDarkColors,
    highContrast: nativeTheme.shouldUseHighContrastColors,
    desktopAccent: await gnome.desktopAccent(),
  }));

  // ── Files ──
  handle('fs:list', (_e, dir) => fsService.listDir(abs(dir)));
  handle('fs:subdirs', (_e, dir) => fsService.listSubdirs(abs(dir)));
  handle('fs:stat', (_e, p) => fsService.statEntry(abs(p)));
  handle('fs:exists', (_e, p) => fsService.exists(abs(p)));
  handle('fs:isDir', (_e, p) => fsService.isDirectory(abs(p)));
  handle('fs:mkdir', (_e, parent, name) => fsService.mkdir(abs(parent), String(name)));
  handle('fs:newFile', (_e, parent, name, tpl) => fsService.newFile(abs(parent), String(name), tpl ? abs(tpl) : null));
  handle('fs:rename', (_e, p, name) => fsService.rename(abs(p), String(name)));
  handle('fs:chmod', (_e, p, mode) => fsService.chmod(abs(p), Number(mode) & 0o7777));
  handle('fs:details', async (_e, p) => {
    const d = await fsService.details(abs(p));
    d.mimeComment = mime.comment(d.mime, lang());
    return d;
  });
  handle('fs:volume', (_e, p) => fsService.volumeUsage(abs(p)));
  handle('fs:templates', () => fsService.templates(gnome.userDirs().TEMPLATES));
  handle('fs:canExtract', (_e, names) => (Array.isArray(names) ? names : []).map((n) => archive.canExtract(String(n))));
  handle('fs:resolve', async (_e, input, cwd) => {
    let s = String(input || '').trim();
    if (!s) return null;
    if (s.startsWith('file://')) s = require('./util').uriToPath(s) || s;
    if (s === '~' || s.startsWith('~/')) s = path.join(HOME, s.slice(1));
    if (!path.isAbsolute(s)) s = path.resolve(cwd && path.isAbsolute(cwd) ? cwd : HOME, s);
    s = path.normalize(s);
    if (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1);
    const isDir = await fsService.isDirectory(s);
    const exists = isDir || await fsService.exists(s);
    return { path: s, isDir, exists };
  });
  handle('fs:measure', (event, paths) => {
    const id = nextMeasure++;
    const ctl = new AbortController();
    measures.set(id, ctl);
    const wc = event.sender;
    fsService.measure(absList(paths), (p) => { if (!wc.isDestroyed()) wc.send('fs:measureProgress', { id, ...p }); }, ctl.signal)
      .finally(() => measures.delete(id));
    return id;
  });
  handle('fs:measureCancel', (_e, id) => { measures.get(id)?.abort(); });
  handle('fs:watch', (event, dir) => watchDir(event.sender, abs(dir)));
  handle('fs:unwatch', (_e, id) => unwatch(id));

  handle('mime:describe', (_e, types) => {
    const out = {};
    const l = lang();
    for (const t of (Array.isArray(types) ? types : []).slice(0, 2000)) out[t] = mime.comment(String(t), l);
    return out;
  });
  handle('mime:forPath', (_e, p) => {
    const type = mime.fromName(path.basename(abs(p)));
    return { mime: type, category: mime.category(type, path.basename(p)) };
  });

  // ── Operations ──
  handle('ops:start', (event, kind, params) => {
    const p = { ...params };
    if (p.sources) p.sources = absList(p.sources);
    if (p.destDir) p.destDir = abs(p.destDir);
    if (p.pairs) p.pairs = p.pairs.map((x) => ({ from: abs(x.from), to: abs(x.to) }));
    const sink = sinkFor(event.sender, 'op');
    return fileOps.start(String(kind), p, sink);
  });
  handle('ops:control', (_e, id, action, arg) => fileOps.control(Number(id), String(action), arg));

  // ── Trash ──
  const trashItems = (items) => (Array.isArray(items) ? items : []).map((it) => ({
    path: abs(it.path), infoPath: abs(it.infoPath), original: abs(it.original),
  }));
  handle('trash:list', () => trash.list());
  handle('trash:count', () => trash.count());
  handle('trash:restore', (_e, items) => trash.restore(trashItems(items)));
  handle('trash:purge', (_e, items) => trash.purge(trashItems(items)));
  handle('trash:empty', () => trash.empty());
  handle('trash:findByOriginal', (_e, paths) => trash.findByOriginal(absList(paths)));

  // ── Clipboard ──
  handle('clip:writeFiles', (_e, paths, mode) => clip.writeFiles(absList(paths), mode === 'cut' ? 'cut' : 'copy'));
  handle('clip:readFiles', () => clip.readFiles());
  handle('clip:hasFiles', () => clip.hasFiles());
  handle('clip:writeText', (_e, t) => clip.writeText(String(t)));
  handle('clip:clear', () => clip.clear());

  // ── Applications ──
  handle('apps:forType', (_e, type) => apps.forType(String(type), lang()));
  handle('apps:all', () => apps.all(lang()));
  handle('apps:launch', (_e, id, paths) => apps.launch(String(id), absList(paths)));
  handle('apps:setDefault', (_e, id, type) => apps.setDefault(String(id), String(type)));
  handle('apps:openDefault', (_e, p) => apps.openDefault(abs(p)));
  handle('shell:terminal', (_e, dir) => gnome.openTerminal(abs(dir)));
  handle('shell:openExternal', (_e, url) => {
    if (/^https?:\/\//.test(String(url))) return shell.openExternal(String(url));
    return false;
  });

  // ── Places ──
  handle('places:get', async () => {
    const bookmarks = await gnome.readBookmarks();
    const [volumes, network, unmounted] = await Promise.all([gnome.volumes(), mounts.networkMounts(), mounts.unmountedVolumes()]);
    return {
      home: HOME,
      userDirs: gnome.userDirs(),
      bookmarks: bookmarks.filter((b) => b.path && !mounts.isGvfsPath(b.path)),
      // Bookmarks to remote locations (smb://, sftp://...), shared with Nautilus.
      remoteBookmarks: bookmarks.filter((b) => !b.path && /^[a-z][a-z0-9+.-]*:\/\//i.test(b.uri))
        .map((b) => ({ uri: b.uri, label: b.label })),
      volumes,
      network,
      unmounted,
      gvfsRoot: mounts.gvfsRoot(),
      hidden: settings.get().hiddenQuickAccess,
    };
  });
  handle('places:pin', async (_e, p) => {
    p = abs(p);
    if (mounts.isGvfsPath(p)) {
      // Pin the remote location itself, as Nautilus does, not the FUSE path.
      const uri = await mounts.uriForPath(p);
      if (uri) await gnome.addBookmarkUri(uri);
      windows.broadcast('places:changed', null);
      return;
    }
    const s = settings.get();
    if (s.hiddenQuickAccess.includes(p)) {
      settings.set({ hiddenQuickAccess: s.hiddenQuickAccess.filter((x) => x !== p) });
    }
    const dirs = Object.values(gnome.userDirs());
    if (!dirs.includes(p)) await gnome.addBookmark(p);
    windows.broadcast('places:changed', null);
  });
  handle('places:unpinUri', async (_e, uri) => {
    await gnome.removeBookmarkUri(String(uri));
    windows.broadcast('places:changed', null);
  });
  handle('places:unpin', async (_e, p) => {
    p = abs(p);
    if (mounts.isGvfsPath(p)) {
      const uri = await mounts.uriForPath(p);
      if (uri) await gnome.removeBookmarkUri(uri);
      windows.broadcast('places:changed', null);
      return;
    }
    await gnome.removeBookmark(p);
    const dirs = Object.values(gnome.userDirs());
    if (dirs.includes(p)) {
      const s = settings.get();
      settings.set({ hiddenQuickAccess: [...new Set([...s.hiddenQuickAccess, p])] });
    }
    windows.broadcast('places:changed', null);
  });
  handle('recent:list', () => gnome.recent());
  handle('recent:count', () => gnome.recentCount());
  handle('recent:clear', async () => { const n = await gnome.clearRecent(); windows.broadcast('recent:changed', null); return n; });
  handle('recent:remove', async (_e, paths) => { const n = await gnome.removeRecent(absList(paths)); windows.broadcast('recent:changed', null); return n; });
  handle('history:counts', async () => ({
    recent: await gnome.recentCount(),
    servers: settings.get().recentServers.length,
    passwords: credentials.count(),
  }));
  handle('net:clearRecent', () => { settings.set({ recentServers: [] }); windows.broadcast('places:changed', null); });
  handle('net:forgetAll', () => { credentials.forgetAll(); });

  // ── Network locations and removable drives ──
  const NET_SCHEMES = /^(smb|sftp|ssh|ftp|ftps|dav|davs|afp|nfs|mtp|gphoto2|google-drive|onedrive|archive):\/\//i;
  handle('net:mount', async (_e, uri, answers, remember) => {
    uri = String(uri || '').trim().replace(/^ssh:\/\//i, 'sftp://');
    if (!NET_SCHEMES.test(uri)) return { error: 'scheme' };
    let a = answers && typeof answers === 'object' ? { ...answers } : null;
    const stored = credentials.get(uri);
    let fromStore = false;
    if (stored && (!a || a.password === undefined) && !(a && a.anonymous)) { a = { ...stored, ...(a || {}) }; fromStore = true; }
    const r = await mounts.mount(uri, a);
    if (r.auth && fromStore) { credentials.forget(uri); r.storedRefused = true; }
    if (r.ok) {
      if (remember && answers && answers.password !== undefined) credentials.set(uri, answers);
      const recent = [uri, ...settings.get().recentServers.filter((x) => x !== uri)].slice(0, 10);
      settings.set({ recentServers: recent });
      windows.broadcast('places:changed', null);
    }
    return r;
  });
  handle('net:canRemember', () => credentials.available());
  handle('net:forget', (_e, uri) => { credentials.forget(String(uri)); });
  handle('vol:unmount', async (_e, p, force) => {
    const r = await (force ? mounts.unmountPath(abs(p), true) : mounts.unmountPath(abs(p)));
    windows.broadcast('places:changed', null);
    return r;
  });
  handle('vol:eject', async (_e, p) => {
    const r = await mounts.eject(abs(p));
    windows.broadcast('places:changed', null);
    return r;
  });
  handle('vol:mount', async (_e, device) => {
    if (typeof device !== 'string' || !device.startsWith('/dev/')) throw new Error('bad device');
    const r = await mounts.mountDevice(device);
    windows.broadcast('places:changed', null);
    return r;
  });

  // ── Search ──
  handle('search:start', (event, root, query, opts) => search.start(abs(root), String(query), opts || {}, sinkFor(event.sender, 'search')));
  handle('search:cancel', (_e, id) => search.cancel(Number(id)));

  // ── Text ──
  handle('text:open', (event, p) => {
    const wc = event.sender;
    const sink = sinkFor(wc, 'text');
    if (!sinks.get(wc).textCleanup) {
      sinks.get(wc).textCleanup = true;
      wc.once('destroyed', () => text.closeAllFor(sink));
    }
    return text.open(abs(p), sink);
  });
  handle('text:lines', (_e, id, start, count) => text.lines(Number(id), Number(start), Math.min(5000, Number(count))));
  handle('text:readAll', (_e, id) => text.readAll(Number(id)));
  handle('text:find', (_e, id, q, from, back) => text.find(Number(id), String(q), Number(from), !!back));
  handle('text:follow', (_e, id, on) => text.follow(Number(id), !!on));
  handle('text:close', (_e, id) => text.close(Number(id)));

  // ── Media ──
  handle('media:plan', (_e, p) => media.plan(abs(p)));
  handle('media:probe', (_e, p) => media.probe(abs(p)));

  // ── Windows ──
  const winOf = (e) => BrowserWindow.fromWebContents(e.sender);
  handle('win:minimize', (e) => winOf(e)?.minimize());
  handle('win:toggleMaximize', (e) => {
    const w = winOf(e);
    if (!w) return false;
    if (w.isMaximized()) w.unmaximize(); else w.maximize();
    return w.isMaximized();
  });
  handle('win:close', (e) => winOf(e)?.close());
  handle('win:isMaximized', (e) => !!winOf(e)?.isMaximized());
  handle('win:fullscreen', (e, on) => { const w = winOf(e); if (w) w.setFullScreen(on === undefined ? !w.isFullScreen() : !!on); return !!w?.isFullScreen(); });
  handle('win:isFullscreen', (e) => !!winOf(e)?.isFullScreen());
  handle('win:new', (_e, location) => { windows.createExplorer({ location: typeof location === 'string' ? location : null }); });
  handle('win:setTitle', (e, title) => winOf(e)?.setTitle(String(title).slice(0, 300)));

  handle('viewer:open', (event, p, list) => {
    windows.createViewer(abs(p), Array.isArray(list) ? absList(list.slice(0, 50000)) : [abs(p)]);
  });
  handle('viewer:init', (event) => viewerInit.get(event.sender.id) || null);
  handle('explorer:reveal', (_e, p) => windows.reveal(abs(p)));

  handle('dialog:chooseFolder', async (event, opts = {}) => {
    const r = await dialog.showOpenDialog(winOf(event), {
      title: String(opts.title || ''),
      defaultPath: opts.defaultPath && path.isAbsolute(opts.defaultPath) ? opts.defaultPath : HOME,
      properties: ['openDirectory', 'createDirectory'],
      buttonLabel: opts.buttonLabel ? String(opts.buttonLabel) : undefined,
    });
    return r.canceled ? null : r.filePaths[0];
  });

  // ── Drag and drop ──
  // Every window learns what is being dragged, so a drop in another window
  // applies the same move/copy rule as a drop in the source window.
  let dragging = null;
  ipcMain.on('dnd:start', (event, paths) => {
    if (!fromOurPage(event)) return;
    let list;
    try { list = absList(paths).slice(0, 5000); } catch { return; }
    if (!list.length) return;
    dragging = list;
    windows.broadcast('dnd:state', { paths: list });
    const t0 = Date.now();
    event.sender.startDrag({ file: list[0], files: list, icon: windows.dragIcon(list.length) });
    // On platforms where startDrag runs the drag loop, it is over now.
    if (Date.now() - t0 > 150 && dragging === list) { dragging = null; windows.broadcast('dnd:state', { paths: null }); }
  });
  ipcMain.on('dnd:end', (event) => {
    if (!fromOurPage(event) || !dragging) return;
    dragging = null;
    windows.broadcast('dnd:state', { paths: null });
  });

  // ── Broadcasts ──
  settings.onChange((s) => windows.broadcast('settings:changed', s));
  nativeTheme.on('updated', async () => {
    windows.broadcast('theme:changed', {
      dark: nativeTheme.shouldUseDarkColors,
      highContrast: nativeTheme.shouldUseHighContrastColors,
      desktopAccent: await gnome.desktopAccent(),
    });
  });
  gnome.watchBookmarks(() => windows.broadcast('places:changed', null));
  trash.watch(() => windows.broadcast('trash:changed', null));
  mounts.events.on('changed', () => windows.broadcast('places:changed', null));
  mounts.startMonitor();
}

module.exports = { register, viewerInit, fromOurPage };
