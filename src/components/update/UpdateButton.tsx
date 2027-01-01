import { useTranslation } from 'react-i18next';
import { ArrowDownCircle, RotateCw } from 'lucide-react';
import { Button, ButtonLink } from '../ui/Button';
import { useStore } from '../../store';
import { useSteadyPercent } from '../../hooks/useSteadyPercent';
import { OneLineOf } from './DownloadMeter';
import { releasePage, updateView } from './updateView';

/**
 * The update's one button on a Settings page: what a press does next, in the
 * same place from the offer to the restart. Download update, then the download
 * itself filling the button with its percentage, then Restart to update; a
 * failed download can be tried again here. `onOpen` opens the dialog, which has
 * what is new, Stop download and the question before a restart.
 */
export default function UpdateButton({ onOpen }: { onOpen: () => void }) {
    const { t } = useTranslation();
    const status = useStore(s => s.updateStatus);
    const downloadUpdate = useStore(s => s.downloadUpdate);
    const view = updateView(status);
    const percent = useSteadyPercent(view.kind === 'downloading' ? view.percent : null);
    if (!status || view.kind === 'none') return null;
    if (view.kind === 'downloading') {
        return (
            // As wide from the first moment as it gets, so it never changes its row.
            <Button progress={percent ?? 0} onClick={onOpen}>
                <OneLineOf
                    className="text-center"
                    show={percent === null ? 'preparing' : 'downloading'}
                    lines={{ preparing: t("Preparing…"), downloading: t("Downloading {{percent}}%", { percent: percent ?? 99 }) }}
                />
            </Button>
        );
    }
    if (view.kind === 'ready') {
        return <Button variant="primary" icon={<RotateCw className="w-4 h-4" aria-hidden="true" />} onClick={onOpen}>{t("Restart to update")}</Button>;
    }
    if (view.kind === 'failed') {
        return view.error.kind === 'manual'
            ? <ButtonLink href={releasePage(status.repoUrl, view.version)} target="_blank" rel="noopener noreferrer" variant="primary">{t("Open the download page")}</ButtonLink>
            : <Button variant="primary" onClick={downloadUpdate}>{t("Try again")}</Button>;
    }
    return view.canInstall
        ? <Button variant="primary" icon={<ArrowDownCircle className="w-4 h-4" aria-hidden="true" />} onClick={downloadUpdate}>{t("Download update")}</Button>
        : <Button variant="primary" onClick={onOpen}>{t("How to update")}</Button>;
}
