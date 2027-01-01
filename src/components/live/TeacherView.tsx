import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AppWindow, CircleStop, Loader2, LockKeyhole, Mic, MicOff, Pause, Play, RefreshCw, ScreenShare, Settings as SettingsIcon } from 'lucide-react';
import ActionLine from '../ui/ActionLine';
import { Button, IconButton } from '../ui/Button';
import Radio from '../ui/Radio';
import { SegmentedControl } from '../ui/SegmentedControl';
import { useAppNavigate } from '../../hooks/useAppNavigate';
import { useElementWidth } from '../../hooks/useElementWidth';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { phoneApp } from '../../phoneApp';
import { modelSetHere, refusedHere } from '../../refusedSettings';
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
 *
 * In the desktop app on Windows the learner picks the window from the
 * helper's list instead, and the teacher marks that window itself: the page
 * then shows no copy, only what it watches, the controls and what was said.
 */
export default function TeacherView() {
    const live = useLiveTeacher();
    const onStage = (live.stream || live.onWindow) && (live.phase === 'live' || live.phase === 'paused' || live.phase === 'starting');
    return (
        // The gutter is kept: the window list and the picker after a window closed would otherwise
        // shift the page sideways as their height brings the scrollbar in.
        <div className="h-full min-h-0 overflow-y-auto [scrollbar-gutter:stable]">
            {onStage ? (live.onWindow ? <WindowStage live={live} /> : <Stage live={live} />) : <StartPanel live={live} />}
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

function problemText(p: LiveProblem, t: (k: string) => string, desktop: boolean): string | null {
    if (!p) return null;
    switch (p.kind) {
        case 'screen': return t("That was a whole screen. Pick one window or one browser tab, so the teacher sees only what you are learning.");
        case 'unknown': return t("This browser did not say what was shared, so nothing was sent. Pick one window or one browser tab.");
        case 'mic': return desktop
            ? t("The teacher needs your microphone to hear you. Allow it in this page's site settings, then start again.")
            : t("The teacher needs your microphone to hear you. Allow it in this page's site settings, then share again.");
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
    // The desktop app on Windows: the window is picked from the helper's list, not the browser's picker.
    const desktop = live.phase === 'share-stopped' ? live.session?.mode === 'window' : !!live.status?.helper;
    const problem = problemText(live.problem, t, desktop);
    // A refusal the learner puts right in Settings gets the way there.
    const reason = live.problem?.kind === 'server' ? live.problem.reason : undefined;
    // The switch and the key can each be the server's to keep: no way to Settings for that one.
    const keyHere = modelSetHere();
    const switchHere = refusedHere('labs_screen_teacher');
    const fix = reason === 'key' && !keyHere ? { label: t("Check the key in Settings"), to: '/settings#ai' }
        : reason === 'no-key' && !keyHere ? { label: t("Add a Gemini key"), to: '/settings#ai' }
            : reason === 'labs-off' && !switchHere ? { label: t("Turn it on in Settings"), to: '/settings#ai/labs-screen-teacher' }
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
    } else if ((live.phase === 'off' && switchHere) || (live.phase === 'no-key' && keyHere)) {
        body = <p>{t("The screen teacher isn't available here.")}</p>;
        actions = <Button variant="primary" onClick={leave}>{t("Done")}</Button>;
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
    } else if (live.phase === 'share-stopped' && desktop) {
        // A window session whose page was reloaded: the helper still has the window, the page lost the microphone.
        title = t("Session paused");
        body = <p>{t("The session paused when this page was reloaded, and nothing is sent. Go on when you are ready.")}</p>;
        actions = (
            <>
                <Button variant="neutral" icon={<CircleStop className="w-4 h-4" aria-hidden="true" />} onClick={() => void live.end()} disabled={starting}>{t("End session")}</Button>
                <Button variant="primary" icon={<Play className="w-4 h-4 fill-current" aria-hidden="true" />} busy={starting} onClick={() => void live.start()}>{t("Go on")}</Button>
            </>
        );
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
                {s.why === 'teacher' && <p>{t("You said goodbye, and the teacher ended the session.")}</p>}
                {s.why === 'page-gone' && <p>{t("It ended because this page lost its connection to Terramentor.")}</p>}
                {s.why === 'labs-off' && <p>{t("It ended because the screen teacher was turned off in Settings.")}</p>}
                {s.why === 'helper-gone' && <p>{t("It ended because the part of Terramentor that watches the window stopped.")}</p>}
                <p>
                    {s.liveMs < 60000 ? t("Less than a minute with the teacher.") : withWord(t("{{minutes}} min with the teacher.", { minutes: fmt(minutes) }))}
                    {' '}{withWord(t("About {{cost}} on your Gemini key.", { cost: usd(s.usd) }))}
                </p>
                {s.notes.length > 0 && (
                    <div>
                        <h2 className="mb-1 text-sm font-semibold text-slate-700 dark:text-slate-200">{t("The teacher's notes")}</h2>
                        <ul className="list-disc space-y-1 ps-5">{s.notes.map((n, i) => <li key={i}><bdi>{n}</bdi></li>)}</ul>
                    </div>
                )}
            </>
        );
        // Two ways on, at most: Done leaves for where the learner came from (Today when this tab
        // opened here), as the header's arrow does. A refused key puts the way to Settings in its
        // place, which leaves the page too. After a goodbye, Done is the way on.
        const saidBye = s.why === 'teacher' && !s.error;
        actions = (
            <>
                {s.error === 'key' && !keyHere
                    ? <Button variant="neutral" onClick={() => navigate('/settings#ai')}>{t("Check the key in Settings")}</Button>
                    : !saidBye && <Button variant="quiet" onClick={leave}>{t("Done")}</Button>}
                <Button variant={saidBye ? 'quiet' : 'primary'} onClick={live.again}>{t("Start another")}</Button>
                {saidBye && <Button variant="primary" onClick={leave}>{t("Done")}</Button>}
            </>
        );
    } else if (desktop) {
        // Ready, in the desktop app: the window comes from the helper's list.
        body = (
            <>
                <p>{t("Pick the program you are learning. The teacher watches its window, listens to you and talks you through it, marking the window itself.")}</p>
                <WindowPicker live={live} fitsStart />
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
                <Button variant="primary" icon={<Play className="w-4 h-4 fill-current" aria-hidden="true" />} busy={starting} disabled={!live.chosen} onClick={() => void live.start()}>{t("Start")}</Button>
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
                {actions && <ActionLine end className="mt-6">{actions}</ActionLine>}
                {(live.phase === 'ready' || live.phase === 'starting') && (
                    <div className="mt-6 space-y-2 text-sm text-slate-600 dark:text-slate-400">
                        <p>
                            {live.status?.record === 'on'
                                ? t("While it runs, that window and your microphone go live to Google through your Gemini key. Terramentor keeps a record of the session on this computer; turn that off in Settings, under Labs.")
                                : t("While it runs, that window and your microphone go live to Google through your Gemini key. Terramentor stores none of it.")}
                        </p>
                        {desktop && <p>{t("While you type in a password field of that window, the teacher sees nothing, and the strip says “Hidden while you type a password”. If it does not, press Pause before you type anything private.")}</p>}
                    </div>
                )}
            </div>
        </div>
    );
}

/** A program's icon from the helper's list, or a plain window where it had none. */
function AppIcon({ icon }: { icon: string | null | undefined }) {
    return icon
        ? <img src={`data:image/png;base64,${icon}`} alt="" className="h-6 w-6 shrink-0" />
        : <AppWindow className="h-6 w-6 shrink-0 text-slate-500 dark:text-slate-400" aria-hidden="true" />;
}

/** The windows the desktop helper could watch, one to pick; asked for again by its refresh button
 *  and each time this window comes back to the front. `fitsStart`: on the start card, where the
 *  line under Start that says what goes to Google must still show on a short window. */
/** The picker's own width from which its list scrolls in a box: a card on a computer screen has
 *  about 530 px, one on a phone or in a narrow side panel about 310 px. */
const PICKER_WIDE_PX = 440;

function WindowPicker({ live, fitsStart = false }: { live: Live; fitsStart?: boolean }) {
    const { t } = useTranslation();
    const list = live.windowList;
    const loading = list.state === 'loading';
    // Wide or narrow by the room the picker has, not the screen: a narrow panel on a wide screen is narrow.
    const root = useRef<HTMLDivElement>(null);
    const wide = useElementWidth(root) >= PICKER_WIDE_PX;
    let content: React.ReactNode;
    // The three states without a list share one height, so the page does not jump between them.
    if (list.state === 'failed') {
        content = <p role="alert" className="flex min-h-[4.5rem] items-center justify-center rounded-lg bg-amber-50 px-3 text-center text-sm text-balance text-amber-900 dark:bg-amber-900/30 dark:text-amber-100">{list.error || t("The screen teacher could not list your windows. Try again in a moment.")}</p>;
    } else if (!list.windows.length && list.state !== 'ready') {
        content = (
            <p className="flex min-h-[4.5rem] items-center justify-center gap-2 rounded-lg border border-slate-200 text-sm text-slate-600 dark:border-slate-700 dark:text-slate-400" aria-busy="true">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{t("Finding your windows")}
            </p>
        );
    } else if (!list.windows.length) {
        content = <p className="flex min-h-[4.5rem] items-center justify-center rounded-lg border border-slate-200 px-3 text-center text-sm text-balance text-slate-600 dark:border-slate-700 dark:text-slate-400">{t("No windows to pick. Open the program you are learning and it shows up here.")}</p>;
    } else {
        // With room, the list scrolls in a box of its own, so Start stays close, and the box ends part
        // way down a row so there is more to see; without, the list grows and the page scrolls. On the
        // start card the box gives up height on a short window, so the line under Start still shows at
        // 1280x800.
        const box = !wide ? '' : fitsStart ? 'overflow-y-auto max-h-[clamp(10rem,calc(100dvh_-_38rem),20.5rem)]' : 'overflow-y-auto max-h-[20.5rem]';
        content = (
            <div role="radiogroup" aria-labelledby="live-window-label" className={`space-y-2 ${box}`}>
                {list.windows.map(w => {
                    const on = live.chosen === w.id;
                    return (
                        <label key={w.id} className={`flex cursor-pointer items-center gap-3 rounded-lg border p-3 transition ${on ? 'border-accent bg-accent/10' : 'border-slate-200 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-700/40'}`}>
                            <Radio name="live-window" value={w.id} checked={on} onChange={() => live.choose(w.id)} />
                            <AppIcon icon={w.icon} />
                            <span className="min-w-0">
                                <span className="block text-sm font-medium text-slate-800 dark:text-slate-100"><bdi>{w.app || w.title}</bdi></span>
                                {w.app && <span className="line-clamp-2 break-words text-sm text-slate-600 dark:text-slate-300" title={w.title}><bdi>{w.title}</bdi></span>}
                            </span>
                        </label>
                    );
                })}
            </div>
        );
    }
    return (
        <div ref={root}>
            <div className="mb-2 flex items-center justify-between gap-2">
                <p id="live-window-label" className="text-sm font-semibold text-slate-700 dark:text-slate-200">{t("Your windows")}</p>
                <IconButton size="sm" variant="subtle" label={t("Refresh the list")} icon={<RefreshCw className="h-4 w-4" aria-hidden="true" />} busy={loading && list.windows.length > 0} disabled={loading} onClick={() => void live.loadWindows()} />
            </div>
            {content}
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
    // The phone app sends nobody to pay elsewhere.
    if (kind === 'quota') return phoneApp() ? t("The Gemini key has run out of quota or credit. Wait a minute and try again.")
        : t("The Gemini key has run out of quota or credit. Wait a minute and try again, or add credit to it in Google AI Studio.");
    if (kind === 'permission') return t("AI is not allowed to use what you say and show, so the lesson ended.");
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
                        <PauseButton live={live} />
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
                            {live.session.notes.map((n, i) => <li key={i}><bdi>{n}</bdi></li>)}
                        </ul>
                    </div>
                )}
            </aside>
        </div>
    );
}

/** A label as wide as the longer of its two states, so a button that toggles does not move the ones beside it. */
function SteadyLabel({ shown, other }: { shown: string; other: string }) {
    return (
        <span className="inline-grid">
            <span className="[grid-area:1/1]">{shown}</span>
            <span className="invisible [grid-area:1/1]" aria-hidden="true">{other}</span>
        </span>
    );
}

/** Pause, or Resume while paused, in one width; at the spending limit, what going on allows. */
function PauseButton({ live }: { live: Live }) {
    const { t } = useTranslation();
    const usd = useUsd();
    const s = live.session;
    // More money is never the button that looks like the way on.
    if (live.phase === 'paused' && s?.why === 'limit' && s.moreUsd) return <Button size="sm" variant="neutral" onClick={() => void live.resume()}>{t("Go on for {{amount}} more", { amount: usd(s.moreUsd) })}</Button>;
    return live.phase === 'paused'
        ? <Button size="sm" variant="primary" icon={<Play className="w-4 h-4 fill-current" aria-hidden="true" />} onClick={() => void live.resume()}><SteadyLabel shown={t("Resume")} other={t("Pause")} /></Button>
        : <Button size="sm" variant="neutral" icon={<Pause className="w-4 h-4 fill-current" aria-hidden="true" />} disabled={live.phase === 'starting'} onClick={() => void live.pause()}><SteadyLabel shown={t("Pause")} other={t("Resume")} /></Button>;
}

/**
 * A window session in the desktop app: the teacher marks the window itself, so there is no copy
 * here, only which window it watches, the controls the strip beside it has too, and what was said.
 * A window closed waits, paused, for another to be picked.
 */
function WindowStage({ live }: { live: Live }) {
    const { t } = useTranslation();
    const levels = useLevels();
    const s = live.session;
    const connecting = live.phase === 'starting';
    const gone = !connecting && s?.mode === 'window' && s.window === null;
    const picked = live.windowList.windows.find(w => w.id === live.chosen);
    const app = s?.window?.app ?? picked?.app ?? '';
    const title = s?.window?.title ?? picked?.title ?? '';
    const icon = live.windowList.windows.find(w => w.app === app && w.title === title)?.icon ?? null;
    // The pause key from the window list while it connects, so the line is there from the start; once
    // the session has a window, its own word, which is none when another program holds that key.
    const key = s?.window ? s.window.key : live.windowList.key;
    const problem = problemText(live.problem, t, true);
    return (
        <div className="mx-auto flex h-full min-h-[32rem] max-w-2xl flex-col gap-3 p-3">
            <h1 className="sr-only">{t("Screen teacher")}</h1>
            <section aria-label={t("The window the teacher watches")} className="rounded-xl bg-white shadow-sm dark:bg-slate-800">
                {gone ? (
                    <div className="p-4">
                        <h2 className="font-semibold text-slate-900 dark:text-slate-50">{t("The window was closed")}</h2>
                        <p className="mt-1 mb-4 text-sm text-slate-700 dark:text-slate-300">{t("The session is paused. Pick another window to go on.")}</p>
                        <WindowPicker live={live} />
                        {problem && <p role="alert" className="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-900/30 dark:text-amber-100">{problem}</p>}
                        <ActionLine end className="mt-4">
                            <Button variant="primary" icon={<Play className="w-4 h-4 fill-current" aria-hidden="true" />} disabled={!live.chosen} busy={live.switching} onClick={() => void live.chooseWindow()}>{t("Go on with this window")}</Button>
                        </ActionLine>
                    </div>
                ) : (
                    <div className="flex items-start gap-3 p-4">
                        <AppIcon icon={icon} />
                        <div className="min-w-0">
                            <p className="font-semibold text-slate-900 dark:text-slate-50">{app ? t("Watching {{app}}", { app }) : t("Watching a window")}</p>
                            {title && title !== app && <p className="break-words text-sm text-slate-600 dark:text-slate-400"><bdi>{title}</bdi></p>}
                            {key && <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">{t("{{key}} pauses it from any program.", { key })}</p>}
                        </div>
                    </div>
                )}
                <div className="flex flex-wrap items-center gap-3 border-t border-slate-200 px-3 py-2 dark:border-slate-700">
                    <StatusLine live={live} />
                    <div className="ms-auto flex gap-2">
                        {!gone && <PauseButton live={live} />}
                        {!gone && (
                            <Button size="sm" variant="neutral" icon={live.muted ? <MicOff className="w-4 h-4" aria-hidden="true" /> : <Mic className="w-4 h-4" aria-hidden="true" />} disabled={connecting} onClick={() => void live.mute(!live.muted)}>
                                <SteadyLabel shown={live.muted ? t("Unmute") : t("Mute")} other={live.muted ? t("Mute") : t("Unmute")} />
                            </Button>
                        )}
                        <Button size="sm" variant="neutral" icon={<CircleStop className="w-4 h-4" aria-hidden="true" />} onClick={() => void live.end()}>{t("End")}</Button>
                    </div>
                </div>
            </section>
            <div className="rounded-xl bg-white p-3 shadow-sm dark:bg-slate-800">
                <p className="mb-2 text-sm font-semibold text-slate-700 dark:text-slate-200">{t("When it speaks up")}</p>
                <SegmentedControl label={t("When it speaks up")} value={live.level} options={levels} onChange={(v) => void live.changeLevel(v)} size="sm" block />
                <LevelHint level={live.level} />
            </div>
            <Captions lines={live.lines} />
            {s && s.notes.length > 0 && (
                <div className="rounded-xl bg-white p-3 shadow-sm dark:bg-slate-800">
                    <h2 className="mb-1 text-sm font-semibold text-slate-700 dark:text-slate-200">{t("The teacher's notes")}</h2>
                    <ul className="list-disc space-y-1 ps-5 text-sm text-slate-700 dark:text-slate-300">
                        {s.notes.map((n, i) => <li key={i}><bdi>{n}</bdi></li>)}
                    </ul>
                </div>
            )}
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
    else if (live.phase === 'paused') label = <>{live.session?.why === 'limit' && live.session.limitUsd ? t("Paused at your {{limit}} limit", { limit: usd(live.session.limitUsd) }) : live.session?.why === 'idle' ? withWord(t("Paused: nothing seen or heard for 10 minutes")) : live.session?.why === 'unheard' ? withWord(t("Paused: nothing heard for 30 minutes")) : t("Paused: nothing is sent")}</>;
    else if (!live.linkUp) label = <><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{t("Reconnecting")}</>;
    // A window session says what the strip beside the window says: no pictures while a password is typed, the microphone off.
    else if (live.onWindow && live.session?.held) label = <><LockKeyhole className="h-4 w-4" aria-hidden="true" />{t("Hidden while you type a password")}</>;
    else if (live.onWindow && live.muted) label = <><MicOff className="h-4 w-4" aria-hidden="true" />{t("Your microphone is off")}</>;
    else label = <><span className="h-2.5 w-2.5 rounded-full bg-emerald-500" aria-hidden="true" />{t("Live")}</>;
    // Only the state is announced: the clock beside it ticks every second and is read when asked for.
    return (
        <p className="flex items-center gap-2 text-sm text-slate-800 dark:text-slate-100">
            <span role="status" className="flex items-center gap-2">{label}</span>
            {live.phase !== 'starting' && <span aria-hidden="true" className="text-faint">·</span>}
            {live.phase !== 'starting' && <span className="text-slate-600 dark:text-slate-300"><Clock session={live.session} readAt={live.readAt} running={running} /></span>}
            {live.phase !== 'starting' && <span aria-hidden="true" className="text-faint">·</span>}
            {live.phase !== 'starting' && (
                <span className="whitespace-nowrap tabular-nums text-secondary" title={t("Cost so far on your Gemini key, at Google's prices")}>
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
                            <span className="font-semibold">{l.who === 'teacher' ? t("Teacher") : t("You")}: </span><bdi>{l.text}</bdi>
                        </p>
                    ))}
            </div>
        </div>
    );
}
