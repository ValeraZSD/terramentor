import { createContext, isValidElement, memo, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import type { Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkBreaks from 'remark-breaks';
// PrismLight with a registered set, not Prism and not PrismAsyncLight: the full
// build registers every grammar up front (~1 MB of the main bundle), and the
// async build reaches all ~300 of them through dynamic imports, which costs
// nothing at runtime and most of the build (see `codeLanguages.ts`).
// Deep imports on purpose: the package root re-exports the full Prism build,
// whose grammar registration is a side effect tree-shaking cannot remove, and
// the bundled styles file carries every theme when two are used.
import SyntaxHighlighter, { highlightLanguage } from './codeLanguages';
import oneDark from 'react-syntax-highlighter/dist/esm/styles/prism/one-dark';
import oneLight from 'react-syntax-highlighter/dist/esm/styles/prism/one-light';
import { Check, ChevronRight, Copy, Loader2 } from 'lucide-react';
import VisualBlock from './visuals/VisualBlock';
import { markdownRehypePlugins } from '../utils/markdownSanitize';
import { copyText } from '../utils/clipboard';
import { fixMarkdownMathTypography } from '../utils/mathText';
import { expandTimelineTags } from '../utils/timeline';
import { expandDetailsTags } from '../utils/details';
import { Timeline, TimelineEvent } from './Timeline';
import { getVisualKind, kindInSentence, unwrapWrappedVisualFences, VISUAL_KIND_LABELS } from './visuals/registry';
import { DrillLauncher } from './drills/DrillLauncher';
import { getDrillLang } from './drills/parseDrill';
import CompareCard from './CompareCard';
import { compareAsProse, parseCompare, prepareCompareFences } from '../utils/compareBlocks';
import { useStore, isDarkTheme } from '../store';
import { useContentLang } from '../utils/contentLang';
import 'katex/dist/katex.min.css';
// A copied selection gives each formula's TeX, not KaTeX's glyphs.
import '../utils/copyTex';
import { useTranslation } from 'react-i18next';
import { Button } from './ui/Button';
import { isInertOwnAddress, isSameOrigin, planLink } from '../utils/sameOrigin';
import { splitSourcesTail } from '../utils/citations';
import { CITE_TAG, cardCitations, placeCiteMarks, sideCitations } from '../utils/citeMarks';
import { stripPhotoMarkers } from '../utils/photoMarkers';
import { listSide, numberRoom } from '../utils/listSide';
import SourceList from './SourceList';
import CiteNumber, { CiteContext } from './CiteNumber';
import SourcePassageDialog from './SourcePassageDialog';
import type { Citation } from '../types';

/** Fence languages held back / labelled while streaming: visuals, the drill
 *  tier, and the assistant's side-by-side card. */
const PENDING_KIND_LABELS: Record<string, string> = { ...VISUAL_KIND_LABELS, drill: 'Practice', compare: 'Comparison' };
const pendingKindOf = (language: string): string | null => getVisualKind(language) || getDrillLang(language);

/**
 * While a message streams in, the trailing ``` fence may still be open — its
 * spec is half-written. Rendering that partial spec every token causes the
 * jitter/flicker (and spurious parse errors) we want to avoid. So if the last
 * fence is unclosed AND it's a visual language, we hold the incomplete block
 * back from ReactMarkdown and show a "Generating…" placeholder instead. Once
 * the closing fence arrives the block moves into the rendered body and renders
 * exactly once. Non-visual code (plain ```js, …) is left to stream normally.
 */
function splitPendingVisual(
    content: string,
    streaming: boolean,
): { body: string; pending: { kind: string; language: string } | null } {
    if (!streaming) return { body: content, pending: null };
    const fences = content.match(/```/g);
    if (!fences || fences.length % 2 === 0) return { body: content, pending: null };

    // Odd count → the last ``` opens a block that hasn't been closed yet.
    const openIdx = content.lastIndexOf('```');
    const afterFence = content.slice(openIdx + 3);
    const language = (afterFence.match(/^([\w-]+)/)?.[1] || '').toLowerCase();
    const kind = pendingKindOf(language);
    if (!kind) return { body: content, pending: null }; // ordinary code — let it stream

    return { body: content.slice(0, openIdx).replace(/\s+$/, ''), pending: { kind, language } };
}

/** Header-only placeholder shown while a visual block is still streaming in. */
const PendingVisual = memo(({ kind, language }: { kind: string; language: string }) => {
    const { t, i18n } = useTranslation();
    const english = PENDING_KIND_LABELS[kind] ?? kind;
    const label = t(english);
    // English writes the kind mid-sentence in lower case; a translation keeps its own.
    const inSentence = kindInSentence(label, i18n.resolvedLanguage ?? i18n.language);
    return (
        // `relative`, as the drawn card (VisualBlock): nothing absolute sits
        // inside today, but one added later is placed against this clipping
        // card, never past the list it sits in.
        <div className="visual-block relative my-4 overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700">
            <div className="flex items-center justify-between px-4 py-1.5 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 text-xs font-mono border-b border-slate-200 dark:border-slate-700">
                <span>{label}</span>
                <span className="lowercase">{language}</span>
            </div>
            <div className="flex items-center gap-2 px-4 py-6 text-sm text-slate-500 dark:text-slate-400 justify-center">
                <Loader2 size={14} className="animate-spin" />
                {t("Generating {{label}}…", { label: inSentence })}
            </div>
        </div>
    );
});
PendingVisual.displayName = 'PendingVisual';

interface MarkdownProps {
    content: string;
    className?: string;
    /**
     * True while `content` is still streaming in. Forwarded to visual blocks so
     * they don't try to auto-repair a spec that isn't finished yet.
     */
    streaming?: boolean;
    /**
     * True only for a message freshly generated in this session. Lets its visual
     * blocks auto-repair a failed render once; false (the default, e.g. history
     * messages) means a broken visual waits for the user to click "Fix with AI".
     */
    autoRepair?: boolean;
    /**
     * Whether a visual may start an expensive LLM build unprompted (widgets
     * only). Defaults to autoRepair. The feed passes false — it pre-compiles its
     * widgets in the background, so a card never blocks on a build mid-scroll.
     */
    autoBuild?: boolean;
    /**
     * Called when a visual block in this message is repaired, with the original
     * and fixed spec text. AIPanel uses it to splice the fix into the message and
     * persist it, so reopening the chat renders the corrected spec.
     */
    onRepaired?: (originalCode: string, repairedCode: string) => void;
    /**
     * The node this content teaches. A ```drill fence uses it to record a
     * completed round's result as mastery evidence for the node.
     */
    nodeId?: number;
    /**
     * Where this content is being read, and which stored row it belongs to.
     * Carried only so a visual-feedback report can say which surface produced
     * the drawing — a lesson card, the node tutor, the assistant. Nothing here
     * changes what is rendered.
     */
    surface?: string;
    messageId?: number;
    /**
     * The sentences of this text that came from a source (server/passageLinks.js).
     * Each gets its source's number, which opens the words it rests on. Without
     * them the Sources line is as it was: names that open the files.
     */
    citations?: Citation[] | null;
}

/** Highlighted code with no box of its own: the box is the caller's. */
const CodeHighlight = memo(({ language, value, padding = '1rem' }: { language: string; value: string; padding?: string }) => {
    // A Prism theme is INLINE styles, so `dark:` variants can't reach it — the
    // theme object itself has to be chosen per mode, or a light page renders
    // dark strips of code on white. Two of its rules carry a background (the
    // `pre` and the `code` inside it) and both are overridden to transparent
    // so the caller's wrapper owns the surface: leaving the code tag's
    // background in place painted a black box per LINE, sized to that line's
    // text, since the tag is inline.
    const dark = isDarkTheme(useStore(s => s.theme));
    return (
        <SyntaxHighlighter
            style={dark ? oneDark : oneLight}
            language={highlightLanguage(language)}
            PreTag="div"
            customStyle={{
                margin: 0,
                padding,
                fontSize: '0.85rem',
                background: 'transparent',
            }}
            // `.prose code` pads inline code; with no <pre> around it the
            // padding reached this block's code too and pushed its first line
            // in by a quarter rem.
            codeTagProps={{ style: { background: 'transparent', padding: 0 } }}
        >
            {value}
        </SyntaxHighlighter>
    );
});
CodeHighlight.displayName = 'CodeHighlight';

const CodeBlock = memo(({ language, value }: { language: string; value: string }) => {
    const { t } = useTranslation();
    const [copied, setCopied] = useState(false);

    const handleCopy = async () => {
        // `copyText`, not `navigator.clipboard`: the latter is undefined over
        // plain http, which is how a phone on the LAN reaches this.
        if (!await copyText(value)) return;
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
    };

    return (
        <div className="relative group overflow-hidden rounded-lg my-4 border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900">
            <div className="flex items-center justify-between px-4 py-1.5 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 text-xs font-mono border-b border-slate-200 dark:border-slate-700">
                <span className="text-xs lowercase">{language || t("text")}</span>
                <button
                    onClick={handleCopy}
                    className="flex items-center gap-1.5 hover:text-accent-fg transition-colors"
                    type="button"
                >
                    {copied ? <Check size={14} className="text-green-500" /> : <Copy size={14} />}
                    {copied ? t("Copied!") : t("Copy")}
                </button>
            </div>
            <CodeHighlight language={language} value={value} />
        </div>
    );
});

/**
 * Whether the surrounding message is still streaming in. Delivered via context
 * (not a closure) so the `components` map below can live at module scope with
 * stable identities. If the map were rebuilt per render, every mapped element
 * would be a NEW component type each token → React unmounts/remounts the whole
 * message subtree on every token, re-running every visual renderer (the
 * stream-time jitter bug).
 */
const StreamingContext = createContext(false);

/**
 * Whether visual blocks in this message may auto-repair a failed render. True
 * only for a message freshly generated in the current session; false for
 * messages loaded from chat history (so reopening the app never silently
 * repairs an old broken visual — the user clicks "Fix with AI" instead).
 * Delivered via context for the same stable-identity reason as StreamingContext.
 */
const AutoRepairContext = createContext(false);

/** See MarkdownProps.autoBuild — delivered via context for stable component identity. */
const AutoBuildContext = createContext(false);

/**
 * Callback for persisting a repaired visual spec, delivered via context (same
 * stable-identity reason as StreamingContext). Bound per message by the Markdown
 * instance, so the `code` renderer needn't know which message it belongs to.
 */
const RepairContext = createContext<((originalCode: string, repairedCode: string) => void) | undefined>(undefined);

/**
 * True for a <code> that sits inside a <pre> — i.e. a fenced or indented BLOCK,
 * as opposed to inline `code` in a sentence. react-markdown v10 removed the
 * `inline` prop, and inferring it from the language class (`isInline = !match`)
 * was wrong: a fence with no info string (```\n…\n```) has no language class,
 * so a full code block was rendered with the inline pill styling — cramped,
 * unwrapped, unreadable. The pre renderer below flips this on instead, which is
 * exactly what the HTML nesting already tells us.
 */
const BlockContext = createContext(false);

/**
 * The node a drill fence in this message practises, so a completed round can
 * record mastery for it. Delivered via context (stable component identity, like
 * the others); undefined in surfaces with no single node (e.g. global chat).
 */
const NodeIdContext = createContext<number | undefined>(undefined);
// Provenance for a feedback report: which surface, which stored row.
const VisualOriginContext = createContext<{ surface?: string; messageId?: number }>({});

/** True inside a side of a side-by-side card: a card is never drawn inside one. */
const InCompareContext = createContext(false);
/** True inside a quote: a side-by-side pair there is an example, drawn as words. */
const InQuoteContext = createContext(false);

/**
 * One side of a side-by-side card, or its note: markdown, drawn by the same
 * components as the answer around it. The card's fence kept the answer's
 * repair layers off it, so they run here, on the side alone.
 */
const SideMarkdown = memo(function SideMarkdown({ content }: { content: string }) {
    const cites = useContext(CiteContext);
    const numbered = cites ? placeCiteMarks(content, sideCitations(content, cites.list)) : content;
    return (
        // An inline `code` in a side is inline: the card sits inside the
        // answer's <pre> context, and would hand it on.
        <BlockContext.Provider value={false}>
            <InCompareContext.Provider value={true}>
                <ReactMarkdown remarkPlugins={[remarkGfm, remarkMath, remarkBreaks]} rehypePlugins={markdownRehypePlugins} components={components}>
                    {expandDetailsTags(expandTimelineTags(fixMarkdownMathTypography(numbered)), { streaming: false })}
                </ReactMarkdown>
            </InCompareContext.Provider>
        </BlockContext.Provider>
    );
});

/**
 * A card's source read once: the code renderer runs on every paint of a
 * streaming answer, and a fresh block each time would redraw every settled
 * card above the one arriving.
 */
const parsedCompares = new Map<string, ReturnType<typeof parseCompare>>();
function parseCompareOnce(source: string) {
    if (!parsedCompares.has(source)) {
        if (parsedCompares.size >= 64) parsedCompares.delete(parsedCompares.keys().next().value as string);
        parsedCompares.set(source, parseCompare(source));
    }
    return parsedCompares.get(source)!;
}

/** A card's own citations, for the numbers on its sides. */
function CardCites({ card, children }: { card: string; children: ReactNode }) {
    const cites = useContext(CiteContext);
    const own = useMemo(() => cites && { ...cites, list: cardCitations(cites.list, cites.text, card) }, [cites, card]);
    return <CiteContext.Provider value={own}>{children}</CiteContext.Provider>;
}

const renderSideText = (markdown: string) => <SideMarkdown content={markdown} />;
// On the card's own background, lined up with the side's name: the side is
// the code's box, so a second tint inside it would be a box in a box.
const renderSideCode = (language: string, code: string) => (
    <div className="not-prose overflow-x-auto">
        <CodeHighlight language={language} value={code} padding="0" />
    </div>
);
const renderSideLink = (address: string) => <MarkdownLink href={address}>{address}</MarkdownLink>;

/**
 * Renderers for element names that are not HTML, so `Components` (keyed by the
 * known tag names) has no slot for them. Kept in their own object and merged
 * with a cast below, rather than casting the whole map, so every standard tag
 * above keeps its real prop types.
 */
const customElements = {
    // Chronologies (see src/utils/timeline.ts). Tag names arrive lowercased and
    // hyphenated because rehype-raw parses the raw HTML with parse5.
    timeline: ({ children }: { children?: React.ReactNode }) => <Timeline>{children}</Timeline>,
    'timeline-event': ({ children, time, title }: { children?: React.ReactNode; time?: string; title?: string }) => (
        <TimelineEvent time={time} title={title}>{children}</TimelineEvent>
    ),
    // The number after a sentence from a source (utils/citeMarks.ts).
    [CITE_TAG]: ({ index }: { index?: string }) => <CiteNumber index={Number(index)} />,
};

const htmlComponents: Components = {
    // Blocks own their chrome (CodeBlock / VisualBlock render their own <div>),
    // so <pre> only marks its child as a block and gets out of the way —
    // otherwise every block was a <div> inside a <pre>, which is invalid nesting
    // and leaks `white-space: pre` + monospace into rendered diagrams.
    pre: ({ children }) => <BlockContext.Provider value={true}>{children}</BlockContext.Provider>,

    code({ node, className, children, ...props }) {
        const streaming = useContext(StreamingContext);
        const autoRepair = useContext(AutoRepairContext);
        const autoBuild = useContext(AutoBuildContext);
        const onRepaired = useContext(RepairContext);
        const isBlock = useContext(BlockContext);
        const nodeId = useContext(NodeIdContext);
        const origin = useContext(VisualOriginContext);
        const inCompare = useContext(InCompareContext);
        const inQuote = useContext(InQuoteContext);
        const match = /language-([\w-]+)/.exec(className || '');
        const value = String(children).replace(/\n$/, '');

        // The assistant's side-by-side card (utils/compareBlocks.ts): only its
        // answers are prepared for it, so elsewhere the fence stays code.
        if (isBlock && match?.[1] === 'compare' && origin.surface === 'assistant' && !inCompare) {
            const block = inQuote ? null : parseCompareOnce(value);
            if (block) return <CardCites card={value}><CompareCard block={block} renderText={renderSideText} renderCode={renderSideCode} renderLink={renderSideLink} /></CardCites>;
            // Quoted, or no card where the preparation did not reach (a list
            // item): its words, never the fence's source.
            return renderSideText(compareAsProse(value));
        }

        // A ```drill fence is DATA, not code: render the native practice-drill
        // launcher (a button that opens the game in a modal) instead of the spec.
        // Block-only — inline `drill` in a sentence stays literal.
        if (isBlock && getDrillLang(match?.[1])) {
            return <DrillLauncher code={value} nodeId={nodeId} />;
        }

        // Visual languages (mermaid, vega-lite, plot, smiles, math, …) render
        // as live inline visuals instead of highlighted source.
        const visualKind = getVisualKind(match?.[1]);
        if (visualKind) {
            return <VisualBlock kind={visualKind} language={match![1]} code={value} live={streaming} autoRepair={autoRepair} autoBuild={autoBuild} onRepaired={onRepaired} surface={origin.surface} nodeId={nodeId} messageId={origin.messageId} />;
        }

        if (!isBlock) {
            return (
                <code
                    className="bg-slate-100 dark:bg-slate-800 text-accent-fg px-1.5 py-0.5 rounded text-[0.9em] font-mono font-medium"
                    {...props}
                >
                    {children}
                </code>
            );
        }

        return <CodeBlock language={match?.[1] ?? ''} value={value} />;
    },

    // Always a real paragraph. A tight list item has none to render (the
    // markdown-to-HTML step leaves its text bare), so a paragraph that reaches
    // here inside a blockquote or a loose list item is one the writer separated
    // with a blank line, and it keeps its break.
    p: ({ children }) => <p className="mb-4 last:mb-0 leading-relaxed">{children}</p>,
    h1: ({ children }) => <h1 className="text-xl font-bold mb-4 mt-6 text-slate-900 dark:text-slate-100">{children}</h1>,
    h2: ({ children }) => <h2 className="text-lg font-semibold mb-3 mt-5 text-slate-900 dark:text-slate-100">{children}</h2>,
    h3: ({ children }) => <h3 className="text-base font-semibold mb-2 mt-4 text-slate-900 dark:text-slate-100">{children}</h3>,

    // The marker stands in the list's indent, on the side the LIST starts from
    // (`listSide`). An Arabic list under a line that opens in Latin letters
    // would otherwise have its bullets across the page from its words. A style,
    // not `dir`: the answer's own `dir="auto"` skips a child that has one.
    // `start`: a list that goes on after a code block keeps its count, and one
    // that starts at a year gets the room its longer numbers take.
    ul: ({ children, node }) => <ul style={{ direction: listSide(node) }} className="list-disc ps-6 mb-4 space-y-2">{children}</ul>,
    ol: ({ children, node, start }) => <ol start={start} style={{ direction: listSide(node), paddingInlineStart: numberRoom(node, start) }} className="list-decimal ps-8 mb-4 space-y-2">{children}</ol>,
    // The `marker:` prefix must be repeated per variant — `dark:text-slate-400`
    // (without it) greyed the whole item's TEXT in dark mode, not just the
    // bullet, costing contrast on every list the tutor writes.
    // `[&>p]:mb-2`: a loose item's paragraphs sit as close as the items do,
    // not a full paragraph gap apart (a title line above a nested list).
    li: ({ children }) => <li className="marker:text-slate-500 dark:marker:text-slate-400 leading-relaxed [&>p]:mb-2">{children}</li>,

    /**
     * A collapsible step (see utils/details.ts). Native `<details>`, so the
     * browser owns the open/close state and the keyboard and screen-reader
     * behaviour come for free — there is nothing here to get wrong.
     *
     * Never `open`: the attribute is dropped by the expander, because a
     * collapsible that starts open is just prose with a border, and the point
     * of the element is that the learner attempts the step before reading it.
     * The chevron is the only affordance and it turns when ITS OWN `<details>`
     * is open, so an open block reads as open with no JavaScript in the loop.
     * Never `group-open:`: that also fires for any open ancestor carrying
     * `group`, and these blocks sit inside the lesson's opened Explain.
     */
    details: ({ children }) => (
        <details className="details-block my-4 overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/40">
            {children}
        </details>
    ),
    summary: ({ children }) => (
        <summary
            className="flex cursor-pointer list-none items-start gap-2 px-4 py-3 font-medium text-slate-800 dark:text-slate-100
                       can-hover:hover:bg-slate-100 dark:can-hover:hover:bg-slate-800/60
                       focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset
                       [&::-webkit-details-marker]:hidden [&>p]:mb-0 [&>p]:flex-1"
        >
            <ChevronRight
                size={16}
                aria-hidden
                className="mt-1 shrink-0 text-slate-500 transition-transform duration-200 [details[open]>summary>&]:rotate-90 dark:text-slate-400
                           motion-off:transition-none"
            />
            {children}
        </summary>
    ),

    blockquote: ({ children }) => (
        <blockquote className="border-s-4 border-accent bg-slate-50 dark:bg-slate-900/40 ps-4 py-1 my-4 italic text-slate-700 dark:text-slate-300">
            <InQuoteContext.Provider value={true}>{children}</InQuoteContext.Provider>
        </blockquote>
    ),

    table: ({ children }) => (
        <div className="my-4 overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-700">
            <table className="w-full border-collapse text-sm">{children}</table>
        </div>
    ),
    thead: ({ children }) => <thead className="bg-slate-50 dark:bg-slate-900/40">{children}</thead>,
    th: ({ children }) => <th className="border-b border-slate-200 dark:border-slate-700 px-4 py-2 text-start font-semibold">{children}</th>,
    td: ({ children }) => <td className="border-b border-slate-200 dark:border-slate-700 px-4 py-2">{children}</td>,

    hr: () => <hr className="my-6 border-slate-200 dark:border-slate-700" />,

    img: ({ src, alt }) => <MarkdownImage src={typeof src === 'string' ? src : ''} alt={alt || ''} />,

    a: ({ href, children }) => <MarkdownLink href={href}>{children}</MarkdownLink>,
};

/** The words a link is written with, for comparing them with where it goes. */
function textOf(node: ReactNode): string {
    if (node == null || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textOf).join('');
    if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
    return '';
}

/**
 * A link in markdown the app did not write (see `planLink`): an API route of
 * this app is not a link, a page of this app opens here, and everything else
 * opens in a new tab with where it goes printed beside words that do not say.
 */
function MarkdownLink({ href, children }: { href?: string; children?: ReactNode }) {
    const plan = planLink(href, textOf(children));
    if (plan.kind === 'text') return <>{children}</>;
    const away = plan.kind === 'away';
    return (
        <a
            href={plan.href}
            target={away ? '_blank' : undefined}
            rel={away ? 'noopener noreferrer' : undefined}
            title={away ? plan.href : undefined}
            className="text-accent-fg hover:underline font-medium"
        >
            {children}
            {away && plan.shows && <span className="font-normal text-slate-500 dark:text-slate-400"> ({plan.shows})</span>}
        </a>
    );
}

/** A picture this app serves itself (the media store, the built assets). */
function isOwnImage(src: string): boolean {
    return isInertOwnAddress(src);
}

/**
 * An image in markdown the app did not write: a lesson, a chat answer, an
 * imported course. One from ANOTHER host is not fetched until the learner asks
 * for it, because fetching it is a request to that host the moment the text is
 * drawn — a model can be steered into writing a tracking pixel, and "nothing
 * leaves this machine" (SECURITY.md) has to hold for what the page loads, not
 * only for what the server fetches. Pressed, it loads with no referrer.
 */
function MarkdownImage({ src, alt }: { src: string; alt: string }) {
    const { t } = useTranslation();
    const [shown, setShown] = useState(false);
    if (!src) return null;
    if (isOwnImage(src) || shown) {
        return <img src={src} alt={alt} loading="lazy" referrerPolicy="no-referrer" className="max-w-full h-auto rounded-lg" />;
    }
    // This app's own address, but not a picture it serves: an API route. No
    // button either, which would name "localhost:3001" and run the route on a press.
    if (isSameOrigin(src)) return alt ? <span className="italic">{alt}</span> : null;
    let host = '';
    try { host = new URL(src).host; } catch { return null; }
    return (
        <span className="not-prose my-2 inline-flex flex-wrap items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
            {alt && <span className="italic">{alt}</span>}
            <Button size="sm" variant="subtle" onClick={() => setShown(true)}>
                {t("Show image from {{host}}", { host })}
            </Button>
        </span>
    );
}

const components = { ...htmlComponents, ...customElements } as Components;

const Markdown = memo(({ content, className = '', streaming = false, autoRepair = false, autoBuild = autoRepair, onRepaired, nodeId, surface, messageId, citations }: MarkdownProps) => {
    // The course's language when this is course text (`ContentLang`); the
    // assistant answers in the learner's language, whatever course is open.
    const courseLang = useContentLang();
    const lang = surface === 'assistant' ? undefined : courseLang;
    // Safety net: `content` is typed as string, but it's frequently sourced from
    // AI-generated JSON (chat) that a local model can malform — e.g. a
    // `message` field that arrives as an object/array/number. A non-string here
    // would throw `content.split is not a function` and take down the whole
    // workspace via the error boundary. Coerce instead so a bad payload degrades
    // to readable text rather than crashing the view.
    const safeContent =
        typeof content === 'string' ? content
        : content == null ? ''
        : typeof content === 'object' ? JSON.stringify(content, null, 2)
        : String(content);
    // The server's `Sources:` line is taken off the answer and drawn as things
    // to open (SourceList), never rendered as markdown: a document's link is an
    // `/api/` address, which an answer's own links may never be (MarkdownLink).
    // A photo's place in a lesson (`[[photo:<uuid>]]`, server/topicPhotos.js) is
    // drawn by the lesson card itself; anywhere else the line is dropped, never
    // shown as text.
    const { body: readable, sources } = useMemo(() => splitSourcesTail(stripPhotoMarkers(safeContent)), [safeContent]);
    // A number is only drawn on finished text: the citations belong to the stored one.
    const cited = streaming ? null : citations;
    const numbered = useMemo(() => placeCiteMarks(readable, cited), [readable, cited]);
    const [shownCite, setShownCite] = useState<number | null>(null);
    const openCite = useCallback((index: number) => setShownCite(index), []);
    const cites = useMemo(() => (cited?.length ? { text: readable, list: cited, open: openCite } : null), [readable, cited, openCite]);
    const shown = shownCite == null ? null : cited?.[shownCite] ?? null;
    // Repair layers, in order: unwrap a visual fence the model nested inside
    // another, find the assistant's side-by-side cards (before the layers
    // below, so a side's code is never read as prose by them), fix math
    // typography, then the two content tags. `streaming` is passed to the
    // collapsible expander so an unclosed <details> never hides the tokens
    // still arriving under it (see utils/details.ts).
    const unwrapped = unwrapWrappedVisualFences(numbered);
    const compared = surface === 'assistant' ? prepareCompareFences(unwrapped, streaming) : { body: unwrapped, pending: null };
    const { body, pending: pendingVisual } = splitPendingVisual(
        expandDetailsTags(
            expandTimelineTags(fixMarkdownMathTypography(compared.body)),
            { streaming },
        ),
        streaming,
    );
    // A card still arriving cuts the answer where it opens, so nothing after
    // it can be pending too.
    const pending = compared.pending ? { kind: 'compare', language: 'compare' } : pendingVisual;

    return (
        <StreamingContext.Provider value={streaming}>
            <AutoRepairContext.Provider value={autoRepair}>
                <AutoBuildContext.Provider value={autoBuild}>
                    <RepairContext.Provider value={onRepaired}>
                      <NodeIdContext.Provider value={nodeId}>
                       <VisualOriginContext.Provider value={{ surface, messageId }}>
                        <CiteContext.Provider value={cites}>
                        <div lang={lang} dir="auto" data-own-direction className={`prose prose-sm dark:prose-invert max-w-none break-words ${className}`}>
                            <ReactMarkdown
                                remarkPlugins={[remarkGfm, remarkMath, remarkBreaks]}
                                // Order is load-bearing: raw HTML must be parsed before it can be
                                // sanitized, and KaTeX must run after the sanitizer or its rendered
                                // maths is stripped off every card. See utils/markdownSanitize.ts.
                                rehypePlugins={markdownRehypePlugins}
                                components={components}
                            >
                                {body}
                            </ReactMarkdown>
                            {pending && <PendingVisual kind={pending.kind} language={pending.language} />}
                            {sources.length > 0 && <SourceList sources={sources} citations={cited} onOpenCite={openCite} />}
                        </div>
                        {cites && <SourcePassageDialog citation={shown} title={shown ? sources[shown.entry]?.label ?? '' : ''} number={shown ? shown.entry + 1 : 0} said={shown?.said ? <Markdown content={shown.said} /> : null} onClose={() => setShownCite(null)} />}
                        </CiteContext.Provider>
                       </VisualOriginContext.Provider>
                      </NodeIdContext.Provider>
                    </RepairContext.Provider>
                </AutoBuildContext.Provider>
            </AutoRepairContext.Provider>
        </StreamingContext.Provider>
    );
});

Markdown.displayName = 'Markdown';
export default Markdown;