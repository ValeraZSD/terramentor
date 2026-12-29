// Runs a request of the page through the server's own routes, the way Express
// would for these few handlers: a clock for the answer, the learner's day, the
// route. One request at a time, each to its end before the next one starts:
// that is what lets node/async_hooks.js be a plain value.
import { answerClock } from '../../../server/answerTime.js';
import { filesStayBehind } from '../../../server/cardFiles.js';
import { studyIsPartial } from '../../../server/catchUp.js';
import { errorBody } from '../../../server/clientError.js';
import { isOtherRow } from '../../../server/rowIdentity.js';
import { recordIsPartial } from '../../../server/pace.js';
import { askOnly } from '../../../server/questionLog.js';
import { learnerClock } from '../../../server/studyDay.js';
import { NEVER_HERE, WITHOUT_EVERY_COURSE, WITHOUT_THE_RECORD } from './across.js';
import { uncounted } from './counted.js';
import { countsHere, judgedHere, marksHere } from './marks.js';
import { neededSince } from './needsComputer.js';
import { paramsOf } from './reads.js';
import { isHere, runsHere, table } from './routes.js';

const API = '/api';
const CHECK = '/api/projects/:projectId/mastery/mastery-check';

/** `?a=1&b=2&b=3` as Express reads it: a name given twice is a list. */
function queryOf(search) {
    const query = {};
    for (const [k, v] of search) query[k] = k in query ? [].concat(query[k], v) : v;
    return query;
}

class Reply {
    statusCode = 200;
    headers = {};
    headersSent = false;
    writableEnded = false;
    locals = {};
    text = '';
    status(code) { this.statusCode = code; return this; }
    setHeader(name, value) { this.headers[name.toLowerCase()] = String(value); return this; }
    set(name, value) { return this.setHeader(name, value); }
    getHeader(name) { return this.headers[name.toLowerCase()]; }
    writeHead(status) { this.statusCode = status; this.headersSent = true; return this; }
    json(value) { this.setHeader('Content-Type', 'application/json; charset=utf-8'); return this.end(JSON.stringify(value)); }
    end(text = '') {
        if (this.writableEnded) return this;
        if (!this.headersSent) this.writeHead(this.statusCode);
        this.text = text;
        this.writableEnded = true;
        return this;
    }
    on() { return this; }
    once() { return this; }
}

/**
 * Answers `{ method, url, headers, body, recorded }` with `{ status, headers,
 * text }`, or null when only the computer can: a request that is not on the
 * list, one that reached something the phone has not, one about a course that
 * is not here, which must never read as "deleted", a mastery check with
 * questions that are not (marks.js), or an answer the copies have in them
 * (counted.js). A check that is `recorded`, the computer has: it counts here by
 * the questions that are, or its topic would look as if it had none, unless
 * those say another outcome than the whole.
 * `everyCourse` the learner studies is here, and the `wholeRecord` of what they
 * have done (across.js).
 */
export function dispatcher(copies, { everyCourse, wholeRecord }) {
    const clocks = [answerClock(isOtherRow), learnerClock];
    const left = uncounted(copies);
    const without = [NEVER_HERE, ...(everyCourse ? [] : [WITHOUT_EVERY_COURSE]), ...(wholeRecord ? [] : [WITHOUT_THE_RECORD])];
    if (!wholeRecord) { recordIsPartial(); studyIsPartial({ everyCourse }); }
    askOnly(marksHere);
    filesStayBehind();

    async function run({ method = 'GET', url, headers = {}, body, recorded = false }) {
        const at = new URL(url, 'http://phone');
        const path = at.pathname;
        let params = null;
        const route = table.find(r => r.method === method && (params = paramsOf(r.path, path)));
        if (!route || !runsHere(method, route.path, path)) return null;
        const query = queryOf(at.searchParams);
        if (!isHere(route.path, { ...query, ...body, ...params })) return null;
        const given = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
        const counts = method === 'GET' ? {} : left(route.path, params, given['x-answer'], body ?? {});
        if (!counts || (route.path === CHECK && !(recorded ? countsHere : judgedHere)(counts))) return null;
        const res = new Reply();
        const req = {
            method, params, query, body: counts, headers: given, originalUrl: url, path: path.slice(API.length),
            get: name => given[name.toLowerCase()], on() { return this; }, once() { return this; }, res,
        };
        const steps = [...clocks, () => { req.path = path; return step(); }, ...route.handlers];
        const step = (err) => { if (err) throw err; return steps.shift()?.(req, res, step); };
        const needed = neededSince();
        try { await step(); } catch (err) { if (!res.headersSent) res.status(500).json(errorBody(err)); }
        if (!res.writableEnded || needed() || res.statusCode === 404) return null;
        const less = res.statusCode === 200 ? without.flatMap(by => by[route.path] ?? []) : [];
        if (!less.length) return { status: res.statusCode, headers: res.headers, text: res.text };
        const reply = less.reduce((value, leaves) => value && leaves(value, query), JSON.parse(res.text));
        return reply && { status: res.statusCode, headers: res.headers, text: JSON.stringify(reply) };
    }

    let last = Promise.resolve();
    return (request) => {
        const mine = last.then(() => run(request));
        last = mine.catch(() => { });
        return mine;
    };
}
