#!/usr/bin/env node
// tools/source-passage-gates.mjs — a source opens at the words a sentence rests on.
//
// Run:  node tools/source-passage-gates.mjs
//
// A Sources line used to name a file and leave the reader to find the sentence
// in it. An answer and a lesson now keep, for each sentence a source supports,
// where the supporting words stand and the words (server/passageLinks.js), and
// the number after that sentence opens the text there. What must hold:
//
//   1. the words marked are the words that support the sentence, or none are:
//      a link to the wrong passage is worse than one that says it found none;
//   2. a document changed, read again or deleted since is said to be so, with
//      the words the answer was written from, never a mark on other words;
//   3. page, slide and minute are the ones the words stand on;
//   4. the numbers are not text: no code, formula, streamed or older answer
//      gains one, and a quotation of a lesson leaves them out;
//   5. an answer stored before all this is drawn exactly as it was.
//
// A scratch library, the real endpoint on loopback, the real components in
// jsdom. No model and no network.

import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

const scratch = mkdtempSync(join(tmpdir(), 'source-passage-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;
process.env.HOST = '127.0.0.1';
delete process.env.AUTH_ALLOW_OPEN_REMOTE;

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const section = (name) => console.log(`\n${name}`);

const B = new URL('../server/', import.meta.url).href;
const { default: db, DB_PATH } = await import(B + 'database.js');
if (!DB_PATH.startsWith(scratch)) { console.error(`refusing: the library is ${DB_PATH}, not the scratch one`); process.exit(2); }
const { createApp } = await import(B + 'app.js');
const { resolveCitations } = await import(B + 'citations.js');
const { findQuote, locateSupport, SUPPORT_MAX } = await import(B + 'citedPassages.js');
const { citationsFor, openPassage, readCitations } = await import(B + 'passageLinks.js');

// ---------------------------------------------------------------------------
section('which words of a source support a sentence');
const at = (text, cited) => { const r = locateSupport(text, cited); return r && text.slice(r.start, r.end); };
const LABEL = 'Metformin is not recommended below an eGFR of 45. It is contraindicated below an eGFR of 30.\nThe usual dose is 500 mg twice a day. In the study 15 mg was given once.';
check('copied words are found, and shown as the whole sentence they stand in',
    at(LABEL, { sentence: 'Stop it.', quote: 'contraindicated below an eGFR of 30' }) === 'It is contraindicated below an eGFR of 30.');
check('a line the page broke and a hyphen at its end do not hide them',
    at('Wash your hands be-\nfore and after\ntouching a patient.', { quote: 'before and after touching a patient' })?.startsWith('Wash'));
check('1.5 mg is not found in 15 mg', locateSupport(LABEL, { sentence: 'Give 1.5 mg.', quote: '1.5 mg was given once' })?.how !== 'quote');
check('with no copied words nothing is marked: a likely sentence is a guess',
    locateSupport(LABEL, { sentence: 'You take 500 mg of metformin twice a day as the usual dose.' }) === null);
check('words copied with one slip find their sentence', at('Metformin is negligibly bound to plasma proteins. Rest.', { quote: 'negligibly bound to serum proteins' }) === 'Metformin is negligibly bound to plasma proteins.');
const isClose = (text, quote) => locateSupport(text, { quote })?.close === true;
check('...as the closest one, not as the words: another word may say something else', isClose('Metformin is negligibly bound to plasma proteins. Rest.', 'negligibly bound to serum proteins')
    && isClose('It must not be given to people with severe kidney disease. Rest.', 'must be given to people with severe kidney disease')
    && isClose('The tablet is unsafe in severe kidney disease. Rest.', 'The tablet is safe in severe kidney disease'));
check('...while short words and a sign at the end are the words', !isClose('Leave it for 10 minutes. Rest.', '10 minutes') && at('Leave it for 10 minutes. Rest.', { quote: '10 minutes' }) === 'Leave it for 10 minutes.' && !isClose('The course teaches C++. Rest.', 'The course teaches C++'));
for (const [text, quote] of [['The plant made 1,000 units a day.', 'The plant made 1000 units a day'], ['It is a 2 \u00D7 3 factorial design.', 'a 2 x 3 factorial design'], ['Take [metformin](https://a.org/m) with a meal.', 'Take metformin with a meal'], ['It teaches **C++** well.', 'It teaches C++ well']])
    check(`the same words set another way are the words: ${text}`, locateSupport(`${text} Rest.`, { quote }) && !isClose(`${text} Rest.`, quote));
for (const [text, quote] of [['In 2 cases the dose is 2.5 mg.', 'the dose is 2'], ['It costs 1,000 euros for 1 year.', 'costs 1'], ['Of 10 plates each held 10\u00B2 cells.', 'each held 10 cells'], ['The course teaches C++.', 'The course teaches C+']])
    check(`part of a number or a sign is not the words: ${quote}`, locateSupport(`${text} Rest.`, { quote })?.close !== undefined || locateSupport(`${text} Rest.`, { quote }) === null);
// Each of these once opened the wrong words as the right ones.
for (const [name, text, quote] of [
    ['another dose', 'The maximum daily dose for children is 10 mg. Then rest.', 'maximum daily dose for adults is 40 mg'],
    ['another version', 'Version 2 of the tool does not support it.', 'Version 3 of the tool does support it'],
    ['< for >', 'If x < 5 the branch returns early.', 'If x > 5 the branch'],
    ['a lost minus', 'Cool it to -20 degrees for an hour.', 'to 20 degrees for an hour'],
    ['a lost minus before the first word quoted', 'Cool it to -20 degrees for an hour.', '20 degrees for an hour'],
    ['a limit in front of the words', 'The toxic level is > 20 mg per litre of blood.', '20 mg per litre of blood'],
    ['a limit the source does not set', 'The battery level is 20 percent or lower.', '> 20 percent or lower'],
    ['a lost limit', 'Keep the temperature > 20 degrees for an hour.', 'Keep the temperature 20 degrees for an hour'],
    ['another index', 'total = arr[0] + arr[1]', 'total = arr[2] + arr[3]'],
]) check(`${name} is not the passage`, locateSupport(text, { quote }) === null, at(text, { quote }) ?? '');
check('a minus is part of the words quoted', at('Cool it to -20 degrees for an hour.', { quote: '-20 degrees for an hour' }) === 'Cool it to -20 degrees for an hour.');
check('...and so is a limit, copied well or with a slip', ['> 20 mg per litre of blood', '> 20 mg per litre of the blood'].every(q => at('The toxic level is > 20 mg per litre of blood.', { quote: q }) === 'The toxic level is > 20 mg per litre of blood.'));
check('an arrow, a range and a unit written close are no sign', ['Dose -> 20 mg every single day.', 'Take 10-20 mg every single day.', 'Take 20mg every single day.'].every(t => findQuote(t, '20 mg every single day')));
check('a line too long to be evidence is none', locateSupport(`${'alpha beta '.repeat(200)}gamma delta.`, { quote: 'alpha gamma beta delta' }) === null);
check('two words are not the one word they spell', findQuote('The therapist can help patients recover.', 'The rapist can help patients recover') === null
    && findQuote('Wash be-\nfore you touch a patient, at 5mg.', 'Wash before you touch a patient, at 5 mg') !== null);
check('a quote never starts inside a word', findQuote('It is unsafe for children under three.', 'safe for children under three') === null);
check('one short side of an ellipsis does not choose the place',
    (() => { const t = `Speed limit rules apply. ${'x y z. '.repeat(200)}Asbestos causes cancer.`; const r = findQuote(t, 'it \u2026 asbestos causes cancer'); return r && t.slice(r.start, r.end) === 'Asbestos causes cancer'; })());
check('a number on the line above is not part of the words', findQuote('See section 3\n10 minutes of contact time', '10 minutes of contact time') !== null);
check('a footnote in the source does not hide the words', findQuote('The river[2] is long and wide.', 'The river is long and wide') !== null);
// Where one number ends and the next begins is what the source says.
for (const [text, quote] of [
    ['In stage 1, 5 mg of iron is given.', '15 mg of iron is given'],
    ['In stage 15 mg of iron is given.', '1, 5 mg of iron is given'],
    ['The dose for step 2\n500 mg of iron is given.', '2500 mg of iron is given'],
    ['In step 2 | 500 mg of iron is given.', '2500 mg of iron is given'],
    ['The daily dose is 10-20 mg of iron.', 'daily dose is 1020 mg of iron'],
    ['The mixing ratio is 1:5 by weight.', 'mixing ratio is 15 by weight'],
    ['The mixing ratio is 1:5 by weight.', 'mixing ratio is 1/5 by weight'],
    ['There are 10\u00B3 cells in the sample.', 'There are 103 cells in the sample'],
    ['There are 10\u00B3 cells in the sample.', 'There are 10 3 cells in the sample'],
    ['Drug X | Group 2 | 0 patients recovered', '20 patients recovered'],
    ['Drug X | Group 2 | 0 patients recovered\nDrug Y | Group 3 | 9 patients recovered', 'Group 20 patients recovered'],
]) check(`"${quote}" is never proof at "${text}"`, findQuote(text, quote) === null && (locateSupport(text, { quote }) ?? { close: true }).close === true, at(text, { quote }) ?? '');
for (const [text, quote] of [
    ['There are 10\u00B3 cells in the sample.', 'There are 10\u00B3 cells in the sample'],
    ['There are 10\u00B3 cells in the sample.', 'There are 10^3 cells in the sample'],
    ['Take 5\u201310 minutes at 10\u201320 degrees.', 'Take 5-10 minutes at 10-20 degrees'],
    ['Chlorine | 1000 | 10 | minutes of contact', 'Chlorine 1000 10 minutes of contact'],
    ['It holds 1 000 litres of water.', 'It holds 1000 litres of water'],
    ['It holds 1\u202F000 litres of water.', 'It holds 1 000 litres of water'],
    ['It holds 12 000 000 litres of water.', 'It holds 12000000 litres of water'],
    ['The dose for step 2\n500 mg of the drug is given.', 'dose for step 2 500 mg of the drug is given'],
    ['Paracetamol | 2 | 500 mg | daily', 'Paracetamol 2 500 mg daily'],
    ['In group 3  250 patients were treated.', 'In group 3 250 patients were treated'],
    ['See table 4[2] 120 people work there.', 'See table 4 120 people work there'],
    ['It holds 1\n000 litres of water.', 'It holds 1 000 litres of water'],
    ['It holds 10\u200B000 litres of water.', 'It holds 10000 litres of water'],
    ['It costs 12\u2019500 francs a year.', "It costs 12'500 francs a year"],
    ['It costs 12\u2019500 francs a year.', 'It costs 12500 francs a year'],
    ['The mixing ratio is 1\uFF1A5 by weight.', 'mixing ratio is 1:5 by weight'],
    ['Leave it for 5\uFF5E10 minutes.', 'Leave it for 5~10 minutes'],
    ['Add 1\u20442 cup of milk to it.', 'Add 1/2 cup of milk to it'],
    ['The angle is 30\u2032 15\u2033 to the north.', "The angle is 30' 15\" to the north"],
    ['There are 10\u00B3 cells in the sample.', 'There are 10^{3} cells in the sample'],
    ['[a] Store the medicine below 25 degrees.', '[a] Store the medicine below 25 degrees'],
    ['See [2] Smith and others for the method.', '[2] Smith and others for the method'],
    ['Built in 1999\n20 people work in it today.', 'Built in 1999 20 people work in it'],
    ['See table 4[2] 12 people work there.', 'See table 4 12 people work there'],
    ['Add 1\u00BD cups of flour to it.', 'Add 1\u00BD cups of flour to it'],
]) check(`"${quote}" is found`, findQuote(text, quote) !== null);
check('a letter in brackets the quote names is the source\'s too',
    locateSupport('Option [a] is safe for children.', { quote: 'Option [b] is safe for children' }) === null
    && locateSupport('The value grid[j] is read once.', { quote: 'value grid[i] is read once' }) === null
    && at('Option [b] is safe for children.', { quote: 'Option [b] is safe for children' }) !== null
    && at('The river[a] is long and wide.', { quote: 'The river is long and wide' }) !== null);
check('a sentence the source does not support marks nothing', locateSupport(LABEL, { sentence: 'Volcanoes form where plates pull apart.' }) === null);
check('words the source never said, and a sentence it does not support: nothing',
    locateSupport(LABEL, { sentence: 'Watch for sore legs.', quote: 'watch for tired legs' }) === null);
check('a sign the source has between the quoted words, and the quote left out, is another claim',
    locateSupport('The total is alpha + beta units.', { quote: 'The total is alpha beta units' }) === null
    && locateSupport('The dose is given twice + once at night.', { quote: 'The dose is given twice once at night' }) === null);
check('...a sign elsewhere in the sentence, and a footnote, are not',
    at('The total is alpha beta units, where x + y holds.', { quote: 'The total is alpha gamma beta units' }) !== null
    && at('The total is alpha [2] beta units.', { quote: 'The total is alpha gamma beta units' }) !== null);
check('...nor is a sign the quote kept, or the line under a heading',
    ['The fever is > 39 degrees for two days.', 'Store the vial at -20 degrees for two days.', 'The dose is < 39 units for two days.', 'The offset is alpha + -5 units for two days.']
        .every(t => at(t, { quote: t.replace('two days', 'two whole days') }) === t)
    && at('Dosage\n======\nAdults take two tablets daily with water.', { quote: 'Dosage Adults take two tablet daily with water' }) !== null);
check('...in a script written without spaces too', locateSupport('甲药片剂+乙药片剂每日一次服用。', { quote: '甲药片剂乙药片剂每日一次服用' }) === null);
check('a minus or a times sign between the words is part of them',
    [['The total is alpha \u2212 beta units.', 'The total is alpha beta units'], ['The area is alpha \u00D7 beta units.', 'The area is alpha beta units']].every(([t, q]) => locateSupport(t, { quote: q }) === null)
    && ['The total is alpha \u2212 beta units', 'The total is alpha - beta units'].every(q => at('The total is alpha \u2212 beta units.', { quote: q }) !== null)
    && at('Take 3 \u00D7 4 tablets every single day.', { quote: 'Take 3 x 4 tablets every single day' }) !== null
    && at('Keep it for 5\u201310 minutes in well-\nknown water - always.', { quote: 'Keep it for 5-10 minutes in well-known water, always' }) !== null);
check('...and a dash beside one is still a dash',
    ['At \u22125 \u00B0C the pipe froze - we waited', 'net force is F \u2212 mg - as derived'].every(q => findQuote(`So: ${q} above.`, q, null, { whole: true }) !== null));
check('"2x" is how "2\u00D7" is typed, and a letter x is none',
    at('Take the tablet 2\u00D7 daily with water.', { quote: 'Take the tablet 2x daily with water' }) !== null
    && at('The amplifier has a 10X gain overall.', { quote: 'The amplifier has a 10x gain overall' }) !== null
    && locateSupport('Take the tablet 2\u00D7 daily with water.', { quote: 'Take the tablet 2 daily with water' }) === null
    && at('We compute 5 \\* 3 for the area here.', { quote: 'We compute 5 * 3 for the area' }) !== null
    && at('Set the flag to 0x1F before reading.', { quote: 'Set the flag to 0x1F before reading' }) !== null);
check('the same numbers given to other subjects are another claim',
    locateSupport('Group A scored 30 and group B scored 12.', { quote: 'Group A scored 12 and group B scored 30' }) === null
    && at('Group A scored 12 of 40 and group B scored 30.', { quote: 'Group A scored 12 and the group B scored 30' }) !== null);
{
    const long = `${'x'.repeat(2100)} alpha beta\n\nGamma\n\nDelta\n\nEpsilon\n\nZeta`, r = locateSupport(long, { quote: 'alpha beta Gamma Delta' });
    check('the words around a quote never make it longer than what may be opened', r && r.end - r.start <= SUPPORT_MAX && long.slice(r.start, r.end).startsWith('alpha beta'), JSON.stringify(r));
}
const TABLE = 'Disinfection\n\nAgent\n\nContact time\n\nChlorine 1000 ppm\n\n10 minutes\n\nAlcohol 70%\n\n30 seconds';
check('a table cell is shown with its row, not alone',
    /Chlorine 1000 ppm[\s\S]*10 minutes/.test(at(TABLE, { sentence: 'Leave chlorine on for ten minutes.', quote: 'Chlorine 1000 ppm 10 minutes' }) ?? ''));
check('a script written without spaces', at('富士山は日本で最も高い山である。標高は三七七六メートル。', { quote: '日本で最も高い山' }) === '富士山は日本で最も高い山である。');

// ---------------------------------------------------------------------------
section('what is kept with an answer');
const addDoc = (title, content, { type = 'text', hash = null, url = null } = {}) => {
    const id = Number(db.prepare('INSERT INTO documents (title, original_filename, content, file_type, file_hash) VALUES (?, ?, ?, ?, ?)')
        .run(title, `${title}.txt`, content, type, hash).lastInsertRowid);
    if (url) db.prepare('INSERT INTO document_addresses (document_id, url) VALUES (?, ?)').run(id, url);
    return { id, uuid: db.prepare('SELECT uuid FROM documents WHERE id = ?').get(id).uuid, title, content };
};
const PDF = 'Hand hygiene saves lives. Rub for 20 seconds.\n-- 1 of 3 --\n\nAfter a needlestick, let the wound bleed and rinse it. Report it within one hour.\n-- 2 of 3 --\n\nThe last page.\n-- 3 of 3 --';
const pdf = addDoc('Ward handbook', PDF, { type: 'pdf', hash: 'a'.repeat(64) });
const label = addDoc('Metformin label', LABEL);
const deck = addDoc('Light reactions', '## Slide 1\n\nPhotosynthesis\n\n## Slide 2\n\nWater is split in photosystem II.\nNotes: say this slowly');
const video = addDoc('Caffeine', '# Caffeine\n\n[0:00] Coffee is popular.\n[2:15] Caffeine blocks adenosine receptors.\n[1:02:03] Thanks for watching.', { url: 'https://www.youtube.com/watch?v=abc123' });
const page = addDoc('Dikes', '# Dikes\n\nA dike keeps the water out of the land.', { url: 'https://example.org/dikes' });
const docs = [pdf, label, deck, video, page];
const itemOf = (d) => ({ title: d.title, documentId: d.id, from: 0, to: d.content.length, content: d.content });
const cite = (answer, items) => {
    const r = resolveCitations(answer, items.map((i, n) => ({ n: n + 1, title: i.title, url: i.url })), items.map(i => i.content));
    return { text: r.text, citations: citationsFor(r.marks, items) };
};
const wrong = cite('Stop below 30. [[src:1 "contraindicated below an eGFR of 30"]]', [itemOf(pdf), itemOf(label)]);
check('the right words under the wrong number name the source they stand in',
    wrong.citations[0]?.doc === label.uuid && wrong.text.endsWith('Sources: Metformin label'), JSON.stringify(wrong));
const kept = cite('Rinse it and report it within the hour. [[src:1 "Report it within one hour"]]', [itemOf(pdf)]).citations[0];
check('the place kept is where the words stand in the document', PDF.slice(kept.from, kept.to) === kept.text && kept.text === 'Report it within one hour.', JSON.stringify(kept));
const setTo = (d, content) => db.prepare('UPDATE documents SET content = ? WHERE id = ?').run(content, d.id);
const docText = (d) => db.prepare('SELECT content FROM documents WHERE id = ?').get(d.id).content;
{
    const ward = addDoc('Kidneys', 'Read this first.\n\nThe tablet is unsafe in severe kidney disease. Ask first.\n\nThe end.'), item = [itemOf(ward)];
    const [near] = cite('It is safe then. [[src:1 "The tablet is safe in severe kidney disease"]]', item).citations;
    const opened = openPassage(near);
    check('a sentence close to the quote is kept to be checked, not as the words', !near.text && near.said === 'It is safe then.' && opened.status === 'part'
        && opened.content.slice(opened.start, opened.start + near.to - near.from) === 'The tablet is unsafe in severe kidney disease.', JSON.stringify([near, opened]));
    const long = 'When the estimated filtration rate of the kidneys is very low, this medicine must not be given to the patient at all.';
    const rate = addDoc('Rate', `${long} Rest.`), [low] = cite('It is given. [[src:1 "when the estimated filtration rate is very low this medicine must be given"]]', [itemOf(rate)]).citations;
    db.prepare('UPDATE documents SET content = ? WHERE id = ?').run(`${long.replace('must not be given to the patient at all', 'may be given to the patient as usual')} Rest.`, rate.id);
    check('...and an edit at its end is a change', !low.text && openPassage(low).status === 'changed', JSON.stringify(low));
    const twice = 'Do not take the tablet with grapefruit juice.\n\nTake the tablet with grapefruit juice.', juice = addDoc('Juice', twice);
    const [second] = cite('Take it so. [[src:1 "Take each tablet with grapefruit juice"]]', [{ ...itemOf(juice), content: `[Page 1]\n${twice}`, from: 0, to: twice.length }]).citations;
    check('...and it is the sentence that was read, not the same words in another', second.from === twice.lastIndexOf('Take'), JSON.stringify(second));
    const pages = Array.from({ length: 12 }, (_, i) => (i < 11 ? `Page text number ${i + 1} is here.` : twice));
    const paged = addDoc('Pages', pages.map((t, i) => `${t}\n-- ${i + 1} of 12 --`).join('\n')), pagedText = docText(paged);
    const [far] = cite('Take it so. [[src:1 "Take each tablet with grapefruit juice"]]', [{ ...itemOf(paged), content: pages.map((t, i) => `[Page ${i + 1}]\n${t}`).join('\n\n'), from: 0, to: pagedText.length }]).citations;
    check('...also many pages on', far.from === pagedText.lastIndexOf('Take'), JSON.stringify(far));
    const lines = addDoc('Lines', `${long} Rest.`), [wrap] = cite('It is given. [[src:1 "when the estimated filtration rate is very low this medicine must be given"]]', [itemOf(lines)]).citations;
    db.prepare('UPDATE documents SET content = ? WHERE id = ?').run(`${long.replace('must not', 'must\nnot')} Rest.`, lines.id);
    check('...and other line breaks are no change', openPassage(wrap).status === 'part' && openPassage(wrap).start === 0, JSON.stringify(openPassage(wrap)));
    const [end] = cite('It is safe then. [[src:1 "The tablet is safe in severe kidney disease"]]', [itemOf(ward)]).citations;
    setTo(ward, docText(ward).replace('disease.', 'disease?'));
    check('...while another full stop is one', openPassage(end).status === 'changed', JSON.stringify(openPassage(end)));
    const airy = 'The tablet is     unsafe in severe\n-- 1 of 2 --\nkidney disease.';
    setTo(ward, `First.\n\n${airy} Another sentence.`);
    const moved = openPassage(end);
    check('...and laid out in another way it ends where it ends now', moved.status === 'part' && moved.content.slice(moved.start, moved.beginsTo) === airy, JSON.stringify(moved));
    const fuji = '富士山は日本で最も高い山ではない。', peak = addDoc('Fuji', `${fuji}標高は高い。`), [high] = cite('高い。 [[src:1 "富士山は日本で最も高い山である"]]', [itemOf(peak)]).citations;
    if (high?.begins) { setTo(peak, `序。${fuji.replace('最も', '最\nも')}標高は高い。`); check('...also in a script without spaces', openPassage(high).status === 'part' && openPassage(high).start === 2, JSON.stringify([high, openPassage(high)])); }
    else check('...also in a script without spaces', false, JSON.stringify(high));
    const again = (then, now, to = then.length) => { const d = addDoc('Laid out', then); setTo(d, now); const p = openPassage({ doc: d.uuid, from: 0, to, begins: then }); return p.status === 'part' ? p.content.slice(p.start, p.beginsTo ?? p.start + then.length) : p.status; };
    check('...a break beside its punctuation, and a word cut at a line\'s end, are layout too', again('这是苹果、「香蕉」和橙子的价格。', '这是苹果、\n「香蕉」和橙子的价格。') === '这是苹果、\n「香蕉」和橙子的价格。'
        && again('It eases inflam-\nmation fast.', 'So. It eases inflammation fast.') === 'It eases inflammation fast.' && again('It eases inflammation fast.', 'It eases inflam-\nmation fast.') === 'It eases inflam-\nmation fast.');
    // A passage is cut by length, so it may start or end inside a word.
    const joints = 'Ibuprofen lowers inflammation in joints when taken with food twice daily by adults. Then the patient must rest quietly for seven consecutive days afterwards. The end.';
    const cutOut = (first, last, quote) => {
        const d = addDoc('Joints', joints), from = joints.indexOf(first), to = joints.indexOf(last) + last.length;
        const [c] = citationsFor([{ n: 1, entry: 0, near: 'So.', sentence: 'So.', quote }], [{ title: d.title, documentId: d.id, from, to, content: joints.slice(from, to) }]);
        const p = openPassage(c);
        return p.status === 'part' ? p.content.slice(p.start, p.beginsTo ?? p.start + c.to - c.from) : `${p.status} ${JSON.stringify(c)}`;
    };
    const cuts = [cutOut('ammation', 'adults.', 'ammation in joints when taken with food twice daily by children'), cutOut('Then', 'after', 'Then the patient must rest quietly for seven consecutive weeks after'),
        cutOut('ammation', 'food twi', 'ammation in joints if taken with food twi'), cutOut('ammation', 'joints', 'nothing like it')];
    check('a part cut inside a word is kept from its whole words, and opens', cuts.join('|') === ['in joints when taken with food twice daily by adults.', 'Then the patient must rest quietly for seven consecutive days', 'in joints when taken with food', 'in joints'].join('|'), cuts.join(' | '));
    const bones = addDoc('Cut', 'He committed to it.');
    check('...and a part without one whole word keeps no place', citationsFor([{ n: 1, entry: 0, near: 'So.', sentence: 'So.', quote: '' }], [{ documentId: bones.id, from: 6, to: 12, content: 'mitted' }]).length === 0);
    const foundIn = (then, now, from, quote) => {
        const d = addDoc('Found', then), [c] = citationsFor([{ n: 1, entry: 0, near: 'So.', sentence: 'So.', quote }], [{ documentId: d.id, from, to: then.length, content: then.slice(from) }]);
        setTo(d, now);
        const p = openPassage(c);
        return p.status === 'found' ? p.content.slice(p.start, p.end) : p.status;
    };
    const taken = 'He is committed to resting for seven days.', dose = 'Give  20 mg to prevent cell damage.';
    check('...nor do words found in such a part start inside one', foundIn(taken, taken, 9, 'to resting for seven days') === 'to resting for seven days.', foundIn(taken, taken, 9, 'to resting for seven days'));
    const daily = '该药于2024年上市，成人每日最大剂量为10 mg。请遵医嘱。', half = '使用API接口，每日更新一次数据。';
    const spaceless = [foundIn(daily, daily, 4, '成人每日最大剂量为10 mg'), foundIn(half, half, 3, '每日更新一次数据')];
    check('...and without spaces only the cut number or word is left out, not the line', spaceless.join('|') === '年上市，成人每日最大剂量为10 mg。|接口，每日更新一次数据。', spaceless.join('|'));
    check('a decimal mark that gains a digit in front is a change', foundIn('Dose  .5 mg every single day.', 'Dose 1.5 mg every single day.', 6, '.5 mg every single day') === 'changed');
    check('a sign or a digit put in front of a found number is a change, though the words stand where they stood', [' -', ' 1'].every(x => foundIn(dose, dose.replace('  ', x), 6, '20 mg to prevent cell damage') === 'changed')
        && foundIn(dose, dose, 6, '20 mg to prevent cell damage') === '20 mg to prevent cell damage.');
    const rests = ['XRest. Rest. Rest.', 'XRest. Rest.\nRest.'].map(now => openPassage({ doc: addDoc('Rests', now).uuid, from: 6, to: 17, begins: 'Rest. Rest.' }));
    check('a copy that begins inside one that will not do is found', rests.every(p => p.status === 'part' && p.start === 7), JSON.stringify(rests.map(p => [p.status, p.start])));
    check('...but not a space that is lost or a hyphen that is a minus', again('Give 10 5 ml doses.', 'Give 105 ml doses.') === 'changed' && again('It is 5 below.', 'It is -5 below.') === 'changed');
    const slow = [['a '.repeat(999) + 'b', 'a '.repeat(250_000)], ['中'.repeat(1999) + '文', '中'.repeat(500_000)]].map(([b, text]) => openPassage({ doc: addDoc('Long', text).uuid, begins: b }).status);
    check('...and words that nearly stand in a long text are not found there', slow.join() === 'changed,changed', slow.join());
    check('...nor inside a longer number or word, or behind a minus', ['120 mg prevents\ncell damage.', '120 mg prevents cell damage.', 'It is -20 mg prevents cell damage.', '2.20 mg prevents cell damage.'].every(now => again('20 mg prevents cell damage.', now) === 'changed')
        && again('Take one unit', 'Do not Take one united') === 'changed' && again('Give 20', 'So. Give 200') === 'changed' && again('20 mg prevents cell damage.', 'So. 20 mg prevents\ncell damage.') === '20 mg prevents\ncell damage.');
    const wordy = 'mitted\n\nThe first characters of a part are kept to know it by later on.', cutHere = wordy.slice(0, 57);
    check('...while the start of a longer part may begin and end inside a word, moved or laid out again', [`So. Ad${wordy}`, `So. Ad${wordy.replace('\n\n', '\n')}`].every(now => again(cutHere, now, 900).startsWith('mitted\n')), JSON.stringify(cutHere));
    const grown = addDoc('Unit', 'Take one united');
    check('...and a sentence is not itself where a word has grown', openPassage({ doc: grown.uuid, from: 0, to: 13, begins: 'Take one unit' }).status === 'changed');
    check('...and a word cut at a line\'s end goes on after an indent or a page line', ['It eases inflam-\n            mation fast.', 'It eases inflam-\n-- 1 of 2 --\nmation fast.'].every(now => again('It eases inflammation fast.', now) === now));
    db.prepare('UPDATE documents SET content = ? WHERE id = ?').run('Another text by now.', ward.id);
    check('...and a file without it by now has changed', openPassage(near).status === 'changed');
    const [page] = citationsFor([{ n: 1, entry: 0, near: 'then', sentence: 'It is safe then.', quote: 'The tablet is safe in severe kidney disease' }], [{ url: 'https://a.org/p', content: 'The tablet is unsafe in severe kidney disease. Ask first.' }]);
    check('...nor is it what a web page said', !page.text && page.said === 'It is safe then.', JSON.stringify(page));
}
{
    const river = addDoc('River', 'The river floods the plain every spring[2]. Farmers wait.\n\nThe course teaches C++.');
    const got = cite('It floods. [[src:1 "floods the plain every spring"]]\n\nIt teaches it. [[src:1 "The course teaches C++"]]', [itemOf(river)]).citations;
    check('a footnote or a sign at the end is kept with its sentence', got.map(x => x.text).join('|') === 'The river floods the plain every spring[2].|The course teaches C++.'
        && got.every(x => river.content.slice(x.from, x.to) === x.text && openPassage(x).status === 'found'), JSON.stringify(got));
}
const lost = cite('Watch for sore legs. [[src:1 "watch for tired legs"]]', [itemOf(label)]).citations[0];
check('words that were not found keep the part the model read, and no words', lost && !('text' in lost) && lost.from === 0 && lost.to === LABEL.length, JSON.stringify(lost));
const twice = addDoc('Twice', `Rinse the wound with clean water.\n\n${'Other text. '.repeat(20)}\n\nKeep it dry for a day.`);
check('only the passage the model was given is searched', !('text' in cite('Rinse it. [[src:1 "Rinse the wound with clean water"]]', [{ ...itemOf(twice), from: 40, content: twice.content.slice(40) }]).citations[0]));
const unplaced = cite('Keep it dry. [[src:1 "Keep it dry for a day"]]', [{ title: 'Twice', documentId: twice.id, content: 'Other text. Keep it dry for a day.' }]);
check('a passage with no known place in its document keeps none', unplaced.citations.length === 0 && unplaced.text.endsWith('Sources: Twice'), JSON.stringify(unplaced));
{
    const say = 'Do use this medicine with food.', leaf = addDoc('Read again', say), item = itemOf(leaf);
    db.prepare('UPDATE documents SET content = ? WHERE id = ?').run('Do not use this medicine with food.', leaf.id);
    const [c0] = cite('So use it. [[src:1 "use this medicine with food"]]', [item]).citations;
    check('a document read again while the answer was written: the words the model read are kept', c0?.text === say, JSON.stringify(c0));
    const pre = 'Alpha beta gamma.', wide = addDoc('Laid out again', pre), was = itemOf(wide);
    db.prepare('UPDATE documents SET content = ? WHERE id = ?').run(`Alpha${' '.repeat(2100)}beta gamma.`, wide.id);
    const [c2] = cite('So. [[src:1 "Alpha beta gamma"]]', [{ ...was, to: 3000 }]).citations;
    check('...and they never grow past what may be opened', c2?.text === pre, JSON.stringify(c2)?.slice(0, 200));
    const stop = addDoc('Another stop', 'First. Take one tablet daily. Rest.'), daily = itemOf(stop);
    setTo(stop, 'First. Take one tablet daily! Rest.');
    const [c4] = cite('One a day. [[src:1 "Take one tablet daily"]]', [daily]).citations;
    check('...with the full stop it read', c4?.text === 'Take one tablet daily.' && c4.from === 7, JSON.stringify(c4));
    setTo(stop, 'First. Take one\ntablet daily. Rest.');
    const [c5] = cite('One a day. [[src:1 "Take one tablet daily"]]', [daily]).citations;
    check('...and other line breaks as the document has them', c5?.text === 'Take one\ntablet daily.', JSON.stringify(c5));
    const other = addDoc('Replaced', 'The first text about the river and its banks.'), then = itemOf(other);
    db.prepare('UPDATE documents SET content = ? WHERE id = ?').run('Another text about mountains, and nothing else.', other.id);
    const [c3] = cite('So. [[src:1 "words that are nowhere here"]]', [then]).citations;
    check('words not found in a text replaced meanwhile: its new text is not said to be what was read',
        c3.begins.startsWith('The first text') && openPassage(c3).status === 'changed', JSON.stringify(c3));
    const text = 'A dike  is an embankment that keeps   water from flooding low ground nearby, and more.', same = addDoc('Not changed', text), as = itemOf(same);
    const opens = ['[Page 1]\n' + text, text.replace(/ +/g, ' ')].map(content => openPassage(cite('So. [[src:1 "words that are nowhere here"]]', [{ ...as, content }]).citations[0]).status);
    check('...while a document that did not change is not said to, under its page number or spaced in another way', opens.join() === 'part,part', opens.join());
    const whole = 'Please use this medicine with food.', cut = addDoc('Read again, cut', whole);
    const part = { ...itemOf(cut), from: 7, content: whole.slice(7) };
    db.prepare('UPDATE documents SET content = ? WHERE id = ?').run('Do not use this medicine with food.', cut.id);
    const [c1] = cite('So use it. [[src:1 "use this medicine with food"]]', [part]).citations;
    check('...also when the passage began inside the sentence', c1?.text === whole.slice(7), JSON.stringify(c1));
}
{
    const items = [itemOf(pdf), itemOf(label)];
    const same = cite('The dose is 5 mg a day. [[src:1]]\n\nThe dose is 5 mg a day. [[src:2]]\n\nThe dose is 5 mg a day.', items);
    check('a sentence said twice from two sources: each mark knows its copy', same.citations.map(x => x.nth ?? 0).join() === '0,1', JSON.stringify(same.citations));
    const card = cite('```card\nback: The dose is 5 mg a day.\n```\n\nThe dose is 5 mg a day. [[src:1]]', items).citations;
    check('...a copy inside a card is not counted', card[0].near === 'The dose is 5 mg a day.' && !card[0].nth, JSON.stringify(card));
    const sides = cite('```compare\nWrong: Take it with food. [[src:1]]\nRight: Take it alone.\n```\n\nTake it with food.', items).citations;
    check('...and a mark inside one says so', sides[0].nth === -1, JSON.stringify(sides));
    const cards = cite(['```compare', 'Wrong: Swallow.', 'Right: Take it with food. [[src:1]]', '```', '', '```compare', 'Wrong: Wait.', 'Right: Take it with food. [[src:2]]', '```'].join('\n'), items).citations;
    check('...and which copy inside one it follows', cards.map(x => x.nth).join() === '-1,-2', JSON.stringify(cards));
    const drawn = cite('Look closely. [[photo:1|A knee]] The bone is long and thin. [[src:1]] [[photo:2]] [[src:2]]', items).citations;
    check('a photo marker is no part of the words before a mark', drawn.length === 2 && drawn.every(x => x.near === 'The bone is long and thin.' && !/photo/.test(x.said)), JSON.stringify(drawn));
}
{
    const { chunkStretch } = await import(B + 'lessonSources.js');
    const { chunkSpans } = await import(B + 'ai.js').catch(() => ({}));
    const a = `${'One sentence of ten words stands here for the test. '.repeat(60)}`, b = a.replace(/\. One/g, '  One');
    const again = addDoc('Cut again', a);
    const fill = (text) => { db.prepare('UPDATE documents SET content = ? WHERE id = ?').run(text, again.id); db.prepare('DELETE FROM document_chunks WHERE document_id = ?').run(again.id); chunkSpans(text).forEach((s, i) => db.prepare('INSERT INTO document_chunks (document_id, chunk_index, content) VALUES (?, ?, ?)').run(again.id, i, text.slice(s.start, s.end))); };
    fill(a); const first = chunkStretch(again.id, 1);
    fill(b); const then = chunkStretch(again.id, 1), want = chunkSpans(b)[1];
    check('a text read again at the same length is placed again', a.length === b.length && first && then?.from === want.start && then.to === want.end && first.from !== then.from, JSON.stringify([first, then, want]));
}
check('a citation of nothing offered is not kept', cite('So it is. [[src:9 "anything at all here"]]', [itemOf(pdf)]).citations.length === 0);
{
    const web = { near: 'So.', entry: 0, url: 'https://a.org/p' };
    const bad = [null, 'text', 7, {}, { ...kept, near: 5 }, { ...kept, entry: '0' }, { ...kept, entry: -1 }, { ...kept, text: { a: 1 } }, { ...kept, begins: [] }, { ...kept, said: 1 }, { ...kept, nth: 'x' }, { ...kept, from: null }, { ...kept, doc: undefined }, { ...kept, doc: '' }, { ...web, url: 'javascript:alert(1)' }, { ...web, url: 5 }];
    check('a record another copy of the library wrote wrongly is left out, and the good ones stay', JSON.stringify(readCitations([...bad, kept, lost, web])) === JSON.stringify([kept, lost, web]) && bad.every(b => readCitations([b]) === null), JSON.stringify(readCitations([...bad, kept, lost, web])));
}
{
    const { composeFeed, readLessonParts } = await import(B + 'feed.js');
    const course = Number(db.prepare("INSERT INTO projects (name) VALUES ('Wards')").run().lastInsertRowid);
    const topic = Number(db.prepare("INSERT INTO nodes (project_id, title, position, role) VALUES (?, 'Washing', 0, 'topic')").run(course).lastInsertRowid);
    db.prepare("INSERT INTO feed_items (node_id, kind, seq, content, status) VALUES (?, 'plan', 0, ?, 'ready')").run(topic, JSON.stringify({ parts: [{ title: 'One' }] }));
    const meta = JSON.stringify({ partIndex: 1, partCount: 1, citations: [null, { ...kept, near: 5 }, kept] });
    db.prepare("INSERT INTO feed_items (node_id, kind, seq, content, status, meta) VALUES (?, 'lesson', 1, 'Rinse it.', 'ready', ?)").run(topic, meta);
    db.prepare('DELETE FROM lessons WHERE node_id = ?').run(topic);
    db.prepare("INSERT INTO lessons (node_id, part_index, part_count, content, meta, created_at, read_at) VALUES (?, 1, 1, 'Rinse it.', ?, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')").run(topic, meta);
    const card = composeFeed({ nodeId: topic }).items.find(i => i.kind === 'lesson'), [again] = readLessonParts(topic, 2);
    const only = JSON.stringify([kept]);
    check('...so a lesson still opens, new or read before', card?.markdown === 'Rinse it.' && JSON.stringify(card.citations) === only && again?.markdown === 'Rinse it.' && JSON.stringify(again.citations) === only, JSON.stringify([card, again]));
}
check('a message with no citations, or a broken column, reads as none', [null, '', '[]', '{', '{"a":1}'].every(v => readCitations(v) === null));

// ---------------------------------------------------------------------------
section('the endpoint: found, part, changed, missing');
const server = createApp().listen(0, '127.0.0.1');
await new Promise(r => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/api`;
const open = async (body) => {
    const r = await fetch(`${base}/documents/passage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { http: r.status, ...(await r.json()) };
};
{
    const long = `The nurse writes the severe case down for the ward${', then for the next ward and the one after it'.repeat(9)}.`, ward = addDoc('Long sentence', `First.\n\n${long} Last.`);
    const [near] = cite('It is written down. [[src:1 "The nurse writes the mild case down for the ward, then for the next ward and the one after it"]]', [itemOf(ward)]).citations;
    const p = await open(near);
    check('a long sentence that is only close opens too', !near.text && near.begins === long && p.http === 200 && p.status === 'part' && p.content.startsWith(long, p.start), JSON.stringify([near, p]));
}
const words = (p) => p.content?.slice(p.start, p.end);
const setText = (d, text) => db.prepare('UPDATE documents SET content = ? WHERE id = ?').run(text, d.id);
const found = await open(kept);
check('found: the text comes back with the words at start to end', found.status === 'found' && words(found) === kept.text);
check('...on the page they stand on, with the file one press away', found.page === 2 && found.original === true, JSON.stringify({ page: found.page, original: found.original }));
const part = await open(lost);
check('part: no words are claimed', part.status === 'part' && part.start === part.end);
setText(label, `New.\n\n${LABEL}`);
const partMoved = await open(lost);
check('a part that moved opens where it stands now', partMoved.status === 'part' && partMoved.content.slice(partMoved.start).startsWith('Metformin is not'), JSON.stringify(partMoved));
setText(label, 'All of it was rewritten.');
check('a part that is gone is changed, never another part in its place', (await open(lost)).status === 'changed');
setText(label, LABEL);
const secs = async (d, text) => (await open({ doc: d.uuid, from: d.content.indexOf(text), text })).address;
const atMinute = await secs(video, 'Caffeine blocks adenosine receptors.');
check('a video opens at the minute the words are said', atMinute.seconds === 135 && new URL(atMinute.url).searchParams.get('t') === '135s' && new URL(atMinute.url).searchParams.get('v') === 'abc123', JSON.stringify(atMinute));
const atLine = await open({ doc: video.uuid, from: video.content.indexOf('[2:15]'), text: '[2:15] Caffeine blocks adenosine receptors.' });
check('...and where the words open a line, at that line\'s minute, not the one before', atLine.address?.seconds === 135, JSON.stringify(atLine.address));
check('...past the hour too',(await secs(video, 'Thanks for watching.')).seconds === 3723);
check('a web page has its address and no minute', JSON.stringify(await secs(page, 'A dike keeps the water')) === '{"url":"https://example.org/dikes","seconds":null}');
check('a file has no address', found.address === null);

setText(pdf, `A new first line.\n\n${PDF}`);
const moved = await open(kept);
check('words that moved are found where they stand now', moved.status === 'found' && words(moved) === kept.text && moved.start !== kept.from);
setText(pdf, PDF.replace('within one hour', 'within two hours'));
const changed = await open(kept);
check('changed: words no longer in the file are not marked on others', changed.status === 'changed' && changed.start === changed.end, JSON.stringify({ s: changed.status, w: words(changed) }));
setText(pdf, PDF);
{
    const rule = 'Do not exceed 4 g in a day.', text = `Adults\n\n${rule}\n\nChildren\n\n${rule}\n\nEnd.`;
    const both = addDoc('Leaflet', text), second = { doc: both.uuid, from: text.lastIndexOf(rule), text: rule };
    setText(both, `A new line.\n\n${text}`);
    const r = await open(second);
    check('words that stand twice and moved open at their own copy', r.status === 'found' && r.start === r.content.lastIndexOf(rule), JSON.stringify(r));
    const p = await open({ doc: both.uuid, from: second.from, text: '', begins: rule });
    check('...and so does a part that begins alike', p.status === 'part' && p.start === p.content.lastIndexOf(rule), JSON.stringify(p));
    const course = Number(db.prepare("INSERT INTO projects (name, made_from, created_at) VALUES ('Dikes', ?, '2026-03-01 10:00:00')").run(JSON.stringify({ kind: 'page', url: 'https://example.org/first' })).lastInsertRowid);
    const its = addDoc('First page', 'A dike keeps the water out.');
    db.prepare('UPDATE documents SET project_id = ?, created_at = ? WHERE id = ?').run(course, '2026-03-01 10:00:30', its.id);
    check('a course made from one page before addresses were kept: its document has that address', (await open({ doc: its.uuid, from: 0, text: 'A dike keeps the water' })).address?.url === 'https://example.org/first');
    db.prepare("UPDATE documents SET created_at = '2026-03-02 10:00:00' WHERE id = ?").run(its.id);
    check('...and a document added to it later does not', (await open({ doc: its.uuid, from: 0, text: 'A dike keeps the water' })).address === null);
}
const dose = addDoc('Doses', 'Adults\n\n5 mg twice a day.\n\nChildren: ask first.');
setText(dose, 'All adults\n\n15 mg twice a day.\n\nChildren: ask first.');
check('a dose changed from 5 to 15 mg is changed, never found inside the new number', (await open({ doc: dose.uuid, from: 8, text: '5 mg twice a day.' })).status === 'changed');
{
    // Kept words longer than a model's quote may be: a change past that length is a change.
    const head = 'a line of many words without any stop '.repeat(30), kept2 = `${head}ends well`;
    const run = addDoc('One line', `${head}ends badly now`);
    check('kept words are compared to their end', (await open({ doc: run.uuid, from: 0, text: kept2 })).status === 'changed');
    setText(run, `New. ${kept2}`);
    check('...and found whole where they moved', words(await open({ doc: run.uuid, from: 0, text: kept2 })) === kept2);
}
const long = 'Filler sentence for a long book. '.repeat(24_000);
const book = addDoc('Long book', `${long}The answer is on this line.\n${long}`);
const deep = await open({ doc: book.uuid, from: long.length, text: 'The answer is on this line.' });
check('a very long text comes as the part around its words, and says so', deep.status === 'found' && words(deep) === 'The answer is on this line.' && deep.cutBefore && deep.cutAfter && deep.content.length < 250_000, String(deep.content?.length));
check('missing: a document that is not here is an answer, not an error', (({ http, status }) => http === 200 && status === 'missing')(await open({ doc: 'no-such-document', from: 0, text: 'x' })));
check('a request that names no document is refused', (await open({ from: 0 })).http === 400 && (await open({ doc: pdf.uuid, from: -1 })).http === 400 && (await open({ doc: pdf.uuid, text: 'x'.repeat(2001) })).http === 400);

// ---------------------------------------------------------------------------
// The client half: the real components, their calls answered by the endpoint.
const { JSDOM } = require('jsdom');
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { pretendToBeVisual: true, url: 'http://localhost/' });
const { window } = dom;
for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Text', 'Event', 'MouseEvent', 'KeyboardEvent', 'FocusEvent',
    'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'DOMParser', 'XMLSerializer', 'localStorage', 'MutationObserver', 'history', 'location']) {
    try { globalThis[k] = window[k]; }
    catch { Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true }); }
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = (q) => ({ matches: q === '(pointer: fine)', media: q, addEventListener() { }, removeEventListener() { }, addListener() { }, removeListener() { } });
globalThis.matchMedia = window.matchMedia;
globalThis.ResizeObserver = window.ResizeObserver = class { observe() { } unobserve() { } disconnect() { } };
globalThis.IntersectionObserver = window.IntersectionObserver = class { observe() { } unobserve() { } disconnect() { } };
window.HTMLElement.prototype.scrollIntoView = function () { };
const consoleError = console.error;
console.error = (...a) => { if (!/not wrapped in act|inside a test was not wrapped/.test(String(a[0]))) consoleError(...a); };
globalThis.__api = {
    openPassage: (c) => open({ doc: c.doc, from: c.from ?? 0, to: c.to, text: c.text ?? '', begins: c.begins ?? '' }),
    documentOriginalUrl: (id) => `/api/documents/${id}/original`,
    citedDocuments: async (entries) => (await fetch(`${base}/documents/cited?${new URLSearchParams(entries.map(e => ['entry', e]))}`)).json(),
};

const cache = join(root, 'node_modules', '.cache');
mkdirSync(cache, { recursive: true });
const outfile = join(cache, `source-passage-${process.pid}.cjs`);
await require('esbuild').build({
    stdin: {
        contents: `
            import * as React from 'react';
            import '../src/i18n';
            import { createRoot } from 'react-dom/client';
            import Markdown from '../src/components/Markdown';
            import LessonCard from '../src/components/feed/LessonCard';
            import { placeCiteMarks, pieceCitations } from '../src/utils/citeMarks';
            import * as passage from '../src/utils/passageText';
            import * as selection from '../src/utils/lessonSelection';
            import * as reach from '../src/utils/serverReach';
            globalThis.__m = { placeCiteMarks, pieceCitations, ...passage, selection, reach };
            globalThis.__act = React.act;
            globalThis.__mount = (props, Drawn = props.card ? LessonCard : Markdown) => {
                const host = document.createElement('div');
                document.getElementById('root').appendChild(host);
                const r = createRoot(host);
                React.act(() => { r.render(React.createElement(Drawn, props)); });
                return { host, unmount: () => { React.act(() => r.unmount()); host.remove(); } };
            };
        `,
        resolveDir: here, loader: 'tsx',
    },
    bundle: true, format: 'cjs', platform: 'browser', jsx: 'automatic', outfile, logLevel: 'error',
    define: { 'process.env.NODE_ENV': '"development"', 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true' },
    loader: { '.css': 'empty', '.woff': 'empty', '.woff2': 'empty', '.ttf': 'empty', '.svg': 'dataurl' },
    external: ['vega-embed', 'vega', 'vega-lite', 'mermaid', 'p5', 'smiles-drawer', '@observablehq/plot'],
    plugins: [{
        name: 'stubs',
        setup(b) {
            b.onResolve({ filter: /\/api$/ }, () => ({ path: 'api-stub', namespace: 'stub' }));
            b.onLoad({ filter: /^api-stub$/, namespace: 'stub' }, () => ({
                contents: 'export const api = new Proxy({}, { get: (_, k) => globalThis.__api[k] || (async () => ({})) }); export const setSignedOutHandler = () => {}; export const newAttemptId = () => "0123456789abcdef"; export const EVIDENCE_CHANGED = "evidence-changed";',
                loader: 'js',
            }));
            b.onResolve({ filter: /^\.\/(visuals\/VisualBlock|drills\/DrillLauncher)$/ }, () => ({ path: 'blocks', namespace: 'stub' }));
            b.onLoad({ filter: /^blocks$/, namespace: 'stub' }, () => ({ contents: 'export default function Block(){return null;} export function DrillLauncher(){return null;}', loader: 'js' }));
        },
    }],
});
process.on('exit', () => { try { rmSync(outfile, { force: true }); } catch { /* still loaded */ } });
require(outfile);
const { placeCiteMarks, pieceCitations, layOutPassage, atWords } = globalThis.__m;
const act = globalThis.__act, mount = globalThis.__mount;

section('where the numbers stand');
// The private characters as [n], n the citation's place in the list.
const shown = (text, list) => placeCiteMarks(text, list).replace(/[\u{10F000}-\u{10F0FF}]/gu, c => `[${c.codePointAt(0) - 0x10F000}]`);
const c = (near, entry = 0) => ({ near, entry, doc: 'x', from: 0, to: 1 });
check('after the sentence and its full stop', shown('It is so. And more.', [c('It is so')]) === 'It is so.[0] And more.');
check('inside closing bold, so the bold still closes', shown('**It is so.** And more.', [c('**It is so.**')]) === '**It is so.[0]** And more.');
check('the same words twice: each gets its own', shown('Take 5 mg daily. No. Take 5 mg daily.', [c('Take 5 mg daily.'), { ...c('Take 5 mg daily.'), nth: 1 }]) === 'Take 5 mg daily.[0] No. Take 5 mg daily.[1]');
check('two sources of one sentence stand together', shown('Take 5 mg daily.', [c('Take 5 mg daily.', 0), c('Take 5 mg daily.', 1)]) === 'Take 5 mg daily.[0][1]');
{
    const dose = 'The dose is 5 mg.', list = [c(dose, 0), { ...c(dose, 1), nth: 1 }];
    check('the same words from two sources: each number after its own', shown(`${dose}\n\n${dose}`, list) === `${dose}[0]\n\n${dose}[1]`);
    check('...also where a photo stands between them', shown(dose, pieceCitations(list, '', dose)) === `${dose}[0]` && shown(dose, pieceCitations(list, dose, dose)) === `${dose}[1]`);
    check('two passages of one source under one sentence: one number', shown(dose, [c(dose, 0), { ...c(dose, 0), text: 'x' }]) === `${dose}[1]`);
    check('...the same list for the same piece', pieceCitations(list, dose, dose) === pieceCitations(list, dose, dose));
}
check('words only in a code block get none', shown('```\nlet x = 1 here\n```\nText.', [c('let x = 1 here')]) === '```\nlet x = 1 here\n```\nText.');
check('words not in this text get none', shown('Edited since.', [c('It was so.')]) === 'Edited since.');
for (const [name, text, near, want] of [
    ['a block of code', '```\ncode\n```\n\nNext.', 'code\n```', '```\ncode\n```\n\n[0]\n\n\nNext.'],
    ['a formula', '$$\nE = mc^2\n$$\n\nNext.', 'E = mc^2\n$$', '$$\nE = mc^2\n$$\n\n[0]\n\n\nNext.'],
    ['a rule', 'One.\n\n---\n\nNext.', 'One.\n\n---', 'One.\n\n---\n\n[0]\n\n\nNext.'],
    ['a table row', '| a | b |\n|---|---|\n| one | two |', '| one | two |', '| a | b |\n|---|---|\n| one | two [0]|'],
]) check(`after ${name} the number breaks nothing`, shown(text, [{ near, entry: 0 }]) === want, JSON.stringify(shown(text, [{ near, entry: 0 }])));
check('a text without citations is returned as it was', placeCiteMarks('It is so.', null) === 'It is so.');

section('the text as it is read');
const laid = (d, text) => { const i = d.content.indexOf(text); return layOutPassage(d.content, i, i + text.length); };
const markedOf = (l) => l.blocks.flatMap(b => (b.runs ?? []).filter(r => r.marked).map(r => r.text)).join('');
const onPage = laid(pdf, 'Report it within one hour.');
check('a PDF: page names in place of its marks, the words on the right one', onPage.unit === 'page' && onPage.n === 2 && markedOf(onPage) === 'Report it within one hour.' && !JSON.stringify(onPage.blocks).includes('-- 2 of 3 --'), JSON.stringify(onPage));
const onSlide = laid(deck, 'Water is split in photosystem II.');
check('a deck: slide 2', onSlide.unit === 'slide' && onSlide.n === 2 && markedOf(onSlide) === 'Water is split in photosystem II.' && !JSON.stringify(onSlide.blocks).includes('##'));
const said = laid(video, 'Caffeine blocks adenosine receptors.');
check('a video: the line has its time beside it', said.blocks.some(b => b.time === '2:15' && b.runs.some(r => r.marked)));
const wrapped = 'The usual starting dose of the medicine is five\nhundred milligrams, taken twice a day with meals.\n-- 1 of 1 --';
const re = layOutPassage(wrapped, wrapped.indexOf('five'), wrapped.indexOf(', taken'));
check('a PDF\'s line breaks are read as spaces, the mark still on its words', markedOf(re) === 'five hundred milligrams' && re.blocks.some(b => b.runs?.map(r => r.text).join('').includes('five hundred milligrams, taken twice')));
const tableOf = (text, words) => { const i = text.indexOf(words); return layOutPassage(text, i, i + words.length).blocks; };
const cellsIn = (b) => b.rows.map(r => r.map(c => c.map(x => (x.marked ? `*${x.text}*` : x.text)).join('')).join(';')).join('/');
const kinds = (bs) => bs.map(b => b.kind).join();
{
    const w = tableOf('Rules.\n\nAgent | Strength | Time\n\nChlorine | 1,000 ppm | 10 minutes\n\nAlcohol | 70 percent | 1 minute\n\nAfter it.', 'Chlorine | 1,000 ppm | 10 minutes');
    check('a Word table is a table, its first row the headings, the row marked cell by cell', kinds(w) === 'text,table,text' && w[1].head && cellsIn(w[1]) === 'Agent;Strength;Time/*Chlorine*;*1,000 ppm*;*10 minutes*/Alcohol;70 percent;1 minute', JSON.stringify(w));
    const s = tableOf('## Sheet: Doses\nDrug | Dose | Note\nA | 5 mg\n | 7 mg | night', '7 mg');
    check('a sheet: a short row ends where it ends, an empty first cell stays, only the words marked', kinds(s) === 'heading,table' && cellsIn(s[1]) === 'Drug;Dose;Note/A;5 mg/;*7 mg*;night', JSON.stringify(s));
    const m = tableOf('Before.\n| a | b |\n|---|:-:|\n| one | two |\n| | four |\nAfter.', 'two');
    check('a markdown table: no bars, no rule, its headings', kinds(m) === 'text,table,text' && m[1].head && cellsIn(m[1]) === 'a;b/one;*two*/;four', JSON.stringify(m));
    check('names beside values have no headings', tableOf('Name | Ann\nWard | North\nBed | 12', 'Ann')[0].head === false);
    check('a table whose top is cut off has no headings', tableOf('Chlorine | 10 minutes\nAlcohol | 1 minute\nPeroxide | 15 minutes', 'Alcohol')[0].head === false);
    for (const [name, text] of [['one line with a bar', 'Choose yes | no here.\n\nThen go on.'], ['a formula in two lines', 'So P(A | B) is high\nand P(B | A) is low.'],
        ['piped code', '```\nThis is a.txt | sort\ncat b.txt | sort\n```'], ['a transcript', '[0:01] this | that\n[0:05] here | there'],
        ['a list of types', 'type This = B | C;\ntype D = E | F;'], ['a rule with absolute values', '|this + y| <= |this| + |y|\n|x - y| >= |x| - |y|'], ['indented code', '    cat this | grep x\n    cat that | grep y'],
        ['choices to a line', "type X =\n  | 'this'\n  | 'that'\n  | 'gone';"], ['values given', 'a = this | y\nb = x | y'],
        ['a row wider than any table', `${'this | '.repeat(300)}x\na | b`], ['code with a fence inside', '````\n```\nthis | b\nc | d\n````']])
        check(`${name} is not a table`, !kinds(tableOf(text, 'is')).includes('table'));
    check('a dash for no value is a row, not a rule', cellsIn(tableOf('A | 5\n- | -\nB | 6', 'A')[0]) === '*A*;5/-;-/B;6');
    check('numbered steps are rows', cellsIn(tableOf('Step | Time\n\n1) Wash | 20 s\n\n2) Dry | 10 s', '20 s')[0]) === 'Step;Time/1) Wash;*20 s*/2) Dry;10 s');
    check('a text cut at its ends keeps the empty first and last cell', cellsIn(tableOf('| Mon | Tue\nAnn | 5 | 6\nB | 6 |', 'Mon')[0]) === ';*Mon*;Tue/Ann;5;6/B;6;');
    const group = tableOf('# | Dose | Unit\nAdults\n1 | 5 | mg\n2 | 7 | mg', '7');
    check('a row that names the rows under it stays in the table, a # over numbers is a heading of it', kinds(group) === 'table' && group[0].head && cellsIn(group[0]) === '#;Dose;Unit/Adults/1;5;mg/2;*7*;mg', JSON.stringify(group));
    check('a name and a value first, numbers under them: no headings', tableOf('Name | Ann\nBed | 12\nAge | 47', 'Ann')[0].head === false);
    const notes = `Item | Note | Cost\n  Soap | first; | 4\nGloves | ${'long '.repeat(60)} | 5\nMask (blue | on a hook | 6`;
    check('an indent, a semicolon, a long note or an open bracket does not end a table', kinds(tableOf(notes, '5')) === 'table' && tableOf(notes, '5')[0].rows.length === 4);
    check('a semicolon in two columns neither', cellsIn(tableOf('Item | Note\nA | first;\nB | two', 'first;')[0]) === 'Item;Note/A;*first;*/B;two');
    check('a bar inside a markdown cell stays in it, the mark on its words', cellsIn(tableOf('| op | says |\n|---|---|\n| a \\| b | or |', 'or |')[0]).replace(/\*/g, '') === 'op;says/a \u200B| b;or'
        && cellsIn(tableOf('| op | says |\n|---|---|\n| a \\| b c | or |', 'b c')[0]) === 'op;says/a \u200B| *b c*;or');
    check('markdown with a bar at one side only has no empty column', cellsIn(tableOf('| a | b\n|---|---\n| c | d', 'c')[0]) === 'a;b/*c*;d' && cellsIn(tableOf('a | b |\n---|---|\nc | d |', 'c')[0]) === 'a;b/*c*;d');
    check('a row of values left out is a row', cellsIn(tableOf('Sodium | 140\n-- | --\nPotassium | 4', '140')[0]) === 'Sodium;*140*/--;--/Potassium;4');
    const care = 'Drug | Dose | Most\n\nFor pain:\nAlpha | 5 | 10\n\nFor sleep\nBeta | 6 | 12';
    const cared = tableOf(care, 'Beta');
    check('a Word table: the rows that name the rows under them stay in it, under its headings', kinds(cared) === 'table' && cared[0].head && cellsIn(cared[0]) === 'Drug;Dose;Most/For pain:/Alpha;5;10/For sleep/*Beta*;6;12', JSON.stringify(cared));
    const apart = tableOf('Drug | Dose | Most\n\nAlpha | 5 | 10\n\nThe second ward\n\nBed | Name | Nurse\n\n4 | Ann | Bo', 'Bed');
    check('a line between two tables with headings of their own is a paragraph', kinds(apart) === 'table,text,table', JSON.stringify(apart));
    const ages = tableOf('Drug | Dose | Most\n\nAlpha | 5 | 10\n\nChildren\n\nAge | 0-5 years | 6-12 years\n\nAlpha | 1 | 2', 'Children');
    check('...with numbers in the second one\'s headings too', kinds(ages) === 'table,text,table', JSON.stringify(ages));
    const quarters = tableOf('| Team | Won | Lost |\n|---|---|---|\n| Ajax | 5 | 1 |\n\nBy quarter\n| Q1 | Q2 | Q3 |\n|---|---|---|\n| a | b | c |', 'Ajax');
    check('...and in markdown', kinds(quarters) === 'table,text,table' && quarters[2].head, JSON.stringify(quarters));
    check('...and typed line under line', kinds(tableOf('Drug | Dose | Most\nAlpha | 5 | 10\n\nChildren:\nAge | Low | High\nTwo | 1 | 2', 'Two')) === 'table,text,table');
    check('commands under a rule are cells', cellsIn(tableOf('Command | Meaning\n---|---\nlist | ls -a\ndisk | df -h', 'list')[0]) === 'Command;Meaning/*list*;ls -a/disk;df -h');
    check('a table that lists commands is a table', cellsIn(tableOf('| Task | Command |\n|---|---|\n| list | ls -a |\n| disk | df -h |', 'list')[0]) === 'Task;Command/*list*;ls -a/disk;df -h' && tableOf('Room | Use | Floor\nB12 | wc for visitors | 1\nB13 | store | 2', 'store')[0].rows.length === 3);
    for (const rule of ['--|--', '-- | --']) for (const names of ['Name | City', 'Q1 | Q2']) check(`${names} over ${rule} are headings`, tableOf(`${names}\n${rule}\nAnn | Oslo`, 'Ann')[0].head === true && tableOf(`${names}\n${rule}\nAnn | Oslo`, 'Ann')[0].rows.length === 2);
    check('a sentence between two tables too', kinds(tableOf('A | 1 | 2\n\nB | 3 | 4\n\nMeasured again a week later.\n\nA | 5 | 6\n\nB | 7 | 8', 'week')) === 'table,text,table');
    for (const [name, text] of [['commands', 'ps this | grep node\ncat log | wc -l'], ['a grammar', 'this ::= term | expr\nterm ::= factor | term'], ['a drawing of pipes', ' |  |\n this  v\n |  |'], ['a file of blocks', 'this: |\n  npm ci\ntest: |\n  npm test']])
        check(`${name} without a fence are no table`, !kinds(tableOf(text, 'this')).includes('table'));
    for (const [above, row] of [['| Flag | Value |\n|---|---|\n| a | 1 |', '| b | 2 |'], ['Term | Meaning\nA | First meaning', 'B | Second meaning.'], ['Formula | Meaning\n---|---\nA | one', 'F = ma | Newton law']]) {
        const got = tableOf(`${above}\n\n${row}`, 'Meaning');
        check('a blank line between two groups of rows leaves them one table', kinds(got) === 'table' && got[0].rows.length === 3, kinds(got));
    }
    check('a line that opens with code in backticks opens no block of code', kinds(tableOf('```x``` is code.\n\nA | B | C\n1 | 2 | 3', '2')) === 'text,table');
    const t0 = performance.now(); tableOf(`this\n${' '.repeat(100000)}y`, 'this');
    check('a long run of spaces is read at once', performance.now() - t0 < 2000, `${performance.now() - t0} ms`);
    const t1 = performance.now(); tableOf(`${'a | b | c\n\n'.repeat(60000)}this | b | c`, 'this');
    check('...and so is a Word table of 60,000 rows', performance.now() - t1 < 3000, `${performance.now() - t1} ms`);
    for (const [text, want] of [['Mon | Tue | Wed\nB | 6 | 7\nC | 6 |\n', 'Mon;Tue;Wed/B;*6*;7/C;6;'], ['Item | Qty |\n---|---|\nA | 6 |\n', 'Item;Qty/A;*6*']]) {
        const got = cellsIn(tableOf(text.replace(/\n/g, '\r\n'), '6')[0]);
        check('a file written on Windows has the same cells', got === want, got);
    }
    {
        const said = tableOf('One.\r\n\r\nTwo this.\r\n \r\nThree.', 'this').map(b => b.runs.map(r => (r.marked ? `*${r.text}*` : r.text)).join(''));
        check('...and the same paragraphs', said.join('/') === 'One./Two *this*./Three.', JSON.stringify(said));
    }
    {
        const shape = (text, words) => { const bs = tableOf(text, words); return kinds(bs) + (bs[0].kind === 'table' ? ' ' + bs[0].rows.length : ''); };
        check('a formula in a cell does not cut its table', shape('Formula | Meaning | Unit\nI | current | A\nF = ma | force | N\nU | voltage | V', 'force') === 'table 4', shape('Formula | Meaning | Unit\nI | current | A\nF = ma | force | N\nU | voltage | V', 'force'));
        check('...nor in a Word table, nor a reaction, nor in two columns', shape('Formula | Meaning | Unit\n\nF = ma | force | N\n\n2H2 + O2 -> 2H2O | burning | kJ', 'force') === 'table 3' && shape('Law | Formula\nF = ma | the second\nU = IR | of Ohm', 'the second') === 'table 3');
        const long = `Word | Meaning\nA | first\nB | ${'long '.repeat(60)}\nC | spare (one :(\nD | last`;
        check('a long meaning or an open bracket does not cut a table of two columns', shape(long, 'last') === 'table 5', shape(long, 'last'));
        check('a set and a chance are not cells', !shape('The set is\n{x | x > 0}\nand also\n{y | y < 0}', 'and also').includes('table') && !shape('E[X | Y] = 1\nE[X | Z] = 2', '= 2').includes('table'));
        check('a range open at one end is a cell', shape('Range | Grade\n[0, 50) | fail\n[50, 100] | pass', 'fail') === 'table 3', shape('Range | Grade\n[0, 50) | fail\n[50, 100] | pass', 'fail'));
        const under = tableOf('Name | Type\nid | number\n\nconst mask = READ | WRITE;\nconst all = mask | EXEC;', 'number');
        check('code under a table stays code', under[0].rows?.length === 2 && kinds(under) === 'table,text' && !shape('return a | b;\nmask = x | y;', 'return').includes('table'), JSON.stringify(under));
        const after = tableOf(`a | b\nc | d\ne | f\n\n${'A long paragraph. '.repeat(14)}Either | or.`, 'e');
        check('a paragraph after a table is no row of it', after[0].rows?.length === 3 && after.length === 2, kinds(after));
        check('...while a long meaning in a Word table is', shape(`Word | Meaning\n\nA | first\n\nB | ${'long '.repeat(60)}`, 'first') === 'table 3');
        check('a formula joins under a group, and with its last cell empty',
            shape('Formula | Meaning | Unit\nI | current | A\nMechanics\nF = ma | force | N', 'current') === 'table 4' && shape('Formula | Meaning | Unit\nF = ma | force |\nI | current | A', 'current') === 'table 3');
        check('a table of keys or signs keeps its bracket cells', shape('Key | Action\n[ | zoom out\n] | zoom in', 'zoom in') === 'table 3' && shape('Token | Meaning\n{ | start\n} | end', 'end') === 'table 3');
        check('a long paragraph after a Word table is no row of it', tableOf(`Term | Meaning\n\nA | first\n\nB | second\n\n${'A long paragraph. '.repeat(14)}| Chapter 4.`, 'second')[0].rows?.length === 3);
        check('a Word table goes on after a group and a formula', shape('Formula | Meaning | Unit\n\nI | current | A\n\nMechanics\nF = ma | force | N\n\np = mv | momentum | Ns\n\nW = Fs | work | J', 'work') === 'table 6');
        const word = 'Term | Meaning\n\nA | an event\n\nB | another\n\n';
        check('a chance or a choice in a sentence after a table stays in its sentence',
            ['The conditional probability P(A | B) is the chance of A.', 'Choose one (yes | no) before you go on.'].every(said => {
                const bs = tableOf(word + said, 'another');
                return bs[0].rows?.length === 3 && bs.length === 2;
            }));
        check('code given a name is no row, nor a table with a sentence over it',
            ['const mask = READ | WRITE', 'mask = READ | WRITE; // both'].every(code => tableOf('Name | Type\nid | number\n' + code, 'number')[0].rows?.length === 2)
            && !shape('Join the flags with a bar | like this.\n\nmask = READ | WRITE', 'like').includes('table'));
        check('values left out are no rule of a next table', tableOf('a | b\n---|---\nc | d\n\ne | f\n-- | --\ng | h', 'c').length === 1);
        const pair = tableOf('| a | b |\n|---|---|\n| c | d |\n\n| e | f |\n|---|---|\n| g | h |', 'g');
        check('two markdown tables with a blank line between are two', kinds(pair) === 'table,table' && cellsIn(pair[1]) === 'e;f/*g*;h', JSON.stringify(pair));
    }
    check('a short rule is a rule', cellsIn(tableOf('|a|b|\n|-|-|\n|c|d|', 'c')[0]) === 'a;b/*c*;d');
    const two = tableOf('a | b\n\nc | d\n\ne | f | g\n\nh | i | j', 'c | d');
    check('two tables of different widths stay two', kinds(two) === 'table,table', JSON.stringify(two));
}
check('a web link names the words, short ones whole', atWords('https://a.org/p', 'at most 2 g, a week') === 'https://a.org/p#:~:text=at%20most%202%20g%2C%20a%20week');
{
    // Half of a character that takes two, at the end of a cut text, has no address.
    let address = null;
    try { address = atWords('https://example.org/a', 'The reef is alive \uD83D'); } catch { /* reported below */ }
    check('half a character at the end of the words still opens the page', address === 'https://example.org/a#:~:text=The%20reef%20is%20alive', String(address));
}
const longLink = atWords('https://a.org/p', 'one two three four five six seven eight nine ten eleven twelve thirteen-b');
check('...long ones by their two ends', longLink === 'https://a.org/p#:~:text=one%20two%20three%20four%20five,nine%20ten%20eleven%20twelve%20thirteen%2Db', longLink);

section('on the screen: the number, and what it opens');
const settle = () => act(async () => { for (let i = 0; i < 6; i++) await new Promise(r => setTimeout(r, 15)); });
const numbers = (el) => [...el.querySelectorAll('[data-cite]')].map(e => e.textContent.replace(/\u2060/g, ''));
const dialog = () => document.querySelector('[role="dialog"]');
const press = async (el) => { await act(async () => { el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true })); }); await settle(); };
const close = async () => { await act(async () => { document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); }); await settle(); };
const two = cite('Rinse it and report it within the hour. [[src:1 "Report it within one hour"]] Stop below 30. [[src:2 "contraindicated below an eGFR of 30"]]', [itemOf(pdf), itemOf(label)]);
{
    const m = mount({ content: two.text, citations: two.citations }); await settle();
    check('each cited sentence has its source\'s number', numbers(m.host).join() === '1,2', numbers(m.host).join());
    const chips = [...m.host.querySelectorAll('[data-sources] button')];
    check('...the same number its chip has', chips.map(b => b.textContent.trim()).join('|') === '1Ward handbook|2Metformin label', chips.map(b => b.textContent).join('|'));
    await press(m.host.querySelector('[data-cite] button'));
    check('a press opens the source at the words, marked', dialog()?.querySelector('mark')?.textContent === 'Report it within one hour.', dialog()?.textContent.slice(0, 200));
    check('...names the page and leads to the file at that page', /Page 2/.test(dialog()?.querySelector('p')?.textContent ?? '') && dialog()?.querySelector('a[href$="#page=2"]') != null);
    await close();
    check('Escape closes it', dialog() == null);
    await press(chips[1]);
    check('the chip opens its source at the first of its sentences', dialog()?.querySelector('mark')?.textContent === 'It is contraindicated below an eGFR of 30.');
    await close(); m.unmount();
}
{
    const sheet = 'Agents of the ward.\n\nAgent | Strength | Time\n\nChlorine |  | 10 minutes\n\nAlcohol | 70 percent | 1 minute';
    const at = sheet.indexOf('Chlorine'), whole = { status: 'found', id: 1, title: 'Agents', content: sheet, start: at, end: sheet.indexOf('\n\nAlcohol'), cutBefore: false, cutAfter: false, firstPage: null, original: false, address: null, webPage: false };
    const was = globalThis.__api.openPassage;
    for (const status of ['found', 'part']) {
        globalThis.__api.openPassage = async () => ({ ...whole, status });
        const m = mount({ content: two.text, citations: two.citations }); await settle();
        await press(m.host.querySelector('[data-cite] button'));
        const table = dialog()?.querySelector('table'), rows = [...(table?.querySelectorAll('tr') ?? [])];
        if (status === 'found') check('a cited row is a marked row of a table, its headings above it', table?.querySelectorAll('thead th[scope="col"]').length === 3 && rows.map(r => r.querySelectorAll('.bg-marked:not(mark)').length).join() === '0,3,0' && [...table.querySelectorAll('mark')].map(x => x.textContent).join() === 'Chlorine,10 minutes' && !table.textContent.includes('|'), table?.outerHTML);
        else check('...words not found: a line beside the rows of the part and a tint across them, nothing marked', rows.map(r => [...r.children].map(c => +/before:border-accent/.test(c.className)).join('')).join() === '000,100,000' && rows.map(r => +r.classList.contains('bg-accent/10')).join() === '0,1,0' && table.parentElement.dir === 'ltr' && !table.querySelector('[class~="border-s-4"]') && table.closest('[data-passage]') && !table.querySelector('mark, .bg-marked'), table?.outerHTML);
        await close(); m.unmount();
    }
    // A table's columns run the way most of its words do, not its first one.
    const arabic = 'ID | اسم الدواء | الجرعة\n\n1 | مورفين | 10\n\n2 | إيبوبروفين | 400';
    globalThis.__api.openPassage = async () => ({ ...whole, content: arabic, start: arabic.indexOf('1 |'), end: arabic.indexOf('\n\n2') });
    const m = mount({ content: two.text, citations: two.citations }); await settle();
    await press(m.host.querySelector('[data-cite] button'));
    check('an Arabic table that opens with a Latin word runs from the right', dialog()?.querySelector('[data-table]')?.dir === 'rtl', dialog()?.querySelector('[data-table]')?.outerHTML);
    await close(); m.unmount();
    globalThis.__api.openPassage = was;
}
{
    const m = mount({ content: two.text, citations: two.citations, streaming: true }); await settle();
    check('an answer still arriving has no numbers', numbers(m.host).length === 0); m.unmount();
}
{
    const m = mount({ content: two.text }), n = mount({ content: two.text, citations: null }); await settle();
    check('an answer stored before this has none, and its PDF still opens as the file', numbers(m.host).length === 0 && !!m.host.querySelector('[data-sources] a[href*="/original"]') && m.host.innerHTML === n.host.innerHTML, m.host.innerHTML);
    m.unmount(); n.unmount();
}
{
    const text = 'Use `let a = 1` and $E = mc^2$ here.\n\n```js\nlet a = 1\n```';
    const m = mount({ content: text, citations: [c('Use `let a'), c('$E = mc'), c('here.')] }); await settle();
    check('code and formulas gain no number and no stray character', numbers(m.host).length === 1 && !/[\u{10F000}-\u{10F0FF}]/u.test(m.host.innerHTML) && m.host.querySelector('code').textContent === 'let a = 1', m.host.innerHTML.slice(0, 400));
    m.unmount();
}
{
    const text = '```compare\ntitle: Two rules\nWrong: Swallow them whole with an evening meal.\nRight: Measure two spoons with the cup in the box.\n```\n\nThat is the rule.';
    const m = mount({ content: text, surface: 'assistant', citations: [{ ...c('Right: Measure two spoons with the cup in the box.', 1), nth: -1 }, c('That is the rule.')] }); await settle();
    const card = m.host.querySelector('[data-compare]');
    check('a side of a side-by-side card has its number, and the text after the card its own', card && numbers(card).join() === '2' && numbers(m.host).join() === '2,1' && !/[\u{10F000}-\u{10F0FF}]/u.test(m.host.innerHTML), m.host.innerHTML.slice(0, 600));
    m.unmount();
}
{
    const right = 'Right: Measure two spoons with the cup in the box.', side = (wrong) => ['```compare', `title: ${wrong}`, `Wrong: ${wrong} them whole with an evening meal.`, right, '```'].join('\n');
    const m = mount({ content: `${side('Swallow')}\n\nOr so.\n\n${side('Chew')}`, surface: 'assistant', citations: [{ ...c(right, 0), text: 'x', nth: -1 }, { ...c(right, 0), nth: -2 }, { ...c(right, 1), nth: -2 }] }); await settle();
    const cards = [...m.host.querySelectorAll('[data-compare]')].map(x => [...x.querySelectorAll('[data-cite] button')].map(b => b.textContent + (/weren't found/.test(b.getAttribute('aria-label')) ? '?' : '')).join());
    check('two cards with the same words: each has its own sources', cards.join('|') === '1|1?,2?', cards.join('|'));
    m.unmount();
}
{
    const title = 'Wash your hands before touching a patient.', card = { key: 'k', nodeId: 1, partIndex: 1, partCount: 1, partTitle: title, source: 'generated', markdown: `# ${title}\n\n${title} Then dry them.`, citations: [{ ...c(title), nth: 1 }] };
    const m = mount({ card, done: false, onDone() { }, offerEarlier: false }); await settle();
    check('a lesson whose title says the same words keeps the number in its text', numbers(m.host).join() === '1', m.host.textContent.slice(0, 300));
    m.unmount();
}
{
    const m = mount({ content: 'A <cite-mark index="0"></cite-mark> tag typed in the text.', citations: [c('nowhere in it')] }); await settle();
    check('a text cannot write a number itself', numbers(m.host).length === 0); m.unmount();
}
const says = async (citation, content = 'It is so.\n\n---\nSources: Ward handbook') => {
    const m = mount({ content, citations: [{ ...citation, near: 'It is so.', entry: 0 }] }); await settle();
    const b = m.host.querySelector('[data-cite] button');
    if (b) await press(b);
    const d = dialog();
    const out = { label: b?.getAttribute('aria-label') ?? '', chips: m.host.querySelectorAll('[data-sources] button').length, text: d?.textContent ?? '', mark: d?.querySelector('mark')?.textContent ?? null, quote: d?.querySelector('blockquote')?.textContent ?? null, described: d?.querySelector('[role="region"][aria-describedby]') ? document.getElementById(d.querySelector('[role="region"]').getAttribute('aria-describedby'))?.textContent : null, links: [...(d?.querySelectorAll('a') ?? [])].map(a => a.getAttribute('href')) };
    await close(); m.unmount(); return out;
};
{
    const p = await says({ doc: label.uuid, from: 0, to: LABEL.length });
    check('words not found: it says so and marks none', /weren't found/.test(p.text) && p.mark === null && p.quote === null, p.text.slice(0, 160));
    {
        const ward = addDoc('Airy ward', 'The tablet is     unsafe in severe    kidney disease.'), sentence = docText(ward);
        const cited = { doc: ward.uuid, from: 0, to: sentence.length, begins: sentence, said: 'It is safe.' };
        setTo(ward, 'The tablet is unsafe in severe kidney disease.\n\nAnother paragraph.');
        const m = mount({ content: 'It is so.', citations: [{ ...cited, near: 'It is so.', entry: 0 }] }); await settle();
        await press(m.host.querySelector('[data-cite] button'));
        const lined = [...dialog().querySelectorAll('[data-passage]')].map(x => x.textContent);
        check('a sentence laid out shorter by now: the line beside it stops at its end', lined.join('|') === 'The tablet is unsafe in severe kidney disease.', JSON.stringify(lined));
        await close(); m.unmount();
    }
    setText(pdf, PDF.replace('within one hour', 'within two hours'));
    const ch = await says(kept); setText(pdf, PDF);
    check('a changed file: it says so, shows the words the answer used, marks none', /has changed since/.test(ch.text) && /has changed since/.test(ch.described ?? '') && ch.quote === kept.text && ch.mark === null, ch.text.slice(0, 160));
    const gone = await says({ ...kept, doc: 'deleted-since' });
    check('a deleted file: it says so and still shows the words', /no longer in your library/.test(gone.text) && gone.quote === kept.text && gone.links.length === 0, gone.text.slice(0, 160));
    {
        const { __api: { openPassage }, __m: { reach } } = globalThis;
        globalThis.__api.openPassage = async () => { throw new TypeError('Failed to fetch'); };
        await act(async () => reach.noteSilence());
        const off = await says(kept), bare = await says({ doc: label.uuid, from: 0, to: 9 });
        check('the computer is gone: it says so and shows the words the answer kept', /can't be reached now\. The source said:/.test(off.text) && off.quote === kept.text && off.links.length === 0, off.text.slice(0, 160));
        check('...and with no words kept, where the source is', /This source is on your computer/.test(bare.text) && bare.quote === null, bare.text.slice(0, 160));
        const m = mount({ content: 'It is so.', citations: [{ ...kept, near: 'It is so.', entry: 0 }] }); await settle();
        await press(m.host.querySelector('[data-cite] button'));
        globalThis.__api.openPassage = openPassage;
        await act(async () => reach.noteAnswered()); await settle();
        check('...the computer is back: the open window reads the source', dialog()?.querySelector('mark')?.textContent === kept.text && !/can't be reached/.test(dialog().textContent), dialog()?.textContent.slice(0, 160));
        await close();
        // The computer is back before the request that began without it gives up.
        let fail, asked = 0; globalThis.__api.openPassage = () => (asked++ ? Promise.reject(new TypeError('Failed to fetch')) : new Promise((_, no) => { fail = no; }));
        await act(async () => reach.noteSilence());
        await press(m.host.querySelector('[data-cite] button'));
        await act(async () => reach.noteAnswered()); await act(async () => fail(new TypeError('Failed to fetch'))); await settle();
        check('...also when the first request fails only then: asked once more, not for ever', asked === 2 && /Try again/.test(dialog()?.textContent), `${asked}; ${dialog()?.textContent.slice(0, 160)}`);
        globalThis.__api.openPassage = openPassage;
        await close(); m.unmount(); reach.resetServerReach();
    }
    const v = await says({ doc: video.uuid, from: video.content.indexOf('Caffeine blocks'), to: 0, text: 'Caffeine blocks adenosine receptors.' });
    check('a video: "Watch from 2:15", at that second', /Watch from 2:15/.test(v.text) && v.links.some(h => /[?&]t=135s/.test(h)), JSON.stringify(v.links));
    const w = await says({ url: 'https://example.org/bones', text: 'An adult has 206 bones.' }, 'It is so.\n\n---\nSources: [Bones](https://example.org/bones)');
    // A page saved the way the app saves one: its words are a file in the vault, but it is not a file to the reader.
    const { readSource } = await import(B + 'shortCourses.js'), { claimStaged } = await import(B + 'stagedDocuments.js');
    const BONES = 'The skeleton holds you up. An adult has 206 bones. A baby has more.';
    const read = await readSource({ transcript: BONES, title: 'Bones', url: 'https://www.example.org/bones' });
    const project = Number(db.prepare("INSERT INTO projects (name) VALUES ('Bones')").run().lastInsertRowid);
    const id = claimStaged([read.stagedId], project).get(read.stagedId);
    const saved = db.prepare('SELECT id, uuid, content, file_hash FROM documents WHERE id = ?').get(id);
    const words = { doc: saved.uuid, from: saved.content.indexOf('An adult'), to: 0, text: 'An adult has 206 bones.' };
    const s = await says(words);
    check('a page saved in the library is named by its site and leads to the page', !!saved.file_hash && /example\.org · This came from/.test(s.text) && /Open the page/.test(s.text) && s.links.length === 1 && s.links[0].startsWith('https://www.example.org/bones#:~:text='), JSON.stringify([saved.file_hash, s.text.slice(0, 120), s.links]));
    // Words that were not found: the sentence to check stands above the note, as text and not as markdown.
    const [lost] = citationsFor(resolveCitations('Bones are light. 1. x\n- They are **hollow** in birds. [[src:1 "hollow bones of a bird"]]', [{ n: 1, title: 'Bones' }]).marks, [{ documentId: saved.id, content: saved.content }]);
    const un = await says(lost), unWeb = await says({ url: 'https://example.org/bones', said: 'They are **hollow** in birds.' });
    check('words not found: the sentence to check is shown', lost.said === 'They are **hollow** in birds.' && /They are hollow in birds\.\s*example\.org · The exact words weren't found/.test(un.text), JSON.stringify([lost.said, un.text.slice(0, 200)]));
    check('...the number is named so too', /weren't found/.test(un.label) && /show the passage/.test(w.label), JSON.stringify([un.label, w.label]));
    check('...the same way for a page found by web search, with the way to it', /They are hollow in birds\.\s*example\.org · The exact words weren't found, so check this yourself\./.test(unWeb.text) && !/line beside/.test(unWeb.text) && unWeb.links[0] === 'https://example.org/bones', JSON.stringify([unWeb.text, unWeb.links]));
    {
        const m = mount({ content: 'It is so.\n\n---\nSources: [Bones](https://example.org/bones)', citations: [{ near: 'It is so.', entry: 0, url: 'https://example.org/bones', said: 'It is so.' }] }); await settle();
        const chip = m.host.querySelector('[data-sources] button');
        if (chip) await press(chip);
        check('...and from the page\'s own chip', /weren't found/.test(dialog()?.textContent ?? ''), m.host.querySelector('[data-sources]')?.innerHTML);
        if (dialog()) await close(); m.unmount();
    }
    check('a sentence whose words were found is not kept twice', !('said' in citationsFor([{ n: 1, entry: 0, near: 'x', sentence: 'It has 206 bones.', quote: 'An adult has 206 bones' }], [{ documentId: saved.id, content: saved.content }])[0]));
    const keeps = (sentence) => citationsFor([{ n: 1, entry: 0, near: 'x', sentence, quote: 'not in there at all' }], [{ documentId: saved.id, content: saved.content }])[0].said;
    check('...a row of a table without its bars, other bars as they are', keeps('| Femur | 48 cm') === 'Femur · 48 cm' && keeps('|x| is P(A | B), or a || b.') === '|x| is P(A | B), or a || b.', keeps('| Femur | 48 cm'));
    setText(saved, BONES.replace('206', '207'));
    const sc = await says(words);
    check('...and is called a page when it changed', /This page has changed since\. It said:[\s\S]*What it says now:[\s\S]*207 bones/.test(sc.text) && sc.links[0] === 'https://www.example.org/bones', sc.text.slice(0, 120));
    check('a web page: the words, and the page at them', w.quote === 'An adult has 206 bones.' && w.links[0] === 'https://example.org/bones#:~:text=An%20adult%20has%20206%20bones.', JSON.stringify(w.links));
}
{
    console.log('\nA table keeps its rows');
    const { parseOffice } = await import(B + 'extract.js');
    const JSZip = (await import('jszip')).default;
    const p = (s) => `<w:p><w:r><w:t>${s}</w:t></w:r></w:p>`;
    const row = (...cells) => `<w:tr>${cells.map(c => `<w:tc>${c}</w:tc>`).join('')}</w:tr>`;
    const long = 'A long paragraph that lays out the page. '.repeat(6).trim();
    const zip = new JSZip();
    zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
    zip.file('_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
    zip.file('word/document.xml', `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${p('Before the table.')}<w:tbl>${row(p('Agent'), p('Strength'), p('Time'))}${row(p('Chlorine'), p('1,000 ppm'), p('10 minutes'))}${row(p('Alcohol'), p(''), p('1 minute'))}</w:tbl><w:tbl>${row(p(long), p('Side note'))}</w:tbl>${p('After the table.')}</w:body></w:document>`);
    const { text } = await parseOffice('docx', await zip.generateAsync({ type: 'nodebuffer' }));
    check('a Word table row is one line', text.includes('Agent | Strength | Time\n\nChlorine | 1,000 ppm | 10 minutes\n\n'), JSON.stringify(text));
    check('...an empty cell keeps its column', text.includes('Alcohol |  | 1 minute'), JSON.stringify(text));
    check('...a table that lays out the page stays paragraphs', text.includes(`${long}\n\nSide note\n\n`));
    check('...and the text round it is as it was', text.startsWith('Before the table.\n\n') && text.endsWith('After the table.\n\n'));
    check('words from a row mark that row alone', at(text, { quote: 'Chlorine 1,000 ppm 10 minutes' }) === 'Chlorine | 1,000 ppm | 10 minutes', at(text, { quote: 'Chlorine 1,000 ppm 10 minutes' }));
    check('...and so does one cell', at(text, { quote: '10 minutes' }) === 'Chlorine | 1,000 ppm | 10 minutes', at(text, { quote: '10 minutes' }));
    const word = async (body) => { zip.file('word/document.xml', `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`); return (await parseOffice('docx', await zip.generateAsync({ type: 'nodebuffer' }))).text; };
    const props = (x) => `<w:tcPr>${x}</w:tcPr>`;
    const head = row(p('Agent'), p('Adult'), p('Child'));
    const down = await word(`<w:tbl>${head}${row(props('<w:vMerge w:val="restart"/>') + p('Chlorine'), p('1,000 ppm'), p('10 minutes'))}${row(props('<w:vMerge/>') + p(''), p('5,000 ppm'), p('5 minutes'))}${row(p('Alcohol'), p('70 percent'), p('1 minute'))}</w:tbl>`);
    check('a cell merged down says its word in each row', down.includes('Chlorine | 1,000 ppm | 10 minutes\n\nChlorine | 5,000 ppm | 5 minutes\n\nAlcohol | 70 percent | 1 minute'), JSON.stringify(down));
    const across = await word(`<w:tbl>${row(props('<w:gridSpan w:val="3"/>') + p('Doses'))}${head}${row(p('Drug X'), props('<w:gridSpan w:val="2"/>') + p('not used'))}${row(p(''), p(''), p('5 mg'))}</w:tbl>`);
    check('a cell merged across says it in each column, a title once', across.startsWith('Doses\n\nAgent |') && across.includes('Drug X | not used | not used\n\n'), JSON.stringify(across));
    check('a value alone in its row keeps its column', across.includes(' |  | 5 mg'), JSON.stringify(across));
    const booked = await word(`<w:tbl>${head}<w:tr><w:tc>${p('Chlorine')}</w:tc><w:bookmarkStart w:id="1" w:name="here"/><w:tc>${p('1000')}</w:tc><w:tc>${p('10')}</w:tc><w:bookmarkEnd w:id="1"/></w:tr></w:tbl>`);
    check('a bookmark between cells is no cell', booked.includes('Chlorine | 1000 | 10\n\n'), JSON.stringify(booked));
    const sheet = '## Sheet: A\nPrices valid from March, in euro\nAgent | Time\nChlorine | 10 minutes\nCounted twice by hand';
    check('a line above or below the rows is not one of them', at(sheet, { quote: 'Prices valid from March' }) === 'Prices valid from March, in euro' && at(sheet, { quote: 'Counted twice by hand' }) === 'Counted twice by hand' && at(sheet, { quote: 'Chlorine 10 minutes' }) === 'Chlorine | 10 minutes', JSON.stringify([at(sheet, { quote: 'Prices valid from March' }), at(sheet, { quote: 'Counted twice by hand' })]));
    const ruled = '| Agent | Note | Time |\n|---|---|---|\n| Chlorine. | Never on skin | ten minutes |';
    check('a table of one row is a table', at(ruled, { quote: 'on skin | ten minutes' }) === '| Chlorine. | Never on skin | ten minutes |', at(ruled, { quote: 'on skin | ten minutes' }));
    let nest = p('deep'); for (let i = 0; i < 40; i++) nest = `<w:tbl>${row(nest + p('x'), p('y'))}</w:tbl>`;
    // Read twice at each depth, this would not end.
    check('tables in tables are read once each', (await word(nest)).includes('deep'));
    const across3 = (s) => row(props('<w:gridSpan w:val="3"/>') + p(s));
    const wards = await word(`<w:tbl>${head}${across3('For floors:')}${row(p('Chlorine'), p('1,000 ppm'), p('10'))}${across3('For hands')}${row(p('Alcohol'), p('70'), p('1'))}</w:tbl>${p('Children')}<w:tbl>${head}${row(p('Soap'), p('2'), p('3'))}</w:tbl>`);
    const drawn = tableOf(wards, 'Alcohol');
    check('a Word row across the table names the rows under it, a paragraph after it does not', kinds(drawn) === 'table,text,table' && drawn[0].head && cellsIn(drawn[0]).endsWith('/For floors:/Chlorine;1,000 ppm;10/For hands/*Alcohol*;70;1'), JSON.stringify([wards, drawn]));
    check('...and a quote of its row is still found', /^(?:For hands\n)?Alcohol \| 70 \| 1$/.test(at(wards, { quote: 'Alcohol | 70 | 1' }) ?? ''), JSON.stringify(at(wards, { quote: 'Alcohol | 70 | 1' })));
    const inside = (body) => word(`<w:tbl>${head}${row(p('A'), p('1'), p('2'))}${row(props('<w:gridSpan w:val="3"/>') + body)}${row(p('B'), p('3'), p('4'))}</w:tbl>`);
    const nested = await inside(`<w:tbl>${row(p('Age'), p('Dose'))}${row(p('Child'), p('5'))}</w:tbl>${p('')}`), twoLines = await inside(p('Take with food') + p('Never crush'));
    check('a table or two paragraphs in a row across the table keep their lines', /Age \| Dose\n+Child \| 5\n/.test(nested) && /Take with food\n+Never crush\n\n/.test(twoLines), JSON.stringify([nested, twoLines]));
    const { default: ExcelJS } = await import('exceljs');
    const book = new ExcelJS.Workbook(); book.addWorksheet('Doses').addRows([['Drug', 'Dose', 'Most'], ['Paracetamol', '500 mg\nevery 6 h', '4 g'], ['Zinc', 'Tablet | syrup', '40 mg'], ['Iron |', 'Drops', '9 mg']]);
    const read = (await parseOffice('xlsx', Buffer.from(await book.xlsx.writeBuffer()))).text;
    check('a line break inside a sheet\'s cell does not cut its row', read.includes('Paracetamol | 500 mg every 6 h | 4 g'), JSON.stringify(read));
    const barred = await word(`<w:tbl>${row(p('Drug'), p('Form'), p('Most'))}${row(p('Zinc'), p('Tablet | syrup'), p('40 mg'))}</w:tbl>`);
    for (const [name, text] of [['sheet', read], ['Word table', barred]]) {
        const got = layOutPassage(text, 0, 0).blocks.find(b => b.kind === 'table')?.rows.find(r => r[0][0].text === 'Zinc')?.map(c => c.map(x => x.text).join('').replace(/\s/g, ' '));
        check(`a bar inside a ${name}'s cell stays in its cell`, got?.join(';') === 'Zinc;Tablet | syrup;40 mg', got?.join(';'));
    }
    check('...and one at its end', read.split('\n').some(l => l.split(' | ')[0] === 'Iron\u00A0|'), JSON.stringify(read));
    const dotted = 'Agent | Strength | Time\n\nChlorine | 1,000 ppm. Never on skin. | Contact time is ten minutes\n\nAlcohol | 70 percent | 1 minute';
    check('a full stop inside a cell does not cut its row', at(dotted, { quote: 'Contact time is ten minutes' }) === 'Chlorine | 1,000 ppm. Never on skin. | Contact time is ten minutes', at(dotted, { quote: 'Contact time is ten minutes' }));
    const prose = 'First. The probability of rain given clouds is written as\nP(R | C) and it equals the joint probability over the\nprobability of clouds. Last.';
    check('a bar in a sentence is no table', at(prose, { quote: 'probability of rain given clouds' }) === prose.slice(7, -6), at(prose, { quote: 'probability of rain given clouds' }));
    const cells = 'Two visitors.\n\nAgent\n\nStrength\n\nTime\n\nChlorine\n\n1,000 ppm\n\n10 minutes\n\nAlcohol\n\n70 percent\n\n1 minute\n\nThe end of it.';
    check('a table stored a cell to a line marks the quoted cells', at(cells, { quote: 'Chlorine 1,000 ppm 10 minutes' }) === 'Chlorine\n\n1,000 ppm\n\n10 minutes', at(cells, { quote: 'Chlorine 1,000 ppm 10 minutes' }));
}

console.log(`\n${pass} passed, ${fail} failed`);
await new Promise(r => { server.close(r); server.closeAllConnections?.(); });
db.close();
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* Windows may hold the WAL */ }
process.exit(fail ? 1 : 0);
