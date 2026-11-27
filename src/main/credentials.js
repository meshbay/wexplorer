'use strict';
/**
 * "Remember password" for network locations. Secrets are encrypted with
 * Electron's safeStorage, whose key lives in the GNOME keyring (libsecret);
 * without a real keyring (basic_text backend) the option is not offered at
 * all rather than storing passwords under a hard-coded key.
 *
 * Passwords that Nautilus saved in the keyring are used by gvfs directly and
 * never pass through here.
 */

const fs = require('node:fs');
const path = require('node:path');
const { safeStorage } = require('electron');
const settings = require('./settings');

const FILE = path.join(settings.DIR, 'credentials.json');

function available() {
  try {
    if (!safeStorage.isEncryptionAvailable()) return false;
    const backend = safeStorage.getSelectedStorageBackend ? safeStorage.getSelectedStorageBackend() : 'unknown';
    return backend !== 'basic_text';
  } catch { return false; }
}

/** One entry per server and share: smb://host/share, sftp://user@host:port */
function keyFor(uri) {
  try {
    const u = new URL(uri.replace(/^ssh:/i, 'sftp:'));
    const scheme = u.protocol.replace(':', '').toLowerCase();
    const share = scheme === 'smb' ? (u.pathname.split('/')[1] || '').toLowerCase() : '';
    return `${scheme}://${u.username ? decodeURIComponent(u.username) + '@' : ''}${u.hostname.toLowerCase()}${u.port ? ':' + u.port : ''}/${share}`;
  } catch { return uri; }
}

function readAll() {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return {}; }
}

function writeAll(data) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, FILE);
}

function get(uri) {
  if (!available()) return null;
  const enc = readAll()[keyFor(uri)];
  if (!enc) return null;
  try { return JSON.parse(safeStorage.decryptString(Buffer.from(enc, 'base64'))); } catch { return null; }
}

function set(uri, creds) {
  if (!available()) return false;
  const data = readAll();
  const value = { user: creds.user || '', domain: creds.domain || '', password: creds.password || '' };
  data[keyFor(uri)] = safeStorage.encryptString(JSON.stringify(value)).toString('base64');
  writeAll(data);
  return true;
}

function forget(uri) {
  const data = readAll();
  if (data[keyFor(uri)]) { delete data[keyFor(uri)]; writeAll(data); }
}

function count() { return Object.keys(readAll()).length; }

/** Forget every saved password (the encrypted file is removed). */
function forgetAll() {
  try { fs.unlinkSync(FILE); } catch {}
}

module.exports = { available, get, set, forget, forgetAll, count, keyFor };
