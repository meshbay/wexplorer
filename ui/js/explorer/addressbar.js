/**
 * The address bar: a breadcrumb whose chevrons drop down the sub-folders,
 * which turns into an editable path (with completion) on click, Ctrl+L or
 * Alt+D. Segments are drop targets.
 */
import { h, basename, dirname, debounce } from '../lib/dom.js';
import { call } from '../lib/api.js';
import { icon } from '../lib/icons.js';
import { folderIcon } from '../lib/file-icons.js';
import { t } from '../lib/i18n.js';
import { showMenu } from '../lib/menu.js';
import { store } from './store.js';
import { parseLocation, locationIcon, COMPUTER, HOME, TRASH, NETWORK } from './pages.js';
import { networkOf } from './store.js';

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function segmentsFor(location) {
  const l = parseLocation(location);
  if (l.kind === 'home') return [{ label: t('nav.home'), location: HOME }];
  if (l.kind === 'computer') return [{ label: t('nav.computer'), location: COMPUTER }];
  if (l.kind === 'trash') return [{ label: t('nav.trash'), location: TRASH }];
  if (l.kind === 'network') return [{ label: t('nav.network'), location: NETWORK }];
  if (l.kind === 'search') {
    return [...segmentsFor(l.root), { label: t('search.results', { q: l.q }), location, noChevron: true }];
  }
  const p = l.path;
  const home = store.info.home;
  const segs = [];
  let base;
  const net = networkOf(p);
  if (net) {
    // A gvfs location: show "Network > share on host > ..." rather than the FUSE path.
    segs.push({ label: t('nav.network'), location: NETWORK, isNet: true });
    segs.push({ label: net.label, location: net.path, dir: net.path });
    base = net.path;
  } else if (p === home || p.startsWith(home + '/')) {
    segs.push({ label: t('nav.homeFolder'), location: home, dir: home });
    base = home;
  } else {
    segs.push({ label: t('nav.computer'), location: COMPUTER, isPc: true });
    const vols = (store.places?.volumes || []).filter((v) => !v.root && (p === v.path || p.startsWith(v.path + '/')))
      .sort((a, b) => b.path.length - a.path.length);
    if (vols[0]) {
      segs.push({ label: vols[0].label, location: vols[0].path, dir: vols[0].path });
      base = vols[0].path;
    } else {
      segs.push({ label: t('nav.rootFs'), location: '/', dir: '/' });
      base = '/';
    }
  }
  if (p !== base) {
    const rest = p.slice(base === '/' ? 1 : base.length + 1).split('/');
    let acc = base;
    for (const part of rest) {
      acc = acc === '/' ? `/${part}` : `${acc}/${part}`;
      segs.push({ label: part, location: acc, dir: acc });
    }
  }
  return segs;
}

export class AddressBar {
  constructor(app) {
    this.app = app;
    this.location = null;
    this.iconBox = h('span', { class: 'addr-icon' });
    this.crumbs = h('div', { class: 'crumbs-wrap' });
    this.filler = h('div', { class: 'addr-filler' });
    this.input = h('input', { class: 'addr-input', spellcheck: false, 'aria-label': t('nav.address'), hidden: true });
    this.el = h('div', { class: 'address', role: 'navigation', 'aria-label': t('nav.address') }, this.iconBox, this.crumbs, this.filler, this.input);
    this.filler.addEventListener('click', () => this.edit());
    this.crumbs.addEventListener('click', (e) => { if (e.target === this.crumbs) this.edit(); });
    this.input.addEventListener('keydown', (e) => this.onKey(e));
    this.input.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== this.input) this.stopEdit(); }, 100));
    this.input.addEventListener('input', debounce(() => this.complete(), 120));
    this.ro = new ResizeObserver(() => this.fit());
    this.ro.observe(this.el);
    this.suggest = null;
  }

  set(location) {
    this.location = location;
    this.iconBox.replaceChildren(locationIcon(location, 16));
    this.renderCrumbs();
  }

  renderCrumbs() {
    const segs = segmentsFor(this.location);
    this.segs = segs;
    const inner = h('div', { class: 'crumbs-inner' });
    this.overflowBtn = h('button', { class: 'crumb-overflow', hidden: true, 'aria-label': t('nav.moreLocations') }, icon('chevron_left', 12), icon('chevron_left', 12));
    this.overflowBtn.addEventListener('click', () => {
      const hidden = this.segs.filter((s) => s._el && s._el.hidden);
      showMenu(hidden.reverse().map((s) => ({ label: s.label, icon: s.dir ? folderIcon(s.dir, 16) : 'desktop', action: () => this.app.navigate(s.location) })), { anchor: this.overflowBtn });
    });
    inner.append(this.overflowBtn);
    segs.forEach((s) => {
      const crumb = h('button', { class: 'crumb' }, s.label);
      crumb.addEventListener('click', () => this.app.navigate(s.location));
      crumb.addEventListener('auxclick', (e) => { if (e.button === 1) this.app.newTab(s.location); });
      if (s.dir) this.app.makeDropTarget(crumb, () => s.dir, () => s.label);
      const group = h('span', { style: { display: 'inline-flex', alignItems: 'center' } });
      group.append(crumb);
      // The chevron after a segment lists the folders it contains.
      if (!s.noChevron) {
        const chev = h('button', { class: 'crumb-chev', 'aria-label': t('nav.subfolders', { name: s.label }) }, icon('chevron_right', 12));
        chev.addEventListener('click', () => this.dropdown(s, chev));
        group.append(chev);
      }
      s._el = group;
      inner.append(group);
    });
    this.crumbs.replaceChildren(inner);
    this.fit();
  }

  fit() {
    if (!this.segs || this.input.hidden === false) return;
    for (const s of this.segs) if (s._el) s._el.hidden = false;
    this.overflowBtn.hidden = true;
    const avail = this.crumbs.clientWidth;
    const inner = this.crumbs.firstChild;
    if (!inner) return;
    let i = 0;
    while (inner.scrollWidth > avail && i < this.segs.length - 1) {
      this.segs[i]._el.hidden = true;
      this.overflowBtn.hidden = false;
      i++;
    }
  }

  async dropdown(seg, chev) {
    chev.classList.add('open');
    let items = [];
    if (seg.isNet) {
      items = [
        ...(store.places.network || []).map((n) => ({ label: n.label, icon: 'server', action: () => this.app.navigate(n.path) })),
        { separator: true },
        { label: t('net.connectTitle'), icon: 'plug_connected', action: () => this.app.connectToServer() },
      ];
    } else if (seg.isPc) {
      const p = store.places;
      items = [
        { label: t('nav.homeFolder'), icon: folderIcon(p.home, 16), action: () => this.app.navigate(p.home) },
        ...p.volumes.map((v) => ({ label: v.root ? t('nav.rootFs') : v.label, icon: 'hard_drive', action: () => this.app.navigate(v.path) })),
      ];
    } else if (seg.dir) {
      const res = await call('fs:subdirs', seg.dir).catch(() => ({ entries: [] }));
      const show = store.settings.showHidden;
      const next = this.segs[this.segs.indexOf(seg) + 1];
      items = res.entries.filter((d) => show || !d.hidden).sort((a, b) => collator.compare(a.name, b.name)).slice(0, 400)
        .map((d) => ({ label: d.name, icon: folderIcon(d.path, 16), checked: next && next.dir === d.path ? true : undefined, action: () => this.app.navigate(d.path) }));
      if (!items.length) items = [{ label: t('nav.noSubfolders'), disabled: true }];
    } else {
      items = [{ label: t('nav.home'), icon: 'home', action: () => this.app.navigate(HOME) }, { label: t('nav.computer'), icon: 'desktop', action: () => this.app.navigate(COMPUTER) }];
    }
    await showMenu(items, { anchor: chev });
    chev.classList.remove('open');
  }

  edit() {
    const l = parseLocation(this.location);
    this.el.classList.add('editing');
    this.crumbs.hidden = true;
    this.filler.hidden = true;
    this.input.hidden = false;
    const net = l.kind === 'folder' ? networkOf(l.path) : null;
    // Inside a network location, edit its URI rather than the FUSE path.
    this.input.value = net ? net.uri.replace(/\/?$/, '') + l.path.slice(net.path.length) : l.kind === 'folder' ? l.path : l.kind === 'search' ? l.root : '';
    this.input.focus();
    this.input.select();
  }

  stopEdit() {
    this.closeSuggest();
    this.el.classList.remove('editing');
    this.input.hidden = true;
    this.crumbs.hidden = false;
    this.filler.hidden = false;
    this.fit();
  }

  async onKey(e) {
    if (this.suggest && this.handleSuggestKey(e)) return;
    if (e.key === 'Escape') { e.preventDefault(); this.stopEdit(); this.app.focusContent(); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      const text = this.input.value;
      this.stopEdit();
      await this.app.navigateInput(text);
    }
    e.stopPropagation();
  }

  // ── Completion ───────────────────────────────────────────────────────

  async complete() {
    const v = this.input.value;
    if (!v || !(v.startsWith('/') || v.startsWith('~'))) { this.closeSuggest(); return; }
    const expanded = v.startsWith('~') ? store.info.home + v.slice(1) : v;
    const parent = expanded.endsWith('/') ? expanded.replace(/\/+$/, '') || '/' : dirname(expanded);
    const prefix = expanded.endsWith('/') ? '' : basename(expanded);
    const res = await call('fs:subdirs', parent).catch(() => ({ entries: [] }));
    if (this.input.value !== v) return;
    const lp = prefix.toLowerCase();
    const show = store.settings.showHidden || prefix.startsWith('.');
    const list = res.entries.filter((d) => (show || !d.hidden) && d.name.toLowerCase().startsWith(lp))
      .sort((a, b) => collator.compare(a.name, b.name)).slice(0, 12);
    if (!list.length) { this.closeSuggest(); return; }
    this.closeSuggest();
    const box = h('div', { class: 'menu', style: { position: 'fixed' }, role: 'listbox' });
    const r = this.el.getBoundingClientRect();
    Object.assign(box.style, { left: `${r.left}px`, top: `${r.bottom + 4}px`, width: `${r.width}px`, maxWidth: 'none' });
    list.forEach((d, i) => {
      const row = h('div', { class: ['menu-item', i === 0 && 'active'], role: 'option' }, h('span', { class: 'mi-icon' }, folderIcon(d.path, 16)), h('span', { class: 'mi-label' }, d.path));
      row.addEventListener('mousedown', (ev) => { ev.preventDefault(); this.input.value = d.path; this.closeSuggest(); this.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })); });
      box.append(row);
    });
    document.body.append(box);
    this.suggest = { box, list, index: 0 };
  }

  handleSuggestKey(e) {
    const s = this.suggest;
    const rows = [...s.box.children];
    const set = (i) => { s.index = (i + rows.length) % rows.length; rows.forEach((r, j) => r.classList.toggle('active', j === s.index)); };
    if (e.key === 'ArrowDown') { e.preventDefault(); set(s.index + 1); return true; }
    if (e.key === 'ArrowUp') { e.preventDefault(); set(s.index - 1); return true; }
    if (e.key === 'Tab') { e.preventDefault(); this.input.value = s.list[s.index].path + '/'; this.closeSuggest(); this.complete(); return true; }
    if (e.key === 'Escape') { e.preventDefault(); this.closeSuggest(); return true; }
    if (e.key === 'Enter' && s.index >= 0 && rows.length) { this.input.value = s.list[s.index].path; this.closeSuggest(); return false; }
    return false;
  }

  closeSuggest() {
    if (this.suggest) { this.suggest.box.remove(); this.suggest = null; }
  }
}
