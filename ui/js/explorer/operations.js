/**
 * Client side of file operations: start them, show progress (a Windows 11
 * style panel, only for operations that last), ask about conflicts, and keep
 * the Undo history.
 */
import { h, basename, dirname } from '../lib/dom.js';
import { call, on, errorCode } from '../lib/api.js';
import { icon } from '../lib/icons.js';
import { t, formatSize, formatDate, errorText } from '../lib/i18n.js';
import { openDialog, confirm, toast } from '../lib/dialog.js';
import { store, emit } from './store.js';

const running = new Map(); // id -> { resolve, kind, row, shownAt }
let panel = null;
let panelList = null;
let host = null;

export function initOperations(container) {
  host = container;
  on('op:update', (s) => onUpdate(s));
  on('op:conflict', (c) => onConflict(c));
}

function ensurePanel() {
  if (panel) return;
  panelList = h('div', { class: 'ops-list' });
  panel = h('div', { class: 'ops-panel', role: 'region', 'aria-label': t('ops.title') },
    h('div', { class: 'ops-head' }, icon('arrow_swap', 16), h('span', { class: 'grow' }, t('ops.title')),
      h('button', { class: 'icon-btn', 'aria-label': t('common.close'), onclick: () => hidePanel(true) }, icon('dismiss', 12))),
    panelList);
  host.append(panel);
}

function hidePanel(force) {
  if (!panel) return;
  if (!force && [...running.values()].some((r) => r.row)) return;
  panel.remove();
  panel = null;
  panelList = null;
  for (const r of running.values()) r.row = null;
}

function opTitle(s) {
  const n = s.sourceCount;
  const first = s.sources[0] ? basename(s.sources[0]) : '';
  const dest = s.destDir ? basename(s.destDir) || s.destDir : '';
  const what = n === 1 ? `« ${first} »` : t('ops.items', { n });
  switch (s.kind) {
    case 'copy': return t('ops.copying', { what, dest });
    case 'move': return t('ops.moving', { what, dest });
    case 'trash': return t('ops.trashing', { what });
    case 'delete': return t('ops.deleting', { what });
    case 'extract': return t('ops.extracting', { what });
    case 'compress': return t('ops.compressing', { what });
    default: return s.kind;
  }
}

function rowFor(id, s) {
  const r = running.get(id);
  if (!r) return null;
  if (!r.row) {
    ensurePanel();
    const bar = h('div', { class: 'progress' }, h('i', { style: { width: '0%' } }));
    const title = h('span', { class: 'op-title' });
    const sub = h('div', { class: 'op-sub' });
    const pauseBtn = h('button', { class: 'icon-btn', 'aria-label': t('ops.pause'), title: t('ops.pause') }, icon('pause', 16));
    const cancelBtn = h('button', { class: 'icon-btn', 'aria-label': t('common.cancel'), title: t('common.cancel') }, icon('dismiss', 16));
    pauseBtn.onclick = () => {
      const paused = r.last && r.last.state === 'paused';
      call('ops:control', id, paused ? 'resume' : 'pause');
    };
    cancelBtn.onclick = () => call('ops:control', id, 'cancel');
    const row = h('div', { class: 'op' }, h('div', { class: 'op-line' }, title, pauseBtn, cancelBtn), bar, sub);
    r.row = { row, bar, title, sub, pauseBtn };
    panelList.append(row);
  }
  return r.row;
}

function onUpdate(s) {
  const r = running.get(s.id);
  if (!r) return;
  r.last = s;
  const finished = s.state === 'done' || s.state === 'error' || s.state === 'cancelled';
  if (!finished && !r.row && Date.now() - r.startedAt > 700) rowFor(s.id, s);
  if (r.row) {
    const { bar, title, sub, pauseBtn } = r.row;
    title.textContent = opTitle(s);
    const pct = s.bytesTotal ? (s.bytesDone / s.bytesTotal) * 100 : s.filesTotal ? (s.filesDone / s.filesTotal) * 100 : 0;
    const indeterminate = s.state === 'scanning' || (!s.bytesTotal && !s.filesTotal);
    bar.classList.toggle('indeterminate', indeterminate);
    bar.classList.toggle('paused', s.state === 'paused');
    bar.firstChild.style.width = `${Math.min(100, pct).toFixed(1)}%`;
    pauseBtn.replaceChildren(icon(s.state === 'paused' ? 'play' : 'pause', 16));
    if (s.state === 'scanning') sub.textContent = t('ops.preparing');
    else if (s.state === 'paused') sub.textContent = t('ops.paused');
    else if (s.bytesTotal) {
      const remain = s.speed > 0 ? Math.ceil((s.bytesTotal - s.bytesDone) / s.speed) : null;
      sub.textContent = `${Math.floor(pct)} % — ${formatSize(s.bytesDone)} / ${formatSize(s.bytesTotal)}` +
        (s.speed > 0 ? ` — ${formatSize(s.speed)}/s` : '') + (remain !== null && remain > 2 ? ` — ${t('ops.remaining', { time: fmtRemain(remain) })}` : '');
    } else if (s.filesTotal) sub.textContent = t('ops.progressItems', { done: s.filesDone, total: s.filesTotal });
  }
  if (finished) {
    running.delete(s.id);
    if (r.row) {
      r.row.row.remove();
      if (!running.size || ![...running.values()].some((x) => x.row)) hidePanel(true);
    }
    r.resolve(s);
  }
}

function fmtRemain(sec) {
  if (sec < 60) return t('time.seconds', { n: sec });
  if (sec < 3600) return t('time.minutes', { n: Math.ceil(sec / 60) });
  return t('time.hours', { n: Math.round(sec / 360) / 10 });
}

async function onConflict(c) {
  const decision = await openDialog((close) => {
    const applyAll = h('input', { type: 'checkbox' });
    const choice = (action, iconName, title, sub) => h('button', {
      class: 'conflict-choice', onclick: () => close({ action, applyAll: applyAll.checked }),
    }, icon(iconName, 24), h('div', { class: 'cc-text' }, h('span', { class: 'cc-title' }, title), sub ? h('span', { class: 'cc-sub' }, sub) : null));
    const desc = (f) => (f.dir ? t('type.folder') : formatSize(f.size)) + ' — ' + formatDate(f.mtime);
    return {
      title: c.source.dir && c.dest.dir ? t('conflict.titleFolder') : t('conflict.title'),
      body: h('div', { style: { width: '460px' } },
        h('p', null, t('conflict.message', { name: c.dest.name })),
        h('p', { class: 'muted', style: { fontSize: 'var(--fs-caption)' } }, dirname(c.dest.path)),
        choice('replace', 'checkmark', t('conflict.replace'), `${t('conflict.source')} : ${desc(c.source)}`),
        choice('skip', 'arrow_redo', t('conflict.skip'), `${t('conflict.dest')} : ${desc(c.dest)}`),
        choice('keepBoth', 'copy', t('conflict.keepBoth'), t('conflict.keepBothSub')),
        h('label', { class: 'check', style: { marginTop: '12px' } }, applyAll, t('conflict.applyAll'))),
      footer: [h('button', { class: 'btn', onclick: () => close({ action: 'cancel' }) }, t('common.cancel'))],
    };
  });
  call('ops:control', c.id, 'resolve', decision || { action: 'cancel' });
}

/** Start an operation and wait for it to finish. Returns the final snapshot. */
export async function runOp(kind, params) {
  const id = await call('ops:start', kind, params);
  return new Promise((resolve) => {
    running.set(id, { resolve, kind, row: null, startedAt: Date.now(), last: null });
  });
}

function reportErrors(s) {
  if (s.state === 'cancelled') return;
  if (!s.errorCount) return;
  const first = s.errors[0];
  toast({
    kind: 'error',
    title: t('ops.failed', { n: s.errorCount }),
    text: `${first.path ? basename(first.path) + ' — ' : ''}${errorText(first.code, first.message)}`,
    timeout: 10000,
  });
}

// ── Undo ───────────────────────────────────────────────────────────────

const undoStack = [];
export function pushUndo(entry) {
  undoStack.push(entry);
  if (undoStack.length > 100) undoStack.shift();
  emit('undo');
}
export function canUndo() { return undoStack.length > 0; }
export function undoLabel() {
  const u = undoStack[undoStack.length - 1];
  return u ? t(`undo.${u.type}`) : '';
}

export async function undo() {
  const u = undoStack.pop();
  emit('undo');
  if (!u) return;
  try {
    if (u.type === 'rename') await call('fs:rename', u.to, basename(u.from));
    else if (u.type === 'move') {
      const s = await runOp('move', { pairs: u.moved.filter((m) => !m.merged).map((m) => ({ from: m.to, to: m.from })) });
      reportErrors(s);
    } else if (u.type === 'copy' || u.type === 'new' || u.type === 'extract' || u.type === 'compress') {
      const s = await runOp('trash', { sources: u.created });
      reportErrors(s);
    } else if (u.type === 'trash') {
      const items = await call('trash:findByOriginal', u.originals);
      if (items.length) await call('trash:restore', items);
    }
  } catch (e) {
    toast({ kind: 'error', title: t('undo.failed'), text: errorText(errorCode(e), String(e.message || e)) });
  }
}

// ── High-level operations ──────────────────────────────────────────────

export async function copyOrMove(effect, sources, destDir) {
  if (!sources.length) return null;
  const s = await runOp(effect === 'move' ? 'move' : 'copy', { sources, destDir, copySuffix: t('ops.copySuffix') });
  if (s.state === 'error' && s.errors[0] && s.errors[0].code === 'EINTOSELF') {
    toast({ kind: 'error', title: t('error.EINTOSELF') });
    return s;
  }
  reportErrors(s);
  if (s.result) {
    if (effect === 'move' && s.result.moved.length) pushUndo({ type: 'move', moved: s.result.moved });
    if (effect !== 'move' && s.result.created.length) pushUndo({ type: 'copy', created: s.result.created });
  }
  return s;
}

export async function trashPaths(paths) {
  if (!paths.length) return null;
  if (store.settings.confirmDelete) {
    const ok = await confirm({
      title: t('delete.trashTitle'),
      message: paths.length === 1 ? t('delete.trashOne', { name: basename(paths[0]) }) : t('delete.trashMany', { n: paths.length }),
      ok: t('common.yes'), cancel: t('common.no'),
    });
    if (!ok) return null;
  }
  const s = await runOp('trash', { sources: paths });
  if (s.result && s.result.trashed.length) pushUndo({ type: 'trash', originals: s.result.trashed });
  const failed = s.errors.filter((e) => e.code === 'ETRASH' || e.code === 'EUNKNOWN').map((e) => e.path).filter(Boolean);
  if (failed.length) {
    const ok = await confirm({
      title: t('delete.noTrashTitle'),
      message: t('delete.noTrash', { n: failed.length }),
      ok: t('delete.permanently'),
    });
    if (ok) return deletePermanently(failed, true);
  } else reportErrors(s);
  return s;
}

export async function deletePermanently(paths, confirmed = false) {
  if (!paths.length) return null;
  if (!confirmed && store.settings.confirmPermanentDelete) {
    const ok = await confirm({
      title: t('delete.permTitle'),
      message: paths.length === 1 ? t('delete.permOne', { name: basename(paths[0]) }) : t('delete.permMany', { n: paths.length }),
      detail: t('delete.permDetail'),
      ok: t('common.yes'), cancel: t('common.no'),
    });
    if (!ok) return null;
  }
  const s = await runOp('delete', { sources: paths });
  reportErrors(s);
  return s;
}

// ── Clipboard ──────────────────────────────────────────────────────────

export async function setClipboard(paths, mode) {
  await call('clip:writeFiles', paths, mode);
  store.cut = new Set(mode === 'cut' ? paths : []);
  emit('cut');
}

export async function paste(destDir) {
  const clip = await call('clip:readFiles');
  if (!clip || !clip.paths.length) return null;
  const s = await copyOrMove(clip.mode === 'cut' ? 'move' : 'copy', clip.paths, destDir);
  if (clip.mode === 'cut' && s && s.state === 'done') {
    await call('clip:clear');
    store.cut = new Set();
    emit('cut');
  }
  return s;
}

export async function extract(archives, destDir) {
  const s = await runOp('extract', { sources: archives, destDir });
  if (s.state === 'error') {
    const e = s.errors[s.errors.length - 1];
    toast({ kind: 'error', title: t('archive.extractFailed'), text: errorText(e.code, e.message), timeout: 10000 });
  }
  if (s.result && s.result.created.length) pushUndo({ type: 'extract', created: s.result.created });
  return s;
}

export async function compress(paths, format) {
  const s = await runOp('compress', { sources: paths, format });
  if (s.state === 'error') {
    const e = s.errors[s.errors.length - 1];
    toast({ kind: 'error', title: t('archive.compressFailed'), text: errorText(e.code, e.message), timeout: 10000 });
  }
  if (s.result && s.result.created.length) pushUndo({ type: 'compress', created: s.result.created });
  return s;
}
