import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, Loader2, Trash2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api, newAttemptId, type CoverSet, type FoundPicture } from '../../api';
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
import { Field, GrowingInput, TextArea, TextInput } from '../ui/Field';
import { LoadFailed, useReloadOnReturn } from '../LoadFailed';
import Switch from '../ui/Switch';
import { cx } from '../ui/vocabulary';
import { announce } from '../../utils/a11y';
import { cardChange, COVER_NAME_MAX, MAX_COVERS, coverParts, coversOn, labelsLeft, leaveTwins, nameOfCover, nameThere, nextCoverNumber, shareUnder, stepBack, takeIn, withLabelsUnder, withTwins, type Box, type Cover, type CoverStep, type FoundLabel, type NewPicture } from '../../utils/covers';
import { shortcutLetter } from '../../utils/escapeKey';
import { hasPhysicalKeyboard } from '../../utils/platform';
import { openFound } from '../../utils/openPicture';
import { scrollIntoViewWithin } from '../../utils/scrollWithin';
import CoverPictureStep from './CoverPictureStep';
import type { PictureSearch } from './FindPictures';
import CoverStage from './CoverStage';
import { PhotoCredit } from '../TopicPhoto';

/** From this width the list stands beside the picture, in rem. */
const SIDE_REM = 46;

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
    const [search, setSearch] = useState<PictureSearch>(() => ({ words: topicTitle, state: 'idle', kept: [], pictures: [], picked: [], labels: {} }));
    /** The found pictures to cover, and the one on screen. */
    const [queue, setQueue] = useState<FoundPicture[]>([]);
    const [at, setAt] = useState(0);
    const [openError, setOpenError] = useState<unknown>(null);
    /** Counts "Try again" on a found picture that did not open. */
    const [tries, setTries] = useState(0);
    const [shapes, setShapes] = useState<Cover[]>([]);
    const [chosen, setChosen] = useState<number | null>(null);
    const [heading, setHeading] = useState('');
    const [note, setNote] = useState('');
    const [hideOthers, setHideOthers] = useState(true);
    const [past, setPast] = useState<CoverStep[]>([]);
    /** The labels found on a new picture; null while they are looked for. */
    const [labels, setLabels] = useState<FoundLabel[] | null>(null);
    /** The parts whose name was read off the picture with doubt and not looked at since. */
    const [unsure, setUnsure] = useState<ReadonlySet<number>>(new Set());
    const [namesRead, setNamesRead] = useState(false);
    /** Found labels whose cover was taken away: not wanted, so not offered again. A press on one still covers it. */
    const [declined, setDeclined] = useState<ReadonlySet<FoundLabel>>(new Set());
    /** Those whose cover the learner took away here. On a saved picture every label is declined from the start. */
    const [takenOff, setTakenOff] = useState<ReadonlySet<FoundLabel>>(new Set());
    const [busy, setBusy] = useState(false);
    const [saveError, setSaveError] = useState<{ text: string; stale: boolean } | null>(null);
    /** Names this picture's cards until they are made: Save pressed again after a lost answer makes no second set. */
    const attempt = useRef(newAttemptId());
    const fields = useRef(new Map<number, HTMLTextAreaElement>());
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
            // "Edit" on a card is most often about its words. On a touch screen the keyboard would cover the picture.
            if (own != null && hasPhysicalKeyboard()) setTypeIn(own);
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

    // The labels of a picture that has cards, to press for one more. The learner chose its parts, so none is
    // offered with a button.
    const savedCard = set?.cardId;
    useEffect(() => {
        if (savedCard == null) return;
        const gone = new AbortController();
        api.savedLabels(savedCard, gone.signal).then(all => { setDeclined(new Set(all)); setLabels(all); }, () => { if (!gone.signal.aborted) setLabels([]); });
        return () => gone.abort();
    }, [savedCard]);

    const more = at + 1 < queue.length;
    useEffect(() => {
        if (!found) return;
        let here = true;
        setOpenError(null);
        void openFound(found).then(
            ready => { if (here) setPicture(ready); else URL.revokeObjectURL(ready.src); },
            e => { if (here) setOpenError(e); },
        );
        return () => { here = false; };
    }, [found, tries]);
    // As LoadFailed says: what the computer never answered for comes by itself once it does.
    useReloadOnReturn(loadError != null, load);
    useReloadOnReturn(openError != null, () => setTries(n => n + 1));

    const parts = useMemo(() => coverParts(shapes), [shapes]);
    const change = useMemo(() => cardChange(shapes, set), [set, shapes]);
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
        attempt.current = newAttemptId();
        setPicture(null);
        setOpenError(null);
        setSaveError(null);
        setShapes([]);
        setPast([]);
        setChosen(null);
        setHeading('');
        setNote('');
        setUnsure(new Set());
        setNamesRead(false);
        setDeclined(new Set());
        setTakenOff(new Set());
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
        if (found) setSearch(was => ({ ...was, picked: was.picked.filter(id => id !== found.id), kept: was.kept.filter(p => p.id !== found.id) }));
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

    /** The numbers that have a card, with its reviews. */
    const saved = useMemo(() => new Set(set?.cards.map(c => c.n)), [set]);
    const remember = () => setPast(p => [...p.slice(-99), { shapes, unsure }]);
    const remembered = (joined: number) => setPast(p => p.map((step, i) => (i === p.length - 1 ? { ...step, joined } : step)));
    /** The drawings before this one, the latest first: a part covered again takes its name from them. */
    const earlier = () => [...past.map(step => step.shapes).reverse(), set?.shapes ?? []];
    const undo = () => {
        const back = stepBack(past, shapes, unsure), drawn = back.shapes;
        setPast(back.past);
        if (!drawn) return;
        setShapes(drawn);
        setUnsure(back.unsure);
        // A cover that is back was not taken away: its label is offered again if the cover goes another way.
        const stillOff = (was: ReadonlySet<FoundLabel>) => new Set([...was].filter(l => labelsLeft([l], drawn).length));
        setDeclined(stillOff);
        setTakenOff(stillOff);
        setChosen(null);
    };
    const bare = useMemo(() => labelsLeft(labels ?? [], shapes), [labels, shapes]);
    /** The labels to offer: not one whose cover was taken away. */
    const left = bare.filter(l => !declined.has(l));
    /** As many of them as the picture has room for. */
    const offered = Math.max(0, Math.min(left.length, MAX_COVERS - shapes.length));
    const freeNumber = () => nextCoverNumber(shapes, [set?.highest ?? 0, ...past.flatMap(step => step.shapes.map(s => s.n))]);
    /** Undo gives a number free again, and a joined part drops one: the doubt about its old name goes with it. */
    const doubt = (old: number[], now: number[]) => setUnsure(was => new Set([...[...was].filter(n => !old.includes(n)), ...now]));
    /** Found labels covered, each with the name its part had before, or the one read there. One pressed label takes the others that say the same with it. */
    const coverLabels = (pressed: FoundLabel[], typing: boolean) => {
        const first = freeNumber();
        // Taken off with its twins, a name pressed again comes back with them.
        const back = pressed.length === 1 && takenOff.has(pressed[0]);
        const found = withTwins(pressed, back ? bare : bare.filter(l => !takenOff.has(l))).slice(0, Math.max(0, MAX_COVERS - shapes.length));
        if (!found.length) return;
        remember();
        const made = coversOn(found, labels ?? [], shapes, first, earlier(), shown ?? undefined);
        setShapes([...shapes, ...made]);
        const read = made.filter((s, i) => s.name && s.name === found[i].name);
        if (read.length) setNamesRead(true);
        doubt(made.map(s => s.n).filter(n => n >= first), read.filter(s => !found[made.indexOf(s)].sure).map(s => s.n));
        setChosen(pressed.length === 1 ? shapes.length : null);
        if (typing && pressed.length === 1 && !made[0].name) setTypeIn(made[0].n);
    };
    /** A box takes in the covers and the found labels under it. Answers its place then, null when it lies over none. */
    const joinUnder = (at: Box, place: number | null, before: Cover[], typing: boolean) => {
        // A cover with a name that is made larger keeps it: the words now under it are what it was made larger for.
        const words = place != null && nameOfCover(shapes, shapes[place].n).trim() ? [] : labels ?? [];
        const free = freeNumber();
        const all = withLabelsUnder(shapes, words, at, before, free);
        const joined = takeIn(leaveTwins(all.shapes, labels ?? [], at, place, free + all.under.length), at, place, saved);
        if (!joined) return null;
        const { n, at: whole, name: read } = joined.shapes[joined.place];
        // Only found labels under it: a part covered again takes back its name, not what was read there.
        const old = place == null && !shapes.some(s => s.n === n) ? nameThere(whole, shapes, earlier()) : '';
        const name = old || read;
        const kept = new Set(joined.shapes.map(s => s.n)), gone = all.shapes.map(s => s.n).filter(x => x === n || !kept.has(x));
        remembered(n);
        setShapes(old ? joined.shapes.map(s => (s.n === n ? { ...s, name: old } : s)) : joined.shapes);
        setChosen(joined.place);
        const asRead = name === read;
        if (asRead && all.under.some(l => l.name)) setNamesRead(true);
        doubt(gone, asRead && (gone.some(x => unsure.has(x)) || all.under.some(l => l.name && !l.sure)) ? [n] : []);
        if (typing && !name) setTypeIn(n);
        return joined.place;
    };
    /** `drawn`: by hand, so it takes in what is under it. The button's box lands wherever the middle is. */
    const add = (at: Box, typing: boolean, drawn: boolean) => {
        remember();
        if (drawn && joinUnder(at, null, shapes, typing) !== null) return;
        const n = freeNumber();
        const name = drawn ? nameThere(at, shapes, earlier()) : '';
        setShapes([...shapes, { n, kind: 'box', at, ...(name ? { name } : {}) }]);
        doubt([n], []);
        setChosen(shapes.length);
        if (typing && !name) setTypeIn(n);
    };
    const stretched = (i: number) => (shapes[i] ? joinUnder(shapes[i].at, i, past[past.length - 1]?.shapes ?? shapes, false) : null);
    const looked = (n: number) => { if (unsure.has(n)) doubt([n], []); };
    /** A press elsewhere takes the focus from a name before it lands: the line under the name goes after it, or what is pressed would move away. */
    const pressing = useRef(false);
    const leave = (n: number) => {
        if (!pressing.current) return looked(n);
        window.addEventListener('pointerup', () => setTimeout(() => looked(n)), { once: true });
    };
    useEffect(() => {
        const down = () => { pressing.current = true; }, up = () => { pressing.current = false; };
        window.addEventListener('pointerdown', down, true);
        window.addEventListener('pointerup', up, true);
        window.addEventListener('pointercancel', up, true);
        return () => {
            window.removeEventListener('pointerdown', down, true);
            window.removeEventListener('pointerup', up, true);
            window.removeEventListener('pointercancel', up, true);
        };
    }, []);
    const removePart = (n: number) => {
        remember();
        const under = (labels ?? []).filter(l => shapes.some(s => s.n === n && shareUnder(l.at, s.at) > 0.5));
        if (under.length) {
            setDeclined(was => new Set([...was, ...under]));
            setTakenOff(was => new Set([...was, ...under]));
        }
        setShapes(shapes.filter(s => s.n !== n));
        setChosen(null);
    };
    const name = (n: number, value: string) => setShapes(all => all.map(s => (s.n === n ? { ...s, name: value } : s)));

    /** At once, not after the next render: the key being pressed on a cover is typed into the field. */
    const typeName = (n: number) => {
        const field = fields.current.get(n);
        field?.focus();
        field?.select();
    };
    const chosenN = chosen != null ? shapes[chosen]?.n : undefined;
    useEffect(() => {
        if (typeIn == null) return;
        typeName(typeIn);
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

    // A cover taken away, or the last step undone, takes the focused control with it: the
    // dialog has focus then, or Ctrl+Z would go nowhere.
    useEffect(() => {
        const at = document.activeElement;
        if (!at || at === document.body || (at as HTMLButtonElement).disabled) dialogRef.current?.focus({ preventScroll: true });
    }, [past, shapes]);

    const canSave = !busy && parts.length > 0 && (!set || dirty) && !saveError?.stale;
    const onKeyDown = (e: KeyboardEvent) => {
        const typing = (e.target as HTMLElement).matches('input, textarea');
        if (!typing && !busy && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && shortcutLetter(e) === 'z') { e.preventDefault(); undo(); }
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) {
            // Never a press of the focused button as well: Ctrl+Enter on Cancel would close.
            e.preventDefault();
            if (canSave) void save();
        }
    };
    /** Enter in a name goes on to the next part's; with Ctrl or Cmd it saves. */
    const nextField = (i: number) => (e: KeyboardEvent) => {
        if (e.key !== 'Enter' || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return;
        e.preventDefault();
        const next = parts[i + 1];
        if (next) fields.current.get(next.n)?.focus();
    };

    /** Where the cursor was as Save was pressed: nothing can be typed or drawn until the answer comes, which is about what was sent. */
    const cameFrom = useRef<HTMLElement | null>(null);
    useLayoutEffect(() => {
        const on = document.activeElement;
        if (busy) {
            if (!(on instanceof HTMLElement) || !on.closest('[data-while-saving]')) return;
            cameFrom.current = on;
            dialogRef.current?.focus();
        } else {
            if (cameFrom.current?.isConnected && on === dialogRef.current) cameFrom.current.focus();
            cameFrom.current = null;
        }
    }, [busy]);
    const save = async () => {
        setBusy(true);
        setSaveError(null);
        try {
            const data = { shapes, hide: hideOthers ? 'all' as const : 'one' as const, heading, note, revision: set?.revision };
            const now = set ? await api.updateCoverSet(set.cardId, data) : await api.createCoverSet(nodeId!, picture!, { ...data, attempt: attempt.current });
            const ids = new Set(now.cards.map(c => c.id));
            // A part can have two cards, and the page lists one.
            const gone = set ? [...new Set([...set.cards.map(c => c.id), ...(now.removedIds ?? [])])].filter(id => !ids.has(id)) : [];
            onSaved(now.rows);
            if (gone.length) onDeleted?.(gone);
            const told = set ? t("Cards saved") : t("{{count}} cards added", { count: parts.length });
            // The page behind shows them once this closes. With a next picture to cover it is out of sight.
            if (more) addToast('success', told); else announce(told);
            if (found) setSearch(was => ({ ...was, pictures: was.pictures.map(p => (p.id === found.id ? { ...p, used: true } : p)) }));
            goOn();
        } catch (e: any) {
            setSaveError({ text: e.message, stale: e.status === 409 });
        } finally { setBusy(false); }
    };
    const shown = set ? { src: `/api/media/${set.picture.hash}`, w: set.picture.w || 4, h: set.picture.h || 3 } : picture;

    const credit = set ? set.picture.credit : picture?.credit;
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
            ) : offered > 0 && (
                <Button block onClick={() => { coverLabels(left, false); dialogRef.current?.focus(); }}>
                    {parts.length ? t("Cover the other {{count}} labels", { count: offered }) : t("Cover all {{count}} labels", { count: offered })}
                </Button>
            )}
            {namesRead && parts.length > 0 && (
                <div className="space-y-1 text-help text-muted">
                    <p>{set ? t("The new names were read from the picture. Check them before you save.") : t("The names were read from the picture. Check them before you add the cards.")}</p>
                    {parts.length > 1 && <p>{t("If one name became two parts, drag a box across both to join them.")}</p>}
                </div>
            )}
            {parts.length > 0 && (
                <ul className="space-y-2">
                    {parts.map((p, i) => (
                        <li key={p.n} className="flex scroll-mb-14 scroll-mt-3 items-center gap-2" data-cover-part={p.n}>
                            <span aria-hidden="true" className={cx('grid h-7 min-w-7 shrink-0 place-items-center rounded-full px-1 text-help font-semibold tabular-nums', p.n === chosenN ? 'bg-accent text-on-accent' : 'bg-fill text-secondary')}>
                                {num(i + 1)}
                            </span>
                            <div className="min-w-0 flex-1">
                            <GrowingInput
                                ref={el => { if (el) fields.current.set(p.n, el); else fields.current.delete(p.n); }}
                                value={p.name}
                                maxLength={COVER_NAME_MAX}
                                dir="auto"
                                enterKeyHint={i < parts.length - 1 ? 'next' : 'done'}
                                aria-label={t("Name of part {{number}}", { number: num(i + 1) })}
                                placeholder={t("What is under it?")}
                                onFocus={() => setChosen(shapes.findIndex(s => s.n === p.n))}
                                onKeyDown={nextField(i)}
                                onBlur={() => leave(p.n)}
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
                            <p id={`${titleId}-hide`} className="text-help text-muted">{t("A card then hides all the parts you covered, not only the one it asks for.")}</p>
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
            {credit && <div className="break-words border-t border-line pt-3 text-help text-muted" dir="auto"><PhotoCredit photo={credit} onPage /></div>}
        </div>
    );

    const foot = (
        <DialogFooter inset="px-6" className={low ? '!px-4 !py-2' : 'max-sm:!px-4'}>
            {queue.length > 1
                ? <Button disabled={busy} onClick={() => void skip()}>{t("Skip")}</Button>
                : <Button variant="quiet" disabled={busy} onClick={() => void close()}>{t("Cancel")}</Button>}
            <Button variant="primary" busy={busy} disabled={!busy && !canSave} onClick={() => void save()}>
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
                                    <div className="min-h-0 flex-1 p-6"><LoadFailed compact title={t("Couldn't load this picture")} waiting={t("Waiting for this picture")} error={openError} onRetry={() => setTries(n => n + 1)} /></div>
                                    {more && <DialogFooter inset="px-6" className="max-sm:!px-4"><Button onClick={() => void skip()}>{t("Skip")}</Button></DialogFooter>}
                                </>
                            ) : <p role="status" className="flex min-h-0 flex-1 items-center justify-center gap-2 text-body text-secondary"><Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />{t("Opening the picture…")}</p>
                        ) : !shown ? (
                            <CoverPictureStep
                                nodeId={nodeId!}
                                search={search}
                                onSearch={setSearch}
                                onPicture={setPicture}
                                onFound={() => setQueue(search.picked.flatMap(id => [...search.kept, ...search.pictures].find(p => p.id === id) ?? []))}
                            />
                        ) : (
                            <>
                                <div className={cx('flex min-h-0 flex-1', side ? 'flex-row' : 'flex-col')}>
                                    <CoverStage
                                        key={shown.src}
                                        still={busy}
                                        {...shown}
                                        shapes={shapes}
                                        labels={bare}
                                        looking={!!set && labels === null}
                                        chosen={chosen}
                                        canUndo={past.length > 0}
                                        onChoose={setChosen}
                                        onLabel={(label, typing) => coverLabels([label], typing)}
                                        onAdd={add}
                                        onStart={remember}
                                        onShape={(i, s) => setShapes(all => all.map((x, k) => (k === i ? s : x)))}
                                        onShaped={stretched}
                                        onRemove={i => removePart(shapes[i].n)}
                                        onUndo={undo}
                                        onName={i => typeName(shapes[i].n)}
                                        className={side ? 'flex-1' : 'basis-[56%] grow'}
                                    />
                                    <div className={cx('flex min-h-0 flex-col', side ? 'w-[22rem] shrink-0 border-s border-line' : 'basis-[44%] border-t border-line')}>
                                      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                                        <div data-while-saving inert={busy}>{list}</div>
                                        {/* Over the list's end, not in the frame: a line that took its own height moved the picture. */}
                                        {saveError ? (
                                            <div role="alert" className="sticky bottom-0 border-t border-line bg-surface px-4 py-2 text-body text-danger">
                                                <p className="font-medium">{t("Could not save the cards")}</p>
                                                <p>{saveError.text}</p>
                                            </div>
                                        ) : set && (change.added > 0 || change.removed > 0) && (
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
