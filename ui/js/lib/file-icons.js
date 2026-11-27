/**
 * File-type icons in the Windows 11 spirit: a yellow folder, a white page
 * with a coloured glyph for its kind. Glyphs come from Fluent UI System
 * Icons; folder and page shapes are drawn here. Everything is vector, so one
 * drawing serves 16 px rows and 256 px tiles.
 */
import { iconData } from './icons.js';
import { mediaUrl } from './dom.js';

const NS = 'http://www.w3.org/2000/svg';

// The folder gradients are defined once per document, in a 0×0 <svg> at the
// top of <body> that is never hidden (see ensureDefs). Repeating them inside
// every icon gave duplicate ids: url(#fx-fb) then resolves to the first copy
// in the document, and when that copy sat in a hidden element (a background
// tab, a closed list…) every folder lost its colour and only the white paper
// showed.
const FOLDER_DEFS = `<defs>
<linearGradient id="fx-fb" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#eaa51b"/><stop offset="1" stop-color="#cf8a03"/></linearGradient>
<linearGradient id="fx-ff" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffd767"/><stop offset="1" stop-color="#fbbd1f"/></linearGradient>
</defs>`;
const FOLDER_BACK = '<path d="M4 11.5A3.5 3.5 0 0 1 7.5 8h10.2c.93 0 1.82.37 2.48 1.03L22.6 11.5h17.9a3.5 3.5 0 0 1 3.5 3.5v21.5a3.5 3.5 0 0 1-3.5 3.5h-33A3.5 3.5 0 0 1 4 36.5z" fill="url(#fx-fb)"/>';
const FOLDER_PAPER = '<rect x="8" y="13" width="32" height="18" rx="1.5" fill="#fff"/>';
const FOLDER_FRONT = '<path d="M4 19.5A3.5 3.5 0 0 1 7.5 16h33a3.5 3.5 0 0 1 3.5 3.5v17a3.5 3.5 0 0 1-3.5 3.5h-33A3.5 3.5 0 0 1 4 36.5z" fill="url(#fx-ff)"/>';
const FOLDER_OPEN_FRONT = '<path d="M6.7 19.4A3.5 3.5 0 0 1 10 17h32.6a2.5 2.5 0 0 1 2.4 3.2l-4.3 16.3A4.5 4.5 0 0 1 36.4 40H7.4A3.4 3.4 0 0 1 4 36.6z" fill="url(#fx-ff)"/>';

const PAGE = `<path d="M12 4h17.2c.53 0 1.04.21 1.41.59l8.8 8.8c.38.37.59.88.59 1.41V42a2 2 0 0 1-2 2H12a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z" style="fill:var(--page-bg);stroke:var(--page-stroke)" stroke-width="1"/>
<path d="M29.5 4.5V13a2 2 0 0 0 2 2h8.5" style="fill:var(--page-fold);stroke:var(--page-stroke)" stroke-width="1"/>`;

const LINK_BADGE = `<g transform="translate(1 29)"><rect x=".5" y=".5" width="17" height="17" rx="3" fill="#fff" stroke="#8a8a8a"/>
<path d="M5.5 13V10a3.5 3.5 0 0 1 3.5-3.5h3.5M10.5 3.8l2.7 2.7-2.7 2.7" fill="none" stroke="#0a5ec2" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></g>`;

const ZIPPER = (() => {
  let s = '<rect x="21.5" y="16" width="5" height="24" fill="#4c4c4c" opacity=".85"/>';
  for (let y = 17; y < 39; y += 3) s += `<rect x="${y % 2 ? 21.5 : 24}" y="${y}" width="2.5" height="1.5" fill="#e8e8e8"/>`;
  return s + '<rect x="20.5" y="27" width="7" height="6" rx="1" fill="#8d8d8d"/>';
})();

function lines(color, first) {
  let s = '';
  const ys = [21, 26, 31, 36];
  ys.forEach((y, i) => {
    const w = i === ys.length - 1 ? 12 : 20;
    s += `<rect x="14" y="${y}" width="${w}" height="2" rx="1" fill="${i === 0 && first ? first : color}"/>`;
  });
  return s;
}

function glyph(name, color, { size = 20, cx = 25, cy = 29, style = 'filled' } = {}) {
  const d = iconData(name, 24, style);
  if (!d) return '';
  const [vx, vy, vw] = d[0].split(/\s+/).map(Number);
  const scale = size / vw;
  return `<g transform="translate(${cx - size / 2} ${cy - size / 2}) scale(${scale}) translate(${-vx} ${-vy})" fill="${color}">${d[1]}</g>`;
}

function band(text, color) {
  return `<rect x="6" y="27" width="${text.length > 3 ? 27 : 23}" height="12" rx="2" fill="${color}"/>` +
    `<text x="${text.length > 3 ? 19.5 : 17.5}" y="36.2" text-anchor="middle" font-family="Segoe UI, Inter, Ubuntu, sans-serif" font-size="8.5" font-weight="700" fill="#fff">${text}</text>`;
}

const CATEGORY = {
  text: () => lines('#8a9bb0'),
  log: () => lines('#8a9bb0', '#d88a17'),
  document: () => lines('#9fb6d8', '#185abd'),
  code: () => glyph('code', '#7a4fd6', { size: 22, style: 'regular' }),
  image: () => glyph('image', '#1673c9', { size: 22 }),
  video: () => glyph('video_clip', '#8a4fd8', { size: 22 }),
  audio: () => glyph('music_note_2', '#d4157f', { size: 21 }),
  pdf: () => band('PDF', '#d13438'),
  spreadsheet: () => glyph('document_table', '#107c41', { size: 22, style: 'regular' }),
  presentation: () => glyph('slide_multiple', '#c43e1c', { size: 21, style: 'regular' }),
  executable: () => glyph('apps', '#4f6bed', { size: 20, style: 'regular' }),
  package: () => glyph('box', '#b26a12', { size: 22 }),
  disc: () => glyph('cd', '#6b6b6b', { size: 22, style: 'regular' }),
  font: () => glyph('text_font', '#3a3a3a', { size: 22, style: 'regular' }),
  database: () => glyph('database', '#0f7b8f', { size: 21, style: 'regular' }),
  key: () => glyph('key', '#b88a00', { size: 21, style: 'regular' }),
  calendar: () => glyph('calendar', '#0f6cbd', { size: 21, style: 'regular' }),
  mail: () => glyph('mail', '#0f6cbd', { size: 21, style: 'regular' }),
  book: () => glyph('book', '#8a5a2b', { size: 21, style: 'regular' }),
  model: () => glyph('cube', '#5c6bc0', { size: 21, style: 'regular' }),
  binary: () => '',
  link: () => '',
};

const SPECIAL_GLYPH = {
  DESKTOP: ['desktop', '#1673c9'], DOWNLOAD: ['arrow_download', '#0f7b6c'], DOCUMENTS: ['document', '#1673c9'],
  PICTURES: ['image', '#1673c9'], MUSIC: ['music_note_2', '#d4157f'], VIDEOS: ['video_clip', '#8a4fd8'],
  TEMPLATES: ['document_one_page', '#5f6b7a'], PUBLICSHARE: ['people', '#5f6b7a'], HOME: ['home', '#1673c9'],
};

let specialDirs = new Map(); // path -> key
export function setSpecialDirs(userDirs, home) {
  specialDirs = new Map(Object.entries(userDirs || {}).map(([k, v]) => [v, k]));
  if (home) specialDirs.set(home, 'HOME');
}
export function specialKind(path) { return specialDirs.get(path) || null; }

const cache = new Map();

let defsEl = null;
function ensureDefs() {
  if (defsEl && defsEl.isConnected) return;
  defsEl = document.getElementById('fx-defs');
  if (!defsEl) {
    defsEl = document.createElementNS(NS, 'svg');
    defsEl.id = 'fx-defs';
    defsEl.setAttribute('aria-hidden', 'true');
    defsEl.setAttribute('width', '0');
    defsEl.setAttribute('height', '0');
    // Not display:none: Chromium does not paint gradients defined in an undisplayed subtree.
    defsEl.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none';
    defsEl.innerHTML = FOLDER_DEFS;
  }
  document.body.prepend(defsEl);
}

function svgFromMarkup(markup, size) {
  ensureDefs();
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 48 48');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = markup; // built from constants above, never from file data
  return svg;
}

function markupFor(kind, { special = null, link = false, open = false } = {}) {
  const key = `${kind}|${special}|${link}|${open}`;
  if (cache.has(key)) return cache.get(key);
  let m;
  if (kind === 'folder' || kind === 'archive') {
    m = FOLDER_BACK + FOLDER_PAPER + (open ? FOLDER_OPEN_FRONT : FOLDER_FRONT);
    if (kind === 'archive') m += ZIPPER;
    if (special && SPECIAL_GLYPH[special]) {
      const [g, c] = SPECIAL_GLYPH[special];
      m += glyph(g, c, { size: 16, cx: 24, cy: 29 });
    }
  } else {
    m = PAGE + (CATEGORY[kind] || CATEGORY.binary)();
  }
  if (link) m += LINK_BADGE;
  cache.set(key, m);
  return m;
}

let iconSource = 'fluent';
export function setIconSource(src) { iconSource = src; }

/** Icon element for a directory entry. */
export function fileIcon(entry, size = 16, opts = {}) {
  const kind = entry.kind === 'dir' ? 'folder' : (entry.category || 'binary');
  const special = entry.kind === 'dir' ? specialKind(entry.path) : null;
  const fluent = () => svgFromMarkup(markupFor(kind, { special, link: entry.isLink, open: opts.open }), size);
  if (iconSource === 'system' && size >= 16 && entry.mime) {
    const img = document.createElement('img');
    img.width = size; img.height = size;
    img.alt = '';
    img.draggable = false;
    const name = entry.kind === 'dir' ? (special ? `folder-${special.toLowerCase()}` : 'folder') : entry.mime.replace('/', '-');
    img.src = `media://appicon/${encodeURIComponent(name)}?fb=${encodeURIComponent(entry.kind === 'dir' ? 'folder' : genericName(entry))}`;
    img.onerror = () => img.replaceWith(fluent());
    return img;
  }
  return fluent();
}

function genericName(entry) {
  const top = (entry.mime || '').split('/')[0];
  return { text: 'text-x-generic', image: 'image-x-generic', video: 'video-x-generic', audio: 'audio-x-generic' }[top] ||
    (entry.category === 'archive' ? 'package-x-generic' : 'application-x-generic');
}

/** A folder icon for a path (special folders get their glyph). */
export function folderIcon(path, size = 16) {
  return svgFromMarkup(markupFor('folder', { special: specialKind(path) }), size);
}

/** Thumbnail URL for an entry, or null when it cannot have one. */
const THUMB_CATS = new Set(['image', 'video', 'pdf', 'font', 'book', 'document', 'spreadsheet', 'presentation', 'audio', 'model']);
export function thumbUrl(entry, size) {
  if (entry.kind !== 'file' || !THUMB_CATS.has(entry.category)) return null;
  const s = size > 256 ? 'x-large' : size > 128 ? 'large' : 'normal';
  return mediaUrl('thumb', entry.path, { s, m: Math.floor(entry.mtime || 0) });
}

// ── Places (sidebar): coloured glyphs, as in Windows 11's navigation pane ──

const NAV_DEFS = {
  home: ['home', '#1f6fd0', 'filled'],
  DESKTOP: ['desktop', '#1f8ad8', 'filled'],
  DOWNLOAD: ['arrow_download', '#0f8f74', 'filled'],
  DOCUMENTS: ['document', '#5a8fd8', 'filled'],
  PICTURES: ['image', '#2a86d4', 'filled'],
  MUSIC: ['music_note_2', '#e04e2a', 'filled'],
  VIDEOS: ['video_clip', '#7b4fd8', 'filled'],
  TEMPLATES: ['document_one_page', '#6b7785', 'regular'],
  PUBLICSHARE: ['people', '#6b7785', 'regular'],
  HOME: ['home', '#1f6fd0', 'regular'],
  computer: ['desktop', '#3a7bd5', 'regular'],
  drive: ['hard_drive', '#5f6b7a', 'regular'],
  usb: ['usb_stick', '#5f6b7a', 'regular'],
  root: ['hard_drive', '#3a7bd5', 'filled'],
  trash: ['delete', '#6b7785', 'regular'],
  recent: ['clock', '#6b7785', 'regular'],
  network: ['globe_desktop', '#3a7bd5', 'regular'],
  server: ['server', '#3a7bd5', 'regular'],
  share: ['desktop_signal', '#3a7bd5', 'regular'],
  remote: ['folder_globe', '#3a7bd5', 'regular'],
  search: ['search', '#6b7785', 'regular'],
};

export function placeIcon(kind, size = 16) {
  if (kind === 'folder') return folderIcon('', size);
  const def = NAV_DEFS[kind];
  if (!def) return folderIcon('', size);
  const [name, color, style] = def;
  const d = iconData(name, size <= 20 ? 20 : 24, style);
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('aria-hidden', 'true');
  if (d) { svg.setAttribute('viewBox', d[0]); svg.innerHTML = d[1]; }
  svg.setAttribute('fill', color);
  svg.setAttribute('class', 'place-ic');
  return svg;
}

/** Large drive icon for This PC. */
export function driveIcon(volume, size = 48) {
  const color = volume.root || volume.network ? '#3a7bd5' : '#6b7785';
  const name = volume.network ? (volume.scheme === 'smb' ? 'desktop_signal' : 'server') : volume.usb || volume.unmounted ? 'usb_stick' : 'hard_drive';
  const d = iconData(name, 48, 'regular') || iconData(name, 24, 'regular');
  const svg = document.createElementNS(NS, 'svg');
  if (volume.unmounted) svg.style.opacity = '0.55';
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  if (d) { svg.setAttribute('viewBox', d[0]); svg.innerHTML = d[1]; }
  svg.setAttribute('fill', color);
  return svg;
}
