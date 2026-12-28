// The screen teacher's page side: the browser's share picker and microphone,
// the frames and audio sent to the server, the teacher's voice played back,
// and the session's events turned into what the page shows.
//
// Everything that costs money or leaves the computer runs on the server
// (server/routes/live.js); the page only captures and plays.
//
// In the desktop app on Windows (`status.helper`) the page shares no window:
// the learner picks one from the helper's list, the helper pictures it and
// marks it, and the page keeps the microphone, the teacher's voice and what
// was said. The strip beside the window can pause, mute and end too, so in a
// window session the server's state is what the page shows.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import { isDarkTheme, useStore } from '../../store';
import { fromPcm16Base64, pausedStateReleases, shareProblem, takesOver, toPcm16 } from '../../utils/liveCapture';
import type { LiveEvent, LiveHelpLevel, LiveMark, LiveState, LiveStatus, LiveWindow } from './liveTypes';
import { failureText } from '../../utils/failureText';

export type LivePhase =
    | 'loading' | 'unreached' | 'off' | 'no-key'
    | 'elsewhere'      // a session runs that another tab or window started
    | 'ready'          // nothing running: pick a window to start
    | 'starting'       // the picker, the microphone, the engine getting ready
    | 'live' | 'paused'
    | 'share-stopped'  // the session waits for a window (sharing stopped, or the page was reloaded)
    | 'ended';

/** Why the last try to start did not: shown on the start panel, then cleared. */
export type LiveProblem =
    | { kind: 'screen' } | { kind: 'unknown' } | { kind: 'mic' } | { kind: 'no-share' }
    | { kind: 'server'; text: string; reason?: string } | null;

export interface LiveLine { who: 'teacher' | 'learner'; text: string; open: boolean }
export interface LiveSummary { liveMs: number; notes: string[]; why: string; usd: number; error: string | null }

/** The helper's window list as the page has it: the last list stays while a new one is asked for. */
export interface LiveWindowList {
    state: 'idle' | 'loading' | 'ready' | 'failed';
    windows: LiveWindow[];
    error: string;
    /** The key that pauses a session from any program, as the helper holds it. */
    key: string | null;
}

/** The strip's words in the learner's language (server/live/helperProtocol.js STRIP_LABELS);
 *  `{app}` and `{key}` are filled by the helper, so they stay as they are in every language. */
function stripLabels(t: (k: string) => string): Record<string, string> {
    return {
        name: t("Screen teacher"),
        connecting: t("Connecting to the teacher…"),
        reconnecting: t("Reconnecting…"),
        live: t("Sharing {app} with the teacher"),
        paused: t("Paused: the teacher sees and hears nothing"),
        limit: t("Paused at your spending limit. Resume allows more."),
        held: t("Hidden while you type a password"),
        muted: t("Your microphone is off"),
        keyHint: t("{key} pauses"),
        mute: t("Mute"),
        unmute: t("Unmute"),
        pause: t("Pause"),
        resume: t("Resume"),
        end: t("End"),
    };
}

/** The teacher speaks 24 kHz. */
const VOICE_RATE = 24000;
const MAX_LINES = 60;
/** A page that has not heard from its session for this long stops: the server ends a session no
 *  page has open after 30 seconds, and checks every 5. Counted from the stream's last sign of
 *  life, whether a connect hangs, a stream goes silent, or it closes. */
const GIVE_UP_MS = 35_000;
/** Microphone audio waiting to be sent, in 100 ms chunks: past two seconds behind, the oldest goes. */
const MAX_AUDIO_QUEUE = 20;
/** An audio upload not answered in this long is given up, with what queued behind it. */
const AUDIO_SEND_MS = 3000;
/** A picture upload not answered in this long is given up (a 1600 px picture on a slow line takes
 *  seconds); the window goes again on the next beat. */
const PICTURE_SEND_MS = 10_000;
/** A pause the server did not answer is asked this many times in all, this far apart: until it
 *  hears one, the session stays connected there. */
const PAUSE_TRIES = 3;
const PAUSE_RETRY_MS = 2000;

/** The session this tab started, so a reload takes it back and another tab leaves it alone. */
const TAB_KEY = 'tm-live-session';
const tabSession = {
    get: (): string | null => { try { return sessionStorage.getItem(TAB_KEY); } catch { return null; } },
    set: (id: string) => { try { sessionStorage.setItem(TAB_KEY, id); } catch { /* private mode: a reload leaves it */ } },
    clear: () => { try { sessionStorage.removeItem(TAB_KEY); } catch { /* as above */ } },
};

/**
 * The tab running a session holds a Web Lock named for it until the session is over or the tab
 * closes. "Duplicate tab" copies sessionStorage, so the copy finds the session id there too; the
 * lock, held by the first tab, tells it the session is not its own. Taking the lock is the check,
 * so two tabs that ask at once cannot both win.
 */
const lockName = (id: string) => `tm-live-session-${id}`;
/** Takes the session's lock unless another tab holds it: the call that releases it, or null. */
const takeLock = (id: string): Promise<(() => void) | null> => new Promise(resolve => {
    let release = () => { };
    const held = new Promise<void>(r => { release = r; });
    navigator.locks.request(lockName(id), { ifAvailable: true }, lock => {
        resolve(lock ? release : null);
        return lock ? held : undefined;
    // Where locks are refused, the session id kept by this tab decides alone.
    }).catch(() => resolve(() => { }));
});

/** The server answered that no such session runs. */
const isGone = (err: unknown) => (err as { status?: number } | null)?.status === 404;

/** Chromium's frame grabber; absent from the DOM types. */
type GrabFrame = { grabFrame(): Promise<ImageBitmap> };
type GrabFrameCtor = new (track: MediaStreamTrack) => GrabFrame;

interface Media {
    /** The shared window; none in a window session (the helper pictures the window). */
    display: MediaStream | null;
    mic: MediaStream;
    ctx: AudioContext;
    micNode: AudioWorkletNode;
    worker: Worker | null;
    /** Aborts the uploads still on their way when the capture stops. */
    sends: AbortController;
}

export function useLiveTeacher() {
    const { t, i18n } = useTranslation();
    const theme = useStore(s => s.theme);
    const accent = useStore(s => s.accentColor);
    const [status, setStatus] = useState<LiveStatus | null>(null);
    const [phase, setPhase] = useState<LivePhase>('loading');
    const [problem, setProblem] = useState<LiveProblem>(null);
    const [session, setSession] = useState<LiveState | null>(null);
    /** When the counted live time was last read from the server (for the running clock). */
    const [readAt, setReadAt] = useState(0);
    const [linkUp, setLinkUp] = useState(true);
    const [lines, setLines] = useState<LiveLine[]>([]);
    const [marks, setMarks] = useState<LiveMark[]>([]);
    const [summary, setSummary] = useState<LiveSummary | null>(null);
    const [stream, setStream] = useState<MediaStream | null>(null);
    const [level, setLevel] = useState<LiveHelpLevel>('stuck');
    const [windowList, setWindowList] = useState<LiveWindowList>({ state: 'idle', windows: [], error: '', key: null });
    /** The window picked in the list, by its handle. */
    const [chosen, setChosen] = useState<string | null>(null);
    /** The window list said there is no helper on this computer after all, and the page fell back to the browser. */
    const [helperFellBack, setHelperFellBack] = useState(false);
    /** A window session is starting or running here: the stage has no copy of the window. */
    const [onWindow, setOnWindow] = useState(false);
    /** The microphone is muted, as the page holds it (see `muteWanted`). */
    const [muted, setMuted] = useState(false);
    /** A window picked after the first was closed is on its way to the helper. */
    const [switching, setSwitching] = useState(false);

    const media = useRef<Media | null>(null);
    const idRef = useRef<string | null>(null);
    /** Audio and frames go to the server only while this is true (live, not paused). */
    const flowing = useRef(false);
    /** The learner pressed Pause and has not resumed: nothing flows, whatever the server says. */
    const held = useRef(false);
    /** Counts the presses of Pause, so the answer to an earlier one does not let go of a later one. */
    const pausePresses = useRef(0);
    /** This page's mark, so a press of an earlier page (a reload) is never taken for one of its own. */
    const pageMark = useRef(Math.random().toString(36).slice(2, 10));
    /** The mark sent with the newest Pause press, which the paused state it makes carries back. */
    const newestPause = (): string | null => pausePresses.current > 0 ? `${pageMark.current}.${pausePresses.current}` : null;
    /** The session's epoch (its pause count) as last heard: media is tagged with it when captured. */
    const epoch = useRef(0);
    /** The pictures sent so far: the server refuses one that arrives after a newer one. */
    const frameCount = useRef(0);
    /** Moves on at each resume: microphone batches gathered before it are dropped. */
    const micGen = useRef(0);
    /** Moves on when End is pressed or the page goes: a start still on its way is cancelled. */
    const startGen = useRef(0);
    /** Moves on when the page goes: a look at the server still on its way adopts nothing. */
    const visit = useRef(0);
    const events = useRef<AbortController | null>(null);
    /** False once the page has gone: a start still on its way stops and ends what it opened. */
    const alive = useRef(true);
    /** The Web Lock this tab holds or is taking for its session, whether it got it, and how to let it go. */
    const ownLock = useRef<{ id: string; got: Promise<boolean>; release: () => void } | null>(null);
    const playhead = useRef(0);
    const voices = useRef(new Set<AudioBufferSourceNode>());
    const markTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
    const lastError = useRef<string | null>(null);
    const phaseRef = useRef<LivePhase>('loading');
    phaseRef.current = phase;
    /** Shows a phase, and makes it what the next check reads at once rather than after the render. */
    const show = useCallback((p: LivePhase) => { phaseRef.current = p; setPhase(p); }, []);
    const sessionRef = useRef<LiveState | null>(null);
    sessionRef.current = session;
    const readAtRef = useRef(0);
    readAtRef.current = readAt;
    const statusRef = useRef<LiveStatus | null>(null);
    // Committed status only: whether a start offers the window list follows the screen.
    useEffect(() => { statusRef.current = status; }, [status]);
    const chosenRef = useRef<string | null>(null);
    chosenRef.current = chosen;
    /** The microphone sends nothing while this is true. */
    const mutedRef = useRef(false);
    /** A mute or unmute pressed here that the server has not yet said back: until it does, the
     *  page holds it, so a state made before the press cannot switch the microphone back on. */
    const muteWanted = useRef<boolean | null>(null);
    /** Counts the presses of Mute and Unmute, so a request that failed undoes only the latest press. */
    const mutePresses = useRef(0);
    /** The latest press whose request was answered or failed: until then a press is on its way. */
    const muteAnswered = useRef(0);
    /** A Mute whose request failed: no state can confirm it, since the server never heard it (a muted
     *  one made before an earlier Unmute can match by chance), so it holds until the next press here. */
    const muteUnheard = useRef(false);

    /** The session state taken last, so one made before it that lands after it is not taken. */
    const lastState = useRef<{ id: string; seq: number; muted: boolean } | null>(null);
    /** A state from the server: what the page shows, the clock's base, the epoch media is tagged with.
     *  False when it is older than the one taken last: the caller then acts on nothing in it. */
    const takeState = useCallback((s: LiveState): boolean => {
        if (!takesOver(lastState.current, s)) return false;
        lastState.current = { id: s.id, seq: s.seq, muted: !!s.muted };
        setSession(s);
        setReadAt(Date.now());
        // A new epoch (a pause and a resume, also ones on the strip this page did not hear while its
        // events were down): the microphone's half-gathered batch is from before it.
        const newEpoch = s.epoch !== epoch.current;
        epoch.current = s.epoch;
        if (s.mode === 'window') setOnWindow(true);
        // A state that matches the press held here confirms it only once no press is on its way: one
        // made before the presses can match by chance (Unmute, then Mute, and a muted state from before).
        if (muteWanted.current !== null && !muteUnheard.current && mutePresses.current === muteAnswered.current && !!s.muted === muteWanted.current) muteWanted.current = null;
        const off = muteWanted.current ?? !!s.muted;
        // Unmuted (here or on the strip): the microphone's half-gathered batch is from while it was off.
        if ((mutedRef.current && !off) || newEpoch) {
            micGen.current++;
            media.current?.micNode.port.postMessage({ gen: micGen.current });
        }
        mutedRef.current = off;
        setMuted(off);
        return true;
    }, []);

    // ---- the teacher's voice -------------------------------------------------
    const silence = useCallback(() => {
        for (const v of voices.current) { try { v.stop(); } catch { /* already ended */ } }
        voices.current.clear();
        playhead.current = 0;
    }, []);

    const play = useCallback((data: string) => {
        const ctx = media.current?.ctx;
        if (!ctx) return;
        const samples = fromPcm16Base64(data);
        if (!samples.length) return;
        const buffer = ctx.createBuffer(1, samples.length, VOICE_RATE);
        buffer.copyToChannel(samples, 0);
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        src.connect(ctx.destination);
        const at = Math.max(ctx.currentTime + 0.05, playhead.current);
        src.start(at);
        playhead.current = at + buffer.duration;
        voices.current.add(src);
        src.onended = () => voices.current.delete(src);
    }, []);

    // ---- what the page shows ------------------------------------------------
    const say = useCallback((who: LiveLine['who'], text: string) => {
        setLines(prev => {
            const last = prev[prev.length - 1];
            const next = last && last.who === who && last.open
                ? [...prev.slice(0, -1), { ...last, text: last.text + text }]
                : [...prev.map(l => (l.open ? { ...l, open: false } : l)), { who, text: text.trimStart(), open: true }];
            return next.slice(-MAX_LINES);
        });
    }, []);
    const closeLines = useCallback(() => setLines(prev => prev.map(l => (l.open ? { ...l, open: false } : l))), []);

    const dropMark = useCallback((id: string | null) => {
        if (id === null) {
            for (const t of markTimers.current.values()) clearTimeout(t);
            markTimers.current.clear();
            setMarks([]);
            return;
        }
        const t = markTimers.current.get(id);
        if (t) clearTimeout(t);
        markTimers.current.delete(id);
        setMarks(prev => prev.filter(m => m.id !== id));
    }, []);

    const addMark = useCallback((mark: LiveMark) => {
        setMarks(prev => [...prev.filter(m => m.id !== mark.id), mark]);
        markTimers.current.set(mark.id, setTimeout(() => dropMark(mark.id), mark.seconds * 1000));
    }, [dropMark]);

    // ---- capture --------------------------------------------------------------
    const stopMedia = useCallback(() => {
        flowing.current = false;
        const m = media.current;
        media.current = null;
        setStream(null);
        silence();
        if (!m) return;
        m.sends.abort();
        m.worker?.postMessage({ type: 'stop' });
        m.worker?.terminate();
        try { m.micNode.port.onmessage = null; m.micNode.disconnect(); } catch { /* gone */ }
        for (const track of [...(m.display?.getTracks() ?? []), ...m.mic.getTracks()]) track.stop();
        void m.ctx.close().catch(() => { });
    }, [silence]);

    /** Makes this tab the session's owner unless another tab is; says whether it is. */
    const claim = useCallback((id: string): Promise<boolean> => {
        if (ownLock.current?.id === id) return ownLock.current.got;
        ownLock.current?.release();
        let dropped = false;
        const entry = { id, got: Promise.resolve(true), release: () => { dropped = true; } };
        ownLock.current = entry;
        if (!navigator.locks) return entry.got;
        entry.got = (async () => {
            // A reloaded page's old document can hold the lock a moment longer; another tab holds it for good.
            let release = await takeLock(id);
            if (!release && !dropped) {
                await new Promise(r => setTimeout(r, 500));
                if (!dropped) release = await takeLock(id);
            }
            if (!release || dropped) {
                release?.();
                if (ownLock.current === entry) ownLock.current = null;
                return false;
            }
            entry.release = release;
            return true;
        })();
        return entry.got;
    }, []);
    const releaseLock = useCallback(() => { ownLock.current?.release(); ownLock.current = null; }, []);

    /** The session is over: the summary is shown. Said once, by whichever of the stream, the answer
     *  to End or a lost connection comes first. */
    const finish = useCallback((id: string, s: Omit<LiveSummary, 'error'>) => {
        if (idRef.current !== id) return;
        idRef.current = null;
        if (tabSession.get() === id) tabSession.clear();
        releaseLock();
        events.current?.abort();
        stopMedia();
        dropMark(null);
        closeLines();
        muteWanted.current = null;
        muteUnheard.current = false;
        mutedRef.current = false;
        setMuted(false);
        setSummary({ ...s, error: lastError.current });
        show('ended');
    }, [closeLines, dropMark, releaseLock, show, stopMedia]);

    /** The page cannot reach its session any more (asleep, offline, the server restarted): the server
     *  has ended it or will, so the page ends it too, and asks the server once more in case it can. */
    const lost = useCallback((id: string) => {
        if (idRef.current !== id) return;
        void api.liveControl(id, 'end').catch(() => { });
        const s = sessionRef.current;
        const sinceRead = phaseRef.current === 'live' ? Date.now() - readAtRef.current : 0;
        finish(id, { liveMs: (s?.liveMs ?? 0) + sinceRead, notes: s?.notes ?? [], why: 'page-gone', usd: s?.usd ?? 0 });
    }, [finish]);

    /** The state events' handler, for answers taken as events are (defined below it). */
    const onEventRef = useRef<(e: LiveEvent, id: string) => void>(() => { });
    /** An answer to something done here. In a window session the strip and the pause key change
     *  the state too, so the answer is taken as the state event is and the page shows what it
     *  says; a page session's answers only move the state (its phase is the page's own). */
    const answered = useCallback((s: LiveState, id: string) => {
        if (idRef.current !== id) return;
        if (s.mode === 'window') onEventRef.current({ type: 'state', ...s }, id);
        else takeState(s);
    }, [takeState]);

    /** Asks the server to pause the session, again while it has not answered and `wanted` still
     *  holds: the page sending nothing does not close the engine's connection, the pause does.
     *  Whether the server heard it. */
    const askPause = useCallback(async (id: string, wanted: () => boolean, press?: string): Promise<LiveState | null> => {
        for (let tries = 1; ; tries++) {
            try {
                const s = await api.liveControl(id, 'pause', press ? { press } : {});
                answered(s, id);
                return s;
            } catch (err) {
                if (isGone(err)) { lost(id); return null; }
            }
            if (tries >= PAUSE_TRIES) return null;
            await new Promise(r => setTimeout(r, PAUSE_RETRY_MS));
            if (idRef.current !== id || !wanted()) return null;
        }
    }, [answered, lost]);

    const onEvent = useCallback((e: LiveEvent, id: string) => {
        switch (e.type) {
            case 'state': {
                const { type: _type, ...s } = e;
                // Another session's late event, or a state older than one an answer already brought.
                if (idRef.current !== id || !takeState(s)) return;
                setLevel(s.helpLevel);
                if (s.state === 'live') {
                    // Live there while this page holds it (Pause pressed, or no window shared): a pause
                    // the server never heard is said again, or the engine's connection stays open.
                    if (held.current || !media.current) void api.liveControl(id, 'pause', held.current ? { press: newestPause() ?? undefined } : {}).catch(() => { });
                    const flows = !!media.current && !held.current;
                    // Resumed on the strip or by the pause key: the microphone's half-gathered batch is from while it was paused.
                    if (flows && !flowing.current) {
                        micGen.current++;
                        media.current?.micNode.port.postMessage({ gen: micGen.current });
                    }
                    flowing.current = flows;
                    setLinkUp(s.link !== false);
                    if (phaseRef.current !== 'share-stopped') show(held.current ? 'paused' : 'live');
                } else if (s.state === 'paused') {
                    flowing.current = false;
                    // A window session the server holds paused: a Pause pressed here is heard, before its
                    // answer comes, so a resume on the strip that follows is not paused again. Only a state
                    // that press made: an older press's, the strip's or the server's leaves the newest holding.
                    if (s.mode === 'window' && pausedStateReleases(s.pausedBy, newestPause())) held.current = false;
                    // The server paused it (a quiet window, nothing heard): speech already queued stops too.
                    silence();
                    if (phaseRef.current !== 'share-stopped') show('paused');
                }
                return;
            }
            case 'link': setLinkUp(e.up); return;
            // Nothing is played while paused, whoever paused it.
            case 'audio': if (sessionRef.current?.state !== 'paused' && !held.current) play(e.data); return;
            case 'interrupted': silence(); closeLines(); return;
            case 'turn': closeLines(); return;
            case 'said': say('teacher', e.text); return;
            case 'heard': say('learner', e.text); return;
            case 'mark': addMark(e.mark); return;
            case 'clear': dropMark(e.id); return;
            case 'note': setSession(prev => (prev ? { ...prev, notes: [...prev.notes, e.text] } : prev)); return;
            case 'error': lastError.current = e.kind; return;
            case 'ended':
                finish(id, { liveMs: e.summary.liveMs, notes: e.summary.notes, why: e.summary.why, usd: e.summary.usd ?? 0 });
                return;
        }
    }, [addMark, closeLines, dropMark, finish, play, say, show, silence, takeState]);
    onEventRef.current = onEvent;

    /** Follows the session's events. A dropped stream is picked up again while the session runs;
     *  the server saying it is gone, or nothing heard from it for GIVE_UP_MS, ends it here too. */
    const follow = useCallback((id: string) => {
        events.current?.abort();
        const ctrl = new AbortController();
        events.current = ctrl;
        void (async () => {
            // The stream's last sign of life: the last bytes it brought (events and the server's
            // keep-alives alike). Headers alone are not one: a try that gets them and then no bytes
            // stays under the same limit, so the page still gives up GIVE_UP_MS after the last.
            let heard = Date.now();
            while (!ctrl.signal.aborted && idRef.current === id) {
                const left = GIVE_UP_MS - (Date.now() - heard);
                if (left <= 0) { lost(id); return; }
                // One try at the stream, given up when the limit comes, even while it waits for an answer.
                const attempt = new AbortController();
                const stop = () => attempt.abort();
                ctrl.signal.addEventListener('abort', stop);
                const limit = setTimeout(stop, left);
                try {
                    // Past the first bytes the stream's own silence limit (LIVE_STALE_MS) ends a try that stalls.
                    const hooks = { onBytes: () => { heard = Date.now(); clearTimeout(limit); } };
                    for await (const e of api.liveEvents(id, attempt.signal, hooks)) onEvent(e, id);
                } catch (err) {
                    if (isGone(err) && !ctrl.signal.aborted) { lost(id); return; }
                } finally {
                    clearTimeout(limit);
                    ctrl.signal.removeEventListener('abort', stop);
                }
                if (ctrl.signal.aborted || idRef.current !== id) return;
                await new Promise(r => setTimeout(r, 1000));
            }
        })();
    }, [lost, onEvent]);

    /** `still`: when given, what is heard back is acted on only while it holds (a check made from the
     *  ready page is dropped once a start has begun). */
    const refresh = useCallback(async (still?: () => boolean) => {
        const from = visit.current;
        const stale = () => visit.current !== from || (still !== undefined && !still());
        try {
            const s = await api.liveStatus();
            if (stale()) return;
            setStatus(s);
            const running = s.session && s.session.state !== 'ended' ? s.session : null;
            const ours = running && tabSession.get() === running.id && await claim(running.id);
            // The page closed while the lock was asked for: its cleanup let the lock go, and nothing
            // is followed or paused from a page that is not there.
            if (stale()) return;
            const mine = ours ? running : null;
            setLevel(mine?.helpLevel ?? s.defaultHelpLevel);
            if (mine) {
                // This tab's session, left running by a reload: it waits,
                // paused, for a window, and this page keeps it from being
                // ended as abandoned.
                idRef.current = mine.id;
                takeState(mine);
                show('share-stopped');
                follow(mine.id);
                if (mine.state === 'live') void askPause(mine.id, () => !media.current);
            } else if (running) {
                // Another tab's or window's: left alone (adopting it would pause it under that tab).
                show('elsewhere');
            } else {
                tabSession.clear();
                releaseLock();
                setOnWindow(false);
                if (s.labs !== 'on') show('off');
                else if (!s.engine.ready) show('no-key');
                else show('ready');
            }
        } catch {
            if (!stale()) show('unreached');
        }
    }, [askPause, claim, follow, releaseLock, show, takeState]);

    /** Ends the session another tab or window runs, so one can start here. */
    const endElsewhere = useCallback(async () => {
        const id = status?.session?.id;
        if (id) await api.liveControl(id, 'end').catch(() => { });
        await refresh();
    }, [refresh, status]);

    useEffect(() => { void refresh(); }, [refresh]);

    const refreshRef = useRef(refresh);
    refreshRef.current = refresh;
    /** Moves on with each ask for the window list: an older answer that lands later is dropped. */
    const listGen = useRef(0);
    /** Asks the helper for the windows it could watch; the list shown stays while it answers. */
    const loadWindows = useCallback(async () => {
        const n = ++listGen.current;
        setWindowList(prev => ({ ...prev, state: 'loading' }));
        try {
            const r = await api.liveWindows();
            if (n !== listGen.current) return;
            setWindowList({ state: 'ready', windows: r.windows, error: '', key: r.key ?? null });
            setChosen(c => (c && r.windows.some(w => w.id === c) ? c : null));
        } catch (err) {
            if (n !== listGen.current) return;
            // No helper on this computer after all (it could not be built): the page asks again and
            // offers sharing through the browser instead.
            const reason = (err as { data?: { reason?: string } } | null)?.data?.reason;
            if (reason === 'no-helper' && phaseRef.current === 'ready') { setHelperFellBack(true); void refreshRef.current(); return; }
            // The list gives way to the failure, and the pick with it: Start would otherwise watch a
            // window the learner can no longer see picked.
            setChosen(null);
            setWindowList(prev => ({ ...prev, state: 'failed', error: failureText(err, '') }));
        }
    }, []);
    const loadWindowsRef = useRef(loadWindows);
    loadWindowsRef.current = loadWindows;

    // The list is asked for whenever a window is to be picked, and again each time this window
    // comes back to the front: the program the learner went to open is in it then.
    const picking = phase !== 'ended' && ((phase === 'ready' && !!status?.helper)
        || (onWindow && session?.state === 'paused' && session.window === null));
    useEffect(() => {
        if (!picking) return;
        void loadWindows();
        const back = () => { void loadWindows(); };
        window.addEventListener('focus', back);
        return () => window.removeEventListener('focus', back);
    }, [loadWindows, picking]);

    // No helper after all, so the page offered the browser: the server tries the helper again after a
    // minute, so the page asks again each time this window comes back to the front while it waits to start.
    const recheckHelper = helperFellBack && phase === 'ready' && status?.helper === false;
    useEffect(() => {
        if (!recheckHelper) return;
        const back = () => { void refreshRef.current(() => phaseRef.current === 'ready'); };
        window.addEventListener('focus', back);
        return () => window.removeEventListener('focus', back);
    }, [recheckHelper]);

    /** The microphone alone (a window session: the helper pictures the window). Null (with the problem shown) when refused. */
    const captureMic = useCallback(async (ctx: AudioContext): Promise<Omit<Media, 'worker' | 'micNode' | 'sends'> | null> => {
        try {
            // 'all' takes the teacher's own voice out of the microphone too, as in a talk (talk.ts).
            const echoCancellation = 'all' as unknown as boolean;
            const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
            return { display: null, mic, ctx };
        } catch {
            setProblem({ kind: 'mic' });
            return null;
        }
    }, []);

    /** Picks a window and the microphone. Null (with the problem shown) when either is refused. */
    const capture = useCallback(async (ctx: AudioContext): Promise<Omit<Media, 'worker' | 'micNode' | 'sends'> | null> => {
        let display: MediaStream;
        try {
            // The picker offers windows and tabs, not this tab and, where the
            // browser can, not whole screens; what was picked is checked anyway.
            display = await navigator.mediaDevices.getDisplayMedia({
                video: { frameRate: 5 }, audio: false,
                selfBrowserSurface: 'exclude', surfaceSwitching: 'exclude', monitorTypeSurfaces: 'exclude',
            } as DisplayMediaStreamOptions);
        } catch {
            setProblem({ kind: 'no-share' });
            return null;
        }
        const video = display.getVideoTracks()[0];
        const wrong = shareProblem(video?.getSettings() ?? {});
        if (wrong) {
            for (const t of display.getTracks()) t.stop();
            setProblem({ kind: wrong });
            return null;
        }
        const withMic = await captureMic(ctx);
        if (!withMic) {
            for (const track of display.getTracks()) track.stop();
            return null;
        }
        return { ...withMic, display };
    }, [captureMic]);

    /** Starts sending: the microphone through its worklet, frames through the worker. */
    const wire = useCallback(async (m: Omit<Media, 'worker' | 'micNode' | 'sends'>, id: string): Promise<Media> => {
        await m.ctx.audioWorklet.addModule('/live-mic-worklet.js');
        const sends = new AbortController();
        const micNode = new AudioWorkletNode(m.ctx, 'live-mic', { processorOptions: { gen: micGen.current } });
        const mute = m.ctx.createGain();
        mute.gain.value = 0;
        m.ctx.createMediaStreamSource(m.mic).connect(micNode);
        // A node nothing listens to is never run: it plays into a silent gain.
        micNode.connect(mute).connect(m.ctx.destination);
        // Audio goes in order, one chunk at a time, each tagged with the epoch it was captured in;
        // a chunk lost on the way is not sent again.
        const queue: { pcm: ArrayBuffer; epoch: number }[] = [];
        let sending = false;
        const pump = async () => {
            if (sending) return;
            sending = true;
            while (queue.length && flowing.current && !sends.signal.aborted) {
                const chunk = queue.shift()!;
                const one = new AbortController();
                const stop = () => one.abort();
                sends.signal.addEventListener('abort', stop);
                const limit = setTimeout(stop, AUDIO_SEND_MS);
                try {
                    const res = await api.liveSend(id, 'audio', chunk.pcm, { epoch: chunk.epoch, signal: one.signal });
                    if (res.status === 404) { lost(id); break; }
                } catch {
                    // A send that stalled: what queued behind it is old by now, so the microphone goes on from here.
                    if (one.signal.aborted) queue.length = 0;
                } finally {
                    clearTimeout(limit);
                    sends.signal.removeEventListener('abort', stop);
                }
            }
            sending = false;
        };
        micNode.port.onmessage = (e: MessageEvent<{ gen: number; samples: Float32Array }>) => {
            // A batch from before the newest resume or unmute holds sound from while it was off.
            if (!flowing.current || mutedRef.current || e.data.gen !== micGen.current) { queue.length = 0; return; }
            queue.push({ pcm: toPcm16(e.data.samples, m.ctx.sampleRate).buffer as ArrayBuffer, epoch: epoch.current });
            if (queue.length > MAX_AUDIO_QUEUE) queue.splice(0, queue.length - MAX_AUDIO_QUEUE);
            void pump();
        };

        // A window session's pictures come from the helper: the page sends sound only.
        if (!m.display) return { ...m, micNode, worker: null, sends };
        const display = m.display;
        const worker = new Worker(new URL('./frameWorker.ts', import.meta.url), { type: 'module' });
        const track = display.getVideoTracks()[0];
        const Grab = (window as unknown as { ImageCapture?: GrabFrameCtor }).ImageCapture;
        // Without Chromium's grabber, a video element nobody sees is drawn from.
        let grabber: GrabFrame;
        if (Grab) grabber = new Grab(track);
        else {
            const v = document.createElement('video');
            v.muted = true;
            v.srcObject = display;
            void v.play().catch(() => { });
            grabber = { grabFrame: () => createImageBitmap(v) };
        }
        let busy = false;
        /** The epoch the picture in the worker was grabbed in (one at a time: `busy`). */
        let grabbedIn = 0;
        // A picture the server did not take is not counted as sent: the worker forgets what it
        // sent, so the window goes again on the next beat even if it did not change.
        const unsent = () => worker.postMessage({ type: 'forget' });
        // Pictures go one upload at a time. A picture made while one is on its way waits, and a
        // newer one takes its place: on a slow line the teacher gets the window as it is now, not
        // a queue of what it was.
        let waiting: { jpeg: ArrayBuffer; epoch: number } | null = null;
        /** The upload on its way: one from before a pause is given up when the first picture after it comes. */
        let onItsWay: { epoch: number; stop: () => void } | null = null;
        let uploading = false;
        const upload = async () => {
            if (uploading) return;
            uploading = true;
            while (waiting && flowing.current && !sends.signal.aborted) {
                const pic: { jpeg: ArrayBuffer; epoch: number } = waiting;
                waiting = null;
                // One grabbed before a pause is of a window the learner has moved on from.
                if (pic.epoch !== epoch.current) { unsent(); continue; }
                const one = new AbortController();
                const stop = () => one.abort();
                sends.signal.addEventListener('abort', stop);
                const limit = setTimeout(stop, PICTURE_SEND_MS);
                onItsWay = { epoch: pic.epoch, stop };
                try {
                    const res = await api.liveSend(id, 'frame', pic.jpeg, { epoch: pic.epoch, n: ++frameCount.current, signal: one.signal });
                    if (res.status === 404) { lost(id); break; }
                    // A newer picture waiting is what goes next; forgetting would send the window twice.
                    if (!res.ok && !waiting) unsent();
                } catch {
                    if (!waiting) unsent();
                } finally {
                    onItsWay = null;
                    clearTimeout(limit);
                    sends.signal.removeEventListener('abort', stop);
                }
            }
            uploading = false;
        };
        worker.onmessage = async (e: MessageEvent<{ type: 'beat' | 'ready' | 'jpeg'; buffer?: ArrayBuffer }>) => {
            const msg = e.data;
            if (msg.type === 'ready') { busy = false; return; }
            if (msg.type === 'jpeg' && msg.buffer) {
                if (!flowing.current || grabbedIn !== epoch.current) { unsent(); return; }
                waiting = { jpeg: msg.buffer, epoch: grabbedIn };
                // The server would refuse it anyway; the window as it is now goes in its place.
                if (onItsWay && onItsWay.epoch !== grabbedIn) onItsWay.stop();
                void upload();
                return;
            }
            if (msg.type !== 'beat' || busy || !flowing.current || track.readyState !== 'live') return;
            busy = true;
            grabbedIn = epoch.current;
            try {
                const bitmap = await grabber.grabFrame();
                worker.postMessage({ type: 'frame', bitmap }, [bitmap]);
            } catch { busy = false; }
        };
        worker.postMessage({ type: 'start' });

        // The browser's own Stop sharing: the session pauses (nothing is sent or
        // billed) until a window is shared again.
        track.addEventListener('ended', () => {
            if (media.current?.display !== display) return;
            stopMedia();
            if (idRef.current) void askPause(idRef.current, () => !media.current);
            show('share-stopped');
        });
        return { ...m, micNode, worker, sends };
    }, [askPause, lost, show, stopMedia]);

    /** Share a window and start a session, or go on with the one waiting for a window. In the
     *  desktop app the window is the one picked in the list, and only the microphone is asked for. */
    const start = useCallback(async () => {
        setProblem(null);
        const resuming = phaseRef.current === 'share-stopped' && idRef.current;
        const desktop = resuming ? sessionRef.current?.mode === 'window' : !!statusRef.current?.helper;
        // What the notice on screen said when Start was pressed: this press's render drew it, and
        // nothing that lands during the awaits below changes what the start sends.
        const recordShown = status?.record === 'on';
        const pick = desktop && !resuming ? chosenRef.current : null;
        if (desktop && !resuming && !pick) return;
        const gen = ++startGen.current;
        /** End was pressed or the page left while this start was on its way. */
        const cancelled = () => !alive.current || startGen.current !== gen;
        // Made inside the press: a context made later may not be allowed to play.
        const ctx = new AudioContext({ latencyHint: 'interactive' });
        show('starting');
        held.current = false;
        if (desktop) setOnWindow(true);
        const got = desktop ? await captureMic(ctx) : await capture(ctx);
        const stopTracks = () => { if (got) for (const track of [...(got.display?.getTracks() ?? []), ...got.mic.getTracks()]) track.stop(); };
        if (cancelled()) {
            // The page was left while the picker was open.
            stopTracks();
            void ctx.close().catch(() => { });
            if (alive.current && phaseRef.current === 'starting') await refresh();
            return;
        }
        if (!got) {
            void ctx.close().catch(() => { });
            if (!resuming) setOnWindow(false);
            show(resuming ? 'share-stopped' : 'ready');
            return;
        }
        if (got.display) setStream(got.display);
        const stopped = new Error('the start was cancelled');
        let opened: string | null = null;
        try {
            let id = idRef.current;
            if (!resuming || !id) {
                setLines([]); setSummary(null); lastError.current = null;
                const look = { theme: isDarkTheme(theme) ? 'dark' as const : 'light' as const, accent, dir: i18n.dir() === 'rtl' ? 'rtl' as const : 'ltr' as const };
                const s = await api.liveStart(level, recordShown,pick ? { window: pick, labels: stripLabels(t), look } : undefined);
                opened = id = s.id;
                if (cancelled()) throw stopped;
                idRef.current = id;
                tabSession.set(id);
                void claim(id);
                takeState(s);
            }
            media.current = await wire(got, id);
            if (cancelled()) throw stopped;
            follow(id);
            // Sharing stopped while the microphone was asked for or the engine got ready: the
            // listener came too late to hear it, so the session waits for a window as it would have.
            if (got.display && got.display.getVideoTracks()[0]?.readyState !== 'live') {
                stopMedia();
                void askPause(id, () => !media.current);
                show('share-stopped');
                return;
            }
            // A window session whose window was closed before the reload waits for another, paused.
            if (resuming && desktop && !sessionRef.current?.window) {
                show('paused');
                return;
            }
            // Paused at the spending limit: sharing again, or going on after a reload, is not a yes to
            // spending more. It waits for "Go on", which names the amount.
            if (resuming && sessionRef.current?.why === 'limit') {
                show('paused');
                return;
            }
            if (resuming) {
                const s = await api.liveControl(id, 'resume', { after: newestPause() ?? `${pageMark.current}.0`, seen: lastState.current?.seq });
                if (cancelled()) throw stopped;
                // An answer older than an event already taken (the server paused it since): the
                // event has set the page, and the answer moves nothing.
                if (!takeState(s)) return;
                // Still paused (the window was closed on the way, or a newer Pause holds it): nothing
                // flows, and a session without a window waits for another to be picked.
                if (s.state === 'paused') { show('paused'); return; }
                if (s.state !== 'live') return;
            }
            flowing.current = true;
            show('live');
        } catch (err) {
            if (media.current) stopMedia();
            else {
                stopTracks();
                void ctx.close().catch(() => { });
                setStream(null);
            }
            if (!resuming) setOnWindow(false);
            if (cancelled()) {
                // Left or ended while starting: what this start opened is ended, as leaving or End
                // ends a running one. A session End already finished keeps its summary on screen.
                const gone = idRef.current ?? opened;
                idRef.current = null;
                tabSession.clear();
                releaseLock();
                events.current?.abort();
                if (gone) await api.liveControl(gone, 'end').catch(() => { });
                if (alive.current && phaseRef.current === 'starting') await refresh();
                return;
            }
            // A session opened here and then left without a page would run until the orphan timer.
            if (!resuming && idRef.current) { void api.liveControl(idRef.current, 'end').catch(() => { }); idRef.current = null; tabSession.clear(); releaseLock(); }
            events.current?.abort();
            const reason = (err as { data?: { reason?: string } } | null)?.data?.reason;
            // Another tab started one first: say so, as on opening the page.
            if (!resuming && reason === 'busy') { await refresh(); return; }
            setProblem({ kind: 'server', text: failureText(err, ''), reason });
            // The window was closed while it was picked: the list without it.
            if (reason === 'window-gone') void loadWindowsRef.current();
            if (resuming) await refresh();
            else show('ready');
        }
    }, [accent, askPause, capture, captureMic, claim, follow, i18n, level, refresh, releaseLock, show, status, stopMedia, t, takeState, theme, wire]);

    const pause = useCallback(async () => {
        const id = idRef.current;
        if (!id) return;
        // Held from the press on: nothing is sent or played until Resume, even if the server did
        // not hear the pause (it pauses a quiet session on its own after 10 minutes).
        const press = ++pausePresses.current;
        held.current = true;
        flowing.current = false;
        silence();
        show('paused');
        const s = await askPause(id, () => held.current, newestPause() ?? undefined);
        // A window session's strip and pause key resume it too: once the server holds the pause for the
        // newest press, what it says next is what the page shows. (The paused state, when it comes first,
        // already let go.) An answer the server gave for an older press's pause leaves this one holding.
        if (s && s.mode === 'window' && press === pausePresses.current && pausedStateReleases(s.pausedBy, newestPause())) held.current = false;
    }, [askPause, show, silence]);

    const resume = useCallback(async () => {
        const id = idRef.current;
        const m = media.current;
        if (!id) return;
        held.current = false;
        m?.worker?.postMessage({ type: 'forget' });
        // The microphone's half-gathered batch is from while it was paused.
        micGen.current++;
        m?.micNode.port.postMessage({ gen: micGen.current });
        try {
            const s = await api.liveControl(id, 'resume', { after: newestPause() ?? `${pageMark.current}.0`, seen: lastState.current?.seq });
            // Applied only if nothing changed meanwhile: sharing stopped, Pause pressed again or the
            // session ended each leave the page as they put it.
            if (idRef.current !== id || media.current !== m || held.current) return;
            if (!takeState(s)) return;
            if (s.state === 'live') { flowing.current = !!m; show('live'); }
        } catch (err) {
            if (isGone(err)) lost(id); // otherwise the event stream says what happened
        }
    }, [lost, show, takeState]);

    const end = useCallback(async () => {
        const id = idRef.current;
        // Nothing more is captured, sent or played from the press on; the answer brings the summary.
        // A start still on its way is cancelled, and ends what it opens.
        startGen.current++;
        stopMedia();
        if (!id) return;
        try {
            const s = await api.liveControl(id, 'end');
            finish(id, { liveMs: s.liveMs, notes: s.notes, why: s.why, usd: s.usd ?? 0 });
        } catch { lost(id); }
    }, [finish, lost, stopMedia]);

    const changeLevel = useCallback(async (next: LiveHelpLevel) => {
        setLevel(next);
        const id = idRef.current;
        if (!id) return;
        try {
            const s = await api.liveHelp(id, next);
            if (idRef.current !== id) return;
            // Taken as the state event is: the answer is newer than the event for the same change,
            // which is then refused, so what the state means for the page (paused, a pause to say
            // again) is applied here. Not while starting: nothing is wired yet, and the start puts
            // the page right once it is.
            if (phaseRef.current === 'starting') takeState(s);
            else onEvent({ type: 'state', ...s }, id);
        } catch (err) {
            if (isGone(err)) lost(id); // otherwise the next state event puts it right
        }
    }, [lost, onEvent, takeState]);

    /** The microphone off or on again. Off from the press on, whether or not the server hears it. */
    const mute = useCallback(async (on: boolean) => {
        const id = idRef.current;
        if (!id) return;
        if (!on && mutedRef.current) {
            micGen.current++;
            media.current?.micNode.port.postMessage({ gen: micGen.current });
        }
        const press = ++mutePresses.current;
        muteUnheard.current = false;
        muteWanted.current = on;
        mutedRef.current = on;
        setMuted(on);
        try {
            // Marked as Pause is, so an earlier press that reaches the server after this one is refused there.
            const s = await api.liveMute(id, on, `${pageMark.current}.${press}`, lastState.current?.id === id ? lastState.current.seq : undefined);
            // The answer to an earlier press says nothing of a later one still on its way (Unmute,
            // then Mute): only the latest press's answer is taken.
            if (press !== mutePresses.current) return;
            muteAnswered.current = press;
            muteWanted.current = null;
            answered(s, id);
            // An answer older than a state already taken (Mute here, then Unmute on the strip) is not
            // taken: the press is settled all the same, so the page goes by that state.
            const last = lastState.current;
            if (idRef.current === id && last?.id === id && last.seq > s.seq && last.muted !== mutedRef.current) {
                if (!last.muted) {
                    micGen.current++;
                    media.current?.micNode.port.postMessage({ gen: micGen.current });
                }
                mutedRef.current = last.muted;
                setMuted(last.muted);
            }
        } catch (err) {
            if (isGone(err)) { lost(id); return; }
            // Only the latest press is settled by its failure: an earlier one's says nothing of it.
            if (idRef.current !== id || press !== mutePresses.current) return;
            muteAnswered.current = press;
            // A mute the server did not hear stays on here (`muteWanted` still holds it): the page sends
            // nothing while it does. An unmute it did not hear is undone, as the server still drops the microphone.
            if (on) muteUnheard.current = true;
            else {
                muteWanted.current = null;
                const off = !!sessionRef.current?.muted;
                mutedRef.current = off;
                setMuted(off);
            }
        }
    }, [answered, lost]);

    /** Goes on with another window after the watched one was closed. */
    const chooseWindow = useCallback(async () => {
        const id = idRef.current;
        const pick = chosenRef.current;
        if (!id || !pick) return;
        setProblem(null);
        setSwitching(true);
        try {
            answered(await api.liveWindow(id, pick), id);
        } catch (err) {
            if (isGone(err)) { lost(id); return; }
            const reason = (err as { data?: { reason?: string } } | null)?.data?.reason;
            setProblem({ kind: 'server', text: failureText(err, ''), reason });
            if (reason === 'window-gone') void loadWindows();
        } finally {
            setSwitching(false);
        }
    }, [answered, loadWindows, lost]);

    /** Back to the start panel after a summary. */
    const again = useCallback(() => { setSummary(null); setLines([]); setMarks([]); setOnWindow(false); void refresh(); }, [refresh]);

    // Leaving the page ends the session: the window copy and the microphone go with it.
    useEffect(() => {
        alive.current = true;
        return () => {
            alive.current = false;
            visit.current++;
            startGen.current++;
            const id = idRef.current;
            events.current?.abort();
            stopMedia();
            for (const t of markTimers.current.values()) clearTimeout(t);
            if (id) { void api.liveControl(id, 'end').catch(() => { }); tabSession.clear(); }
            releaseLock();
        };
    }, [releaseLock, stopMedia]);

    return {
        status, phase, problem, session, readAt, linkUp, lines, marks, summary, stream, level, start, pause, resume, end, changeLevel, again, refresh, endElsewhere,
        onWindow, windowList, chosen, choose: setChosen, loadWindows, chooseWindow, switching, muted, mute,
    };
}
