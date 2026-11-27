/** Fluent UI System Icons (MIT), packed by scripts/vendor.js. */
import ICONS from '../../vendor/icons.js';

const NS = 'http://www.w3.org/2000/svg';
const SIZES = [12, 16, 20, 24, 28, 32, 48];

function find(name, size, style) {
  const exact = ICONS[`${name}_${size}_${style}`];
  if (exact) return exact;
  // Nearest available size, preferring larger (it scales down cleanly).
  const order = [...SIZES].sort((a, b) => (Math.abs(a - size) - Math.abs(b - size)) || (b - a));
  for (const s of order) {
    const hit = ICONS[`${name}_${s}_${style}`] || ICONS[`${name}_${s}_${style === 'filled' ? 'regular' : 'filled'}`];
    if (hit) return hit;
  }
  return null;
}

/** An inline SVG icon that takes the current text colour. */
export function icon(name, size = 16, style = 'regular', cls = '') {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', `ic ${cls}`.trim());
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('aria-hidden', 'true');
  const data = find(name, size, style);
  if (data) {
    svg.setAttribute('viewBox', data[0]);
    svg.innerHTML = data[1]; // vendored, trusted markup
  }
  return svg;
}

export function hasIcon(name) { return SIZES.some((s) => ICONS[`${name}_${s}_regular`] || ICONS[`${name}_${s}_filled`]); }

/** Raw path data, for composing larger icons. */
export function iconData(name, size = 24, style = 'filled') { return find(name, size, style); }
