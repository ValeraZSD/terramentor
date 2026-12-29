// What the talk routes answer (server/routes/talk.js) and what a talk's event
// stream carries (server/talk/session.js).

export interface TalkSessionState {
    id: string;
    /** Numbers every state the talk makes, so one that arrives after a newer one is not taken. */
    seq: number;
    state: 'connecting' | 'live' | 'paused' | 'ended';
    /** Why it is paused (`learner`, `quiet`, `limit`) or ended (`learner`, `tutor` after a goodbye, `page-gone`, `elsewhere`, `labs-off`, `engine`, `engine-error`, `shutdown`). */
    why: string;
    /** Counts the pauses; sound names the one it was captured in, and the server refuses any from before the newest. */
    epoch: number;
    liveMs: number;
    /** Whether the engine link is up (down while it reconnects). */
    link: boolean;
    /** What the talk has cost on the learner's key so far and where it pauses, in USD at list prices. */
    usd: number;
    limitUsd: number;
    /** What going on past the limit allows, in USD. */
    moreUsd: number;
    /** Turns the library has not taken yet; the server keeps trying. */
    unsaved: number;
    /** The number of the last turn that ended before this was said. */
    turns: number;
    /** The stored answers that hold a change the tutor prepared, oldest first. */
    prepared?: PreparedBox[];
}

/** A stored answer of a talk (`id`, in conversation `in`) with `n` changes that wait for the learner's press. */
export interface PreparedBox { id: number; in: number; n: number }

/** A turn the library has not taken. */
export interface TalkUnsaved { n: number; role: 'user' | 'assistant'; text: string; cut: boolean; typed?: boolean; /** How many prepared changes stand with it. */ changes?: number }

export interface TalkShown extends TalkSessionState {
    nodeId: number; title: string; conversationId: number | null;
    /** End's answer: the turns that could not be saved. */
    lost?: TalkUnsaved[];
}

export interface TalkStatus {
    on: boolean;
    /** The switch cannot be turned on here (a hosted library). */
    refused: boolean;
    /** A Gemini key is saved. */
    ready: boolean;
    model: string;
    limitUsd: number;
    /** A talk runs, here or on another page or device. Which one is told only to the page that started it. */
    running: boolean;
}

export type TalkEvent =
    | ({ type: 'state'; conversationId?: number | null } & TalkSessionState)
    /** The words as they stand, told to a page that starts listening: it may have missed some. */
    | { type: 'words'; unsaved: TalkUnsaved[]; heard: string; said: string; next: string; held?: boolean }
    /** `at`: how much of the tutor's voice was sent before this, in ms; the page says by it how far it has played. */
    | { type: 'audio'; data: string; at: number }
    /** Comes ahead of the voice: `at` is its place in it. */
    | { type: 'said'; text: string; at: number }
    /** Of the words of this answer only the first `length` characters stand: the rest was written down and never said. */
    | { type: 'unsaid'; length: number }
    /** Somebody is heard over the tutor: the voice stands still, until `go-on` (it was no turn) or `interrupted`. */
    | { type: 'hold' } | { type: 'go-on' }
    /** `next`: said over the tutor, so it opens the next turn. `half`: it stops in the middle of a sentence, so the tutor waits. */
    | { type: 'heard'; text: string; next?: boolean; half?: boolean }
    /** A finished turn, as it was stored. `unsaved`: it could not be yet, and comes again under the same `n` once it is.
     *  `prepared`: it holds changes that wait for the learner's press, and these are all so far; such a turn may have no words. */
    | { type: 'kept'; n: number; unsaved?: boolean; role: 'user' | 'assistant'; text: string; cut: boolean; typed?: boolean; id?: number; conversationId?: number; content?: string; prepared?: PreparedBox[]; /** Prepared changes that were not saved with it. */ changes?: number }
    /** The learner's words still waiting for their turn to end, after one ended. */
    | { type: 'open'; heard: string }
    | { type: 'turn' } | { type: 'interrupted' }
    /** `tool`: the look-up of the typed assistant it runs; without one it searches the files of the course. */
    | { type: 'searching'; query: string; tool?: string }
    | { type: 'searched'; query: string; found: number | null }
    | { type: 'error'; kind: string }
    | { type: 'ended'; summary: { liveMs: number; why: string; usd: number; unsaved: number } };
