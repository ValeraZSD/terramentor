import { memo } from 'react';
import ReactMarkdown from 'react-markdown';
import type { Components } from 'react-markdown';
import remarkMath from 'remark-math';
import remarkBreaks from 'remark-breaks';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';
// A copied selection gives each formula's TeX, not KaTeX's glyphs.
import '../utils/copyTex';
import { bindMathPunctuation, bindUnitsToMath, promoteInlineDisplay, sanitizeMathText } from '../utils/mathText';
import { isInertOwnAddress } from '../utils/sameOrigin';
import { contentDirection } from '../utils/direction';

const HAN_OR_KANA = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const HANGUL = /\p{Script=Hangul}/u;

/**
 * Inline KaTeX renderer for short quiz strings — question stems, options, the
 * correct answer, and explanations. Unlike the full `Markdown` component (GFM +
 * code + the visual pipeline, built for tutor chat), this deliberately runs ONLY
 * remark-math + rehype-katex so `$…$` / `$$…$$` render as equations while
 * everything else stays plain text. The paragraph wrapper is unwrapped to a
 * fragment so the math flows inline inside option buttons and result rows without
 * injecting block margins into the compact quiz UI. A question stem is the
 * exception: it passes `lines` (see `lineComponents`).
 *
 * Every string is run through `sanitizeMathText` first: this is the ONE funnel
 * all quiz text passes through (mastery check, practice quiz, feed questions), so
 * the mechanical repair of undelimited LaTeX and text-mode scripts lives here
 * rather than being mirrored across the server's three question normalizers.
 */
const components: Components = {
    // Render paragraphs inline — no <p> block/margins inside buttons & labels.
    p: ({ children }) => <>{children}</>,
    // Question, option, card and drill text comes from imported courses and
    // decks and from models. A picture in it loads only from this app's media
    // store; anything else (another host, or an /api route that does work when
    // asked, like `/api/feed?nodeId=N`) is shown as its alt text. A photo that
    // belongs to a question travels as `media`, never inside the text.
    img: ({ src, alt }) => (typeof src === 'string' && isInertOwnAddress(src)
        ? <img src={src} alt={alt || ''} loading="lazy" referrerPolicy="no-referrer" className="max-w-full h-auto rounded" />
        : alt ? <span>{alt}</span> : null),
};

/**
 * A question stem is the one MathText string that can be a TEXT: a reading
 * item stores a letter of several paragraphs, a two-line signature and then
 * the question. Unwrapped, those ran together as one paragraph, the question
 * read as the letter's last sentence. So with `lines`, each paragraph is a
 * block of its own with a gap above it and a single newline is a `<br>`
 * (`remark-breaks`, as in `Markdown`). Still spans, so a stem can sit in a
 * `<p>`, and no margin above the first paragraph or below the last, so a
 * one-line stem lays out as before (`stem-lines-gates.mjs`).
 */
const lineComponents: Components = {
    ...components,
    p: ({ children }) => <span data-stem-paragraph="" className="block mt-3 first:mt-0">{children}</span>,
};

/**
 * KaTeX defaults render a parse failure as the raw source in alarm-red, which
 * reads as "the app is broken" rather than "this equation is malformed" — and
 * the learner can do nothing about it either way. Fail quietly in the ambient
 * text colour instead, and don't reject the many small non-conformances
 * (`strict`) a local model produces on otherwise-renderable math.
 */
const KATEX_OPTIONS = {
    throwOnError: false,
    errorColor: 'currentColor',
    strict: 'ignore' as const,
};

const MathText = memo(({ content, className = '', lines = false, inline = false }: {
    content: string;
    className?: string;
    /** Keep paragraphs and line breaks: for a question stem, never an option. */
    lines?: boolean;
    /** One formula out of a line of text (Explain's quote of a selection): kept
     *  in text style, as it was in its sentence, never promoted to display. */
    inline?: boolean;
}) => {
    // Quiz fields are typed as string but ultimately come from AI-generated JSON,
    // which a local model can malform — coerce so a bad payload degrades to text
    // rather than throwing (mirrors the guard in Markdown.tsx).
    // Both binders, in the same order as the markdown pipeline: a unit or a
    // sentence's punctuation must never be the first thing on a wrapped line.
    // KaTeX emits inline-BLOCK spans, so the line-breaker will happily break
    // between `$f$` and the full stop with no whitespace involved — which is
    // what put a lone "." on its own line under a true/false stem.
    // `promoteInlineDisplay` sits after the sanitizer (which is what turns bare
    // LaTeX into a span in the first place, so a whole-string formula the model
    // wrote undelimited is promoted too) and before the binders, which look for
    // text either side of a span and find none on a string that is only math.
    const clean = sanitizeMathText(
        typeof content === 'string' ? content
        : content == null ? ''
        : String(content),
    );
    const safe = bindMathPunctuation(bindUnitsToMath(inline ? clean : promoteInlineDisplay(clean)));

    // Course text reads in its own direction, not the interface's: an English
    // question in a Persian or Arabic interface keeps its question mark at the
    // end, and an Arabic option in an English one reads right to left. The
    // direction is the script most of its words are in (`contentDirection`),
    // so a Persian question that opens with a Latin term stays right to left;
    // a number or a formula is laid out left to right.
    // A Korean interface holds Hangul words together (`keep-all`, index.css);
    // Chinese or Japanese course text has no spaces to break at and wraps
    // between characters as usual.
    const ownBreaks = HAN_OR_KANA.test(clean) && !HANGUL.test(clean);
    return (
        <span dir={contentDirection(clean)} className={ownBreaks ? `[word-break:normal] ${className}` : className}>
            <ReactMarkdown
                remarkPlugins={lines ? [remarkMath, remarkBreaks] : [remarkMath]}
                rehypePlugins={[[rehypeKatex, KATEX_OPTIONS]]}
                components={lines ? lineComponents : components}
            >
                {safe}
            </ReactMarkdown>
        </span>
    );
});

MathText.displayName = 'MathText';
export default MathText;
