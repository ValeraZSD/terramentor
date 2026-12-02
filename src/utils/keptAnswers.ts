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
// not counted twice.
//
// Only answers the server records as they are: a feed card's consume and a
// drill round. Flashcard ratings are not kept: a rating carries the card's
// next state, computed here, and replaying it later could write over a review
// done on the computer meanwhile.
import { useSyncExternalStore } from 'react';
import type { FeedConsumeResult } from '../types';

/** A feed card's save (`api.consumeFeedCard`), as it was sent. */
export interface KeptFeedAnswer {
    kind: 'feed';
    /** The attempt id the first send carried; every resend carries it too. */
    id: string;
    key: string;
    payload: {
        key: string;
        kind: 'lesson' | 'question' | 'recall';
        feedItemId?: number | null;
        nodeId?: number;
        result?: FeedConsumeResult;
        attemptId: string;
        uuid?: string;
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

function read(): KeptAnswer[] {
    if (cache) return cache;
    try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        const list: unknown = raw ? JSON.parse(raw) : [];
        cache = Array.isArray(list) ? list.filter(isKept) : [];
    } catch {
        cache = [];
    }
    return cache;
}

/** Writes the list; false when storage refused it (private mode, full). */
function write(next: KeptAnswer[]): boolean {
    let stored = true;
    try {
        if (next.length) window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
        else window.localStorage.removeItem(STORAGE_KEY);
    } catch {
        stored = false;
    }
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
    const before = read();
    const rest = before.filter(a => a.id !== answer.id);
    if (write([...rest, answer].slice(-MAX_KEPT))) return true;
    // Not stored: nothing on screen may say it was kept.
    cache = before;
    for (const l of listeners) l();
    return false;
}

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
export function keptFeedAnswer(key: string, uuid?: string): KeptFeedAnswer | null {
    return read().find((a): a is KeptFeedAnswer => a.kind === 'feed' && a.key === key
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
