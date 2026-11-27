/**
 * Shared state of an explorer window: app info, settings, places, the
 * clipboard (to dim cut items), MIME descriptions. A minimal event bus keeps
 * components in sync.
 */
import { call, on } from '../lib/api.js';
import { t } from '../lib/i18n.js';

const listeners = new Map();

export const store = {
  info: null,
  settings: null,
  places: null,
  cut: new Set(),        // paths currently cut (dimmed)
  mimeNames: new Map(),  // mime -> description
  trashCount: 0,
};

export function emit(event, payload) {
  for (const cb of listeners.get(event) || []) {
    try { cb(payload); } catch (e) { console.error(event, e); }
  }
}

export function subscribe(event, cb) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event).add(cb);
  return () => listeners.get(event).delete(cb);
}

export async function initStore() {
  const [info, settings] = await Promise.all([call('app:info'), call('settings:get')]);
  store.info = info;
  store.settings = settings;
  await refreshPlaces();
  refreshTrashCount();
  on('settings:changed', (s) => { const prev = store.settings; store.settings = s; emit('settings', { prev, next: s }); });
  on('places:changed', () => refreshPlaces());
  on('trash:changed', () => { refreshTrashCount(); emit('trash'); });
}

export async function refreshPlaces() {
  store.places = await call('places:get');
  emit('places', store.places);
}

async function refreshTrashCount() {
  try { store.trashCount = await call('trash:count'); emit('trashCount', store.trashCount); } catch {}
}

export function setSetting(patch) {
  // Optimistic: the view reacts now; the main process echoes it back.
  const prev = store.settings;
  store.settings = { ...store.settings, ...patch };
  emit('settings', { prev, next: store.settings });
  return call('settings:set', patch);
}

/** Localised type description, loaded in batches from shared-mime-info. */
let pendingMimes = new Set();
let mimeTimer = null;
export function typeName(entry) {
  if (entry.kind === 'dir') return t('type.folder');
  if (entry.isLink && entry.broken) return t('type.brokenLink');
  const m = entry.mime;
  if (!m) return '';
  if (store.mimeNames.has(m)) {
    const name = store.mimeNames.get(m);
    if (name) return name[0].toUpperCase() + name.slice(1);
    return extTypeName(entry);
  }
  pendingMimes.add(m);
  if (!mimeTimer) {
    mimeTimer = setTimeout(async () => {
      const list = [...pendingMimes];
      pendingMimes = new Set();
      mimeTimer = null;
      try {
        const res = await call('mime:describe', list);
        for (const [k, v] of Object.entries(res)) store.mimeNames.set(k, v);
        emit('mimeNames');
      } catch {}
    }, 30);
  }
  return extTypeName(entry);
}

function extTypeName(entry) {
  const i = entry.name.lastIndexOf('.');
  if (i > 0 && i < entry.name.length - 1) return t('type.fileExt', { ext: entry.name.slice(i + 1).toUpperCase() });
  return t('type.file');
}

/** The mount point (volume) holding a path, for the move-vs-copy rule. */
export function volumeOf(p) {
  let best = '/';
  const all = [...((store.places && store.places.volumes) || []), ...((store.places && store.places.network) || [])];
  for (const v of all) {
    if ((p === v.path || p.startsWith(v.path + '/')) && v.path.length > best.length) best = v.path;
  }
  return best;
}

/** The network location (gvfs mount) holding a path, or null. */
export function networkOf(p) {
  for (const n of (store.places && store.places.network) || []) {
    if (p === n.path || p.startsWith(n.path + '/')) return n;
  }
  return null;
}
