import { useState, useRef, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { settingTargetId } from '../../utils/settingTarget';
import { useStore } from '../../store';
import { api } from '../../api';
import { Download, Upload, Trash2, MessageSquareWarning } from 'lucide-react';
import { Button, ButtonLink } from '../ui/Button';
import ActionLine, { ACTION_LINE_TEXT } from '../ui/ActionLine';
import { SettingGroup, SettingNote, SettingRow } from '../ui/SettingRow';
import { ListSection } from '../ui/List';
import { MainPage, SubPage, SubPageRow, useSubPage } from './SubPage';
import DesktopQuitScreen from '../DesktopQuitScreen';
import { IMPORT_ACCEPT, importNoRoom, importProjectFile, installedEditionOf } from '../../utils/projectFiles';
import ExportProjectModal from '../ExportProjectModal';
import ActivityLogPanel from './ActivityLogPanel';
import ThisComputerSection from './ThisComputerSection';
import ThisPhoneSection from './ThisPhoneSection';
import RecentlyDeletedSection from './RecentlyDeletedSection';
import DownloadsSection from './DownloadsSection';
import { phoneApp } from '../../phoneApp';
import AboutSection from './AboutSection';
import { useReloadOnReturn } from '../LoadFailed';
import { useServerDown } from '../../hooks/useServerDown';
import { useHeld } from '../../offline/downloads';
import { sizeOf } from '../projects/download';
import { failureText } from '../../utils/failureText';
import { fileNotice } from '../../utils/serverText';

/** Settings → Library & about: import and export, Anki, Recently deleted, what was
 *  downloaded to this device, where the library lives on this computer, the two local records, and the version. */
export default function LibrarySettings({ active }: { active: boolean }) {
    const { t: tr } = useTranslation();
    const openAnkiImport = useStore(s => s.openAnkiImport);
    const addToast = useStore(s => s.addToast);
    const openCourseUpdate = useStore(s => s.openCourseUpdate);
    const projects = useStore(s => s.projects);
    const loadProjects = useStore(s => s.loadProjects);
    const showConfirm = useStore(s => s.showConfirm);
    const sub = useSubPage();
    const held = useHeld();
    // Quit has been pressed (This computer) and the window is on its way out:
    // a screen waits for the server to be gone, and hands the app back if it is
    // still serving.
    const [quitting, setQuitting] = useState(false);
    const quitFailed = useCallback(() => {
        setQuitting(false);
        addToast('error', tr("Could not stop the app"));
    }, [addToast, tr]);

    // Import / Export
    const [importing, setImporting] = useState(false);
    const [showExport, setShowExport] = useState(false);
    const fileInputRef = useRef<HTMLInputElement>(null);

    // The visual-feedback log: how many drawings the learner has reported, and
    // how big the file is. Loaded when this section is looked at, not at mount —
    // it is a filesystem read for a panel most sessions never open.
    const [visualFeedback, setVisualFeedback] = useState<{ count: number; bytes: number; path: string; lastAt: string | null } | null>(null);
    // A read that failed says so, not "Checking…" for good, and is read again
    // once the computer answers.
    const [feedbackFailed, setFeedbackFailed] = useState<unknown>(null);
    const down = useServerDown();
    const [feedbackAttempt, setFeedbackAttempt] = useState(0);
    useEffect(() => {
        if (!active || sub !== 'records') return;
        api.visualFeedbackSummary()
            .then(summary => { setVisualFeedback(summary); setFeedbackFailed(null); })
            .catch(e => setFeedbackFailed(e ?? new Error('')));
    }, [active, sub, feedbackAttempt]);
    useReloadOnReturn(feedbackFailed != null && visualFeedback === null, () => setFeedbackAttempt(n => n + 1));

    const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        // Cleared at once so picking the same file again still fires onChange.
        e.target.value = '';
        if (!file) return;
        setImporting(true);
        try {
            // A newer edition of a course already here: the update preview.
            const edition = await installedEditionOf(file);
            if (edition) {
                openCourseUpdate(file, edition);
                return;
            }
            const result = await importProjectFile(file);
            await loadProjects();
            // What the importer changed on the way in (a dropped unsafe link, a
            // course already held, a card's missing media) is reported, never
            // silent; a library adds which of its projects did not come.
            const notes = (result.warnings ?? []).join('\n');
            const noRoom = importNoRoom(result);
            if (result.library) {
                const count = result.imported?.length ?? 1;
                addToast(result.failed?.length ? 'info' : 'success', tr("{{count}} courses imported", { count }), notes || undefined);
                if (noRoom) addToast('error', ...noRoom);
            } else if (notes) {
                addToast('info', tr("Imported \"{{name}}\" with {{count}} notes", { name: result.name, count: result.warnings!.length }), notes);
            } else {
                addToast('success', tr("Course \"{{name}}\" imported successfully", { name: result.name }));
            }
        } catch (e: any) {
            addToast('error', ...fileNotice(tr("The import didn't finish"), e));
        } finally {
            setImporting(false);
        }
    };

    return (
        <>
            <MainPage active={active}>
                {/* Picking a file IS the import, as on the Projects page. Which
                    course, the format and what to add are the Export dialog's,
                    one course at a time. Anki is beside it: it is what gives
                    someone arriving with a collection something to study. */}
                <input
                    ref={fileInputRef}
                    type="file"
                    accept={IMPORT_ACCEPT}
                    onChange={handleFileSelect}
                    className="hidden"
                />
                <SettingGroup title={tr("Backup and import")}>
                    <SettingRow
                        id={settingTargetId('import-export')}
                        label={tr("Course files")}
                        hint={tr("Export saves a course to a file: a backup, or a copy for another computer.")}
                        control={<div className="flex items-center gap-2 [&>*]:grow">
                        <Button
                            busy={importing}
                            onClick={() => fileInputRef.current?.click()}
                            icon={<Download className="w-4 h-4" aria-hidden="true" />}
                        >
                            {tr("Import")}
                        </Button>
                        <Button
                            disabled={projects.length === 0}
                            title={projects.length === 0 ? tr("No courses to export") : undefined}
                            onClick={() => setShowExport(true)}
                            icon={<Upload className="w-4 h-4" aria-hidden="true" />}
                        >
                            {tr("Export")}
                        </Button>
                        </div>}
                    />
                    <SettingRow
                        id={settingTargetId('anki')}
                        label={tr("Import an Anki deck")}
                        hint={tr("Your review history comes across intact.")}
                        control={
                            <Button onClick={() => openAnkiImport()}>
                                {tr("Choose file")}
                            </Button>
                        }
                    />
                    <SubPageRow to="deleted" hint={tr("Bring back what you deleted")} />
                </SettingGroup>
                {showExport && <ExportProjectModal isOpen onClose={() => setShowExport(false)} />}

                {/* The phone app keeps no course: its web view has no service worker to open one with. */}
                {!phoneApp() && <ListSection>
                    <SubPageRow
                        to="downloads"
                        hint={tr("Courses that open without a connection")}
                        value={held.length ? tr("{{count}} courses, {{size}}", { count: held.length, size: sizeOf(held) }) : undefined}
                    />
                </ListSection>}

                <ThisComputerSection active onQuit={() => setQuitting(true)} />

                <ThisPhoneSection active />

                <AboutSection />

                <ListSection>
                    <SubPageRow to="records" hint={tr("What the app has done, kept on this computer")} />
                </ListSection>
            </MainPage>

            <SubPage id="deleted" active={active}>
                <RecentlyDeletedSection active={active && sub === 'deleted'} />
            </SubPage>

            <SubPage id="downloads" active={active}>
                <DownloadsSection active={active && sub === 'downloads'} />
            </SubPage>

            {/* The two local records of what the app did, each laid out as name
                (+ switch), what it is, then count left and actions right. The
                only place that says where the two files live. Not "never sent
                anywhere": the visual feedback panel asks the learner to share
                its file, and both have a Download button for exactly that. */}
            <SubPage id="records" active={active}>
                <ListSection intro={tr("What the app has done, and your reports on visuals. Both stay on this computer unless you share them.")}>
                        <ActivityLogPanel />

                        {/* VISUAL FEEDBACK.

                            A diagram that renders and is WRONG is the one
                            failure this app cannot detect: nothing throws, every
                            gate has already passed it, and the only detector is
                            a person who knows what they were meant to be looking
                            at. The "Fix this" button on every visual writes what
                            they said, the drawing they said it about, and what
                            the model produced afterwards, into one local file.

                            The panel exists so that file is not a secret. It is
                            the learner's, it never leaves the machine on its
                            own, and the whole point of keeping it is that they
                            can choose to attach it to an issue — so the two
                            things to offer are the file and a way to delete it. */}
                        <section className="px-4 py-4">
                            <h3 className="flex items-center gap-2 font-medium text-strong">
                                <MessageSquareWarning className="w-4 h-4 shrink-0 text-accent-fg" aria-hidden="true" />
                                {tr("Visual feedback")}
                            </h3>
                            {/* ONE key, the button's name a placeholder:
                                a sentence built from three keys around a
                                bold "Fix this" gets its fragments
                                translated in English order in every
                                language. */}
                            <SettingNote className="mt-1">
                                {tr("Each time you press “{{fix}}” on a diagram, chart, animation or widget, your note and what the AI drew next are added to this file. Share it to get a bad drawing fixed for everyone.", { fix: tr("Fix this") })}
                            </SettingNote>
                            {/* The same foot as the log's: what is in the
                                file on the left, what you can do with it
                                on the right. */}
                            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
                                <div className={`${ACTION_LINE_TEXT} text-sm text-muted`}>
                                    {visualFeedback && visualFeedback.count > 0 ? (
                                        <>
                                            {/* A path is a place, not a fact to read:
                                                the file name and the size are the
                                                line; the whole path opens on demand
                                                instead of running `break-all` across
                                                the card. */}
                                            <p>
                                                <span className="font-medium text-normal">{tr("{{count}} reports", { count: visualFeedback.count })}</span>{' · '}
                                                <span className="whitespace-nowrap">{tr("· {{value}} KB", { value: (visualFeedback.bytes / 1024).toFixed(1) })}</span>
                                            </p>
                                            {/* The whole path, not a "Show the full path"
                                                disclosure: one opened inside this opened
                                                row was a block inside a block. */}
                                            <p className="mt-0.5 break-all"><code className="text-xs">{visualFeedback.path}</code></p>
                                        </>
                                    ) : (
                                        // The note above already says how a report
                                        // gets here; the empty state only says there
                                        // is none yet.
                                        <p>
                                            {visualFeedback === null
                                                ? feedbackFailed != null
                                                    ? (down ? tr("It loads by itself once your computer can be reached.") : failureText(feedbackFailed, tr("Couldn't check")))
                                                    : tr("Checking…")
                                                : tr("Nothing reported yet")}
                                        </p>
                                    )}
                                </div>
                                <ActionLine>
                                    <ButtonLink
                                        href="/api/visual-feedback/export"
                                        download="visual-feedback.jsonl"
                                        className={!visualFeedback?.count ? 'pointer-events-none opacity-45' : undefined}
                                        aria-disabled={!visualFeedback?.count}
                                        icon={<Download className="w-4 h-4" aria-hidden="true" />}
                                    >
                                        {tr("Download")}
                                    </ButtonLink>
                                    <Button
                                        variant="danger"
                                        disabled={!visualFeedback?.count}
                                        onClick={async () => {
                                            if (!(await showConfirm({
                                                title: tr("Delete the visual feedback file?"),
                                                message: tr("Every report you have written is removed from this machine. Download it first if you meant to share it."),
                                                confirmLabel: tr("Delete"),
                                                variant: 'danger',
                                            }))) return;
                                            try {
                                                await api.clearVisualFeedback();
                                                setVisualFeedback(await api.visualFeedbackSummary());
                                                addToast('success', tr("Visual feedback deleted"));
                                            } catch (e: any) {
                                                addToast('error', tr("Could not delete the file"), e?.message);
                                            }
                                        }}
                                        icon={<Trash2 className="w-4 h-4" aria-hidden="true" />}
                                    >
                                        {tr("Delete")}
                                    </Button>
                                </ActionLine>
                            </div>
                        </section>
                </ListSection>
            </SubPage>

            {/* Over every page: Quit is on This computer, and the window is on
                its way out. */}
            {quitting && <DesktopQuitScreen onStillRunning={quitFailed} />}
        </>
    );
}
