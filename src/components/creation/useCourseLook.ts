// src/components/creation/useCourseLook.ts — a new course's icon and colour, and
// the app's own choice of them.
//
// Once the learner has left the title, a model is asked which of the app's
// icons and free colours suit it (server/courseLook.js), and the tile in the
// Name field changes with a glow. Only while the learner has chosen neither:
// one press in the picker and the look is theirs, whatever the title becomes.
// An answer that comes while the picker is open waits for it to close.
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type CourseLook } from '../../api';

interface Asked { subject: string; stop: AbortController; answer: Promise<CourseLook | null>; used: boolean }

export function useCourseLook({ start, chosen, subject, settled }: {
    start: CourseLook;
    /** The look came with the form and is the learner's own. */
    chosen: boolean;
    /** What the course is about: its title, or its first file's. */
    subject: string;
    /** The title is not being typed. */
    settled: boolean;
}) {
    const [look, setLook] = useState(start);
    const [glow, setGlow] = useState(0);
    const [picking, setPicking] = useState(false);
    const [offer, setOffer] = useState<CourseLook | null>(null);
    const own = useRef(chosen);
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
        if (settled && subject && !asked.current) ask(subject);
    }, [subject, settled, ask, forget]);
    useEffect(() => forget, [forget]);

    useEffect(() => {
        if (!offer || picking || own.current) return;
        if (asked.current) asked.current.used = true;
        setOffer(null);
        if (offer.icon === look.icon && offer.color === look.color) return;
        setLook(offer);
        setGlow(n => n + 1);
    }, [offer, picking, look]);

    const choose = (part: Partial<CourseLook>) => {
        own.current = true;
        forget();
        setLook(now => ({ ...now, ...part }));
    };
    /** For the run that starts now: whether the look is still the app's to
     *  choose, and the answer it does not have yet. */
    const handOver = () => {
        if (own.current) return { lookOpen: false, coming: null };
        const last = asked.current ?? (subject ? ask(subject) : null);
        handed.current = true;
        return { lookOpen: true, coming: last && !last.used ? last.answer : null };
    };

    return { look, glow, choose, setPicking, handOver };
}
