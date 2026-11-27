#!/usr/bin/env node
/**
 * Copy the third-party assets the interface needs from node_modules into
 * ui/vendor/. The interface has no build step, so this is the only place
 * where npm packages turn into files a page can import.
 *
 *  - Fluent UI System Icons (MIT): only the glyphs listed below, packed into
 *    one ES module so the page does not issue hundreds of requests.
 *  - highlight.js (BSD-3-Clause): its core is CommonJS; it is wrapped as an
 *    ES module. Languages are already ES modules and are copied as-is.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const NM = path.join(ROOT, 'node_modules');
const OUT = path.join(ROOT, 'ui', 'vendor');

// name, sizes, styles
const ICONS = [
  // navigation & window
  ['arrow_left', [16, 20], ['regular']],
  ['arrow_right', [16, 20], ['regular']],
  ['arrow_up', [16, 20], ['regular']],
  ['arrow_clockwise', [16, 20], ['regular']],
  ['chevron_right', [12, 16, 20], ['regular', 'filled']],
  ['chevron_down', [12, 16, 20], ['regular', 'filled']],
  ['chevron_left', [16, 20], ['regular']],
  ['chevron_up', [16, 20], ['regular']],
  ['dismiss', [12, 16, 20], ['regular']],
  ['subtract', [16, 20], ['regular']],
  ['maximize', [16, 20], ['regular']],
  ['square_multiple', [16, 20], ['regular']],
  ['add', [16, 20], ['regular']],
  ['search', [16, 20], ['regular']],
  ['more_horizontal', [16, 20], ['regular']],
  ['navigation', [20], ['regular']],
  ['full_screen_maximize', [16, 20], ['regular']],
  ['full_screen_minimize', [16, 20], ['regular']],
  // commands
  ['cut', [16, 20], ['regular']],
  ['copy', [16, 20], ['regular']],
  ['clipboard_paste', [16, 20], ['regular']],
  ['rename', [16, 20], ['regular']],
  ['delete', [16, 20], ['regular']],
  ['delete_dismiss', [20], ['regular']],
  ['arrow_sort', [16, 20], ['regular']],
  ['arrow_sort_up', [16, 20], ['regular']],
  ['arrow_sort_down', [16, 20], ['regular']],
  ['eye', [16, 20], ['regular']],
  ['eye_off', [16, 20], ['regular']],
  ['info', [16, 20], ['regular']],
  ['open', [16, 20], ['regular']],
  ['open_folder', [16, 20], ['regular']],
  ['window_new', [16, 20], ['regular']],
  ['tab_add', [16, 20], ['regular']],
  ['pin', [16, 20], ['regular', 'filled']],
  ['pin_off', [16, 20], ['regular']],
  ['link', [16, 20], ['regular']],
  ['window_console', [16, 20], ['regular']],
  ['folder_zip', [16, 20], ['regular']],
  ['archive', [16, 20], ['regular']],
  ['folder_add', [16, 20], ['regular']],
  ['document_add', [16, 20], ['regular']],
  ['select_all_on', [16, 20], ['regular']],
  ['select_all_off', [16, 20], ['regular']],
  ['checkbox_checked', [16, 20], ['regular']],
  ['settings', [16, 20], ['regular']],
  ['panel_right', [16, 20], ['regular']],
  ['arrow_undo', [16, 20], ['regular']],
  ['arrow_redo', [16, 20], ['regular']],
  ['arrow_reset', [16, 20], ['regular']],
  ['checkmark', [12, 16, 20], ['regular']],
  ['circle', [16], ['filled']],
  ['pause', [16, 20], ['regular', 'filled']],
  ['play', [16, 20, 24], ['regular', 'filled']],
  ['speaker_2', [16, 20], ['regular']],
  ['speaker_mute', [16, 20], ['regular']],
  ['zoom_in', [16, 20], ['regular']],
  ['zoom_out', [16, 20], ['regular']],
  ['zoom_fit', [16, 20], ['regular']],
  ['ratio_one_to_one', [16, 20], ['regular']],
  ['arrow_rotate_clockwise', [16, 20], ['regular']],
  ['arrow_rotate_counterclockwise', [16, 20], ['regular']],
  ['text_wrap', [16, 20], ['regular']],
  ['text_number_list_ltr', [16, 20], ['regular']],
  ['arrow_download', [16, 20], ['regular']],
  ['text_font_size', [16, 20], ['regular']],
  ['filter', [16, 20], ['regular']],
  ['warning', [16, 20, 24, 48], ['regular', 'filled']],
  ['error_circle', [16, 20, 24, 48], ['regular']],
  ['question_circle', [20, 48], ['regular']],
  ['arrow_swap', [20], ['regular']],
  ['color', [16, 20], ['regular']],
  ['local_language', [16, 20], ['regular']],
  ['paint_brush', [16, 20], ['regular']],
  ['lock_closed', [16, 20], ['regular']],
  ['person', [16, 20], ['regular']],
  ['people', [16, 20], ['regular']],
  ['history', [16, 20], ['regular']],
  ['code', [16, 20], ['regular']],
  ['apps', [16, 20], ['regular']],
  // views
  ['grid', [16, 20], ['regular']],
  ['grid_dots', [16, 20], ['regular']],
  ['text_bullet_list_ltr', [16, 20], ['regular']],
  ['list', [16, 20], ['regular']],
  ['apps_list', [16, 20], ['regular']],
  ['table_simple', [16, 20], ['regular']],
  ['square', [16, 20], ['regular']],
  ['layout_cell_four', [16, 20], ['regular']],
  ['slide_size', [16, 20], ['regular']],
  ['image_multiple', [16, 20], ['regular']],
  // places
  ['home', [16, 20], ['regular', 'filled']],
  ['desktop', [16, 20, 24, 48], ['regular', 'filled']],
  ['arrow_download', [24, 48], ['regular', 'filled']],
  ['document', [16, 20, 24, 48], ['regular', 'filled']],
  ['image', [16, 20, 24, 48], ['regular', 'filled']],
  ['music_note_2', [16, 20, 24, 48], ['regular', 'filled']],
  ['video', [16, 20, 24, 48], ['regular', 'filled']],
  ['video_clip', [16, 20, 24, 48], ['regular', 'filled']],
  ['folder', [16, 20, 24, 48], ['regular', 'filled']],
  ['folder_open', [16, 20], ['regular']],
  ['folder_link', [16, 20], ['regular']],
  ['hard_drive', [16, 20, 24, 48], ['regular', 'filled']],
  ['usb_stick', [16, 20, 24, 48], ['regular', 'filled']],
  ['storage', [16, 20, 24, 48], ['regular']],
  ['desktop_tower', [16, 20], ['regular']],
  ['laptop', [16, 20, 24], ['regular']],
  ['recycle', [16, 20, 24, 48], ['regular', 'filled']],
  ['person_circle', [16, 20], ['regular']],
  ['clock', [16, 20], ['regular']],
  ['star', [16, 20], ['regular', 'filled']],
  ['cloud', [16, 20], ['regular']],
  ['globe', [16, 20], ['regular']],
  ['share', [16, 20], ['regular']],
  ['arrow_eject', [20], ['regular']],
  ['plug_disconnected', [16, 20, 24, 48], ['regular']],
  ['plug_connected', [16, 20, 24, 48], ['regular']],
  ['server', [16, 20, 24], ['regular']],
  ['desktop_signal', [20, 24], ['regular']],
  ['globe_desktop', [20, 24], ['regular']],
  ['folder_globe', [16, 20, 24], ['regular']],
  // file type glyphs (drawn on top of the page icon)
  ['document_text', [16, 20, 24, 48], ['regular', 'filled']],
  ['document_pdf', [16, 20, 24, 48], ['regular', 'filled']],
  ['document_table', [16, 20, 24, 48], ['regular', 'filled']],
  ['code_block', [16, 20, 24, 48], ['regular']],
  ['braces', [16, 20, 24, 48], ['regular']],
  ['music_note_1', [16, 20, 24], ['regular', 'filled']],
  ['play_circle', [16, 20, 24, 48], ['regular', 'filled']],
  ['image_alt_text', [16, 20, 24], ['regular']],
  ['zip', [16, 20, 24], ['regular']],
  ['box', [16, 20, 24, 48], ['regular', 'filled']],
  ['text_font', [16, 20, 24], ['regular']],
  ['cd', [16, 20, 24], ['regular']],
  ['settings', [24, 48], ['regular']],
  ['key', [16, 20, 24], ['regular']],
  ['database', [16, 20, 24], ['regular']],
  ['presenter', [16, 20, 24], ['regular']],
  ['slide_multiple', [16, 20, 24], ['regular']],
  ['calendar', [16, 20, 24], ['regular']],
  ['mail', [16, 20, 24], ['regular']],
  ['book', [16, 20, 24], ['regular']],
  ['cube', [16, 20, 24], ['regular']],
  ['window_dev_tools', [16, 20, 24], ['regular']],
  ['document_one_page', [16, 20, 24, 48], ['regular']],
  ['document_question_mark', [20, 48], ['regular']],
];

function iconFile(name, size, style) {
  return path.join(NM, '@fluentui', 'svg-icons', 'icons', `${name}_${size}_${style}.svg`);
}

function packIcons() {
  const out = {};
  const missing = [];
  for (const [name, sizes, styles] of ICONS) {
    for (const size of sizes) {
      for (const style of styles) {
        const file = iconFile(name, size, style);
        let svg;
        try { svg = fs.readFileSync(file, 'utf8'); } catch { missing.push(`${name}_${size}_${style}`); continue; }
        const m = svg.match(/<svg[^>]*viewBox="([^"]+)"[^>]*>([\s\S]*)<\/svg>/);
        if (!m) { missing.push(`${name}_${size}_${style}`); continue; }
        out[`${name}_${size}_${style}`] = [m[1], m[2]];
      }
    }
  }
  if (missing.length) console.warn(`vendor: ${missing.length} icon(s) not found: ${missing.join(', ')}`);
  const body = '// Generated by scripts/vendor.js from @fluentui/svg-icons (MIT). Do not edit.\n' +
    `export default ${JSON.stringify(out)};\n`;
  fs.writeFileSync(path.join(OUT, 'icons.js'), body);
  console.log(`vendor: ${Object.keys(out).length} icons`);
}

function copyHighlight() {
  const src = path.join(NM, 'highlight.js');
  const dst = path.join(OUT, 'hljs');
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(path.join(dst, 'languages'), { recursive: true });
  const core = fs.readFileSync(path.join(src, 'lib', 'core.js'), 'utf8');
  fs.writeFileSync(path.join(dst, 'core.js'),
    '// highlight.js core (BSD-3-Clause), wrapped as an ES module by scripts/vendor.js\n' +
    'const module = { exports: {} };\n' +
    core + '\nexport default module.exports;\n');
  for (const f of fs.readdirSync(path.join(src, 'es', 'languages'))) {
    if (f.endsWith('.js') && !f.endsWith('.js.js')) {
      fs.copyFileSync(path.join(src, 'es', 'languages', f), path.join(dst, 'languages', f));
    }
  }
  for (const f of ['github.css', 'github-dark.css']) {
    fs.copyFileSync(path.join(src, 'styles', f), path.join(dst, f));
  }
  fs.copyFileSync(path.join(src, 'LICENSE'), path.join(dst, 'LICENSE'));
  console.log('vendor: highlight.js');
}

fs.mkdirSync(OUT, { recursive: true });
packIcons();
copyHighlight();
// The npm package ships no LICENSE file; its package.json declares MIT.
const fluentPkg = require(path.join(NM, '@fluentui', 'svg-icons', 'package.json'));
fs.writeFileSync(path.join(OUT, 'FLUENT-ICONS-LICENSE'),
  `Fluent UI System Icons ${fluentPkg.version} - Copyright (c) Microsoft Corporation.\n` +
  `License: ${fluentPkg.license}. https://github.com/microsoft/fluentui-system-icons\n`);
