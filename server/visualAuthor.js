import db from './database.js';
import { sha256 } from './vaultStorage.js';
import {
    streamResponse,
    getAISettings,
    visualAuthorPrompt,
    finalizeAuthoredSpec,
    VISUAL_BRIEF_KINDS,
} from './ai.js';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { builtBy } from './visualBuilds.js';
import { drawingCensus, layoutError, layoutProblems } from './svgLayout.js';
import { unwrapWrappedVisualFences } from '../src/components/visuals/registry.ts';
import { expandDetailsTags } from '../src/utils/details.ts';
import { expandTimelineTags } from '../src/utils/timeline.ts';
import { fixMarkdownMathTypography } from '../src/utils/mathText.ts';

/**
 * The specialist pass, generalised from the widget compiler.
 *
 * WHAT THIS IS FOR. Of the visual kinds this app renders, two are hard in a way
 * the others are not. ```mermaid and ```vega-lite and ```plot are declarative:
 * the model names a relationship or a formula and a library draws it, so the
 * worst it can do is a spec that fails to parse — loud, catchable, repairable.
 * ```animation and ```p5 are the opposite. The model has to hold a coordinate
 * system, a clock and a rendering engine's semantics in its head WHILE it is
 * also writing a teaching reply, and when it gets one of those wrong nothing
 * throws: an `<animate attributeName="transform">` renders a perfectly still
 * scene, an undefined `class=` renders an invisible line, a vector scaled by a
 * physical magnitude flies off-canvas. Every mechanical gate and repair hint in
 * this repo about those failures is evidence of the same thing — that the two
 * jobs interfere.
 *
 * So they are split, exactly as ```widget already is: the
 * conversational model writes a short SCENE BRIEF in plain words — what is being
 * shown, what moves, what the learner should notice — and THIS pass compiles it,
 * with a system prompt carrying the full rules for that one kind. Those rules
 * are several hundred words each and could never be paid on every chat turn;
 * here they are paid once, when a drawing is actually being made.
 *
 * BACKWARDS COMPATIBLE BY CONSTRUCTION. Whether a fence holds a brief or a
 * finished spec is decided by looking at it (`isVisualBrief`), never by a flag
 * or a version, so every animation already cached in `feed_items` and every one
 * in an old chat message still renders directly and costs nothing.
 */

/** Cached spec for a brief, or null. Compiled once: the feed asks it about
 *  every brief of every unread lesson on each pass (feedGen.pendingVisual). */
let cachedVisualStmt = null;
export function getCachedVisual(briefHash) {
    return (cachedVisualStmt ??= db.prepare('SELECT spec, kind FROM visual_builds WHERE brief_hash = ?')).get(briefHash) || null;
}

/**
 * Bump when a change to a specialist prompt should reach briefs already
 * compiled. Same reasoning as WIDGET_CONTRACT_VERSION in widgets.js: a cache
 * does not know the rules changed underneath it.
 *
 *   1 — the original contract.
 */
const VISUAL_CONTRACT_VERSION = 1;

export function visualBriefHash(kind, brief) {
    return sha256(`v${VISUAL_CONTRACT_VERSION}\n${kind}\n${String(brief).trim()}`);
}

/**
 * Does this fence hold a brief (plain words) rather than a finished spec?
 *
 * Deliberately a POSITIVE test for the finished form, not a guess about prose:
 * an `<svg` or a `function setup(` is unambiguous, and anything ambiguous is
 * treated as a brief and compiled — the failure mode of a wrong call in that
 * direction is one model call, while the other direction would send a finished
 * scene to be rewritten. Mirrored on the client (src/components/visuals/resolveBrief.ts) so
 * the renderer and the pre-generator agree about what needs building.
 */
export function isVisualBrief(kind, code) {
    const text = String(code || '').trim();
    if (!text) return false;
    if (!VISUAL_BRIEF_KINDS.has(kind)) return false;
    if (kind === 'animation') return !/<svg[\s>]/i.test(text);
    if (kind === 'p5') return !/\bfunction\s+(setup|draw)\s*\(/.test(text);
    return false;
}

/**
 * The fence languages the page draws as an animation or a simulation, and the
 * kind each is drawn as: src/components/visuals/registry.ts ALIASES, the two
 * kinds this pass authors (tools/draw-ahead-gates.mjs holds them equal). A
 * brief the page would draw from an ```anim fence must be found ahead under
 * that name too, and hashed under the kind the page asks for.
 */
const BRIEF_FENCES = new Map([
    ['animation', 'animation'], ['animate', 'animation'], ['anim', 'animation'], ['smil', 'animation'],
    ['svg-anim', 'animation'], ['svg-animation', 'animation'],
    ['p5', 'p5'], ['p5js', 'p5'], ['p5-js', 'p5'], ['sketch', 'p5'], ['simulation', 'p5'],
]);

/**
 * Every scene brief in a lesson's Markdown, in reading order: `{ kind, brief }`.
 *
 * Read by the card's own Markdown parser, or the drawing is cached under a
 * hash the card never asks for, or drawn for a picture the card never shows:
 * the card's repairs first, in its order (a visual fence the model wrapped in
 * a ```text fence is unwrapped; math typography; the <timeline> and <details>
 * tags, which get blank lines around them so a fence right after a
 * <summary> is a fence), then remark-parse with the card's remark-gfm and
 * remark-math (src/components/Markdown.tsx; its remark-breaks changes only
 * line breaks in text, never a block). Every fenced code block the parse
 * finds counts, in a list item, a quote or a table cell alike; a fence inside
 * an HTML block or a math block, or set in as indented code, is no code block
 * to the card and none here. Its language is the card's: the info string's
 * first run of letters, digits, `_` and `-`, in any case (```p5.js is p5).
 * A lesson with no visual fence name in it is not parsed at all,
 * and one that has is parsed once (BRIEFS_REMEMBERED): a parse costs about
 * 7 ms for a 4,000-character lesson, and the feed asks again on every pass.
 * The answer is frozen, since it is shared.
 */
export function briefsIn(markdown) {
    const text = unwrapWrappedVisualFences(String(markdown || ''));
    if (!MAY_HOLD_A_BRIEF.test(text)) return NO_BRIEFS;
    const known = briefsByText.get(text);
    if (known) return known;
    const out = [];
    const visit = (node) => {
        if (node.type === 'code' && node.lang) {
            const lang = /^[\w-]+/.exec(node.lang)?.[0]?.toLowerCase();
            const kind = lang ? BRIEF_FENCES.get(lang) : undefined;
            const brief = String(node.value ?? '').trim();
            if (kind && isVisualBrief(kind, brief)) out.push(Object.freeze({ kind, brief }));
            return;
        }
        for (const child of node.children ?? []) visit(child);
    };
    visit(parseMarkdown(expandDetailsTags(expandTimelineTags(fixMarkdownMathTypography(text)), { streaming: false })));
    Object.freeze(out);
    briefsByText.set(text, out);
    if (briefsByText.size > BRIEFS_REMEMBERED) briefsByText.delete(briefsByText.keys().next().value);
    return out;
}

const NO_BRIEFS = Object.freeze([]);
// Lessons parsed, by their text (an edited lesson is a new key), oldest first.
const BRIEFS_REMEMBERED = 500;
const briefsByText = new Map();

// The parser is built once: a processor parses any number of documents.
let markdownParser = null;
const parseMarkdown = (text) => (markdownParser ??= unified().use(remarkParse).use(remarkGfm).use(remarkMath)).parse(text);

// A fence opener naming a visual kind somewhere in the text (a quote's `>` or a
// list marker may sit before it). Most lessons have none and skip the parse.
// A name written with a character reference or a backslash escape (```p&#53;,
// ```svg\-anim) is one the parser decodes, so a first word holding either is
// parsed too, and the parsed name decides. A marker is a whole run of its
// character, never part of one: the first word may hold tildes too, and a
// marker free to end anywhere in a long run made the match retry every split
// of it (seconds for a line of 2,000 tildes).
const MAY_HOLD_A_BRIEF = new RegExp(
    `(?:(?<!\`)\`{3,}(?!\`)|(?<!~)~{3,}(?!~))[ \\t]*(?:(?:${[...BRIEF_FENCES.keys()].map(name => name.replace(/[-]/g, '\\-')).join('|')})(?![\\w-])|[^\\s\`]*[&\\\\])`, 'i');

/**
 * Compile a brief into a finished spec and cache it.
 *
 * `error`/`previousSpec` drive the fix pass (the client's renderer reports what
 * failed to render or, worse, what rendered wrongly). The cache is overwritten
 * on a fix, so a broken cached spec heals rather than sticking around — the same
 * contract compileWidget keeps.
 */
export async function authorVisual({ kind, brief, briefHash, error = '', previousSpec = '', readerNote = '', theme = '', emit = () => { }, signal }) {
    if (!VISUAL_BRIEF_KINDS.has(kind)) {
        throw new Error(`"${kind}" is not authored by the specialist pass.`);
    }
    const hash = briefHash || visualBriefHash(kind, brief);
    let raw = '';
    let thinkingChars = 0;
    // The bar counts both passes, so a layout pass never sends it backwards.
    let drawnBefore = 0;
    const answered = {};
    const save = (spec) => db.prepare(`
        INSERT INTO visual_builds (brief_hash, kind, brief, spec, model)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(brief_hash) DO UPDATE SET
            spec = excluded.spec, model = excluded.model, created_at = CURRENT_TIMESTAMP
    `).run(hash, kind, String(brief).trim(), spec, answered.model || getAISettings().model);
    const draw = async (prompt) => {
        raw = '';
        const { system, user } = visualAuthorPrompt(kind, brief, prompt);
        for await (const part of streamResponse(user, system, [], { signal, temperature: 0.3, think: true, job: 'courses', answered, callId: 'visual.author' })) {
            if (part && part.type === 'content' && part.content) {
                raw += part.content;
                emit({ progress: drawnBefore + raw.length });
            } else if (part && part.type === 'thinking' && part.content) {
                thinkingChars += part.content.length;
                emit({ thinking: thinkingChars });
            }
        }
        return signal?.aborted ? null : finalizeAuthoredSpec(kind, raw);
    };
    try {
        // `readerNote` is a person's words about the previous drawing of this
        // brief (the "Fix this" path); `error` is a renderer's. They take
        // different prompts, and the note wins when both are present.
        let spec = await draw({ error, previousSpec, readerNote, theme });
        if (spec === null) return { cancelled: true };
        save(spec);
        // Words that collide with lines render without an error, so the
        // drawing goes back once with where they collide, the way a reader's
        // "Fix this" note does (server/svgLayout.js). The redraw is kept only
        // if it collides less AND keeps its words and nearly all its shapes:
        // deleting the label that collides is not a fix. A failed or cancelled
        // redraw keeps the first drawing, which is already saved and is what
        // a cancelled caller finds in the cache.
        // A drawing the check could not judge (null) is never sent back, and a
        // redraw it could not judge is not shown to be better, so it is not kept.
        const problems = kind === 'animation' ? (layoutProblems(spec) ?? []) : [];
        if (problems.length) {
            drawnBefore += raw.length;
            try {
                const redrawn = await draw({ readerNote: layoutError(problems), previousSpec: spec, theme });
                const left = redrawn === null ? null : layoutProblems(redrawn);
                const before = drawingCensus(spec);
                const after = left === null ? null : drawingCensus(redrawn);
                if (before && after && left.length < problems.length
                    && after.words >= before.words && after.shapes >= Math.ceil(before.shapes * 0.8)) {
                    save(redrawn);
                    spec = redrawn;
                }
            } catch (err) {
                if (!signal?.aborted) console.warn(`Visual author: the layout pass failed, keeping the first drawing: ${err.message}`);
            }
        }
        return { spec, briefHash: hash, kind };
    } catch (err) {
        if (signal?.aborted) return { cancelled: true };
        console.error(`Visual author error (${kind}):`, err.message);
        if (err.rawResponse === undefined) err.rawResponse = raw || null;
        builtBy(err, answered);
        throw err;
    }
}

/** Short human label for the task dock, from the brief's Title/Shows line. */
export function visualBriefLabel(kind, brief) {
    const s = String(brief);
    const m = s.match(/^\s*(?:title|shows|scene)\s*:\s*(.+)$/im);
    const t = (m ? m[1] : s).trim().replace(/\s+/g, ' ');
    const label = t || (kind === 'p5' ? 'Simulation' : 'Animation');
    return label.length > 60 ? `${label.slice(0, 57)}…` : label;
}
