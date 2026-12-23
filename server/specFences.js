// server/specFences.js — a written lesson as a model reads it back.
// Fenced blocks in a renderer's language (chart, diagram, animation, widget,
// molecule) are a spec: the learner sees the drawing, never its source, so a
// model reading the lesson gets a placeholder. A code block in a real language
// is the material and stays.
// A drill's items are prompt -> answer pairs, so a readable drill reads as
// those pairs under its title. One the player could not read (drillCheck.js
// `parseDrillBody` returns null or no item) gets the placeholder.

import { parseDrillBody } from './drillCheck.js';

/** The languages the renderer draws. A drill's are DRILL_LANGS. */
const VISUAL_LANGS = ['mermaid', 'vega-lite', 'vega', 'plot', 'animation', 'svg-animation', 'svg-anim', 'p5', 'p5-js',
    'scene3d', '3d', 'scene-3d', 'widget', 'smiles', 'svg'];
/** The drill fence and its aliases (`DRILL_FENCE_LANGS` in src/components/drills/parseDrill.ts). */
export const DRILL_LANGS = new Set(['drill', 'practice', 'quiz-drill', 'flashdrill']);

/**
 * At most this many pairs of one drill, and this many characters in all; the
 * pairs left out are counted on a cut line. A side longer than
 * DRILL_SIDE_CHARS is cut with `…`. The callers share a fixed room out over a
 * lesson, so a drill must not crowd the prose around it out of that room.
 */
export const DRILL_PAIRS_SHOWN = 40;
export const DRILL_CHARS = 1500;
export const DRILL_SIDE_CHARS = 120;

const LANGS = [...VISUAL_LANGS, ...DRILL_LANGS].join('|');
const DRAWN = new RegExp(`^\`\`\`(${VISUAL_LANGS.join('|')})(?![\\w-])`, 'im');
/** Does a text hold a block the renderer draws as a picture? */
export const hasDrawnBlock = (text) => DRAWN.test(String(text ?? ''));

// The tag in any case and to its end, as the reader takes it (`SCENE-3D`; Markdown.tsx
// reads `[\w-]+`, so `scene3d-example` is ordinary code).
// A fence runs to the next line that opens with three backticks. `unclosed`
// also takes a fence the text ends inside (a part cut mid-block).
const CLOSED = new RegExp(`^\`\`\`(${LANGS})(?![\\w-])([\\s\\S]*?)^\`\`\``, 'gim');
const OPEN_AT_END = new RegExp(`^\`\`\`(${LANGS})(?![\\w-])([\\s\\S]*?)(?:^\`\`\`|$(?![\\s\\S]))`, 'gim');

// One line, and never a fence opener: a pair is model-written text placed
// inside a prompt that other fences may follow.
const oneLine = (s, max = Infinity) => {
    const t = String(s).replace(/\s+/g, ' ').replace(/`{3,}/g, '``').trim();
    return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};

/**
 * A drill's body as its pairs, or null when the player could not read it.
 * `Drill: <title> (<prompt label> -> <answer label>)`, then one
 * `prompt -> answer` line per item.
 */
export function drillAsPairs(body) {
    const parsed = parseDrillBody(body);
    if (!parsed || !parsed.items.length) return null;
    const labels = parsed.promptLabel || parsed.answerLabel
        ? ` (${oneLine(parsed.promptLabel || 'prompt', DRILL_SIDE_CHARS)} -> ${oneLine(parsed.answerLabel || 'answer', DRILL_SIDE_CHARS)})` : '';
    const head = `Drill${parsed.title ? `: ${oneLine(parsed.title, DRILL_SIDE_CHARS)}` : ''}${labels}`;
    const shown = [];
    let used = head.length;
    for (const it of parsed.items.slice(0, DRILL_PAIRS_SHOWN)) {
        const line = `${oneLine(it.prompt, DRILL_SIDE_CHARS)} -> ${oneLine(it.answer, DRILL_SIDE_CHARS)}`;
        if (shown.length && used + 1 + line.length > DRILL_CHARS) break;
        shown.push(line);
        used += 1 + line.length;
    }
    const left = parsed.items.length - shown.length;
    return [head, ...shown, ...(left > 0 ? [`[… ${left} more pairs not shown]`] : [])].join('\n');
}

/**
 * `markdown` with every spec fence replaced by `label` and every readable
 * drill by its pairs.
 */
export function specFencesForReading(markdown, { label = '[visual]', unclosed = false } = {}) {
    return String(markdown ?? '').replace(unclosed ? OPEN_AT_END : CLOSED, (_, lang, rest) => {
        if (!DRILL_LANGS.has(lang.toLowerCase())) return label;
        const nl = rest.indexOf('\n');
        return drillAsPairs(nl === -1 ? '' : rest.slice(nl + 1)) ?? label;
    });
}
