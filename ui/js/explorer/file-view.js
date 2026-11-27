/**
 * The file list: seven Windows 11 layouts (extra large / large / medium /
 * small icons, list, details, tiles), virtualised so a folder of 100 000
 * entries renders as fast as one of ten. Selection, rubber band, keyboard
 * navigation, type-ahead, inline rename and drag-and-drop live here; what
 * the actions *do* is up to the owner (callbacks in `opts`).
 */
import { h, clear, clamp, splitName } from '../lib/dom.js';
import { icon } from '../lib/icons.js';
import { fileIcon, thumbUrl } from '../lib/file-icons.js';
import { t, formatDate, formatSize } from '../lib/i18n.js';
import { store, typeName, subscribe } from './store.js';
import { fontScale } from '../lib/theme.js';
import { dropEffectFor, nativeDropEffect, showDropHint, hideDropHint, droppedPaths, setInternalDrag, internalDrag } from './dnd.js';

export const MODES = ['xl', 'large', 'medium', 'small', 'list', 'details', 'tiles'];

const GRID = {
  xl: { cw: 276, ch: 304, icon: 256 },
  large: { cw: 124, ch: 152, icon: 96 },
  medium: { cw: 92, ch: 100, icon: 48 },
  small: { cw: 244, ch: 26, icon: 16, row: true },
  tiles: { cw: 284, ch: 70, icon: 48, tile: true },
};
const PAD = 8;
const HEADER_H = 32;
const LIST_COL_W = 264;

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function fold(s) { return s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase(); }

// Thumbnails that genuinely failed (404: none can be made) are not asked for
// again during this session; those that loaded once are shown straight away
// when their item scrolls back into view.
const thumbFailed = new Set();
const thumbOk = new Set();

export function compareEntries(a, b, sort, foldersFirst) {
  if (foldersFirst) {
    const ad = a.kind === 'dir' ? 0 : 1;
    const bd = b.kind === 'dir' ? 0 : 1;
    if (ad !== bd) return ad - bd;
  }
  let r = 0;
  switch (sort.key) {
    case 'mtime': r = (a.mtime || 0) - (b.mtime || 0); break;
    case 'size': r = (a.kind === 'dir' ? -1 : a.size || 0) - (b.kind === 'dir' ? -1 : b.size || 0); break;
    case 'type': r = collator.compare(typeName(a), typeName(b)); break;
    case 'deletedAt': r = (a.deletedAt || 0) - (b.deletedAt || 0); break;
    case 'location': r = collator.compare(a.location || '', b.location || ''); break;
    case 'original': r = collator.compare(a.originalDir || '', b.originalDir || ''); break;
    default: r = 0;
  }
  if (r === 0) r = collator.compare(a.name, b.name);
  return r * sort.dir;
}

export class FileView {
  /**
   * opts: {
   *   columns: () => [{ key, label, width, align }],
   *   onOpen(entries, event), onContextMenu(event, hasItem), onSelectionChange(),
   *   onDrop(paths, targetDir, effect), onRename(entry, name), onDragOut(paths),
   *   dropDir(entry|null) -> dir|null, onZoom(delta), onColumnResize(key, w), onSort(key),
   *   displayName(entry), emptyText
   * }
   */
  constructor(opts) {
    this.opts = opts;
    this.el = h('div', { class: 'fv', tabindex: '0', role: 'listbox', 'aria-multiselectable': 'true' });
    this.header = h('div', { class: 'fv-header', role: 'row', hidden: true });
    this.canvas = h('div', { class: 'fv-canvas' });
    this.emptyEl = h('div', { class: 'fv-empty', hidden: true });
    this.el.append(this.header, this.canvas, this.emptyEl);
    this.all = [];
    this.items = [];
    this.index = new Map();
    this.selected = new Set();
    this.focusIdx = -1;
    this.anchorIdx = -1;
    this.mode = 'details';
    this.sort = { key: 'name', dir: 1 };
    this.filter = '';
    this.rendered = new Map();
    this.metrics = null;
    this.renaming = null;
    this.typeAhead = '';
    this.typeAheadTimer = null;
    this.dropTargetEl = null;
    this.loading = false;

    this.el.addEventListener('scroll', () => this.render(), { passive: true });
    this.resizeObs = new ResizeObserver(() => { this.metrics = null; this.render(); });
    this.resizeObs.observe(this.el);
    this.el.addEventListener('mousedown', (e) => this.onMouseDown(e));
    this.el.addEventListener('dblclick', (e) => this.onDblClick(e));
    this.el.addEventListener('auxclick', (e) => this.onAuxClick(e));
    this.el.addEventListener('contextmenu', (e) => this.onContextMenu(e));
    this.el.addEventListener('keydown', (e) => this.onKeyDown(e));
    this.el.addEventListener('focus', () => this.el.classList.add('focused'));
    this.el.addEventListener('blur', () => this.el.classList.remove('focused'));
    this.el.addEventListener('dragstart', (e) => this.onDragStart(e));
    this.el.addEventListener('dragover', (e) => this.onDragOver(e));
    this.el.addEventListener('dragleave', (e) => { if (!this.el.contains(e.relatedTarget)) this.clearDropTarget(); });
    this.el.addEventListener('drop', (e) => this.onDrop(e));
    this.el.addEventListener('wheel', (e) => {
      if (e.ctrlKey) { e.preventDefault(); this.opts.onZoom && this.opts.onZoom(e.deltaY < 0 ? 1 : -1); }
    }, { passive: false });
    this.unsubs = [
      subscribe('mimeNames', () => { if (this.mode === 'details' || this.mode === 'tiles') this.refreshVisible(); if (this.sort.key === 'type') this.resort(); }),
    ];
  }

  dispose() {
    this.resizeObs.disconnect();
    this.unsubs.forEach((u) => u());
    this.el.remove();
  }

  // ── Data ─────────────────────────────────────────────────────────────

  setEntries(entries, { keepSelection = true, select = null, focus = null } = {}) {
    const prevFocusPath = this.items[this.focusIdx]?.path;
    this.all = entries;
    this.loading = false;
    this.applyFilterAndSort();
    if (!keepSelection) this.selected.clear();
    else for (const p of [...this.selected]) if (!this.index.has(p)) this.selected.delete(p);
    if (select) {
      this.selected = new Set(select.filter((p) => this.index.has(p)));
      const f = focus || select[0];
      if (f && this.index.has(f)) { this.focusIdx = this.index.get(f); this.anchorIdx = this.focusIdx; }
    } else if (prevFocusPath && this.index.has(prevFocusPath)) {
      this.focusIdx = this.index.get(prevFocusPath);
    } else {
      this.focusIdx = this.items.length ? Math.min(this.focusIdx, this.items.length - 1) : -1;
    }
    this.clearRendered();
    this.render();
    if (select && this.focusIdx >= 0) this.scrollToIndex(this.focusIdx);
    this.opts.onSelectionChange && this.opts.onSelectionChange();
  }

  /** Append entries (streamed search results). */
  appendEntries(entries) {
    this.all = this.all.concat(entries);
    const visible = this.filterFn ? entries.filter(this.filterFn) : entries;
    // Keep the order the results arrive in: re-sorting would make rows jump.
    for (const e of visible) { this.index.set(e.path, this.items.length); this.items.push(e); }
    this.metrics = null;
    this.render();
  }

  setLoading(on) {
    this.loading = on;
    this.render();
  }

  setMode(mode) {
    if (!MODES.includes(mode) || mode === this.mode) return;
    this.mode = mode;
    this.el.setAttribute('role', mode === 'details' ? 'grid' : 'listbox');
    this.metrics = null;
    this.clearRendered();
    this.render();
    if (this.focusIdx >= 0) this.scrollToIndex(this.focusIdx);
  }

  setSort(key, dir) {
    this.sort = { key, dir };
    this.resort();
  }

  resort() {
    const focusPath = this.items[this.focusIdx]?.path;
    this.applyFilterAndSort();
    if (focusPath && this.index.has(focusPath)) this.focusIdx = this.index.get(focusPath);
    this.clearRendered();
    this.render();
  }

  setFilter(text) {
    this.filter = text || '';
    this.resort();
  }

  applyFilterAndSort() {
    const s = store.settings;
    const showHidden = s.showHidden;
    const q = this.filter ? fold(this.filter) : '';
    this.filterFn = (e) => (showHidden || !e.hidden) && (!q || fold(e.name).includes(q));
    const list = this.all.filter(this.filterFn);
    if (!this.keepOrder) list.sort((a, b) => compareEntries(a, b, this.sort, s.foldersFirst && this.sort.key !== 'location'));
    this.items = list;
    this.index = new Map(list.map((e, i) => [e.path, i]));
    this.metrics = null;
  }

  // ── Selection ────────────────────────────────────────────────────────

  selectedEntries() {
    const out = [];
    for (const p of this.selected) { const i = this.index.get(p); if (i !== undefined) out.push(this.items[i]); }
    return out.sort((a, b) => this.index.get(a.path) - this.index.get(b.path));
  }

  focusedEntry() { return this.items[this.focusIdx] || null; }

  selectOnly(idx) {
    this.selected = new Set(idx >= 0 && this.items[idx] ? [this.items[idx].path] : []);
    this.focusIdx = idx;
    this.anchorIdx = idx;
    this.selectionChanged();
  }

  selectRange(from, to, additive) {
    if (!additive) this.selected.clear();
    const [a, b] = from <= to ? [from, to] : [to, from];
    for (let i = Math.max(0, a); i <= b && i < this.items.length; i++) this.selected.add(this.items[i].path);
    this.focusIdx = to;
    this.selectionChanged();
  }

  toggle(idx) {
    const p = this.items[idx]?.path;
    if (!p) return;
    if (this.selected.has(p)) this.selected.delete(p); else this.selected.add(p);
    this.focusIdx = idx;
    this.anchorIdx = idx;
    this.selectionChanged();
  }

  selectAll() {
    this.selected = new Set(this.items.map((e) => e.path));
    this.selectionChanged();
  }

  invertSelection() {
    this.selected = new Set(this.items.filter((e) => !this.selected.has(e.path)).map((e) => e.path));
    this.selectionChanged();
  }

  clearSelection() {
    if (!this.selected.size) return;
    this.selected.clear();
    this.selectionChanged();
  }

  selectPaths(paths, { focus = true, scroll = true } = {}) {
    this.selected = new Set(paths.filter((p) => this.index.has(p)));
    const first = paths.find((p) => this.index.has(p));
    if (first && focus) { this.focusIdx = this.index.get(first); this.anchorIdx = this.focusIdx; }
    this.selectionChanged();
    if (first && scroll) this.scrollToIndex(this.index.get(first));
  }

  selectionChanged() {
    for (const [p, el] of this.rendered) {
      const sel = this.selected.has(p);
      el.classList.toggle('selected', sel);
      el.setAttribute('aria-selected', String(sel));
      el.classList.toggle('focus', this.index.get(p) === this.focusIdx);
    }
    this.opts.onSelectionChange && this.opts.onSelectionChange();
  }

  // ── Layout ───────────────────────────────────────────────────────────

  rowHeight() {
    return parseInt(getComputedStyle(document.documentElement).getPropertyValue('--row-h'), 10) || 30;
  }

  computeMetrics() {
    const W = this.el.clientWidth;
    const H = this.el.clientHeight;
    const n = this.items.length;
    const m = { W, H, n, mode: this.mode };
    if (this.mode === 'details') {
      const cols = this.opts.columns();
      const total = cols.reduce((s, c) => s + c.width, 0) + PAD * 2;
      m.rowH = this.rowHeight();
      m.top = HEADER_H + 2;
      m.cols = cols;
      m.itemW = Math.max(W - PAD * 2, total - PAD * 2);
      m.contentW = Math.max(W, total);
      m.contentH = m.top + n * m.rowH + PAD;
    } else if (this.mode === 'list') {
      m.rowH = Math.max(22, this.rowHeight() - 6);
      m.rows = Math.max(1, Math.floor((H - PAD * 2 - 14) / m.rowH));
      m.colW = Math.round(LIST_COL_W * Math.max(1, fontScale()));
      const ncols = Math.ceil(n / m.rows);
      m.contentW = PAD * 2 + ncols * m.colW;
      m.contentH = H - 14;
    } else {
      const base = GRID[this.mode];
      // Bigger text needs taller cells (two lines of names, three in tiles)
      // and a little more width so names wrap less.
      const k = Math.max(1, fontScale()) - 1;
      const g = {
        ...base,
        cw: Math.round(base.cw * (1 + k / 2)),
        ch: base.row ? Math.round(base.ch * (1 + k)) : base.tile ? Math.round(base.ch + 45 * k) : Math.round(base.ch + 32 * k),
      };
      m.g = g;
      m.cols = Math.max(1, Math.floor((W - PAD * 2) / g.cw));
      m.cw = g.row || g.tile ? Math.max(g.cw, Math.floor((W - PAD * 2) / m.cols)) : g.cw;
      if (g.row || g.tile) m.cw = Math.min(m.cw, g.cw + 80);
      m.ch = g.ch;
      m.contentW = W;
      m.contentH = PAD * 2 + Math.ceil(n / m.cols) * m.ch;
    }
    return m;
  }

  rectOf(i, m = this.metrics) {
    if (m.mode === 'details') return { x: PAD, y: m.top + i * m.rowH, w: m.itemW, h: m.rowH - 2 };
    if (m.mode === 'list') return { x: PAD + Math.floor(i / m.rows) * m.colW, y: PAD + (i % m.rows) * m.rowH, w: m.colW - 8, h: m.rowH - 2 };
    return { x: PAD + (i % m.cols) * m.cw, y: PAD + Math.floor(i / m.cols) * m.ch, w: m.cw - 4, h: m.ch - 4 };
  }

  /** Indices of items intersecting a content-space rectangle. */
  indicesIn(x1, y1, x2, y2, m = this.metrics) {
    const out = [];
    let first;
    let last;
    if (m.mode === 'details') {
      first = Math.floor((y1 - m.top) / m.rowH);
      last = Math.floor((y2 - m.top) / m.rowH);
    } else if (m.mode === 'list') {
      first = Math.floor((x1 - PAD) / m.colW) * m.rows;
      last = (Math.floor((x2 - PAD) / m.colW) + 1) * m.rows - 1;
    } else {
      first = Math.floor((y1 - PAD) / m.ch) * m.cols;
      last = (Math.floor((y2 - PAD) / m.ch) + 1) * m.cols - 1;
    }
    first = Math.max(0, first);
    last = Math.min(this.items.length - 1, last);
    for (let i = first; i <= last; i++) {
      const r = this.rectOf(i, m);
      if (r.x < x2 && r.x + r.w > x1 && r.y < y2 && r.y + r.h > y1) out.push(i);
    }
    return out;
  }

  visibleRange(m) {
    const st = this.el.scrollTop;
    const sl = this.el.scrollLeft;
    if (m.mode === 'details') {
      const a = Math.floor((st - m.top) / m.rowH) - 4;
      const b = Math.ceil((st + m.H - m.top) / m.rowH) + 4;
      return [Math.max(0, a), Math.min(m.n - 1, b)];
    }
    if (m.mode === 'list') {
      const a = (Math.floor((sl - PAD) / m.colW) - 1) * m.rows;
      const b = (Math.ceil((sl + m.W - PAD) / m.colW) + 1) * m.rows;
      return [Math.max(0, a), Math.min(m.n - 1, b)];
    }
    const a = (Math.floor((st - PAD) / m.ch) - 2) * m.cols;
    const b = (Math.ceil((st + m.H - PAD) / m.ch) + 2) * m.cols;
    return [Math.max(0, a), Math.min(m.n - 1, b)];
  }

  // ── Rendering ────────────────────────────────────────────────────────

  clearRendered() {
    for (const el of this.rendered.values()) el.remove();
    this.rendered.clear();
  }

  refreshVisible() { this.clearRendered(); this.render(); }

  render() {
    if (!this.el.isConnected || !this.el.clientWidth) return;
    if (!this.metrics || this.metrics.n !== this.items.length || this.metrics.W !== this.el.clientWidth || this.metrics.H !== this.el.clientHeight) {
      this.metrics = this.computeMetrics();
    }
    const m = this.metrics;
    this.canvas.style.width = `${m.contentW}px`;
    this.canvas.style.height = `${m.contentH - (m.mode === 'details' ? HEADER_H : 0)}px`;
    this.renderHeader(m);
    this.el.classList.toggle('checkboxes', !!store.settings.checkboxes);

    this.emptyEl.hidden = this.items.length > 0 || this.loading;
    if (!this.emptyEl.hidden) this.emptyEl.textContent = this.filter ? t('view.noMatch') : (this.opts.emptyText || t('view.empty'));
    if (this.loadingEl) this.loadingEl.hidden = !this.loading;
    else if (this.loading) { this.loadingEl = h('div', { class: 'fv-loading' }, h('div', { class: 'spinner' })); this.el.append(this.loadingEl); }

    if (!m.n) { this.clearRendered(); return; }
    const [a, b] = this.visibleRange(m);
    const keep = new Set();
    const yOffset = m.mode === 'details' ? HEADER_H : 0;
    for (let i = a; i <= b; i++) {
      const e = this.items[i];
      keep.add(e.path);
      let el = this.rendered.get(e.path);
      if (!el || el._entry !== e) {
        if (el) el.remove();
        el = this.createItem(e, m);
        this.rendered.set(e.path, el);
        this.canvas.append(el);
      }
      const r = this.rectOf(i, m);
      el.style.transform = `translate(${r.x}px, ${r.y - yOffset}px)`;
      if (el._w !== r.w || el._h !== r.h) { el.style.width = `${r.w}px`; el.style.height = `${r.h}px`; el._w = r.w; el._h = r.h; }
      el.classList.toggle('focus', i === this.focusIdx);
      el.setAttribute('aria-posinset', i + 1);
    }
    for (const [p, el] of this.rendered) {
      if (!keep.has(p)) {
        // Abort a thumbnail still loading. Detach its handlers first: clearing
        // src fires "error", which must not count as a failed thumbnail.
        const img = el.querySelector('.fi-icon')?._thumb;
        if (img) { img.onload = null; img.onerror = null; img.removeAttribute('src'); }
        el.remove();
        this.rendered.delete(p);
      }
    }
    if (this.renaming) this.positionRename();
  }

  renderHeader(m) {
    const show = m.mode === 'details';
    this.header.hidden = !show;
    if (!show) return;
    const sig = m.cols.map((c) => `${c.key}:${c.width}`).join('|') + `|${this.sort.key}:${this.sort.dir}`;
    if (this.header._sig === sig) return;
    this.header._sig = sig;
    clear(this.header);
    this.header.style.paddingLeft = `${PAD}px`;
    for (const c of m.cols) {
      const col = h('div', { class: ['fv-col', c.align === 'right' && 'right'], role: 'columnheader', style: { width: `${c.width}px` } },
        h('span', { class: 'label' }, c.label));
      if (this.sort.key === c.key) {
        col.setAttribute('aria-sort', this.sort.dir > 0 ? 'ascending' : 'descending');
        col.append(h('span', { class: 'sort' }, icon(this.sort.dir > 0 ? 'chevron_up' : 'chevron_down', 12)));
      }
      col.addEventListener('click', (e) => { if (!e.target.classList.contains('resizer')) this.opts.onSort && this.opts.onSort(c.key); });
      const rz = h('div', { class: 'resizer' });
      rz.addEventListener('mousedown', (e) => this.startColumnResize(e, c));
      rz.addEventListener('dblclick', (e) => { e.stopPropagation(); this.autoSizeColumn(c); });
      col.append(rz);
      this.header.append(col);
    }
    this.header.append(h('div', { class: 'fv-col-fill' }));
  }

  startColumnResize(e, col) {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = col.width;
    const move = (ev) => {
      col.width = clamp(startW + ev.clientX - startX, 60, 1200);
      this.metrics = null;
      this.header._sig = null;
      this.clearRendered();
      this.render();
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      this.opts.onColumnResize && this.opts.onColumnResize(col.key, col.width);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  }

  autoSizeColumn(col) {
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.font = `12px ${getComputedStyle(document.body).fontFamily}`;
    let w = 60;
    for (const e of this.items.slice(0, 2000)) {
      const text = this.cellText(e, col.key);
      w = Math.max(w, ctx.measureText(text).width + (col.key === 'name' ? 52 : 24));
    }
    col.width = Math.min(800, Math.ceil(w));
    this.metrics = null;
    this.header._sig = null;
    this.clearRendered();
    this.render();
    this.opts.onColumnResize && this.opts.onColumnResize(col.key, col.width);
  }

  displayName(e) { return this.opts.displayName ? this.opts.displayName(e) : e.name; }

  cellText(e, key) {
    switch (key) {
      case 'name': return this.displayName(e);
      case 'mtime': return formatDate(e.mtime);
      case 'btime': return formatDate(e.btime);
      case 'type': return typeName(e);
      case 'size': return e.kind === 'dir' ? '' : formatSize(e.size);
      case 'location': return e.location || '';
      case 'original': return e.originalDir || '';
      case 'deletedAt': return formatDate(e.deletedAt);
      default: return '';
    }
  }

  iconFor(e, size) {
    const box = h('span', { class: 'fi-icon', style: size > 16 ? { width: `${size}px`, height: `${size}px` } : null });
    box.append(fileIcon(e, size));
    if (size >= 32) {
      const url = thumbUrl(e, size * (window.devicePixelRatio || 1));
      const key = url && `${e.path}|${e.mtime}`;
      if (url && !thumbFailed.has(key)) {
        const img = h('img', { class: 'fi-thumb', alt: '', draggable: false, decoding: 'async' });
        img.style.maxWidth = `${size}px`;
        img.style.maxHeight = `${size}px`;
        if (thumbOk.has(key)) {
          // Seen before: in the HTTP cache, no point flashing the generic icon first.
          box.replaceChildren(img);
        } else {
          img.onload = () => { thumbOk.add(key); if (box.firstChild !== img) box.replaceChildren(img); };
        }
        img.onerror = () => { thumbFailed.add(key); thumbOk.delete(key); box.replaceChildren(fileIcon(e, size)); };
        box._thumb = img;
        img.src = url;
      }
    }
    return box;
  }

  createItem(e, m) {
    const cut = store.cut.has(e.path);
    const sel = this.selected.has(e.path);
    const name = this.displayName(e);
    const cls = ['fv-item', sel && 'selected', cut && 'cut', e.hidden && 'hidden-file'];
    let el;
    const check = h('span', { class: 'fi-check', 'aria-hidden': 'true' }, sel ? icon('checkmark', 12) : null);
    if (m.mode === 'details') {
      el = h('div', { class: [...cls, 'detail'], role: 'row' });
      for (const c of m.cols) {
        if (c.key === 'name') {
          el.append(h('div', { class: 'cell name', role: 'gridcell', style: { width: `${c.width}px` } },
            store.settings.checkboxes ? check : null,
            this.iconFor(e, 16), h('span', { class: 'fi-name' }, name)));
        } else {
          el.append(h('div', { class: ['cell', c.align === 'right' && 'right'], role: 'gridcell', style: { width: `${c.width}px` } }, this.cellText(e, c.key)));
        }
      }
    } else if (m.mode === 'list' || (m.g && m.g.row)) {
      el = h('div', { class: [...cls, 'row'], role: 'option' }, store.settings.checkboxes ? check : null,
        this.iconFor(e, 16), h('span', { class: 'fi-name' }, name));
    } else if (m.g.tile) {
      el = h('div', { class: [...cls, 'tile'], role: 'option' }, check, this.iconFor(e, 48),
        h('div', { class: 'fi-text' },
          h('span', { class: 'fi-name' }, name),
          h('span', { class: 'fi-meta' }, typeName(e)),
          e.kind === 'file' ? h('span', { class: 'fi-meta' }, formatSize(e.size)) : null));
    } else {
      el = h('div', { class: [...cls, 'grid'], role: 'option', style: { '--icon': `${m.g.icon}px` } }, check,
        this.iconFor(e, m.g.icon), h('span', { class: 'fi-name' }, name));
    }
    el._entry = e;
    el.dataset.path = e.path;
    el.draggable = true;
    el.setAttribute('aria-selected', String(sel));
    el.setAttribute('aria-label', name);
    el.title = this.tooltipFor(e);
    return el;
  }

  tooltipFor(e) {
    const lines = [e.name, `${t('col.type')}: ${typeName(e)}`];
    if (e.kind === 'file') lines.push(`${t('col.size')}: ${formatSize(e.size)}`);
    if (e.mtime) lines.push(`${t('col.mtime')}: ${formatDate(e.mtime)}`);
    if (e.isLink && e.target) lines.push(`${t('props.target')}: ${e.target}`);
    if (e.location) lines.push(e.location);
    return lines.join('\n');
  }

  updateCutState() {
    for (const [p, el] of this.rendered) el.classList.toggle('cut', store.cut.has(p));
  }

  scrollToIndex(i) {
    if (!this.metrics) this.metrics = this.computeMetrics();
    const m = this.metrics;
    if (i < 0 || i >= m.n) return;
    const r = this.rectOf(i, m);
    const top = m.mode === 'details' ? HEADER_H : 0;
    const el = this.el;
    if (r.y - top < el.scrollTop) el.scrollTop = r.y - top - 4;
    else if (r.y + r.h > el.scrollTop + el.clientHeight) el.scrollTop = r.y + r.h - el.clientHeight + 4;
    if (m.mode === 'list') {
      if (r.x < el.scrollLeft) el.scrollLeft = r.x - 4;
      else if (r.x + r.w > el.scrollLeft + el.clientWidth) el.scrollLeft = r.x + r.w - el.clientWidth + 8;
    }
    this.render();
  }

  // ── Mouse ────────────────────────────────────────────────────────────

  itemIndexAt(target) {
    const el = target.closest && target.closest('.fv-item');
    if (!el || !this.el.contains(el)) return -1;
    const i = this.index.get(el.dataset.path);
    return i === undefined ? -1 : i;
  }

  contentPoint(e) {
    const r = this.el.getBoundingClientRect();
    const y = e.clientY - r.top + this.el.scrollTop;
    return { x: e.clientX - r.left + this.el.scrollLeft, y };
  }

  onMouseDown(e) {
    if (e.target.closest('.rename-input') || e.target.closest('.fv-header')) return;
    if (this.renaming) this.commitRename();
    if (e.button !== 0 && e.button !== 2) return;
    const idx = this.itemIndexAt(e.target);
    if (e.target.closest('.fi-check') && idx >= 0 && e.button === 0) {
      e.preventDefault();
      this.toggle(idx);
      this.el.focus({ preventScroll: true });
      return;
    }
    this.pendingSelectOnly = -1;
    this.pendingToggle = -1;
    if (idx >= 0) {
      const sel = this.selected.has(this.items[idx].path);
      if (e.button === 2) {
        if (!sel) this.selectOnly(idx);
      } else if (e.shiftKey) {
        this.selectRange(this.anchorIdx >= 0 ? this.anchorIdx : idx, idx, e.ctrlKey);
      } else if (e.ctrlKey) {
        if (sel) this.pendingToggle = idx; else this.toggle(idx);
      } else if (!sel) {
        this.selectOnly(idx);
      } else {
        this.pendingSelectOnly = idx;
        this.focusIdx = idx;
        this.anchorIdx = idx;
        this.selectionChanged();
      }
      const up = () => {
        window.removeEventListener('mouseup', up);
        if (this.pendingSelectOnly >= 0) this.selectOnly(this.pendingSelectOnly);
        if (this.pendingToggle >= 0) this.toggle(this.pendingToggle);
        this.pendingSelectOnly = -1;
        this.pendingToggle = -1;
      };
      window.addEventListener('mouseup', up);
    } else if (e.button === 0) {
      if (e.target !== this.el && e.target !== this.canvas && !e.target.classList.contains('fv-empty')) return;
      // Clicks on the scrollbars land on the container itself, outside its client box.
      const r = this.el.getBoundingClientRect();
      if (e.clientX > r.left + this.el.clientWidth || e.clientY > r.top + this.el.clientHeight) return;
      e.preventDefault();
      this.startBand(e);
    } else if (e.button === 2 && !e.ctrlKey) {
      this.clearSelection();
    }
    this.el.focus({ preventScroll: true });
  }

  startBand(e) {
    const base = e.ctrlKey || e.shiftKey ? new Set(this.selected) : new Set();
    if (!e.ctrlKey && !e.shiftKey) this.clearSelection();
    const start = this.contentPoint(e);
    const band = h('div', { class: 'fv-band' });
    let moved = false;
    let last = e;
    let scrollTimer = null;
    const yOffset = this.mode === 'details' ? HEADER_H : 0;
    const update = () => {
      const p = this.contentPoint(last);
      const x1 = Math.min(start.x, p.x);
      const y1 = Math.min(start.y, p.y);
      const x2 = Math.max(start.x, p.x);
      const y2 = Math.max(start.y, p.y);
      if (!moved && Math.abs(x2 - x1) + Math.abs(y2 - y1) < 4) return;
      if (!moved) { moved = true; this.canvas.append(band); }
      Object.assign(band.style, { left: `${x1}px`, top: `${y1 - yOffset}px`, width: `${x2 - x1}px`, height: `${y2 - y1}px` });
      const hit = this.indicesIn(x1, y1, x2, y2);
      const next = new Set(base);
      for (const i of hit) {
        const p2 = this.items[i].path;
        if (e.ctrlKey && base.has(p2)) next.delete(p2); else next.add(p2);
      }
      this.selected = next;
      if (hit.length) this.focusIdx = hit[hit.length - 1];
      this.selectionChanged();
    };
    const autoScroll = () => {
      const r = this.el.getBoundingClientRect();
      let dy = 0;
      let dx = 0;
      if (last.clientY < r.top + 24) dy = -20; else if (last.clientY > r.bottom - 24) dy = 20;
      if (this.mode === 'list') { if (last.clientX < r.left + 24) dx = -20; else if (last.clientX > r.right - 24) dx = 20; }
      if (dy || dx) { this.el.scrollTop += dy; this.el.scrollLeft += dx; update(); }
    };
    const move = (ev) => { last = ev; update(); };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      clearInterval(scrollTimer);
      band.remove();
    };
    scrollTimer = setInterval(autoScroll, 40);
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  }

  onDblClick(e) {
    const idx = this.itemIndexAt(e.target);
    if (idx < 0 || e.target.closest('.rename-input')) return;
    this.opts.onOpen && this.opts.onOpen([this.items[idx]], e);
  }

  onAuxClick(e) {
    if (e.button !== 1) return;
    const idx = this.itemIndexAt(e.target);
    if (idx >= 0 && this.items[idx].kind === 'dir') {
      e.preventDefault();
      this.opts.onOpen && this.opts.onOpen([this.items[idx]], { newTab: true });
    }
  }

  onContextMenu(e) {
    e.preventDefault();
    if (e.target.closest('.rename-input')) return;
    const idx = this.itemIndexAt(e.target);
    if (e.target.closest('.fv-header')) { this.opts.onHeaderMenu && this.opts.onHeaderMenu(e); return; }
    this.opts.onContextMenu && this.opts.onContextMenu(e, idx >= 0);
  }

  // ── Keyboard ─────────────────────────────────────────────────────────

  onKeyDown(e) {
    if (this.renaming) return;
    const n = this.items.length;
    const m = this.metrics || (this.metrics = this.computeMetrics());
    let next = null;
    const cur = this.focusIdx < 0 ? -1 : this.focusIdx;
    const pageItems = () => {
      if (m.mode === 'details') return Math.max(1, Math.floor(m.H / m.rowH) - 1);
      if (m.mode === 'list') return m.rows;
      return Math.max(1, Math.floor(m.H / m.ch)) * m.cols;
    };
    const step = (dir) => {
      if (m.mode === 'details') return dir === 'up' ? -1 : dir === 'down' ? 1 : 0;
      if (m.mode === 'list') return { up: -1, down: 1, left: -m.rows, right: m.rows }[dir];
      return { up: -m.cols, down: m.cols, left: -1, right: 1 }[dir];
    };
    switch (e.key) {
      case 'ArrowUp': next = cur < 0 ? 0 : cur + step('up'); break;
      case 'ArrowDown': next = cur < 0 ? 0 : cur + step('down'); break;
      case 'ArrowLeft': if (m.mode === 'details') return; next = cur < 0 ? 0 : cur + step('left'); break;
      case 'ArrowRight': if (m.mode === 'details') return; next = cur < 0 ? 0 : cur + step('right'); break;
      case 'Home': next = 0; break;
      case 'End': next = n - 1; break;
      case 'PageUp': next = cur - pageItems(); break;
      case 'PageDown': next = cur + pageItems(); break;
      case ' ':
        if (e.ctrlKey && cur >= 0) { e.preventDefault(); this.toggle(cur); return; }
        if (!this.typeAhead) { e.preventDefault(); this.opts.onQuickLook && this.opts.onQuickLook(); return; }
        break;
      case 'Enter':
        if (e.altKey) return; // Alt+Enter is Properties
        e.preventDefault();
        if (this.selected.size) this.opts.onOpen && this.opts.onOpen(this.selectedEntries(), e);
        return;
      default: break;
    }
    if (next !== null) {
      e.preventDefault();
      if (!n) return;
      next = clamp(next, 0, n - 1);
      if (e.shiftKey) this.selectRange(this.anchorIdx >= 0 ? this.anchorIdx : cur < 0 ? 0 : cur, next, e.ctrlKey);
      else if (e.ctrlKey) { this.focusIdx = next; this.selectionChanged(); }
      else this.selectOnly(next);
      this.scrollToIndex(next);
      return;
    }
    if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey && /\S| /.test(e.key)) {
      e.preventDefault();
      clearTimeout(this.typeAheadTimer);
      this.typeAhead += e.key;
      this.typeAheadTimer = setTimeout(() => { this.typeAhead = ''; }, 900);
      const q = fold(this.typeAhead);
      const same = q.length > 1 && [...q].every((c) => c === q[0]);
      const start = same || this.typeAhead.length === 1 ? cur + 1 : Math.max(0, cur);
      const needle = same ? q[0] : q;
      for (let k = 0; k < n; k++) {
        const i = (start + k) % n;
        if (fold(this.displayName(this.items[i])).startsWith(needle)) { this.selectOnly(i); this.scrollToIndex(i); break; }
      }
    }
  }

  // ── Inline rename ────────────────────────────────────────────────────

  beginRename(path) {
    const idx = this.index.get(path);
    if (idx === undefined) return;
    this.selectOnly(idx);
    this.scrollToIndex(idx);
    const e = this.items[idx];
    const grid = !(this.mode === 'details' || this.mode === 'list' || this.mode === 'small' || this.mode === 'tiles');
    const input = h(grid ? 'textarea' : 'input', { class: 'rename-input', spellcheck: false, rows: grid ? 1 : null });
    input.value = e.name;
    this.renaming = { path, input, entry: e, grid };
    this.canvas.append(input);
    this.positionRename();
    input.focus();
    const [stem] = splitName(e.name);
    if (e.kind === 'dir' || stem === e.name) input.select(); else input.setSelectionRange(0, stem.length);
    const autosize = () => { if (grid) { input.style.height = 'auto'; input.style.height = `${input.scrollHeight}px`; } };
    autosize();
    input.addEventListener('input', autosize);
    input.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Enter') { ev.preventDefault(); this.commitRename(); }
      else if (ev.key === 'Escape') { ev.preventDefault(); this.cancelRename(); }
      else if (ev.key === 'Tab') { ev.preventDefault(); this.commitRename(ev.shiftKey ? -1 : 1); }
    });
    input.addEventListener('blur', () => { if (this.renaming && this.renaming.input === input) this.commitRename(); });
    input.addEventListener('mousedown', (ev) => ev.stopPropagation());
    input.addEventListener('dblclick', (ev) => ev.stopPropagation());
    input.addEventListener('contextmenu', (ev) => ev.stopPropagation());
  }

  positionRename() {
    const r = this.renaming;
    if (!r) return;
    const el = this.rendered.get(r.path);
    if (!el) { r.input.style.display = 'none'; return; }
    r.input.style.display = '';
    const nameEl = el.querySelector('.fi-name');
    const cr = this.canvas.getBoundingClientRect();
    const nr = nameEl.getBoundingClientRect();
    const er = el.getBoundingClientRect();
    if (r.grid) {
      Object.assign(r.input.style, { left: `${er.left - cr.left + 2}px`, top: `${nr.top - cr.top - 2}px`, width: `${er.width - 4}px`, textAlign: 'center' });
    } else {
      const maxW = (this.mode === 'details' ? (this.metrics.cols.find((c) => c.key === 'name') || { width: 300 }).width : er.width) - (nr.left - er.left) - 4;
      Object.assign(r.input.style, { left: `${nr.left - cr.left - 3}px`, top: `${nr.top - cr.top - 3}px`, width: `${Math.max(120, maxW)}px` });
    }
  }

  async commitRename(move = 0) {
    const r = this.renaming;
    if (!r) return;
    this.renaming = null;
    const name = r.input.value.trim();
    r.input.remove();
    this.el.focus({ preventScroll: true });
    if (name && name !== r.entry.name) await (this.opts.onRename && this.opts.onRename(r.entry, name));
    if (move) {
      const idx = this.index.get(r.path) ?? this.focusIdx;
      const next = idx + move;
      if (next >= 0 && next < this.items.length) this.beginRename(this.items[next].path);
    }
  }

  cancelRename() {
    const r = this.renaming;
    if (!r) return;
    this.renaming = null;
    r.input.remove();
    this.el.focus({ preventScroll: true });
  }

  // ── Drag and drop ────────────────────────────────────────────────────

  onDragStart(e) {
    const idx = this.itemIndexAt(e.target);
    if (idx < 0 || this.renaming) { e.preventDefault(); return; }
    if (!this.selected.has(this.items[idx].path)) this.selectOnly(idx);
    this.pendingSelectOnly = -1;
    this.pendingToggle = -1;
    const paths = this.selectedEntries().map((x) => x.path);
    e.preventDefault();
    setInternalDrag(paths);
    this.opts.onDragOut && this.opts.onDragOut(paths);
  }

  dropTargetFor(e) {
    const idx = this.itemIndexAt(e.target);
    const drag = internalDrag();
    if (idx >= 0) {
      const it = this.items[idx];
      if (it.kind === 'dir' && !(drag && drag.includes(it.path))) {
        const dir = this.opts.dropDir ? this.opts.dropDir(it) : it.path;
        if (dir) return { dir, el: this.rendered.get(it.path), name: this.displayName(it) };
      }
    }
    const dir = this.opts.dropDir ? this.opts.dropDir(null) : null;
    return dir ? { dir, el: null, name: null } : null;
  }

  clearDropTarget() {
    if (this.dropTargetEl) this.dropTargetEl.classList.remove('drop-target');
    this.dropTargetEl = null;
    hideDropHint();
  }

  onDragOver(e) {
    if (!e.dataTransfer.types.includes('Files')) return;
    const target = this.dropTargetFor(e);
    if (!target) { e.dataTransfer.dropEffect = 'none'; this.clearDropTarget(); return; }
    const effect = dropEffectFor(e, target.dir);
    if (!effect) { e.dataTransfer.dropEffect = 'none'; this.clearDropTarget(); return; }
    e.preventDefault();
    e.dataTransfer.dropEffect = nativeDropEffect(e, effect);
    if (this.dropTargetEl !== target.el) {
      if (this.dropTargetEl) this.dropTargetEl.classList.remove('drop-target');
      this.dropTargetEl = target.el;
      if (target.el) target.el.classList.add('drop-target');
    }
    showDropHint(e, effect, target.name || this.opts.dirLabel?.() || '');
  }

  onDrop(e) {
    const target = this.dropTargetFor(e);
    this.clearDropTarget();
    if (!target) return;
    e.preventDefault();
    const paths = droppedPaths(e);
    if (!paths.length) return;
    const effect = dropEffectFor(e, target.dir, paths);
    if (effect) this.opts.onDrop && this.opts.onDrop(paths, target.dir, effect);
  }
}
