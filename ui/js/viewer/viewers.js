/**
 * Which viewer shows which file, and the two simple ones (PDF, fallback).
 */
import { h, mediaUrl } from '../lib/dom.js';
import { call } from '../lib/api.js';
import { icon } from '../lib/icons.js';
import { fileIcon } from '../lib/file-icons.js';
import { t, formatSize, formatDate } from '../lib/i18n.js';
import { TextViewer } from './text-viewer.js';
import { ImageViewer } from './image-viewer.js';
import { MediaPlayer } from './media-player.js';

// Image types Chromium decodes itself.
const NATIVE_IMAGE = /^image\/(png|jpeg|gif|webp|avif|svg\+xml|bmp|x-bmp|x-ms-bmp|vnd\.microsoft\.icon|x-icon|apng)$/;

/** 'image' | 'video' | 'audio' | 'pdf' | 'text' | null (no built-in viewer) */
export function viewerKind(entry) {
  if (!entry || entry.kind === 'dir') return null;
  switch (entry.category) {
    case 'image': return NATIVE_IMAGE.test(entry.mime || '') ? 'image' : 'image-thumb';
    case 'video': return 'video';
    case 'audio': return 'audio';
    case 'pdf': return 'pdf';
    case 'text': case 'code': case 'log': return 'text';
    default: break;
  }
  if (entry.mime === 'application/octet-stream' || entry.mime === 'inode/symlink') return 'probe';
  if (/^(application\/(x-)?(subrip|x-desktop|x-shellscript|x-perl|x-ruby|x-php|sql|xml|json|toml|yaml|x-yaml|javascript|ecmascript))/.test(entry.mime || '')) return 'text';
  return null;
}

/** Can a double-click open this in the built-in viewer? */
export function hasViewer(entry) {
  const k = viewerKind(entry);
  return k !== null && k !== 'image-thumb';
}

class PdfViewer {
  constructor(entry) {
    this.entry = entry;
    this.el = h('div', { class: 'pdfv' });
    this.frame = h('iframe', { class: 'pdfv-frame', title: entry.name });
    this.el.append(this.frame);
  }
  async load() {
    this.frame.src = mediaUrl('file', this.entry.path, { m: Math.floor(this.entry.mtime || 0) });
    return this;
  }
  focus() { this.frame.focus(); }
  dispose() { this.frame.src = 'about:blank'; this.el.remove(); }
}

class InfoViewer {
  constructor(entry, { compact = false, onShowText } = {}) {
    this.entry = entry;
    this.el = h('div', { class: ['infov', compact && 'compact'] });
    const iconBox = h('div', { class: 'infov-icon' }, fileIcon(entry, compact ? 96 : 128));
    const buttons = compact ? null : h('div', { class: 'infov-actions' },
      h('button', { class: 'btn primary', onclick: () => call('apps:openDefault', entry.path) }, icon('open', 16), t('viewer.openDefault')),
      onShowText ? h('button', { class: 'btn', onclick: onShowText }, icon('document_text', 16), t('viewer.showAsText')) : null);
    this.el.append(iconBox,
      h('div', { class: 'infov-name' }, entry.name),
      h('div', { class: 'infov-meta' }, [entry.kind === 'dir' ? t('type.folder') : formatSize(entry.size), formatDate(entry.mtime)].filter(Boolean).join(' · ')),
      compact ? null : h('div', { class: 'infov-msg' }, t('viewer.noPreview')),
      buttons);
  }
  async load() { return this; }
  focus() {}
  dispose() { this.el.remove(); }
}

/** Build and load the viewer for an entry. */
export async function createViewer(entry, opts = {}) {
  let kind = viewerKind(entry);
  if (opts.forceText) kind = 'text';
  if (kind === 'probe') {
    // Unknown type: text if it looks like text (the user's "default format").
    kind = 'text';
    opts = { ...opts, probe: true };
  }
  let v;
  switch (kind) {
    case 'image': case 'image-thumb': v = new ImageViewer(entry, opts); break;
    case 'video': case 'audio': v = new MediaPlayer(entry, opts); break;
    case 'pdf': v = new PdfViewer(entry, opts); break;
    case 'text': v = new TextViewer(entry, opts); break;
    default: v = new InfoViewer(entry, opts);
  }
  await v.load();
  if (v instanceof TextViewer && v.info && v.info.binary && (opts.probe || opts.compact)) {
    v.dispose();
    v = new InfoViewer(entry, { ...opts, onShowText: opts.onShowText });
    await v.load();
  }
  v.kind = v instanceof InfoViewer ? 'info' : kind;
  return v;
}
