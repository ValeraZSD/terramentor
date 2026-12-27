// Where the learner is, as the assistant is told it: ids and what the screen
// shows, never the page's text (the server reads what is there). One source for
// a typed message and for a talk, so the two never see different pages.
import { useStore } from '../store';
import { screenItems, useItemReports } from './itemReportStore';
import type { ScreenItem } from './itemReports';

export interface LearnerPage {
    view: string;
    projectId: number | null;
    nodeId: number | null;
    feedItemId: number | null;
    items: ScreenItem[];
}

export function learnerPage(): LearnerPage {
    const s = useStore.getState();
    return {
        view: s.view, projectId: s.currentProjectId, nodeId: s.selectedNodeId,
        // On the feed there is no selected topic: the card in view stands in for it.
        feedItemId: s.feedFocusItemId,
        // Refs and what the screen showed of the learner's answer: "this question is wrong" is
        // checked against the key the server holds, never a copy the client sent.
        items: screenItems(),
    };
}

/** Runs `moved` whenever any of it changes. Returns the way to stop. */
export function onLearnerMove(moved: () => void): () => void {
    const stops = [
        useStore.subscribe((s, was) => {
            if (s.view !== was.view || s.currentProjectId !== was.currentProjectId || s.selectedNodeId !== was.selectedNodeId || s.feedFocusItemId !== was.feedFocusItemId) moved();
        }),
        useItemReports.subscribe((s, was) => { if (s.screen !== was.screen) moved(); }),
    ];
    return () => { for (const stop of stops) stop(); };
}
