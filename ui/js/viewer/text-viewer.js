/**
 * Text viewer: any size (lines fetched on demand from the main process'
 * sparse index), line numbers, wrap (for files that fit in the DOM), search,
 * go to line, follow mode (tail -f), syntax highlighting for small files,
 * log level colouring.
 */
import { h, clamp, debounce, escapeHtml } from '../lib/dom.js';
import { call, on } from '../lib/api.js';
import { icon } from '../lib/icons.js';
import { t, formatSize, formatNumber } from '../lib/i18n.js';
import { tipped } from '../lib/tooltip.js';
import { fontScale } from '../lib/theme.js';

const MAX_SCROLL = 8_000_000;   // px, well under Chromium's element height limit
const BLOCK = 250;
const HIGHLIGHT_MAX = 1024 * 1024;
const WRAP_MAX_LINES = 20000;

const LANG_BY_EXT = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript',
  json: 'json', jsonc: 'json', py: 'python', rb: 'ruby', rs: 'rust', go: 'go', java: 'java', kt: 'kotlin', kts: 'kotlin',
  c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', cs: 'csharp', php: 'php', swift: 'swift',
  sh: 'bash', bash: 'bash', zsh: 'bash', fish: 'bash', ps1: 'powershell', sql: 'sql', html: 'xml', htm: 'xml', xml: 'xml',
  svg: 'xml', xhtml: 'xml', vue: 'xml', css: 'css', scss: 'scss', less: 'less', md: 'markdown', markdown: 'markdown',
  yml: 'yaml', yaml: 'yaml', toml: 'ini', ini: 'ini', conf: 'ini', cfg: 'ini', desktop: 'ini', service: 'ini',
  lua: 'lua', pl: 'perl', pm: 'perl', r: 'r', scala: 'scala', dart: 'dart', hs: 'haskell', ex: 'elixir', exs: 'elixir',
  erl: 'erlang', clj: 'clojure', diff: 'diff', patch: 'diff', dockerfile: 'dockerfile', makefile: 'makefile', mk: 'makefile',
  cmake: 'cmake', gradle: 'gradle', groovy: 'groovy', tex: 'latex', vim: 'vim', nix: 'nix', proto: 'protobuf',
  graphql: 'graphql', gql: 'graphql', m: 'objectivec', mm: 'objectivec', zig: 'zig', jl: 'julia', nim: 'nim', v: 'verilog',
  csv: null, txt: null, log: null,
};

function languageFor(name) {
  const lower = name.toLowerCase();
  if (lower === 'dockerfile' || lower.startsWith('dockerfile.')) return 'dockerfile';
  if (lower === 'makefile' || lower === 'gnumakefile') return 'makefile';
  if (lower === 'cmakelists.txt') return 'cmake';
  if (/^\.(bashrc|bash_profile|profile|zshrc)$/.test(lower)) return 'bash';
  const ext = lower.includes('.') ? lower.slice(lower.lastIndexOf('.') + 1) : '';
  return LANG_BY_EXT[ext] ?? null;
}

const LOG_RE = /\b(FATAL|CRIT(?:ICAL)?|EMERG|ALERT|ERR(?:OR)?|SEVERE|WARN(?:ING)?|NOTICE|INFO|DEBUG|TRACE|VERBOSE)\b/i;
function logClass(line) {
  const m = LOG_RE.exec(line.slice(0, 200));
  if (!m) return '';
  const w = m[1].toUpperCase();
  if (/FATAL|CRIT|EMERG|ALERT|ERR|SEVERE/.test(w)) return 'lv-error';
  if (/WARN/.test(w)) return 'lv-warn';
  if (/NOTICE|INFO/.test(w)) return 'lv-info';
  return 'lv-debug';
}

let hljsCore = null;
async function highlight(text, lang) {
  if (!hljsCore) hljsCore = (await import('../../vendor/hljs/core.js')).default;
  if (!hljsCore.getLanguage(lang)) {
    try {
      const mod = await import(`../../vendor/hljs/languages/${lang}.js`);
      hljsCore.registerLanguage(lang, mod.default);
    } catch { return null; }
  }
  try { return hljsCore.highlight(text, { language: lang, ignoreIllegals: true }).value; } catch { return null; }
}

/** Split highlight.js HTML into per-line HTML, closing and reopening spans at each newline. */
function splitHighlighted(html) {
  const lines = [];
  const open = [];
  let cur = '';
  const re = /(<span[^>]*>)|(<\/span>)|(\n)|([^<\n]+)/g;
  let m;
  while ((m = re.exec(html))) {
    if (m[1]) { open.push(m[1]); cur += m[1]; }
    else if (m[2]) { open.pop(); cur += m[2]; }
    else if (m[3]) { cur += '</span>'.repeat(open.length); lines.push(cur); cur = open.join(''); }
    else cur += m[4];
  }
  lines.push(cur + '</span>'.repeat(open.length));
  return lines;
}

export class TextViewer {
  constructor(entry, { compact = false } = {}) {
    this.entry = entry;
    this.compact = compact;
    this.lineH = compact ? 17 : 19;
    this.fontSize = Math.round((compact ? 12 : 13) * fontScale());
    this.cache = new Map();
    this.pending = new Set();
    this.htmlLines = null;
    this.wrap = false;
    this.follow = false;
    this.query = '';
    this.currentMatch = -1;
    this.maxChars = 0;
    this.el = h('div', { class: ['tv', compact && 'compact'] });
    this.toolbar = compact ? null : this.buildToolbar();
    this.scroller = h('div', { class: 'tv-scroll', tabindex: '0' });
    this.spacer = h('div', { class: 'tv-spacer' });
    this.layer = h('div', { class: 'tv-layer' });
    this.gutter = h('div', { class: 'tv-gutter' });
    this.lines = h('div', { class: 'tv-lines' });
    this.layer.append(this.gutter, this.lines);
    this.scroller.append(this.layer, this.spacer);
    this.status = h('div', { class: 'tv-status' });
    this.notice = h('div', { class: 'tv-notice', hidden: true });
    this.el.append(...[this.toolbar, this.notice, this.scroller, compact ? null : this.status].filter(Boolean));
    this.scroller.addEventListener('scroll', () => this.render(), { passive: true });
    this.scroller.addEventListener('keydown', (e) => this.onKey(e));
    this.scroller.addEventListener('wheel', (e) => { if (e.ctrlKey) { e.preventDefault(); this.zoom(e.deltaY < 0 ? 1 : -1); } }, { passive: false });
    this.ro = new ResizeObserver(() => this.render());
    this.ro.observe(this.scroller);
    this.offs = [
      on('text:progress', (p) => { if (p.id === this.id) { this.lineCount = p.lineCount; this.indexing = !p.done; this.layout(); } }),
      on('text:grew', (p) => { if (p.id === this.id) this.onGrew(p); }),
      on('text:reset', (p) => { if (p.id === this.id) { this.cache.clear(); this.htmlLines = null; this.lineCount = 1; this.layout(); } }),
    ];
    this.applyFont();
  }

  buildToolbar() {
    const btn = (ic, label, fn) => { const b = tipped(h('button', { class: 'icon-btn' }, icon(ic, 16)), label); b.onclick = fn; return b; };
    this.wrapBtn = btn('text_wrap', t('text.wrap'), () => this.setWrap(!this.wrap));
    this.followBtn = btn('arrow_download', t('text.follow'), () => this.setFollow(!this.follow));
    this.searchInput = h('input', { class: 'input', placeholder: t('text.find'), spellcheck: false, style: { width: '220px', height: '28px' } });
    this.searchInput.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); this.findNext(e.shiftKey); }
      if (e.key === 'Escape') { e.preventDefault(); this.searchInput.value = ''; this.setQuery(''); this.scroller.focus(); }
    });
    this.searchInput.addEventListener('input', debounce(() => this.setQuery(this.searchInput.value), 200));
    this.findInfo = h('span', { class: 'tv-findinfo' });
    return h('div', { class: 'tv-toolbar' },
      this.wrapBtn, this.followBtn,
      btn('text_number_list_ltr', t('text.goto'), () => this.gotoPrompt()),
      btn('zoom_out', t('text.smaller'), () => this.zoom(-1)),
      btn('zoom_in', t('text.larger'), () => this.zoom(1)),
      h('span', { style: { flex: 1 } }),
      this.findInfo,
      h('span', { class: 'tv-search' }, icon('search', 16), this.searchInput),
      btn('chevron_up', t('text.prev'), () => this.findNext(true)),
      btn('chevron_down', t('text.next'), () => this.findNext(false)));
  }

  async load() {
    const info = await call('text:open', this.entry.path);
    this.id = info.id;
    this.info = info;
    this.lineCount = info.lineCount;
    this.indexing = info.indexing;
    if (info.binary && !this.forceText) {
      this.showBinary();
      return this;
    }
    const lang = languageFor(this.entry.name);
    if (lang && info.size <= HIGHLIGHT_MAX) {
      const text = await call('text:readAll', this.id);
      if (text !== null) {
        const html = await highlight(text, lang);
        if (html !== null) {
          this.htmlLines = splitHighlighted(html);
          this.lineCount = this.htmlLines.length;
          this.el.classList.add('hljs');
        }
      }
    }
    this.isLog = this.entry.category === 'log' || /\.log(\.\d+)?$|journal|syslog|messages$/i.test(this.entry.name);
    this.layout();
    return this;
  }

  showBinary() {
    this.notice.hidden = false;
    this.notice.replaceChildren(icon('info', 16), h('span', null, t('text.binary')),
      h('button', { class: 'btn', onclick: () => { this.forceText = true; this.notice.hidden = true; this.info.binary = false; this.layout(); } }, t('text.showAnyway')));
    this.scroller.hidden = true;
  }

  applyFont() {
    this.lineH = Math.round(this.fontSize * 1.45);
    this.el.style.setProperty('--tv-font', `${this.fontSize}px`);
    this.el.style.setProperty('--tv-line', `${this.lineH}px`);
  }

  zoom(d) {
    const first = this.firstLine || 0;
    this.fontSize = clamp(this.fontSize + d, 8, 32);
    this.applyFont();
    this.layout();
    this.scrollToLine(first, false);
  }

  canWrap() { return this.lineCount <= WRAP_MAX_LINES && !this.indexing; }

  setWrap(on) {
    if (on && !this.canWrap()) return;
    this.wrap = on;
    this.wrapBtn?.classList.toggle('active', on);
    this.el.classList.toggle('wrap', on);
    this.layout();
  }

  setFollow(on) {
    this.follow = on;
    this.followBtn?.classList.toggle('active', on);
    call('text:follow', this.id, on);
    if (on) this.scrollToEnd();
  }

  onGrew(p) {
    const prev = this.lineCount;
    this.lineCount = p.lineCount;
    // The last line may have been partial: refetch it.
    this.cache.delete(prev - 1);
    if (this.htmlLines) this.htmlLines = null;
    this.layout();
    if (this.follow) this.scrollToEnd();
  }

  layout() {
    if (this.wrap) {
      this.renderAllWrapped();
      this.updateStatus();
      return;
    }
    const total = this.lineCount * this.lineH;
    this.scaled = total > MAX_SCROLL;
    this.spacer.style.height = `${Math.min(total, MAX_SCROLL)}px`;
    this.gutterW = Math.max(3, String(this.lineCount).length) * (this.fontSize * 0.62) + 20;
    this.gutter.style.width = `${this.gutterW}px`;
    this.render();
    this.updateStatus();
  }

  firstVisible() {
    const st = this.scroller.scrollTop;
    const vh = this.scroller.clientHeight;
    const visible = Math.ceil(vh / this.lineH);
    if (!this.scaled) return { first: Math.floor(st / this.lineH), offset: st % this.lineH, visible };
    const max = Math.max(1, this.scroller.scrollHeight - vh);
    const first = Math.round((st / max) * Math.max(0, this.lineCount - visible + 1));
    return { first, offset: 0, visible };
  }

  render() {
    if (this.wrap || !this.id || this.info.binary) return;
    const { first, offset, visible } = this.firstVisible();
    this.firstLine = first;
    const last = Math.min(this.lineCount - 1, first + visible + 1);
    this.layer.style.transform = `translateY(${-offset}px)`;
    const layerH = this.scroller.clientHeight + this.lineH;
    this.layer.style.height = `${layerH}px`;
    // The layer is sticky and must not add to the scroll height: the spacer alone sets it.
    this.layer.style.marginBottom = `-${layerH}px`;
    const gut = [];
    const rows = [];
    let missing = false;
    for (let i = first; i <= last; i++) {
      gut.push(h('div', { class: 'tv-ln' }, String(i + 1)));
      rows.push(this.lineEl(i));
      if (!this.htmlLines && !this.cache.has(i)) missing = true;
    }
    this.gutter.replaceChildren(...gut);
    this.lines.replaceChildren(...rows);
    this.lines.style.transform = `translateX(${-this.scroller.scrollLeft}px)`;
    // Wide enough for the longest line seen so far (monospace: ~0.6 em per character).
    this.spacer.style.width = `${Math.ceil(this.gutterW + this.maxChars * this.fontSize * 0.62 + 24)}px`;
    if (missing) this.fetch(first, last);
  }

  lineEl(i) {
    const row = h('div', { class: ['tv-row', i === this.currentMatch && 'current'] });
    if (this.htmlLines) {
      row.innerHTML = this.htmlLines[i] ?? ''; // highlight.js output: escaped text in spans
      const len = row.textContent.length;
      if (len > this.maxChars) this.maxChars = Math.min(20000, len);
      if (this.query) this.markHtml(row);
      return row;
    }
    const text = this.cache.get(i);
    if (text === undefined) return row;
    if (text.length > this.maxChars) this.maxChars = Math.min(20000, text.length);
    if (this.isLog) { const c = logClass(text); if (c) row.classList.add(c); }
    if (this.query) this.appendMarked(row, text); else row.textContent = text || '​';
    return row;
  }

  appendMarked(row, text) {
    const q = this.query.toLowerCase();
    const lower = text.toLowerCase();
    let pos = 0;
    for (;;) {
      const i = lower.indexOf(q, pos);
      if (i < 0) break;
      if (i > pos) row.append(text.slice(pos, i));
      row.append(h('mark', null, text.slice(i, i + q.length)));
      pos = i + q.length;
    }
    row.append(text.slice(pos) || (pos === 0 ? '​' : ''));
  }

  markHtml(row) {
    // Mark matches inside highlighted text nodes only.
    const q = this.query.toLowerCase();
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const n of nodes) {
      const lower = n.data.toLowerCase();
      if (!lower.includes(q)) continue;
      const frag = document.createDocumentFragment();
      let pos = 0;
      for (;;) {
        const i = lower.indexOf(q, pos);
        if (i < 0) break;
        if (i > pos) frag.append(n.data.slice(pos, i));
        frag.append(h('mark', null, n.data.slice(i, i + q.length)));
        pos = i + q.length;
      }
      frag.append(n.data.slice(pos));
      n.replaceWith(frag);
    }
  }

  async fetch(first, last) {
    const start = Math.floor(first / BLOCK) * BLOCK;
    for (let b = start; b <= last; b += BLOCK) {
      if (this.pending.has(b)) continue;
      this.pending.add(b);
      call('text:lines', this.id, b, BLOCK).then((r) => {
        this.pending.delete(b);
        r.lines.forEach((l, k) => this.cache.set(b + k, l));
        if (this.cache.size > 20000) {
          // Keep memory bounded: drop what is far from the view.
          const keepFrom = (this.firstLine || 0) - 5000;
          const keepTo = (this.firstLine || 0) + 5000;
          for (const k of this.cache.keys()) if (k < keepFrom || k > keepTo) this.cache.delete(k);
        }
        this.render();
      }).catch(() => this.pending.delete(b));
    }
  }

  async renderAllWrapped() {
    this.spacer.style.height = '0px';
    this.layer.style.transform = '';
    this.layer.style.height = 'auto';
    this.layer.style.marginBottom = '0px';
    if (!this.htmlLines) {
      const r = await call('text:lines', this.id, 0, this.lineCount);
      r.lines.forEach((l, k) => this.cache.set(k, l));
    }
    const gut = [];
    const rows = [];
    for (let i = 0; i < this.lineCount; i++) {
      rows.push(this.lineEl(i));
      gut.push(h('div', { class: 'tv-ln' }, String(i + 1)));
    }
    this.gutter.replaceChildren(...gut);
    this.lines.replaceChildren(...rows);
    this.lines.style.transform = '';
    // Line numbers follow wrapped rows: align each number with its row.
    requestAnimationFrame(() => {
      rows.forEach((r, i) => { gut[i].style.height = `${r.offsetHeight}px`; });
    });
  }

  updateStatus() {
    if (!this.status || !this.info) return;
    const parts = [
      t('text.lines', { n: this.lineCount }) + (this.indexing ? '…' : ''),
      formatSize(this.info.size),
      this.info.encoding.toUpperCase(),
    ];
    if (this.htmlLines) parts.push(t('text.highlighted'));
    this.status.textContent = parts.join('   ·   ');
    if (this.wrapBtn) this.wrapBtn.disabled = !this.canWrap() && !this.wrap;
  }

  scrollToLine(line, center = true) {
    line = clamp(line, 0, this.lineCount - 1);
    if (this.wrap) {
      const row = this.lines.children[line];
      row && row.scrollIntoView({ block: center ? 'center' : 'start' });
      return;
    }
    const vh = this.scroller.clientHeight;
    const visible = Math.ceil(vh / this.lineH);
    const target = center ? Math.max(0, line - Math.floor(visible / 2)) : line;
    if (!this.scaled) this.scroller.scrollTop = target * this.lineH;
    else {
      const max = Math.max(1, this.scroller.scrollHeight - vh);
      this.scroller.scrollTop = (target / Math.max(1, this.lineCount - visible + 1)) * max;
    }
    this.render();
  }

  scrollToEnd() {
    if (this.wrap) { this.scroller.scrollTop = this.scroller.scrollHeight; return; }
    this.scroller.scrollTop = this.scroller.scrollHeight;
    this.render();
  }

  setQuery(q) {
    this.query = q;
    this.currentMatch = -1;
    if (this.wrap) this.renderAllWrapped(); else this.render();
    if (q) this.findNext(false, true);
    else if (this.findInfo) this.findInfo.textContent = '';
  }

  async findNext(back, fromTop) {
    if (!this.query) { this.searchInput?.focus(); return; }
    const from = fromTop ? (this.firstLine || 0) - 1 : this.currentMatch >= 0 ? this.currentMatch : (this.firstLine || 0) - 1;
    let line;
    if (this.htmlLines) {
      const q = this.query.toLowerCase();
      const n = this.htmlLines.length;
      line = -1;
      const plain = (i) => this.htmlLines[i].replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&');
      for (let k = 1; k <= n; k++) {
        const i = ((back ? from - k : from + k) % n + n) % n;
        if (plain(i).toLowerCase().includes(q)) { line = i; break; }
      }
    } else {
      line = await call('text:find', this.id, this.query, from, !!back);
    }
    if (this.findInfo) this.findInfo.textContent = line < 0 ? t('text.notFound') : t('text.lineN', { n: line + 1 });
    if (line < 0) return;
    this.currentMatch = line;
    this.scrollToLine(line);
    if (this.wrap) this.renderAllWrapped();
  }

  async gotoPrompt() {
    const { prompt } = await import('../lib/dialog.js');
    const v = await prompt({ title: t('text.goto'), message: t('text.gotoMessage', { n: formatNumber(this.lineCount) }), value: String((this.firstLine || 0) + 1) });
    const n = parseInt(v, 10);
    if (n > 0) { this.currentMatch = n - 1; this.scrollToLine(n - 1); }
  }

  onKey(e) {
    if (e.ctrlKey && e.key.toLowerCase() === 'f' && this.searchInput) { e.preventDefault(); e.stopPropagation(); this.searchInput.focus(); this.searchInput.select(); }
    else if (e.ctrlKey && e.key.toLowerCase() === 'g') { e.preventDefault(); e.stopPropagation(); this.gotoPrompt(); }
    else if (e.key === 'F3') { e.preventDefault(); e.stopPropagation(); this.findNext(e.shiftKey); }
    else if (e.ctrlKey && (e.key === '+' || e.key === '=')) { e.preventDefault(); this.zoom(1); }
    else if (e.ctrlKey && e.key === '-') { e.preventDefault(); this.zoom(-1); }
    else if (e.key === 'End' && e.ctrlKey) { e.preventDefault(); this.scrollToEnd(); }
    else if (e.key === 'Home' && e.ctrlKey) { e.preventDefault(); this.scroller.scrollTop = 0; }
    else if (e.key === 'PageDown') { e.preventDefault(); this.scroller.scrollTop += this.scroller.clientHeight - this.lineH; }
    else if (e.key === 'PageUp') { e.preventDefault(); this.scroller.scrollTop -= this.scroller.clientHeight - this.lineH; }
    else if (e.key === 'ArrowDown') { e.preventDefault(); this.scroller.scrollTop += this.lineH; }
    else if (e.key === 'ArrowUp') { e.preventDefault(); this.scroller.scrollTop -= this.lineH; }
  }

  focus() { this.scroller.focus({ preventScroll: true }); }

  dispose() {
    this.ro.disconnect();
    this.offs.forEach((o) => o());
    if (this.id) call('text:close', this.id);
    this.el.remove();
  }
}

export { escapeHtml };
