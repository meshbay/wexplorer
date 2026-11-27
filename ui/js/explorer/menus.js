/**
 * Menu contents: the context menu (on items and on the background), the
 * command bar drop-downs (New, Sort, View, "…"). Each item calls back into
 * the window controller (`app`).
 */
import { t } from '../lib/i18n.js';
import { call } from '../lib/api.js';
import { h, basename, mediaUrl } from '../lib/dom.js';
import { fileIcon } from '../lib/file-icons.js';
import { store, setSetting } from './store.js';
import { canUndo, undoLabel } from './operations.js';
import { quickAccess } from './pages.js';

const VIEW_ITEMS = [
  ['xl', 'view.xl', 'image_multiple'], ['large', 'view.large', 'grid'], ['medium', 'view.medium', 'grid_dots'],
  ['small', 'view.small', 'apps'], ['list', 'view.list', 'text_bullet_list_ltr'], ['details', 'view.details', 'table_simple'],
  ['tiles', 'view.tiles', 'layout_cell_four'],
];
const SORT_KEYS = [['name', 'col.name'], ['mtime', 'col.mtime'], ['type', 'col.type'], ['size', 'col.size']];

export function viewMenu(app) {
  const page = app.page();
  const mode = page && page.view ? page.view.mode : null;
  const s = store.settings;
  return [
    ...VIEW_ITEMS.map(([m, label, ic]) => ({
      label: t(label), icon: ic, checked: mode === m, disabled: !page || !page.view,
      shortcut: { xl: 'Ctrl+Maj+1', large: 'Ctrl+Maj+2', medium: 'Ctrl+Maj+3', small: 'Ctrl+Maj+4', list: 'Ctrl+Maj+5', details: 'Ctrl+Maj+6', tiles: 'Ctrl+Maj+7' }[m]?.replace('Maj', t('key.shift')),
      action: () => app.setViewMode(m),
    })),
    { separator: true },
    { label: t('view.compact'), icon: 'text_font_size', checked: !!s.compact, action: () => setSetting({ compact: !s.compact }) },
    { label: t('view.show'), icon: 'eye', submenu: () => [
      { label: t('view.detailsPane'), icon: 'panel_right', checked: !!s.previewPane, shortcut: 'Alt+P', action: () => app.togglePreview() },
      { separator: true },
      { label: t('view.checkboxes'), icon: 'checkbox_checked', checked: !!s.checkboxes, action: () => setSetting({ checkboxes: !s.checkboxes }) },
      { label: t('view.extensions'), icon: 'rename', checked: !!s.showExtensions, action: () => setSetting({ showExtensions: !s.showExtensions }) },
      { label: t('view.hidden'), icon: 'eye_off', checked: !!s.showHidden, shortcut: 'Ctrl+H', action: () => setSetting({ showHidden: !s.showHidden }) },
    ] },
  ];
}

export function sortMenu(app) {
  const page = app.page();
  const v = page && page.view;
  const keys = page && page.isTrash ? [['name', 'col.name'], ['original', 'col.original'], ['deletedAt', 'col.deletedAt'], ['size', 'col.size'], ['type', 'col.type']]
    : page && page.query !== undefined ? [['name', 'col.name'], ['location', 'col.location'], ['mtime', 'col.mtime'], ['type', 'col.type'], ['size', 'col.size']]
      : SORT_KEYS;
  return [
    ...keys.map(([k, label]) => ({ label: t(label), checked: v && v.sort.key === k, disabled: !v, action: () => app.sortBy(k, v && v.sort.key === k ? v.sort.dir : 1) })),
    { separator: true },
    { label: t('sort.asc'), icon: 'arrow_sort_up', checked: v && v.sort.dir > 0, disabled: !v, action: () => app.sortBy(v.sort.key, 1) },
    { label: t('sort.desc'), icon: 'arrow_sort_down', checked: v && v.sort.dir < 0, disabled: !v, action: () => app.sortBy(v.sort.key, -1) },
    { separator: true },
    { label: t('sort.foldersFirst'), checked: !!store.settings.foldersFirst, action: () => setSetting({ foldersFirst: !store.settings.foldersFirst }) },
  ];
}

export async function newMenu(app) {
  const dir = app.page()?.dir;
  const templates = dir ? await call('fs:templates').catch(() => []) : [];
  return [
    { label: t('new.folder'), icon: 'folder_add', shortcut: 'Ctrl+Maj+N'.replace('Maj', t('key.shift')), disabled: !dir, action: () => app.newFolder() },
    { separator: true },
    { label: t('new.textFile'), icon: fileIcon({ kind: 'file', category: 'text' }, 16), disabled: !dir, action: () => app.newFile(t('new.textFileName')) },
    ...templates.map((tp) => ({ label: tp.label, icon: fileIcon({ kind: 'file', category: tp.category, mime: tp.mime }, 16), disabled: !dir, action: () => app.newFile(tp.name, tp.path) })),
  ];
}

export function moreMenu(app) {
  const page = app.page();
  const v = page && page.view;
  return [
    { label: canUndo() ? `${t('action.undo')} ${undoLabel()}` : t('action.undo'), icon: 'arrow_undo', shortcut: 'Ctrl+Z', disabled: !canUndo(), action: () => app.undo() },
    { separator: true },
    { label: t('action.selectAll'), icon: 'select_all_on', shortcut: 'Ctrl+A', disabled: !v, action: () => v.selectAll() },
    { label: t('action.selectNone'), icon: 'select_all_off', disabled: !v, action: () => v.clearSelection() },
    { label: t('action.invertSelection'), icon: 'arrow_swap', disabled: !v, action: () => v.invertSelection() },
    { separator: true },
    { label: t('action.openTerminal'), icon: 'window_console', disabled: !page?.dir, action: () => call('shell:terminal', page.dir) },
    { label: t('action.newWindow'), icon: 'window_new', shortcut: 'Ctrl+N', action: () => call('win:new', page?.location) },
    { separator: true },
    { label: t('action.properties'), icon: 'info', shortcut: 'Alt+Entrée'.replace('Entrée', t('key.enter')), disabled: !page, action: () => app.properties() },
    { label: t('action.options'), icon: 'settings', action: () => app.openSettings() },
  ];
}

async function openWithItems(app, entry) {
  let res;
  try { res = await call('apps:forType', entry.mime); } catch { res = { apps: [] }; }
  const items = res.apps.slice(0, Math.max(6, res.recommendedCount || 0)).map((a) => ({
    label: a.name,
    icon: appIcon(a),
    action: () => call('apps:launch', a.id, app.selection().map((e) => e.path)),
  }));
  return [
    { label: t('openWith.viewer'), icon: 'eye', action: () => app.openInViewer(entry) },
    { separator: true },
    ...items,
    { separator: true },
    { label: t('openWith.choose'), icon: 'apps', action: () => app.chooseApp(entry) },
  ];
}

export function appIcon(a) {
  if (!a.icon) return 'apps';
  const img = h('img', { src: `media://appicon/${encodeURIComponent(a.icon)}`, alt: '', width: 16, height: 16 });
  img.onerror = () => { img.style.visibility = 'hidden'; };
  return img;
}

export async function itemMenu(app, sel) {
  const page = app.page();
  const one = sel.length === 1 ? sel[0] : null;
  const dirs = sel.filter((e) => e.kind === 'dir');
  const files = sel.filter((e) => e.kind !== 'dir');
  const shift = t('key.shift');

  if (page && page.isTrash) {
    return [
      { label: t('trash.restore'), icon: 'arrow_undo', action: () => app.restoreFromTrash(sel) },
      { separator: true },
      { label: t('action.cut'), icon: 'cut', disabled: true },
      { label: t('action.deletePermanently'), icon: 'delete', danger: true, shortcut: 'Suppr'.replace('Suppr', t('key.delete')), action: () => app.purgeFromTrash(sel) },
      { separator: true },
      { label: t('action.properties'), icon: 'info', shortcut: `Alt+${t('key.enter')}`, action: () => app.properties(sel) },
    ];
  }

  // Drives, network locations and unplugged volumes have their own menu.
  if (one && (one.volume || one.network || one.unmounted)) return volumeMenu(app, one);

  const archives = files.length ? await call('fs:canExtract', files.map((f) => f.name)).catch(() => []) : [];
  const allArchives = files.length > 0 && dirs.length === 0 && archives.every(Boolean);
  const pinned = new Set(quickAccess().map((q) => q.path));
  const isRealPath = sel.every((e) => e.path && e.path.startsWith('/') && !e.volume);
  const formats = store.info.archiveFormats || [];

  return [
    { quick: [
      { icon: 'cut', title: `${t('action.cut')} (Ctrl+X)`, disabled: !isRealPath, action: () => app.cut() },
      { icon: 'copy', title: `${t('action.copy')} (Ctrl+C)`, action: () => app.copy() },
      { icon: 'rename', title: `${t('action.rename')} (F2)`, disabled: !one || !isRealPath, action: () => app.rename() },
      { icon: 'delete', title: `${t('action.delete')} (${t('key.delete')})`, disabled: !isRealPath, action: () => app.deleteSelection(false) },
    ] },
    { separator: true },
    { label: t('action.open'), icon: 'open', shortcut: t('key.enter'), action: () => app.openEntries(sel) },
    dirs.length === sel.length ? { label: t('action.openNewTab'), icon: 'tab_add', action: () => dirs.forEach((d) => app.openInNewTab(d.path)) } : null,
    dirs.length === sel.length && one ? { label: t('action.openNewWindow'), icon: 'window_new', action: () => call('win:new', one.path) } : null,
    one && one.kind !== 'dir' ? { label: t('action.openWith'), icon: 'apps', submenu: () => openWithItems(app, one) } : null,
    one && one.kind !== 'dir' ? { label: t('action.preview'), icon: 'eye', shortcut: t('key.space'), action: () => app.openInViewer(one) } : null,
    page && page.query !== undefined && one ? { label: t('action.openLocation'), icon: 'open_folder', action: () => app.navigate(one.location || one.path.slice(0, one.path.lastIndexOf('/')) || '/', { select: one.path }) } : null,
    page && page.location === 'explorer:home' && one && one.location ? { label: t('action.openLocation'), icon: 'open_folder', action: () => app.navigate(one.location, { select: one.path }) } : null,
    // Recent files on Home: forget the entry, not the file.
    page && page.location === 'explorer:home' && sel.length && sel.every((e) => e.location) ? { label: t('recent.remove'), icon: 'history', action: () => call('recent:remove', sel.map((e) => e.path)) } : null,
    { separator: true },
    isRealPath && allArchives ? { label: t('archive.extractHere'), icon: 'archive', action: () => app.extract(files.map((f) => f.path), null) } : null,
    isRealPath && allArchives ? { label: t('archive.extractTo'), icon: 'folder_open', action: () => app.extractTo(files.map((f) => f.path)) } : null,
    isRealPath && formats.length ? { label: t('archive.compressTo'), icon: 'folder_zip', submenu: () => formats.map((f) => ({
      label: t(`archive.format.${f}`), action: () => app.compress(sel.map((e) => e.path), f),
    })) } : null,
    { separator: true },
    one && one.kind === 'dir' ? (pinned.has(one.path)
      ? { label: t('action.unpin'), icon: 'pin_off', action: () => call('places:unpin', one.path) }
      : { label: t('action.pin'), icon: 'pin', action: () => call('places:pin', one.path) }) : null,
    { label: t('action.copyPath'), icon: 'link', shortcut: `Ctrl+${shift}+C`, action: () => app.copyPath() },
    one && one.kind === 'dir' ? { label: t('action.openTerminal'), icon: 'window_console', action: () => call('shell:terminal', one.path) } : null,
    { separator: true },
    { label: t('action.cut'), icon: 'cut', shortcut: 'Ctrl+X', disabled: !isRealPath, action: () => app.cut() },
    { label: t('action.copy'), icon: 'copy', shortcut: 'Ctrl+C', action: () => app.copy() },
    one && one.kind === 'dir' && isRealPath ? { label: t('action.paste'), icon: 'clipboard_paste', action: () => app.paste(one.path) } : null,
    { label: t('action.rename'), icon: 'rename', shortcut: 'F2', disabled: !one || !isRealPath, action: () => app.rename() },
    { label: t('action.delete'), icon: 'delete', shortcut: t('key.delete'), disabled: !isRealPath, action: () => app.deleteSelection(false) },
    { label: t('action.deletePermanently'), icon: 'delete_dismiss', danger: true, shortcut: `${shift}+${t('key.delete')}`, disabled: !isRealPath, action: () => app.deleteSelection(true) },
    { separator: true },
    { label: t('action.properties'), icon: 'info', shortcut: `Alt+${t('key.enter')}`, action: () => app.properties(sel) },
  ].filter((x) => x !== null);
}

function volumeMenu(app, e) {
  if (e.unmounted) {
    return [{ label: t('vol.mount'), icon: 'plug_connected', action: () => app.openPlace(e) }];
  }
  const v = e.volume;
  const n = e.network;
  const pinned = new Set(quickAccess().map((q) => q.path || q.uri));
  return [
    { label: t('action.open'), icon: 'open', action: () => app.navigate(e.path) },
    { label: t('action.openNewTab'), icon: 'tab_add', action: () => app.openInNewTab(e.path) },
    { label: t('action.openNewWindow'), icon: 'window_new', action: () => call('win:new', e.path) },
    { separator: true },
    n ? (pinned.has(n.uri) ? { label: t('action.unpin'), icon: 'pin_off', action: () => call('places:unpinUri', n.uri) }
      : { label: t('action.pin'), icon: 'pin', action: () => call('places:pin', e.path) }) : null,
    n ? { label: t('net.copyAddress'), icon: 'link', action: () => call('clip:writeText', n.uri) } : { label: t('action.copyPath'), icon: 'link', action: () => call('clip:writeText', e.path) },
    { label: t('action.openTerminal'), icon: 'window_console', action: () => call('shell:terminal', e.path) },
    { separator: true },
    n && n.canUnmount ? { label: t('net.disconnect'), icon: 'plug_disconnected', action: () => app.ejectEntry(e) } : null,
    v && v.canEject ? { label: t('vol.eject'), icon: 'arrow_eject', action: () => app.ejectEntry(e) } : null,
    v && v.canUnmount ? { label: t('vol.unmount'), icon: 'plug_disconnected', action: () => app.unmountEntry(e) } : null,
    { separator: true },
    { label: t('action.properties'), icon: 'info', action: () => app.properties([{ kind: 'dir', path: e.path, name: e.name }]) },
  ].filter(Boolean);
}

export async function backgroundMenu(app) {
  const page = app.page();
  const dir = page && page.dir;
  const hasClip = dir ? await call('clip:hasFiles').catch(() => false) : false;
  if (page && page.isTrash) {
    return [
      { label: t('view.title'), icon: 'grid', submenu: () => viewMenu(app) },
      { label: t('sort.title'), icon: 'arrow_sort', submenu: () => sortMenu(app) },
      { separator: true },
      { label: t('action.refresh'), icon: 'arrow_clockwise', shortcut: 'F5', action: () => app.refresh() },
      { separator: true },
      { label: t('trash.restoreAll'), icon: 'arrow_undo', disabled: !store.trashCount, action: () => app.restoreAll() },
      { label: t('trash.emptyTrash'), icon: 'delete', danger: true, disabled: !store.trashCount, action: () => app.emptyTrash() },
    ];
  }
  return [
    { label: t('view.title'), icon: 'grid', disabled: !page?.view, submenu: () => viewMenu(app) },
    { label: t('sort.title'), icon: 'arrow_sort', disabled: !page?.view, submenu: () => sortMenu(app) },
    { separator: true },
    { label: t('action.refresh'), icon: 'arrow_clockwise', shortcut: 'F5', action: () => app.refresh() },
    { separator: true },
    { label: t('action.undo') + (canUndo() ? ` ${undoLabel()}` : ''), icon: 'arrow_undo', shortcut: 'Ctrl+Z', disabled: !canUndo(), action: () => app.undo() },
    { label: t('action.paste'), icon: 'clipboard_paste', shortcut: 'Ctrl+V', disabled: !dir || !hasClip, action: () => app.paste() },
    { separator: true },
    { label: t('new.title'), icon: 'add', disabled: !dir, submenu: () => newMenu(app) },
    dir ? { label: t('action.openTerminal'), icon: 'window_console', action: () => call('shell:terminal', dir) } : null,
    { separator: true },
    { label: t('action.properties'), icon: 'info', disabled: !dir, action: () => app.properties([]) },
  ].filter(Boolean);
}

export function tabMenu(app, tab) {
  return [
    { label: t('tab.new'), icon: 'tab_add', shortcut: 'Ctrl+T', action: () => app.newTab() },
    { label: t('tab.duplicate'), icon: 'copy', action: () => app.newTab(tab.location) },
    { label: t('tab.moveToWindow'), icon: 'window_new', action: () => { call('win:new', tab.location); app.closeTab(tab); } },
    { separator: true },
    { label: t('tab.close'), icon: 'dismiss', shortcut: 'Ctrl+W', action: () => app.closeTab(tab) },
    { label: t('tab.closeOthers'), disabled: app.tabs.length < 2, action: () => app.closeOtherTabs(tab) },
    { label: t('tab.closeRight'), disabled: app.tabs.indexOf(tab) === app.tabs.length - 1, action: () => app.closeTabsRight(tab) },
  ];
}

export { mediaUrl, basename };
