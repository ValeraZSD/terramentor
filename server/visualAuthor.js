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
import { drawingCensus, layoutError, layoutProblems, wordingError, wordingProblems } from './svgLayout.js';
import { isSceneCode, keepsParts, sceneCensus, sceneError, sceneProblems } from './scene3dCheck.js';
import { unwrapWrappedVisualFences } from '../src/components/visuals/registry.ts';
import { expandDetailsTags } from '../src/utils/details.ts';
import { expandTimelineTags } from '../src/utils/timeline.ts';
import { fixMarkdownMathTypography } from '../src/utils/mathText.ts';

/**
 * The specialist pass, generalised from the widget compiler.
 *
 * ```animation, ```p5 and ```scene3d are hard for the conversational model: it must hold a
 * coordinate system, a clock and an engine's semantics while also writing a
 * teaching reply, and mistakes throw nothing (a still scene, an invisible line).
 * So the model writes a short scene brief in plain words, and this pass compiles
 * it with a system prompt carrying the full rules for that kind, paid only when a
 * drawing is made.
 *
 * Whether a fence holds a brief or a finished spec is decided by looking at it
 * (`isVisualBrief`), never by a flag or version, so already-cached specs render
 * directly.
 */

/**
 * Cached spec for a brief, or null. Prepared once; the feed asks on every pass
 * (feedGen.pendingVisual).
 */
let cachedVisualStmt = null;
export function getCachedVisual(briefHash) {
    return (cachedVisualStmt ??= db.prepare('SELECT spec, kind FROM visual_builds WHERE brief_hash = ?')).get(briefHash) || null;
}

/**
 * Bump when a prompt change should reach briefs already compiled; a cache does
 * not know the rules changed (same as WIDGET_CONTRACT_VERSION in widgets.js).
 */
const VISUAL_CONTRACT_VERSION = 1;

export function visualBriefHash(kind, brief) {
    return sha256(`v${VISUAL_CONTRACT_VERSION}\n${kind}\n${String(brief).trim()}`);
}

/**
 * Does this fence hold a brief (plain words) rather than a finished spec?
 *
 * A positive test for the finished form (`<svg`, `function setup(`). Anything ambiguous is a
 * brief: a wrong call costs one model call, the other way would rewrite a finished scene.
 * Mirrored on the client (src/components/visuals/resolveBrief.ts).
 */
export function isVisualBrief(kind, code) {
    const text = String(code || '').trim();
    if (!text) return false;
    if (!VISUAL_BRIEF_KINDS.has(kind)) return false;
    if (kind === 'animation') return !/<svg[\s>]/i.test(text);
    if (kind === 'p5') return !/\bfunction\s+(setup|draw)\s*\(/.test(text);
    if (kind === 'scene3d') return !isSceneCode(text);
    return false;
}

/**
 * Fence languages the page draws as an animation or simulation, and their kind
 * (mirrors src/components/visuals/registry.ts ALIASES;
 * tools/draw-ahead-gates.mjs holds them equal). A brief must be found ahead
 * under any of these names, and hashed under the page's kind.
 */
const BRIEF_FENCES = new Map([
    ['animation', 'animation'], ['animate', 'animation'], ['anim', 'animation'], ['smil', 'animation'],
    ['svg-anim', 'animation'], ['svg-animation', 'animation'],
    ['p5', 'p5'], ['p5js', 'p5'], ['p5-js', 'p5'], ['sketch', 'p5'], ['simulation', 'p5'],
    ['scene3d', 'scene3d'], ['3d', 'scene3d'], ['scene-3d', 'scene3d'],
]);

/**
 * Every scene brief in a lesson's Markdown, in reading order: `{ kind, brief }`.
 *
 * Parsed the way the card parses, or a drawing is cached under a hash the card
 * never asks for: the card's repairs first (unwrap wrapped visual fences, math
 * typography, <timeline> and <details> tags), then remark-parse with remark-gfm
 * and remark-math (src/components/Markdown.tsx). Every fenced code block counts,
 * in a list, quote or table cell; fences inside HTML or math blocks, or indented
 * code, do not. The language is the info string's first run of letters, digits,
 * `_` and `-`, in any case.
 *
 * A lesson with no visual fence name is not parsed; one that has is parsed once
 * (BRIEFS_REMEMBERED). The answer is frozen, since it is shared.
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

let markdownParser = null;
const parseMarkdown = (text) => (markdownParser ??= unified().use(remarkParse).use(remarkGfm).use(remarkMath)).parse(text);

// A fence opener naming a visual kind (a quote's `>` or a list marker may
// precede it). Most lessons have none and skip the parse. A first word with a
// character reference or backslash escape (```p&#53;) is one the parser decodes,
// so it is parsed too. A marker is a whole run of its character, never part of
// one, or the match retries every split of a long run.
const MAY_HOLD_A_BRIEF = new RegExp(
    `(?:(?<!\`)\`{3,}(?!\`)|(?<!~)~{3,}(?!~))[ \\t]*(?:(?:${[...BRIEF_FENCES.keys()].map(name => name.replace(/[-]/g, '\\-')).join('|')})(?![\\w-])|[^\\s\`]*[&\\\\])`, 'i');

/**
 * Compile a brief into a finished spec and cache it.
 *
 * `error`/`previousSpec` drive the fix pass. The cache is overwritten on a fix,
 * so a broken spec heals (as in compileWidget).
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
        // `readerNote` (a person, "Fix this") and `error` (the renderer) take
        // different prompts; the note wins when both are present.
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
        // Words that do not teach (letter codes, notes for captions, unnamed
        // shapes) go back in the same pass: the redraw is kept when it has
        // fewer problems of both kinds together and no more collisions, so a
        // redraw that clears a collision but adds a wording problem is not.
        const problems = kind === 'animation' ? (layoutProblems(spec) ?? []) : [];
        const wording = kind === 'animation' ? (wordingProblems(spec) ?? []) : [];
        if (problems.length || wording.length) {
            drawnBefore += raw.length;
            try {
                const note = [problems.length ? layoutError(problems) : '', wording.length ? wordingError(wording) : ''].filter(Boolean).join('\n\n');
                const redrawn = await draw({ readerNote: note, previousSpec: spec, theme });
                const left = redrawn === null ? null : layoutProblems(redrawn);
                const leftWording = redrawn === null ? null : wordingProblems(redrawn);
                const before = drawingCensus(spec);
                const after = left === null || leftWording === null ? null : drawingCensus(redrawn);
                // Letter codes may go ("T", "T", "T" to "triarii"), but every
                // other word stays, and a redraw sent back for codes writes
                // at least one new name.
                const named = wording.some(p => p.kind === 'code') ? 1 : 0;
                if (before && after && left.length <= problems.length
                    && left.length + leftWording.length < problems.length + wording.length
                    && after.words - after.codes >= before.words - before.codes + named
                    && after.shapes >= Math.ceil((before.shapes - before.codes) * 0.8)) {
                    save(redrawn);
                    spec = redrawn;
                }
            } catch (err) {
                if (!signal?.aborted) console.warn(`Visual author: the redraw pass failed, keeping the first drawing: ${err.message}`);
            }
        }
        // A scene that runs but leaves the reader worse off (nothing named,
        // one viewpoint, positions that pile up frame on frame) goes back
        // once the same way; the redraw is kept only if it has fewer such
        // faults and provably keeps its shapes and labels (server/scene3dCheck.js
        // `keepsParts`). One built with loops or helpers cannot be proved, so
        // it is not sent back at all. Nor is one a reader asked for: their
        // "Fix this" (one view, no names) is not undone by the check.
        const faults = kind === 'scene3d' && !readerNote ? sceneProblems(spec) : [];
        const before = kind === 'scene3d' ? sceneCensus(spec) : null;
        if (faults.length && before.repeats === 0) {
            drawnBefore += raw.length;
            try {
                const redrawn = await draw({ readerNote: sceneError(faults), previousSpec: spec, theme });
                const after = redrawn === null ? null : sceneCensus(redrawn);
                if (after && sceneProblems(redrawn).length < faults.length && keepsParts(before, after)) {
                    save(redrawn);
                    spec = redrawn;
                }
            } catch (err) {
                if (!signal?.aborted) console.warn(`Visual author: the scene check's redraw failed, keeping the first drawing: ${err.message}`);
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
    const label = t || (kind === 'p5' ? 'Simulation' : kind === 'scene3d' ? '3D model' : 'Animation');
    return label.length > 60 ? `${label.slice(0, 57)}…` : label;
}
