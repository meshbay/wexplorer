/**
 * Image viewer: fit / actual size, zoom around the cursor (wheel or
 * buttons), pan by dragging, rotation. Formats Chromium cannot decode
 * (HEIC, TIFF, RAW...) fall back to the largest freedesktop thumbnail.
 */
import { h, clamp, mediaUrl } from '../lib/dom.js';
import { icon } from '../lib/icons.js';
import { t } from '../lib/i18n.js';
import { tipped } from '../lib/tooltip.js';

export class ImageViewer {
  constructor(entry, { compact = false } = {}) {
    this.entry = entry;
    this.compact = compact;
    this.scale = 1;
    this.fit = true;
    this.rotation = 0;
    this.tx = 0;
    this.ty = 0;
    this.el = h('div', { class: ['iv', compact && 'compact'], tabindex: '0' });
    this.stage = h('div', { class: 'iv-stage' });
    this.img = h('img', { class: 'iv-img', alt: entry.name, draggable: false });
    this.stage.append(this.img);
    this.info = h('span', { class: 'iv-info' });
    this.zoomLabel = h('span', { class: 'iv-zoom' });
    this.notice = h('div', { class: 'iv-notice', hidden: true });
    this.el.append(this.stage, this.notice);
    if (!compact) this.el.append(this.buildToolbar());
    this.ro = new ResizeObserver(() => { if (this.fit) this.fitToView(); else this.apply(); });
    this.ro.observe(this.stage);
    this.stage.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    this.stage.addEventListener('mousedown', (e) => this.onDrag(e));
    this.stage.addEventListener('dblclick', (e) => { if (this.fit) this.zoomTo(1, e); else this.fitToView(); });
    this.el.addEventListener('keydown', (e) => this.onKey(e));
  }

  buildToolbar() {
    const btn = (ic, label, fn) => { const b = tipped(h('button', { class: 'icon-btn' }, icon(ic, 16)), label); b.onclick = fn; return b; };
    return h('div', { class: 'iv-toolbar' },
      btn('zoom_out', t('image.zoomOut'), () => this.zoomBy(1 / 1.25)),
      this.zoomLabel,
      btn('zoom_in', t('image.zoomIn'), () => this.zoomBy(1.25)),
      h('span', { class: 'vsep' }),
      btn('zoom_fit', t('image.fit'), () => this.fitToView()),
      btn('ratio_one_to_one', t('image.actual'), () => this.zoomTo(1)),
      h('span', { class: 'vsep' }),
      btn('arrow_rotate_counterclockwise', t('image.rotateLeft'), () => this.rotate(-90)),
      btn('arrow_rotate_clockwise', t('image.rotateRight'), () => this.rotate(90)),
      h('span', { style: { flex: 1 } }),
      this.info);
  }

  load() {
    return new Promise((resolve) => {
      this.img.onload = () => {
        this.nw = this.img.naturalWidth;
        this.nh = this.img.naturalHeight;
        this.info.textContent = this.nw ? `${this.nw} × ${this.nh} px` : '';
        this.fitToView();
        resolve(this);
      };
      this.img.onerror = () => {
        if (!this.triedThumb) {
          this.triedThumb = true;
          this.notice.hidden = false;
          this.notice.textContent = t('image.lowRes');
          this.img.src = mediaUrl('thumb', this.entry.path, { s: 'xx-large', m: Math.floor(this.entry.mtime || 0) });
          return;
        }
        this.notice.hidden = false;
        this.notice.textContent = t('image.unsupported');
        this.img.hidden = true;
        resolve(this);
      };
      this.img.src = mediaUrl('file', this.entry.path, { m: Math.floor(this.entry.mtime || 0) });
    });
  }

  dims() {
    const r = this.rotation % 180 !== 0;
    return { w: r ? this.nh : this.nw, h: r ? this.nw : this.nh };
  }

  fitToView() {
    if (!this.nw) return;
    const { w, h: hh } = this.dims();
    const sw = this.stage.clientWidth - (this.compact ? 8 : 32);
    const sh = this.stage.clientHeight - (this.compact ? 8 : 32);
    this.scale = Math.min(1, sw / w, sh / hh);
    if (this.compact || this.entry.category === 'image' && /svg/.test(this.entry.mime || '')) this.scale = Math.min(sw / w, sh / hh);
    this.fit = true;
    this.tx = 0;
    this.ty = 0;
    this.apply();
  }

  zoomTo(s, e) {
    const prev = this.scale;
    this.scale = clamp(s, 0.02, 40);
    this.fit = false;
    if (e) {
      // Keep the point under the cursor still.
      const r = this.stage.getBoundingClientRect();
      const cx = e.clientX - r.left - r.width / 2;
      const cy = e.clientY - r.top - r.height / 2;
      const k = this.scale / prev;
      this.tx = cx - (cx - this.tx) * k;
      this.ty = cy - (cy - this.ty) * k;
    }
    this.apply();
  }

  zoomBy(f, e) { this.zoomTo(this.scale * f, e); }

  rotate(d) {
    this.rotation = (this.rotation + d + 360) % 360;
    if (this.fit) this.fitToView(); else this.apply();
  }

  apply() {
    this.img.style.transform = `translate(-50%, -50%) translate(${this.tx}px, ${this.ty}px) rotate(${this.rotation}deg) scale(${this.scale})`;
    this.img.style.width = `${this.nw}px`;
    this.img.style.height = `${this.nh}px`;
    this.img.classList.toggle('pixelated', this.scale > 3);
    this.zoomLabel.textContent = `${Math.round(this.scale * 100)} %`;
    this.stage.classList.toggle('pannable', !this.fit);
  }

  onWheel(e) {
    if (this.compact && !e.ctrlKey) return;
    e.preventDefault();
    this.zoomBy(e.deltaY < 0 ? 1.15 : 1 / 1.15, e);
  }

  onDrag(e) {
    if (e.button !== 0 || this.fit) return;
    e.preventDefault();
    const sx = e.clientX - this.tx;
    const sy = e.clientY - this.ty;
    this.stage.classList.add('panning');
    const move = (ev) => { this.tx = ev.clientX - sx; this.ty = ev.clientY - sy; this.apply(); };
    const up = () => { this.stage.classList.remove('panning'); window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  }

  onKey(e) {
    if (e.key === '+' || e.key === '=') { e.preventDefault(); this.zoomBy(1.25); }
    else if (e.key === '-') { e.preventDefault(); this.zoomBy(1 / 1.25); }
    else if (e.key === '0' || e.key.toLowerCase() === 'f') { e.preventDefault(); this.fitToView(); }
    else if (e.key === '1') { e.preventDefault(); this.zoomTo(1); }
    else if (e.key.toLowerCase() === 'r') { e.preventDefault(); this.rotate(e.shiftKey ? -90 : 90); }
  }

  focus() { this.el.focus({ preventScroll: true }); }
  dispose() { this.ro.disconnect(); this.img.src = ''; this.el.remove(); }
}
