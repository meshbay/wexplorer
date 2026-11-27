'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resolve, inUse } = require('../../src/main/config-dir');

function base() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'wexplorer-cfg-'));
}
function former(b) {
  const d = path.join(b, 'explorer');
  fs.mkdirSync(path.join(d, 'themes'), { recursive: true });
  fs.writeFileSync(path.join(d, 'settings.json'), '{"language":"fr"}');
  fs.writeFileSync(path.join(d, 'themes', 'nord.json'), '{}');
  fs.symlinkSync(`${os.hostname()}-999999999`, path.join(d, 'SingletonLock'));
  return d;
}

test('config dir: fresh install uses ~/.config/wexplorer', () => {
  const b = base();
  assert.strictEqual(resolve(b), path.join(b, 'wexplorer'));
  assert.ok(!fs.existsSync(path.join(b, 'wexplorer')), 'nothing created');
});

test('config dir: the former folder is moved once, without its stale lock', () => {
  const b = base();
  former(b);
  assert.strictEqual(resolve(b, { inUse: () => false }), path.join(b, 'wexplorer'));
  assert.ok(!fs.existsSync(path.join(b, 'explorer')));
  assert.strictEqual(fs.readFileSync(path.join(b, 'wexplorer', 'settings.json'), 'utf8'), '{"language":"fr"}');
  assert.ok(fs.existsSync(path.join(b, 'wexplorer', 'themes', 'nord.json')));
  assert.throws(() => fs.lstatSync(path.join(b, 'wexplorer', 'SingletonLock')));
});

test('config dir: left in place and used while an older build runs on it', () => {
  const b = base();
  former(b);
  assert.strictEqual(resolve(b, { inUse: () => true }), path.join(b, 'explorer'));
  assert.ok(fs.existsSync(path.join(b, 'explorer', 'settings.json')));
  assert.ok(!fs.existsSync(path.join(b, 'wexplorer')));
});

test('config dir: an existing wexplorer folder wins, the former one is not touched', () => {
  const b = base();
  former(b);
  fs.mkdirSync(path.join(b, 'wexplorer'));
  assert.strictEqual(resolve(b, { inUse: () => false }), path.join(b, 'wexplorer'));
  assert.ok(fs.existsSync(path.join(b, 'explorer', 'settings.json')));
});

test('config dir: a lock from a dead process or another host is stale', () => {
  const b = base();
  const d = former(b); // pid 999999999 does not exist
  assert.strictEqual(inUse(d), false);
  fs.rmSync(path.join(d, 'SingletonLock'));
  fs.symlinkSync(`not-${os.hostname()}-${process.pid}`, path.join(d, 'SingletonLock'));
  assert.strictEqual(inUse(d), false);
  fs.rmSync(path.join(d, 'SingletonLock'));
  assert.strictEqual(inUse(d), false);
});
