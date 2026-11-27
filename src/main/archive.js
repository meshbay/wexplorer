'use strict';
/**
 * Compress and extract, with the tools every Ubuntu/Fedora desktop has:
 * zip/unzip, GNU tar, 7z when present, and python3's zipfile as the last
 * resort for zip (it is on both distributions by default).
 *
 * Extraction always goes into a fresh hidden folder first. Afterwards a single
 * top-level entry is moved up into the destination and several are kept in a
 * folder named after the archive, so "Extract here" never sprays files.
 */

const fsp = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const fileOps = require('./file-ops');
const { which, uniqueName, splitName } = require('./util');

const TAR_RE = /\.(tar|tar\.gz|tgz|tar\.bz2|tbz2?|tar\.xz|txz|tar\.zst|tzst|tar\.lz|tar\.lzma|tar\.Z)$/i;
const ZIP_RE = /\.(zip|jar|apk|xpi|cbz|epub|odt|ods|odp|docx|xlsx|pptx)$/i;
const SEVEN_RE = /\.(7z|rar|cbr|iso|cab|arj|lzh|wim|xar)$/i;

function canExtract(name) {
  if (TAR_RE.test(name)) return !!which('tar');
  if (/\.zip$|\.jar$|\.cbz$/i.test(name)) return !!(which('unzip') || which('7z') || which('python3') || which('bsdtar'));
  if (SEVEN_RE.test(name)) return !!(which('7z') || which('7za') || which('bsdtar'));
  return false;
}

function exec(op, cmd, args, cwd, onLine) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, LC_ALL: 'C' } });
    op.child = child;
    let err = '';
    let buf = '';
    child.stdout.on('data', (d) => {
      if (!onLine) return;
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { onLine(buf.slice(0, i)); buf = buf.slice(i + 1); }
    });
    child.stderr.on('data', (d) => { err += d.toString(); if (err.length > 8000) err = err.slice(-8000); });
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      op.child = null;
      if (op.cancelled) reject(new fileOps.Cancelled());
      else if (code === 0) resolve();
      else reject(Object.assign(new Error(err.trim() || `${cmd} exited with ${code ?? signal}`), { code: 'EARCHIVE' }));
    });
    const killer = setInterval(() => { if (op.cancelled) { child.kill('SIGTERM'); clearInterval(killer); } }, 200);
    child.on('exit', () => clearInterval(killer));
  });
}

async function countFiles(paths) {
  let n = 0;
  const walk = async (p) => {
    let st;
    try { st = await fsp.lstat(p); } catch { return; }
    n++;
    if (st.isDirectory()) for (const c of await fsp.readdir(p).catch(() => [])) await walk(path.join(p, c));
  };
  for (const p of paths) await walk(p);
  return n;
}

async function runCompress(op) {
  const { sources, format, destName } = op.params;
  const parent = path.dirname(sources[0]);
  const names = sources.map((s) => path.basename(s));
  const ext = { zip: '.zip', 'tar.gz': '.tar.gz', 'tar.xz': '.tar.xz', 'tar.zst': '.tar.zst', '7z': '.7z' }[format];
  if (!ext) throw new Error('unknown format');
  const base = destName || (sources.length === 1 ? splitName(names[0]).stem || names[0] : path.basename(parent) || 'archive');
  const finalName = await uniqueName(parent, base + ext);
  const dest = path.join(parent, finalName);
  op.params.destDir = parent;
  op.filesTotal = await countFiles(sources);
  op.state = 'running';
  op.emitUpdate(true);
  const tick = () => { op.filesDone = Math.min(op.filesTotal, op.filesDone + 1); op.emitUpdate(); };
  try {
    if (format === 'zip') {
      if (which('zip')) await exec(op, 'zip', ['-r', '-y', dest, '--', ...names], parent, tick);
      else if (which('7z')) await exec(op, '7z', ['a', '-tzip', '-bb1', dest, '--', ...names], parent, tick);
      else await exec(op, 'python3', ['-I', '-c', PY_ZIP, dest, ...names], parent, tick);
    } else if (format === '7z') {
      await exec(op, '7z', ['a', '-t7z', '-bb1', dest, '--', ...names], parent, tick);
    } else {
      const flag = { 'tar.gz': '-z', 'tar.xz': '-J', 'tar.zst': '--zstd' }[format];
      await exec(op, 'tar', ['-c', flag, '-v', '-f', dest, '--', ...names], parent, tick);
    }
  } catch (e) {
    await fsp.rm(dest, { force: true }).catch(() => {});
    throw e;
  }
  op.filesDone = op.filesTotal;
  op.result.created.push(dest);
}

// zip with relative names and symlinks stored as links; used only without zip/7z.
const PY_ZIP = `
import os, sys, zipfile
dest = sys.argv[1]
with zipfile.ZipFile(dest, 'w', zipfile.ZIP_DEFLATED) as z:
    for top in sys.argv[2:]:
        for root, dirs, files in os.walk(top):
            z.write(root); print(root, flush=True)
            for f in files:
                p = os.path.join(root, f); z.write(p); print(p, flush=True)
        if not os.path.isdir(top):
            pass
`;

async function extractInto(op, archive, dir) {
  const name = path.basename(archive);
  const tick = () => { op.filesDone++; op.emitUpdate(); };
  if (TAR_RE.test(name)) {
    await exec(op, 'tar', ['-x', '-v', '-f', archive, '-C', dir, '--no-same-owner'], dir, tick);
  } else if (/\.(zip|jar|cbz)$/i.test(name) && which('unzip')) {
    await exec(op, 'unzip', ['-o', archive, '-d', dir], dir, tick);
  } else if (which('7z') || which('7za')) {
    await exec(op, which('7z') ? '7z' : '7za', ['x', '-y', '-bb1', `-o${dir}`, archive], dir, tick);
  } else if (which('bsdtar')) {
    await exec(op, 'bsdtar', ['-x', '-v', '-f', archive, '-C', dir], dir, tick);
  } else if (/\.zip$/i.test(name) && which('python3')) {
    await exec(op, 'python3', ['-I', '-m', 'zipfile', '-e', archive, dir], dir);
  } else {
    throw Object.assign(new Error('no extractor'), { code: 'ENOEXTRACTOR' });
  }
}

async function runExtract(op) {
  const { sources, destDir } = op.params;
  op.filesTotal = 0;
  op.state = 'running';
  op.emitUpdate(true);
  for (const archive of sources) {
    const target = destDir || path.dirname(archive);
    const tmp = await fsp.mkdtemp(path.join(target, '.explorer-extract-'));
    op.current = archive;
    try {
      await extractInto(op, archive, tmp);
      const entries = await fsp.readdir(tmp);
      let final;
      if (entries.length === 1) {
        const name = await uniqueName(target, entries[0]);
        final = path.join(target, name);
        await fsp.rename(path.join(tmp, entries[0]), final);
        await fsp.rmdir(tmp);
      } else {
        const stem = splitName(path.basename(archive)).stem;
        final = path.join(target, await uniqueName(target, stem));
        await fsp.rename(tmp, final);
      }
      op.result.created.push(final);
    } catch (e) {
      await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
      throw e;
    }
  }
}

fileOps.register('compress', runCompress);
fileOps.register('extract', runExtract);

function formats() {
  const out = [];
  if (which('zip') || which('7z') || which('python3')) out.push('zip');
  if (which('tar')) { out.push('tar.gz', 'tar.xz'); }
  if (which('7z')) out.push('7z');
  return out;
}

module.exports = { canExtract, formats, isArchiveName: (n) => TAR_RE.test(n) || ZIP_RE.test(n) || SEVEN_RE.test(n) };
