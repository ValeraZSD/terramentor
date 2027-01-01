/**
 * The line under a function graph: its key, and the one control that opens
 * its values.
 *
 * At rest it is the key alone, each curve's colour beside its formula as a
 * textbook prints it (plotFormula.ts). Values, in the block's strip, opens
 * the questions a graphing calculator answers, one at a time as its CALC menu
 * has them: y at an x, every x where a curve reaches a y, the slope at an x,
 * the area between two x values. The key becomes the answers: one row per
 * curve, its formula on the left, what was asked on the right.
 *
 * It never opens empty. Each question starts at a value worth asking
 * (plotReadoutSteps.ts), so the answer is there before anything is typed, and
 * that value is moved by dragging its line on the graph, by − and +, or by
 * typing a number, whichever is at hand (Desmos's points and sliders, the
 * NumWorks cursor).
 *
 * What was asked stays across a redraw of the same graph (the block's `keep`);
 * the question last chosen is how this learner reads graphs, so the next
 * graph's panel opens on it.
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Crosshair, RotateCcw, X } from 'lucide-react';
import { Button, IconButton } from '../ui/Button';
import { SegmentedControl } from '../ui/SegmentedControl';
import { TextStepper } from '../ui/Stepper';
import MathText from '../MathText';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { useElementWidth } from '../../hooks/useElementWidth';
import type { Domain, PlotEvaluator } from './plotDomain';
import { formulaTex } from './plotFormula';
import { areaUnder, coordinateValue, measureValue, onTurn, readTyped, shortOf, shortValue, slopeAt, tooLarge, valueAt, wholeValue, xsAt, type KeyPoints, type LevelHits, type ReadoutCurve } from './plotReadouts';
import { asksLevel, dipsBelow, startSpan, startX, startY, stepFrom, type PlotWindow } from './plotReadoutSteps';

/** A value the panel asks about, by its box. */
export type ReadoutField = 'x' | 'y' | 'from' | 'to';

export interface ReadoutMarks {
    /** The values asked about, each a line across the plot with a knob to drag it by. */
    /** `word`: what stands beside this value's box where a question has two ("from", "to"), said on its handle too. */
    guides: { field: ReadoutField; axis: 'x' | 'y'; at: number; word?: string }[];
    /** `name`: what the dot answers ("y at x = 5"); a hover or tap on the graph shows it.
     *  `ask`: the question itself (curve, which box, the value typed), the same however the name is rounded. */
    dots: { x: number; y: number; color: string; name: string; ask: string }[];
    /** `datum`: a tangent that lies on its own curve (a line) is not drawn over it. */
    tangents: { datum: Record<string, unknown>; x: number; y: number; slope: number; color: string }[];
    areas: { datum: Record<string, unknown>; a: number; b: number; color: string }[];
}

export const NO_MARKS: ReadoutMarks = { guides: [], dots: [], tangents: [], areas: [] };

export interface ReadoutController {
    /** The window the graph shows now. */
    view(): PlotWindow;
    /** Called once a pan or zoom rests; `version` changes with it. */
    subscribe(listener: () => void): () => void;
    version(): number;
    /** Where the Values button stands: in the strip of the block the graph is in. */
    strip: HTMLElement;
    draw(marks: ReadoutMarks): void;
    /** Whether a pan or zoom has moved the graph from where it was drawn, and the way back. */
    moved(): boolean;
    reset(): void;
    /** Lets the points pinned on the graph go, before a question of its own is asked. */
    unpin(): void;
    /** The place on the graph the way back is shown in. */
    corner: HTMLElement;
    /** A guide dragged on the graph: the value it is at now, null once the system cancels the drag. One listener, the panel. */
    onDrag(listener: ((field: ReadoutField, value: number | null) => void) | null, onStart?: ((field: ReadoutField) => void) | null): void;
    /** Survives a redraw of the same block (VisualContext.keep). */
    keep?: Map<string, unknown>;
}

type Question = 'y' | 'x' | 'slope' | 'area';
const QUESTIONS: readonly Question[] = ['y', 'x', 'slope', 'area'];
/** The boxes each question has. */
const FIELDS: Record<Question, readonly ReadoutField[]> = { y: ['x'], x: ['y'], slope: ['x'], area: ['from', 'to'] };

/** A box: its text, and the number behind text the panel wrote itself ("3.322" for log₂10).
 *  `group`: what parted thousands when it was typed, so another number style does not turn 1234 into 1.234. */
interface Box { text: string; exact?: number; group?: string }
interface Asked { open: boolean; question: Question; /** Chosen or opened on this graph, so it stays this graph's. */ picked?: boolean; boxes: Partial<Record<ReadoutField, Box>> }
const KEEP = 'plot-readouts';
/** The box being typed in, so a redraw mid-word marks nothing wrong. */
const TYPING_KEEP = 'plot-readouts-typing';

/** The question last chosen, on this device. */
const QUESTION_KEY = 'graph.question';
const readQuestion = (): Question => {
    try {
        const v = localStorage.getItem(QUESTION_KEY);
        return QUESTIONS.find(q => q === v) ?? 'y';
    } catch { return 'y'; }
};
const saveQuestion = (q: Question) => { try { localStorage.setItem(QUESTION_KEY, q); } catch { /* private mode: this visit only */ } };

/** How long a box's typing rests before what is in it is called "not a number". */
const REST_MS = 900;

/** A variable, set as maths sets it. */
const Var = ({ children }: { children: string }) => <i className="font-serif text-[1.1em]">{children}</i>;

/** A number as it is written, left to right in a right-to-left page too. */
const Num = ({ children }: { children: string }) => <span dir="ltr">{children}</span>;

/** A curve's colour as a short stroke of the line itself, as a chart key draws it. */
function Swatch({ color }: { color: string }) {
    return <span aria-hidden="true" className="inline-block w-4 h-[3px] shrink-0 rounded-full" style={{ background: color }} />;
}

/** Points the spec marked and named: a dot, as the graph draws them. */
const PointLabel = ({ point }: { point: KeyPoints }) => (
    <li className="inline-flex min-w-0 items-center gap-2">
        <span aria-hidden="true" className="inline-flex w-4 shrink-0 justify-center"><span className="size-2 rounded-full" style={{ background: point.color }} /></span>
        <MathText content={point.name} className="text-balance text-normal" />
    </li>
);

/** The key of a graph with no curve to read values off: a circle, or points alone. */
export const PointKey = ({ points }: { points: KeyPoints[] }) => (
    <ul className="vb-plot-key mt-2 flex flex-wrap justify-center gap-x-5 gap-y-1 py-1 text-sm text-normal">
        {points.map(p => <PointLabel key={p.index} point={p} />)}
    </ul>
);

function CurveLabel({ curve, decimalComma }: { curve: ReadoutCurve; decimalComma: boolean }) {
    const tex = useMemo(() => formulaTex(curve.fn, { decimalComma }), [curve.fn, decimalComma]);
    const long = curve.fn.length > 28;
    return (
        // The name and the formula may part across two lines; neither breaks
        // inside itself ("y =" alone over "x² − 4" reads as two things), unless
        // the formula is longer than a phone is wide: that one breaks at its signs.
        <span className="inline-flex min-w-0 flex-wrap items-baseline gap-x-2">
            {curve.name && <MathText content={curve.name} className="text-normal" />}
            {tex
                ? <MathText content={`$${tex}$`} inline className={`${long ? '' : 'whitespace-nowrap '}text-secondary`} />
                : <code className={`${long ? 'break-all' : 'whitespace-nowrap'} font-mono text-xs text-secondary`}>y = {curve.fn}</code>}
        </span>
    );
}

const MARK = '\u0001';
/** A place in a translated sentence that `fill` puts a box or a number into. */
const slot = (name: string) => `${MARK}${name}${MARK}`;
/**
 * "from [a] to [b]" in the reader's language, the boxes or numbers where its
 * words put them: one sentence with named places, so a language that says
 * "[a] から [b] まで" is not forced into English order.
 */
function fill(sentence: string, places: Record<string, React.ReactNode>): React.ReactNode[] {
    return sentence.split(MARK).map((piece, i) => {
        if (i % 2) return <span key={i}>{places[piece]}</span>;
        return piece.trim() ? <span key={i} className="whitespace-nowrap">{piece.trim()}</span> : null;
    });
}

/**
 * `fill`'s boxes as wrap units: the words before each later box stay with it,
 * so a narrow row breaks "[a] / to [b]", never "[a] to / [b]"; words after
 * the last box stay with it too ("[a] から [b] まで").
 */
function together(parts: React.ReactNode[]): React.ReactNode[] {
    const chunks: React.ReactNode[][] = [];
    parts.forEach((p, i) => {
        if (p === null) return;
        // Odd pieces are boxes: a new unit starts at the words that lead into
        // a later box, or at a box with no words before it.
        const opens = !chunks.length || (i % 2 === 0 ? i + 1 < parts.length : parts[i - 1] === null);
        if (opens) chunks.push([p]); else chunks[chunks.length - 1].push(p);
    });
    return chunks.map((c, k) => <span key={k} className="inline-flex items-center gap-x-2 whitespace-nowrap">{c}</span>);
}

/** `fill`'s pieces as running text, a space between each (a line of words, not a row of boxes). */
const spaced = (parts: React.ReactNode[]) => parts.filter(Boolean).flatMap((p, i) => (i ? [' ', p] : [p]));

/** A tab's words on one line: where four do not fit, the control wraps whole tabs. */
const tab = (label: string) => <span className="whitespace-nowrap">{label}</span>;

const NO_ESCAPE = { interpolation: { escapeValue: false } };

export default function PlotReadoutPanel({ curves, points, evaluate, controller }: {
    curves: ReadoutCurve[];
    points: KeyPoints[];
    evaluate: PlotEvaluator;
    controller: ReadoutController;
}) {
    const { t, i18n } = useTranslation();
    const num = useNumberFormat();
    // 2^x beside y = 10 asks where they meet; any other graph opens on the
    // question last chosen, on this graph or another one of the page.
    const firstQuestion = (): Question => (asksLevel(curves, controller.view(), evaluate) ? 'x' : readQuestion());
    const [asked, setAsked] = useState<Asked>(() => (controller.keep?.get(KEEP) as Asked | undefined) ?? {
        open: false,
        question: firstQuestion(),
        boxes: {},
    });
    // A pan or zoom that rests can change what "in view" means for y → x.
    useSyncExternalStore(controller.subscribe, controller.version);
    const messageId = useId(), boxId = useId();
    const rootRef = useRef<HTMLDivElement>(null);
    const width = useElementWidth(rootRef);
    // By the panel's own room (in rem, so the interface's text size counts
    // too), never the window's width.
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const wide = width >= 34 * rem;
    // A small phone, or large text: the two area boxes take a line above their columns.
    const tight = width < 19 * rem;
    const tableRef = useRef<HTMLTableElement>(null);
    // How far the rows are stacked, by what was too wide before (see `stack`).
    const [grown, setGrown] = useState({ of: '', by: 0 });

    const { open, question } = asked;
    const update = (change: (prev: Asked) => Asked) => setAsked(prev => {
        const next = change(prev);
        controller.keep?.set(KEEP, next);
        return next;
    });

    // The reader's own number style writes 3,322 and sets 0{,}5 in a formula.
    const decimalComma = num(1.5, { decimals: 1 }).includes(',');
    const format = (v: number, decimals: number) => num(v, { decimals });

    const view = controller.view();
    // Both coordinates are read to one precision, the finer axis's, as a
    // named point's label reads them: y at x = −1.449 is −1.898, never a
    // −1.9 beside the label's (−1.449, −1.899). A log axis keeps its own
    // significant digits (coordinateValue) and has no span to share.
    const spanOf = (d: Domain) => Math.abs(d[1] - d[0]);
    const shared = Math.min(view.xLog ? Infinity : spanOf(view.x), view.yLog ? Infinity : spanOf(view.y));
    const xSpan = view.xLog ? spanOf(view.x) : shared, ySpan = view.yLog ? spanOf(view.y) : shared;
    const xText = (v: number) => coordinateValue(v, xSpan, format, view.xLog);
    const yText = (v: number) => coordinateValue(v, ySpan, format, view.yLog);

    // A rounded answer says so (≈), a whole one does not: 2³ = 8, log₂10 ≈ 3.322.
    const plain = (v: number, decimals: number) => v.toFixed(decimals);
    const xSign = (v: number) => (wholeValue(v, coordinateValue(v, xSpan, plain, view.xLog), view.xLog ? 0 : Math.min(1e-7 * xSpan, 3e-8 * Math.max(1, Math.abs(v)))) ? '=' : '≈');
    // An x was searched for along the axis, and a level a curve only touches is
    // flat there: its x is known to about half the digits, however wide the view. A y is worked out, and is off by rounding only (sin π).
    const ySign = (v: number) => (wholeValue(v, coordinateValue(v, ySpan, plain, view.yLog), view.yLog ? 0 : 1e-13 * ySpan, 1e-12) ? '=' : '≈');
    /** One number on one line: never "1.27 ×" over "10³⁰". */
    const whole = (n: React.ReactNode) => <span className="whitespace-nowrap">{n}</span>;
    const about = <span className="font-normal text-muted">≈{'\u00a0'}</span>;
    const measured = (v: number) => whole(<>{!wholeValue(v, measureValue(v, plain)) && about}{measureValue(v, format)}</>);
    /** "x ≈" before an answer: a bare 3.322 beside "y = 2ˣ" read as the curve's own value. */
    const lead = (name: string, is: string) => <span className="whitespace-nowrap font-normal text-muted"><Var>{name}</Var> {is}{'\u00a0'}</span>;

    // Written into a box without thousands marks: "6.000" edited to "6.50"
    // would be read as six and a half.
    const marks = num(12345, { decimals: 0 }).replace(/\p{Nd}/gu, ''), groupMark = marks[0];
    const bare = (v: number, decimals: number) => (marks ? format(v, decimals).split(marks[0]).join('') : format(v, decimals));
    /** A value the panel writes itself keeps its number: "3.322" still answers as log₂10. */
    const boxOf = (field: ReadoutField, v: number): Box => ({
        text: field === 'y' ? coordinateValue(v, ySpan, bare, view.yLog) : coordinateValue(v, xSpan, bare, view.xLog),
        exact: v,
    });
    const startBoxes = (q: Question): Partial<Record<ReadoutField, Box>> => {
        if (q === 'x') return { y: boxOf('y', startY(curves, view, evaluate)) };
        if (q === 'area') {
            const [a, b] = startSpan(curves, view, evaluate);
            return { from: boxOf('from', a), to: boxOf('to', b) };
        }
        return { x: boxOf('x', startX(curves, view, evaluate)) };
    };
    /** The question's boxes: what they already hold, a start value where they hold nothing. */
    const filled = (prev: Asked, q: Question): Asked => {
        const empty = FIELDS[q].some(f => !prev.boxes[f]?.text.trim());
        return { ...prev, question: q, boxes: empty ? { ...prev.boxes, ...startBoxes(q) } : prev.boxes };
    };

    // "−", "pi/" and "1e" are on the way to a number, not wrong: a box is
    // called wrong once its typing rests, or the learner leaves it. A redraw
    // mid-word carries the typing over.
    const [typing, setTypingNow] = useState<ReadoutField | null>(() => (controller.keep?.get(TYPING_KEEP) as ReadoutField | undefined) ?? null);
    const restTimer = useRef(0);
    const setTyping = (field: ReadoutField | null) => {
        window.clearTimeout(restTimer.current);
        if (field) {
            controller.keep?.set(TYPING_KEEP, field);
            restTimer.current = window.setTimeout(() => setTyping(null), REST_MS);
        } else controller.keep?.delete(TYPING_KEEP);
        setTypingNow(field);
    };
    useEffect(() => {
        // Typing a redraw carried over rests from here.
        if (typing) restTimer.current = window.setTimeout(() => setTyping(null), REST_MS);
        return () => window.clearTimeout(restTimer.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const read = (field: ReadoutField): number | null => {
        const box = asked.boxes[field];
        return box ? box.exact ?? readTyped(box.text, evaluate, box.group ?? groupMark) : null;
    };
    const setBox = (field: ReadoutField, box: Box) => update(prev => ({ ...prev, boxes: { ...prev.boxes, [field]: box } }));
    const setValue = (field: ReadoutField, v: number) => { setTyping(null); setBox(field, boxOf(field, v)); };
    const restart = (field: ReadoutField) => {
        const box = startBoxes(question)[field];
        if (box) { setTyping(null); setBox(field, box); }
    };
    // − and + are heard with what they changed; a drag or typing is not read
    // out at every frame and letter.
    const stepped = useRef<ReadoutField | null>(null);
    const [heard, setHeard] = useState('');
    useEffect(() => {
        const field = stepped.current, table = rootRef.current?.querySelector('table');
        if (!field || !table) return;
        stepped.current = null;
        // "y = 8" names itself; a slope or an area is named by its column.
        const heads = question === 'slope' || question === 'area' ? [...table.querySelectorAll('thead th')].map(h => `${h.textContent?.trim()} `) : [];
        // By curve, not by row: a stacked curve has two rows.
        const answers = [...table.querySelectorAll('tbody')].map((row, i) => {
            const cells = [...row.querySelectorAll('td[data-ask]')], named = heads.slice(-cells.length);
            const said = cells.map((c, k) => `${named[k] ?? ''}${c.textContent?.trim()}`).join(', ');
            return curves.length > 1 && curves[i] ? `${curves[i].name ?? `y = ${curves[i].fn}`}, ${said}` : said;
        }).join('; ');
        const box = field === 'from' ? t('Area from x =') : field === 'to' ? t('Area to x =') : `${field} =`;
        const past = table.querySelector('[data-past]')?.textContent;
        setHeard(`${box} ${asked.boxes[field]?.text ?? ''}${past ? `, ${past}` : ''}: ${answers}`);
    }, [asked, question, curves, t]);
    const step = (field: ReadoutField, dir: 1 | -1) => {
        const v = read(field);
        // Nothing to step from: back to the value the question starts with.
        if (v === null || !Number.isFinite(v)) { restart(field); return; }
        setValue(field, field === 'y' ? stepFrom(v, dir, view.y, view.yLog) : stepFrom(v, dir, view.x, view.xLog));
        stepped.current = field;
    };
    // A box a redraw takes off the page mid-word is not one the learner left:
    // some browsers send it a blur on the way out, which would call the typing
    // the new panel carries over wrong at once. Only a box still on the page
    // was left; left empty, it asks its first value again, never nothing.
    const leave = (field: ReadoutField, box: HTMLInputElement) => queueMicrotask(() => {
        if (!box.isConnected) return;
        setTyping(null);
        if (!box.value.trim()) restart(field);
    });

    // The graph's own drag, always answered by the latest render's reading.
    const beforeDrag = useRef<Box | undefined>(undefined);
    const dragged = useRef({ start: (_: ReadoutField) => {}, to: (_: ReadoutField, __: number | null) => {} });
    dragged.current = {
        start: field => { beforeDrag.current = asked.boxes[field]; },
        // A drag taken back leaves the box as it was typed: "pi/2", not 1.571.
        to: (field, v) => (v === null ? beforeDrag.current && setBox(field, beforeDrag.current)
            : setValue(field, question === 'slope' ? onTurn(curves.map(c => c.datum), v, view.xLog ? Math.abs(v) : spanOf(view.x), evaluate) : v)),
    };
    useEffect(() => {
        controller.onDrag((field, v) => dragged.current.to(field, v), field => dragged.current.start(field));
        return () => controller.onDrag(null);
    }, [controller]);

    const ok = (v: number | null): v is number => v !== null && Number.isFinite(v);
    const x = open && (question === 'y' || question === 'slope') ? read('x') : null;
    const y = open && question === 'x' ? read('y') : null;
    const from = open && question === 'area' ? read('from') : null;
    const to = open && question === 'area' ? read('to') : null;
    const askX = ok(x), askY = ok(y), askArea = ok(from) && ok(to);

    const rows = useMemo(() => curves.map(c => {
        const hits = askY ? xsAt(c.datum, y as number, view.x, evaluate, { xLog: view.xLog }) : null;
        return {
            y: askX ? valueAt(c.datum, x as number, evaluate) : null,
            tooLarge: askX && tooLarge(c.datum, x as number, evaluate),
            slope: askX && question === 'slope' ? slopeAt(c.datum, x as number, evaluate, view.xLog ? undefined : view.x[1] - view.x[0]) : null,
            hits,
            short: hits?.searched ? shortOf(c.datum, y as number, view.x, hits.searched, evaluate, view.xLog) : null,
            lookedIn: view.x,
            area: askArea ? areaUnder(c.datum, from as number, to as number, evaluate) : null,
        };
    // The window the level is looked for in, by value: a render mid-pan reads
    // the window of that moment, and the rested one is read again even when
    // the pan came back to where it last rested.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }), [curves, evaluate, question, askX, askY, askArea, x, y, from, to, `${view.x.join(',')}|${view.xLog}`]);

    // A dot on the graph is named by its question ("y at x = 5"), so the label
    // a hover or a tap shows says what it answers.
    const xDotName = askX ? `y ${t('at {{point}}', { point: `x = ${xText(x)}`, ...NO_ESCAPE })}` : '';
    const yDotName = askY ? `x ${t('at {{point}}', { point: `y = ${yText(y)}`, ...NO_ESCAPE })}` : '';

    // The words round the area's boxes, before or after each as the language has
    // them ("from 1 to 3", 「1 から 3 まで」), tell its two handles apart as well.
    const spanSentence = t('from {{start}} to {{end}}', { start: slot('start'), end: slot('end'), ...NO_ESCAPE });
    const [head, , mid, , tail] = spanSentence.split(MARK).map(p => p.trim());
    const fromWord = head || mid, toWord = head ? mid : tail;

    // Before paint: a dragged line, its dots and its numbers move together.
    useLayoutEffect(() => {
        if (!open) { controller.draw(NO_MARKS); return; }
        const marks: ReadoutMarks = { guides: [], dots: [], tangents: [], areas: [] };
        for (const [field, v] of [['x', x], ['y', y], ['from', from], ['to', to]] as const) {
            if (ok(v)) marks.guides.push({ field, axis: field === 'y' ? 'y' : 'x', at: v, word: field === 'from' ? fromWord : field === 'to' ? toWord : undefined });
        }
        curves.forEach((c, i) => {
            const r = rows[i];
            if (r.y !== null) marks.dots.push({ x: x as number, y: r.y, color: c.color, name: xDotName, ask: `${i}:y@x=${x}` });
            if (r.y !== null && r.slope !== null) marks.tangents.push({ datum: c.datum, x: x as number, y: r.y, slope: r.slope, color: c.color });
            // A stretch on the level is marked at its two ends, never at the
            // edge of the window it was looked for in, which only cuts it.
            const [l, h] = r.lookedIn, edge = 1e-9 * Math.abs(h - l);
            const ends = (r.hits?.stretches ?? []).flat().filter(e => Math.abs(e - l) > edge && Math.abs(e - h) > edge);
            for (const hx of [...r.hits?.xs ?? [], ...ends]) marks.dots.push({ x: hx, y: y as number, color: c.color, name: yDotName, ask: `${i}:x@y=${y}` });
            if (r.area !== null) marks.areas.push({ datum: c.datum, a: from as number, b: to as number, color: c.color });
        });
        controller.draw(marks);
    }, [controller, curves, rows, open, x, y, from, to, xDotName, yDotName, fromWord, toWord]);
    useEffect(() => () => controller.draw(NO_MARKS), [controller]);

    // Said in words: a bare dash reads as an error, or as still loading. A
    // curve with no y at x has "no value"; a level it never reaches is "none
    // found", with where it was looked for.
    const quiet = (text: React.ReactNode) => <span className="text-sm font-normal text-muted">{text}</span>;
    const none = quiet(t('no value'));
    const range = (a: string, b: string) => spaced(fill(t('from {{start}} to {{end}}', { start: slot('start'), end: slot('end'), ...NO_ESCAPE }), { start: <Num>{a}</Num>, end: <Num>{b}</Num> }));
    // Under the answer, on a line of its own: the number is what was asked.
    const outsideView = <>{' '}<span dir={i18n.dir()} className="block whitespace-nowrap text-sm font-normal text-muted">{t('outside the view')}</span></>;
    // An x past the graph's edge is said once, at its box: beside "y = 10" it
    // read as if the line y = 10, there to see, were not on the graph.
    const xPast = open && (question === 'y' || question === 'slope') && askX && (x < view.x[0] || x > view.x[1]);
    /** Whether the graph's height takes in this y. */
    const inView = (v: number) => xPast || (v >= view.y[0] && v <= view.y[1]);
    /** How far the curve goes, told apart from the level asked for, ≈ where rounded. */
    const shortText = (v: number) => {
        const exact = wholeValue(v, shortValue(v, y as number, ySpan, plain, view.yLog), view.yLog ? 0 : 1e-13 * ySpan, 1e-12);
        return `${exact ? '' : '≈\u00a0'}${shortValue(v, y as number, ySpan, format, view.yLog)}`;
    };
    const hitsText = (h: LevelHits, short: ReturnType<typeof shortOf>) => {
        if (h.every) return t('every x');
        // Nothing found says where it was looked for, never that there is
        // none at all: x² = 10000 has its x past a search about a narrow window.
        if (!h.xs.length && !h.stretches.length) {
            // The curve turns back before the level: said by how far it goes, which is the reason.
            if (short) {
                const goes = short.end === 'lowest' ? t('not reached, the lowest y found is {{value}}', { value: slot('value'), ...NO_ESCAPE }) : t('not reached, the highest y found is {{value}}', { value: slot('value'), ...NO_ESCAPE });
                return quiet(<span dir={i18n.dir()}>{goes.split(MARK).map((piece, i) => (i % 2 ? <Num key={i}>{shortText(short.y)}</Num> : piece))}</span>);
            }
            return quiet(<span dir={i18n.dir()}>{t('none found')}{h.searched && <>{' '}{range(xText(h.searched[0]), xText(h.searched[1]))}</>}</span>);
        }
        // A point, or a stretch the curve lies along ("from −3 to 0"), in x order.
        const found = [...h.xs.map(v => [v, v] as const), ...h.stretches].sort((a, b) => a[0] - b[0]);
        // A comma inside a number (3,32 or 1,234) never doubles as the list's
        // separator, as a named point's (1,234; 5) does not.
        const sep = found.some(([a, b]) => xText(a).includes(',') || xText(b).includes(',')) ? ';' : ',';
        // A long list breaks between its numbers, never inside one; read left
        // to right as the x axis runs, in a right-to-left page too.
        return (
            <>
                {lead('x', found.every(s => s.every(v => xSign(v) === '=')) ? '=' : '≈')}
                {found.map(([a, b], i) => (
                    <span key={i}>
                        <span className="whitespace-nowrap">
                            {a === b ? xText(a) : <span dir={i18n.dir()}>{range(xText(a), xText(b))}</span>}
                            {i < found.length - 1 || h.more ? sep : ''}
                        </span>{' '}
                    </span>
                ))}
                {h.more && <span>…</span>}
                {h.outside && outsideView}
            </>
        );
    };

    // A curve that dips below the axis in view, or over the interval asked
    // about; and bounds typed right to left, which turn the integral's sign.
    const dips = useMemo(() => open && question === 'area' && curves.some(c => dipsBelow(c, view, evaluate)),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [open, question, curves, evaluate, view.x.join(','), view.y.join(',')]);
    const backwards = askArea && (from as number) > (to as number);
    // By sign, left to right: wholly under the axis the two are 1.5 and −1.5.
    const below = dips || rows.some(r => r.area && r.area.area - (backwards ? -1 : 1) * r.area.integral > 1e-9 * r.area.area);
    const apart = below || backwards;

    /** What the question's columns hold, blank while its box holds no number. */
    const columns: { key: string; head: React.ReactNode; cell: (i: number) => React.ReactNode }[] = {
        y: [{ key: 'y', head: <span className="sr-only">y</span>, cell: (i: number) => askX && (rows[i].y === null ? none : <>{whole(<>{lead('y', ySign(rows[i].y as number))}{yText(rows[i].y as number)}</>)}{!inView(rows[i].y as number) && outsideView}</>) }],
        x: [{ key: 'x', head: <span className="sr-only">x</span>, cell: (i: number) => rows[i].hits && hitsText(rows[i].hits as LevelHits, rows[i].short) }],
        slope: [
            { key: 'y', head: <Var>y</Var>, cell: (i: number) => askX && (rows[i].y === null ? none : <>{whole(<>{ySign(rows[i].y as number) === '≈' && about}{yText(rows[i].y as number)}</>)}{!inView(rows[i].y as number) && outsideView}</>) },
            { key: 'slope', head: t('Slope'), cell: (i: number) => askX && (rows[i].slope === null ? none : measured(rows[i].slope as number)) },
        ],
        // The signed integral and the area between the curve and the x axis:
        // the integral is what a lesson computes, the area what "the area
        // under the curve" asks, and where the curve dips below the axis the
        // two part ways (the line under the rows says how).
        // Where nothing parts them they are one number, said once.
        area: (apart ? ['integral', 'area'] as const : ['area'] as const).map(pick => ({
            key: pick,
            head: pick === 'area' ? t('Area') : t('Integral'),
            cell: (i: number) => askArea && (rows[i].area ? measured(rows[i].area![pick]) : none),
        })),
    }[question];

    // Under the rows, in a sentence: why a row has no value, then what the
    // numbers mean while there are any.
    const notes: string[] = [];
    if (open && question !== 'x' && (question === 'area' ? askArea : askX)) {
        const lacks = (r: typeof rows[number]) => (question === 'area' ? r.area === null : r.y === null);
        if (question === 'area') {
            if (rows.some(lacks)) notes.push(t('No value: over this range of x the curve has a gap or runs off without end.'));
        } else {
            if (rows.some(r => lacks(r) && !r.tooLarge)) notes.push(t('No value: the curve has no point at this x.'));
            if (rows.some(r => r.tooLarge)) notes.push(t('No value: y is too large to write at this x.'));
            if (question === 'slope' && rows.some(r => r.y !== null && r.slope === null)) notes.push(t('No slope: the curve has a corner, an end or a vertical tangent at this x.'));
        }
        if (question === 'slope' && rows.some(r => r.slope !== null)) {
            notes.push(t('How steep the curve is at this x: if it went on straight from here, y would change by this much for each 1 that x grows.'));
        }
        if (question === 'area' && !rows.every(lacks)) {
            notes.push(below ? t('Parts below the x-axis count as negative in the integral and as positive in the area.') : t('The area lies between each curve and the x-axis.'));
            if (backwards) notes.push(t('Going from right to left turns the sign of the integral.'));
        }
    }

    const fields = FIELDS[question];
    // The first box that holds no number, quoted in the message.
    const wrong = open ? fields.find(f => { const v = read(f); return typing !== f && v !== null && Number.isNaN(v); }) : undefined;
    const wrongText = wrong ? asked.boxes[wrong]?.text ?? '' : '';

    const stepper = (field: ReadoutField, label: string) => (
        <TextStepper
            key={field}
            id={fields.length === 1 ? boxId : undefined}
            label={label}
            // Which box: a redraw puts the typing back into the same one (plotReadoutLayer).
            data-readout={field}
            value={asked.boxes[field]?.text ?? ''}
            onChange={text => { setTyping(field); setBox(field, { text, group: groupMark ?? '' }); }}
            onStep={dir => step(field, dir)}
            // The whole value is chosen on arrival, so a number typed replaces it.
            onFocus={e => e.currentTarget.select()}
            onBlur={e => leave(field, e.currentTarget)}
            invalid={wrong === field}
            aria-describedby={wrong === field || xPast ? messageId : undefined}
            // Large text on a small phone has no room for the longer box.
            width={wide || (fields.length === 1 && width >= 14 * rem) ? 'w-20' : 'w-14'}
        />
    );
    // A width in rem cannot know how long a formula or an answer is, so the
    // rows are measured: too wide for the panel, the boxes take their own line,
    // then each formula stands above its answers. It never goes back for the
    // same question and room, so a drag past a short number moves nothing.
    const stackOf = `${question}|${width}|${rem}|${i18n.language}|${curves.map(c => `${c.name}:${c.fn}`).join('|')}`;
    const stack = Math.max(question === 'area' && tight ? 1 : 0, grown.of === stackOf ? grown.by : 0);
    useLayoutEffect(() => {
        const table = tableRef.current, room = rootRef.current?.clientWidth ?? 0;
        if (table && room && stack < 2 && table.offsetWidth > room) setGrown({ of: stackOf, by: stack + 1 });
    });
    const boxesAbove = stack >= 1, formulasAbove = stack === 2;
    const spanBox = { start: stepper('from', t('Area from x =')), end: stepper('to', t('Area to x =')) };
    // One line where the panel has the room; on a phone one box under the
    // other, on one edge, the words before or after them as the language has it.
    const boxes = question === 'area'
        ? wide ? <><Var>x</Var>{together(fill(spanSentence, spanBox))}</>
            : (
                <span className="inline-grid grid-cols-[auto_auto_auto] items-center gap-x-2 gap-y-2 whitespace-nowrap">
                    <span><Var>x</Var>{head && ` ${head}`}</span>{spanBox.start}<span>{!head && mid}</span>
                    <span>{head && mid}</span>{spanBox.end}<span>{tail}</span>
                </span>
            )
        : <><label htmlFor={boxId} className="whitespace-nowrap" dir="ltr"><Var>{question === 'x' ? 'y' : 'x'}</Var> =</label>{stepper(fields[0], question === 'x' ? 'y' : 'x')}</>;
    // "x = 3" reads left to right in every language; "from … to …" as the page does.
    const asking = <span className="inline-flex items-center gap-2" dir={question === 'area' ? undefined : 'ltr'}>{boxes}</span>;

    const choose = (q: Question) => { controller.unpin(); saveQuestion(q); setTyping(null); update(prev => ({ ...filled(prev, q), picked: true })); };
    const toggle = () => { setTyping(null); update(prev => (prev.open ? { ...prev, open: false } : { ...filled(prev, prev.picked ? prev.question : firstQuestion()), open: true, picked: true })); };
    // Centred under the graph: on one line, or, where two or three formulas do
    // not fit it, one under another as one block with their colours in a column.
    const keyRef = useRef<HTMLUListElement>(null);
    const [stacked, setStacked] = useState(false);
    useLayoutEffect(() => {
        const items = [...(keyRef.current?.children ?? [])];
        if (!items.length || !width) return;
        const gap = 1.25 * rem; // gap-x-5
        setStacked(items.length < 4 && items.reduce((sum, item) => sum + item.getBoundingClientRect().width + gap, -gap) > width + 1);
    }, [open, width, rem, curves, points, decimalComma, i18n.language]);
    const onToggle = () => { if (!open) controller.unpin(); toggle(); };
    // The headings stand level with the box they share a line with.
    const headAt = boxesAbove || xPast ? 'align-bottom pb-2' : question === 'area' && !wide ? 'align-bottom pb-4 touch:pb-5' : 'align-middle pb-2';

    // Many answers need the room beside a short formula, which the wider box
    // above it would hold: the box then stands over a column more.
    const over = question === 'x' ? 1 : 0, across = columns.length + 1 + over;
    // On a line of its own, a row of heads or answers takes the formulas' column in too.
    const heads = columns.map((col, k) => (
        <th key={col.key} scope="col" colSpan={boxesAbove && k === 0 ? 2 + over : 1} className={`ps-4 text-end font-normal text-muted ${headAt}`}>{col.head}</th>
    ));

    return (
        // `relative`: the stage scrolls sideways, and an sr-only cell must be
        // placed inside it, not at the foot of the page.
        <div ref={rootRef} className="vb-plot-key relative mt-2 text-sm text-normal">
            {controller.moved() && createPortal(
                <IconButton size="sm" variant="neutral" dir={i18n.dir()} className="bg-surface" onClick={controller.reset} label={t('Reset view')} icon={<RotateCcw size={14} aria-hidden="true" />} />,
                controller.corner,
            )}
            {/* It turns from Values into Close where it stands; the keyboard stays on it. */}
            {createPortal(
                <Button size="sm" variant="quiet" dir={i18n.dir()} aria-expanded={open} data-readout="values" onClick={onToggle} className="shrink-0 focus-visible:ring-inset touch:min-w-11"
                    icon={open ? <X size={14} aria-hidden="true" /> : <Crosshair size={14} aria-hidden="true" />}>
                    <span data-strip-word="">{open ? t('Close') : t('Values')}</span>
                </Button>,
                controller.strip,
            )}
            {open ? (
                <SegmentedControl
                    label={t('Values')}
                    value={question}
                    onChange={choose}
                    block={!wide}
                    // Longer words, larger text: two over two, never three and one.
                    pairs
                    options={[
                        { value: 'y', label: tab(t('Find y')) },
                        { value: 'x', label: tab(t('Find x')) },
                        { value: 'slope', label: tab(t('Slope')) },
                        { value: 'area', label: tab(t('Area')) },
                    ]}
                />
            ) : (
                <ul ref={keyRef} className={`flex gap-x-5 gap-y-1 pb-2 ${stacked ? 'mx-auto w-fit flex-col items-start' : 'flex-wrap items-center justify-center'}`}>
                    {curves.map(c => (
                        <li key={c.index} className="inline-flex min-w-0 items-center gap-2">
                            <Swatch color={c.color} />
                            <CurveLabel curve={c} decimalComma={decimalComma} />
                        </li>
                    ))}
                    {points.map(p => <PointLabel key={p.index} point={p} />)}
                </ul>
            )}
            {open && (
                <>
                    <table ref={tableRef} className="mt-3 w-full border-collapse" data-question={question}>
                        <thead>
                            {/* One cell holds the boxes, stacked or not: moved to another, they would lose the
                                focus, and a phone its keyboard, on the letter that made an answer too long. */}
                            <tr>
                                <td colSpan={boxesAbove ? across : 1 + over} className="p-0 pb-2 text-start">
                                    {asking}
                                    {xPast && !wrong && <span id={messageId} data-past className="block pt-1 text-muted">{t('outside the view')}</span>}
                                </td>
                                {!boxesAbove && heads}
                            </tr>
                            {boxesAbove && <tr>{heads}</tr>}
                            {wrong && (
                                <tr>
                                    <td colSpan={across} className="p-0 pb-2">
                                        <p id={messageId} role="alert" className="text-sm text-danger">
                                            {t('“{{text}}” is not a number. Type one such as {{example}} or pi/2.', {
                                                text: wrongText.length > 16 ? `${wrongText.slice(0, 15)}…` : wrongText,
                                                example: num(2.5, { decimals: 1 }),
                                            })}
                                        </p>
                                    </td>
                                </tr>
                            )}
                        </thead>
                        {curves.map((c, i) => {
                            const formula = <span className="flex min-h-6 items-center gap-2"><Swatch color={c.color} /><CurveLabel curve={c} decimalComma={decimalComma} /></span>;
                            const answers = columns.map((col, k) => (
                                <td key={col.key} data-ask={col.key} colSpan={k === 0 ? (formulasAbove ? 2 : 1) + over : 1} className={`${formulasAbove ? 'pb-2' : 'py-2'} ps-4 text-end text-base font-medium tabular-nums text-balance text-strong`}><span dir="ltr">{col.cell(i)}</span></td>
                            ));
                            return (
                                <tbody key={c.index} data-curve={c.index} className="border-t border-line">
                                    {formulasAbove
                                        ? <><tr><th scope="rowgroup" colSpan={across} className="pt-2 text-start font-normal">{formula}</th></tr><tr>{answers}</tr></>
                                        : <tr><th scope="row" className={`py-2 text-start font-normal ${question === 'x' ? 'w-px' : ''}`}>{formula}</th>{answers}</tr>}
                                </tbody>
                            );
                        })}
                    </table>
                    {points.length > 0 && (
                        <ul className="flex flex-wrap gap-x-5 gap-y-1 border-t border-line py-2">
                            {points.map(p => <PointLabel key={p.index} point={p} />)}
                        </ul>
                    )}
                    {/* A wave's answers go on past the window: many of them say which stretch of x they are from. */}
                    {question === 'x' && rows.some(r => r.hits && !r.hits.outside && (r.hits.more || r.hits.xs.length > 2)) && (
                        <p className="mt-1 text-sm text-muted" data-span><Var>x</Var>{' '}{range(xText(view.x[0]), xText(view.x[1]))}</p>
                    )}
                    {notes.length > 0 && <p className="mt-1 max-w-xl text-sm text-muted">{notes.join(' ')}</p>}
                    <span role="status" className="sr-only">{heard}</span>
                </>
            )}
        </div>
    );
}
