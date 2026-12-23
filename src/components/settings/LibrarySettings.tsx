import { useState, useRef, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { settingTargetId } from '../../utils/settingTarget';
import { useStore } from '../../store';
import { api } from '../../api';
import { ArrowDownUp, Download, Upload, Trash2, Layers, Terminal, MessageSquareWarning } from 'lucide-react';
import { Button, ButtonLink } from '../ui/Button';
import ActionLine, { ACTION_LINE_TEXT } from '../ui/ActionLine';
import { SettingNote, GROUP_CAPTION } from '../ui/SettingRow';
import { ExpandableSection } from '../ui/Disclosure';
import { cx } from '../ui/vocabulary';
import { IMPORT_ACCEPT, importNoRoom, importProjectFile, installedEditionOf } from '../../utils/projectFiles';
import ExportProjectModal from '../ExportProjectModal';
import ActivityLogPanel from './ActivityLogPanel';
import ThisComputerSection from './ThisComputerSection';
import RecentlyDeletedSection from './RecentlyDeletedSection';
import AboutSection from './AboutSection';
import { useReloadOnReturn } from '../LoadFailed';
import { useServerDown } from '../../hooks/useServerDown';
import { failureText } from '../../utils/failureText';
import { fileNotice } from '../../utils/serverText';

/** Settings → Library & about: import and export, Anki, Recently deleted, where the library
 *  lives on this computer, the two local records, and the version. */
export default function LibrarySettings({ active }: { active: boolean }) {
    const { t: tr } = useTranslation();
    const openAnkiImport = useStore(s => s.openAnkiImport);
    const addToast = useStore(s => s.addToast);
    const openCourseUpdate = useStore(s => s.openCourseUpdate);
    const projects = useStore(s => s.projects);
    const loadProjects = useStore(s => s.loadProjects);
    const showConfirm = useStore(s => s.showConfirm);
    // Quit has been pressed (This computer) and the window is on its way out:
    // About draws the screen that waits for the server to be gone, and hands
    // the app back if it is still serving.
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
        if (!active) return;
        api.visualFeedbackSummary()
            .then(summary => { setVisualFeedback(summary); setFeedbackFailed(null); })
            .catch(e => setFeedbackFailed(e ?? new Error('')));
    }, [active, feedbackAttempt]);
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
            addToast('error', ...fileNotice(tr("Import failed"), e));
        } finally {
            setImporting(false);
        }
    };

    return (
        <>
            <section id={settingTargetId('import-export')} className={active ? 'mb-section' : 'hidden'}>
                <h2 className={GROUP_CAPTION}>{tr("Import & Export")}</h2>
                <div className="mb-2 px-1">
                    <SettingNote>
                        {tr("A .studyvault keeps media and files too; a .json file keeps only the structure.")}
                    </SettingNote>
                </div>
                {/* ONE row, shaped like the Anki row below: what it is on
                    the left, Import and Export side by side on the right.
                    Picking a file IS the import, as on the Projects page,
                    with no second step. Which project, the format and what to add are the
                    project card's Export dialog, opened from here too.
                    Narrow, the buttons go under the text and share that line. */}
                <input
                    ref={fileInputRef}
                    type="file"
                    accept={IMPORT_ACCEPT}
                    onChange={handleFileSelect}
                    className="hidden"
                />
                <div className="bg-white dark:bg-slate-800 rounded-xl shadow-sm p-4 flex flex-wrap items-center gap-x-4 gap-y-3">
                    <div className={cx('flex items-center gap-4', ACTION_LINE_TEXT)}>
                        <div className="p-2 bg-accent rounded-lg shrink-0">
                            <ArrowDownUp className="w-5 h-5 text-white" aria-hidden="true" />
                        </div>
                        <div className="min-w-0">
                            <p className="font-semibold text-slate-900 dark:text-white">{tr("Course files")}</p>
                            <p className="text-sm text-slate-500 dark:text-slate-400">{tr(".studyvault or .json")}</p>
                        </div>
                    </div>
                    <ActionLine>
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
                    </ActionLine>
                </div>
                {showExport && <ExportProjectModal isOpen onClose={() => setShowExport(false)} />}
            </section>

            {/* Anki import gets its own section rather than a third
                card in the grid above: it is the front door for
                people arriving with an existing collection, and
                burying it next to "export as JSON" would hide the
                one thing that gives a new user content on day one. */}
            <section id={settingTargetId('anki')} className={active ? 'mb-section' : 'hidden'}>
                <h2 className={GROUP_CAPTION}>{tr("Coming from Anki?")}</h2>
                <div className="mb-2 px-1">
                    <SettingNote>
                        {tr("Your review history comes across intact.")}
                    </SettingNote>
                </div>
                <div className="bg-white dark:bg-slate-800 rounded-xl p-4 shadow-sm flex flex-wrap items-center gap-x-4 gap-y-3">
                    <div className={cx('flex items-center gap-4', ACTION_LINE_TEXT)}>
                        <div className="p-2 bg-accent rounded-lg shrink-0">
                            <Layers className="w-5 h-5 text-white" aria-hidden="true" />
                        </div>
                        <div className="min-w-0">
                            <p className="font-semibold text-slate-900 dark:text-white">{tr("Import an Anki deck")}</p>
                            <p className="text-sm text-slate-500 dark:text-slate-400">
                                {tr(".apkg file · you see a preview before anything is added")}
                            </p>
                        </div>
                    </div>
                    <ActionLine>
                        <Button onClick={() => openAnkiImport()} variant="primary">
                            {tr("Choose file")}
                        </Button>
                    </ActionLine>
                </div>
            </section>

            <RecentlyDeletedSection active={active} />

            <ThisComputerSection active={active} onQuit={() => setQuitting(true)} />

            {/* The version and the update check before the records: a reader
                looking for the version stops at the first collapsed row. */}
            <AboutSection active={active} quitting={quitting} onStillRunning={quitFailed} />

            {/* RECORDS & DIAGNOSTICS: the two local records of what the
                app did, collapsed because they are read when something
                needs checking, not on a skim. Open, it is ONE card with
                a hairline between the records, each laid out as name
                (+ switch), what it is, then count left and actions
                right. No card nested in a card. */}
            <div className={active ? 'mb-section' : 'hidden'}>
                <ExpandableSection
                    icon={Terminal}
                    title={tr("Records & diagnostics")}
                    // The only place this section says where the two
                    // files live; the notes below do not repeat it. Not
                    // "never sent anywhere": the visual feedback panel
                    // asks the learner to share its file, and both have
                    // a Download button for exactly that.
                    desc={tr("What the app has done, and your reports on visuals. Both stay on this computer unless you share them.")}
                    flushBody
                >
                    <div className="divide-y divide-slate-100 dark:divide-slate-700/60">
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
                            <h3 className="flex items-center gap-2 font-medium text-slate-900 dark:text-white">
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
                                <div className={`${ACTION_LINE_TEXT} text-sm text-slate-500 dark:text-slate-400`}>
                                    {visualFeedback && visualFeedback.count > 0 ? (
                                        <>
                                            {/* A path is a place, not a fact to read:
                                                the file name and the size are the
                                                line; the whole path opens on demand
                                                instead of running `break-all` across
                                                the card. */}
                                            <p>
                                                <span className="font-medium text-slate-700 dark:text-slate-200">{tr("{{count}} reports", { count: visualFeedback.count })}</span>{' · '}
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
                    </div>
                </ExpandableSection>
            </div>
        </>
    );
}
