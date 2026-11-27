'use strict';
/**
 * The configuration folder from before the rename (~/.config/explorer) is
 * moved to ~/.config/wexplorer at the first start, settings included.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { launch, fixture } = require('./harness');

test('the former configuration folder is migrated', async () => {
  const ctx = await launch({ args: [fixture()], settings: { language: 'fr' }, configName: 'explorer' });
  try {
    assert.strictEqual(await ctx.win.evaluate(() => document.documentElement.lang), 'fr', 'settings kept');
    assert.ok(fs.existsSync(path.join(ctx.config, 'wexplorer', 'settings.json')));
    assert.ok(!fs.existsSync(path.join(ctx.config, 'explorer')));
    assert.ok(fs.existsSync(path.join(ctx.config, 'wexplorer', 'Local State')) || fs.readdirSync(path.join(ctx.config, 'wexplorer')).length > 1, 'Chromium data there too');
    assert.deepStrictEqual(ctx.errors, []);
  } finally {
    await ctx.app.close();
  }
});
