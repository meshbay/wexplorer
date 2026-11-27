/**
 * Windows 11 flyout menus: context menus, drop-downs, sub-menus, with full
 * keyboard navigation. Items:
 *   { label, icon, shortcut, disabled, checked, danger, action, submenu }
 *   { separator: true } | { header: 'text' } | { quick: [{ icon, title, action, disabled }] }
 * `icon` is a Fluent icon name or a ready Element; `submenu` an array or an
 * async function returning one.
 */
import { h } from './dom.js';
import { icon as mkIcon } from './icons.js';

let layer = null;
let stack = [];
let resolveClose = null;
let restoreFocus = null;

export function closeMenus() {
  if (!layer) return;
  layer.remove();
  layer = null;
  stack = [];
  const r = resolveClose;
  resolveClose = null;
  if (restoreFocus && document.contains(restoreFocus)) restoreFocus.focus({ preventScroll: true });
  restoreFocus = null;
  r && r();
}

export function isMenuOpen() { return !!layer; }

function iconEl(ic) {
  if (!ic) return null;
  if (ic instanceof Element) return ic;
  return mkIcon(ic, 16);
}

function build(items, level) {
  const menu = h('div', { class: 'menu', role: 'menu', tabindex: '-1' });
  const rows = [];
  for (const it of items) {
    if (!it) continue;
    if (it.separator) {
      if (menu.lastChild && !menu.lastChild.classList.contains('menu-sep')) menu.append(h('div', { class: 'menu-sep', role: 'separator' }));
      continue;
    }
    if (it.header) { menu.append(h('div', { class: 'menu-header' }, it.header)); continue; }
    if (it.quick) {
      const row = h('div', { class: 'menu-quick' });
      for (const q of it.quick) {
        const b = h('button', { class: 'icon-btn', title: q.title, 'aria-label': q.title, disabled: !!q.disabled }, iconEl(q.icon));
        b.addEventListener('click', () => { if (q.disabled) return; closeMenus(); q.action && q.action(); });
        row.append(b);
      }
      menu.append(row);
      continue;
    }
    const hasSub = !!it.submenu;
    const row = h('div', {
      class: ['menu-item', it.disabled && 'disabled', it.checked && 'checked', it.danger && 'danger'],
      role: it.checked !== undefined ? 'menuitemradio' : 'menuitem',
      'aria-disabled': it.disabled ? 'true' : null,
      'aria-checked': it.checked !== undefined ? String(!!it.checked) : null,
      'aria-haspopup': hasSub ? 'menu' : null,
    },
    h('span', { class: 'mi-icon' }, iconEl(it.icon)),
    h('span', { class: 'mi-label' }, it.label),
    it.shortcut ? h('span', { class: 'mi-key' }, it.shortcut) : null,
    hasSub ? h('span', { class: 'mi-sub' }, mkIcon('chevron_right', 12)) : null);
    row._item = it;
    row.addEventListener('mouseenter', () => {
      setActive(level, row);
      clearTimeout(row._t);
      if (hasSub && !it.disabled) row._t = setTimeout(() => openSub(level, row), 220);
      else closeFrom(level + 1);
    });
    row.addEventListener('click', (e) => {
      e.stopPropagation();
      if (it.disabled) return;
      if (hasSub) { openSub(level, row); return; }
      closeMenus();
      it.action && it.action();
    });
    rows.push(row);
    menu.append(row);
  }
  while (menu.lastChild && menu.lastChild.classList.contains('menu-sep')) menu.lastChild.remove();
  menu.addEventListener('contextmenu', (e) => e.preventDefault());
  menu.addEventListener('mousedown', (e) => e.stopPropagation());
  return { menu, rows, active: null };
}

function setActive(level, row) {
  const m = stack[level];
  if (!m) return;
  m.rows.forEach((r) => r.classList.toggle('active', r === row));
  m.active = row;
}

function closeFrom(level) {
  while (stack.length > level) stack.pop().menu.remove();
}

async function openSub(level, row) {
  if (stack[level + 1] && stack[level + 1].parentRow === row) return;
  closeFrom(level + 1);
  let items = row._item.submenu;
  if (typeof items === 'function') {
    try { items = await items(); } catch { items = []; }
  }
  if (!layer || stack[level]?.active !== row) return;
  if (!items || !items.length) items = [{ label: '—', disabled: true }];
  const m = build(items, level + 1);
  m.parentRow = row;
  layer.append(m.menu);
  stack.push(m);
  const r = row.getBoundingClientRect();
  position(m.menu, { x: r.right - 2, y: r.top - 5, flipX: r.left + 2 });
}

function position(menu, { x, y, flipX, above }) {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  menu.style.left = '0px';
  menu.style.top = '0px';
  const mw = menu.offsetWidth;
  const mh = menu.offsetHeight;
  let left = x;
  let top = y;
  if (left + mw > vw - 4) left = flipX !== undefined ? Math.max(4, flipX - mw) : Math.max(4, vw - mw - 4);
  if (top + mh > vh - 4) {
    if (above !== undefined && above - mh >= 4) { top = above - mh; menu.classList.add('up'); }
    else top = Math.max(4, vh - mh - 4);
  }
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;
}

function onKey(e) {
  if (!layer) return;
  const level = stack.length - 1;
  const m = stack[level];
  const enabled = m.rows.filter((r) => !r._item.disabled);
  const idx = enabled.indexOf(m.active);
  const stop = () => { e.preventDefault(); e.stopPropagation(); };
  switch (e.key) {
    case 'Escape':
      stop();
      if (level > 0) { closeFrom(level); stack[level - 1].menu.focus(); } else closeMenus();
      break;
    case 'ArrowDown': stop(); setActive(level, enabled[(idx + 1) % enabled.length]); break;
    case 'ArrowUp': stop(); setActive(level, enabled[(idx - 1 + enabled.length) % enabled.length]); break;
    case 'Home': stop(); setActive(level, enabled[0]); break;
    case 'End': stop(); setActive(level, enabled[enabled.length - 1]); break;
    case 'ArrowRight':
      stop();
      if (m.active && m.active._item.submenu) openSub(level, m.active).then(() => {
        const sub = stack[level + 1];
        if (sub) setActive(level + 1, sub.rows.find((r) => !r._item.disabled));
      });
      break;
    case 'ArrowLeft':
      stop();
      if (level > 0) closeFrom(level);
      break;
    case 'Enter':
    case ' ':
      stop();
      if (m.active) m.active.click();
      break;
    case 'Tab': stop(); break;
    default:
      if (e.key.length === 1 && /\S/.test(e.key)) {
        const ch = e.key.toLowerCase();
        const start = idx + 1;
        for (let i = 0; i < enabled.length; i++) {
          const r = enabled[(start + i) % enabled.length];
          if (r.textContent.trim().toLowerCase().startsWith(ch)) { setActive(level, r); break; }
        }
        stop();
      }
  }
}

/**
 * Show a menu. `at` is { x, y } (context menu) or { anchor: Element } (drop-down).
 * Resolves when the menu closes.
 */
export function showMenu(items, at, opts = {}) {
  closeMenus();
  restoreFocus = document.activeElement;
  layer = h('div', { class: 'menu-layer' });
  layer.addEventListener('mousedown', (e) => { if (e.target === layer) { e.preventDefault(); closeMenus(); } });
  layer.addEventListener('contextmenu', (e) => { e.preventDefault(); closeMenus(); });
  layer.addEventListener('wheel', (e) => { if (e.target === layer) closeMenus(); }, { passive: true });
  layer.addEventListener('keydown', onKey, true);
  document.body.append(layer);
  const m = build(items, 0);
  stack = [m];
  layer.append(m.menu);
  if (at.anchor) {
    const r = at.anchor.getBoundingClientRect();
    position(m.menu, { x: opts.alignRight ? r.right - m.menu.offsetWidth : r.left, y: r.bottom + 4, above: r.top - 4 });
  } else {
    position(m.menu, { x: at.x, y: at.y, flipX: at.x, above: at.y });
  }
  m.menu.focus({ preventScroll: true });
  if (opts.keyboard) setActive(0, m.rows.find((r) => !r._item.disabled));
  return new Promise((resolve) => { resolveClose = resolve; });
}

window.addEventListener('blur', () => closeMenus());
window.addEventListener('resize', () => closeMenus());
