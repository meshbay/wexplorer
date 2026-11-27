'use strict';
/** The main process' own strings (native dialogs), from the interface's catalogues. */

const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');

const LOCALES_DIR = path.join(__dirname, '..', '..', 'ui', 'locales');
const SUPPORTED = ['en', 'fr'];
const catalogs = {};

function catalog(lang) {
  if (!catalogs[lang]) {
    try { catalogs[lang] = JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, `${lang}.json`), 'utf8')); } catch { catalogs[lang] = {}; }
  }
  return catalogs[lang];
}

function systemLanguage() {
  const candidates = [process.env.LC_ALL, process.env.LC_MESSAGES, process.env.LANG, app.getLocale(), ...app.getPreferredSystemLanguages()];
  for (const c of candidates) {
    if (!c) continue;
    const base = c.split(/[_.@-]/)[0].toLowerCase();
    if (SUPPORTED.includes(base)) return base;
  }
  return 'en';
}

function resolve(setting) {
  return SUPPORTED.includes(setting) ? setting : systemLanguage();
}

function t(lang, key, vars) {
  let s = catalog(lang)[key] ?? catalog('en')[key] ?? key;
  if (typeof s === 'object') s = s.other || '';
  return vars ? s.replace(/\{(\w+)\}/g, (_, k) => (k in vars ? String(vars[k]) : `{${k}}`)) : s;
}

module.exports = { t, resolve, systemLanguage, SUPPORTED };
