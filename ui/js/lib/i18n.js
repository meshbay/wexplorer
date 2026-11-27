/**
 * Localisation: catalogues in ui/locales/<lang>.json, flat keys.
 * A value is a string or, when rendered with a count `n`, an object keyed by
 * Intl.PluralRules category ({ one, other }).
 */

let lang = 'en';
let strings = {};
let fallback = {};
let plural = new Intl.PluralRules('en');

async function load(code) {
  const res = await fetch(`locales/${code}.json`);
  return res.ok ? res.json() : {};
}

export async function initI18n(code) {
  lang = code === 'fr' ? 'fr' : 'en';
  fallback = lang === 'en' ? {} : await load('en');
  strings = await load(lang);
  plural = new Intl.PluralRules(lang);
  document.documentElement.lang = lang;
}

export function getLang() { return lang; }

/** The interface languages, each named in itself. Adding one = a catalogue + a line here. */
export const LANGUAGES = [
  { code: 'en', name: 'English' },
  { code: 'fr', name: 'Français' },
];

export function t(key, vars) {
  let s = strings[key] ?? fallback[key];
  if (s === undefined) return key;
  if (typeof s === 'object') {
    const n = vars && typeof vars.n === 'number' ? vars.n : 0;
    s = s[plural.select(n)] ?? s.other ?? '';
  }
  if (vars) s = s.replace(/\{(\w+)\}/g, (all, k) => (k in vars ? (k === 'n' ? formatNumber(vars[k]) : String(vars[k])) : all));
  return s;
}

export function formatNumber(n) { return new Intl.NumberFormat(lang).format(n); }

const UNITS = { en: ['bytes', 'KB', 'MB', 'GB', 'TB', 'PB'], fr: ['octets', 'Ko', 'Mo', 'Go', 'To', 'Po'] };

/** Human readable size: "1.2 MB" / "1,2 Mo". */
export function formatSize(bytes) {
  if (bytes === null || bytes === undefined || Number.isNaN(bytes)) return '';
  const units = UNITS[lang] || UNITS.en;
  if (bytes < 1024) return t('size.bytes', { n: bytes });
  let i = 0;
  let v = bytes;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  const digits = v < 10 ? 1 : v < 100 ? 1 : 0;
  return `${new Intl.NumberFormat(lang, { maximumFractionDigits: digits }).format(v)} ${units[i]}`;
}

/** Exact size for Properties: "1.2 MB (1,234,567 bytes)". */
export function formatSizeLong(bytes) {
  if (bytes < 1024) return t('size.bytes', { n: bytes });
  return `${formatSize(bytes)} (${t('size.bytes', { n: bytes })})`;
}

let dateFmt = null;
let dateFmtLong = null;
export function formatDate(ms) {
  if (!ms) return '';
  dateFmt ??= new Intl.DateTimeFormat(lang, { dateStyle: 'short', timeStyle: 'short' });
  return dateFmt.format(new Date(ms));
}
export function formatDateLong(ms) {
  if (!ms) return '';
  dateFmtLong ??= new Intl.DateTimeFormat(lang, { dateStyle: 'full', timeStyle: 'medium' });
  return dateFmtLong.format(new Date(ms));
}

export function formatDuration(sec) {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return '--:--';
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return `${h ? h + ':' : ''}${mm}:${String(s).padStart(2, '0')}`;
}

/** Translate an error from the main process. */
export function errorText(code, fallbackText) {
  if (code && (strings[`error.${code}`] || fallback[`error.${code}`])) return t(`error.${code}`);
  return fallbackText || t('error.unknown');
}

/** Apply data-i18n attributes (static HTML). */
export function translateDom(root = document) {
  for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of root.querySelectorAll('[data-i18n-title]')) el.title = t(el.dataset.i18nTitle);
  for (const el of root.querySelectorAll('[data-i18n-placeholder]')) el.placeholder = t(el.dataset.i18nPlaceholder);
}
