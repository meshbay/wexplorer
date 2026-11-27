'use strict';
/**
 * Launch WExplorer under Playwright with an isolated configuration
 * (XDG_CONFIG_HOME in a temp dir) so tests never touch the user's settings.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron: electron } = require('playwright-core');

const ROOT = path.join(__dirname, '..', '..');

async function launch({ args = [], settings = {}, env = {}, configName = 'wexplorer' } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'explorer-e2e-'));
  const config = path.join(tmp, 'config');
  const data = path.join(tmp, 'data');
  const cache = path.join(tmp, 'cache');
  fs.mkdirSync(data, { recursive: true });
  fs.mkdirSync(cache, { recursive: true });
  // configName 'explorer' sets up the former folder, to test its migration.
  fs.mkdirSync(path.join(config, configName), { recursive: true });
  fs.writeFileSync(path.join(config, configName, 'settings.json'), JSON.stringify({ restoreTabs: false, mica: false, ...settings }));
  const app = await electron.launch({
    executablePath: require('electron'),
    args: [ROOT, '--no-sandbox', ...args],
    // Config, data (trash, recent files) and cache (thumbnails) are isolated.
    env: { ...process.env, XDG_CONFIG_HOME: config, XDG_DATA_HOME: data, XDG_CACHE_HOME: cache, ...env },
    timeout: 30000,
  });
  const errors = [];
  // A missing thumbnail is a 404 by design; anything else is a real error.
  const watch = (page) => {
    page.on('pageerror', (e) => errors.push(String((e && e.stack) || e)));
    page.on('console', (m) => { if (m.type() === 'error' && !/status of 404/.test(m.text())) errors.push(m.text()); });
  };
  app.on('window', watch);
  const win = await app.firstWindow();
  watch(win);
  await win.waitForSelector('body.ready', { timeout: 20000 });
  return { app, win, errors, tmp, config, data };
}

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'explorer-fx-'));
  fs.mkdirSync(path.join(dir, 'Docs', 'Sub'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'Dest'));
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'Bonjour le monde\n');
  fs.writeFileSync(path.join(dir, 'code.js'), 'const a = 1;\nfunction f(x) {\n  return x * 2;\n}\n');
  fs.writeFileSync(path.join(dir, 'Docs', 'inner.md'), '# Title\n');
  fs.writeFileSync(path.join(dir, '.hidden-file'), 'secret');
  return dir;
}

module.exports = { launch, fixture, ROOT };
