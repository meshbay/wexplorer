'use strict';
/**
 * Two schemes:
 *
 *  app://explorer/...   the packaged interface, read from ui/ and nowhere else.
 *  media://<route>/...  local content for the viewer and the file views:
 *      media://file/<path>          the file itself, with Range (video seeking)
 *      media://thumb/<path>?s=large freedesktop thumbnail (404 when none)
 *      media://transcode/<path>?t=  ffmpeg stream for unsupported codecs
 *      media://cover/<path>         embedded album art
 *      media://appicon/<name>       an application icon from the icon theme
 *      media://wallpaper/?dark=1    a small copy of the desktop wallpaper (Mica)
 *
 * Every media response that is not a PDF carries `Content-Security-Policy:
 * sandbox`, so even an HTML file reached by accident cannot run script with
 * our origin's privileges.
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { Readable } = require('node:stream');
const { protocol, nativeImage } = require('electron');
const mime = require('./mime');
const thumbnails = require('./thumbnails');
const media = require('./media');
const apps = require('./apps');
const gnome = require('./gnome');
const settings = require('./settings');
const mounts = require('./mounts');

const UI_DIR = path.join(__dirname, '..', '..', 'ui');

const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: media:",
  "media-src media: blob:",
  "font-src 'self' data:",
  "connect-src 'self' media:",
  "frame-src media:",
  "object-src media:",
  "worker-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

function registerSchemes() {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
    { scheme: 'media', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
  ]);
}

const UI_TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2',
};

async function serveUi(request) {
  const url = new URL(request.url);
  const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
  const target = path.resolve(UI_DIR, rel);
  if (target !== UI_DIR && !target.startsWith(UI_DIR + path.sep)) return new Response('Not found', { status: 404 });
  try {
    const body = await fsp.readFile(target);
    return new Response(body, {
      headers: {
        'Content-Type': UI_TYPES[path.extname(target)] || 'application/octet-stream',
        'Content-Security-Policy': CSP,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      },
    });
  } catch { return new Response('Not found', { status: 404 }); }
}

/** media://route/<encoded path> -> absolute path */
function pathFromUrl(url) {
  const p = decodeURIComponent(url.pathname);
  return path.isAbsolute(p) ? path.normalize(p) : null;
}

// What a page may receive under each type. Anything that could become a
// document (HTML, XHTML, XML with stylesheets) is downgraded to plain text.
function safeType(p) {
  const t = mime.fromName(path.basename(p));
  if (t === 'image/svg+xml') return t; // only ever loaded through <img>, where it cannot script
  if (/html|xml|javascript/.test(t)) return 'text/plain; charset=utf-8';
  if (t === 'application/octet-stream') return t;
  if (t.startsWith('text/')) return `${t}; charset=utf-8`;
  return t;
}

async function serveFile(request, p) {
  let st;
  try { st = await fsp.stat(p); } catch { return new Response('Not found', { status: 404 }); }
  if (!st.isFile()) return new Response('Not a file', { status: 404 });
  const type = safeType(p);
  const headers = {
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-cache',
    'Last-Modified': new Date(st.mtimeMs).toUTCString(),
  };
  if (type !== 'application/pdf') headers['Content-Security-Policy'] = 'sandbox';
  const range = request.headers.get('Range');
  const m = range && range.match(/^bytes=(\d*)-(\d*)$/);
  if (m && st.size > 0) {
    let start = m[1] === '' ? Math.max(0, st.size - Number(m[2])) : Number(m[1]);
    let end = m[1] !== '' && m[2] !== '' ? Number(m[2]) : st.size - 1;
    if (start >= st.size || start > end) {
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${st.size}` } });
    }
    end = Math.min(end, st.size - 1);
    headers['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
    headers['Content-Length'] = String(end - start + 1);
    return new Response(Readable.toWeb(fs.createReadStream(p, { start, end })), { status: 206, headers });
  }
  headers['Content-Length'] = String(st.size);
  if (request.method === 'HEAD') return new Response(null, { status: 200, headers });
  return new Response(Readable.toWeb(fs.createReadStream(p)), { status: 200, headers });
}

async function serveThumb(url, p) {
  const size = url.searchParams.get('s') || 'normal';
  const s = settings.get();
  if (!s.thumbnails) return new Response(null, { status: 404 });
  // Remote files (gvfs FUSE) are not thumbnailed: it would download them. Cached ones still show.
  const buf = await thumbnails.get(p, size, { generate: !mounts.isGvfsPath(p), maxFileSize: s.thumbnailMaxSize });
  if (!buf) return new Response(null, { status: 404 });
  // The URL carries the file's mtime, so a cached thumbnail can never be stale.
  return new Response(buf, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'max-age=86400' } });
}

async function serveTranscode(url, p) {
  const t = Math.max(0, Number(url.searchParams.get('t')) || 0);
  const info = await media.probe(p);
  const { args, type } = await media.transcodeArgs(p, t, info);
  return new Response(media.streamProcess('ffmpeg', args), {
    headers: { 'Content-Type': type, 'Cache-Control': 'no-store' },
  });
}

let wallpaperCache = { key: null, data: null };
async function serveWallpaper(url) {
  const dark = url.searchParams.get('dark') === '1';
  const p = await gnome.wallpaper(dark);
  if (!p) return new Response(null, { status: 404 });
  let st;
  try { st = await fsp.stat(p); } catch { return new Response(null, { status: 404 }); }
  const key = `${p}:${st.mtimeMs}`;
  if (wallpaperCache.key !== key) {
    const img = nativeImage.createFromPath(p);
    if (img.isEmpty()) return new Response(null, { status: 404 });
    wallpaperCache = { key, data: img.resize({ width: 480, quality: 'good' }).toJPEG(85) };
  }
  return new Response(wallpaperCache.data, { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' } });
}

async function serveMedia(request) {
  const url = new URL(request.url);
  const route = url.host;
  try {
    if (route === 'appicon') {
      const fb = url.searchParams.get('fb');
      const file = await apps.resolveIcon(decodeURIComponent(url.pathname.slice(1))) || (fb ? await apps.resolveIcon(fb) : null);
      if (!file) return new Response(null, { status: 404 });
      const ext = path.extname(file).toLowerCase();
      return new Response(await fsp.readFile(file), {
        headers: { 'Content-Type': ext === '.svg' ? 'image/svg+xml' : 'image/png', 'Content-Security-Policy': 'sandbox', 'Cache-Control': 'max-age=3600' },
      });
    }
    if (route === 'wallpaper') return serveWallpaper(url);
    const p = pathFromUrl(url);
    if (!p) return new Response('Bad path', { status: 400 });
    if (route === 'file') return serveFile(request, p);
    if (route === 'thumb') return serveThumb(url, p);
    if (route === 'transcode') return serveTranscode(url, p);
    if (route === 'cover') {
      const c = await media.coverArt(p);
      if (!c) return new Response(null, { status: 404 });
      return new Response(c.data, { headers: { 'Content-Type': c.type } });
    }
  } catch (e) {
    return new Response(String(e && e.message), { status: 500 });
  }
  return new Response('Not found', { status: 404 });
}

function registerHandlers() {
  protocol.handle('app', serveUi);
  protocol.handle('media', serveMedia);
}

module.exports = { registerSchemes, registerHandlers, UI_DIR };
