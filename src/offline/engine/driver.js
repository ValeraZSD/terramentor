// better-sqlite3's calls over SQLite's own WebAssembly build, so that the
// server's study code runs in a page's Worker as it is. In memory only: what
// has to last is kept by the page (src/offline/courses.ts).
//
// It takes and refuses what better-sqlite3 does, because the server relies on
// it: a missing parameter, one too many, a boolean, two statements in one and
// reading from a write are refused; `undefined` is NULL, and a number is
// SQLite's REAL, whole or not.
//
// A compiled statement is kept by its text and lent out while it runs. Routes
// prepare as they go and better-sqlite3 frees what is no longer referenced;
// here nothing would, and a loop may run the text it is iterating over.

const KEPT = 400;
const COMMENTS = /--.*|\/\*[\s\S]*?\*\//g;

export function driverOf(sqlite3) {
    const { capi, wasm } = sqlite3;

    const own = (e) => {
        if (e && typeof e.resultCode === 'number') {
            e.code = capi.sqlite3_js_rc_str(e.resultCode) ?? 'SQLITE_ERROR';
            e.message = e.message.replace(/^SQLITE_\w+: sqlite3 result code \d+: /, '');
        }
        return e;
    };
    /** Past 2^53 a whole number comes here as a bigint, which JSON refuses. */
    const plain = (v) => (typeof v === 'bigint' ? Number(v) : v);
    const bindable = (v) => {
        if (typeof v === 'boolean' || typeof v === 'function' || typeof v === 'symbol' || (v !== null && typeof v === 'object' && !(v instanceof Uint8Array))) {
            throw new TypeError('SQLite3 can only bind numbers, strings, bigints, buffers, and null');
        }
        return v;
    };

    class Statement {
        constructor(db, source) {
            this.database = db;
            this.source = source;
            this.plucks = false;
            this.asArray = false;
            this.bound = null;
            const c = db.borrow(source);
            this.reader = c.names.length > 0;
            db.giveBack(c);
        }

        pluck(on = true) { this.plucks = on; if (on) this.asArray = false; return this; }
        raw(on = true) { this.asArray = on; if (on) this.plucks = false; return this; }
        bind(...args) { this.bound = args; return this; }
        columns() { const c = this.database.borrow(this.source); this.database.giveBack(c); return c.names.map(name => ({ name })); }

        start(args) {
            const given = this.bound ?? args;
            const positional = [];
            let named = null;
            for (const a of given) {
                if (Array.isArray(a)) positional.push(...a);
                else if (a && typeof a === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(a))) named = a;
                else positional.push(a);
            }
            const c = this.database.borrow(this.source);
            try {
                let next = 0;
                c.params.forEach((name, i) => {
                    let v;
                    if (name) {
                        if (!named || !(name in named)) throw new RangeError(`Missing named parameter "${name}"`);
                        v = named[name];
                    } else {
                        if (next >= positional.length) throw new RangeError('Too few parameter values were provided');
                        v = positional[next++];
                    }
                    if (typeof v === 'number') capi.sqlite3_bind_double(c.st.pointer, i + 1, v);
                    else c.st.bind(i + 1, bindable(v));
                });
                if (next < positional.length) throw new RangeError('Too many parameter values were provided');
            } catch (e) {
                this.database.giveBack(c);
                throw own(e);
            }
            return c;
        }

        mustReturn() {
            if (!this.reader) throw new TypeError('This statement does not return data. Use run() instead');
        }

        row(c) {
            const values = c.st.get([]).map(plain);
            if (this.plucks) return values[0];
            if (this.asArray) return values;
            const row = {};
            for (let i = 0; i < values.length; i++) row[c.names[i]] = values[i];
            return row;
        }

        get(...args) {
            this.mustReturn();
            const c = this.start(args);
            try { return c.st.step() ? this.row(c) : undefined; } catch (e) { throw own(e); } finally { this.database.giveBack(c); }
        }

        all(...args) {
            this.mustReturn();
            const c = this.start(args);
            const rows = [];
            try { while (c.st.step()) rows.push(this.row(c)); } catch (e) { throw own(e); } finally { this.database.giveBack(c); }
            return rows;
        }

        *iterate(...args) {
            this.mustReturn();
            const c = this.start(args);
            try { while (c.st.step()) yield this.row(c); } catch (e) { throw own(e); } finally { this.database.giveBack(c); }
        }

        run(...args) {
            const c = this.start(args);
            const p = this.database.handle.pointer;
            const before = capi.sqlite3_total_changes(p);
            try { while (c.st.step()); } catch (e) { throw own(e); } finally { this.database.giveBack(c); }
            return {
                changes: capi.sqlite3_total_changes(p) === before ? 0 : capi.sqlite3_changes(p),
                lastInsertRowid: Number(capi.sqlite3_last_insert_rowid(p)),
            };
        }
    }

    return class Database {
        /** `bytes`: a database as `serialize` gave it, to go on with. */
        constructor(bytes) {
            this.handle = new sqlite3.oo1.DB(':memory:', 'c');
            if (bytes) {
                const { SQLITE_DESERIALIZE_FREEONCLOSE: OURS, SQLITE_DESERIALIZE_RESIZEABLE: GROWS } = capi;
                this.handle.checkRc(capi.sqlite3_deserialize(this.handle.pointer, 'main', wasm.allocFromTypedArray(bytes), bytes.byteLength, bytes.byteLength, OURS | GROWS));
            }
            capi.sqlite3_extended_result_codes(this.handle.pointer, 1);
            // better-sqlite3 starts with both, SQLite's own build without.
            this.handle.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000');
            this.name = ':memory:';
            this.open = true;
            this.depth = 0;
            /** Compiled statements not running now, by text, the longest unused first. */
            this.idle = new Map();
            this.idleCount = 0;
        }

        borrow(source) {
            const ready = this.idle.get(source);
            if (ready) {
                const c = ready.pop();
                this.idleCount--;
                if (!ready.length) this.idle.delete(source);
                return c;
            }
            try {
                const st = this.handle.prepare(source);
                // SQLite compiles the first and says nothing of the rest.
                if (/[^\s;]/.test(source.slice(capi.sqlite3_sql(st.pointer).length).replace(COMMENTS, ''))) {
                    st.finalize();
                    throw new RangeError('The supplied SQL string contains more than one statement');
                }
                const params = [];
                for (let i = 1; i <= st.parameterCount; i++) {
                    const name = capi.sqlite3_bind_parameter_name(st.pointer, i);
                    params.push(name && name[0] !== '?' ? name.slice(1) : null);
                }
                return { source, st, params, names: st.columnCount ? st.getColumnNames([]) : [] };
            } catch (e) { throw own(e); }
        }

        giveBack(c) {
            // `reset` throws again what the last step threw.
            try { c.st.reset(); } catch { /* told already */ }
            c.st.clearBindings();
            const ready = this.idle.get(c.source);
            if (ready) { ready.push(c); this.idle.delete(c.source); this.idle.set(c.source, ready); } else this.idle.set(c.source, [c]);
            if (++this.idleCount <= KEPT) return;
            const [oldest, list] = this.idle.entries().next().value;
            list.shift().st.finalize();
            this.idleCount--;
            if (!list.length) this.idle.delete(oldest);
        }

        get inTransaction() { return !capi.sqlite3_get_autocommit(this.handle.pointer); }
        prepare(source) { return new Statement(this, source); }
        exec(sql) { try { this.handle.exec(sql); } catch (e) { throw own(e); } return this; }

        pragma(text, { simple = false } = {}) {
            const s = this.prepare(`PRAGMA ${text}`);
            if (!s.reader) { s.run(); return simple ? undefined : []; }
            const rows = s.all();
            return simple ? Object.values(rows[0] ?? {})[0] : rows;
        }

        function(name, options, fn) {
            if (typeof options === 'function') { fn = options; options = {}; }
            this.handle.createFunction({
                name,
                arity: options.varargs ? -1 : fn.length,
                deterministic: !!options.deterministic,
                xFunc: (context, ...args) => {
                    const value = fn(...args.map(plain)) ?? null;
                    if (typeof value !== 'number') return value;
                    capi.sqlite3_result_double(context, value);
                },
            });
            return this;
        }

        transaction(fn) {
            const db = this;
            const of = (begin) => function (...args) {
                const inner = db.inTransaction;
                const name = `t${db.depth++}`;
                db.exec(inner ? `SAVEPOINT ${name}` : begin);
                try {
                    const result = fn.apply(this, args);
                    if (result && typeof result.then === 'function') throw new TypeError('Transaction function cannot return a promise');
                    db.exec(inner ? `RELEASE ${name}` : 'COMMIT');
                    return result;
                } catch (e) {
                    if (db.inTransaction) db.exec(inner ? `ROLLBACK TO ${name}; RELEASE ${name}` : 'ROLLBACK');
                    throw e;
                } finally {
                    db.depth--;
                }
            };
            const run = of('BEGIN');
            return Object.assign(run, { default: run, deferred: of('BEGIN DEFERRED'), immediate: of('BEGIN IMMEDIATE'), exclusive: of('BEGIN EXCLUSIVE') });
        }

        /** The whole database as one file. */
        serialize() { return capi.sqlite3_js_db_export(this.handle.pointer); }

        close() {
            for (const list of this.idle.values()) for (const c of list) c.st.finalize();
            this.idle.clear();
            this.handle.close();
            this.open = false;
        }
    };
}
