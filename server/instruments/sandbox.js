// server/instruments/sandbox.js — where an instrument's code runs.
//
// QuickJS-ng compiled to WebAssembly: a JavaScript engine with no file system,
// no network and no host objects unless they are handed in, and nothing is.
// Every call gets a fresh runtime and context, so no state survives from one
// item to the next; a memory ceiling, a stack ceiling and a deadline; a seeded
// `rng` and a capped `log`, both written in JavaScript inside the context. The
// clock, Math.random and the other sources of nondeterminism are removed, so
// an instrument that reaches for them fails with a sentence saying what to
// use instead. Results leave as JSON text, capped in size inside the context.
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
    ${sfc32.toString()}
    const next = sfc32(${seed.map((n) => n >>> 0).join(', ')});
    const whole = (n) => typeof n === 'number' && Number.isInteger(n);
    const rng = function rng() { return next(); };
    rng.int = (min, max) => {
        if (!whole(min) || !whole(max) || max < min) throw new RangeError('rng.int(min, max) takes two whole numbers with min <= max');
        return min + Math.floor(next() * (max - min + 1));
    };
    rng.pick = (list) => {
        if (!Array.isArray(list) || !list.length) throw new RangeError('rng.pick(list) takes a non-empty array');
        return list[Math.floor(next() * list.length)];
    };
    rng.shuffle = (list) => {
        if (!Array.isArray(list)) throw new RangeError('rng.shuffle(list) takes an array');
        const a = list.slice();
        for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); const t = a[i]; a[i] = a[j]; a[j] = t; }
        return a;
    };
    Object.freeze(rng);
    const logs = [];
    const show = (v) => { if (typeof v === 'string') return v; try { return JSON.stringify(v); } catch (e) { return String(v); } };
    const log = (...parts) => { if (logs.length < ${CALL_LIMITS.logLines}) logs.push(parts.map(show).join(' ').slice(0, ${CALL_LIMITS.logChars})); };
    const gone = (name, why) => ({ get() { throw new Error(name + ' is not available in an instrument: ' + why); }, configurable: false });
    Object.defineProperty(Math, 'random', gone('Math.random', 'use the rng argument, so the same seed makes the same item'));
    Object.defineProperty(globalThis, 'Date', gone('Date', 'an instrument has no clock, so the same seed makes the same item'));
    Object.defineProperty(globalThis, 'performance', gone('performance', 'an instrument has no clock'));
    Object.defineProperty(globalThis, 'Intl', gone('Intl', 'format numbers and text in your own code'));
    for (const g of ['WeakRef', 'FinalizationRegistry', 'queueMicrotask', 'setTimeout', 'setInterval', 'clearTimeout',
        'clearInterval', 'WebAssembly', 'os', 'std', 'gc', 'print', 'console', 'navigator', 'SharedArrayBuffer', 'Atomics',
        'scriptArgs', 'bjson']) {
        try { delete globalThis[g]; } catch (e) { /* not there */ }
    }
    const stringify = JSON.stringify;
    const parse = JSON.parse;
    const thenable = (v) => v !== null && (typeof v === 'object' || typeof v === 'function') && typeof v.then === 'function';
    const fixed = (value) => ({ value, writable: false, enumerable: false, configurable: false });
    Object.defineProperty(globalThis, 'log', fixed(log));
    Object.defineProperty(globalThis, '__run', fixed((fn, argText, withRng) => {
        const args = parse(argText);
        if (withRng) args.push(rng);
        let value = fn(...args);
        if (thenable(value)) value = { __promise: true };
        const out = stringify({ value: value === undefined ? null : value, logs });
        if (out.length > ${CALL_LIMITS.resultBytes}) throw new Error('${SIZE_MARK}');
        return out;
    }));
    Object.defineProperty(globalThis, '__logs', fixed(() => stringify(logs)));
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

function describe(vm, handle) {
    let raw;
    try { raw = vm.dump(handle); } catch { raw = null; }
    if (raw && typeof raw === 'object') {
        const name = typeof raw.name === 'string' ? raw.name : 'Error';
        const message = typeof raw.message === 'string' ? raw.message : '';
        return { name, message, text: message ? `${name}: ${message}` : name };
    }
    const text = raw === null || raw === undefined ? 'an unknown error' : `a thrown ${typeof raw} (${String(raw).slice(0, 80)})`;
    return { name: 'Thrown', message: text, text };
}

function classify(err, { timedOut }) {
    const { name, message, text } = err;
    if (timedOut || /interrupted/i.test(message)) {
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
            logs = JSON.parse(vm.getString(keep(r.value)));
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
        const parsed = JSON.parse(text);
        logs = parsed.logs;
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
