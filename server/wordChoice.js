// server/wordChoice.js — the words of a list the learner asked for in a chat.
//
// The assistant proposes a list ("30 words for the kitchen, Dutch"), the
// learner presses, and a model chooses the words here; server/wordListDeck.js
// then writes and checks each word's meaning and sentence like those of a
// pasted list. This module gives words only, never a meaning.
//
// A word the learner has already is left out: any live card's front or back in
// a course or deck that teaches the list's language, a front where the course
// names no language, and a word still waiting in another list. The two are
// compared as a learner would: without the article, the case, a note in
// brackets, or the vowel marks Arabic and Hebrew may be written with. What was
// left out is named in the next round, so the model gives others.

import db from './database.js';
import { generateResponse } from './ai.js';
import { parseObjectResponse } from './agentic.js';
import { getLanguage, SCRIPTS } from './language.js';
import { stripCardMarkup } from '../src/utils/cardText.ts';

/** How often a model is asked before the list is as long as it gets. */
export const CHOICE_ROUNDS = 4;
/** The longest entry taken as a word or a fixed expression. */
const ENTRY_MAX = 60;
/** How many words one call is told to leave out. */
const AVOID_MAX = 400;

// A noun as its dictionary entry, where that carries the article.
/** @type {Record<string, string>} */
const NOUN = {
    nl: 'het huis', de: 'das Haus', fr: 'la maison', es: 'la casa', it: 'la casa', pt: 'a casa', el: 'το σπίτι',
    sv: 'ett hus', da: 'et hus', nb: 'et hus', ro: 'o casă',
};
// The articles a noun is listed with, by language. A word that IS an article
// stays: it is only taken off when something follows it.
/** @type {Record<string, string>} */
const ARTICLES = {
    nl: 'de|het|een', de: 'der|die|das|ein|eine', fr: 'le|la|les|un|une|des', es: 'el|la|los|las|un|una',
    it: 'il|lo|la|i|gli|le|un|uno|una', pt: 'o|a|os|as|um|uma', en: 'the|an?|to',
    sv: 'en|ett', da: 'en|et', nb: 'en|ei|et', ro: 'un|o', el: 'ο|η|το|οι|τα',
};
/** @type {Record<string, RegExp>} */
const ELIDED = { fr: /^[ld]['’]\s*/u, it: /^(?:l|un)['’]\s*/u };
// Arabic and Hebrew signs over and under the letters, written or not at will;
// the Hebrew hyphen (U+05BE) between them is not one.
const VOWEL_MARKS = /[\u0591-\u05BD\u05BF\u05C1\u05C2\u05C4\u05C5\u05C7\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/g;
export const BRACKETS = /\s*[([（【][^)\]）】]*[)\]）】]/g;

/**
 * One entry as it is compared: '' when nothing of it is a word.
 * @param {unknown} text
 * @param {string} language
 */
export function wordKey(text, language) {
    let s = String(text ?? '').normalize('NFC').toLowerCase().replace(BRACKETS, ' ').replace(VOWEL_MARKS, '').replace(/\u05BE/g, '-')
        .replace(/\s+/g, ' ').replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}\p{M}]+$/gu, '');
    let bare = s;
    if (ELIDED[language]) bare = bare.replace(ELIDED[language], '');
    if (ARTICLES[language]) bare = bare.replace(new RegExp(`^(?:${ARTICLES[language]}) (?=\\S)`, 'u'), '');
    if (bare) s = bare;
    return s;
}

/**
 * The one word a card's front asks about, as it is written: without its article
 * or a note in brackets. Null for more than one word.
 * @param {unknown} text
 * @param {string} language
 */
export function bareWord(text, language) {
    let s = String(text ?? '').normalize('NFC').replace(BRACKETS, ' ').replace(/\s+/g, ' ')
        .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}\p{M}]+$/gu, '');
    if (ELIDED[language]) s = s.replace(new RegExp(ELIDED[language].source, 'iu'), '');
    if (ARTICLES[language]) s = s.replace(new RegExp(`^(?:${ARTICLES[language]}) (?=\\S)`, 'iu'), '');
    return s && !/[\s,;/]/.test(s) ? s : null;
}

/**
 * A card's stored media after its front was edited. A recording the archive gave
 * for the old word goes, and stays where the word is still the same ("huis"
 * for "het huis") or the front was emptied, which makes the sound the question.
 * A deck's own clips carry no credit and are left alone.
 * @param {string} raw the `media` column @param {unknown} was @param {unknown} now @param {string} language
 * @returns {string | null}
 */
export function mediaAfterEdit(raw, was, now, language) {
    let media;
    try { media = JSON.parse(raw); } catch { return raw; }
    if (!Array.isArray(media?.front)) return raw;
    const blank = !String(now ?? '').trim();
    const word = bareWord(now, language);
    const front = media.front.flatMap((/** @type {any} */ m) => {
        if (m?.kind !== 'audio' || !m.credit || m.at !== was) return [m];
        // Anki brings a recording back without its word: the old front has it.
        const said = m.say ?? bareWord(was, language);
        if (!said) return [m];
        if (blank) return [{ ...m, at: '', say: said }];
        return word?.toLocaleLowerCase() === said.toLocaleLowerCase() ? [{ ...m, at: now }] : [];
    });
    return front.length || media.back?.length ? JSON.stringify({ ...media, front }) : null;
}

/**
 * The keys a card's side holds: "het huis, de woning" is two words.
 * @param {unknown} side
 * @param {string} language
 */
function keysOf(side, language) {
    return stripCardMarkup(String(side ?? '')).replace(BRACKETS, ' ').split(/[,;/\n、，；،؛]/)
        .filter(p => p.trim().length <= ENTRY_MAX).map(p => wordKey(p, language)).filter(Boolean);
}

/**
 * Every word of `language` the learner has, as `wordKey`s; `except` is a deck not to read.
 * The heading over a covered picture is no word: only the name of its part counts.
 * @param {string} language
 * @param {{ except?: number | null }} [opts]
 * @returns {Set<string>}
 */
export function ownedWords(language, { except = null } = {}) {
    /** @type {Set<string>} */
    const owned = new Set();
    const cards = db.prepare(`SELECT CASE WHEN f.covers IS NULL THEN f.front END AS front, CASE WHEN p.learning_language = ? THEN f.back END AS back
        FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id JOIN live_projects p ON p.id = n.project_id
        WHERE p.learning_language = ? OR p.learning_language IS NULL OR length(trim(p.learning_language)) = 0`);
    for (const c of /** @type {Iterable<{ front: string | null, back: string | null }>} */ (cards.iterate(language, language))) {
        for (const key of keysOf(c.front, language)) owned.add(key);
        if (c.back) for (const key of keysOf(c.back, language)) owned.add(key);
    }
    const waiting = db.prepare("SELECT s.value FROM settings s JOIN live_projects p ON s.key = 'word_list_pending_' || p.uuid WHERE p.id IS NOT ?").pluck();
    for (const raw of /** @type {Iterable<string>} */ (waiting.iterate(except))) {
        try {
            const list = JSON.parse(raw);
            if (list.subject) continue;
            if (list.wordLanguage && list.wordLanguage !== language) continue;
            for (const it of list.items ?? []) for (const key of keysOf(it.word, language)) owned.add(key);
        } catch { /* a row nobody can read holds no word */ }
    }
    return owned;
}

/**
 * A model's entry as the front of a card, or null: one plain line in the list's own script.
 * @param {unknown} raw
 * @param {string} language
 */
export function usableWord(raw, language) {
    if (typeof raw !== 'string') return null;
    const s = raw.replace(/[*_`#]/g, '').replace(BRACKETS, ' ').replace(/\s+/g, ' ')
        .replace(/^\s*(?:\d+[.)]|[-•])\s+/, '').trim();
    if (!s || s.length > ENTRY_MAX || !/\p{L}/u.test(s) || /[=:;|,/]/.test(s)) return null;
    // A Japanese list holds no "neko": the entry is written as the language is.
    const scripts = getLanguage(language)?.scripts ?? [];
    if (scripts.length && !SCRIPTS.some(x => scripts.includes(x.name) && x.re.test(s))) return null;
    return s;
}

/** @typedef {{ name: string, about: string, language: string }} AskedList */

/**
 * @param {AskedList} list
 * @param {{ count: number, avoid: string[] }} round
 */
export function wordChoicePrompt({ name, about, language }, { count, avoid }) {
    const source = getLanguage(language)?.name ?? language;
    const system = `You choose the words of a vocabulary list for somebody who learns ${source}.
CRITICAL: Output ONLY a JSON object:
{"words": ["...", "..."]}
Rules:
1. Every entry is one ${source} word, or one fixed expression where ${source} says it so, spelled and written as ${source} is written.
2. The form a dictionary lists: a verb in the infinitive (or the form ${source} dictionaries use), an adjective uninflected, a noun in the singular${NOUN[language] ? `, ALWAYS with its article in front ("${NOUN[language]}")` : ''}.
3. Words that fit what the list is for and its level, the ones met most often first. Real, current words only: never a name, a brand or an invented word.
4. No entry twice, and no two forms of the same word: never a singular and its plural, never a verb and its past form.
5. The words only: no translation, no number, no pronunciation, no note.`;
    const user = `The list: ${name}${about ? `\nWhat it is for: ${about}` : ''}
Give ${count} words.${avoid.length ? `\nLeave these out, the learner has them: ${avoid.join(', ')}` : ''}`;
    return { system, user };
}

/**
 * Up to `count` entries a model chooses, asked for in rounds until there are
 * enough: none twice, and none of `owned`. What is left out is named in the
 * next round. `ask` makes one call; `field` is the list in its answer, and
 * `read` makes one entry of an item, with the `key` it is compared by and the
 * `label` it is named by, or null. `known` counts the entries left out as
 * owned, `replies` the answers that could be read; `wanted` says, before each
 * call, whether anybody still waits. `avoid` is named from the first call on.
 * @template {{ key: string, label: string }} E
 * @param {{ count: number, field: string, owned: Set<string>, avoid?: string[], read: (raw: unknown) => E | null,
 *   ask: (round: { count: number, avoid: string[] }) => Promise<string>, signal?: AbortSignal, wanted?: () => boolean }} how
 */
export async function chooseEntries({ count, field, owned, avoid = [], read, ask, signal, wanted = () => true }) {
    /** @type {E[]} */
    const chosen = [];
    /** @type {Set<string>} */
    const taken = new Set();
    /** @type {Map<string, string>} */
    const leftOut = new Map();
    let replies = 0;
    for (let round = 0; round < CHOICE_ROUNDS && chosen.length < count && wanted(); round++) {
        const need = count - chosen.length;
        let resp;
        try {
            // A few more than needed: some are ones the learner has.
            resp = await ask({ count: need + Math.ceil(need / 4), avoid: [...avoid, ...chosen.map(e => e.label), ...leftOut.values()].slice(-AVOID_MAX) });
        } catch (err) {
            // What an earlier round gave is kept: a shorter list, not none.
            if (signal?.aborted || !chosen.length) throw err;
            break;
        }
        signal?.throwIfAborted();
        let reply = null;
        try { reply = parseObjectResponse(resp, { key: field })?.[field]; } catch { /* asked again */ }
        if (!Array.isArray(reply)) continue;
        replies++;
        let fresh = 0;
        for (const raw of reply) {
            const entry = read(raw);
            if (!entry?.key || taken.has(entry.key)) continue;
            if (owned.has(entry.key)) {
                if (!leftOut.has(entry.key)) { leftOut.set(entry.key, entry.label); fresh++; }
                continue;
            }
            if (chosen.length >= count) continue;
            taken.add(entry.key);
            chosen.push(entry);
            fresh++;
        }
        // Nothing it had not said before: another round would say it again.
        if (!fresh) break;
    }
    return { chosen, known: leftOut.size, replies };
}

/**
 * Up to `count` words for the list, none the learner has (`chooseEntries`).
 * @param {AskedList & { count: number }} list
 * @param {{ owned: Set<string>, signal?: AbortSignal, wanted?: () => boolean }} how
 */
export async function chooseWords({ name, about, count, language }, { owned, signal, wanted }) {
    const { chosen, known, replies } = await chooseEntries({
        count, field: 'words', owned, signal, wanted,
        read: (raw) => {
            const word = usableWord(raw, language);
            return word ? { key: wordKey(word, language), label: word } : null;
        },
        ask: (round) => {
            const { system, user } = wordChoicePrompt({ name, about, language }, round);
            return generateResponse(user, system, [], { temperature: 0.5, signal, operation: 'questions', job: 'questions', callId: 'wordlist.choose' });
        },
    });
    return { words: chosen.map(e => e.label), known, replies };
}
