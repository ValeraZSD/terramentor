import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, ArrowDownCircle, PackageCheck } from 'lucide-react';
import { Button } from '../ui/Button';
import ActionLine from '../ui/ActionLine';
import { NOTE_TEXT, ROW_TILE } from '../ui/List';
import { useStore } from '../../store';
import UpdateButton from './UpdateButton';
import UpdateDialog from './UpdateDialog';
import { failedHere, failureSentence, megabytesOf, unbroken, updateView } from './updateView';

/**
 * The update, first thing in Settings on a phone. The phone's bar marks the
 * Settings place when an update waits, and this is what the mark was about: the
 * update's name and its button, before any section is chosen. A wider window has
 * the button in the header, over Settings too.
 */
export default function UpdateCard() {
    const { t } = useTranslation();
    const status = useStore(s => s.updateStatus);
    const [open, setOpen] = useState(false);
    const view = updateView(status);
    if (!status || status.controls === false || status.offered === false) return null;
    const dialog = <UpdateDialog key="dialog" isOpen={open} onClose={() => setOpen(false)} />;
    if (view.kind === 'none' || failedHere(status)) return dialog;

    const name = t("Terramentor {{version}}", { version: unbroken(view.version) });
    const [icon, title, line]: [ReactNode, string, ReactNode] = view.kind === 'ready'
        ? [<PackageCheck key="i" />, t("The update is ready"), name]
        : view.kind === 'downloading'
            ? [<ArrowDownCircle key="i" />, t("Your update is on its way"), <span key="l" className="tabular-nums">{megabytesOf(status.install!, t) || name}</span>]
            : view.kind === 'failed'
                ? [<AlertTriangle key="i" />, t("The update did not download"), failureSentence(view.error.kind, t)]
                : [<ArrowDownCircle key="i" />, t("Update available"), name];
    return (
        <>
            <section data-update-card aria-label={title} className="mb-section space-y-3 [container-type:inline-size] rounded-xl bg-surface p-4 shadow-sm">
                <div className="flex items-center gap-3">
                    {/* Gone at the largest text size: a version number has to fit its line whole. */}
                    <span className={`${ROW_TILE} [@container(max-width:15rem)]:hidden ${view.kind === 'failed' ? '!bg-warning/10 !text-warning' : ''}`} aria-hidden="true">{icon}</span>
                    <div className="min-w-0">
                        <h2 className="font-semibold text-strong">{title}</h2>
                        <p className={`${NOTE_TEXT} break-words`}>{line}</p>
                    </div>
                </div>
                <ActionLine>
                    {view.kind === 'available' && view.canInstall && <Button onClick={() => setOpen(true)}>{t("What's new")}</Button>}
                    <UpdateButton onOpen={() => setOpen(true)} />
                </ActionLine>
            </section>
            {dialog}
        </>
    );
}
