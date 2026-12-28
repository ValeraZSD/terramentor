import type { PhotoCreditFields } from '../types';
import { COVER_NAME_MAX, MAX_COVERS, coverNumbers, coveredAgain, coverState as stateOf, nameOfCover, neverAsked, nextCoverNumber, parseCovers as parse } from '../../server/pictureCovers.js';

/**
 * Pictures with covered parts, as the page draws and edits them. The rules (what
 * a cover is, which one a card asks about, what each side shows) are the
 * server's module, shared; this gives them types and adds the editor's moves.
 */
export type Box = [number, number, number, number];
export interface Cover {
    /** The number of the card that asks for it. Covers with one number are one question. */
    n: number;
    kind: 'box' | 'circle' | 'polygon';
    /** Left, top, right, bottom, in fractions of the picture. */
    at: Box;
    points?: [number, number][];
    angle?: number;
    name?: string;
}
export interface CardCovers { ask: number; hide: 'all' | 'one'; w: number | null; h: number | null; shapes: Cover[] }

export const parseCovers = (raw: unknown) => parse(raw) as CardCovers | null;
export const coverState = (shape: Cover, covers: CardCovers, flipped: boolean) => stateOf(shape, covers, flipped) as 'asked' | 'covered' | 'answer' | null;
export { COVER_NAME_MAX, MAX_COVERS, nameOfCover, nextCoverNumber };

/**
 * How many cards a save makes and deletes. A part whose cover was taken off and
 * drawn again keeps its card, as the server saves it (server/coverCards.js).
 */
export function cardChange(shapes: Cover[], saved: { shapes: Cover[]; cards: { n: number; name: string }[] } | null): { added: number; removed: number } {
    const numbers = coverNumbers(shapes) as number[], had = new Set(saved?.cards.map(c => c.n));
    // A part an import covers on every card and never asks stays one.
    const unasked = new Set(saved ? neverAsked(shapes, saved) as number[] : []);
    const fresh = numbers.filter(n => !had.has(n) && !unasked.has(n));
    const gone = (saved?.cards ?? []).filter(c => !numbers.includes(c.n)).map(c => ({ ...c, shapes: saved!.shapes.filter(s => s.n === c.n) }));
    const again = coveredAgain(shapes, fresh, gone).size;
    return { added: fresh.length - again, removed: gone.length - again };
}

/** A list of cards as its rows: the cards of one picture are one row, at the place of the first. */
export function cardRows<C extends { id: number; covers?: string | null; cover_set?: string | null }>(cards: C[]): { card: C; picture: C[] | null }[] {
    const rows: { card: C; picture: C[] | null }[] = [];
    const bySet = new Map<string, C[]>();
    for (const card of cards) {
        const known = card.covers && card.cover_set ? bySet.get(card.cover_set) : undefined;
        if (known) { known.push(card); continue; }
        const picture = card.covers && card.cover_set ? [card] : null;
        if (picture) bySet.set(card.cover_set!, picture);
        rows.push({ card, picture });
    }
    return rows;
}

/** A picture chosen for new cards, not sent yet. `src` is an object URL, `w` and `h` its size; `credit`: one found in an archive. */
export interface NewPicture { src: string; blob: Blob; name: string; w: number; h: number; credit?: PhotoCreditFields }
/** The largest picture the server takes (`COVER_PICTURE_BYTES`). */
export const MAX_PICTURE_BYTES = 12 * 1024 * 1024;

/** A label the app found on a picture (server/labelFinder.js): offered, never a cover until the learner takes it. */
export interface FoundLabel { at: Box; name: string; /** False: a name read with doubt. */ sure: boolean }

/** The found labels no cover lies on yet. */
export const labelsLeft = (labels: FoundLabel[], shapes: Cover[]) => labels.filter(l => !shapes.some(s => shareUnder(l.at, s.at) > 0.5));

/**
 * The covers with the found labels a box lies over, each as a piece of its own
 * for `takeIn`: a box over "Left" and "Ventricle" is one part with both words.
 * A smaller name between two in large letters (a town between the halves of its
 * province's name) lies under the cover and gives it no word.
 * `before`: the covers as they were before the box, whose labels are theirs.
 */
export function withLabelsUnder(shapes: Cover[], labels: FoundLabel[], box: Box, before: Cover[], n: number): { shapes: Cover[]; under: FoundLabel[] } {
    // One already covered is no piece of its own here, but it still shows which name the others stand between.
    const read = inReadingOrder(labels.filter(l => shareUnder(l.at, box) >= TAKEN_IN)), left = labelsLeft(read, before);
    const between = (l: FoundLabel, i: number) => read.some((big, j) => j < i && smallerType(big, l)) && read.some((big, j) => j > i && smallerType(big, l));
    const under = read.flatMap((l, i) => (!left.includes(l) ? [] : [between(l, i) ? { ...l, name: '' } : l]));
    return { shapes: [...shapes, ...under.map((l, i): Cover => ({ n: n + i, kind: 'box', at: l.at, ...(l.name ? { name: l.name } : {}) }))], under };
}

/** `b` in plainly smaller type than `a`: lower, and narrower for each letter (as in server/labelBoxes.js). */
function smallerType(a: FoundLabel, b: FoundLabel): boolean {
    const letter = (l: FoundLabel) => (l.at[2] - l.at[0]) / (l.name.match(/[\p{L}\p{N}]/gu)?.length || 1);
    return a.at[3] - a.at[1] > (b.at[3] - b.at[1]) * 1.15 && letter(a) > letter(b) * 1.2;
}

/** What a label's name is compared by, or null for one too short or too doubtful to say that two are the same. */
const spoken = (l: FoundLabel) => {
    const said = l.sure ? l.name.normalize('NFKC').toLocaleLowerCase('en').replace(/\s+/g, ' ').trim() : '';
    return /(\p{L}\P{L}*){3}|[\p{sc=Han}\p{sc=Hira}\p{sc=Kana}\p{sc=Hang}]{2}/u.test(said) ? said : null;
};
/** Not a marker read as a label (a number, a dot). A name nobody could read is still one. */
const isWord = (l: FoundLabel) => !l.name || /\p{L}/u.test(l.name);
const labelsUnder = (labels: FoundLabel[], s: Cover) => labels.filter(l => shareUnder(l.at, s.at) > 0.5);
/** The sure names of the found labels under a cover. */
const spokenUnder = (labels: FoundLabel[], s: Cover) => labelsUnder(labels, s).flatMap(l => spoken(l) ?? []);
/**
 * Is the cover about as long as the one word under it? A longer one hides more than was read there: over
 * "Left atrium", with only "Left" read, it is no twin of another "Left". A short word has a letter's height
 * to spare. Across the word there is more room, for a finger draws a box higher than the word.
 * Measured in the picture's own pixels (`w`, `h`): in a wide picture a fraction of the height is less than one of the width.
 */
const coversJust = (labels: FoundLabel[], s: Cover, { w, h }: { w: number; h: number }) => {
    const words = labelsUnder(labels, s).filter(isWord);
    if (words.length !== 1) return false;
    const side = ({ at }: { at: Box }) => [(at[2] - at[0]) * w, (at[3] - at[1]) * h];
    const word = side(words[0]), cover = side(s);
    const along = word[1] > word[0] * 1.5 ? 1 : 0, across = 1 - along;
    return cover[along] <= Math.max(word[along] * 1.5, word[along] + word[across]) && cover[across] <= word[across] * 5;
};

/** `chosen` and every label of `labels` that says the same as one of them: a name printed twice is one part with two covers. */
export function withTwins(chosen: FoundLabel[], labels: FoundLabel[]): FoundLabel[] {
    const said = new Set(chosen.flatMap(l => spoken(l) ?? []));
    return [...chosen, ...labels.filter(l => !chosen.includes(l) && said.has(spoken(l) ?? ''))];
}

/**
 * Covers for `chosen` out of the found `labels`, one number for each name: two
 * that say the same are one part, and so is one whose twin already has a cover
 * of its own: under "Left ventricle" in one cover, "ventricle" is only a piece.
 * A part whose cover was taken off before (`before`, as in `nameThere`) has its
 * own name again. Numbers start at `n`. `size`: the picture's, in pixels.
 */
export function coversOn(chosen: FoundLabel[], labels: FoundLabel[], shapes: Cover[], n: number, before: Cover[][] = [], size = { w: 1, h: 1 }): Cover[] {
    const partOf = new Map<string, { n: number; name: string }>();
    for (const s of shapes) if (coversJust(labels, s, size)) for (const said of spokenUnder(labels, s)) if (!partOf.has(said)) partOf.set(said, { n: s.n, name: nameOfCover(shapes, s.n) });
    return chosen.map((l): Cover => {
        const said = spoken(l), part = (said && partOf.get(said)) || { n: n++, name: nameThere(l.at, shapes, before) || l.name };
        if (said) partOf.set(said, part);
        return { n: part.n, kind: 'box', at: l.at, ...(part.name ? { name: part.name } : {}) };
    });
}

/**
 * Before a box joins what lies under it: a part that is one name printed twice
 * comes apart, so "Left" and "Ventricle" become one part and the other
 * "Ventricle" on the picture keeps its own. A group that is no such pair (an
 * imported one) stays together. Fresh numbers start at `n`.
 */
export function leaveTwins(shapes: Cover[], labels: FoundLabel[], at: Box, place: number | null, n: number): Cover[] {
    const under = shapes.filter((s, i) => i === place || shareUnder(s.at, at) >= TAKEN_IN);
    const fresh = new Map<number, number>();
    return shapes.map(s => {
        const twins = under.includes(s) ? [] : under.filter(u => u.n === s.n).flatMap(u => spokenUnder(labels, u));
        if (!spokenUnder(labels, s).some(said => twins.includes(said))) return s;
        if (!fresh.has(s.n)) fresh.set(s.n, n++);
        return { ...s, n: fresh.get(s.n)!, name: nameOfCover(shapes, s.n) };
    });
}

/** The label a press at (x, y) means: the nearest one within reach, for a finger is wider than a word. Reach is in fractions too. */
export function labelNear(labels: FoundLabel[], x: number, y: number, [rx, ry]: [number, number]): FoundLabel | null {
    let best: FoundLabel | null = null, least = 1;
    for (const l of labels) {
        const off = Math.hypot(Math.max(l.at[0] - x, 0, x - l.at[2]) / rx, Math.max(l.at[1] - y, 0, y - l.at[3]) / ry);
        if (off < least) { best = l; least = off; }
    }
    return best;
}

/** A drag shorter than this on the screen, both ways, was a press, not a drawing. */
const MIN_DRAWN_PX = 8;
/** What a drag along a line of text covers at the least: a small label's height. */
const LINE_PX = 18;

/** The least a cover fills of the picture, each way: the server keeps none under `MIN_COVER_SIDE`, and rounds. */
export const LEAST_SIDE = 0.005;

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/** The cover moved by a part of the picture, never past its edge. */
export function moveCover(c: Cover, dx: number, dy: number): Cover {
    const x = clamp(dx, -c.at[0], 1 - c.at[2]), y = clamp(dy, -c.at[1], 1 - c.at[3]);
    return {
        ...c,
        at: [c.at[0] + x, c.at[1] + y, c.at[2] + x, c.at[3] + y],
        ...(c.points ? { points: c.points.map(([px, py]) => [px + x, py + y] as [number, number]) } : {}),
    };
}

/** The cover drawn into another box; a polygon's points stretch with it. */
export function fitCover(c: Cover, [a, b, d, e]: Box): Cover {
    const at: Box = [clamp(Math.min(a, d), 0, 1), clamp(Math.min(b, e), 0, 1), clamp(Math.max(a, d), 0, 1), clamp(Math.max(b, e), 0, 1)];
    const w = c.at[2] - c.at[0] || 1, h = c.at[3] - c.at[1] || 1;
    return {
        ...c, at,
        ...(c.points ? { points: c.points.map(([x, y]) => [at[0] + (x - c.at[0]) / w * (at[2] - at[0]), at[1] + (y - c.at[1]) / h * (at[3] - at[1])] as [number, number]) } : {}),
    };
}

/**
 * What a drag covers, from corner to corner, or null when it was a press. `w`
 * and `h`: the picture's size on the screen. A flat swipe along a word, as with
 * a highlighter, covers the word: the side too thin to have been meant grows to
 * a line of text around the swipe. Far zoomed in a line is less than the picture
 * can hold (`LEAST_SIDE`), and that is the least then.
 */
export function drawnBox(drag: Box, w: number, h: number): Box | null {
    const [a, b, c, d] = fitCover({ n: 1, kind: 'box', at: [0, 0, 1, 1] }, drag).at;
    if ((c - a) * w < MIN_DRAWN_PX && (d - b) * h < MIN_DRAWN_PX) return null;
    const grown = (from: number, to: number, side: number): [number, number] => {
        const meant = (to - from) * side >= MIN_DRAWN_PX;
        if (meant && to - from >= LEAST_SIDE) return [from, to];
        const least = meant ? LEAST_SIDE : clamp(LINE_PX / side, LEAST_SIDE, 1);
        const start = clamp((from + to - least) / 2, 0, 1 - least);
        return [start, start + least];
    };
    const [x0, x1] = grown(a, c, w), [y0, y1] = grown(b, d, h);
    return [x0, y0, x1, y1];
}

const area = ([a, b, c, d]: Box) => Math.max(0, c - a) * Math.max(0, d - b);
/** How much of `inner` lies under `outer`, 0 to 1. */
export const shareUnder = (inner: Box, outer: Box) => area([Math.max(inner[0], outer[0]), Math.max(inner[1], outer[1]), Math.min(inner[2], outer[2]), Math.min(inner[3], outer[3])]) / (area(inner) || 1);
/** A cover lying this far under a new one is meant to be a piece of it. */
const TAKEN_IN = 0.6;

/**
 * The name a part had whose cover lay at `at` and was taken off since, or ''.
 * `shapes`: the drawing now. `before`: earlier drawings, the latest first, so
 * the name is the last one the learner gave it.
 */
export function nameThere(at: Box, shapes: Cover[], before: Cover[][]): string {
    const here = new Set(shapes.map(s => s.n));
    for (const drawing of before) for (const s of drawing) {
        const name = here.has(s.n) ? '' : nameOfCover(drawing, s.n).trim();
        if (name && shareUnder(s.at, at) > 0.5 && shareUnder(at, s.at) > 0.5) return name;
    }
    return '';
}

/** Pieces of writing in the order they are read: by line, then along it. */
export const inReadingOrder = <T extends { at: Box }>(list: T[]): T[] => [...list].sort((p, q) => {
    const shared = Math.min(p.at[3], q.at[3]) - Math.max(p.at[1], q.at[1]);
    return shared > 0.5 * Math.min(p.at[3] - p.at[1], q.at[3] - q.at[1]) ? p.at[0] - q.at[0] : p.at[1] - q.at[1];
});

/**
 * A box drawn or stretched over other covers takes them in: "Superior" and
 * "vena cava", found as two, are one part under one cover. Its name is theirs
 * in reading order and its number the lowest that has a card (`saved`), so that
 * card keeps its reviews. Null when it lies over none. `place`: a stretched
 * cover's own place in `shapes`.
 */
export function takeIn(shapes: Cover[], at: Box, place: number | null, saved: ReadonlySet<number>): { shapes: Cover[]; place: number } | null {
    const under = shapes.filter((s, i) => i !== place && shareUnder(s.at, at) >= TAKEN_IN);
    if (!under.length) return null;
    const pieces = inReadingOrder([...under, ...(place == null ? [] : [{ ...shapes[place], at }])]);
    const numbers = new Set(pieces.map(s => s.n));
    const own = [...numbers].filter(n => saved.has(n));
    const n = Math.min(...(own.length ? own : numbers));
    const names = [...new Set(pieces.map(s => nameOfCover(shapes, s.n).trim()).filter(Boolean))];
    const joined: Cover = {
        n, kind: 'box',
        at: [Math.min(at[0], ...pieces.map(s => s.at[0])), Math.min(at[1], ...pieces.map(s => s.at[1])), Math.max(at[2], ...pieces.map(s => s.at[2])), Math.max(at[3], ...pieces.map(s => s.at[3]))],
        name: names.join(' ').slice(0, COVER_NAME_MAX),
    };
    const first = shapes.findIndex((s, i) => i === place || under.includes(s));
    const out: Cover[] = [];
    shapes.forEach((s, i) => {
        if (i === first) out.push(joined);
        else if (i === place || under.includes(s)) return;
        // A part of several covers stays one part, under its new number.
        else out.push(numbers.has(s.n) ? { ...s, n, name: joined.name } : s);
    });
    return { shapes: out, place: out.indexOf(joined) };
}

/** The drawing before a change, and the parts whose name was in doubt then. `joined`: the number the change gave to a part made of several. */
export interface CoverStep { shapes: Cover[]; unsure?: ReadonlySet<number>; joined?: number }

/**
 * Undo: the last step that differs from the drawing now, and the steps before it.
 * It takes back covers, not typing: a part keeps the name it has now, except a
 * joined one, whose name was made by the join. A drag given up halfway (a second
 * finger, a corner that became a new box) left a step that changes nothing.
 * A name is in doubt again as it was then, unless its part has been checked since.
 */
export function stepBack(past: CoverStep[], now: Cover[], unsure: ReadonlySet<number> = new Set()): { past: CoverStep[]; shapes: Cover[] | null; unsure: Set<number> } {
    const drawn = (all: Cover[]) => JSON.stringify(all.map(s => ({ ...s, name: undefined })));
    let at = past.length - 1;
    while (at >= 0 && drawn(past[at].shapes) === drawn(now)) at--;
    if (at < 0) return { past: [], shapes: null, unsure: new Set(unsure) };
    const { shapes, joined, unsure: then } = past[at];
    // By part, not by cover: two covers can be one part, and only one of them may carry its name.
    const names = new Map(coverParts(now).filter(p => p.n !== joined).map(p => [p.n, p.name]));
    return {
        past: past.slice(0, at),
        shapes: shapes.map(s => (names.has(s.n) ? { ...s, name: names.get(s.n) } : s)),
        unsure: new Set([...then ?? []].filter(n => !names.has(n) || unsure.has(n))),
    };
}

/** Each part's place in the list, from 1: what the learner sees as its number. */
export const partOrder = (shapes: Cover[]) => new Map(coverParts(shapes).map((p, i) => [p.n, i + 1]));

/** The parts in the order they are read on the picture's list: one row per number. */
export function coverParts(shapes: Cover[]): { n: number; name: string }[] {
    const out: { n: number; name: string }[] = [];
    for (const s of shapes) {
        const row = out.find(p => p.n === s.n);
        if (!row) out.push({ n: s.n, name: s.name ?? '' });
        else if (!row.name && s.name) row.name = s.name;
    }
    return out;
}
