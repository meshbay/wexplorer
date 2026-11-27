'use strict';
/**
 * WExplorer — main process: lifecycle, single instance, windows.
 */

const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, Menu, nativeImage, nativeTheme, screen } = require('electron');

// GNOME matches a window to its .desktop file by WM_CLASS / app id.
app.commandLine.appendSwitch('class', 'wexplorer');
app.setName('WExplorer');
// Chromium's data lives next to the settings (~/.config/wexplorer, see config-dir.js).
app.setPath('userData', require('./settings').DIR);
if (process.platform === 'linux') app.setDesktopName?.('wexplorer.desktop');

const protocol = require('./protocol');
protocol.registerSchemes();

const settings = require('./settings');
const ipc = require('./ipc');
const { uriToPath } = require('./util');

const ROOT = path.join(__dirname, '..', '..');
const PRELOAD = path.join(__dirname, '..', 'preload', 'preload.js');
const ICON = path.join(ROOT, 'build', 'icons', '256x256.png');

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

// ── Command line ───────────────────────────────────────────────────────────

/** Paths and URIs from argv; returns [{location, select}] */
function parseArgs(argv, cwd) {
  const out = [];
  // argv[0] is the executable; unpackaged, the app directory ("electron .")
  // is somewhere after Chromium's own switches and must not be opened.
  const appPath = app.getAppPath();
  let args = argv.slice(1).filter((a) => !a.startsWith('-'));
  if (!app.isPackaged) args = args.filter((a) => path.resolve(cwd || process.cwd(), a) !== appPath);
  const viewIdx = argv.indexOf('--view');
  if (viewIdx > 0) args = args.filter((a) => a !== argv[viewIdx + 1]);
  for (let a of args) {
    if (a.startsWith('file://')) a = uriToPath(a) || a;
    if (a.includes('://')) continue;
    const p = path.resolve(cwd || process.cwd(), a);
    try {
      const st = fs.statSync(p);
      if (st.isDirectory()) out.push({ location: p });
      else out.push({ location: path.dirname(p), select: p });
    } catch {}
  }
  return out;
}

// ── Windows ────────────────────────────────────────────────────────────────

const explorers = new Set();
let lastFocusedExplorer = null;

function webPreferences(extraArgs = []) {
  return {
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    webSecurity: true,
    plugins: true,           // Chromium's PDF viewer
    spellcheck: false,
    preload: PRELOAD,
    additionalArguments: extraArgs,
  };
}

function backgroundColor() {
  return nativeTheme.shouldUseDarkColors ? '#202020' : '#f3f3f3';
}

function harden(win) {
  const wc = win.webContents;
  wc.on('will-navigate', (e, url) => { if (!url.startsWith('app://explorer/')) e.preventDefault(); });
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-attach-webview', (e) => e.preventDefault());
  const allowed = new Set(['fullscreen', 'clipboard-sanitized-write']);
  wc.session.setPermissionRequestHandler((_wc, perm, cb) => cb(allowed.has(perm)));
  wc.session.setPermissionCheckHandler((_wc, perm) => allowed.has(perm));
  wc.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i')) {
      wc.toggleDevTools();
      e.preventDefault();
    }
  });
  // A page that never paints (some Wayland/GPU setups) must still appear.
  setTimeout(() => { if (!win.isDestroyed() && !win.isVisible()) win.show(); }, 2500);
}

function sendState(win) {
  win.on('maximize', () => win.webContents.send('win:maximized', true));
  win.on('unmaximize', () => win.webContents.send('win:maximized', false));
  win.on('enter-full-screen', () => win.webContents.send('win:fullscreen', true));
  win.on('leave-full-screen', () => win.webContents.send('win:fullscreen', false));
}

function boundsFromSettings() {
  const s = settings.get();
  const b = s.window;
  if (!b || !b.width) return { width: 1180, height: 760 };
  // Keep the window on a visible display.
  const visible = screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    return b.x < a.x + a.width - 50 && b.x + b.width > a.x + 50 && b.y < a.y + a.height - 50 && b.y + b.height > a.y;
  });
  return visible ? b : { width: b.width, height: b.height };
}

function createExplorer({ location = null, select = null, tabs = null } = {}) {
  const s = settings.get();
  const bounds = boundsFromSettings();
  // Cascade a second window so it does not hide the first.
  if (explorers.size && bounds.x !== undefined) { bounds.x += 32; bounds.y += 32; }
  const win = new BrowserWindow({
    ...bounds,
    minWidth: 520,
    minHeight: 360,
    show: false,
    frame: !!s.systemTitleBar,
    backgroundColor: backgroundColor(),
    icon: fs.existsSync(ICON) ? ICON : undefined,
    title: 'WExplorer',
    autoHideMenuBar: true,
    webPreferences: webPreferences(),
  });
  if (s.window && s.window.maximized && !explorers.size) win.maximize();
  harden(win);
  sendState(win);
  win.once('ready-to-show', () => win.show());
  win.on('focus', () => { lastFocusedExplorer = win; });
  win.on('close', () => {
    if (!win.isFullScreen()) {
      const b = win.getNormalBounds();
      settings.set({ window: { ...b, maximized: win.isMaximized() } });
    }
  });
  win.on('closed', () => {
    explorers.delete(win);
    if (lastFocusedExplorer === win) lastFocusedExplorer = null;
  });
  explorers.add(win);
  lastFocusedExplorer = win;
  const q = new URLSearchParams();
  if (location) q.set('location', location);
  if (select) q.set('select', select);
  if (tabs) q.set('tabs', JSON.stringify(tabs));
  win.loadURL(`app://explorer/index.html${q.toString() ? '?' + q : ''}`);
  return win;
}

const viewers = new Set();
function createViewer(p, list) {
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const win = new BrowserWindow({
    width: Math.min(1280, Math.round(display.width * 0.75)),
    height: Math.min(860, Math.round(display.height * 0.8)),
    minWidth: 400,
    minHeight: 300,
    show: false,
    frame: !!settings.get().systemTitleBar,
    backgroundColor: backgroundColor(),
    icon: fs.existsSync(ICON) ? ICON : undefined,
    title: path.basename(p),
    autoHideMenuBar: true,
    webPreferences: webPreferences(),
  });
  harden(win);
  sendState(win);
  ipc.viewerInit.set(win.webContents.id, { path: p, list });
  const wcId = win.webContents.id;
  win.on('closed', () => { ipc.viewerInit.delete(wcId); viewers.delete(win); });
  win.once('ready-to-show', () => win.show());
  viewers.add(win);
  win.loadURL('app://explorer/viewer.html');
  return win;
}

function reveal(p) {
  const target = lastFocusedExplorer && !lastFocusedExplorer.isDestroyed() ? lastFocusedExplorer : [...explorers][0];
  const location = fs.existsSync(p) && fs.statSync(p).isDirectory() ? p : path.dirname(p);
  if (target) {
    target.webContents.send('explorer:open', { location, select: p });
    if (target.isMinimized()) target.restore();
    target.focus();
  } else {
    createExplorer({ location, select: p });
  }
}

function broadcast(channel, payload) {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(channel, payload);
}

let dragIcons = null;
function dragIcon(count) {
  if (!dragIcons) {
    const load = (n) => {
      const p = path.join(ROOT, 'build', 'drag', n);
      const img = nativeImage.createFromPath(p);
      return img.isEmpty() ? nativeImage.createFromPath(ICON).resize({ width: 48 }) : img;
    };
    dragIcons = { one: load('file.png'), many: load('files.png') };
  }
  return count > 1 ? dragIcons.many : dragIcons.one;
}

// ── Lifecycle ──────────────────────────────────────────────────────────────

app.on('second-instance', (_e, argv, cwd) => {
  const targets = parseArgs(argv, cwd);
  if (!targets.length) { createExplorer(); return; }
  for (const t of targets) createExplorer(t);
});

app.on('window-all-closed', () => {
  settings.flush();
  app.quit();
});

app.on('before-quit', () => settings.flush());
// The `gio mount -o` monitor is a child process: stop it or it outlives us.
app.on('will-quit', () => require('./mounts').stopMonitor());

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  protocol.registerHandlers();
  ipc.register({ createExplorer, createViewer, reveal, broadcast, dragIcon });
  const targets = parseArgs(process.argv, process.cwd());
  const viewerArg = process.argv.indexOf('--view');
  if (viewerArg > 0 && process.argv[viewerArg + 1]) {
    const p = path.resolve(process.argv[viewerArg + 1]);
    createViewer(p, [p]);
    return;
  }
  if (targets.length) targets.forEach((t) => createExplorer(t));
  else {
    const s = settings.get();
    createExplorer(s.restoreTabs && Array.isArray(s.lastTabs) && s.lastTabs.length ? { tabs: s.lastTabs } : {});
  }
});
