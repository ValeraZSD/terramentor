import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { CheckCircle2, Loader2 } from 'lucide-react';
import { api, type ReviewStart } from '../api';
import { useAccentVars } from '../hooks/useAccentVars';
import { useBackClose } from '../hooks/dialogHistory';
import { useNumberFormat } from '../hooks/useNumberFormat';
import { useServerDown } from '../hooks/useServerDown';
import { DUE_CHANGED } from '../utils/dueChanged';
import { momentLabel } from '../utils/locale';
import GlobalFlashcardReview from './GlobalFlashcardReview';
import { LoadFailedPage, useReloadOnReturn } from './LoadFailed';
import { ProjectIcon } from './ProjectIcon';
import { Button } from './ui/Button';

/** Longer than any real answer takes on this computer: a spinner for less only flashes. */
const SPINNER_AFTER_MS = 300;
/** The longest wait a timer can hold. */
const TIMER_MAX_MS = 2 ** 31 - 1;
/** How soon to look again for a review whose moment has passed: a look failed, or this clock is ahead of the server's. */
const LOOK_AGAIN_MS = 15_000;
/** Each such look waits twice as long as the one before, up to this: a clock an hour ahead is not an hour of requests. */
const LOOK_AGAIN_MAX_MS = 10 * 60_000;
/** Kept ratings are sent one after another: one look for all of them. */
const SETTLES_MS = 300;

/**
 * Every review due now, over all active courses (`/review`). A reminder and
 * the phone's widget open it, and it shows the number they showed: reviews
 * only (server/dueTimes.js). The session holds the same cards and stops there:
 * each course gives out its own new cards for the day, so none are mixed in.
 */
export default function ReviewView() {
    const { t } = useTranslation();
    const num = useNumberFormat();
    const down = useServerDown();
    const [start, setStart] = useState<ReviewStart | null>(null);
    const [error, setError] = useState<unknown>(null);
    const [loading, setLoading] = useState(true);
    const [inSession, setInSession] = useState(false);
    const latest = useRef(0);

    const load = useCallback(async () => {
        const mine = ++latest.current;
        setLoading(true);
        try {
            const got = await api.getReviewStart();
            if (mine !== latest.current) return;
            setStart(got);
            setError(null);
        } catch (e) {
            // A number already on screen stays; with none, the screen says why.
            if (mine === latest.current) setError(e ?? new Error(''));
        } finally {
            if (mine === latest.current) setLoading(false);
        }
    }, []);
    useEffect(() => { void load(); return () => { latest.current++; }; }, [load]);
    useReloadOnReturn(!inSession, load, loading);

    // Cards come due while the page is open or in the background. Set anew after
    // every look (`start` or `error` is another object then), so one that failed
    // or came too early is not the last.
    const next = start?.next ?? null;
    const early = useRef(0);
    useEffect(() => { early.current = 0; }, [next]);
    useEffect(() => {
        if (inSession) return;
        const look = () => { if (document.visibilityState === 'visible') void load(); };
        document.addEventListener('visibilitychange', look);
        const wait = next && !down ? Date.parse(next) - Date.now() : NaN;
        const again = () => Math.min(LOOK_AGAIN_MS * 2 ** early.current++, LOOK_AGAIN_MAX_MS);
        const timer = wait < TIMER_MAX_MS ? window.setTimeout(look, wait > 0 ? wait + 1000 : again()) : undefined;
        return () => { document.removeEventListener('visibilitychange', look); window.clearTimeout(timer); };
    }, [inSession, next, start, error, down, load]);

    // A rating that waited on this device has reached the server: it was still in the number.
    useEffect(() => {
        if (inSession) return;
        let timer: number | undefined;
        const moved = () => { window.clearTimeout(timer); timer = window.setTimeout(() => void load(), SETTLES_MS); };
        window.addEventListener(DUE_CHANGED, moved);
        return () => { window.removeEventListener(DUE_CHANGED, moved); window.clearTimeout(timer); };
    }, [inSession, load]);

    // The number from before the session is no longer true, so it is not shown again.
    const headingRef = useRef<HTMLHeadingElement>(null);
    const fromSession = useRef(false);
    const endSession = useCallback(() => {
        fromSession.current = true;
        setInSession(false);
        setStart(null);
        setError(null);
        void load();
    }, [load]);
    useBackClose(inSession, endSession);
    // The Start button that opened the session is gone by then: focus goes to what is left.
    useEffect(() => {
        if (!start || !fromSession.current) return;
        fromSession.current = false;
        headingRef.current?.focus({ preventScroll: true });
    }, [start]);

    if (!start) {
        return (
            <>
                <h1 className="sr-only">{t("Review")}</h1>
                {error !== null
                    ? <LoadFailedPage title={t("Couldn't load your cards")} waiting={t("Waiting for your cards")} error={error} onRetry={load} />
                    : <Loading />}
            </>
        );
    }

    return (
        <div className="page-canvas flex h-full flex-col overflow-y-auto">
            <div className="m-auto w-full max-w-md px-4 py-8">
                {start.owed > 0 ? (
                    <>
                        <h1 ref={headingRef} tabIndex={-1} className="text-center outline-none">
                            <span className="block text-6xl font-bold tabular-nums text-accent-fg">{num(start.owed)}</span>{' '}
                            <span className="mt-1 block text-lg text-normal">{t("to review")}</span>
                        </h1>
                        <Button variant="primary" size="lg" block className="mt-6" disabled={down} onClick={() => setInSession(true)}>
                            {t("Start")}
                        </Button>
                        <p className="mt-3 text-balance text-center text-sm text-secondary">
                            {t("Reviews only. New cards stay in their courses.")}
                        </p>
                        <ul
                            aria-label={t("Courses")}
                            className="mt-8 divide-y divide-hairline rounded-2xl border border-line bg-surface px-4"
                        >
                            {start.courses.map((c) => (
                                <CourseRow key={c.id} course={c} count={start.courses.length > 1 ? num(c.owed) : null} />
                            ))}
                        </ul>
                    </>
                ) : (
                    <div className="text-center">
                        <CheckCircle2 className="mx-auto mb-4 h-12 w-12 text-success" aria-hidden="true" />
                        <h1 ref={headingRef} tabIndex={-1} className="text-2xl font-bold text-strong outline-none">
                            {t("Nothing to review")}
                        </h1>
                        {next && (
                            <p className="mt-4">
                                <span className="block text-sm text-secondary">{t("Next review")}</span>{' '}
                                <time dateTime={next} className="mt-0.5 block text-lg font-semibold text-strong">{momentLabel(next)}</time>
                            </p>
                        )}
                    </div>
                )}
            </div>
            {inSession && (
                <GlobalFlashcardReview title={t("Review")} fetchCards={api.getDueReviews} onClose={endSession} onComplete={endSession} />
            )}
        </div>
    );
}

/** Not a control: the session takes the courses together, longest due first. */
function CourseRow({ course, count }: { course: ReviewStart['courses'][number]; count: string | null }) {
    const accent = useAccentVars(course.color);
    return (
        <li style={accent as CSSProperties | undefined} className="flex items-center gap-3 py-3">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-accent text-on-accent">
                <ProjectIcon icon={course.icon} className="h-4 w-4" />
            </span>
            <span className="line-clamp-2 min-w-0 flex-1 break-words text-strong"><bdi>{course.name}</bdi></span>
            {count !== null && <span className="shrink-0 tabular-nums text-secondary">{count}</span>}
        </li>
    );
}

function Loading() {
    const { t } = useTranslation();
    const [slow, setSlow] = useState(false);
    useEffect(() => {
        const timer = window.setTimeout(() => setSlow(true), SPINNER_AFTER_MS);
        return () => window.clearTimeout(timer);
    }, []);
    return (
        <div role="status" aria-busy="true" className="page-canvas flex h-full items-center justify-center text-secondary">
            {slow && <><Loader2 className="me-2 h-5 w-5 motion-on:animate-spin" aria-hidden="true" />{t("Loading…")}</>}
        </div>
    );
}
