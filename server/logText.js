/**
 * What a log line may say about text the learner's work produced.
 * The server's console is not private: the desktop launcher copies it to a log
 * file (desktop/launcher.js), Docker keeps it, and people attach both to bug
 * reports. A search query comes from a topic's title, so it must not appear
 * there.
 * `textTag` stands in for the text: its length and the first eight hex digits
 * of its SHA-256. Enough to compare lines, not to read the text back.
 */
import { createHash } from 'node:crypto';

export function textTag(text) {
    const s = String(text ?? '');
    return `${s.length} chars #${createHash('sha256').update(s).digest('hex').slice(0, 8)}`;
}
