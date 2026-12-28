import { useTranslation } from 'react-i18next';
import { Loader2 } from 'lucide-react';
import { k } from '../../i18n';
import ProgressBar from '../ui/ProgressBar';
import { SettingNote } from '../ui/SettingRow';
import type { SyncState } from '../../types';

export const REPLACED_AT_THE_END = k("This computer's library stays as it is until the whole copy is here. What you change here meanwhile goes only into its backup.");

/** How far a first copy is: on the sync page, in the welcome, and on Today (the first load, so not in SyncSettings). */
export function CopyRow({ copy, locale }: { copy: NonNullable<SyncState['firstCopy']>; locale: string }) {
    const { t } = useTranslation();
    const up = copy.way === 'up';
    const done = up ? copy.up.total - copy.up.left : copy.down.done;
    const total = up ? copy.up.total : copy.down.total;
    const label = up ? t("Putting your library online") : t("Copying your library to this computer");
    // A share, not "40 of 100 items": nobody knew what an item was. Rounded
    // down, so it never reads 100% while the last rows still go.
    const percent = total > 0 ? new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 }).format(Math.floor((done / total) * 100) / 100) : null;
    return (
        <div className="px-4 py-3">
            <div role="status">
            <p className="font-medium text-strong">{label}</p>
            {/* The bar counts rows. How far the files are is not known: a full
                bar over them read as done, or as stuck. */}
            {!copy.files && <ProgressBar className="mt-2" value={done} max={Math.max(total, 1)} unknown={total === 0} minVisible={3} label={label} />}
            <p className="mt-1.5 text-help text-muted">
                {copy.files && <Loader2 className="me-1.5 inline h-4 w-4 animate-spin align-text-bottom motion-off:animate-none" aria-hidden="true" />}
                {copy.files ? t("Copying the files…") : percent ? t("{{percent}} done", { percent }) : t("Starting…")}
                {!copy.replacing && <>{' · '}{t("You can keep using Terramentor meanwhile.")}</>}
            </p>
            </div>
            {/* Outside the live part: read out again at every percent otherwise. */}
            {copy.replacing && <SettingNote className="mt-1">{t(REPLACED_AT_THE_END)}</SettingNote>}
        </div>
    );
}
