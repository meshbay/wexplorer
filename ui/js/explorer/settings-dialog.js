/**
 * Options: Personalisation (theme, accent, Mica, density, icons),
 * Behaviour (double-click, deletion, title bar...), View (hidden files,
 * extensions, thumbnails), Language, About.
 */
import { h } from '../lib/dom.js';
import { call } from '../lib/api.js';
import { icon } from '../lib/icons.js';
import { t, getLang, LANGUAGES } from '../lib/i18n.js';
import { openDialog, toast, confirm } from '../lib/dialog.js';
import { ACCENT_PRESETS, userThemes, reloadUserThemes, FONT_SCALES } from '../lib/theme.js';
import { store, setSetting } from './store.js';

function card(title, sub, control) {
  return h('div', { class: 'setting-card' }, h('div', { class: 'sc-text' }, h('span', null, title), sub ? h('span', { class: 'sc-sub' }, sub) : null), control);
}

function toggle(key, onChange) {
  const input = h('input', { type: 'checkbox', checked: !!store.settings[key] });
  input.onchange = () => { setSetting({ [key]: input.checked }); onChange && onChange(input.checked); };
  return h('label', { class: 'toggle' }, h('span', { class: 'sc-sub' }, input.checked ? t('common.on') : t('common.off')), input);
}

function select(key, options, onChange) {
  const sel = h('select', { class: 'input' }, options.map(([v, label]) => h('option', { value: v, selected: String(store.settings[key]) === String(v) }, label)));
  sel.onchange = () => { setSetting({ [key]: sel.value }); onChange && onChange(sel.value); };
  return sel;
}

export function openSettings() {
  return openDialog((close) => {
    const pane = h('div', { class: 'settings-pane' });
    const sections = {
      personalize: [t('settings.personalize'), 'paint_brush', () => personalize()],
      behavior: [t('settings.behavior'), 'settings', () => behavior()],
      view: [t('settings.view'), 'eye', () => view()],
      language: [t('settings.language'), 'local_language', () => language()],
      privacy: [t('settings.privacy'), 'history', () => privacy()],
      about: [t('settings.about'), 'info', () => about()],
    };
    const nav = h('div', { class: 'settings-nav', role: 'tablist' });
    const show = (key) => {
      for (const b of nav.children) b.classList.toggle('active', b.dataset.key === key);
      pane.replaceChildren(h('h2', { class: 'dialog-title' }, sections[key][0]), ...sections[key][2]());
    };
    for (const [key, [label, ic]] of Object.entries(sections)) {
      const b = h('button', { dataset: { key }, role: 'tab' }, icon(ic, 16), label);
      b.onclick = () => show(key);
      nav.append(b);
    }
    setTimeout(() => show('personalize'));
    return {
      className: 'settings',
      titlebar: t('settings.title'),
      body: h('div', { style: { display: 'flex', flex: 1, minWidth: 0 } }, nav, pane),
      footer: [h('button', { class: 'btn primary', onclick: () => close() }, t('common.close'))],
    };
  });
}

function personalize() {
  const themes = [['system', t('settings.themeSystem')], ['light', t('settings.themeLight')], ['dark', t('settings.themeDark')],
    ...userThemes().map((u) => [u.id, u.name])];
  const swatches = h('div', { class: 'swatches' });
  const renderSwatches = () => {
    const cur = store.settings.accent;
    const custom = h('input', { type: 'color', class: 'swatch-input', value: /^#/.test(cur) ? cur : '#005fb8', title: t('settings.accentCustom') });
    custom.onchange = () => { setSetting({ accent: custom.value }); renderSwatches(); };
    swatches.replaceChildren(...ACCENT_PRESETS.map((c) => {
      const b = h('button', { class: ['swatch', cur === c && 'active'], style: { background: c }, 'aria-label': c, title: c });
      b.onclick = () => { setSetting({ accent: c }); renderSwatches(); };
      return b;
    }), custom);
  };
  renderSwatches();
  const accentSel = select('accent', [['windows', t('settings.accentWindows')], ['system', t('settings.accentSystem')],
    ...(/^#/.test(store.settings.accent) ? [[store.settings.accent, t('settings.accentCustom')]] : [])], () => renderSwatches());
  return [
    card(t('settings.theme'), t('settings.themeSub'), select('theme', themes)),
    card(t('settings.accent'), t('settings.accentSub'), accentSel),
    h('div', { class: 'setting-card', style: { minHeight: '56px' } }, swatches),
    card(t('settings.mica'), t('settings.micaSub'), toggle('mica')),
    card(t('settings.fontSize'), t('settings.fontSizeSub'), select('fontSize', Object.keys(FONT_SCALES).map((k) => [k, t(`fontSize.${k}`)]))),
    card(t('settings.compact'), t('settings.compactSub'), toggle('compact')),
    card(t('settings.icons'), t('settings.iconsSub'), select('iconSource', [['fluent', 'Fluent (Windows 11)'], ['system', t('settings.iconsSystem')]], () => toast({ title: t('settings.reopenHint') }))),
    card(t('settings.userThemes'), t('settings.userThemesSub'), h('button', { class: 'btn', onclick: async () => { await reloadUserThemes(); toast({ title: t('settings.themesReloaded', { n: userThemes().length }) }); } }, icon('arrow_clockwise', 16), t('settings.reload'))),
  ];
}

function behavior() {
  return [
    card(t('settings.doubleClick'), t('settings.doubleClickSub'), select('doubleClick', [['viewer', t('settings.dcViewer')], ['default', t('settings.dcDefault')]])),
    card(t('settings.confirmDelete'), t('settings.confirmDeleteSub'), toggle('confirmDelete')),
    card(t('settings.confirmPermanent'), null, toggle('confirmPermanentDelete')),
    card(t('settings.restoreTabs'), t('settings.restoreTabsSub'), toggle('restoreTabs')),
    card(t('settings.systemTitleBar'), t('settings.systemTitleBarSub'), toggle('systemTitleBar', () => toast({ title: t('settings.reopenHint') }))),
    card(t('settings.defaultView'), null, select('defaultView', [['details', t('view.details')], ['list', t('view.list')], ['tiles', t('view.tiles')],
      ['medium', t('view.medium')], ['large', t('view.large')], ['xl', t('view.xl')], ['small', t('view.small')]])),
    card(t('settings.resetViews'), t('settings.resetViewsSub'), h('button', { class: 'btn', onclick: () => { setSetting({ folderViews: {} }); toast({ title: t('settings.done') }); } }, t('settings.reset'))),
  ];
}

function view() {
  const sizes = [[50 * 1024 * 1024, '50 Mo'], [200 * 1024 * 1024, '200 Mo'], [1024 * 1024 * 1024, '1 Go'], [16 * 1024 * 1024 * 1024, '16 Go']]
    .map(([v, l]) => [v, getLang() === 'fr' ? l : l.replace('Mo', 'MB').replace('Go', 'GB')]);
  const sizeSel = select('thumbnailMaxSize', sizes);
  sizeSel.onchange = () => setSetting({ thumbnailMaxSize: Number(sizeSel.value) });
  return [
    card(t('view.hidden'), t('settings.hiddenSub'), toggle('showHidden')),
    card(t('view.extensions'), null, toggle('showExtensions')),
    card(t('view.checkboxes'), null, toggle('checkboxes')),
    card(t('sort.foldersFirst'), null, toggle('foldersFirst')),
    card(t('settings.thumbnails'), t('settings.thumbnailsSub'), toggle('thumbnails')),
    card(t('settings.thumbMax'), t('settings.thumbMaxSub'), sizeSel),
  ];
}

function language() {
  return [
    // Every window reloads itself in the new language (see app.js / viewer-app.js).
    card(t('settings.language'), t('settings.languageSub'), select('language', [['system', t('settings.langSystem')], ...LANGUAGES.map((l) => [l.code, l.name])])),
  ];
}

/**
 * Forget history: the recent-files list (GNOME's, shared with other apps),
 * recent network locations, saved passwords. Never the files themselves.
 */
function privacy() {
  const recentSub = h('span', { class: 'sc-sub' }, '…');
  const serversSub = h('span', { class: 'sc-sub' }, '…');
  const pwSub = h('span', { class: 'sc-sub' }, '…');
  const recentBtn = h('button', { class: 'btn', disabled: true }, icon('delete', 16), t('privacy.clear'));
  const serversBtn = h('button', { class: 'btn', disabled: true }, icon('delete', 16), t('privacy.clear'));
  const pwBtn = h('button', { class: 'btn', disabled: true }, icon('delete', 16), t('privacy.forget'));
  const refresh = async () => {
    const c = await call('history:counts');
    recentSub.textContent = t('privacy.recentFilesSub', { n: c.recent });
    serversSub.textContent = t('privacy.recentServersSub', { n: c.servers });
    pwSub.textContent = t('privacy.passwordsSub', { n: c.passwords });
    recentBtn.disabled = !c.recent;
    serversBtn.disabled = !c.servers;
    pwBtn.disabled = !c.passwords;
  };
  const action = (btn, title, message, run) => {
    btn.onclick = async () => {
      if (!(await confirm({ title, message, ok: t('privacy.clear'), cancel: t('common.cancel') }))) return;
      await run();
      toast({ title: t('privacy.done'), timeout: 3000 });
      refresh();
    };
  };
  action(recentBtn, t('privacy.recentFiles'), t('privacy.clearRecentConfirm'), () => call('recent:clear'));
  action(serversBtn, t('privacy.recentServers'), t('privacy.clearServersConfirm'), () => call('net:clearRecent'));
  action(pwBtn, t('privacy.passwords'), t('privacy.forgetPasswordsConfirm'), () => call('net:forgetAll'));
  refresh();
  const card2 = (title, sub, btn) => h('div', { class: 'setting-card' }, h('div', { class: 'sc-text' }, h('span', null, title), sub), btn);
  return [
    card2(t('privacy.recentFiles'), recentSub, recentBtn),
    card2(t('privacy.recentServers'), serversSub, serversBtn),
    card2(t('privacy.passwords'), pwSub, pwBtn),
    h('p', { class: 'muted', style: { fontSize: 'var(--fs-caption)', marginTop: '12px', lineHeight: '1.5' } }, t('privacy.note')),
  ];
}

function about() {
  const info = store.info;
  return [
    h('div', { class: 'setting-card' }, h('div', { class: 'sc-text' },
      h('span', { style: { fontWeight: 600, fontSize: 'calc(16px * var(--font-scale))' } }, 'WExplorer'),
      h('span', { class: 'sc-sub' }, `${t('settings.version')} ${info.version}`),
      h('span', { class: 'sc-sub' }, t('settings.aboutText')))),
    card('ffmpeg', info.media.ffmpeg ? t('settings.available') : t('settings.missingFfmpeg'), null),
    card(t('settings.archives'), (info.archiveFormats || []).join(', ') || t('settings.none'), null),
    card(t('settings.configDir'), '~/.config/wexplorer', h('button', { class: 'btn', onclick: () => call('win:new', `${info.home}/.config/wexplorer`) }, icon('open_folder', 16), t('action.open'))),
    h('p', { class: 'muted', style: { fontSize: 'var(--fs-caption)', marginTop: '16px' } }, t('settings.credits')),
  ];
}
