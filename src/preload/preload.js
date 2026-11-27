'use strict';
/**
 * The bridge, and the whole of it. The page can invoke the channels listed
 * here and subscribe to the events listed here; nothing else in Electron is
 * reachable. The main process checks every call's origin again.
 */

const { contextBridge, ipcRenderer, webUtils } = require('electron');

const INVOKE = new Set([
  'app:info', 'settings:get', 'settings:set', 'themes:list', 'theme:get',
  'fs:list', 'fs:subdirs', 'fs:stat', 'fs:exists', 'fs:isDir', 'fs:mkdir', 'fs:newFile', 'fs:rename',
  'fs:chmod', 'fs:details', 'fs:volume', 'fs:templates', 'fs:resolve', 'fs:measure', 'fs:measureCancel',
  'fs:watch', 'fs:unwatch', 'fs:canExtract',
  'mime:describe', 'mime:forPath',
  'ops:start', 'ops:control',
  'trash:list', 'trash:restore', 'trash:purge', 'trash:empty', 'trash:count', 'trash:findByOriginal',
  'clip:writeFiles', 'clip:readFiles', 'clip:hasFiles', 'clip:writeText', 'clip:clear',
  'apps:forType', 'apps:all', 'apps:launch', 'apps:setDefault', 'apps:openDefault',
  'shell:terminal', 'shell:openExternal',
  'places:get', 'places:pin', 'places:unpin', 'places:unpinUri', 'recent:list', 'recent:count', 'recent:clear', 'recent:remove', 'history:counts',
  'net:clearRecent', 'net:forgetAll',
  'net:mount', 'net:canRemember', 'net:forget', 'vol:unmount', 'vol:eject', 'vol:mount',
  'search:start', 'search:cancel',
  'text:open', 'text:lines', 'text:readAll', 'text:find', 'text:follow', 'text:close',
  'media:plan', 'media:probe',
  'win:minimize', 'win:toggleMaximize', 'win:close', 'win:isMaximized', 'win:new', 'win:setTitle',
  'win:fullscreen', 'win:isFullscreen',
  'viewer:open', 'viewer:init', 'explorer:reveal', 'dialog:chooseFolder',
]);

const EVENTS = new Set([
  'settings:changed', 'theme:changed', 'places:changed', 'trash:changed',
  'fs:changed', 'fs:measureProgress', 'op:update', 'op:conflict',
  'search:results', 'search:done', 'text:progress', 'text:grew', 'text:reset',
  'win:maximized', 'win:fullscreen', 'explorer:open', 'viewer:show', 'dnd:state', 'recent:changed',
]);

contextBridge.exposeInMainWorld('explorer', {
  invoke(channel, ...args) {
    if (!INVOKE.has(channel)) return Promise.reject(new Error(`unknown channel ${channel}`));
    return ipcRenderer.invoke(channel, ...args);
  },
  on(event, cb) {
    if (!EVENTS.has(event)) throw new Error(`unknown event ${event}`);
    const listener = (_e, payload) => cb(payload);
    ipcRenderer.on(event, listener);
    return () => ipcRenderer.removeListener(event, listener);
  },
  // Native drag out of the window (to Nautilus, the desktop, a browser...).
  startDrag(paths) { ipcRenderer.send('dnd:start', paths); },
  endDrag() { ipcRenderer.send('dnd:end'); },
  // The real path of a File dropped from another application.
  pathForFile(file) {
    try { return webUtils.getPathForFile(file) || null; } catch { return null; }
  },
  platform: process.platform,
});
