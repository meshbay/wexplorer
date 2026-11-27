'use strict';
/**
 * Mounts through GVfs, the layer Nautilus uses:
 *
 *  - network locations (smb://, sftp://, ftp://, dav://, afp://, also MTP
 *    phones and cameras) are mounted with `gio mount` and browsed through the
 *    gvfsd-fuse bridge ($XDG_RUNTIME_DIR/gvfs/...), so every file operation of
 *    Explorer works on them unchanged;
 *  - removable drives are unmounted (`gio mount -u`), ejected (`-e`) or
 *    stopped (`-t`, "safely remove": unmount then power off) as GNOME does;
 *  - `gio mount -o` reports plugs/unplugs and mounts so the views stay live.
 *
 * `gio mount` asks for credentials on stdin; askMount() drives that dialogue
 * and turns its prompts into structured answers for the interface.
 */

const EventEmitter = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { run, which, HOME } = require('./util');

const events = new EventEmitter();

function gvfsRoot() {
  const rt = process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid()}`;
  return path.join(rt, 'gvfs');
}

function isGvfsPath(p) {
  const root = gvfsRoot();
  return p === root || p.startsWith(root + '/');
}

// ── `gio mount -li` ────────────────────────────────────────────────────────

/**
 * Parse the detailed listing into { drives, volumes, mounts } where orphan
 * volumes/mounts (not under a drive / volume) are listed at the top level.
 */
function parseList(text) {
  const out = { drives: [], volumes: [], mounts: [] };
  const stack = []; // [{ indent, obj }]
  const head = /^( *)(Drive|Volume|Mount)\(\d+\): ?(.*)$/;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const m = head.exec(line);
    if (m) {
      const indent = m[1].length;
      while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
      const parent = stack.length ? stack[stack.length - 1].obj : null;
      let obj;
      if (m[2] === 'Drive') {
        obj = { name: m[3], volumes: [] };
        out.drives.push(obj);
      } else if (m[2] === 'Volume') {
        obj = { name: m[3], mount: null };
        if (parent && parent.volumes) parent.volumes.push(obj); else out.volumes.push(obj);
        obj.drive = parent && parent.volumes ? parent : null;
      } else {
        const arrow = m[3].lastIndexOf(' -> ');
        obj = arrow >= 0 ? { name: m[3].slice(0, arrow), uri: m[3].slice(arrow + 4) } : { name: m[3], uri: '' };
        if (parent && 'mount' in parent) { parent.mount = obj; obj.volume = parent; } else out.mounts.push(obj);
      }
      stack.push({ indent, obj });
      continue;
    }
    const cur = stack.length ? stack[stack.length - 1].obj : null;
    if (!cur) continue;
    const kv = line.trim().match(/^([a-z_]+)=(.*)$/);
    if (kv) { cur[kv[1]] = kv[2] === '1' ? true : kv[2] === '0' ? false : kv[2]; continue; }
    const dev = line.trim().match(/^unix-device: '(.+)'$/);
    if (dev) cur.device = dev[1];
  }
  return out;
}

let cache = { at: 0, data: null, pending: null };
async function list(fresh = false) {
  if (!which('gio')) return { drives: [], volumes: [], mounts: [] };
  if (!fresh && cache.data && Date.now() - cache.at < 1500) return cache.data;
  if (cache.pending) return cache.pending;
  cache.pending = run('gio', ['mount', '-li'], { timeout: 8000 }).then((r) => {
    cache = { at: Date.now(), data: parseList(r.stdout || ''), pending: null };
    return cache.data;
  });
  return cache.pending;
}

function invalidate() { cache.at = 0; }

// ── Local paths of gvfs mounts ─────────────────────────────────────────────

const localPaths = new Map(); // uri -> local fuse path
async function localPathFor(uri) {
  if (uri.startsWith('file://')) return require('./util').uriToPath(uri);
  if (localPaths.has(uri)) return localPaths.get(uri);
  const r = await run('gio', ['info', '-a', 'standard::name', uri], { timeout: 8000 });
  const m = (r.stdout || '').match(/^local path: (.+)$/m);
  const p = m ? m[1].trim() : null;
  if (p) localPaths.set(uri, p);
  return p;
}

function schemeOf(uri) { return (uri.match(/^([a-z][a-z0-9+.-]*):/i) || [])[1]?.toLowerCase() || ''; }

/** Network (and device: MTP, camera) locations mounted through gvfs. */
async function networkMounts() {
  const l = await list();
  const all = [...l.mounts, ...l.volumes.map((v) => v.mount).filter(Boolean),
    ...l.drives.flatMap((d) => d.volumes.map((v) => v.mount)).filter(Boolean)];
  const out = [];
  for (const m of all) {
    if (!m.uri || m.uri.startsWith('file://') || m.is_shadowed === true) continue;
    const p = await localPathFor(m.uri);
    if (!p) continue;
    out.push({ label: m.name, uri: m.uri, path: p, scheme: schemeOf(m.uri), canUnmount: m.can_unmount !== false, canEject: m.can_eject === true });
  }
  return out;
}

/** GVfs flags for a local mount point (eject/unmount/stop), and its drive. */
async function flagsFor(mountPoint) {
  const l = await list();
  const uri = require('./util').pathToUri(mountPoint);
  for (const d of l.drives) {
    for (const v of d.volumes) {
      if (v.mount && v.mount.uri === uri) {
        return {
          canUnmount: v.mount.can_unmount !== false,
          canEject: v.mount.can_eject === true || d.can_eject === true,
          canStop: d.can_stop === true,
          removable: d.is_removable === true,
          drive: d.name, driveDevice: d.device, device: v.device,
        };
      }
    }
  }
  for (const v of l.volumes) {
    if (v.mount && v.mount.uri === uri) return { canUnmount: v.mount.can_unmount !== false, canEject: v.can_eject === true, canStop: false, removable: true, device: v.device };
  }
  return null;
}

/** Volumes of removable drives that are plugged in but not mounted. */
async function unmountedVolumes() {
  const l = await list();
  const out = [];
  for (const d of l.drives) {
    if (!d.is_removable) continue;
    for (const v of d.volumes) {
      if (!v.mount && v.can_mount !== false && v.device) {
        out.push({ label: v.name, device: v.device, drive: d.name, driveDevice: d.device, canEject: d.can_eject === true, canStop: d.can_stop === true });
      }
    }
  }
  return out;
}

// ── Interactive mount ──────────────────────────────────────────────────────

const PROMPT = /(User|Domain|Password)(?: \[([^\]]*)\])?: $/;
const CHOICE = /Choice: $/;

/**
 * Mount `uri`. `answers`: { user, domain, password, anonymous, choice }.
 * Resolves to one of:
 *   { ok: true }
 *   { auth: true, message, fields: ['user','domain','password'], defaults: {user, domain}, failed }
 *   { question: message, choices: [labels] }
 *   { error: message }
 */
function askMount(uri, answers = null, { gio = 'gio', timeout = 90000 } = {}) {
  return new Promise((resolve) => {
    const args = ['mount'];
    if (answers && answers.anonymous) args.push('-a');
    args.push(uri);
    const child = spawn(gio, args, { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, LC_ALL: 'C.UTF-8', LANGUAGE: 'C' } });
    let buf = '';
    let err = '';
    let message = [];
    let done = false;
    const asked = { user: 0, domain: 0, password: 0, choice: 0 };
    const fields = [];
    const defaults = {};
    const finish = (res) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { child.kill('SIGTERM'); } catch {}
      resolve(res);
    };
    const timer = setTimeout(() => finish({ error: 'timeout' }), timeout);
    const answer = (s) => { try { child.stdin.write(`${s}\n`); } catch {} };
    child.stdout.on('data', (d) => {
      buf += d.toString();
      // Lines before a prompt are the backend's message ("Authentication required...").
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) message.push(line);
      }
      const p = PROMPT.exec(buf);
      if (p) {
        buf = '';
        const key = p[1].toLowerCase();
        asked[key]++;
        if (!fields.includes(key)) fields.push(key);
        if (p[2] !== undefined) defaults[key] = p[2];
        // A second password prompt means the first one was refused.
        if (!answers || asked[key] > 1 || (key === 'password' && answers.password === undefined)) {
          finish({ auth: true, message: dedupe(message), fields: expectFields(fields, uri), defaults, failed: asked[key] > 1 });
          return;
        }
        answer(key === 'user' ? (answers.user ?? '') : key === 'domain' ? (answers.domain ?? '') : answers.password);
        message = [];
        return;
      }
      if (CHOICE.test(buf)) {
        const text = buf;
        buf = '';
        asked.choice++;
        const choices = [];
        for (const m of message) { const c = m.match(/^\[(\d+)\] (.*)$/); if (c) choices.push(c[2]); }
        const question = message.filter((m) => !/^\[\d+\] /.test(m)).join('\n');
        if (!answers || answers.choice === undefined || asked.choice > 1) {
          finish({ question, choices: choices.length ? choices : [text] });
          return;
        }
        answer(String(answers.choice + 1));
        message = [];
      }
    });
    child.stderr.on('data', (d) => { err += d.toString(); });
    child.on('error', (e) => finish({ error: String(e.message || e) }));
    child.on('exit', (code) => {
      if (done) return;
      if (code === 0) finish({ ok: true });
      else {
        const msg = (err.trim().split('\n').pop() || message.join(' ') || `gio exited with ${code}`)
          .replace(/^gio: /, '').replace(/^[a-z]+:\/\/\S+: /, '');
        if (/already mounted/i.test(msg)) finish({ ok: true });
        else finish({ error: msg });
      }
    });
  });
}

function dedupe(lines) { return [...new Set(lines)].join('\n'); }

// Always offer the fields a scheme can need, even if gio only asked for the password.
function expectFields(asked, uri) {
  const s = schemeOf(uri);
  const out = new Set(asked);
  out.add('password');
  if (s === 'smb') { out.add('user'); out.add('domain'); }
  if (!/@/.test(uri.split('/')[2] || '')) out.add('user');
  return ['user', 'domain', 'password'].filter((f) => out.has(f));
}

/** Mount, then return the local (FUSE) path of the requested location. */
async function mount(uri, answers) {
  if (!which('gio')) return { error: 'gio not found' };
  const res = await askMount(uri, answers);
  if (res.error) {
    // "Already mounted" arrives in the daemon's language: check the location instead.
    localPaths.delete(uri);
    const existing = await localPathFor(uri);
    if (existing && fs.existsSync(existing)) return { ok: true, path: existing };
  }
  if (!res.ok) return res;
  invalidate();
  localPaths.delete(uri);
  const p = await localPathFor(uri);
  if (!p) return { error: 'nofuse' };
  return { ok: true, path: p };
}

// ── Unmount / eject ────────────────────────────────────────────────────────

async function gioAction(args) {
  const r = await run('gio', ['mount', ...args], { timeout: 60000 });
  invalidate();
  if (r.ok) return { ok: true };
  const msg = (r.stderr || '').trim().split('\n').pop() || `exit ${r.code}`;
  // The daemon answers in the user's language: recognise "busy" in English and
  // French, and also by the fact that the location is still mounted afterwards.
  const busyText = /busy|in use|prevent|occup|utilis|emp[eê]ch/i.test(msg);
  return { error: msg.replace(/^gio: /, '').replace(/^[a-z]+:\/\/\S+: /, ''), busy: busyText };
}

async function unmountPath(p, force = false) {
  const target = isGvfsPath(p) ? (await networkMounts()).find((m) => m.path === p || p.startsWith(m.path + '/'))?.uri || p : p;
  return gioAction(force ? ['-u', '-f', target] : ['-u', target]);
}

/**
 * "Eject" as GNOME does it: eject the medium when the drive can, otherwise
 * unmount every volume of the drive and stop (power off) it, otherwise just
 * unmount.
 */
async function eject(p) {
  if (isGvfsPath(p)) return unmountPath(p);
  const f = await flagsFor(p);
  if (!f) return gioAction(['-u', p]);
  if (f.canEject) return gioAction(['-e', p]);
  if (f.canStop && f.driveDevice) {
    const l = await list(true);
    const drive = l.drives.find((d) => d.device === f.driveDevice);
    for (const v of (drive ? drive.volumes : [])) {
      if (v.mount && v.mount.uri) {
        const r = await gioAction(['-u', v.mount.uri]);
        if (r.error) return r;
      }
    }
    return gioAction(['-t', f.driveDevice]);
  }
  return gioAction(['-u', p]);
}

async function mountDevice(device) {
  let r = await gioAction(['-d', device]);
  if (r.error && which('udisksctl')) {
    // gvfs hides some volumes once unmounted (loop devices...): ask udisks directly.
    const u = await run('udisksctl', ['mount', '--no-user-interaction', '-b', device], { timeout: 30000 });
    invalidate();
    if (u.ok) {
      const m = (u.stdout || '').match(/ at (.+?)\.?\s*$/m);
      return { ok: true, path: m ? m[1] : null };
    }
    return r;
  }
  if (r.error) return r;
  // Find where it landed.
  const l = await list(true);
  for (const d of l.drives) for (const v of d.volumes) {
    if (v.device === device && v.mount) return { ok: true, path: await localPathFor(v.mount.uri) };
  }
  return { ok: true, path: null };
}

// ── Live updates ───────────────────────────────────────────────────────────

let monitor = null;
function startMonitor() {
  if (monitor || !which('gio')) return;
  // setpriv --pdeathsig: the monitor dies with us even if we crash.
  const [cmd, args] = which('setpriv') ? ['setpriv', ['--pdeathsig', 'TERM', 'gio', 'mount', '-o']] : ['gio', ['mount', '-o']];
  monitor = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'], detached: false, env: { ...process.env, LC_ALL: 'C.UTF-8', LANGUAGE: 'C' } });
  let t = null;
  monitor.stdout.on('data', () => {
    invalidate();
    clearTimeout(t);
    t = setTimeout(() => events.emit('changed'), 400);
  });
  monitor.on('exit', () => { monitor = null; });
  monitor.on('error', () => { monitor = null; });
}

function stopMonitor() { if (monitor) { monitor.kill(); monitor = null; } }

/** Remote URI for a path inside a gvfs mount (for bookmarks). */
async function uriForPath(p) {
  if (!isGvfsPath(p)) return null;
  for (const m of await networkMounts()) {
    if (p === m.path) return m.uri;
    if (p.startsWith(m.path + '/')) {
      const rest = p.slice(m.path.length + 1).split('/').map(encodeURIComponent).join('/');
      return m.uri.replace(/\/?$/, '/') + rest;
    }
  }
  return null;
}

module.exports = {
  events, gvfsRoot, isGvfsPath, parseList, list, networkMounts, flagsFor, unmountedVolumes,
  askMount, mount, unmountPath, eject, mountDevice, startMonitor, stopMonitor, uriForPath, schemeOf,
  invalidate, HOME,
};
