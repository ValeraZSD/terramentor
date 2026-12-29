// A look the app picked for a course that was made before the answer came
// (useCourseLook `handOver`): worn once the course exists, and never over a
// look it was given by hand meanwhile.
import { api, type CourseLook } from '../api';
import { sameSource } from '../offline/fromDevice';
import { useStore } from '../store';

/** The course wears another look than the one it was made with. */
export function lookChanged(projectId: number, made: CourseLook): boolean {
    const now = useStore.getState().projects.find(p => p.id === projectId);
    return !!now && (now.icon !== made.icon || now.color?.toLowerCase() !== made.color.toLowerCase());
}

/** Quiet both ways: a course that is gone or cannot be reached keeps the look it was made with. */
export async function wearLook(projectId: number, made: CourseLook, look: CourseLook | null | undefined) {
    if (!look) return;
    try {
        // Another window may have given it a look: asked, not remembered.
        await useStore.getState().loadProjects({ silent: true });
        if (useStore.getState().projectsLoadError || lookChanged(projectId, made)) return;
        const now = await api.updateProject(projectId, { icon: look.icon, color: look.color });
        // The list may fail to load after: what was saved is known all the same. A look given meanwhile stays.
        if (!lookChanged(projectId, made)) {
            useStore.setState(s => ({ projects: s.projects.map(p => p.id === projectId ? sameSource(p, { ...p, icon: now.icon, color: now.color }) : p) }));
        }
        await useStore.getState().loadProjects({ silent: true });
    } catch { /* it keeps the look it was made with */ }
}
