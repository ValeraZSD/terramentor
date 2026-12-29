// server/sightTest.js: a picture of a random number, to learn whether a model
// sees pictures at all (ai.js `provesSight`).
//
// The digits are drawn as squares, not with a font: a server may have no fonts
// installed, and the number would then be an empty picture every model fails.
import { randomInt } from 'node:crypto';

// Five columns by seven rows, a row a word.
/** @type {Record<string, string>} */
export const DIGITS = {
    2: '01110 10001 00001 00110 01000 10000 11111',
    3: '11110 00001 00001 01110 00001 00001 11110',
    4: '00010 00110 01010 10010 11111 00010 00010',
    5: '11111 10000 11110 00001 00001 10001 01110',
    7: '11111 00001 00010 00100 01000 01000 01000',
    9: '01110 10001 10001 01111 00001 00010 01100',
};
const CELL = 14;

/** A PNG of a five-digit number no model can guess. */
export async function sightTest() {
    const { createCanvas } = await import('@napi-rs/canvas');
    const names = Object.keys(DIGITS);
    const number = Array.from({ length: 5 }, () => names[randomInt(names.length)]).join('');
    const canvas = createCanvas((number.length * 7 + 3) * CELL, 13 * CELL);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = 'black';
    [...number].forEach((digit, i) => DIGITS[digit].split(' ').forEach((row, y) => [...row].forEach((on, x) => {
        if (on === '1') ctx.fillRect((2 + i * 7 + x) * CELL, (3 + y) * CELL, CELL, CELL);
    })));
    return { png: canvas.toBuffer('image/png'), number };
}
