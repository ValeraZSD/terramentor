// Small request helpers every route file uses.

// `wrap` forwards a rejected async handler to next() explicitly, i.e. to the JSON 500
// at the end of server/app.js, whatever the framework version does. Use it on async
// handlers not wholly inside their own try/catch.
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// score/total are validated inside updateMasteryFromAttempt; this only checks
// the body is well-formed, so a malformed one is a 400, not a 500.
function readAttempt(body) {
    const score = body?.score;
    const total = body?.total;
    if (!Number.isInteger(score) || !Number.isInteger(total)) return null;
    if (total < 1 || score < 0 || score > total) return null;
    return { score, total };
}

export { readAttempt, wrap };
