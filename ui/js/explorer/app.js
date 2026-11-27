/**
 * The explorer window controller: tabs, navigation, command bar, status bar,
 * panes, keyboard shortcuts, and every action the menus trigger.
 */
import { h, basename, dirname, debounce, clamp, isInside } from '../lib/dom.js';
import { call, on, startDrag as nativeDrag, errorCode } from '../lib/api.js';
import { icon } from '../lib/icons.js';
import { setSpecialDirs, setIconSource } from '../lib/file-icons.js';
import { initI18n, t, formatSize, errorText, translateDom, LANGUAGES } from '../lib/i18n.js';
import { initTheme, FONT_SCALES, applySettings } from '../lib/theme.js';

const FONT_SIZES = Object.keys(FONT_SCALES);
import { showMenu, closeMenus, isMenuOpen } from '../lib/menu.js';
import { anyDialogOpen, toast, confirm } from '../lib/dialog.js';
import { initTooltips, tipped } from '../lib/tooltip.js';
import { store, initStore, subscribe, setSetting, refreshPlaces, networkOf } from './store.js';
import { createPage, parseLocation, locationLabel, locationIcon, searchLocation, folderLabel, HOME, COMPUTER, TRASH, NETWORK } from './pages.js';
import { connect as netConnect, connectDialog, unmount as volUnmount, eject as volEject, mountDevice, isRemoteUri, uriLabel } from './network.js';
import { MODES } from './file-view.js';
import { Sidebar } from './sidebar.js';
import { AddressBar } from './addressbar.js';
import { PreviewPane } from './preview-pane.js';
import { itemMenu, backgroundMenu, viewMenu, sortMenu, newMenu, moreMenu, tabMenu } from './menus.js';
import { initOperations, copyOrMove, trashPaths, deletePermanently, setClipboard, paste, extract, compress, undo as doUndo, canUndo, pushUndo } from './operations.js';
import { makeDropTarget as dndTarget } from './dnd.js';
import { showProperties, chooseApp } from './properties.js';
import { openSettings } from './settings-dialog.js';
import { hasViewer } from '../viewer/viewers.js';

const ZOOM_ORDER = ['details', 'list', 'small', 'tiles', 'medium', 'large', 'xl'];

class App {
  constructor() {
    this.tabs = [];
    this.active = null;
    this.nextTabId = 1;
  }

  // ── Build ────────────────────────────────────────────────────────────

  build() {
    const root = document.getElementById('app');
    this.tabStrip = h('div', { class: 'tabs', role: 'tablist' });
    this.newTabBtn = tipped(h('button', { class: 'icon-btn new-tab-btn', onclick: () => this.newTab() }, icon('add', 16)), `${t('tab.new')} (Ctrl+T)`);
    this.maxBtn = h('button', { 'aria-label': t('win.maximize'), onclick: () => call('win:toggleMaximize') }, icon('maximize', 16));
    const titlebar = h('div', { class: 'titlebar' }, this.tabStrip, this.newTabBtn, h('div', { class: 'drag-space' }),
      h('div', { class: 'win-controls' },
        h('button', { 'aria-label': t('win.minimize'), onclick: () => call('win:minimize') }, icon('subtract', 16)),
        this.maxBtn,
        h('button', { class: 'close', 'aria-label': t('win.close'), onclick: () => call('win:close') }, icon('dismiss', 16))));
    titlebar.addEventListener('dblclick', (e) => { if (e.target === titlebar || e.target.classList.contains('drag-space')) call('win:toggleMaximize'); });

    // Navigation bar
    const nb = (ic, label, fn) => { const b = tipped(h('button', { class: 'icon-btn' }, icon(ic, 16)), label); b.onclick = fn; return b; };
    this.backBtn = nb('arrow_left', `${t('nav.back')} (Alt+←)`, () => this.back());
    this.fwdBtn = nb('arrow_right', `${t('nav.forward')} (Alt+→)`, () => this.forward());
    this.upBtn = nb('arrow_up', `${t('nav.up')} (Alt+↑)`, () => this.up());
    this.refreshBtn = nb('arrow_clockwise', `${t('action.refresh')} (F5)`, () => this.refresh());
    this.backBtn.addEventListener('contextmenu', (e) => { e.preventDefault(); this.historyMenu(this.backBtn, -1); });
    this.fwdBtn.addEventListener('contextmenu', (e) => { e.preventDefault(); this.historyMenu(this.fwdBtn, 1); });
    this.address = new AddressBar(this);
    this.searchInput = h('input', { type: 'search', spellcheck: false, 'aria-label': t('search.label') });
    this.searchClear = h('button', { class: 'icon-btn', hidden: true, 'aria-label': t('search.clear'), onclick: () => this.clearSearch() }, icon('dismiss', 12));
    const searchbox = h('div', { class: 'searchbox' }, this.searchInput, this.searchClear, icon('search', 16));
    this.searchInput.addEventListener('keydown', (e) => this.onSearchKey(e));
    this.searchInput.addEventListener('input', () => { this.searchClear.hidden = !this.searchInput.value; this.liveSearch(); });
    this.liveSearch = debounce(() => this.runSearch(false), 600);
    const navbar = h('div', { class: 'navbar' }, this.backBtn, this.fwdBtn, this.upBtn, this.refreshBtn, h('span', { class: 'sep' }), this.address.el, h('span', { class: 'sep' }), searchbox);

    this.commandbar = h('div', { class: 'commandbar', role: 'toolbar', 'aria-label': t('cmd.toolbar') });
    new ResizeObserver(() => this.commandbar.classList.toggle('narrow', this.commandbar.clientWidth < 760)).observe(this.commandbar);

    // Body
    this.sidebar = new Sidebar(this);
    this.sidebar.el.style.width = `${store.settings.sidebarWidth}px`;
    this.pagesEl = h('div', { class: 'pages' });
    this.content = h('div', { class: 'content' }, this.pagesEl);
    this.preview = new PreviewPane(this);
    this.preview.setWidth(store.settings.previewWidth);
    this.previewSplit = h('div', { class: 'splitter' });
    const sideSplit = h('div', { class: 'splitter' });
    this.splitter(sideSplit, this.sidebar.el, 'sidebarWidth', 140, 480, 1);
    this.splitter(this.previewSplit, this.preview.el, 'previewWidth', 240, 900, -1);
    this.body = h('div', { class: 'body' }, this.sidebar.el, sideSplit, this.content, this.previewSplit, this.preview.el);

    // Status bar
    this.statusText = h('span');
    this.statusSel = h('span');
    this.statusDetailsBtn = tipped(h('button', { class: 'icon-btn', onclick: () => this.setViewMode('details') }, icon('table_simple', 16)), t('status.detailsView'));
    this.statusLargeBtn = tipped(h('button', { class: 'icon-btn', onclick: () => this.setViewMode('large') }, icon('grid', 16)), t('status.largeView'));
    const statusbar = h('div', { class: 'statusbar', role: 'status' }, this.statusText, h('span', { class: 'sb-sep' }), this.statusSel, h('span', { class: 'grow' }), this.statusDetailsBtn, this.statusLargeBtn);

    root.append(titlebar, h('div', { class: 'toolbar-layer' }, navbar, this.commandbar), this.body, statusbar);
    this.applyPreviewVisibility();
    initOperations(this.content);
    this.sidebar.render();
    this.bindGlobal();
  }

  splitter(el, pane, key, min, max, dir) {
    el.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const start = e.clientX;
      const w0 = pane.offsetWidth;
      el.classList.add('dragging');
      const move = (ev) => { pane.style.width = `${clamp(w0 + (ev.clientX - start) * dir, min, max)}px`; };
      const up = () => {
        el.classList.remove('dragging');
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
        setSetting({ [key]: pane.offsetWidth });
        this.page()?.onShow();
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    });
  }

  bindGlobal() {
    window.addEventListener('keydown', (e) => this.onKey(e));
    on('win:maximized', (m) => this.maxBtn.replaceChildren(icon(m ? 'square_multiple' : 'maximize', 16)));
    call('win:isMaximized').then((m) => this.maxBtn.replaceChildren(icon(m ? 'square_multiple' : 'maximize', 16)));
    on('explorer:open', ({ location, select }) => this.newTab(location, { select }));
    subscribe('settings', ({ prev, next }) => {
      if (prev.language !== next.language) { this.reloadForLanguage(); return; }
      if (prev.previewPane !== next.previewPane) this.applyPreviewVisibility();
      if (prev.compact !== next.compact || prev.fontSize !== next.fontSize) {
        // New sizes first (theme.js sets --font-scale and --row-h), then re-lay out the views.
        applySettings(next);
        for (const tab of this.tabs) if (tab.page.view) { tab.page.view.metrics = null; tab.page.view.header._sig = null; tab.page.view.refreshVisible(); }
        this.address.fit();
      }
      this.updateCommandBar();
    });
    subscribe('cut', () => { for (const tab of this.tabs) tab.page.view?.updateCutState(); });
    subscribe('undo', () => this.updateCommandBar());
    subscribe('trashCount', () => this.updateCommandBar());
    document.addEventListener('contextmenu', (e) => { if (!e.target.closest('input, textarea')) e.preventDefault(); });
    // Dropping files on an empty area must not navigate the window to them.
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => e.preventDefault());
    window.addEventListener('beforeunload', () => this.saveSession(true));
  }

  // ── Tabs ─────────────────────────────────────────────────────────────

  page() { return this.active ? this.active.page : null; }

  newTab(location, opts = {}) {
    location = location || store.settings.startLocation || HOME;
    const tab = { id: this.nextTabId++, history: [location], index: 0, location, page: null };
    tab.btn = this.tabButton(tab);
    const idx = this.active ? this.tabs.indexOf(this.active) + 1 : this.tabs.length;
    this.tabs.splice(idx, 0, tab);
    this.renderTabs();
    this.loadPage(tab, location, opts);
    if (opts.background) this.updateTabButton(tab);
    else this.activate(tab);
    this.saveSession();
    return tab;
  }

  tabButton(tab) {
    const btn = h('div', { class: 'tab', role: 'tab', tabindex: '-1', draggable: 'true' },
      h('span', { class: 'tab-icon' }), h('span', { class: 'tab-title' }),
      tipped(h('button', { class: 'icon-btn tab-close', onclick: (e) => { e.stopPropagation(); this.closeTab(tab); } }, icon('dismiss', 12)), `${t('tab.close')} (Ctrl+W)`));
    btn.addEventListener('mousedown', (e) => { if (e.button === 0 && !e.target.closest('.tab-close')) this.activate(tab); });
    btn.addEventListener('auxclick', (e) => { if (e.button === 1) { e.preventDefault(); this.closeTab(tab); } });
    btn.addEventListener('contextmenu', (e) => { e.preventDefault(); showMenu(tabMenu(this, tab), { x: e.clientX, y: e.clientY }); });
    // Reordering tabs (an HTML drag carrying our own type, not files).
    btn.addEventListener('dragstart', (e) => { e.dataTransfer.setData('application/x-explorer-tab', String(tab.id)); btn.classList.add('dragging'); });
    btn.addEventListener('dragend', () => btn.classList.remove('dragging'));
    btn.addEventListener('dragover', (e) => {
      if (e.dataTransfer.types.includes('application/x-explorer-tab')) { e.preventDefault(); return; }
      if (e.dataTransfer.types.includes('Files') && tab !== this.active) {
        clearTimeout(btn._hover);
        btn._hover = setTimeout(() => this.activate(tab), 700);
      }
    });
    btn.addEventListener('dragleave', () => clearTimeout(btn._hover));
    btn.addEventListener('drop', (e) => {
      clearTimeout(btn._hover);
      const id = Number(e.dataTransfer.getData('application/x-explorer-tab'));
      if (!id) return;
      e.preventDefault();
      const from = this.tabs.findIndex((x) => x.id === id);
      const to = this.tabs.indexOf(tab);
      if (from < 0 || from === to) return;
      const [moved] = this.tabs.splice(from, 1);
      this.tabs.splice(to, 0, moved);
      this.renderTabs();
      this.saveSession();
    });
    dndTarget(btn, () => (tab.page && tab.page.dir) || null, (paths, dir, effect) => this.dropFiles(paths, dir, effect), () => tab.page?.title());
    return btn;
  }

  renderTabs() {
    this.tabStrip.replaceChildren(...this.tabs.map((x) => x.btn));
    for (const tab of this.tabs) this.updateTabButton(tab);
  }

  updateTabButton(tab) {
    const title = tab.page ? tab.page.title() : locationLabel(tab.location);
    tab.btn.querySelector('.tab-icon').replaceChildren(locationIcon(tab.location, 16));
    tab.btn.querySelector('.tab-title').textContent = title;
    tab.btn.title = parseLocation(tab.location).kind === 'folder' ? tab.location : title;
    tab.btn.classList.toggle('active', tab === this.active);
    tab.btn.setAttribute('aria-selected', String(tab === this.active));
  }

  activate(tab) {
    if (this.active === tab) return;
    if (this.active) { this.active.page.el.hidden = true; this.active.page.onHide(); }
    this.active = tab;
    tab.page.el.hidden = false;
    tab.page.onShow();
    for (const x of this.tabs) this.updateTabButton(x);
    this.locationChanged();
    tab.page.focus();
  }

  closeTab(tab) {
    if (this.tabs.length === 1) { call('win:close'); return; }
    const i = this.tabs.indexOf(tab);
    this.tabs.splice(i, 1);
    tab.page.dispose();
    tab.page.el.remove();
    if (this.active === tab) { this.active = null; this.activate(this.tabs[Math.min(i, this.tabs.length - 1)]); }
    this.renderTabs();
    this.saveSession();
  }

  closeOtherTabs(tab) { for (const x of [...this.tabs]) if (x !== tab) this.closeTab(x); }
  closeTabsRight(tab) { const i = this.tabs.indexOf(tab); for (const x of this.tabs.slice(i + 1)) this.closeTab(x); }

  loadPage(tab, location, opts = {}) {
    if (tab.page) {
      tab.page.saveViewState && tab.page.saveViewState();
      tab.page.dispose();
      tab.page.el.remove();
    }
    tab.location = location;
    const page = createPage(this, tab, location, opts);
    tab.page = page;
    page.el.hidden = tab !== this.active;
    this.pagesEl.append(page.el);
    page.load().catch((e) => toast({ kind: 'error', title: errorText(errorCode(e), String(e.message || e)) }));
    return page;
  }

  saveSession = debounce((now) => {
    setSetting({ lastTabs: this.tabs.map((x) => x.location).filter((l) => !l.startsWith('explorer:search')).slice(0, 20) });
  }, 800);

  // ── Navigation ───────────────────────────────────────────────────────

  async navigate(location, opts = {}) {
    const tab = this.active;
    if (!tab) return;
    if (opts.newTab) { this.newTab(location, opts); return; }
    if (!location.startsWith('explorer:') && !(await call('fs:isDir', location))) {
      toast({ kind: 'error', title: t('error.notFound', { path: location }) });
      return;
    }
    if (location === tab.location && !opts.force) {
      if (opts.select) tab.page.view?.selectPaths([opts.select]);
      return;
    }
    const prev = tab.location;
    tab.history = tab.history.slice(0, tab.index + 1);
    tab.history.push(location);
    if (tab.history.length > 100) tab.history.shift();
    tab.index = tab.history.length - 1;
    // Going up selects the folder we came from, as in Windows.
    const select = opts.select || (!prev.startsWith('explorer:') && dirname(prev) === location ? prev : null);
    this.loadPage(tab, location, { select });
    tab.page.el.hidden = false;
    tab.page.onShow();
    this.updateTabButton(tab);
    this.locationChanged();
    if (!opts.keepFocus) tab.page.focus();
    this.saveSession();
  }

  openInNewTab(path) { this.newTab(path, { background: false }); }

  back() { this.goHistory(-1); }
  forward() { this.goHistory(1); }

  goHistory(delta) {
    const tab = this.active;
    const i = tab.index + delta;
    if (i < 0 || i >= tab.history.length) return;
    const prev = tab.location;
    tab.index = i;
    const loc = tab.history[i];
    const select = !prev.startsWith('explorer:') && dirname(prev) === loc ? prev : null;
    this.loadPage(tab, loc, { select });
    tab.page.el.hidden = false;
    tab.page.onShow();
    this.updateTabButton(tab);
    this.locationChanged();
    tab.page.focus();
  }

  historyMenu(anchor, dir) {
    const tab = this.active;
    const items = [];
    for (let i = tab.index + dir; i >= 0 && i < tab.history.length && items.length < 15; i += dir) {
      const loc = tab.history[i];
      const target = i;
      items.push({ label: locationLabel(loc), icon: locationIcon(loc, 16), action: () => this.goHistory(target - tab.index) });
    }
    if (items.length) showMenu(items, { anchor });
  }

  parentLocation() {
    const l = parseLocation(this.active.location);
    if (l.kind === 'folder') {
      if (l.path === '/') return COMPUTER;
      const net = networkOf(l.path);
      if (net && net.path === l.path) return NETWORK;
      if (l.path === store.info.home) return COMPUTER;
      if ((store.places?.volumes || []).some((v) => v.path === l.path && !v.root)) return COMPUTER;
      return dirname(l.path);
    }
    if (l.kind === 'search') return l.root;
    if (l.kind === 'computer' || l.kind === 'trash' || l.kind === 'network') return HOME;
    return null;
  }

  up() { const p = this.parentLocation(); if (p) this.navigate(p); }

  async navigateInput(text) {
    const s = text.trim();
    if (!s) return;
    const lower = s.toLowerCase();
    const aliases = { 'trash:': TRASH, 'trash:///': TRASH, 'recent:': HOME, 'computer:': COMPUTER, 'computer:///': COMPUTER };
    if (aliases[lower]) { this.navigate(aliases[lower]); return; }
    if (/^https?:\/\//.test(s)) { call('shell:openExternal', s); return; }
    if (isRemoteUri(s) || lower === 'network:' || lower === 'network:///') {
      if (isRemoteUri(s)) await this.openRemote(s); else this.navigate(NETWORK);
      return;
    }
    const cwd = this.page()?.dir || store.info.home;
    const r = await call('fs:resolve', s, cwd);
    if (!r || !r.exists) { toast({ kind: 'error', title: t('error.notFound', { path: s }) }); return; }
    if (r.isDir) this.navigate(r.path);
    else {
      await this.navigate(dirname(r.path), { select: r.path });
      const entry = await call('fs:stat', r.path);
      this.openEntries([entry]);
    }
  }

  focusContent() { this.page()?.focus(); }

  locationChanged() {
    const tab = this.active;
    this.address.set(tab.location);
    this.sidebar.setCurrent(tab.location);
    const l = parseLocation(tab.location);
    this.backBtn.disabled = tab.index <= 0;
    this.fwdBtn.disabled = tab.index >= tab.history.length - 1;
    this.upBtn.disabled = !this.parentLocation();
    const where = l.kind === 'search' ? folderLabel(l.root) : l.kind === 'folder' ? folderLabel(l.path) : locationLabel(tab.location);
    this.searchInput.placeholder = t('search.placeholder', { where });
    if (l.kind === 'search') { if (document.activeElement !== this.searchInput) this.searchInput.value = l.q; }
    else this.searchInput.value = '';
    this.searchClear.hidden = !this.searchInput.value;
    call('win:setTitle', `${tab.page.title()} — WExplorer`);
    this.updateCommandBar();
    this.updateStatus();
    if (store.settings.previewPane) this.preview.update();
  }

  // ── Search ───────────────────────────────────────────────────────────

  searchRoot() {
    const l = parseLocation(this.active.location);
    if (l.kind === 'search') return l.root;
    if (l.kind === 'folder') return l.path;
    return store.info.home;
  }

  runSearch(focusResults) {
    const q = this.searchInput.value.trim();
    const l = parseLocation(this.active.location);
    if (!q) { if (l.kind === 'search') this.navigate(l.root, { keepFocus: true }); return; }
    if (l.kind === 'search' && l.q === q) { if (focusResults) this.page().focus(); return; }
    const loc = searchLocation(this.searchRoot(), q);
    if (l.kind === 'search') {
      // Refine in place rather than stacking one history entry per keystroke.
      const tab = this.active;
      tab.history[tab.index] = loc;
      this.loadPage(tab, loc);
      tab.page.el.hidden = false;
      tab.page.onShow();
      this.updateTabButton(tab);
      this.locationChanged();
    } else {
      this.navigate(loc, { keepFocus: true });
    }
    if (focusResults) this.page().focus();
  }

  onSearchKey(e) {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); this.liveSearch.cancel(); this.runSearch(true); }
    else if (e.key === 'Escape') { e.preventDefault(); this.clearSearch(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); this.page()?.focus(); }
  }

  clearSearch() {
    this.searchInput.value = '';
    this.searchClear.hidden = true;
    this.liveSearch.cancel();
    const l = parseLocation(this.active.location);
    if (l.kind === 'search') this.navigate(l.root);
    else this.page()?.focus();
  }

  // ── Page callbacks ───────────────────────────────────────────────────

  pageLoaded(page) {
    if (page !== this.page()) { const tab = this.tabs.find((x) => x.page === page); if (tab) this.updateTabButton(tab); return; }
    this.updateTabButton(this.active);
    this.updateStatus();
    this.updateCommandBar();
  }

  selectionChanged(page) {
    if (page !== this.page()) return;
    this.updateStatus();
    this.updateCommandBar();
    if (store.settings.previewPane) this.preview.update();
  }

  selection() { return this.page() ? this.page().selection() : []; }

  // ── Status & command bars ────────────────────────────────────────────

  updateStatus() {
    const page = this.page();
    if (!page) return;
    const v = page.view;
    const count = v ? v.items.length : 0;
    let text = v ? t('status.items', { n: count }) : '';
    if (page.query !== undefined) text = page.done ? t('search.found', { n: count }) + (page.truncated ? ` (${t('search.truncated')})` : '') : t('search.searchingN', { n: count });
    this.statusText.textContent = text;
    const sel = page.selection();
    const files = sel.filter((e) => e.kind !== 'dir');
    const size = files.reduce((s, e) => s + (e.size || 0), 0);
    this.statusSel.textContent = sel.length ? t('status.selected', { n: sel.length }) + (files.length ? `  ${formatSize(size)}` : '') : '';
    this.statusSel.previousSibling.hidden = !sel.length;
    const mode = v ? v.mode : null;
    this.statusDetailsBtn.classList.toggle('active', mode === 'details');
    this.statusLargeBtn.classList.toggle('active', mode === 'large');
    this.statusDetailsBtn.disabled = this.statusLargeBtn.disabled = !v;
  }

  updateCommandBar = debounce(() => this.renderCommandBar(), 16);

  renderCommandBar() {
    const page = this.page();
    if (!page) return;
    const sel = page.selection();
    const dir = page.dir;
    const real = sel.length > 0 && sel.every((e) => e.path && e.path.startsWith('/') && !e.volume);
    const btn = (ic, label, fn, { disabled = false, text = null, chevron = false, cls = '' } = {}) => {
      const b = h('button', { class: ['icon-btn', cls], disabled }, icon(ic, 20), text ? h('span', { class: 'lbl' }, text) : null, chevron ? h('span', { class: 'chev' }, icon('chevron_down', 12)) : null);
      tipped(b, label);
      b.onclick = () => fn(b);
      return b;
    };
    const items = [];
    if (page.isTrash) {
      items.push(
        btn('delete', t('trash.emptyTrash'), () => this.emptyTrash(), { text: t('trash.emptyTrash'), disabled: !store.trashCount }),
        h('span', { class: 'vsep' }),
        btn('arrow_undo', t('trash.restoreSelected'), () => this.restoreFromTrash(sel), { text: t('trash.restoreSelected'), disabled: !sel.length }),
        btn('arrow_reset', t('trash.restoreAll'), () => this.restoreAll(), { text: t('trash.restoreAll'), disabled: !store.trashCount }),
        h('span', { class: 'vsep' }),
        btn('delete_dismiss', t('action.deletePermanently'), () => this.purgeFromTrash(sel), { disabled: !sel.length }),
      );
    } else {
      items.push(
        btn('add', t('new.title'), (b) => newMenu(this).then((m) => showMenu(m, { anchor: b })), { text: t('new.title'), chevron: true, disabled: !dir, cls: 'cb-new' }),
        h('span', { class: 'vsep' }),
        btn('cut', `${t('action.cut')} (Ctrl+X)`, () => this.cut(), { disabled: !real }),
        btn('copy', `${t('action.copy')} (Ctrl+C)`, () => this.copy(), { disabled: !sel.length }),
        btn('clipboard_paste', `${t('action.paste')} (Ctrl+V)`, () => this.paste(), { disabled: !dir }),
        btn('rename', `${t('action.rename')} (F2)`, () => this.rename(), { disabled: !(sel.length === 1 && real) || !page.view }),
        btn('delete', `${t('action.delete')} (${t('key.delete')})`, () => this.deleteSelection(false), { disabled: !real }),
      );
    }
    items.push(h('span', { class: 'vsep' }),
      btn('arrow_sort', t('sort.title'), (b) => showMenu(sortMenu(this), { anchor: b }), { text: t('sort.title'), chevron: true, disabled: !page.view }),
      btn('grid', t('view.title'), (b) => showMenu(viewMenu(this), { anchor: b }), { text: t('view.title'), chevron: true }));
    const archives = sel.length && sel.every((e) => e.kind === 'file' && e.category === 'archive');
    if (archives && real) {
      items.push(h('span', { class: 'vsep' }), btn('archive', t('archive.extractAll'), () => this.extractTo(sel.map((e) => e.path)), { text: t('archive.extractAll') }));
    }
    items.push(btn('more_horizontal', t('cmd.more'), (b) => showMenu(moreMenu(this), { anchor: b })));
    items.push(h('span', { class: 'spacer' }));
    const det = btn('panel_right', `${t('view.detailsPane')} (Alt+P)`, () => this.togglePreview(), { text: t('cmd.details') });
    det.classList.toggle('active', !!store.settings.previewPane);
    items.push(det);
    const prefs = btn('settings', t('prefs.title'), (b) => this.prefsMenu(b));
    prefs.classList.add('cb-prefs');
    items.push(prefs);
    this.commandbar.replaceChildren(...items);
  }

  // ── Views ────────────────────────────────────────────────────────────

  setViewMode(mode) {
    const page = this.page();
    if (!page || !page.view || !MODES.includes(mode)) return;
    page.view.setMode(mode);
    page.saveViewState && page.saveViewState();
    this.updateStatus();
  }

  zoomView(d) {
    const page = this.page();
    if (!page || !page.view) return;
    const i = ZOOM_ORDER.indexOf(page.view.mode);
    this.setViewMode(ZOOM_ORDER[clamp(i + d, 0, ZOOM_ORDER.length - 1)]);
  }

  sortBy(key, dir) {
    const page = this.page();
    if (!page || !page.view) return;
    const v = page.view;
    if (dir === undefined) dir = v.sort.key === key ? -v.sort.dir : key === 'mtime' || key === 'size' || key === 'deletedAt' ? -1 : 1;
    if (page.query !== undefined) v.keepOrder = false;
    v.setSort(key, dir);
    page.saveViewState && page.saveViewState();
  }

  togglePreview() { setSetting({ previewPane: !store.settings.previewPane }); }

  applyPreviewVisibility() {
    const on = !!store.settings.previewPane;
    this.preview.el.hidden = !on;
    this.previewSplit.hidden = !on;
    if (on) this.preview.update(); else this.preview.dispose();
    requestAnimationFrame(() => this.page()?.onShow());
  }

  // ── Opening ──────────────────────────────────────────────────────────

  async openEntries(entries, e = {}) {
    const page = this.page();
    if (page && page.isTrash) { this.properties(entries); return; }
    const dirs = entries.filter((x) => x.kind === 'dir');
    const files = entries.filter((x) => x.kind !== 'dir');
    if (dirs.length) {
      if (e.newTab || e.ctrlKey || dirs.length > 1) dirs.forEach((d) => this.newTab(d.path));
      else if (!files.length) { this.navigate(dirs[0].path); return; }
    }
    for (const f of files.slice(0, 20)) {
      if (store.settings.doubleClick === 'viewer' && hasViewer(f)) {
        this.openInViewer(f, files.length > 1 ? files : null);
        if (files.length > 1) break;
      } else {
        try { await call('apps:openDefault', f.path); } catch (err) {
          if (hasViewer(f) || f.category === 'binary') this.openInViewer(f);
          else this.chooseApp(f);
        }
      }
    }
  }

  openInViewer(entry, list) {
    const page = this.page();
    let paths;
    if (list && list.length > 1) paths = list.map((x) => x.path);
    else if (page && page.view) paths = page.view.items.filter((x) => x.kind === 'file' && hasViewer(x)).map((x) => x.path);
    else paths = [entry.path];
    if (!paths.includes(entry.path)) paths.unshift(entry.path);
    call('viewer:open', entry.path, paths);
  }

  quickLook() {
    const v = this.page()?.view;
    const e = v && (v.focusedEntry() || v.selectedEntries()[0]);
    if (e && e.kind === 'file') this.openInViewer(e);
    else if (e && e.kind === 'dir') this.navigate(e.path);
  }

  async chooseApp(entry) { await chooseApp(entry); }

  // ── Context menu ─────────────────────────────────────────────────────

  async contextMenu(e, onItem, override) {
    const at = { x: e.clientX, y: e.clientY };
    const items = onItem ? await itemMenu(this, override || this.selection()) : await backgroundMenu(this);
    this.menuOverride = override || null;
    await showMenu(items, at, { keyboard: e.detail === 0 });
    this.menuOverride = null;
  }

  // Actions read the menu's own target when it came from a non-list page.
  targets() { return this.menuOverride || this.selection(); }

  // ── File actions ─────────────────────────────────────────────────────

  realTargets() { return this.targets().filter((e) => e.path && e.path.startsWith('/') && !e.trashed); }

  async cut() { const p = this.realTargets().map((e) => e.path); if (p.length) await setClipboard(p, 'cut'); }
  async copy() { const p = this.realTargets().map((e) => e.path); if (p.length) await setClipboard(p, 'copy'); }

  async paste(dir) {
    dir = dir || this.page()?.dir;
    if (!dir) return;
    const s = await paste(dir);
    if (s && s.result) {
      const created = [...s.result.created, ...s.result.moved.map((m) => m.to)].filter((p) => dirname(p) === dir);
      if (created.length && this.page()?.dir === dir) setTimeout(() => this.page().view?.selectPaths(created), 300);
    }
  }

  async copyPath() {
    const sel = this.realTargets();
    const text = sel.length ? sel.map((e) => e.path).join('\n') : this.page()?.dir;
    if (text) await call('clip:writeText', text);
  }

  rename() {
    const page = this.page();
    const sel = this.targets();
    if (sel.length !== 1 || !page) return;
    if (page.view && page.view.index.has(sel[0].path)) page.view.beginRename(sel[0].path);
    else this.properties(sel);
  }

  async renameEntry(entry, name) {
    if (name.includes('/')) { toast({ kind: 'error', title: t('error.EINVALNAME') }); return null; }
    const [, oldExt] = splitExt(entry.name);
    const [, newExt] = splitExt(name);
    if (entry.kind !== 'dir' && oldExt.toLowerCase() !== newExt.toLowerCase() && store.settings.showExtensions) {
      const ok = await confirm({ title: t('rename.extTitle'), message: t('rename.extMessage'), ok: t('common.yes'), cancel: t('common.no') });
      if (!ok) return null;
    }
    let finalName = name;
    if (!store.settings.showExtensions && entry.kind !== 'dir' && oldExt && !name.endsWith(oldExt)) finalName = name + oldExt;
    try {
      const to = await call('fs:rename', entry.path, finalName);
      pushUndo({ type: 'rename', from: entry.path, to });
      const page = this.page();
      if (page && page.refresh && page.dir === dirname(to)) { await page.refresh(); page.view?.selectPaths([to]); }
      return to;
    } catch (e) {
      toast({ kind: 'error', title: t('rename.failed'), text: errorText(errorCode(e), String(e.message)) });
      return null;
    }
  }

  async deleteSelection(permanent) {
    const page = this.page();
    if (page && page.isTrash) { this.purgeFromTrash(this.selection()); return; }
    const paths = this.realTargets().map((e) => e.path);
    if (!paths.length) return;
    if (permanent) await deletePermanently(paths); else await trashPaths(paths);
  }

  async newFolder() {
    const page = this.page();
    if (!page || !page.dir) return;
    try {
      const p = await call('fs:mkdir', page.dir, t('new.folderName'));
      pushUndo({ type: 'new', created: [p] });
      await page.refresh();
      page.view.beginRename(p);
    } catch (e) { toast({ kind: 'error', title: t('new.failed'), text: errorText(errorCode(e), e.message) }); }
  }

  async newFile(name, template) {
    const page = this.page();
    if (!page || !page.dir) return;
    try {
      const p = await call('fs:newFile', page.dir, name, template || null);
      pushUndo({ type: 'new', created: [p] });
      await page.refresh();
      page.view.beginRename(p);
    } catch (e) { toast({ kind: 'error', title: t('new.failed'), text: errorText(errorCode(e), e.message) }); }
  }

  async properties(sel) {
    const page = this.page();
    let entries = sel || this.targets();
    if (!entries.length) {
      if (!page || !page.dir) return;
      entries = [{ kind: 'dir', path: page.dir, name: basename(page.dir) }];
    }
    entries = entries.filter((e) => e.path && e.path.startsWith('/'));
    if (entries.length) await showProperties(this, entries);
  }

  async extract(paths, destDir) {
    const s = await extract(paths, destDir);
    const page = this.page();
    if (s && s.result && s.result.created.length && page?.dir === dirname(s.result.created[0])) setTimeout(() => page.view?.selectPaths(s.result.created), 300);
  }

  async extractTo(paths) {
    const dest = await call('dialog:chooseFolder', { title: t('archive.extractTo'), defaultPath: dirname(paths[0]), buttonLabel: t('archive.extract') });
    if (dest) await this.extract(paths, dest);
  }

  async compress(paths, format) {
    const s = await compress(paths, format);
    const page = this.page();
    if (s && s.result && s.result.created.length && page?.dir === dirname(s.result.created[0])) {
      setTimeout(() => { page.view?.selectPaths(s.result.created); }, 300);
    }
  }

  async restoreFromTrash(sel) {
    if (!sel.length) return;
    try { await call('trash:restore', sel); } catch (e) { toast({ kind: 'error', title: errorText(errorCode(e), e.message) }); }
    this.page()?.refresh();
  }

  async restoreAll() {
    const items = await call('trash:list');
    if (!items.length) return;
    const ok = await confirm({ title: t('trash.restoreAll'), message: t('trash.restoreAllConfirm', { n: items.length }) });
    if (ok) await this.restoreFromTrash(items);
  }

  async purgeFromTrash(sel) {
    if (!sel.length) return;
    const ok = await confirm({
      title: t('delete.permTitle'),
      message: sel.length === 1 ? t('delete.permOne', { name: sel[0].name }) : t('delete.permMany', { n: sel.length }),
      ok: t('common.yes'), cancel: t('common.no'),
    });
    if (!ok) return;
    await call('trash:purge', sel);
    this.page()?.refresh();
  }

  async emptyTrash() {
    const n = await call('trash:count');
    if (!n) return;
    const ok = await confirm({ title: t('trash.emptyTrash'), message: t('trash.emptyConfirm', { n }), ok: t('common.yes'), cancel: t('common.no') });
    if (!ok) return;
    await call('trash:empty');
    if (this.page()?.isTrash) this.page().refresh();
  }

  async undo() { await doUndo(); }

  // ── Network locations and drives ─────────────────────────────────────

  async connectToServer() {
    const uri = await connectDialog();
    if (uri) await this.openRemote(uri);
  }

  /** Mount (if needed) and open a remote location. */
  async openRemote(uri, { newTab = false } = {}) {
    const p = await netConnect(uri);
    if (p) this.navigate(p, { newTab });
  }

  /** Open a This PC / sidebar place: a mounted path, a plugged but unmounted volume. */
  async openPlace(entry) {
    if (entry.unmounted) {
      const p = await mountDevice(entry.unmounted.device, entry.name);
      if (p) this.navigate(p);
      return;
    }
    if (entry.path) this.navigate(entry.path);
  }

  /** Tabs showing something inside `path` move to This PC before it goes away. */
  async leaveLocation(path) {
    for (const tab of this.tabs) {
      const l = parseLocation(tab.location);
      const where = l.kind === 'folder' ? l.path : l.kind === 'search' ? l.root : null;
      if (where && (where === path || where.startsWith(path + '/'))) {
        const target = networkOf(path) ? NETWORK : COMPUTER;
        if (tab === this.active) await this.navigate(target);
        else { tab.history.push(target); tab.index = tab.history.length - 1; this.loadPage(tab, target); this.updateTabButton(tab); }
      }
    }
    // Let watchers and open files close before unmounting.
    await new Promise((r) => setTimeout(r, 250));
  }

  async ejectEntry(e) {
    const label = e.name || (e.volume && e.volume.label) || (e.network && e.network.label);
    if (e.network) await volUnmount(this, e.path, label);
    else if (e.volume && e.volume.canEject) await volEject(this, e.path, label);
    else if (await volUnmount(this, e.path, label) && e.volume && e.volume.removable) {
      toast({ title: t('vol.safeToRemove', { name: label }), timeout: 6000 });
    }
  }

  async unmountEntry(e) { await volUnmount(this, e.path, e.name); }

  remoteBookmarkMenu(ev, q) {
    showMenu([
      { label: t('action.open'), icon: 'open', action: () => this.openRemote(q.uri) },
      { label: t('action.openNewTab'), icon: 'tab_add', action: () => this.openRemote(q.uri, { newTab: true }) },
      { label: t('net.copyAddress'), icon: 'link', action: () => call('clip:writeText', q.uri) },
      { separator: true },
      { label: t('action.unpin'), icon: 'pin_off', action: () => call('places:unpinUri', q.uri) },
    ], { x: ev.clientX, y: ev.clientY });
  }

  recentServerMenu(ev, uri) {
    showMenu([
      { label: t('net.connect'), icon: 'plug_connected', action: () => this.openRemote(uri) },
      { label: t('net.copyAddress'), icon: 'link', action: () => call('clip:writeText', uri) },
      { separator: true },
      { label: t('net.forgetServer'), icon: 'dismiss', action: () => { call('net:forget', uri); setSetting({ recentServers: store.settings.recentServers.filter((x) => x !== uri) }); } },
    ], { x: ev.clientX, y: ev.clientY });
  }

  refresh() { this.page()?.refresh(); refreshPlaces(); }
  refreshPlaces() { return refreshPlaces(); }
  openSettings() { return openSettings(); }

  /** The gear's flyout: the everyday preferences, one click away. */
  prefsMenu(anchor) {
    const s = store.settings;
    const builtIn = ['system', 'light', 'dark'];
    showMenu([
      { header: t('prefs.title') },
      { label: t('settings.theme'), icon: 'paint_brush', submenu: () => [
        { label: t('prefs.themeSystem'), checked: s.theme === 'system' || !builtIn.includes(s.theme) && !String(s.theme).startsWith('user:'), action: () => setSetting({ theme: 'system' }) },
        { separator: true },
        { label: t('settings.themeLight'), checked: s.theme === 'light', action: () => setSetting({ theme: 'light' }) },
        { label: t('settings.themeDark'), checked: s.theme === 'dark', action: () => setSetting({ theme: 'dark' }) },
      ] },
      { label: t('settings.fontSize'), icon: 'text_font_size', submenu: () => FONT_SIZES.map((k) => ({
        label: t(`fontSize.${k}`), checked: (s.fontSize || 'normal') === k, action: () => setSetting({ fontSize: k }),
      })) },
      { label: t('settings.language'), icon: 'local_language', submenu: () => [
        { label: t('settings.langSystem'), checked: !LANGUAGES.some((l) => l.code === s.language), action: () => setSetting({ language: 'system' }) },
        { separator: true },
        ...LANGUAGES.map((l) => ({ label: l.name, checked: s.language === l.code, action: () => setSetting({ language: l.code }) })),
      ] },
      { label: t('settings.doubleClick'), icon: 'open', submenu: () => [
        { label: t('settings.dcViewer'), checked: s.doubleClick !== 'default', action: () => setSetting({ doubleClick: 'viewer' }) },
        { label: t('settings.dcDefault'), checked: s.doubleClick === 'default', action: () => setSetting({ doubleClick: 'default' }) },
      ] },
      { separator: true },
      { label: t('prefs.more'), icon: 'settings', shortcut: 'Ctrl+,', action: () => this.openSettings() },
    ], { anchor }, { alignRight: true });
  }

  /** Reload in another language without losing the tabs. */
  reloadForLanguage() {
    try {
      sessionStorage.setItem('explorer.tabs', JSON.stringify({
        tabs: this.tabs.map((x) => x.location),
        active: this.tabs.indexOf(this.active),
      }));
    } catch {}
    // Let the settings:set message leave before the page unloads.
    setTimeout(() => location.reload(), 80);
  }

  // ── Drag and drop ────────────────────────────────────────────────────

  startDrag(paths) { nativeDrag(paths); }

  makeDropTarget(el, getDir, getName) {
    dndTarget(el, getDir, (paths, dir, effect) => this.dropFiles(paths, dir, effect), getName);
  }

  async dropFiles(paths, dir, effect) {
    if (dir === TRASH) { await trashPaths(paths); return; }
    if (!dir || dir.startsWith('explorer:')) return;
    paths = paths.filter((p) => p !== dir && !isInside(dir, p));
    if (!paths.length) return;
    const s = await copyOrMove(effect, paths, dir);
    const page = this.page();
    if (s && s.result && page?.dir === dir) {
      const created = [...s.result.created, ...s.result.moved.map((m) => m.to)];
      setTimeout(() => page.view?.selectPaths(created), 300);
    }
  }

  // ── Keyboard ─────────────────────────────────────────────────────────

  onKey(e) {
    if (anyDialogOpen() || isMenuOpen()) return;
    const inInput = e.target.closest && e.target.closest('input, textarea, select');
    const k = e.key;
    const lower = k.length === 1 ? k.toLowerCase() : k;
    const ctrl = e.ctrlKey || e.metaKey;
    const page = this.page();
    const v = page && page.view;
    const run = (fn) => { e.preventDefault(); e.stopPropagation(); fn(); };

    // Window-wide, even in inputs
    if (ctrl && !e.shiftKey && lower === 't') return run(() => this.newTab());
    if (ctrl && lower === 'w') return run(() => this.closeTab(this.active));
    if (ctrl && k === 'Tab') return run(() => this.cycleTab(e.shiftKey ? -1 : 1));
    if (ctrl && k === 'PageDown') return run(() => this.cycleTab(1));
    if (ctrl && k === 'PageUp') return run(() => this.cycleTab(-1));
    if (ctrl && !e.shiftKey && /^[1-9]$/.test(k)) return run(() => { const tab = k === '9' ? this.tabs[this.tabs.length - 1] : this.tabs[Number(k) - 1]; tab && this.activate(tab); });
    if (ctrl && !e.shiftKey && lower === 'n') return run(() => call('win:new', this.active.location));
    if ((ctrl && lower === 'l') || (e.altKey && lower === 'd') || k === 'F4') return run(() => this.address.edit());
    if ((ctrl && (lower === 'f' || lower === 'e')) || k === 'F3') return run(() => { this.searchInput.focus(); this.searchInput.select(); });
    if (k === 'F5' || (ctrl && lower === 'r')) return run(() => this.refresh());
    if (e.altKey && k === 'ArrowLeft') return run(() => this.back());
    if (e.altKey && k === 'ArrowRight') return run(() => this.forward());
    if (e.altKey && k === 'ArrowUp') return run(() => this.up());
    if (e.altKey && lower === 'p') return run(() => this.togglePreview());
    if (ctrl && k === ',') return run(() => this.openSettings());
    if (k === 'BrowserBack') return run(() => this.back());
    if (k === 'BrowserForward') return run(() => this.forward());
    if (k === 'F6') return run(() => this.cycleFocus(e.shiftKey ? -1 : 1));
    if (inInput) return;

    if (k === 'Backspace') return run(() => this.back());
    if (ctrl && e.shiftKey && lower === 'n') return run(() => this.newFolder());
    if (ctrl && e.shiftKey && lower === 'c') return run(() => this.copyPath());
    if (ctrl && e.shiftKey && /^Digit[1-7]$/.test(e.code)) return run(() => this.setViewMode(['xl', 'large', 'medium', 'small', 'list', 'details', 'tiles'][Number(e.code.slice(5)) - 1]));
    if (ctrl && (k === '+' || k === '=')) return run(() => this.zoomView(1));
    if (ctrl && k === '-') return run(() => this.zoomView(-1));
    if (ctrl && lower === 'h') return run(() => setSetting({ showHidden: !store.settings.showHidden }));
    if (ctrl && lower === 'z') return run(() => this.undo());
    if (ctrl && lower === 'a' && v) return run(() => v.selectAll());
    if (ctrl && lower === 'c' && !e.shiftKey) return run(() => this.copy());
    if (ctrl && lower === 'x') return run(() => this.cut());
    if (ctrl && lower === 'v') return run(() => this.paste());
    if (k === 'F2') return run(() => this.rename());
    if (k === 'Delete') return run(() => this.deleteSelection(e.shiftKey));
    if (e.altKey && k === 'Enter') return run(() => this.properties());
    if (k === 'ContextMenu' || (e.shiftKey && k === 'F10')) {
      return run(() => {
        const sel = this.selection();
        const el = v && sel.length && v.rendered.get(sel[0].path);
        const r = el ? el.getBoundingClientRect() : (v ? v.el.getBoundingClientRect() : this.content.getBoundingClientRect());
        this.contextMenu({ clientX: r.left + 24, clientY: r.top + (el ? r.height : 24), detail: 0 }, sel.length > 0);
      });
    }
    if (k === 'Escape') closeMenus();
  }

  cycleTab(d) {
    const i = this.tabs.indexOf(this.active);
    this.activate(this.tabs[(i + d + this.tabs.length) % this.tabs.length]);
  }

  cycleFocus(d) {
    const targets = [() => this.address.edit(), () => this.sidebar.focus(), () => this.page()?.focus(), () => this.searchInput.focus()];
    this.focusIdx = ((this.focusIdx ?? 2) + d + targets.length) % targets.length;
    targets[this.focusIdx]();
  }
}

function splitExt(name) {
  const m = name.match(/^(.+?)(\.tar\.(?:gz|bz2|xz|zst))$/i) || name.match(/^(.+)(\.[^.]+)$/);
  return m ? [m[1], m[2]] : [name, ''];
}

// ── Boot ───────────────────────────────────────────────────────────────

async function boot() {
  await initStore();
  await initI18n(store.info.language);
  translateDom();
  await initTheme(store.settings);
  setSpecialDirs(store.info.userDirs, store.info.home);
  setIconSource(store.settings.iconSource);
  initTooltips();
  const app = new App();
  window.__app = app;
  app.build();
  const q = new URLSearchParams(location.search);
  let tabs = null;
  try { tabs = q.get('tabs') ? JSON.parse(q.get('tabs')) : null; } catch {}
  // After a language change, the window comes back with the tabs it had.
  let reloaded = null;
  try { reloaded = JSON.parse(sessionStorage.getItem('explorer.tabs') || 'null'); sessionStorage.removeItem('explorer.tabs'); } catch {}
  if (reloaded && reloaded.tabs && reloaded.tabs.length) {
    for (const loc of reloaded.tabs) app.newTab(loc);
    app.activate(app.tabs[Math.max(0, Math.min(reloaded.active, app.tabs.length - 1))]);
  } else if (q.get('location')) app.newTab(q.get('location'), { select: q.get('select') || null });
  else if (tabs && tabs.length) {
    for (const loc of tabs) app.newTab(loc);
    app.activate(app.tabs[0]);
  } else app.newTab(store.settings.startLocation || HOME);
  document.body.classList.add('ready');
}

boot().catch((e) => {
  console.error(e);
  document.body.textContent = `WExplorer failed to start: ${e && e.message}`;
});

export { canUndo };
