/**
 * What a tab can show. Every page exposes the same small surface to the
 * window: el, location, dir (the folder new items go to, or null), view (a
 * FileView or null), selection(), title(), refresh(), dispose().
 */
import { h, basename, dirname, isInside, debounce } from '../lib/dom.js';
import { call, on, errorCode } from '../lib/api.js';
import { icon } from '../lib/icons.js';
import { folderIcon, placeIcon, fileIcon, driveIcon, specialKind } from '../lib/file-icons.js';
import { t, formatSize, errorText } from '../lib/i18n.js';
import { FileView } from './file-view.js';
import { store, setSetting, subscribe, networkOf } from './store.js';
import { NETWORK, uriLabel } from './network.js';

export const HOME = 'explorer:home';
export const COMPUTER = 'explorer:computer';
export const TRASH = 'explorer:trash';

export function searchLocation(root, q) {
  return `explorer:search?${new URLSearchParams({ root, q })}`;
}

export { NETWORK };

export function parseLocation(loc) {
  if (loc === HOME || loc === COMPUTER || loc === TRASH || loc === NETWORK) return { kind: loc.slice(9) };
  if (loc.startsWith('explorer:search?')) {
    const p = new URLSearchParams(loc.slice('explorer:search?'.length));
    return { kind: 'search', root: p.get('root') || store.info.home, q: p.get('q') || '' };
  }
  return { kind: 'folder', path: loc };
}

export function locationLabel(loc) {
  const l = parseLocation(loc);
  if (l.kind === 'home') return t('nav.home');
  if (l.kind === 'computer') return t('nav.computer');
  if (l.kind === 'trash') return t('nav.trash');
  if (l.kind === 'network') return t('nav.network');
  if (l.kind === 'search') return t('search.resultsIn', { q: l.q, where: folderLabel(l.root) });
  return folderLabel(l.path);
}

export function folderLabel(p) {
  if (p === store.info.home) return t('nav.homeFolder');
  if (p === '/') return t('nav.rootFs');
  const vol = (store.places?.volumes || []).find((v) => v.path === p);
  if (vol && vol.label) return vol.label;
  const net = (store.places?.network || []).find((n) => n.path === p);
  if (net) return net.label;
  return basename(p);
}

export function locationIcon(loc, size = 16) {
  const l = parseLocation(loc);
  if (l.kind === 'home') return placeIcon('home', size);
  if (l.kind === 'computer') return placeIcon('computer', size);
  if (l.kind === 'trash') return placeIcon('trash', size);
  if (l.kind === 'search') return placeIcon('search', size);
  if (l.kind === 'network') return placeIcon('network', size);
  if (l.path === '/') return placeIcon('root', size);
  const net = networkOf(l.path);
  if (net && net.path === l.path) return placeIcon(net.scheme === 'smb' ? 'share' : 'server', size);
  const vol = (store.places?.volumes || []).find((v) => v.path === l.path);
  if (vol) return placeIcon(vol.usb ? 'usb' : 'drive', size);
  const sk = specialKind(l.path);
  if (sk && sk !== 'HOME') return placeIcon(sk, size);
  if (sk === 'HOME') return placeIcon('HOME', size);
  return folderIcon(l.path, size);
}

function displayName(e) {
  if (store.settings.showExtensions || e.kind === 'dir') return e.name;
  const i = e.name.lastIndexOf('.');
  return i > 0 ? e.name.slice(0, i) : e.name;
}

const COLUMN_SETS = {
  folder: ['name', 'mtime', 'type', 'size'],
  search: ['name', 'location', 'mtime', 'type', 'size'],
  trash: ['name', 'original', 'deletedAt', 'type', 'size'],
  recent: ['name', 'location', 'mtime', 'type', 'size'],
};
const RIGHT = new Set(['size']);
const LABEL = { name: 'col.name', mtime: 'col.mtime', type: 'col.type', size: 'col.size', location: 'col.location', original: 'col.original', deletedAt: 'col.deletedAt' };

function columnsFor(set) {
  const widths = store.settings.columns || {};
  const cols = COLUMN_SETS[set].map((key) => ({ key, label: t(LABEL[key]), width: widths[key] || 160, align: RIGHT.has(key) ? 'right' : 'left' }));
  return () => cols;
}

function saveColumn(key, width) {
  setSetting({ columns: { ...store.settings.columns, [key]: width } });
}

/** Base for pages that are a FileView over some entries. */
class ListPage {
  constructor(app, tab, location, columnSet) {
    this.app = app;
    this.tab = tab;
    this.location = location;
    this.el = h('div', { class: 'page' });
    this.columnSet = columnSet;
    this.view = new FileView({
      columns: columnsFor(columnSet),
      displayName,
      onOpen: (entries, e) => app.openEntries(entries, e),
      onContextMenu: (e, onItem) => app.contextMenu(e, onItem),
      onSelectionChange: () => app.selectionChanged(this),
      onRename: (entry, name) => app.renameEntry(entry, name),
      onDragOut: (paths) => app.startDrag(paths),
      onDrop: (paths, dir, effect) => app.dropFiles(paths, dir, effect),
      dropDir: (entry) => this.dropDir(entry),
      dirLabel: () => this.title(),
      onZoom: (d) => app.zoomView(d),
      onSort: (key) => app.sortBy(key),
      onColumnResize: saveColumn,
      onQuickLook: () => app.quickLook(),
      emptyText: this.emptyText(),
    });
    this.el.append(this.view.el);
    this.dir = null;
  }

  emptyText() { return t('view.empty'); }
  dropDir(entry) { return entry && entry.kind === 'dir' ? entry.path : this.dir; }
  selection() { return this.view.selectedEntries(); }
  title() { return locationLabel(this.location); }
  focus() { this.view.el.focus({ preventScroll: true }); }
  onShow() { this.view.metrics = null; this.view.render(); }
  onHide() {}
  dispose() { this.view.dispose(); }
  viewState() { return { view: this.view.mode, sortKey: this.view.sort.key, sortDir: this.view.sort.dir }; }
  applyViewState(vs) { this.view.setMode(vs.view); this.view.setSort(vs.sortKey, vs.sortDir); }
  saveViewState() {}
}

// ── Folder ─────────────────────────────────────────────────────────────

export class FolderPage extends ListPage {
  constructor(app, tab, location, { select } = {}) {
    super(app, tab, location, 'folder');
    this.dir = location;
    this.pendingSelect = select || null;
    this.watchId = null;
    this.writable = true;
    this.offChanged = on('fs:changed', (ev) => { if (ev.id === this.watchId) this.reload(); });
    this.reload = debounce(() => this.load({ keepSelection: true }), 120);
    this.unsubs = [subscribe('settings', ({ prev, next }) => {
      if (prev.showHidden !== next.showHidden || prev.foldersFirst !== next.foldersFirst || prev.showExtensions !== next.showExtensions || prev.checkboxes !== next.checkboxes) this.view.resort();
    })];
    const vs = this.savedViewState();
    this.view.mode = vs.view;
    this.view.sort = { key: vs.sortKey, dir: vs.sortDir };
  }

  savedViewState() {
    const saved = store.settings.folderViews?.[this.dir];
    if (saved) return { view: saved.view || store.settings.defaultView, sortKey: saved.sortKey || 'name', sortDir: saved.sortDir || 1 };
    const dirs = store.info.userDirs || {};
    const media = [dirs.PICTURES, dirs.VIDEOS].filter(Boolean).some((d) => isInside(this.dir, d));
    return { view: media ? 'large' : store.settings.defaultView, sortKey: 'name', sortDir: 1 };
  }

  saveViewState() {
    setSetting({ folderViews: { ...store.settings.folderViews, [this.dir]: this.viewState() } });
  }

  async load({ keepSelection = false } = {}) {
    if (!this.loadedOnce) this.view.setLoading(true);
    const res = await call('fs:list', this.dir);
    if (res.error) {
      this.view.setEntries([], { keepSelection: false });
      this.view.emptyEl.hidden = false;
      this.view.emptyEl.textContent = errorText(res.error);
      this.error = res.error;
      return res;
    }
    this.error = null;
    this.writable = res.writable;
    const select = this.pendingSelect ? [this.pendingSelect] : null;
    this.pendingSelect = null;
    this.view.setEntries(res.entries, { keepSelection, select });
    if (!this.loadedOnce) {
      this.loadedOnce = true;
      this.watchId = await call('fs:watch', this.dir).catch(() => null);
    }
    this.app.pageLoaded(this);
    return res;
  }

  refresh() { return this.load({ keepSelection: true }); }

  dispose() {
    super.dispose();
    this.offChanged();
    this.unsubs.forEach((u) => u());
    if (this.watchId) call('fs:unwatch', this.watchId);
  }
}

// ── Search results ─────────────────────────────────────────────────────

export class SearchPage extends ListPage {
  constructor(app, tab, location) {
    super(app, tab, location, 'search');
    const l = parseLocation(location);
    this.root = l.root;
    this.query = l.q;
    this.dir = null;
    this.view.keepOrder = true;
    this.view.mode = 'details';
    this.view.emptyEl.textContent = '';
    this.searchId = null;
    this.done = false;
    this.offResults = on('search:results', (r) => {
      if (r.id !== this.searchId) return;
      this.view.appendEntries(r.entries);
      this.app.pageLoaded(this);
    });
    this.offDone = on('search:done', (r) => {
      if (r.id !== this.searchId) return;
      this.done = true;
      this.truncated = r.truncated;
      this.view.setLoading(false);
      this.view.opts.emptyText = t('search.none');
      this.view.render();
      this.app.pageLoaded(this);
    });
  }

  emptyText() { return t('search.searching'); }
  dropDir(entry) { return entry && entry.kind === 'dir' ? entry.path : null; }

  async load() {
    this.view.setEntries([], { keepSelection: false });
    this.view.setLoading(true);
    this.done = false;
    this.searchId = await call('search:start', this.root, this.query, { showHidden: store.settings.showHidden });
    this.app.pageLoaded(this);
  }

  refresh() { if (this.searchId) call('search:cancel', this.searchId); return this.load(); }

  applyViewState(vs) { this.view.setMode(vs.view); this.view.keepOrder = false; this.view.setSort(vs.sortKey, vs.sortDir); }

  dispose() {
    if (this.searchId && !this.done) call('search:cancel', this.searchId);
    super.dispose();
    this.offResults();
    this.offDone();
  }
}

// ── Trash ──────────────────────────────────────────────────────────────

export class TrashPage extends ListPage {
  constructor(app, tab, location) {
    super(app, tab, location, 'trash');
    this.dir = null;
    this.isTrash = true;
    this.view.sort = { key: 'deletedAt', dir: -1 };
    this.offTrash = subscribe('trash', () => this.load({ keepSelection: true }));
  }
  emptyText() { return t('trash.empty'); }
  dropDir(entry) { return entry ? null : 'explorer:trash'; }
  async load({ keepSelection = false } = {}) {
    this.view.setLoading(true);
    const items = await call('trash:list');
    this.view.setEntries(items, { keepSelection });
    this.app.pageLoaded(this);
  }
  refresh() { return this.load({ keepSelection: true }); }
  dispose() { super.dispose(); this.offTrash(); }
}

// ── Home (Quick access + Recent) ───────────────────────────────────────

export function quickAccess() {
  const p = store.places;
  if (!p) return [];
  const hidden = new Set(p.hidden || []);
  const out = [];
  const seen = new Set();
  for (const k of ['DESKTOP', 'DOWNLOAD', 'DOCUMENTS', 'PICTURES', 'MUSIC', 'VIDEOS']) {
    const d = p.userDirs[k];
    if (d && !hidden.has(d) && !seen.has(d)) { out.push({ path: d, label: basename(d), special: k, pinned: true }); seen.add(d); }
  }
  for (const b of p.bookmarks) {
    if (!seen.has(b.path)) { out.push({ path: b.path, label: b.label || basename(b.path), pinned: true }); seen.add(b.path); }
  }
  // Remote bookmarks (smb://, sftp://...): opened through gvfs on click.
  for (const b of p.remoteBookmarks || []) {
    out.push({ uri: b.uri, path: null, label: b.label || uriLabel(b.uri), pinned: true, remote: true });
  }
  return out;
}

export class HomePage {
  constructor(app, tab, location) {
    this.app = app;
    this.tab = tab;
    this.location = location;
    this.dir = null;
    this.el = h('div', { class: 'page' });
    this.scroll = h('div', { class: 'home-scroll', tabindex: '-1' });
    this.qaGrid = h('div', { class: 'qa-grid', role: 'listbox', 'aria-label': t('home.quickAccess') });
    this.recentPage = new ListPage(app, tab, location, 'recent');
    this.recentPage.view.mode = 'details';
    this.recentPage.view.keepOrder = true;
    this.recentPage.view.opts.emptyText = t('home.noRecent');
    this.recentPage.dropDir = () => null;
    this.view = this.recentPage.view;
    this.qaSelected = null;
    const section = (labelKey, content) => {
      const body = h('div', null, content);
      const btn = h('button', { 'aria-expanded': 'true' }, icon('chevron_down', 12), t(labelKey));
      btn.onclick = () => {
        const open = body.hidden;
        body.hidden = !open;
        btn.setAttribute('aria-expanded', String(open));
        btn.firstChild.replaceWith(icon(open ? 'chevron_down' : 'chevron_right', 12));
      };
      return [h('div', { class: 'section-head' }, btn), body];
    };
    const recentWrap = h('div', { class: 'home-recent' }, this.recentPage.el);
    this.recentPage.el.classList.remove('page');
    this.recentPage.el.style.cssText = 'position:absolute;inset:0;display:flex;flex-direction:column';
    this.scroll.append(...section('home.quickAccess', this.qaGrid), ...section('home.recent', recentWrap));
    this.el.append(this.scroll);
    this.unsubs = [subscribe('places', () => this.renderQuickAccess()), on('recent:changed', () => this.load())];
  }

  renderQuickAccess() {
    this.qaGrid.replaceChildren();
    for (const q of quickAccess()) {
      if (q.remote) {
        const item = h('div', { class: 'qa-item', role: 'option', tabindex: '0', title: q.uri },
          placeIcon('remote', 40),
          h('div', { class: 'qa-text' }, h('span', null, q.label), h('span', { class: 'qa-sub' }, icon('pin', 12), ' ', q.uri)));
        item.addEventListener('dblclick', () => this.app.openRemote(q.uri));
        item.addEventListener('keydown', (e) => { if (e.key === 'Enter') this.app.openRemote(q.uri); });
        item.addEventListener('contextmenu', (e) => { e.preventDefault(); this.app.remoteBookmarkMenu(e, q); });
        this.qaGrid.append(item);
        continue;
      }
      const item = h('div', { class: ['qa-item', this.qaSelected === q.path && 'selected'], role: 'option', tabindex: '0', title: q.path },
        folderIcon(q.path, 40),
        h('div', { class: 'qa-text' }, h('span', null, q.label), h('span', { class: 'qa-sub' }, q.pinned ? icon('pin', 12) : null, ' ', dirname(q.path) === store.info.home ? t('nav.homeFolder') : dirname(q.path))));
      const entry = { kind: 'dir', path: q.path, name: q.label, pinned: true };
      item.addEventListener('click', () => { this.qaSelected = q.path; this.recentPage.view.clearSelection(); this.renderQuickAccess(); this.app.selectionChanged(this); });
      item.addEventListener('dblclick', () => this.app.navigate(q.path));
      item.addEventListener('keydown', (e) => { if (e.key === 'Enter') this.app.navigate(q.path); });
      item.addEventListener('auxclick', (e) => { if (e.button === 1) this.app.openInNewTab(q.path); });
      item.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        this.qaSelected = q.path;
        this.renderQuickAccess();
        this.app.selectionChanged(this);
        this.app.contextMenu(e, true, [entry]);
      });
      this.app.makeDropTarget(item, () => q.path, () => q.label);
      this.qaGrid.append(item);
    }
  }

  selection() {
    if (this.qaSelected) return [{ kind: 'dir', path: this.qaSelected, name: basename(this.qaSelected), pinned: true }];
    return this.recentPage.view.selectedEntries();
  }

  async load() {
    this.renderQuickAccess();
    this.recentPage.view.setLoading(true);
    const recent = await call('recent:list');
    const entries = (await Promise.all(recent.map((r) => call('fs:stat', r.path).catch(() => null))))
      .filter((e) => e && e.kind === 'file')
      .map((e, i) => ({ ...e, location: dirname(e.path), mtime: recent[i] ? recent[i].when || e.mtime : e.mtime }));
    this.recentPage.view.setEntries(entries, { keepSelection: false });
    this.recentPage.view.selectionChangedHook = () => { this.qaSelected = null; };
    const orig = this.recentPage.view.opts.onSelectionChange;
    this.recentPage.view.opts.onSelectionChange = () => {
      if (this.recentPage.view.selected.size && this.qaSelected) { this.qaSelected = null; this.renderQuickAccess(); }
      orig();
    };
    this.app.pageLoaded(this);
  }

  title() { return t('nav.home'); }
  refresh() { return this.load(); }
  focus() { this.recentPage.view.el.focus({ preventScroll: true }); }
  onShow() { this.recentPage.onShow(); }
  onHide() {}
  viewState() { return null; }
  dispose() { this.recentPage.dispose(); this.unsubs.forEach((u) => u()); }
}

// ── This PC and Network ────────────────────────────────────────────────

function ejectButton(app, entry) {
  const b = h('button', { class: 'icon-btn tile-eject', title: entry.volume?.canEject ? t('vol.eject') : t('vol.unmount'), 'aria-label': t('vol.eject') }, icon('arrow_eject', 16));
  b.addEventListener('click', (e) => { e.stopPropagation(); app.ejectEntry(entry); });
  b.addEventListener('dblclick', (e) => e.stopPropagation());
  return b;
}

function usageBlock(name, usage, extra) {
  const used = usage ? usage.total - usage.free : 0;
  const pct = usage && usage.total ? (used / usage.total) * 100 : 0;
  return h('div', { class: 'd-text' },
    h('span', { class: 'd-name' }, name),
    usage && usage.total ? h('div', { class: ['progress', pct > 90 && 'full'] }, h('i', { style: { width: `${pct}%` } })) : null,
    usage && usage.total ? h('span', { class: 'd-free' }, t('pc.free', { free: formatSize(usage.free), total: formatSize(usage.total) })) : null,
    extra ? h('span', { class: 'd-free' }, extra) : null);
}

export class ComputerPage {
  constructor(app, tab, location, mode = 'computer') {
    this.app = app;
    this.tab = tab;
    this.location = location;
    this.mode = mode;
    this.dir = null;
    this.view = null;
    this.el = h('div', { class: 'page' });
    this.scroll = h('div', { class: 'home-scroll' });
    this.el.append(this.scroll);
    this.selected = null;
    this.unsubs = [subscribe('places', () => this.render())];
  }

  async load() { await this.app.refreshPlaces(); this.render(); this.app.pageLoaded(this); }

  render() {
    const p = store.places;
    if (!p) return;
    const sections = [];
    if (this.mode === 'computer') {
      const folders = h('div', { class: 'qa-grid' });
      const dirs = [['HOME', p.home], ...['DESKTOP', 'DOWNLOAD', 'DOCUMENTS', 'PICTURES', 'MUSIC', 'VIDEOS'].map((k) => [k, p.userDirs[k]])].filter(([, d]) => d);
      for (const [k, d] of dirs) {
        const entry = { kind: 'dir', path: d, name: k === 'HOME' ? t('nav.homeFolder') : basename(d) };
        folders.append(this.tile(entry, folderIcon(d, 40), h('div', { class: 'qa-text' }, h('span', null, entry.name), h('span', { class: 'qa-sub' }, d)), 'qa-item'));
      }
      const drives = h('div', { class: 'drive-grid' });
      for (const v of p.volumes) {
        const name = v.root ? t('nav.rootFs') : v.label;
        const entry = { kind: 'dir', path: v.path, name, volume: v };
        const tile = this.tile(entry, driveIcon(v, 48), usageBlock(name, v.usage), 'drive');
        if (v.removable && v.canUnmount) tile.append(ejectButton(this.app, entry));
        drives.append(tile);
      }
      for (const u of p.unmounted || []) {
        const entry = { kind: 'dir', path: null, name: u.label, unmounted: u };
        const tile = this.tile(entry, driveIcon({ unmounted: true }, 48), usageBlock(u.label, null, t('vol.notMounted')), 'drive');
        drives.append(tile);
      }
      sections.push(h('div', { class: 'section-head' }, t('pc.folders')), folders, h('div', { class: 'section-head' }, t('pc.devices')), drives);
    }
    // Network locations (both pages)
    const net = h('div', { class: 'drive-grid' });
    for (const n of p.network || []) {
      const entry = { kind: 'dir', path: n.path, name: n.label, network: n };
      const tile = this.tile(entry, driveIcon({ network: true, scheme: n.scheme }, 48), usageBlock(n.label, null, n.uri), 'drive');
      if (n.canUnmount) tile.append(ejectButton(this.app, entry));
      net.append(tile);
    }
    const add = h('div', { class: 'drive', tabindex: '0', title: t('net.connectTitle') }, placeIcon('network', 48),
      h('div', { class: 'd-text' }, h('span', { class: 'd-name' }, t('net.connectTitle')), h('span', { class: 'd-free' }, 'smb:// · sftp:// · ftp:// · dav://')));
    add.addEventListener('click', () => this.app.connectToServer());
    add.addEventListener('keydown', (e) => { if (e.key === 'Enter') this.app.connectToServer(); });
    net.append(add);
    sections.push(h('div', { class: 'section-head' }, t('pc.network')), net);
    if (this.mode === 'network') {
      const mounted = new Set((p.network || []).map((n) => n.uri));
      const recent = (store.settings.recentServers || []).filter((u) => !mounted.has(u));
      if (recent.length) {
        const grid = h('div', { class: 'drive-grid' });
        for (const u of recent) {
          const tile = h('div', { class: 'drive', tabindex: '0', title: u }, driveIcon({ network: true, scheme: (u.match(/^\w+/) || [''])[0].toLowerCase(), unmounted: true }, 48),
            h('div', { class: 'd-text' }, h('span', { class: 'd-name' }, uriLabel(u)), h('span', { class: 'd-free' }, u)));
          tile.addEventListener('dblclick', () => this.app.openRemote(u));
          tile.addEventListener('keydown', (e) => { if (e.key === 'Enter') this.app.openRemote(u); });
          tile.addEventListener('contextmenu', (e) => { e.preventDefault(); this.app.recentServerMenu(e, u); });
          grid.append(tile);
        }
        sections.push(h('div', { class: 'section-head' }, t('net.recent')), grid);
      }
    }
    this.scroll.replaceChildren(...sections);
  }

  tile(entry, iconEl, text, cls) {
    const key = entry.path || (entry.unmounted && entry.unmounted.device);
    const el = h('div', { class: [cls, this.selected === key && 'selected'], tabindex: '0', title: entry.network ? entry.network.uri : entry.path || entry.name }, iconEl, text);
    const open = () => this.app.openPlace(entry);
    el.addEventListener('click', () => { this.selected = key; this.render(); this.app.selectionChanged(this); });
    el.addEventListener('dblclick', open);
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });
    el.addEventListener('auxclick', (e) => { if (e.button === 1 && entry.path) this.app.openInNewTab(entry.path); });
    el.addEventListener('contextmenu', (e) => { e.preventDefault(); this.selected = key; this.render(); this.app.contextMenu(e, true, [entry]); });
    if (entry.path) this.app.makeDropTarget(el, () => entry.path, () => entry.name);
    return el;
  }

  selection() { return this.selected && this.selected.startsWith('/') && !this.selected.startsWith('/dev/') ? [{ kind: 'dir', path: this.selected, name: basename(this.selected) }] : []; }
  title() { return this.mode === 'network' ? t('nav.network') : t('nav.computer'); }
  refresh() { return this.load(); }
  focus() { this.scroll.focus?.(); }
  onShow() {}
  onHide() {}
  viewState() { return null; }
  dispose() { this.unsubs.forEach((u) => u()); }
}

export function createPage(app, tab, location, opts) {
  const l = parseLocation(location);
  if (l.kind === 'home') return new HomePage(app, tab, location);
  if (l.kind === 'computer') return new ComputerPage(app, tab, location);
  if (l.kind === 'network') return new ComputerPage(app, tab, location, 'network');
  if (l.kind === 'trash') return new TrashPage(app, tab, location);
  if (l.kind === 'search') return new SearchPage(app, tab, location);
  return new FolderPage(app, tab, location, opts);
}

export { fileIcon, errorCode };
