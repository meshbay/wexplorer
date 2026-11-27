'use strict';
/**
 * Main-process services that do not need Electron: MIME typing, URI escaping,
 * thumbnails (PNG text chunks, cache keys), the text index, file operations,
 * archives, search.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

// file-ops → trash → electron: give those modules a stub.
const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'electron') {
    return { shell: { trashItem: async () => { throw new Error('no trash in tests'); }, openPath: async () => '' }, app: { getLocale: () => 'en', getPreferredSystemLanguages: () => [] } };
  }
  return origLoad.call(this, request, ...rest);
};

const SRC = path.join(__dirname, '..', '..', 'src', 'main');
const util = require(path.join(SRC, 'util'));
const mime = require(path.join(SRC, 'mime'));
const thumbnails = require(path.join(SRC, 'thumbnails'));
const text = require(path.join(SRC, 'text-service'));
const fileOps = require(path.join(SRC, 'file-ops'));
require(path.join(SRC, 'archive'));
const search = require(path.join(SRC, 'search'));
const fsService = require(path.join(SRC, 'fs-service'));

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'explorer-unit-')); }

function runOp(kind, params, onConflict) {
  return new Promise((resolve) => {
    let id;
    id = fileOps.start(kind, params, (ev, payload) => {
      if (ev === 'conflict') fileOps.control(id, 'resolve', onConflict ? onConflict(payload) : { action: 'skip' });
      if (ev === 'update' && ['done', 'error', 'cancelled'].includes(payload.state)) resolve(payload);
    });
  });
}

test('pathToUri escapes like GLib g_filename_to_uri', () => {
  assert.strictEqual(util.pathToUri("/home/x/Vidéos/a b#c;d[e]~!$&'()*+,=:@é.txt"),
    "file:///home/x/Vid%C3%A9os/a%20b%23c%3Bd%5Be%5D~!$&'()*+,=:@%C3%A9.txt");
  assert.strictEqual(util.uriToPath('file:///home/x/Vid%C3%A9os/a%20b'), '/home/x/Vidéos/a b');
});

test('uniqueName and splitName', async () => {
  const d = tmpdir();
  fs.writeFileSync(path.join(d, 'a.txt'), '');
  fs.writeFileSync(path.join(d, 'a (2).txt'), '');
  assert.strictEqual(await util.uniqueName(d, 'a.txt'), 'a (3).txt');
  assert.strictEqual(await util.uniqueName(d, 'b.txt'), 'b.txt');
  assert.deepStrictEqual(util.splitName('x.tar.gz'), { stem: 'x', ext: '.tar.gz' });
  assert.deepStrictEqual(util.splitName('.bashrc'), { stem: '.bashrc', ext: '' });
});

test('mime types from shared-mime-info', () => {
  assert.strictEqual(mime.fromName('a.tar.gz'), 'application/x-compressed-tar');
  assert.strictEqual(mime.fromName('X.PDF'), 'application/pdf');
  assert.strictEqual(mime.fromName('Makefile'), 'text/x-makefile');
  assert.strictEqual(mime.fromName('data.json'), 'application/json');
  assert.strictEqual(mime.category('application/pdf', 'x.pdf'), 'pdf');
  assert.strictEqual(mime.category(mime.fromName('a.mkv'), 'a.mkv'), 'video');
  assert.strictEqual(mime.category(mime.fromName('a.deb'), 'a.deb'), 'package');
  assert.strictEqual(mime.category(mime.fromName('a.zip'), 'a.zip'), 'archive');
  assert.ok(mime.isA('application/json', 'text/plain'));
});

test('thumbnail PNG text chunks round-trip', () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000' +
    '1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
  const out = thumbnails.withPngText(png, { 'Thumb::URI': 'file:///a%20b', 'Thumb::MTime': 123 });
  assert.deepStrictEqual(thumbnails.readPngText(out), { 'Thumb::URI': 'file:///a%20b', 'Thumb::MTime': '123' });
  // Replacing keys does not duplicate them.
  const again = thumbnails.withPngText(out, { 'Thumb::URI': 'file:///c', 'Thumb::MTime': 5 });
  assert.deepStrictEqual(thumbnails.readPngText(again), { 'Thumb::URI': 'file:///c', 'Thumb::MTime': '5' });
  assert.strictEqual(thumbnails.hashFor('file:///home/x/a.png'), require('node:crypto').createHash('md5').update('file:///home/x/a.png').digest('hex'));
});

test('text index: lines anywhere in a large file, search, CRLF, Latin-1', async () => {
  const d = tmpdir();
  const f = path.join(d, 'big.log');
  const lines = [];
  for (let i = 1; i <= 20000; i++) lines.push(`line ${i} ${i % 1000 === 0 ? 'MARK' : ''}`);
  fs.writeFileSync(f, lines.join('\r\n') + '\r\n');
  const info = await text.open(f, () => {});
  await new Promise((r) => setTimeout(r, 200));
  const r = await text.lines(info.id, 12345 - 1, 3);
  assert.deepStrictEqual(r.lines, ['line 12345 ', 'line 12346 ', 'line 12347 ']);
  assert.strictEqual(await text.find(info.id, 'MARK', 5000, false), 5999);
  assert.strictEqual(await text.find(info.id, 'MARK', 5999, true), 4999);
  await text.close(info.id);

  const latin = path.join(d, 'latin.txt');
  fs.writeFileSync(latin, Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
  const li = await text.open(latin, () => {});
  assert.strictEqual(li.encoding, 'windows-1252');
  await new Promise((r) => setTimeout(r, 50));
  assert.deepStrictEqual((await text.lines(li.id, 0, 1)).lines, ['café']);
  await text.close(li.id);

  const bin = path.join(d, 'x.bin');
  fs.writeFileSync(bin, Buffer.from([0, 1, 2, 3, 0, 255]));
  const bi = await text.open(bin, () => {});
  assert.strictEqual(bi.binary, true);
  await text.close(bi.id);
});

test('copy into the same folder makes "name - Copy"', async () => {
  const d = tmpdir();
  fs.writeFileSync(path.join(d, 'a.txt'), 'x');
  const s = await runOp('copy', { sources: [path.join(d, 'a.txt')], destDir: d, copySuffix: 'Copie' });
  assert.strictEqual(s.state, 'done');
  assert.ok(fs.existsSync(path.join(d, 'a - Copie.txt')));
  assert.deepStrictEqual(s.result.created, [path.join(d, 'a - Copie.txt')]);
});

test('copy a tree with a symlink, preserving mtime and mode; conflicts', async () => {
  const d = tmpdir();
  const src = path.join(d, 'src');
  fs.mkdirSync(path.join(src, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(src, 'sub', 'f.sh'), '#!/bin/sh\n');
  fs.chmodSync(path.join(src, 'sub', 'f.sh'), 0o755);
  fs.utimesSync(path.join(src, 'sub', 'f.sh'), new Date(1000000000000), new Date(1000000000000));
  fs.symlinkSync('sub/f.sh', path.join(src, 'link'));
  const dest = path.join(d, 'dest');
  fs.mkdirSync(dest);
  let s = await runOp('copy', { sources: [src], destDir: dest });
  assert.strictEqual(s.state, 'done');
  const copied = path.join(dest, 'src', 'sub', 'f.sh');
  assert.strictEqual(fs.statSync(copied).mode & 0o777, 0o755);
  assert.strictEqual(Math.round(fs.statSync(copied).mtimeMs), 1000000000000);
  assert.strictEqual(fs.readlinkSync(path.join(dest, 'src', 'link')), 'sub/f.sh');

  // Second copy: folders merge, the file conflicts; "keep both".
  s = await runOp('copy', { sources: [src], destDir: dest }, () => ({ action: 'keepBoth', applyAll: true }));
  assert.strictEqual(s.state, 'done');
  assert.ok(fs.existsSync(path.join(dest, 'src', 'sub', 'f (2).sh')));

  // Replace
  fs.writeFileSync(path.join(src, 'sub', 'f.sh'), 'new');
  s = await runOp('copy', { sources: [path.join(src, 'sub', 'f.sh')], destDir: path.join(dest, 'src', 'sub') }, () => ({ action: 'replace' }));
  assert.strictEqual(fs.readFileSync(copied, 'utf8'), 'new');
});

test('move, refuse moving a folder into itself, cancel', async () => {
  const d = tmpdir();
  fs.mkdirSync(path.join(d, 'a', 'b'), { recursive: true });
  fs.writeFileSync(path.join(d, 'a', 'x.txt'), 'x');
  let s = await runOp('move', { sources: [path.join(d, 'a')], destDir: path.join(d, 'a', 'b') });
  assert.strictEqual(s.state, 'error');
  assert.strictEqual(s.errors[0].code, 'EINTOSELF');
  fs.mkdirSync(path.join(d, 'z'));
  s = await runOp('move', { sources: [path.join(d, 'a', 'x.txt')], destDir: path.join(d, 'z') });
  assert.strictEqual(s.state, 'done');
  assert.deepStrictEqual(s.result.moved, [{ from: path.join(d, 'a', 'x.txt'), to: path.join(d, 'z', 'x.txt') }]);
  // Undo-style move by pairs
  s = await runOp('move', { pairs: [{ from: path.join(d, 'z', 'x.txt'), to: path.join(d, 'a', 'x.txt') }] });
  assert.ok(fs.existsSync(path.join(d, 'a', 'x.txt')));
});

test('a copy can be paused, reports its totals, and cancelling removes the partial file', async () => {
  const d = tmpdir();
  const big = path.join(d, 'big.bin');
  const fd = fs.openSync(big, 'w');
  const chunk = Buffer.alloc(1024 * 1024, 7);
  for (let i = 0; i < 48; i++) fs.writeSync(fd, chunk);
  fs.closeSync(fd);
  fs.mkdirSync(path.join(d, 'out'));
  let pausedSnapshot = null;
  const s = await new Promise((resolve) => {
    const id = fileOps.start('copy', { sources: [big], destDir: path.join(d, 'out') }, (ev, p) => {
      if (ev !== 'update') return;
      if (p.state === 'running' && !pausedSnapshot) {
        fileOps.control(id, 'pause');
        pausedSnapshot = p;
        setTimeout(() => fileOps.control(id, 'cancel'), 100);
      }
      if (['done', 'error', 'cancelled'].includes(p.state)) resolve(p);
    });
  });
  assert.strictEqual(pausedSnapshot.bytesTotal, 48 * 1024 * 1024);
  assert.strictEqual(pausedSnapshot.filesTotal, 1);
  assert.strictEqual(s.state, 'cancelled');
  assert.ok(s.bytesDone < s.bytesTotal);
  assert.ok(!fs.existsSync(path.join(d, 'out', 'big.bin')), 'partial copy removed');
});

test('permanent delete', async () => {
  const d = tmpdir();
  fs.mkdirSync(path.join(d, 'gone', 'deep'), { recursive: true });
  const s = await runOp('delete', { sources: [path.join(d, 'gone')] });
  assert.strictEqual(s.state, 'done');
  assert.ok(!fs.existsSync(path.join(d, 'gone')));
});

test('compress then extract (zip and tar.gz), single and multiple roots', async () => {
  const d = tmpdir();
  fs.mkdirSync(path.join(d, 'proj'));
  fs.writeFileSync(path.join(d, 'proj', 'a.txt'), 'A');
  fs.writeFileSync(path.join(d, 'b.txt'), 'B');
  for (const fmt of ['zip', 'tar.gz']) {
    let s = await runOp('compress', { sources: [path.join(d, 'proj')], format: fmt });
    assert.strictEqual(s.state, 'done', JSON.stringify(s.errors));
    const archive = s.result.created[0];
    assert.ok(archive.endsWith(`proj.${fmt}`));
    const out = path.join(d, `out-${fmt}`);
    fs.mkdirSync(out);
    s = await runOp('extract', { sources: [archive], destDir: out });
    assert.strictEqual(s.state, 'done', JSON.stringify(s.errors));
    // One root folder: extracted as is, no extra wrapper.
    assert.strictEqual(fs.readFileSync(path.join(out, 'proj', 'a.txt'), 'utf8'), 'A');
    fs.rmSync(archive);
  }
  // Several roots: wrapped in a folder named after the archive.
  let s = await runOp('compress', { sources: [path.join(d, 'proj'), path.join(d, 'b.txt')], format: 'zip', destName: 'multi' });
  const out = path.join(d, 'out-multi');
  fs.mkdirSync(out);
  s = await runOp('extract', { sources: [path.join(d, 'multi.zip')], destDir: out });
  assert.strictEqual(fs.readFileSync(path.join(out, 'multi', 'b.txt'), 'utf8'), 'B');
});

test('recursive search is accent- and case-insensitive, with wildcards', async () => {
  const d = tmpdir();
  fs.mkdirSync(path.join(d, 'x', 'y'), { recursive: true });
  fs.writeFileSync(path.join(d, 'x', 'y', 'Été 2024.JPG'), '');
  fs.writeFileSync(path.join(d, 'x', 'other.txt'), '');
  const run = (q) => new Promise((resolve) => {
    const found = [];
    search.start(d, q, {}, (ev, p) => { if (ev === 'results') found.push(...p.entries.map((e) => e.name)); if (ev === 'done') resolve(found); });
  });
  assert.deepStrictEqual(await run('ete'), ['Été 2024.JPG']);
  assert.deepStrictEqual(await run('*.jpg'), ['Été 2024.JPG']);
  assert.deepStrictEqual((await run('o')).sort(), ['other.txt']);
});

test('listing flags hidden files (dotfiles and .hidden)', async () => {
  const d = tmpdir();
  fs.writeFileSync(path.join(d, '.dot'), '');
  fs.writeFileSync(path.join(d, 'listed'), '');
  fs.writeFileSync(path.join(d, 'visible.txt'), '');
  fs.writeFileSync(path.join(d, '.hidden'), 'listed\n');
  fs.symlinkSync('nowhere', path.join(d, 'broken'));
  const r = await fsService.listDir(d);
  const by = Object.fromEntries(r.entries.map((e) => [e.name, e]));
  assert.strictEqual(by['.dot'].hidden, true);
  assert.strictEqual(by.listed.hidden, true);
  assert.strictEqual(by['visible.txt'].hidden, false);
  assert.strictEqual(by.broken.broken, true);
  await assert.rejects(fsService.rename(path.join(d, 'visible.txt'), 'listed'), /exists/);
  await assert.rejects(fsService.rename(path.join(d, 'visible.txt'), 'a/b'), /slash/);
  assert.strictEqual(path.basename(await fsService.mkdir(d, 'New')), 'New');
  assert.strictEqual(path.basename(await fsService.mkdir(d, 'New')), 'New (2)');
});
