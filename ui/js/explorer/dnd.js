/**
 * Drag and drop rules shared by every drop target (file view, navigation
 * pane, breadcrumb, tabs).
 *
 * Drags always leave through the native drag (webContents.startDrag) so they
 * can land in Nautilus or on the desktop; drops arrive as files whatever the
 * source. Windows' rule decides the operation: same volume moves, another
 * volume copies; Ctrl forces a copy, Shift a move. Drags from other
 * applications default to a copy.
 */
import { h, dirname, isInside } from '../lib/dom.js';
import { pathForFile, on } from '../lib/api.js';
import { t } from '../lib/i18n.js';
import { icon } from '../lib/icons.js';
import { volumeOf } from './store.js';

let dragging = null;
let hint = null;

// What is being dragged is shared by every Explorer window through the main
// process: the window it is dropped on may not be the one it left.
on('dnd:state', ({ paths }) => { dragging = paths && paths.length ? paths : null; if (!dragging) hideDropHint(); });

export function setInternalDrag(paths) { dragging = paths; }
export function internalDrag() { return dragging; }
function endDrag() {
  if (!dragging) return;
  dragging = null;
  hideDropHint();
  window.explorer.endDrag();
}
window.addEventListener('drop', () => setTimeout(endDrag, 0));
// Chromium sends no mouse events during a native drag: the first one after it
// (in whichever window) means the drag is over, dropped or cancelled.
window.addEventListener('mousemove', (e) => { if (dragging && e.buttons === 0) endDrag(); });

export function dropEffectFor(e, targetDir, paths) {
  const list = paths || dragging;
  if (list && list.length) {
    if (list.some((p) => p === targetDir || isInside(targetDir, p))) return null;
  }
  if (e.ctrlKey) return 'copy';
  if (e.shiftKey) {
    if (list && list.every((p) => dirname(p) === targetDir)) return null;
    return 'move';
  }
  if (!dragging) return 'copy';
  if (list.every((p) => dirname(p) === targetDir)) return null;
  return volumeOf(list[0]) === volumeOf(targetDir) ? 'move' : 'copy';
}

/**
 * The dropEffect to report to the browser. We do the move or copy ourselves,
 * so this only has to be one the drag source allows: Electron's native drag
 * (startDrag) offers "copy" only, and a "move" outside effectAllowed makes
 * Chromium refuse the drop. The hint still shows the real operation.
 */
export function nativeDropEffect(e, effect) {
  const allowed = (e.dataTransfer.effectAllowed || 'all').toLowerCase();
  if (allowed === 'all' || allowed === 'uninitialized' || allowed.includes(effect)) return effect;
  for (const op of ['copy', 'move', 'link']) if (allowed.includes(op)) return op;
  return effect;
}

export function droppedPaths(e) {
  const out = [];
  for (const f of e.dataTransfer.files || []) {
    const p = pathForFile(f);
    if (p) out.push(p);
  }
  if (!out.length && dragging) return [...dragging];
  return out;
}

export function showDropHint(e, effect, name) {
  if (!hint) { hint = h('div', { class: 'dnd-hint' }); document.body.append(hint); }
  hint.replaceChildren(icon(effect === 'copy' ? 'copy' : 'arrow_right', 16),
    document.createTextNode(effect === 'copy' ? t('dnd.copyTo') : t('dnd.moveTo')), ' ', h('b', null, name));
  hint.style.left = `${e.clientX + 16}px`;
  hint.style.top = `${e.clientY + 20}px`;
}

export function hideDropHint() {
  if (hint) { hint.remove(); hint = null; }
}

/** Make any element a drop target for a directory. */
export function makeDropTarget(el, getDir, onDrop, getName) {
  el.addEventListener('dragover', (e) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    const dir = getDir();
    if (!dir) return;
    const effect = dropEffectFor(e, dir);
    if (!effect) { e.dataTransfer.dropEffect = 'none'; el.classList.remove('drop-target'); return; }
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = nativeDropEffect(e, effect);
    el.classList.add('drop-target');
    showDropHint(e, effect, getName ? getName() : '');
  });
  el.addEventListener('dragleave', (e) => {
    if (!el.contains(e.relatedTarget)) { el.classList.remove('drop-target'); hideDropHint(); }
  });
  el.addEventListener('drop', (e) => {
    el.classList.remove('drop-target');
    hideDropHint();
    const dir = getDir();
    if (!dir) return;
    e.preventDefault();
    e.stopPropagation();
    const paths = droppedPaths(e);
    const effect = dropEffectFor(e, dir, paths);
    if (paths.length && effect) onDrop(paths, dir, effect);
  });
}
