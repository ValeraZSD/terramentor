// For a suite that puts its own `api` in the place of src/api.ts: a finished
// mastery check goes to the server by `api.sendAnswer` (src/offline/checks.ts),
// with the server's word on it in the head of the reply.

/**
 * The source of `checkSender(submit)`, a `sendAnswer` for such an `api`. It
 * hands the check on to the suite's own `submitMasteryCheck`, argument by
 * argument. An error with `refused` on it is the server's no; any other is a
 * send that got no reply.
 */
export const CHECK_SENDER = `
const checkSender = (submit) => async ({ path, body: b }, _head, said) => {
    try {
        const reply = await submit(Number(path.split('/')[2]), b.nodeId, b.score, b.total, b.questions, b.asked, b.attemptId, b.review, b.unscored ?? []);
        said('recorded');
        return reply;
    } catch (e) {
        if (e.refused) said('refused');
        throw e;
    }
};
export const setSignedOutHandler = () => {};
`;
