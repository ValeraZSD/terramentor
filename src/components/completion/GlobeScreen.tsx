import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { Play, X } from 'lucide-react';
import { useDialogFocus } from '../../hooks/useDialogFocus';
import type { ProjectCompletion } from '../../types';
import { motionReduced } from '../../utils/accessibility';
import { ErrorBoundary } from '../ErrorBoundary';
import { Button, IconButton } from '../ui/Button';
import type { GlobeData } from './globe/data';
import { completionEyebrow, type SummaryText } from './summary';

type Globe = typeof import('./globe/FinishedGlobe');

export interface SummaryAction { label: string; run: () => void; busy: boolean }

/** The line that says what the first button does. */
export const NOTE_ID = 'completion-note';

/** Side by side in a wrapping row when both labels fit on one line, one under the other when they do not, and never wider than the row. */
export const SIDE_BY_SIDE = 'min-w-[48%] max-w-full flex-auto';

/** A map that is not there by then is given up. Nobody is held by it: the summary stands meanwhile. */
const GLOBE_DEADLINE_MS = 30_000;
/**
 * A globe that takes longer than this is waited for on the summary, with its
 * buttons at hand. Every finished topic makes the server draw the map anew, one
 * to four seconds for a large library: a shorter wait would keep the film from
 * most of the people it is for.
 */
const CARD_AFTER_MS = 5000;
/** The summary's way out, as long as `animate-fade-in`. */
const LEAVING_MS = 200;

/** Long enough for a press that was already on its way. */
const SETTLE_MS = 600;

/**
 * The screens of an ending replace each other in one place, and "Skip" stands
 * where the buttons come. Runs `action` only when `screen` has stood for a
 * moment, so that a press meant for the one before it files nothing.
 */
export function useSettled(screen: string) {
    const last = useRef({ screen, since: -Infinity });
    useLayoutEffect(() => {
        if (last.current.screen !== screen) last.current = { screen, since: performance.now() };
    }, [screen]);
    return (action: () => void) => { if (performance.now() - last.current.since > SETTLE_MS) action(); };
}

interface Loaded { Globe: Globe['default']; globe: GlobeData }

/**
 * `opening`: the globe's own first moment. `waiting`: the summary, with the globe
 * on its way or ready to be opened. `missed`: the summary, waited for in vain.
 * `plain`: the summary, and no globe.
 */
export type EndingStage = 'opening' | 'waiting' | 'leaving' | 'globe' | 'missed' | 'plain';

/**
 * Fetches the globe of a finished course and says what stands on the screen
 * meanwhile. The map can take the server seconds, and nobody is held for it: after
 * a short wait the summary comes. Once it is up it stays, because someone may be reading it
 * or about to press its buttons; the globe is opened from it with `open`.
 */
export function useGlobe(data: ProjectCompletion | null, brief: boolean) {
    const id = data?.project.id ?? null;
    const [at, setAt] = useState<{ of: number | null; stage: EndingStage; loaded: Loaded | null }>({ of: null, stage: 'opening', loaded: null });
    const course = useRef(data);
    course.current = data;

    useEffect(() => {
        if (id == null) return;
        const gone = new AbortController();
        const without = () => {
            if (gone.signal.aborted) return;
            gone.abort();
            setAt(was => ({ ...was, stage: was.stage === 'waiting' ? 'missed' : 'plain' }));
        };
        setAt({ of: id, stage: 'opening', loaded: null });
        const card = setTimeout(() => setAt(was => (was.stage === 'opening' ? { ...was, stage: 'waiting' } : was)), CARD_AFTER_MS);
        const late = setTimeout(without, GLOBE_DEADLINE_MS);
        import('./globe/FinishedGlobe')
            .then(async module => ({ Globe: module.default, globe: await module.globeData(course.current!, brief, gone.signal) }))
            .then(loaded => {
                if (gone.signal.aborted) return;
                clearTimeout(late);
                setAt(was => ({ ...was, loaded, stage: was.stage === 'opening' ? 'globe' : was.stage }));
            })
            .catch(without);
        return () => {
            clearTimeout(late);
            clearTimeout(card);
            gone.abort();
            setAt({ of: null, stage: 'opening', loaded: null });
        };
    }, [id, brief]);

    const mine = at.of === id;
    const stage = mine ? at.stage : 'opening';
    useEffect(() => {
        if (stage !== 'leaving') return;
        const timer = setTimeout(() => setAt(was => ({ ...was, stage: 'globe' })), LEAVING_MS);
        return () => clearTimeout(timer);
    }, [stage]);

    return {
        stage,
        loaded: mine ? at.loaded : null,
        open: () => setAt(was => (was.stage === 'waiting' && was.loaded ? { ...was, stage: 'leaving' } : was)),
        toPlain: () => setAt(was => ({ ...was, stage: 'plain' })),
    };
}

/**
 * The finished course as a walk over its own globe. This part is small and is in
 * the first load; the globe itself is fetched when a course ends (`useGlobe`).
 * Until it is there a tick stands in the middle, and that tick's ring becomes the globe.
 *
 * Whatever goes wrong on the way, a missing chunk, a slow server, a graphics
 * card that gives up, `onPlain` puts the plain summary in its place.
 */
export function GlobeScreen({ data, loaded, text, themeKey, style, kept, actions, note, saving, onSave, onClose, onPlain }: {
    data: ProjectCompletion;
    loaded: Loaded | null;
    text: SummaryText;
    themeKey: string;
    style: CSSProperties;
    /** Opened from the course's menu: the finished picture at once. */
    kept: boolean;
    /** The first is the primary one. */
    actions: SummaryAction[];
    /** What the first one does; empty when that is plain. */
    note: string;
    saving: boolean;
    onSave: (paint: () => Promise<Blob>) => void;
    onClose: () => void;
    onPlain: () => void;
}) {
    const { t } = text;
    const [still] = useState(motionReduced);
    const [phase, setPhase] = useState<'opening' | 'film' | 'end'>('opening');
    const [showing, setShowing] = useState(0);
    const [skipped, setSkipped] = useState(false);

    const dialogRef = useRef<HTMLDivElement>(null);
    const skipRef = useRef<HTMLButtonElement>(null);
    const primaryRef = useRef<HTMLButtonElement>(null);
    const titleRef = useRef<HTMLParagraphElement>(null);
    const settled = useSettled(phase);

    const skip = () => { if (phase === 'opening') onPlain(); else setSkipped(true); };
    useDialogFocus(true, dialogRef, {
        initialFocus: skipRef,
        onEscape: () => (phase === 'end' || (still && phase === 'film') || (kept && !showing) ? settled(onClose) : skip()),
    });

    // The Skip button goes away under the reader's focus; the summary's own action takes it.
    useEffect(() => {
        const held = document.activeElement;
        const free = !held || held === document.body || held === skipRef.current || held === dialogRef.current;
        if (phase === 'end' && free) primaryRef.current?.focus({ preventScroll: true });
    }, [phase]);

    const again = () => {
        setSkipped(false);
        setPhase('film');
        setShowing(n => n + 1);
        dialogRef.current?.focus({ preventScroll: true });
    };

    const skippable = phase !== 'end' && !still && (!kept || showing > 0);
    return createPortal(
        <div
            ref={dialogRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label={t('{{name}} is finished', { name: data.project.name })}
            className="safe-p-0 fixed inset-0 z-[70] bg-canvas outline-none"
            style={style}
        >
            {phase === 'opening' && (
                <svg width={48} height={48} viewBox="-24 -24 48 48" fill="none" stroke="currentColor" strokeWidth={4} strokeLinecap="round" strokeLinejoin="round" className="absolute inset-0 m-auto text-success" aria-hidden="true">
                    {still ? <circle r={20} /> : (
                        <>
                            <circle r={20} className="opacity-25" />
                            <circle r={20} pathLength={100} strokeDasharray="30 70" className="animate-spin" />
                        </>
                    )}
                    <path d="M-8 0-2.7 5.2 8-6" />
                </svg>
            )}
            {/* What the wait is for. It comes late, so that a quick globe never shows it; with reduced motion it stands from the start. */}
            {phase === 'opening' && (
                <p role="status" className="animate-fade-in absolute inset-x-4 top-1/2 mt-10 text-center text-sm text-secondary" style={{ animationDelay: '1.2s', animationFillMode: 'both' }}>
                    {t('Drawing your atlas…')}
                </p>
            )}
            {/* What was finished, from the first moment; the dialog's own name says it to a screen reader. */}
            <p
                ref={titleRef}
                aria-hidden="true"
                className="safe-top-2 pointer-events-none absolute inset-x-[calc(3.75rem+max(var(--safe-start),var(--safe-end)))] z-10 flex h-11 items-center justify-center text-sm font-medium text-secondary landscape:start-[calc(1rem+var(--safe-start))] landscape:justify-start lg:landscape:max-w-[36%]"
            >
                <span className="truncate">{completionEyebrow(data, text)} · <bdi>{data.project.name}</bdi></span>
            </p>
            {loaded && (
                <ErrorBoundary componentName="FinishedGlobe" fallback={() => null} onError={onPlain}>
                    <loaded.Globe
                        data={data}
                        globe={loaded.globe}
                        text={text}
                        themeKey={themeKey}
                        still={still}
                        showing={showing}
                        atEnd={kept}
                        skipped={skipped}
                        title={titleRef}
                        onBegin={() => setPhase('film')}
                        onEnd={() => setPhase('end')}
                        onFail={onPlain}
                        saving={saving}
                        onSave={paint => settled(() => onSave(paint))}
                        note={note && <p id={NOTE_ID}>{note}</p>}
                        actions={compact => actions.map(({ label, run, busy }, i) => (
                            <Button
                                key={label}
                                ref={i ? undefined : primaryRef}
                                variant={i ? 'neutral' : 'primary'}
                                size="lg"
                                wrap
                                className={compact ? 'min-w-0 flex-1' : SIDE_BY_SIDE}
                                busy={busy}
                                onClick={() => settled(run)}
                                aria-describedby={!i && note ? NOTE_ID : undefined}
                            >
                                {label}
                            </Button>
                        ))}
                    />
                </ErrorBoundary>
            )}
            {phase === 'end' && !still && (
                <div className="safe-top-2 absolute start-[calc(0.5rem+var(--safe-start))]">
                    <IconButton size="lg" label={t('Watch again')} icon={<Play className="h-5 w-5" />} onClick={again} />
                </div>
            )}
            <div className="safe-top-2 absolute end-[calc(0.5rem+var(--safe-end))]">
                <IconButton size="lg" label={t('Close')} icon={<X className="h-5 w-5" />} onClick={onClose} />
            </div>
            {skippable && (
                <div className="safe-bottom-4 pointer-events-none absolute inset-x-[calc(1rem+max(var(--safe-start),var(--safe-end)))] flex justify-center landscape:justify-end">
                    <Button ref={skipRef} variant="subtle" size="lg" className="pointer-events-auto" onClick={skip}>{t('Skip')}</Button>
                </div>
            )}
        </div>,
        document.body,
    );
}
