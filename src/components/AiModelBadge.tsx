import type { AIStatus } from '../types';
import { AI_HEALTH_DOT, aiHealth, chatAnswerer } from '../utils/aiStatus';
import { useTranslation } from 'react-i18next';

/**
 * "Which model am I talking to, and is it alive?": the four-state dot, then
 * the provider and the model, in full.
 *
 * It names the model a message sent now goes to, which is the assistant's own
 * where it has one. The dot is the MAIN model's health, the only one checked,
 * so it is left out when the two differ rather than vouch for the wrong one.
 *
 * The dot's colours live in aiStatus.ts (grey off, amber warning, red
 * unreachable, green online) and are deliberately NOT redefined here. With no
 * status at all there is nothing to name: the panel's own notice says why.
 */
export default function AiModelBadge({ status, loading = false, measure = false, className = '' }: {
    status: AIStatus | null;
    /** The last status check got no answer: the dot breathes instead of asserting. */
    loading?: boolean;
    /** A copy drawn only to be measured: no name for a screen reader, no tooltip. */
    measure?: boolean;
    className?: string;
}) {
    const { t } = useTranslation();
    if (!status) return null;
    const health = aiHealth(status);
    const { provider, model, ownModel } = chatAnswerer(status);
    return (
        <div className={`flex min-w-0 items-baseline gap-1.5 text-caption text-secondary ${className}`} title={measure || ownModel ? undefined : health.detail}>
            {!ownModel && (
                <span
                    className={`h-1.5 w-1.5 shrink-0 -translate-y-0.5 rounded-full ${AI_HEALTH_DOT[health.level]} ${loading ? 'animate-pulse' : ''}`}
                    {...(measure ? {} : { role: 'img', 'aria-label': t("AI status: {{label}}", { label: health.label }) })}
                />
            )}
            <bdi className="min-w-0">{[provider, model].filter(Boolean).join(' · ')}</bdi>
        </div>
    );
}
