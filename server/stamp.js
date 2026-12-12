/**
 * A timestamp as milliseconds, from either shape this database writes: the ISO
 * form JS writes (`2026-09-27T19:26:38.584Z`) and SQLite's CURRENT_TIMESTAMP
 * (`2026-09-27 19:26:38`, which is UTC and must not be read as local time).
 * Null for a missing or unreadable value. No imports, so a pure module (the
 * Anki exporter) can read stamps without opening the database.
 */
export function parseStamp(value) {
    if (!value) return null;
    const s = String(value).trim();
    const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s) ? `${s.replace(' ', 'T')}Z` : s;
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? ms : null;
}
