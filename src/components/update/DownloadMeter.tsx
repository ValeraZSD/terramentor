import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Check } from 'lucide-react';
import ProgressBar from '../ui/ProgressBar';
import { useStore } from '../../store';
import { useSteadyPercent } from '../../hooks/useSteadyPercent';
import { percent as percentText } from '../../utils/percent';
import { megabytes, megabytesOf, updateView } from './updateView';

/** One of several lines, in a place as tall as the longest of them: a change
 *  from one to the next moves nothing under it, in any language. */
export function OneLineOf({ lines, show, className = '' }: { lines: Record<string, ReactNode>; show: string; className?: string }) {
    return (
        <span className={`grid ${className}`}>
            {Object.entries(lines).map(([key, line]) => (
                <span key={key} className={`col-start-1 row-start-1 min-w-0 ${key === show ? '' : 'invisible'}`}>{line}</span>
            ))}
        </span>
    );
}

/** What a download is doing, in one line: how much has arrived while it
 *  arrives, and what it checks before and after. Beside the button that
 *  carries the percentage. */
export function DownloadLine() {
    const { t } = useTranslation();
    const status = useStore(s => s.updateStatus);
    const view = updateView(status);
    if (view.kind !== 'downloading') return null;
    return (
        <OneLineOf
            className="tabular-nums"
            show={view.step}
            lines={{
                checking: t("Checking what you already have"),
                downloading: megabytesOf(status!.install!, t),
                finishing: t("Checking that everything arrived whole"),
            }}
        />
    );
}

/**
 * The download in the update dialog: how far it is, how much that is, and what
 * it is doing now. One number for the whole job, so it never starts over. Once
 * the update is ready the same block says so in the same place, full.
 */
export default function DownloadMeter() {
    const { t } = useTranslation();
    const status = useStore(s => s.updateStatus);
    const view = updateView(status);
    const percent = useSteadyPercent(view.kind === 'downloading' ? view.percent : null);
    if (view.kind !== 'downloading' && view.kind !== 'ready') return null;
    const ready = view.kind === 'ready';
    const install = status!.install!;
    const amount = ready ? '' : megabytesOf(install, t);
    const got = install.downloadBytes ?? 0;
    const whole = status!.latest?.packageSize ?? 0;
    return (
        <div className="space-y-2">
            <div className="flex min-h-8 items-end justify-between gap-3">
                {ready ? (
                    <p className="flex items-center gap-2 text-body font-semibold text-strong">
                        <Check className="h-5 w-5 shrink-0 text-success" aria-hidden="true" />
                        {t("Downloaded and checked")}
                    </p>
                ) : (
                    // The bar below carries the same number for a screen reader.
                    <p aria-hidden="true" className="text-title tabular-nums text-strong">{percent === null ? t("Preparing…") : percentText(percent)}</p>
                )}
                {amount && <p className="text-help tabular-nums text-muted">{amount}</p>}
            </div>
            <ProgressBar
                size="lg"
                tone={ready ? 'success' : 'accent'}
                value={ready ? 100 : percent ?? 0}
                minVisible={3}
                unknown={!ready && percent === null}
                label={t("Download progress")}
            />
            <OneLineOf
                className="text-help tabular-nums text-muted"
                show={ready ? 'ready' : view.step}
                lines={{
                    checking: t("Checking what you already have"),
                    downloading: install.mode === 'full' ? t("Downloading the whole package this time") : t("Downloading only what changed"),
                    finishing: t("Checking that everything arrived whole"),
                    ready: got > 0 && whole > got * 1.5 ? t("{{size}} MB instead of {{whole}} MB: only what changed", { size: megabytes(got), whole: megabytes(whole) }) : '',
                }}
            />
        </div>
    );
}
