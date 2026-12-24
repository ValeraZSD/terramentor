import { useEffect, useRef, useState, type CSSProperties } from 'react';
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

/** Side by side in a wrapping row when both labels fit on one line, one under the other when they do not. */
export const SIDE_BY_SIDE = 'min-w-max flex-[1_1_48%]';

/** A globe that is not up by then is not waited for: the plain summary comes instead. */
export const GLOBE_DEADLINE_MS = 12_000;
/** From here on the wait says what it is for. */
const WAIT_SAID_MS = 2000;

/**
 * The finished course as a walk over its own globe. This part is small and is in
 * the first load; the globe itself is fetched when a course ends. Until it is
 * there a tick stands in the middle, and that tick's ring becomes the globe.
 *
 * Whatever goes wrong on the way, a missing chunk, a slow server, a graphics
 * card that gives up, `onPlain` puts the plain summary in its place.
 */
export function GlobeScreen({ data, text, themeKey, style, brief, kept, actions, note, saving, onSave, onClose, onPlain }: {
    data: ProjectCompletion;
    text: SummaryText;
    themeKey: string;
    style: CSSProperties;
    /** A shorter film: it finished before, or right after another one. */
    brief: boolean;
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
    const [loaded, setLoaded] = useState<{ Globe: Globe['default']; globe: GlobeData } | null>(null);
    const [phase, setPhase] = useState<'opening' | 'film' | 'end'>('opening');
    const [showing, setShowing] = useState(0);
    const [skipped, setSkipped] = useState(false);
    const [waiting, setWaiting] = useState(false);

    const dialogRef = useRef<HTMLDivElement>(null);
    const skipRef = useRef<HTMLButtonElement>(null);
    const primaryRef = useRef<HTMLButtonElement>(null);
    const titleRef = useRef<HTMLParagraphElement>(null);
    const plain = useRef(onPlain);
    plain.current = onPlain;
    const course = useRef(data);
    course.current = data;

    const skip = () => { if (phase === 'opening') onPlain(); else setSkipped(true); };
    useDialogFocus(true, dialogRef, {
        initialFocus: skipRef,
        onEscape: () => (phase === 'end' || (still && phase === 'film') || (kept && !showing) ? onClose() : skip()),
    });

    const id = data.project.id;
    useEffect(() => {
        const gone = new AbortController();
        const give = () => { if (!gone.signal.aborted) { gone.abort(); plain.current(); } };
        const late = setTimeout(give, GLOBE_DEADLINE_MS);
        const said = setTimeout(setWaiting, WAIT_SAID_MS, true);
        import('./globe/FinishedGlobe')
            .then(async module => ({ Globe: module.default, globe: await module.globeData(course.current, brief, gone.signal) }))
            .then(it => { if (!gone.signal.aborted) { clearTimeout(late); setLoaded(it); } })
            .catch(give);
        return () => { clearTimeout(late); clearTimeout(said); gone.abort(); };
    }, [id, brief]);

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

    // A long wait can be left by everyone, a film only by who is shown one.
    const skippable = (phase === 'opening' && waiting) || (phase !== 'end' && !still && (!kept || showing > 0));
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
            <p role="status" className="absolute inset-x-4 top-[calc(50%+2.5rem)] text-center text-sm text-secondary">
                {phase === 'opening' && waiting && t('Drawing your atlas…')}
            </p>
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
                        onSave={onSave}
                        note={note && <p id={NOTE_ID}>{note}</p>}
                        actions={compact => actions.map(({ label, run, busy }, i) => (
                            <Button
                                key={label}
                                ref={i ? undefined : primaryRef}
                                variant={i ? 'neutral' : 'primary'}
                                size="lg"
                                wrap={compact}
                                className={compact ? 'min-w-0 flex-1' : SIDE_BY_SIDE}
                                busy={busy}
                                onClick={run}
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
