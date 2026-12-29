// server/deckSubject.js — the cards of a deck on any subject, asked for in a chat.
//
// The row of work left, the task, the stops and the restarts are the word
// list's (server/wordListDeck.js). Here is what differs: which THINGS the deck
// asks about (`chooseThings`), and one batch of cards for them (`runBatch`).
//
//   - No pictures: a question and a short answer, kept only when the cold
//     check (`checkItemKeys`) gives the same answer in both of its passes.
//   - A picture on the answer (`back`): the same card first, then the photo is
//     owed to it, as an example sentence is owed to a word. None found: the
//     card stays text.
//   - A picture as the question (`front`): the photo is the whole front and the
//     thing's name the back. No sure photo, no card. A line on how to tell the
//     thing is added only when the cold check names the thing from that line.
//
// A photo comes from `photosForThings` (server/topicPhotos.js), which says when
// one is sure enough. When the archive cannot be asked, its things wait in the
// row (`down`) instead of being given up.

import db from './database.js';
import { aiProvenance, generateResponse } from './ai.js';
import { parseObjectOrNull } from './agentic.js';
import { checkItemKeys, isShortKey } from './feedQuality.js';
import { getLanguage } from './language.js';
import { languageLine } from './promptContext.js';
import { creditOf, photosForThings, storePhoto } from './topicPhotos.js';
import { statementCache } from './statements.js';
import { chooseEntries } from './wordChoice.js';

/** Things per call when each needs a photo: the first cards are there within a minute. */
export const PHOTO_BATCH = 6;
const NAME_MAX = 80;
const QUESTION_MAX = 200;
const NOTE_MAX = 160;

const stmt = statementCache();

/** @typedef {import('./topicPhotos.js').FoundPhoto} FoundPhoto */
/** @typedef {'front' | 'back' | null} PictureSide */
/**
 * One thing the deck asks about, as the row of work left holds it. With a
 * `cardId` its card is there and waits for a photo; `answer` is that card's back.
 * @typedef {{ cardId: number | null, nodeId: number, word: string, search?: string, answer?: string, tries?: number, checkDown?: boolean }} Item
 */
/** @typedef {{ name: string, about?: string, language: string, photo?: boolean }} Deck */
/** @typedef {{ signal?: AbortSignal }} How */

/** @param {unknown} s */
const oneLine = (s) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '');
/**
 * Text as two of them are compared: letters, digits and signs ("C" is not
 * "C++"), without case or the accents of European scripts. A mark of another
 * script is part of its letter, and so are the ones that make й, ў and ї.
 * @param {unknown} s
 */
const plainKey = (s) => (String(s ?? '').normalize('NFKD').replace(/([иу]\u0306|і\u0308)|[\u0300-\u036f]/giu, '$1').normalize('NFC').toLowerCase()
    .match(/[\p{L}\p{M}\p{N}]+|[\p{S}#*/%]|(?<=\d ?)-(?= ?\d)|(?<![^\s(])-(?=\d)/gu) ?? []).join(' ');
const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const UNSPACED_RUN = new RegExp(`(?:${NO_SPACES.source}\\p{M}*)+`, 'gu');
const HANGUL_END = /\p{Script=Hangul}{2}$/u;
/**
 * Does the text say the part? As whole words, where a Latin word or a number
 * among letters written without spaces is a word of its own, and a Korean
 * word may carry a particle.
 * @param {string} text @param {string} part
 */
function holds(text, part) {
    const said = plainKey(text), key = plainKey(part);
    if (NO_SPACES.test(part)) return said.includes(key);
    const words = ` ${said.replace(UNSPACED_RUN, ' $& ')} `;
    return words.includes(HANGUL_END.test(key) ? ` ${key}` : ` ${key} `);
}

/** The writer's stamp, naming the fields it wrote. @param {string[]} fields */
export const stampWith = (fields) => {
    const raw = aiProvenance({ job: 'questions' });
    if (!raw) return null;
    try { return JSON.stringify({ ...JSON.parse(raw), fields }); } catch { return raw; }
};

/** A model's name for a thing, or null: one plain line, no address in it. @param {unknown} raw */
function usableName(raw) {
    const s = oneLine(raw).replace(/[*_`]|^#+\s/g, '').replace(/^\s*(?:\d+[.)]|[-•])\s+/, '').trim();
    return s && s.length <= NAME_MAX && /[\p{L}\p{N}]/u.test(s) && !/\b(?:https?|www)\b/i.test(s) ? s : null;
}

/** What the cards of a deck already ask about, to leave out of the next one. @param {number | null} projectId */
function cardsOf(projectId) {
    const rows = /** @type {{ front: string, back: string }[]} */ (projectId ? stmt(`SELECT f.front, f.back FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id
        WHERE n.project_id = ? ORDER BY f.id`).all(projectId) : []);
    return {
        keys: new Set(rows.flatMap(r => [plainKey(r.front), plainKey(r.back)]).filter(Boolean)),
        labels: rows.map(r => [r.front, r.back].map(oneLine).filter(Boolean).join(' = ').slice(0, 160)),
    };
}

/**
 * @param {{ name: string, about?: string, language: string, pictures?: PictureSide }} deck
 * @param {{ count: number, avoid: string[] }} round
 */
export function thingsPrompt({ name, about, language, pictures }, { count, avoid }) {
    const lang = getLanguage(language)?.name ?? 'English';
    const keys = pictures ? '{"name": "...", "search": "..."}' : '{"name": "..."}';
    const system = `You choose what the flashcards of a deck are about, for somebody who wants to learn its subject. One card is made for each thing you name.
CRITICAL: Output ONLY a JSON object:
{"things": [${keys}, ...]}
Rules:
1. ${pictures === 'front'
        ? `Every "name" is one thing a learner tells by its look, and the answer to a photo of it: its usual name in ${lang}, exact enough that one clear photo shows it (a species, a building, a painting), never a group, a part or an idea. No two whose photos an expert could not tell apart.`
        : `Every "name" is one thing of the subject worth a card of its own (a part, a term, a place, a person, an event, a fact), named in ${lang} in a few words. Never a chapter or a whole field.`}
2. Only what the deck is for and at its level, the most worth knowing first. Real and established things only: when you are not sure one exists or belongs, leave it out.
3. No entry twice, and never the same thing under two names.${pictures ? `
4. "search" is the one name a photo archive in English files it under: the scientific name of an animal or a plant, the own or the English name of a building, a place, a person or a work. The name alone, no other words.` : ''}`;
    const user = `The deck: ${name}${about ? `\nWhat it is for: ${about}` : ''}
Name ${count} things.${avoid.length ? `\nLeave these out, they have a card already:\n${avoid.map(a => `- ${a}`).join('\n')}` : ''}`;
    return { system, user };
}

/**
 * Up to `count` things for the deck to ask about, as `{ name, search }`.
 * `besides` is a deck whose cards are left out.
 * @param {{ name: string, about?: string, count: number, language: string, pictures?: PictureSide, besides?: number | null }} deck
 * @param {{ signal?: AbortSignal, wanted?: () => boolean }} how
 */
export async function chooseThings({ name, about, count, language, pictures = null, besides = null }, { signal, wanted }) {
    const had = cardsOf(besides);
    /** @type {Set<string>} */
    const names = new Set();
    /** @type {Set<string>} */
    const searches = new Set();
    const { chosen, known, replies } = await chooseEntries({
        count, field: 'things', owned: had.keys, avoid: had.labels, signal, wanted,
        read: (raw) => {
            const said = /** @type {{ name?: unknown, search?: unknown } | null} */ (raw);
            const label = usableName(typeof raw === 'string' ? raw : said?.name);
            if (!label) return null;
            const key = plainKey(label);
            const search = pictures ? usableName(said?.search) ?? label : null;
            // The same archive name twice would be two cards with one right photo.
            if (search && !names.has(key) && searches.has(plainKey(search))) return null;
            names.add(key);
            if (search) searches.add(plainKey(search));
            return { key, label, search };
        },
        ask: (round) => {
            const { system, user } = thingsPrompt({ name, about, language, pictures }, round);
            return generateResponse(user, system, [], { temperature: 0.5, signal, operation: 'questions', job: 'questions', callId: 'deck.choose' });
        },
    });
    return { things: chosen.map(({ label, search }) => ({ word: label, ...(search ? { search } : {}) })), known, replies };
}

/** @param {{ word: string, search?: string }[]} things @param {Deck} deck */
export function cardsPrompt(things, { name, about, language, photo }) {
    const lang = getLanguage(language)?.name ?? 'English';
    const system = photo
        ? `You write one line for the answer side of each flashcard. The question side is a photo of the thing, the answer is its name.
CRITICAL: Output ONLY a JSON object:
{"items": [{"n": 1, "note": "..."}, ...]}
Rules:
1. One entry per thing, with its number.
2. "note": one short line in ${lang} on how to tell it from the ones it is mistaken for: what is seen on a photo of it, the surest mark first. Exact enough that an expert who reads only the line names the thing.
3. Never write its name in the line. Say only what is certain and always so.
4. No other keys, no explanations.`
        : `You write one flashcard for each numbered thing of a deck.
CRITICAL: Output ONLY a JSON object:
{"items": [{"n": 1, "question": "...", "answer": "..."}, ...]}
Rules:
1. One entry per thing, with its number, in ${lang}.
2. "question" asks for the one fact about the thing most worth knowing for what the deck is for. It stands on its own (never "it", "this deck" or "the following"), names what it asks about, and has exactly ONE right answer that an expert would give in the same words.
3. "answer": that answer alone, at most 4 words and 32 characters. When the fact needs a sentence, turn the card round and ask for the name.
4. The question never holds its own answer or gives it away. Questions of one kind are worded alike.
5. Only established facts. No other keys, no explanations.`;
    const user = `The deck: ${name}${about ? `\nWhat it is for: ${about}` : ''}
${things.map((t, i) => `${i + 1}. ${t.word}${t.search && plainKey(t.search) !== plainKey(t.word) ? ` (${t.search})` : ''}`).join('\n')}`;
    return { system, user };
}

/** Ask for one line or card for each thing; the entries by their place. @param {Item[]} things @param {Deck} deck @param {How} how */
async function write(things, deck, { signal }) {
    const { system, user } = cardsPrompt(things, deck);
    const resp = await generateResponse(user, system, [], { temperature: 0.4, signal, operation: 'questions', job: 'questions', callId: 'deck.batch' });
    /** @type {Map<number, { question?: unknown, answer?: unknown, note?: unknown }>} */
    const byPlace = new Map();
    const items = parseObjectOrNull(resp, 'items')?.items;
    /** @type {any[]} */ (Array.isArray(items) ? items : []).forEach((r, k) => {
        const n = (Number.isInteger(r?.n) ? r.n : k + 1) - 1;
        if (n >= 0 && n < things.length && !byPlace.has(n)) byPlace.set(n, r);
    });
    return byPlace;
}

/**
 * The cold check: which of `rows` passed, and which it disputed.
 * @template {{ prompt: string, answer: string }} R
 * @param {string} deckName @param {string} title @param {string | null} promptLabel
 * @param {R[]} rows @param {Deck} deck @param {How} how
 */
async function judged(deckName, title, promptLabel, rows, deck, { signal }) {
    /** @type {Set<R>} */
    const passed = new Set();
    /** @type {Set<R>} */
    const disputed = new Set();
    if (!rows.length) return { passed, disputed };
    const { gone, judgedEveryPass, failedPasses } = await checkItemKeys(deckName, {
        title, ...(promptLabel ? { promptLabel } : {}),
        items: rows.map(r => ({ prompt: r.prompt, answer: r.answer, distractors: [] })),
    }, /** @type {any} */ ({ signal, language: languageLine(getLanguage(deck.language)), locale: deck.language }));
    // A pass that failed decides nothing, for or against.
    if (!failedPasses) rows.forEach((r, i) => { if (gone.has(i)) disputed.add(r); else if (judgedEveryPass.has(i)) passed.add(r); });
    return { passed, disputed };
}

/** @param {number} projectId */
const mediaOf = (projectId) => /** @type {string[]} */ (stmt(`SELECT f.media FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id
    WHERE n.project_id = ? AND f.media IS NOT NULL`).pluck().all(projectId));

/** The photos the deck's cards show already: one picture is never on two cards. @param {number} projectId */
function photosUsed(projectId) {
    /** @type {{ hashes: Set<string>, files: Set<string>, sources: Set<string> }} */
    const used = { hashes: new Set(), files: new Set(), sources: new Set() };
    for (const raw of mediaOf(projectId)) {
        try {
            const media = JSON.parse(raw);
            for (const m of [...(media.front ?? []), ...(media.back ?? [])]) {
                if (m.hash) used.hashes.add(m.hash);
                if (m.credit?.sourceUrl) used.sources.add(m.credit.sourceUrl);
            }
        } catch { /* no picture to compare with */ }
    }
    return used;
}

/**
 * What a batch did. `retry` is asked for again; `disputed` failed the check.
 * @typedef {{ cards: number, examples: number, translationsLeftOut: number, examplesLeftOut: number, duplicates: number,
 *   photos: number, photosLeftOut: number, retry: Item[], disputed: Item[], down?: boolean }} Counts
 */
/** @returns {Counts} */
const newCounts = () => ({ cards: 0, examples: 0, translationsLeftOut: 0, examplesLeftOut: 0, duplicates: 0, photos: 0, photosLeftOut: 0, retry: [], disputed: [] });

/**
 * One batch: write, check, find the photos, store. Same contract as the word
 * list's own batch: returns counts or `{ projectGone }`, and `settle(counts)`
 * runs inside the write transaction. `down`: the photo archive cannot be asked
 * now, so the run stops and what is in `retry` waits. `room` is how many more
 * cards the deck was asked for.
 * @param {number} projectId @param {Item[]} batch
 * @param {{ about?: string, translateTo: string, pictures?: PictureSide }} pending @param {string} deckName
 * @param {{ signal?: AbortSignal, settle?: (counts: Counts) => void, room?: number }} how
 * @returns {Promise<Counts | { projectGone: true }>}
 */
export async function runBatch(projectId, batch, pending, deckName, { signal, settle, room = Infinity }) {
    const gone = () => !stmt('SELECT 1 FROM live_projects projects WHERE id = ?').get(projectId);
    if (gone()) return { projectGone: true };
    const deck = { name: deckName, about: pending.about, language: pending.translateTo, photo: pending.pictures === 'front' };
    const listName = pending.about ? `${deckName} (${pending.about})` : deckName;
    const counts = newCounts();
    const had = cardsOf(projectId).keys;
    /** @type {{ it: Item, front: string, back: string, extra: string | null, photo?: FoundPhoto }[]} */
    const cards = [];
    /** @type {{ it: Item, photo: FoundPhoto }[]} */
    const owed = [];

    const wantsPhoto = deck.photo ? batch.filter(it => !had.has(plainKey(it.word))) : batch.filter(it => it.cardId);
    /** @type {Map<Item, FoundPhoto>} */
    const photos = new Map();
    if (wantsPhoto.length) {
        const found = await photosForThings(listName, wantsPhoto.map(it => ({ name: it.word, search: it.search })), photosUsed(projectId), { signal });
        if (found.down) { counts.down = true; console.warn('[Deck] the photo archive cannot be asked now:', found.error?.message); }
        wantsPhoto.forEach((it, i) => {
            const got = found.out[i];
            if (got.photo) photos.set(it, got.photo);
            else if (got.none) counts.photosLeftOut++;
            // Not asked, or no answer: it waits, and is not counted as a try of its own.
            else counts.retry.push({ ...it, checkDown: true });
        });
    }
    if (gone()) return { projectGone: true };

    if (deck.photo) {
        const shown = [...photos.keys()];
        /** @type {Awaited<ReturnType<typeof write>>} */
        let notes = new Map();
        if (shown.length) {
            // The card is whole without the line: a writer that is away costs only that.
            try { notes = await write(shown, deck, { signal }); } catch (err) { if (signal?.aborted || /** @type {Error} */ (err)?.name === 'AbortError') throw err; }
        }
        const rows = shown.map((it, i) => ({ it, prompt: oneLine(notes.get(i)?.note), answer: it.word }))
            .filter(r => r.prompt && r.prompt.length <= NOTE_MAX && !holds(r.prompt, r.answer));
        const { passed } = await judged(deckName, `${listName}: told by their look`, 'Which one is described here?', rows, deck, { signal });
        const noteOf = new Map([...passed].map(r => [r.it, r.prompt]));
        for (const it of shown) cards.push({ it, front: '', back: it.word, extra: noteOf.get(it) ?? null, photo: photos.get(it) });
    } else {
        for (const [it, photo] of photos) owed.push({ it, photo });
        const fresh = batch.filter(it => !it.cardId);
        if (fresh.length) {
            const replies = await write(fresh, deck, { signal });
            /** @type {{ it: Item, prompt: string, answer: string }[]} */
            const rows = [];
            fresh.forEach((it, i) => {
                const prompt = oneLine(replies.get(i)?.question), answer = oneLine(replies.get(i)?.answer);
                if (prompt && prompt.length <= QUESTION_MAX && isShortKey(answer) && !holds(prompt, answer)) rows.push({ it, prompt, answer });
                else counts.retry.push(it);
            });
            if (gone()) return { projectGone: true };
            const { passed, disputed } = await judged(deckName, listName, null, rows, deck, { signal });
            for (const r of rows) {
                if (disputed.has(r)) { counts.translationsLeftOut++; counts.disputed.push(r.it); }
                else if (passed.has(r)) cards.push({ it: r.it, front: r.prompt, back: r.answer, extra: null });
                else counts.retry.push({ ...r.it, checkDown: true });
            }
        }
    }
    if (gone()) return { projectGone: true };

    /** @param {Item} it @param {FoundPhoto} photo */
    const stored = (it, photo) => {
        const { hash, name } = storePhoto(projectId, photo, { alt: it.word, generatedBy: stampWith(['description']) });
        return { hash, kind: 'image', name };
    };
    const liveNode = stmt('SELECT 1 FROM live_nodes nodes WHERE id = ?');
    db.transaction(() => {
        for (const c of cards) {
            if (counts.cards >= room) break;
            // Its topic was deleted: the learner removed those cards with it.
            if (!liveNode.get(c.it.nodeId)) continue;
            const key = plainKey(c.front || c.back);
            if (had.has(key)) { counts.duplicates++; continue; }
            had.add(key);
            /** @type {string | null} */
            let media = null;
            if (c.photo) {
                const file = stored(c.it, c.photo);
                // The credit stands beside the answer: an author or a file page can name the thing.
                media = JSON.stringify({ front: [{ ...file, prompt: true }], back: [{ ...file, credit: creditOf(c.photo.candidate) }] });
                counts.photos++;
            }
            const cardId = Number(stmt('INSERT INTO flashcards (node_id, front, back, extra, media, generated_by) VALUES (?, ?, ?, ?, ?, ?)')
                .run(c.it.nodeId, c.front, c.back, c.extra, media, stampWith([...(c.front ? ['front'] : []), 'back', ...(c.extra ? ['extra'] : [])])).lastInsertRowid);
            counts.cards++;
            if (pending.pictures === 'back') counts.retry.push({ cardId, nodeId: c.it.nodeId, word: c.it.word, search: c.it.search, answer: c.back });
        }
        for (const { it, photo } of owed) {
            // Only a card that still says what the photo was found for, and has no picture of the learner's.
            if (!stmt('SELECT 1 FROM live_flashcards flashcards WHERE id = ? AND media IS NULL AND back = ?').get(it.cardId, it.answer)) continue;
            stmt('UPDATE flashcards SET media = ? WHERE id = ?')
                // Named after the thing: the card's answer can be its architect or its year.
                .run(JSON.stringify({ front: [], back: [{ ...stored(it, photo), alt: it.word, credit: creditOf(photo.candidate) }] }), it.cardId);
            counts.photos++;
        }
        settle?.(counts);
    })();
    return counts;
}
