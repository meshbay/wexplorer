/**
 * The Properties dialog (Alt+Enter): General, Permissions, Details.
 */
import { h, basename, dirname } from '../lib/dom.js';
import { call, on, errorCode } from '../lib/api.js';
import { icon } from '../lib/icons.js';
import { fileIcon, folderIcon } from '../lib/file-icons.js';
import { t, formatSize, formatSizeLong, formatDateLong, formatDuration, errorText } from '../lib/i18n.js';
import { openDialog, toast } from '../lib/dialog.js';
import { appIcon } from './menus.js';
import { store } from './store.js';

function modeString(mode) {
  const chars = 'rwxrwxrwx';
  let s = '';
  for (let i = 0; i < 9; i++) s += mode & (1 << (8 - i)) ? chars[i] : '-';
  return s;
}

export async function showProperties(app, entries) {
  const multi = entries.length > 1;
  const details = multi ? null : await call('fs:details', entries[0].path).catch(() => null);
  if (!multi && !details) return;
  const e = details || entries[0];
  let renamed = null;
  let measureId = null;
  let offMeasure = null;

  await openDialog((close) => {
    const pivot = h('div', { class: 'pivot', role: 'tablist' });
    const panes = {};
    const body = h('div');
    const tabs = [['general', t('props.general')]];
    if (!multi) tabs.push(['permissions', t('props.permissions')]);
    if (!multi && e.kind === 'file' && (e.category === 'image' || e.category === 'video' || e.category === 'audio')) tabs.push(['details', t('props.detailsTab')]);
    const show = (key) => {
      for (const b of pivot.children) b.classList.toggle('active', b.dataset.key === key);
      for (const [k, p] of Object.entries(panes)) p.hidden = k !== key;
    };
    for (const [key, label] of tabs) {
      const b = h('button', { role: 'tab', dataset: { key } }, label);
      b.onclick = () => show(key);
      pivot.append(b);
    }

    // ── General ──
    const grid = h('div', { class: 'props-grid' });
    const row = (k, v) => { grid.append(h('div', { class: 'k' }, k), v instanceof Node ? h('div', { class: 'v' }, v) : h('div', { class: 'v' }, v ?? '')); };
    const sep = () => grid.append(h('hr'));
    const sizeEl = h('span', null, multi || e.kind === 'dir' ? t('props.computing') : formatSizeLong(e.size));
    const diskEl = h('span', null, multi || e.kind === 'dir' ? '' : formatSizeLong((e.blocks || 0) * 512));
    const containsEl = h('span', null, '');
    const nameInput = h('input', { class: 'input', value: multi ? t('props.multiple', { n: entries.length }) : e.name, disabled: multi || !e.writable && e.kind !== 'dir', spellcheck: false });
    const head = h('div', { class: 'props-head' }, multi ? folderIcon('', 40) : fileIcon(e, 40), nameInput);
    if (!multi) {
      row(t('props.type'), e.kind === 'dir' ? t('type.folder') : (e.mimeComment ? e.mimeComment[0].toUpperCase() + e.mimeComment.slice(1) : e.mime));
      if (e.kind === 'file') {
        const openWith = h('span', { style: { display: 'flex', alignItems: 'center', gap: '8px' } }, t('props.loading'));
        row(t('props.opensWith'), openWith);
        call('apps:forType', e.mime).then((r) => {
          const d = r.apps.find((a) => a.isDefault) || r.apps[0];
          openWith.replaceChildren(...(d ? [appIcon(d), h('span', null, d.name)] : [t('props.none')]),
            h('button', { class: 'btn', style: { marginLeft: 'auto', minHeight: '28px' }, onclick: () => app.chooseApp(e) }, t('props.change')));
        }).catch(() => openWith.replaceChildren(t('props.none')));
      }
      sep();
      row(t('props.location'), dirname(e.path));
      row(t('props.size'), sizeEl);
      row(t('props.onDisk'), diskEl);
      if (e.kind === 'dir') row(t('props.contains'), containsEl);
      if (e.isLink) row(t('props.target'), e.target || '');
      sep();
      row(t('props.created'), formatDateLong(e.btime));
      row(t('props.modified'), formatDateLong(e.mtime));
      row(t('props.accessed'), formatDateLong(e.atime));
      sep();
      const ro = h('input', { type: 'checkbox', checked: (e.mode & 0o222) === 0 });
      ro.disabled = !e.isOwner;
      ro.onchange = async () => {
        const mode = ro.checked ? e.mode & ~0o222 : e.mode | 0o200;
        try { e.mode = await call('fs:chmod', e.path, mode & 0o7777); } catch (err) { toast({ kind: 'error', title: errorText(errorCode(err)) }); }
      };
      const hidden = h('input', { type: 'checkbox', checked: e.name.startsWith('.'), disabled: true });
      row(t('props.attributes'), h('div', { style: { display: 'flex', gap: '20px' } },
        h('label', { class: 'check' }, ro, t('props.readOnly')),
        h('label', { class: 'check' }, hidden, t('props.hidden'))));
    } else {
      const dirs = entries.filter((x) => x.kind === 'dir').length;
      row(t('props.type'), dirs === entries.length ? t('type.folder') : t('props.multipleTypes'));
      row(t('props.location'), dirname(entries[0].path));
      sep();
      row(t('props.size'), sizeEl);
      row(t('props.onDisk'), diskEl);
      row(t('props.contains'), containsEl);
    }
    panes.general = h('div', null, head, grid);

    // Sizes of folders / selections, computed in the background.
    const needMeasure = multi || e.kind === 'dir';
    if (needMeasure) {
      call('fs:measure', entries.map((x) => x.path)).then((id) => {
        measureId = id;
        offMeasure = on('fs:measureProgress', (p) => {
          if (p.id !== id) return;
          sizeEl.textContent = formatSizeLong(p.size) + (p.done ? '' : '…');
          diskEl.textContent = formatSizeLong(p.onDisk);
          containsEl.textContent = t('props.filesFolders', { files: p.files, dirs: p.dirs });
        });
      });
    }

    // ── Permissions ──
    if (!multi) {
      const table = h('table', { class: 'perm-table' });
      const who = [[t('props.owner'), 6], [t('props.group'), 3], [t('props.others'), 0]];
      const cols = [[t('props.read'), 4], [t('props.write'), 2], [t('props.execute'), 1]];
      table.append(h('tr', null, h('th', null, ''), ...cols.map(([l]) => h('th', null, l))));
      const boxes = [];
      for (const [label, shift] of who) {
        const tr = h('tr', null, h('td', null, label));
        for (const [, bit] of cols) {
          const cb = h('input', { type: 'checkbox', checked: !!(e.mode & (bit << shift)), disabled: !e.isOwner });
          cb._bit = bit << shift;
          boxes.push(cb);
          tr.append(h('td', null, h('label', { class: 'check' }, cb)));
        }
        table.append(tr);
      }
      const modeText = h('code', null, `${modeString(e.mode)}  (${(e.mode & 0o777).toString(8).padStart(3, '0')})`);
      for (const cb of boxes) {
        cb.onchange = async () => {
          let mode = e.mode & 0o7777;
          if (cb.checked) mode |= cb._bit; else mode &= ~cb._bit;
          try {
            e.mode = await call('fs:chmod', e.path, mode);
            modeText.textContent = `${modeString(e.mode)}  (${(e.mode & 0o777).toString(8).padStart(3, '0')})`;
          } catch (err) { cb.checked = !cb.checked; toast({ kind: 'error', title: errorText(errorCode(err)) }); }
        };
      }
      const pg = h('div', { class: 'props-grid', style: { marginBottom: '16px' } },
        h('div', { class: 'k' }, t('props.owner')), h('div', { class: 'v' }, e.owner),
        h('div', { class: 'k' }, t('props.group')), h('div', { class: 'v' }, e.group),
        h('div', { class: 'k' }, t('props.mode')), h('div', { class: 'v' }, modeText));
      panes.permissions = h('div', { hidden: true }, pg, table,
        !e.isOwner ? h('p', { class: 'muted', style: { marginTop: '12px', fontSize: 'var(--fs-caption)' } }, t('props.notOwner')) : null);
    }

    // ── Details (media) ──
    if (tabs.some(([k]) => k === 'details')) {
      const dg = h('div', { class: 'props-grid' }, h('div', { class: 'k' }, t('props.loading')));
      panes.details = h('div', { hidden: true }, dg);
      const fill = (pairs) => { dg.replaceChildren(...pairs.flatMap(([k, v]) => [h('div', { class: 'k' }, k), h('div', { class: 'v' }, v)])); };
      if (e.category === 'image') {
        const img = new Image();
        img.onload = () => fill([[t('props.dimensions'), `${img.naturalWidth} × ${img.naturalHeight} px`], [t('props.type'), e.mime]]);
        img.onerror = () => fill([[t('props.type'), e.mime]]);
        img.src = `media://file${e.path.split('/').map(encodeURIComponent).join('/')}`;
      } else {
        call('media:probe', e.path).then((info) => {
          if (!info) { fill([[t('props.type'), e.mime]]); return; }
          const pairs = [[t('props.duration'), formatDuration(info.duration)], [t('props.container'), info.formatLong || info.format]];
          if (info.bitRate) pairs.push([t('props.bitrate'), `${Math.round(info.bitRate / 1000)} kb/s`]);
          for (const s of info.streams) {
            if (s.type === 'video' && !s.cover) pairs.push([t('props.video'), `${s.codec} — ${s.width} × ${s.height}${s.fps ? ` — ${Math.round(s.fps * 100) / 100} fps` : ''}`]);
            if (s.type === 'audio') pairs.push([t('props.audio'), `${s.codec} — ${s.channels || '?'} ch — ${s.sampleRate ? `${s.sampleRate / 1000} kHz` : ''}`]);
          }
          for (const k of ['title', 'artist', 'album', 'date', 'genre']) if (info.tags[k]) pairs.push([t(`props.tag.${k}`), info.tags[k]]);
          fill(pairs);
        }).catch(() => fill([[t('props.type'), e.mime]]));
      }
    }

    for (const p of Object.values(panes)) body.append(p);
    const apply = async (andClose) => {
      if (!multi && nameInput.value.trim() && nameInput.value.trim() !== e.name) {
        const newPath = await app.renameEntry(e, nameInput.value.trim());
        if (newPath) { renamed = newPath; e.name = basename(newPath); e.path = newPath; }
      }
      if (andClose) close(true);
    };
    nameInput.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') apply(true); });
    setTimeout(() => show('general'));
    return {
      className: 'props',
      titlebar: t('props.title', { name: multi ? t('props.multiple', { n: entries.length }) : e.name }),
      header: pivot,
      body,
      footer: [
        h('button', { class: 'btn primary', onclick: () => apply(true) }, t('common.ok')),
        h('button', { class: 'btn', onclick: () => close(false) }, t('common.cancel')),
        h('button', { class: 'btn', onclick: () => apply(false), disabled: multi }, t('common.apply')),
      ],
    };
  });
  if (measureId) call('fs:measureCancel', measureId);
  if (offMeasure) offMeasure();
  return renamed;
}

/** "Choose another application" */
export async function chooseApp(entry) {
  const [res, all] = await Promise.all([call('apps:forType', entry.mime).catch(() => ({ apps: [] })), call('apps:all').catch(() => [])]);
  const recommended = res.apps;
  const ids = new Set(recommended.map((a) => a.id));
  const others = all.filter((a) => !ids.has(a.id));
  return openDialog((close) => {
    let selected = recommended.find((a) => a.isDefault) || recommended[0] || null;
    const always = h('input', { type: 'checkbox' });
    const filter = h('input', { class: 'input', placeholder: t('openWith.search'), style: { width: '100%', marginBottom: '8px' } });
    const list = h('div', { class: 'app-list', role: 'listbox' });
    const render = () => {
      const q = filter.value.toLowerCase();
      const rowsFor = (apps) => apps.filter((a) => !q || a.name.toLowerCase().includes(q)).map((a) => {
        const r = h('button', { class: ['app-row', selected && selected.id === a.id && 'selected'], role: 'option' },
          appBigIcon(a), h('div', { class: 'ar-text' }, h('span', null, a.name), a.comment ? h('span', { class: 'ar-sub' }, a.comment) : null));
        r.onclick = () => { selected = a; render(); };
        r.ondblclick = () => { selected = a; launch(); };
        return r;
      });
      list.replaceChildren(
        recommended.length ? h('div', { class: 'menu-header' }, t('openWith.recommended')) : null,
        ...rowsFor(recommended),
        others.length ? h('div', { class: 'menu-header' }, t('openWith.others')) : null,
        ...rowsFor(others));
    };
    const launch = async () => {
      if (!selected) return;
      if (always.checked) await call('apps:setDefault', selected.id, entry.mime);
      await call('apps:launch', selected.id, [entry.path]);
      close(selected);
    };
    filter.addEventListener('input', render);
    render();
    return {
      title: t('openWith.title', { name: entry.name }),
      body: h('div', { style: { width: '440px' } }, filter, list,
        h('label', { class: 'check', style: { marginTop: '12px' } }, always, t('openWith.always', { type: entry.mime }))),
      footer: [
        h('button', { class: 'btn primary', onclick: launch }, t('openWith.open')),
        h('button', { class: 'btn', onclick: () => close(null) }, t('common.cancel')),
      ],
      onOpen: () => filter.focus(),
    };
  });
}

function appBigIcon(a) {
  if (!a.icon) return h('span', { class: 'ph' }, icon('apps', 32));
  const img = h('img', { src: `media://appicon/${encodeURIComponent(a.icon)}`, alt: '' });
  img.onerror = () => img.replaceWith(h('span', { class: 'ph' }, icon('apps', 32)));
  return img;
}

export { store, formatSize };
