// A topic's text, read when the topic is opened.
//
// The course outline carries no topic's Overview, Material or notes: they were
// most of a written course's payload, and it is sent again after every move,
// save and creation step. The topic panel reads a topic's text here instead.
// What was read is kept for the session, so a topic opened before still shows
// its text while the computer cannot be reached, and a save updates the kept
// copy.

import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { fromDevice, sameSource } from '../offline/fromDevice';
import type { NodeText } from '../types';
import { markUnreached } from './serverReach';

const kept = new Map<number, NodeText>();
/** Topics kept at most; the oldest read goes first. */
const KEEP = 300;

function keep(id: number, text: NodeText): void {
    kept.delete(id);
    kept.set(id, text);
    if (kept.size > KEEP) kept.delete(kept.keys().next().value!);
}

/** The text last read or saved for a topic, if any this session. */
export function keptNodeText(id: number): NodeText | undefined {
    return kept.get(id);
}

/** Per topic, the newest read or save: a read that answers after a newer one is not kept. */
const newest = new Map<number, number>();
let tick = 0;

/** Reads out per topic. */
const reading = new Map<number, number>();
/** Text saved, while a read is out, for a topic with no kept copy: what the
 *  read it overtook answers with, written over what it found. */
const savedUnkept = new Map<number, { at: number; fields: Partial<NodeText> }>();

/** A save went through: the kept copy says what was written. A save of other
 *  fields (status, title) changes no text, and leaves every read standing. */
export function rememberNodeText(id: number, written: Partial<NodeText>): void {
    if (written.description === undefined && written.notes === undefined) return;
    newest.set(id, ++tick);
    const was = kept.get(id);
    if (!was) {
        if (!reading.get(id)) return;
        const fields: Partial<NodeText> = { ...savedUnkept.get(id)?.fields };
        if (written.description !== undefined) fields.description = written.description;
        if (written.notes !== undefined) fields.notes = written.notes;
        savedUnkept.set(id, { at: tick, fields });
        return;
    }
    keep(id, sameSource(was, {
        description: written.description ?? was.description,
        notes: written.notes ?? was.notes,
    }));
}

const rereads = new Set<() => void>();

/**
 * The outline was read again from the server: an open topic reads its text
 * again too, as whatever changed the course may have rewritten it.
 */
export function outlineReread(): void {
    for (const reread of rereads) reread();
}

/**
 * Read a topic's text from the server, and keep it. A read a save overtook
 * answers with what was saved, never the older text it found: the kept copy,
 * or, with none kept yet, what it found with the saved fields written over.
 * Nor does the text of a downloaded course replace one the server gave this
 * session (`fromDevice`).
 */
export async function readNodeText(id: number): Promise<NodeText> {
    const mine = ++tick;
    newest.set(id, mine);
    reading.set(id, (reading.get(id) ?? 0) + 1);
    try {
        const read = await api.getNodeText(id);
        const text = sameSource(read, { description: read.description ?? '', notes: read.notes ?? '' });
        const had = kept.get(id);
        if (fromDevice(text) && had && !fromDevice(had)) throw markUnreached(new Error('Only this device has answered'));
        if (newest.get(id) !== mine) {
            const saved = savedUnkept.get(id);
            return kept.get(id) ?? (saved && saved.at > mine ? { ...text, ...saved.fields } : text);
        }
        keep(id, text);
        return text;
    } finally {
        const left = (reading.get(id) ?? 1) - 1;
        if (left > 0) reading.set(id, left);
        else { reading.delete(id); savedUnkept.delete(id); }
    }
}

export type NodeTextState = {
    /** The text to show; null while it is read the first time, or could not be. */
    text: NodeText | null;
    /** The last read failed, and there is no kept copy to show instead. */
    error: unknown;
    /** The last read failed, or this device answered it, and a copy shows: read again when the server is back. */
    stale: boolean;
    /** A read is out. */
    loading: boolean;
    /** Ask again (Try again, or the computer came back). */
    reload: () => Promise<void>;
};

/**
 * The text of the topic `id`, read each time a topic is opened, and again when
 * the outline is read again (outlineReread). Nothing shows until this open's
 * read answers, so an editor never opens on text the server has since
 * replaced (a draft typed there would be reset when the fresh text arrived),
 * nor empty over text that is there. When the read fails the kept copy shows,
 * and with none kept, the failure: the outline's `has_text` can be older than
 * the text, so it never stands in for a read. A re-read keeps what is on
 * screen until it answers.
 */
export function useNodeText(id: number | null): NodeTextState {
    const [state, setState] = useState<{ id: number | null; text: NodeText | null; error: unknown; stale: boolean; loading: boolean }>(
        () => ({ id, text: null, error: null, stale: false, loading: id != null }),
    );
    const asked = useRef(0);

    const load = useCallback(async (nodeId: number) => {
        const seq = ++asked.current;
        setState(s => ({ id: nodeId, text: s.id === nodeId ? s.text : null, error: null, stale: s.id === nodeId && s.stale, loading: true }));
        try {
            const text = await readNodeText(nodeId);
            if (seq === asked.current) setState({ id: nodeId, text, error: null, stale: fromDevice(text), loading: false });
        } catch (e) {
            if (seq !== asked.current) return;
            // The kept copy, else what this open already shows (an editor with
            // a draft stays open even if the copy left the keep).
            setState(s => {
                const fallback = kept.get(nodeId) ?? (s.id === nodeId ? s.text : null);
                return { id: nodeId, text: fallback, error: fallback ? null : e, stale: !!fallback, loading: false };
            });
        }
    }, []);

    useEffect(() => {
        if (id == null) { asked.current++; setState({ id: null, text: null, error: null, stale: false, loading: false }); return; }
        void load(id);
        const reread = () => { void load(id); };
        rereads.add(reread);
        return () => { rereads.delete(reread); };
    }, [id, load]);

    const reload = useCallback(async () => { if (id != null) await load(id); }, [id, load]);
    // Until the effect above has run for a new id, the last topic's text must
    // not show under the new one's title.
    if (state.id !== id) return { text: null, error: null, stale: false, loading: id != null, reload };
    return { text: state.text, error: state.error, stale: state.stale, loading: state.loading, reload };
}
