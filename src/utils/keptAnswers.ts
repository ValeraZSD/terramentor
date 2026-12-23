// Answers given while the computer could not be reached, kept on this device
// until it can be.
//
// A phone keeps its page after the computer behind it went to sleep. A feed
// card answered then, or a drill round finished, got no answer to its save,
// and the answer lived only in the card's state: gone with the next remount
// or reload. Here it is written to localStorage with the attempt id its save
// carried, and sent again by itself (the store's `sendKeptAnswers`) when the
// computer answers again and on the next start. The server writes one attempt
// id once (`recordOnce`), so a save that did land and only lost its reply is
// not counted twice. An answer refused because the sign-in ran out is kept the
// same way: the screen that comes up then takes the card away.
//
// Only answers the server records as they are: a feed card's consume and a
// drill round. Flashcard ratings are not kept: a rating carries the card's
// next state, computed here, and replaying it later could write over a review
// done on the computer meanwhile.
import { useSyncExternalStore } from 'react';
import type { FeedConsumeResult } from '../types';
import type { AnswerTiming } from './answerClock';

/** A feed card's save (`api.consumeFeedCard`), as it was sent. */
export interface KeptFeedAnswer {
    kind: 'feed';
    /** The attempt id the first send carried; every resend carries it too. */
    id: string;
    key: string;
    payload: {
        key: string;
        kind: 'lesson' | 'question' | 'recall' | 'reask';
        feedItemId?: number | null;
        nodeId?: number;
        result?: FeedConsumeResult;
        attemptId: string;
        uuid?: string;
        /** The answer clock, read when the answer was given (`utils/answerClock.ts`). */
        timing?: AnswerTiming;
    };
    /** What the card showed after the answer, so a remount shows it again. */
    shown?: unknown;
    /** Sends the server failed (not refused), so far; see `MAX_TRIES`. */
    tries?: number;
}

/** A full drill round (`api.recordDrillResult`), as it was sent. */
export interface KeptDrillRound {
    kind: 'drill';
    id: string;
    nodeId: number;
    score: number;
    total: number;
    drillKey?: string;
    items?: { k: string; c: boolean }[];
    responses?: string[];
    timings?: (AnswerTiming | null)[];
    tries?: number;
}

export type KeptAnswer = KeptFeedAnswer | KeptDrillRound;

const STORAGE_KEY = 'terramentor.keptAnswers';
/** A phone left asleep for a week of study keeps them all; past this the oldest go. */
const MAX_KEPT = 500;
/** A save the server keeps failing (its topic deleted meanwhile, say) is let go after this many sends. */
export const MAX_TRIES = 5;

const listeners = new Set<() => void>();
let cache: KeptAnswer[] | null = null;

function isKept(v: unknown): v is KeptAnswer {
    if (!v || typeof v !== 'object') return false;
    const r = v as Record<string, unknown>;
    if (typeof r.id !== 'string' || !r.id) return false;
    if (r.kind === 'feed') return typeof r.key === 'string' && !!r.payload && typeof r.payload === 'object';
    if (r.kind === 'drill') return Number.isInteger(r.nodeId) && Number.isInteger(r.score) && Number.isInteger(r.total);
    return false;
}

/** What a card shows for its kept answer, only in the shape it is read in. */
function shownOrNothing(a: KeptAnswer): KeptAnswer {
    if (a.kind !== 'feed' || a.shown === undefined) return a;
    const s = a.shown as { correct?: unknown; answer?: unknown } | null;
    if (s && typeof s === 'object' && typeof s.correct === 'boolean' && typeof s.answer === 'string') return a;
    const { shown: _dropped, ...rest } = a;
    return rest;
}

/** Entries of a kind this build does not know (a newer tab kept them): never sent here, never dropped. */
let foreign: unknown[] = [];

function read(): KeptAnswer[] {
    if (cache) return cache;
    try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        const list: unknown = raw ? JSON.parse(raw) : [];
        const all = Array.isArray(list) ? list : [];
        cache = all.filter(isKept).map(shownOrNothing);
        foreign = all.filter(v => !isKept(v) && !!v && typeof v === 'object'
            && typeof (v as { id?: unknown }).id === 'string' && !['feed', 'drill'].includes(String((v as { kind?: unknown }).kind)));
    } catch {
        cache = [];
        foreign = [];
    }
    return cache;
}

/**
 * Writes the list; false when storage refused it (private mode, full). A
 * refused `keeping` write leaves the list as it was; a refused forget still
 * drops the answer here (the server has it; a resend is written once).
 */
function write(next: KeptAnswer[], keeping = false): boolean {
    let stored = true;
    try {
        if (next.length || foreign.length) window.localStorage.setItem(STORAGE_KEY, JSON.stringify([...foreign, ...next]));
        else window.localStorage.removeItem(STORAGE_KEY);
    } catch {
        stored = false;
    }
    // A keep that was not stored changes nothing on screen, not even for a tick.
    if (!stored && keeping) return false;
    cache = next;
    for (const l of listeners) l();
    return stored;
}

// Another tab of the app sent or kept one: read the list again.
if (typeof window !== 'undefined') {
    window.addEventListener('storage', (e) => {
        if (e.key !== STORAGE_KEY && e.key !== null) return;
        cache = null;
        for (const l of listeners) l();
    });
}

/** Every kept answer, oldest first. */
export function keptAnswers(): KeptAnswer[] {
    return read();
}

/**
 * Keep an answer whose save got no answer. The same id again replaces it (and
 * moves it last). False when this device could not store it: the caller says
 * the save failed rather than promising it for later.
 */
export function keepAnswer(answer: KeptAnswer): boolean {
    const rest = read().filter(a => a.id !== answer.id);
    // Not stored: nothing on screen may say it was kept.
    return write([...rest, answer].slice(-MAX_KEPT), true);
}

/** Refused only because nobody is signed in any more: nothing is wrong with the answer. */
export const isSignedOut = (err: unknown): boolean => (err as { data?: { authRequired?: unknown } } | null)?.data?.authRequired === true;

/** Forget an answer: it was saved, or the server refused it for good. */
export function forgetAnswer(id: string): void {
    const list = read();
    if (list.some(a => a.id === id)) write(list.filter(a => a.id !== id));
}

/**
 * The kept save of the feed card `key`, if there is one. A question card's key
 * names a position in its bank, which a report on the computer can shift to
 * another question: with the card's `uuid` given, a kept save of another
 * question is not this card's.
 */
export function keptFeedAnswer(key: string, uuid?: string, from: KeptAnswer[] = read()): KeptFeedAnswer | null {
    return from.find((a): a is KeptFeedAnswer => a.kind === 'feed' && a.key === key
        && (!uuid || !a.payload.uuid || a.payload.uuid === uuid)) ?? null;
}

/** The question uuid a feed card carries, if any (`keptFeedAnswer`). */
export function feedCardUuid(card: unknown): string | undefined {
    const uuid = (card as { question?: { uuid?: unknown } } | null)?.question?.uuid;
    return typeof uuid === 'string' ? uuid : undefined;
}

/** Subscribe to changes of the kept answers; returns the unsubscribe. */
export function onKeptChange(fn: () => void): () => void {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
}

/** The kept save of the feed card `key`, live: null once it was sent. */
export function useKeptFeedAnswer(key: string, uuid?: string): KeptFeedAnswer | null {
    return useSyncExternalStore(onKeptChange, () => keptFeedAnswer(key, uuid), () => null);
}
