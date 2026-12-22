// server/answerTime.js — when an answer was given, for one that arrives later.
//
// A page with no connection keeps its answers and sends each one later, as the
// request it would have been. `X-Answer` on such a request is one JSON value:
//
//   id       the kept entry's own id: the same answer sent twice counts once
//   at       the page's clock when the answer was given
//   sent     the page's clock as this request left
//   contact  the server's clock when the page last heard from it, before `at`
//   offset   server clock minus page clock at that contact
//   node     [id, uuid] of the topic answered, `card` the same for a card
//
// Everything that records an answer dates its rows with `answerMs()` or one of
// its two written forms: the given time inside such a request, now anywhere
// else. Only what the learner did is dated so. When a row was written (an
// `updated_at`, an attempt id) stays the server's now, and so does "today" in
// a reply (server/studyDay.js).
//
// `LATE_ANSWERS` lists the requests this holds for. Each of them knows an
// answer it has had before, so one sent twice counts once. The header means
// nothing on any other request, which runs now and says nothing about it.
//
// The reply carries `X-Answer-Outcome`:
//
//   recorded  the answer is in the library, by this send or an earlier one of
//             the same entry. The page forgets an answer on this word alone: a
//             200 is not enough, an unreadable photo is a 200 and so is a
//             hotel's sign-in page.
//   refused   as sent it never will be: its topic is gone, its text is not an
//             answer. The learner is shown it; sending it again by itself is
//             no use.
//   open      not yet: the model is off, or something failed. Send it again.
//
// A reply without the word (the password check, a body that did not arrive
// whole, another program at this address) says nothing either way: keep it.
//
// No database here: server/studyDay.js and server/mastery.js both read it.

import { AsyncLocalStorage } from 'node:async_hooks';
import { keyed } from './clientError.js';

export const ANSWER_HEADER = 'X-Answer';
export const ANSWER_OUTCOME_HEADER = 'X-Answer-Outcome';
/** An attempt's or a kept entry's id. */
export const ANSWER_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** No answer is dated earlier than this before it arrives: past it a clock is wrong, not a learner patient. */
export const OLDEST_ANSWER_MS = 400 * 86_400_000;
/** What a page may send late, under /api. A new line here needs its row in section 4 of tools/answer-time-gates.mjs. */
export const LATE_ANSWERS = [
    ['POST', /^\/feed\/consume$/],
    ['POST', /^\/feed\/nodes\/\d+\/pre-questions$/],
    ['POST', /^\/feed\/lessons\/\d+\/explain$/],
    ['POST', /^\/nodes\/\d+\/mastery\/drill$/],
    ['POST', /^\/projects\/\d+\/mastery\/mastery-check$/],
    ['POST', /^\/answer-log\/widget$/],
    ['POST', /^\/paper\/\d+\/(self-)?grade$/],
    ['POST', /^\/study-time$/],
    ['PUT', /^\/nodes\/\d+$/],
    ['PUT', /^\/ai\/flashcards\/\d+$/],
    ['POST', /^\/item-reports$/],
];
/** What `/api/build` calls the list above: a page from another build asks before it relies on it. Up by one when it grows. */
export const LATE_ANSWERS_VERSION = 2;
/** A route's own refusal. Anything else (a lock, a limit, a failure) says nothing about the answer. */
const REFUSALS = new Set([400, 404, 409, 413, 422]);

/**
 * The server's time an answer was given, from the page's two clock readings.
 *
 * `now - (sent - at)` asks only that the page's clock was not changed between
 * the answer and this request; however wrong it is, it is right about how long
 * ago that was. Where that lands outside what is possible (after now, or before
 * the last contact), the clock was changed in between, and `at + offset`, the
 * page's clock as it stood at the last contact, is right instead. When neither
 * fits, the nearest possible time. A contact later than now was read off a
 * server clock that has been put right since, so nothing from it is used.
 *
 * Order is not kept here. The page sends its answers one by one in the order
 * they were given, and one bad time must not move the answers after it.
 */
export function givenMs({ at, sent, contact, offset } = {}, now = Date.now()) {
    if (!Number.isFinite(at) || !Number.isFinite(sent)) return now;
    const met = Number.isFinite(contact) && contact <= now ? contact : null;
    const floor = Math.max(now - OLDEST_ANSWER_MS, met ?? -Infinity);
    const possible = (t) => t >= floor && t <= now;
    const bySending = Math.round(now - (sent - at));
    if (possible(bySending)) return bySending;
    const byContact = met != null && Number.isFinite(offset) ? Math.round(at + offset) : NaN;
    if (possible(byContact)) return byContact;
    return Math.min(now, Math.max(floor, bySending));
}

const current = new AsyncLocalStorage();
// Work a request leaves running inherits its context: once the reply is out,
// it is now again. Asked of the reply, not of its `close`, which also comes
// when the page hangs up while a model still has the answer.
const live = () => { const s = current.getStore(); return s && !s.res.writableEnded ? s : null; };

/** Is this request an answer the page kept and is sending now? */
export const answerIsKept = () => live() != null;
/** When the answer being recorded was given, in milliseconds. */
export const answerMs = () => live()?.ms ?? Date.now();
/** The same as `YYYY-MM-DDTHH:MM:SS.sssZ` (NOW_ISO's shape). */
export const answerIso = () => new Date(answerMs()).toISOString();
/** `ms`, by default the same time, as `YYYY-MM-DD HH:MM:SS` (CURRENT_TIMESTAMP's shape). A column keeps the shape it has. */
export const answerSql = (ms = answerMs()) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
/** The kept entry's id, for a write whose body names no attempt of its own; else null. */
export const answerId = () => live()?.id ?? null;
/** How far the page's clock was behind the server's when the answer was given: added to a time the body carries. */
export const answerClockShift = () => live()?.shift ?? 0;
/**
 * Is this the topic the answer was given on? For a route that finds its topic
 * by the row number of a card, which an older copy of the library may have
 * handed to a card of another topic. True when the header names no topic.
 */
export const answerIsOn = (nodeId) => { const named = live()?.nodeId ?? null; return named === null || named === nodeId; };

/**
 * Say what became of the answer in this request, where the reply's status does
 * not: `recorded` once its write has committed, `refused`, or `open`. An answer
 * that is recorded stays so, whatever fails after it.
 */
export function answerIs(outcome) {
    const s = live();
    if (s && s.outcome !== 'recorded') s.outcome = outcome;
}

function readHeader(raw) {
    try { const v = JSON.parse(raw); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
}

/**
 * Express middleware, mounted on /api. `isOther(table, id, uuid)` says whether
 * that row number now belongs to another row: an older copy of the library put
 * back hands its numbers out a second time, and an answer must not land on
 * whatever has the number now. An unreadable header dates the answer now; it
 * never refuses it.
 */
export function answerClock(isOther) {
    return (req, res, next) => {
        const raw = req.get(ANSWER_HEADER);
        if (!raw || !LATE_ANSWERS.some(([method, path]) => method === req.method && path.test(req.path))) return next();
        const header = readHeader(raw);
        const ms = givenMs(header);
        const store = {
            id: typeof header.id === 'string' && ANSWER_ID.test(header.id) ? header.id : null,
            nodeId: Array.isArray(header.node) && Number.isInteger(header.node[0]) ? header.node[0] : null,
            ms, shift: Number.isFinite(header.at) && Number.isFinite(header.sent) ? ms - header.at : 0, outcome: null, res,
        };
        const writeHead = res.writeHead;
        res.writeHead = function (...args) {
            const status = typeof args[0] === 'number' ? args[0] : res.statusCode;
            res.setHeader(ANSWER_OUTCOME_HEADER, store.outcome ?? (REFUSALS.has(status) ? 'refused' : 'open'));
            return writeHead.apply(this, args);
        };
        for (const [key, table] of [['node', 'nodes'], ['card', 'flashcards']]) {
            const named = header[key];
            if (Array.isArray(named) && Number.isInteger(named[0]) && typeof named[1] === 'string' && isOther(table, named[0], named[1])) {
                return res.status(409).json({ ...keyed('This answer belongs to something that is no longer in this library.'), code: 'answer_item_changed' });
            }
        }
        return current.run(store, next);
    };
}
