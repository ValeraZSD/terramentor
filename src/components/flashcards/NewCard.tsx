import { useEffect, useId, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import { ImagePlus, Music, SquareDashed, Undo2, Volume2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import type { Flashcard } from '../../types';
import { useAutoGrow } from '../../hooks/useAutoGrow';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { failureText } from '../../utils/failureText';
import {
    CARD_FILE_MB, EMPTY_DRAFT, draftIsEmpty, draftMedia, keepDraft, makeGap, readCardFile, readDraft, sideIsEmpty,
    type CardDraft, type CardFile, type CardFileKind, type CardSide, type FileRefusal,
} from '../../utils/newCard';
import { usePhysicalKeyboard } from '../../utils/platform';
import { heldFileUrl, releaseFile } from '../../utils/unsavedFiles';
import CardFace from '../CardFace';
import { parseCardMedia } from '../CardMedia';
import CardText from '../CardText';
import Modal from '../Modal';
import { Button, IconButton } from '../ui/Button';
import { Field, Select, TextArea } from '../ui/Field';
import { SegmentedControl } from '../ui/SegmentedControl';

/** One card side's most characters (`CARD_SIDE_MAX`, server/assistantWrites.js). */
const SIDE_MAX = 2000;

interface Props {
    /** Where the card can go: the topic it was opened from, or a deck's sections. */
    places: { id: number; title: string }[];
    /** The place chosen at first; without it, the first one. */
    startAt?: number | null;
    /** Names the unfinished card kept for this place between openings. */
    draftKey: string;
    onAdded: (card: Flashcard) => void;
    /** Undo took this card back. */
    onRemoved: (id: number) => void;
    onClose: () => void;
}

/** A side of the card that is there already; one without words goes by its file's name. */
const sameSide = (card: Flashcard, side: CardSide) => card[side].trim() || parseCardMedia(card.media)[side][0]?.name || '';

/** What went wrong with the last press, said above the buttons. */
type Notice = { text: string; same?: Flashcard };

/**
 * Write cards by hand, one after another.
 *
 * The dialog stays open: a card is added, the form empties and the caret is
 * back in the question, so ten cards are ten times "type, Enter, type, Enter".
 * The preview is the card as a review shows it, since a card's text carries
 * markup (`漢字[かな]`, `**bold**`, a formula) that reads as something else there.
 *
 * Closing asks nothing: the unfinished card is kept and is there again at the
 * next opening. It leaves the form only when the server has it.
 */
export default function NewCard({ places, startAt, draftKey, onAdded, onRemoved, onClose }: Props) {
    const { t } = useTranslation();
    const num = useNumberFormat();
    const keyboard = usePhysicalKeyboard();
    const [draft, setDraft] = useState<CardDraft>(() => readDraft(draftKey));
    const [placeId, setPlaceId] = useState(() => places.find(p => p.id === startAt)?.id ?? places[0]?.id);
    const [shown, setShown] = useState<CardSide>('front');
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState<Notice | null>(null);
    const [added, setAdded] = useState(0);
    /** The card just added and what it was written from, for Undo. */
    const [last, setLast] = useState<{ id: number; draft: CardDraft } | null>(null);
    // The request before this one broke off with no answer: the card may be there.
    const unanswered = useRef(false);
    const sending = useRef(false);
    const latest = useRef(draft);
    latest.current = draft;

    const front = useAutoGrow(draft.front, { rem: 12 });
    const back = useAutoGrow(draft.back, { rem: 12 });
    const focus = (side: CardSide) => (side === 'front' ? front : back).current?.focus();

    const write = (next: CardDraft) => {
        latest.current = next;
        setDraft(next);
        keepDraft(draftKey, next);
        setNotice(null);
    };
    const setWords = (side: CardSide, words: string) => { write({ ...latest.current, [side]: words }); setShown(side); };

    // The files of a card that was added are needed until its Undo is gone.
    const lastFiles = useRef<CardFile[]>([]);
    const letGo = () => { lastFiles.current.forEach(f => releaseFile(f.id)); lastFiles.current = []; };
    useEffect(() => letGo, []);

    const refusal = (why: FileRefusal) => (why === 'too_large' ? t("This file is larger than {{mb}} MB.", { mb: CARD_FILE_MB })
        : why === 'not_picture' ? t("That file is not a picture the app can show.")
            : t("That file is not a sound the app can play."));
    const attach = async (side: CardSide, chosen: File[], kind?: CardFileKind) => {
        for (const file of chosen) {
            const ready = await readCardFile(file, kind).catch((): FileRefusal => (kind === 'audio' ? 'not_sound' : 'not_picture'));
            if (typeof ready === 'string') { setNotice({ text: refusal(ready) }); continue; }
            const now = latest.current;
            now.files[side].filter(f => f.kind === ready.kind).forEach(f => releaseFile(f.id));
            write({ ...now, files: { ...now.files, [side]: [...now.files[side].filter(f => f.kind !== ready.kind), ready] } });
            setShown(side);
        }
    };
    const detach = (side: CardSide, file: CardFile) => {
        releaseFile(file.id);
        const now = latest.current;
        write({ ...now, files: { ...now.files, [side]: now.files[side].filter(f => f !== file) } });
        focus(side);
    };

    const hide = () => {
        const field = front.current;
        if (!field) return;
        const made = makeGap(draft, field.selectionStart, field.selectionEnd);
        if (!made) { setNotice({ text: t("Select the word to hide first.") }); field.focus(); return; }
        write({ ...latest.current, front: made.front, back: made.back });
        requestAnimationFrame(() => { field.focus(); field.setSelectionRange(made.caret, made.caret); });
    };

    const add = async (again = false) => {
        if (sending.current || placeId == null) return;
        const sent = latest.current;
        const missing: CardSide | null = sideIsEmpty(sent, 'front') ? 'front' : sideIsEmpty(sent, 'back') ? 'back' : null;
        if (missing) {
            setNotice({ text: t("A card needs both sides") });
            focus(missing);
            return;
        }
        sending.current = true;
        setBusy(true);
        setNotice(null);
        try {
            const files = (['front', 'back'] as const).flatMap(side => sent.files[side].map(f => ({ side, kind: f.kind, file: f.file, name: f.name })));
            const { card, existed } = await api.addCard(placeId, { front: sent.front, back: sent.back, again }, files);
            if (existed && !unanswered.current) {
                setNotice({ text: t("This topic already has that card.") });
                return;
            }
            unanswered.current = false;
            letGo();
            lastFiles.current = [...sent.files.front, ...sent.files.back];
            write(EMPTY_DRAFT);
            setLast({ id: card.id, draft: sent });
            setAdded(n => n + 1);
            setShown('front');
            focus('front');
            onAdded(card);
        } catch (e) {
            const { status, same } = e as { status?: number; same?: Flashcard };
            unanswered.current = status === undefined;
            setNotice({ text: failureText(e, t("The card could not be added.")), same });
        } finally {
            sending.current = false;
            setBusy(false);
        }
    };

    const undo = async () => {
        if (!last || sending.current) return;
        sending.current = true;
        setBusy(true);
        try {
            const { kept } = await api.undoAssistantCard(last.id);
            setLast(null);
            if (kept) {
                setNotice({ text: t("Kept: you have reviewed this card since, so its history stays. To delete it, open it where you review it.") });
                return;
            }
            lastFiles.current = [];
            write(last.draft);
            setAdded(n => n - 1);
            onRemoved(last.id);
            focus('front');
        } catch (e) {
            setNotice({ text: failureText(e, t("Could not delete the card")) });
        } finally {
            sending.current = false;
            setBusy(false);
        }
    };

    const onKey = (side: CardSide) => (e: KeyboardEvent) => {
        // An Enter that ends a word in an input method (Japanese, Chinese) is not ours.
        if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.keyCode === 229) return;
        const anywhere = e.ctrlKey || e.metaKey;
        // On a touch screen Enter is the only way to a new line, and the button is under the thumb.
        if (!anywhere && (e.shiftKey || e.altKey || !keyboard)) return;
        e.preventDefault();
        if (e.repeat) return;
        if (side === 'front' && !anywhere) focus('back');
        else void add();
    };

    const side = (name: CardSide, label: string, ref: typeof front, aside?: ReactNode, hint?: ReactNode) => (
        <SideField
            label={label}
            files={draft.files[name]}
            aside={aside}
            hint={hint}
            onFiles={(chosen, kind) => void attach(name, chosen, kind)}
            onRemove={file => detach(name, file)}
        >
            {id => (
                <TextArea
                    ref={ref}
                    id={id}
                    rows={2}
                    dir="auto"
                    maxLength={SIDE_MAX}
                    value={draft[name]}
                    readOnly={busy}
                    onChange={e => setWords(name, e.target.value)}
                    onFocus={() => setShown(name)}
                    onKeyDown={onKey(name)}
                    className="resize-none"
                />
            )}
        </SideField>
    );

    const place = places.length === 1 ? places[0].title : null;
    const count = added > 0 ? t("Added: {{n}}", { n: num(added) }) : null;
    // Undo puts the last card back in the form, so it is offered only while the form is free.
    const undoable = last && draftIsEmpty(draft);
    return (
        <Modal
            isOpen
            onClose={onClose}
            title={t("New card")}
            note={[place, count].filter(Boolean).join(' · ') || undefined}
            footer={<>
                {notice && (
                    <div role="alert" className="w-full space-y-2 text-help text-danger">
                        <p>{notice.text}</p>
                        {notice.same && (
                            <div className="border-s-2 border-line ps-3 text-normal">
                                <p className="break-words line-clamp-2 font-medium"><CardText content={sameSide(notice.same, 'front')} /></p>
                                <p className="break-words line-clamp-3"><CardText content={sameSide(notice.same, 'back')} /></p>
                            </div>
                        )}
                    </div>
                )}
                {undoable && <Button variant="quiet" className="me-auto" onClick={() => void undo()} disabled={busy} icon={<Undo2 className="h-4 w-4" aria-hidden="true" />}>{t("Undo")}</Button>}
                <Button variant="primary" className="max-sm:grow" onClick={() => void add(!!notice?.same)} busy={busy} disabled={draftIsEmpty(draft)}>{notice?.same ? t("Add anyway") : t("Add card")}</Button>
            </>}
        >
            <p role="status" className="sr-only">{count}</p>
            {/* Side by side where both fit, else the preview under the fields: by the dialog's own width. */}
            <div className="flex flex-wrap gap-x-6 gap-y-5">
                <div className="min-w-0 flex-[3_1_18rem] space-y-4">
                    {places.length > 1 && (
                        <Field label={t("Section")}>
                            {id => (
                                <Select id={id} value={String(placeId)} onChange={v => { setPlaceId(Number(v)); setNotice(null); }}>
                                    {places.map(p => <option key={p.id} value={String(p.id)}>{p.title}</option>)}
                                </Select>
                            )}
                        </Field>
                    )}
                    {side('front', t("Question"), front, (
                        <Button
                            size="sm"
                            variant="quiet"
                            icon={<SquareDashed className="h-4 w-4" aria-hidden="true" />}
                            disabled={!draft.front.trim() || busy}
                            // The press must not take the selection it works on.
                            onMouseDown={e => e.preventDefault()}
                            onClick={hide}
                        >
                            {t("Hide a word")}
                        </Button>
                    ))}
                    {side('back', t("Answer"), back, undefined, keyboard && t("Enter adds the card, Shift+Enter starts a new line."))}
                </div>
                <section aria-label={t("Preview")} className="min-w-0 flex-[2_1_15rem] space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <p aria-hidden="true" className="text-help font-medium text-strong">{t("Preview")}</p>
                        <SegmentedControl
                            size="sm"
                            label={t("Preview")}
                            value={shown}
                            onChange={setShown}
                            options={[{ value: 'front', label: t("Question") }, { value: 'back', label: t("Answer") }]}
                        />
                    </div>
                    <div className="flex min-h-40 items-center rounded-xl border border-line bg-surface p-4">
                        {draftIsEmpty(draft)
                            ? <p className="w-full text-center text-help text-muted">{t("Your card shows here as you write it.")}</p>
                            : <CardFace front={draft.front.trim()} back={draft.back.trim()} flipped={shown === 'back'} media={draftMedia(draft)} size="feed" />}
                    </div>
                </section>
            </div>
        </Modal>
    );
}

/** One side of the card: its words, and under them a picture and a sound, chosen, pasted or dropped. */
function SideField({ label, files, aside, hint, onFiles, onRemove, children }: {
    label: string;
    files: CardFile[];
    aside?: ReactNode;
    hint?: ReactNode;
    onFiles: (files: File[], kind?: CardFileKind) => void;
    onRemove: (file: CardFile) => void;
    children: (id: string) => ReactNode;
}) {
    const { t } = useTranslation();
    const group = useId();
    const [over, setOver] = useState(false);
    const pickers = { image: useRef<HTMLInputElement>(null), audio: useRef<HTMLInputElement>(null) };

    const paste = (e: ClipboardEvent) => {
        // Words copied from a document or a sheet come with a picture of themselves.
        if (!e.clipboardData.files.length || e.clipboardData.getData('text/plain')) return;
        e.preventDefault();
        onFiles([...e.clipboardData.files]);
    };
    const holdsFiles = (e: DragEvent) => e.dataTransfer.types.includes('Files');
    const picker = (kind: CardFileKind, words: string, icon: ReactNode) => !files.some(f => f.kind === kind) && (
        <>
            <Button size="sm" icon={icon} onClick={() => pickers[kind].current?.click()}>{words}</Button>
            <input
                ref={pickers[kind]} type="file" accept={`${kind}/*`} className="sr-only" tabIndex={-1} aria-hidden="true"
                onChange={e => { onFiles([...(e.target.files ?? [])], kind); e.target.value = ''; }}
            />
        </>
    );
    return (
        <div
            role="group"
            aria-label={label}
            id={group}
            className={`space-y-2 rounded-lg ${over ? 'ring-2 ring-accent ring-offset-4 ring-offset-surface' : ''}`}
            onPaste={paste}
            onDragOver={e => { if (holdsFiles(e)) { e.preventDefault(); setOver(true); } }}
            onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as globalThis.Node | null)) setOver(false); }}
            onDrop={e => { if (!holdsFiles(e)) return; e.preventDefault(); setOver(false); onFiles([...e.dataTransfer.files]); }}
        >
            <Field label={label} aside={aside} hint={hint}>{children}</Field>
            {files.map(f => (
                <div key={f.id} className="flex items-center gap-3">
                    {f.kind === 'image'
                        ? <img src={heldFileUrl(f.id)} alt="" className="h-12 w-16 shrink-0 rounded-lg bg-hover object-cover" />
                        : <span className="flex h-12 w-16 shrink-0 items-center justify-center rounded-lg bg-hover text-muted"><Volume2 className="h-5 w-5" aria-hidden="true" /></span>}
                    <span className="min-w-0 flex-1 truncate text-help text-normal" dir="auto">{f.name}</span>
                    <IconButton size="sm" label={t("Remove {{name}}", { name: f.name })} icon={<X className="h-4 w-4" />} onClick={() => onRemove(f)} />
                </div>
            ))}
            {files.length < 2 && (
                <div className="flex flex-wrap gap-2">
                    {picker('image', t("Picture"), <ImagePlus className="h-4 w-4" aria-hidden="true" />)}
                    {picker('audio', t("Sound"), <Music className="h-4 w-4" aria-hidden="true" />)}
                </div>
            )}
        </div>
    );
}
