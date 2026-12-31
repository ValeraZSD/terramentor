// server/answerMeasures.js — what one answer measures, by its format.
//
// A verdict says right or wrong; a measure says how: which option was taken,
// how far a number was off, how many swaps an order needs, how many gaps were
// filled right. Computed here from the stored question and the learner's
// response, never taken from a client, and kept on the answer's row
// (`answer_log.measures`, server/answerLog.js). Nothing here decides a
// verdict: the graders do that (server/answerFormats.js).

import { parseNumber, picksKey, readPieces } from './answerFormats.js';
import { markedNumber } from './typedNumber.js';

const text = (v) => (v == null ? '' : String(v));
const norm = (v) => text(v).trim().toLowerCase().replace(/\s+/g, ' ');
const round = (x, digits = 6) => (Number.isFinite(x) ? Number(x.toFixed(digits)) : null);

function list(value) {
    if (Array.isArray(value)) return value;
    try { const v = JSON.parse(text(value)); return Array.isArray(v) ? v : null; } catch { return null; }
}

/** Swaps of neighbours that turn `given` into `key` (Kendall tau distance); null when they hold different items. */
function swapDistance(given, key) {
    if (given.length !== key.length) return null;
    const place = new Map(key.map((k, i) => [norm(k), i]));
    if (place.size !== key.length) return null;
    const at = given.map(g => place.get(norm(g)));
    if (at.some(i => i === undefined) || new Set(at).size !== at.length) return null;
    let swaps = 0;
    for (let i = 0; i < at.length; i++) for (let j = i + 1; j < at.length; j++) if (at[i] > at[j]) swaps++;
    return swaps;
}

const BY_FORMAT = {
    multiple_choice(q, response) {
        const options = Array.isArray(q.options) ? q.options : [];
        return {
            chose: options.findIndex(o => picksKey(options, o, response)),
            key: options.findIndex(o => picksKey(options, q.correct_answer, o)),
        };
    },
    true_false(_q, response) {
        const r = norm(response);
        return { chose: r.startsWith('t') ? 'true' : r.startsWith('f') ? 'false' : null };
    },
    numeric(q, response) {
        const key = parseNumber(text(q.correct_answer));
        const given = markedNumber(response, q.correct_answer, key);
        if (given === null || key === null) return { parsed: false };
        const error = given - key;
        return { error: round(error), relError: key === 0 ? null : round(error / Math.abs(key)) };
    },
    sequence(q, response) {
        const given = list(response);
        const key = list(q.correct_answer);
        if (!given || !key) return { parsed: false };
        const swaps = swapDistance(given, key);
        return {
            swaps,
            maxSwaps: (key.length * (key.length - 1)) / 2,
            inPlace: given.filter((g, i) => norm(g) === norm(key[i])).length,
        };
    },
    assemble(q, response) {
        const given = readPieces(response, { holes: true }) ?? list(response);
        const key = list(q.correct_answer);
        if (!given || !key) return { parsed: false };
        return { partsRight: key.filter((k, i) => given[i] != null && text(given[i]) === text(k)).length, parts: key.length };
    },
    fill_in: (_q, response) => ({ chars: text(response).length }),
    short_answer: (_q, response) => ({ chars: text(response).length }),
    code: (_q, response) => ({ chars: text(response).length }),
};

/** The measures of one answer to `question` (`{}` for a format with none). */
export function measureAnswer(question, response) {
    const measure = question && typeof question === 'object' ? BY_FORMAT[question.type] : null;
    if (!measure) return {};
    try { return measure(question, response); } catch { return {}; }
}
