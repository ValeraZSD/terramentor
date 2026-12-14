/**
 * The line under a function graph: its key, and the one control that opens
 * its readouts.
 *
 * At rest it is the key alone, each curve's colour beside its formula as a
 * textbook prints it (plotFormula.ts), and a quiet Values button. Values opens
 * the questions a graphing calculator answers, asked by typing a number:
 * x gives y on every curve, y gives every x where a curve reaches it, and two
 * boxes the learner ticks add the slope at that x and the area between two x
 * values. The key then becomes the table of answers, one row per curve, so a
 * formula is written once and its numbers sit beside it (Desmos's expression
 * list, GeoGebra's Function Inspector).
 *
 * What the learner typed stays across a redraw of the same graph (the block's
 * `keep`); which of Slope and Area are on is a choice about how they read
 * graphs, so it is remembered on this device for every graph.
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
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
    dots: { x: number; y: number; color: string }[];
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
    onBlur: () => void;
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
            size="md"
            // Red while the learner is still in the box too: the focus ring
            // would otherwise hide which box the message below is about.
            className={`tabular-nums ${invalid ? 'border-red-500 dark:border-red-400 focus-visible:!border-red-500 focus-visible:!ring-red-500 dark:focus-visible:!border-red-400 dark:focus-visible:!ring-red-400' : ''}`}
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

/** "x =" and its box. */
function Coordinate({ letter, ...input }: { letter: 'x' | 'y' } & React.ComponentProps<typeof NumberInput>) {
    const id = useId();
    return (
        <span className="inline-flex items-center gap-1.5">
            <label htmlFor={id} className="whitespace-nowrap"><Var>{letter}</Var> =</label>
            <NumberInput id={id} {...input} />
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
    const rootRef = useRef<HTMLDivElement>(null);
    const tableRef = useRef<HTMLTableElement>(null);
    const width = useElementWidth(rootRef);
    const [stackedFor, setStackedFor] = useState<string | null>(null);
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
    const leave = () => setTyping(null);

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

    const rows = useMemo(() => curves.map(c => ({
        y: askX ? valueAt(c.datum, x as number, evaluate) : null,
        slope: askSlope ? slopeAt(c.datum, x as number, evaluate) : null,
        hits: askY ? xsAt(c.datum, y as number, view.x, evaluate, { xLog: view.xLog }) : null,
        lookedIn: view.x,
        area: askArea ? areaUnder(c.datum, from as number, to as number, evaluate) : null,
    // `settled`: a rested pan or zoom moves the window the level is looked for in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    })), [curves, evaluate, askX, askY, askSlope, askArea, x, y, from, to, settled]);

    useEffect(() => {
        if (!typed.open) { controller.draw(NO_MARKS); return; }
        const marks: ReadoutMarks = { x: askX ? x as number : null, y: askY ? y as number : null, dots: [], tangents: [], areas: [] };
        curves.forEach((c, i) => {
            const r = rows[i];
            if (r.y !== null) marks.dots.push({ x: x as number, y: r.y, color: c.color });
            if (r.y !== null && r.slope !== null) marks.tangents.push({ datum: c.datum, x: x as number, y: r.y, slope: r.slope, color: c.color });
            // A stretch on the level is marked at its two ends, never at the
            // edge of the window it was looked for in, which only cuts it.
            const [l, h] = r.lookedIn, edge = 1e-9 * Math.abs(h - l);
            const ends = (r.hits?.stretches ?? []).flat().filter(e => Math.abs(e - l) > edge && Math.abs(e - h) > edge);
            for (const hx of [...r.hits?.xs ?? [], ...ends]) marks.dots.push({ x: hx, y: y as number, color: c.color });
            if (r.area !== null) marks.areas.push({ datum: c.datum, a: from as number, b: to as number, color: c.color });
        });
        controller.draw(marks);
    }, [controller, curves, rows, typed.open, askX, askY, x, y, from, to]);
    useEffect(() => () => controller.draw(NO_MARKS), [controller]);

    // Opened by a press: the x box takes the typing. Not on a redraw that
    // finds the panel already open.
    useEffect(() => {
        if (typed.open && openedHere.current) xBox.current?.focus();
        openedHere.current = false;
    }, [typed.open]);

    // Both coordinates are read to one precision, the finer axis's, as a
    // named point's label reads them: y at x = −1.449 is −1.898, never a
    // −1.9 beside the label's (−1.449, −1.899). A log axis keeps its own
    // significant digits (coordinateValue) and has no span to share.
    const shared = Math.min(view.xLog ? Infinity : Math.abs(view.x[1] - view.x[0]), view.yLog ? Infinity : Math.abs(view.y[1] - view.y[0]));
    const xSpan = view.xLog ? Math.abs(view.x[1] - view.x[0]) : shared, ySpan = view.yLog ? Math.abs(view.y[1] - view.y[0]) : shared;
    // Said in words: a bare dash reads as an error, or as still loading. A
    // curve with no y at x has "no value"; a level it never reaches has "no
    // solution" (it has a value everywhere; no x gives that one).
    const quiet = (text: string) => <span className="text-xs font-normal text-slate-500 dark:text-slate-400">{text}</span>;
    const none = quiet(t('no value'));
    const hitsText = (h: LevelHits | null) => {
        if (!h) return null;
        if (h.every) return t('every x');
        if (!h.xs.length && !h.stretches.length) return quiet(t('no solution'));
        // A point, or a stretch the curve lies along ("from −3 to 0"), in x order.
        const text = (v: number) => coordinateValue(v, xSpan, format, view.xLog);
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
        return h.outside
            ? <>{list} <span className="whitespace-nowrap text-xs font-normal text-slate-500 dark:text-slate-400">{t('off the graph')}</span></>
            : list;
    };

    // Each heading says the question its column answers: "y at x = 1" beside
    // "x at y = 5", so the two letters are never read the wrong way round.
    const xText = askX ? coordinateValue(x as number, xSpan, format, view.xLog) : '';
    const yText = askY ? coordinateValue(y as number, ySpan, format, view.yLog) : '';
    const fromText = askArea ? coordinateValue(from as number, xSpan, format, view.xLog) : '';
    const toText = askArea ? coordinateValue(to as number, xSpan, format, view.xLog) : '';
    const atX = fill(t('at {{point}}', { point: slot('point'), interpolation: { escapeValue: false } }), { point: <Equation letter="x" value={xText} /> });
    const atY = fill(t('at {{point}}', { point: slot('point'), interpolation: { escapeValue: false } }), { point: <Equation letter="y" value={yText} /> });
    // The slope is the tangent's, and saying so names the dashed line too.
    const ofTangent = fill(t('of the tangent at {{point}}', { point: slot('point'), interpolation: { escapeValue: false } }), { point: <Equation letter="x" value={xText} /> });
    const between = fill(t('from {{start}} to {{end}}', { start: slot('start'), end: slot('end'), interpolation: { escapeValue: false } }), { start: <Num>{fromText}</Num>, end: <Num>{toText}</Num> });
    const columns: { key: string; head: React.ReactNode; sub: React.ReactNode; cell: (i: number) => React.ReactNode }[] = [];
    if (askX) columns.push({ key: 'y', head: <Var>y</Var>, sub: atX, cell: i => (rows[i].y === null ? none : <Num>{coordinateValue(rows[i].y as number, ySpan, format, view.yLog)}</Num>) });
    if (askSlope) columns.push({ key: 'slope', head: t('Slope'), sub: ofTangent, cell: i => (rows[i].slope === null ? none : <Num>{measureValue(rows[i].slope as number, format)}</Num>) });
    if (askY) columns.push({ key: 'x', head: <Var>x</Var>, sub: atY, cell: i => hitsText(rows[i].hits) });
    // The signed integral and the area between the curve and the x axis, side
    // by side and at the same weight, as GeoGebra's Function Inspector lists
    // them: the integral is what a lesson computes, the area what "the area
    // under the curve" asks, and where the curve dips below the axis the two
    // part ways (a line under the table says how).
    if (askArea) {
        const measured = (pick: 'integral' | 'area') => (i: number) => {
            const r = rows[i].area;
            return r ? <Num>{measureValue(r[pick], format)}</Num> : none;
        };
        columns.push({ key: 'integral', head: t('Integral'), sub: between, cell: measured('integral') });
        columns.push({ key: 'area', head: t('Area'), sub: between, cell: measured('area') });
    }
    const partsDiffer = askArea && rows.some(r => r.area !== null && Math.abs(r.area.area - r.area.integral) > 1e-9 * Math.max(1, r.area.area));
    // The first box that holds no number, named by what is in it, so the
    // message points at the box without colour alone.
    const badBox = (['x', 'y', 'from', 'to'] as const).find(f => (f === 'x' ? bad(f, x) : f === 'y' ? bad(f, y) : shown.area && bad(f, f === 'from' ? from : to)));
    const badText = badBox ? typed[badBox].trim() : '';
    const message = badBox && (
        // Said as it appears, to a screen reader too: it comes once the typing rests.
        <p id={invalidId} role="alert" className="mt-1 text-sm text-red-600 dark:text-red-400">
            {t('“{{text}}” is not a number. Type one such as {{example}} or pi/2.', {
                text: badText.length > 16 ? `${badText.slice(0, 15)}…` : badText,
                example: num(2.5, { decimals: 1 }),
            })}
        </p>
    );

    // Side by side (a curve's formula, then its numbers) while the block has
    // the room for every column unwrapped; stacked (the formula, its numbers
    // under it) where it has not, as on a phone. Measured, not guessed from a
    // breakpoint: the formulas and the columns asked for decide the width.
    // Each change of what the table holds tries side by side again first.
    const layoutKey = `${width}|${columns.map(c => c.key).join()}|${typed.x}|${typed.y}|${typed.from}|${typed.to}|${settled}`;
    const stacked = stackedFor === layoutKey;
    useLayoutEffect(() => {
        const table = tableRef.current, root = rootRef.current;
        if (stacked || !table || !root) return;
        const was = table.style.width;
        table.style.width = 'max-content';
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
        if (over) setStackedFor(layoutKey);
    });

    // The columns run in the page's direction, the formula first. A column of
    // numbers and its heading are set left to right (`dir="ltr"`, so −3 is
    // not 3− in Arabic) and end-aligned, so the numbers line up on their last
    // digit in every language. Padding is the same on both sides of every
    // cell, and the table's negative margin takes the outer half back, so the
    // gaps are the same whichever way the page reads.
    const cellClass = 'px-3 py-1 text-end tabular-nums whitespace-nowrap font-medium text-slate-900 dark:text-slate-100';
    const curveName = (c: ReadoutCurve) => (
        <span className="inline-flex min-w-0 items-center gap-2">
            <Swatch color={c.color} />
            <CurveLabel curve={c} decimalComma={decimalComma} />
        </span>
    );

    return (
        // `relative`: the stage scrolls sideways, and an sr-only cell must be
        // placed inside it, not at the foot of the page.
        <div ref={rootRef} className="vb-plot-key relative mt-2 text-sm text-slate-700 dark:text-slate-300">
            {/* One row whose button stays where it was pressed: the key at
                rest, the x and y boxes once open. */}
            <div className="flex items-start gap-x-3">
                <div className="min-w-0 flex-1">
                    {typed.open ? (
                        <>
                            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                                <Coordinate letter="x" field="x" value={typed.x} onChange={v => edit('x', v)} onBlur={leave} wide={wide} invalid={bad('x', x)} inputRef={xBox} describedBy={badBox === 'x' ? invalidId : undefined} />
                                <Coordinate letter="y" field="y" value={typed.y} onChange={v => edit('y', v)} onBlur={leave} wide={wide} invalid={bad('y', y)} describedBy={badBox === 'y' ? invalidId : undefined} />
                            </div>
                            {/* Under the box it is about. */}
                            {(badBox === 'x' || badBox === 'y') && message}
                        </>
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
                <div className="mt-2 flex flex-wrap items-center gap-x-6 gap-y-2">
                    <label className="inline-flex min-h-10 touch:min-h-11 items-center gap-2 cursor-pointer">
                        <Checkbox checked={shown.slope} onChange={on => toggleShown('slope', on)} />
                        {t('Slope')}
                    </label>
                    {/* On the narrowest phones the bounds go under the word,
                        "from … to …" kept whole. */}
                    <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
                        <label className="inline-flex min-h-10 touch:min-h-11 items-center gap-2 cursor-pointer">
                            <Checkbox checked={shown.area} onChange={on => toggleShown('area', on)} />
                            {t('Area')}
                        </label>
                        {shown.area && <span className="inline-flex items-center gap-x-3">{fill(
                            t('from {{start}} to {{end}}', { start: slot('start'), end: slot('end'), interpolation: { escapeValue: false } }),
                            {
                                start: <NumberInput field="from" name={t('Area from x =')} value={typed.from} onChange={v => edit('from', v)} onBlur={leave} wide={wide} invalid={shown.area && bad('from', from)} describedBy={badBox === 'from' ? invalidId : undefined} />,
                                end: <NumberInput field="to" name={t('Area to x =')} value={typed.to} onChange={v => edit('to', v)} onBlur={leave} wide={wide} invalid={shown.area && bad('to', to)} describedBy={badBox === 'to' ? invalidId : undefined} />,
                            },
                        )}</span>}
                    </span>
                </div>
            )}
            {typed.open && (badBox === 'from' || badBox === 'to') && message}
            {typed.open && (
                // Stacked, the table fills the key and hangs into the block's
                // padding: by a quarter rem at the end, which a phone's padding holds.
                <table ref={tableRef} className={`-mx-3 mt-2 border-collapse ${stacked ? 'max-w-[calc(100%+1rem)]' : ''}`} data-layout={stacked ? 'stacked' : 'rows'}>
                    {!stacked && <thead className={columns.length ? '' : 'sr-only'}>
                        <tr className="text-slate-500 dark:text-slate-400">
                            <th scope="col" className="sr-only">{t('Curve')}</th>
                            {/* The question under its letter, in the page's own
                                direction, end-aligned with the numbers. */}
                            {columns.map(col => (
                                <th key={col.key} scope="col" dir="ltr" className="px-3 pb-1 text-end align-bottom font-medium">
                                    <span className="inline-flex flex-col items-end">
                                        {col.head}
                                        <span dir={i18n.dir()} className="inline-flex items-baseline gap-x-1 whitespace-nowrap text-xs font-normal">{col.sub}</span>
                                    </span>
                                </th>
                            ))}
                        </tr>
                    </thead>}
                    {/* Stacked, each curve is a short list under its formula,
                        one line per question and its answer ("y at x = 1  −3"):
                        it fits a phone however many questions are asked. The
                        questions start under the formula, past the swatch. */}
                    {stacked ? curves.map((c, i) => (
                        <tbody key={c.index}>
                            <tr>
                                <th scope="rowgroup" colSpan={2} className="px-3 pt-2 text-start font-normal">{curveName(c)}</th>
                            </tr>
                            {columns.map(col => (
                                <tr key={col.key} className="align-baseline">
                                    <th scope="row" className="ps-9 pe-3 py-0.5 text-start font-normal text-slate-500 dark:text-slate-400">
                                        <span className="inline-flex flex-wrap items-baseline gap-x-1">{col.head}{col.sub}</span>
                                    </th>
                                    <td dir="ltr" className={cellClass.replace('py-1', 'py-0.5')}>{col.cell(i)}</td>
                                </tr>
                            ))}
                        </tbody>
                    )) : (
                        <tbody>
                            {curves.map((c, i) => (
                                <tr key={c.index} className="align-baseline">
                                    <th scope="row" className="px-3 py-1 text-start font-normal">{curveName(c)}</th>
                                    {columns.map(col => <td key={col.key} dir="ltr" className={cellClass}>{col.cell(i)}</td>)}
                                </tr>
                            ))}
                        </tbody>
                    )}
                </table>
            )}
            {typed.open && partsDiffer && <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{t('Parts below the x-axis count as negative in the integral and as positive in the area.')}</p>}
        </div>
    );
}
