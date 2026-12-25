// The test pictures of tools/label-finder-gates.mjs, drawn by this file: a
// plant with its parts named, in the app's own font (server/instruments/fonts).
// The place of every label comes from the font's measure of what was drawn, so
// what the tests expect never comes from the code they test.
//
//   node tools/fixtures/label-finder/draw.mjs    writes plant.png and plant.json again

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createCanvas } from '@napi-rs/canvas';
import { FONT_FAMILY, registerFont } from '../../../server/instruments/font.js';

/** A label: its lines, where its first line stands, and the part it points at. */
export const PLANT = {
    title: 'A flowering plant',
    scale: '5 cm',
    labels: [
        { lines: ['Petal'], at: [120, 190], to: [430, 210], size: 26 },
        { lines: ['Pollen tube'], at: [760, 170], to: [540, 215], size: 26 },
        { lines: ['Flower', 'stalk'], at: [760, 350], to: [506, 360], size: 26 },
        { lines: ['Leaf blade'], at: [90, 440], to: [350, 455], size: 26 },
        { lines: ['Side root'], at: [780, 690], to: [590, 700], size: 26 },
        { lines: ['Main root'], at: [330, 780], turn: -Math.PI / 2, size: 26 },
    ],
};
/** The same plant in Greek letters, which the reader does not know. */
export const PLANT_GREEK = {
    ...PLANT,
    title: '', scale: '',
    labels: ['Πέταλο', 'Σωλήνας γύρης', 'Μίσχος', 'Έλασμα φύλλου', 'Πλάγια ρίζα', 'Κύρια ρίζα'].map((name, i) => ({ ...PLANT.labels[i], lines: [name] })),
};

/** Draws one: the picture, and each label's words and the box its ink fills, in pixels. */
export async function drawPlant({ title, scale, labels }) {
    await registerFont();
    const w = 1000, h = 820;
    const canvas = createCanvas(w, h);
    const g = canvas.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, w, h);
    const line = (points, width, colour) => {
        g.beginPath(); points.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
        g.lineWidth = width; g.strokeStyle = colour; g.stroke();
    };
    const leaf = (x, y, rx, ry, turn, colour) => {
        g.beginPath(); g.ellipse(x, y, rx, ry, turn, 0, Math.PI * 2); g.fillStyle = colour; g.fill();
        g.lineWidth = 2; g.strokeStyle = '#334'; g.stroke();
    };
    line([[500, 230], [500, 600]], 14, '#5a9e4b');
    leaf(400, 460, 100, 32, 0.2, '#8cc97a');
    leaf(600, 480, 100, 32, -0.2, '#8cc97a');
    for (let i = 0; i < 6; i++) leaf(500 + 52 * Math.cos(i * Math.PI / 3), 215 + 52 * Math.sin(i * Math.PI / 3), 40, 24, i * Math.PI / 3, '#e79ab8');
    leaf(500, 215, 24, 24, 0, '#f3c94b');
    line([[500, 600], [500, 790]], 9, '#9a7350');
    line([[500, 640], [600, 710]], 5, '#9a7350');
    line([[500, 660], [410, 730]], 5, '#9a7350');

    g.fillStyle = '#111';
    if (title) { g.font = `700 54px "${FONT_FAMILY}"`; g.fillText(title, 40, 80); }
    if (scale) { line([[60, 740], [160, 740]], 3, '#111'); g.font = `400 22px "${FONT_FAMILY}"`; g.fillText(scale, 85, 775); }
    const drawn = [];
    for (const { lines, at: [x, y], to, turn = 0, size } of labels) {
        g.font = `400 ${size}px "${FONT_FAMILY}"`;
        const boxes = [];
        g.save(); g.translate(x, y); g.rotate(turn);
        lines.forEach((text, i) => {
            const m = g.measureText(text), down = i * size * 1.2;
            g.fillText(text, 0, down);
            boxes.push([-m.actualBoundingBoxLeft, down - m.actualBoundingBoxAscent, m.actualBoundingBoxRight, down + m.actualBoundingBoxDescent]);
        });
        g.restore();
        const c = Math.cos(turn), s = Math.sin(turn);
        const corners = boxes.flatMap(([a, b, p, q]) => [[a, b], [p, b], [p, q], [a, q]]).map(([u, v]) => [x + u * c - v * s, y + u * s + v * c]);
        const ink = [Math.min, Math.max].flatMap(f => [f(...corners.map(p => p[0])), f(...corners.map(p => p[1]))]).map(n => Math.round(n * 10) / 10);
        if (to) line([[to[0] < x ? ink[0] - 14 : ink[2] + 14, y - size * 0.3], to], 2, '#111');
        drawn.push({ text: lines.join(' '), ink });
    }
    return { canvas, png: canvas.toBuffer('image/png'), w, h, labels: drawn };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const { png, w, h, labels } = await drawPlant(PLANT);
    writeFileSync(new URL('plant.png', import.meta.url), png);
    writeFileSync(new URL('plant.json', import.meta.url), `${JSON.stringify({ w, h, labels }, null, 2)}\n`);
}
