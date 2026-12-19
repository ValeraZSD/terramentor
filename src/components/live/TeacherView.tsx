import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CircleStop, Loader2, Pause, Play, ScreenShare, Settings as SettingsIcon } from 'lucide-react';
import { Button } from '../ui/Button';
import { SegmentedControl } from '../ui/SegmentedControl';
import { useAppNavigate } from '../../hooks/useAppNavigate';
import { useElementWidth } from '../../hooks/useElementWidth';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { hasPageBehind } from '../../utils/appBack';
import MarksLayer from './MarksLayer';
import { useUsd } from './PastSessions';
import { useLiveTeacher, type LiveLine, type LiveProblem } from './useLiveTeacher';
import type { LiveHelpLevel, LiveMark, LiveState } from './liveTypes';

/**
 * The screen teacher (Labs): the learner shares one window of the program
 * they are learning, talks, and the teacher answers aloud and marks the copy
 * of that window shown here. The page captures and plays; the server holds
 * the engine, the key and the clock (server/routes/live.js).
 */
export default function TeacherView() {
    const live = useLiveTeacher();
    const onStage = live.stream && (live.phase === 'live' || live.phase === 'paused' || live.phase === 'starting');
    return (
        <div className="h-full min-h-0 overflow-y-auto">
            {onStage ? <Stage live={live} /> : <StartPanel live={live} />}
        </div>
    );
}

type Live = ReturnType<typeof useLiveTeacher>;

function useLevels() {
    const { t } = useTranslation();
    return [
        { value: 'ask' as LiveHelpLevel, label: t("Only when I ask") },
        { value: 'stuck' as LiveHelpLevel, label: t("When I'm stuck") },
        { value: 'coach' as LiveHelpLevel, label: t("Coach me") },
    ];
}

/** What the chosen level means, in one line under the choice. */
function LevelHint({ level }: { level: LiveHelpLevel }) {
    const { t } = useTranslation();
    const text = level === 'ask' ? t("It speaks only when you talk to it.")
        : level === 'coach' ? t("It comments on your steps as you work.")
            : t("It stays quiet while you make progress and speaks up when you seem stuck.");
    return <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">{text}</p>;
}

function problemText(p: LiveProblem, t: (k: string) => string): string | null {
    if (!p) return null;
    switch (p.kind) {
        case 'screen': return t("That was a whole screen. Pick one window or one browser tab, so the teacher sees only what you are learning.");
        case 'unknown': return t("This browser did not say what was shared, so nothing was sent. Pick one window or one browser tab.");
        case 'mic': return t("The teacher needs your microphone to hear you. Allow it in this page's site settings, then share again.");
        case 'no-share': return null;
        case 'server': return p.text || t("The screen teacher could not start. Try again in a moment.");
    }
}

function StartPanel({ live }: { live: Live }) {
    const { t } = useTranslation();
    const navigate = useAppNavigate();
    const levels = useLevels();
    const fmt = useNumberFormat();
    const usd = useUsd();
    const problem = problemText(live.problem, t);
    // A refusal the learner puts right in Settings gets the way there.
    const reason = live.problem?.kind === 'server' ? live.problem.reason : undefined;
    const fix = reason === 'key' ? { label: t("Check the key in Settings"), to: '/settings#ai' }
        : reason === 'no-key' ? { label: t("Add a Gemini key"), to: '/settings#ai' }
            : reason === 'labs-off' ? { label: t("Turn it on in Settings"), to: '/settings#ai/labs-screen-teacher' }
                : null;
    const starting = live.phase === 'starting';
    // Done leaves the way the header's arrow does.
    const leave = () => (hasPageBehind() ? navigate(-1) : navigate('/'));

    if (live.phase === 'loading') return <div className="h-full" aria-busy="true" />;

    let title = t("Screen teacher");
    let body: React.ReactNode = null;
    let actions: React.ReactNode = null;

    if (live.phase === 'unreached') {
        body = <p>{t("Terramentor could not be reached.")}</p>;
        actions = <Button variant="primary" onClick={() => void live.refresh()}>{t("Try again")}</Button>;
    } else if (live.phase === 'off') {
        body = <p>{t("The screen teacher is a Labs feature and is turned off. Turn it on in Settings, under AI & Models.")}</p>;
        actions = <Button variant="primary" icon={<SettingsIcon className="w-4 h-4" aria-hidden="true" />} onClick={() => navigate('/settings#ai/labs-screen-teacher')}>{t("Turn it on in Settings")}</Button>;
    } else if (live.phase === 'no-key') {
        body = <p>{t("The screen teacher runs on Google's Gemini Live and needs a Gemini key on a paid plan. Add one in Settings, under AI & Models.")}</p>;
        actions = <Button variant="primary" icon={<SettingsIcon className="w-4 h-4" aria-hidden="true" />} onClick={() => navigate('/settings#ai')}>{t("Add a Gemini key")}</Button>;
    } else if (live.phase === 'elsewhere') {
        title = t("Running in another tab");
        body = <p>{t("A screen teacher session is running in another tab or window. Go on there, or end it here to start a new one.")}</p>;
        actions = <Button variant="neutral" icon={<CircleStop className="w-4 h-4" aria-hidden="true" />} onClick={() => void live.endElsewhere()}>{t("End that session")}</Button>;
    } else if (live.phase === 'share-stopped') {
        title = t("Sharing stopped");
        body = <p>{t("The session is paused and nothing is sent. Share a window to go on.")}</p>;
        actions = (
            <>
                <Button variant="neutral" icon={<CircleStop className="w-4 h-4" aria-hidden="true" />} onClick={() => void live.end()} disabled={starting}>{t("End session")}</Button>
                <Button variant="primary" icon={<ScreenShare className="w-4 h-4" aria-hidden="true" />} busy={starting} onClick={() => void live.start()}>{t("Share a window")}</Button>
            </>
        );
    } else if (live.phase === 'ended' && live.summary) {
        const s = live.summary;
        title = t("Session ended");
        const minutes = Math.round(s.liveMs / 60000);
        body = (
            <>
                {s.error && <p className="font-medium text-red-700 dark:text-red-300">{endedError(s.error, t)}</p>}
                {s.why === 'page-gone' && <p>{t("It ended because this page lost its connection to Terramentor.")}</p>}
                {s.why === 'labs-off' && <p>{t("It ended because the screen teacher was turned off in Settings.")}</p>}
                <p>
                    {s.liveMs < 60000 ? t("Less than a minute with the teacher.") : withWord(t("{{minutes}} min with the teacher.", { minutes: fmt(minutes) }))}
                    {' '}{withWord(t("About {{cost}} on your Gemini key.", { cost: usd(s.usd) }))}
                </p>
                {s.notes.length > 0 && (
                    <div>
                        <h2 className="mb-1 text-sm font-semibold text-slate-700 dark:text-slate-200">{t("The teacher's notes")}</h2>
                        <ul className="list-disc space-y-1 ps-5">{s.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
                    </div>
                )}
            </>
        );
        // Two ways on, at most: Done leaves for where the learner came from (Today when this tab
        // opened here), as the header's arrow does. A refused key puts the way to Settings in its
        // place, which leaves the page too.
        actions = (
            <>
                {s.error === 'key'
                    ? <Button variant="neutral" onClick={() => navigate('/settings#ai')}>{t("Check the key in Settings")}</Button>
                    : <Button variant="quiet" onClick={leave}>{t("Done")}</Button>}
                <Button variant="primary" onClick={live.again}>{t("Start another")}</Button>
            </>
        );
    } else {
        // Ready, or starting while the browser's picker is open.
        body = (
            <>
                <p>{t("Share the window of the program you are learning. The teacher watches it, listens to you and talks you through it, marking the copy of the window shown here.")}</p>
                <div>
                    <p id="live-level-label" className="mb-2 text-sm font-semibold text-slate-700 dark:text-slate-200">{t("When it speaks up")}</p>
                    <SegmentedControl label={t("When it speaks up")} value={live.level} options={levels} onChange={(v) => void live.changeLevel(v)} size="md" block="narrow" />
                    <LevelHint level={live.level} />
                </div>
            </>
        );
        actions = (
            <>
                {fix && <Button variant="neutral" icon={<SettingsIcon className="w-4 h-4" aria-hidden="true" />} onClick={() => navigate(fix.to)}>{fix.label}</Button>}
                <Button variant="primary" icon={<ScreenShare className="w-4 h-4" aria-hidden="true" />} busy={starting} onClick={() => void live.start()}>{t("Share a window")}</Button>
            </>
        );
    }

    return (
        <div className="mx-auto flex min-h-full max-w-xl flex-col justify-center px-4 py-10">
            <div className="rounded-xl bg-white p-6 shadow-sm dark:bg-slate-800">
                <h1 className="mb-3 text-xl font-semibold text-slate-900 dark:text-slate-50">{title}</h1>
                <div className="space-y-4 text-slate-700 dark:text-slate-300">{body}</div>
                {problem && (
                    <p role="alert" className="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-900/30 dark:text-amber-100">{problem}</p>
                )}
                {actions && <div className="mt-6 flex flex-wrap justify-end gap-2">{actions}</div>}
                {(live.phase === 'ready' || live.phase === 'starting') && (
                    <p className="mt-6 text-sm text-slate-600 dark:text-slate-400">
                        {live.status?.record === 'on'
                            ? t("While it runs, that window and your microphone go live to Google through your Gemini key. Terramentor keeps a record of the session on this computer; turn that off in Settings, under Labs.")
                            : t("While it runs, that window and your microphone go live to Google through your Gemini key. Terramentor stores none of it.")}
                    </p>
                )}
            </div>
        </div>
    );
}

/** A number stays on the line of the word after it ("4 marks", "11 min"), in every language that spaces them. */
function withWord(text: string): string {
    return text.replace(/(\d) (?=\S)/g, '$1\u00A0');
}

function endedError(kind: string, t: (k: string) => string): string {
    if (kind === 'key') return t("Gemini refused the key. Check it in Settings, under AI & Models.");
    // RESOURCE_EXHAUSTED is a per-minute rate limit as often as spent credit, so both ways out are named.
    if (kind === 'quota') return t("The Gemini key has run out of quota or credit. Wait a minute and try again, or add credit to it in Google AI Studio.");
    return t("The connection to Gemini was lost.");
}

/** The picture's own box inside its frame (the video is letterboxed), the frame's size and the source's, in pixels. */
function useContentBox(video: React.RefObject<HTMLVideoElement | null>) {
    const [box, setBox] = useState({ left: 0, top: 0, width: 0, height: 0, frameWidth: 0, frameHeight: 0, sourceWidth: 0, sourceHeight: 0 });
    useLayoutEffect(() => {
        const v = video.current;
        if (!v) return;
        const measure = () => {
            const W = v.clientWidth, H = v.clientHeight, w = v.videoWidth, h = v.videoHeight;
            if (!W || !H || !w || !h) return setBox({ left: 0, top: 0, width: 0, height: 0, frameWidth: W, frameHeight: H, sourceWidth: w, sourceHeight: h });
            const scale = Math.min(W / w, H / h);
            const width = w * scale, height = h * scale;
            setBox({ left: (W - width) / 2, top: (H - height) / 2, width, height, frameWidth: W, frameHeight: H, sourceWidth: w, sourceHeight: h });
        };
        measure();
        const ro = new ResizeObserver(measure);
        ro.observe(v);
        v.addEventListener('loadedmetadata', measure);
        v.addEventListener('resize', measure);
        return () => { ro.disconnect(); v.removeEventListener('loadedmetadata', measure); v.removeEventListener('resize', measure); };
    }, [video]);
    return box;
}

/** The mat around the picture, in px (geometry for the marks, so it does not follow the text size). */
const MAT = 12;

function Stage({ live }: { live: Live }) {
    const { t } = useTranslation();
    const levels = useLevels();
    const video = useRef<HTMLVideoElement>(null);
    const box = useContentBox(video);
    useEffect(() => {
        if (video.current && video.current.srcObject !== live.stream) video.current.srcObject = live.stream;
    }, [live.stream]);
    const paused = live.phase === 'paused';
    const connecting = live.phase === 'starting';
    // Side by side only when this page itself has room for a useful picture beside the 24rem
    // column: a docked assistant narrows it as much as a small window does.
    const frame = useRef<HTMLDivElement>(null);
    const wide = useElementWidth(frame) >= 960;
    // In a column the stage takes the picture's shape (at most square) instead of a tall dark box
    // around a short picture; what was said gets the rest.
    const fitted = !wide && box.frameWidth > 0 && box.sourceWidth > 0
        ? Math.round(box.frameWidth * Math.min(box.sourceHeight / box.sourceWidth, 1)) + 2 * MAT
        : 0;

    // A fitted stage is never lower than one label line (MarksLayer's text-sm, its py-1 and 2 px rim
    // each side), read in `lh` at the label's size, so a very wide, short window at a large text size
    // and the widest line spacing still shows a whole label instead of a cut one.
    return (
        <div ref={frame} className={`flex h-full min-h-[32rem] gap-3 p-3 ${wide ? 'flex-row' : 'flex-col'}`}>
            <h1 className="sr-only">{t("Screen teacher")}</h1>
            <section aria-label={t("Your shared window")} className={`flex min-w-0 flex-col overflow-hidden rounded-xl bg-white shadow-sm dark:bg-slate-800 ${fitted ? 'shrink-0' : 'min-h-[20rem] flex-1'}`}>
                <div className={`relative bg-slate-900 text-sm dark:bg-slate-800 ${fitted ? 'min-h-[calc(1lh_+_0.5rem_+_4px)]' : 'min-h-0 flex-1'}`} style={fitted ? { height: fitted } : undefined}>
                    {/* A mat of MAT px around the picture: a mark at the picture's edge overhangs into it
                        instead of being pushed off the thing it marks. */}
                    <div className="absolute" style={{ inset: MAT }}>
                        <video ref={video} autoPlay muted playsInline className={`absolute inset-0 h-full w-full object-contain ${paused ? 'opacity-40' : ''}`} />
                        <div className="pointer-events-none absolute" style={{ left: box.left, top: box.top, width: box.width, height: box.height }}>
                            <MarksLayer
                                marks={paused ? [] : live.marks}
                                width={box.width}
                                height={box.height}
                                room={{
                                    left: box.left + MAT,
                                    top: box.top + MAT,
                                    right: box.frameWidth - box.left - box.width + MAT,
                                    bottom: box.frameHeight - box.top - box.height + MAT,
                                }}
                            />
                        </div>
                    </div>
                    <MarkCaptions marks={live.marks} />
                </div>
                <div className="flex flex-wrap items-center gap-3 border-t border-slate-200 px-3 py-2 dark:border-slate-700">
                    <StatusLine live={live} />
                    <div className="ms-auto flex gap-2">
                        {paused
                            ? <Button size="sm" variant="primary" icon={<Play className="w-4 h-4 fill-current" aria-hidden="true" />} onClick={() => void live.resume()}>{t("Resume")}</Button>
                            : <Button size="sm" variant="neutral" icon={<Pause className="w-4 h-4 fill-current" aria-hidden="true" />} disabled={connecting} onClick={() => void live.pause()}>{t("Pause")}</Button>}
                        <Button size="sm" variant="neutral" icon={<CircleStop className="w-4 h-4" aria-hidden="true" />} onClick={() => void live.end()}>{t("End")}</Button>
                    </div>
                </div>
            </section>
            <aside className={`flex min-h-0 shrink-0 flex-col gap-3 ${wide ? 'w-96' : fitted ? 'w-full flex-1' : 'w-full'}`}>
                <div className="rounded-xl bg-white p-3 shadow-sm dark:bg-slate-800">
                    <p className="mb-2 text-sm font-semibold text-slate-700 dark:text-slate-200">{t("When it speaks up")}</p>
                    <SegmentedControl label={t("When it speaks up")} value={live.level} options={levels} onChange={(v) => void live.changeLevel(v)} size="sm" block />
                    <LevelHint level={live.level} />
                </div>
                <Captions lines={live.lines} />
                {live.session && live.session.notes.length > 0 && (
                    <div className="rounded-xl bg-white p-3 shadow-sm dark:bg-slate-800">
                        <h2 className="mb-1 text-sm font-semibold text-slate-700 dark:text-slate-200">{t("The teacher's notes")}</h2>
                        <ul className="list-disc space-y-1 ps-5 text-sm text-slate-700 dark:text-slate-300">
                            {live.session.notes.map((n, i) => <li key={i}>{n}</li>)}
                        </ul>
                    </div>
                )}
            </aside>
        </div>
    );
}

/** Live time as m:ss, ticking while the engine link is up. */
function Clock({ session, readAt, running }: { session: LiveState | null; readAt: number; running: boolean }) {
    const [, tick] = useState(0);
    useEffect(() => {
        if (!running) return;
        const id = setInterval(() => tick(n => n + 1), 1000);
        return () => clearInterval(id);
    }, [running]);
    const ms = (session?.liveMs ?? 0) + (running ? Date.now() - readAt : 0);
    const s = Math.max(0, Math.floor(ms / 1000));
    return <span className="tabular-nums">{`${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`}</span>;
}

function StatusLine({ live }: { live: Live }) {
    const { t } = useTranslation();
    const usd = useUsd();
    const running = live.phase === 'live' && live.linkUp;
    let label: React.ReactNode;
    if (live.phase === 'starting') label = <><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{t("Connecting")}</>;
    else if (live.phase === 'paused') label = <>{live.session?.why === 'idle' ? withWord(t("Paused: nothing seen or heard for 10 minutes")) : live.session?.why === 'unheard' ? withWord(t("Paused: nothing heard for 30 minutes")) : t("Paused: nothing is sent")}</>;
    else if (!live.linkUp) label = <><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{t("Reconnecting")}</>;
    else label = <><span className="h-2.5 w-2.5 rounded-full bg-emerald-500" aria-hidden="true" />{t("Live")}</>;
    // Only the state is announced: the clock beside it ticks every second and is read when asked for.
    return (
        <p className="flex items-center gap-2 text-sm text-slate-800 dark:text-slate-100">
            <span role="status" className="flex items-center gap-2">{label}</span>
            {live.phase !== 'starting' && <span aria-hidden="true" className="text-slate-400">·</span>}
            {live.phase !== 'starting' && <span className="text-slate-600 dark:text-slate-300"><Clock session={live.session} readAt={live.readAt} running={running} /></span>}
            {live.phase !== 'starting' && <span aria-hidden="true" className="text-slate-400">·</span>}
            {live.phase !== 'starting' && (
                <span className="whitespace-nowrap tabular-nums text-slate-600 dark:text-slate-300" title={t("Cost so far on your Gemini key, at Google's prices")}>
                    {usd(live.session?.usd ?? 0)}
                </span>
            )}
        </p>
    );
}

/** What each mark points at, for a screen reader: the marks themselves are drawn only. */
function MarkCaptions({ marks }: { marks: LiveMark[] }) {
    const last = marks[marks.length - 1];
    return <p className="sr-only" aria-live="polite">{last?.why || last?.text || ''}</p>;
}

/** What the teacher says and what it heard, newest last; follows the newest while read at the bottom. */
function Captions({ lines }: { lines: LiveLine[] }) {
    const { t } = useTranslation();
    const ref = useRef<HTMLDivElement>(null);
    const atBottom = useRef(true);
    useLayoutEffect(() => {
        const el = ref.current;
        if (el && atBottom.current) el.scrollTop = el.scrollHeight;
    }, [lines]);
    return (
        <div className="flex min-h-[12rem] flex-1 flex-col rounded-xl bg-white shadow-sm dark:bg-slate-800">
            <h2 className="px-3 pt-3 text-sm font-semibold text-slate-700 dark:text-slate-200">{t("What was said")}</h2>
            <div
                ref={ref}
                onScroll={(e) => { const el = e.currentTarget; atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24; }}
                className="relative min-h-0 flex-1 space-y-2 overflow-y-auto px-3 py-2 text-sm"
            >
                {lines.length === 0
                    ? <p className="text-slate-600 dark:text-slate-400">{t("Say hello, or ask about what is on your window.")}</p>
                    : lines.map((l, i) => (
                        <p key={i} className={l.who === 'teacher' ? 'text-slate-900 dark:text-slate-100' : 'text-slate-600 dark:text-slate-300'}>
                            <span className="font-semibold">{l.who === 'teacher' ? t("Teacher") : t("You")}: </span>{l.text}
                        </p>
                    ))}
            </div>
        </div>
    );
}
