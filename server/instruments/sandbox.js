// server/instruments/sandbox.js — where an instrument's code runs.
//
// QuickJS-ng compiled to WebAssembly: a JavaScript engine with no file system,
// no network and no host objects unless they are handed in, and nothing is.
// Every call gets a fresh runtime and context, so no state survives from one
// item to the next; a memory ceiling, a stack ceiling and a deadline; a seeded
// `rng` and a capped `log`, both written in JavaScript inside the context. The
// clock, Math.random and the other sources of nondeterminism are removed, so
// an instrument that reaches for them fails with a sentence saying what to
// use instead. Results leave as JSON text, capped in size inside the context
// and again, in UTF-8 bytes, on the host.
//
// The instrument's module runs before its function is called, so by then it
// may have rewritten any built-in (Array.prototype.push, JSON.stringify,
// String.prototype.slice). The prelude takes its own references to what it
// needs first and builds the log and the result envelope from those and from
// string concatenation, so a rewritten built-in can change only the value the
// instrument returns, never the log cap or the envelope's shape.
//
// Memory is a fixed WebAssembly memory that cannot grow, as in the browser code
// runner (src/runner/worker.ts): QuickJS's own limit in this build stops one
// large allocation but does not add up many small ones (measured: forty
// thousand 1 KB strings passed an 8 MB limit), so the engine's whole memory is
// the ceiling. The deadline is polled by QuickJS every few thousand
// operations; a loop of slow built-in calls can outlast it, and then the
// child's own wall clock stops the run (runner.js), which fails the
// instrument.
//
// This runs inside the instrument child process (checkProcess.js); the
// sandbox is the first wall, the process with its own heap and timer the
// second.

import { newQuickJSWASMModuleFromVariant, newVariant } from 'quickjs-emscripten-core';
import baseVariant from '@jitl/quickjs-ng-wasmfile-release-sync';
import { sfc32 } from './rng.js';

export const CALL_LIMITS = Object.freeze({
    ms: 500,
    // The engine's whole memory, shared by the calls one after another.
    engineBytes: 64 * 1024 * 1024,
    // One allocation, and what the call is told it may use.
    memoryBytes: 32 * 1024 * 1024,
    // Below the stack the engine's frames take on the host: at 512 KB a
    // runaway recursion overflowed the host stack before QuickJS caught it.
    stackBytes: 256 * 1024,
    resultBytes: 256 * 1024,
    logLines: 20,
    logChars: 200,
});

const WASM_PAGE = 64 * 1024;

const SIZE_MARK = 'instrument-result-too-large';

// Run once in each fresh context, before the instrument's module.
function prelude(seed) {
    return `(() => {
    'use strict';
    const apply = Reflect.apply;
    const defineProperty = Object.defineProperty;
    const freeze = Object.freeze;
    const stringify = JSON.stringify;
    const parse = JSON.parse;
    const toText = String;
    const slice = String.prototype.slice;
    const floor = Math.floor;
    const isArray = Array.isArray;
    const Err = Error;
    // Descriptors without a prototype: a get or value planted on
    // Object.prototype would otherwise be read as part of each one.
    const field = (value) => ({ __proto__: null, value, writable: true, enumerable: true, configurable: true });
    ${sfc32.toString()}
    const next = sfc32(${seed.map((n) => n >>> 0).join(', ')});
    const whole = (n) => typeof n === 'number' && Number.isInteger(n);
    const rng = function rng() { return next(); };
    rng.int = (min, max) => {
        if (!whole(min) || !whole(max) || max < min) throw new RangeError('rng.int(min, max) takes two whole numbers with min <= max');
        return min + floor(next() * (max - min + 1));
    };
    rng.pick = (list) => {
        if (!isArray(list) || !list.length) throw new RangeError('rng.pick(list) takes a non-empty array');
        return list[floor(next() * list.length)];
    };
    rng.shuffle = (list) => {
        if (!isArray(list)) throw new RangeError('rng.shuffle(list) takes an array');
        const a = [];
        for (let i = 0; i < list.length; i++) defineProperty(a, i, field(list[i]));
        for (let i = a.length - 1; i > 0; i--) { const j = floor(next() * (i + 1)); const t = a[i]; a[i] = a[j]; a[j] = t; }
        return a;
    };
    freeze(rng);
    // The log as JSON text, one quoted line at a time: never an array the
    // instrument's code could reach or a method it could have replaced.
    let logLines = 0;
    let logText = '';
    const cut = (s) => (s.length > ${CALL_LIMITS.logChars} ? apply(slice, s, [0, ${CALL_LIMITS.logChars}]) : s);
    const show = (v) => {
        if (typeof v === 'string') return cut(v);
        let s;
        try { s = stringify(v); } catch (e) { s = undefined; }
        if (typeof s !== 'string') { try { s = toText(v); } catch (e) { s = '?'; } }
        return typeof s === 'string' ? cut(s) : '?';
    };
    const log = (...parts) => {
        if (logLines >= ${CALL_LIMITS.logLines}) return;
        // The line is counted before its parts are shown: showing one may run
        // the instrument's toJSON, which may log again.
        logLines = logLines + 1;
        let line = '';
        for (let i = 0; i < parts.length && line.length < ${CALL_LIMITS.logChars}; i++) line = line + (i ? ' ' : '') + show(parts[i]);
        logText = logText + (logText.length ? ',' : '') + stringify(cut(line));
    };
    const gone = (name, why) => ({ __proto__: null, get() { throw new Err(name + ' is not available in an instrument: ' + why); }, configurable: false });
    defineProperty(Math, 'random', gone('Math.random', 'use the rng argument, so the same seed makes the same item'));
    defineProperty(globalThis, 'Date', gone('Date', 'an instrument has no clock, so the same seed makes the same item'));
    defineProperty(globalThis, 'performance', gone('performance', 'an instrument has no clock'));
    defineProperty(globalThis, 'Intl', gone('Intl', 'format numbers and text in your own code'));
    for (const g of ['WeakRef', 'FinalizationRegistry', 'queueMicrotask', 'setTimeout', 'setInterval', 'clearTimeout',
        'clearInterval', 'WebAssembly', 'os', 'std', 'gc', 'print', 'console', 'navigator', 'SharedArrayBuffer', 'Atomics',
        'scriptArgs', 'bjson']) {
        try { delete globalThis[g]; } catch (e) { /* not there */ }
    }
    const thenable = (v) => v !== null && (typeof v === 'object' || typeof v === 'function') && typeof v.then === 'function';
    const fixed = (value) => ({ __proto__: null, value, writable: false, enumerable: false, configurable: false });
    defineProperty(globalThis, 'log', fixed(log));
    defineProperty(globalThis, '__run', fixed((fn, argText, withRng) => {
        const args = parse(argText);
        if (withRng) defineProperty(args, args.length, field(rng));
        const value = apply(fn, undefined, args);
        // A promise is reported as written here, never through a toJSON the
        // instrument may have planted.
        let json = thenable(value) ? '{"__promise":true}' : value === undefined ? 'null' : stringify(value);
        if (typeof json !== 'string') json = 'null';
        if (json.length > ${CALL_LIMITS.resultBytes}) throw new Err('${SIZE_MARK}');
        return '{"value":' + json + ',"logs":[' + logText + ']}';
    }));
    defineProperty(globalThis, '__logs', fixed(() => '[' + logText + ']'));
})();`;
}

let enginePromise = null;

function newEngine() {
    const pages = CALL_LIMITS.engineBytes / WASM_PAGE;
    const wasmMemory = new WebAssembly.Memory({ initial: pages, maximum: pages });
    return newQuickJSWASMModuleFromVariant(newVariant(baseVariant, { wasmMemory }));
}

/**
 * Load the engine (once per process, again after an engine fault) and return
 * `{ call }`.
 */
export async function loadSandbox() {
    enginePromise ??= newEngine();
    let engine = await enginePromise;
    return {
        call(code, exportName, args, seed, opts) {
            const result = call(engine, code, exportName, args, seed, opts);
            if (result.engineFault) {
                // The engine aborted (a host stack overflow, a failed
                // assertion): it refuses every later call, so the next one
                // gets a new engine with new memory.
                enginePromise = null;
                engine = null;
                delete result.engineFault;
            }
            return result;
        },
        async ready() {
            if (!engine) { enginePromise ??= newEngine(); engine = await enginePromise; }
        },
    };
}

// What a thrown value says, read without copying it whole into the host: a
// thrown array or object may be megabytes, and its name and message are all
// a finding needs.
const DESCRIBE_CHARS = 300;

function shortString(vm, handle) {
    if (vm.typeof(handle) !== 'string') return null;
    const n = vm.getLength(handle) ?? 0;
    if (n > DESCRIBE_CHARS * 4) return `(a text ${n} characters long)`;
    const s = vm.getString(handle);
    return s.length > DESCRIBE_CHARS ? `${s.slice(0, DESCRIBE_CHARS)}...` : s;
}

function describe(vm, handle) {
    const type = vm.typeof(handle);
    if (type === 'object') {
        const read = (key) => {
            let h = null;
            try {
                h = vm.getProp(handle, key);
                return shortString(vm, h);
            } catch {
                return null;
            } finally {
                try { if (h?.alive) h.dispose(); } catch { /* gone */ }
            }
        };
        const name = read('name');
        const message = read('message');
        if (name !== null || message !== null) {
            const n = name ?? 'Error';
            return { name: n, message: message ?? '', text: message ? `${n}: ${message}` : n };
        }
        return { name: 'Thrown', message: 'a thrown object', text: 'a thrown object' };
    }
    let shown = '';
    try {
        if (type === 'string') shown = shortString(vm, handle) ?? '';
        else if (type === 'number') shown = String(vm.getNumber(handle));
    } catch { shown = ''; }
    const text = type === 'undefined' ? 'an unknown error' : `a thrown ${type}${shown ? ` (${shown.slice(0, 80)})` : ''}`;
    return { name: 'Thrown', message: text, text };
}

function classify(err, { timedOut }) {
    const { name, message, text } = err;
    // Only the host's own flag: an instrument may throw "interrupted" itself.
    if (timedOut) {
        return { kind: 'limit', limit: 'time', message: `The call took longer than ${CALL_LIMITS.ms} ms and was stopped.` };
    }
    if (/out of memory/i.test(message) || /out of memory/i.test(name)) {
        return { kind: 'limit', limit: 'memory', message: `The call ran out of memory (an instrument has ${CALL_LIMITS.memoryBytes / 1024 / 1024} MB) and was stopped.` };
    }
    if (message === SIZE_MARK) {
        return { kind: 'limit', limit: 'size', message: `The result is larger than ${CALL_LIMITS.resultBytes / 1024} KB.` };
    }
    if (/stack overflow|call stack size/i.test(message)) {
        return { kind: 'limit', limit: 'stack', message: 'The call recursed too deep (stack overflow) and was stopped.' };
    }
    if (/is not available in an instrument/.test(message)) return { kind: 'sandbox', message };
    if (name === 'SyntaxError') return { kind: 'sandbox', message: text };
    return { kind: 'throw', message: text };
}

/**
 * Evaluate `code` as a module in a fresh context and call its export
 * `exportName` with `args` (JSON values), plus the seeded rng when `withRng`.
 * Returns `{ ok: true, value, logs, ms }` or `{ ok: false, error: { kind,
 * message, limit? }, logs, ms }`; `kind` is `sandbox`, `export`, `limit` or
 * `throw`.
 */
function call(engine, code, exportName, args, seed, opts = {}) {
    if (!engine) throw new Error('the sandbox engine is being replaced; await ready() before the next call');
    const started = Date.now();
    let result;
    let fault = false;
    try {
        result = run(engine, code, exportName, args, seed, opts, started);
    } catch (err) {
        // The engine itself failed (the host stack overflowed under it, or it
        // aborted); its state is unknown, so it is replaced.
        fault = true;
        const stack = /call stack|stack overflow/i.test(String(err?.message));
        result = {
            ok: false,
            error: stack
                ? { kind: 'limit', limit: 'stack', message: 'The call recursed too deep (stack overflow) and was stopped.' }
                : { kind: 'limit', limit: 'engine', message: 'The call broke the sandbox engine and was stopped.' },
            logs: [],
            ms: Date.now() - started,
        };
    }
    if (result.disposeFailed || fault) result.engineFault = true;
    delete result.disposeFailed;
    return result;
}

function run(engine, code, exportName, args, seed, { withRng = exportName !== 'measure' }, started) {
    const deadline = started + CALL_LIMITS.ms;
    let timedOut = false;
    const rt = engine.newRuntime();
    rt.setMemoryLimit(CALL_LIMITS.memoryBytes);
    rt.setMaxStackSize(CALL_LIMITS.stackBytes);
    rt.setInterruptHandler(() => {
        if (Date.now() > deadline) timedOut = true;
        return timedOut;
    });
    rt.setModuleLoader((name) => ({ error: new Error(`An instrument cannot import other modules ("${String(name).slice(0, 40)}"); put everything it needs in this one file.`) }));
    const vm = rt.newContext();
    const handles = [];
    const keep = (h) => { handles.push(h); return h; };
    let logs = [];
    let out = null;
    const done = (result) => { out = { ...result, logs, ms: Date.now() - started }; return out; };
    const readLogs = () => {
        try {
            const fn = keep(vm.getProp(vm.global, '__logs'));
            const r = vm.callFunction(fn, vm.undefined);
            if (r.error) { r.error.dispose(); return; }
            const text = vm.getString(keep(r.value));
            const list = Buffer.byteLength(text, 'utf8') <= 64 * 1024 ? JSON.parse(text) : null;
            if (Array.isArray(list) && list.every((l) => typeof l === 'string')) logs = list;
        } catch { /* the context is out of memory; no logs */ }
    };
    try {
        const pre = vm.evalCode(prelude(seed), 'prelude.js', { type: 'global' });
        if (pre.error) {
            const e = describe(vm, keep(pre.error));
            throw new Error(`the instrument prelude failed: ${e.text}`);
        }
        keep(pre.value);
        const mod = vm.evalCode(String(code), 'instrument.js', { type: 'module' });
        if (mod.error) {
            const e = describe(vm, keep(mod.error));
            if (/cannot import/.test(e.message)) return done({ ok: false, error: { kind: 'sandbox', message: e.message } });
            return done({ ok: false, error: classify(e, { timedOut }) });
        }
        const ns = keep(mod.value);
        const fn = keep(vm.getProp(ns, exportName));
        if (vm.typeof(fn) !== 'function') {
            return done({ ok: false, error: { kind: 'export', message: `The module must export a function named ${exportName}.` } });
        }
        const runner = keep(vm.getProp(vm.global, '__run'));
        const argText = keep(vm.newString(JSON.stringify(args)));
        const res = vm.callFunction(runner, vm.undefined, fn, argText, withRng ? vm.true : vm.false);
        if (res.error) {
            const e = describe(vm, keep(res.error));
            const error = classify(e, { timedOut });
            if (error.limit !== 'memory') readLogs();
            return done({ ok: false, error });
        }
        const text = vm.getString(keep(res.value));
        if (Buffer.byteLength(text, 'utf8') > CALL_LIMITS.resultBytes + 64 * 1024) {
            readLogs();
            return done({ ok: false, error: classify({ name: 'Error', message: SIZE_MARK, text: SIZE_MARK }, { timedOut: false }) });
        }
        let parsed = null;
        try { parsed = JSON.parse(text); } catch { /* checked below */ }
        const plain = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) && Object.hasOwn(parsed, 'value')
            && Array.isArray(parsed.logs) && parsed.logs.every((l) => typeof l === 'string');
        if (!plain) return done({ ok: false, error: { kind: 'sandbox', message: 'The call returned a result the sandbox could not read.' } });
        logs = parsed.logs;
        const valueBytes = Buffer.byteLength(JSON.stringify(parsed.value) ?? '', 'utf8');
        if (valueBytes > CALL_LIMITS.resultBytes) return done({ ok: false, error: classify({ name: 'Error', message: SIZE_MARK, text: SIZE_MARK }, { timedOut: false }) });
        return done({ ok: true, value: parsed.value });
    } finally {
        for (const h of handles.reverse()) { try { if (h.alive) h.dispose(); } catch { /* already gone */ } }
        try {
            vm.dispose();
            rt.dispose();
        } catch {
            // A value the engine could not free: the engine is no longer
            // trustworthy, and the caller replaces it.
            if (out) out.disposeFailed = true;
        }
    }
}
