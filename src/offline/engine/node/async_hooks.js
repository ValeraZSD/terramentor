// AsyncLocalStorage where one request runs at a time (engine/dispatch.js runs
// each to its end before the next). A plain value then follows a request
// through its awaits, and is gone before anything else runs.

export class AsyncLocalStorage {
    #store;
    getStore() { return this.#store; }
    run(store, fn, ...args) {
        const before = this.#store;
        this.#store = store;
        let result;
        try { result = fn(...args); } catch (e) { this.#store = before; throw e; }
        if (typeof result?.then !== 'function') { this.#store = before; return result; }
        return result.finally(() => { this.#store = before; });
    }
    exit(fn, ...args) { return this.run(undefined, fn, ...args); }
    enterWith(store) { this.#store = store; }
    disable() { this.#store = undefined; }
}

export class AsyncResource {
    static bind(fn) { return fn; }
    runInAsyncScope(fn, self, ...args) { return fn.apply(self, args); }
}
