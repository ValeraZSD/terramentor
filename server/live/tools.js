// The tools a live teacher may call while it watches one shared window.
//
// Engine-neutral: each adapter turns `LIVE_TOOLS` into its engine's own
// declarations, and every call comes back through `readToolCall`, the one
// place a model's arguments are checked before anything is drawn.
//
// A mark names a place on the shared picture, never a screen pixel: positions
// run from 0 to 1000 across the picture's width and height, 0,0 at the top
// left, whatever size the window is. The web path draws marks on the live copy
// inside the app; a desktop helper can later find the same place on the real
// window, or the element a mark names (`element`), without the tools changing.
//
// What the model decides: what to mark, how, why and for how long, when to
// look closer, what to note. What this module owns: that a mark lands inside
// the picture, that its words fit a caption, and that it does not stay up for
// ever.

/** The longest a mark stays up, and how long one with no time given stays. */
const MAX_SECONDS = 300;
const DEFAULT_SECONDS = 20;
const WHY_MAX = 160;
const LABEL_MAX = 80;
const NOTE_MAX = 600;
const ID_MAX = 16;

const position = (what) => ({
    type: 'object',
    description: `${what}, from 0 to 1000 across the shared picture (x from the left edge, y from the top).`,
    properties: { x: { type: 'number' }, y: { type: 'number' } },
    required: ['x', 'y'],
});
const box = (what) => ({
    type: 'object',
    description: `${what}: its edges from 0 to 1000 across the shared picture (0,0 is the top left).`,
    properties: { top: { type: 'number' }, left: { type: 'number' }, bottom: { type: 'number' }, right: { type: 'number' } },
    required: ['top', 'left', 'bottom', 'right'],
});
const why = { type: 'string', description: `What the mark shows, in a few words, such as the control's name (at most ${WHY_MAX} characters). It is not drawn: a screen reader reads it to the learner. For words on the screen, use label.` };
const seconds = { type: 'number', description: `How long the mark stays, in seconds (1 to ${MAX_SECONDS}; ${DEFAULT_SECONDS} when left out).` };
const element = {
    type: 'object',
    description: 'The control the mark is about, if it has a name the learner can see (a button, a menu item, a field).',
    properties: { role: { type: 'string' }, name: { type: 'string' } },
};

/** Every tool, as a name, a description and JSON-schema parameters. */
export const LIVE_TOOLS = Object.freeze([
    {
        name: 'point',
        description: 'Show the learner where something is with a dot on their screen copy. Point only after they have had a go: a word or a question first.',
        parameters: { type: 'object', properties: { at: position('Where the dot goes'), why, seconds, element }, required: ['at'] },
    },
    {
        name: 'ring',
        description: 'Draw a ring around a control or an area of the learner\'s screen copy, so they can find it.',
        parameters: { type: 'object', properties: { box: box('The area to ring'), why, seconds, element }, required: ['box'] },
    },
    {
        name: 'arrow',
        description: 'Draw an arrow on the learner\'s screen copy, for a drag or a direction (from where to where).',
        parameters: { type: 'object', properties: { from: position('Where the arrow starts'), to: position('Where it points'), why, seconds }, required: ['from', 'to'] },
    },
    {
        name: 'label',
        description: 'Put a short caption on the learner\'s screen copy, such as the name of a part.',
        parameters: { type: 'object', properties: { at: position('Where the caption goes'), text: { type: 'string', description: `The caption (at most ${LABEL_MAX} characters).` }, seconds }, required: ['at', 'text'] },
    },
    {
        name: 'clear',
        description: 'Remove one mark by its id, or every mark when no id is given.',
        parameters: { type: 'object', properties: { id: { type: 'string', description: 'The id a mark was given when it was drawn.' } } },
    },
    {
        name: 'look_closer',
        description: 'See one area of the shared window in detail, when its text is too small to read. The next picture you get is that area, enlarged; the live picture follows after it.',
        parameters: { type: 'object', properties: { box: box('The area to enlarge') }, required: ['box'] },
    },
    {
        name: 'note',
        description: 'Write down something to remember for the rest of this session: what the learner is trying to do, what they got wrong, what they can already do. What you saw and heard more than about a minute ago is dropped; your notes are kept.',
        parameters: { type: 'object', properties: { text: { type: 'string', description: `The note (at most ${NOTE_MAX} characters).` } }, required: ['text'] },
    },
]);

class ArgError extends Error {}
const refuse = (message) => { throw new ArgError(message); };

/** @param {unknown} v @param {string} what */
function coord(v, what) {
    if (typeof v !== 'number' || !Number.isFinite(v)) refuse(`${what} must be a number from 0 to 1000`);
    const n = /** @type {number} */ (v);
    if (n < 0 || n > 1000) refuse(`${what} is ${n}; positions run from 0 to 1000 across the shared picture`);
    return Math.round(n);
}

/** @param {any} p @param {string} what */
function readPosition(p, what) {
    if (!p || typeof p !== 'object') refuse(`${what} needs x and y from 0 to 1000`);
    return { x: coord(p.x, `${what}.x`), y: coord(p.y, `${what}.y`) };
}

/** @param {any} b @param {string} what */
function readBox(b, what) {
    if (!b || typeof b !== 'object') refuse(`${what} needs top, left, bottom and right from 0 to 1000`);
    const top = coord(b.top, `${what}.top`), bottom = coord(b.bottom, `${what}.bottom`);
    const left = coord(b.left, `${what}.left`), right = coord(b.right, `${what}.right`);
    const out = { top: Math.min(top, bottom), bottom: Math.max(top, bottom), left: Math.min(left, right), right: Math.max(left, right) };
    if (out.top === out.bottom || out.left === out.right) refuse(`${what} has no area`);
    return out;
}

/** @param {unknown} v @param {number} max @param {string} what @param {boolean} [required] */
function words(v, max, what, required = false) {
    if (v === undefined || v === null) {
        if (required) refuse(`${what} is missing`);
        return '';
    }
    if (typeof v !== 'string') refuse(`${what} must be text`);
    const s = /** @type {string} */ (v).replace(/\s+/g, ' ').trim();
    if (required && !s) refuse(`${what} is empty`);
    if (s.length > max) refuse(`${what} is ${s.length} characters; at most ${max}`);
    return s;
}

/** @param {unknown} v */
function readSeconds(v) {
    if (v === undefined || v === null) return DEFAULT_SECONDS;
    if (typeof v !== 'number' || !Number.isFinite(v)) refuse('seconds must be a number');
    return Math.min(MAX_SECONDS, Math.max(1, Math.round(/** @type {number} */ (v))));
}

/** @param {any} e */
function readElement(e) {
    if (!e || typeof e !== 'object') return undefined;
    const role = words(e.role, 40, 'element.role');
    const name = words(e.name, 120, 'element.name');
    return role || name ? { role, name } : undefined;
}

/**
 * @typedef {{ x: number, y: number }} Pos
 * @typedef {{ top: number, left: number, bottom: number, right: number }} Box
 * @typedef {{ kind: 'point' | 'ring' | 'arrow' | 'label', at?: Pos, box?: Box, from?: Pos, to?: Pos, text?: string, why: string, seconds: number, element?: { role: string, name: string } }} Mark
 * @typedef {{ kind: 'mark', mark: Mark } | { kind: 'clear', id: string | null } | { kind: 'look', box: Box } | { kind: 'note', text: string } | { error: string }} ToolCall
 */

/**
 * A model's tool call, checked. Returns what to do, or `{ error }` with a
 * sentence the model can act on; never throws.
 * @param {string} name
 * @param {unknown} rawArgs
 * @returns {ToolCall}
 */
export function readToolCall(name, rawArgs) {
    try {
        if (!LIVE_TOOLS.some(t => t.name === name)) refuse(`unknown tool "${String(name).slice(0, 40)}"`);
        if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) refuse('the arguments must be an object');
        const a = /** @type {Record<string, any>} */ (rawArgs);
        switch (name) {
            case 'point':
                return { kind: 'mark', mark: { kind: 'point', at: readPosition(a.at, 'at'), why: words(a.why, WHY_MAX, 'why'), seconds: readSeconds(a.seconds), element: readElement(a.element) } };
            case 'ring':
                return { kind: 'mark', mark: { kind: 'ring', box: readBox(a.box, 'box'), why: words(a.why, WHY_MAX, 'why'), seconds: readSeconds(a.seconds), element: readElement(a.element) } };
            case 'arrow':
                return { kind: 'mark', mark: { kind: 'arrow', from: readPosition(a.from, 'from'), to: readPosition(a.to, 'to'), why: words(a.why, WHY_MAX, 'why'), seconds: readSeconds(a.seconds) } };
            case 'label':
                return { kind: 'mark', mark: { kind: 'label', at: readPosition(a.at, 'at'), text: words(a.text, LABEL_MAX, 'text', true), why: '', seconds: readSeconds(a.seconds) } };
            case 'clear': {
                const id = words(a.id, ID_MAX, 'id');
                return { kind: 'clear', id: id || null };
            }
            case 'look_closer':
                return { kind: 'look', box: readBox(a.box, 'box') };
            case 'note':
                return { kind: 'note', text: words(a.text, NOTE_MAX, 'text', true) };
        }
        return refuse(`unknown tool "${name}"`);
    } catch (err) {
        if (err instanceof ArgError) return { error: err.message };
        throw err;
    }
}

/** A short account of a drawn mark, for the engine's answer: the model sees
 *  frames without the marks, so it is told what landed and where. */
export function describeMark(/** @type {Mark & { id: string }} */ m, /** @type {{ on?: 'copy' | 'window', element?: { role: string, name: string } | null }} */ { on = 'copy', element = null } = {}) {
    const where = m.box ? `${m.box.left},${m.box.top} to ${m.box.right},${m.box.bottom}`
        : m.from && m.to ? `from ${m.from.x},${m.from.y} to ${m.to.x},${m.to.y}`
            : m.at ? `at ${m.at.x},${m.at.y}` : '';
    const verb = { point: 'pointed', ring: 'ringed', arrow: 'drew an arrow', label: 'labelled' }[m.kind];
    const surface = on === 'window' ? "on the learner's window" : "on the learner's copy of the window";
    // The control the helper found under the mark (window mode): the model checks it hit what it meant.
    const control = element ? `, on the ${element.role} "${element.name}"` : '';
    return `${verb} ${where} ${surface}${control}, as ${m.id}, for ${m.seconds} s`;
}
