// The screen teacher's page side: the browser's share picker and microphone,
// the frames and audio sent to the server, the teacher's voice played back,
// and the session's events turned into what the page shows.
//
// Everything that costs money or leaves the computer runs on the server
// (server/routes/live.js); the page only captures and plays.
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api';
import { fromPcm16Base64, shareProblem, toPcm16 } from '../../utils/liveCapture';
import type { LiveEvent, LiveHelpLevel, LiveMark, LiveState, LiveStatus } from './liveTypes';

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
export interface LiveSummary { liveMs: number; notes: string[]; why: string; error: string | null }

/** The teacher speaks 24 kHz. */
const VOICE_RATE = 24000;
const MAX_LINES = 60;
/** A page that cannot reach its session's events for this long stops waiting: the server ends a
 *  session no page has open after 30 seconds, and checks every 5. */
const GIVE_UP_MS = 35_000;
/** Microphone audio waiting to be sent, in 100 ms chunks: past two seconds behind, the oldest goes. */
const MAX_AUDIO_QUEUE = 20;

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
    display: MediaStream;
    mic: MediaStream;
    ctx: AudioContext;
    micNode: AudioWorkletNode;
    worker: Worker;
}

export function useLiveTeacher() {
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

    const media = useRef<Media | null>(null);
    const idRef = useRef<string | null>(null);
    /** Audio and frames go to the server only while this is true (live, not paused). */
    const flowing = useRef(false);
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
    const sessionRef = useRef<LiveState | null>(null);
    sessionRef.current = session;
    const readAtRef = useRef(0);
    readAtRef.current = readAt;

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
        m.worker.postMessage({ type: 'stop' });
        m.worker.terminate();
        try { m.micNode.port.onmessage = null; m.micNode.disconnect(); } catch { /* gone */ }
        for (const t of [...m.display.getTracks(), ...m.mic.getTracks()]) t.stop();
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
        setSummary({ ...s, error: lastError.current });
        setPhase('ended');
    }, [closeLines, dropMark, releaseLock, stopMedia]);

    /** The page cannot reach its session any more (asleep, offline, the server restarted): the server
     *  has ended it or will, so the page ends it too, and asks the server once more in case it can. */
    const lost = useCallback((id: string) => {
        if (idRef.current !== id) return;
        void api.liveControl(id, 'end').catch(() => { });
        const s = sessionRef.current;
        const sinceRead = phaseRef.current === 'live' ? Date.now() - readAtRef.current : 0;
        finish(id, { liveMs: (s?.liveMs ?? 0) + sinceRead, notes: s?.notes ?? [], why: 'page-gone' });
    }, [finish]);

    const onEvent = useCallback((e: LiveEvent, id: string) => {
        switch (e.type) {
            case 'state': {
                const { type: _type, ...s } = e;
                setSession(s);
                setReadAt(Date.now());
                setLevel(s.helpLevel);
                if (s.state === 'live') { flowing.current = !!media.current; setLinkUp(s.link !== false); if (phaseRef.current !== 'share-stopped') setPhase('live'); }
                else if (s.state === 'paused') { flowing.current = false; if (phaseRef.current !== 'share-stopped') setPhase('paused'); }
                return;
            }
            case 'link': setLinkUp(e.up); return;
            case 'audio': play(e.data); return;
            case 'interrupted': silence(); closeLines(); return;
            case 'turn': closeLines(); return;
            case 'said': say('teacher', e.text); return;
            case 'heard': say('learner', e.text); return;
            case 'mark': addMark(e.mark); return;
            case 'clear': dropMark(e.id); return;
            case 'note': setSession(prev => (prev ? { ...prev, notes: [...prev.notes, e.text] } : prev)); return;
            case 'error': lastError.current = e.kind; return;
            case 'ended':
                finish(id, { liveMs: e.summary.liveMs, notes: e.summary.notes, why: e.summary.why });
                return;
        }
    }, [addMark, closeLines, dropMark, finish, play, say, silence]);

    /** Follows the session's events. A dropped stream is picked up again while the session runs;
     *  the server saying it is gone, or no stream for GIVE_UP_MS, ends it here too. */
    const follow = useCallback((id: string) => {
        events.current?.abort();
        const ctrl = new AbortController();
        events.current = ctrl;
        void (async () => {
            let downSince = Date.now();
            while (!ctrl.signal.aborted && idRef.current === id) {
                let opened = false;
                try {
                    for await (const e of api.liveEvents(id, ctrl.signal, () => { opened = true; })) onEvent(e, id);
                } catch (err) {
                    if (isGone(err) && !ctrl.signal.aborted) { lost(id); return; }
                }
                if (ctrl.signal.aborted || idRef.current !== id) return;
                if (opened) downSince = Date.now();
                else if (Date.now() - downSince > GIVE_UP_MS) { lost(id); return; }
                await new Promise(r => setTimeout(r, 1000));
            }
        })();
    }, [lost, onEvent]);

    const refresh = useCallback(async () => {
        try {
            const s = await api.liveStatus();
            setStatus(s);
            const running = s.session && s.session.state !== 'ended' ? s.session : null;
            const ours = running && tabSession.get() === running.id && await claim(running.id);
            const mine = ours ? running : null;
            setLevel(mine?.helpLevel ?? s.defaultHelpLevel);
            if (mine) {
                // This tab's session, left running by a reload: it waits,
                // paused, for a window, and this page keeps it from being
                // ended as abandoned.
                idRef.current = mine.id;
                setSession(mine);
                setReadAt(Date.now());
                setPhase('share-stopped');
                follow(mine.id);
                if (mine.state === 'live') void api.liveControl(mine.id, 'pause').catch(() => { });
            } else if (running) {
                // Another tab's or window's: left alone (adopting it would pause it under that tab).
                setPhase('elsewhere');
            } else {
                tabSession.clear();
                releaseLock();
                if (s.labs !== 'on') setPhase('off');
                else if (!s.engine.ready) setPhase('no-key');
                else setPhase('ready');
            }
        } catch {
            setPhase('unreached');
        }
    }, [claim, follow, releaseLock]);

    /** Ends the session another tab or window runs, so one can start here. */
    const endElsewhere = useCallback(async () => {
        const id = status?.session?.id;
        if (id) await api.liveControl(id, 'end').catch(() => { });
        await refresh();
    }, [refresh, status]);

    useEffect(() => { void refresh(); }, [refresh]);

    /** Picks a window and the microphone. Null (with the problem shown) when either is refused. */
    const capture = useCallback(async (ctx: AudioContext): Promise<Omit<Media, 'worker' | 'micNode'> | null> => {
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
        let mic: MediaStream;
        try {
            mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
        } catch {
            for (const t of display.getTracks()) t.stop();
            setProblem({ kind: 'mic' });
            return null;
        }
        return { display, mic, ctx };
    }, []);

    /** Starts sending: the microphone through its worklet, frames through the worker. */
    const wire = useCallback(async (m: Omit<Media, 'worker' | 'micNode'>, id: string): Promise<Media> => {
        await m.ctx.audioWorklet.addModule('/live-mic-worklet.js');
        const micNode = new AudioWorkletNode(m.ctx, 'live-mic');
        const mute = m.ctx.createGain();
        mute.gain.value = 0;
        m.ctx.createMediaStreamSource(m.mic).connect(micNode);
        // A node nothing listens to is never run: it plays into a silent gain.
        micNode.connect(mute).connect(m.ctx.destination);
        // Audio goes in order, one chunk at a time; a chunk lost on the way is not sent again.
        const queue: ArrayBuffer[] = [];
        let sending = false;
        const pump = async () => {
            if (sending) return;
            sending = true;
            while (queue.length && flowing.current) {
                const chunk = queue.shift()!;
                try {
                    const res = await api.liveSend(id, 'audio', chunk);
                    if (res.status === 404) { lost(id); break; }
                } catch { /* the next chunk is newer */ }
            }
            sending = false;
        };
        micNode.port.onmessage = (e: MessageEvent<Float32Array>) => {
            if (!flowing.current) { queue.length = 0; return; }
            queue.push(toPcm16(e.data, m.ctx.sampleRate).buffer as ArrayBuffer);
            if (queue.length > MAX_AUDIO_QUEUE) queue.splice(0, queue.length - MAX_AUDIO_QUEUE);
            void pump();
        };

        const worker = new Worker(new URL('./frameWorker.ts', import.meta.url), { type: 'module' });
        const track = m.display.getVideoTracks()[0];
        const Grab = (window as unknown as { ImageCapture?: GrabFrameCtor }).ImageCapture;
        // Without Chromium's grabber, a video element nobody sees is drawn from.
        let grabber: GrabFrame;
        if (Grab) grabber = new Grab(track);
        else {
            const v = document.createElement('video');
            v.muted = true;
            v.srcObject = m.display;
            void v.play().catch(() => { });
            grabber = { grabFrame: () => createImageBitmap(v) };
        }
        let busy = false;
        worker.onmessage = async (e: MessageEvent<{ type: 'beat' | 'ready' | 'jpeg'; buffer?: ArrayBuffer }>) => {
            const msg = e.data;
            if (msg.type === 'ready') { busy = false; return; }
            if (msg.type === 'jpeg' && msg.buffer) {
                // A picture the server did not take is not counted as sent: the worker forgets
                // what it sent, so the window goes again on the next beat even if it did not change.
                const unsent = () => worker.postMessage({ type: 'forget' });
                if (!flowing.current) { unsent(); return; }
                void api.liveSend(id, 'frame', msg.buffer).then(
                    (res) => { if (res.status === 404) lost(id); else if (!res.ok) unsent(); },
                    unsent,
                );
                return;
            }
            if (msg.type !== 'beat' || busy || !flowing.current || track.readyState !== 'live') return;
            busy = true;
            try {
                const bitmap = await grabber.grabFrame();
                worker.postMessage({ type: 'frame', bitmap }, [bitmap]);
            } catch { busy = false; }
        };
        worker.postMessage({ type: 'start' });

        // The browser's own Stop sharing: the session pauses (nothing is sent or
        // billed) until a window is shared again.
        track.addEventListener('ended', () => {
            if (media.current?.display !== m.display) return;
            stopMedia();
            if (idRef.current) void api.liveControl(idRef.current, 'pause').catch(() => { });
            setPhase('share-stopped');
        });
        return { ...m, micNode, worker };
    }, [lost, stopMedia]);

    /** Share a window and start a session, or go on with the one waiting for a window. */
    const start = useCallback(async () => {
        setProblem(null);
        // Made inside the press: a context made later may not be allowed to play.
        const ctx = new AudioContext({ latencyHint: 'interactive' });
        const resuming = phaseRef.current === 'share-stopped' && idRef.current;
        setPhase('starting');
        const got = await capture(ctx);
        if (!alive.current) {
            // The page was left while the picker was open.
            if (got) for (const t of [...got.display.getTracks(), ...got.mic.getTracks()]) t.stop();
            void ctx.close().catch(() => { });
            return;
        }
        if (!got) {
            void ctx.close().catch(() => { });
            setPhase(resuming ? 'share-stopped' : 'ready');
            return;
        }
        setStream(got.display);
        const left = new Error('the page was left');
        let opened: string | null = null;
        try {
            let id = idRef.current;
            if (!resuming || !id) {
                setLines([]); setSummary(null); lastError.current = null;
                const s = await api.liveStart(level);
                opened = id = s.id;
                if (!alive.current) throw left;
                idRef.current = id;
                tabSession.set(id);
                void claim(id);
                setSession(s);
                setReadAt(Date.now());
            }
            media.current = await wire(got, id);
            if (!alive.current) throw left;
            follow(id);
            if (resuming) {
                const s = await api.liveControl(id, 'resume');
                setSession(s);
                setReadAt(Date.now());
            }
            flowing.current = true;
            setPhase('live');
        } catch (err) {
            if (media.current) stopMedia();
            else {
                for (const t of [...got.display.getTracks(), ...got.mic.getTracks()]) t.stop();
                void ctx.close().catch(() => { });
                setStream(null);
            }
            if (!alive.current) {
                // Left while starting: what this start opened is ended, as leaving ends a running one.
                const gone = idRef.current ?? opened;
                if (gone) void api.liveControl(gone, 'end').catch(() => { });
                idRef.current = null;
                tabSession.clear();
                releaseLock();
                events.current?.abort();
                return;
            }
            // A session opened here and then left without a page would run until the orphan timer.
            if (!resuming && idRef.current) { void api.liveControl(idRef.current, 'end').catch(() => { }); idRef.current = null; tabSession.clear(); releaseLock(); }
            events.current?.abort();
            const reason = (err as { data?: { reason?: string } } | null)?.data?.reason;
            // Another tab started one first: say so, as on opening the page.
            if (!resuming && reason === 'busy') { await refresh(); return; }
            setProblem({ kind: 'server', text: err instanceof Error ? err.message : '', reason });
            if (resuming) await refresh();
            else setPhase('ready');
        }
    }, [capture, claim, follow, level, refresh, releaseLock, stopMedia, wire]);

    const pause = useCallback(async () => {
        const id = idRef.current;
        if (!id) return;
        flowing.current = false;
        silence();
        try { setSession(await api.liveControl(id, 'pause')); setReadAt(Date.now()); setPhase('paused'); } catch (err) {
            if (isGone(err)) lost(id); else flowing.current = true;
        }
    }, [lost, silence]);

    const resume = useCallback(async () => {
        const id = idRef.current;
        if (!id) return;
        media.current?.worker.postMessage({ type: 'forget' });
        try { setSession(await api.liveControl(id, 'resume')); setReadAt(Date.now()); flowing.current = true; setPhase('live'); } catch (err) {
            if (isGone(err)) lost(id); // otherwise the event stream says what happened
        }
    }, [lost]);

    const end = useCallback(async () => {
        const id = idRef.current;
        if (!id) { stopMedia(); return; }
        try {
            const s = await api.liveControl(id, 'end');
            finish(id, { liveMs: s.liveMs, notes: s.notes, why: s.why });
        } catch { lost(id); }
    }, [finish, lost, stopMedia]);

    const changeLevel = useCallback(async (next: LiveHelpLevel) => {
        setLevel(next);
        const id = idRef.current;
        if (!id) return;
        try { setSession(await api.liveHelp(id, next)); } catch (err) {
            if (isGone(err)) lost(id); // otherwise the next state event puts it right
        }
    }, [lost]);

    /** Back to the start panel after a summary. */
    const again = useCallback(() => { setSummary(null); setLines([]); setMarks([]); void refresh(); }, [refresh]);

    // Leaving the page ends the session: the window copy and the microphone go with it.
    useEffect(() => {
        alive.current = true;
        return () => {
            alive.current = false;
            const id = idRef.current;
            events.current?.abort();
            stopMedia();
            for (const t of markTimers.current.values()) clearTimeout(t);
            if (id) { void api.liveControl(id, 'end').catch(() => { }); tabSession.clear(); }
            releaseLock();
        };
    }, [releaseLock, stopMedia]);

    return { status, phase, problem, session, readAt, linkUp, lines, marks, summary, stream, level, start, pause, resume, end, changeLevel, again, refresh, endElsewhere };
}
