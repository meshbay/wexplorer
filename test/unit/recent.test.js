'use strict';
// Clearing the recent-files history edits recently-used.xbel only: the files stay.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'electron') return {};
  return origLoad.call(this, request, ...rest);
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'explorer-recent-'));
process.env.XDG_DATA_HOME = path.join(tmp, 'data');
fs.mkdirSync(process.env.XDG_DATA_HOME);
const gnome = require(path.join(__dirname, '..', '..', 'src', 'main', 'gnome'));
const { pathToUri } = require(path.join(__dirname, '..', '..', 'src', 'main', 'util'));

function entry(p) {
  return `  <bookmark href="${pathToUri(p).replace(/&/g, '&amp;')}" added="2026-11-22T11:23:27Z" modified="2026-11-22T11:23:27Z" visited="2026-11-2${p.length % 9}T11:23:27Z">
    <info>
      <metadata owner="http://freedesktop.org">
        <mime:mime-type type="text/plain"/>
        <bookmark:groups>
          <bookmark:group>Office</bookmark:group>
        </bookmark:groups>
        <bookmark:applications>
          <bookmark:application name="Text Editor" exec="&apos;gnome-text-editor %u&apos;" modified="2026-11-22T11:23:27Z" count="1"/>
        </bookmark:applications>
      </metadata>
    </info>
  </bookmark>
`;
}

const files = ['a.txt', 'b & c.txt', 'é d.txt'].map((n) => path.join(tmp, n));
for (const f of files) fs.writeFileSync(f, 'keep me');
const xbelFile = path.join(process.env.XDG_DATA_HOME, 'recently-used.xbel');
function writeXbel() {
  fs.writeFileSync(xbelFile, `<?xml version="1.0" encoding="UTF-8"?>
<xbel version="1.0"
      xmlns:bookmark="http://www.freedesktop.org/standards/desktop-bookmarks"
      xmlns:mime="http://www.freedesktop.org/standards/shared-mime-info"
>
${files.map(entry).join('')}</xbel>
`, { mode: 0o600 });
}

test('lists, removes one entry, then clears the history; files are untouched', async () => {
  writeXbel();
  assert.strictEqual(await gnome.recentCount(), 3);
  assert.deepStrictEqual((await gnome.recent()).map((r) => r.path).sort(), [...files].sort());

  assert.strictEqual(await gnome.removeRecent([files[1]]), 1);
  assert.deepStrictEqual((await gnome.recent()).map((r) => r.path).sort(), [files[0], files[2]].sort());
  const xml = fs.readFileSync(xbelFile, 'utf8');
  assert.ok(xml.includes('</xbel>') && xml.includes('<bookmark:group>Office</bookmark:group>'), 'still a well-formed history');
  assert.strictEqual(fs.statSync(xbelFile).mode & 0o777, 0o600, 'permissions kept');

  assert.strictEqual(await gnome.clearRecent(), 2);
  assert.strictEqual(await gnome.recentCount(), 0);
  assert.deepStrictEqual(await gnome.recent(), []);
  for (const f of files) assert.strictEqual(fs.readFileSync(f, 'utf8'), 'keep me');
});
