// tools/label-finder-gates.mjs — the labels of a picture, found on this machine.
//
// Run:  node tools/label-finder-gates.mjs
//
// `POST /api/covered-pictures/labels` answers where the labels of a diagram
// stand and what they say (server/labelFinder.js, labelFinderWorker.js), so the
// editor can offer a cover for each. No model bill, no network:
//
//   1. the geometry (server/labelBoxes.js) on maps and lines whose answer is
//      worked out by hand: patches to lines, lines to labels, what is no label;
//   2. the real models on a plant we drew ourselves
//      (tools/fixtures/label-finder/): the places come from the drawing, never
//      from the finder. Also turned by a photo's own rotation tag, in letters
//      the reader does not know, small, and with no label at all;
//   3. one picture at a time; a request given up on stops; a time limit; a copy
//      of the app without its models, or with a damaged one, says so;
//   4. the route: its answer, its refusals, and nothing written to the library.

import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { createCanvas } from '@napi-rs/canvas';
import { FONT_FAMILY } from '../server/instruments/font.js';
import { drawPlant, PLANT, PLANT_GREEK } from './fixtures/label-finder/draw.mjs';

const scratch = mkdtempSync(join(tmpdir(), 'label-finder-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;

let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra !== '' ? ` — ${(typeof extra === 'string' ? extra : JSON.stringify(extra))?.slice(0, 500)}` : ''}`); }
};
const same = (label, got, want) => ok(label, JSON.stringify(got) === JSON.stringify(want), { got, want });
const near = (label, got, want, by) => ok(label, got.length === want.length && got.every((v, i) => Math.abs(v - want[i]) <= by), { got, want });
const section = (s) => console.log(`\n=== ${s} ===`);

const B = new URL('../server/', import.meta.url).href;
const { betterReading, cutAtGaps, inkOf, isNoLabel, labelsOf, linesOf, mendedBy, nameOf, onlyInk, pointersOf, readingOrder, wholeLetters, worthReading } = await import(`${B}labelBoxes.js`);

// ---------------------------------------------------------------------------
section('patches of the text map become lines');
{
    const map = (w, h, patches) => {
        const m = new Float32Array(w * h);
        for (const [x0, y0, x1, y1, v] of patches) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) m[y * w + x] = v;
        return m;
    };
    // 20 wide and 4 high: it grows on every side by 1.4 x area / outline = 1.4 x 80 / 48.
    const d = 1.4 * 80 / 48;
    const [one] = linesOf(map(60, 30, [[10, 5, 30, 9, 0.9]]), 60, 30);
    near('a level patch is a level line, grown to the letters\' edges', [one.cx, one.cy, one.w, one.h, one.angle], [20, 7, 20 + 2 * d, 4 + 2 * d, 0], 0.01);
    const [big] = linesOf(map(60, 30, [[10, 5, 30, 9, 0.9]]), 60, 30, 2, 2);
    near('…in the picture\'s own pixels when the map is half its size', [big.cx, big.cy, big.w, big.h], [40, 14, 40 + 4 * d, 8 + 4 * d], 0.01);
    same('a faint patch, and a speck, are no line', linesOf(map(60, 30, [[10, 5, 30, 9, 0.3], [50, 20, 52, 22, 0.9]]), 60, 30).length, 0);
    same('two patches are two lines', linesOf(map(60, 30, [[5, 5, 25, 9, 0.9], [30, 5, 50, 9, 0.9]]), 60, 30).length, 2);

    // A bar 40 long and 6 wide, going down to the right at 45 degrees.
    const slant = new Float32Array(100 * 100);
    for (let y = 0; y < 100; y++) for (let x = 0; x < 100; x++) {
        const u = ((x - 50) + (y - 50)) / Math.SQRT2, v = ((y - 50) - (x - 50)) / Math.SQRT2;
        if (Math.abs(u) <= 20 && Math.abs(v) <= 3) slant[y * 100 + x] = 0.9;
    }
    const [bar] = linesOf(slant, 100, 100);
    near('a slanting patch keeps its angle', [bar.cx, bar.cy, bar.angle], [50.5, 50.5, Math.PI / 4], 0.7);
}

// ---------------------------------------------------------------------------
section('lines become labels');
{
    // A line of writing from its left edge and its middle height, 20 high.
    const line = (text, x, cy, w, more = {}) => ({ cx: x + w / 2, cy, w, h: 20, angle: 0, score: 0.9, text, conf: 0.98, ...more });
    const names = (lines) => labelsOf(lines, 1000, 1000).map(l => l.name);

    same('a second line in small letters goes on with the first', names([line('Superior', 100, 100, 80), line('vena cava', 100, 124, 90)]), ['Superior vena cava']);
    const [both] = labelsOf([line('Superior', 100, 100, 80), line('vena cava', 100, 124, 90)], 1000, 1000);
    same('…in one box around both', both.box, [100, 90, 190, 134]);
    same('a list of names stays a list', names([line('Heart', 100, 100, 60), line('Lung', 100, 124, 50), line('Liver', 100, 148, 55), line('Kidney', 100, 172, 70)]), ['Heart', 'Lung', 'Liver', 'Kidney']);
    same('two lines with a pointer each are two labels', names([line('Aorta', 100, 100, 60, { pointers: [null, 0] }), line('Vein', 100, 126, 50, { pointers: [null, 0.4] })]), ['Aorta', 'Vein']);
    same('a word broken over two lines is one word', nameOf([{ text: 'Photo-' }, { text: 'synthesis' }]), 'Photosynthesis');
    same('…and a double name keeps its dash', nameOf([{ text: 'Austria-' }, { text: 'Hungary' }]), 'Austria-Hungary');
    const read = (text) => nameOf([{ text }]);
    const ions = ['Cl-', 'OH-', 'HCO3-', 'H₂PO₄-', 'CH3COO-', 'SO42-', 'SO4 2-', 'CO₃²-', 'PO₄3-', '2Cl-', 'Na+ / Cl-'];
    same('the dash after an ion is its charge', ions.map(read), ions);
    same('…and after another name it is a pointer', ['DNA-', 'ATP-', 'I-', 'e-', 'Aorta-', 'NaOH-', 'Cl -', 'SO4-', 'Lung —'].map(read), ['DNA', 'ATP', 'I', 'e', 'Aorta', 'NaOH', 'Cl', 'SO4', 'Lung']);
    same('…nor is an ion half of a broken word', nameOf([{ text: 'Cl-' }, { text: 'channel' }]), 'Cl- channel');
    same('…or joined to the ion under it', names([line('Cl-', 100, 100, 30), line('HCO3-', 160, 124, 60), line('Lumen', 100, 300, 60)]), ['Cl-', 'HCO3-', 'Lumen']);

    // Set on their left edge, close together, with nothing above or below.
    same('two lines close together and alone are one name', names([line('Left', 100, 100, 40), line('Ventricle', 100, 122, 90)]), ['Left Ventricle']);
    same('…further apart they are two', names([line('Left', 100, 100, 40), line('Ventricle', 100, 126, 90)]), ['Left', 'Ventricle']);
    same('…and so are two that say a word twice', names([line('Primary Wall', 100, 100, 110), line('Secondary Wall', 90, 122, 130)]), ['Primary Wall', 'Secondary Wall']);

    // A province in large letters, and its town in smaller ones right under it.
    const town = (h, w) => names([line('Gelderland', 100, 100, 150, { h: 26 }), line('Arnhem', 145, 122, w, { h })]);
    same('a name in plainly smaller type under another is a name of its own', town(18, 60), ['Gelderland', 'Arnhem']);
    same('…and one only a little lower, or as wide in its letters, goes on with it', [town(24, 60), town(18, 90)], [['Gelderland Arnhem'], ['Gelderland Arnhem']]);
    same('…and so is a town over its province', names([line('Middelburg', 100, 100, 73, { h: 15 }), line('Zealand', 114, 120, 104)]), ['Middelburg', 'Zealand']);
    same('…and a town with its dot under another', names([line('Katwijk', 100, 100, 46), line('●Leiden', 102, 122, 42)]).length, 2);
    same('a ring read as an O three times is no part of the names', names([line('O Breda', 100, 100, 60), line('O Almere', 100, 200, 70), line('Enschede O', 100, 300, 80), line('Utrecht', 100, 400, 60)]), ['Breda', 'Almere', 'Enschede', 'Utrecht']);
    same('…and once it may be one', names([line('O Positive', 100, 100, 60), line('A Positive', 100, 200, 70)]), ['O Positive', 'A Positive']);
    same('a line that starts with a hyphen is joined with doubt', labelsOf([line('Lelystad', 100, 100, 80), line('-land', 120, 122, 45), line('Zwolle', 600, 500, 60)], 1000, 1000).map(l => l.sure), [false, true]);

    const one = (text) => names([line(text, 100, 100, 200)])[0];
    same('a name set wide is closed up', ['F R I E S L A N D', 'N O O R D - B R A B A N T', 'D R E NT HE', 'LIM BUR G', 'D r e n t he'].map(one), ['FRIESLAND', 'NOORD-BRABANT', 'DRENTHE', 'LIMBURG', 'Drenthe']);
    // A map's province, its letters 14 apart in a line 17 high, read in pieces; plain writing takes 8.
    const set = (text, wide = true) => nameOf([{ text, h: 17, w: text.match(/\p{L}/gu).length * (wide ? 14 : 8) }]);
    same('…also in longer pieces, when the line is measured to be set wide', ['G R ONING EN', 'O VERIJ SSE L', 'Nun avu t'].map(t => set(t)), ['GRONINGEN', 'OVERIJSSEL', 'Nunavut']);
    same('…and not in plain writing', ['G R ONING EN', 'Nun avu t'].map(t => set(t, false)), ['G R ONING EN', 'Nun avu t']);
    const wide = (text, x, cy, w) => line(text, x, cy, w, { h: 17 });
    same('a name set wide goes on after a dash on the next line', names([wide('N O O R D', 310, 100, 77), wide('- H O L L A N D', 317, 122, 105)]), ['NOORD-HOLLAND']);
    same('…and elsewhere a dash before a word is its pointer', names([line('Lung', 310, 100, 40), line('- Heart', 317, 126, 60)]), ['Lung', 'Heart']);
    same('a letter that still stands alone in a name set wide is a doubt', labelsOf([wide('G RONINGEN', 100, 100, 130), line('Emmen', 100, 300, 50), line('Assen', 300, 300, 50)], 1000, 1000).map(l => l.sure), [false, true, true]);
    same('…and words, short ones and Roman numbers too, stay apart', ['Vena cava', 'Lobe of the ear', 'VITAMIN B C', 'TYPE A CELL', 'I II IV'].map(one), ['Vena cava', 'Lobe of the ear', 'VITAMIN B C', 'TYPE A CELL', 'I II IV']);
    same('a quotation mark without its other half is no part of the name', ['"Aorta', 'Aorta”', '"Aorta"'].map(one), ['Aorta', 'Aorta', '"Aorta"']);
    same('a scrap inside a line belongs to it', names([line('Friesland', 100, 100, 200), line('ie', 130, 101, 20)]), ['Friesland']);
    same('…and a short line beside it does not', names([line('Friesland', 100, 100, 200), line('Ee', 330, 101, 20)]), ['Friesland', 'Ee']);

    ok('numbers, distances, addresses, credits and lone letters are no label',
        ['12', '5 cm', '0 50 100 km', 'www.example.org', '© 2020 A. Person', 'Not to scale', 'B'].every(isNoLabel), ['12', '5 cm', '0 50 100 km', 'www.example.org', '© 2020 A. Person', 'Not to scale', 'B'].filter(n => !isNoLabel(n)));
    ok('…and words, a year and a name with a number are', ['Aorta', '1914', 'Vitamin B12', '心臓'].every(n => !isNoLabel(n)));

    const parts = [line('Heart', 100, 200, 60), line('Lung', 500, 300, 50), line('Liver', 100, 400, 55), line('Kidney', 500, 500, 70)];
    same('the title, far larger than the rest, is left out', names([line('The human body', 300, 60, 400, { h: 50 }), ...parts]), ['Heart', 'Lung', 'Liver', 'Kidney']);
    same('a line read with doubt is offered, not trusted', labelsOf([...parts, line('Splcen', 700, 600, 60, { conf: 0.7 })], 1000, 1000).map(l => l.sure), [true, true, true, true, false]);

    same('a dash alone is nothing read', labelsOf([line('—', 300, 300, 200), ...['', '', ''].map((t, i) => line(t, 100, 100 + i * 100, 90, { conf: 0 }))], 1000, 1000).length, 4);
    const unread = parts.map(l => ({ ...l, conf: 0.3 }));
    same('letters the reader does not know leave places without names', labelsOf(unread, 1000, 1000).map(l => [l.name, l.sure]), Array(4).fill(['', false]));

    const box = (x, y) => ({ box: [x, y, x + 50, y + 20] });
    const [a, b, c] = [box(600, 100), box(100, 106), box(300, 200)];
    ok('labels on one height read left to right, then down', readingOrder([c, a, b]).every((l, i) => l === [b, a, c][i]));
}

// ---------------------------------------------------------------------------
section('what the pixels beside the writing say');
{
    const w = 400, h = 60;
    const paper = (marks) => {
        const px = new Uint8ClampedArray(w * h * 4).fill(255);
        for (const [x0, y0, x1, y1] of marks) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) px.fill(0, (y * w + x) * 4, (y * w + x) * 4 + 3);
        return px;
    };
    // Letters as bars 8 wide with 4 between: "words" from 20 to 128 and from 200 to 308.
    const bars = (from) => Array.from({ length: 9 }, (_, i) => [from + i * 12, 20, from + i * 12 + 8, 40]);
    const line = { cx: 164, cy: 30, w: 296, h: 26, angle: 0 };
    const cut = cutAtGaps(line, paper([...bars(20), ...bars(200)]), w, h);
    same('a wide empty stretch parts two labels', cut.length, 2);
    ok('…each around its own letters', cut[0].cx + cut[0].w / 2 < 200 && cut[1].cx - cut[1].w / 2 > 124, cut.map(l => [l.cx - l.w / 2, l.cx + l.w / 2]));
    same('a space between words does not', cutAtGaps({ ...line, cx: 130, w: 228 }, paper([...bars(20), ...bars(136)]), w, h).length, 1);

    const word = { cx: 74, cy: 30, w: 116, h: 26, angle: 0 };
    const [before, after] = pointersOf(word, paper([...bars(20), [140, 29, 300, 31]]), w, h);
    ok('a line that ends beside a word is its pointer', before === null && after !== null && Math.abs(after) < 0.1, [before, after]);
    same('a picture beside a word is not', pointersOf(word, paper([...bars(20), [140, 0, 300, 60]]), w, h), [null, null]);

    // A word of nine letters, each three strokes over each other, 8 wide with 4
    // between: from 20 to 124. It was found from its second letter to its eighth.
    const letters = (from) => Array.from({ length: 9 }, (_, i) => [20, 28, 37].map(y => [from + i * 12, y, from + i * 12 + 8, y + 3])).flat();
    const cutWord = { cx: 74, cy: 30, w: 84, h: 26, angle: 0 };
    const ends = (l) => [l.cx - l.w / 2, l.cx + l.w / 2];
    const whole = (marks, more = {}, others = [], colour) => {
        const px = paper(marks);
        for (const [x0, y0, x1, y1] of colour ?? []) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) px.set([220, 40, 40], (y * w + x) * 4);
        return ends(wholeLetters({ ...cutWord, ...more }, px, w, h, others));
    };
    const all = [20 - 2.6, 123 + 2.6];
    near('a line that cuts its letters is made longer until they are whole', whole(letters(20)), all, 1.1);
    near('…not along its pointer line', whole([...letters(20), [126, 29, 300, 31]]), all, 1.1);
    near('…not past it to what it points at', whole([...letters(20), [126, 29, 160, 31], [160, 22, 168, 38]]), all, 1.1);
    near('…not into a frame', whole([...letters(20), [127, 0, 131, 60]]), all, 1.1);
    near('…not into another colour', whole(letters(20), {}, [], [[127, 20, 160, 40]]), all, 1.1);
    near('…not over the next label', whole([...letters(20), ...letters(150)]), all, 1.1);
    near('…nor over another line of writing, however close', whole([...letters(20), ...letters(128)], {}, [{ cx: 180, cy: 30, w: 106, h: 26 }]), all, 1.1);
    near('…but over a scrap that was taken for one', whole(letters(20), {}, [{ cx: 122, cy: 30, w: 8, h: 26 }]), all, 1.1);
    // Strokes 8 wide set 24 apart: from 20 to 220, found from the second to the sixth.
    const wideSet = Array.from({ length: 7 }, (_, i) => [20, 28, 37].map(y => [20 + i * 32, y, 28 + i * 32, y + 3])).flat();
    near('letters set wide apart are followed as far as they stand from each other', whole(wideSet, { cx: 116, w: 136 }), [20 - 2.6, 219 + 2.6], 1.1);
    same('writing on a slant is left as it is', whole(letters(20), { angle: 0.4 }), ends(cutWord));
    const dark = paper(letters(20));
    for (let y = 18; y < 42; y++) for (let x = 0; x < w; x++) if (dark[(y * w + x) * 4]) dark.fill(65, (y * w + x) * 4, (y * w + x) * 4 + 3);
    same('…and so is a line on a ground close to its letters\' colour', ends(wholeLetters(cutWord, dark, w, h)), ends(cutWord));

    const kept = (was, longer, conf = 0.95) => betterReading({ text: was, conf: 0.95 }, { text: longer, conf }).text;
    same('of the two readings the longer one is kept when a letter came back', [['obe', 'Lobe'], ['RIESLAND', 'FRIESLAND'], ['Left', 'Left atrium'], ['', 'Aorta']].map(p => kept(...p)), ['Lobe', 'FRIESLAND', 'Left atrium', 'Aorta']);
    same('…and the first when only a mark came in', [['Breda', 'O Breda'], ['BREDA', 'OBREDA'], ['Aorta', 'LAorta'], ['Aorta', 'Aorta →'], ['Aorta', 'Aorta 一'], ['Aorta', 'Aorta -']].map(p => kept(...p)), ['Breda', 'BREDA', 'Aorta', 'Aorta', 'Aorta', 'Aorta']);
    same('…or when it is read with more doubt', kept('Aorta', 'Aortas', 0.8), 'Aorta');
}

// ---------------------------------------------------------------------------
section('a second look at the letters\' colour');
{
    // Four words of ten strokes each, in a colour of their own, on a ground of theirs.
    const w = 300, h = 200;
    const drawing = (inks, ground = [255, 255, 255]) => {
        const px = new Uint8ClampedArray(w * h * 4);
        for (let i = 0; i < px.length; i += 4) px.set([...ground, 255], i);
        inks.forEach((ink, n) => { for (let s = 0; s < 10; s++) for (let y = 0; y < 16; y++) for (let x = 0; x < 3; x++) px.set(ink, ((20 + n * 40 + y) * w + 40 + s * 10 + x) * 4); });
        return px;
    };
    const lines = (n, more = {}) => Array.from({ length: n }, (_, i) => ({ cx: 88, cy: 28 + i * 40, w: 110, h: 24, angle: 0, text: 'words', conf: 0.98, ...more }));
    const black = [10, 12, 14], red = [210, 30, 30], pale = [240, 240, 235];
    same('the colour most names are printed in is the letters\' own', inkOf(lines(4), drawing([black, black, black, red]), w, h), black);
    same('…light letters on a dark ground too', inkOf(lines(4), drawing([pale, pale, pale, pale], [20, 40, 80]), w, h), pale);
    same('…and none when the names share none', inkOf(lines(4), drawing([black, red, [30, 60, 220], [20, 150, 40]]), w, h), null);
    same('…nor from lines read with doubt', inkOf(lines(4, { conf: 0.7 }), drawing([black, black, black, black]), w, h), null);
    const px = onlyInk(Uint8ClampedArray.from([...black, 255, ...red, 255, 255, 255, 255, 255, 30, 30, 30, 255]), black);
    same('with only that colour left it is black, all else white', [px[0], px[4], px[8]], [0, 255, 255]);
    ok('…and a letter\'s soft edge stays dark', px[12] < 30, px[12]);

    const at = (text, cx, cy, w, conf = 1) => ({ text, cx, cy, w, h: 30, angle: 0, conf });
    const first = [at('Aorta', 100, 100, 80), at('Rig', 300, 100, 40), at('tricle', 420, 140, 60), at('Valve', 100, 300, 80), at('Veni', 600, 400, 60, 0.7)];
    const names = (again) => mendedBy(first, again).map(l => l.text).sort();
    const whole = [at('Right', 320, 100, 80), at('Ventricle', 392, 140, 118), at('Left', 600, 366, 60), at('Ventricle', 630, 400, 118)];
    same('a missed name comes in and a piece of one is made whole', names(whole), ['Aorta', 'Left', 'Right', 'Valve', 'Ventricle', 'Ventricle']);
    same('…not read with doubt', names(whole.map(l => ({ ...l, conf: 0.8 }))), names([]));
    same('…not of another size', names([{ ...at('Copyright', 500, 250, 90), h: 12 }]), names([]));
    same('…not over a line that stands there', names([at('Word', 100, 88, 60)]), names([]));
    same('a line that is only longer stays as it was', names([at('Aorta', 110, 100, 110)]), names([]));
    same('a name read otherwise stays: the first look is the better reader', names([at('Aorfa', 100, 100, 80), at('Valva', 100, 300, 80)]), names([]));
    const one = (was, now, wasConf = 0.98) => mendedBy([at(was, 100, 100, 100, wasConf)], [at(now, 100, 100, 96)])[0].text;
    same('a mark beside a word that was read as its letter goes', [['Membranel', 'Membrane'], ['Sneek4', 'Sneek'], ['O Breda', 'Breda']].map(p => one(...p)), ['Membrane', 'Sneek', 'Breda']);
    same('…never a letter or a figure of the name', [['nucleus', 'ucleus'], ['Cells', 'Cell'], ['1806', '806'], ['Phase 12', 'Phase 1']].map(p => one(...p)), ['nucleus', 'Cells', '1806', 'Phase 12']);
    same('…and nothing when the first look was as sure', one('Membranel', 'Membrane', 1), 'Membranel');

    same('only what may tell something new is read again', [
        at('', 100, 100, 82), at('', 320, 100, 80), at('', 600, 366, 60), at('', 610, 400, 62), { ...at('', 700, 100, 60), angle: 0.5 },
    ].map(b => worthReading(b, first)), [false, true, true, true, false]);

    const sure = (...texts) => labelsOf(texts.map((t, i) => ({ ...at(t, 200, 60 + i * 120, 160), score: 0.9 })), 800, 900).map(l => l.sure);
    same('a word that lost a letter another name has is a guess', sure('Right Atrum', 'Left Atrium', 'Aorta'), [false, true, true]);
    same('…a plural, a short word and a word of its own are not', sure('Pulmonary vein', 'Pulmonary veins', 'Valve', 'Valves', 'Ilium', 'Ileum'), [true, true, true, true, true, true]);
}

// ---------------------------------------------------------------------------
section('the models on a picture we drew');

const { LABEL_FINDER, findLabels, forgetLabels, labelFinderLoaded, withoutMarks, stopLabelFinder } = await import(`${B}labelFinder.js`);
const shippedModels = LABEL_FINDER.models;
const fixture = new URL('./fixtures/label-finder/', import.meta.url);
const plantPng = readFileSync(new URL('plant.png', fixture));
const plant = JSON.parse(readFileSync(new URL('plant.json', fixture), 'utf8'));

const area = ([a, b, c, d]) => Math.max(0, c - a) * Math.max(0, d - b);
const shared = (p, q) => area([Math.max(p[0], q[0]), Math.max(p[1], q[1]), Math.min(p[2], q[2]), Math.min(p[3], q[3])]);
/** Every drawn label under one box of its own, and no box beside. */
const checkPlaces = (what, found, drawn) => {
    const boxes = found.labels.map(l => [l.at[0] * found.w, l.at[1] * found.h, l.at[2] * found.w, l.at[3] * found.h]);
    const own = drawn.labels.map(t => boxes.findIndex(b => shared(b, t.ink) >= 0.95 * area(t.ink)));
    ok(`${what}: each label is under a box of its own`, own.every(i => i >= 0) && new Set(own).size === own.length, { own, found: found.labels });
    same(`${what}: and nothing else is offered`, found.labels.length, drawn.labels.length);
    ok(`${what}: no box is much larger than its words`, own.every((i, n) => i < 0 || area(boxes[i]) < 3.2 * area(drawn.labels[n].ink)), own.map((i, n) => Math.round(10 * area(boxes[i] ?? [0, 0, 0, 0]) / area(drawn.labels[n].ink)) / 10));
    return own.map(i => found.labels[i]);
};
{
    const redrawn = await drawPlant(PLANT);
    same('the committed picture is the one its file draws', [plant.w, plant.h, plant.labels], [redrawn.w, redrawn.h, redrawn.labels]);

    const found = await findLabels(plantPng);
    same('the picture\'s own size', [found.w, found.h], [plant.w, plant.h]);
    const own = checkPlaces('the plant', found, plant);
    same('each is read, the sideways one and the two-line one too', own.map(l => l?.name), plant.labels.map(l => l.text));
    ok('…and the reader is sure', own.every(l => l?.sure === true), own);
    ok('places are fractions of the picture', found.labels.every(l => l.at.every(v => v >= 0 && v <= 1) && l.at[0] < l.at[2] && l.at[1] < l.at[3]), found.labels);

    const greek = await drawPlant(PLANT_GREEK);
    const unread = await findLabels(greek.png);
    checkPlaces('in Greek letters', unread, greek);
    ok('…a place without a name, never a wrong one', unread.labels.every(l => l.name === '' && l.sure === false), unread.labels);

    // A small copy, as pictures from an old page are.
    const small = createCanvas(plant.w * 0.45, plant.h * 0.45);
    small.getContext('2d').imageSmoothingQuality = 'high';
    small.getContext('2d').drawImage(redrawn.canvas, 0, 0, small.width, small.height);
    const less = await findLabels(small.toBuffer('image/png'));
    checkPlaces('at less than half the size', less, { labels: plant.labels.map(l => ({ ...l, ink: l.ink.map(v => v * 0.45) })) });

    // A phone's photo lies on its side with a tag that says which way is up
    // (orientation 6: turn it a quarter to the right to show it).
    const side = createCanvas(plant.h, plant.w), g = side.getContext('2d');
    g.translate(0, plant.w); g.rotate(-Math.PI / 2); g.drawImage(redrawn.canvas, 0, 0);
    const jpg = side.toBuffer('image/jpeg', 92);
    const tag = Buffer.from('ffe1002245786966' + '0000' + '4d4d002a00000008' + '0001' + '011200030000000100060000' + '00000000', 'hex');
    const photo = await findLabels(Buffer.concat([jpg.subarray(0, 2), tag, jpg.subarray(2)]));
    same('a photo is measured the way it is shown', [photo.w, photo.h], [plant.w, plant.h]);
    checkPlaces('a photo on its side', photo, plant);

    // A map's names: towns, and a province set so wide that the text model finds a part of it.
    const map = createCanvas(1000, 500), m = map.getContext('2d');
    m.fillStyle = '#f3efe4'; m.fillRect(0, 0, 1000, 500);
    m.fillStyle = '#223'; m.font = `400 26px "${FONT_FAMILY}"`;
    ['Amsterdam', 'Utrecht', 'Rotterdam', 'Den Haag'].forEach((n, i) => m.fillText(n, 720, 60 + i * 90));
    m.letterSpacing = '46px'; m.fillText('FRIESLAND', 60, 60);
    // Two of its provinces with a town each, the letters spaced as a printed map has them.
    const lands = createCanvas(900, 420), q2 = lands.getContext('2d');
    q2.fillStyle = '#fff'; q2.fillRect(0, 0, 900, 420); q2.fillStyle = '#111'; q2.textAlign = 'left';
    q2.font = `400 20px "${FONT_FAMILY}"`; q2.letterSpacing = '9px'; q2.fillText('GRONINGEN', 60, 120); q2.fillText('OVERIJSSEL', 500, 120); q2.fillText('GELDERLAND', 60, 300);
    q2.letterSpacing = '0px'; q2.font = `400 16px "${FONT_FAMILY}"`; ['Groningen', 'Zwolle', 'Arnhem'].forEach((n, i) => q2.fillText(n, 60 + (i % 2) * 440, 200 + (i >> 1) * 170));
    const both = (await findLabels(lands.toBuffer('image/png'))).labels.map(l => [l.name, l.sure]);
    same('names set a little wide are read whole and without a doubt', both.slice(0, 2), [['GRONINGEN', true], ['OVERIJSSEL', true]]);
    ok('…so the town of the same name can be covered with its province', both.some(([n, sure]) => n === 'Groningen' && sure), both);
    const wide = (await findLabels(map.toBuffer('image/png'))).labels.filter(l => l.at[0] < 0.65);
    same('a name set wide on a map is one label, whole', wide.map(l => l.name), ['FRIESLAND']);

    // A name over the lines of a drawing: white and red strokes run behind its letters.
    const busy = createCanvas(900, 560), b = busy.getContext('2d');
    b.fillStyle = '#fff'; b.fillRect(0, 0, 900, 560);
    b.fillStyle = '#fdaaaa'; b.fillRect(260, 60, 600, 440);
    let seed = 231;
    const chance = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 26; i++) {
        b.strokeStyle = i % 2 ? '#fff' : '#e02020'; b.lineWidth = 3 + chance() * 5;
        b.beginPath(); const x = 380 + chance() * 300;
        b.moveTo(x, 120 + chance() * 60); b.lineTo(x + (chance() - 0.5) * 160, 330 + chance() * 60); b.stroke();
    }
    b.fillStyle = '#111'; b.font = `400 28px "${FONT_FAMILY}"`;
    ['Petal', 'Leaf blade', 'Main root'].forEach((n, i) => b.fillText(n, 40, 120 + i * 150));
    b.textAlign = 'center'; b.fillText('Left', 530, 235); b.fillText('Ventricle', 530, 268);
    const half = b.measureText('Ventricle').width / 2;
    const crossed = await findLabels(busy.toBuffer('image/png'));
    const [heart, ...more] = crossed.labels.filter(l => l.at[0] > 0.3);
    same('a name with a drawing\'s lines behind it is found whole', [heart?.name, heart?.sure, more.length], ['Left Ventricle', true, 0]);
    ok('…and covered from its first letter to its last', heart && heart.at[0] * 900 <= 530 - half && heart.at[2] * 900 >= 530 + half && heart.at[1] * 560 <= 215 && heart.at[3] * 560 >= 268, heart);

    const bare = createCanvas(600, 400), q = bare.getContext('2d');
    q.fillStyle = '#fff'; q.fillRect(0, 0, 600, 400);
    q.fillStyle = '#5a9e4b'; q.beginPath(); q.ellipse(300, 200, 150, 90, 0, 0, 7); q.fill();
    same('a picture without words has no labels', await findLabels(bare.toBuffer('image/png')), { labels: [], w: 600, h: 400 });
    same('…nor has a dot of a picture', (await findLabels(createCanvas(3, 2).toBuffer('image/png'))).labels, []);
}

// ---------------------------------------------------------------------------
section('one at a time, stopped, out of time, missing');
{
    const refusal = async (p) => { try { await p; return null; } catch (e) { return e; } };
    forgetLabels();
    const [one, two] = await Promise.all([findLabels(plantPng), findLabels(plantPng)]);
    ok('two asked for together are both answered', one.labels.length === plant.labels.length && two.labels.length === plant.labels.length);

    // Saved cards opened again: read once, then known.
    await stopLabelFinder();
    one.labels[0].name = 'changed by a caller';
    const again = await findLabels(Buffer.from(plantPng));
    ok('a picture read before is answered without the models', !labelFinderLoaded());
    same('…with all that was found, whatever became of the first answer', again, two);
    ok('…to nobody who has left', (await refusal(findLabels(plantPng, { signal: AbortSignal.abort() })))?.name === 'AbortError');
    const dot = (n) => { const c = createCanvas(40 + n, 40); return c.toBuffer('image/png'); };
    for (let n = 0; n < 50; n++) { if (n === 25) await findLabels(plantPng); await findLabels(dot(n)); }
    await stopLabelFinder();
    await findLabels(plantPng);
    const used = labelFinderLoaded();
    await findLabels(dot(0));
    same('fifty are kept, the ones asked for last', [used, labelFinderLoaded()], [false, true]);

    // From here on every picture is looked at.
    forgetLabels();
    const gone = new AbortController();
    const given = refusal(findLabels(plantPng, { signal: gone.signal }));
    const next = findLabels(plantPng);
    setTimeout(() => gone.abort(), 50);
    ok('one given up on ends as such', (await given)?.name === 'AbortError', String(await given));
    ok('…and the next one is answered', (await next).labels.length === plant.labels.length);
    // Behind another in the line, and left there: the models never see it, so it is not known afterwards.
    forgetLabels();
    const waiting = new AbortController(), first = findLabels(plantPng), behind = refusal(findLabels(dot(3), { signal: waiting.signal }));
    waiting.abort();
    await first;
    const leftInLine = await behind;
    await stopLabelFinder();
    await findLabels(dot(3));
    same('one given up on before its turn is never looked at', [leftInLine?.name, labelFinderLoaded()], ['AbortError', true]);

    const usual = { ...LABEL_FINDER };
    forgetLabels();
    LABEL_FINDER.limitMs = 1;
    const late = await refusal(findLabels(plantPng));
    same('past the time limit it stops, and says so', [late?.status, late?.reason], [504, 'too_slow']);
    LABEL_FINDER.limitMs = usual.limitMs;
    ok('…and the next one is answered', (await findLabels(plantPng)).labels.length === plant.labels.length);
    // Given up on, and out of time before the engine noticed: its late answer is not the next picture's.
    // The engine is loaded and has the picture when it is given up on, so it does answer late.
    await findLabels(dot(6));
    LABEL_FINDER.limitMs = 40;
    const word = createCanvas(900, 900), pen = word.getContext('2d');
    pen.fillStyle = '#fff'; pen.fillRect(0, 0, 900, 900); pen.fillStyle = '#000'; pen.font = '32px sans-serif'; pen.fillText('Aorta', 100, 80);
    const both = new AbortController(), leaving = refusal(findLabels(word.toBuffer('image/png'), { signal: both.signal }));
    await new Promise(r => setTimeout(r, 20));
    both.abort();
    await leaving;
    LABEL_FINDER.limitMs = usual.limitMs;
    forgetLabels();
    same('…also when the late one was given up on', (await findLabels(plantPng)).labels.length, plant.labels.length);

    forgetLabels();
    LABEL_FINDER.idleMs = 50;
    await findLabels(plantPng);
    const held = labelFinderLoaded();
    for (let i = 0; labelFinderLoaded() && i < 100; i++) await new Promise(r => setTimeout(r, 20));
    same('the models stay loaded for the next picture, and are let go when none comes', [held, labelFinderLoaded()], [true, false]);
    LABEL_FINDER.idleMs = usual.idleMs;

    const unreadable = await refusal(findLabels(Buffer.concat([plantPng.subarray(0, 60), Buffer.alloc(200)])));
    same('a broken picture is refused', [unreadable?.status, unreadable?.message], [400, 'That file is not a picture the app can show.']);
    same('a file that is no picture is refused', (await refusal(findLabels(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))))?.status, 400);
    // A picture's size stands in its first bytes: 20000 by 5000 is not opened at all.
    const huge = Buffer.from(plantPng); huge.writeUInt32BE(20000, 16); huge.writeUInt32BE(5000, 20);
    same('a picture too large to open is not opened', (await refusal(findLabels(huge)))?.status, 413);

    // The shipped files carry the hashes the code expects: a changed byte is refused.
    const copy = join(scratch, 'models');
    mkdirSync(copy);
    await stopLabelFinder();
    LABEL_FINDER.models = copy;
    const quiet = console.error; const said = []; console.error = (...a) => said.push(a.join(' '));
    const missing = await refusal(findLabels(plantPng));
    same('without its models it says it cannot', [missing?.status, missing?.reason], [503, 'unavailable']);
    for (const f of readdirSync(usual.models)) copyFileSync(join(usual.models, f), join(copy, f));
    const model = join(copy, readdirSync(copy).filter(f => f.endsWith('.onnx')).sort()[0]);
    const bytes = readFileSync(model); bytes[bytes.length >> 1] ^= 1; writeFileSync(model, bytes);
    const damaged = await refusal(findLabels(plantPng));
    same('…nor with a damaged one', [damaged?.status, damaged?.reason], [503, 'unavailable']);
    console.error = quiet;
    ok('…and the log says which', said.length === 2 && /ENOENT|no such file/i.test(said[0]) && /damaged/.test(said[1]), said);
}

// ---------------------------------------------------------------------------
section('the engine\'s licences');
{
    const { version } = JSON.parse(readFileSync(new URL('../node_modules/onnxruntime-web/package.json', import.meta.url), 'utf8'));
    ok('the notices name the version installed', readFileSync(new URL('../THIRD_PARTY_NOTICES.md', import.meta.url), 'utf8').includes(`\`onnxruntime-web\` (${version},`), version);
    ok('…and its licence texts ship beside the models', ['LICENSE', 'ThirdPartyNotices'].every(n => /Microsoft|Eigen/.test(readFileSync(join(shippedModels, `onnxruntime-${n}.txt`), 'utf8'))));
}

// ---------------------------------------------------------------------------
section('the route');
{
    const { default: db } = await import(`${B}database.js`);
    db.prepare("INSERT INTO settings (key, value) VALUES ('ai_enabled', 'false'), ('ui_language', 'en') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
    const { createApp } = await import(`${B}app.js`);
    const server = createServer(createApp());
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${server.address().port}/api/covered-pictures/labels`;
    const ask = async (bytes, signal) => {
        const f = new FormData();
        if (bytes) f.set('picture', new Blob([bytes], { type: 'image/png' }), 'plant.png');
        const r = await fetch(url, { method: 'POST', body: f, signal });
        return { status: r.status, body: await r.json() };
    };
    const quiet = console.error; console.error = () => {};
    const cannot = await ask(plantPng);
    console.error = quiet;
    same('a copy without its models: a sentence to show, and a reason to act on',
        [cannot.status, cannot.body.reason, cannot.body.messageKey], [503, 'unavailable', 'This copy of the app cannot find labels by itself. Cover them by hand.']);
    ok('…which names no file', !cannot.body.error.includes(scratch), cannot.body.error);

    LABEL_FINDER.models = shippedModels;
    const found = await ask(plantPng);
    same('the labels, with the picture\'s size', [found.status, found.body.w, found.body.h, found.body.labels?.length], [200, plant.w, plant.h, plant.labels.length]);
    same('…each a place, a name and how sure', [...new Set(found.body.labels.map(l => Object.keys(l).join()))], ['at,name,sure']);
    same('no picture', (await ask(null)).status, 400);
    same('no picture either', (await ask(Buffer.from('hello, this is only text'))).body.messageKey, 'That file is not a picture the app can show.');
    same('a file past the limit', (await ask(Buffer.concat([plantPng, Buffer.alloc(12 * 1024 * 1024)]))).status, 413);

    // A picture that has its cards is read where it is kept.
    const course = db.prepare("INSERT INTO projects (name) VALUES ('Plants')").run().lastInsertRowid;
    const topic = db.prepare("INSERT INTO nodes (project_id, title) VALUES (?, 'Leaves')").run(course).lastInsertRowid;
    const { createCoverSet, keepCoverPicture } = await import(`${B}coverCards.js`);
    const made = createCoverSet({ nodeId: topic, keep: (id) => keepCoverPicture(id, plantPng), body: { shapes: [{ n: 1, kind: 'box', at: [0.1, 0.1, 0.3, 0.2] }] } });
    const ofCard = await fetch(url.replace(/labels$/, `${made.cardId}/labels`)).then(async r => ({ status: r.status, body: await r.json() }));
    same('the labels of a picture with cards, without sending it', [ofCard.status, ofCard.body.labels], [200, found.body.labels]);
    same('…and none for a card that is no such card', (await fetch(url.replace(/labels$/, '999/labels'))).status, 404);
    db.prepare('DELETE FROM projects WHERE id = ?').run(course);
    const before = ['media_files', 'flashcards'].map(t => db.prepare(`SELECT COUNT(*) FROM ${t}`).pluck().get());

    forgetLabels();
    await stopLabelFinder();
    const gone = new AbortController();
    const left = ask(plantPng, gone.signal).catch(e => e.name);
    // Not before the finder has the picture: only then is there something to stop.
    while (!labelFinderLoaded()) await new Promise(r => setTimeout(r, 5));
    gone.abort();
    same('a page that left', await left, 'AbortError');
    // One picture at a time: this one is answered once the finder is done with the one before it.
    same('…does not hold up the next', (await ask(createCanvas(50, 40).toBuffer('image/png'))).status, 200);
    await stopLabelFinder();
    same('…and what was looked for on it was stopped, not finished and kept', [(await ask(plantPng)).status, labelFinderLoaded()], [200, true]);
    same('finding keeps nothing', ['media_files', 'flashcards'].map(t => db.prepare(`SELECT COUNT(*) FROM ${t}`).pluck().get()), before);

    same('a map\'s mark is no part of the name', ['☆capital city', 'Leeuwarden 十', '0 Cocos (Keeling)', '• Breda', 'O antigen', '100 km', '−20 °C', '北京', 'IJsselmeer 湖泊', '☆', '°Breda', 'Paris*'].map(withoutMarks),
        ['capital city', 'Leeuwarden', 'Cocos (Keeling)', 'Breda', 'O antigen', '100 km', '−20 °C', '北京', 'IJsselmeer 湖泊', '☆', 'Breda', 'Paris']);
    same('…but the sign of a unit, an angle or a short symbol is', ['°C', '90°', 'A*', 'σ*', '• 90°'].map(withoutMarks), ['°C', '90°', 'A*', 'σ*', '90°']);

    await stopLabelFinder();
    server.closeAllConnections?.();
    server.close();
    db.close();
}

try { rmSync(scratch, { recursive: true, force: true }); } catch { /* the system clears its temp folder */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
