/**
 * The navigation pane: Home, pinned folders (XDG folders + GTK bookmarks,
 * shared with Nautilus), This PC with the home folder, the file system and
 * mounted volumes as lazily expanded trees, and the Trash.
 */
import { h, basename } from '../lib/dom.js';
import { call } from '../lib/api.js';
import { icon } from '../lib/icons.js';
import { folderIcon, placeIcon, specialKind } from '../lib/file-icons.js';
import { t } from '../lib/i18n.js';
import { store, subscribe } from './store.js';
import { quickAccess, HOME, COMPUTER, TRASH, NETWORK } from './pages.js';
import { showMenu } from '../lib/menu.js';

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export class Sidebar {
  constructor(app) {
    this.app = app;
    this.el = h('nav', { class: 'sidebar', 'aria-label': t('nav.pane') });
    this.tree = h('div', { class: 'tree', role: 'tree' });
    this.el.append(this.tree);
    this.current = null;
    this.expanded = new Set([COMPUTER]);
    this.nodes = new Map(); // key -> row element
    subscribe('places', () => this.render());
    subscribe('settings', ({ prev, next }) => { if (prev.showHidden !== next.showHidden) this.render(); });
    this.el.addEventListener('keydown', (e) => this.onKey(e));
  }

  render() {
    this.nodes.clear();
    const p = store.places;
    const items = [];
    items.push(this.node({ key: HOME, label: t('nav.home'), icon: placeIcon('home', 16), location: HOME, depth: 0 }));
    items.push(h('div', { class: 'tree-sep' }));
    for (const q of quickAccess()) {
      if (q.remote) {
        items.push(this.node({ key: `qr:${q.uri}`, label: q.label, icon: placeIcon('remote', 16), depth: 0, pinned: true,
          title: q.uri, action: () => this.app.openRemote(q.uri), menu: (e) => this.app.remoteBookmarkMenu(e, q) }));
        continue;
      }
      const kind = specialKind(q.path);
      items.push(this.node({
        key: `qa:${q.path}`, label: q.label, icon: kind ? placeIcon(kind, 16) : folderIcon(q.path, 16), location: q.path,
        depth: 0, pinned: true, dir: q.path,
      }));
    }
    items.push(h('div', { class: 'tree-sep' }));
    const pcChildren = [];
    if (p) {
      pcChildren.push({ key: `fs:${p.home}`, label: t('nav.homeFolder'), icon: placeIcon('HOME', 16), location: p.home, dir: p.home, expandable: true });
      for (const v of p.volumes) {
        pcChildren.push({
          key: `fs:${v.path}`, label: v.root ? t('nav.rootFs') : v.label, icon: placeIcon(v.root ? 'root' : v.usb ? 'usb' : 'drive', 16),
          location: v.path, dir: v.path, expandable: true, volume: v,
          eject: v.removable && v.canUnmount ? { kind: 'dir', path: v.path, name: v.label, volume: v } : null,
        });
      }
      for (const u of p.unmounted || []) {
        pcChildren.push({ key: `dev:${u.device}`, label: u.label, icon: placeIcon('usb', 16), dim: true,
          title: t('vol.notMounted'), action: () => this.app.openPlace({ unmounted: u, name: u.label }) });
      }
    }
    items.push(this.node({ key: COMPUTER, label: t('nav.computer'), icon: placeIcon('computer', 16), location: COMPUTER, depth: 0, children: pcChildren }));
    const netChildren = ((p && p.network) || []).map((n) => ({
      key: `fs:${n.path}`, label: n.label, icon: placeIcon(n.scheme === 'smb' ? 'share' : 'server', 16), location: n.path, dir: n.path,
      expandable: true, title: n.uri, eject: n.canUnmount ? { kind: 'dir', path: n.path, name: n.label, network: n } : null,
    }));
    if (!this.expandedNetworkInit) { this.expanded.add(NETWORK); this.expandedNetworkInit = true; }
    items.push(this.node({ key: NETWORK, label: t('nav.network'), icon: placeIcon('network', 16), location: NETWORK, depth: 0, children: netChildren, network: true }));
    items.push(h('div', { class: 'tree-sep' }));
    items.push(this.node({ key: TRASH, label: t('nav.trash'), icon: placeIcon('trash', 16), location: TRASH, depth: 0, trash: true }));
    this.tree.replaceChildren(...items);
    this.highlight();
  }

  node(n) {
    const depth = n.depth || 0;
    const hasKids = !!(n.children && n.children.length) || n.expandable;
    const expanded = this.expanded.has(n.key);
    const tw = h('span', { class: ['tw', !hasKids && 'none'] }, icon('chevron_right', 12));
    let ejectBtn = null;
    if (n.eject) {
      ejectBtn = h('button', { class: 'ti-eject', title: n.eject.network ? t('net.disconnect') : t('vol.eject'), 'aria-label': t('vol.eject') }, icon('arrow_eject', 16));
      ejectBtn.addEventListener('mousedown', (e) => e.stopPropagation());
      ejectBtn.addEventListener('click', (e) => { e.stopPropagation(); this.app.ejectEntry(n.eject); });
    }
    const row = h('div', {
      class: ['tree-item', expanded && hasKids && 'expanded', n.dim && 'dim'], role: 'treeitem', tabindex: '-1',
      'aria-expanded': hasKids ? String(expanded) : null, title: n.title || n.dir || n.label,
      style: { paddingLeft: `${4 + depth * 14}px` },
    }, tw, h('span', { class: 'ti-icon' }, n.icon), h('span', { class: 'ti-label' }, n.label),
    n.pinned ? h('span', { class: 'ti-pin' }, icon('pin', 12)) : null, ejectBtn);
    row._node = n;
    const wrap = h('div', { role: 'group' }, row);
    const kids = h('div', { class: 'tree-children' });
    wrap.append(kids);
    this.nodes.set(n.key, row);
    const toggle = async () => {
      if (!hasKids) return;
      if (this.expanded.has(n.key)) {
        this.expanded.delete(n.key);
        row.classList.remove('expanded');
        row.setAttribute('aria-expanded', 'false');
        kids.replaceChildren();
      } else {
        this.expanded.add(n.key);
        row.classList.add('expanded');
        row.setAttribute('aria-expanded', 'true');
        await this.fill(n, kids, depth);
      }
    };
    row._toggle = toggle;
    tw.addEventListener('mousedown', (e) => e.stopPropagation());
    tw.addEventListener('click', (e) => { e.stopPropagation(); toggle(); });
    row.addEventListener('click', () => (n.action ? n.action() : this.app.navigate(n.location)));
    row.addEventListener('auxclick', (e) => { if (e.button === 1 && n.dir) this.app.openInNewTab(n.dir); });
    row.addEventListener('dblclick', (e) => { if (e.target !== tw && !tw.contains(e.target)) toggle(); });
    row.addEventListener('contextmenu', (e) => { e.preventDefault(); if (n.menu) n.menu(e); else this.contextMenu(e, n); });
    if (n.dir) this.app.makeDropTarget(row, () => n.dir, () => n.label);
    if (n.trash) this.app.makeDropTarget(row, () => 'explorer:trash', () => n.label);
    if (expanded && hasKids) this.fill(n, kids, depth);
    return wrap;
  }

  async fill(n, kids, depth) {
    if (n.children) {
      kids.replaceChildren(...n.children.map((c) => this.node({ ...c, depth: depth + 1 })));
      this.highlight();
      return;
    }
    const res = await call('fs:subdirs', n.dir).catch(() => ({ entries: [] }));
    const show = store.settings.showHidden;
    const dirs = res.entries.filter((d) => show || !d.hidden).sort((a, b) => collator.compare(a.name, b.name));
    kids.replaceChildren(...dirs.map((d) => this.node({
      key: `fs:${d.path}`, label: d.name, icon: folderIcon(d.path, 16), location: d.path, dir: d.path, expandable: true, depth: depth + 1,
    })));
    if (!dirs.length) {
      const row = this.nodes.get(n.key);
      row?.querySelector('.tw')?.classList.add('none');
    }
    this.highlight();
  }

  setCurrent(location) {
    this.current = location;
    this.highlight();
  }

  highlight() {
    // One highlighted row: the first that shows the current location
    // (a pinned folder wins over the same folder deeper in the tree).
    let found = null;
    for (const row of this.nodes.values()) {
      row.classList.remove('selected');
      if (!found && row.isConnected && row._node.location === this.current) found = row;
    }
    if (found) found.classList.add('selected');
  }

  contextMenu(e, n) {
    const items = [];
    if (n.network) {
      items.push(
        { label: t('action.open'), icon: 'open', action: () => this.app.navigate(NETWORK) },
        { label: t('net.connectTitle'), icon: 'plug_connected', action: () => this.app.connectToServer() },
      );
      showMenu(items, { x: e.clientX, y: e.clientY });
      return;
    }
    if (n.dir && (n.volume || n.eject)) {
      // Drives and network locations: the volume menu (eject, unmount, disconnect...).
      this.app.contextMenu(e, true, [{ kind: 'dir', path: n.dir, name: n.label, volume: n.volume, network: n.eject && n.eject.network }]);
      return;
    }
    if (n.dir) {
      const pinned = quickAccess().some((q) => q.path === n.dir);
      items.push(
        { label: t('action.openNewTab'), icon: 'tab_add', action: () => this.app.openInNewTab(n.dir) },
        { label: t('action.openNewWindow'), icon: 'window_new', action: () => call('win:new', n.dir) },
        { separator: true },
        pinned ? { label: t('action.unpin'), icon: 'pin_off', action: () => call('places:unpin', n.dir) }
          : { label: t('action.pin'), icon: 'pin', action: () => call('places:pin', n.dir) },
        { label: t('action.copyPath'), icon: 'link', action: () => call('clip:writeText', n.dir) },
        { label: t('action.openTerminal'), icon: 'window_console', action: () => call('shell:terminal', n.dir) },
        { separator: true },
        { label: t('action.paste'), icon: 'clipboard_paste', action: () => this.app.paste(n.dir) },
        { separator: true },
        { label: t('action.properties'), icon: 'info', action: () => this.app.properties([{ kind: 'dir', path: n.dir, name: basename(n.dir) }]) },
      );
    } else if (n.trash) {
      items.push(
        { label: t('action.open'), icon: 'open', action: () => this.app.navigate(TRASH) },
        { label: t('trash.emptyTrash'), icon: 'delete', danger: true, disabled: !store.trashCount, action: () => this.app.emptyTrash() },
      );
    } else {
      items.push(
        { label: t('action.open'), icon: 'open', action: () => this.app.navigate(n.location) },
        { label: t('action.openNewTab'), icon: 'tab_add', action: () => this.app.newTab(n.location) },
      );
    }
    showMenu(items, { x: e.clientX, y: e.clientY });
  }

  onKey(e) {
    const rows = [...this.tree.querySelectorAll('.tree-item')];
    const i = rows.indexOf(document.activeElement);
    const go = (j) => { const r = rows[Math.max(0, Math.min(rows.length - 1, j))]; r && r.focus(); };
    if (e.key === 'ArrowDown') { e.preventDefault(); go(i + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); go(i - 1); }
    else if (e.key === 'ArrowRight' && i >= 0) { e.preventDefault(); const r = rows[i]; if (!r.classList.contains('expanded')) r._toggle(); else go(i + 1); }
    else if (e.key === 'ArrowLeft' && i >= 0) { e.preventDefault(); const r = rows[i]; if (r.classList.contains('expanded')) r._toggle(); }
    else if ((e.key === 'Enter' || e.key === ' ') && i >= 0) { e.preventDefault(); rows[i].click(); }
  }

  focus() {
    const sel = this.tree.querySelector('.tree-item.selected') || this.tree.querySelector('.tree-item');
    sel && sel.focus();
  }
}
