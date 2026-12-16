// What the screen teacher's server routes answer (server/routes/live.js) and
// what its event stream carries (server/live/session.js).

/** How much the teacher speaks up on its own. */
export type LiveHelpLevel = 'ask' | 'stuck' | 'coach';

export interface LiveState {
    id: string;
    /** Numbers every state the session makes, so one that arrives after a newer one is not taken. */
    seq: number;
    state: 'connecting' | 'live' | 'paused' | 'ended';
    /** Why it is paused or ended: `learner`, `idle`, `unheard`, `page-gone`, `labs-off`, `engine`, `engine-error`. */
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
}

export interface LiveStatus {
    labs: 'on' | 'off';
    engine: { kind: 'gemini'; ready: boolean };
    helpLevels: LiveHelpLevel[];
    defaultHelpLevel: LiveHelpLevel;
    session: LiveState | null;
}

/** Positions run from 0 to 1000 across the shared picture, left to right and top to bottom. */
export interface LivePoint { x: number; y: number }
export interface LiveBox { top: number; left: number; bottom: number; right: number }

export interface LiveMark {
    id: string;
    kind: 'point' | 'ring' | 'arrow' | 'label';
    at?: LivePoint;
    box?: LiveBox;
    from?: LivePoint;
    to?: LivePoint;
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
    | { type: 'ended'; summary: { liveMs: number; help: { marks: number; turns: number }; notes: string[]; why: string } };
