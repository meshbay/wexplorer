/**
 * ContentDialog-style modal dialogs, drawn in the page.
 */
import { h } from './dom.js';
import { icon } from './icons.js';
import { t } from './i18n.js';

const openDialogs = [];

export function anyDialogOpen() { return openDialogs.length > 0; }

/**
 * Open a dialog. `build(close)` returns { body, footer?, className?, title? }.
 * Resolves with the value passed to close().
 */
export function openDialog(build, { modeless = false, dismissable = true } = {}) {
  return new Promise((resolve) => {
    const prevFocus = document.activeElement;
    const layer = h('div', { class: ['dialog-layer', modeless && 'modeless'] });
    let closed = false;
    const close = (value) => {
      if (closed) return;
      closed = true;
      layer.remove();
      const i = openDialogs.indexOf(layer);
      if (i >= 0) openDialogs.splice(i, 1);
      if (prevFocus && document.contains(prevFocus)) prevFocus.focus({ preventScroll: true });
      resolve(value);
    };
    const spec = build(close);
    const dlg = h('div', { class: ['dialog', spec.className], role: 'dialog', 'aria-modal': modeless ? 'false' : 'true' });
    if (spec.titlebar) {
      dlg.append(h('div', { class: 'dialog-titlebar' }, spec.titlebarIcon || null, h('span', { class: 'grow' }, spec.titlebar),
        h('button', { class: 'icon-btn', 'aria-label': t('common.close'), onclick: () => close(undefined) }, icon('dismiss', 16))));
    }
    if (spec.header) dlg.append(spec.header);
    const body = h('div', { class: 'dialog-body' });
    if (spec.title) body.append(h('h2', { class: 'dialog-title' }, spec.title));
    if (spec.body) body.append(spec.body);
    dlg.append(body);
    if (spec.footer) dlg.append(h('div', { class: 'dialog-footer' }, spec.footer));
    layer.append(dlg);
    layer.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && dismissable) { e.preventDefault(); e.stopPropagation(); close(undefined); }
      if (e.key === 'Tab') trapFocus(e, dlg);
      e.stopPropagation();
    });
    layer.addEventListener('mousedown', (e) => e.stopPropagation());
    layer.addEventListener('contextmenu', (e) => { if (!e.target.closest('input, textarea')) e.preventDefault(); });
    document.body.append(layer);
    openDialogs.push(layer);
    const focusTarget = dlg.querySelector('[autofocus]') || dlg.querySelector('.btn.primary') || dlg.querySelector('button, input, select');
    (focusTarget || dlg).focus({ preventScroll: true });
    spec.onOpen && spec.onOpen(dlg);
  });
}

function trapFocus(e, root) {
  const items = [...root.querySelectorAll('button, input, select, textarea, [tabindex]:not([tabindex="-1"])')]
    .filter((el) => !el.disabled && el.offsetParent !== null);
  if (!items.length) return;
  const first = items[0];
  const last = items[items.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
}

/** A simple question. buttons: [{ label, value, primary }] */
export function ask({ title, message, detail, buttons, iconName, danger }) {
  return openDialog((close) => ({
    title,
    body: h('div', null,
      message ? h('p', null, message) : null,
      detail ? (detail instanceof Node ? detail : h('p', { class: 'muted' }, detail)) : null),
    footer: buttons.map((b) => h('button', {
      class: ['btn', b.primary && 'primary'],
      onclick: () => close(b.value),
      autofocus: b.primary ? true : null,
    }, b.label)),
  }));
}

export async function confirm({ title, message, detail, ok, cancel }) {
  const r = await ask({ title, message, detail, buttons: [
    { label: ok || t('common.ok'), value: true, primary: true },
    { label: cancel || t('common.cancel'), value: false },
  ] });
  return r === true;
}

/** Ask for a line of text. `select` = [start, end] preselected range. */
export function prompt({ title, message, value = '', ok, select, validate }) {
  return openDialog((close) => {
    const input = h('input', { class: 'input', value, autofocus: true, style: { width: '100%' }, spellcheck: false });
    const err = h('div', { class: 'muted', style: { minHeight: '20px', marginTop: '6px', color: 'var(--danger)' } });
    const submit = () => {
      const msg = validate ? validate(input.value) : null;
      if (msg) { err.textContent = msg; return; }
      close(input.value);
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
    return {
      title,
      body: h('div', null, message ? h('p', null, message) : null, input, err),
      footer: [
        h('button', { class: 'btn primary', onclick: submit }, ok || t('common.ok')),
        h('button', { class: 'btn', onclick: () => close(null) }, t('common.cancel')),
      ],
      onOpen: () => {
        input.focus();
        if (select) input.setSelectionRange(select[0], select[1]); else input.select();
      },
    };
  });
}

// ── Toasts ─────────────────────────────────────────────────────────────

let toastRoot = null;
export function toast({ title, text, kind = 'info', actions = [], timeout = 6000 }) {
  if (!toastRoot) { toastRoot = h('div', { class: 'toasts', role: 'status' }); document.body.append(toastRoot); }
  const el = h('div', { class: ['toast', kind] },
    icon(kind === 'error' ? 'error_circle' : kind === 'warning' ? 'warning' : 'info', 20),
    h('div', { class: 'grow' },
      title ? h('div', { class: 't-title' }, title) : null,
      text ? h('div', { class: 't-text' }, text) : null,
      actions.length ? h('div', { class: 't-actions' }, actions.map((a) => h('button', { class: 'btn', onclick: () => { el.remove(); a.action(); } }, a.label))) : null),
    h('button', { class: 'icon-btn', style: { height: '24px', minWidth: '24px', padding: 0 }, 'aria-label': t('common.close'), onclick: () => el.remove() }, icon('dismiss', 12)));
  toastRoot.append(el);
  if (timeout) setTimeout(() => el.remove(), timeout);
  return el;
}
