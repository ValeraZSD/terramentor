/**
 * The end of a course, drawn on its globe: the walk through every topic in the
 * order it was finished, then the finished picture with the summary beside it.
 *
 * The page's own layout decides where the globe comes to rest: an empty slot is
 * measured and the last camera is aimed at it, so any language, text size or
 * window shape gets a globe that fits what is left.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Download } from 'lucide-react';
import type { ProjectCompletion } from '../../../types';
import { accentSolidTriplet } from '../../../utils/color';
import { uiLocale } from '../../../utils/locale';
import { parseColour } from '../../atlas/globeSea';
import { ProjectIcon } from '../../ProjectIcon';
import { Button, IconButton } from '../../ui/Button';
import ScrollShade from '../../ui/ScrollShade';
import { cx } from '../../ui/vocabulary';
import type { SummaryText } from '../summary';
import { direct, type Home, type Stage } from './camera';
import type { GlobeData } from './data';
import { atRest, captionAt, countShown, filmOf, hintShown, SKIPPING, skipStep, type Film } from './film';
import { paintGlobe, type Painter } from './paint';
import { scenePalette, type ScenePalette } from './palette';
import { poster } from './poster';
import { badgeAt, drawRing } from './ring';
import { clamp, mix } from './sphere';
import { taleOf, tallScript } from './tale';
import { countAt, countText, landLine, skyWords, type Caption } from './words';

export { globeData } from './data';

interface Props {
    data: ProjectCompletion;
    globe: GlobeData;
    text: SummaryText;
    themeKey: string;
    /** No film: the finished picture at once, and nothing in it moves. */
    still: boolean;
    /** Which showing this is: 0 is the first, and `atEnd` opens that one on the finished picture. */
    showing: number;
    atEnd: boolean;
    skipped: boolean;
    /** The screen's line with the course's name: it leaves as the summary comes. */
    title: RefObject<HTMLElement | null>;
    /** The first frame is up; the summary is up; it cannot be drawn. */
    onBegin: () => void;
    onEnd: () => void;
    onFail: () => void;
    /** The buttons; `compact` keeps them on one line whatever they say. */
    actions: (compact: boolean) => ReactNode;
    note: ReactNode;
    saving: boolean;
    onSave: (paint: () => Promise<Blob>) => void;
}

/** The first frames may be this slow before the film is given up for its last picture. */
const SLOW_MS = 80;
const FRAMES_JUDGED = 12;
/** How far the summary has come up when its buttons may take the focus, and Skip leaves their place. */
const BUTTONS_AT = 0.3;

const rootPx = () => parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
const show = (el: HTMLElement | null, opacity: number) => {
    if (!el) return;
    el.style.opacity = opacity.toFixed(3);
    el.style.visibility = opacity > 0.004 ? 'visible' : 'hidden';
};

/** One line too long for its place is set smaller, never cut. */
function shrinkToFit(el: HTMLElement, least: number) {
    el.style.fontSize = '';
    const line = document.createRange();
    line.selectNodeContents(el);
    const [wide, room] = [line.getBoundingClientRect().width, el.clientWidth];
    if (wide <= room || !room) return;
    const px = parseFloat(getComputedStyle(el).fontSize);
    el.style.fontSize = `${Math.max(least, px * room / wide / rootPx() * 0.99)}rem`;
}

/** A long name is set smaller until it takes this many lines, or one more at the least size. */
function fitName(el: HTMLElement, most: number) {
    el.style.fontSize = '';
    const root = rootPx();
    let px = parseFloat(getComputedStyle(el).fontSize);
    const lines = () => el.offsetHeight / parseFloat(getComputedStyle(el).lineHeight);
    while (px > 1.25 * root && (lines() > most + 0.4 || el.scrollWidth > el.clientWidth + 1)) {
        px *= 0.94;
        el.style.fontSize = `${px / root}rem`;
    }
}

/** A phone on its side: everything has to fit in very little height. */
const isShort = (stage: Stage | null) => !!stage && stage.wide && stage.h < 480;

/** How far down a line of the film's words stands, in rem. */
const rowTop = (stage: Stage, row: number) => (isShort(stage) ? 3.25 + row * 2.1 : stage.wide ? 1.875 + row * 2.25 : 2.875 + row * 1.94);

/** Where the globe rests in the room the layout left for it. */
function homeIn(slot: DOMRect, stage: Stage): Home {
    const x = slot.left + slot.width / 2;
    if (stage.wide) return { x, y: stage.h * 0.485, r: Math.min(stage.h * 0.33, slot.width * 0.345) };
    const r = Math.max(40, Math.min((slot.height - 10) / 2.44, slot.width * 0.39));
    return { x, r, y: slot.top + Math.max(0, slot.height - r * 2.45) * 0.35 + r * 1.225 };
}

export default function FinishedGlobe({
    data, globe, text, themeKey, still, showing, atEnd, skipped, title, onBegin, onEnd, onFail, actions, note, saving, onSave,
}: Props) {
    const { plan, walk, world, scene } = globe;
    const { project } = data;
    const locale = uiLocale();
    const tale = useMemo(() => taleOf(data, scene, globe, text), [data, scene, globe, text]);
    const sky = useMemo(() => skyWords(plan, walk, text, locale, data.span?.calendarDays ?? scene.days.length),
        [plan, walk, text, locale, data, scene]);
    const rows = Number(sky.dates.length > 0) + Number(sky.names.length > 0);

    const root = useRef<HTMLDivElement>(null);
    const glHost = useRef<HTMLDivElement>(null);
    const overlay = useRef<HTMLCanvasElement>(null);
    const slot = useRef<HTMLDivElement>(null);
    const column = useRef<HTMLDivElement>(null);
    const name = useRef<HTMLHeadingElement>(null);
    const stats = useRef<HTMLDivElement>(null);
    const badge = useRef<HTMLDivElement>(null);
    const ends = useRef<HTMLDivElement>(null);
    const count = useRef<HTMLParagraphElement>(null);
    const hint = useRef<HTMLParagraphElement>(null);
    const names = useRef<HTMLDivElement>(null);
    const foot = useRef<HTMLDivElement>(null);
    const captions = useRef(new Map<Caption, HTMLElement>());

    const [stage, setStage] = useState<Stage | null>(null);
    const [home, setHome] = useState<Home | null>(null);
    const parts = useRef<{ film?: Film; painter?: Painter | null; colours?: ScenePalette; stage?: Stage; home?: Home; hinted?: boolean; count: number }>({ count: -1 });
    const clock = useRef({ t: 0, skip: -1 });

    const listeners = useRef({ onBegin, onEnd, onFail });
    listeners.current = { onBegin, onEnd, onFail };

    useLayoutEffect(() => {
        const el = root.current!;
        const measure = () => {
            const { width: w, height: h } = el.getBoundingClientRect();
            if (w && h) setStage(s => (s?.w === w && s.h === h ? s : { w, h, wide: w > h * 1.1 && w >= 560 }));
        };
        measure();
        const watch = new ResizeObserver(measure);
        watch.observe(el);
        return () => watch.disconnect();
    }, []);

    const draw = useCallback(() => {
        const { film, painter, colours, stage: at, home: rest } = parts.current;
        const canvas = overlay.current;
        const ctx = canvas?.getContext('2d');
        if (!film || !painter || !colours || !at || !rest || !canvas || !ctx) return 0;
        const { t, skip } = clock.current;
        const now = still ? film.still : film.at(t, skip);
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        painter.render(now.look, at.w, at.h, dpr);

        const [w, h] = [Math.round(at.w * dpr), Math.round(at.h * dpr)];
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, at.w, at.h);
        if (now.tick > 0.004 && !still) {
            ctx.save();
            ctx.translate(now.x, now.y);
            ctx.scale(now.tickScale, now.tickScale);
            ctx.globalAlpha = now.tick;
            ctx.strokeStyle = getComputedStyle(canvas).color;
            ctx.lineWidth = 4;
            ctx.lineCap = ctx.lineJoin = 'round';
            ctx.beginPath();
            ctx.arc(0, 0, 20, 0, 7);
            ctx.moveTo(-8, 0);
            ctx.lineTo(-2.7, 5.2);
            ctx.lineTo(8, -6);
            ctx.stroke();
            ctx.restore();
        }
        drawRing(ctx, tale.ring, colours, now.x, now.y, now.r, now.ring);

        const shift = `translate(${now.shift.x.toFixed(2)}px, ${now.shift.y.toFixed(2)}px)`;
        show(badge.current, now.badge);
        if (badge.current) badge.current.style.transform = `${shift} scale(${mix(0.6, 1, now.badge).toFixed(3)})`;
        show(ends.current, now.dates);
        if (ends.current) ends.current.style.transform = shift;

        // The summary is read out from the start; to the eye it is uncovered from its top.
        const el = column.current!;
        const m = now.words * 180;
        el.style.opacity = now.words > 0.004 ? '1' : '0';
        foot.current!.style.visibility = now.words > BUTTONS_AT ? 'visible' : 'hidden';
        // A second tap on Skip would land on what has just come up under it.
        foot.current!.style.pointerEvents = skip >= 0 || now.words < 0.98 ? 'none' : '';
        el.style.transform = now.words < 1 ? `translateY(${((1 - now.words) * (skip < 0 ? 22 : 10)).toFixed(2)}px)` : '';
        el.style.maskImage = now.words > 0.999 ? '' : `linear-gradient(to bottom, rgb(0 0 0) ${(m - 80).toFixed(1)}%, transparent ${m.toFixed(1)}%)`;

        const { wide } = at;
        const rem = rootPx();
        const top = (row: number) => rowTop(at, row) * rem;
        [sky.dates, sky.names].filter(line => line.length).forEach((line, row) => {
            for (const caption of line) {
                const word = captions.current.get(caption);
                const { shown, slide } = captionAt(caption, t);
                show(word ?? null, still ? 0 : shown * now.sky);
                if (word && shown > 0.004) word.style.transform = `translateY(${(top(row) + slide * 7).toFixed(2)}px)`;
            }
        });
        const counted = countAt(plan, t);
        if (count.current && counted !== parts.current.count) {
            parts.current.count = counted;
            count.current.textContent = countText(plan, walk, text, counted);
        }
        // The ring comes up where it stands, and the summary says it from there on.
        if (title.current) title.current.style.opacity = still ? '0' : (1 - clamp(now.ring * 8, 0, 1)).toFixed(3);
        show(count.current, still ? 0 : countShown(plan, t) * now.sky);
        if (count.current) count.current.style.transform = `translateY(${(top(rows) - (rows > 1 ? 4 : 0)).toFixed(2)}px)`;
        show(hint.current, still || !parts.current.hinted ? 0 : hintShown(plan, t) * now.sky);
        if (hint.current) hint.current.style.transform = wide ? `translateY(${(top(rows + 1) - 4).toFixed(2)}px)` : '';
        return now.words;
    }, [still, tale, sky, plan, walk, text, rows, title]);

    const drawNow = useRef(draw);
    drawNow.current = draw;
    const ready = stage != null;

    // The words are laid out first; the globe is aimed at what they leave.
    useLayoutEffect(() => {
        if (!stage) return;
        // Measured where it rests, not where the last frame had slid it to.
        column.current!.style.transform = '';
        fitName(name.current!, isShort(stage) ? 1 : 2);
        stats.current?.querySelectorAll<HTMLElement>('[data-value]').forEach(el => shrinkToFit(el, 0.875));
        captions.current.forEach(el => shrinkToFit(el, 0.8125));
        const box = root.current!.getBoundingClientRect();
        const within = (r: DOMRect) => new DOMRect(r.left - box.left, r.top - box.top, r.width, r.height);
        const rest = homeIn(within(slot.current!.getBoundingClientRect()), stage);
        const words = within(column.current!.getBoundingClientRect());
        const film = filmOf(plan, direct(plan, stage, rest, { x: stage.w / 2, y: stage.h / 2 }), stage, rest, words);
        // Where the line about the land would lie on the globe, only the last screen says it.
        let hinted = !!hint.current;
        if (hint.current) {
            const { offsetLeft: left, offsetTop, offsetWidth, offsetHeight, parentElement } = hint.current;
            const upper = parentElement!.offsetTop + (stage.wide ? rowTop(stage, rows + 1) * rootPx() - 4 : offsetTop);
            for (let t = plan.start; hintShown(plan, t) > 0; t += 0.2) {
                const { x, y, r } = film.at(t);
                hinted &&= Math.hypot(x - clamp(x, left, left + offsetWidth), y - clamp(y, upper, upper + offsetHeight)) > r;
            }
        }
        Object.assign(parts.current, { stage, home: rest, film, hinted });
        setHome(rest);
    }, [stage, tale, sky, plan, rows]);

    useEffect(() => {
        if (!ready) return;
        const fail = () => listeners.current.onFail();
        const canvas = document.createElement('canvas');
        canvas.className = 'absolute inset-0 h-full w-full';
        glHost.current!.append(canvas);
        const colours = scenePalette({
            dark: themeKey.startsWith('dark'),
            accent: accentSolidTriplet(project.color).split(' ').map(Number) as [number, number, number],
            canvas: (parseColour(getComputedStyle(root.current!).backgroundColor) ?? [255, 255, 255]) as [number, number, number],
        });
        const painter = paintGlobe(canvas, world, plan, colours);
        Object.assign(parts.current, { painter, colours });
        if (names.current) names.current.style.color = colours.name;
        if (!painter) { fail(); return () => canvas.remove(); }
        canvas.addEventListener('webglcontextlost', fail);
        const release = () => {
            canvas.removeEventListener('webglcontextlost', fail);
            parts.current.painter = null;
            painter.free();
            canvas.remove();
        };
        // An effect that throws has no cleanup.
        try { drawNow.current(); } catch (err) { release(); throw err; }
        return release;
    }, [ready, world, plan, themeKey, project.color]);

    // A new size or language is drawn at once, whether the clock runs or not.
    useEffect(() => { draw(); }, [draw, stage, home]);

    useEffect(() => {
        if (!ready) return;
        const { film } = parts.current;
        if (!film || !parts.current.painter) return;
        const straightToEnd = still || (atEnd && showing === 0);
        // Drawn once at its fullest before the first frame: the graphics card
        // makes itself ready where nobody sees it.
        clock.current = { t: plan.end, skip: -1 };
        drawNow.current();
        clock.current = { t: straightToEnd ? plan.secs : 0, skip: -1 };
        drawNow.current();
        listeners.current.onBegin();
        let ended = straightToEnd;
        if (ended) listeners.current.onEnd();
        if (still) return;

        let frame = 0;
        let before = 0;
        let usual = 1 / 60;
        let seen = 0;
        let spent = 0;
        const step = (now: number) => {
            frame = requestAnimationFrame(step);
            const ms = before ? now - before : 0;
            before = now;
            const c = clock.current;
            // After a dropped frame the film goes on where it was: it slows down, the line does not leap.
            const dt = Math.min(0.1, ms / 1000, usual * 1.6);
            if (ms) usual += (Math.min(0.1, ms / 1000) - usual) * 0.12;
            c.t += dt;
            if (c.skip >= 0) c.skip += skipStep(dt, ms);
            if (!straightToEnd && seen < FRAMES_JUDGED && ms) {
                seen++;
                spent += ms;
                if (seen === FRAMES_JUDGED && spent / seen > SLOW_MS) c.t = Math.max(c.t, plan.secs);
            }
            if (c.skip > SKIPPING) { c.t = Math.max(c.t, plan.secs); c.skip = -1; }
            let words = 0;
            try { words = drawNow.current(); } catch { cancelAnimationFrame(frame); listeners.current.onFail(); return; }
            const moment = parts.current.film!;
            if (!ended && words > BUTTONS_AT) { ended = true; listeners.current.onEnd(); }
            if (atRest(moment, c.t, c.skip)) cancelAnimationFrame(frame);
        };
        // The time a page was out of sight is neither film nor a slow frame.
        const seenAgain = () => { before = 0; };
        document.addEventListener('visibilitychange', seenAgain);
        frame = requestAnimationFrame(step);
        return () => { cancelAnimationFrame(frame); document.removeEventListener('visibilitychange', seenAgain); };
    }, [ready, plan, showing, still, atEnd]);

    useEffect(() => {
        const c = clock.current;
        if (skipped && c.skip < 0 && c.t < plan.secs) c.skip = 0;
    }, [skipped, plan]);

    const wide = stage?.wide ?? false;
    const low = !!stage && !wide && stage.h < 760;
    const short = isShort(stage);
    const s = short ? 0.66 : stage && wide ? clamp(Math.min(stage.h / 800, stage.w / 1280), 0.8, 1.35) : 1;
    // Sizes follow the interface scale, and beside the globe the window too.
    const size = (phone: number, beside: number, least = 0.8125) =>
        ({ fontSize: `max(var(--text-xs, 0rem), ${Math.max(least, wide ? beside * s : phone).toFixed(3)}rem)` });
    const gap = (phone: number, beside: number) => ({ marginTop: `${(wide ? beside * (short ? 0.5 : s) : phone).toFixed(3)}rem` });
    const n = tale.stats.length;
    const columns = n === 2 || n === 4 ? 2 : Math.min(3, n);
    const at = home && badgeAt(home.r);
    // Its two shapes are two elements: turning the phone hands the focus from one to the other.
    const saveShown = useRef<HTMLButtonElement | null>(null);
    const saveHeld = useRef(false);
    const saveButton = useCallback((el: HTMLButtonElement | null) => {
        if (el) { if (saveHeld.current) el.focus(); }
        else saveHeld.current = document.activeElement === saveShown.current;
        saveShown.current = el;
    }, []);
    const save = () => onSave(() => poster({ tale, globe, project, themeKey, host: root.current! }));

    /** A phone on its side has room for the film's words only next to the globe. */
    const beside = short ? 'start-[calc(1rem+var(--safe-start))] w-[31%] text-start' : 'inset-x-4 text-center';
    const line = (set: Caption[], className: string) => set.map((caption, i) => (
        <p
            key={i}
            ref={el => { if (el) captions.current.set(caption, el); else captions.current.delete(caption); }}
            className={cx('invisible absolute top-0 whitespace-nowrap font-semibold', beside, short && 'overflow-hidden text-ellipsis', className)}
        >
            {caption.pieces.map((piece, j) => (
                <span key={j} className={piece.quiet ? 'text-[0.8em] font-medium text-secondary' : undefined}>{piece.text}</span>
            ))}
        </p>
    ));

    return (
        <div ref={root} className="absolute inset-0 overflow-hidden bg-canvas">
            <div aria-hidden="true" className="pointer-events-none absolute inset-0">
                <div ref={glHost} className="absolute inset-0" />
                <canvas ref={overlay} className="absolute inset-0 h-full w-full text-success" />
                {!still && (
                    <div className="absolute inset-x-0 bottom-0 top-[var(--safe-top)]">
                        {line(sky.dates, cx('text-strong', wide ? 'text-[1.625rem]' : 'text-[1.375rem]'))}
                        <div ref={names}>
                            {line(sky.names, wide ? 'text-xl' : 'text-heading')}
                        </div>
                        <p ref={count} className={cx('invisible absolute top-0 whitespace-nowrap text-base font-medium tabular-nums text-secondary', beside)} />
                        <p
                            ref={hint}
                            className={cx('invisible absolute font-medium leading-snug text-secondary',
                                short ? cx('text-sm', beside) : 'inset-x-5 mx-auto max-w-[34rem] text-balance text-center text-[0.9375rem]',
                                wide ? 'top-0' : 'safe-bottom-20')}
                        >
                            {landLine(plan, walk, text)}
                        </p>
                    </div>
                )}
                {home && at && (
                    <>
                        <div
                            ref={badge}
                            className="absolute rounded-full bg-canvas p-1"
                            style={{ left: home.x - at.r - 4, top: home.y + at.y - at.r - 4, width: at.r * 2 + 8, height: at.r * 2 + 8 }}
                        >
                            <span className="flex h-full w-full items-center justify-center rounded-full bg-accent text-on-accent" style={{ fontSize: `${at.r / 16}rem` }}>
                                <ProjectIcon icon={project.icon} className="h-[58%] w-[58%]" />
                            </span>
                        </div>
                        {tale.from && (
                            // The ring runs clockwise in every language, so its first day is always on the left.
                            <div ref={ends} dir="ltr" className="absolute whitespace-nowrap text-secondary" style={{ ...size(0.8125, 0.9375), left: home.x, top: home.y + at.textY }}>
                                <span dir="auto" className="absolute -translate-y-1/2" style={{ right: at.textX - 14 }}>{tale.from}</span>
                                <span dir="auto" className="absolute -translate-y-1/2" style={{ left: at.textX - 14 }}>{tale.to}</span>
                            </div>
                        )}
                    </>
                )}
            </div>

            <div className={cx('safe-px-4 absolute inset-0 flex', wide ? 'safe-py-4 items-center' : 'safe-pb-2 safe-pt-2 flex-col')}>
                <div ref={slot} className={wide ? cx('h-full shrink-0', short ? 'w-[45%]' : 'w-[57%]') : 'min-h-[min(13rem,30vh)] w-full flex-1'} />
                <div
                    ref={column}
                    className={cx('flex min-h-0 flex-col opacity-0', wide ? cx('max-h-full text-start', short ? 'w-[51%]' : 'w-[35%]') : 'mx-auto w-full max-w-[30rem] text-center')}
                >
                    <ScrollShade frameClassName="flex min-h-0 flex-col" className="min-h-0 overscroll-contain" surface="from-canvas">
                        <p className="font-semibold text-accent-fg" style={size(0.875, 1)}>{tale.eyebrow}</p>
                        <h2
                            ref={name}
                            className={cx('text-balance font-semibold tracking-tight text-strong [overflow-wrap:anywhere]',
                                tallScript(tale.name) ? 'mt-1 leading-[1.32]' : 'mt-0.5 leading-[1.12]',
                                wide ? 'text-[calc(3rem*var(--s))]' : low ? 'text-[1.6875rem]' : 'text-[2.125rem]')}
                            style={{ '--s': s } as React.CSSProperties}
                        >
                            {tale.name}
                        </h2>
                        {tale.finishedOn && (tale.undatedRing
                            ? <p className="mt-1 text-muted" style={size(0.9375, 1.0625)}>{tale.finishedOn}</p>
                            // To the eye the two dates stand beside the ring.
                            : <p className="sr-only">{tale.finishedOn}</p>)}
                        {n > 0 && (
                            <div
                                ref={stats}
                                className={cx('grid', wide ? 'justify-start' : 'justify-between')}
                                style={{
                                    ...gap(low ? 0.625 : 1.125, 1.75),
                                    gap: wide ? `${1.2 * s}rem ${1.6 * s}rem` : low ? '0.45rem 0.625rem' : '0.875rem 0.75rem',
                                    gridTemplateColumns: n === 5 && !wide ? 'repeat(6, minmax(0, 1fr))'
                                        : columns < 3 ? `repeat(${columns}, minmax(0, 1fr))` : 'repeat(3, auto)',
                                }}
                            >
                                {tale.stats.map((stat, i) => (
                                    <div key={stat.key} className={cx('min-w-0', n === 5 && !wide && (i < 3 ? 'col-span-2' : 'col-span-3'))}>
                                        <p data-value className="whitespace-nowrap font-semibold leading-tight tabular-nums text-strong" style={size(1.4375, 1.75)}>{stat.value}</p>
                                        <p className="mt-0.5 text-balance leading-tight text-muted" style={size(0.8125, 0.875)}>{stat.label}</p>
                                    </div>
                                ))}
                            </div>
                        )}
                        <p className="text-balance leading-snug text-normal" style={{ ...size(1, 1.0625, short ? 0.9375 : 1), ...gap(low ? 0.5625 : 1, 1.6) }}>{tale.story}</p>
                        {tale.footnote && <p className="mt-1 text-balance leading-snug text-normal" style={size(0.875, 0.875)}>{tale.footnote}</p>}
                        {tale.lines.map((says, i) => (
                            <p key={i} className="text-balance leading-snug text-muted" style={{ ...size(0.8125, 0.875), ...gap(i ? 0.3 : 0.5, i ? 0.35 : 0.75) }}>{says}</p>
                        ))}
                    </ScrollShade>
                    <div ref={foot} className="invisible shrink-0" style={gap(low ? 0.75 : 1.1, 1.6)}>
                        {note && <div className={cx('text-balance leading-snug text-muted', short ? 'mb-2' : 'mb-3')} style={size(0.8125, 0.875)}>{note}</div>}
                        {/* One tree for both shapes: turning the phone must not take the focus off a button. */}
                        <div className={short ? 'flex items-center gap-2.5' : undefined}>
                            <div className={cx('flex gap-2.5', short ? 'min-w-0 flex-1' : 'flex-wrap')}>{actions(short)}</div>
                            {short
                                ? <IconButton ref={saveButton} size="lg" label={text.t('Save picture')} icon={<Download className="h-5 w-5" />} busy={saving} onClick={save} />
                                : (
                                    <Button
                                        ref={saveButton}
                                        variant="quiet"
                                        size="lg"
                                        className={cx('mt-1', wide && '-ms-4')}
                                        icon={<Download className="h-5 w-5" aria-hidden="true" />}
                                        busy={saving}
                                        onClick={save}
                                    >
                                        {text.t('Save picture')}
                                    </Button>
                                )}
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}
