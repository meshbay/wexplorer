'use strict';
/**
 * The configuration folder, $XDG_CONFIG_HOME/wexplorer. It holds the
 * settings, user themes, saved passwords and Chromium's own data.
 *
 * Builds from before the rename used $XDG_CONFIG_HOME/explorer. That folder is
 * moved once. If an older build is still running on it, it is left in place
 * and used as is for this start: Chromium's single-instance lock then hands
 * the command line to the running instance. The move happens at the next
 * start.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const NAME = 'wexplorer';
const FORMER = 'explorer';
const LOCKS = ['SingletonLock', 'SingletonCookie', 'SingletonSocket'];

/** Is the Chromium instance that holds `dir`'s lock (link to "host-pid") alive, and ours? */
function inUse(dir) {
  let target;
  try { target = fs.readlinkSync(path.join(dir, 'SingletonLock')); } catch { return false; }
  const cut = target.lastIndexOf('-');
  const host = target.slice(0, cut);
  const pid = Number(target.slice(cut + 1));
  if (!pid || host !== os.hostname()) return false;
  try {
    // A reused pid would belong to some other program.
    const cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8');
    return /explorer|windoes/i.test(cmd);
  } catch { return false; }
}

/**
 * The folder to use under `base`, migrating the former one when possible.
 * @param {string} base  $XDG_CONFIG_HOME
 * @param {{ inUse?: (dir: string) => boolean }} [opts]
 */
function resolve(base, { inUse: busy = inUse } = {}) {
  const dir = path.join(base, NAME);
  const former = path.join(base, FORMER);
  if (fs.existsSync(dir) || !fs.existsSync(path.join(former, 'settings.json'))) return dir;
  if (busy(former)) return former;
  try {
    fs.renameSync(former, dir);
  } catch (e) {
    console.error(`Could not move ${former} to ${dir}: ${e.message}`);
    return former;
  }
  for (const f of LOCKS) fs.rmSync(path.join(dir, f), { force: true });
  return dir;
}

module.exports = { resolve, inUse, NAME, FORMER };
