// server/labelFinderWorker.js — runs the two label models off the server's
// thread (labelFinder.js starts it).
//
// One picture: draw it on white; ask the first model which pixels are writing;
// turn that into lines (labelBoxes.js); cut each line out level and let the
// second model read it; join the lines into labels. The engine is ONNX Runtime
// built for WebAssembly: one file for every platform, and no compiled add-on.

import { parentPort, workerData } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import * as ort from 'onnxruntime-web';
import { betterReading, cutAtGaps, inkOf, labelsOf, linesOf, mendedBy, onlyInk, pointersOf, wholeLetters, worthReading } from './labelBoxes.js';

/** The shipped files, by what they hold (server/labelModels/README.md says where from). */
const SHA256 = {
    'find.onnx': '193bab7a04fca699a6c82e6abb5b81bdb28177f0abd4062552b04908dafb19f8',
    'read.onnx': '5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634',
    'characters.txt': '42e8a0edc6ce53421aee16ff2c668b42d38a9e32a2b0056ffdcfaaeaf06f1b46',
};

/** The long side the first model sees. Smaller pictures are drawn up to twice their size. */
const LOOK_SIDE = 1280;
/** The long side lines are cut from: small print stays legible, a phone's photo stays small. */
const READ_SIDE = 4096;
/** The height the reader wants a line in, and the longest line it is given. */
const LINE_HEIGHT = 48;
const LINE_MAX = 3200;

const { models, stop } = workerData;
const checkStop = () => { if (Atomics.load(stop, 0)) throw Object.assign(new Error('stopped'), { stopped: true }); };

function shipped(name) {
    const bytes = readFileSync(join(models, name));
    if (createHash('sha256').update(bytes).digest('hex') !== SHA256[name]) throw new Error(`${name} is damaged`);
    return bytes;
}

let loading = null;
const loaded = () => (loading ??= (async () => {
    // Four threads halve the time of two; more give little and starve the rest of the app.
    ort.env.wasm.numThreads = Math.max(1, Math.min(4, availableParallelism() - 1));
    ort.env.logLevel = 'error';
    const session = (name) => ort.InferenceSession.create(new Uint8Array(shipped(name)), { executionProviders: ['wasm'], logSeverityLevel: 3 });
    const characters = [...shipped('characters.txt').toString('utf8')];
    return { finder: await session('find.onnx'), reader: await session('read.onnx'), characters };
})());

/** The picture on white, `w` by `h`: what is see-through is paper. */
function onPaper(img, w, h) {
    const canvas = createCanvas(w, h), g = canvas.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, w, h);
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, 0, 0, w, h);
    return canvas;
}

/** Pixels as the models take them: blue, green, red, each a plane of its own. */
function planes(canvas, mean, spread) {
    const { width: w, height: h } = canvas;
    const px = canvas.getContext('2d').getImageData(0, 0, w, h).data;
    const n = w * h;
    const out = new Float32Array(3 * n);
    for (let c = 0; c < 3; c++) {
        for (let i = 0, p = 2 - c; i < n; i++, p += 4) out[c * n + i] = (px[p] / 255 - mean[c]) / spread[c];
    }
    return new ort.Tensor('float32', out, [1, 3, h, w]);
}

const run = async (session, input) => (await session.run({ [session.inputNames[0]]: input }))[session.outputNames[0]];

/** The lines of writing, in pixels of `sheet`. */
async function findLines(finder, img, sheet) {
    const k = Math.min(2, LOOK_SIDE / Math.max(img.width, img.height));
    const side = (n) => Math.max(32, Math.round(n * k / 32) * 32);
    const w = side(img.width), h = side(img.height);
    const map = await run(finder, planes(onPaper(img, w, h), [0.485, 0.456, 0.406], [0.229, 0.224, 0.225]));
    return linesOf(map.data, w, h, sheet.width / w, sheet.height / h);
}

/** What one line says, and how sure the reader is of its letters on average: not of
 *  the spaces between them, which it doubts in a name set wide. */
async function readLine({ reader, characters }, sheet, line, turn = 0) {
    const k = LINE_HEIGHT / line.h;
    const w = Math.max(LINE_HEIGHT, Math.min(LINE_MAX, Math.ceil(line.w * k / 8) * 8));
    const strip = createCanvas(w, LINE_HEIGHT), g = strip.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, w, LINE_HEIGHT);
    g.imageSmoothingQuality = 'high';
    g.translate(w / 2, LINE_HEIGHT / 2);
    g.scale(k, k);
    g.rotate(-(line.angle + turn));
    g.translate(-line.cx, -line.cy);
    g.drawImage(sheet, 0, 0);
    // For every step along the line, a likelihood for each character it knows;
    // the first stands for "nothing new here", the last for a space.
    const { dims: [, steps, kinds], data } = await run(reader, planes(strip, [0.5, 0.5, 0.5], [0.5, 0.5, 0.5]));
    let text = '', last = 0, sum = 0, count = 0;
    for (let t = 0; t < steps; t++) {
        let best = 0, sure = -1;
        for (let c = 0; c < kinds; c++) {
            const v = data[t * kinds + c];
            if (v > sure) { sure = v; best = c; }
        }
        if (best && best !== last) {
            if (best === kinds - 1) text += ' ';
            else { text += characters[best - 1] ?? ''; sum += sure; count++; }
        }
        last = best;
    }
    return { text: text.trim(), conf: count ? sum / count : 0 };
}

/** The lines of writing on `sheet` with what they say. `img` is what the first
 *  model looks at, `px` the pixels of `sheet`, `wanted` which lines to read. */
async function readLines(ready, img, sheet, px, wanted = () => true) {
    const cut = (await findLines(ready.finder, img, sheet)).flatMap(l => cutAtGaps(l, px, sheet.width, sheet.height));
    const lines = [];
    for (const found of cut) {
        if (!wanted(found)) continue;
        checkStop();
        let line = found, read = await readLine(ready, sheet, line);
        const longer = wholeLetters(line, px, sheet.width, sheet.height, cut.filter(o => o !== line));
        if (longer.w > line.w) {
            const again = await readLine(ready, sheet, longer);
            if (betterReading(read, again) === again) { line = longer; read = again; }
        }
        lines.push(line);
        line.pointers = pointersOf(line, px, sheet.width, sheet.height);
        // Writing that runs up or down the page: which of the two, only reading tells.
        if (Math.abs(line.angle) > 1.2) {
            const other = await readLine(ready, sheet, line, Math.PI);
            if (other.conf > read.conf) read = other;
        }
        Object.assign(line, read);
    }
    return lines;
}

async function labels(bytes, ready) {
    let img;
    try { img = await loadImage(Buffer.from(bytes)); } catch { img = null; }
    if (!img?.width || !img.height) throw Object.assign(new Error('not a picture'), { picture: true });
    const { width: w, height: h } = img;
    const k = Math.min(1, READ_SIDE / Math.max(w, h));
    const sheet = onPaper(img, Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)));
    checkStop();
    const g = sheet.getContext('2d');
    const shot = g.getImageData(0, 0, sheet.width, sheet.height);
    let lines = await readLines(ready, img, sheet, shot.data);
    // A second look with only the letters' colour left: a drawing's lines behind
    // its names hide words from the first model.
    const ink = inkOf(lines, shot.data, sheet.width, sheet.height);
    if (ink) {
        checkStop();
        onlyInk(shot.data, ink);
        g.putImageData(shot, 0, 0);
        const again = await readLines(ready, sheet, sheet, shot.data, l => worthReading(l, lines));
        lines = mendedBy(lines, again);
    }
    return {
        w, h,
        labels: labelsOf(lines, sheet.width, sheet.height)
            .map(({ box, name, sure }) => ({ box: box.map((v, i) => v * (i % 2 ? h / sheet.height : w / sheet.width)), name, sure })),
    };
}

parentPort.on('message', async (bytes) => {
    let ready;
    try { ready = await loaded(); } catch (err) {
        parentPort.postMessage({ failed: 'load', error: String(err?.message || err) });
        return;
    }
    try {
        parentPort.postMessage(await labels(bytes, ready));
    } catch (err) {
        parentPort.postMessage({ failed: err?.stopped ? 'stopped' : err?.picture ? 'picture' : 'read', error: String(err?.stack || err) });
    }
});
