#!/usr/bin/env node
// Scanned pages of a PDF (server/scannedPages.js): found for free, read only
// when asked, paid for once, and never filled with a guess.
// The model is a stub on loopback that counts what it is sent.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

const scratch = mkdtempSync(join(tmpdir(), 'scanned-pages-gates-'));
process.env.DB_PATH = join(scratch, 'scratch.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
for (const k of ['AI_PROVIDER', 'AI_BASE_URL', 'AI_MODEL', 'AI_API_KEY', 'OPENAI_API_KEY', 'AI_CONCURRENCY']) delete process.env[k];

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label} — ${JSON.stringify(extra)}`); }
};
const { createCanvas, GlobalFonts, loadImage, PDFDocument } = await import('@napi-rs/canvas');
GlobalFonts.registerFromPath(fileURLToPath(new URL('../node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf', import.meta.url)), 'Page');
const { DIGITS } = await import('../server/sightTest.js');

/** The model of every page the stub was sent, and of every sight test. */
const sent = { pages: [], tests: [] };
/** The answers to the next pages: a string, `{ status }`, `{ cut }`, or `{ meanwhile }` with or without a status or a text. */
let answers = [];
const server = createServer(async (req, res) => {
    const json = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.url.endsWith('/endpoints')) return req.url.includes('sees') ? json(200, { data: { architecture: { input_modalities: ['text', 'image'] } } }) : json(404, {});
    const parts = [];
    for await (const part of req) parts.push(part);
    if (!req.url.endsWith('/chat/completions')) return json(404, {}); // the search index
    const { model, messages } = JSON.parse(Buffer.concat(parts).toString());
    const [ask, picture] = messages[0].content;
    const reply = (content, finish_reason = 'stop') => json(200, { choices: [{ message: { content }, finish_reason }] });
    if (/number shown/.test(ask.text)) {
        sent.tests.push(model);
        if (model === 'away') return json(503, { error: { message: 'switched off' } });
        if (model === 'no-money') return json(400, { error: { message: 'Your credit balance is too low' } });
        return reply(model === 'bluffer' ? '11868' : await readDigits(picture.image_url.url));
    }
    sent.pages.push(model);
    const a = answers.shift() ?? 'Nothing planned';
    a.meanwhile?.();
    if (a.status) return json(a.status, { error: { message: 'the model is down' } });
    if (a.meanwhile && !a.text) return;
    return a.cut ? reply(a.cut, a.why ?? 'length') : reply(a.text ?? a);
});
/** The number in the sight test, read off its squares. */
async function readDigits(url) {
    const img = await loadImage(Buffer.from(url.split(',')[1], 'base64'));
    const ctx = createCanvas(img.width, img.height).getContext('2d');
    ctx.drawImage(img, 0, 0);
    const lit = (x, y) => (ctx.getImageData(x * 14 + 7, y * 14 + 7, 1, 1).data[0] < 128 ? '1' : '0');
    return [0, 1, 2, 3, 4].map(i => Object.keys(DIGITS).find(d => DIGITS[d].split(' ')
        .every((line, y) => [...line].every((on, x) => on === lit(2 + i * 7 + x, 3 + y))))).join('');
}
await new Promise(ok => server.listen(0, '127.0.0.1', ok));

const db = (await import('../server/database.js')).default;
const { cleanReading, lookThroughLibrary, pageReader, readScan, readingSettled, scanStatus, scanSummary, stopReading } = await import('../server/scannedPages.js');
const staged = await import('../server/stagedDocuments.js');
const jobs = await import('../server/aiJobs.js');
const tasks = await import('../server/tasks.js');
const { runsNearby } = await import('../server/ai.js');

/** A PDF of these pages: `{ text }` typed, `{ scan }` as a picture without text, `{}` empty. */
function pdf(pages) {
    const doc = new PDFDocument({ title: crypto.randomUUID() }); // each file a different one, so no reading is reused
    for (const { text, scan } of pages) {
        const ctx = doc.beginPage(595, 842);
        if (scan) ctx.drawImage(scan, 0, 0, 595, 842);
        ctx.font = '14px Page';
        text?.split('\n').forEach((line, i) => ctx.fillText(line, 60, 60 + i * 20));
        doc.endPage();
    }
    return doc.close();
}
function scanOf(text) {
    const scan = createCanvas(1190, 1684);
    const ctx = scan.getContext('2d');
    ctx.font = '28px Page';
    text.split('\n').forEach((line, i) => ctx.fillText(line, 120, 120 + i * 40));
    return { scan };
}
const english = scanOf('The heart is a pump that pushes blood\nthrough the body. It has four parts, and\neach of them has walls that are strong.\nBlood comes back to the heart from the\nlungs, where it takes up the oxygen.');
const dutch = scanOf('Het hart is een pomp die het bloed door\nhet lichaam duwt. Het heeft vier delen en\nelk van deze delen heeft een sterke wand.\nHet bloed komt terug naar het hart uit de\nlongen, waar het de zuurstof opneemt.');
const latin = scanOf('Gallia est omnis divisa in partes tres,\nquarum unam incolunt Belgae, aliam\nAquitani, tertiam qui ipsorum lingua\nCeltae, nostra Galli appellantur.');
const typed = { text: 'This page has a text layer of its own, with enough\nwords on it to be a page nobody has to read from a picture.' };

const stage = (pages) => staged.stageFile(Buffer.isBuffer(pages) ? pages : pdf(pages), 'scan.pdf');
const read = async ({ scan: { hash } }, options) => { await readScan(hash, options); await readingSettled(); return scanSummary(hash); };
const textOf = ({ id }) => db.prepare('SELECT content FROM staged_documents WHERE id = ?').get(id).content;
const set = (key, value) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
const base = `http://127.0.0.1:${server.address().port}/v1`;
for (const [key, value] of [['ai_provider', 'openai'], ['ai_openai_base_url', base], ['ai_enabled', 'true'], ['ai_openai_model', 'sees-main']]) set(key, value);

try {
    const bytes = pdf([typed, dutch, {}, english]);
    const one = await stage(bytes);
    check('two pictures wait; the typed and the empty page do not', one.scan?.unread === 2 && one.scan.pages === 2, one.scan);
    check('a PDF with text on every page has nothing to read, and no model was asked', (await stage([typed, typed])).scan === null && sent.pages.length + sent.tests.length === 0, sent);

    answers = ['```markdown\nHet hart\n-- 9 of 9 --\nis een pomp.\n```', 'The heart is a pump.'];
    const done = await read(one);
    check('both pages are read, one call each', done.read === 2 && sent.pages.length === 2 && done.running === null, { done, sent });
    check('a page\'s text stands before that page\'s mark, with no mark or fence of the model\'s',
        /-- 1 of 4 --\s+Het hart\n9 of 9\nis een pomp\.\s+-- 2 of 4 --\s+-- 3 of 4 --\s+The heart is a pump\.\s+-- 4 of 4 --/.test(textOf(one)), textOf(one));
    const again = await stage(bytes);
    check('the same file added again is read already, for nothing', again.scan.read === 2 && !again.noText && /is een pomp/.test(textOf(again)) && sent.pages.length === 2, again);

    const hard = await stage([dutch, dutch, dutch, dutch]);
    const projectId = db.prepare("INSERT INTO projects (name) VALUES ('Biology')").run().lastInsertRowid;
    const courseText = () => db.prepare('SELECT content FROM documents WHERE project_id = ?').get(projectId).content;
    answers = ['[[unreadable]]', 'The [illegible] of a [illegible] is [illegible] for the [illegible] of its length.', { cut: 'the the the' }, '[[blank]]'];
    const bad = await read(hard);
    check('a refusal, a page mostly guessed around its gaps and a cut answer are unreadable, an empty page is blank, and none became text',
        bad.unreadable === 3 && bad.blank === 1 && staged.textChars(textOf(hard)) === 0, bad);
    staged.claimStaged([hard.id], projectId);
    answers = ['Nu wel.', 'Nu wel.', 'Nu wel.'];
    const left = (await read(hard)).unreadable;
    check('they are tried again only when asked, and the course gets the text', left === 3 && (await read(hard, { again: true })).read === 3 && /Nu wel/.test(courseText()), courseText());
    db.prepare("UPDATE documents SET content = replace(content, 'Nu wel.', '') WHERE project_id = ?").run(projectId);
    await lookThroughLibrary();
    check('pages read before a restart cut the run short reach the course at the next start', (courseText().match(/Nu wel/g) ?? []).length === 3, courseText());

    console.log('\n--- stopped, failed, continued ---');
    const filtered = await stage([dutch, dutch, dutch]);
    answers = [{ cut: 'Half', why: 'content_filter' }, { cut: 'Half', why: 'content_filter' }, 'Drie.'];
    const declined = await read(filtered);
    check('pages the model declines are unreadable, and the run goes on', declined.unreadable === 2 && declined.read === 1, declined);
    const long = await stage([dutch, dutch, dutch]);
    const before = sent.pages.length;
    answers = ['Een.', { meanwhile: () => stopReading(long.scan.hash) }];
    const half = await read(long);
    check('a stop keeps the page that was read', half.read === 1 && half.unread === 2 && /Een\./.test(textOf(long)), half);
    answers = [{ status: 500 }, 'Drie.'];
    const rest = await read(long);
    check('going on sends only the rest, and one failed page does not end it', rest.read === 2 && rest.unread === 1 && sent.pages.length === before + 4, rest);
    const [first, second] = [await stage([dutch]), await stage([dutch])];
    answers = ['Een.'];
    await readScan(first.scan.hash);
    await readScan(second.scan.hash);
    const queued = scanSummary(second.scan.hash).running?.waiting;
    stopReading(second.scan.hash);
    check('a file waiting its turn says so, and stops at once', queued && !scanSummary(second.scan.hash).running && !!scanSummary(first.scan.hash).running, queued);
    await readingSettled();
    const down = await stage([dutch, dutch, dutch]);
    answers = [{ status: 500 }, { status: 500 }, 'never'];
    const gaveUp = await read(down);
    check('a model that is down ends the run after two pages and says why; every page still waits', gaveUp.unread === 3 && !!gaveUp.ending?.error && answers.length === 1, gaveUp);

    const single = await stage([dutch]);
    answers = [{ status: 500 }];
    const last = await read(single);
    check('a page that fails as the last one is not a finished run', last.unread === 1 && !!last.ending?.error, last);
    answers = ['細胞は生命の基本単位である。'.repeat(14) + '[illegible] '.repeat(4)];
    check('a Japanese page with four gaps is a page of many words', (await read(single)).read === 1, scanSummary(single.scan.hash));
    const shared = await stage([dutch, dutch]);
    const course = db.prepare("INSERT INTO projects (name) VALUES ('Deleted')").run().lastInsertRowid;
    staged.claimStaged([shared.id], course);
    answers = [{ text: 'Een.', meanwhile: () => db.prepare('UPDATE projects SET deleted_at = ? WHERE id = ?').run('2026-01-01T00:00:00.000Z', course) }, 'never'];
    const deleted = await read(shared);
    check('deleting the course stops the sending, keeps the paid page, and is no finished run',
        deleted.read === 1 && deleted.unread === 1 && answers.length === 1 && tasks.listTasks().at(-1).status === 'cancelled', [deleted, tasks.listTasks().at(-1)]);
    const twice = await stage([dutch, dutch, dutch, dutch]);
    answers = [{ status: 500 }, { status: 500 }];
    await read(twice);
    answers = ['Een.', 'Twee.', { status: 500 }, { status: 500 }];
    check('two pages that always fail do not hold up the rest', (await read(twice)).read === 2, scanSummary(twice.scan.hash));

    // Another computer read the pages: its text came here, its record of them did not.
    const synced = await stage([dutch, dutch]);
    const words = 'Het hart is een pomp die het bloed door het hele lichaam duwt.';
    answers = [words];
    await read(synced);
    staged.claimStaged([synced.id], projectId);
    db.prepare("UPDATE page_readings SET state = 'unread', text = NULL WHERE file_hash = ? AND page = 1").run(synced.scan.hash);
    check('a page a synced course has the text of is not read again', (await scanStatus(synced.scan.hash)).read === 2 && scanSummary(synced.scan.hash).unread === 0, scanSummary(synced.scan.hash));
    db.prepare("UPDATE page_readings SET state = 'unread', text = NULL WHERE file_hash = ? AND page = 1").run(synced.scan.hash);
    const copy = db.prepare("INSERT INTO documents (project_id, title, content, file_type, file_hash) SELECT project_id, title, '-- 1 of 2 --', 'pdf', file_hash FROM documents WHERE file_hash = ?").run(synced.scan.hash).lastInsertRowid;
    await scanStatus(synced.scan.hash);
    check('...and every other copy of the file gets the text', db.prepare('SELECT content FROM documents WHERE id = ?').pluck().get(copy).startsWith(words));
    const { adoptReadings, forgetReadings, withReadings } = await import('../server/pageReadings.js');
    forgetReadings('imported');
    adoptReadings('imported', `${words}\n\n-- 1 of 2 --\n\nNot this page: it has text of its own in the file.\n\n-- 2 of 2 --`, [1]);
    const imported = withReadings('-- 1 of 2 --\n\nThe text of the file itself.\n\n-- 2 of 2 --', 'imported');
    check('an imported course brings its reading of a scanned page, and of no other', imported.startsWith(words) && /file itself/.test(imported) && !/Not this/.test(imported), imported);

    console.log('\n--- which model reads ---');
    check('an Ollama cloud model costs money, so a stop waits for its page', runsNearby({ provider: 'ollama', model: 'qwen3-vl:8b' }) && !runsNearby({ provider: 'ollama', model: 'qwen3-vl:235b-cloud' }));
    const conn = db.prepare("INSERT INTO ai_connections (kind, base_url, model, created_at) VALUES ('custom', ?, 'sees-main', '2026-01-01')").run(base).lastInsertRowid;
    const reader = async () => (await pageReader()).model;
    jobs.setJobRoute('vision', [{ connectionId: conn, model: 'sees-photos' }]);
    check('reading files follows the model for pictures', await reader() === 'sees-photos', await reader());
    jobs.setJobRoute('files', [{ connectionId: conn, model: 'sees-files' }]);
    check('...until it has its own', await reader() === 'sees-files', await reader());
    jobs.setJobRoute('files', [{ connectionId: conn, model: 'sees-first' }, { connectionId: conn, model: 'sees-second' }]);
    const gone = await stage([dutch]);
    answers = [{ meanwhile: () => staged.discardStaged(gone.id), status: 500 }];
    await read(gone);
    check('a file removed during the reading goes to no second model', sent.pages.at(-1) === 'sees-first', sent.pages);
    for (const [where, first] of [['second', true], ['first', false]]) {
        const list = [{ connectionId: conn, model: 'sees-files' }, { connectionId: conn, model: 'away' }];
        jobs.setJobRoute('files', first ? list : list.reverse());
        answers = Array(6).fill('Een.');
        sent.tests.length = 0;
        const got = await read(await stage(Array(6).fill(dutch)));
        check(`a model that is switched off, ${where} in the list, does not stop the one that works and is asked once a run`, got.read === 6 && sent.tests.length === 1, [got, sent.tests]);
    }
    jobs.clearJobRoutes();
    set('ai_openai_model', 'bluffer');
    const count = sent.pages.length;
    const bluffed = await read(down);
    check('a model that does not see the test number is sent no page', sent.pages.length === count && bluffed.unread === 3 && /test picture/.test(bluffed.ending?.error), bluffed);
    check('...and is not chosen again: the English reader is what is left', (await pageReader()).kind === 'ocr', await pageReader());
    set('ai_openai_model', 'no-money');
    const broke = await read(down);
    check('an account without credit is not called a model without sight', !!broke.ending?.error && !/test picture/.test(broke.ending.error), broke.ending);
    set('ai_openai_model', 'quiet-eye');
    answers = ['Een.', 'Twee.', 'Drie.'];
    check('one that sees it is tested once and reads', (await read(down)).read === 3 && sent.tests.filter(m => m === 'quiet-eye').length === 1, sent.tests);

    console.log('\n--- no model: the English reader only ---');
    set('ai_enabled', 'false');
    const plain = await stage([english]);
    check('a clear English page is read inside the app', (await read(plain)).read === 1 && /pump that pushes blood/.test(textOf(plain)), textOf(plain));
    const foreign = await stage([dutch, latin, dutch, dutch]);
    const refused = await read(foreign);
    check('Dutch and Latin are not kept as English garbage, and it stops after three pages', refused.unreadable === 3 && refused.unread === 1
        && staged.textChars(textOf(foreign)) === 0 && /not in English/.test(refused.ending?.error), refused);
    set('ai_enabled', 'true');
    set('ai_openai_model', 'sees-main');
    answers = ['Een.', 'Twee.', 'Drie.', 'Vier.'];
    check('...and a model then gets all four', (await read(foreign)).read === 4, scanSummary(foreign.scan.hash));
    staged.discardStaged(foreign.id);
    check('a file that goes takes its readings with it', scanSummary(foreign.scan.hash) === null);
    check('a reading with marks inside a line comes through as it is', cleanReading('a -- 1 of 2 -- b\n\n$x^2$') === 'a -- 1 of 2 -- b\n\n$x^2$');
} catch (err) {
    fail++;
    console.log(`  FAIL  threw: ${err.stack}`);
} finally {
    server.closeAllConnections();
    server.close();
    db.close();
    try { rmSync(scratch, { recursive: true, force: true }); } catch { /* the runner clears it */ }
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
