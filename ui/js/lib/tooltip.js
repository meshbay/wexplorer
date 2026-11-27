/** Fluent tooltips for any element with data-tip (replaces native title bubbles). */
import { h } from './dom.js';

let tip = null;
let timer = null;
let current = null;

function hide() {
  clearTimeout(timer);
  timer = null;
  if (tip) { tip.remove(); tip = null; }
  current = null;
}

function show(el) {
  const text = el.dataset.tip;
  if (!text) return;
  hide();
  current = el;
  tip = h('div', { class: 'tooltip', role: 'tooltip' }, text);
  document.body.append(tip);
  const r = el.getBoundingClientRect();
  const tw = tip.offsetWidth;
  const th = tip.offsetHeight;
  let x = r.left + r.width / 2 - tw / 2;
  let y = r.bottom + 8;
  if (y + th > window.innerHeight - 4) y = r.top - th - 8;
  x = Math.max(4, Math.min(window.innerWidth - tw - 4, x));
  tip.style.left = `${x}px`;
  tip.style.top = `${y}px`;
}

export function initTooltips() {
  document.addEventListener('mouseover', (e) => {
    const el = e.target.closest('[data-tip]');
    if (el === current) return;
    hide();
    if (!el) return;
    current = el;
    timer = setTimeout(() => { if (current === el && document.contains(el)) show(el); }, 600);
  });
  document.addEventListener('mousedown', hide, true);
  document.addEventListener('keydown', hide, true);
  document.addEventListener('wheel', hide, { passive: true, capture: true });
  window.addEventListener('blur', hide);
}

/** Set an accessible label and a tooltip at once. */
export function tipped(el, text) {
  el.dataset.tip = text;
  el.setAttribute('aria-label', text);
  return el;
}
