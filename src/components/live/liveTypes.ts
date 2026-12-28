// What the screen teacher's server routes answer (server/routes/live.js) and
// what its event stream carries (server/live/session.js).

/** How much the teacher speaks up on its own. */
export type LiveHelpLevel = 'ask' | 'stuck' | 'coach';

export interface LiveState {
    id: string;
    /** Numbers every state the session makes, so one that arrives after a newer one is not taken. */
    seq: number;
    state: 'connecting' | 'live' | 'paused' | 'ended';
    /** Why it is paused or ended: `learner`, `idle`, `unheard`, `page-gone`, `labs-off`, `engine`, `engine-error`;
     *  in window mode also `key` or `strip` (pressed there), `window-gone` and `helper-gone`;
     *  `limit` (paused at the spending limit), `teacher` (the teacher ended it after a goodbye);
     *  `shutdown` when the server stops (the page gets `ended` with no line of its own for it). */
    why: string;
    /** Counts the pauses (and resumes while live); audio and pictures name the one they were
     *  captured in, and the server refuses any from before the newest. */
    epoch: number;
    helpLevel: LiveHelpLevel;
    liveMs: number;
    /** Whether the engine link is up as this state is sent (down while it reconnects). */
    link?: boolean;
    help: { marks: number; turns: number };
    notes: string[];
    /** `window`: the desktop helper watches a window and marks it; `page`: the page shares and shows a copy. */
    mode: 'window' | 'page';
    /** The window being watched, and the pause key while the helper holds it; null while one closed waits for another. */
    window: LiveWindowWatched | null;
    /** The microphone reaches nobody (the page sends nothing meanwhile). */
    muted: boolean;
    /** The page's mark for the Pause press that paused it; null when the strip, the key or the server did. */
    pausedBy?: string | null;
    /** A password field has the focus in the watched window: no pictures go. */
    held: boolean;
    /** What the session has cost on the learner's key so far, in USD at Google's list prices
     *  (server/live/price.js); it moves once a turn. */
    usd: number;
    /** What it may cost before it pauses, and how much more Resume allows there, in USD. */
    limitUsd?: number;
    moreUsd?: number;
}

/** One ended session, as listed under Labs (server/live/history.js). */
export interface LivePastSession {
    id: number;
    /** `talk`: a spoken talk about a topic, not the screen teacher. */
    mode: 'window' | 'page' | 'talk';
    startedAt: string;
    endedAt: string;
    liveMs: number;
    helpLevel: LiveHelpLevel | null;
    usd: number;
    replies: number;
    spoke: number;
    marks: number;
    why: string | null;
    /** Whether a record of what was said and shown is kept (server/live/record.js). */
    recorded: boolean;
}

/** One thing a kept record holds; `t` is milliseconds from the session's start. */
export type LiveRecordEntry =
    | { t: number; kind: 'you' | 'teacher' | 'note'; text: string }
    | { t: number; kind: 'picture'; n: number }
    /** `n`: the picture it was placed on, when that was kept. */
    | { t: number; kind: 'mark'; mark: LiveMark; n?: number }
    | { t: number; kind: 'clear'; id: string | null }
    | { t: number; kind: 'look'; box: LiveBox }
    | { t: number; kind: 'missed'; what: string }
    | { t: number; kind: 'cut' }
    | { t: number; kind: 'state'; state?: 'paused' | 'live' | 'ended'; why?: string; level?: LiveHelpLevel };

export interface LiveRecord { version: number; entries: LiveRecordEntry[] }

export interface LiveHistory {
    /** The day the prices used were read. */
    pricedAt: string;
    /** This server refuses a write to the Labs switch, so Settings does not offer it. */
    switchRefused: boolean;
    /** The same for "Keep a record of each session". */
    recordRefused: boolean;
    sessions: LivePastSession[];
}

export interface LiveWindowWatched { app: string; title: string; key: string | null }

/** A window the desktop helper could watch: its handle, title, program and icon (a base64 PNG). */
export interface LiveWindow { id: string; title: string; app: string; icon: string | null }

export interface LiveStatus {
    labs: 'on' | 'off';
    /** Whether an ended session leaves a record on this computer. */
    record: 'on' | 'off';
    engine: { kind: 'gemini'; ready: boolean };
    /** The desktop app on Windows can watch a window itself: the page offers its window list, not the browser's picker. */
    helper: boolean;
    helpLevels: LiveHelpLevel[];
    defaultHelpLevel: LiveHelpLevel;
    session: LiveState | null;
}

/** Positions run from 0 to 1000 across the shared picture, left to right and top to bottom. */
export interface LivePoint { x: number; y: number }
export interface LiveBox { top: number; left: number; bottom: number; right: number }

export interface LiveMark {
    id: string;
    kind: 'point' | 'ring' | 'arrow' | 'label' | 'sketch';
    at?: LivePoint;
    box?: LiveBox;
    from?: LivePoint;
    to?: LivePoint;
    /** A sketch's lines, each x, y, x, y... */
    strokes?: number[][];
    text?: string;
    why?: string;
    seconds: number;
}

export type LiveEvent =
    | ({ type: 'state' } & LiveState)
    | { type: 'link'; up: boolean }
    | { type: 'audio'; data: string }
    | { type: 'turn' }
    | { type: 'interrupted' }
    | { type: 'said'; text: string }
    | { type: 'heard'; text: string }
    | { type: 'mark'; mark: LiveMark }
    | { type: 'clear'; id: string | null }
    | { type: 'note'; text: string }
    | { type: 'error'; kind: string; message: string }
    | { type: 'ended'; summary: { liveMs: number; help: { marks: number; turns: number }; notes: string[]; why: string; usd: number } };
