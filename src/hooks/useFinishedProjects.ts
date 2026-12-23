import { useEffect, useRef, useState } from 'react';
import { useStore } from '../store';

/**
 * Offers the finished screen to every project that reached its end.
 *
 * A project can reach its end down paths nothing here knows about: the last
 * card of a deck rated in the feed, an import that arrives already met, a
 * topic closed on another device. The store's own triggers catch the common
 * ones the instant they happen; this is the backstop, and it costs one
 * comparison per project over a list the app already has in hand. The float
 * is only a TRIGGER: `complete` is decided exactly, on the server.
 *
 * One at a time, and each one asked about ONCE. Taking only the first
 * candidate would be wrong: a finished project that is dismissed but left
 * in Active stays first in that list forever, so a second project
 * finishing behind it would never get its screen at all. The key carries the
 * progress with the id, so a project that drops below 100% and climbs back
 * is a new question rather than one already answered.
 */
export function useFinishedProjects(): void {
    const projects = useStore(s => s.projects);
    const askedAbout = useRef(new Set<string>());
    const candidates = projects
        .filter(p => (p.status ?? 'active') === 'active' && (p.progress_fraction ?? 0) >= 0.999)
        .map(p => `${p.id}:${Math.round((p.progress_fraction ?? 0) * 1000)}`);
    const candidateKey = candidates.join(',');
    const completionOpen = useStore(s => s.completion != null);
    const completionPending = useStore(s => s.completionPending);

    // `turn` moves when an answer is in. An answer of "already shown" opens
    // nothing and changes nothing else here, so without it the asking would
    // end at the first old project and never reach the new one behind it.
    const [turn, setTurn] = useState(0);
    const asking = useRef(false);
    const ask = (projectId: number) => {
        if (asking.current) return;
        asking.current = true;
        void useStore.getState().checkProjectCompletion(projectId).finally(() => {
            asking.current = false;
            // Put off until a session ends: the timer below asks again.
            if (useStore.getState().completionPending == null) setTurn(n => n + 1);
        });
    };

    useEffect(() => {
        // Asking while one is on screen, put off or on its way would waste the
        // answer; the effect runs again when that is over, and picks up the next.
        if (completionOpen || completionPending != null || asking.current) return;
        const next = candidates.find(key => !askedAbout.current.has(key));
        if (!next) return;
        askedAbout.current.add(next);
        ask(Number(next.split(':')[0]));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [candidateKey, completionOpen, completionPending, turn]);

    // …and if that landed mid review session, try again when it is over rather
    // than dropping the ending on the floor.
    useEffect(() => {
        if (completionPending == null) return;
        const timer = setInterval(() => ask(completionPending), 1500);
        return () => clearInterval(timer);
    }, [completionPending]);
}
