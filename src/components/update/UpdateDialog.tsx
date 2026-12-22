import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Copy, Download, ExternalLink, Loader2 } from 'lucide-react';
import Modal from '../Modal';
import { Button, ButtonLink } from '../ui/Button';
import ProgressBar from '../ui/ProgressBar';
import ScrollShade from '../ui/ScrollShade';
import { DIALOG_BODY } from '../ui/Dialog';
import { useStore } from '../../store';
import { useDesktop } from '../../hooks/useDesktop';
import { api } from '../../api';
import { copyText } from '../../utils/clipboard';
import { canReloadNow, reloadOntoNewBuild } from '../../utils/freshness';
import { megabytes, unbroken, updateView } from './updateView';
import ReleaseNotesList from './ReleaseNotes';
import { failedUpdateText } from './UpdateNotice';
import type { UpdateResult } from '../../types';

/**
 * The one place an update is explained and acted on. Opened from the header
 * button (UpdateControl) and from Settings → About; what it says is decided by
 * `updateView`, so the two entrances cannot disagree.
 *
 * Restarting is the only step that ends the session, so it is the only one
 * that asks first, and it names what stops (a running AI task) rather than
 * warning in general.
 */
export default function UpdateDialog({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
    const { t } = useTranslation();
    const status = useStore(s => s.updateStatus);
    const downloadUpdate = useStore(s => s.downloadUpdate);
    const cancelDownload = useStore(s => s.cancelUpdateDownload);
    const runningTasks = useStore(s => s.aiTasks.filter(task => task.status === 'running').length);
    // The version being installed, and the time on the last attempt's result
    // at the press: a result with another time is this attempt's.
    const [restarting, setRestarting] = useState<{ version: string; before: string | null } | null>(null);
    const [restartError, setRestartError] = useState<string | null>(null);
    const [details, setDetails] = useState(false);
    // Restart asks GitHub once more first; that takes a moment.
    const [asking, setAsking] = useState(false);
    // Which download a newer release replaced, and by which version: the
    // line about it shows only while that newer version is the one arriving.
    const [overtaken, setOvertaken] = useState<{ from: string; to: string } | null>(null);
    const refresh = useStore(s => s.refreshUpdates);
    const addToast = useStore(s => s.addToast);
    const view = updateView(status);
    const notesHeading = useId();
    // Once that download is over (stopped, failed, ready) the line has said
    // its piece; a later download of the same version is not "instead".
    useEffect(() => { if (view.kind !== 'downloading') setOvertaken(null); }, [view.kind]);

    if (restarting) {
        return <RestartingDialog version={restarting.version} before={restarting.before} onFailed={(result) => {
            // The updater never took over, so this window and its server are
            // still the old version: back to Ready, saying why, so Restart
            // can be pressed again once the cause is fixed.
            setRestarting(null);
            const latest = useStore.getState().updateStatus;
            if (latest) setRestartError(failedUpdateText(t, result, latest));
        }} />;
    }
    if (!status || view.kind === 'none') return null;

    const releaseUrl = status.latest?.url || `${status.repoUrl}/releases`;
    // What changed, in the dialog itself, at every step from the offer to the
    // restart: preparing and downloading too, which is when a desktop press
    // first opens this dialog (that press downloads at once) and when there
    // is time to read. Not under a failure, where the one thing to read is
    // what went wrong (the hover card leaves it out there too).
    //
    // The list sits under the step's own lines and is the one part that
    // scrolls, so the progress stays in view while it is read; a shade says
    // there is more. It never shrinks below its heading and six lines: when
    // the window cannot fit that, the lines and the list scroll as one
    // (always on a phone on its side, where the list would get one cut line),
    // so the list never runs under the buttons.
    //
    // An answer stored before the app kept notes has none, and then the
    // release page is the way to them.
    const notes = status.latest?.notes?.releases.length ? status.latest.notes : null;
    const changes = notes && view.kind !== 'failed' ? (
        <section aria-labelledby={notesHeading} className="flex min-h-36 flex-1 flex-col border-t border-slate-200 dark:border-slate-700 [@media(max-height:30rem)]:flex-none">
            <p id={notesHeading} className="shrink-0 px-6 pt-4 text-base font-semibold text-slate-900 dark:text-slate-100">{t("What's new")}</p>
            <ScrollShade
                frameClassName="flex min-h-24 flex-1 flex-col [@media(max-height:30rem)]:flex-none"
                className="list-scroll min-h-0 flex-1 overscroll-contain px-6 pt-2 pb-4 [@media(max-height:30rem)]:overflow-visible"
            >
                <ReleaseNotesList notes={notes} repoUrl={status.repoUrl} />
            </ScrollShade>
        </section>
    ) : null;
    const whatsNew = notes ? null : (
        <ButtonLink href={releaseUrl} target="_blank" rel="noopener noreferrer" variant="quiet" trailing={<ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />}>
            {t("What's new")}
        </ButtonLink>
    );

    const restart = async () => {
        if (view.kind !== 'ready') return;
        setRestartError(null);
        setAsking(true);
        try {
            const answer = await api.restartToUpdate();
            // The server's view of the last result at the press, not this
            // tab's store, which may predate a failure another tab saw.
            setRestarting({ version: view.version, before: answer.before !== undefined ? answer.before : status?.install?.result?.at ?? null });
        } catch (e) {
            await refresh();
            // A newer version came out after this one was downloaded: the
            // server is fetching that one instead, and the dialog follows it.
            const data = (e as { data?: { overtaken?: boolean; version?: string } }).data;
            if (data?.overtaken && data.version) { setOvertaken({ from: view.version, to: data.version }); return; }
            const message = e instanceof Error ? e.message : String(e);
            // The error is drawn in the ready body; when the refresh took that
            // body away, a toast is the only place left to say it. A download
            // another tab started meanwhile is no failure: the dialog shows it.
            const now = updateView(useStore.getState().updateStatus).kind;
            if (now === 'ready') setRestartError(message);
            else if (now !== 'downloading') addToast('error', t("Could not restart to update"), message);
        } finally {
            setAsking(false);
        }
    };

    let title = '';
    let body: ReactNode = null;
    let left: ReactNode = null;
    let buttons: ReactNode = null;

    if (view.kind === 'ready') {
        title = t("Restart to update?");
        body = (
            <>
                <p>{t("Terramentor {{version}} is downloaded and checked. Restarting installs it: the app closes and opens again in a few seconds. Your library and your progress stay as they are.", { version: unbroken(view.version) })}</p>
                {runningTasks > 0 && (
                    <p className="text-amber-700 dark:text-amber-300">{t("{{count}} AI task is running and will stop. You can start it again afterwards.", { count: runningTasks })}</p>
                )}
                {/* The same test the app uses before reloading itself: text typed
                    and not saved, an answer streaming, a review session open. */}
                {!canReloadNow() && (
                    <p className="text-amber-700 dark:text-amber-300">{t("Something on this page is not finished: text you typed and have not saved, an answer still arriving, or a review session. Finish it first, or it is lost.")}</p>
                )}
                {restartError && <p role="alert" className="text-red-700 dark:text-red-300">{restartError}</p>}
            </>
        );
        left = whatsNew;
        buttons = (
            <>
                <Button variant="quiet" onClick={onClose}>{t("Later")}</Button>
                <Button variant="primary" busy={asking} onClick={restart}>{t("Restart now")}</Button>
            </>
        );
    } else if (view.kind === 'downloading') {
        const install = status.install!;
        // The same word as the header button: "Preparing" while it checks what
        // is already here, "Downloading" once bytes come in.
        title = view.checking || install.total <= 0
            ? t("Preparing Terramentor {{version}}", { version: unbroken(view.version) })
            : t("Downloading Terramentor {{version}}", { version: unbroken(view.version) });
        body = (
            <>
                {overtaken?.to === view.version && (
                    <p role="status">{t("A newer version came out after {{version}} was downloaded, so Terramentor is getting that one instead. Nothing was installed yet.", { version: unbroken(overtaken.from) })}</p>
                )}
                <ProgressBar value={view.percent ?? 2} unknown={view.percent == null} label={t("Download progress")} />
                <p className="text-slate-600 dark:text-slate-300">
                    {install.total <= 0 || view.checking
                        ? t("Checking what you already have, so that only the changes are downloaded.")
                        : install.mode === 'full'
                            ? t("{{received}} of {{total}} MB. This time the whole package is downloaded.", { received: megabytes(install.received), total: megabytes(install.total) })
                            : t("{{received}} of {{total}} MB", { received: megabytes(install.received), total: megabytes(install.total) })}
                </p>
                <p>{t("You can keep studying. Stopping keeps what has arrived, and nothing restarts without asking you.")}</p>
            </>
        );
        buttons = (
            <>
                <Button variant="neutral" onClick={onClose}>{t("Close")}</Button>
                <Button variant="neutral" onClick={() => { cancelDownload(); onClose(); }}>{t("Stop download")}</Button>
            </>
        );
    } else if (view.kind === 'failed') {
        title = view.error.kind === 'hash' ? t("The update arrived damaged") : t("The update did not download");
        body = (
            <>
                <p>{failureSentence(view.error.kind, t)}</p>
                {details && <p className="text-slate-500 dark:text-slate-400 text-xs break-words">{view.error.message}</p>}
            </>
        );
        left = (
            <Button variant="quiet" onClick={() => setDetails(d => !d)} aria-expanded={details}>
                {details ? t("Hide details") : t("Details")}
            </Button>
        );
        buttons = view.error.kind === 'manual'
            ? <><Button variant="quiet" onClick={onClose}>{t("Close")}</Button><ButtonLink href={releaseUrl} target="_blank" rel="noopener noreferrer" variant="primary">{t("Open the download page")}</ButtonLink></>
            : <><Button variant="quiet" onClick={onClose}>{t("Close")}</Button><Button variant="primary" onClick={downloadUpdate}>{t("Try again")}</Button></>;
    } else if (view.canInstall) {
        title = t("Terramentor {{version}} is available", { version: unbroken(view.version) });
        body = (
            <>
                <p>{t("You have {{current}}. Download it now and restart when it suits you.", { current: status.current })}</p>
                {status.latest?.packageSize ? (
                    <p className="text-slate-600 dark:text-slate-300">{t("Download: at most {{size}} MB, usually a few MB, because only what changed is fetched.", { size: megabytes(status.latest.packageSize) })}</p>
                ) : null}
            </>
        );
        left = whatsNew;
        buttons = (
            <>
                <Button variant="quiet" onClick={onClose}>{t("Later")}</Button>
                <Button variant="primary" onClick={downloadUpdate}>{t("Download update")}</Button>
            </>
        );
    } else {
        title = t("Terramentor {{version}} is available", { version: unbroken(view.version) });
        body = <HowToUpdate />;
        left = whatsNew;
        buttons = <Button variant="neutral" onClick={onClose}>{t("Close")}</Button>;
    }

    return (
        <Modal isOpen={isOpen} onClose={onClose} title={title} maxWidth="max-w-lg" fill footer={<>
            {/* The buttons are one group pushed right, so on a phone they wrap
                together under "What's new" instead of one by one. */}
            {left}
            <div className="ms-auto flex flex-wrap justify-end gap-2 max-sm:only:w-full max-sm:[&:only-child>button:only-child]:w-full">{buttons}</div>
        </>}>
            {/* With a list under it, the step's lines hold still above it; on
                their own they are the part that scrolls. On a short window
                the two scroll together (see `changes`). The lines and the
                list share one fixed room: a longer step takes it from the
                list, so a long list keeps the dialog, centred, the same size
                when a download starts, gets going or finishes, with no blank
                band under a short step. */}
            {changes ? (
                <div className="flex min-h-0 max-h-[40rem] flex-1 flex-col overflow-y-auto overscroll-contain [@media(max-height:30rem)]:max-h-none">
                    <div className={`shrink-0 ${STEP_LINES}`}>{body}</div>
                    {changes}
                </div>
            ) : (
                <div className={`${DIALOG_BODY} ${STEP_LINES}`}>{body}</div>
            )}
        </Modal>
    );
}

const STEP_LINES = 'space-y-3 px-6 py-4 text-sm text-slate-700 dark:text-slate-200';

/** The plain-words reason a download failed; the raw message sits under it. */
function failureSentence(kind: string, t: (k: string) => string): string {
    switch (kind) {
        case 'network': return t("Terramentor could not reach GitHub. Check the internet connection and try again.");
        case 'hash': return t("The download did not match the release, so it was thrown away. Nothing was installed.");
        case 'origin': return t("The release information did not look right, so nothing was downloaded.");
        case 'space': return t("There is not enough free space on this disk for the update.");
        case 'disk': return t("Terramentor could not write into its own folder.");
        case 'manual': return t("This version cannot be installed with one click. Download it from the release page instead.");
        default: return t("Something went wrong while downloading.");
    }
}

/**
 * Docker, a git checkout, or a desktop copy that cannot replace itself: say
 * what to do instead. A container cannot update itself without the Docker
 * socket, which would hand the app control of every container on the machine,
 * so it gets the one command and a copy button.
 */
function HowToUpdate() {
    const { t } = useTranslation();
    const status = useStore(s => s.updateStatus)!;
    const [copied, setCopied] = useState(false);
    const reason = status.install?.reason;
    // A macOS copy is one app, Terramentor.app, not a folder to move.
    const mac = useDesktop().status?.platform === 'darwin';
    const command = status.updateCommand;
    if (command) {
        return (
            <>
                <p>{status.deployment === 'docker'
                    ? t("This copy runs in Docker. Run this on the computer that runs it:")
                    : t("This copy runs from a git checkout. Run this in its folder, then start it again:")}</p>
                <div className="flex items-center gap-2">
                    <code className="flex-1 min-w-0 overflow-x-auto rounded-lg bg-slate-900 text-slate-100 px-3 py-2 font-mono text-xs whitespace-pre">{command}</code>
                    <Button
                        variant="neutral"
                        size="sm"
                        icon={copied ? <Check className="w-4 h-4" aria-hidden="true" /> : <Copy className="w-4 h-4" aria-hidden="true" />}
                        onClick={async () => { if (await copyText(command)) { setCopied(true); setTimeout(() => setCopied(false), 1500); } }}
                    >
                        {copied ? t("Copied") : t("Copy")}
                    </Button>
                </div>
            </>
        );
    }
    return (
        <>
            <p>{reason === 'translocated'
                ? t("macOS is running Terramentor from a temporary copy, so it cannot update itself. Quit it, drag Terramentor into your Applications folder and open it from there, and it will update with one click from then on.")
                : reason === 'read-only' && mac
                ? t("This account is not allowed to change Terramentor where it is, so it cannot update itself. Download the new version and drag it over this one; your library stays where it is.")
                : reason === 'read-only'
                ? t("Terramentor is in a folder it is not allowed to change, so it cannot update itself there. Move the Terramentor folder somewhere of your own, such as Documents, and it will update with one click from then on.")
                : t("This copy cannot replace itself. Download the new version and unpack it over this one; your library stays where it is.")}</p>
            <ButtonLink href={status.latest?.url || `${status.repoUrl}/releases`} target="_blank" rel="noopener noreferrer" variant="neutral" size="sm" icon={<Download className="w-4 h-4" aria-hidden="true" />}>
                {t("Open the download page")}
            </ButtonLink>
        </>
    );
}

/**
 * After "Restart now": the server is going away, and in the desktop window the
 * launcher closes this window and a new one opens on the new version. In a
 * browser tab (a phone on the tailnet) nothing closes it, so it waits for the
 * server to come back and reloads onto whatever answers — the new version, or
 * the old one if the update was put back, which then says so itself.
 */
function RestartingDialog({ version, before, onFailed }: { version: string; before: string | null; onFailed: (result: UpdateResult) => void }) {
    const { t } = useTranslation();
    const [slow, setSlow] = useState(false);
    const from = useStore(s => s.appVersion?.version);
    const refresh = useStore(s => s.refreshUpdates);
    const started = useRef(Date.now());
    const failed = useRef(onFailed);
    useEffect(() => { failed.current = onFailed; }, [onFailed]);
    useEffect(() => {
        let stop = false;
        // The old server can still answer for a moment after "Restart now",
        // so the same version counts as "back" only once a request has failed
        // in between: then it is the old version put back after a failed
        // start, and its own note explains. A new version is back at once.
        let wentDown = false;
        const tick = async () => {
            if (stop) return;
            try {
                const v = await api.getVersion();
                if (v.version !== from || wentDown) { await reloadOntoNewBuild(); return; }
                // Still the old server, never gone: the updater may not have
                // started at all (a full disk), in which case the launcher
                // wrote a failed result and keeps this server running. Without
                // this look the dialog waited for a restart that never comes.
                const result = await api.getUpdates().then(s => s.install?.result, () => null);
                if (!stop && result && result.ok === false && (result.at ?? null) !== before) {
                    await refresh();
                    failed.current(result);
                    return;
                }
            } catch { wentDown = true; }
            if (Date.now() - started.current > 180_000) setSlow(true);
            setTimeout(tick, 1500);
        };
        const first = setTimeout(tick, 3000);
        return () => { stop = true; clearTimeout(first); };
    }, [from, before, refresh]);
    return (
        <Modal isOpen onClose={() => {}} closable={false} title={t("Installing Terramentor {{version}}", { version: unbroken(version) })} maxWidth="max-w-md">
            <div className="flex items-start gap-3 text-sm text-slate-700 dark:text-slate-200" role="status">
                <Loader2 className="w-5 h-5 motion-on:animate-spin shrink-0 text-accent-fg" aria-hidden="true" />
                <p>{slow
                    ? t("This is taking longer than usual. If Terramentor does not reopen, start it again from the Start menu or its folder.")
                    : t("Terramentor will close and open again by itself in a few seconds.")}</p>
            </div>
        </Modal>
    );
}
