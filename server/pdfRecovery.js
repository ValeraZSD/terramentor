// server/pdfRecovery.js — recover math/formulas that a PDF's text layer drops.
//
// Word/LaTeX-exported PDFs embed equations in subsetted fonts with NO ToUnicode
// CMap and a custom glyph encoding. pdf.js emits an EMPTY STRING for each math
// glyph, so "x(t) = 1 − t²" comes out as "( )". The mapping is not in the file, so
// the only way back is to re-read the RENDERED page.
//
// Strategy: vision-model transcription is primary (Markdown + LaTeX the app
// renders via KaTeX), tesseract OCR is the offline fallback, and the original text
// layer is the last resort. Detection is cheap and runs at upload
// (dropped-glyph-width ratio per page); the expensive re-read runs in the
// background on its OWN serial chain, like embeddings.js / feedGen.js, NEVER
// through the tasks FIFO, and yields to interactive model work before each call.

import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';

import db from './database.js';
import * as tasks from './tasks.js';
import vaultStorage from './vaultStorage.js';
import { PDF_LOAD_OPTIONS, boundedScale } from './pdfOptions.js';
import { dataPaths } from './paths.js';
import { makePrivateDir } from './privateFiles.js';
import { replaceDocumentText } from './documentText.js';
import { SPARSE_CHARS, adoptReadings, withReadings } from './pageReadings.js';
import { transcribeImageToText, visionAvailability, getAISettings } from './ai.js';
import { mayAskModel } from './modelPermission.js';
import { firstChoice } from './aiJobs.js';
import { detectWrittenLanguage } from './creationLanguage.js';

const require = createRequire(import.meta.url);

// Lazy pdf.js handle — the legacy build runs on the main thread in Node.
let _pdfjs = null;
async function getPdfjs() {
    if (!_pdfjs) _pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    return _pdfjs;
}

/** A folder of pdf.js's own files: the standard fonts, the Asian character
 *  maps, the JPEG 2000 and colour-profile decoders. In Node pdf.js reads them
 *  with fs from `folder + name`, so this is a path with forward slashes and a
 *  slash at its end, never a file:// address, which fs cannot open: the page
 *  is then drawn with whatever fonts the computer has, or none. */
function pdfjsAssetDir(sub) {
    try {
        const pkg = require.resolve('pdfjs-dist/package.json');
        return `${path.join(path.dirname(pkg), sub).split(path.sep).join('/')}/`;
    } catch { return undefined; }
}

// A page is "degraded" when this fraction of its positive-width glyph runs
// produced no character. Clean prose scores ~0; the affected exam pages score
// 0.13–0.57. 0.12 catches the math pages without tripping on ordinary text.
const DEGRADE_RATIO = 0.12;

// Assemble one page's text from its items, matching how the whole-doc extractor
// lays out lines (append run strings, break on hasEOL).
function pageItemsToText(items) {
    let out = '';
    for (const it of items) {
        out += it.str;
        if (it.hasEOL) out += '\n';
    }
    return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Open a stored PDF. `more`: extra pdf.js options (scannedPages.js bounds the
 *  pictures it only wants to know about). The caller destroys what it opened. */
export async function openPdf(buffer, more = {}) {
    const pdfjs = await getPdfjs();
    return pdfjs.getDocument({
        ...PDF_LOAD_OPTIONS,
        data: new Uint8Array(buffer),
        verbosity: 0,
        standardFontDataUrl: pdfjsAssetDir('standard_fonts'),
        cMapUrl: pdfjsAssetDir('cmaps'),
        cMapPacked: true,
        wasmUrl: pdfjsAssetDir('wasm'),
        iccUrl: pdfjsAssetDir('iccs'),
        ...more,
    }).promise;
}

// Parse a PDF once and report, per page, the text-layer text plus a degradation
// score. Returns { numPages, pages:[{page,text,emptyRatio,chars,degraded}],
// degradedPages:[1-based…], degraded }. Never throws for a readable PDF; a parse
// failure is surfaced so the caller can decline recovery (keeping the text layer).
export async function analyzePdfPages(buffer) {
    const doc = await openPdf(buffer);

    // Capture numPages BEFORE the loop — it's read again in the return below,
    // which executes after the `finally` has destroyed the proxy (reading a
    // destroyed pdf.js document is undefined behaviour).
    const numPages = doc.numPages;
    const pages = [];
    try {
        for (let p = 1; p <= numPages; p++) {
            const page = await doc.getPage(p);
            const tc = await page.getTextContent();
            let widthAll = 0, widthEmpty = 0, chars = 0;
            for (const it of tc.items) {
                if (it.width > 0) {
                    widthAll += it.width;
                    if (it.str.trim() === '') widthEmpty += it.width;
                }
                chars += it.str.replace(/\s/g, '').length;
            }
            const emptyRatio = widthAll > 0 ? widthEmpty / widthAll : 0;
            const degraded = widthAll > 0 && emptyRatio >= DEGRADE_RATIO;
            pages.push({
                page: p,
                text: pageItemsToText(tc.items),
                emptyRatio: Math.round(emptyRatio * 100) / 100,
                chars,
                degraded,
            });
            page.cleanup();
        }
    } finally {
        await doc.destroy();
    }

    const degradedPages = pages.filter(p => p.degraded).map(p => p.page);
    return { numPages, pages, degradedPages, degraded: degradedPages.length > 0 };
}

let _canvas = null;
async function getCanvasFactory() {
    if (!_canvas) _canvas = await import('@napi-rs/canvas');
    return _canvas;
}

/** Draw one page on white. `scaleFor` gives the scale from the page's own size
 *  in points; the drawing is bounded (pdfOptions.js) whatever it answers. */
export async function drawPage(doc, pageNum, scaleFor) {
    const { createCanvas } = await getCanvasFactory();
    const page = await doc.getPage(pageNum);
    try {
        // A page states its own size; the scale comes down until the bitmap
        // fits (pdfOptions.js), so a page declared metres wide is drawn smaller
        // rather than asking the canvas for gigabytes.
        const natural = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: boundedScale(natural.width, natural.height, scaleFor(natural)) });
        const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = 'white';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport, canvas }).promise;
        return canvas;
    } finally {
        page.cleanup();
    }
}

// Render one page to PNG bytes. scale 3 ≈ 216 DPI: enough for crisp small
// superscripts without ballooning the image the model/OCR has to read.
export async function renderPageToPng(doc, pageNum, scale = 3) {
    return (await drawPage(doc, pageNum, () => scale)).toBuffer('image/png');
}

// One shared worker, created on first use and torn down when recovery goes idle.
//
// The decompressed model is cached under the vault root from `server/paths.js`,
// never beside the source: a path built from `__dirname` ignores DATA_DIR and
// VAULT_ROOT, writes into an unwritable folder in a packaged install, and shares
// one cache between processes.
let _ocrWorker = null;
let _ocrIdleTimer = null;
let _ocrBusy = 0;
const OCR_DATA_DIR = path.join(dataPaths().vaultRoot, 'ocr-data');

/**
 * Where the OCR model cache lives, so `tenancy-gates.mjs` reads the value this
 * module actually uses.
 */
export const ocrDataDir = () => OCR_DATA_DIR;

/**
 * The English model, INSIDE the install (`@tesseract.js-data/eng`).
 *
 * Left unset, `langPath` defaults to `cdn.jsdelivr.net` and tesseract.js
 * downloads the model on first OCR: an outbound connection SECURITY.md does not
 * list, made by tesseract's own fetch rather than through `netSafety.js`, in the
 * mode labelled "Fully offline". There is deliberately NO CDN fallback; a
 * missing model is a broken install and says so.
 *
 * `createWorker('eng', 1, …)` is OEM.LSTM_ONLY, for which tesseract.js reads the
 * `4.0.0_best_int` folder. Keep the two in step if the oem argument changes.
 */
function ocrLangPath() {
    let pkgDir;
    try {
        pkgDir = path.dirname(require.resolve('@tesseract.js-data/eng/package.json'));
    } catch {
        throw new Error('OCR model package @tesseract.js-data/eng is not installed — run `npm install`.');
    }
    const dir = path.join(pkgDir, '4.0.0_best_int');
    if (!fs.existsSync(path.join(dir, 'eng.traineddata.gz'))) {
        throw new Error(`OCR model missing at ${dir} — run \`npm install\`. This app never downloads it.`);
    }
    return dir;
}

/** The one worker, as a promise: two readers starting together share it. */
function getOcrWorker() {
    if (!_ocrWorker) {
        const starting = (async () => {
            makePrivateDir(OCR_DATA_DIR); // inside the vault, so owner-only like it
            const { createWorker } = await import('tesseract.js');
            return createWorker('eng', 1, {
                langPath: ocrLangPath(),
                cachePath: OCR_DATA_DIR,
                logger: () => {},
            });
        })();
        _ocrWorker = starting;
        starting.catch(() => { if (_ocrWorker === starting) _ocrWorker = null; });
    }
    return _ocrWorker;
}

function scheduleOcrTeardown() {
    _ocrIdleTimer = setTimeout(async () => {
        const w = _ocrWorker;
        _ocrWorker = null;
        try { await (await w)?.terminate(); } catch { /* ignore */ }
    }, 60000);
}

/** What the English reader makes of a page, and how sure it is (0 to 100). */
export async function ocrPage(png) {
    // A worker ended in the middle of a page never answers for it, so the idle
    // clock runs only while no page is being read.
    clearTimeout(_ocrIdleTimer);
    _ocrBusy += 1;
    try {
        const worker = await getOcrWorker();
        const { data } = await worker.recognize(png);
        return { text: (data?.text || '').trim(), confidence: data?.confidence ?? 0 };
    } finally {
        _ocrBusy -= 1;
        if (!_ocrBusy) scheduleOcrTeardown();
    }
}

const RECOVERY_MODE_SETTING = 'pdf_math_recovery'; // 'auto' (default) | 'off'
function recoveryEnabled() {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(RECOVERY_MODE_SETTING);
    return (row?.value ?? 'auto') !== 'off';
}

// Whether to use a vision model for recovery. On an OpenAI-compatible endpoint
// there is no capability probe, and a text-only model often silently ignores an
// image and hallucinates a "transcription", worse than OCR and mislabelled
// 'vision'. So 'auto' trusts vision only when it can be VERIFIED (Ollama's
// capability list); otherwise OCR, unless the user sets 'always'. 'never' = OCR
// only.
const VISION_MODE_SETTING = 'pdf_recovery_vision'; // 'auto' (default) | 'always' | 'never'
// A dedicated vision model for recovery, so chat can stay on a text-only model.
// Empty = use the chat model.
const VISION_MODEL_SETTING = 'pdf_recovery_vision_model';
function getRecoveryVisionModel() {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(VISION_MODEL_SETTING);
    const configured = (row?.value || '').trim();
    return configured || getAISettings().model;
}

/** How a file's pages are read: 'auto', 'always' or 'never' with a model that sees. */
export function readingMode() {
    return db.prepare('SELECT value FROM settings WHERE key = ?').get(VISION_MODE_SETTING)?.value ?? 'auto';
}

/** The model that reads files when that job has no list of its own. */
export const readingModel = () => getRecoveryVisionModel() || null;

// Returns { use: 'yes'|'no', model }: the vision decision and the model to
// transcribe with. Capability is probed on the vision model, not chat.
async function decideVision() {
    const mode = readingMode();
    // The first choice of the job that reads files: its own model when the
    // learner gave that job one, else the recovery model on the connection in use.
    const head = firstChoice('files', { model: readingModel() });
    const model = head.model;
    // A page is the learner's: without their yes to the model it is read by OCR.
    if (!model || head.unavailable || mode === 'never' || !mayAskModel(head)) return { use: 'no', model };
    // 'always' = the user takes responsibility (they know their endpoint/model
    // serves images) — force it, don't second-guess the probe.
    if (mode === 'always') return { use: 'yes', model };
    // 'auto': only when VERIFIED. An OpenAI-compatible 'maybe' is unknowable,
    // so it falls back to OCR.
    const cap = await visionAvailability(model, head); // 'yes' | 'no' | 'maybe'
    return { use: cap === 'yes' ? 'yes' : 'no', model };
}

// Any non-recovery model task running or queued? Then the GPU/model belongs to
// the user's interactive work — wait before spending it on a background page.
function interactiveModelBusy() {
    try {
        return tasks.listTasks().some(t =>
            (t.status === 'running' || t.status === 'queued') && t.kind !== 'recover');
    } catch { return false; }
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// Yield to interactive work before a vision call: poll until the model is free
// (recovery isn't latency-sensitive), capped so a continuously-busy session can't
// stall a document forever.
async function waitForModelIdle(maxWaitMs = 5 * 60000) {
    const start = Date.now();
    while (interactiveModelBusy() && Date.now() - start < maxWaitMs) {
        await sleep(2000);
    }
}

let recoveryChain = Promise.resolve();

// Runs queued or running per file. `queueRecovery` runs one document at a time;
// `force` bypasses the settings gate and the "already recovered" guard (the
// manual re-run endpoint).
const onChain = new Map();

export function queueRecovery(documentId, { force = false } = {}) {
    if (!force && !recoveryEnabled()) return;
    const key = Number(documentId);
    onChain.set(key, (onChain.get(key) ?? 0) + 1);
    recoveryChain = recoveryChain
        .then(() => runRecovery(documentId, { force }))
        .catch(() => {})
        .finally(() => {
            const left = onChain.get(key) - 1;
            if (left > 0) onChain.set(key, left); else onChain.delete(key);
        });
}

// The queue is in memory, so a restart orphans any document left mid-flight
// (status 'running' or 'pending', nothing driving it). Called once at startup:
// interrupted 'running' rows reset to 'pending' and everything pending is
// re-queued. If recovery is off, the orphaned badges are cleared.
export function resumePendingRecovery() {
    let rows;
    try {
        if (!recoveryEnabled()) {
            db.prepare("UPDATE documents SET recovery_status = NULL WHERE recovery_status IN ('pending', 'running')").run();
            return;
        }
        // An interrupted 'running' is an un-started 'pending'.
        db.prepare("UPDATE documents SET recovery_status = 'pending' WHERE recovery_status = 'running'").run();
        // A file of a deleted course or topic waits, pending, for its Restore.
        rows = db.prepare("SELECT id FROM live_documents documents WHERE recovery_status = 'pending'").all();
    } catch { return; }
    if (!rows.length) return;
    console.log(`[recover] resuming ${rows.length} interrupted document(s) after restart`);
    for (const r of rows) queueRecovery(r.id);
}

/**
 * Queue the files a Restore brought back that were waiting for recovery
 * (routes/deleted.js). A file already queued or running is left to that run.
 */
export function resumeRestoredRecovery() {
    if (!recoveryEnabled()) return;
    const ids = db.prepare("SELECT id FROM live_documents documents WHERE recovery_status = 'pending'").pluck().all();
    for (const id of ids) if (!onChain.has(Number(id))) queueRecovery(id);
}

let liveDocStmt = null;
const isLiveDoc = (id) => !!(liveDocStmt ??= db.prepare('SELECT 1 FROM live_documents documents WHERE id = ?')).get(id);

async function runRecovery(documentId, { force }) {
    // Only a live file: one of a deleted course or topic stays pending.
    const doc = db.prepare(
        'SELECT id, title, file_type, file_hash, project_id, node_id, recovery_status FROM live_documents documents WHERE id = ?'
    ).get(documentId);
    if (!doc || doc.file_type !== 'pdf' || !doc.file_hash) return;
    if (!force && doc.recovery_status && doc.recovery_status !== 'pending') return;
    if (!force && !recoveryEnabled()) return;

    let buffer;
    try { buffer = vaultStorage.readBuffer(doc.file_hash); }
    catch { return; } // original blob gone — nothing to re-read

    // Analyse BEFORE touching status/TaskDock so a clean PDF (the common case)
    // recovers no math, spawns no visible task, and quietly records 'skipped'.
    let analysis;
    try {
        analysis = await analyzePdfPages(buffer);
    } catch (err) {
        // Deleted while it was analysed: it stays pending for its Restore.
        if (!isLiveDoc(documentId)) return;
        db.prepare('UPDATE documents SET recovery_status = ? WHERE id = ?').run('failed', documentId);
        console.warn(`[recover] analysis failed for "${doc.title}": ${err.message}`);
        return;
    }
    if (!analysis.degraded) {
        db.prepare('UPDATE documents SET recovery_status = ? WHERE id = ?').run('skipped', documentId);
        return;
    }

    db.prepare('UPDATE documents SET recovery_status = ? WHERE id = ?').run('running', documentId);

    // The TaskDock cancel button invokes this hook (tasks.cancelTask on an
    // external task); the page loop checks the flag between pages, so a long
    // vision recovery stops within one page.
    let cancelRequested = false;
    // The project's NAME and COLOUR, not only its id: the dock draws the colour,
    // and it is the only thing on a chip that says which course the work is for.
    const owner = doc.project_id
        ? db.prepare('SELECT name, color FROM live_projects projects WHERE id = ?').get(doc.project_id)
        : null;
    const handle = tasks.registerExternal({
        kind: 'recover',
        label: `Recovering math in "${doc.title}"`,
        labelKey: 'Recovering math in “{{title}}”',
        labelParams: { title: doc.title },
        origin: { surface: 'app', job: 'recover_pdf', projectId: doc.project_id, nodeId: doc.node_id },
        projectId: doc.project_id ?? null,
        projectName: owner?.name ?? null,
        projectColor: owner?.color ?? null,
        cancel: () => { cancelRequested = true; },
    });

    try {
        const renderDoc = await openPdf(buffer);

        // Decide vision use once (see decideVision).
        const { use: visionUse, model: visionModel } = await decideVision();
        let vision = visionUse; // 'yes' | 'no'

        const degradedSet = new Set(analysis.degradedPages);
        const perPageMethod = {};
        let recoveredCount = 0;
        const total = analysis.degradedPages.length;
        let done = 0;

        let cancelled = false;
        let deleted = false;
        try {
            for (const p of analysis.pages) {
                // cancelRequested is set by the TaskDock cancel hook. (The task's
                // status never reads 'cancelled' here — with a cancel hook,
                // cancelTask leaves settling to the owner, i.e. this function.)
                if (cancelRequested) { cancelled = true; break; }
                if (!degradedSet.has(p.page)) continue;
                // Its course or topic was deleted meanwhile: no further page goes out.
                if (!isLiveDoc(documentId)) { deleted = true; break; }

                done++;
                handle.update({ phase: 'recover', message: `Page ${p.page} of ${analysis.numPages}`, messageKey: 'Page {{page}} of {{total}}', params: { page: p.page, total: analysis.numPages }, percent: Math.round((done / total) * 100) });

                let recovered = '';
                let method = '';
                const png = await renderPageToPng(renderDoc, p.page);

                if (vision === 'yes') {
                    await waitForModelIdle();
                    // The wait can be minutes: check again before the page goes out.
                    if (!isLiveDoc(documentId)) { deleted = true; break; }
                    try {
                        recovered = await transcribeImageToText(png, { job: 'files', model: visionModel, callId: 'vision.pdf' });
                        if (recovered) method = 'vision';
                    } catch (err) {
                        // Per-page failure (e.g. a transient model error) — fall through
                        // to OCR for this page; a capable model stays enabled for the rest.
                        console.warn(`[recover] vision failed on "${doc.title}" p${p.page}: ${err.message}`);
                    }
                }

                // The app's own reader knows English only: over another
                // language it would put garbage in place of real words.
                if (!recovered && (detectWrittenLanguage(p.text) ?? 'en') === 'en') {
                    try {
                        recovered = (await ocrPage(png)).text;
                        if (recovered) method = 'ocr';
                    } catch (err) {
                        console.warn(`[recover] OCR failed on "${doc.title}" p${p.page}: ${err.message}`);
                    }
                }

                // Only substitute when the re-read beat the (near-empty) text layer.
                if (recovered && recovered.replace(/\s/g, '').length > p.chars) {
                    p.text = recovered;
                    perPageMethod[p.page] = method;
                    recoveredCount++;
                }
            }
        } finally {
            await renderDoc.destroy();
        }
        // Deleted while the last page was read: nothing is written to it.
        if (!deleted && !isLiveDoc(documentId)) deleted = true;

        if (deleted) {
            // Left as it was before this run, pending, for its Restore to resume.
            db.prepare("UPDATE documents SET recovery_status = 'pending' WHERE id = ?").run(documentId);
            handle.cancelled();
            // Restored while this run wound down: its Restore left the file to
            // this run, so queue it again.
            if (isLiveDoc(documentId)) queueRecovery(documentId);
            return;
        }

        if (cancelled && recoveredCount === 0) {
            // Cancelled before anything was gained — leave the document exactly as
            // it was (status cleared, not 'failed': the user stopped it, recovery
            // didn't fail) so a later re-run starts fresh.
            db.prepare('UPDATE documents SET recovery_status = NULL, recovery_meta = NULL WHERE id = ?').run(documentId);
            handle.cancelled();
            console.log(`[recover] "${doc.title}": cancelled before any page was recovered`);
            return;
        }

        if (recoveredCount === 0) {
            db.prepare('UPDATE documents SET recovery_status = ?, recovery_meta = ? WHERE id = ?')
                .run('failed', JSON.stringify({
                    degradedPages: analysis.degradedPages,
                    recovered: 0,
                    reason: vision === 'no' ? 'no-vision-or-ocr' : 'no-gain',
                }), documentId);
            handle.finish();
            return;
        }

        // Rebuild the full document text from the (now partly recovered) pages and
        // re-chunk + re-index so RAG sees the formulas.
        const methods = [...new Set(Object.values(perPageMethod))];
        const method = methods.length > 1 ? 'mixed' : (methods[0] || 'none');
        // Each page keeps the mark pdf-parse writes after it ("-- 5 of 325 --"):
        // it is how a chunk is placed on its pages (sourceMap.js pageSpans), and a
        // course built from this book teaches each topic from its own pages.
        // Pages read from their pictures (scannedPages.js) stay read, those read on another computer too.
        const before = /** @type {string} */ (db.prepare('SELECT content FROM live_documents documents WHERE id = ?').pluck().get(documentId));
        adoptReadings(doc.file_hash, before, analysis.pages.filter(p => (p.text || '').replace(/\s/g, '').length < SPARSE_CHARS).map(p => p.page));
        const fullText = withReadings(analysis.pages
            .map(p => `${p.text || ''}\n\n-- ${p.page} of ${analysis.numPages} --`)
            .join('\n\n').trim(), doc.file_hash);

        replaceDocumentText(documentId, fullText, () => {
            // Keep the real gains even on a cancelled run (the vision/OCR work is
            // done and the recovered pages are strictly better than the dropped-
            // glyph text layer), but record `cancelled` so the badge/meta don't
            // claim a clean full pass — some degraded pages may be un-re-read.
            db.prepare('UPDATE documents SET recovery_status = ?, recovery_meta = ? WHERE id = ?')
                .run('recovered', JSON.stringify({
                    method, recovered: recoveredCount, degradedPages: analysis.degradedPages, perPage: perPageMethod,
                    ...(cancelled ? { cancelled: true } : {}),
                    ...(methods.includes('vision') ? { visionModel } : {}),
                }), documentId);
        });

        if (cancelled) handle.cancelled(); else handle.finish();
        console.log(`[recover] "${doc.title}": recovered ${recoveredCount}/${total} page(s) via ${method}${cancelled ? ' (cancelled mid-run, partial)' : ''}`);
    } catch (err) {
        // Deleted during the run: pending for its Restore, like the path above.
        if (!isLiveDoc(documentId)) {
            db.prepare("UPDATE documents SET recovery_status = 'pending' WHERE id = ?").run(documentId);
            try { handle.cancelled(); } catch { /* ignore */ }
            return;
        }
        db.prepare('UPDATE documents SET recovery_status = ? WHERE id = ?').run('failed', documentId);
        try { handle.fail(err.message, err); } catch { /* ignore */ }
        console.warn(`[recover] "${doc.title}" failed: ${err.message}`);
    }
}
