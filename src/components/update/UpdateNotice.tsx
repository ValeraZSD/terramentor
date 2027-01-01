import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { UpdateResult, UpdateStatus } from '../../types';
import { Info, RefreshCw, X } from 'lucide-react';
import { Button, IconButton } from '../ui/Button';
import { useStore } from '../../store';
import { useCountAsk } from '../../hooks/useInstallCount';

/**
 * The strip between the header and the page, in normal flow so it can never
 * cover the tab rail or a review session's buttons. It carries at most one of
 * two things, each shown until answered:
 *
 *   * after an update that did NOT go in: that the old version was put back
 *     (or nothing changed), and why. One that worked is a button in the header
 *     (`UpdatedNote` in UpdateControl.tsx), not a strip across the page;
 *   * once, the question whether to check for updates at all. Checking is off
 *     until someone says yes (SECURITY.md: an idle default install makes no
 *     connection), and the question waits until the library has a project, so
 *     it never stands on top of the first-run screens. A browser under
 *     automation (`navigator.webdriver`: screenshots, recorded walks, review
 *     harnesses) is not a person who can answer it, so it is not asked there.
 */
export default function UpdateNotice() {
    const { t } = useTranslation();
    const status = useStore(s => s.updateStatus);
    const hasProjects = useStore(s => s.projects.length > 0);
    const setAuto = useStore(s => s.setAutoUpdateCheck);
    const dismissResult = useStore(s => s.dismissUpdateResult);
    // One question at a time: the one about counting the copy goes first.
    const countAsks = useCountAsk() !== null;
    const [details, setDetails] = useState(false);
    if (!status) return null;
    const result = status.install?.result;

    if (result && !result.ok) {
        return (
            <Strip onClose={status.controls === false ? undefined : dismissResult} closeLabel={t("Dismiss")}>
                <Info className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0" aria-hidden="true" />
                <div className="min-w-0 flex-1 basis-56">
                    <p>{failedUpdateText(t, result, status)}</p>
                    {/* What the failed version said about itself when it said
                        anything, else the updater's reason; the log named once. */}
                    {details && <p className="mt-1 text-xs text-slate-600 dark:text-slate-300 break-words">{result.said || result.reason} {t("The full record is updater.log in the logs folder beside your library.")}</p>}
                </div>
                <Button size="sm" variant="quiet" onClick={() => setDetails(d => !d)} aria-expanded={details}>{details ? t("Hide details") : t("Details")}</Button>
            </Strip>
        );
    }

    if (!status.asked && !status.enabled && hasProjects && status.controls !== false && !countAsks && !navigator.webdriver) {
        return (
            <Strip>
                <RefreshCw className="w-5 h-5 text-accent-fg shrink-0" aria-hidden="true" />
                <div className="min-w-0 flex-1 basis-64">
                    <p className="font-medium">{t("Check for new versions automatically?")}</p>
                    <p className="text-slate-600 dark:text-slate-300">{t("Every few hours Terramentor can look up whether a newer version is out, and tell you. Nothing about you or your library is sent, and nothing is installed without you. You can change this in Settings.")}</p>
                </div>
                <div className="flex gap-2 shrink-0 ms-auto">
                    <Button size="sm" variant="neutral" onClick={() => setAuto(false)}>{t("Not now")}</Button>
                    <Button size="sm" variant="primary" onClick={() => setAuto(true)}>{t("Check automatically")}</Button>
                </div>
            </Strip>
        );
    }
    return null;
}

/**
 * What an update that did not go in says, in the strip and in the dialog that
 * was waiting for the restart. A result written before the updater could even
 * start names no version on older copies, so the staged one stands in. A full
 * disk is said plainly with what to do, never as its system code.
 */
export function failedUpdateText(t: TFunction, result: UpdateResult, status: UpdateStatus): string {
    const version = result.failed || result.to || status.install?.version || '';
    if (result.step === 'start') {
        return t("The update to {{version}} did not start, so Terramentor went back to {{current}}. Nothing in your library was lost.", { version, current: status.current });
    }
    if (result.code === 'ENOSPC') {
        return t("The update to {{version}} could not be installed because the disk is full. Nothing was changed. Free some space, then press Restart to update again.", { version });
    }
    return t("The update to {{version}} could not be installed. Nothing was changed.", { version });
}

/** The strip's shape, shared with AppPlacementNotice.tsx. */
export function Strip({ children, onClose, closeLabel }: { children: ReactNode; onClose?: () => void; closeLabel?: string }) {
    return (
        <div
            role="status"
            className="shrink-0 border-b safe-px-3 sm:safe-px-4 py-2 border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60"
        >
            {/* The close button sits outside the wrapping row, so on a phone
                it stays at the top right instead of falling to a line of its own. */}
            <div className="flex items-start gap-2 text-sm text-slate-800 dark:text-slate-100">
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 sm:gap-3">{children}</div>
                {onClose && <IconButton size="sm" variant="quiet" label={closeLabel || ''} icon={<X className="w-4 h-4" aria-hidden="true" />} onClick={onClose} />}
            </div>
        </div>
    );
}
