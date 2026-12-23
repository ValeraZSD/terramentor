// server/photoMarks.js — marks on a lesson's photos, placed by a model that sees them.
//
// A photo of a topic learned by sight (server/topicPhotos.js) comes with one
// line of what to look at. Here a model that sees the photo marks those parts
// on it: up to three boxes, ovals or arrows, each with the part's name, in
// the course's language (server/photoMarkShapes.js keeps them in fractions).
// Before any mark is kept, the photo is drawn with the marks on it, each in
// its own colour with its number, and a second look at THAT picture says for
// each mark whether it sits on the part it names. Only the marks it passes are
// kept; one it rejects, or says nothing about, never reaches the learner.
//
// Only a model that sees images places marks: the vision job's first model
// must be one its server says takes images ('yes' from Ollama, or 'listed' in
// an OpenAI-compatible catalogue such as OpenRouter's). Unlike the photo look,
// which runs on 'yes' alone, the marks pass also takes 'listed': it runs only
// in a photo run the learner started (creating or continuing a course, Find
// photos), on at most MAX_MARKED photos, two calls each. A model nothing is
// known about ('maybe') would invent what it was shown, so it is never asked.
//
// A part the learner asks to see in the assistant (`markAsked`) goes through
// the same two looks. Most models connected directly are 'maybe', and the
// learner is waiting for an answer, so there one is asked too, and has to show
// that it sees: a number drawn on the checked picture, which it reads back.

import { randomInt } from 'node:crypto';
import { AI_PROMPTS, aiProvenance, transcribeImageToText, visionAvailability } from './ai.js';
import { firstChoice } from './aiJobs.js';
import { parseCreationJson, parseObjectOrNull } from './agentic.js';
import { mediaStorage } from './vaultStorage.js';
import { askedMarks, cleanMarks, neededMarks, readableAsked, readableMarks } from './photoMarkShapes.js';
import { imageSize } from './imageHeader.js';
import { sniffMediaType } from './fileKinds.js';
import { FONT_FAMILY, registerFont } from './instruments/font.js';

/** Photos one run marks, at most; each takes two calls that carry the photo.
 *  As many as one course run keeps (MAX_SIGHT_TOPICS × MAX_EXAMPLES in
 *  server/topicPhotos.js), so a new course is marked whole in one run. */
export const MAX_MARKED = 48;
/** Photos of OTHER topics one run marks besides its own (kept before marks
 *  existed, or a call failed): a search for one topic stays short. */
export const MAX_MARKED_BESIDE = 12;
/** Each mark's colour on the picture the second look is shown, and its word for it. */
const MARK_COLOURS = [['#ff6d00', 'orange'], ['#00a8ff', 'blue'], ['#ff2bd6', 'pink']];
const SHAPE_WORD = { box: 'box', circle: 'oval', arrow: 'arrow' };
/** The long side of the copy both looks are shown, in pixels. A photo kept from
 *  the archive is smaller already; one a course file carried may be any size.
 *  The marks are fractions, so they sit on the same parts at any size. */
export const SHOWN_EDGE = 1600;
/** A photo larger than this is never decoded: its pixels alone would take
 *  hundreds of megabytes before anything could shrink them. */
const MAX_SIDE = 16384;
const MAX_PIXELS = 50_000_000;
/** How long each look at an asked part may take: a local model on a busy
 *  computer needs over a minute and a half, and the learner is waiting for it. */
const ASKED_LOOK_MS = 180_000;
/** The photo formats both looks are sent; any other file is left unmarked for good. */
const SHOWN_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
/** Digits no reader takes for another; four of them are guessed once in 4,000 looks. */
const CODE_DIGITS = '23456789';
let sightCode = () => Array.from({ length: 4 }, () => CODE_DIGITS[randomInt(CODE_DIGITS.length)]).join('');
/** Tests only: a stub model cannot read a picture, so it is told the number. */
export function setSightCodeForTest(fn) { sightCode = fn; }

/** True when a picture's header says it is small enough to decode. */
function decodable(buf) {
    const { width, height } = imageSize(buf) || {};
    return width > 0 && height > 0 && width <= MAX_SIDE && height <= MAX_SIDE && width * height <= MAX_PIXELS;
}

/** The photo decoded, or null when its bytes hold no picture: a header can
 *  promise one (a PNG's size, a JPEG's frame) with nothing a decoder can draw
 *  behind it. A canvas library that cannot load at all throws instead, which
 *  is a failed call (the photo is tried again), not a photo with no picture. */
async function decoded(buf) {
    const { loadImage } = await import('@napi-rs/canvas');
    try {
        const img = await loadImage(buf);
        return img.width > 0 && img.height > 0 ? img : null;
    } catch { return null; }
}

/** The photo as both looks are shown it: itself when it fits SHOWN_EDGE, else
 *  a JPEG copy that does, on white (a see-through corner would turn black).
 *  `img` is the photo already decoded. */
async function shownCopy(buf, mime, img) {
    const scale = Math.min(1, SHOWN_EDGE / Math.max(img.width, img.height));
    if (scale === 1) return { buf, mime };
    const { createCanvas } = await import('@napi-rs/canvas');
    const w = Math.max(1, Math.round(img.width * scale)), h = Math.max(1, Math.round(img.height * scale));
    const canvas = createCanvas(w, h);
    const g = canvas.getContext('2d');
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, w, h);
    g.drawImage(img, 0, 0, w, h);
    return { buf: canvas.toBuffer('image/jpeg', 88), mime: 'image/jpeg' };
}

/** True when the vision job's first model is one its server says sees images.
 *  `signal`: the run asking; stopping it ends the probe at once. */
export async function markVisionReady({ signal = null } = {}) {
    try {
        const head = firstChoice('vision');
        if (!head?.enabled || !head.model) return false;
        const cap = await visionAvailability(head.model, head, { signal });
        return cap === 'yes' || cap === 'listed';
    } catch { return false; }
}

/**
 * The photo with its marks drawn on, for the second look: each mark in its
 * colour over a white line (it reads on any photo), its number on a disc of
 * the same colour beside it. A JPEG at the photo's own size, or SHOWN_EDGE
 * on its long side when it is larger; a photo too large to decode throws.
 * `code`: digits written on a white strip added under the photo.
 */
export async function drawMarked(buf, marks, { code = null } = {}) {
    if (!decodable(buf)) throw new Error('the photo is larger than the app decodes');
    const { createCanvas, loadImage } = await import('@napi-rs/canvas');
    await registerFont();
    const img = await loadImage(buf);
    if (!(img.width > 0 && img.height > 0)) throw new Error('the photo could not be read');
    const scale = Math.min(1, SHOWN_EDGE / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * scale)), h = Math.max(1, Math.round(img.height * scale));
    const side = Math.min(w, h);
    const strip = code ? Math.max(48, Math.round(side * 0.09)) : 0;
    const canvas = createCanvas(w, h + strip);
    const g = canvas.getContext('2d');
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, w, h + strip);
    g.drawImage(img, 0, 0, w, h);
    if (code) {
        g.fillStyle = '#000000';
        g.font = `bold ${Math.round(strip * 0.72)}px "${FONT_FAMILY}"`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText([...code].join(' '), w / 2, h + strip / 2);
    }
    const line = Math.max(3, Math.round(side * 0.007));
    const disc = Math.max(13, Math.round(side * 0.03));
    const stroke = (colour, path) => {
        g.lineJoin = 'round';
        g.lineCap = 'round';
        g.strokeStyle = '#ffffff';
        g.lineWidth = line + 4;
        path(); g.stroke();
        g.strokeStyle = colour;
        g.lineWidth = line;
        path(); g.stroke();
    };
    marks.forEach((m, i) => {
        const [colour] = MARK_COLOURS[i % MARK_COLOURS.length];
        const [x0, y0, x1, y1] = [m.at[0] * w, m.at[1] * h, m.at[2] * w, m.at[3] * h];
        let badge;
        if (m.kind === 'arrow') {
            const ang = Math.atan2(y1 - y0, x1 - x0);
            const head = line * 4;
            const back = [x1 - Math.cos(ang) * head, y1 - Math.sin(ang) * head];
            stroke(colour, () => { g.beginPath(); g.moveTo(x0, y0); g.lineTo(back[0], back[1]); });
            const wing = (s) => [x1 - Math.cos(ang + s * 0.45) * head * 1.25, y1 - Math.sin(ang + s * 0.45) * head * 1.25];
            const [l, r] = [wing(1), wing(-1)];
            g.beginPath(); g.moveTo(x1, y1); g.lineTo(l[0], l[1]); g.lineTo(r[0], r[1]); g.closePath();
            g.lineWidth = 3; g.strokeStyle = '#ffffff'; g.stroke();
            g.fillStyle = colour; g.fill();
            badge = [x0 - Math.cos(ang) * (disc + 2), y0 - Math.sin(ang) * (disc + 2)];
        } else if (m.kind === 'circle') {
            stroke(colour, () => { g.beginPath(); g.ellipse((x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2, 0, 0, Math.PI * 2); });
            badge = [x0, y0];
        } else {
            stroke(colour, () => { g.beginPath(); g.rect(x0, y0, x1 - x0, y1 - y0); });
            badge = [x0, y0];
        }
        const bx = Math.min(w - disc, Math.max(disc, badge[0]));
        const by = Math.min(h - disc, Math.max(disc, badge[1]));
        g.beginPath(); g.arc(bx, by, disc, 0, Math.PI * 2);
        g.fillStyle = colour; g.fill();
        g.lineWidth = 2; g.strokeStyle = '#ffffff'; g.stroke();
        g.fillStyle = '#ffffff';
        g.font = `bold ${Math.round(disc * 1.2)}px "${FONT_FAMILY}"`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(String(i + 1), bx, by + 1);
    });
    return canvas.toBuffer('image/jpeg', 88);
}

/** The model answered, in words the app cannot use: a failed look, but no sign that it is down. */
class UnreadableReply extends Error { }
/** The model answered about a picture it did not see. */
class BlindReply extends Error { }

/** The `marks` list of a reply, or a throw when the reply has none: an answer
 *  that cannot be read is a failed call (the photo is asked about again by a
 *  later run), never "nothing to mark". */
function markList(text) {
    const reply = parseObjectOrNull(text, 'marks');
    if (Array.isArray(reply?.marks)) return reply.marks;
    // Some models answer with the bare list, without the object around it.
    let bare = null;
    try { bare = parseCreationJson(text); } catch { /* not JSON at all */ }
    if (Array.isArray(bare) && bare.every(m => m && typeof m === 'object' && !Array.isArray(m))) return bare;
    throw new UnreadableReply('the reply held no marks list');
}

/** The marks a model places on one photo, cleaned; `{ marks, by }`. Throws when the call fails.
 *  `size` is the decoded photo's: the stored one is what an imported course
 *  file said, and an arrow's tail measured on it would sit in the wrong place. */
async function placeMarks(buf, mime, row, size, lang, signal, wanted) {
    const answered = {};
    const prompt = AI_PROMPTS.photo_marks(row.subject, row.shows, lang);
    const text = await transcribeImageToText(buf, { prompt, mime, timeout: 90_000, signal, wanted, answered, seenOnly: 'listed', callId: 'photos.mark' });
    const list = markList(text);
    if (!readableMarks(list, { shows: row.shows })) throw new UnreadableReply('the reply held no mark in the form asked for');
    const { marks, ...held } = neededMarks({ marks: list, subject: parseObjectOrNull(text, 'marks')?.subject }, { shows: row.shows });
    return { marks: cleanMarks({ marks }, { ...held, width: size.width, height: size.height, subject: row.subject }), by: aiProvenance({ job: 'vision', answered }) };
}

/** Did a look read the number under the photo? One digit wrong of the four is still sight: a guess gets three right about once in 140. */
const readBack = (said, code) => {
    const digits = String(said ?? '').replace(/\D/g, '');
    return digits.length === code.length && [...digits].filter((d, i) => d === code[i]).length >= code.length - 1;
};

/** Which of `marks` the second look passes, as booleans in their order; `{ ok, by }`. Throws when the call fails.
 *  `code`: the number drawn under the photo; a look that does not read it back
 *  saw no picture (`BlindReply`). */
async function checkMarks(marked, row, marks, signal, wanted, { code = null, timeout = 90_000 } = {}) {
    const answered = {};
    const listed = marks.map((m, i) => ({ colour: MARK_COLOURS[i % MARK_COLOURS.length][1], shape: SHAPE_WORD[m.kind], label: m.label }));
    const prompt = AI_PROMPTS.photo_mark_check(row.subject, listed, { code: !!code });
    const text = await transcribeImageToText(marked, { prompt, mime: 'image/jpeg', timeout, signal, wanted, answered, seenOnly: code ? 'maybe' : 'listed', callId: 'photos.mark_check' });
    const list = markList(text);
    if (code && !readBack(parseObjectOrNull(text, 'marks')?.code, code)) throw new BlindReply('the reply did not read the number on the picture');
    const verdicts = new Map();
    for (const v of list) {
        const raw = v?.mark;
        const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
        // The first verdict on a mark stands; anything but a plain true is a no.
        if (Number.isInteger(n) && n >= 1 && n <= marks.length && !verdicts.has(n)) verdicts.set(n, v?.ok === true);
    }
    // Not one verdict on a mark it was shown (an empty list, the marks echoed
    // back without their numbers): an answer that cannot be read, not a no.
    if (marks.length && !verdicts.size) throw new UnreadableReply('the reply judged none of the marks');
    return { ok: marks.map((_, i) => verdicts.get(i + 1) === true), by: aiProvenance({ job: 'vision', answered }) };
}

/** What an endpoint that works answers to a request it will not take (its
 *  size, its type, its picture): the next photo may still pass. */
const REFUSED_PHOTO = new Set([400, 413, 415, 422]);

/**
 * Mark one stored photo: place, draw, check. Resolves `{ marks, refused, by }`
 * with the marks kept (possibly none) and how many the second look turned
 * down. When a look failed `marks` is null (the photo stays unmarked, for a
 * later run), and `down` says whether the model gave no answer at all, rather
 * than one that cannot be read or a refusal of this one photo.
 * A file that is no photo the looks are sent, too large to decode, or whose
 * bytes no decoder can draw, is marked with none at once, with no call: no
 * later run could do better.
 * `lang` is the course's language object (server/language.js). `live`, when
 * given, is asked before each look and again right before each request of it
 * leaves, after any probe and for each model a failure moves on to: once it
 * answers no (the photo's topic went to Recently deleted meanwhile), nothing
 * more is sent and the result is null.
 */
export async function markPhoto(row, { lang = null, signal, live = null } = {}) {
    let file;
    try { file = mediaStorage.readBuffer(row.hash); } catch { return null; }
    const none = { marks: [], refused: 0, by: { placed: null, checked: null } };
    const type = sniffMediaType(file);
    if (!type || !SHOWN_MIMES.has(type.mime) || !decodable(file)) return none;
    try {
        const img = await decoded(file);
        if (!img) return none;
        const { buf, mime } = await shownCopy(file, type.mime, img);
        if (live && !live()) return null;
        const placed = await placeMarks(buf, mime, row, img, lang, signal, live);
        if (!placed.marks.length) return { marks: [], refused: 0, by: { placed: parse(placed.by), checked: null } };
        const marked = await drawMarked(buf, placed.marks);
        if (live && !live()) return null;
        const check = await checkMarks(marked, row, placed.marks, signal, live);
        const kept = placed.marks.filter((_, i) => check.ok[i]);
        return { marks: kept, refused: placed.marks.length - kept.length, by: { placed: parse(placed.by), checked: parse(check.by) } };
    } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) throw err;
        if (err?.name === 'UnwantedError') return null;
        return { marks: null, down: !(err instanceof UnreadableReply || REFUSED_PHOTO.has(Number(err?.httpStatus ?? err?.status_code))) };
    }
}

/** True when an endpoint refused the call because it carried a picture, in its
 *  own words (ours say "vision" of any). A picture refused for its size or its
 *  format was refused by a model that sees. */
const tookNoPicture = (err) => {
    const said = String(err?.responseBody || '');
    return [400, 404, 415, 422, 500].includes(Number(err?.httpStatus))
        && /image|vision|multi-?modal|mmproj|picture/i.test(said)
        && !/exceed|too (?:large|big|many|small)|\bsizes?\b|\bdimensions?\b|(?<!request )\bformats?\b|decod|corrupt|download/i.test(said);
};

/**
 * Mark the parts a learner asked for on one photo: place, draw, check, as
 * `markPhoto` does, with nothing left out for being plain to see. `buf` is the
 * photo's file, `subject` what it shows ('' when nobody said). Resolves
 * `{ marks, missing, unsure, by }`: the marks to show, the parts the photo does not show and
 * those with no sure place (none given, or one the second look did not pass), by name. Models known to see are asked
 * first; only when there is none is one of unknown sight, and that one reads a
 * number back, also when it says the photo shows no such part. Or `{ problem }`: 'file' (no
 * photo a look can be sent), 'blind' (no model that sees pictures) or 'failed'
 * (no answer, or one that cannot be read). Never throws but for a stop.
 */
export async function markAsked({ buf: file, subject = '' }, parts, { signal } = {}) {
    const type = sniffMediaType(file);
    if (!type || !SHOWN_MIMES.has(type.mime) || !decodable(file)) return { problem: 'file' };
    try {
        const img = await decoded(file);
        if (!img) return { problem: 'file' };
        const { buf, mime } = await shownCopy(file, type.mime, img);
        const answered = {};
        const ask = (seenOnly) => transcribeImageToText(buf, { prompt: AI_PROMPTS.photo_mark_asked(subject, parts), mime, timeout: ASKED_LOOK_MS, signal, answered, seenOnly, callId: 'photos.mark_asked' });
        let code = null;
        const text = await ask('listed').catch((err) => {
            if (!err?.noSight) throw err;
            code = sightCode();
            return ask('maybe');
        });
        const list = markList(text);
        if (!readableAsked(list)) throw new UnreadableReply('the reply said of no part whether it was found');
        const { marks, missing, unsure } = askedMarks({ marks: list, subject: parseObjectOrNull(text, 'marks')?.subject }, parts, { width: img.width, height: img.height });
        const placed = parse(aiProvenance({ job: 'vision', answered }));
        if (!marks.length && !code) return { marks, missing, unsure, by: { placed, checked: null } };
        const check = await checkMarks(await drawMarked(buf, marks, { code }), { subject }, marks, signal, null, { code, timeout: ASKED_LOOK_MS });
        return {
            marks: marks.filter((_, i) => check.ok[i]), missing,
            unsure: [...unsure, ...marks.filter((_, i) => !check.ok[i]).map(m => m.label)],
            by: { placed, checked: parse(check.by) },
        };
    } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) throw err;
        return { problem: err instanceof BlindReply || err?.noSight || tookNoPicture(err) ? 'blind' : 'failed' };
    }
}

const parse = (s) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };
