import { coverState as stateOf, nameOfCover, nextCoverNumber, parseCovers as parse } from '../../server/pictureCovers.js';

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
export { nameOfCover, nextCoverNumber };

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

/** A picture chosen for new cards, not sent yet. `src` is an object URL, `w` and `h` its size. */
export interface NewPicture { src: string; blob: Blob; name: string; w: number; h: number }
/** The largest picture the server takes (`COVER_PICTURE_BYTES`). */
export const MAX_PICTURE_BYTES = 12 * 1024 * 1024;

/** A cover smaller than this on the screen was a press, not a drawing. */
export const MIN_DRAWN_PX = 8;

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
