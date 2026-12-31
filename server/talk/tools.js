// The tools the tutor may call while it talks about one topic. Engine-neutral,
// like server/live/tools.js: each call comes back through `readTalkCall`, the
// one place the model's arguments are checked. They only read, point or end
// the talk; the app's own look-ups and the changes it may prepare are in reach.js and
// changes.js. There is no tool that marks an answer, records progress or
// finishes a topic, so nothing said in a talk can count as proof.

const QUERY_MAX = 200;
const MAX_CITED = 6;

export const TALK_TOOLS = Object.freeze([
    {
        name: 'find_in_files',
        description: 'Search the learner\'s own files for passages about something. Use it when they ask you to look or check in their files, and when the passages you already have do not cover what they ask or what you are about to state. Say a few words as you call it ("let me look that up"), because the search takes a moment, and never say them without calling it.',
        parameters: { type: 'object', properties: { query: { type: 'string', description: `What to look for, in the language of the files: the key words, at most ${QUERY_MAX} characters.` } }, required: ['query'] },
    },
    {
        name: 'show_source',
        description: 'Show the learner, beside your words, which numbered passages what you are saying comes from. Call it every time you use a passage. Never read a passage\'s number aloud.',
        parameters: { type: 'object', properties: { sources: { type: 'array', items: { type: 'integer' }, description: 'The numbers of the passages you are using.' } }, required: ['sources'] },
    },
    {
        name: 'end_talk',
        description: 'End this talk and hang up. Call it when the learner says goodbye, says they are done, or asks you to stop, end or hang up: say a short goodbye and call it in the same turn. The talk closes once your goodbye has been heard. Not for "wait", "be quiet" or "thanks" alone; if you are not sure, ask.',
        parameters: { type: 'object', properties: {} },
    },
]);

/** The engine's own thinking, now and then written between these marks into what it says or hands over. */
export const THINKING = '<ctrl94>[\\s\\S]*?(?:</?ctrl95>|$)|</?ctrl95>';
/** In a value the other marks stand for its quotes, so only they go. */
const ALL_THINKING = new RegExp(`${THINKING}|</?ctrl\\d+>`, 'g');
/** The arguments of a call without it. @param {any} value @returns {any} */
export function withoutThinking(value) {
    if (typeof value === 'string') return value.replace(ALL_THINKING, '');
    if (Array.isArray(value)) return value.map(withoutThinking);
    return value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withoutThinking(v)])) : value;
}

/** Whether a value held thinking and nothing else: what was meant is not known, which is not the same as left out.
 *  @param {any} value @returns {boolean} */
export function onlyThinking(value) {
    if (typeof value === 'string') return /<\/?ctrl9[45]>/.test(value) && !withoutThinking(value).trim();
    return !!value && typeof value === 'object' && Object.values(value).some(onlyThinking);
}

/** A refusal, in words for the model: no learner sees them. @param {string} why */
const refused = (why) => ({ error: why });

/**
 * One call as the session acts on it, or `{ error }` in words the model can act on.
 * @param {string} name @param {any} args
 * @returns {{ kind: 'find', query: string } | { kind: 'cite', sources: number[] } | { kind: 'end' } | { error: string }}
 */
export function readTalkCall(name, args) {
    if (name === 'end_talk') return { kind: 'end' };
    if (name === 'find_in_files') {
        const query = typeof args?.query === 'string' ? args.query.replace(/\s+/g, ' ').trim() : '';
        if (!query) return refused('query is missing: say what to look for');
        return { kind: 'find', query: query.slice(0, QUERY_MAX) };
    }
    if (name === 'show_source') {
        const given = Array.isArray(args?.sources) ? args.sources : [args?.sources];
        const sources = [...new Set(given.map(Number).filter((/** @type {number} */ n) => Number.isSafeInteger(n) && n > 0))].slice(0, MAX_CITED);
        if (!sources.length) return refused('sources must be the numbers of passages you were given');
        return { kind: 'cite', sources };
    }
    return refused(`there is no tool called ${String(name).slice(0, 40)}`);
}
