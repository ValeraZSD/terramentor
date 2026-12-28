// server/scannedPages.js: find a PDF's pages that are pictures, and read them.
//
// Finding costs nothing and runs when a file arrives: only the pages whose own
// text is next to none are opened, and a large picture on one is noticed by its
// size, never decoded. Reading costs a model call a page, so it starts only when
// the learner presses the button that names the number of pages.
//
// A page is saved as soon as it is read (pageReadings.js), so a stop, a failure
// or a restart loses none, and the next run goes on with the rest. The file's
// rows get the text when the run ends. A page nobody could read is marked so and
// never filled with a guess.

import db from './database.js';
import * as tasks from './tasks.js';
import vaultStorage from './vaultStorage.js';
import { aiConcurrency, provedBlind, reasoningLoopDetected, runsNearby, transcribeImageToText, visionAvailability } from './ai.js';
import { chainFor } from './aiJobs.js';
import { endpointBody, errorBody, keyed } from './clientError.js';
import { detectWrittenLanguage } from './creationLanguage.js';
import { replaceDocumentText } from './documentText.js';
import { adoptReadings, foundPages, lookedAt, pageStates, saveReading, sparsePages, withReadings } from './pageReadings.js';
import { drawPage, ocrPage, openPdf, readingModel, readingMode, renderPageToPng } from './pdfRecovery.js';
import { buildSourceMap, mapOnText } from './sourceMap.js';
import { fileNamed } from './storedFiles.js';

/** A picture with this many pixels is a scan or a photo, not a logo. */
const PICTURE_PIXELS = 600_000;
/** Pages in a row that fail before a run gives up: the model is down, not the page. */
const FAILURES_IN_A_ROW = 2;
/** Pages the English reader may give up on in a row before the file is taken to be in another language. */
const FOREIGN_IN_A_ROW = 3;
/** The long side of a page as a model gets it: small print stays readable, and
 *  models that see scale a larger picture down anyway. */
const PAGE_SIDE = 2000;
const PAGE_PARALLEL = 3;
/** How long a page for a model nearby waits for other work on it, and the work that itself gives way. */
const GIVE_WAY_MS = 60_000;
const GIVES_WAY = ['scan', 'recover', 'bulk', 'feed', 'find_photos'];
/** The English reader's own certainty, below which its text is not kept: on
 *  scanned book pages it was 84 for prose, and 71 and 62 with formulas it got wrong. */
const OCR_SURE = 75;
/** From this many words on, a page the English reader is allowed to keep is known to be in English. */
const ENOUGH_WORDS = 8;

/** @typedef {{ kind: 'model' | 'ocr', model?: string | null, settings?: any, trusted?: boolean, paid?: boolean }} Reader
 *  `paid`: a page may go to a paid service, if only to a later model on the list. */
/** @typedef {{ error: string, messageKey?: string, params?: Record<string, unknown>, cause?: any }} Ending */
/** @typedef {{ pages: number[], done: number, started: boolean, stop: AbortController, leave: () => void }} Run */
/** @import { Reading } from './pageReadings.js' */

/** Whether a drawn page has anything on it. A scan of an empty sheet is not
 *  pure white, so what counts is ink: spots much darker than the sheet.
 *  @param {import('@napi-rs/canvas').Canvas} canvas */
function hasInk(canvas) {
    const { width, height } = canvas;
    const { data } = canvas.getContext('2d').getImageData(0, 0, width, height);
    const step = 4 * Math.max(1, Math.floor((width * height) / 250_000));
    const light = [];
    for (let i = 0; i < data.length; i += step) light.push(data[i] * 0.3 + data[i + 1] * 0.59 + data[i + 2] * 0.11);
    const sheet = [...light].sort((a, b) => a - b)[light.length >> 1];
    const ink = light.filter(v => Math.abs(v - sheet) > 60).length;
    return ink / light.length > 0.0002;
}

/** Whether a course that is not deleted, or the New course window, holds the file. @param {string} hash */
const inUse = (hash) => !!db.prepare('SELECT 1 FROM live_documents documents WHERE file_hash = ? UNION ALL SELECT 1 FROM staged_documents WHERE file_hash = ?').get(hash, hash);

/** hash -> the look at it, so two callers share one. @type {Map<string, Promise<void>>} */
const looks = new Map();

/**
 * Note which pages of a stored PDF are pictures without text. Never throws: a
 * file it cannot open is one this feature has nothing to say about.
 * @param {Uint8Array | null} buffer @param {string | null} hash @param {string | null} text
 */
export async function lookForScans(buffer, hash, text) {
    if (!hash) return;
    // Looked at before, but maybe through a course's text that another computer had read already.
    const known = new Set(pageNumbers(hash));
    if (lookedAt(hash) && sparsePages(text).every(p => known.has(p.page))) return;
    if (!looks.has(hash)) looks.set(hash, look(buffer, hash, text).finally(() => looks.delete(hash)));
    await looks.get(hash);
}

/** @param {string} hash */
const pageNumbers = (hash) => { const s = pageStates(hash); return s ? [...s.unread, ...s.read, ...s.blank, ...s.unreadable] : []; };

/** Pages still waiting here that a course's text has already, read on another computer. @param {string} hash */
function takeRead(hash) {
    const s = pageStates(hash);
    const open = s ? [...s.unread, ...s.unreadable] : [];
    if (!open.length || runs.has(hash)) return;
    // A file the assistant described may have that description before its first page's mark: not a reading.
    const texts = /** @type {{ content: string, described: number }[]} */ (db.prepare('SELECT content, generated_by IS NOT NULL AS described FROM live_documents documents WHERE file_hash = ?').all(hash));
    let taken = 0;
    for (const { content, described } of texts) taken += adoptReadings(hash, content, described ? open.filter(p => p > 1) : open);
    // Every other copy of the file, one waiting in the New course window too.
    if (taken) applyReadings(hash);
}

/** @param {any} buffer @param {string} hash @param {string | null} text */
async function look(buffer, hash, text) {
    /** @type {number[]} */
    const pages = [];
    const sparse = sparsePages(text);
    try {
        if (sparse.length) {
            // A picture over the bound is left out before it is decoded. The
            // strict document stops its list there, the other goes on, so two
            // lists of different length mean a large picture; pdf.js reports
            // it in no other way.
            const bounded = await openPdf(buffer, { maxImageSize: PICTURE_PIXELS });
            const strict = await openPdf(buffer, { maxImageSize: PICTURE_PIXELS, stopAtErrors: true });
            const drawn = async (/** @type {any} */ doc, /** @type {number} */ n) => {
                const page = await doc.getPage(n);
                const { length } = await page.getOperatorList().then((/** @type {any} */ l) => l.fnArray, () => []);
                page.cleanup();
                return length;
            };
            try {
                for (const { page: n, chars } of sparse) {
                    const all = await drawn(bounded, n);
                    const picture = all !== await drawn(strict, n);
                    // A title page has few words and a small emblem: that is all it says.
                    if (picture || (!chars && all && hasInk(await drawPage(bounded, n, () => 0.5)))) pages.push(n);
                    // The server answers others between pages.
                    await new Promise(resolve => setImmediate(resolve));
                }
            } finally {
                await Promise.all([bounded.destroy(), strict.destroy()]);
            }
        }
        foundPages(hash, pages);
        takeRead(hash);
    } catch (err) {
        console.warn(`[scans] could not look through a PDF: ${err.message}`);
    }
}

/**
 * A PDF that is in a course now, however it came: its scanned pages are found,
 * the file opened only if a page has next to no text, and what was read of them
 * before (in another course, or in a run a restart cut short) goes in its text.
 * @param {number} id
 */
export async function lookAtDocument(id) {
    const hash = /** @type {string | undefined} */ (db.prepare("SELECT file_hash FROM live_documents documents WHERE id = ? AND file_type = 'pdf' AND status = 'ready'").pluck().get(id));
    if (!hash) return;
    if (!lookedAt(hash)) {
        const text = /** @type {string | null} */ (db.prepare('SELECT content FROM live_documents documents WHERE id = ?').pluck().get(id));
        let buffer = null;
        try { buffer = sparsePages(text).length ? vaultStorage.readBuffer(hash) : null; } catch { return; }
        await lookForScans(buffer, hash, text);
    }
    if (pageStates(hash)?.read.length) applyReadings(hash);
}

/** Every PDF of the library, one after another: those stored before the app looked for scans too. */
export async function lookThroughLibrary() {
    const ids = /** @type {number[]} */ (db.prepare("SELECT id FROM live_documents documents WHERE file_type = 'pdf'").pluck().all());
    for (const id of ids) await lookAtDocument(id);
}

/**
 * What reads a page now: the first model on the list that may see pictures,
 * else the English reader inside the app. A list that cannot be had for another
 * reason than having no model (a removed connection, a spent limit) is thrown.
 * @returns {Promise<Reader>}
 */
export async function pageReader() {
    const mode = readingMode();
    if (mode !== 'never') {
        /** @type {any[]} */
        let chain = [];
        try { chain = chainFor('files', { model: readingModel(), quiet: true }); } catch (err) { if (!err?.noModel) throw err; }
        for (const s of chain) {
            if (!s.enabled || !s.model || (mode !== 'always' && provedBlind(s))) continue;
            if (mode === 'always' || await visionAvailability(s.model, s, { unknown: 'maybe' }) !== 'no') {
                return { kind: 'model', model: s.model, settings: s, trusted: mode === 'always', paid: !chain.every(runsNearby) };
            }
        }
    }
    return { kind: 'ocr' };
}

/** hash -> the run on it, waiting or reading. Kept until its text is in place. @type {Map<string, Run>} */
const runs = new Map();
/** hash -> why the last run ended early, for the line that offers to go on. @type {Map<string, Ending>} */
const endings = new Map();
/** "hash page" of each page whose call failed. @type {Set<string>} */
const failedPages = new Set();
let queue = Promise.resolve();

/** What a screen shows about one file; null when no page of it is a picture. @param {string} hash */
export function scanSummary(hash) {
    const s = pageStates(hash);
    if (!s) return null;
    const run = runs.get(hash);
    return {
        hash, pages: s.pages, read: s.read.length, blank: s.blank.length, unread: s.unread.length, unreadable: s.unreadable.length,
        ocrOnly: s.ocrOnly.length,
        running: run ? { waiting: !run.started, done: run.done, total: run.pages.length, stopping: run.stop.signal.aborted } : null,
        ending: run ? null : endings.get(hash) ?? null,
    };
}

/** The same with what would read the rest, for the button that starts it. @param {string} hash */
export async function scanStatus(hash) {
    takeRead(hash);
    const scan = scanSummary(hash);
    if (!scan) return null;
    let reader;
    try {
        const r = await pageReader();
        reader = { kind: r.kind, model: r.model ?? null, appOnly: readingMode() === 'never' };
    } catch (err) {
        reader = { kind: 'none', model: null, ...errorBody(err) };
    }
    return { ...scan, reader };
}

/**
 * Start reading. `again`: the pages no reader could read are tried once more.
 * Pressing twice is one run.
 * @param {string} hash @param {{ again?: boolean, title?: string, projectId?: number | null }} [options]
 */
export async function readScan(hash, { again = false, title = '', projectId = null } = {}) {
    if (runs.has(hash)) return;
    const reader = await pageReader();
    takeRead(hash);
    const states = pageStates(hash);
    if (!states || runs.has(hash)) return;
    const pages = [...states.unread, ...(again ? states.unreadable : reader.kind === 'model' ? states.ocrOnly : [])]
        // One that failed before goes last, so it never holds up the rest.
        .sort((a, b) => Number(failedPages.has(`${hash} ${a}`)) - Number(failedPages.has(`${hash} ${b}`)) || a - b);
    if (!pages.length) return;
    /** @type {Run} */
    const run = { pages, done: 0, started: false, stop: new AbortController(), leave: () => { } };
    runs.set(hash, run);
    endings.delete(hash);
    const owner = /** @type {{ name: string, color: string | null } | null | undefined} */ (projectId
        ? db.prepare('SELECT name, color FROM live_projects projects WHERE id = ?').get(projectId) : null);
    const handle = tasks.registerExternal(/** @type {any} */ ({
        kind: 'scan',
        label: `Reading scanned pages of "${title}"`,
        labelKey: 'Reading scanned pages of “{{title}}”',
        labelParams: { title },
        origin: { surface: projectId ? 'project' : 'projects', projectId },
        projectId, projectName: owner?.name ?? null, projectColor: owner?.color ?? null,
        cancel: () => stopReading(hash),
    }));
    // Stopped before its turn: over at once, not when the file before it is.
    run.leave = () => { runs.delete(hash); handle.cancelled(); };
    queue = queue.then(() => readInTurn(hash, run, reader, handle));
}

/** @param {string} hash @param {Run} run @param {Reader} reader @param {any} handle */
async function readInTurn(hash, run, reader, handle) {
    if (run.stop.signal.aborted) return;
    run.started = true;
    try {
        const ending = await readPages(hash, run, reader, handle);
        applyReadings(hash);
        if (run.stop.signal.aborted || !inUse(hash)) handle.cancelled();
        else if (ending) handle.fail(ending.error, ending.cause);
        else handle.finish();
        if (ending) endings.set(hash, { error: ending.error, messageKey: ending.messageKey, params: ending.params });
    } catch (err) {
        console.error('[scans]', err);
        endings.set(hash, errorBody(err));
        try { handle.fail(err.message, err); } catch { /* settled already */ }
    } finally {
        runs.delete(hash);
    }
}

/** @param {string} hash */
export function stopReading(hash) {
    const run = runs.get(hash);
    if (!run) return;
    run.stop.abort();
    if (!run.started) run.leave();
}

/** Resolves when no run is waiting or reading. */
export const readingSettled = () => queue;

/** Read a run's pages; answers why it ended early, or null.
 *  @param {string} hash @param {Run} run @param {Reader} reader @param {any} handle @returns {Promise<Ending | null>} */
async function readPages(hash, run, reader, handle) {
    const { signal } = run.stop;
    if (signal.aborted || !inUse(hash)) return null;
    const doc = await openPdf(vaultStorage.readBuffer(hash));
    const waiting = [...run.pages];
    /** @type {Ending | null} */
    let ending = null;
    let failed = 0;
    /** @type {any} */
    let lastError = null;
    let foreign = 0;
    const away = new Map();
    // A cloud page on its way is paid for, so a stop waits for it and keeps it.
    // One that only computers nearby can get is dropped: nothing is lost but its time.
    const nearby = reader.kind === 'model' && runsNearby(reader.settings);
    const parallel = reader.kind === 'model' ? Math.min(PAGE_PARALLEL, aiConcurrency(reader.settings)) : 1;
    const cut = reader.paid ? undefined : signal;
    // Nothing more leaves after a stop or once the file or its course is deleted, a second model's try included.
    const wanted = () => !signal.aborted && inUse(hash);
    const worker = async () => {
        while (waiting.length && !ending && wanted()) {
            if (nearby) await othersFirst(wanted);
            if (!wanted()) return;
            const page = /** @type {number} */ (waiting.shift());
            try {
                const reading = await readPage(doc, page, reader, cut, wanted, away);
                // A page that is paid for is kept while a deleted course can come back.
                if (!fileNamed(db, 'vault', hash)) return;
                saveReading(hash, page, reading);
                failed = 0;
                foreign = reading.state === 'unreadable' && reading.method === 'ocr' ? foreign + 1 : 0;
                if (foreign >= FOREIGN_IN_A_ROW) ending ??= notEnglish();
            } catch (err) {
                if (!wanted()) return;
                failed += 1;
                lastError = err;
                failedPages.add(`${hash} ${page}`);
                console.warn(`[scans] page ${page} was not read: ${err.message}`);
                if (err.noSight) ending ??= noSight(reader.model);
                else if (err.final || failed >= FAILURES_IN_A_ROW) ending ??= { ...whyStopped(err, reader.model), cause: err };
            }
            run.done += 1;
            handle.update({
                phase: 'recover', message: `Page ${run.done} of ${run.pages.length}`, messageKey: 'Page {{page}} of {{total}}',
                params: { page: run.done, total: run.pages.length }, percent: Math.round((run.done / run.pages.length) * 100),
            });
        }
    };
    try {
        await Promise.all(Array.from({ length: parallel }, worker));
    } finally {
        await doc.destroy();
    }
    // Pages that failed still wait, so the run did not end as asked.
    if (lastError && !ending && wanted()) ending = { ...whyStopped(lastError, reader.model), cause: lastError };
    return ending;
}

/** A model nearby answers one call at a time: a reply or a check the learner waits for goes first.
 *  @param {() => boolean} wanted */
async function othersFirst(wanted) {
    const until = Date.now() + GIVE_WAY_MS;
    while (tasks.interactiveActive(GIVES_WAY) && wanted() && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 500));
}

/** The model's own refusal in words, or that nothing answered at its address. */
const whyStopped = (/** @type {any} */ err, /** @type {string | null | undefined} */ model) => {
    // Ollama's client names the status differently.
    if (!err.httpStatus && err.status_code) err.httpStatus = err.status_code;
    return err.httpStatus || err.expose || err.final ? errorBody(err) : endpointBody(model ?? '', err);
};
const notEnglish = () => keyed('These pages are not in English, or not clear enough. Without a model that reads pictures, only clear English pages can be read.');
const noSight = (/** @type {string | null | undefined} */ model) => keyed('{{model}} could not read a test picture, so no page was sent to it. Choose a model that reads pictures.', { model });

/** Measured: a blurred page came back with 8 gaps in 150 words and wrong words between them;
 *  a good scan with ink spots has 2 in 200. */
const MANY_GAPS = 4, WORDS_PER_GAP = 20;
/** Finds words in scripts without spaces too. */
const WORDS = new Intl.Segmenter(undefined, { granularity: 'word' });

const PROMPT = 'You transcribe a scanned page. Write out everything on it as clean GitHub-flavoured Markdown, in reading order.\n'
    + 'Rules:\n'
    + '- Write in the language and script of the page. Never translate, correct or complete it.\n'
    + '- Put every mathematical expression in LaTeX: inline as $...$, displayed as $$...$$. Write tables as Markdown tables, and worked steps one under another. No HTML.\n'
    + '- Where a word or a line cannot be read, write [illegible] in place of that word only, and go on with the rest of the line. Never guess what it might say.\n'
    + '- Note a figure only as a short italic line, like *(figure: a leaf cut in half)*.\n'
    + '- If nothing on the page can be read, or it is so blurred that much of the text would be a guess, answer only [[unreadable]]. If the page is empty, answer only [[blank]].\n'
    + '- Output only the transcription: no preamble, no comment, no code fence around it.';

/** @param {any} doc @param {number} page @param {Reader} reader @param {AbortSignal | undefined} signal
 *  @param {() => boolean} wanted @param {Map<string, any>} away @returns {Promise<Reading>} */
async function readPage(doc, page, reader, signal, wanted, away) {
    if (reader.kind === 'ocr') {
        if (!hasInk(await drawPage(doc, page, () => 1))) return { state: 'blank' };
        const { text, confidence } = await ocrPage(await renderPageToPng(doc, page));
        const language = detectWrittenLanguage(text);
        const known = language ? language === 'en' : text.split(/\s+/).length < ENOUGH_WORDS;
        const kept = text && confidence >= OCR_SURE && known;
        return kept ? { state: 'read', text: cleanReading(text), method: 'ocr' } : { state: 'unreadable', method: 'ocr' };
    }
    const canvas = await drawPage(doc, page, (/** @type {any} */ { width, height }) => PAGE_SIDE / Math.max(width, height));
    if (!hasInk(canvas)) return { state: 'blank' };
    /** @type {{ model?: string }} */
    const answered = {};
    const said = await transcribeImageToText(canvas.toBuffer('image/jpeg', 85), {
        job: 'files', model: readingModel(), callId: 'vision.page', mime: 'image/jpeg', prompt: PROMPT, whole: true,
        seenOnly: reader.trusted ? false : 'proved', signal, answered, wanted, away,
    }).catch((err) => {
        // Going round in circles until the length limit, or declined: the page beat the model.
        if (err.cutShort || err.finishReason === 'content_filter') return '';
        throw err;
    });
    const by = { method: 'model', model: answered.model ?? reader.model };
    if (/^\W*\[\[blank\]\]\W*$/i.test(said)) return { state: 'blank', ...by };
    const text = cleanReading(said);
    const gaps = text.match(/\[illegible\]/gi)?.length ?? 0;
    const words = [...WORDS.segment(text.replace(/\[illegible\]/gi, ' '))].filter(s => s.isWordLike).length;
    // A page with gaps all over it was guessed at in between them.
    const guessed = gaps >= MANY_GAPS && words < gaps * WORDS_PER_GAP;
    if (!words || guessed || /\[\[unreadable\]\]/i.test(said) || reasoningLoopDetected(said)) return { state: 'unreadable', ...by };
    return { state: 'read', text, ...by };
}

/** A reading without a fence around all of it, and with no line of its own that
 *  looks like a page mark: topics find their pages by those. @param {string} text */
export const cleanReading = (text) => String(text || '')
    .replace(/^\s*```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/i, '$1')
    .replace(/^-- (\d+ of \d+) --$/gm, '$1')
    .trim();

/** Put what was read into every row that holds the file: a file waiting in the
 *  New course window, and each course's copy. @param {string} hash */
export function applyReadings(hash) {
    /** @type {any[]} */
    const waiting = db.prepare('SELECT id, content, source_map, original_filename FROM staged_documents WHERE file_hash = ?').all(hash);
    for (const row of waiting) {
        const text = withReadings(row.content, hash);
        if (text === row.content) continue;
        const old = JSON.parse(row.source_map || '{}');
        // Bookmarks are in the file, not in its text; any other outline is read
        // off the text, which now says more. The file's own title stays.
        const map = (old.method === 'bookmarks' && mapOnText(old, text, 'pdf'))
            || { ...buildSourceMap({ text, kind: 'pdf', filename: row.original_filename }), title: old.title, titleFrom: old.titleFrom };
        db.prepare('UPDATE staged_documents SET content = ?, source_map = ? WHERE id = ?').run(text, JSON.stringify(map), row.id);
    }
    // A deleted course's copy too: its Restore brings the text back with it.
    /** @type {any[]} */
    const copies = db.prepare('SELECT id, content FROM documents WHERE file_hash = ?').all(hash); /* with deleted */
    for (const { id, content } of copies) {
        const text = withReadings(content, hash);
        if (text !== content) replaceDocumentText(id, text);
    }
}
