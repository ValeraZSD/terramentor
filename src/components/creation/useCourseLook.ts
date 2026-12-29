// src/components/creation/useCourseLook.ts — a new course's icon and colour, and
// the app's own choice of them.
//
// Once the learner has left the title, a model is asked which of the app's
// icons and free colours suit it (server/courseLook.js), and the tile in the
// Name field changes with a glow. Only while the learner has chosen neither:
// one press in the picker and the look is theirs, whatever the title becomes.
// An answer that comes while the picker is open waits for it to close.
//
// A deck brought in (AnkiImportModal) or made from a list (WordListModal) has
// the same tile in its Name field, and asks the same way.
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type CourseLook } from '../../api';

interface Asked { subject: string; stop: AbortController; answer: Promise<CourseLook | null>; used: boolean }

export function useCourseLook({ start, chosen, pickedFor, subject, shown, settled }: {
    start: CourseLook;
    /** The look came with the form and is the learner's own. */
    chosen: boolean;
    /** The title the app picked `start` for, when it did: not asked about again. */
    pickedFor?: string;
    /** What the course is about: its title, or its first file's. */
    subject: string;
    /** The title and its tile are on screen: an answer waits until they are. */
    shown: boolean;
    /** The title is not being typed. */
    settled: boolean;
}) {
    const [look, setLook] = useState(start);
    const [glow, setGlow] = useState(0);
    const [picking, setPicking] = useState(false);
    const [offer, setOffer] = useState<CourseLook | null>(null);
    const own = useRef(chosen);
    const lookFor = useRef(pickedFor ?? '');
    const asked = useRef<Asked | null>(null);
    // A creation took the answer still on its way: the form closing does not stop it.
    const handed = useRef(false);

    const forget = useCallback(() => {
        if (!handed.current) asked.current?.stop.abort();
        asked.current = null;
        setOffer(null);
    }, []);
    const ask = useCallback((about: string) => {
        const stop = new AbortController();
        const mine: Asked = { subject: about, stop, used: false, answer: api.courseLook(about, stop.signal).then(r => r.look, () => null) };
        asked.current = mine;
        void mine.answer.then(found => { if (found && asked.current === mine) setOffer(found); });
        return mine;
    }, []);

    useEffect(() => {
        if (own.current) return;
        if (asked.current && asked.current.subject !== subject) forget();
        // Opening the picker leaves the title too, but to choose by hand.
        if (shown && settled && !picking && subject && !asked.current && subject !== lookFor.current) ask(subject);
    }, [subject, shown, settled, picking, ask, forget]);
    useEffect(() => forget, [forget]);

    useEffect(() => {
        if (!offer || !shown || picking || own.current) return;
        if (asked.current) {
            asked.current.used = true;
            lookFor.current = asked.current.subject;
        }
        setOffer(null);
        if (offer.icon === look.icon && offer.color === look.color) return;
        setLook(offer);
        setGlow(n => n + 1);
    }, [offer, shown, picking, look]);

    const choose = (part: Partial<CourseLook>) => {
        own.current = true;
        forget();
        setLook(now => ({ ...now, ...part }));
    };
    /** The form opens for another deck: its first look, as if nothing was asked or chosen. */
    const restart = useCallback((first: CourseLook) => {
        // First: an answer the last deck still waits for is not stopped.
        forget();
        handed.current = false;
        own.current = false;
        lookFor.current = '';
        setLook(first);
    }, [forget]);
    /** For the run that starts now: the title the app picked the look for (''
     *  when it has not yet, undefined once the look is the learner's), and the
     *  answer still on its way. */
    const handOver = () => {
        if (own.current) return { lookFor: undefined, coming: null };
        const last = asked.current ?? (subject && subject !== lookFor.current ? ask(subject) : null);
        handed.current = true;
        return { lookFor: lookFor.current, coming: last && !last.used ? last.answer.then(l => l && { ...l, lookFor: last.subject }) : null };
    };

    return { look, glow, choose, setPicking, restart, handOver };
}
