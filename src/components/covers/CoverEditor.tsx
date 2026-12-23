import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, Loader2, Trash2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api, type CoverSet, type FoundPicture } from '../../api';
import { useStore } from '../../store';
import type { Flashcard } from '../../types';
import { useDialogFocus } from '../../hooks/useDialogFocus';
import { usePortalAccent } from '../../hooks/usePortalAccent';
import { useStudyClock } from '../../hooks/useStudyClock';
import { useElementWidth } from '../../hooks/useElementWidth';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useRootFontSize } from '../../hooks/useRootFontSize';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { useTapGuard } from '../../hooks/useTapGuard';
import { Button, IconButton } from '../ui/Button';
import { DialogFooter, FILL_OVERLAY, FILL_PANEL } from '../ui/Dialog';
import { Field, TextArea, TextInput } from '../ui/Field';
import { LoadFailed } from '../LoadFailed';
import Switch from '../ui/Switch';
import { cx } from '../ui/vocabulary';
import { COVER_NAME_MAX, coverParts, labelsLeft, labelUnder, nextCoverNumber, type Box, type Cover, type FoundLabel, type NewPicture } from '../../utils/covers';
import { openFound } from '../../utils/openPicture';
import { scrollIntoViewWithin } from '../../utils/scrollWithin';
import CoverPictureStep from './CoverPictureStep';
import type { PictureSearch } from './FindPictures';
import CoverStage from './CoverStage';

/** From this width the list stands beside the picture, in rem. */
const SIDE_REM = 46;

/** The drawing with every part's name as it stands now: Undo takes back covers, not typing. */
const withNamesOf = (was: Cover[], now: Cover[]): Cover[] => {
    // By part, not by cover: two covers can be one part, and only one of them may carry its name.
    const names = new Map(coverParts(now).map(p => [p.n, p.name]));
    return was.map(s => (names.has(s.n) ? { ...s, name: names.get(s.n) } : s));
};

/**
 * Cards from a picture: choose it, cover its parts, name them. Each covered
 * part is one card. The same dialog edits them later, from any card of the
 * picture: `card` instead of `nodeId`. Several pictures found at once are
 * covered one after another, each saved before the next opens.
 *
 * Saving an edit keeps every card whose part still stands, with its reviews;
 * the line above the buttons says how many cards the save adds and deletes.
 */
export default function CoverEditor({ nodeId, topicTitle = '', card, onClose, onSaved, onDeleted }: {
    /** The topic new cards go to. */
    nodeId?: number;
    /** Its title, which the picture search starts from. */
    topicTitle?: string;
    /** A card of the picture to edit. */
    card?: Flashcard;
    onClose: () => void;
    /** The picture's cards as they are now saved, new ones too. */
    onSaved: (cards: Flashcard[]) => void;
    onDeleted?: (ids: number[]) => void;
}) {
    const { t } = useTranslation();
    const num = useNumberFormat();
    const addToast = useStore(s => s.addToast);
    const showConfirm = useStore(s => s.showConfirm);

    const [set, setSet] = useState<CoverSet | null>(null);
    const [loadError, setLoadError] = useState<unknown>(null);
    const [picture, setPicture] = useState<NewPicture | null>(null);
    const [search, setSearch] = useState<PictureSearch>(() => ({ words: topicTitle, state: 'idle', pictures: [], picked: [], labels: {} }));
    /** The found pictures to cover, and the one on screen. */
    const [queue, setQueue] = useState<FoundPicture[]>([]);
    const [at, setAt] = useState(0);
    const [openError, setOpenError] = useState<unknown>(null);
    const [shapes, setShapes] = useState<Cover[]>([]);
    const [chosen, setChosen] = useState<number | null>(null);
    const [heading, setHeading] = useState('');
    const [note, setNote] = useState('');
    const [hideOthers, setHideOthers] = useState(true);
    const [past, setPast] = useState<Cover[][]>([]);
    /** The labels found on a new picture; null while they are looked for. */
    const [labels, setLabels] = useState<FoundLabel[] | null>(null);
    /** The parts whose name was read off the picture with doubt and not looked at since. */
    const [unsure, setUnsure] = useState<ReadonlySet<number>>(new Set());
    const [namesRead, setNamesRead] = useState(false);
    const [busy, setBusy] = useState(false);
    const fields = useRef(new Map<number, HTMLInputElement>());
    /** The part whose name field takes focus once its row is drawn. */
    const [typeIn, setTypeIn] = useState<number | null>(null);

    const cardId = card?.id;
    const load = useCallback(async () => {
        if (cardId == null) return;
        setLoadError(null);
        try {
            const found = await api.getCoverSet(cardId);
            setSet(found);
            setShapes(found.shapes);
            setHeading(found.heading);
            setNote(found.note);
            setHideOthers(found.hide === 'all');
            const own = found.cards.find(c => c.id === cardId)?.n;
            setChosen(found.shapes.findIndex(s => s.n === own));
        } catch (e) { setLoadError(e); }
    }, [cardId]);
    useEffect(() => { void load(); }, [load]);
    useEffect(() => () => { if (picture) URL.revokeObjectURL(picture.src); }, [picture]);

    const found = queue[at] as FoundPicture | undefined;
    // Read when a picture opens: the search has counted its labels by then, or not.
    const lookedAt = useRef(found);
    lookedAt.current = found;
    const countedLabels = useRef(search.labels);
    countedLabels.current = search.labels;

    // The labels of a new picture, to be covered with a press. Without them (none on it, or this copy of the
    // app cannot find any) the picture is covered by hand, so a failure says nothing.
    useEffect(() => {
        setLabels(null);
        if (!picture) return;
        const gone = new AbortController();
        const which = lookedAt.current;
        const counted = which && countedLabels.current[which.id];
        if (counted) { setLabels(counted); return; }
        (which ? api.foundLabels(which.id, gone.signal) : api.findLabels(picture, gone.signal)).then(setLabels, () => { if (!gone.signal.aborted) setLabels([]); });
        return () => gone.abort();
    }, [picture]);

    const more = at + 1 < queue.length;
    const open = useCallback(async (which: FoundPicture, still: () => boolean) => {
        setOpenError(null);
        try {
            const ready = await openFound(which);
            if (still()) setPicture(ready); else URL.revokeObjectURL(ready.src);
        } catch (e) { if (still()) setOpenError(e); }
    }, []);
    useEffect(() => {
        if (!found) return;
        let here = true;
        void open(found, () => here);
        return () => { here = false; };
    }, [found, open]);

    const parts = useMemo(() => coverParts(shapes), [shapes]);
    const change = useMemo(() => {
        const before = new Set(set?.cards.map(c => c.n)), after = new Set(parts.map(p => p.n));
        return { added: [...after].filter(n => !before.has(n)).length, removed: [...before].filter(n => !after.has(n)).length };
    }, [set, parts]);
    const dirty = set
        ? heading !== set.heading || note !== set.note || hideOthers !== (set.hide === 'all') || JSON.stringify(shapes) !== JSON.stringify(set.shapes)
        : shapes.length > 0;

    const close = async () => {
        if (busy) return;
        if (dirty && !(await showConfirm(set
            ? { title: t("Close without saving?"), message: t("Your changes to this picture will be lost."), confirmLabel: t("Close without saving"), cancelLabel: t("Keep editing"), variant: 'danger' }
            : { title: t("Close without adding the cards?"), message: t("The parts you covered will be lost."), confirmLabel: t("Close without adding"), cancelLabel: t("Keep editing"), variant: 'danger' }))) return;
        onClose();
    };
    const clear = () => {
        setPicture(null);
        setOpenError(null);
        setShapes([]);
        setPast([]);
        setChosen(null);
        setHeading('');
        setNote('');
        setUnsure(new Set());
        setNamesRead(false);
    };
    const otherPicture = async () => {
        if (shapes.length && !(await showConfirm({
            title: t("Choose another picture?"), message: t("The parts you covered will be lost."), confirmLabel: t("Choose another"), cancelLabel: t("Keep editing"), variant: 'danger',
        }))) return;
        clear();
        setQueue([]);
        setAt(0);
    };
    /** The next found picture, or the end after the last. */
    const goOn = () => {
        // Its cards are made or not wanted: going back to the search does not offer it again.
        if (found) setSearch(was => ({ ...was, picked: was.picked.filter(id => id !== found.id) }));
        if (!more) return onClose();
        clear();
        setAt(at + 1);
    };
    const skip = async () => {
        if (shapes.length && !(await showConfirm({
            title: t("Skip this picture?"), message: t("The parts you covered will be lost."), confirmLabel: t("Skip"), cancelLabel: t("Keep editing"), variant: 'danger',
        }))) return;
        goOn();
    };
    const canGoBack = !set && (!!picture || !!found) && !busy;

    const dialogRef = useRef<HTMLDivElement>(null);
    const titleId = useId();
    useDialogFocus(true, dialogRef, { onEscape: () => void close(), onBack: () => void (canGoBack ? otherPicture() : close()) });
    const { anchor, accent } = usePortalAccent(true);
    const backdrop = useTapGuard(() => void close(), true);
    // Making cards is not studying them: no minutes are counted here.
    useStudyClock(null, { enabled: true, layer: 'dialog' });
    const rem = useRootFontSize();
    const side = useElementWidth(dialogRef) >= SIDE_REM * rem;
    /** A phone on its side: the picture takes the height, and the buttons stand under the list. */
    const low = useMediaQuery('(max-height: 30rem)') && side;

    const remember = () => setPast(p => [...p.slice(-99), shapes]);
    const undo = () => {
        // A drag given up halfway (a second finger, a corner that became a new box) left a step that changes nothing.
        const drawn = (all: Cover[]) => JSON.stringify(all.map(s => ({ ...s, name: undefined })));
        const now = drawn(shapes);
        let at = past.length - 1;
        while (at >= 0 && drawn(past[at]) === now) at--;
        setPast(past.slice(0, Math.max(0, at)));
        if (at < 0) return;
        setShapes(withNamesOf(past[at], shapes));
        setChosen(null);
    };
    const left = useMemo(() => labelsLeft(labels ?? [], shapes), [labels, shapes]);
    /** New covers, each with the name read under it, if one was. */
    const cover = (boxes: { at: Box; label: FoundLabel | null }[], typing: boolean) => {
        remember();
        let n = nextCoverNumber(shapes, [set?.highest ?? 0, ...past.flat().map(s => s.n)]);
        const made = boxes.map(({ at, label }): Cover => ({ n: n++, kind: 'box', at, ...(label?.name ? { name: label.name } : {}) }));
        setShapes([...shapes, ...made]);
        if (made.some(s => s.name)) setNamesRead(true);
        // Undo gives a number free again, and the doubt about its old name with it.
        const doubted = new Set(made.filter((s, i) => s.name && !boxes[i].label!.sure).map(s => s.n));
        setUnsure(was => new Set([...[...was].filter(x => !made.some(s => s.n === x)), ...doubted]));
        setChosen(made.length === 1 ? shapes.length : null);
        if (typing && made.length === 1 && !made[0].name) setTypeIn(made[0].n);
    };
    const looked = (n: number) => { if (unsure.has(n)) setUnsure(new Set([...unsure].filter(x => x !== n))); };
    const removePart = (n: number) => {
        remember();
        setShapes(shapes.filter(s => s.n !== n));
        setChosen(null);
    };
    const name = (n: number, value: string) => setShapes(all => all.map(s => (s.n === n ? { ...s, name: value } : s)));

    const chosenN = chosen != null ? shapes[chosen]?.n : undefined;
    useEffect(() => {
        if (typeIn == null) return;
        fields.current.get(typeIn)?.focus();
        setTypeIn(null);
    }, [typeIn]);
    // A cover pressed or drawn on the picture brings its row into sight; typing in a row never moves
    // the list. With the cursor still in another name (a finger's keyboard stays open), it moves along.
    useEffect(() => {
        const field = chosenN != null ? fields.current.get(chosenN) : undefined;
        if (!field || document.activeElement === field) return;
        if ([...fields.current.values()].some(f => f === document.activeElement)) field.focus();
        else scrollIntoViewWithin(field.closest('li'), { boundary: dialogRef.current });
    }, [chosenN]);

    const onKeyDown = (e: KeyboardEvent) => {
        const typing = (e.target as HTMLElement).matches('input, textarea');
        if (!typing && (e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
    };
    /** Enter in a name goes on to the next part's. */
    const nextField = (i: number) => (e: KeyboardEvent) => {
        if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
        e.preventDefault();
        const next = parts[i + 1];
        if (next) fields.current.get(next.n)?.focus();
    };

    const save = async () => {
        setBusy(true);
        try {
            const data = { shapes, hide: hideOthers ? 'all' as const : 'one' as const, heading, note, revision: set?.revision };
            const saved = set ? await api.updateCoverSet(set.cardId, data) : await api.createCoverSet(nodeId!, picture!, data);
            const ids = new Set(saved.cards.map(c => c.id));
            // The cards are saved: a list that cannot be read back now is read when the screen is next opened.
            const cards = await api.getFlashcards(saved.nodeId).then(all => all.filter(c => ids.has(c.id)), () => [] as Flashcard[]);
            const gone = set ? set.cards.filter(c => !ids.has(c.id)).map(c => c.id) : [];
            onSaved(cards);
            if (gone.length) onDeleted?.(gone);
            addToast('success', set ? t("Cards saved") : t("{{count}} cards added", { count: parts.length }));
            goOn();
        } catch (e: any) {
            addToast('error', t("Could not save the cards"), e.message);
        } finally { setBusy(false); }
    };
    const shown = set ? { src: `/api/media/${set.picture.hash}`, w: set.picture.w || 4, h: set.picture.h || 3 } : picture;

    const list = (
        <div className="space-y-4 p-4">
            {parts.length === 0 && (
                <p className="text-body text-secondary">
                    {left.length > 0
                        ? t("Press a label to cover it, or drag across any part of the picture. Each covered part becomes one card.")
                        : t("Drag across a part of the picture to cover it. Each covered part becomes one card.")}
                </p>
            )}
            {picture && labels === null ? (
                <p role="status" className="flex h-9 items-center gap-2 text-body text-secondary"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{t("Looking for labels…")}</p>
            ) : left.length > 0 && (
                <Button block onClick={() => { cover(left.map(label => ({ at: label.at, label })), false); dialogRef.current?.focus(); }}>
                    {parts.length ? t("Cover the other {{count}} labels", { count: left.length }) : t("Cover all {{count}} labels", { count: left.length })}
                </Button>
            )}
            {namesRead && parts.length > 0 && <p className="text-help text-muted">{t("The names were read from the picture. Check them before you add the cards.")}</p>}
            {parts.length > 0 && (
                <ul className="space-y-2">
                    {parts.map((p, i) => (
                        <li key={p.n} className="flex items-center gap-2" data-cover-part={p.n}>
                            <span aria-hidden="true" className={cx('grid h-7 min-w-7 shrink-0 place-items-center rounded-full px-1 text-help font-semibold tabular-nums', p.n === chosenN ? 'bg-accent text-on-accent' : 'bg-fill text-secondary')}>
                                {num(i + 1)}
                            </span>
                            <div className="min-w-0 flex-1">
                            <TextInput
                                ref={el => { if (el) fields.current.set(p.n, el); else fields.current.delete(p.n); }}
                                value={p.name}
                                maxLength={COVER_NAME_MAX}
                                dir="auto"
                                enterKeyHint={i < parts.length - 1 ? 'next' : 'done'}
                                aria-label={t("Name of part {{number}}", { number: num(i + 1) })}
                                placeholder={t("What is under it?")}
                                onFocus={() => setChosen(shapes.findIndex(s => s.n === p.n))}
                                onKeyDown={nextField(i)}
                                onBlur={() => looked(p.n)}
                                onChange={e => { looked(p.n); name(p.n, e.target.value); }}
                                aria-describedby={unsure.has(p.n) ? `${titleId}-unsure-${p.n}` : undefined}
                            />
                            {unsure.has(p.n) && <p id={`${titleId}-unsure-${p.n}`} className="mt-1 text-help text-warning">{t("Check the spelling")}</p>}
                            </div>
                            <IconButton label={t("Remove part {{number}}", { number: num(i + 1) })} icon={<Trash2 className="h-4 w-4" />} onClick={() => removePart(p.n)} />
                        </li>
                    ))}
                </ul>
            )}
            {parts.length > 0 && (
                <div className="space-y-4 border-t border-line pt-4">
                    <div className="flex items-start justify-between gap-4">
                        <div className="min-w-0">
                            <p className="text-body font-medium text-strong">{t("Cover the other parts too")}</p>
                            <p id={`${titleId}-hide`} className="text-help text-muted">{t("Then a card does not give away the names around it.")}</p>
                        </div>
                        <Switch checked={hideOthers} onChange={setHideOthers} label={t("Cover the other parts too")} describedBy={`${titleId}-hide`} />
                    </div>
                    <Field label={t("Title")} hint={t("Shown with the picture on every card.")}>
                        {id => <TextInput id={id} value={heading} maxLength={300} dir="auto" onChange={e => setHeading(e.target.value)} />}
                    </Field>
                    <Field label={t("Note")} hint={t("Shown with every answer.")}>
                        {id => <TextArea id={id} rows={3} value={note} maxLength={2000} dir="auto" onChange={e => setNote(e.target.value)} />}
                    </Field>
                </div>
            )}
        </div>
    );

    const foot = (
        <DialogFooter inset="px-6" className={low ? '!px-4 !py-2' : 'max-sm:!px-4'}>
            {more
                ? <Button disabled={busy} onClick={() => void skip()}>{t("Skip")}</Button>
                : <Button variant="quiet" disabled={busy} onClick={() => void close()}>{t("Cancel")}</Button>}
            <Button variant="primary" busy={busy} disabled={!parts.length || (!!set && !dirty)} onClick={() => void save()}>
                {set ? t("Save") : parts.length ? t("Add {{count}} cards", { count: parts.length }) : t("Add cards")}
            </Button>
        </DialogFooter>
    );

    return (
        <>
            <span ref={anchor} className="hidden" aria-hidden="true" />
            {createPortal((
                <div className={cx('fixed inset-0 z-50 flex items-stretch justify-center sm:items-center', FILL_OVERLAY)} style={accent}>
                    <div className="absolute inset-0 bg-scrim" {...backdrop} aria-hidden="true" />
                    {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Undo's shortcut belongs to the whole dialog */}
                    <div
                        ref={dialogRef}
                        tabIndex={-1}
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby={titleId}
                        onKeyDown={onKeyDown}
                        className={cx('board-frame relative flex w-full flex-col overflow-hidden bg-surface shadow-xl outline-none sm:max-w-6xl sm:rounded-2xl', FILL_PANEL)}
                    >
                        <div className="flex shrink-0 items-center gap-2 border-b border-line px-4 py-3 sm:px-6 [@media(max-height:30rem)]:py-1">
                            {canGoBack && <IconButton size="sm" label={t("Choose another picture")} icon={<ArrowLeft className="h-5 w-5 rtl:-scale-x-100" />} onClick={() => void otherPicture()} className="-ms-1.5" />}
                            <h2 id={titleId} className="min-w-0 flex-1 truncate text-heading text-strong">{card ? t("Edit cards from a picture") : queue.length > 1 ? t("Picture {{number}} of {{total}}", { number: num(at + 1), total: num(queue.length) }) : t("Cards from a picture")}</h2>
                            <IconButton size="sm" label={t("Close dialog")} tooltip={false} icon={<X className="h-5 w-5" />} onClick={() => void close()} className="-me-1.5" />
                        </div>

                        {loadError ? (
                            <div className="min-h-0 flex-1 p-6"><LoadFailed compact title={t("Couldn't load this picture")} waiting={t("Waiting for this picture")} error={loadError} onRetry={() => void load()} /></div>
                        ) : card && !set ? (
                            <p role="status" className="flex min-h-0 flex-1 items-center justify-center gap-2 text-body text-secondary"><Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />{t("Loading...")}</p>
                        ) : !shown && found ? (
                            openError ? (
                                <>
                                    <div className="min-h-0 flex-1 p-6"><LoadFailed compact title={t("Couldn't load this picture")} waiting={t("Waiting for this picture")} error={openError} onRetry={() => void open(found, () => true)} /></div>
                                    {more && <DialogFooter inset="px-6" className="max-sm:!px-4"><Button onClick={() => void skip()}>{t("Skip")}</Button></DialogFooter>}
                                </>
                            ) : <p role="status" className="flex min-h-0 flex-1 items-center justify-center gap-2 text-body text-secondary"><Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />{t("Opening the picture…")}</p>
                        ) : !shown ? (
                            <CoverPictureStep
                                nodeId={nodeId!}
                                search={search}
                                onSearch={setSearch}
                                onPicture={setPicture}
                                onFound={() => setQueue(search.picked.flatMap(id => search.pictures.find(p => p.id === id) ?? []))}
                            />
                        ) : (
                            <>
                                <div className={cx('flex min-h-0 flex-1', side ? 'flex-row' : 'flex-col')}>
                                    <CoverStage
                                        key={shown.src}
                                        {...shown}
                                        shapes={shapes}
                                        labels={left}
                                        chosen={chosen}
                                        canUndo={past.length > 0}
                                        onChoose={setChosen}
                                        onLabel={(label, typing) => cover([{ at: label.at, label }], typing)}
                                        onAdd={(at, typing) => cover([{ at, label: labelUnder(left, at) }], typing)}
                                        onStart={remember}
                                        onShape={(i, s) => setShapes(all => all.map((x, k) => (k === i ? s : x)))}
                                        onRemove={i => removePart(shapes[i].n)}
                                        onUndo={undo}
                                        onName={i => setTypeIn(shapes[i].n)}
                                        className={side ? 'flex-1' : 'basis-[56%] grow'}
                                    />
                                    <div className={cx('flex min-h-0 flex-col', side ? 'w-[22rem] shrink-0 border-s border-line' : 'basis-[44%] border-t border-line')}>
                                      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                                        {list}
                                        {/* Over the list's end, not in the frame: a line that took its own height moved the picture. */}
                                        {set && (change.added > 0 || change.removed > 0) && (
                                            <p role="status" className="sticky bottom-0 border-t border-line bg-surface px-4 py-2 text-help text-secondary">
                                                {[
                                                    change.added > 0 && t("Saving adds {{count}} cards.", { count: change.added }),
                                                    change.removed > 0 && t("Saving deletes {{count}} cards.", { count: change.removed }),
                                                ].filter(Boolean).join(' ')}
                                            </p>
                                        )}
                                      </div>
                                      {low && foot}
                                    </div>
                                </div>
                                {!low && foot}
                            </>
                        )}
                    </div>
                </div>
            ), document.body)}
        </>
    );
}
