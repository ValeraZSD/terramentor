// server/pagePhotoWorker.js — draws the photo's looks off the server's thread
// (pagePhoto.js starts it). Safe here because a drawing touches no database.
//
// It remembers where each look puts its ink (`inkMask`, about a megabyte each
// at page size): finding that is most of a drawing, and pressing another
// colour or tint does not change it. Between drawings it works out the ones
// not asked for yet, so the first press of another look, or of light mode,
// finds them ready.

import { parentPort } from 'node:worker_threads';
import { loadImage } from '@napi-rs/canvas';
import { INK_LOOKS } from './pagePhotoLooks.js';
import { drawLook, inkMask } from './pagePhotoDraw.js';

/** Every ink look, in both modes, for a page and for a card. */
const ALL = [1280, 320].flatMap(width => [true, false].flatMap(dark => INK_LOOKS.map(look => ({ look, width, dark }))));
const keyOf = (r) => `${r.look}-${r.width}-${r.dark}`;

// One photo at a time: only one is ever behind the page.
let photo = { id: '', file: '', img: null, seen: {}, masks: new Map() };
/** The mode asked for last: its looks are got ready first. */
let mode = true;
const jobs = [];
let running = false;

const use = (id, file) => { if (photo.id !== id) photo = { id, file, img: null, seen: {}, masks: new Map() }; };
const image = async () => (photo.img ??= await loadImage(photo.file));

async function maskFor(r) {
    const key = keyOf(r);
    let mask = photo.masks.get(key);
    if (!mask) {
        mask = inkMask(await image(), r, photo.seen);
        photo.masks.set(key, mask);
    }
    return mask;
}

async function run() {
    if (running) return;
    running = true;
    for (;;) {
        const job = jobs.shift();
        if (job) {
            try {
                use(job.r.id, job.file);
                const inked = INK_LOOKS.includes(job.r.look);
                if (inked) mode = job.r.dark;
                const bytes = await drawLook(inked ? null : await image(), job.r, inked ? await maskFor(job.r) : undefined);
                parentPort.postMessage({ n: job.n, bytes });
            } catch (err) {
                parentPort.postMessage({ n: job.n, error: String(err?.message || err) });
            }
        } else {
            const next = photo.id && (ALL.find(r => r.dark === mode && !photo.masks.has(keyOf(r))) ?? ALL.find(r => !photo.masks.has(keyOf(r))));
            if (!next) break;
            // A photo removed meanwhile cannot be opened: nothing left to prepare.
            try { await maskFor(next); } catch { photo = { id: '', file: '', img: null, seen: {}, masks: new Map() }; }
        }
        // A drawing asked for meanwhile goes first.
        await new Promise(resolve => setImmediate(resolve));
    }
    // Everything is worked out: the photo's own pixels are not needed.
    photo.img = null;
    photo.seen = {};
    running = false;
}

parentPort.on('message', (m) => {
    if (m.warm) { if (jobs.length === 0 && !running) { use(m.warm.id, m.warm.file); mode = m.warm.dark; } }
    else jobs.push(m);
    void run();
});
