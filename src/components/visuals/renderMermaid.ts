import type { VisualRenderer } from './registry';
import { diagramKind, sanitizeMermaid, inertMermaidSvg, mermaidAsksForPicture, MERMAID_SECURE_KEYS, MERMAID_DOMPURIFY } from './sanitizeMermaid';
import { mermaidThemeVariables } from './mermaidTheme';
import { themeDiagramColours } from './mermaidColours';

let renderSeq = 0;
/** Mermaid's settings are one per page and each diagram brings its own: one is drawn at a time. */
let turn: Promise<unknown> = Promise.resolve();

/**
 * The size a diagram's labels are drawn at, and the smallest size they are
 * allowed to REACH the reader at. Both in CSS px, because that is the unit the
 * question is asked in: "is this readable?" is never a question about scale.
 *
 * `DIAGRAM_FONT_PX` pins Mermaid's own default size (16px) — leaving the size to
 * the library would let a Mermaid upgrade move every diagram's type without a
 * line changing here. `MIN_LABEL_PX` is the app's smallest deliberate text size (12px: badges
 * and counters — see the control vocabulary), and nothing a learner has to READ
 * should go under it.
 */
export const DIAGRAM_FONT_PX = 16;
export const MIN_LABEL_PX = 12;

/**
 * Smallest fraction of its natural size a diagram may be shrunk to in order to
 * fit the container — DERIVED from the two sizes above rather than chosen, so
 * the floor cannot drift away from what it exists to protect.
 *
 * A scale picked directly (0.65, say) is not a legibility floor, it just looks
 * like one: a wide flowchart in a narrow card lands 16px text at about 10px,
 * against 16px body prose.
 *
 * Past the floor we stop scaling and let `.visual-block-stage` (already
 * `overflow-x-auto`) scroll sideways instead: a diagram you pan beats a diagram
 * you can't read.
 */
export const MIN_LEGIBLE_SCALE = MIN_LABEL_PX / DIAGRAM_FONT_PX;

/**
 * Mermaid measures label text by laying the SVG out in a temporary div it
 * appends to <body>, then we drop the result into a `.prose` container. With
 * `fontFamily: 'inherit'` those two places resolve to whatever each inherits —
 * so the width mermaid sized the boxes for is not necessarily the width the
 * text finally paints at, and labels overflow their boxes. Naming the stack
 * explicitly makes measure-time and paint-time the same font. Matches the
 * Tailwind default sans stack the rest of the UI uses.
 */
const DIAGRAM_FONT =
    'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

/** Room between and inside the boxes, on a wide card and where the diagram would run off a narrow one. */
const ROOMY = { wrappingWidth: 200, minNodeWidth: 120, nodeSpacing: 44, rankSpacing: 48, padding: 14, diagramPadding: 8 };
const COMPACT = { wrappingWidth: 84, minNodeWidth: 48, nodeSpacing: 6, rankSpacing: 32, padding: 4, diagramPadding: 4 };
/**
 * A diamond is as wide and as tall as twice its words; a hexagon still says "a
 * question" in the room of a box. One shape per diagram: a single long question
 * makes them all flat, on a narrow card every one is (`always`).
 */
function flatQuestions(src: string, always = false): string {
    if (!/^(?:flowchart|graph)\b/.test(diagramKind(src))) return src;
    const question = /(\w)\{("[^"]*")\}(?!\})/g;
    const long = [...src.matchAll(question)].some(q => q[2].length > 14);
    return always || long ? src.replace(question, '$1{{$2}}') : src;
}
/** Words on an arrow stand on short lines: Mermaid gives them 200 units, wider than the boxes they join. */
const narrowArrowWords = (src: string) => src.replace(/\|"([^"]{15,})"\|/g, (_, words: string) => {
    const lines = [''];
    for (const word of words.trim().split(/\s+/)) {
        const last = lines[lines.length - 1];
        if (last && last.length + word.length >= 14) lines.push(word); else lines[lines.length - 1] = last ? `${last} ${word}` : word;
    }
    return `|"${lines.join('<br/>')}"|`;
});

/**
 * A sequence diagram's columns, from the room there is and how many take part.
 * Mermaid sets them as far apart as the longest message on one line, so two
 * parties with a sentence between them were twice a phone's width; given a
 * width, it wraps the sentence instead.
 */
function sequenceLayout(src: string, room: number) {
    const named = new Set<string>();
    for (const line of src.split('\n').map(l => l.replace(/\s+/g, ' ').trim())) {
        const party = /^(?:participant|actor) ([^@]+?)(?: as .*|@.*)?$/.exec(line);
        const message = /^([^:<>-]+?) ?(?:<<)?--?(?:>>|>|x|\))[+-]? ?([^:<>-]+?) ?:/.exec(line);
        for (const name of (party ?? message)?.slice(1) ?? []) named.add(name);
    }
    const parties = Math.max(2, named.size);
    const side = room < 500 ? 8 : 24;
    // The type may shrink to the floor before anything has to scroll.
    // A tinted band stands a little outside its columns.
    const units = (room < 500 ? room / MIN_LEGIBLE_SCALE : room) - (/^\s*rect\s/m.test(src) ? 24 : 0);
    const column = Math.max(116, Math.min(300, (units - 2 * side) / parties));
    const actorMargin = Math.round(Math.max(16, column * 0.3));
    // The padding also lets a message run past its lifelines by as much on each
    // side, and at 0 Mermaid draws a message's second line over its first.
    return { wrap: true, wrapPadding: 4, width: Math.round(column - actorMargin * (parties - 1) / parties), actorMargin, diagramMarginX: side, diagramMarginY: 8, messageMargin: 34 };
}

/** How many arrows run through a group's title when it stands at x, y; NaN when the title cannot be measured. */
function arrowsThrough(group: Element, x: number, y: number, title: Element): number {
    const words = title.querySelector('foreignObject');
    const w = parseFloat(words?.getAttribute('width') || ''), h = parseFloat(words?.getAttribute('height') || '');
    // A title written as SVG text (htmlLabels off) has no size to read.
    if (!(w > 0 && h > 0)) return NaN;
    // The group's own arrows, drawn in the same coordinates as its title.
    const arrows = group.closest('.root')?.querySelectorAll<SVGPathElement>(':scope > .edgePaths path') ?? [];
    return Array.from(arrows).filter(path => {
        // A curve stays inside the box round the points it is written with, and
        // walking along one is slow: only an arrow that may cross is walked.
        const at = (path.getAttribute('d') || '').match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/gi)?.map(Number) ?? [];
        const beside = (from: number, low: number, high: number) => {
            const side = at.filter((_, i) => i % 2 === from);
            return !side.length || Math.max(...side) < low || Math.min(...side) > high;
        };
        if (beside(0, x, x + w) || beside(1, y, y + h)) return false;
        const length = path.getTotalLength();
        for (let d = 0; d <= length; d += 8) {
            const p = path.getPointAtLength(d);
            if (p.x > x && p.x < x + w && p.y > y && p.y < y + h) return true;
        }
        return false;
    }).length;
}

/** Diagrams (flowchart, sequence, state, ER, mindmap, timeline, gantt, …) via Mermaid. */
const renderMermaid: VisualRenderer = async (el, code, ctx) => {
    const mermaid = (await import('mermaid')).default;

    // Deterministically fix the label-grammar breakers small models emit
    // (unquoted parens/Greek/superscripts, <br/>, cosmetic style lines) before
    // parsing — model-independent, so the LLM repair loop only handles the rest.
    const safe = themeDiagramColours(sanitizeMermaid(code), ctx.palette);
    if (mermaidAsksForPicture(safe)) {
        throw new Error('the diagram asks for a picture (an image shape); diagrams here draw no pictures, so use a plain shape with a label instead.');
    }

    // Mermaid has THREE colour ramps, not one, and each is read by different
    // diagram kinds — see mermaidTheme.ts, which owns the whole mapping and the
    // one rule that keeps it honest (a fill is never chosen without its label).
    //
    // `base` is the only base theme that takes these variables as given.
    // `neutral` is Mermaid's GREYSCALE ramp: a mindmap of six branches would
    // draw six identical grey boxes, on a page whose whole point is to tell
    // them apart.
    const configure = (room: typeof ROOMY) => mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        // A diagram's own directive may not re-theme it or loosen the label
        // sanitiser, and label HTML keeps formatting only (sanitizeMermaid.ts).
        secure: MERMAID_SECURE_KEYS,
        dompurifyConfig: MERMAID_DOMPURIFY,
        theme: 'base',
        // Mermaid 12 lays these kinds out with ELK, draws the `neo` look and
        // wraps flowchart labels at 120px unless told otherwise. Every diagram
        // already stored in a library was written and judged under dagre,
        // classic and 200px, and the label floor and the three-ramp theme were
        // measured there, so the look and the layout stay as they were. The
        // layout is pinned per kind, not globally: a global one is an explicit
        // request that mindmaps obey too, and they were never laid out by dagre.
        look: 'classic',
        flowchart: { layout: 'dagre', ...room },
        sequence: sequenceLayout(safe, ctx.width),
        state: { layout: 'dagre', nodeSpacing: room.nodeSpacing, rankSpacing: room.rankSpacing },
        class: { layout: 'dagre' },
        er: { layout: 'dagre' },
        requirement: { layout: 'dagre' },
        fontFamily: DIAGRAM_FONT,
        // Pinned, not inherited: MIN_LEGIBLE_SCALE is derived from this number,
        // so leaving it to Mermaid's default would let a library upgrade move
        // the floor without moving the constant that documents it.
        fontSize: DIAGRAM_FONT_PX,
        themeVariables: mermaidThemeVariables(ctx.palette),
    });

    const layOut = async () => {
        configure(ROOMY);

        // Validate first: parse() throws with a line-precise message on bad syntax,
        // while render() can leave error artifacts in the DOM.
        await mermaid.parse(safe);

        // Mermaid needs the SVG in the live DOM to measure text, so it appends a
        // temporary <div id="d{id}"> to <body>. It usually removes it, but on an
        // interrupted/overlapping render (streaming) the node leaks — accumulating
        // full-size diagrams in <body> that grow the page and thrash the scrollbar.
        // Use a known id prefix (so index.css can pull the temp node out of layout
        // flow) and delete it ourselves in finally to be certain it's gone.
        const lay = async (source: string) => {
            const id = `visual-mermaid-${++renderSeq}`;
            try {
                const { svg } = await mermaid.render(id, source);
                const drawn = inertMermaidSvg(svg);
                return { drawn, width: drawn.querySelector('svg')?.viewBox?.baseVal?.width || 0 };
            } finally {
                document.getElementById(`d${id}`)?.remove();
            }
        };
        let laid = await lay(flatQuestions(safe));
        // Wider than the card even at the smallest readable type: laid out again
        // with narrower boxes closer together, so a phone shows it whole or nearly.
        if (ctx.width > 0 && laid.width * MIN_LEGIBLE_SCALE > ctx.width) {
            configure(COMPACT);
            // The first drawing stands if the closer one fails.
            const closer = await lay(narrowArrowWords(flatQuestions(safe, true))).catch(() => null);
            if (closer && closer.width > 0 && closer.width < laid.width) laid = closer;
        }
        return laid.drawn;
    };
    const mine = turn.then(layOut);
    turn = mine.catch(() => {});
    el.replaceChildren(await mine);

    const svgEl = el.querySelector('svg');
    if (svgEl) {
        // Mermaid centres a group's title, where the arrow into the group's
        // first box comes down through the words: it starts at the left edge,
        // as far in as it is in the middle where the words fill the group. A
        // title turned on its side, or written from the right, stays, and so does
        // one more arrows would run through at the left, or one with no size.
        for (const group of Array.from(svgEl.querySelectorAll('.cluster'))) {
            const box = group.querySelector(':scope > rect'), title = group.querySelector(':scope > .cluster-label');
            const at = /^\s*translate\(\s*([-\d.]+)[\s,]+([-\d.]+)\s*\)\s*$/.exec(title?.getAttribute('transform') || '');
            if (!box || !title || !at || group.hasAttribute('transform') || /[\u0590-\u08ff]/.test(title.textContent || '')) continue;
            const left = parseFloat(box.getAttribute('x') || '');
            const struck = (x: number) => arrowsThrough(group, x, parseFloat(at[2]), title);
            if (parseFloat(at[1]) > left + 10 && struck(left + 10) <= struck(parseFloat(at[1]))) title.setAttribute('transform', `translate(${left + 10}, ${at[2]})`);
        }
        svgEl.style.height = 'auto';
        svgEl.style.display = 'block';
        svgEl.style.margin = '0 auto';

        // Size against the diagram's natural width instead of a blanket
        // `max-width: 100%`, which shrank a wide diagram by however much the
        // container demanded — unbounded, so on a phone the labels vanished.
        //
        // Target width, for natural N, floor F = N·MIN_LEGIBLE_SCALE and
        // container C:  W = min(N, max(C, F))
        //   N ≤ C          → N   (fits; never upscale past natural size)
        //   N > C ≥ F      → C   (shrink to fit — still legible)
        //   N > C, C < F   → F   (hold at the floor; the stage scrolls)
        //
        // Written as CSS rather than solved here in JS on a measured width,
        // because `100%` is then resolved by the browser at LAYOUT time: it
        // stays right when the phone rotates, when the panel is resized, and —
        // the case that actually bites — when the diagram renders inside a
        // hidden tab, where VisualBlock can only measure 0 and falls back to a
        // guessed 600px. A number computed now would be wrong by the time the
        // learner looks at it; this expression can't be.
        const natural = svgEl.viewBox?.baseVal?.width || 0;
        if (natural > 0) {
            const floor = Math.round(natural * MIN_LEGIBLE_SCALE);
            // `none` is required to beat `.visual-block-stage svg { max-width:
            // 100% }` in index.css, which would otherwise re-shrink it.
            svgEl.style.maxWidth = 'none';
            svgEl.style.width = `min(${natural}px, max(100%, ${floor}px))`;
        } else {
            // No viewBox to reason about — keep the old fit-to-width behaviour.
            svgEl.style.maxWidth = '100%';
        }
    }
};

export default renderMermaid;
