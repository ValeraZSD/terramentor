import { useCallback, useEffect, useState } from 'react';
import { Compass } from 'lucide-react';
import { api } from '../api';
import { useStore } from '../store';
import type { PlacementStatus } from '../types';
import { useTranslation } from 'react-i18next';
import { Button } from './ui/Button';
import { ToolRow } from './dashboard/DashboardSection';

/**
 * What the placement can offer on this project, read once for the whole
 * overview: the offer under Next up and the tile among the tools answer the same
 * question, and two requests could disagree.
 *
 * The status call is cheap and model-free (`probeAvailability` is pure SQLite),
 * so it can run on every dashboard load without a cache. It re-reads when the
 * modal closes, so finishing or discarding a probe shows without a reload.
 */
export function usePlacementStatus(projectId: number | null) {
    const [status, setStatus] = useState<PlacementStatus | null>(null);
    const placementOpen = useStore(s => s.placement.isOpen);

    useEffect(() => {
        let cancelled = false;
        if (placementOpen || projectId == null) return;
        api.getPlacement(projectId)
            .then(s => { if (!cancelled) setStatus(s); })
            .catch(() => { if (!cancelled) setStatus(null); });
        return () => { cancelled = true; };
    }, [projectId, placementOpen]);

    const setDismissed = useCallback(async (dismissed: boolean) => {
        if (projectId == null) return;
        setStatus(s => (s ? { ...s, dismissed } : s));
        try {
            await api.setPlacementDismissed(projectId, dismissed);
        } catch {
            setStatus(s => (s ? { ...s, dismissed: !dismissed } : s));
        }
    }, [projectId]);

    return { status, setDismissed };
}

type Offer = 'start' | 'resume' | 'finished';

/**
 * Which offer there is, if any. Nothing at all unless there is something to
 * say — no probe is available on a project too small to place, on one already
 * measured, and on one whose probe is finished and unremarkable. A permanent
 * card nagging about a one-time action is the shape of an engagement mechanic,
 * which this app's `CoreIdea.md` is explicitly against.
 */
function offerOf(status: PlacementStatus | null): Offer | null {
    if (!status) return null;
    // A FAILED probe is not resumable — it is a fresh start that happens to have
    // a row behind it, and offering to "Continue" one would promise progress
    // that does not exist.
    if (status.probe && status.probe.state !== 'done' && status.probe.state !== 'failed') return 'resume';
    if (status.probe?.state === 'done' && status.summary) {
        // A finished probe that seeded nothing has nothing to report; saying so
        // every visit would be noise about a decision already made.
        return (status.summary.topicsSeeded ?? 0) > 0 ? 'finished' : null;
    }
    return status.available ? 'start' : null;
}

/**
 * The offer, under the course's first step ("Next up"): start at the
 * beginning, or answer a few questions first. Until the learner says "Not now"
 * or the course is under way: many never want to be placed, and an offer with
 * no way to put it away stands there on every visit. After either it lives on
 * as `PlacementTool`, one row among the tools at the foot of the page.
 */
export function PlacementOffer({ projectId, projectName, status, onDismiss, underWay = false }: {
    projectId: number;
    projectName: string;
    status: PlacementStatus | null;
    onDismiss: () => void;
    /** The course is already being studied: the offer is a tool
     *  (`PlacementTool` carries it instead). */
    underWay?: boolean;
}) {
    const { t } = useTranslation();
    const openPlacement = useStore(s => s.openPlacement);
    const offer = offerOf(status);
    if (!offer || status?.dismissed || underWay) return null;

    return (
        <div data-placement-offer={offer} className="mt-gutter border-t border-hairline pt-gutter">
            <h3 className="text-body font-medium text-strong">
                {offer === 'finished' ? t("Placement") : t("Know some of this already?")}
            </h3>
            <p className="mt-1 text-help text-secondary">
                {offer === 'finished'
                    ? t("{{count}} topics start with a head start.", { count: status!.summary!.topicsSeeded })
                    : offer === 'resume'
                        ? t("You have a placement under way — pick it up where you left off.")
                        : t("Answer a few quick questions first, and the topics you know become short reviews.")}
            </p>
            <div className="mt-stack flex flex-wrap items-center gap-2">
                <Button variant="neutral" size="sm" onClick={() => openPlacement(projectId, projectName)}>
                    {offer === 'finished' ? t("Review or undo") : offer === 'resume' ? t("Continue") : t("Answer the questions")}
                </Button>
                <Button variant="quiet" size="sm" onClick={onDismiss}>
                    {offer === 'finished' ? t("Hide") : t("Not now")}
                </Button>
            </div>
        </div>
    );
}

/** The same offer after "Not now", or once the course is under way: a tool,
 *  not a line under its first step. */
export function PlacementTool({ projectId, projectName, status, underWay = false }: {
    projectId: number;
    projectName: string;
    status: PlacementStatus | null;
    /** Shown here, not under Next up, once the course is being studied. */
    underWay?: boolean;
}) {
    const { t } = useTranslation();
    const openPlacement = useStore(s => s.openPlacement);
    const offer = offerOf(status);
    if (!offer || !(status?.dismissed || underWay)) return null;
    return (
        <ToolRow
            icon={Compass}
            title={offer === 'finished' ? t("Placement") : t("Find where to start")}
            hint={offer === 'finished'
                ? t("Review or undo the head start it gave")
                : t("A few questions, so what you already know is not taught again")}
            onClick={() => openPlacement(projectId, projectName)}
        />
    );
}
