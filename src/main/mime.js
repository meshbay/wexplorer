'use strict';
/**
 * MIME types from shared-mime-info, the database GNOME itself uses, so the
 * "Type" column and "Open with" agree with Nautilus. Only globs are used to
 * type a directory listing (reading every file's magic would be far too slow);
 * the viewer sniffs content separately when it needs to know "is this text?".
 */

const fs = require('node:fs');
const path = require('node:path');
const { xdgDataHome, xdgDataDirs } = require('./util');

const state = {
  loaded: false,
  ext: new Map(),        // lowercased extension (may contain dots) -> {mime, weight}
  extCase: new Map(),    // case-sensitive extensions
  literal: new Map(),    // exact file name -> mime
  patterns: [],          // [{re, mime, weight}]
  aliases: new Map(),
  parents: new Map(),    // mime -> [parent mimes]
  genericIcon: new Map(),
  comments: new Map(),   // `${lang}|${mime}` -> string
};

function mimeDirs() {
  return [path.join(xdgDataHome(), 'mime'), ...xdgDataDirs().map((d) => path.join(d, 'mime'))];
}

function readLines(file) {
  try { return fs.readFileSync(file, 'utf8').split('\n'); } catch { return []; }
}

function globToRegex(glob) {
  let re = '';
  for (const ch of glob) {
    if (ch === '*') re += '.*';
    else if (ch === '?') re += '.';
    else if ('[]'.includes(ch)) re += ch;
    else re += ch.replace(/[.+^${}()|\\]/g, '\\$&');
  }
  return re;
}

function load() {
  if (state.loaded) return;
  state.loaded = true;
  // Lower priority directories first so user definitions win.
  // Within one globs2 file the first entry of equal weight wins (the file is
  // sorted by weight); a higher-priority directory overrides a lower one.
  for (const dir of mimeDirs().reverse()) {
    const seenHere = new Set();
    for (const line of readLines(path.join(dir, 'globs2'))) {
      if (!line || line.startsWith('#')) continue;
      const parts = line.split(':');
      if (parts.length < 3) continue;
      const weight = parseInt(parts[0], 10) || 50;
      const mime = parts[1];
      const glob = parts[2];
      const caseSensitive = (parts[3] || '').includes('cs');
      const simpleExt = glob.match(/^\*\.([^*?[\]]+)$/);
      if (simpleExt) {
        const map = caseSensitive ? state.extCase : state.ext;
        const key = caseSensitive ? simpleExt[1] : simpleExt[1].toLowerCase();
        const prev = map.get(key);
        const tag = (caseSensitive ? 'c:' : 'i:') + key;
        if (!prev || weight > prev.weight || (weight === prev.weight && !seenHere.has(tag))) {
          map.set(key, { mime, weight });
        }
        seenHere.add(tag);
      } else if (!/[*?[]/.test(glob)) {
        const key = caseSensitive ? glob : glob.toLowerCase();
        if (!seenHere.has('l:' + key)) state.literal.set(key, mime);
        seenHere.add('l:' + key);
      } else {
        try { state.patterns.push({ re: new RegExp('^' + globToRegex(glob) + '$', caseSensitive ? '' : 'i'), mime, weight }); } catch {}
      }
    }
    for (const line of readLines(path.join(dir, 'aliases'))) {
      const [alias, canon] = line.split(' ');
      if (alias && canon) state.aliases.set(alias, canon);
    }
    for (const line of readLines(path.join(dir, 'subclasses'))) {
      const [child, parent] = line.split(' ');
      if (!child || !parent) continue;
      if (!state.parents.has(child)) state.parents.set(child, []);
      state.parents.get(child).push(parent);
    }
    for (const line of readLines(path.join(dir, 'generic-icons'))) {
      const i = line.indexOf(':');
      if (i > 0) state.genericIcon.set(line.slice(0, i), line.slice(i + 1));
    }
  }
  state.patterns.sort((a, b) => b.weight - a.weight);
}

/** MIME type of a regular file, from its name alone. */
function fromName(name) {
  load();
  if (state.literal.has(name)) return state.literal.get(name);
  const lowerName = name.toLowerCase();
  if (state.literal.has(lowerName)) return state.literal.get(lowerName);
  // Longest extension first: "a.tar.gz" must be application/x-compressed-tar, not gzip.
  let dot = name.indexOf('.', name.startsWith('.') ? 1 : 0);
  while (dot >= 0) {
    const ext = name.slice(dot + 1);
    if (ext) {
      const cs = state.extCase.get(ext);
      if (cs) return cs.mime;
      const ci = state.ext.get(ext.toLowerCase());
      if (ci) return ci.mime;
    }
    dot = name.indexOf('.', dot + 1);
  }
  for (const p of state.patterns) if (p.re.test(name)) return p.mime;
  return 'application/octet-stream';
}

function canonical(mime) { load(); return state.aliases.get(mime) || mime; }

/** Is `mime` the same as or a subclass of `ancestor`? */
function isA(mime, ancestor) {
  load();
  const seen = new Set();
  const stack = [canonical(mime)];
  while (stack.length) {
    const m = stack.pop();
    if (m === ancestor) return true;
    if (seen.has(m)) continue;
    seen.add(m);
    if (m.startsWith('text/') && ancestor === 'text/plain') return true;
    for (const p of state.parents.get(m) || []) stack.push(p);
  }
  return false;
}

/** shared-mime-info's generic icon name, e.g. "package-x-generic" for archives. */
function genericIcon(mime) {
  load();
  return state.genericIcon.get(mime) || `${mime.split('/')[0]}-x-generic`;
}

/** Localised human description ("Document PDF"), from /usr/share/mime/<type>.xml. */
function comment(mime, lang) {
  load();
  const key = `${lang}|${mime}`;
  if (state.comments.has(key)) return state.comments.get(key);
  let result = null;
  for (const dir of mimeDirs()) {
    let xml;
    try { xml = fs.readFileSync(path.join(dir, `${mime}.xml`), 'utf8'); } catch { continue; }
    let def = null;
    let localized = null;
    const re = /<comment(?:\s+xml:lang="([^"]+)")?\s*>([^<]*)<\/comment>/g;
    let m;
    while ((m = re.exec(xml))) {
      if (!m[1]) def = def || m[2];
      else if (m[1] === lang || m[1].split('_')[0] === lang) localized = localized || m[2];
    }
    result = decodeEntities(localized || def || '');
    if (result) break;
  }
  state.comments.set(key, result);
  return result;
}

function decodeEntities(s) {
  return s.replace(/&(amp|lt|gt|quot|apos|#\d+);/g, (all, e) => {
    if (e === 'amp') return '&';
    if (e === 'lt') return '<';
    if (e === 'gt') return '>';
    if (e === 'quot') return '"';
    if (e === 'apos') return "'";
    return String.fromCodePoint(parseInt(e.slice(1), 10));
  });
}

/**
 * Coarse category used to pick an icon and a viewer. Order matters: an SVG is
 * an image even though it is XML.
 */
function category(mime, name = '') {
  if (mime === 'inode/directory') return 'folder';
  const lower = name.toLowerCase();
  if (mime === 'application/pdf') return 'pdf';
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/') || mime === 'application/vnd.rn-realmedia') return 'video';
  if (mime.startsWith('audio/') || mime === 'application/ogg') return 'audio';
  if (/font|x-font/.test(mime)) return 'font';
  if (/x-deb|debian\.binary-package|x-rpm|x-redhat-package|x-flatpak|vnd\.flatpak|vnd\.snap|appimage/.test(mime)) return 'package';
  if (/x-cd-image|iso9660|\.iso$|x-raw-disk|diskimage|x-qemu-disk|vmdk|x-virtualbox|x-apple-diskimage/.test(mime)) return 'disc';
  const gi = genericIcon(mime);
  if (gi === 'package-x-generic' || /zip|tar|compressed|archive|x-7z|rar|x-xz|gzip|bzip|zstd|x-lz/.test(mime)) return 'archive';
  if (/spreadsheet|ms-excel|csv|tab-separated/.test(mime)) return 'spreadsheet';
  if (/presentation|powerpoint/.test(mime)) return 'presentation';
  if (/wordprocessing|msword|opendocument\.text|rtf|x-abiword/.test(mime)) return 'document';
  if (/x-executable|x-sharedlib|x-pie-executable|x-msdownload|x-ms-dos-executable|x-desktop/.test(mime)) return 'executable';
  if (/database|sqlite/.test(mime)) return 'database';
  if (/pgp|x-x509|pkcs|pem|x-ssh-key/.test(mime) || /^id_(rsa|ed25519|ecdsa)/.test(lower)) return 'key';
  if (/calendar/.test(mime)) return 'calendar';
  if (/message\/rfc822|mbox/.test(mime)) return 'mail';
  if (/epub|mobipocket|x-fictionbook|djvu/.test(mime)) return 'book';
  if (/model\/|x-blender|stl/.test(mime)) return 'model';
  if (mime === 'text/x-log' || /\.log(\.\d+)?$/.test(lower)) return 'log';
  if (/json|xml|yaml|toml|javascript|ecmascript|typescript|x-python|x-java|x-c|x-csrc|x-chdr|x-c\+\+|x-rust|x-go|x-ruby|x-perl|x-php|x-lua|x-sql|css|html|x-makefile|x-cmake|x-sh|x-shellscript|x-kotlin|x-scala|x-swift|x-dart|x-haskell|x-csharp|x-diff|x-patch|x-tex|markdown|x-ini|x-desktop|x-meson|x-dockerfile|x-vue|x-svelte/.test(mime)) return 'code';
  if (isA(mime, 'text/plain')) return 'text';
  return 'binary';
}

module.exports = { fromName, canonical, isA, genericIcon, comment, category, load };
