#!/usr/bin/env node
/**
 * `npm start`: run WExplorer from the source tree.
 *
 * Chromium's sandbox needs chrome-sandbox to be setuid root (a packaged
 * build does this at install time). From a fresh `npm install` it is not, and
 * Ubuntu ≥ 23.10 also forbids the user-namespace fallback, so Electron would
 * refuse to start. In that case we say how to fix it and run unsandboxed for
 * development only.
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const electron = require('electron');
const sandbox = path.join(path.dirname(electron), 'chrome-sandbox');
const args = [path.join(__dirname, '..'), ...process.argv.slice(2)];

let suid = false;
try {
  const st = fs.statSync(sandbox);
  suid = st.uid === 0 && (st.mode & 0o4000) !== 0;
} catch {}
if (!suid && process.platform === 'linux') {
  console.warn('[explorer] chrome-sandbox is not setuid root: starting without the Chromium sandbox (development only).');
  console.warn(`[explorer] To enable it:  sudo chown root:root ${sandbox} && sudo chmod 4755 ${sandbox}`);
  args.push('--no-sandbox');
}

const child = spawn(electron, args, { stdio: 'inherit' });
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
