'use strict';
/**
 * End-to-end: drive the real application (Electron under Xvfb) through
 * Playwright. Run with `npm run test:e2e`.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { launch, fixture } = require('./harness');

let ctx;
let dir;

const items = () => ctx.win.locator('.page:not([hidden]) .fv-item');
const item = (name) => ctx.win.locator('.page:not([hidden]) .fv-item', { hasText: name }).first();
const names = async () => ctx.win.$$eval('.page:not([hidden]) .fv-item .fi-name', (els) => els.map((e) => e.textContent));
const until = async (fn, ms = 5000) => {
  const end = Date.now() + ms;
  for (;;) {
    try { if (await fn()) return true; } catch {}
    if (Date.now() > end) return false;
    await new Promise((r) => setTimeout(r, 80));
  }
};

test.before(async () => {
  dir = fixture();
  ctx = await launch({ args: [dir], settings: { language: 'en' } });
  await ctx.win.waitForSelector('.fv-item');
});

test.after(async () => {
  if (ctx) await ctx.app.close();
});

test('lists the folder, hides dotfiles, Ctrl+H shows them', async () => {
  assert.deepStrictEqual(await names(), ['Dest', 'Docs', 'code.js', 'notes.txt']);
  await item('notes.txt').click();
  await ctx.win.keyboard.press('Control+h');
  assert.ok(await until(async () => (await names()).includes('.hidden-file')));
  await ctx.win.keyboard.press('Control+h');
  assert.ok(await until(async () => !(await names()).includes('.hidden-file')));
});

test('keyboard: arrows select, Enter opens a folder, Backspace goes back', async () => {
  await item('Dest').click();
  await ctx.win.keyboard.press('ArrowDown');
  assert.strictEqual(await ctx.win.locator('.fv-item.selected .fi-name').textContent(), 'Docs');
  await ctx.win.keyboard.press('Enter');
  assert.ok(await until(async () => (await names()).includes('inner.md')));
  await ctx.win.keyboard.press('Backspace');
  assert.ok(await until(async () => (await names()).includes('notes.txt')));
  // Coming back selects the folder we came from.
  assert.strictEqual(await ctx.win.locator('.fv-item.selected .fi-name').textContent(), 'Docs');
});

test('new folder is created and renamed in place', async () => {
  await ctx.win.keyboard.press('Control+Shift+N');
  const input = ctx.win.locator('.rename-input');
  await input.waitFor();
  await input.fill('Made by test');
  await input.press('Enter');
  assert.ok(await until(() => fs.existsSync(path.join(dir, 'Made by test'))));
  assert.ok(await until(async () => (await names()).includes('Made by test')));
});

test('F2 renames, Ctrl+Z undoes', async () => {
  await item('notes.txt').click();
  await ctx.win.keyboard.press('F2');
  const input = ctx.win.locator('.rename-input');
  await input.waitFor();
  // The stem is preselected, the extension kept.
  await ctx.win.keyboard.type('memo');
  await ctx.win.keyboard.press('Enter');
  assert.ok(await until(() => fs.existsSync(path.join(dir, 'memo.txt'))));
  await ctx.win.keyboard.press('Control+z');
  assert.ok(await until(() => fs.existsSync(path.join(dir, 'notes.txt')) && !fs.existsSync(path.join(dir, 'memo.txt'))));
});

test('copy and paste into another folder', async () => {
  await item('code.js').click();
  await ctx.win.keyboard.press('Control+c');
  await item('Dest').dblclick();
  assert.ok(await until(async () => (await ctx.win.locator('.address .crumb').last().textContent()) === 'Dest'));
  await ctx.win.locator('.page:not([hidden]) .fv').click({ position: { x: 300, y: 300 } });
  await ctx.win.keyboard.press('Control+v');
  assert.ok(await until(() => fs.existsSync(path.join(dir, 'Dest', 'code.js'))));
  assert.ok(await until(async () => (await names()).includes('code.js')));
  await ctx.win.keyboard.press('Alt+ArrowLeft');
  assert.ok(await until(async () => (await names()).includes('notes.txt')));
});

test('context menu offers the classic actions', async () => {
  await item('notes.txt').click({ button: 'right' });
  const menu = ctx.win.locator('.menu');
  await menu.waitFor();
  const labels = await menu.locator('.menu-item .mi-label').allTextContents();
  for (const l of ['Open', 'Open with', 'Cut', 'Copy', 'Rename', 'Delete', 'Properties']) assert.ok(labels.includes(l), `missing ${l}`);
  await ctx.win.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
});

test('Delete moves to the Recycle Bin, which can restore it', async () => {
  fs.writeFileSync(path.join(dir, 'trash-me.txt'), 'bye');
  assert.ok(await until(async () => (await names()).includes('trash-me.txt')));
  await item('trash-me.txt').click();
  await ctx.win.keyboard.press('Delete');
  assert.ok(await until(() => !fs.existsSync(path.join(dir, 'trash-me.txt'))));
  assert.ok(fs.readdirSync(path.join(ctx.data, 'Trash', 'files')).includes('trash-me.txt'));
  await ctx.win.locator('.tree-item', { hasText: 'Recycle Bin' }).click();
  assert.ok(await until(async () => (await names()).includes('trash-me.txt')));
  await item('trash-me.txt').click({ button: 'right' });
  await ctx.win.locator('.menu-item', { hasText: 'Restore' }).click();
  assert.ok(await until(() => fs.existsSync(path.join(dir, 'trash-me.txt'))));
  await ctx.win.keyboard.press('Alt+ArrowLeft');
  assert.ok(await until(async () => (await names()).includes('notes.txt')));
});

test('search finds files in sub-folders', async () => {
  await ctx.win.locator('.searchbox input').fill('inner');
  await ctx.win.keyboard.press('Enter');
  assert.ok(await until(async () => (await names()).includes('inner.md'), 8000));
  await ctx.win.locator('.searchbox input').press('Escape');
  assert.ok(await until(async () => (await names()).includes('notes.txt')));
});

test('tabs: Ctrl+T opens, Ctrl+W closes', async () => {
  const before = await ctx.win.locator('.tab').count();
  await ctx.win.keyboard.press('Control+t');
  assert.ok(await until(async () => (await ctx.win.locator('.tab').count()) === before + 1));
  await ctx.win.keyboard.press('Control+w');
  assert.ok(await until(async () => (await ctx.win.locator('.tab').count()) === before));
});

test('every view mode renders the items', async () => {
  for (const digit of ['1', '2', '3', '4', '5', '7', '6']) {
    await ctx.win.keyboard.press(`Control+Shift+Digit${digit}`);
    assert.ok(await until(async () => (await items().count()) >= 4), `mode ${digit}`);
  }
});

test('double-click on a text file opens the viewer', async () => {
  const wp = ctx.app.waitForEvent('window');
  await item('code.js').dblclick();
  const vw = await wp;
  await vw.waitForSelector('.tv-row');
  const text = await vw.locator('.tv-lines').textContent();
  assert.ok(text.includes('function f(x)'));
  await vw.close();
});

test('a user theme (JSON in ~/.config/wexplorer/themes) is applied', async () => {
  const themes = path.join(ctx.config, 'wexplorer', 'themes');
  fs.mkdirSync(themes, { recursive: true });
  fs.copyFileSync(path.join(__dirname, '..', '..', 'docs', 'themes', 'nord.json'), path.join(themes, 'nord.json'));
  await ctx.win.evaluate(() => window.explorer.invoke('settings:set', { theme: 'user:nord' }));
  assert.ok(await until(async () => (await ctx.win.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg-content').trim())) === '#2e3440'));
  assert.strictEqual(await ctx.win.evaluate(() => document.documentElement.dataset.theme), 'dark');
  await ctx.win.evaluate(() => window.explorer.invoke('settings:set', { theme: 'light' }));
});

test('drag state is shared between windows: same volume moves, otherwise copies', async () => {
  const wp = ctx.app.waitForEvent('window');
  await ctx.win.evaluate((d) => window.explorer.invoke('win:new', d), path.join(dir, 'Dest'));
  const w2 = await wp;
  await w2.waitForSelector('body.ready');
  // effectAllowed 'copy' is what Electron's native startDrag offers: a dropEffect
  // outside it makes Chromium refuse the drop, whatever the hint says.
  const hintFor = async () => w2.evaluate(() => {
    const fv = document.querySelector('.page:not([hidden]) .fv');
    const dt = new DataTransfer();
    dt.items.add(new File(['x'], 'notes.txt'));
    const ev = new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true, clientX: 400, clientY: 400 });
    // A script-built DataTransfer ignores effectAllowed and dropEffect writes:
    // fake the first, record the second.
    let dropEffect = null;
    Object.defineProperty(dt, 'effectAllowed', { get: () => 'copy' });
    Object.defineProperty(dt, 'dropEffect', { get: () => dropEffect ?? 'none', set: (v) => { dropEffect = v; } });
    fv.dispatchEvent(ev);
    const hint = document.querySelector('.dnd-hint');
    return { hint: hint ? hint.textContent : null, accepted: ev.defaultPrevented, dropEffect };
  });
  // A drag as the main process announces it. The state arrives over IPC, and
  // a stray mouse move in a new window ends a drag: announce it on each try.
  const announce = (paths) => ctx.app.evaluate(({ BrowserWindow }, paths) => {
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('dnd:state', { paths });
  }, paths);
  const hintFor2 = async (paths, re) => {
    let r = null;
    await until(async () => { await announce(paths); r = await hintFor(); return re.test(r.hint || ''); });
    return r;
  };
  const moved = await hintFor2([path.join(dir, 'notes.txt')], /^Move to/);
  assert.match(moved.hint || '', /^Move to/, 'same volume moves');
  assert.ok(moved.accepted, 'the drop is accepted');
  assert.strictEqual(moved.dropEffect, 'copy', 'the dropEffect stays within effectAllowed');
  const copied = await hintFor2(null, /^Copy to/);
  assert.match(copied.hint || '', /^Copy to/, 'a drag from elsewhere copies');
  await w2.close();
});

test('the gear menu sets theme, file opening and language (tabs survive the reload)', async () => {
  const pick = async (submenu, item) => {
    await ctx.win.locator('.cb-prefs').click();
    await ctx.win.locator('.menu-item', { hasText: submenu }).first().hover();
    await ctx.win.locator('.menu').nth(1).locator('.menu-item', { hasText: item }).click();
  };
  const theme = () => ctx.win.evaluate(() => document.documentElement.dataset.theme);
  await pick('Theme', 'Dark');
  assert.ok(await until(async () => (await theme()) === 'dark'));
  await pick('Theme', 'Light');
  assert.ok(await until(async () => (await theme()) === 'light'));
  await pick('Theme', 'System default');
  assert.ok(await until(async () => (await ctx.win.evaluate(() => window.explorer.invoke('settings:get'))).theme === 'system'));
  await pick('Opening files', 'Always the default app');
  assert.ok(await until(async () => (await ctx.win.evaluate(() => window.explorer.invoke('settings:get'))).doubleClick === 'default'));
  await pick('Opening files', 'Built-in viewer');

  await ctx.win.keyboard.press('Control+t');
  const tabsBefore = await ctx.win.locator('.tab').count();
  await pick('Language', 'Français');
  await ctx.win.waitForSelector('body.ready');
  assert.ok(await until(async () => (await ctx.win.locator('.cb-prefs').getAttribute('aria-label')) === 'Préférences', 10000));
  assert.strictEqual(await ctx.win.locator('.tab').count(), tabsBefore);
  await pick('Langue', 'English');
  await ctx.win.waitForSelector('body.ready');
  assert.ok(await until(async () => (await ctx.win.locator('.cb-prefs').getAttribute('aria-label')) === 'Preferences', 10000));
  await ctx.win.keyboard.press('Control+w');
});

test('Options › Privacy clears recent files and locations, never the files', async () => {
  const { pathToUri } = require('../../src/main/util');
  const files = ['notes.txt', 'code.js'].map((n) => path.join(dir, n));
  const xbel = `<?xml version="1.0" encoding="UTF-8"?>\n<xbel version="1.0" xmlns:bookmark="http://www.freedesktop.org/standards/desktop-bookmarks" xmlns:mime="http://www.freedesktop.org/standards/shared-mime-info">\n` +
    files.map((f, i) => `  <bookmark href="${pathToUri(f)}" added="2026-11-2${i}T10:00:00Z" modified="2026-11-2${i}T10:00:00Z" visited="2026-11-2${i}T10:00:00Z">\n    <info><metadata owner="http://freedesktop.org"><mime:mime-type type="text/plain"/></metadata></info>\n  </bookmark>\n`).join('') + '</xbel>\n';
  fs.writeFileSync(path.join(ctx.data, 'recently-used.xbel'), xbel);
  await ctx.win.evaluate(() => window.explorer.invoke('settings:set', { recentServers: ['sftp://bob@example.org/', 'smb://nas/photos'] }));

  await ctx.win.locator('.tree-item', { hasText: 'Home' }).first().click();
  assert.ok(await until(async () => (await names()).includes('notes.txt') && (await names()).includes('code.js')));
  // Right-click › Remove from Recent
  await item('code.js').click({ button: 'right' });
  await ctx.win.locator('.menu-item', { hasText: 'Remove from Recent' }).click();
  assert.ok(await until(async () => !(await names()).includes('code.js') && (await names()).includes('notes.txt')));

  // Options › Privacy › Clear (recent files, then recent locations)
  await ctx.win.keyboard.press('Control+Comma');
  await ctx.win.locator('.settings-nav button', { hasText: 'Privacy' }).click();
  const cards = ctx.win.locator('.setting-card');
  assert.ok(await until(async () => (await cards.nth(0).textContent()).includes('1 file')));
  assert.ok(await until(async () => (await cards.nth(1).textContent()).includes('2 servers')));
  await cards.nth(0).locator('button').click();
  await ctx.win.locator('.dialog-layer').last().locator('.btn.primary').click();
  assert.ok(await until(async () => (await cards.nth(0).textContent()).includes('0 files')));
  await cards.nth(1).locator('button').click();
  await ctx.win.locator('.dialog-layer').last().locator('.btn.primary').click();
  assert.ok(await until(async () => (await cards.nth(1).textContent()).includes('0 servers')));
  await ctx.win.keyboard.press('Escape');

  assert.ok(await until(async () => !(await names()).includes('notes.txt')));
  assert.deepStrictEqual((await ctx.win.evaluate(() => window.explorer.invoke('settings:get'))).recentServers, []);
  for (const f of files) assert.ok(fs.existsSync(f), `${f} must still exist`);
  await ctx.win.keyboard.press('Alt+ArrowLeft');
});

test('full-screen video: controls hide after 3 s, come back on mouse move or a player key, stay when paused', async (t) => {
  const { execFileSync } = require('node:child_process');
  const video = path.join(dir, 'clip.mp4');
  try {
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=duration=12:size=320x240:rate=25', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', video]);
  } catch { t.skip('ffmpeg with libx264 is needed'); return; }
  const wp = ctx.app.waitForEvent('window');
  await ctx.win.evaluate((p) => window.explorer.invoke('viewer:open', p, [p]), video);
  const vw = await wp;
  await vw.waitForSelector('.mp');
  await vw.waitForFunction(() => { const v = document.querySelector('video'); return v && !v.paused && v.currentTime > 0; }, null, { timeout: 10000 });
  await vw.evaluate(() => window.explorer.invoke('win:fullscreen', true));
  await vw.waitForFunction(() => document.querySelector('.mp').classList.contains('fs'), null, { timeout: 5000 });
  const idle = () => vw.evaluate(() => document.querySelector('.mp').classList.contains('idle'));
  assert.strictEqual(await idle(), false, 'visible when entering full screen');
  await vw.waitForTimeout(2200);
  assert.strictEqual(await idle(), false, 'still visible before 3 s');
  await vw.waitForFunction(() => document.querySelector('.mp').classList.contains('idle'), null, { timeout: 2500 });
  // Hidden controls take no clicks and the pointer is hidden.
  assert.strictEqual(await vw.evaluate(() => getComputedStyle(document.querySelector('.mp-controls')).pointerEvents), 'none');

  await vw.mouse.move(300, 300);
  await vw.mouse.move(340, 320);
  assert.ok(await until(async () => !(await idle())), 'a mouse move shows them');
  await vw.waitForFunction(() => document.querySelector('.mp').classList.contains('idle'), null, { timeout: 4000 });

  await vw.keyboard.press('ArrowLeft');
  assert.strictEqual(await idle(), false, 'a seek key shows them');
  await vw.keyboard.press('Space');
  assert.ok(await until(() => vw.evaluate(() => document.querySelector('video').paused)));
  await vw.waitForTimeout(3600);
  assert.strictEqual(await idle(), false, 'paused: they stay');
  await vw.keyboard.press('Space');
  await vw.waitForFunction(() => document.querySelector('.mp').classList.contains('idle'), null, { timeout: 4500 });

  await vw.keyboard.press('Escape');
  await vw.waitForFunction(() => !document.querySelector('.mp').classList.contains('fs'), null, { timeout: 5000 });
  assert.strictEqual(await idle(), false, 'leaving full screen shows them for good');
  await vw.close();
});

test('text size: one step larger scales the file names and the rows', async () => {
  const measure = () => ctx.win.evaluate(() => {
    const el = document.querySelector('.page:not([hidden]) .fv-item .fi-name');
    const row = document.querySelector('.page:not([hidden]) .fv-item');
    return { font: parseFloat(getComputedStyle(el).fontSize), row: row.getBoundingClientRect().height };
  });
  await ctx.win.keyboard.press('Control+Shift+Digit6'); // details
  const before = await measure();
  await ctx.win.locator('.cb-prefs').click();
  await ctx.win.locator('.menu-item', { hasText: 'Text size' }).hover();
  await ctx.win.locator('.menu').nth(1).locator('.menu-item', { hasText: /^Large$/ }).click();
  assert.ok(await until(async () => (await measure()).font > before.font));
  const after = await measure();
  assert.ok(Math.abs(after.font - before.font * 1.15) < 0.5, `${before.font} → ${after.font}`);
  assert.ok(after.row > before.row, 'rows grow with the text');
  await ctx.win.evaluate(() => window.explorer.invoke('settings:set', { fontSize: 'normal' }));
  assert.ok(await until(async () => (await measure()).font === before.font));
});

test('thumbnails come back after scrolling away and back', async () => {
  // 150 small PNG images: enough to scroll in Large icons.
  const pics = path.join(dir, 'pics');
  fs.mkdirSync(pics);
  const zlib = require('node:zlib');
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const makePng = (seed) => {
    const w = 32;
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(w, 4); ihdr[8] = 8; ihdr[9] = 2;
    const raw = Buffer.alloc((w * 3 + 1) * w);
    for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) raw.set([x * 8, y * 8, seed % 256], y * (w * 3 + 1) + 1 + x * 3);
    return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  };
  for (let i = 0; i < 150; i++) fs.writeFileSync(path.join(pics, `img${String(i).padStart(3, '0')}.png`), makePng(i * 7));
  await item('pics').dblclick();
  await ctx.win.keyboard.press('Control+Shift+Digit2'); // large icons
  const thumbsOnTop = () => ctx.win.evaluate(() => {
    const fv = document.querySelector('.page:not([hidden]) .fv');
    const top = fv.getBoundingClientRect().top + fv.clientHeight / 2;
    return [...fv.querySelectorAll('.fv-item')].filter((el) => el.getBoundingClientRect().top < top && el.querySelector('img.fi-thumb')).length;
  });
  const scroll = (to) => ctx.win.evaluate((to) => { const fv = document.querySelector('.page:not([hidden]) .fv'); fv.scrollTop = to === 'end' ? fv.scrollHeight : 0; }, to);
  assert.ok(await until(async () => (await thumbsOnTop()) >= 7, 20000), 'thumbnails shown at first');
  const before = await thumbsOnTop();
  await scroll('end');
  await ctx.win.waitForTimeout(800);
  await scroll(0);
  assert.ok(await until(async () => (await thumbsOnTop()) >= before, 5000), `thumbnails back after scrolling (${await thumbsOnTop()} / ${before})`);
  await ctx.win.keyboard.press('Control+Shift+Digit6');
  await ctx.win.keyboard.press('Alt+ArrowLeft');
});

test('folder icons keep their colour when a hidden icon comes first in the page', async () => {
  // Regression: the gradients were repeated (same id) in every icon, so a
  // hidden copy earlier in the document (background tab, closed list…) left
  // every folder colourless.
  await ctx.win.evaluate(() => {
    const d = document.createElement('div');
    d.id = 'hidden-icon-probe';
    d.style.display = 'none';
    d.append(document.querySelector('.page:not([hidden]) .fv-item .fi-icon svg').cloneNode(true));
    document.body.prepend(d);
  });
  try {
    const shot = await ctx.win.locator('.page:not([hidden]) .fv-item .fi-icon svg').first().screenshot();
    const yellow = await ctx.win.evaluate(async (b64) => {
      const img = new Image();
      img.src = URL.createObjectURL(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: 'image/png' }));
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width; c.height = img.height;
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0);
      const px = g.getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 0; i < px.length; i += 4) if (px[i] > 200 && px[i + 1] > 140 && px[i + 2] < 120) n++;
      return n;
    }, shot.toString('base64'));
    assert.ok(yellow > 20, `folder icon is yellow (${yellow} yellow pixels)`);
    assert.strictEqual(await ctx.win.evaluate(() => document.querySelectorAll('#fx-fb').length), 1, 'gradients defined once');
  } finally {
    await ctx.win.evaluate(() => document.getElementById('hidden-icon-probe')?.remove());
  }
});

test('no JavaScript errors', () => {
  assert.deepStrictEqual(ctx.errors, []);
});
