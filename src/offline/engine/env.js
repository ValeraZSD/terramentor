// What the server's code takes from Node without importing it. Put in front of
// every module of the phone's engine by its build (tools/lib/studyEngine.mjs).

/** No environment: every `process.env.X` is unset, so each setting has its built-in value. */
export const process = { env: {}, platform: 'phone', arch: '', pid: 0, argv: [], versions: {}, version: '', cwd: () => '/', on() { }, once() { }, off() { }, emitWarning() { }, memoryUsage: () => ({ rss: 0, heapUsed: 0 }), hrtime: { bigint: () => BigInt(Math.round(performance.now() * 1e6)) }, nextTick: (fn, ...args) => queueMicrotask(() => fn(...args)) };

const HEX = '0123456789abcdef';
const bytesOf = (text, encoding = 'utf8') => {
    if (encoding === 'hex') return Uint8Array.from(text.match(/../g) ?? [], (h) => parseInt(h, 16));
    if (encoding === 'base64') return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
    return new TextEncoder().encode(text);
};
/** The part of Node's Buffer that hashing and size counts use. */
export class Buffer extends Uint8Array {
    static from(from, encoding) {
        const bytes = typeof from === 'string' ? bytesOf(from, encoding) : from instanceof ArrayBuffer ? new Uint8Array(from) : from;
        const out = new Buffer(bytes.length);
        out.set(bytes);
        return out;
    }
    static concat(list) {
        const out = new Buffer(list.reduce((n, b) => n + b.length, 0));
        let at = 0;
        for (const b of list) { out.set(b, at); at += b.length; }
        return out;
    }
    static isBuffer(v) { return v instanceof Uint8Array; }
    static byteLength(v) { return typeof v === 'string' ? new TextEncoder().encode(v).length : v.byteLength; }
    toString(encoding = 'utf8') {
        if (encoding === 'hex') { let s = ''; for (const b of this) s += HEX[b >> 4] + HEX[b & 15]; return s; }
        if (encoding === 'base64') { let s = ''; for (const b of this) s += String.fromCharCode(b); return btoa(s); }
        return new TextDecoder().decode(this);
    }
}

// Node's timers are objects with `unref`; a browser's are numbers. What repeats
// is upkeep of a server that runs for days, and never fires here.
const timer = (id) => ({ id, unref() { return this; }, ref() { return this; }, hasRef: () => false, refresh() { return this; } });
const page = globalThis;
export const setTimeout = (fn, ms, ...args) => timer(page.setTimeout(fn, ms, ...args));
export const clearTimeout = (t) => page.clearTimeout(t?.id ?? t);
export const setInterval = () => timer(null);
export const clearInterval = () => { };
export const setImmediate = (fn, ...args) => timer(page.setTimeout(fn, 0, ...args));
export const clearImmediate = clearTimeout;
