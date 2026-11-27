'use strict';
// Both catalogues have the same keys, every key used in the interface exists,
// and plural forms are well formed.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const en = JSON.parse(fs.readFileSync(path.join(ROOT, 'ui/locales/en.json'), 'utf8'));
const fr = JSON.parse(fs.readFileSync(path.join(ROOT, 'ui/locales/fr.json'), 'utf8'));

function sourceFiles(dir) {
  const out = [];
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) out.push(...sourceFiles(p));
    else if (d.name.endsWith('.js')) out.push(p);
  }
  return out;
}

test('catalogues have the same keys', () => {
  const a = Object.keys(en).sort();
  const b = Object.keys(fr).sort();
  assert.deepStrictEqual(a.filter((k) => !(k in fr)), [], 'missing in fr');
  assert.deepStrictEqual(b.filter((k) => !(k in en)), [], 'missing in en');
});

test('plural entries have one and other', () => {
  for (const cat of [en, fr]) {
    for (const [k, v] of Object.entries(cat)) {
      if (typeof v === 'object') {
        assert.ok(v.one && v.other, `${k} needs one/other`);
      } else assert.strictEqual(typeof v, 'string', k);
    }
  }
});

test('placeholders match between languages', () => {
  const vars = (v) => [...JSON.stringify(v).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
  for (const k of Object.keys(en)) {
    assert.deepStrictEqual([...new Set(vars(fr[k]))], [...new Set(vars(en[k]))], k);
  }
});

test('every key used by the interface exists', () => {
  const files = sourceFiles(path.join(ROOT, 'ui/js'));
  const used = new Set();
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(/\bt\('([a-zA-Z0-9_.]+)'/g)) used.add(m[1]);
    for (const m of src.matchAll(/'((?:col|view|sort)\.[a-zA-Z]+)'/g)) used.add(m[1]);
  }
  const missing = [...used].filter((k) => !(k in en));
  assert.deepStrictEqual(missing, []);
});
