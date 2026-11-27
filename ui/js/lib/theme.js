/**
 * Theme application: light/dark (following GNOME's colour scheme through
 * nativeTheme, or forced), accent colour (Windows blue, the desktop's, or
 * custom), user themes (variables only), Mica and density.
 */
import { call, on } from './api.js';

const WINDOWS_ACCENT = { light: '#005fb8', dark: '#60cdff' };
export const ACCENT_PRESETS = ['#005fb8', '#0063b1', '#2d7d9a', '#038387', '#107c10', '#498205', '#ca5010', '#da3b01',
  '#e74856', '#c30052', '#b4009e', '#8764b8', '#744da9', '#6b69d6', '#567c73', '#69797e'];

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function rgbToHex([r, g, b]) {
  return '#' + [r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
}
function mix(a, b, t) { return a.map((v, i) => v + (b[i] - v) * t); }
function luminance([r, g, b]) {
  const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

/** Accent variants for a base colour, Windows-style (darker in light mode, lighter in dark). */
function accentVars(base, dark) {
  const rgb = hexToRgb(base) || hexToRgb(WINDOWS_ACCENT[dark ? 'dark' : 'light']);
  let main;
  if (dark) {
    main = luminance(rgb) < 0.35 ? mix(rgb, [255, 255, 255], 0.45) : rgb;
  } else {
    main = luminance(rgb) > 0.25 ? mix(rgb, [0, 0, 0], 0.25) : rgb;
  }
  const onAccent = luminance(main) > 0.4 ? '#000000' : '#ffffff';
  const hover = dark ? mix(main, [0, 0, 0], 0.1) : mix(main, [255, 255, 255], 0.1);
  const pressed = dark ? mix(main, [0, 0, 0], 0.2) : mix(main, [255, 255, 255], 0.2);
  const text = dark ? mix(main, [255, 255, 255], 0.4) : mix(main, [0, 0, 0], 0.3);
  return {
    '--accent': rgbToHex(main), '--accent-hover': rgbToHex(hover), '--accent-pressed': rgbToHex(pressed),
    '--accent-text': rgbToHex(text), '--on-accent': onAccent, '--accent-rgb': main.map(Math.round).join(', '),
  };
}

/** Text sizes offered in the options: a scale applied to every font size. */
export const FONT_SCALES = { small: 0.9, normal: 1, large: 1.15, xlarge: 1.3 };

let state = { settings: null, theme: { dark: false }, userThemes: [] };
let applied = [];

export function applyTheme() {
  const { settings: s, theme, userThemes } = state;
  if (!s) return;
  const root = document.documentElement;
  for (const k of applied) root.style.removeProperty(k);
  applied = [];
  const user = userThemes.find((u) => u.id === s.theme);
  const dark = user ? user.base === 'dark' : s.theme === 'dark' ? true : s.theme === 'light' ? false : !!theme.dark;
  root.dataset.theme = dark ? 'dark' : 'light';
  root.dataset.density = s.compact ? 'compact' : 'normal';
  const vars = {};
  if (s.accent === 'system' && theme.desktopAccent) Object.assign(vars, accentVars(theme.desktopAccent, dark));
  else if (/^#[0-9a-f]{6}$/i.test(s.accent || '')) Object.assign(vars, accentVars(s.accent, dark));
  if (user) Object.assign(vars, user.vars);
  // Text size. --row-h is a plain number of pixels because the file view reads it.
  const scale = FONT_SCALES[s.fontSize] || 1;
  vars['--font-scale'] = String(scale);
  vars['--row-h'] = `${Math.round((s.compact ? 24 : 30) * Math.max(1, scale))}px`;
  for (const [k, v] of Object.entries(vars)) { root.style.setProperty(k, v); applied.push(k); }
  document.body.classList.toggle('mica', !!s.mica && !theme.highContrast);
  if (s.mica) {
    root.style.setProperty('--mica-image', `url("media://wallpaper/?dark=${dark ? 1 : 0}&v=${Date.now() >> 16}")`);
    applied.push('--mica-image');
  }
  document.body.classList.toggle('system-titlebar', !!s.systemTitleBar);
  const hl = document.getElementById('hljs-theme');
  if (hl) hl.href = dark ? 'vendor/hljs/github-dark.css' : 'vendor/hljs/github.css';
}

export async function initTheme(settings) {
  state.settings = settings;
  const [theme, userThemes] = await Promise.all([call('theme:get'), call('themes:list')]);
  state.theme = theme;
  state.userThemes = userThemes;
  applyTheme();
  on('theme:changed', (t) => { state.theme = t; applyTheme(); });
  on('settings:changed', async (s) => {
    state.settings = s;
    // A theme file added since start-up: load it before applying.
    if (String(s.theme).startsWith('user:') && !state.userThemes.some((u) => u.id === s.theme)) {
      state.userThemes = await call('themes:list');
    }
    applyTheme();
  });
}

/** Apply settings now (optimistic local change), without waiting for the main process' echo. */
export function applySettings(settings) {
  state.settings = settings;
  applyTheme();
}

export function isDark() { return document.documentElement.dataset.theme === 'dark'; }
export function userThemes() { return state.userThemes; }
export async function reloadUserThemes() { state.userThemes = await call('themes:list'); applyTheme(); return state.userThemes; }

/** The current text scale (1 = normal). */
export function fontScale() {
  return parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--font-scale')) || 1;
}
