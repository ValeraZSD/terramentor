/**
 * The parts of a course's files, ticked when the course teaches them
 * (server/courseParts.js). Changing the ticks and pressing the button changes
 * the course; anything that would be taken out is shown first, and every change
 * can be undone.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronRight, Loader2 } from 'lucide-react';
import Modal from '../Modal';
import Checkbox from '../Checkbox';
import ActionLine from '../ui/ActionLine';
import { Button, IconButton } from '../ui/Button';
import { api } from '../../api';
import { refreshCourse, useStore } from '../../store';
import { failureText } from '../../utils/failureText';
import { isolate } from '../../utils/direction';
import { num } from '../../utils/numberFormat';
import { scrollIntoViewWithin } from '../../utils/scrollWithin';
import { continueCreationForProject, redrawFinishedRuns, useCreationRuns } from './creationRuns';
import type { CoursePart, CourseParts as Parts, CoursePartsPlan } from '../../types';

interface CourseRef { id: number; name: string; color: string }

/** After a change or its undo: the course, its outline and its figures. */
async function reread(projectId: number) {
    await useStore.getState().loadProjects({ silent: true });
    await Promise.all([refreshCourse(), redrawFinishedRuns(projectId)]);
}

/** The rows of one file that show: a row is hidden while any row above it is folded. */
function shown(parts: CoursePart[], file: number, open: Set<string>) {
    const out: { part: CoursePart; key: string; folds: boolean }[] = [];
    let folded: number | null = null;
    parts.forEach((part, i) => {
        if (folded != null && part.depth > folded) return;
        folded = null;
        const key = `${file}:${i}`;
        const folds = (parts[i + 1]?.depth ?? -1) > part.depth;
        out.push({ part, key, folds });
        if (folds && !open.has(key)) folded = part.depth;
    });
    return out;
}

/** Folded rows that hold both ticked and unticked parts start open: the mix is what there is to see. */
function mixedRows(data: Parts) {
    const on = new Set(data.picked);
    return new Set(data.files.flatMap(f => f.parts.map((p, i) => (p.units.some(u => on.has(u)) && p.units.some(u => !on.has(u)) ? `${f.documentId}:${i}` : ''))).filter(Boolean));
}

/** The rows an opened part just showed come into view, with the part itself above them. */
function showRows(row: HTMLElement | null, depth: number) {
    requestAnimationFrame(() => {
        let end = row;
        while (end?.nextElementSibling instanceof HTMLElement && Number(end.nextElementSibling.dataset.depth) > depth) end = end.nextElementSibling;
        const boundary = row?.closest<HTMLElement>('[role="dialog"]') ?? null;
        for (const el of [end, row]) scrollIntoViewWithin(el, { boundary });
    });
}

function TitleList({ heading, titles, topics, note }: { heading: string; titles: string[]; topics?: number[]; note?: string }) {
    const { t } = useTranslation();
    if (!titles.length) return null;
    return (
        <section>
            <h3 className="text-help font-medium text-secondary">{heading}</h3>
            <ul className="mt-1.5 list-disc space-y-1 ps-5 text-body text-primary">
                {titles.map((title, i) => (
                    <li key={i} className="break-words">
                        <bdi>{title}</bdi>
                        {(topics?.[i] ?? 1) > 1 && <span className="ms-2 whitespace-nowrap text-caption text-muted">{t("{{count}} topics", { count: topics![i] })}</span>}
                    </li>
                ))}
            </ul>
            {note && <p className="mt-1.5 text-help text-muted">{note}</p>}
        </section>
    );
}

/** One box and its title: a part, or a whole file (`whole`) over its parts. */
function PartRow({ part, picked, disabled, onTick, pages, note, whole = false }: {
    part: Pick<CoursePart, 'title' | 'units'>; picked: Set<string>; disabled: boolean; onTick: (units: string[], on: boolean) => void; pages?: string; note?: string; whole?: boolean;
}) {
    const on = part.units.filter(u => picked.has(u)).length;
    return (
        <label className={`flex min-w-0 flex-1 items-start gap-3 py-1.5 touch:py-2.5 ${disabled ? '' : 'cursor-pointer'}`}>
            <Checkbox className="mt-0.5" checked={on === part.units.length} indeterminate={on > 0 && on < part.units.length}
                disabled={disabled} onChange={v => onTick(part.units, v)} />
            <span className={`min-w-0 flex-1 text-body text-primary ${whole ? 'font-medium' : ''}`}>
                <bdi className="break-words">{part.title}</bdi>
                {pages && <span className="ms-2 whitespace-nowrap text-caption text-muted">{pages}</span>}
                {note && <span className="block break-words text-help text-muted">{note}</span>}
            </span>
        </label>
    );
}

export default function CourseParts({ course, onClose }: { course: CourseRef; onClose: () => void }) {
    const { t } = useTranslation();
    const addToast = useStore(s => s.addToast);
    const [data, setData] = useState<Parts | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    const [picked, setPicked] = useState<Set<string>>(new Set());
    const [open, setOpen] = useState<Set<string>>(new Set());
    const [review, setReview] = useState<CoursePartsPlan | null>(null);
    const [busy, setBusy] = useState(false);

    // Only the last read counts: an earlier one landing late would undo what was ticked since.
    const last = useRef(0);
    const read = useCallback(async () => {
        const mine = ++last.current;
        setFailed(null);
        try {
            const next = await api.getCourseParts(course.id);
            if (mine !== last.current) return;
            setData(next);
            setPicked(new Set(next.picked));
            setOpen(mixedRows(next));
        } catch (e) {
            if (mine === last.current) setFailed(failureText(e, '') || t("Couldn't read the files"));
        }
    }, [course.id, t]);
    useEffect(() => { void read(); }, [read]);

    const changed = !!data && (picked.size !== data.picked.length || data.picked.some(u => !picked.has(u)));
    const locked = data?.locked ?? null;

    const tick = (units: string[], on: boolean) => setPicked(prev => {
        const next = new Set(prev);
        for (const u of units) if (on) next.add(u); else next.delete(u);
        return next;
    });

    /** False when it could not be undone. */
    const undo = async (id: number) => {
        let ok = true;
        try {
            const r = await api.undoAssistantEdit(id);
            if (r.kept?.length) addToast('info', t("Kept as they are now: {{titles}}. The rest is back as it was.", { titles: r.kept.join(', ') }));
            else addToast('success', t("Undone"));
        } catch (e) {
            addToast('error', t("Couldn't undo that"), failureText(e, '') || undefined);
            ok = false;
        }
        await reread(course.id);
        return ok;
    };

    const apply = async (plan: CoursePartsPlan) => {
        setBusy(true);
        try {
            const done = await api.applyCourseParts(course.id, [...picked], plan.stamp);
            // Undo has to wait until the new parts are written: it is in this dialog then.
            if (done.writes && !useCreationRuns.getState().viewing) addToast('info', t("Writing the topics…"));
            else if (!done.writes) addToast('success', t("Course changed"), undefined, { label: t("Undo"), run: async () => { await undo(done.id); } });
            await reread(course.id);
            onClose();
            if (done.writes === 'outline') continueCreationForProject(course.id, course.name, course.color, true);
        } catch (e) {
            const err = e as { status?: number; data?: { preview?: CoursePartsPlan } };
            // The course moved since the preview: show what the change would do now.
            if (err.status === 409 && err.data?.preview) setReview(err.data.preview);
            else addToast('error', t("Couldn't change the course"), failureText(e, '') || undefined);
        } finally {
            setBusy(false);
        }
    };

    // Adding alone goes straight through; taking anything out is shown first.
    const change = async () => {
        setBusy(true);
        try {
            const plan = await api.previewCourseParts(course.id, [...picked]);
            if (plan.remove.length || plan.keep.length || (plan.write.length && plan.ai === false)) { setReview(plan); setBusy(false); }
            else await apply(plan);
        } catch (e) {
            addToast('error', t("Couldn't change the course"), failureText(e, '') || undefined);
            setBusy(false);
        }
    };

    const needsModel = !!review?.write.length && review.ai === false;
    const pages = (p: CoursePart) => (p.from == null ? '' : p.to != null && p.to !== p.from
        ? t("pp. {{from}}–{{to}}", { from: num(p.from), to: num(p.to) })
        : t("p. {{page}}", { page: num(p.from) }));

    return (
        <Modal isOpen onClose={onClose} title={review ? t("What changes") : t("Parts of your files")} maxWidth="max-w-md" className="h-[36rem]"
            onBack={review ? () => setReview(null) : undefined}
            footer={data && !locked ? <>
                <Button variant="quiet" onClick={onClose}>{t("Cancel")}</Button>
                <Button variant="primary" busy={busy} disabled={busy || (review ? needsModel : !changed || !picked.size)}
                    onClick={() => { void (review ? apply(review) : change()); }}>{t("Apply")}</Button>
            </> : <>
                <Button variant="quiet" onClick={onClose}>{t("Close")}</Button>
                {failed && <Button variant="primary" onClick={() => { void read(); }}>{t("Try again")}</Button>}
            </>}>
            {failed ? (
                <p className="py-10 text-center text-body text-secondary" role="alert">{failed}</p>
            ) : !data ? (
                <p className="flex items-center justify-center gap-2 py-10 text-body text-muted" role="status">
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{t("Reading your files…")}
                </p>
            ) : review ? (
                <div className="space-y-4">
                    <TitleList heading={t("Will be added")} titles={review.add}
                        note={needsModel ? t("Connect a model to write these.") : undefined} />
                    <TitleList heading={t("Will be removed")} titles={review.remove} topics={review.removeTopics}
                        note={[review.cards ? t("{{value}} cards go with them.", { count: review.cards, value: num(review.cards) }) : '', t("You can bring them back from Recently deleted in Settings.")].filter(Boolean).join(' ')} />
                    <TitleList heading={t("Kept, because you studied them")} titles={review.keep}
                        note={review.skip.length ? t("Those not finished are marked Skipped.") : undefined} />
                </div>
            ) : (
                <div className="space-y-4">
                    {locked && <p className="text-body text-secondary">{locked === 'writing' ? t("This course is being written. Its parts can be changed when that is done.") : t("This course is not finished yet. Its parts can be changed once it is.")}</p>}
                    {/* Above the parts: under a long book nobody would find it. */}
                    {data.undo != null && locked !== 'writing' && (
                        <div className="space-y-1.5">
                            <ActionLine><Button size="sm" disabled={changed || busy} onClick={() => { const { id } = data.undo!; setData(null); void undo(id).then(ok => (ok ? onClose() : read())); }}>{t("Undo the last change")}</Button></ActionLine>
                            {data.undo.added.length > 0 && <p className="break-words text-help text-muted">{t("Added: {{titles}}", { titles: data.undo.added.map(isolate).join('\u00a0· ') })}</p>}
                            {data.undo.removed.length > 0 && <p className="break-words text-help text-muted">{t("Removed: {{titles}}", { titles: data.undo.removed.map(isolate).join('\u00a0· ') })}</p>}
                        </div>
                    )}
                    {!data.files.length && !locked && <p className="py-6 text-center text-body text-muted">{t("This course has no files to choose parts from.")}</p>}
                    {data.files.map(file => (
                        <section key={file.documentId}>
                            <PartRow part={{ title: file.title, units: file.parts.flatMap(p => p.units) }} picked={picked} disabled={!!locked || busy} onTick={tick} whole />
                            <ul className="mt-1 border-t border-line pt-1">
                                {file.parts.length > 1 && shown(file.parts, file.documentId, open).map(({ part, key, folds }) => {
                                    return (
                                        <li key={key} data-depth={part.depth} aria-level={part.depth + 1} className="flex items-start gap-1" style={{ paddingInlineStart: `${part.depth * 1.5}rem` }}>
                                            <PartRow part={part} picked={picked} disabled={!!locked || busy} onTick={tick} pages={pages(part)}
                                                note={part.kept.length && !(folds && open.has(key)) && !part.units.some(u => picked.has(u)) ? t("Kept: {{titles}}", { titles: part.kept.map(isolate).join('\u00a0· ') }) : undefined} />
                                            {folds && <IconButton size="sm" label={t("Parts of {{name}}", { name: part.title })} aria-expanded={open.has(key)}
                                                tooltip={false} className="mt-px touch:mt-0" icon={open.has(key) ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                                                onClick={e => {
                                                    if (!open.has(key)) showRows(e.currentTarget.closest('li'), part.depth);
                                                    setOpen(prev => { const next = new Set(prev); if (!next.delete(key)) next.add(key); return next; });
                                                }} />}
                                        </li>
                                    );
                                })}
                            </ul>
                        </section>
                    ))}
                    {data.missing.length > 0 && (
                        <p className="break-words text-help text-muted">{t("From a file no longer in the course: {{titles}}", { titles: data.missing.map(isolate).join(', ') })}</p>
                    )}
                </div>
            )}
        </Modal>
    );
}
