import { lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, BookPlus, ChevronRight, FileText, Loader2, Search, WifiOff } from 'lucide-react';
import { api } from '../../api';
import { openOverlays } from '../../hooks/dialogHistory';
import { useAppNavigate } from '../../hooks/useAppNavigate';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { useServerDown } from '../../hooks/useServerDown';
import i18n from '../../i18n';
import { onShared, phoneApp, type SharedFile } from '../../phoneApp';
import { useStore } from '../../store';
import type { Project, UploadedDocument } from '../../types';
import { humanSize } from '../../utils/fileSize';
import { scrollIntoViewWithin } from '../../utils/scrollWithin';
import { isUnreached } from '../../utils/serverReach';
import { uploadBatches } from '../../utils/uploadLimits';
import { serverText } from '../../utils/serverText';
import { reportAdded, uploadFailure, VAULT_CHANGED } from '../../utils/vaultFiles';
import CourseTile from '../CourseTile';
import ChoiceTile from '../creation/ChoiceTile';
import { giveFormFiles } from '../creation/formFiles';
import { LoadFailed, useReloadOnReturn } from '../LoadFailed';
import Modal from '../Modal';
import { Button } from '../ui/Button';
import { TextInput } from '../ui/Field';
import ProgressBar from '../ui/ProgressBar';
import { cx, FOCUS_RING } from '../ui/vocabulary';

const NewProjectModal = lazy(() => import('../NewProjectModal'));

/** Over a dialog or a review session that is open when the file arrives. */
const LAYER = 'z-[70]';
/** Up to this many courses are found by looking; more get a search field. */
const SEARCH_FROM = 9;
/** Large text on a small screen: the names keep the width, and the drawings beside them go. */
const WORDS_FIRST = '[@container(max-width:14rem)]:hidden';

interface Item extends Pick<SharedFile, 'id' | 'name' | 'size'> { file: File }

type Step =
    | { at: 'ask' }
    | { at: 'sending'; course: Project; items: Item[] }
    | { at: 'failed'; course: Project; items: Item[]; why: string };

/** The phone may let its copy go: the file is somewhere else now, or not wanted. */
const release = (id: string) => { void phoneApp()?.sharedDone({ id }).catch(() => { /* the app drops it by itself later */ }); };

/**
 * A PDF another app shared with this one: what is it for, a new course or one
 * the learner has? The phone keeps its copy until the file is in the course, or
 * the New course window with it in is closed, so an app that ends half way asks
 * again at the next start.
 */
export default function SharedPdf() {
    const { t } = useTranslation();
    const navigate = useAppNavigate();
    const down = useServerDown();
    const projects = useStore(s => s.projects);
    const loadError = useStore(s => s.projectsLoadError);
    const loadProjects = useStore(s => s.loadProjects);
    // Not over the first steps of a new library, nor before the courses to pick from are known.
    const canAsk = useStore(s => s.authChecked && s.welcome === 'done' && (s.projectsLoaded || !!s.projectsLoadError));

    const [items, setItems] = useState<Item[]>([]);
    const [step, setStep] = useState<Step>({ at: 'ask' });
    /** How much of the upload is sent, 0 to 1. */
    const [sent, setSent] = useState(0);
    /** Closed while the site reads what it was sent: a toast says how it ended. */
    const [hidden, setHidden] = useState(false);
    const hiddenNow = useRef(hidden);
    hiddenNow.current = hidden;
    const [form, setForm] = useState(false);
    const [query, setQuery] = useState('');
    /** The question's height, kept by the steps after it and by a filtered list. */
    const [height, setHeight] = useState<number>();
    const body = useRef<HTMLDivElement>(null);
    const listId = useId();

    const drop = (gone: Item[]) => setItems(prev => prev.filter(i => !gone.includes(i)));
    const letGo = (gone: Item[]) => {
        gone.forEach(i => release(i.id));
        drop(gone);
    };

    // The phone holds one file at a time and gives an address that is good for
    // one read and ends the one before it. So one question at a time, and what
    // it gives is read into the page at once.
    const alive = useRef(false);
    const known = useRef(new Set<string>());
    const looking = useRef(false);
    const again = useRef(false);
    const look = useCallback(async () => {
        again.current = true;
        if (looking.current) return;
        looking.current = true;
        while (again.current && alive.current) {
            again.current = false;
            const file = await phoneApp()?.shared().then(s => s.file, () => null);
            if (!file || known.current.has(file.id)) continue;
            try {
                const res = await fetch(file.url);
                if (!res.ok) throw new Error(`Error ${res.status}`);
                const bytes = await res.blob();
                known.current.add(file.id);
                setItems(prev => [...prev, { id: file.id, name: file.name, size: file.size, file: new File([bytes], file.name, { type: 'application/pdf' }) }]);
            } catch {
                // Asked again meanwhile: what the phone holds now is read at its new address.
                if (again.current) continue;
                known.current.add(file.id);
                release(file.id);
                useStore.getState().addToast('error', i18n.t("Couldn't read \"{{title}}\". Share it with the app again.", { title: file.name }));
            }
        }
        looking.current = false;
    }, []);
    useEffect(() => {
        alive.current = true;
        void look();
        const stop = onShared(() => void look());
        return () => { alive.current = false; stop(); };
    }, [look]);

    const open = canAsk && !hidden && (items.length > 0 || step.at !== 'ask');
    useReloadOnReturn(open && !!loadError, loadProjects);

    const sending = useRef<AbortController | null>(null);
    useEffect(() => () => sending.current?.abort(), []);

    const send = async (course: Project, batch: Item[]) => {
        const stop = new AbortController();
        sending.current = stop;
        setSent(0);
        setStep({ at: 'sending', course, items: batch });
        const total = batch.reduce((sum, i) => sum + i.file.size, 0) || 1;
        const added: UploadedDocument[] = [];
        let left = batch;
        let before = 0;
        let why = '';
        let full: UploadedDocument | undefined;
        try {
            for (const part of uploadBatches(batch, i => i.file.size)) {
                const size = part.reduce((sum, i) => sum + i.file.size, 0);
                const { documents } = await api.uploadDocumentFiles(part.map(i => i.file), {
                    projectId: course.id, signal: stop.signal, onProgress: f => setSent((before + f * size) / total),
                });
                added.push(...documents);
                before += size;
                // One answer for each file, in their order. A file the library had no room for can be sent again.
                const taken = part.filter((_, n) => documents[n]?.reason !== 'no_room');
                full = documents.filter(d => d.reason === 'no_room').pop() ?? full;
                left = left.filter(i => !taken.includes(i));
                letGo(taken);
            }
        } catch (e) {
            if (!stop.signal.aborted) why = uploadFailure(e);
        }
        const stopped = stop.signal.aborted;
        // Said beside the files themselves, unless something else is said there.
        const noRoom = !why && !stopped && full ? serverText(full) : undefined;
        if (noRoom) why = noRoom;
        const elsewhere = hiddenNow.current || openOverlays() > 1;
        if (!stopped) {
            setHidden(false);
            setStep(why ? { at: 'failed', course, items: left, why } : { at: 'ask' });
        }
        // Stopped half way: what is in the course by then is said all the same.
        if (!added.length) return;
        // The course's files open by themselves, unless the learner has gone on with something else.
        const there = `/project/${course.id}/vault`;
        reportAdded(noRoom ? added.filter(d => d.reason !== 'no_room') : added, elsewhere && !why && !stopped ? { label: t("Open"), run: () => navigate(there) } : undefined);
        window.dispatchEvent(new Event(VAULT_CHANGED));
        if (!why && !stopped && !elsewhere && added.some(d => d.ok)) navigate(there);
    };

    const choose = (course: Project) => {
        // What the question took on the screen, not the whole length of a long list.
        const box = body.current, pane = box?.parentElement;
        if (box && pane) setHeight(box.offsetHeight - (pane.scrollHeight - pane.clientHeight));
        void send(course, items);
    };
    const stopSending = () => { sending.current?.abort(); setStep({ at: 'ask' }); };
    const newCourse = () => {
        // A New course window that is open takes them; else one opens with them in it.
        const given = items;
        if (!giveFormFiles(given.map(i => i.file), () => given.forEach(i => release(i.id)))) setForm(true);
        drop(given);
    };
    const close = () => {
        if (step.at === 'sending') {
            if (sent >= 1) setHidden(true);
            return;
        }
        letGo(step.at === 'failed' ? step.items : items);
        setStep({ at: 'ask' });
    };

    // A step is read from its top; what went wrong is in sight at any text size.
    useLayoutEffect(() => {
        const pane = body.current?.parentElement;
        if (!pane) return;
        pane.scrollTop = 0;
        if (step.at === 'failed') scrollIntoViewWithin(pane.querySelector<HTMLElement>('[role="alert"]'), { boundary: pane });
    }, [step.at]);
    // The button pressed is gone in the next step, and the focus with it.
    useEffect(() => {
        if (open && !document.activeElement?.closest('[role="dialog"]')) body.current?.focus({ preventScroll: true });
    }, [open, step.at]);
    // The next question starts from its own height and an empty search.
    useEffect(() => { if (!open || step.at === 'ask') { setHeight(undefined); setQuery(''); } }, [open, step.at]);

    const courses = projects.filter(p => p.status !== 'archived' && !p.creation_state);
    const wanted = query.trim().toLocaleLowerCase();
    const shown = wanted ? courses.filter(p => p.name.toLocaleLowerCase().includes(wanted)) : courses;
    const asked = step.at === 'ask' ? items : step.items;
    const one = asked.length === 1;

    const footer = step.at === 'failed' ? (
        <>
            <Button variant="quiet" onClick={close}>{t("Cancel")}</Button>
            <Button variant="primary" onClick={() => void send(step.course, step.items)}>{t("Try again")}</Button>
        </>
    ) : step.at === 'sending' && sent >= 1 ? <Button variant="quiet" onClick={close}>{t("Close")}</Button>
        : <Button variant="quiet" onClick={step.at === 'sending' ? stopSending : close}>{t("Cancel")}</Button>;

    return (
        <>
            <Modal
                isOpen={open}
                onClose={close}
                onBack={step.at === 'failed' ? () => setStep({ at: 'ask' }) : undefined}
                title={step.at !== 'ask' ? t("Add to a course") : one ? t("What is this PDF for?") : t("What are these PDFs for?")}
                maxWidth="max-w-lg"
                layer={LAYER}
                closeButton={false}
                footer={footer}
            >
                <div ref={body} tabIndex={-1} className="flex flex-col gap-4 outline-none [container-type:inline-size] [&:lang(ja)]:[word-break:auto-phrase]" style={{ minHeight: height }}>
                    <ul className="flex flex-col gap-3">
                        {asked.map(i => <FileRow key={i.id} item={i} />)}
                    </ul>

                    {step.at === 'ask' ? (
                        <>
                            {down ? <Notice text={t("The app could not reach the site. Check the connection and try again.")} />
                                : loadError && !isUnreached(loadError) ? <LoadFailed compact title={t("Couldn't load your courses")} waiting={t("Waiting for your courses")} error={loadError} onRetry={() => loadProjects()} />
                                : null}
                            <ChoiceTile
                                icon={<BookPlus className="h-5 w-5" aria-hidden="true" />}
                                title={t("New course")}
                                line={one ? t("From this file.") : t("From these files.")}
                                disabled={down}
                                onClick={newCourse}
                            />
                            {courses.length > 0 && (
                                <section aria-labelledby={listId}>
                                    <h3 id={listId} className="mb-2 text-base font-medium text-strong">{t("Add to a course")}</h3>
                                    {courses.length >= SEARCH_FROM && (
                                        <div className="mb-2">
                                            <TextInput
                                                type="search"
                                                icon={<Search className="h-4 w-4" />}
                                                value={query}
                                                placeholder={t("Search courses")}
                                                aria-label={t("Search courses")}
                                                onChange={e => { setHeight(h => h ?? body.current?.offsetHeight); setQuery(e.target.value); }}
                                            />
                                        </div>
                                    )}
                                    {shown.length > 0 ? (
                                        <ul className="divide-y divide-hairline overflow-hidden rounded-xl border border-line">
                                            {shown.map(p => (
                                                <li key={p.id}>
                                                    <button
                                                        type="button"
                                                        data-row="course"
                                                        disabled={down}
                                                        onClick={() => choose(p)}
                                                        className={cx('flex min-h-14 w-full items-center gap-4 px-4 py-2 text-start transition-colors can-hover:hover:bg-hover disabled:opacity-45', FOCUS_RING, 'focus-visible:ring-inset')}
                                                    >
                                                        <CourseName course={p} />
                                                        <ChevronRight className={cx('h-5 w-5 shrink-0 text-faint', WORDS_FIRST)} aria-hidden="true" />
                                                    </button>
                                                </li>
                                            ))}
                                        </ul>
                                    ) : (
                                        <p role="status" className="py-2 text-base text-secondary">{t("No course matches “{{query}}”.", { query: query.trim() })}</p>
                                    )}
                                </section>
                            )}
                        </>
                    ) : (
                        <>
                            <div className="flex min-h-14 items-center gap-4 rounded-xl border border-line px-4 py-2">
                                <CourseName course={step.course} />
                            </div>
                            {step.at === 'failed' ? (
                                <p role="alert" className="flex gap-2 text-base text-danger">
                                    <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
                                    <span className="min-w-0 break-words">{step.why}</span>
                                </p>
                            ) : (
                                <Sending sent={sent} />
                            )}
                        </>
                    )}
                </div>
            </Modal>
            {form && <Suspense fallback={null}><NewProjectModal isOpen draft={null} toForm layer={LAYER} onClose={() => setForm(false)} /></Suspense>}
        </>
    );
}

function FileRow({ item }: { item: Item }) {
    const fmt = useNumberFormat();
    return (
        <li className="flex items-center gap-4 px-4">
            <span className={cx('flex w-11 shrink-0 justify-center text-muted', WORDS_FIRST)}><FileText className="h-7 w-7" aria-hidden="true" /></span>
            <span className="min-w-0 flex-1">
                <span className="line-clamp-2 break-words text-base font-medium text-strong"><bdi>{item.name}</bdi></span>
                <span className="block text-sm text-muted">{humanSize(item.size, fmt)}</span>
            </span>
        </li>
    );
}

function CourseName({ course }: { course: Project }) {
    return (
        <>
            <span className={cx('flex w-11 shrink-0 justify-center', WORDS_FIRST)}><CourseTile icon={course.icon} color={course.color} /></span>
            <span className="min-w-0 flex-1 line-clamp-2 break-words text-base text-strong"><bdi>{course.name}</bdi></span>
        </>
    );
}

/** How far the upload is; once all of it is there, the site still has to read it. */
function Sending({ sent }: { sent: number }) {
    const { t } = useTranslation();
    const fmt = useNumberFormat();
    const percent = Math.floor(sent * 100);
    return (
        <div>
            <ProgressBar decorative value={percent} minVisible={2} />
            <p role="status" className="mt-2 flex items-center gap-2 text-base text-secondary">
                {sent >= 1 && <Loader2 className="h-5 w-5 shrink-0 animate-spin text-accent-fg" aria-hidden="true" />}
                {sent >= 1 ? t("Processing…") : t("Uploading {{percent}}%", { percent: fmt(percent) })}
            </p>
        </div>
    );
}

function Notice({ text }: { text: string }) {
    return (
        <p role="status" className="flex gap-2 text-base text-normal">
            <WifiOff className="mt-0.5 h-5 w-5 shrink-0 text-warning" aria-hidden="true" />
            <span className="min-w-0">{text}</span>
        </p>
    );
}
