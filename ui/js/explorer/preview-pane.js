/**
 * The details pane (Alt+P): a live preview of the selected file with the
 * built-in viewers in compact mode, and its properties.
 */
import { h, debounce, dirname, basename } from '../lib/dom.js';
import { call } from '../lib/api.js';
import { fileIcon } from '../lib/file-icons.js';
import { t, formatSize, formatDate, formatDuration } from '../lib/i18n.js';
import { createViewer, viewerKind } from '../viewer/viewers.js';
import { typeName } from './store.js';

export class PreviewPane {
  constructor(app) {
    this.app = app;
    this.el = h('aside', { class: 'preview-pane', 'aria-label': t('view.detailsPane') });
    this.viewer = null;
    this.token = 0;
    this.update = debounce(() => this.refresh(), 160);
  }

  setWidth(w) { this.el.style.width = `${w}px`; }

  async refresh() {
    const token = ++this.token;
    const page = this.app.page();
    const sel = page ? page.selection() : [];
    if (this.viewer) { this.viewer.dispose(); this.viewer = null; }
    if (sel.length === 1 && sel[0].path && sel[0].path.startsWith('/')) {
      await this.showEntry(sel[0], token);
    } else if (sel.length > 1) {
      const files = sel.filter((e) => e.kind !== 'dir');
      const total = files.reduce((s, e) => s + (e.size || 0), 0);
      this.el.replaceChildren(h('div', { class: 'pp-empty' }, h('div', null,
        h('div', { style: { fontWeight: 600, marginBottom: '6px' } }, t('status.selected', { n: sel.length })),
        files.length ? h('div', null, formatSize(total)) : null)));
    } else {
      this.el.replaceChildren(h('div', { class: 'pp-empty' }, t('preview.selectFile')));
    }
  }

  async showEntry(e, token) {
    const preview = h('div', { class: 'pp-preview' });
    const props = h('div', { class: 'pp-props' });
    this.el.replaceChildren(
      h('div', { class: 'pp-head' }, fileIcon(e, 24), h('span', { class: 'pp-title', title: e.name }, e.name)),
      preview, props);
    const kind = viewerKind(e);
    const dl = h('dl');
    const add = (k, v) => { if (v !== null && v !== undefined && v !== '') dl.append(h('dt', null, k), h('dd', null, v)); };
    add(t('col.type'), typeName(e));
    if (e.kind === 'file') add(t('col.size'), formatSize(e.size));
    add(t('col.mtime'), formatDate(e.mtime));
    add(t('props.created'), formatDate(e.btime));
    if (e.originalDir) add(t('col.original'), e.originalDir);
    else add(t('props.location'), dirname(e.path));
    if (e.isLink) add(t('props.target'), e.target || '');
    props.append(h('div', { class: 'pp-section' }, t('preview.details')), dl);

    if (kind && kind !== 'image-thumb' && e.kind === 'file' && !e.trashed) {
      try {
        const v = await createViewer(e, { compact: true });
        if (token !== this.token) { v.dispose(); return; }
        this.viewer = v;
        if (v.kind === 'info') { preview.classList.add('icon-only'); preview.append(fileIcon(e, 128)); v.dispose(); this.viewer = null; }
        else preview.append(v.el);
        if (v.kind === 'image') {
          v.img.addEventListener('load', () => add(t('props.dimensions'), `${v.nw} × ${v.nh}`), { once: true });
          if (v.nw) add(t('props.dimensions'), `${v.nw} × ${v.nh}`);
        }
        if (v.kind === 'video' || v.kind === 'audio') {
          const info = v.plan && v.plan.info;
          if (info) {
            add(t('props.duration'), formatDuration(info.duration));
            const vs = info.streams.find((s) => s.type === 'video' && !s.cover);
            if (vs) add(t('props.dimensions'), `${vs.width} × ${vs.height}`);
            if (info.tags.artist) add(t('props.artist'), info.tags.artist);
            if (info.tags.album) add(t('props.album'), info.tags.album);
          }
        }
        if (v.kind === 'text' && v.info) add(t('props.lines'), String(v.lineCount));
      } catch {
        preview.classList.add('icon-only');
        preview.append(fileIcon(e, 128));
      }
    } else {
      preview.classList.add('icon-only');
      const img = e.kind === 'file' ? h('img', { style: { maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' } }) : null;
      preview.append(fileIcon(e, 128, { open: false }));
      if (img && kind === 'image-thumb') {
        img.onload = () => preview.replaceChildren(img);
        img.src = `media://thumb${e.path.split('/').map(encodeURIComponent).join('/')}?s=x-large`;
      }
      if (e.kind === 'dir') {
        call('fs:list', e.path).then((r) => {
          if (token !== this.token || r.error) return;
          add(t('props.contains'), t('status.items', { n: r.entries.filter((x) => !x.hidden).length }));
        }).catch(() => {});
      }
    }
  }

  dispose() { if (this.viewer) this.viewer.dispose(); }
}

export { basename };
