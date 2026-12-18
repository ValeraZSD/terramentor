import type { VisualPalette } from './palette';
import type { AITaskOrigin } from '../../types';
// Not `../../i18n`: server/visualAuthor.js loads this file in Node, which
// cannot load the i18next runtime. key.ts has no imports.
import { k } from '../../i18n/key.ts';
export type { VisualPalette };

// Code-as-image visual system.
//
// The AI tutor (or the user) writes a fenced code block in a known "visual
// language" (```mermaid, ```vega-lite, ```plot, ```smiles, ```math) and the
// shared Markdown renderer dispatches it to a deterministic renderer instead
// of syntax-highlighting it. The LLM never produces pixels — it produces a
// small text spec that a library turns into an inline SVG. That keeps visuals
// editable, diffable, offline and theme-aware.
//
// Adding a renderer = one module exporting a `VisualRenderer` (default export)
// plus one entry in RENDERERS and ALIASES below. Renderer libraries are
// dynamically imported so Vite code-splits them out of the main bundle.

export interface VisualContext {
    /** Whether the app is in dark mode at render time. */
    isDark: boolean;
    /**
     * The theme's own colours, read live from the app's CSS variables.
     *
     * `isDark` is kept because two renderers (mermaid, vega) take a boolean
     * theme switch and nothing finer, but it is not enough on its own: a theme
     * is a mode and a TINT, so every light theme reduces to the same boolean
     * while none of them is the same page colour. Everything that picks its own
     * colours — and everything that has to rescue colours a model picked —
     * uses this.
     */
    palette: VisualPalette;
    /** Pixel width available to the visual (container width, best-effort). */
    width: number;
    /**
     * Pixel height the visual must fit, when the host has one to give.
     *
     * Normally absent: a visual is drawn into a column that grows to hold it,
     * and a renderer choosing its own height from its width is right. A
     * thumbnail is the exception — the settings gallery draws every kind into
     * the same 144px stage — and a renderer that ignores the height is not
     * shrunk by the stage, it is CLIPPED by it: a function graph at its own
     * 4:3 came out as its top half, no x axis and the bottom of the curve cut
     * off, which reads as a rendering bug rather than a box too small.
     */
    maxHeight?: number;
    /**
     * Live status line for slow renderers (the widget compiler can sit queued
     * behind a chat generation for minutes). Shown in the shell's pending
     * footer; cheap renderers just never call it.
     */
    onProgress?: (message: string) => void;
    /**
     * The server's name for this block's build (`widget:<hash>` /
     * `visual:<hash>`), heard on every build or lookup answer. The block
     * watches the task list for it, so a build another device runs reaches it.
     */
    onBuildKey?: (key: string) => void;
    /** Aborted when the block unmounts or its source changes mid-render. */
    signal?: AbortSignal;
    /**
     * Whether a renderer may kick off an expensive LLM build without the user
     * asking (true only for a message freshly generated this session — mirrors
     * the shell's autoRepair consent). When false, renderers that would need a
     * build render a "Build" button instead.
     */
    autoBuild?: boolean;
    /**
     * The learner PRESSED Build / Draw it for this block. `autoBuild` alone is
     * the app's own consent (a reply that just finished) and the server may
     * decline it — the kind is switched off, the model gate does not offer it,
     * or this build already failed (server/visualBuilds.js); a press is never
     * declined.
     */
    requested?: boolean;
    /**
     * Where this block is being read, so a build or repair it starts is
     * recorded against it (server/tasks.js `origin`): the dock can then say
     * "started from the assistant" and take the reader back. Ids only.
     */
    origin?: AITaskOrigin;
    /**
     * The spec the renderer actually DREW, when it is not the block's own
     * source: the SVG a specialist pass drew from a scene brief, the sketch it
     * wrote, the HTML a widget was compiled into. The shell shows it under the
     * brief in the Source panel — a reader asking "show me the code" for a
     * brief-backed animation was being shown three sentences of prose.
     */
    onResolved?: (spec: string) => void;
    /**
     * Arrive still: a drawing that moves by itself (an animation, a p5
     * sketch) is drawn and held on one frame, and the shell covers it with a
     * Play button. The renderer hands the shell its start through `onStill`;
     * calling it runs the drawing from its beginning and gives the renderer's
     * own controls back. Unset, it plays on arrival unless motion is reduced
     * (the settings gallery). `false` says the reader asked for it to move in
     * this block (VisualBlock: a press of Draw it, or under reduced motion a
     * press of Play): it plays, reduced motion or not.
     */
    still?: boolean;
    /**
     * Called once a still drawing is on its frame, with the call that plays
     * it. Playing hands focus to the drawing's own controls (the Play button
     * that had it is going) unless `focus: false`: a redraw carrying a Play
     * pressed on the picture before it, after the reader moved focus on.
     */
    onStill?: (play: (opts?: { focus?: boolean }) => void) => void;
    /**
     * The reader paused the running drawing (a click on the picture, or the
     * renderer's own pause): it stands where it stopped, and the shell covers
     * it with its Play again; calling `resume` runs it on from that frame and
     * gives the renderer's controls back. Only a host with that Play passes
     * this; without it a click on the picture does nothing (the settings
     * gallery) and a renderer's own pause pauses in place.
     */
    onPaused?: (resume: () => void) => void;
    /**
     * The visual is part of a question the learner is answering. A renderer
     * that can name exact values on request (a graph's crossings and turns)
     * keeps them to itself here, where they could be the answer.
     */
    inQuestion?: boolean;
    /**
     * A picture with no controls that takes no pointer or key (Settings'
     * samples): a renderer adds nothing that waits for one.
     */
    thumbnail?: boolean;
    /**
     * What the learner set inside this block's drawing (a graph's typed x),
     * kept across a redraw of the same source: a new width or theme draws the
     * visual afresh, and the typing must not go with the old picture. A new
     * source starts empty. Absent where nothing redraws (thumbnails, exports).
     */
    keep?: Map<string, unknown>;
}

/**
 * The `surface` names (Markdown's) where a visual sits in a question being
 * answered: a quiz, a check, a drill, a mock exam, a card's front.
 */
const QUESTION_SURFACES: ReadonlySet<string> = new Set([
    'quiz', 'mastery_check', 'mastery-check', 'mock', 'placement', 'drill', 'paper',
    'feed-question', 'feed-recall', 'feed-practice', 'review', 'sight',
]);
export const isQuestionSurface = (surface: string | undefined): boolean => !!surface && QUESTION_SURFACES.has(surface);

/**
 * Renders `code` into `el` (a detached scratch element; the shell swaps it in
 * only on success, so a mid-stream parse failure never wipes the last good
 * render). Must throw on invalid input — the shell shows the error + source.
 * May return a cleanup function (e.g. vega view finalizer).
 */
export type VisualRenderer = (
    el: HTMLElement,
    code: string,
    ctx: VisualContext
) => Promise<void | (() => void)>;

const RENDERERS: Record<string, () => Promise<VisualRenderer>> = {
    mermaid: () => import('./renderMermaid').then(m => m.default),
    vega: () => import('./renderVega').then(m => m.default),
    plot: () => import('./renderPlot').then(m => m.default),
    smiles: () => import('./renderSmiles').then(m => m.default),
    math: () => import('./renderMath').then(m => m.default),
    // Code-as-animation: time-varying visuals as code, never video.
    animation: () => import('./renderAnimation').then(m => m.default),
    p5: () => import('./renderP5').then(m => m.default),
    // A three.js scene the reader turns, built against the toolkit in scene3dKit.ts.
    // three.js loads with it: a failed load is the app's fault, never a repair.
    scene3d: () => import('./renderScene3d').then(async m => { await m.loadThree(); return m.default; }),
    // Interactive widgets: the fence holds a functional SPEC; a queued
    // server-side LLM pass compiles it to sandboxed HTML (see renderWidget).
    widget: () => import('./renderWidget').then(m => m.default),
};

/** Fence language → canonical renderer kind. */
const ALIASES: Record<string, string> = {
    mermaid: 'mermaid',
    vega: 'vega',
    'vega-lite': 'vega',
    vegalite: 'vega',
    chart: 'vega',
    plot: 'plot',
    graph: 'plot',
    'function-plot': 'plot',
    smiles: 'smiles',
    molecule: 'smiles',
    math: 'math',
    latex: 'math',
    katex: 'math',
    tex: 'math',
    animation: 'animation',
    animate: 'animation',
    anim: 'animation',
    smil: 'animation',
    'svg-anim': 'animation',
    'svg-animation': 'animation',
    p5: 'p5',
    p5js: 'p5',
    'p5-js': 'p5',
    sketch: 'p5',
    simulation: 'p5',
    scene3d: 'scene3d',
    '3d': 'scene3d',
    'scene-3d': 'scene3d',
    // Never `three` or `threejs`: a lesson on three.js shows its real code
    // in those fences, and as a brief it would be redrawn as a scene.
    widget: 'widget',
    interactive: 'widget',
    applet: 'widget',
};

/**
 * Kinds that follow a theme change themselves, without being re-rendered.
 *
 * Every other visual bakes the palette into the SVG or canvas it produces, so
 * the only way to re-theme one is to draw it again — cheap, and it loses
 * nothing, because there is nothing in it to lose. A widget is different in
 * exactly that respect: it is the one visual the learner is DOING something
 * with, so redrawing it would discard their slider positions and whatever the
 * simulation was part-way through, and pay a second verification probe to do
 * it. `renderWidget` subscribes to the theme itself and pushes new CSS
 * variables into the live iframe instead; VisualBlock keeps the palette out of
 * its dependency list for these so nothing tears the frame down underneath it.
 */
export const SELF_THEMING_KINDS: ReadonlySet<string> = new Set(['widget']);

/**
 * Kinds whose renderer never reads `ctx.width`: a widget's iframe is 100% of
 * its card and lays itself out. VisualBlock leaves the measured width out of
 * its render dependencies for these, or every resize of the pane would tear
 * the frame down and lose what the learner was doing in it.
 */
export const WIDTH_FREE_KINDS: ReadonlySet<string> = new Set(['widget']);

/** The English key of each kind's label, shown over the drawing through `t()`. */
export const VISUAL_KIND_LABELS: Record<string, string> = {
    mermaid: k("Diagram"),
    vega: k("Chart"),
    plot: k("Graph"),
    smiles: k("Molecule"),
    math: k("Math"),
    animation: k("Animation"),
    p5: k("Simulation"),
    scene3d: k("3D model"),
    widget: k("Interactive"),
};

/** A kind's label inside a sentence ("Couldn't render this diagram"): lower
 *  case only in an English interface. A translation keeps its own case:
 *  German capitalises every noun, and Dutch, Indonesian or Vietnamese open
 *  some of these sentences with the kind. */
export function kindInSentence(label: string, lang: string | undefined): string {
    return (lang || 'en').toLowerCase().startsWith('en') ? label.toLowerCase() : label;
}

/** Returns the canonical visual kind for a fence language, or null if the block is ordinary code. */
export function getVisualKind(language: string | undefined | null): string | null {
    if (!language) return null;
    return ALIASES[language.toLowerCase()] ?? null;
}

/** Fence info strings that mean "this block is just a wrapper", not real code. */
const WRAPPER_INFO = /^(markdown|md|text|txt)?$/i;
const BARE_FENCE = /^\s*```\s*$/;

/**
 * Unwrap a visual fence the model nested inside another fence.
 *
 * Small local models regularly "helpfully" wrap their answer in a code block,
 * producing:
 *
 *     ```                ← bare wrapper fence, no language
 *     ```mermaid
 *     mindmap …
 *     ```                ← closes the WRAPPER (the inner fence never closed)
 *
 * remark then sees one language-less block whose literal text is "```mermaid…",
 * so the diagram never reaches VisualBlock — it renders as dead source. Same
 * class of failure as a bad Mermaid label, so it gets the same treatment: fix it
 * mechanically before parsing rather than hoping the model stops doing it.
 *
 * Deliberately narrow — we only unwrap when the inner fence is a VISUAL language
 * (the case that actually breaks something), so a lesson legitimately showing
 * fenced markdown inside a fence is left alone. The card's Markdown runs it
 * before splitPendingVisual, so a half-streamed wrapped visual still gets the
 * "Generating…" placeholder; the server runs it before reading a lesson's
 * briefs (server/visualAuthor.js), so it draws ahead what the card will show.
 */
export function unwrapWrappedVisualFences(content: string): string {
    if (!content.includes('```')) return content;
    const lines = content.split('\n');
    const drop = new Set<number>();

    for (let i = 0; i < lines.length; i++) {
        const outer = lines[i].match(/^\s*```(.*)$/);
        if (!outer || drop.has(i)) continue;
        const inner = (lines[i + 1] ?? '').match(/^\s*```([\w-]+)\s*$/);
        if (!WRAPPER_INFO.test(outer[1].trim()) || !inner || !getVisualKind(inner[1].toLowerCase())) continue;

        // The wrapper's opening line always goes — including mid-stream, before
        // any closer exists: that leaves an odd fence count, which is exactly
        // what splitPendingVisual reads as "visual still streaming" (placeholder
        // instead of a flash of raw spec).
        drop.add(i);

        // Find the first closing fence after the inner one. It closes the visual
        // (whether the model meant it as the inner or the outer closer). If the
        // very next non-blank line is ANOTHER bare fence, that's the wrapper's
        // now-orphaned closer — it would open a spurious block, so drop it too.
        let k = i + 2;
        while (k < lines.length && !BARE_FENCE.test(lines[k])) k++;
        if (k >= lines.length) continue; // nothing closed yet (still streaming)
        let n = k + 1;
        while (n < lines.length && !lines[n].trim()) n++;
        if (n < lines.length && BARE_FENCE.test(lines[n])) drop.add(n);
        i = k;
    }

    if (!drop.size) return content;
    return lines.filter((_, i) => !drop.has(i)).join('\n');
}

/** Numeric constants a model may write bare into a spec (`"stop": 2*PI`). */
const SPEC_CONSTANTS: Record<string, number> = {
    'Math.PI': Math.PI, PI: Math.PI, pi: Math.PI, 'π': Math.PI, TAU: 2 * Math.PI,
};
const NUM = String.raw`\d+(?:\.\d+)?(?:[eE][+-]?\d+)?`;
const TERM = String.raw`(?:${NUM}|Math\.PI|PI|pi|π|TAU)`;
// An arithmetic expression sitting where a JSON *value* belongs (after ':', '['
// or ','), e.g. `4*PI` or `2 * 3.5`. Requires at least one operator, so plain
// numbers (including 1e-5 and -5) are never touched.
const VALUE_EXPR = new RegExp(
    String.raw`(?<=[:\[,]\s*)-?\(?\s*${TERM}(?:\s*[-+*/^]\s*-?\(?\s*${TERM}\s*\)?)+`,
    'g',
);

/**
 * Evaluate a small arithmetic expression (numbers, PI/TAU, + - * / ^, parens,
 * unary minus). Returns null on anything it doesn't fully understand — the
 * caller then leaves the source text alone rather than guessing.
 */
function evalArithmetic(src: string): number | null {
    const tokens = src.match(new RegExp(String.raw`${TERM}|[-+*/^()]`, 'g'));
    if (!tokens || tokens.join('').replace(/\s/g, '').length !== src.replace(/\s/g, '').length) return null;

    let i = 0;
    const peek = () => tokens[i];
    // expr := term (('+'|'-') term)* ; term := power (('*'|'/') power)*
    // power := unary ('^' power)? ; unary := '-'? primary  (right-assoc power)
    const expr = (): number | null => {
        let left = term();
        if (left === null) return null;
        while (peek() === '+' || peek() === '-') {
            const op = tokens[i++];
            const right = term();
            if (right === null) return null;
            left = op === '+' ? left + right : left - right;
        }
        return left;
    };
    const term = (): number | null => {
        let left = power();
        if (left === null) return null;
        while (peek() === '*' || peek() === '/') {
            const op = tokens[i++];
            const right = power();
            if (right === null) return null;
            left = op === '*' ? left * right : left / right;
        }
        return left;
    };
    const power = (): number | null => {
        const base = unary();
        if (base === null) return null;
        if (peek() !== '^') return base;
        i++;
        const exp = power();
        return exp === null ? null : base ** exp;
    };
    const unary = (): number | null => {
        if (peek() === '-') { i++; const v = unary(); return v === null ? null : -v; }
        const tok = tokens[i++];
        if (tok === undefined) return null;
        if (tok === '(') {
            const v = expr();
            if (v === null || tokens[i++] !== ')') return null;
            return v;
        }
        if (tok in SPEC_CONSTANTS) return SPEC_CONSTANTS[tok];
        const n = Number(tok);
        return Number.isFinite(n) ? n : null;
    };

    const value = expr();
    return i === tokens.length && value !== null && Number.isFinite(value) ? value : null;
}

/**
 * Fold bare arithmetic in JSON *values* down to numbers: `"domain":[0, 4*PI]`
 * → `"domain":[0, 12.566…]`. JSON has no expressions and neither JSON5 nor
 * JSON.parse will take one, so a spec like that dies at parse and burns an LLM
 * repair round-trip on arithmetic we can just do ourselves. VISUALS_GUIDE
 * forbids it; local models do it anyway — so fix it mechanically: the
 * deterministic sanitizer is the front line.
 *
 * Only text OUTSIDE string literals is touched, so expression strings that are
 * *meant* to stay symbolic ("calculate":"datum.x*PI/180", "fn":"sin(x)") are
 * left exactly as written.
 */
export function foldSpecArithmetic(text: string): string {
    let out = '';
    let inString = false;
    let quote = '';
    let segment = '';

    const flush = () => {
        out += segment.replace(VALUE_EXPR, (match) => {
            const value = evalArithmetic(match);
            return value === null ? match : String(value);
        });
        segment = '';
    };

    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (inString) {
            out += ch;
            if (ch === '\\') { out += text[++i] ?? ''; continue; }
            if (ch === quote) inString = false;
            continue;
        }
        if (ch === '"' || ch === "'") {
            flush();
            inString = true;
            quote = ch;
            out += ch;
            continue;
        }
        segment += ch;
    }
    flush();
    return out;
}

/**
 * Parse JSON, falling back to JSON5 on failure. Local LLMs routinely emit
 * "almost JSON" — unquoted keys, trailing commas, single quotes, // comments,
 * bare arithmetic (`4*PI`) — which strict JSON.parse rejects. Arithmetic is
 * folded to numbers first, then JSON5 tolerates the rest, so a slightly sloppy
 * Vega/plot spec still renders instead of throwing. (Deeply broken specs still
 * throw and fall through to the error card / AI repair.)
 */
export async function parseLooseJson(text: string): Promise<unknown> {
    try {
        return JSON.parse(text);
    } catch {
        const folded = foldSpecArithmetic(text);
        try {
            return JSON.parse(folded);
        } catch {
            const JSON5 = (await import('json5')).default;
            return JSON5.parse(folded);
        }
    }
}

const loaded: Record<string, Promise<VisualRenderer>> = {};

export function loadRenderer(kind: string): Promise<VisualRenderer> {
    const factory = RENDERERS[kind];
    if (!factory) return Promise.reject(new Error(`Unknown visual kind: ${kind}`));
    // A failed import is not kept: the next render asks for the chunk again.
    return (loaded[kind] ??= factory().catch((e: unknown) => {
        delete loaded[kind];
        throw e;
    }));
}
