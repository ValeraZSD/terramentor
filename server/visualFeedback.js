import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { dataPaths } from './paths.js';
import { makePrivateDir } from './privateFiles.js';

/**
 * What the learner said was wrong with a drawing, and what came back after.
 *
 * A file, not a table: every other record is the learner's private knowledge,
 * while this one exists so it can leave when the learner decides to send it. One
 * JSONL line per event is readable, appendable and attachable to an issue as it
 * stands, with no exporter. It lives under VAULT_ROOT, so backing up the volume
 * covers it.
 *
 * A record carries the spec drawn, what the person said, and what the model
 * produced when told; two of the three teach nobody. Nothing here is sent
 * anywhere.
 */

// `server/paths.js` is the one answer for where the vault is
// (DB_PATH/VAULT_ROOT, then DATA_DIR). The desktop launcher sets DATA_DIR, so
// reading VAULT_ROOT alone would write into the application folder.
const ROOT = dataPaths().vaultRoot;
const DIR = path.join(ROOT, 'feedback');
const FILE = path.join(DIR, 'visual-feedback.jsonl');

/**
 * Caps: this file grows without bound and one p5 sketch or widget can be tens
 * of kilobytes. A spec over the cap is truncated with a marker, not dropped: a
 * clipped spec still shows what kind of thing went wrong.
 */
const MAX_SPEC = 20000;
const MAX_FEEDBACK = 2000;
/** The writer stops at this size. */
const MAX_FILE_BYTES = 8 * 1024 * 1024;

const clip = (value, max) => {
    const text = typeof value === 'string' ? value : '';
    return text.length > max ? `${text.slice(0, max)}\n…[truncated ${text.length - max} chars]` : text;
};

function ensureDir() {
    if (!fs.existsSync(DIR)) makePrivateDir(DIR); // owner-only, like the rest of the vault
}

/** Where the file is, so the UI can tell the learner what to attach. */
export function visualFeedbackPath() {
    return FILE;
}

/**
 * Write one line. Returns whether it landed: false for a full file or a volume
 * that refuses the write. Never throws: callers sit mid-rebuild, and a log that
 * cannot be written must not take that down.
 */
function append(record) {
    try {
        ensureDir();
        try {
            if (fs.existsSync(FILE) && fs.statSync(FILE).size > MAX_FILE_BYTES) return false;
        } catch { /* a stat failure is not a reason to lose the record */ }
        fs.appendFileSync(FILE, `${JSON.stringify(record)}\n`, 'utf8');
        return true;
    } catch {
        return false;
    }
}

/**
 * Record that a drawing was reported. Returns the id (the client hands it back
 * with the rebuild's outcome), or null when nothing was written.
 */
export function recordVisualFeedback({
    kind, language, spec, feedback, surface, nodeId, messageId, theme, provider, model, appVersion,
}) {
    const id = `vf_${crypto.randomBytes(8).toString('hex')}`;
    const record = {
        id,
        at: new Date().toISOString(),
        kind: String(kind || '').slice(0, 40),
        language: String(language || '').slice(0, 40) || undefined,
        surface: String(surface || 'unknown').slice(0, 40),
        nodeId: Number.isFinite(Number(nodeId)) ? Number(nodeId) : undefined,
        messageId: Number.isFinite(Number(messageId)) ? Number(messageId) : undefined,
        theme: theme ? String(theme).slice(0, 20) : undefined,
        provider: provider ? String(provider).slice(0, 60) : undefined,
        model: model ? String(model).slice(0, 120) : undefined,
        appVersion: appVersion ? String(appVersion).slice(0, 40) : undefined,
        feedback: clip(feedback, MAX_FEEDBACK),
        spec: clip(spec, MAX_SPEC),
    };
    for (const key of Object.keys(record)) if (record[key] === undefined) delete record[key];
    return append(record) ? id : null;
}

/**
 * Attach what the rebuild produced, as its own line rather than by rewriting the
 * first: an append-only file cannot be corrupted by a crash midway. The pair is
 * joined by `id` on read.
 */
export function recordVisualOutcome(id, { revisedSpec, revisedDrawing, error, accepted }) {
    if (!id || typeof id !== 'string' || !/^vf_[0-9a-f]{16}$/.test(id)) return false;
    return append({
        id,
        at: new Date().toISOString(),
        outcome: {
            accepted: accepted === undefined ? undefined : !!accepted,
            error: error ? String(error).slice(0, 500) : undefined,
            revisedSpec: revisedSpec ? clip(revisedSpec, MAX_SPEC) : undefined,
            // A brief-backed block holds words; the drawing is in the cache.
            // Record both, or the record cannot say what the reader was shown.
            revisedDrawing: revisedDrawing ? clip(revisedDrawing, MAX_SPEC) : undefined,
        },
    });
}

/**
 * Summary for the Settings panel: count, size, last report. Deliberately not the
 * contents.
 */
export function visualFeedbackSummary() {
    try {
        if (!fs.existsSync(FILE)) return { count: 0, bytes: 0, path: FILE, lastAt: null };
        const raw = fs.readFileSync(FILE, 'utf8');
        const lines = raw.split('\n').filter(Boolean);
        let count = 0;
        let lastAt = null;
        for (const line of lines) {
            try {
                const entry = JSON.parse(line);
                if (entry.outcome) continue;   // the second half of a pair, not a new report
                count++;
                if (entry.at) lastAt = entry.at;
            } catch { /* a half-written line is skipped, never fatal */ }
        }
        return { count, bytes: Buffer.byteLength(raw, 'utf8'), path: FILE, lastAt };
    } catch {
        return { count: 0, bytes: 0, path: FILE, lastAt: null };
    }
}

/** The whole file, for the download. Empty string when nothing has been reported. */
export function readVisualFeedback() {
    try {
        return fs.existsSync(FILE) ? fs.readFileSync(FILE, 'utf8') : '';
    } catch {
        return '';
    }
}

export function clearVisualFeedback() {
    try {
        if (fs.existsSync(FILE)) fs.unlinkSync(FILE);
        return true;
    } catch {
        return false;
    }
}
