// Prepared statements and settings rows, for the modules that run SQL.
//
// `db` is read when a function runs, never when a module loads: a module
// that database.js imports (directly or not) loads before `db` exists.
import db from './database.js';

/**
 * A statement cache for one module: `stmt(sql)` prepares `sql` on its first
 * use and returns the same statement after. Each module keeps its own, because
 * `.pluck()` and `.raw()` change the statement they are called on.
 */
export function statementCache() {
    const statements = new Map();
    return (sql) => {
        let s = statements.get(sql);
        if (!s) { s = db.prepare(sql); statements.set(sql, s); }
        return s;
    };
}

/** `sql` prepared on the first call of the returned function, then reused. */
export function lazyStatement(sql) {
    let stmt;
    return () => (stmt ??= db.prepare(sql));
}

/**
 * A settings row's value, or null when the row is missing or cannot be read:
 * a busy or locked database reads as unset, so a background caller never throws.
 */
export function readSetting(key) {
    try {
        return db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? null;
    } catch {
        return null;
    }
}

/** Write a settings row, replacing any value it had. */
export const writeSetting = (key, value) =>
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
