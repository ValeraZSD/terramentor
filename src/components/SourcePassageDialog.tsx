import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ExternalLink, Loader2 } from 'lucide-react';
import Modal from './Modal';
import { Button, ButtonLink } from './ui/Button';
import ScrollShade from './ui/ScrollShade';
import { FOCUS_RING, cx } from './ui/vocabulary';
import { api } from '../api';
import { useServerDown } from '../hooks/useServerDown';
import { serverDown } from '../utils/serverReach';
import type { Citation, OpenedDocument, OpenedPassage } from '../types';
import { failureText } from '../utils/failureText';
import { atWords, layOutPassage, type PassageRun } from '../utils/passageText';
import { ownDirection, textDirection } from '../utils/direction';
import { planLink } from '../utils/sameOrigin';
import { scrollIntoViewWithin } from '../utils/scrollWithin';

/** `[2:15]` as a transcript writes it. */
function clock(seconds: number): string {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor(seconds / 60) % 60;
    const s = String(seconds % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** Where the part an answer was given ends: a sentence kept whole is measured as it stands now, a longer part by its length. */
function partTo(doc: OpenedDocument, citation: Citation | null): number {
    return doc.beginsTo ?? doc.start + Math.max(1, (citation?.to ?? 0) - (citation?.from ?? 0));
}

/** `filled`: what they stand in has the mark's colour already, and the dark one is see-through. */
const Runs = ({ runs, filled = false }: { runs: PassageRun[]; filled?: boolean }) => (
    <>{runs.map((r, i) => (r.marked
        ? <mark key={i} data-passage="" className={cx('rounded-sm text-strong', filled ? 'bg-transparent' : 'bg-marked')}>{r.text}</mark>
        : <span key={i}>{r.text}</span>))}</>
);

/** A table of the source. `lined`: the rows of the part an answer was given have the line beside them and a light tint, not a mark. */
function PassageTable({ rows, head, width, lined }: { rows: PassageRun[][][]; head: boolean; width: number; lined: boolean }) {
    const inPartAt = lined ? rows.findIndex(cells => cells.some(runs => runs.some(r => r.marked))) : -1;
    // Opened at its headings where they are near the part: a value means little without them.
    const fromTop = inPartAt >= 0 && inPartAt < 4;
    // The table's own direction, whatever the app's: its columns are read in the order they were written.
    const words = rows.flat().map(runs => runs.map(r => r.text).join('')).join(' ');
    const dir = ownDirection(words) ?? textDirection(words) ?? 'ltr';
    const line = (written: PassageRun[][], i: number) => {
        // A sheet leaves out a row's empty last cells. One cell alone names the rows under it, across the table.
        const cells = written.length > 1 ? [...written, ...Array<PassageRun[]>(Math.max(0, width - written.length)).fill([])] : written;
        const Cell = head && i === 0 ? 'th' : 'td';
        const inPart = lined && cells.some(runs => runs.some(r => r.marked));
        const said = cells.filter(runs => runs.length);
        const whole = !lined && said.length > 0 && said.every(runs => runs.every(r => r.marked));
        return (
            <tr key={i} className={inPart ? 'bg-accent/10' : undefined} {...(inPart && !fromTop ? { 'data-passage': '' } : {})}>
                {cells.map((runs, k) => {
                    const own = runs.map(r => r.text).join('');
                    return (
                    <Cell key={k} colSpan={k === cells.length - 1 && cells.length < width ? width - k : undefined} {...(Cell === 'th' ? { scope: 'col' } : {})} className={cx(
                        'break-words px-2 py-2 text-start sm:px-3 align-top',
                        i < rows.length - 1 && 'border-b border-line',
                        // A number keeps its unit beside it.
                        /\d/.test(own) && own.length <= 14 && 'whitespace-nowrap',
                        Cell === 'th' && 'font-semibold text-strong',
                        // Drawn over the cell: a border here is half taken from every other row, heading included.
                        inPart && k === 0 && "relative before:absolute before:inset-y-0 before:start-0 before:border-s-4 before:border-accent before:content-['']",
                        // Filled to the edges, empty cells too, so a marked row reads as one.
                        whole && 'bg-marked',
                    )}>
                        {/* A cell's own direction: the columns keep the table's. */}
                        <bdi dir={ownDirection(own) ?? textDirection(own)}>{lined ? own : <Runs runs={runs} filled={whole} />}</bdi>
                    </Cell>
                    );
                })}
            </tr>
        );
    };
    return (
        <div dir={dir} data-table="" {...(fromTop ? { 'data-passage': '' } : {})} className="overflow-x-auto rounded-lg border border-line">
            <table className="w-full border-collapse text-sm">
                {head && <thead className="bg-inset">{line(rows[0], 0)}</thead>}
                <tbody>{rows.map((r, i) => (head && i === 0 ? null : line(r, i)))}</tbody>
            </table>
        </div>
    );
}

const siteOf = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };

/** The words a source said, kept with the answer, where the source cannot show them itself. */
const Quote = ({ children }: { children: string }) => (
    <blockquote dir="auto" className="whitespace-pre-line border-s-4 border-line ps-3 text-base leading-relaxed text-normal sm:text-sm">{children}</blockquote>
);

/**
 * The document's text, open at the cited words. `partTo`: the words were not
 * found, so the whole part the answer was given, from `start` to here, has a
 * line beside it instead.
 */
function PassageBody({ passage, partTo }: { passage: OpenedDocument; partTo: number | null }) {
    const { t } = useTranslation();
    const { blocks } = useMemo(() => {
        const { content, start, end, firstPage } = passage;
        return layOutPassage(content, start, partTo ?? end, firstPage);
    }, [passage, partTo]);
    const lined = partTo != null;
    return (
        <div className="space-y-3 text-base leading-relaxed text-normal sm:text-sm">
            {passage.cutBefore && <p className="text-secondary">{t("The text before this is left out here.")}</p>}
            {blocks.map((b, i) => {
                if (b.kind === 'page' || b.kind === 'slide') {
                    return (
                        <div key={i} className="flex items-center gap-3 pt-3 text-xs font-medium text-muted first:pt-0">
                            {b.kind === 'page' ? t("Page {{n}}", { n: b.n }) : t("Slide {{n}}", { n: b.n })}
                            <span className="flex-1 border-t border-line" aria-hidden="true" />
                        </div>
                    );
                }
                if (b.kind === 'table') return <PassageTable key={i} rows={b.rows} head={b.head} width={b.width} lined={lined} />;
                const inPart = lined && b.runs.some(r => r.marked);
                const words = lined ? b.runs.map(r => r.text).join('') : <Runs runs={b.runs} />;
                // The line stands on the side the text starts from, so the block takes the text's direction.
                const frame = inPart ? { 'data-passage': '', dir: 'auto', className: 'border-s-4 border-accent ps-3' } : {};
                const dir = inPart ? undefined : 'auto';
                if (b.kind === 'heading') {
                    return <div key={i} {...frame}><h3 dir={dir} className="pt-2 text-base font-semibold text-strong">{words}</h3></div>;
                }
                return (
                    <div key={i} {...frame}>
                        {b.time ? (
                            <div className="flex gap-3">
                                <span className="w-12 shrink-0 text-end text-xs leading-6 tabular-nums text-muted">{b.time}</span>
                                <p dir={dir} className="min-w-0 flex-1 break-words">{words}</p>
                            </div>
                        ) : <p dir={dir} className="whitespace-pre-line break-words">{words}</p>}
                    </div>
                );
            })}
            {passage.cutAfter && <p className="text-secondary">{t("The text after this is left out here.")}</p>}
        </div>
    );
}

/**
 * What a sentence rests on: the source's text open at the words that support
 * it, with the way to the original. When the words cannot be shown where they
 * stood (the file has changed, or is gone) the dialog says so and shows the
 * words kept with the answer. A web page shows the kept words and leads there.
 */
export default function SourcePassageDialog({ citation, title, number, said, onClose }: {
    citation: Citation | null;
    /** What the Sources line calls the source; a document's own title replaces it. */
    title: string;
    /** The source's number, its name where this text does not hold the Sources line. */
    number: number;
    /** The sentence the number stands after, when its words were not found. */
    said?: ReactNode;
    onClose: () => void;
}) {
    const { t } = useTranslation();
    const [loaded, setLoaded] = useState<{ of: Citation; passage: OpenedPassage | null; failed?: string } | null>(null);
    const [attempt, setAttempt] = useState(0);
    const body = useRef<HTMLDivElement>(null);
    const noteId = useId();
    const current = loaded && loaded.of === citation ? loaded : null;
    const passage = current?.passage ?? null;
    const doc = passage && passage.status !== 'missing' ? passage : null;
    // The document is on the computer; the cited words came with the answer.
    const down = useServerDown();
    const away = down && !!current && !passage;
    /** Did the computer go while the text was on its way? */
    const lost = useRef(false);
    if (down) lost.current = true;

    useEffect(() => {
        if (!citation?.doc) { setLoaded(null); return; }
        let live = true;
        lost.current = serverDown();
        api.openPassage(citation)
            .then(p => { if (live) setLoaded({ of: citation, passage: p }); })
            .catch((e: unknown) => {
                if (!live) return;
                // Back again before this request gave up: ask once more.
                if (lost.current && !serverDown()) setAttempt(n => n + 1);
                else setLoaded({ of: citation, passage: null, failed: failureText(e, t("The text didn't load.")) });
            });
        return () => { live = false; };
    }, [citation, attempt, t]);
    // Back again: the text it could not open.
    const unread = !!current && !passage;
    useEffect(() => { if (!down && unread) { setLoaded(null); setAttempt(n => n + 1); } }, [down]); // eslint-disable-line react-hooks/exhaustive-deps -- only as the computer comes back

    // Opened at the words, before the first paint shows the top of the text.
    // The text takes the focus, so the arrow keys move it from there.
    useLayoutEffect(() => {
        const scroller = body.current?.parentElement;
        if (!passage || !scroller) return;
        const at = scroller.querySelector<HTMLElement>('[data-passage]');
        scrollIntoViewWithin(at, { boundary: scroller, block: passage.status === 'part' ? 'start' : 'center', padding: 16 });
        // In a table wider than the window the words may stand in a column out of sight. A whole row starts at its first.
        const table = at?.closest<HTMLElement>('[data-table]');
        if (at && table && at !== table && at.tagName !== 'TR') {
            const word = at.getBoundingClientRect(), box = table.getBoundingClientRect();
            if (word.right > box.right || word.left < box.left) table.scrollBy({ left: (word.left + word.right - box.left - box.right) / 2 });
        }
        scroller.focus({ preventScroll: true });
    }, [passage]);

    const text = citation?.text ?? '';
    const layout = useMemo(() => (doc && doc.status !== 'changed'
        ? layOutPassage(doc.content, doc.start, doc.end, doc.firstPage) : null), [doc]);

    const seconds = doc?.address?.seconds ?? null;
    // Read from the web: named by its site, so an article never passes for a file of one's own.
    const page = citation?.url ?? (doc?.webPage ? doc.address?.url : null);
    const place = seconds != null ? clock(seconds)
        : page ? siteOf(page)
        : layout?.n == null ? ''
        : layout.unit === 'slide' ? t("Slide {{n}}", { n: layout.n }) : t("Page {{n}}", { n: layout.n });
    const says = citation?.url ? (text ? t("The page said:") : t("The exact words weren't found, so check this yourself."))
        : passage?.status === 'found' ? t("This came from the marked text.")
        : passage?.status === 'part' ? t("The exact words weren't found, so check this yourself. It was written from the part with a line beside it.")
        : passage?.status === 'changed' && page ? (text ? t("This page has changed since. It said:") : t("This page has changed since."))
        : passage?.status === 'changed' ? (text ? t("This file has changed since. It said:") : t("This file has changed since."))
        : away ? (text ? t("Your computer can't be reached now. The source said:") : t("This source is on your computer, which can't be reached now."))
        : passage?.status === 'missing' ? (text ? t("This file is no longer in your library. It said:") : t("This file is no longer in your library."))
        : '';

    // One way on: to the moment of a video, to the file itself, to the page.
    const web = citation?.url ? atWords(citation.url, text)
        : !doc?.address ? null
        : seconds == null && doc.status === 'found' ? atWords(doc.address.url, text) : doc.address.url;
    const plan = web ? planLink(web, '') : null;
    const href = plan?.kind === 'away' ? plan.href : null;
    const file = doc?.original && !(page && href)
        ? `${api.documentOriginalUrl(doc.id)}${layout?.unit === 'page' && layout.n ? `#page=${layout.n}` : ''}` : null;
    const way = href && seconds != null ? { href, label: t("Watch from {{time}}", { time: clock(seconds) }) }
        : file ? { href: file, label: t("Open original") }
        : href ? { href, label: t("Open the page") }
        : null;

    const missing = passage?.status === 'missing';
    const quoted = !!text && (!!citation?.url || missing || away || passage?.status === 'changed');
    const name = doc?.title || title || t("Source {{n}}", { n: number });
    // The words alone need no tall sheet: only a document's text fills one.
    const fill = !!citation?.doc && !missing && !away;
    // What it is and the way on. Kept words follow their "It said:" here, before
    // the button. Over a changed file's text the whole of it scrolls with the
    // text: a long quote would leave a small screen no room to read in.
    // The note arrives with it, so the text, which takes the focus, is described by it.
    const scrolls = fill && passage?.status === 'changed';
    const head = (
        <div className={cx('flex shrink-0 flex-wrap gap-x-4 gap-y-3', quoted ? 'items-start' : 'items-center',
            scrolls ? 'mb-5 border-b border-line pb-5' : fill && 'border-b border-line px-6 py-3')}>
            <div className="min-w-0 flex-1 basis-56">
                <div id={noteId} className="space-y-2" aria-live={scrolls ? undefined : 'polite'}>
                    {said && says && <div dir="auto" className="font-medium">{said}</div>}
                    <p className="text-sm text-secondary">
                        {place && <span className="font-medium tabular-nums text-strong">{place}<span aria-hidden="true"> · </span></span>}
                        {says}
                    </p>
                </div>
                {quoted && <div className="mt-3"><Quote>{text}</Quote></div>}
            </div>
            {way && (
                <ButtonLink size="sm" href={way.href} target="_blank" rel="noopener noreferrer" icon={<ExternalLink className="w-4 h-4" />}>
                    {way.label}
                </ButtonLink>
            )}
        </div>
    );

    return (
        <Modal isOpen={!!citation} onClose={onClose} title={name} maxWidth="max-w-2xl" fill={fill}>
            {!scrolls && head}
            {fill && (
                <ScrollShade tabIndex={0} role="region" aria-label={name} aria-describedby={scrolls ? noteId : undefined} frameClassName="flex min-h-0 flex-1 flex-col"
                    className={cx('min-h-0 flex-1 px-6 py-4', FOCUS_RING, 'focus-visible:ring-inset')}>
                    <div ref={body}>
                    {!current ? (
                        <div className="flex items-center gap-2 text-sm text-muted">
                            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> {t("Loading…")}
                        </div>
                    ) : !passage ? (
                        <div className="flex flex-wrap items-center gap-3 text-sm text-secondary">
                            <p role="alert">{current.failed}</p>
                            <Button size="sm" onClick={() => { setLoaded(null); setAttempt(n => n + 1); }}>{t("Try again")}</Button>
                        </div>
                    ) : doc && (
                        <>
                            {scrolls && head}
                            {scrolls && <p className="mb-3 text-sm font-medium text-secondary">{t("What it says now:")}</p>}
                            <PassageBody passage={doc}
                                partTo={doc.status === 'part' ? partTo(doc, citation) : null} />
                        </>
                    )}
                    </div>
                </ScrollShade>
            )}
        </Modal>
    );
}
