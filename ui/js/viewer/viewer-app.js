/**
 * The viewer window: title bar with the file name, previous / next in the
 * folder, open with the default application, show in folder, fullscreen.
 */
import { h, basename, dirname } from '../lib/dom.js';
import { call, on } from '../lib/api.js';
import { icon } from '../lib/icons.js';
import { fileIcon, setSpecialDirs, setIconSource } from '../lib/file-icons.js';
import { initI18n, t, formatSize } from '../lib/i18n.js';
import { initTheme } from '../lib/theme.js';
import { initTooltips, tipped } from '../lib/tooltip.js';
import { anyDialogOpen, toast } from '../lib/dialog.js';
import { createViewer } from './viewers.js';

class ViewerApp {
  constructor(init, info) {
    this.list = init.list && init.list.length ? init.list : [init.path];
    this.index = Math.max(0, this.list.indexOf(init.path));
    this.info = info;
    this.viewer = null;
    this.token = 0;
  }

  build() {
    const root = document.getElementById('viewer');
    const btn = (ic, label, fn) => { const b = tipped(h('button', { class: 'icon-btn' }, icon(ic, 16)), label); b.onclick = fn; return b; };
    this.titleIcon = h('span', { class: 'vw-icon' });
    this.titleText = h('span', { class: 'vw-name' });
    this.counter = h('span', { class: 'vw-counter' });
    this.prevBtn = btn('chevron_left', `${t('viewer.prev')} (←)`, () => this.go(-1));
    this.nextBtn = btn('chevron_right', `${t('viewer.next')} (→)`, () => this.go(1));
    this.maxBtn = h('button', { 'aria-label': t('win.maximize'), onclick: () => call('win:toggleMaximize') }, icon('maximize', 16));
    this.titlebar = h('div', { class: 'vw-titlebar' },
      this.titleIcon, this.titleText, this.counter,
      h('div', { class: 'vw-actions' },
        this.prevBtn, this.nextBtn,
        h('span', { class: 'vsep' }),
        btn('open', t('viewer.openDefault'), () => call('apps:openDefault', this.current())),
        btn('open_folder', t('viewer.showInFolder'), () => call('explorer:reveal', this.current())),
        btn('copy', t('action.copyPath'), () => call('clip:writeText', this.current())),
        btn('full_screen_maximize', `${t('media.fullscreen')} (F11)`, () => this.fullscreen())),
      h('div', { class: 'drag-space' }),
      h('div', { class: 'win-controls' },
        h('button', { 'aria-label': t('win.minimize'), onclick: () => call('win:minimize') }, icon('subtract', 16)),
        this.maxBtn,
        h('button', { class: 'close', 'aria-label': t('win.close'), onclick: () => call('win:close') }, icon('dismiss', 16))));
    this.titlebar.addEventListener('dblclick', (e) => { if (e.target === this.titlebar || e.target.classList.contains('drag-space')) call('win:toggleMaximize'); });
    this.stage = h('div', { class: 'vw-stage' });
    root.append(this.titlebar, this.stage);
    window.addEventListener('keydown', (e) => this.onKey(e));
    on('win:maximized', (m) => this.maxBtn.replaceChildren(icon(m ? 'square_multiple' : 'maximize', 16)));
    on('win:fullscreen', (f) => document.body.classList.toggle('fullscreen', f));
    document.addEventListener('contextmenu', (e) => { if (!e.target.closest('input, textarea')) e.preventDefault(); });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => e.preventDefault());
    // In fullscreen the title bar slides in when the pointer reaches the top.
    window.addEventListener('mousemove', (e) => document.body.classList.toggle('show-bar', e.clientY < 48));
  }

  current() { return this.list[this.index]; }

  async show(opts = {}) {
    const token = ++this.token;
    const p = this.current();
    let entry;
    try { entry = await call('fs:stat', p); } catch { entry = null; }
    if (token !== this.token) return;
    if (this.viewer) { this.viewer.dispose(); this.viewer = null; }
    if (!entry || entry.error) {
      this.stage.replaceChildren(h('div', { class: 'vw-error' }, icon('warning', 48), h('p', null, t('error.notFound', { path: p }))));
      return;
    }
    this.titleIcon.replaceChildren(fileIcon(entry, 16));
    this.titleText.textContent = entry.name;
    this.titleText.title = p;
    this.counter.textContent = this.list.length > 1 ? `${this.index + 1} / ${this.list.length}` : '';
    this.prevBtn.disabled = this.index <= 0;
    this.nextBtn.disabled = this.index >= this.list.length - 1;
    document.title = `${entry.name} — WExplorer`;
    call('win:setTitle', document.title);
    this.stage.replaceChildren(h('div', { class: 'vw-loading' }, h('div', { class: 'spinner' })));
    try {
      const v = await createViewer(entry, {
        compact: false,
        forceText: opts.forceText,
        onShowText: () => this.show({ forceText: true }),
        onFullscreen: () => this.fullscreen(),
      });
      if (token !== this.token) { v.dispose(); return; }
      this.viewer = v;
      this.stage.replaceChildren(v.el);
      document.body.dataset.kind = v.kind;
      v.focus();
    } catch (e) {
      this.stage.replaceChildren(h('div', { class: 'vw-error' }, icon('error_circle', 48), h('p', null, String(e.message || e))));
    }
  }

  go(d) {
    const i = this.index + d;
    if (i < 0 || i >= this.list.length) return;
    this.index = i;
    this.show();
  }

  fullscreen() { call('win:fullscreen'); }

  onKey(e) {
    if (anyDialogOpen()) return;
    const inInput = e.target.closest && e.target.closest('input, textarea');
    const kind = this.viewer && this.viewer.kind;
    // Arrow keys belong to the media player and the text viewer when focused there.
    const arrowsTaken = (kind === 'video' || kind === 'audio' || kind === 'text') && this.viewer.el.contains(document.activeElement);
    if (e.key === 'F11') { e.preventDefault(); this.fullscreen(); return; }
    if (e.key === 'Escape' && document.body.classList.contains('fullscreen')) { e.preventDefault(); call('win:fullscreen', false); return; }
    if ((e.ctrlKey && e.key.toLowerCase() === 'w') || (e.key === 'Escape' && !inInput && kind !== 'text')) { e.preventDefault(); call('win:close'); return; }
    if (inInput) return;
    // Full-screen video: every key is the player's, even if focus wandered.
    if ((kind === 'video' || kind === 'audio') && document.body.classList.contains('fullscreen') && !this.viewer.el.contains(document.activeElement)) {
      this.viewer.focus();
      this.viewer.onKey(e);
      return;
    }
    if ((e.key === 'ArrowLeft' && !arrowsTaken) || e.key === 'PageUp' && kind !== 'text' || (e.altKey && e.key === 'ArrowLeft')) { e.preventDefault(); this.go(-1); }
    else if ((e.key === 'ArrowRight' && !arrowsTaken) || e.key === 'PageDown' && kind !== 'text' || (e.altKey && e.key === 'ArrowRight')) { e.preventDefault(); this.go(1); }
    else if (e.key === 'Home' && kind === 'image') { e.preventDefault(); this.index = 0; this.show(); }
    else if (e.key === 'End' && kind === 'image') { e.preventDefault(); this.index = this.list.length - 1; this.show(); }
    else if (e.key === 'Enter' && e.ctrlKey) { e.preventDefault(); call('apps:openDefault', this.current()); }
    else if (e.key === 'Delete') { e.preventDefault(); this.trashCurrent(); }
  }

  async trashCurrent() {
    const p = this.current();
    const id = await call('ops:start', 'trash', { sources: [p] });
    const off = on('op:update', (s) => {
      if (s.id !== id || (s.state !== 'done' && s.state !== 'error')) return;
      off();
      if (s.errorCount) { toast({ kind: 'error', title: t('ops.failed', { n: 1 }) }); return; }
      toast({ title: t('viewer.trashed', { name: basename(p) }), timeout: 3000 });
      this.list.splice(this.index, 1);
      if (!this.list.length) { call('win:close'); return; }
      this.index = Math.min(this.index, this.list.length - 1);
      this.show();
    });
  }
}

async function boot() {
  const [info, settings, init] = await Promise.all([call('app:info'), call('settings:get'), call('viewer:init')]);
  await initI18n(info.language);
  await initTheme(settings);
  // A language change elsewhere: reload in place (the main process keeps what this window shows).
  on('settings:changed', (s) => { if (s.language !== settings.language) location.reload(); });
  setSpecialDirs(info.userDirs, info.home);
  setIconSource(settings.iconSource);
  initTooltips();
  if (!init) { document.body.textContent = 'No file'; return; }
  const app = new ViewerApp(init, info);
  window.__viewer = app;
  app.build();
  await app.show();
}

boot().catch((e) => { console.error(e); document.body.textContent = `Viewer failed: ${e && e.message}`; });

export { dirname, formatSize };
