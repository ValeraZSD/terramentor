import type { EvidenceTrail } from '../../types';

/**
 * What the mark on the bar means. With the mastery check off or only offered
 * (Settings → Learning) it is a measure and not a condition, so an open topic
 * also says it can be marked done without it.
 */
export function barLine(
    t: (s: string, o?: Record<string, unknown>) => string,
    trail: Pick<EvidenceTrail, 'gateMode' | 'status' | 'threshold'>,
): string {
    const bar = Math.round(trail.threshold * 100);
    const optional = (trail.gateMode === 'off' || trail.gateMode === 'advisory') && trail.status !== 'completed';
    return optional
        ? t("{{bar}}% counts as proven, but you can mark the topic done at any time", { bar })
        : t("{{bar}}% counts as proven", { bar });
}
