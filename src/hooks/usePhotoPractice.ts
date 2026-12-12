import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { PhotoPracticeState } from '../types';

/**
 * A course's photos as its page needs them (server/photoPractice.js): whether
 * it offers "Tell them apart" (its photos show two or more kinds), and whether
 * a run is looking for them. Null until known, and on a failed read, so
 * nothing is offered that the course cannot hold. While a run goes it asks
 * again every few seconds, so the page changes when the run ends. `find`
 * starts a run for the whole course.
 */
export function useCoursePhotos(projectId: number | null) {
    const [state, setState] = useState<PhotoPracticeState | null>(null);
    // The course on screen now: an answer for a course left meanwhile is not
    // shown as this one's.
    const current = useRef(projectId);
    useEffect(() => {
        current.current = projectId;
        setState(null);
        if (projectId == null) return;
        let live = true;
        api.getPhotoPractice(projectId).then(s => { if (live) setState(s); }, () => { if (live) setState(null); });
        return () => { live = false; };
    }, [projectId]);
    const finding = !!state?.finding;
    useEffect(() => {
        if (!finding || projectId == null) return;
        let live = true;
        const timer = setInterval(() => {
            // A failed read keeps what is shown; the next one asks again.
            api.getPhotoPractice(projectId).then(s => { if (live) setState(s); }, () => { });
        }, 3000);
        return () => { live = false; clearInterval(timer); };
    }, [finding, projectId]);
    const find = useCallback(async () => {
        if (projectId == null) return null;
        const next = await api.findCoursePhotos(projectId);
        if (current.current === projectId) setState(next);
        return next;
    }, [projectId]);
    return { state, find };
}

/** Only what practice needs: see `useCoursePhotos`. */
export function usePhotoPractice(projectId: number | null): PhotoPracticeState | null {
    return useCoursePhotos(projectId).state;
}
