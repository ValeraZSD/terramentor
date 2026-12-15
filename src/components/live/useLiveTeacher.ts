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
    | 'ready'          // nothing running: pick a window to start
    | 'starting'       // the picker, the microphone, the engine getting ready
    | 'live' | 'paused'
    | 'share-stopped'  // the session waits for a window (sharing stopped, or the page was reloaded)
    | 'ended';

/** Why the last try to start did not: shown on the start panel, then cleared. */
export type LiveProblem =
    | { kind: 'screen' } | { kind: 'unknown' } | { kind: 'mic' } | { kind: 'no-share' }
    | { kind: 'server'; text: string } | null;

export interface LiveLine { who: 'teacher' | 'learner'; text: string; open: boolean }
export interface LiveSummary { liveMs: number; marks: number; notes: string[]; why: string; error: string | null }

/** The teacher speaks 24 kHz. */
const VOICE_RATE = 24000;
const MAX_LINES = 60;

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
    const playhead = useRef(0);
    const voices = useRef(new Set<AudioBufferSourceNode>());
    const markTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
    const lastError = useRef<string | null>(null);
    const phaseRef = useRef<LivePhase>('loading');
    phaseRef.current = phase;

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

    const onEvent = useCallback((e: LiveEvent) => {
        switch (e.type) {
            case 'state': {
                const { type: _type, ...s } = e;
                setSession(s);
                setReadAt(Date.now());
                setLevel(s.helpLevel);
                if (s.state === 'live') { flowing.current = !!media.current; setLinkUp(true); if (phaseRef.current !== 'share-stopped') setPhase('live'); }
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
                events.current?.abort();
                stopMedia();
                dropMark(null);
                closeLines();
                idRef.current = null;
                setSummary({ liveMs: e.summary.liveMs, marks: e.summary.help.marks, notes: e.summary.notes, why: e.summary.why, error: lastError.current });
                setPhase('ended');
                return;
        }
    }, [addMark, closeLines, dropMark, play, say, silence, stopMedia]);

    /** Follows the session's events; a dropped stream is picked up again while the session runs. */
    const follow = useCallback((id: string) => {
        events.current?.abort();
        const ctrl = new AbortController();
        events.current = ctrl;
        void (async () => {
            for (let tries = 0; tries < 5 && !ctrl.signal.aborted && idRef.current === id; tries++) {
                try {
                    for await (const e of api.liveEvents(id, ctrl.signal)) { tries = 0; onEvent(e); }
                } catch { /* reconnect below */ }
                if (ctrl.signal.aborted || idRef.current !== id) return;
                await new Promise(r => setTimeout(r, 1000));
            }
        })();
    }, [onEvent]);

    const refresh = useCallback(async () => {
        try {
            const s = await api.liveStatus();
            setStatus(s);
            setLevel(s.session?.helpLevel ?? s.defaultHelpLevel);
            if (s.session && s.session.state !== 'ended') {
                // A session left running (this page was reloaded): it waits,
                // paused, for a window, and this page keeps it from being
                // ended as abandoned.
                idRef.current = s.session.id;
                setSession(s.session);
                setReadAt(Date.now());
                setPhase('share-stopped');
                follow(s.session.id);
                if (s.session.state === 'live') void api.liveControl(s.session.id, 'pause').catch(() => { });
            } else if (s.labs !== 'on') setPhase('off');
            else if (!s.engine.ready) setPhase('no-key');
            else setPhase('ready');
        } catch {
            setPhase('unreached');
        }
    }, [follow]);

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
        micNode.port.onmessage = (e: MessageEvent<Float32Array>) => {
            if (!flowing.current) return;
            const pcm = toPcm16(e.data, m.ctx.sampleRate);
            void api.liveSend(id, 'audio', pcm.buffer as ArrayBuffer).catch(() => { });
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
                if (flowing.current) void api.liveSend(id, 'frame', msg.buffer).catch(() => { });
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
    }, [stopMedia]);

    /** Share a window and start a session, or go on with the one waiting for a window. */
    const start = useCallback(async () => {
        setProblem(null);
        // Made inside the press: a context made later may not be allowed to play.
        const ctx = new AudioContext({ latencyHint: 'interactive' });
        const resuming = phaseRef.current === 'share-stopped' && idRef.current;
        setPhase('starting');
        const got = await capture(ctx);
        if (!got) {
            void ctx.close().catch(() => { });
            setPhase(resuming ? 'share-stopped' : 'ready');
            return;
        }
        setStream(got.display);
        try {
            let id = idRef.current;
            if (!resuming || !id) {
                setLines([]); setSummary(null); lastError.current = null;
                const s = await api.liveStart(level);
                id = s.id;
                idRef.current = id;
                setSession(s);
                setReadAt(Date.now());
            }
            media.current = await wire(got, id);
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
            // A session opened here and then left without a page would run until the orphan timer.
            if (!resuming && idRef.current) { void api.liveControl(idRef.current, 'end').catch(() => { }); idRef.current = null; }
            events.current?.abort();
            setProblem({ kind: 'server', text: err instanceof Error ? err.message : '' });
            if (resuming) await refresh();
            else setPhase('ready');
        }
    }, [capture, follow, level, refresh, stopMedia, wire]);

    const pause = useCallback(async () => {
        const id = idRef.current;
        if (!id) return;
        flowing.current = false;
        silence();
        try { setSession(await api.liveControl(id, 'pause')); setReadAt(Date.now()); setPhase('paused'); } catch { flowing.current = true; }
    }, [silence]);

    const resume = useCallback(async () => {
        const id = idRef.current;
        if (!id) return;
        media.current?.worker.postMessage({ type: 'forget' });
        try { setSession(await api.liveControl(id, 'resume')); setReadAt(Date.now()); flowing.current = true; setPhase('live'); } catch { /* the event stream says what happened */ }
    }, []);

    const end = useCallback(async () => {
        const id = idRef.current;
        if (!id) { stopMedia(); return; }
        try { await api.liveControl(id, 'end'); } catch { /* the stream or the orphan timer ends it */ }
    }, [stopMedia]);

    const changeLevel = useCallback(async (next: LiveHelpLevel) => {
        setLevel(next);
        const id = idRef.current;
        if (!id) return;
        try { setSession(await api.liveHelp(id, next)); } catch { /* the next state event puts it right */ }
    }, []);

    /** Back to the start panel after a summary. */
    const again = useCallback(() => { setSummary(null); setLines([]); setMarks([]); void refresh(); }, [refresh]);

    // Leaving the page ends the session: the window copy and the microphone go with it.
    useEffect(() => () => {
        const id = idRef.current;
        events.current?.abort();
        stopMedia();
        for (const t of markTimers.current.values()) clearTimeout(t);
        if (id) void api.liveControl(id, 'end').catch(() => { });
    }, [stopMedia]);

    return { status, phase, problem, session, readAt, linkUp, lines, marks, summary, stream, level, start, pause, resume, end, changeLevel, again, refresh };
}
