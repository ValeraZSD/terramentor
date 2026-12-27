import { sniffMediaType } from '../../server/fileKinds.js';
import type { CardMediaRef, CardMediaSides } from '../components/CardMedia';
import { prepareImage } from './attachImage';
import { keepFiles, keptFilesOf } from './draftFiles';
import { holdFile, releaseFile } from './unsavedFiles';

/** The most one picture or sound of a card may take (`CARD_FILE_BYTES`, server/newCard.js). */
export const CARD_FILE_MB = 20;

export type CardSide = 'front' | 'back';
export type CardFileKind = 'image' | 'audio';

/** A picture or a sound chosen for a card that is not saved yet. */
export interface CardFile {
    /** Its id for the preview (`unsavedFiles.ts`). */
    id: string;
    kind: CardFileKind;
    file: Blob;
    name: string;
}

export interface CardDraft {
    front: string;
    back: string;
    /** At most one of each kind on each side. */
    files: Record<CardSide, CardFile[]>;
    /** Sent once and never answered: the card may be there already. */
    unsure?: boolean;
}

export const EMPTY_DRAFT: CardDraft = { front: '', back: '', files: { front: [], back: [] } };

export const sideIsEmpty = (d: CardDraft, side: CardSide) => !d[side].trim() && !d.files[side].length;
export const draftIsEmpty = (d: CardDraft) => sideIsEmpty(d, 'front') && sideIsEmpty(d, 'back');
/** Is there anything in it at all, also a space the learner typed? */
const isUntouched = (d: CardDraft) => !d.front && !d.back && !d.files.front.length && !d.files.back.length;

/** The draft's files as the media of the card it will be. */
export function draftMedia(d: CardDraft): CardMediaSides {
    const side = (s: CardSide): CardMediaRef[] => d.files[s].map(f => ({
        hash: f.id, kind: f.kind, name: f.name,
        // Set, so that no stored description is asked for: there is none yet.
        alt: f.name,
        ...(f.kind === 'audio' && d[s].trim() ? { at: d[s].trim() } : {}),
        ...(f.kind === 'image' && s === 'front' && !d.front.trim() ? { prompt: true } : {}),
    }));
    const [front, back] = [side('front'), side('back')];
    // The question's picture stays beside the answer, as the saved card keeps it (server/newCard.js).
    const asked = front.find(m => m.kind === 'image');
    if (asked && !back.some(m => m.kind === 'image')) back.push({ ...asked, prompt: undefined });
    return { front, back };
}

// ---- kept until it is added --------------------------------------------------
// The words in the browser's own storage and the files in its database, so a
// reload keeps both; the words can be read at once, the files a moment later.

const storageKey = (place: string) => `terramentor.newCard.${place}`;
const keptFiles = new Map<string, CardDraft['files']>();

interface Stored { front?: unknown; back?: unknown; unsure?: unknown; files?: unknown; at?: unknown }
const stored = (place: string): Stored => {
    try { return JSON.parse(localStorage.getItem(storageKey(place)) ?? '{}') ?? {}; } catch { return {}; /* no storage, or not ours */ }
};
const listed = (files: CardDraft['files']) => (['front', 'back'] as const).flatMap(side => files[side].map(f => ({ side, kind: f.kind, name: f.name, file: f.file })));

/** Has this draft files that an earlier page kept? */
export const hasFilesToRead = (place: string) => !keptFiles.has(place) && Number(stored(place).files) > 0;

/** The files an earlier page kept for this draft, `whole` false when one is missing. Null when they cannot be read now. */
export async function readDraftFiles(place: string): Promise<{ files: CardDraft['files']; whole: boolean } | null> {
    const files: CardDraft['files'] = { front: [], back: [] };
    // Read first: a word typed meanwhile writes this again.
    const named = Number(stored(place).files);
    const kept = await keptFilesOf(place);
    if (!kept) return null;
    for (const f of kept) files[f.side].push({ id: holdFile(f.file), kind: f.kind, name: f.name, file: f.file });
    keptFiles.set(place, files);
    return { files, whole: kept.length >= named };
}

export function readDraft(place: string): CardDraft {
    const words = stored(place);
    return {
        front: typeof words.front === 'string' ? words.front : '',
        back: typeof words.back === 'string' ? words.back : '',
        files: keptFiles.get(place) ?? EMPTY_DRAFT.files,
        unsure: words.unsure === true,
    };
}

/** The section a kept draft was going to. */
export const draftPlace = (place: string) => Number(stored(place).at);

/** Keep the draft, and `at`, the section it goes to. */
export function keepDraft(place: string, d: CardDraft, at?: number) {
    let files = listed(d.files).length;
    // Files that could not be read yet stay where they are, until others are chosen or the card is added.
    const unread = !files && d !== EMPTY_DRAFT && hasFilesToRead(place);
    if (unread) files = Number(stored(place).files);
    else {
        if (keptFiles.get(place) !== d.files) void keepFiles(place, listed(d.files));
        keptFiles.set(place, d.files);
    }
    try {
        if (isUntouched(d) && !unread) localStorage.removeItem(storageKey(place));
        else localStorage.setItem(storageKey(place), JSON.stringify({ front: d.front, back: d.back, unsure: d.unsure, files, at }));
    } catch { /* storage full or refused: the words stay in the form */ }
}

// ---- a gap in the question ---------------------------------------------------

/** What stands in the question where a word was taken out, as in an imported Anki cloze (server/ankiNotes.js). */
export const GAP = '[...]';

// TypeScript's library for our target does not name it, and an older browser does not have it.
interface Words { segment(text: string): Iterable<{ segment: string; index: number; isWordLike?: boolean }> }
const Segmenter = (Intl as unknown as { Segmenter?: new (locale: undefined, options: { granularity: 'word' }) => Words }).Segmenter;

/** The word the caret touches, or null. */
function wordAt(text: string, at: number): [number, number] | null {
    // Segmenter knows where a word ends in Japanese or Thai, which use no spaces.
    if (Segmenter) {
        for (const s of new Segmenter(undefined, { granularity: 'word' }).segment(text)) {
            if (s.isWordLike && s.index <= at && at <= s.index + s.segment.length) return [s.index, s.index + s.segment.length];
        }
        return null;
    }
    const before = /[\p{L}\p{M}\p{N}'’-]*$/u.exec(text.slice(0, at))![0].length;
    const after = /^[\p{L}\p{M}\p{N}'’-]*/u.exec(text.slice(at))![0].length;
    return before + after ? [at - before, at + after] : null;
}

/**
 * Take the selected words, or the word the caret touches, out of the question
 * and put them in the answer. Several gaps read in the order of the sentence,
 * "a, b". Null when there is nothing there to hide.
 */
export function makeGap({ front, back }: { front: string; back: string }, start: number, end: number): { front: string; back: string; caret: number } | null {
    let from = start, to = end;
    while (from < to && /\s/.test(front[from])) from++;
    while (to > from && /\s/.test(front[to - 1])) to--;
    if (from === to) {
        const word = wordAt(front, from);
        if (!word) return null;
        [from, to] = word;
    }
    const hidden = front.slice(from, to);
    if (hidden.includes(GAP)) return null;
    const gaps = front.split(GAP).length - 1;
    const answers = gaps ? back.trim().split(', ') : [];
    const before = front.slice(0, from).split(GAP).length - 1;
    // An answer that is no longer one word per gap was rewritten by the learner: add to it, leave its order.
    const next = gaps && answers.length === gaps
        ? [...answers.slice(0, before), hidden, ...answers.slice(before)].join(', ')
        : [back.trim(), hidden].filter(Boolean).join(', ');
    return { front: front.slice(0, from) + GAP + front.slice(to), back: next, caret: from + GAP.length };
}

// ---- a chosen file -----------------------------------------------------------

export type FileRefusal = 'not_picture' | 'not_sound' | 'too_large';

const looksLikeSound = (f: File) => f.type.startsWith('audio/') || /\.(mp3|m4a|ogg|oga|opus|wav|flac|aac)$/i.test(f.name);

/** Is it, by its bytes, a kind the app can show or play? */
async function isKind(blob: Blob, kind: CardFileKind): Promise<boolean> {
    const type = sniffMediaType(new Uint8Array(await blob.slice(0, 256).arrayBuffer()));
    return type?.kind === kind && type.ext !== 'heic';
}

/** Make a chosen, pasted or dropped file ready for a card, or say why it cannot be one. */
export async function readCardFile(file: File, kind: CardFileKind = looksLikeSound(file) ? 'audio' : 'image'): Promise<CardFile | FileRefusal> {
    let ready: { blob: Blob; name: string } | null = { blob: file, name: file.name };
    if (kind === 'image') {
        ready = await prepareImage(file);
        // Another kind the browser can draw is drawn again as one the app keeps.
        if (ready && !await isKind(ready.blob, 'image')) ready = await prepareImage(file, { always: true });
    }
    if (!ready || !await isKind(ready.blob, kind)) return kind === 'image' ? 'not_picture' : 'not_sound';
    if (ready.blob.size > CARD_FILE_MB * 1024 * 1024) return 'too_large';
    const id = holdFile(ready.blob);
    if (kind === 'image') {
        const drawn = await createImageBitmap(ready.blob).then(b => { b.close(); return true; }, () => false);
        if (!drawn) { releaseFile(id); return 'not_picture'; }
    }
    return { id, kind, file: ready.blob, name: ready.name || (kind === 'image' ? 'picture' : 'sound') };
}
