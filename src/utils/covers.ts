import type { PhotoCreditFields } from '../types';
import { COVER_NAME_MAX, coverNumbers, coveredAgain, coverState as stateOf, nameOfCover, neverAsked, nextCoverNumber, parseCovers as parse } from '../../server/pictureCovers.js';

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
export { COVER_NAME_MAX, nameOfCover, nextCoverNumber };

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

/** The drawing before a change. `joined`: the number the change gave to a part made of several. */
export interface CoverStep { shapes: Cover[]; joined?: number }

/**
 * Undo: the last step that differs from the drawing now, and the steps before it.
 * It takes back covers, not typing: a part keeps the name it has now, except a
 * joined one, whose name was made by the join. A drag given up halfway (a second
 * finger, a corner that became a new box) left a step that changes nothing.
 */
export function stepBack(past: CoverStep[], now: Cover[]): { past: CoverStep[]; shapes: Cover[] | null } {
    const drawn = (all: Cover[]) => JSON.stringify(all.map(s => ({ ...s, name: undefined })));
    let at = past.length - 1;
    while (at >= 0 && drawn(past[at].shapes) === drawn(now)) at--;
    if (at < 0) return { past: [], shapes: null };
    const { shapes, joined } = past[at];
    // By part, not by cover: two covers can be one part, and only one of them may carry its name.
    const names = new Map(coverParts(now).filter(p => p.n !== joined).map(p => [p.n, p.name]));
    return { past: past.slice(0, at), shapes: shapes.map(s => (names.has(s.n) ? { ...s, name: names.get(s.n) } : s)) };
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
