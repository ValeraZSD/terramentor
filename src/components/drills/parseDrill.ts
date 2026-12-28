import { parseLooseJson } from '../visuals/registry';
import type { TFunction } from 'i18next';
import type { DrillItem, DrillMode, DrillSpec, Flashcard } from '../../types';

// The no-op key marker (`k` in src/i18n), declared here rather than imported:
// this module is bundled alone by two gates, and the i18n module brings the
// whole i18next setup with it. The extractor finds keys by the call's NAME.
const k = (key: string): string => key;

/**
 * The ```drill tier: the delegated-widget idea taken to its limit.
 *
 * A widget asks a big model to WRITE a sandboxed HTML app — reliable only
 * at 14B+, which is why that tier is gated. A drill asks the model to write only
 * the app's CONTENT — a JSON item bank + a mode enum — and a hand-written native
 * player renders the loop. There is no code for the model to get wrong, so the
 * drill tier is UNGATED: a 7B produces a flawless kana→sound list, and the exact
 * same player serves elements, verb conjugations, capitals, chords or dates. Same
 * philosophy as "function, not values": never let the model emit the risky
 * part. A drill's risky part is the code, so the app owns it.
 *
 * This module is the parse/validate/normalise front line (the sibling of the
 * visual sanitizers): it turns a fence's loose JSON into a trusted DrillSpec, and
 * synthesises a drill from a node's flashcards for the AI-off degradation path.
 */

/** Fence languages that render as a native drill launcher instead of code. */
export const DRILL_FENCE_LANGS = new Set(['drill', 'practice', 'quiz-drill', 'flashdrill']);

/** Canonical drill fence language, or null for ordinary code / a visual fence. */
export function getDrillLang(language: string | undefined | null): string | null {
    if (!language) return null;
    return DRILL_FENCE_LANGS.has(language.toLowerCase()) ? 'drill' : null;
}

const VALID_MODES: DrillMode[] = ['choice', 'type'];

const asString = (v: unknown): string =>
    typeof v === 'string' ? v.trim()
    : typeof v === 'number' || typeof v === 'boolean' ? String(v)
    : '';

/** Normalise the model's raw modes list to the supported set, defaulting to choice. */
function normaliseModes(raw: unknown): DrillMode[] {
    const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
    const modes = list
        .map(m => asString(m).toLowerCase())
        .map(m => (m === 'multiple_choice' || m === 'mc' || m === 'select' ? 'choice'
            : m === 'text' || m === 'input' || m === 'recall' || m === 'typed' ? 'type' : m))
        .filter((m): m is DrillMode => (VALID_MODES as string[]).includes(m));
    const deduped = [...new Set(modes)];
    return deduped.length ? deduped : ['choice'];
}

function normaliseItems(raw: unknown): DrillItem[] {
    if (!Array.isArray(raw)) return [];
    const items: DrillItem[] = [];
    for (const entry of raw) {
        if (!entry || typeof entry !== 'object') continue;
        const e = entry as Record<string, unknown>;
        // Tolerate the shapes a small model reaches for: prompt/answer, front/back,
        // question/answer, term/definition, q/a.
        const prompt = asString(e.prompt ?? e.front ?? e.question ?? e.term ?? e.q ?? e.left ?? e.cue);
        const answer = asString(e.answer ?? e.back ?? e.correct ?? e.definition ?? e.a ?? e.right ?? e.response);
        if (!prompt || !answer) continue;
        const rawDistractors = e.distractors ?? e.options ?? e.wrong;
        const distractors: unknown[] = Array.isArray(rawDistractors) ? rawDistractors : [];
        const item: DrillItem = { prompt, answer };
        const cleanDistractors = distractors
            .map(asString)
            .filter(d => d && d.toLowerCase() !== answer.toLowerCase());
        if (cleanDistractors.length) item.distractors = [...new Set(cleanDistractors)];
        const note = asString(e.note ?? e.explanation ?? e.hint);
        if (note) item.note = note;
        items.push(item);
    }
    return items;
}

/** The shortest per-item limit a timed drill is given, whatever the model wrote. */
export const MIN_SECONDS_PER_ITEM = 1;

export interface DrillParseResult {
    spec?: DrillSpec;
    error?: string;
}

/**
 * Parse + validate a ```drill fence body into a trusted DrillSpec.
 *
 * Uses the same loose-JSON reader as the visual specs (unquoted keys, trailing
 * commas, single quotes all tolerated), then normalises field-name variants and
 * enforces the one hard invariant a drill needs to be playable: at least two
 * items each carrying a prompt and an answer. Returns a human error string
 * otherwise, which the launcher shows in place of the game (never a crash).
 * The string is a translation KEY (`k`), translated where it is shown: a
 * learner reading Russian got the English sentence verbatim.
 */
export async function parseDrillSpec(fenceBody: string): Promise<DrillParseResult> {
    let raw: unknown;
    try {
        raw = await parseLooseJson(fenceBody);
    } catch {
        return { error: k("This practice drill was written in a form the app can't read, so it can't be opened.") };
    }
    if (!raw || typeof raw !== 'object') {
        return { error: k("This practice drill is empty.") };
    }
    const obj = raw as Record<string, unknown>;
    const items = normaliseItems(obj.items ?? obj.cards ?? obj.questions ?? obj.pairs);
    if (items.length < 2) {
        return { error: k("This practice drill needs at least two items to play.") };
    }

    const target = (obj.target && typeof obj.target === 'object' ? obj.target : {}) as Record<string, unknown>;
    const count = Number(target.count ?? obj.count);
    const secondsRaw = target.seconds_per_item ?? target.secondsPerItem ?? obj.seconds_per_item;
    const seconds = Number(secondsRaw);

    const spec: DrillSpec = {
        kind: asString(obj.kind) || 'recognition',
        title: asString(obj.title) || undefined,
        promptLabel: asString(obj.prompt_label ?? obj.promptLabel) || undefined,
        answerLabel: asString(obj.answer_label ?? obj.answerLabel) || undefined,
        modes: normaliseModes(obj.modes ?? obj.mode),
        items,
        target: {
            count: Number.isFinite(count) && count > 0 ? Math.floor(count) : undefined,
            // Under a second no item is answerable (the clock ticks every
            // 100 ms and the intro would print "0s each"), so a timed drill
            // gets at least one.
            secondsPerItem: Number.isFinite(seconds) && seconds > 0 ? Math.max(MIN_SECONDS_PER_ITEM, seconds) : null,
        },
        source: 'ai',
    };
    return { spec };
}

/**
 * Degradation path (AI off, or a topic with cards but no authored drill): turn a
 * node's flashcards into a recognition drill. The flashcards table IS a per-node
 * item bank — front→prompt, back→answer — so a scored, timed practice game exists
 * for any node with cards, with zero model calls. Distractors are sampled from
 * sibling answers of the same kind (`cardOptionPools`), so no generation is
 * needed here either.
 *
 * Its title is the APP's words, not an author's, so it comes from the caller's
 * `t`: built here as an English literal, the card shown on every topic with
 * cards read "Practice: <topic>" in a Russian interface. It has no generic
 * question label: a card's front is already its question, and "What is this?"
 * over "Listen. What did the speaker say?" asked two things at once. The
 * card's own task line ("de или het?") stands there instead.
 */
export function drillFromFlashcards(cards: Flashcard[], nodeTitle: string, t: TFunction): DrillSpec | null {
    // A covered picture's question is the picture: its heading over a list of names asks nothing.
    const usable = cards.filter(c => !c.covers && asString(c.front) && asString(c.back));
    if (usable.length < 4) return null; // too few to make a worthwhile round
    const pools = cardOptionPools(usable);
    const items: DrillItem[] = usable.map((c, i) => {
        const item: DrillItem = { prompt: asString(c.front), answer: asString(c.back), cardId: c.id, pool: pools[i] };
        const context = asString(c.extra_front);
        if (context) item.context = context;
        if (frontMediaKinds(c.media).length) item.media = String(c.media);
        return item;
    });
    return {
        kind: 'recognition',
        title: t("Practice: {{topic}}", { topic: nodeTitle }),
        modes: ['choice', 'type'],
        items,
        target: { count: Math.min(items.length, 20), secondsPerItem: null },
        source: 'flashcards',
        key: FLASHCARD_DRILL_KEY,
    };
}

/** The kinds of media on a card's question side ('audio', 'image'), sorted; [] for none or unreadable. */
function frontMediaKinds(raw: unknown): string[] {
    let obj: unknown = raw;
    if (typeof raw === 'string') {
        try { obj = JSON.parse(raw); } catch { return []; }
    }
    const front = (obj as { front?: unknown } | null)?.front;
    if (!Array.isArray(front)) return [];
    return [...new Set(front.map(m => (m && typeof m === 'object' ? asString((m as { kind?: unknown }).kind) : '')).filter(Boolean))].sort();
}

/** The writing system most of a text's letters are in ('cyrillic', 'latin', …), or 'number'/'other'. */
function scriptOf(text: string): string {
    const scripts: [string, RegExp][] = [
        ['latin', /\p{Script=Latin}/u], ['cyrillic', /\p{Script=Cyrillic}/u], ['greek', /\p{Script=Greek}/u],
        ['han', /\p{Script=Han}/u], ['kana', /[\p{Script=Hiragana}\p{Script=Katakana}]/u], ['hangul', /\p{Script=Hangul}/u],
        ['arabic', /\p{Script=Arabic}/u], ['hebrew', /\p{Script=Hebrew}/u], ['devanagari', /\p{Script=Devanagari}/u],
    ];
    const counts = new Map<string, number>();
    for (const ch of text) {
        const hit = scripts.find(([, re]) => re.test(ch));
        if (hit) counts.set(hit[0], (counts.get(hit[0]) ?? 0) + 1);
    }
    if (!counts.size) return /\d/.test(text) ? 'number' : 'other';
    return [...counts].sort((a, b) => b[1] - a[1])[0][0];
}

/** A blank in a card's question ("___ bal"), the gap the answer fills. */
const BLANK = /_{2,}/;

/** What a cloze card's answer puts in the blank ("de" for "___ bal" → "de bal"), or null if it is not one. */
function clozeFill(front: string, answer: string): { pre: string; post: string; fill: string } | null {
    const m = BLANK.exec(front);
    if (!m) return null;
    const pre = front.slice(0, m.index);
    const post = front.slice(m.index + m[0].length);
    const a = answer.toLowerCase();
    if (a.length <= pre.length + post.length || !a.startsWith(pre.toLowerCase()) || !a.endsWith(post.toLowerCase())) return null;
    const fill = answer.slice(pre.length, answer.length - post.length).trim();
    return fill ? { pre, post, fill } : null;
}

/**
 * The wrong options each card may be shown with, in the flashcard drill.
 *
 * A topic's cards are not one kind: one course gives a topic listening cards
 * (a sound, then the sentence), word cards both ways and de/het cards side by
 * side. Wrong options drawn from the whole deck put "лошадь" and an explanation
 * of the rule beside a Dutch sentence, and the right answer is the one option
 * of its kind. So a card borrows only from cards that ask the same thing in
 * the same shape: the same printed task line (or the same shared question, a
 * listening card's "listen" line; or, with neither, a question in the same
 * writing system and size), the same media on the question, and preferably an
 * answer in the same writing system and size (a word or a sentence). A card
 * gets fewer options rather than one of another kind; a card alone of its
 * kind borrows only answers of its shape to questions with its media, and a
 * card with nothing that fits is typed (an empty pool).
 *
 * A card with a blank ("___ bal" → "de bal") asks for what goes IN the blank:
 * its wrong options are its own question filled with what the other blanks of
 * its kind take, or with the other article ("het bal"), never another card's
 * word.
 */
function cardOptionPools(cards: Flashcard[]): string[][][] {
    const fronts = new Map<string, number>();
    for (const c of cards) {
        const f = asString(c.front).toLowerCase();
        fronts.set(f, (fronts.get(f) ?? 0) + 1);
    }
    const shapeOf = (s: string) => `${scriptOf(s)}|${s.split(/\s+/).length > 3 ? 'sentence' : 'term'}`;
    const info = cards.map(c => {
        const front = asString(c.front);
        const answer = asString(c.back);
        const printed = asString(c.extra_front).toLowerCase();
        // No printed task and a question of its own: the question's shape is
        // the task ("мяч" asks the other way round from "de bal").
        const task = printed || ((fronts.get(front.toLowerCase()) ?? 0) > 1 ? front.toLowerCase() : `q:${shapeOf(front)}`);
        const media = frontMediaKinds(c.media).join(',');
        return { front, answer, media, task: `${task}|${media}`, shape: shapeOf(answer), cloze: clozeFill(front, answer) };
    });
    return info.map((me, i) => {
        // A card with the same answer is no wrong option (synonyms, duplicates):
        // left in, it would count towards a pool that offers nothing.
        const mine = me.answer.toLowerCase().trim();
        const others = info.filter((o, j) => j !== i && o.answer.toLowerCase().trim() !== mine);
        if (me.cloze) {
            // A blank is only ever offered other fills of itself: with none, it is typed.
            const own = me.cloze.fill.toLowerCase();
            const fills = new Map<string, string>();
            const add = (f: string) => { if (f.toLowerCase() !== own && !fills.has(f.toLowerCase())) fills.set(f.toLowerCase(), f); };
            for (const o of others) if (o.task === me.task && o.cloze) add(o.cloze.fill);
            for (const f of otherArticles(me.cloze.fill)) add(f);
            return [[...fills.values()].map(f => `${me.cloze!.pre}${f}${me.cloze!.post}`.trim())];
        }
        // Same question in the same shape first, then the rest of the same
        // question (still the same kind of card). A card alone of its kind
        // borrows only answers of its shape whose question carries the same
        // media (a lone listening card, only other heard sentences); with none,
        // it is typed rather than offered an answer of another kind.
        const sameKind = others.filter(o => o.task === me.task);
        const tiers = [
            sameKind.filter(o => o.shape === me.shape).map(o => o.answer),
            sameKind.filter(o => o.shape !== me.shape).map(o => o.answer),
        ];
        if (!sameKind.length) {
            tiers[0] = others.filter(o => o.shape === me.shape && o.media === me.media).map(o => o.answer);
        }
        return tiers.map(tier => [...new Set(tier)]).filter(tier => tier.length);
    });
}

/** Article sets a blank may stand for, each fill naming its set alone. */
const ARTICLE_SETS = [['de', 'het'], ['der', 'die', 'das']];

/**
 * The other articles of a blank's fill ("de" → "het", "Der" → "Die", "Das"),
 * so a blank whose siblings all take the same article still has its other one
 * to offer. Anything that is not a known article has none.
 */
function otherArticles(fill: string): string[] {
    const set = ARTICLE_SETS.find(s => s.includes(fill.toLowerCase()));
    if (!set) return [];
    const capital = fill[0] !== fill[0].toLowerCase();
    return set.filter(a => a !== fill.toLowerCase()).map(a => (capital ? a[0].toUpperCase() + a.slice(1) : a));
}

/** The one drill a topic's flashcards make — there is only ever one per topic. */
export const FLASHCARD_DRILL_KEY = 'cards';

/**
 * Which drill this is, among the ones a topic's material carries: a short hash
 * of the fence as written (FNV-1a, 32 bits). A drill that is rewritten becomes
 * a new drill, and its old score is not shown against it — the old one was
 * scored on different items. Mirror: `DRILL_KEY` in `server/routes/mastery.js` accepts
 * exactly this shape and the flashcard key.
 */
export function drillKeyOf(fenceBody: string): string {
    let h = 0x811c9dc5;
    for (let i = 0; i < fenceBody.length; i++) {
        h ^= fenceBody.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return `f${h.toString(16).padStart(8, '0')}`;
}

/**
 * One item's identity inside its drill: the card's id in the flashcard drill,
 * else a hash of its prompt and its key. A round sends these with its answers,
 * so a reported item can be taken out of the rounds it was played in. Mirror:
 * `drillItemKey` in `server/itemReports.js` (tools/item-report-gates.mjs).
 */
export function drillItemKey({ prompt, answer, cardId }: { prompt: string; answer: string; cardId?: number | null }): string {
    if (Number.isSafeInteger(cardId) && (cardId as number) > 0) return `c${cardId}`;
    const s = `${String(prompt ?? '')}\u0000${String(answer ?? '')}`;
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return `i${h.toString(16).padStart(8, '0')}`;
}

/** Fisher–Yates — a fresh shuffled copy (used for round order and option order). */
export function shuffle<T>(arr: readonly T[]): T[] {
    const out = arr.slice();
    for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
}

/**
 * How full the bar under the item counter is, in percent.
 *
 * ONE bar, ONE job per drill: a timed drill's bar is its clock and nothing
 * else; an untimed drill's bar is the round's progress. The clock reads null
 * for the whole feedback beat after every answer, so a bar that fell back to
 * progress on null would snap the countdown to 0% on the first press and
 * lurch to 33% on the second. A stopped clock (`remaining` held where the
 * answer stopped it) shows where it stopped; a clock not yet started (null on a timed drill) is full.
 */
export function drillBarFill(seconds: number | null, remaining: number | null, pos: number, total: number): number {
    if (seconds) return Math.min(100, Math.max(0, ((remaining ?? seconds) / seconds) * 100));
    return total > 0 ? (pos / total) * 100 : 0;
}

/**
 * How much of the drill's own limit the learner wants: the normal time, double,
 * triple, or no clock at all. Chosen on the intro screen before a round starts
 * and remembered (`drill_time_scale`; the server's list in settingsSchema.js
 * must hold the same four). A time limit on practice is not essential to it, so
 * the learner can stretch it or turn it off (WCAG 2.2.1, Timing Adjustable).
 */
export const DRILL_TIME_SCALES = ['1', '2', '3', 'off'] as const;
export type DrillTimeScale = typeof DRILL_TIME_SCALES[number];

/** A stored value this build does not know (or none) reads as the normal limit. */
export function normalizeDrillTimeScale(value: unknown): DrillTimeScale {
    return (DRILL_TIME_SCALES as readonly unknown[]).includes(value) ? value as DrillTimeScale : '1';
}

/** Seconds a typed answer gets for each letter it has, on top of the drill's number. */
export const TYPING_SECONDS_PER_LETTER = 1;

/**
 * The limit for ONE item, or null for no clock.
 *
 * The model writes one `seconds_per_item` for the whole drill and cannot know
 * which mode the learner will pick. A tap on a shown answer and a typed one are
 * different tasks: a learner who has to find every letter of "Santiago" on the
 * keyboard ran out of time in a typed round that a tap would have cleared. So a
 * typed item gets a second per letter of its answer on top, and the learner's
 * scale stretches the whole of it. Letters are characters (`Array.from`), so an
 * accented or non-Latin answer is not counted twice for a surrogate pair.
 */
export function itemSeconds(base: number | null, mode: DrillMode, answer: string, scale: DrillTimeScale): number | null {
    if (!base || base <= 0 || scale === 'off') return null;
    const typing = mode === 'type' ? Array.from(answer.trim()).length * TYPING_SECONDS_PER_LETTER : 0;
    return (base + typing) * Number(scale);
}

/**
 * What the intro screen says the clock will give, in the mode and scale chosen
 * now: null for an untimed drill, 'off' when the learner turned it off, else
 * the base and (typed) the rate per letter. Rounded to a tenth, because the
 * model may write any number and 1.1 × 3 prints as 3.3000000000000003.
 *
 * A typed item's own limit does reveal its answer's length to a learner who
 * does the sum. Accepted: the time to type is worth more than the hint.
 */
export function drillTimeSummary(base: number | null, mode: DrillMode, scale: DrillTimeScale):
    null | 'off' | { seconds: number; perLetter: number | null } {
    if (!base || base <= 0) return null;
    if (scale === 'off') return 'off';
    const tenth = (x: number) => Math.round(x * 10) / 10;
    const k = Number(scale);
    return { seconds: tenth(base * k), perLetter: mode === 'type' ? tenth(TYPING_SECONDS_PER_LETTER * k) : null };
}

/** A plain decimal as typed anywhere: one point or comma between digits at most. */
const PLAIN_DECIMAL = /^[-+]?\d+(?:[.,]\d+)?$/;
/** Thousands grouped with points or commas: 1,000 or 299,792,458 or 3.024.000. */
const GROUPED = /^[-+]?\d{1,3}(?:([.,])\d{3})(?:\1\d{3})*$/;

/** Every value a typed number can mean. "1,000" is a thousand or one, read
 *  either way; "3,5" is three and a half; "299,792,458" is only grouped. */
function numberReadings(s: string): number[] {
    const out: number[] = [];
    if (GROUPED.test(s)) out.push(Number(s.replace(/[.,]/g, '')));
    if (PLAIN_DECIMAL.test(s)) out.push(Number(s.replace(',', '.')));
    return out;
}

/** Loose equality for grading typed/selected answers: case + surrounding punctuation insensitive. */
export function answersMatch(a: string, b: string): boolean {
    // A point or comma BETWEEN two digits is part of the number, so it stays:
    // dropping it made 3.5 and 35 (or 9.81 and 981) the same answer. No
    // lookbehind: this ships to browsers and Safari only grew it in 16.4.
    const norm = (s: string) => s.toLowerCase().trim().replace(/(\d)([.,])(?=\d)|[.,!?;:'"()]/g, (m, digit) => digit ? m : '').replace(/\s+/g, ' ');
    const x = norm(a);
    const y = norm(b);
    // Two numbers are compared as numbers, so "3,5" and "3.5" agree whichever
    // mark the learner types, and "299,792,458" and "299792458" agree as they
    // did before marks between digits were kept. A mark before two digits is
    // never grouping, so 9.81 and 981 stay apart. A subset of `parseNumber`
    // (answer/formats.ts), not imported because this module is bundled alone by
    // the gates and that file brings in i18n.
    const xs = numberReadings(x);
    const ys = numberReadings(y);
    if (xs.length && ys.length) return xs.some(v => ys.includes(v));
    return x === y;
}

/**
 * Build the multiple-choice options for one item: the correct answer plus up to
 * `wanted` distractors — the item's own near-misses first, then unique answers
 * sampled from its `pool` when it has one (tier by tier, shuffled within each),
 * else from the rest of the bank — all shuffled. Two options at least whenever
 * the pool or bank holds another answer; an item whose pool holds none gets its
 * answer alone, and the player asks it typed.
 */
export function buildOptions(item: DrillItem, bank: DrillItem[], wanted = 3): string[] {
    const chosen: string[] = [];
    const seen = new Set([item.answer.toLowerCase().trim()]);
    const push = (v: string) => {
        const key = v.toLowerCase().trim();
        if (v && !seen.has(key)) { seen.add(key); chosen.push(v); }
    };
    for (const d of item.distractors ?? []) push(d);
    const draws = item.pool ? item.pool.flatMap(tier => shuffle(tier)) : shuffle(bank).map(o => o.answer);
    for (const other of draws) {
        if (chosen.length >= wanted) break;
        push(other);
    }
    return shuffle([item.answer, ...chosen.slice(0, wanted)]);
}

/**
 * The shared answer vocabulary, when a drill has one.
 *
 * A CLASSIFICATION drill — "approaching or receding?", "prime or composite?",
 * "der/die/das" — asks the same question of every item and answers it from the
 * same tiny set. `buildOptions` reshuffles per item, which is right when the
 * options are drawn from a large bank (positions carry no information and a
 * fixed order would be learnable), and wrong here: the two buttons swap places
 * between one question and the next, so under a five-second timer the learner
 * is re-reading two words they already know instead of answering. That is a
 * measurement of reading speed, not of the thing being drilled.
 *
 * Returns the set only when it genuinely IS closed and small — every item's
 * answer, plus every distractor any item offers, fits within `max` distinct
 * values. Anything larger is an ordinary bank and keeps the per-item shuffle.
 * The order is shuffled once per ROUND by the player, not fixed here: stability
 * is owed within a round, and a permanently fixed order would be memorised.
 */
export function closedOptionSet(bank: DrillItem[], max = 4): string[] | null {
    // Items that carry their own pool (the flashcard drill) have already been
    // told which answers they may stand beside: four cards of four kinds are
    // not one small vocabulary.
    if (bank.some(item => item.pool)) return null;
    const seen = new Map<string, string>();
    const add = (v: string) => {
        const key = v.toLowerCase().trim();
        if (key && !seen.has(key)) seen.set(key, v);
    };
    for (const item of bank) {
        add(item.answer);
        for (const d of item.distractors ?? []) add(d);
        if (seen.size > max) return null;
    }
    // Two is the smallest set worth calling a vocabulary; one means every item
    // has the same answer, which is not a drill.
    return seen.size >= 2 ? [...seen.values()] : null;
}
