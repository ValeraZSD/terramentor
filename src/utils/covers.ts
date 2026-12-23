import type { PhotoCreditFields } from '../types';
import { COVER_NAME_MAX, coverState as stateOf, nameOfCover, nextCoverNumber, parseCovers as parse } from '../../server/pictureCovers.js';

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

const areaOf = ([a, b, c, d]: Box) => Math.max(0, c - a) * Math.max(0, d - b);
/** How much of `a` lies under `b`, from 0 to 1. */
const shareUnder = (a: Box, b: Box) => areaOf([Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])]) / (areaOf(a) || 1);

/** The found labels no cover lies on yet. */
export const labelsLeft = (labels: FoundLabel[], shapes: Cover[]) => labels.filter(l => !shapes.some(s => shareUnder(l.at, s.at) > 0.5));

/** The label a drawn box covers, when it covers exactly one. */
export function labelUnder(labels: FoundLabel[], box: Box): FoundLabel | null {
    const under = labels.filter(l => shareUnder(l.at, box) > 0.6);
    return under.length === 1 ? under[0] : null;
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
 * a line of text around the swipe.
 */
export function drawnBox(drag: Box, w: number, h: number): Box | null {
    const [a, b, c, d] = fitCover({ n: 1, kind: 'box', at: [0, 0, 1, 1] }, drag).at;
    if ((c - a) * w < MIN_DRAWN_PX && (d - b) * h < MIN_DRAWN_PX) return null;
    const grown = (from: number, to: number, side: number): [number, number] => {
        const least = Math.min(1, LINE_PX / side);
        if ((to - from) * side >= MIN_DRAWN_PX) return [from, to];
        const start = clamp((from + to - least) / 2, 0, 1 - least);
        return [start, start + least];
    };
    const [x0, x1] = grown(a, c, w), [y0, y1] = grown(b, d, h);
    return [x0, y0, x1, y1];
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

/** Does `name` fit on a cover this many px large, in small text? */
export function nameFits(name: string, w: number, h: number): boolean {
    const words = name.split(/\s+/).filter(Boolean);
    if (!words.length) return false;
    // A letter's width at 12px; wide scripts take about twice that.
    const width = (s: string) => [...s].reduce((sum, ch) => sum + (/[\u1100-\uffef]/.test(ch) ? 12.5 : 6.8), 0);
    const room = w - 6;
    let lines = 1, used = 0;
    for (const word of words) {
        const own = width(word);
        if (own > room) return false;
        if (used && used + 6.8 / 2 + own > room) { lines++; used = own; } else used += (used ? 3.4 : 0) + own;
    }
    return lines * 14 <= h;
}
