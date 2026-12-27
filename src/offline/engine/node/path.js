// Names are still put together by a few modules as they load; nothing is read
// or written under them here.

export const sep = '/';
export const join = (...parts) => parts.filter(Boolean).join('/').replace(/\/+/g, '/');
export const resolve = join;
export const dirname = (p) => String(p).replace(/\/[^/]*$/, '') || '/';
export const basename = (p, ext = '') => { const name = String(p).split('/').pop() ?? ''; return ext && name.endsWith(ext) ? name.slice(0, -ext.length) : name; };
export const extname = (p) => /\.[^./]+$/.exec(basename(p))?.[0] ?? '';
export const isAbsolute = (p) => String(p).startsWith('/');
export const relative = (_, to) => to;
export const normalize = (p) => p;
export default { sep, join, resolve, dirname, basename, extname, isAbsolute, relative, normalize };
