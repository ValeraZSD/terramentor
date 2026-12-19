/**
 * The line under a function graph: its key, and the one control that opens
 * its readouts.
 *
 * At rest it is the key alone, each curve's colour beside its formula as a
 * textbook prints it (plotFormula.ts), and a quiet Values button. Values opens
 * the questions a graphing calculator answers, asked by typing a number:
 * x gives y on every curve, y gives every x where a curve reaches it, and two
 * boxes the learner ticks add the slope at that x and the area between two x
 * values. The key then heads a table of answers, one column per curve as a
 * calculator's value table has them (Desmos, the TI-84's TABLE), one row per
 * question as GeoGebra's Function Inspector lists them: each box heads the
 * rows it answers, so a question is typed once, a formula written once, and
 * every answer sits under its curve and beside its question.
 *
 * What the learner typed stays across a redraw of the same graph (the block's
 * `keep`); which of Slope and Area are on is a choice about how they read
 * graphs, so it is remembered on this device for every graph.
 */
import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Crosshair } from 'lucide-react';
import { Button } from '../ui/Button';
import { TextInput } from '../ui/Field';
import Checkbox from '../Checkbox';
import MathText from '../MathText';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { useElementWidth } from '../../hooks/useElementWidth';
import type { Domain, PlotEvaluator } from './plotDomain';
import { formulaTex } from './plotFormula';
import { areaUnder, coordinateValue, measureValue, readTyped, slopeAt, valueAt, xsAt, type LevelHits, type ReadoutCurve } from './plotReadouts';

export interface ReadoutMarks {
    /** The typed x and y, drawn as guides across the plot. */
    x: number | null;
    y: number | null;
    /** `name`: what the dot answers, as its row says it ("y at x = 5"); a hover or tap on the graph shows it.
     *  `ask`: the question itself (curve, which box, the value typed), the same however the name is rounded. */
    dots: { x: number; y: number; color: string; name: string; ask: string }[];
    /** `datum`: a tangent that lies on its own curve (a line) is not drawn over it. */
    tangents: { datum: Record<string, unknown>; x: number; y: number; slope: number; color: string }[];
    areas: { datum: Record<string, unknown>; a: number; b: number; color: string }[];
}

export const NO_MARKS: ReadoutMarks = { x: null, y: null, dots: [], tangents: [], areas: [] };

export interface ReadoutController {
    /** The window the graph shows now. */
    view(): { x: Domain; y: Domain; xLog: boolean; yLog: boolean };
    /** Called once a pan or zoom rests; `version` changes with it. */
    subscribe(listener: () => void): () => void;
    version(): number;
    draw(marks: ReadoutMarks): void;
    /** Survives a redraw of the same block (VisualContext.keep). */
    keep?: Map<string, unknown>;
}

interface Typed { open: boolean; x: string; y: string; from: string; to: string }
type Field = 'x' | 'y' | 'from' | 'to';
const KEEP = 'plot-readouts';
/** The box being typed in, so a redraw mid-word marks nothing wrong. */
const TYPING_KEEP = 'plot-readouts-typing';
const EMPTY: Typed = { open: false, x: '', y: '', from: '', to: '' };

/** Which readouts the learner keeps on, on this device. */
const SHOWN_KEY = 'graph.readouts';
interface Shown { slope: boolean; area: boolean }
function readShown(): Shown {
    try {
        const v = JSON.parse(localStorage.getItem(SHOWN_KEY) ?? '{}') as Partial<Shown>;
        return { slope: v.slope === true, area: v.area === true };
    } catch {
        return { slope: false, area: false };
    }
}
// One choice for every graph: ticking Slope under one graph ticks it under
// the others on the page at once.
let shownNow: Shown | null = null;
const shownListeners = new Set<() => void>();
const shownStore = {
    get: (): Shown => (shownNow ??= readShown()),
    set(next: Shown) {
        shownNow = next;
        try { localStorage.setItem(SHOWN_KEY, JSON.stringify(next)); } catch { /* private mode: this visit only */ }
        shownListeners.forEach(l => l());
    },
    subscribe(listener: () => void) {
        shownListeners.add(listener);
        return () => { shownListeners.delete(listener); };
    },
};

/** How long a box's typing rests before what is in it is called "not a number". */
const REST_MS = 900;

/** A variable, set as maths sets it. */
const Var = ({ children }: { children: string }) => <i className="font-serif text-[1.05em]">{children}</i>;

/** A number as it is written, left to right in a right-to-left page too. */
const Num = ({ children }: { children: string }) => <span dir="ltr">{children}</span>;

/** A curve's colour as a short stroke of the line itself, as a chart key draws it. */
function Swatch({ color }: { color: string }) {
    return <span aria-hidden="true" className="inline-block w-4 h-[3px] shrink-0 rounded-full" style={{ background: color }} />;
}

function CurveLabel({ curve, decimalComma }: { curve: ReadoutCurve; decimalComma: boolean }) {
    const tex = useMemo(() => formulaTex(curve.fn, { decimalComma }), [curve.fn, decimalComma]);
    return (
        // The name and the formula may part across two lines; neither breaks
        // inside itself ("y =" alone over "x² − 4" reads as two things).
        <span className="inline-flex min-w-0 flex-wrap items-baseline gap-x-2">
            {curve.name && <MathText content={curve.name} className="whitespace-nowrap text-slate-700 dark:text-slate-200" />}
            {tex
                ? <MathText content={`$${tex}$`} inline className="whitespace-nowrap text-slate-600 dark:text-slate-300" />
                : <code className="whitespace-nowrap font-mono text-xs text-slate-600 dark:text-slate-300">y = {curve.fn}</code>}
        </span>
    );
}

/** A box a coordinate is typed into as the learner writes numbers. */
function NumberInput({ field, value, onChange, onBlur, invalid, wide, inputRef, describedBy, id, name }: {
    /** Which box: a redraw puts the typing back into the same one (plotReadoutLayer). */
    field: Field;
    value: string;
    onChange: (v: string) => void;
    onBlur: (e: React.FocusEvent<HTMLInputElement>) => void;
    invalid: boolean;
    /** The panel has the room for the wider box. */
    wide: boolean;
    inputRef?: React.Ref<HTMLInputElement>;
    describedBy?: string;
    id?: string;
    /** Its name when no label stands beside it. */
    name?: string;
}) {
    // TextInput fills its box (`w-full`), so the box is what has the width.
    return (
        <span className={`inline-block shrink-0 ${wide ? 'w-20' : 'w-16'}`}>
        <TextInput
            id={id}
            ref={inputRef}
            data-readout={field}
            // The Values button's height, at the table's text size; a finger
            // still gets 44px (`touch:min-h-11`).
            size="md"
            // Red while the learner is still in the box too: the focus ring
            // would otherwise hide which box the message below is about. `!`:
            // the field's own `border-slate-300` comes later in the stylesheet.
            className={`tabular-nums ${invalid ? '!border-red-500 dark:!border-red-400 focus-visible:!border-red-500 focus-visible:!ring-red-500 dark:focus-visible:!border-red-400 dark:focus-visible:!ring-red-400' : ''}`}
            value={value}
            onChange={e => onChange(e.target.value)}
            onBlur={onBlur}
            aria-label={name}
            aria-invalid={invalid || undefined}
            aria-describedby={describedBy}
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="done"
            dir="ltr"
        />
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

/** "x = 1", set as maths sets it, left to right in every page. */
const Equation = ({ letter, value }: { letter: 'x' | 'y'; value: string }) => (
    <span dir="ltr" className="whitespace-nowrap"><Var>{letter}</Var> = {value}</span>
);

export default function PlotReadoutPanel({ curves, evaluate, controller }: {
    curves: ReadoutCurve[];
    evaluate: PlotEvaluator;
    controller: ReadoutController;
}) {
    const { t, i18n } = useTranslation();
    const num = useNumberFormat();
    const [typed, setTyped] = useState<Typed>(() => ({ ...EMPTY, ...(controller.keep?.get(KEEP) as Typed | undefined) }));
    const shown = useSyncExternalStore(shownStore.subscribe, shownStore.get);
    // A pan or zoom that rests can change what "in view" means for y → x.
    const settled = useSyncExternalStore(controller.subscribe, controller.version);
    const xBox = useRef<HTMLInputElement>(null);
    const openedHere = useRef(false);
    const invalidId = useId();
    const xId = useId(), yId = useId();
    const rootRef = useRef<HTMLDivElement>(null);
    const tableRef = useRef<HTMLTableElement>(null);
    const width = useElementWidth(rootRef);
    // How far the table had to give way for what it holds now (`layoutKey`):
    // 1 each name's context on a line under it, 2 stacked.
    const [fit, setFit] = useState<{ key: string; step: 1 | 2 } | null>(null);
    // The wider box where the panel itself has the room (24rem, so the
    // interface's text size scales it too), never by the window's width.
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const wide = width >= 24 * rem;

    const update = (patch: Partial<Typed>) => setTyped(prev => {
        const next = { ...prev, ...patch };
        controller.keep?.set(KEEP, next);
        return next;
    });
    const toggleShown = (key: keyof Shown, on: boolean) => shownStore.set({ ...shownStore.get(), [key]: on });

    // "−", "pi/" and "1e" are on the way to a number, not wrong: a box is
    // called wrong once its typing rests, or the learner leaves it. The other
    // boxes say what is wrong with them meanwhile, and a redraw mid-word
    // carries the typing over.
    const [typing, setTypingNow] = useState<Field | null>(() => (controller.keep?.get(TYPING_KEEP) as Field | undefined) ?? null);
    const restTimer = useRef(0);
    const setTyping = (field: Field | null) => {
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
    const edit = (field: Field, text: string) => {
        setTyping(field);
        update({ [field]: text });
    };
    // A box a redraw takes off the page mid-word is not one the learner left:
    // some browsers send it a blur on the way out, which would call the typing
    // the new panel carries over wrong at once. Only a box still on the page
    // was left.
    const leave = (e: React.FocusEvent<HTMLInputElement>) => {
        const box = e.currentTarget;
        queueMicrotask(() => { if (box.isConnected) setTyping(null); });
    };

    // The reader's own number style writes 3,322 and sets 0{,}5 in a formula.
    const decimalComma = num(1.5, { decimals: 1 }).includes(',');
    const format = (v: number, decimals: number) => num(v, { decimals });
    const read = (text: string) => readTyped(text, evaluate);
    const x = read(typed.x), y = read(typed.y), from = read(typed.from), to = read(typed.to);
    const ok = (v: number | null): v is number => v !== null && Number.isFinite(v);
    const bad = (field: Field, v: number | null) => typing !== field && v !== null && Number.isNaN(v);

    const view = controller.view();
    const askX = typed.open && ok(x);
    const askY = typed.open && ok(y);
    const askSlope = askX && shown.slope;
    const askArea = typed.open && shown.area && ok(from) && ok(to);

    // Both coordinates are read to one precision, the finer axis's, as a
    // named point's label reads them: y at x = −1.449 is −1.898, never a
    // −1.9 beside the label's (−1.449, −1.899). A log axis keeps its own
    // significant digits (coordinateValue) and has no span to share.
    const shared = Math.min(view.xLog ? Infinity : Math.abs(view.x[1] - view.x[0]), view.yLog ? Infinity : Math.abs(view.y[1] - view.y[0]));
    const xSpan = view.xLog ? Math.abs(view.x[1] - view.x[0]) : shared, ySpan = view.yLog ? Math.abs(view.y[1] - view.y[0]) : shared;
    const xText = askX ? coordinateValue(x as number, xSpan, format, view.xLog) : '';
    const yText = askY ? coordinateValue(y as number, ySpan, format, view.yLog) : '';
    // A dot on the graph is named as its row is ("y at x = 5"), so the
    // label a hover or a tap shows points back at the row it answers.
    const plain = { interpolation: { escapeValue: false } };
    const xDotName = askX ? `y ${t('at {{point}}', { point: `x = ${xText}`, ...plain })}` : '';
    const yDotName = askY ? `x ${t('at {{point}}', { point: `y = ${yText}`, ...plain })}` : '';

    const rows = useMemo(() => curves.map(c => ({
        y: askX ? valueAt(c.datum, x as number, evaluate) : null,
        slope: askSlope ? slopeAt(c.datum, x as number, evaluate) : null,
        hits: askY ? xsAt(c.datum, y as number, view.x, evaluate, { xLog: view.xLog }) : null,
        lookedIn: view.x,
        area: askArea ? areaUnder(c.datum, from as number, to as number, evaluate) : null,
    // The window the level is looked for in, by value: a render mid-pan reads
    // the window of that moment, and the rested one (`settled` re-renders) is
    // read again even when the pan came back to where it last rested.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    })), [curves, evaluate, askX, askY, askSlope, askArea, x, y, from, to, `${view.x.join(',')}|${view.xLog}`]);

    useEffect(() => {
        if (!typed.open) { controller.draw(NO_MARKS); return; }
        const marks: ReadoutMarks = { x: askX ? x as number : null, y: askY ? y as number : null, dots: [], tangents: [], areas: [] };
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
    }, [controller, curves, rows, typed.open, askX, askY, x, y, from, to, xDotName, yDotName]);
    useEffect(() => () => controller.draw(NO_MARKS), [controller]);

    // Opened by a press: the x box takes the typing. Not on a redraw that
    // finds the panel already open.
    useEffect(() => {
        if (typed.open && openedHere.current) xBox.current?.focus();
        openedHere.current = false;
    }, [typed.open]);

    // Said in words: a bare dash reads as an error, or as still loading. A
    // curve with no y at x has "no value"; a level it never reaches has "no
    // solution" (it has a value everywhere; no x gives that one).
    const quiet = (text: string) => <span className="text-xs font-normal text-slate-500 dark:text-slate-400">{text}</span>;
    const none = quiet(t('no value'));
    const hitsText = (h: LevelHits | null) => {
        if (!h) return null;
        if (h.every) return t('every x');
        const text = (v: number) => coordinateValue(v, xSpan, format, view.xLog);
        // Nothing found says where it was looked for, never that there is
        // none at all: x² = 10000 has its x past a search about a narrow window.
        if (!h.xs.length && !h.stretches.length) {
            if (!h.searched) return quiet(t('none found'));
            return <>{quiet(t('none found'))}{' '}<span dir={i18n.dir()} className="block whitespace-nowrap text-xs font-normal text-slate-500 dark:text-slate-400">
                {spaced(fill(t('from {{start}} to {{end}}', { start: slot('start'), end: slot('end'), interpolation: { escapeValue: false } }), { start: <Num>{text(h.searched[0])}</Num>, end: <Num>{text(h.searched[1])}</Num> }))}
            </span></>;
        }
        // A point, or a stretch the curve lies along ("from −3 to 0"), in x order.
        const found = [...h.xs.map(v => [v, v] as const), ...h.stretches].sort((a, b) => a[0] - b[0]);
        // A comma inside a number (3,32 or 1,234) never doubles as the list's
        // separator, as a named point's (1,234; 5) does not.
        const sep = found.some(([a, b]) => text(a).includes(',') || text(b).includes(',')) ? ';' : ',';
        // A long list breaks between its numbers, never inside one; read left
        // to right as the x axis runs, in a right-to-left page too.
        const list = (
            <span dir="ltr" className="whitespace-normal">
                {found.map(([a, b], i) => (
                    <span key={i} className="whitespace-nowrap">
                        {a === b ? text(a) : (
                            <span dir={i18n.dir()} className="inline-flex items-baseline gap-x-1">
                                {fill(t('from {{start}} to {{end}}', { start: slot('start'), end: slot('end'), interpolation: { escapeValue: false } }), { start: <Num>{text(a)}</Num>, end: <Num>{text(b)}</Num> })}
                            </span>
                        )}
                        {i < found.length - 1 || h.more ? sep : ''}{' '}
                    </span>
                ))}
                {h.more && <span>…</span>}
            </span>
        );
        // The note on a line of its own under the number, so the number keeps
        // the column's edge with the others.
        return h.outside
            ? <>{list} <span className="block whitespace-nowrap text-xs font-normal text-slate-500 dark:text-slate-400">{t('off the graph')}</span></>
            : list;
    };

    // Each answer row says what it answers ("y at x = 1", "Integral from −2
    // to 2"), muted after its name: the box above it heads the group, but a
    // row read on its own, or "x" right under "y =", is easily read crossed.
    // A screen reader hears the slope's in full ("Slope of the tangent at
    // x = 1"), which the eye has in the dashed line.
    const fromText = askArea ? coordinateValue(from as number, xSpan, format, view.xLog) : '';
    const toText = askArea ? coordinateValue(to as number, xSpan, format, view.xLog) : '';
    const atX = spaced(fill(t('at {{point}}', { point: slot('point'), interpolation: { escapeValue: false } }), { point: <Equation letter="x" value={xText} /> }));
    const atY = spaced(fill(t('at {{point}}', { point: slot('point'), interpolation: { escapeValue: false } }), { point: <Equation letter="y" value={yText} /> }));
    // The slope is the tangent's, and saying so names the dashed line too.
    const ofTangent = spaced(fill(t('of the tangent at {{point}}', { point: slot('point'), interpolation: { escapeValue: false } }), { point: <Equation letter="x" value={xText} /> }));
    const between = spaced(fill(t('from {{start}} to {{end}}', { start: slot('start'), end: slot('end'), interpolation: { escapeValue: false } }), { start: <Num>{fromText}</Num>, end: <Num>{toText}</Num> }));
    // The same words while a box is empty or bad, never seen: a row asked
    // nothing yet takes the room it will take answered, so the layout and the
    // columns are chosen once, and an answer coming moves nothing.
    const typedOr0 = (s: string) => s.trim() || '0';
    const atXIdle = spaced(fill(t('at {{point}}', { point: slot('point'), interpolation: { escapeValue: false } }), { point: <Equation letter="x" value={typedOr0(typed.x)} /> }));
    const atYIdle = spaced(fill(t('at {{point}}', { point: slot('point'), interpolation: { escapeValue: false } }), { point: <Equation letter="y" value={typedOr0(typed.y)} /> }));
    const betweenIdle = spaced(fill(t('from {{start}} to {{end}}', { start: slot('start'), end: slot('end'), interpolation: { escapeValue: false } }), { start: <Num>{typedOr0(typed.from)}</Num>, end: <Num>{typedOr0(typed.to)}</Num> }));

    // The first box that holds no number, named by what is in it, so the
    // message points at the box without colour alone.
    // Each group's own: x and y can both be wrong, and each box points at the
    // message under it; the interval's two bounds share one, about the first.
    const isBad = (f: Field) => (f === 'x' ? bad(f, x) : f === 'y' ? bad(f, y) : shown.area && bad(f, f === 'from' ? from : to));
    const badIn = (fields: readonly Field[]) => fields.find(isBad);
    const groupOf = (f: Field): readonly Field[] => (f === 'from' || f === 'to' ? ['from', 'to'] : [f]);
    const messageId = (f: Field) => `${invalidId}-${groupOf(f)[0]}`;
    const badBoxes = (['x', 'y', 'from', 'to'] as const).filter(isBad).join(',');
    const described = (f: Field) => (badIn(groupOf(f)) === f ? messageId(f) : undefined);

    // An answer is blank until its box holds a number: the row keeps its
    // place, so typing never moves the boxes under the learner's hands.
    const coordinate = (v: number | null, span: number, log: boolean) => (v === null ? none : <Num>{coordinateValue(v, span, format, log)}</Num>);
    const measured = (pick: 'integral' | 'area') => (i: number) => {
        const r = rows[i].area;
        return r ? <Num>{measureValue(r[pick], format)}</Num> : none;
    };
    // The interval's sentence parts where its first box goes: the words before
    // it ("from") name the group beside the x, so every group's first box
    // starts on one edge; a sentence that opens with the box ("{{start}} から")
    // names the group by the x alone.
    const span = t('from {{start}} to {{end}}', { start: slot('start'), end: slot('end'), interpolation: { escapeValue: false } });
    const spanLead = span.slice(0, Math.max(0, span.indexOf(MARK))).trim();

    /** `context`: what the row answers, false while its box holds no number; `seen`: a shorter one for the eye; `idle`: its unseen stand-in. */
    interface Answer { key: string; label: React.ReactNode; context: React.ReactNode; seen?: React.ReactNode; idle: React.ReactNode; cell: (i: number) => React.ReactNode }
    interface Group { key: string; fields: readonly Field[]; lead: React.ReactNode; boxes: React.ReactNode; answers: Answer[] }
    const groups: Group[] = [{
        key: 'x',
        fields: ['x'],
        lead: <label htmlFor={xId}><Var>x</Var> =</label>,
        boxes: <NumberInput id={xId} field="x" value={typed.x} onChange={v => edit('x', v)} onBlur={leave} wide={wide} invalid={bad('x', x)} inputRef={xBox} describedBy={described('x')} />,
        answers: [
            { key: 'y', label: <Var>y</Var>, context: askX && atX, idle: atXIdle, cell: i => askX && coordinate(rows[i].y, ySpan, view.yLog) },
            ...(shown.slope ? [{ key: 'slope', label: t('Slope'), context: askX && ofTangent, seen: askX && atX, idle: atXIdle, cell: (i: number) => askSlope && (rows[i].slope === null ? none : <Num>{measureValue(rows[i].slope as number, format)}</Num>) }] : []),
        ],
    }, {
        key: 'y',
        fields: ['y'],
        lead: <label htmlFor={yId}><Var>y</Var> =</label>,
        boxes: <NumberInput id={yId} field="y" value={typed.y} onChange={v => edit('y', v)} onBlur={leave} wide={wide} invalid={bad('y', y)} describedBy={described('y')} />,
        answers: [{ key: 'x', label: <Var>x</Var>, context: askY && atY, idle: atYIdle, cell: i => askY && hitsText(rows[i].hits) }],
    }];
    // The signed integral and the area between the curve and the x axis, one
    // under the other and at the same weight, as GeoGebra's Function Inspector
    // lists them: the integral is what a lesson computes, the area what "the
    // area under the curve" asks, and where the curve dips below the axis the
    // two part ways (a line under the table says how).
    if (shown.area) groups.push({
        key: 'span',
        fields: ['from', 'to'],
        lead: <><Var>x</Var>{spanLead && ` ${spanLead}`}</>,
        boxes: together(fill(span.slice(span.indexOf(MARK)), {
            start: <NumberInput field="from" name={t('Area from x =')} value={typed.from} onChange={v => edit('from', v)} onBlur={leave} wide={wide} invalid={bad('from', from)} describedBy={described('from')} />,
            end: <NumberInput field="to" name={t('Area to x =')} value={typed.to} onChange={v => edit('to', v)} onBlur={leave} wide={wide} invalid={bad('to', to)} describedBy={described('to')} />,
        })),
        answers: [
            { key: 'integral', label: t('Integral'), context: askArea && between, idle: betweenIdle, cell: i => askArea && measured('integral')(i) },
            { key: 'area', label: t('Area'), context: askArea && between, idle: betweenIdle, cell: i => askArea && measured('area')(i) },
        ],
    });
    // Only a part under the axis parts the two: bounds typed right to left
    // turn the integral's sign, the area's not, and that is no part below.
    const partsDiffer = askArea && rows.some(r => r.area !== null && r.area.area - Math.abs(r.area.integral) > 1e-9 * Math.max(1, r.area.area));

    // One curve per column while the block has the room for every column
    // unwrapped, each row's name with what it answers ("y at x = 1"); where
    // it has not, what each row answers moves to a line under its name, and
    // where even that does not fit, as on a phone with four curves, each row
    // lists the curves under its name, one line each. Measured, not guessed
    // from a breakpoint: the formulas and the answers decide the width. Each
    // change of what the table holds tries the widest layout again first.
    const layoutKey = `${width}|${rem}|${i18n.language}|${decimalComma}|${shown.slope}|${shown.area}|${typed.x}|${typed.y}|${typed.from}|${typed.to}|${badBoxes}|${settled}`;
    const step = fit?.key === layoutKey ? fit.step : 0;
    const terse = step === 1, stacked = step === 2;
    useLayoutEffect(() => {
        const table = tableRef.current, root = rootRef.current;
        if (stacked || !table || !root) return;
        // Full names are measured unwrapped; names that may break are
        // measured as they stand, broken where they must be.
        const was = table.style.width;
        if (!terse) table.style.width = 'max-content';
        const r = table.getBoundingClientRect();
        table.style.width = was;
        // The negative margins hang the cells' outer padding past the key's
        // edges...
        const cs = getComputedStyle(table);
        let over = r.width + parseFloat(cs.marginLeft) + parseFloat(cs.marginRight) > root.getBoundingClientRect().width + 0.5;
        // ...into the block's own padding, narrower than the hang on a phone:
        // past its end, the block would scroll sideways.
        const block = root.closest<HTMLElement>('.visual-block-stage');
        if (block && !over) {
            const left = block.getBoundingClientRect().left + block.clientLeft, right = left + block.clientWidth;
            over = cs.direction === 'rtl' ? r.left < left - 0.5 : r.right > right + 0.5;
        }
        if (over) setFit({ key: layoutKey, step: terse ? 2 : 1 });
    });

    // The columns run in the page's direction, the questions first. A column
    // of numbers and its formula are end-aligned, so the numbers line up on
    // their last digit in every language, and set left to right (`dir="ltr"`,
    // so −3 is not 3− in Arabic). Padding is the same on both sides of every
    // cell, and the table's negative margin takes the outer half back, so the
    // questions start on the key's edge whichever way the page reads.
    // Proportional figures: end-aligned numbers line up on their last digit
    // anyway, and tabular ones set a gap after the minus sign.
    // The table runs from the key's edge to the Values button's: each curve
    // cell keeps its gap on the questions' side and none on the far side, so
    // the last column ends on the button's edge. Where the names break, the
    // columns stand closer (the gap 1rem, the name a smaller step in), so two
    // curves still fit a 360px phone. These cells are `dir="ltr"`, so the
    // gap is set by the page's side, not the cell's.
    // Whole class names, as Tailwind finds them only so.
    const cellPad = i18n.dir() === 'rtl' ? (terse ? 'ps-0 pe-4' : 'ps-0 pe-6') : (terse ? 'pe-0 ps-4' : 'pe-0 ps-6');
    const answerClass = `${cellPad} py-1 text-end whitespace-nowrap font-medium text-slate-900 dark:text-slate-100`;
    // A row's name, a step in from its group's box: the rows under a box are its answers.
    const nameClass = `${terse ? 'ps-1' : 'ps-3'} pe-0 py-1 text-start font-normal whitespace-nowrap text-slate-600 dark:text-slate-300`;
    const contextClass = 'text-slate-500 dark:text-slate-400';
    const curveName = (c: ReadoutCurve) => (
        <span className="inline-flex min-w-0 items-center gap-2">
            <Swatch color={c.color} />
            <CurveLabel curve={c} decimalComma={decimalComma} />
        </span>
    );
    const columns = stacked ? 2 : curves.length + 1;
    const message = (f: Field) => {
        const text = typed[f].trim();
        return (
            <tr>
                <td colSpan={columns} className={`${terse ? 'ps-1' : 'ps-3'} pe-0 py-1`}>
                    {/* Said as it appears, to a screen reader too: it comes once the typing rests.
                        It runs the table's full width and never sets the columns'. */}
                    <p id={messageId(f)} role="alert" className="text-sm text-red-600 dark:text-red-400" style={{ width: 0, minWidth: '100%' }}>
                        {t('“{{text}}” is not a number. Type one such as {{example}} or pi/2.', {
                            text: text.length > 16 ? `${text.slice(0, 15)}…` : text,
                            example: num(2.5, { decimals: 1 }),
                        })}
                    </p>
                </td>
            </tr>
        );
    };

    /** One question's rows. */
    const answerRows = (a: Answer): React.ReactElement[] => {
        // What the row answers, muted after its name; where the columns have
        // no room for both on one line, on a line of its own under every name
        // ("from −2 to 2"), so a row is as tall answered as asked nothing and
        // an answer coming moves no box: a bare "x" beside "−3, 3" would not
        // say what it answers. A screen reader hears it in full.
        const cls = `${terse ? 'block ' : ''}whitespace-nowrap ${contextClass}`;
        const said = a.context && (
            a.seen ? <>{' '}<span aria-hidden="true" className={cls}>{a.seen}</span><span className="sr-only"> {a.context}</span></>
                : <>{' '}<span className={cls}>{a.context}</span></>
        );
        // Asked nothing yet, the row keeps its place with its name unseen (no
        // lone "y" under an empty box), as wide and as tall as it will be.
        const name = a.context ? <>{a.label}{said}</> : <span className="invisible">{a.label}{' '}<span className={cls}>{a.idle}</span></span>;
        const key = a.key;
        if (!stacked) return [
            <tr key={key} data-ask={a.key} className="align-baseline">
                <th scope="row" className={nameClass}>{name}</th>
                {curves.map((c, i) => <td key={c.index} dir="ltr" className={answerClass}>{a.cell(i)}</td>)}
            </tr>,
        ];
        return [
            <tr key={key} data-ask={a.key} className="align-baseline">
                <th colSpan={2} className={nameClass}>{name}</th>
            </tr>,
            ...curves.map((c, i) => (
                <tr key={`${key}-${c.index}`} data-ask-curve={a.key} className="align-baseline">
                    {/* The question said with each curve: its name row holds no number. */}
                    <th scope="row" className="ps-6 pe-3 py-0.5 text-start font-normal">{a.context && <span className="sr-only">{a.label} {a.context}, </span>}{curveName(c)}</th>
                    <td dir="ltr" className={answerClass.replace('py-1', 'py-0.5')}>{a.cell(i)}</td>
                </tr>
            )),
        ];
    };

    return (
        // `relative`: the stage scrolls sideways, and an sr-only cell must be
        // placed inside it, not at the foot of the page.
        <div ref={rootRef} className="vb-plot-key relative mt-2 text-sm text-slate-700 dark:text-slate-300">
            {/* One line whose button stays where it was pressed: the key at
                rest; open, the two choices of what else to read, the key
                moving down to head its columns. */}
            <div className="flex items-start gap-x-3">
                <div className="min-w-0 flex-1">
                    {typed.open ? (
                        <div className="flex min-h-10 touch:min-h-11 flex-wrap items-center gap-x-6">
                            <label className="inline-flex min-h-10 touch:min-h-11 cursor-pointer items-center gap-2">
                                <Checkbox checked={shown.slope} onChange={on => toggleShown('slope', on)} />
                                {t('Slope')}
                            </label>
                            <label className="inline-flex min-h-10 touch:min-h-11 cursor-pointer items-center gap-2">
                                <Checkbox checked={shown.area} onChange={on => toggleShown('area', on)} />
                                {t('Area')}
                            </label>
                        </div>
                    ) : (
                        <ul className="flex min-h-10 touch:min-h-11 flex-wrap content-center items-center gap-x-5 gap-y-1 py-1">
                            {curves.map(c => (
                                <li key={c.index} className="inline-flex min-w-0 items-center gap-2">
                                    <Swatch color={c.color} />
                                    <CurveLabel curve={c} decimalComma={decimalComma} />
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
                {/* An outline at rest, filled while open: the app's toggle
                    (variant subtle when on, as the assistant's list button). */}
                <Button
                    size="md"
                    variant={typed.open ? 'subtle' : 'neutral'}
                    className="shrink-0"
                    icon={<Crosshair size={14} aria-hidden="true" />}
                    aria-expanded={typed.open}
                    data-readout="values"
                    onClick={() => { openedHere.current = !typed.open; update({ open: !typed.open }); }}
                >
                    {t('Values')}
                </Button>
            </div>
            {typed.open && (
                // The key's full width, each curve's column an equal share of what
                // the questions leave, a rule over every box's group: the panel
                // reads as one table, not words scattered down its left side.
                <table ref={tableRef} className="mt-1 w-full border-collapse" data-layout={stacked ? 'stacked' : 'columns'}>
                    {!stacked && (
                        <colgroup>
                            <col />
                            {curves.map(c => <col key={c.index} style={{ width: `${(100 / curves.length).toFixed(3)}%` }} />)}
                        </colgroup>
                    )}
                    {!stacked && (
                        <thead>
                            <tr>
                                {/* The questions' column, named for a screen reader's table navigation. */}
                                <th scope="col" className="p-0 font-normal"><span className="sr-only">{t('Question')}</span></th>
                                {/* Each column under its formula, underlined in
                                    its curve's colour the width of the column:
                                    the key's stroke, drawn as the column's own,
                                    which also leaves a phone the room for two. */}
                                {curves.map(c => (
                                    // `dir="ltr"`, as its numbers: their edge on the same side in Arabic.
                                    <th key={c.index} scope="col" dir="ltr" className={`${cellPad} pb-2 text-end align-bottom font-normal`}>
                                        {/* The bar the formula's own width; the formula no deeper
                                            than the label lint looks (control-has-associated-label). */}
                                        <span dir={i18n.dir()} className="inline-flex flex-col">
                                            <CurveLabel curve={c} decimalComma={decimalComma} />
                                            <span aria-hidden="true" className="mt-1 block h-[3px] rounded-full" style={{ background: c.color }} />
                                        </span>
                                    </th>
                                ))}
                            </tr>
                        </thead>
                    )}
                    {/* Each box heads the rows it answers; a box that holds no
                        number says so in their place. The box's row is the same
                        element in both layouts, so a change of layout mid-word
                        never takes the typing out of it. */}
                    {groups.map(g => (
                        <tbody key={g.key} data-group={g.key} className="[&>tr:last-child>*]:pb-2.5">
                            <tr>
                                {/* The box right after its words, every group's
                                    first box on one edge ("x =", "y =", "x from"). */}
                                <th scope="rowgroup" colSpan={columns} className="border-t border-slate-200 px-0 pt-2.5 pb-1 text-start font-normal text-slate-700 dark:border-slate-700 dark:text-slate-200">
                                    {/* `w-0 min-w-full`: the boxes take the table's width, never set the columns'.
                                        Stacked, the one value column has no line to keep, and a table
                                        as narrow as its values would push "to [b]" onto a line of its own. */}
                                    <span className={`flex ${stacked ? '' : 'w-0 min-w-full '}flex-wrap items-center gap-x-2 gap-y-1`}>
                                        <span className="min-w-[3.25em] whitespace-nowrap">{g.lead}</span>
                                        {g.boxes}
                                    </span>
                                </th>
                            </tr>
                            {badIn(g.fields)
                                // The message in place of the answers, and no
                                // empty rows kept under it: the boxes below
                                // move up once, as the typing rests.
                                ? <Fragment key="message">{message(badIn(g.fields) as Field)}</Fragment>
                                : g.answers.flatMap(a => answerRows(a))}
                        </tbody>
                    ))}
                </table>
            )}
            {typed.open && partsDiffer && <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">{t('Parts below the x-axis count as negative in the integral and as positive in the area.')}</p>}
        </div>
    );
}
