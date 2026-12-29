// Mechanical front line for ```animation blocks (animated SVG): deterministic
// sanitizers run before parse, LLM repair is the fallback.
//
// Local models wrap SVG in prose, forget xmlns, leave tags unclosed, or emit
// near-XML the strict parser rejects. The ladder here recovers everything
// mechanically recoverable, then scrubs the result (scripts, event handlers,
// external refs) — the output is inert markup that can only draw and animate.

import DOMPurify from 'dompurify';
import { hasCssAnimation } from './svgFrames';

/**
 * Grab the <svg>…</svg> span out of any surrounding prose/fence debris.
 * A model that restarts emits several <svg> roots in one fence; take the LAST
 * complete one (its final attempt), and reject the multi-root case loudly so
 * the repair loop collapses it back to a single clean block.
 *
 * A MISSING </svg> means the source was cut off mid-drawing (the model ran out
 * of budget, or a length cap sliced the message). That must throw: the HTML
 * parse ladder below would otherwise auto-close every dangling tag and render
 * the fragment as a perfectly valid HALF-DRAWN scene — no error, no repair, a
 * wave with five particles instead of fifteen. Silence is the bug.
 */
function extractSvg(code: string): string {
    const opens = (code.match(/<svg[\s>]/gi) || []).length;
    if (opens === 0) throw new Error('no <svg> element found — output one complete <svg viewBox="…" xmlns="http://www.w3.org/2000/svg"> element.');
    if (opens > 1) {
        throw new Error('the block contains more than one <svg> — you restarted or second-guessed. Emit exactly ONE finished <svg>, no alternatives, no planning notes.');
    }
    const start = code.search(/<svg[\s>]/i);
    const end = code.lastIndexOf('</svg>');
    if (end === -1) {
        throw new Error('the <svg> is never closed — the drawing was cut off partway through. Emit ONE complete <svg>…</svg>; keep the scene compact enough to finish it (fewer repeated elements, shorter attribute lists).');
    }
    return code.slice(start, end + '</svg>'.length);
}

/**
 * A reasoning-leak dump (the model narrating "let's try… no… okay…" inside
 * <!-- --> comments) renders as an empty scene but pollutes Source/Copy and
 * bloats the repair prompt. Comments never draw, so strip them unconditionally;
 * but when the comment text dwarfs the real markup it is a chain-of-thought
 * spill, not a stray note — throw so the repair loop re-emits a clean spec.
 */
function stripComments(svg: SVGSVGElement): void {
    const doc = svg.ownerDocument;
    const walker = doc.createTreeWalker(svg, NodeFilter.SHOW_COMMENT);
    const comments: Comment[] = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) comments.push(n as Comment);

    const commentChars = comments.reduce((sum, c) => sum + (c.textContent?.length ?? 0), 0);
    const markupChars = svg.innerHTML.length - commentChars;
    comments.forEach(c => c.remove());

    if (commentChars > markupChars && commentChars > 200) {
        throw new Error('the SVG is mostly comments — planning/reasoning prose leaked into the block. Output ONLY the finished markup: no comments, no notes, no "let\'s try…".');
    }
}

/**
 * Parse ladder: strict XML first; on failure re-parse as HTML (the HTML parser
 * auto-closes tags and knows SVG's camelCase names — animateMotion,
 * attributeName, repeatCount — via its adjustment tables) and serialize back.
 */
function parseSvg(src: string): SVGSVGElement {
    const parser = new DOMParser();

    const xml = parser.parseFromString(src, 'image/svg+xml');
    // In the SVG namespace only: `<svg viewBox=…>` with no xmlns parses, but
    // as an element of no namespace, which draws nothing; the HTML parse
    // below puts it in the SVG namespace.
    if (!xml.querySelector('parsererror') && xml.documentElement.tagName.toLowerCase() === 'svg'
        && xml.documentElement.namespaceURI === 'http://www.w3.org/2000/svg') {
        return xml.documentElement as unknown as SVGSVGElement;
    }

    const html = parser.parseFromString(src, 'text/html');
    const recovered = html.querySelector('svg');
    if (!recovered) {
        const detail = xml.querySelector('parsererror')?.textContent?.split('\n')[0]?.trim();
        throw new Error(`the SVG is not well-formed${detail ? ` (${detail})` : ''} — close every tag and quote every attribute.`);
    }
    const reparsed = parser.parseFromString(new XMLSerializer().serializeToString(recovered), 'image/svg+xml');
    if (reparsed.querySelector('parsererror')) {
        throw new Error('the SVG is not well-formed — close every tag and quote every attribute.');
    }
    return reparsed.documentElement as unknown as SVGSVGElement;
}

/**
 * `<animate attributeName="transform" type="translate" values="0,0; 0,-20">` is
 * the single most common animation failure: `transform` is not animatable by
 * <animate> (and `type` only exists on <animateTransform>), so the browser
 * silently ignores it — the scene renders perfectly and sits perfectly still.
 * A still "animation" throws no error, so the repair loop never fires; nothing
 * catches it but the learner. Rewrite the element to <animateTransform>, which
 * is what the model meant, keeping every other attribute.
 *
 * The transform type comes from `type` if present, else from function syntax in
 * the values (`translate(…)`, `rotate(…)`) — those wrappers are then stripped,
 * since animateTransform takes bare arguments. If neither says what kind of
 * transform it is, we can't guess: throw and let the repair loop rewrite it.
 */
const TRANSFORM_TYPES = ['translate', 'rotate', 'scale', 'skewX', 'skewY'];

function fixTransformAnimations(svg: SVGSVGElement): void {
    const broken = Array.from(svg.querySelectorAll('animate[attributeName="transform"]'));
    for (const el of broken) {
        const valueAttrs = ['values', 'from', 'to', 'by'] as const;
        const declared = el.getAttribute('type');
        const inferred = TRANSFORM_TYPES.find(t =>
            valueAttrs.some(a => new RegExp(`\\b${t}\\s*\\(`).test(el.getAttribute(a) || '')),
        );
        const type = TRANSFORM_TYPES.find(t => t === declared) ?? inferred;
        if (!type) {
            throw new Error(
                '<animate attributeName="transform"> cannot animate a transform — use <animateTransform attributeName="transform" type="translate|rotate|scale" values="0 0; 10 0; 0 0"> instead (bare arguments, no translate(...) wrapper).',
            );
        }

        const fixed = svg.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'animateTransform');
        for (const attr of Array.from(el.attributes)) fixed.setAttribute(attr.name, attr.value);
        fixed.setAttribute('type', type);
        // animateTransform values are bare arguments: "0 0; 10 0" — unwrap any
        // translate(0,0)/rotate(45) function syntax the model used.
        for (const a of valueAttrs) {
            const raw = el.getAttribute(a);
            if (raw) fixed.setAttribute(a, raw.replace(new RegExp(`\\b${type}\\s*\\(([^)]*)\\)`, 'g'), '$1'));
        }
        el.replaceWith(fixed);
    }
}

/**
 * SMIL timing lists the browser refuses SILENTLY.
 *
 * A generated animation can fail to move at all, or barely move, because of a
 * list problem rather than a drawing problem — `keyTimes="0 0.5 1"` written
 * with spaces, a `keyTimes` that ends at 0.82 (the model meant "hold there
 * until the loop restarts"), one entry fewer than `values`. SMIL's rule is that
 * an invalid timing list disables THAT animation entirely, with no error, so
 * the cars sit at their start positions for six seconds and the pebble is
 * "stuck in the top-left corner". A person then reports "nothing moves", the
 * drawer is asked to fix a fault it cannot see, and the next attempt carries
 * the same slip.
 *
 * Repaired where the intent is unambiguous (separators, a missing leading 0,
 * a hold at the end), thrown where it is not, so the repair loop is handed the
 * exact list. Runs at render time, so it reaches every drawing already cached.
 */
function fixTimingLists(svg: SVGSVGElement): void {
    for (const a of Array.from(svg.querySelectorAll('animate, animateTransform, animateMotion'))) {
        const tag = a.tagName;
        const name = a.getAttribute('attributeName') || (tag === 'animateMotion' ? 'motion' : '?');
        if (!a.getAttribute('dur')) {
            throw new Error(`<${tag} attributeName="${name}"> has no dur — an animation without a duration never runs; give it dur="4s" (the same dur as the rest of the scene).`);
        }
        const rawTimes = a.getAttribute('keyTimes');
        if (rawTimes == null) continue;
        const times = rawTimes.split(/[;\s]+/).filter(Boolean).map(Number);
        if (!times.length || times.some(n => !Number.isFinite(n) || n < 0 || n > 1)) {
            throw new Error(`<${tag} attributeName="${name}"> keyTimes="${rawTimes}" is not a semicolon-separated list of numbers from 0 to 1.`);
        }
        const rawValues = a.getAttribute('values');
        const values = rawValues != null ? rawValues.split(';').map(s => s.trim()).filter(Boolean) : null;
        const discrete = (a.getAttribute('calcMode') || '').toLowerCase() === 'discrete';

        if (times[0] !== 0) {
            times.unshift(0);
            values?.unshift(values[0]);
        }
        // "…;0.82" means hold there until the loop restarts — the one reading
        // that keeps every other keyframe where the author put it.
        if (!discrete && times[times.length - 1] < 1) {
            times.push(1);
            if (values && values.length === times.length - 1) values.push(values[values.length - 1]);
        }
        // A count mismatch is cut to the shorter list. Guessing which entry
        // the author dropped is impossible, but every keyframe that survives is
        // one they wrote, and an animation running on n−1 of its keyframes
        // beats one the browser switches off, which freezes that part.
        if (values && values.length !== times.length) {
            const n = Math.min(values.length, times.length);
            values.length = n;
            times.length = n;
            if (!discrete) times[n - 1] = 1;
        }
        for (let i = 1; i < times.length; i++) {
            if (times[i] < times[i - 1]) {
                throw new Error(`<${tag} attributeName="${name}"> keyTimes must never decrease (${times[i - 1]} is followed by ${times[i]}).`);
            }
        }
        a.setAttribute('keyTimes', times.join(';'));
        if (values) a.setAttribute('values', values.join(';'));

        // keySplines pairs with the INTERVALS, one fewer than the keyTimes; a
        // wrong count disables the animation too. Falling back to linear keeps
        // the motion and loses only the easing.
        const splines = a.getAttribute('keySplines');
        if (splines != null) {
            const count = splines.split(';').map(s => s.trim()).filter(Boolean).length;
            if (count !== times.length - 1) {
                a.removeAttribute('keySplines');
                if ((a.getAttribute('calcMode') || '').toLowerCase() === 'spline') a.removeAttribute('calcMode');
            }
        }
    }
}

/**
 * A reference to anything outside the document, in CSS: a `url()` that is not
 * a `#fragment`, and `image-set()`, which also takes a bare string. Replaced
 * with `none`, which every property that takes one of these accepts.
 *
 * The fragment check looks past an opening quote: a browser serializes
 * `fill: url(#g)` back as `url("#g")`, and a pattern that tested the character
 * after an optional quote backtracked to "no quote" and turned every quoted
 * reference to the drawing's own gradient, marker or clip into `none`. The
 * lookahead restarts at the whitespace so backtracking the leading `\s*` cannot
 * slip past it either.
 *
 * A bracket left open at the end counts as closed, as it does in a browser.
 */
const EXTERNAL_CSS_REF = /(?:-webkit-)?image-set\([^)]*(?:\)|$)|url\(\s*(?!\s*['"]?#)[^)]*(?:\)|$)/gi;
const stripExternalCss = (css: string) => css.replace(/@import[^;]*;?/gi, '').replace(EXTERNAL_CSS_REF, 'none');

const NAMES_RESOURCE = /url\(|image-set\(/i;
/** The text a CSS parser reads: `\75rl(` is `url(`. */
const readCssEscapes = (css: string) => css.replace(/\\(?:([0-9a-f]{1,6})(?:\r\n|\s)?|([^\n]))/gi, (_, hex, ch) => {
    if (!hex) return ch;
    const code = parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd';
});
/**
 * Does it name a resource only once its escapes are read? Nobody draws like
 * that: what does goes whole. Read again until nothing is left to read, as a
 * name the parser has decoded once may be written out and parsed again.
 */
const hidesResource = (css: string) => {
    const named = (text: string) => text.split(NAMES_RESOURCE).length;
    const plain = named(css);
    for (let pass = 0; css.includes('\\'); pass++) {
        const read = readCssEscapes(css);
        if (read === css) return false;
        if (named(read) > plain || pass > 8) return true;
        css = read;
    }
    return false;
};

/** Attributes whose value a SMIL element may REWRITE: none that can navigate or run. */
const isDangerousTarget = (attributeName: string | null) => {
    const name = String(attributeName || '').trim().toLowerCase().replace(/^xlink:/, '');
    return name === 'href' || name.startsWith('on');
};

/**
 * What a drawing may contain, as a list of what is ALLOWED rather than of what
 * is not. The scene is mounted inline, in the app's own document, so anything
 * that survives here is the page's: a list of forbidden names has to foresee
 * every element that can run, load or navigate, in every namespace an XML
 * parse admits. `<html:img src=…>` inside a `<g>` is an HTML image in the
 * page, and it fetches whether or not it is drawn; `<FOREIGNOBJECT>` is not
 * the element `foreignObject` names, in XML. An allowlist does not have to
 * foresee them: what is not a known SVG drawing element in the SVG namespace
 * does not come through.
 *
 * DOMPurify's SVG profiles, plus the three animation elements it holds out by
 * default. It holds `animate` and `set` out because they can REWRITE an
 * attribute, and `use` because it can pull in a reference: the SMIL check in
 * `scrub` refuses an animation of a link or a handler, and the href rule
 * there keeps every reference inside this document. `from`/`to`/`by` and
 * `calcMode` are SMIL's own value attributes, absent from its attribute list.
 */
const DRAWING_ALLOWLIST = {
    IN_PLACE: true,
    USE_PROFILES: { svg: true, svgFilters: true },
    ADD_TAGS: ['animate', 'set', 'use'],
    ADD_ATTR: ['from', 'to', 'by', 'calcMode'],
    // Its DOM-clobbering guard drops an id that names a property of `document`
    // (`title`, `body`, `links`), which a drawing's gradient or `<use>` target
    // may well be called; only SVG elements remain, and an SVG element's id
    // is not one of `document`'s named properties.
    SANITIZE_DOM: false,
};

/**
 * An instance of our own, never the package's shared default: mermaid uses
 * that one too, and a hook or config set on it would apply here.
 */
let purifier: ReturnType<typeof DOMPurify> | null = null;
const purify = () => (purifier ??= DOMPurify(window));

/** Defense-in-depth scrub: the result may draw and animate, nothing else. */
function scrub(svg: SVGSVGElement): void {
    // An animation may move and recolour; it may not rewrite a link. `<set
    // attributeName="href" to="javascript:…">` on an `<a>` passes every
    // per-attribute check below (the payload is in `to`/`values`, and a list
    // like "0;javascript:…" does not even START with the scheme). Before the
    // allowlist, which drops such an attributeName but keeps the element, and
    // so would leave its payload behind to be read by whatever runs next.
    svg.querySelectorAll('animate, set, animateTransform, animateMotion').forEach(a => {
        if (isDangerousTarget(a.getAttribute('attributeName'))) a.remove();
    });
    // Only drawing elements and drawing attributes remain (DRAWING_ALLOWLIST);
    // everything below narrows what those may still say.
    purify().sanitize(svg, DRAWING_ALLOWLIST);

    const all = [svg, ...Array.from(svg.querySelectorAll('*'))];
    for (const el of all) {
        for (const attr of Array.from(el.attributes)) {
            const name = attr.name.toLowerCase();
            const value = attr.value.trim().toLowerCase();
            // Event handlers and javascript: / data: URLs.
            if (name.startsWith('on') || value.startsWith('javascript:') || value.startsWith('data:text')) {
                el.removeAttribute(attr.name);
                continue;
            }
            // hrefs may only point inside the document (#gradient, #path-id).
            if ((name === 'href' || name === 'xlink:href') && !attr.value.trim().startsWith('#')) {
                el.removeAttribute(attr.name);
                continue;
            }
            // `fill="url(https://…)"`, `filter=`, `mask=`, `marker-start=`, a
            // `style` attribute: every presentation attribute can name a
            // resource, and each one is a request when the scene is drawn.
            if (hidesResource(attr.value)) {
                el.removeAttribute(attr.name);
                continue;
            }
            if (NAMES_RESOURCE.test(attr.value)) {
                const next = stripExternalCss(attr.value);
                if (next !== attr.value) el.setAttribute(attr.name, next);
            }
        }
    }

    // An inline play state yields to the host's pause.
    yieldInlinePlayState(svg);

    // <style> is allowed (CSS keyframe animations) but must not reach the
    // network, and must not reach the PAGE: an inline SVG's stylesheet is the
    // document's, so `.flex{display:none}` or its own `@keyframes spin` (the
    // name every loading spinner in the app animates by) would restyle the app.
    // Scoped to this one drawing.
    scopeStyles(svg);
}

let idSeq = 0;
/**
 * Give one drawing's ids a name of their own. Two scenes on a page both call a
 * gradient "metal" or a part "tooth", and `url(#metal)` or `<use href="#tooth">`
 * means the FIRST on the page: the second would be painted with the other's.
 */
export function ownIds(svg: SVGSVGElement): void {
    const all = [svg, ...Array.from(svg.querySelectorAll('*'))];
    const own = new Set(all.map(el => el.id).filter(id => /^[a-z_\u0080-\uffff][\w.\-\u0080-\uffff]*$/i.test(id)));
    if (!own.size) return;
    // No hyphen: in begin="a-i1.end" a browser reads it as a minus, and the animation never starts.
    const tag = `_i${(++idSeq).toString(36)}`;
    // As it is written, in CSS and in begin= too: `gear\.1` is the part "gear.1".
    const tagged = (written: string) => (own.has(written.replace(/\\(.)/g, '$1')) ? written + tag : written);
    const inUrls = (text: string) => text.replace(/(url\(\s*["']?#)([^"')\s]+)/gi, (_, open: string, id: string) => open + tagged(id));
    const inSelectors = (text: string) => text
        .replace(/#((?:[\w-]|[\u0080-\uffff]|\\.)+)/g, (_, id: string) => `#${tagged(id)}`)
        .replace(/(\[id=["']?)([^"'\]]+)/gi, (_, open: string, id: string) => open + tagged(id));
    for (const el of all) {
        for (const { name, value } of Array.from(el.attributes)) {
            let next = inUrls(value);
            if (name === 'id') next = tagged(value);
            else if (/^aria-(?:labelledby|describedby)$/.test(name)) next = value.split(/\s+/).map(tagged).join(' ');
            // begin="slide.end+0.5s": an animation that waits for another.
            else if (name === 'begin' || name === 'end') next = value.replace(/((?:[\w-]|[\u0080-\uffff]|\\.)+)(?=\.[a-z])/gi, tagged);
            else if (/href$/.test(name)) next = value.replace(/^(\s*#)(\S+)/, (_, open: string, id: string) => open + tagged(id));
            if (next !== value) el.setAttribute(name, next);
        }
        // Selectors run up to each brace; a colour or a variable stands inside a rule.
        if (el.localName === 'style') el.textContent = inUrls((el.textContent || '').replace(/[^{};]*\{/g, inSelectors));
    }
}

let scopeSeq = 0;
/** Attribute that marks one drawing's root, so its stylesheet can say "only here". */
const SCOPE_ATTR = 'data-vb-scope';

/** Split a selector list on its TOP-LEVEL commas (`:is(a, b)` stays whole). */
function splitSelectors(list: string): string[] {
    const out: string[] = [];
    let depth = 0, start = 0;
    for (let i = 0; i < list.length; i++) {
        const c = list[i];
        if (c === '(' || c === '[') depth++;
        else if (c === ')' || c === ']') depth--;
        else if (c === ',' && depth === 0) { out.push(list.slice(start, i)); start = i + 1; }
    }
    out.push(list.slice(start));
    return out.map(s => s.trim()).filter(Boolean);
}

/**
 * Rewrite a scene's stylesheets so they reach only the scene.
 *
 * Parsed by the browser's own CSS parser (a `<style>` in an inert HTML
 * document — no network, no rendering), because a hand tokenizer is exactly
 * what a CSS escape (`\75 rl(`) walks past; the parser has already resolved
 * those by the time a rule is read back (all but `declarations` below). Then rebuilt from the rules it
 * understood:
 *   - each selector is prefixed by the drawing's own scope attribute (a
 *     selector naming `svg` or `:root` means the drawing itself);
 *   - `@keyframes` get a per-drawing name, and every `animation-name` in the
 *     sheet and in `style` attributes (the root's too) follows it;
 *   - `@media` / `@supports` keep their condition, with their rules scoped;
 *   - everything else (`@import`, `@font-face`, `@namespace`, `@page`) is
 *     dropped — none of it draws, and two of them fetch.
 */
function scopeStyles(svg: SVGSVGElement): void {
    const sheets = Array.from(svg.querySelectorAll('style'));
    if (!sheets.length) return;
    const scope = `a${(++scopeSeq).toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    svg.setAttribute(SCOPE_ATTR, scope);
    const root = `[${SCOPE_ATTR}="${scope}"]`;
    const scopeSelector = (sel: string) => {
        const head = /^(?::root|svg)(?![\w-])/i.exec(sel);
        return head ? `${root}${sel.slice(head[0].length)}` : `${root} ${sel}`;
    };

    // A constructed sheet is parsed and never applied to anything, and
    // replaceSync ignores @import rather than fetching it. An engine without
    // one falls back to a <style> in an inert document.
    const parseRules = (text: string): CSSRule[] => {
        try {
            const sheet = new CSSStyleSheet();
            sheet.replaceSync(text);
            return Array.from(sheet.cssRules);
        } catch { /* no constructable sheets here */ }
        const doc = document.implementation.createHTMLDocument('');
        const el = doc.createElement('style');
        el.textContent = text;
        doc.head.appendChild(el);
        return Array.from((el.sheet as CSSStyleSheet | null)?.cssRules || []);
    };
    const renamed = new Map<string, string>();
    const parsed = sheets.map(style => {
        const rules = parseRules(style.textContent || '');
        // Keyframe names are collected across every sheet first: a rule in one
        // <style> may animate by a name another declares.
        for (const r of rules) {
            if (r.type === 7 /* KEYFRAMES_RULE */) {
                const name = (r as CSSKeyframesRule).name;
                // A quoted name may hold anything, a whole rule too.
                const own = /^[a-z_][\w-]*$/i.test(name) ? `${name}-${scope}` : `${scope}-${renamed.size}`;
                if (!renamed.has(name)) renamed.set(name, own);
            }
        }
        return rules;
    });

    const renameAnimations = (value: string) => value.split(',').map(part =>
        part.replace(/[^\s,]+/g, tok => renamed.get(tok) ?? tok)).join(',');
    const declarations = (style: CSSStyleDeclaration): string => {
        const out: string[] = [];
        for (let i = 0; i < style.length; i++) {
            const prop = style[i];
            // So may a variable's, written in escapes.
            if (/[^\w\-\u0080-\uffff]/.test(prop)) continue;
            let value = style.getPropertyValue(prop);
            // `--x` and a value with var() come back as they were written.
            if (hidesResource(value)) continue;
            // The whole value: cut out of the middle, a reference can take a quote with it.
            if (stripExternalCss(value) !== value) value = 'none';
            if (prop === 'animation-name' || prop === 'animation') value = renameAnimations(value);
            const important = style.getPropertyPriority(prop) ? ' !important' : '';
            out.push(`${prop}: ${value}${important};`);
        }
        return out.join(' ');
    };
    const emit = (rules: CSSRule[]): string => rules.map(r => {
        switch (r.type) {
            case 1 /* STYLE_RULE */: {
                const rule = r as CSSStyleRule;
                return `${splitSelectors(rule.selectorText).map(scopeSelector).join(', ')} { ${declarations(rule.style)} }`;
            }
            case 7 /* KEYFRAMES_RULE */: {
                const rule = r as CSSKeyframesRule;
                const frames = Array.from(rule.cssRules).map(f =>
                    `${(f as CSSKeyframeRule).keyText} { ${declarations((f as CSSKeyframeRule).style)} }`);
                return `@keyframes ${renamed.get(rule.name)} { ${frames.join(' ')} }`;
            }
            case 4 /* MEDIA_RULE */:
                return `@media ${(r as CSSMediaRule).media.mediaText} { ${emit(Array.from((r as CSSMediaRule).cssRules))} }`;
            case 12 /* SUPPORTS_RULE */:
                return `@supports ${(r as CSSSupportsRule).conditionText} { ${emit(Array.from((r as CSSSupportsRule).cssRules))} }`;
            default:
                return '';
        }
    }).filter(Boolean).join('\n');

    sheets.forEach((style, i) => {
        const css = emit(parsed[i]);
        // Every value is clean by now: a reference left is in a selector or a condition.
        style.textContent = hidesResource(css) || stripExternalCss(css) !== css ? '' : css;
    });

    if (renamed.size) {
        for (const css of inlineStyles(svg)) {
            const name = css.getPropertyValue('animation-name');
            if (name) css.setProperty('animation-name', renameAnimations(name), css.getPropertyPriority('animation-name'));
        }
    }
}

/** The `style` attribute of every element of a drawing, its root included. */
function inlineStyles(svg: SVGSVGElement): CSSStyleDeclaration[] {
    return [svg, ...Array.from(svg.querySelectorAll('[style]'))]
        .filter(el => el.hasAttribute('style'))
        .map(el => (el as SVGElement).style)
        .filter(Boolean);
}

/**
 * An `animation-play-state` in a `style` attribute keeps its value and loses
 * its `!important`: the host pauses a drawing with an `!important` sheet rule
 * (renderAnimation.ts), and an important inline declaration outranks every
 * sheet rule, a layered one too. On every element, the root too, and in a
 * scene with no stylesheet: an inline animation can run by a keyframes name of
 * the page's own.
 *
 * `all: … !important` sets the play state as well, and Chromium reads the
 * longhand's priority as '' under it. Nothing can take it out and leave the
 * rest as written: `removeProperty('all')` takes the animation and fill
 * written after it too, and a rebuild reads what Chromium reports under it (a
 * custom property as `initial`, a longhand of a `var()` shorthand as ''). So
 * such a drawing goes back to its author, as the repair loop does with any
 * drawing it cannot fix.
 */
function yieldInlinePlayState(svg: SVGSVGElement): void {
    for (const css of inlineStyles(svg)) {
        if (css.getPropertyPriority('all')) {
            throw new Error('a style attribute sets `all` with !important, which keeps the drawing moving while the reader has paused it: remove that `all` and set only the properties the element needs.');
        }
        if (css.getPropertyPriority('animation-play-state')) css.setProperty('animation-play-state', css.getPropertyValue('animation-play-state'));
    }
}

/**
 * Sanitize an ```animation block into an inert, sized SVG element.
 * Throws a descriptive error (feeds the repair loop) on unrecoverable input.
 */
/**
 * Label text the author drew too small, raised to the floor the brief already
 * asked for.
 *
 * The brief says "nothing important is drawn smaller than 12 units" against the
 * ~600-unit viewBox it also asks for. Authors often draw labels under it — 8,
 * 9, 10 and 11 units — and the scene is then SHRUNK again to fit a card, so
 * the text can reach a reader far under 12px.
 *
 * Enforced here rather than prompted for a third time: this is a rule the
 * author is given and does not always follow, and a deterministic fix beats a
 * repair round-trip (the doctrine the rest of this file is built on).
 *
 * The floor is PROPORTIONAL to the viewBox, not an absolute unit count — units
 * mean nothing on their own, only against the width they are drawn in. A scene
 * that chose a 1200-unit frame gets a 24-unit floor, and comes out the same
 * size on the page.
 *
 * Deliberately only raises, never lowers: a big title is a legitimate choice
 * and shrinking it is not this function's business. And deliberately modest —
 * the floor is the brief's own number, so the largest bump a scene
 * takes is 8→12 units. Text that grows collides with text that did not, and
 * `fitSvgLabels` only rescues labels that leave the FRAME.
 */
const REFERENCE_VIEWBOX_WIDTH = 600;
const MIN_LABEL_UNITS = 12;

/**
 * `font-size` declarations living in the scene's own `<style>` element.
 *
 * The third place a size can be written, and the easiest to miss: a `<text>`
 * with no attribute and no styled ancestor can still paint at 9 units, because
 * the author wrote `.label{font-size:9px}` in a stylesheet.
 *
 * Deliberately a value scan and not a CSS parse: which elements a selector
 * reaches cannot be answered without a layout engine, but "no declaration
 * anywhere in this document is below the floor" can be enforced without ever
 * knowing, and that is the property the floor actually needs.
 *
 * BOTH spellings, because the shorthand matters: `.labB { font: 11px
 * sans-serif }` is a size a `font-size:` scan cannot see, on a rule reaching
 * every label in the scene. `font-family` and `font-weight` do not match: the
 * character after `font` must be a colon.
 *
 * Only a bare number or `px` is a user unit. `0.8em`, `1.2rem` and `90%` are
 * relative to something this cannot see, so the trailing lookahead refuses to
 * match them: without it the number was read as a 0.8-unit label, rewritten to
 * the floor, and left in front of the real unit as `12pxem`, which the browser
 * drops, along with the size the scene was meant to have.
 */
const CSS_FONT_SIZE =
    /(font-size\s*:\s*|font\s*:\s*(?:(?:normal|italic|oblique|small-caps|bold(?:er)?|lighter|[1-9]00)\s+)*)([\d.]+)(px)?(?![\w.%])/gi;

function styleSheets(svg: SVGSVGElement): Element[] {
    return Array.from(svg.querySelectorAll('style'));
}

export function floorLabelSizes(svg: SVGSVGElement): number {
    const viewBox = (svg.getAttribute('viewBox') || '').trim().split(/[\s,]+/);
    const width = parseFloat(viewBox[2]);
    if (!Number.isFinite(width) || width <= 0) return 0;
    const floor = MIN_LABEL_UNITS * (width / REFERENCE_VIEWBOX_WIDTH);

    let raised = 0;
    // `g` and the root `svg` too, not just the text itself: many <text>
    // elements declare no size at all and take one from an ancestor, so a
    // floor that only reads the leaf misses the
    // author who set `<g font-size="9">` once and drew ten labels inside it.
    for (const node of [svg, ...Array.from(svg.querySelectorAll('text, tspan, g'))]) {
        // The attribute and the inline style are two different authors; both
        // are read, and whichever one carries the size is the one rewritten so
        // the other cannot win on the cascade afterwards.
        // `.style`, not `instanceof SVGElement`: a node parsed by a different
        // DOM realm (a gate's jsdom, a worker) fails the instance check while
        // being a perfectly ordinary element with a style declaration.
        const inline = (node as SVGElement).style?.fontSize || '';
        const attr = node.getAttribute('font-size');
        const raw = inline || attr;
        if (!raw) continue;
        // Only a bare number or an explicit `px` is in user units here; `em`,
        // `%` and the keywords are relative to something this cannot see, so
        // they are left exactly as written rather than guessed at.
        const m = /^\s*([\d.]+)\s*(px)?\s*$/.exec(raw);
        if (!m) continue;
        const size = parseFloat(m[1]);
        if (!Number.isFinite(size) || size <= 0 || size >= floor) continue;
        const next = String(Math.round(floor * 10) / 10);
        // The attribute takes a bare number (SVG user units); the CSS property
        // does NOT — a unitless value is invalid and silently dropped, which
        // would leave the label at its authored size with nothing to show for
        // the pass. `px` inside a viewBox IS a user unit, so the two agree.
        if (inline) (node as SVGElement).style.fontSize = `${next}px`;
        else node.setAttribute('font-size', next);
        raised += 1;
    }

    for (const sheet of styleSheets(svg)) {
        const css = sheet.textContent || '';
        if (!css) continue;
        const next = css.replace(CSS_FONT_SIZE, (whole, prefix: string, value: string, unit?: string) => {
            const size = parseFloat(value);
            if (!Number.isFinite(size) || size <= 0 || size >= floor) return whole;
            raised += 1;
            return `${prefix}${Math.round(floor * 10) / 10}${unit ?? 'px'}`;
        });
        if (next !== css) sheet.textContent = next;
    }

    return raised;
}

/**
 * The size of the smallest label in the scene, in viewBox units.
 *
 * `floorLabelSizes` can raise what an author DECLARED; it cannot make a 12-unit
 * label readable, because units are not pixels — a 600-unit scene fitted into a
 * 568px card paints 12 units at 11.4px, and into a phone at well under that. So
 * the renderer needs to know how small this particular scene's type is, in
 * order to decide how much of the card to give it (`renderAnimation`).
 *
 * Reads inherited sizes the way the browser does: the nearest ancestor that
 * declares one wins, and an SVG with no declaration anywhere is 16 user units
 * (the CSS initial `medium`, which is what every unsized `<text>` in the stored
 * library is actually drawn at). Empty and whitespace-only text is skipped —
 * a spacer is not a label.
 */
export function smallestLabelUnits(svg: SVGSVGElement, fallback = 16): number {
    const declared = (node: Element | null): number | null => {
        for (let el: Element | null = node; el; el = el.parentElement) {
            const raw = (el as SVGElement).style?.fontSize || el.getAttribute('font-size') || '';
            const m = /^\s*([\d.]+)\s*(px)?\s*$/.exec(raw);
            if (m) {
                const n = parseFloat(m[1]);
                if (Number.isFinite(n) && n > 0) return n;
            }
            if (el === svg) break;
        }
        return null;
    };

    let min = Infinity;
    // A stylesheet's declarations count even though which elements they reach is
    // unknowable here — a size written anywhere in the document is a size
    // something in the document is drawn at.
    for (const sheet of styleSheets(svg)) {
        for (const m of (sheet.textContent || '').matchAll(CSS_FONT_SIZE)) {
            const n = parseFloat(m[2]);
            if (Number.isFinite(n) && n > 0) min = Math.min(min, n);
        }
    }
    for (const node of Array.from(svg.querySelectorAll('text'))) {
        if (!node.textContent || !node.textContent.trim()) continue;
        // A <tspan> may re-declare a size for part of a line; take the smallest
        // thing actually drawn, not the <text>'s own value.
        const parts = Array.from(node.querySelectorAll('tspan'))
            .filter(t => t.textContent && t.textContent.trim());
        const sizes = (parts.length ? parts : [node]).map(el => declared(el) ?? fallback);
        min = Math.min(min, ...sizes);
    }
    return Number.isFinite(min) ? min : fallback;
}

/** Every size its words are written in, times `k` (sceneStage). A size in `em` follows by itself. */
export function scaleLabelSizes(svg: SVGSVGElement, k: number): void {
    if (Math.abs(k - 1) < 0.001) return;
    const times = (n: string) => String(Math.round(parseFloat(n) * k * 100) / 100);
    for (const node of [svg, ...Array.from(svg.querySelectorAll('text, tspan, g'))] as SVGElement[]) {
        const units = /^\s*([\d.]+)\s*(?:px)?\s*$/;
        const inline = units.exec(node.style?.fontSize || ''), attr = units.exec(node.getAttribute('font-size') || '');
        if (inline) node.style.fontSize = `${times(inline[1])}px`;
        if (attr) node.setAttribute('font-size', times(attr[1]));
        else if (node === svg && !inline) node.setAttribute('font-size', times('16'));
    }
    for (const sheet of styleSheets(svg)) {
        sheet.textContent = (sheet.textContent || '').replace(CSS_FONT_SIZE, (_, prefix: string, value: string, unit?: string) => `${prefix}${times(value)}${unit ?? 'px'}`);
    }
}

export function sanitizeAnimatedSvg(code: string): SVGSVGElement {
    const svg = parseSvg(extractSvg(code.trim()));
    stripComments(svg);
    fixTransformAnimations(svg);
    fixTimingLists(svg);
    scrub(svg);

    svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');

    // Normalize sizing: viewBox drives the aspect ratio, CSS drives the width.
    if (!svg.getAttribute('viewBox')) {
        const w = parseFloat(svg.getAttribute('width') || '');
        const h = parseFloat(svg.getAttribute('height') || '');
        if (w > 0 && h > 0) {
            svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
        } else {
            throw new Error('the <svg> needs a viewBox attribute that holds everything it draws (for a scene drawn afresh, viewBox="0 0 360 240").');
        }
    }
    svg.removeAttribute('width');
    svg.removeAttribute('height');

    // A word stretched or squashed to a width the author guessed.
    for (const words of Array.from(svg.querySelectorAll('text, tspan, textPath'))) {
        words.removeAttribute('textLength');
        words.removeAttribute('lengthAdjust');
    }
    floorLabelSizes(svg);

    const hasSmil = !!svg.querySelector('animate, animateTransform, animateMotion, set');
    if (!hasSmil && !hasCssAnimation(svg)) {
        throw new Error('nothing is animated — add SMIL tags (<animate>, <animateTransform>, <animateMotion>) with dur and repeatCount="indefinite".');
    }

    // A transform/motion animation targets its PARENT element; when that parent
    // is the root <svg> the browser ignores it (transform on the outermost svg
    // has no effect) so the scene sits perfectly still. This is the "my rotation
    // doesn't move anything" bug: the model made <animateTransform> a sibling of
    // the <g> instead of its child. Detect the dead animation (no href retarget)
    // and feed the repair loop, since a still "animation" reads as broken.
    const rootMotion = Array.from(
        svg.querySelectorAll('animateTransform, animateMotion, animate[attributeName="transform"]'),
    ).find(a => a.parentNode === svg && !a.getAttribute('href') && !a.getAttribute('xlink:href'));
    if (rootMotion) {
        throw new Error(
            `<${rootMotion.tagName}> is a direct child of the root <svg>, so it animates the whole canvas and nothing moves — move it INSIDE the <g> or shape it should transform, and rotate about the orbit's center (type="rotate" from="0 cx cy" to="360 cx cy").`,
        );
    }

    // Text riding inside a rotating group spins and flips upside-down. A rotate
    // animateTransform transforms its parent, so any <text> under that parent is
    // dragged along. Catch it and feed the repair loop → labels move to a static
    // legend/caption outside the animated group.
    const spinningText = Array.from(svg.querySelectorAll('text')).find(t => {
        for (let p: Element | null = t.parentElement; p && p !== (svg as unknown as Element); p = p.parentElement) {
            if (p.querySelector(':scope > animateTransform[type="rotate"]')) return true;
        }
        return false;
    });
    if (spinningText) {
        throw new Error(
            'a <text> label sits inside the rotating <g>, so it spins and flips upside-down — move every <text> OUT of the animated group into a static legend or caption.',
        );
    }

    return svg;
}
