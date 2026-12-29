// The tools a live teacher may call while it watches one shared window.
//
// Engine-neutral: each adapter turns `LIVE_TOOLS` into its engine's own
// declarations, and every call comes back through `readToolCall`, the one
// place a model's arguments are checked before anything is drawn.
//
// A mark says in words what it is about (`what`), and a second model finds that
// thing in the picture (locate.js): a live model names a thing well and places
// it badly (measured 28 Dec 2026: right across, about a tenth of the picture
// off up and down). A place it gives as well is a hint, and is used as it is
// only when there are no words or nothing could be looked for.
//
// Places are on the shared picture, never screen pixels: from 0 to 1000 across
// its width and height, 0,0 at the top left, whatever size the window is. The
// web path draws marks on the live copy inside the app; the desktop helper
// draws them on the window, and snaps to the control a mark names (`element`).
//
// What the model decides: what to mark, how and for how long, when to look
// closer, what to note, when the session is over. What this module owns: that a
// mark lands inside the picture, that its words fit a caption, and that it does
// not stay up for ever.

/** The longest a mark stays up, and how long one with no time given stays. */
const MAX_SECONDS = 300;
const DEFAULT_SECONDS = 20;
/** A drawing is looked at for longer than a mark that shows where to click. */
const SKETCH_SECONDS = 120;
const WHY_MAX = 160;
const LABEL_MAX = 80;
const SKETCH_MAX = 300;
const NOTE_MAX = 600;
const ID_MAX = 16;

const position = {
    type: 'object',
    description: 'Roughly where it is, from 0 to 1000 (x from the left edge, y from the top). Only a hint.',
    properties: { x: { type: 'number' }, y: { type: 'number' } },
    required: ['x', 'y'],
};
const box = (/** @type {string} */ what) => ({
    type: 'object',
    description: `${what}, from 0 to 1000 across the shared picture (0,0 is the top left).`,
    properties: { top: { type: 'number' }, left: { type: 'number' }, bottom: { type: 'number' }, right: { type: 'number' } },
    required: ['top', 'left', 'bottom', 'right'],
});
const thing = (/** @type {string} */ what) => ({ type: 'string', description: `${what}, in words that single it out on screen: its text, colour, shape, what it is beside. Such as "the blue Export button, top right" or "the girl's straw hat".` });
const seconds = { type: 'number', description: `How long it stays, in seconds (1 to ${MAX_SECONDS}; ${DEFAULT_SECONDS} when left out).` };
const element = {
    type: 'object',
    description: 'For a button, menu item or field: its role and its exact name on screen.',
    properties: { role: { type: 'string' }, name: { type: 'string' } },
};

/** Every tool, as a name, a description and JSON-schema parameters. Each turn is billed for all of it, so it is short. */
export const LIVE_TOOLS = Object.freeze([
    {
        name: 'ring',
        description: 'Draw a ring around something the learner should look at: a control, a word, a part of a picture. You say what; the app finds it in the picture and rings it exactly.',
        parameters: { type: 'object', properties: { what: thing('What to ring'), box: box('Roughly where it is, only a hint'), seconds, element }, required: ['what'] },
    },
    {
        name: 'point',
        description: 'Put a dot on one small thing, such as an icon or a menu item to press. For anything larger use ring.',
        parameters: { type: 'object', properties: { what: thing('What to point at'), at: position, seconds, element }, required: ['what'] },
    },
    {
        name: 'arrow',
        description: 'Draw an arrow to something, or from one thing to another: what to drag where, or how two things relate.',
        parameters: { type: 'object', properties: { to_what: thing('What it points at'), from_what: thing('What it starts from, for a drag or a relation; leave out for an arrow that only points'), seconds }, required: ['to_what'] },
    },
    {
        name: 'label',
        description: 'Write a short caption beside something, such as the name of a part.',
        parameters: { type: 'object', properties: { what: thing('What the caption is about'), text: { type: 'string', description: `The caption the learner reads (at most ${LABEL_MAX} characters).` }, seconds }, required: ['what', 'text'] },
    },
    {
        name: 'sketch',
        description: 'Draw a line sketch over the learner\'s window: an idea, a shape, a butterfly, how something could look. Use it whenever they ask you to draw, add or show how something would look. It lies on top as an example and changes nothing in their file. It takes some seconds, so say you are drawing.',
        parameters: { type: 'object', properties: { what: { type: 'string', description: 'What to draw, with the details that matter.' }, where: { type: 'string', description: 'Where and how big, in words: "in the empty sky left of the sun, small".' }, seconds: { ...seconds, description: `How long it stays, in seconds (1 to ${MAX_SECONDS}; ${SKETCH_SECONDS} when left out).` } }, required: ['what', 'where'] },
    },
    {
        name: 'clear',
        description: 'Take away one mark or sketch by its id, or all of them when no id is given. Call it whenever you say you will remove something: saying so removes nothing.',
        parameters: { type: 'object', properties: { id: { type: 'string', description: 'The id its answer gave.' } } },
    },
    {
        name: 'look_closer',
        description: 'Enlarge one area of the window for yourself, when its text or detail is too small to make out. Only you see the enlarged picture, as your next one; nothing changes for the learner, so never call it zooming in for them.',
        parameters: { type: 'object', properties: { box: box('The area to enlarge; take it generously') }, required: ['box'] },
    },
    {
        name: 'note',
        description: 'Write down something you will need later in this session: what the learner is trying to do, what they got wrong, what they can already do. You forget what you saw and heard about a minute ago; notes stay. The learner sees them.',
        parameters: { type: 'object', properties: { text: { type: 'string', description: `The note (at most ${NOTE_MAX} characters).` } }, required: ['text'] },
    },
    {
        name: 'end_session',
        description: 'End this session and hang up. Call it when the learner says goodbye, says they are done, or asks you to stop, end, disconnect or hang up: say a short goodbye and call it in the same turn. The session closes once your goodbye has been heard. Not for "wait", "be quiet" or "thanks" alone; if you are not sure, ask.',
        parameters: { type: 'object', properties: {} },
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

/** @param {unknown} v @param {number} [unsaid] */
function readSeconds(v, unsaid = DEFAULT_SECONDS) {
    if (v === undefined || v === null) return unsaid;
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

/** A place given beside the words, or none: a hint that is not a place never stands in the way of the words.
 *  @template T @param {() => T} read @param {boolean} needed @returns {T | undefined} */
function hint(read, needed) {
    if (needed) return read();
    try { return read(); } catch (err) { if (err instanceof ArgError) return undefined; throw err; }
}

/**
 * @typedef {{ x: number, y: number }} Pos
 * @typedef {{ top: number, left: number, bottom: number, right: number }} Box
 * @typedef {{ kind: 'point' | 'ring' | 'arrow' | 'label' | 'sketch', at?: Pos, box?: Box, from?: Pos, to?: Pos, text?: string, strokes?: number[][], why: string, seconds: number, element?: { role: string, name: string } }} Mark
 *   `strokes`: a sketch's lines, each x, y, x, y... from 0 to 1000 across the picture.
 * @typedef {{ end: 'on' | 'from' | 'to', what: string, near?: Pos }} Thing  What a mark is about, or one end of an arrow, to be found in the picture.
 * @typedef {{ kind: 'mark', mark: Mark, find: Thing[] } | { kind: 'sketch', what: string, where: string, seconds: number } | { kind: 'clear', id: string | null } | { kind: 'look', box: Box } | { kind: 'note', text: string } | { kind: 'end' } | { error: string }} ToolCall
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
        // It takes nothing, so nothing in its arguments can be wrong.
        if (name === 'end_session') return { kind: 'end' };
        if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) refuse('the arguments must be an object');
        const a = /** @type {Record<string, any>} */ (rawArgs);
        switch (name) {
            case 'point':
            case 'ring':
            case 'label': {
                const what = words(a.what, WHY_MAX, 'what');
                const text = name === 'label' ? words(a.text, LABEL_MAX, 'text', true) : undefined;
                const place = name === 'ring' ? hint(() => readBox(a.box, 'box'), !what) : undefined;
                const at = name === 'ring' ? undefined : hint(() => readPosition(a.at, 'at'), !what);
                const near = at ?? (place && middle(place));
                return {
                    kind: 'mark',
                    mark: {
                        kind: name, ...(place ? { box: place } : {}), ...(at ? { at } : {}), ...(text === undefined ? {} : { text }),
                        why: name === 'label' ? '' : words(a.why, WHY_MAX, 'why') || what, seconds: readSeconds(a.seconds), element: name === 'label' ? undefined : readElement(a.element),
                    },
                    find: what ? [{ end: 'on', what, ...(near ? { near } : {}) }] : [],
                };
            }
            case 'arrow': {
                const toWhat = words(a.to_what, WHY_MAX, 'to_what'), fromWhat = words(a.from_what, WHY_MAX, 'from_what');
                const to = hint(() => readPosition(a.to, 'to'), !toWhat);
                // An arrow to a thing needs no start: it gets one beside it.
                const from = hint(() => readPosition(a.from, 'from'), !toWhat && !fromWhat);
                const why = words(a.why, WHY_MAX, 'why') || (fromWhat && toWhat ? `${fromWhat} → ${toWhat}`.slice(0, WHY_MAX) : toWhat || fromWhat);
                /** @type {Thing[]} */
                const find = [];
                if (toWhat) find.push({ end: 'to', what: toWhat, ...(to ? { near: to } : {}) });
                if (fromWhat) find.push({ end: 'from', what: fromWhat, ...(from ? { near: from } : {}) });
                return { kind: 'mark', mark: { kind: 'arrow', ...(from ? { from } : {}), ...(to ? { to } : {}), why, seconds: readSeconds(a.seconds) }, find };
            }
            case 'sketch':
                return { kind: 'sketch', what: words(a.what, SKETCH_MAX, 'what', true), where: words(a.where, SKETCH_MAX, 'where'), seconds: readSeconds(a.seconds, SKETCH_SECONDS) };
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

/** @param {Box} b @returns {Pos} */
const middle = (b) => ({ x: Math.round((b.left + b.right) / 2), y: Math.round((b.top + b.bottom) / 2) });
const inPicture = (/** @type {number} */ v) => Math.min(1000, Math.max(0, Math.round(v)));
/** Free space kept between an arrow's end, or a caption, and its thing. */
const GAP = 8;
/** How far above or below its thing a caption is centred. */
const CAPTION_OFF = 35;
/** How long an arrow that starts from nothing in particular is. */
const ARROW_LENGTH = 130;

/** Where a line from the middle of `b` towards `p` leaves it, a gap further on; its middle when `p` is inside. @param {Box} b @param {Pos} p @returns {Pos} */
function edgeTowards(b, p) {
    const c = middle(b), dx = p.x - c.x, dy = p.y - c.y;
    const halfW = (b.right - b.left) / 2 + GAP, halfH = (b.bottom - b.top) / 2 + GAP;
    const k = Math.min(dx ? halfW / Math.abs(dx) : Infinity, dy ? halfH / Math.abs(dy) : Infinity);
    return k >= 1 ? c : { x: inPicture(c.x + dx * k), y: inPicture(c.y + dy * k) };
}

/** Where an arrow at `b` with no start of its own begins: outside it, on the side with the most room. @param {Box} b @returns {Pos} */
function beside(b) {
    const c = middle(b);
    const sides = [
        { room: b.left, at: { x: b.left - ARROW_LENGTH, y: c.y } }, { room: 1000 - b.right, at: { x: b.right + ARROW_LENGTH, y: c.y } },
        { room: b.top, at: { x: c.x, y: b.top - ARROW_LENGTH } }, { room: 1000 - b.bottom, at: { x: c.x, y: b.bottom + ARROW_LENGTH } },
    ].sort((p, q) => q.room - p.room);
    return { x: inPicture(sides[0].at.x), y: inPicture(sides[0].at.y) };
}

/**
 * The mark put on what was found: a ring round it, a dot on its middle, a caption beside it, an
 * arrow between the near edges. An end nobody looked for keeps the place it was given.
 * @param {Mark} mark @param {{ on?: Box, from?: Box, to?: Box }} found @returns {Mark}
 */
export function placeMark(mark, found) {
    const on = found.on;
    if (mark.kind === 'ring' && on) return { ...mark, box: on };
    if (mark.kind === 'point' && on) return { ...mark, at: middle(on) };
    if (mark.kind === 'label' && on) {
        const y = on.top >= 2 * CAPTION_OFF ? on.top - CAPTION_OFF : on.bottom <= 1000 - 2 * CAPTION_OFF ? on.bottom + CAPTION_OFF : middle(on).y;
        return { ...mark, at: { x: on.left, y } };
    }
    if (mark.kind === 'arrow') {
        const { from, to } = found;
        const start = from ? middle(from) : mark.from ?? (to && beside(to)), end = to ? middle(to) : mark.to;
        if (!start || !end) return mark;
        return { ...mark, from: from ? edgeTowards(from, end) : start, to: to ? edgeTowards(to, start) : end };
    }
    return mark;
}

/** Whether a mark has a place to be drawn at. @param {Mark} m */
export const hasPlace = (m) => !!(m.box || m.at || (m.from && m.to) || m.strokes?.length);

/** A short account of a drawn mark, for the engine's answer: the model sees frames without the
 *  marks, so it is told what landed and where. `guessed`: its thing could not be looked for. */
export function describeMark(/** @type {Mark & { id: string }} */ m, /** @type {{ on?: 'copy' | 'window', element?: { role: string, name: string } | null, guessed?: boolean }} */ { on = 'copy', element = null, guessed = false } = {}) {
    const surface = on === 'window' ? "on the learner's window" : "on the learner's copy of the window";
    if (m.kind === 'sketch') return `sketched ${m.why} ${surface}, as ${m.id}, for ${m.seconds} s. It is an example on top: their file did not change`;
    const where = m.box ? `${m.box.left},${m.box.top} to ${m.box.right},${m.box.bottom}`
        : m.from && m.to ? `from ${m.from.x},${m.from.y} to ${m.to.x},${m.to.y}`
            : m.at ? `at ${m.at.x},${m.at.y}` : '';
    const verb = { point: 'pointed', ring: 'ringed', arrow: 'drew an arrow', label: 'labelled' }[m.kind];
    // The control the helper found under the mark (window mode): the model checks it hit what it meant.
    const control = element ? `, on the ${element.role} "${element.name}"` : '';
    const about = m.kind !== 'label' && m.why ? ` (${m.why})` : '';
    const off = guessed ? '. It could not be looked for, so it stands where you said and may be off: say in words which one you mean' : '';
    return `${verb}${about} ${where} ${surface}${control}, as ${m.id}, for ${m.seconds} s${off}`;
}
