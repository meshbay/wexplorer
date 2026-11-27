/**
 * A tiny element builder. Text always goes through text nodes: file names and
 * file contents are never parsed as HTML.
 */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = Array.isArray(v) ? v.filter(Boolean).join(' ') : v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'text') el.textContent = v;
      else if (k in el && typeof v !== 'string') el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  append(el, children);
  return el;
}

export function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function clear(el) { while (el.firstChild) el.firstChild.remove(); return el; }

export function $(sel, root = document) { return root.querySelector(sel); }
export function $$(sel, root = document) { return [...root.querySelectorAll(sel)]; }

export function debounce(fn, ms) {
  let t = null;
  const d = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  d.cancel = () => clearTimeout(t);
  d.flush = (...a) => { clearTimeout(t); fn(...a); };
  return d;
}

export function throttleRaf(fn) {
  let pending = false;
  let args = null;
  return (...a) => {
    args = a;
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => { pending = false; fn(...args); });
  };
}

/** Escape HTML (only used around highlight.js, whose output is HTML by design). */
export function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

export function basename(p) {
  if (p === '/') return '/';
  const s = p.endsWith('/') ? p.slice(0, -1) : p;
  return s.slice(s.lastIndexOf('/') + 1);
}
export function dirname(p) {
  const i = p.lastIndexOf('/');
  return i <= 0 ? '/' : p.slice(0, i);
}
export function joinPath(a, b) { return a.endsWith('/') ? a + b : `${a}/${b}`; }
export function isInside(child, parent) {
  if (parent === '/') return child.startsWith('/');
  return child === parent || child.startsWith(parent + '/');
}

/** Split "name.tar.gz" into ["name", ".tar.gz"]. */
export function splitName(name) {
  if (name.startsWith('.') && name.indexOf('.', 1) < 0) return [name, ''];
  const m = name.match(/^(.+?)(\.tar\.(?:gz|bz2|xz|zst|lz|lzma|Z))$/i) || name.match(/^(.+)(\.[^.]+)$/);
  return m ? [m[1], m[2]] : [name, ''];
}

/** media:// URL for a local path. */
export function mediaUrl(route, p, query) {
  const enc = p.split('/').map(encodeURIComponent).join('/');
  return `media://${route}${enc}${query ? '?' + new URLSearchParams(query) : ''}`;
}
