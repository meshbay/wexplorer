/** The preload bridge, with helpers. */
const bridge = window.explorer;

export function call(channel, ...args) { return bridge.invoke(channel, ...args); }
export function on(event, cb) { return bridge.on(event, cb); }
export function startDrag(paths) { bridge.startDrag(paths); }
export function pathForFile(file) { return bridge.pathForFile(file); }

/** The error code ("EEXIST") carried in an IPC error message. */
export function errorCode(e) {
  const m = String((e && e.message) || e).match(/\b(E[A-Z]{2,}|ENOEXTRACTOR|EINTOSELF|EINVALNAME|EARCHIVE)\b/);
  return m ? m[1] : null;
}
