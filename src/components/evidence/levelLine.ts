import type { EvidenceTrail } from '../../types';

/**
 * The line under the word: what the estimate rests on and what moves it. With
 * proof turned off the app offers no mastery check (`CheckpointCard`), so the
 * line names only what the learner can do.
 */
export function levelLine(
    t: (s: string, o?: Record<string, unknown>) => string,
    trail: Pick<EvidenceTrail, 'gateMode' | 'projectKind' | 'estimate'>,
    day: (iso: string) => string,
): string {
    const deck = trail.projectKind === 'deck';
    const checkOffered = trail.gateMode !== 'off';
    const { estimate } = trail;
    switch (estimate.level) {
        case 'none': return deck
            ? t("Rate its cards and the app starts an estimate.")
            : t("Answer a question on this topic and the app starts an estimate.");
        case 'borrowed': return estimate.seed === 'transfer'
            ? t("Borrowed from a course where you proved it. Your own answers here will replace it.")
            : t("From your placement answers. Your own answers here will replace it.");
        case 'proven': return estimate.byCheck
            ? t("A passed mastery check proved it.")
            : t("Your answers here cleared the bar.");
        case 'fading': return estimate.lastEvidenceAt
            ? t("Last answered {{date}}. A recall question will bring it back to your feed.", { date: day(estimate.lastEvidenceAt) })
            : t("A recall question will bring it back to your feed.");
        case 'practice': return deck
            ? t("These are your own ratings of its cards, not a test.")
            : checkOffered
                ? t("Your cards and drills say you know it. A quiz or the mastery check proves it.")
                : t("Your cards and drills say you know it. A quiz proves it.");
        case 'few': return t("A few more answers and the app can tell.");
        case 'close': return deck
            ? t("Keep rating its cards.")
            : checkOffered
                ? t("More right answers, or the mastery check, will prove it.")
                : t("More right answers will prove it.");
        case 'early': return t("Your answers so far say you are still learning it.");
    }
}
