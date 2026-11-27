/**
 * Network locations (smb, sftp, ftp, dav...) and removable drives:
 * connecting with credentials, disconnecting, unmounting, ejecting.
 */
import { h } from '../lib/dom.js';
import { call } from '../lib/api.js';
import { icon } from '../lib/icons.js';
import { t } from '../lib/i18n.js';
import { openDialog, toast } from '../lib/dialog.js';
import { store, refreshPlaces } from './store.js';

export const NETWORK = 'explorer:network';

export function isRemoteUri(s) {
  return /^(smb|sftp|ssh|ftp|ftps|dav|davs|afp|nfs|mtp|gphoto2):\/\//i.test(String(s).trim());
}

/** A readable name for a URI: "share on host", "user@host". */
export function uriLabel(uri) {
  try {
    const u = new URL(uri.replace(/^ssh:/i, 'sftp:'));
    const scheme = u.protocol.slice(0, -1).toLowerCase();
    if (scheme === 'smb') {
      const share = decodeURIComponent(u.pathname.split('/')[1] || '');
      return share ? t('net.shareOn', { share, host: u.hostname }) : u.hostname;
    }
    const user = u.username ? `${decodeURIComponent(u.username)}@` : '';
    const rest = u.pathname && u.pathname !== '/' ? decodeURIComponent(u.pathname) : '';
    return `${user}${u.hostname}${rest}`;
  } catch { return uri; }
}

function authDialog(uri, res, canRemember) {
  return openDialog((close) => {
    const smb = /^smb:/i.test(uri);
    const fields = res.fields || ['password'];
    const user = h('input', { class: 'input', value: res.defaults?.user ?? '', autocomplete: 'off', spellcheck: false });
    const domain = h('input', { class: 'input', value: res.defaults?.domain ?? 'WORKGROUP', spellcheck: false });
    const password = h('input', { class: 'input', type: 'password', autocomplete: 'off' });
    const remember = h('input', { type: 'checkbox' });
    const anon = h('input', { type: 'radio', name: 'who' });
    const registered = h('input', { type: 'radio', name: 'who', checked: true });
    const rows = h('div', { class: 'props-grid', style: { gridTemplateColumns: '150px 1fr' } });
    const add = (label, input) => rows.append(h('label', { class: 'k' }, label), input);
    if (fields.includes('user')) add(t('net.user'), user);
    if (fields.includes('domain')) add(t('net.domain'), domain);
    add(t('net.password'), password);
    const setAnon = () => { for (const el of [user, domain, password, remember]) el.disabled = anon.checked; };
    anon.onchange = setAnon;
    registered.onchange = setAnon;
    const submit = () => close(anon.checked ? { answers: { anonymous: true } } : {
      answers: { user: user.value, domain: domain.value, password: password.value },
      remember: remember.checked,
    });
    for (const el of [user, domain, password]) el.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
    return {
      title: t('net.authTitle'),
      body: h('div', { style: { width: '440px' } },
        res.failed || res.storedRefused ? h('div', { class: 'infobar error', style: { marginBottom: '12px' } }, icon('error_circle', 16), h('span', null, t('net.authFailed'))) : null,
        // gvfs starts its message with its own "Authentication required" line: the title says it already.
        h('p', { class: 'muted', style: { whiteSpace: 'pre-line' } }, (res.message || uri).split('\n').filter((l, i, a) => !(i === 0 && a.length > 1)).join('\n')),
        smb ? h('div', { style: { display: 'flex', gap: '20px', marginBottom: '8px' } },
          h('label', { class: 'radio' }, registered, t('net.registered')),
          h('label', { class: 'radio' }, anon, t('net.anonymous'))) : null,
        rows,
        canRemember ? h('label', { class: 'check', style: { marginTop: '12px' } }, remember, t('net.remember')) : null),
      footer: [
        h('button', { class: 'btn primary', onclick: submit }, t('net.connect')),
        h('button', { class: 'btn', onclick: () => close(null) }, t('common.cancel')),
      ],
      onOpen: () => (fields.includes('user') && !user.value ? user : password).focus(),
    };
  });
}

function questionDialog(res) {
  return openDialog((close) => ({
    title: t('net.questionTitle'),
    body: h('div', { style: { width: '460px' } }, h('p', { style: { whiteSpace: 'pre-line' } }, res.question)),
    footer: res.choices.map((c, i) => h('button', { class: ['btn', i === 0 && 'primary'], onclick: () => close(i) }, c)),
  }));
}

/**
 * Mount a remote location, asking for credentials or confirmations as gvfs
 * needs them. Resolves with the local path, or null.
 */
export async function connect(uri) {
  uri = String(uri).trim();
  const canRemember = await call('net:canRemember').catch(() => false);
  const busy = toast({ title: t('net.connecting', { name: uriLabel(uri) }), timeout: 0 });
  let answers = null;
  let remember = false;
  try {
    for (let attempt = 0; attempt < 6; attempt++) {
      const res = await call('net:mount', uri, answers, remember);
      if (res.ok) { await refreshPlaces(); return res.path; }
      if (res.auth) {
        busy.hidden = true;
        const r = await authDialog(uri, res, canRemember);
        busy.hidden = false;
        if (!r) return null;
        answers = { ...(answers || {}), ...r.answers };
        if (r.answers.anonymous) { delete answers.user; delete answers.password; }
        remember = !!r.remember;
        continue;
      }
      if (res.question) {
        busy.hidden = true;
        const choice = await questionDialog(res);
        busy.hidden = false;
        if (choice === undefined || choice === null) return null;
        answers = { ...(answers || {}), choice };
        continue;
      }
      const msg = res.error === 'nofuse' ? t('net.noFuse') : res.error === 'scheme' ? t('net.badScheme') : res.error;
      toast({ kind: 'error', title: t('net.failed', { name: uriLabel(uri) }), text: msg, timeout: 12000 });
      return null;
    }
    return null;
  } finally {
    busy.remove();
  }
}

/** "Connect to server" dialog. Resolves with the URI to open, or null. */
export function connectDialog() {
  return openDialog((close) => {
    const input = h('input', { class: 'input', placeholder: 'smb://serveur/partage', spellcheck: false, autofocus: true, style: { width: '100%' } });
    const submit = () => { const v = input.value.trim(); if (v) close(isRemoteUri(v) ? v : `smb://${v.replace(/^\/+/, '')}`); };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
    const recent = (store.settings.recentServers || []).map((u) => {
      const b = h('button', { class: 'app-row' }, icon(/^smb/i.test(u) ? 'desktop_signal' : 'server', 20),
        h('div', { class: 'ar-text' }, h('span', null, uriLabel(u)), h('span', { class: 'ar-sub' }, u)));
      b.onclick = () => close(u);
      return b;
    });
    return {
      title: t('net.connectTitle'),
      body: h('div', { style: { width: '480px' } },
        h('p', { class: 'muted' }, t('net.connectHelp')),
        input,
        h('div', { class: 'muted', style: { fontSize: 'var(--fs-caption)', margin: '8px 0 4px', lineHeight: '1.5' } },
          'smb://nas/photos   ·   sftp://user@serveur/home/user   ·   ftp://ftp.example.org   ·   davs://cloud.example.org/remote.php/webdav'),
        recent.length ? h('div', { class: 'menu-header', style: { padding: '12px 0 4px' } }, t('net.recent')) : null,
        recent.length ? h('div', { class: 'app-list', style: { margin: 0 } }, recent) : null),
      footer: [
        h('button', { class: 'btn primary', onclick: submit }, t('net.connect')),
        h('button', { class: 'btn', onclick: () => close(null) }, t('common.cancel')),
      ],
      onOpen: () => input.focus(),
    };
  });
}

/** Unmount (or disconnect) a mount point; offers to force it when busy. */
export async function unmount(app, path, label) {
  await app.leaveLocation(path);
  let r = await call('vol:unmount', path, false);
  if (r.error && r.busy) {
    const ok = await askForce(label, r.error);
    if (!ok) return false;
    r = await call('vol:unmount', path, true);
  }
  if (r.error) { toast({ kind: 'error', title: t('vol.unmountFailed', { name: label }), text: r.error, timeout: 12000 }); return false; }
  await refreshPlaces();
  return true;
}

/** Eject a removable drive the way GNOME does ("safely remove"). */
export async function eject(app, path, label) {
  await app.leaveLocation(path);
  const r = await call('vol:eject', path);
  if (r.error) {
    toast({ kind: 'error', title: t('vol.ejectFailed', { name: label }), text: r.busy ? t('vol.busy') : r.error, timeout: 12000 });
    return false;
  }
  await refreshPlaces();
  toast({ title: t('vol.safeToRemove', { name: label }), timeout: 6000 });
  return true;
}

export async function mountDevice(device, label) {
  const r = await call('vol:mount', device);
  if (r.error) { toast({ kind: 'error', title: t('vol.mountFailed', { name: label }), text: r.error, timeout: 12000 }); return null; }
  await refreshPlaces();
  return r.path;
}

function askForce(label, message) {
  return openDialog((close) => ({
    title: t('vol.busyTitle'),
    body: h('div', { style: { width: '440px' } }, h('p', null, t('vol.busyMessage', { name: label })), h('p', { class: 'muted' }, message)),
    footer: [
      h('button', { class: 'btn', onclick: () => close(true) }, t('vol.force')),
      h('button', { class: 'btn primary', onclick: () => close(false) }, t('common.cancel')),
    ],
  }));
}
