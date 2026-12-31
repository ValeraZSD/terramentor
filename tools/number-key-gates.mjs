#!/usr/bin/env node
// tools/number-key-gates.mjs — a number in an answer key is checked by its
// value, and only by its value.
//
// Run:  node tools/number-key-gates.mjs [--root <dir>]
//
// A second solver works every closed question out cold and its answer is held
// against the key (`verifyQuestion`, server/feedQuality.js). Compared as text,
// "m = 0.75" disputed the key 0.75, "3.430" disputed 3.43 and "24/7 ≈ 3.43"
// disputed 3.43, so a right question was deleted. Compared by value alone, a
// wrong unit or another rounding would get through instead.
//
// So this counts BOTH errors over one labelled set: what a solver wrote, held
// against a key that is right (it must be kept) or wrong (it must be refused).
// Each label is worked out by hand from the question in the row, not from the
// code. `--root <dir>` runs the set against another checkout.
//
// Also asserted: a learner's own answer is marked exactly as it was (the quick
// accept in `checkAnswerWithAI` and the number box), and the solver is told the
// unit beside the box, never the key.
//
// Nothing here calls a real model: the solver is a stub on loopback.

import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createServer } from 'node:http';

const argv = process.argv.slice(2);
const ri = argv.indexOf('--root');
const root = ri >= 0 ? resolve(argv[ri + 1]) : resolve(dirname(fileURLToPath(import.meta.url)), '..');
const B = pathToFileURL(join(root, 'server') + '/').href;

const scratch = mkdtempSync(join(tmpdir(), 'number-key-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;
mkdirSync(process.env.VAULT_ROOT, { recursive: true });

let says = '';
const seen = [];
const stub = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
        const msgs = JSON.parse(body).messages || [];
        seen.push({ system: msgs.find(m => m.role === 'system')?.content || '', user: msgs.find(m => m.role === 'user')?.content || '' });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: says }, finish_reason: 'stop' }], usage: { completion_tokens: 5 } }));
    });
});
await new Promise(r => stub.listen(0, '127.0.0.1', r));
process.env.AI_PROVIDER = 'openai';
process.env.AI_BASE_URL = `http://127.0.0.1:${stub.address().port}/v1`;
process.env.AI_MODEL = 'stub-model';
process.env.AI_API_KEY = 'stub-key';

const { default: db } = await import(B + 'database.js');
const { verifyQuestion, sameAnswer } = await import(B + 'feedQuality.js');
const { gradeLocally, normalizeQuestionFormat } = await import(B + 'answerFormats.js');
const { sameUpToFiller } = await import(B + 'answerTokens.js');

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
    ok ? pass++ : fail++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok || !detail ? '' : `  (${detail})`}`);
};
const section = (s) => console.log(`\n--- ${s} ---`);

// ---- the labelled set ----------------------------------------------------------
// num(question, key, unit, what the solver wrote[, tolerance]); fill the same for
// a typed gap, choice for a multiple-choice question (its options, key first).
const num = (question, key, unit, said, tolerance) => ({ said, q: { question, type: 'numeric', correct_answer: key, unit, tolerance, explanation: 'Worked out.' } });
const fill = (question, key, said) => ({ said, q: { question, type: 'fill_in', correct_answer: key, explanation: 'Worked out.' } });
const choice = (question, options, said) => ({ said, q: { question, type: 'multiple_choice', options, correct_answer: options[0], explanation: 'Worked out.' } });

const inDutch = (row) => ({ ...row, locale: 'nl' });

const SLOPE = 'A line goes through (0, 1) and (4, 4). What is its slope?';
const SPEED = 'A cart covers 24 m in 7 s. What is its average speed, to two decimals?';
const TRIANGLE = 'The short sides of a right triangle are 5 cm and 12 cm. How long is the longest side?';
const VERTEX = 'What is the y-coordinate of the lowest point of y = 5x^2 - 8x + 0.4, exactly?';
const CIRCLE = 'How far is the point (7, 7) from the circle (x + 5)^2 + (y - 2)^2 = 16 at its nearest?';

const RIGHT_KEYS = [
    // Written around the number.
    ['a symbol before it', num(SLOPE, '0.75', '', 'm = 0.75')],
    ['a sentence around it', num(TRIANGLE, '13', 'cm', 'The longest side is 13')],
    ['a sentence with the unit', num(TRIANGLE, '13', 'cm', 'The longest side is 13 cm.')],
    ['the reason after a colon', num(CIRCLE, '9', '', 'The shortest distance is 9: the circle has center (-5, 2) and radius 4')],
    ['the reason after a full stop', num(TRIANGLE, '13', 'cm', '13 cm. This follows from the Pythagorean theorem.')],
    ['the reason after "because"', num(TRIANGLE, '13', 'cm', '13 because 25 + 144 = 169')],
    ['"Answer:" before it', num(SLOPE, '0.75', '', 'Answer: 0.75')],
    ['a sentence in Dutch', num('Hoe lang is de schuine zijde in cm als de andere zijden 5 cm en 12 cm zijn?', '13', 'cm', 'De schuine zijde is 13 cm')],
    ['a sentence in German', num('Wie lang ist die Hypotenuse in cm bei Katheten von 5 cm und 12 cm?', '13', 'cm', 'Die Hypotenuse beträgt 13 cm')],
    ['a sentence in Russian', num('Чему равна гипотенуза, если катеты 5 см и 12 см?', '13', 'см', 'Гипотенуза равна 13 см')],
    ['TeX around it', num(SLOPE, '0.75', '', '$m = \\frac{3}{4}$')],
    ['TeX with a unit', num(SPEED, '3.43', 'm/s', '$v \\approx 3.43\\ \\text{m/s}$')],
    ['a reply that is a bare JSON number', num(SLOPE, '0.75', '', 0.75)],
    // Another notation of the same value.
    ['a trailing zero', num(SPEED, '3.43', 'm/s', '3.430')],
    ['a trailing zero in the key', num(SPEED, '3.430', 'm/s', '3.43', 0.005)],
    ['a fraction for a decimal', num(SLOPE, '0.75', '', '3/4')],
    ['a decimal for a fraction', num(SLOPE, '3/4', '', '0.75')],
    ['a mixed number', num('What is 5 divided by 2?', '2.5', '', '2 1/2')],
    ['a decimal comma', num(SPEED, '3.43', 'm/s', '3,43')],
    ['grouped thousands with a unit', num('How many metres are 2.5 km?', '2500', 'm', '2,500 m')],
    ['Dutch: thousands with no separator', inDutch(num('Hoeveel meter is 1,25 km?', '1250', 'm', '1250 m'))],
    ['Dutch: a decimal comma', inDutch(num('Hoeveel is 5 gedeeld door 2?', '2.5', '', '2,5'))],
    ['Dutch: three decimals, written as the key is', inDutch(num('Hoe lang is de plank, in m?', '2,375', 'm', '2,375 m'))],
    ['Dutch: a gap with three decimals', inDutch(fill('Pi is ongeveer ___.', '3,142', '≈ 3,142'))],
    ['a sum after a colon', num(TRIANGLE, '13', 'cm', '13 cm: 25 + 144 = 169')],
    ['grouped thousands', num('What is 25 times 50?', '1250', '', '1,250')],
    ['thousands grouped by a space', num('What is 25 times 50000?', '1250000', '', '1 250 000')],
    ['a power of ten', num('How many metres are there in 3 km?', '3000', 'm', '3 × 10^3 m')],
    ['e-notation', num('How many metres are there in 3 km?', '3000', 'm', '3e3')],
    ['a true minus sign', num(VERTEX, '-2.8', '', '−2.8')],
    ['two forms of one value', num(VERTEX, '-2.8', '', 'c = -14/5 = -2.8')],
    ['the working before the value', num(CIRCLE, '9', '', 'd = 13 - 4 = 9')],
    // Rounded as asked.
    ['the fraction and what it rounds to', num(SPEED, '3.43', 'm/s', '24/7 ≈ 3.43')],
    ['the unrounded value', num(SPEED, '3.43', 'm/s', '3.428571')],
    ['a value in the tolerance the question gives', num('A stone falls 20 m from rest. How many seconds does it take (g = 9.81)?', '2.02', 's', '2.0193', 0.02)],
    ['another g inside a wide tolerance', num('A stone falls 20 m from rest. How many seconds does it take?', '2.02', 's', '2.0', 0.05)],
    ['a whole number asked for', num('A tank holds 50 L and fills at 3.5 L per minute. After how many minutes is it full, to the nearest whole number?', '14', 'min', '14.29')],
    ['significant figures asked for', num('What is 2/3 of 185, to 2 significant figures?', '120', '', '123.33', 5)],
    ['a key as exact as its digits', num('A tank holds 50 L and fills at 3.5 L per minute. After how many minutes is it full?', '14.3', 'min', '14.2857')],
    // The unit, spelled another way.
    ['a unit in words', num(SPEED, '3.43', 'm/s', '3.43 meters per second')],
    ['a unit with a power', num('A cart goes from 0 to 6 m/s in 2 s. What is its acceleration?', '3', 'm/s^2', '3 m/s²')],
    ['a unit with a negative power', num('A cart goes from 0 to 6 m/s in 2 s. What is its acceleration?', '3', 'm/s^2', '3 m s^{-2}')],
    ['degrees', num('Two angles of a triangle are 50° and 60°. How large is the third?', '70', '°', '70 degrees')],
    ['percent', num('What percentage of 40 is 10?', '25', '%', '25%')],
    ['money', num('A book costs €4 and a pen €1. What do they cost together?', '5', 'euro', '€5')],
    ['a unit only the question names', num(TRIANGLE, '13', '', '13 cm')],
    ['a counted thing the question names', num('A shelf holds 3 rows of 4 books. How many books is that?', '12', '', '12 books')],
    // Typed gaps and choices.
    ['a gap: a decimal for a fraction', fill('The probability of heads with a fair coin is ___.', '1/2', '0.5')],
    ['a gap: a trailing zero', fill('Divided over two people, three litres is ___ litres each.', '1.5', '1.50')],
    ['a gap: a symbol before it', fill('The slope of the line through (0, 1) and (4, 4) is ___.', '0.75', 'm = 0.75')],
    ['a gap: the unit in words', fill('Light needs about eight ___ from the Sun to the Earth; written with its number:', '8 minutes', '8 min')],
    ['a gap: TeX', fill('Half of a third is ___.', '1/6', '$\\frac{1}{6}$')],
    ['a choice: TeX left out', choice('What is the slope through (0, 1) and (4, 4)?', ['$\\frac{3}{4}$', '$\\frac{4}{3}$', '3', '4'], '3/4')],
    ['a choice: a sentence', choice(TRIANGLE, ['13 cm', '17 cm', '7 cm', '60 cm'], 'The longest side is 13 cm')],
    ['a choice: copied exactly', choice(TRIANGLE, ['13 cm', '17 cm', '7 cm', '60 cm'], '13 cm')],
    ['a conclusion after the working', num('What is 10 / 3 to two decimals?', '3.33', '', '10 / 3 = 3.333..., which rounds to 3.33')],
    ['the last sentence after the working', num('What is the median of 14, 3, 9, 5, 12 and 8?', '8.5', '', 'Sorted: 3, 5, 8, 9, 12, 14. The median is (8 + 9)/2 = 8.5')],
    ['a verb before it', num('A meeting starts at 9:50 and ends at 10:35. How many minutes is that?', '45', 'minutes', 'It takes 45 minutes.')],
    ['square centimetres in words', num('A rectangle is 9 cm by 6 cm. What is its area?', '54', 'cm²', 'The area is 54 square centimetres.')],
    ['TeX inside a sentence', num('What is the slope of the line through (1, 2) and (3, 7)?', '2.5', '', 'The slope is $\\frac{5}{2}$.')],
    ['a grouped number with its currency in Russian', num('Товар стоил 1000 рублей и подорожал на 15%. Сколько он стоит теперь?', '1150', 'руб.', 'Получится 1 150 рублей.')],
    ['a dot that groups thousands', num('What are twelve payments of 200 euros together?', '2400', '€', 'Together that is € 2.400.')],
    ['cents, by name', num('How many cents are in half a euro?', '50', '', '50 cents')],
    ['per cent, in words', num('What per cent of 8 is 4?', '50', '', '50 per cent')],
    ['hundreds, where they are counted', num('How many hundreds are in 4,500?', '45', '', '45 hundreds')],
    ['millions, where they are asked for', num('A city of 2 million people gains 3 million. How many million is that?', '5', '', '5 million')],
    ['ten digits, grouped', num('What is the largest signed 32-bit integer?', '2147483647', '', '2,147,483,647')],
    ['twenty digits, written the same', num('What is the largest unsigned 64-bit integer?', '18446744073709551615', '', '18446744073709551615')],
    ['what a binary fraction loses', num('What is 0.1 + 0.2?', '0.3', '', '0.30000000000000004')],
    ['three figures of a very large number', num('A star has a mass of 1.0212e25 kg. Give it to 3 significant figures.', '1.02e25', 'kg', '1.0212e25')],
    ['three decimals before a power', num('How many particles are in one mole, to 3 significant figures?', '6.02×10^23', '', '6.022 × 10^23')],
    ['half-way up', num('What is 27/2, to the nearest whole number?', '14', '', '27/2 = 13.5')],
    ['rounded up to a power of ten', num('What is 12.45 × 8, to 2 significant figures?', '100', '', '99.6')],
    ['rounded down to a power of ten', num('What is 13 × 8, to 2 significant figures?', '100', '', '104')],
    ['one figure, up to ten', num('What is 4.8 × 2, to 1 significant figure?', '10', '', '9.6')],
    ['German: Dezimalstellen', { ...num('Runde 24/7 auf zwei Dezimalstellen.', '3.43', '', '3,43'), locale: 'de' }],
    ['Dutch: significant figures', inDutch(num('Hoeveel is 2/3 van 185, in 2 significante cijfers?', '120', '', '123,33'))],
    ['the nearest ten-thousandth', num('Round 0.123456 to the nearest ten-thousandth.', '0.1235', '', '0.123456')],
    ['a gap for a fraction, "about" in passing', fill('A question about thirds: 1 - 1/3 = ___', '2/3', '2/3 ≈ 0.667')],
    ['the nearest ten thousand', num('A town has 312,345 people. How many is that to the nearest ten thousand?', '310000', '', '312,345')],
    ['the nearest hundred, of thousands', num('What is 3 × 1115, to the nearest hundred?', '3300', '', '3345')],
    ['Russian: ohms', num('Чему равно сопротивление при 10 В и 2 А?', '5', 'Ω', '5 Ом')],
    ['a small length', num('Convert 0.5 pm to metres.', '5e-13', 'm', '5 × 10^-13 m')],
    ['miles, where the box shows none', num('A train covers 60 miles in an hour. How many miles does it cover in 2 hours?', '120', '', '120 miles')],
    ['German: "also" that concludes', num('Wie groß ist die Fläche von 3 cm mal 4 cm?', '12', 'cm²', '12 cm². Die Fläche ist also 12 cm².')],
    ['German: "also" after its working', num('Wie viel ist 3 + 4?', '7', '', '7: 3 + 4 ergibt also 7.')],
    ['a reason that says "also" of no number', num('What is 3 + 4?', '7', '', 'x = 7. Both numbers are also positive.')],
    ['a reason that subtracts the answer', num('What is 4 - 2?', '2', '', '2, because 4 - 2 = 2')],
    ['a reason with both sides and the other sides', num(TRIANGLE, '13', 'cm', '13, because the other sides are 5 and 12')],
];

const WRONG_KEYS = [
    // Another value.
    ['another number', num(TRIANGLE, '17', 'cm', '13')],
    ['another number in a sentence', num(TRIANGLE, '17', 'cm', 'The longest side is 13 cm')],
    ['the sign', num(VERTEX, '2.8', '', 'c = -14/5 = -2.8')],
    ['ten times too much', num(SPEED, '34.3', 'm/s', '3.43')],
    ['a digit too few', num('What is 25 times 21?', '52', '', '525')],
    ['the first number of the working', num(CIRCLE, '13', '', 'd = 13 - 4 = 9')],
    ['a number that only stands in the reason', num(CIRCLE, '4', '', 'The shortest distance is 9: the circle has center (-5, 2) and radius 4')],
    ['one off on a count', num('How many edges does a cube have?', '11', '', '12')],
    ['one off on a count, in words around it', num('How many edges does a cube have?', '13', '', 'A cube has 12 edges')],
    ['the fraction turned over', num(SLOPE, '4/3', '', '3/4')],
    ['a mixed number read as one fraction', num('What is 5 divided by 2?', '10.5', '', '2 1/2')],
    ['a whole number cut off', num('A wire of 12 V has a resistance of 5 ohms. What current flows?', '2', 'A', '2.4 A')],
    ['the power left out', num('How many metres are there in 3 km?', '3', 'm', '3 × 10^3')],
    ['a power with the other sign', num('How many metres is 3 mm?', '3000', 'm', '3 × 10^-3')],
    // Not a value at all.
    ['"at least"', num('How many people must agree?', '13', '', 'at least 13')],
    ['"is not"', num(TRIANGLE, '13', 'cm', 'The longest side is not 13')],
    ['"less than"', num('How many seconds may it take?', '13', 's', 'less than 13')],
    ['two answers', num('Solve x^2 = 9.', '3', '', 'x = 3 or x = -3')],
    ['plus and minus', num('Solve x^2 = 9.', '3', '', 'x = ±3')],
    ['a range', num('How many people fit in?', '3', '', '3-4')],
    ['an answer taken back', num(CIRCLE, '9', '', '9. Wait, the radius is 5, so 8')],
    ['two unknowns', num('Solve x + y = 7, x - y = 1. What is y?', '4', '', 'x = 4, y = 3')],
    // The unit.
    ['another unit than the box shows', num(TRIANGLE, '13', 'm', '13 cm')],
    ['metres for centimetres', num(TRIANGLE, '13', 'cm', '13 m')],
    ['the unit converted, the key not', num('A track is 2.5 km long. How many metres is that?', '2.5', 'm', '2500 m')],
    ['kilometres per hour for metres per second', num('A car covers 100 m in 5 s. How fast is it?', '20', 'km/h', '20 m/s')],
    ['a power missing from the unit', num('A cart goes from 0 to 6 m/s in 2 s. What is its acceleration?', '3', 'm/s', '3 m/s^2')],
    ['mega and milli', num('A plant delivers 5 MW. What is its power?', '5', 'mW', '5 MW')],
    ['a fraction for a percentage', num('What percentage of 40 is 10?', '0.25', '%', '25%')],
    ['a unit nothing in the question names', num('A crate weighs as much as 4 bags of 5 kg. What does it weigh?', '20', '', '20 lb')],
    // The rounding.
    ['one decimal where two are asked', num(SPEED, '3.4', 'm/s', '3.43')],
    ['four decimals where two are asked', num(SPEED, '3.4286', 'm/s', '3.43')],
    ['rounded the wrong way', num(SPEED, '3.42', 'm/s', '24/7 ≈ 3.43')],
    ['cut off, not rounded', num('What is 200/3, to the nearest whole number?', '66', '', '67')],
    ['one decimal where a whole number is asked', num('What is 200/3, to the nearest whole number?', '66.7', '', '67')],
    ['two significant figures where three are asked', num('What is 2/3 of 185, to 3 significant figures?', '120', '', '123')],
    // Typed gaps and choices, where how it is written can be the answer.
    ['a gap: the unit missing', fill('With its unit, the longest side of a 5 cm, 12 cm right triangle is ___.', '13', '13 cm')],
    ['a gap: another unit', fill('With its unit, the longest side of a 5 cm, 12 cm right triangle is ___.', '13 m', '13 cm')],
    ['a gap: milli for mega', fill('Written with its unit, five million watts is ___.', '5 mW', '5 MW')],
    ['a gap: the decimal asked, the fraction given back', fill('Written as a decimal, 1/2 is ___.', '1/2', '0.5')],
    ['a gap: the fraction not simplified', fill('Simplified as far as it goes, 6/8 is ___.', '6/8', '3/4')],
    ['a gap: rounded where the exact value is asked', fill('The exact value of 24 divided by 7 is ___.', '3.43', '24/7 ≈ 3.43')],
    ['a gap: too few decimals', fill('Rounded to three decimals, 3.42999 is ___.', '3.43', '3.430')],
    ['a gap: two versions of a program', fill('The first version with the match statement is ___.', '3.1', '3.10')],
    ['a gap: two time signatures', fill('A bar with two groups of three eighth notes is written ___.', '3/4', '6/8')],
    ['a gap: another symbol', fill('The solution for y is ___.', 'y = 3', 'x = 3')],
    ['a choice: another option', choice(TRIANGLE, ['17 cm', '13 cm', '7 cm', '60 cm'], '13 cm')],
    ['a choice: an option that differs in its capitals', choice('Which is one million watts?', ['mW', 'MW', 'kW', 'W'], 'MW')],
    ['a choice: the same number in another unit', choice(TRIANGLE, ['13 m', '13 cm', '7 cm', '60 cm'], '13 cm')],
    ['a choice: a number with no unit', choice(TRIANGLE, ['13 m', '13 cm', '7 cm', '60 cm'], '13')],
    ['a choice: how many figures are written', choice('Which of these is written to four significant figures?', ['3.43', '3.430', '3.4', '3.4300'], '3.430')],
    ['a dot that groups thousands, read as a decimal', num('What are twelve payments of 200 euros together?', '2.4', '€', 'Together that is € 2.400.')],
    ['the other unknown', num('Given x + y = 7 and x - y = 1, what is x?', '3', '', 'x = 4, y = 3, so y = 3.')],
    ['a fraction where the decimal is asked', fill('Write three eighths as a decimal: ___.', '0.375', '3/8')],
    ['two answers after a semicolon', num('Solve x^2 = 9.', '3', '', '3; -3')],
    ['two lengths after a semicolon', num('How long are the two parts, in m?', '3', 'm', '3 m; 4 m')],
    ['two roots in a sentence', num('Solve x^2 - 8x + 15 = 0.', '3', '', 'The roots are 3; 5')],
    ['two numbered roots', num('Solve x^2 - 5x + 6 = 0.', '2', '', 'x₁ = 2; x₂ = 3')],
    ['a second root after the bare first', num('Solve x^2 - 5x + 6 = 0.', '2', '', '2; x2 = 3')],
    ['a second value after "then"', num('Which values does the counter show?', '2', '', '2; then 3')],
    ['more values after the first', num('Which values does the counter show?', '2', '', '2; 3 and 4')],
    ['"about" that asks for no rounding', num('A 4.8 N force acts 0.5 m from a pivot. What is the moment about the pivot?', '2', 'N·m', '2.4')],
    ['"round" that asks for no rounding', num('Twelve people share five pizzas at a round table. How many tables of 5 are needed?', '2', '', '2.4')],
    ['a second value called another', num('Which values solve it?', '2', '', '2; another is 3')],
    ['a second value in the next sentence', num('Solve x^2 = 4.', '2', '', 'x = 2. It can also be -2.')],
    ['millions the box does not show', num('A city of 2 million people gains 3 million. How many people live there now?', '5', '', '5 million')],
    ['a second value that could be', num('Solve x^2 = 4.', '2', '', 'x = 2. It could also be -2.')],
    ['a second value there is', num('Solve x^2 = 4.', '2', '', 'x = 2. There is also -2.')],
    ['a second value after its letter', num('Solve x^2 = 4.', '2', '', '2; x can also be -2')],
    ['two solutions, listed', num('Solve x^2 = 4.', '2', '', 'x = 2. The equation has two solutions: 2 and -2.')],
    ['both named after the first', num('Solve x^2 = 4.', '2', '', 'x = 2. Both 2 and -2 satisfy it.')],
    ['the negative one', num('Solve x^2 = 4.', '2', '', 'x = 2. The negative one is -2.')],
    ['the same for its negative', num('Solve x^2 = 4.', '2', '', 'x = 2; the same holds for -2.')],
    ['two different roots, listed', num('Solve x^2 - 5x + 6 = 0.', '2', '', 'x = 2. It holds for 2 and 3.')],
    ['millions where thousands are counted', num('How many thousands are in 3 million?', '3', '', '3 million')],
    ['billions where millions are asked for', num('A country spends 2 billion euros. How much is that in millions?', '2', '', '2 billion')],
    ['one off in ten digits', num('What is the largest signed 32-bit integer?', '2147483647', '', '2147483648')],
    ['one off at the end of the working', num('What is the largest unsigned 32-bit integer?', '4294967296', '', '2^32 - 1 = 4294967295')],
    ['one off past what a number holds', num('What is the largest unsigned 64-bit integer?', '18446744073709551616', '', '18446744073709551615')],
    ['the upper bound', num('A rod is 8 m long, measured to the nearest metre. What is its upper bound?', '8', 'm', '8.5')],
    ['the lower bound', num('A mass is 40 g to the nearest gram. What is the lower bound of the mass?', '40', 'g', '39.5')],
    ['the upper bound of one decimal', num('A line is 8.5 cm to 1 decimal place. What is its upper bound?', '8.5', 'cm', '8.55')],
    ['the smallest it could be', num('Rounded to the nearest hundred, a number is 400. What is the smallest it could be?', '400', '', '350')],
    ['the smallest possible time', num('A time is recorded as 12 s to the nearest second. What is the smallest possible time?', '12', 's', '11.5 s')],
    ['Dutch: the upper bound', inDutch(num('Een lengte is 8 cm, afgerond op hele centimeters. Wat is de bovengrens?', '8', 'cm', '8,5'))],
    ['a mean of measured lengths', num('Three rods, each measured to the nearest cm, are 7 cm, 8 cm and 10 cm long. What is their mean length?', '8', 'cm', '8.33')],
    ['half-way down', num('What is 27/2, to the nearest whole number?', '13', '', '27/2 = 13.5')],
    ['a gap: the number before it is rounded', fill('Round 3.43 to the nearest whole number: ___', '3.43', '3.43 ≈ 3')],
    ['one decimal short of a ten-thousandth', num('Round 0.123456 to the nearest ten-thousandth.', '0.123', '', '0.1235')],
    ['one decimal short of a hundred-thousandth', num('Round 0.1234564 to the nearest hundred-thousandth.', '0.1235', '', '0.12346')],
    ['a key with a figure too many, tolerance wide', num('What is 49.9 × 2, to 2 significant figures?', '104', '', '99.8', 5)],
    ['a power of ten, one figure short', num('What is 48 × 2, to 2 significant figures?', '100', '', '96')],
    ['a power of ten below one', num('What is 0.48 × 2, to 2 significant figures?', '1.0', '', '0.96')],
    ['a power of ten for half of it', num('What is 26 × 20, to 1 significant figure?', '1000', '', '520')],
    ['a negative power of ten', num('What is -48 × 2, to 2 significant figures?', '-100', '', '-96')],
    ['"significant" that asks for no figures', inDutch(num('Na een significante prijsverhoging kost een kaartje van 100 euro 40% meer. Hoeveel euro is dat?', '100', 'euro', '140'))],
    ['German: one decimal where two are asked', { ...num('Runde 24/7 auf zwei Dezimalstellen.', '3.4', '', '3,43'), locale: 'de' }],
    ['the nearest hundred where hundred thousand is asked', num('A city has 312,345 people. How many is that to the nearest hundred thousand?', '312300', '', '312,345')],
    ['the smallest that rounds to it', num('What is the smallest number that rounds to 3.5 to 1 decimal place?', '3.5', '', '3.45')],
    ['one more value', num('Which values solve it?', '2', '', '2; one more is 3')],
    ['a value that works too', num('Solve x^2 = 4.', '2', '', 'x = 2. The value -2 works too.')],
    ['the other root', num('Solve x^2 = 4.', '2', '', 'x = 2. The other root is -2.')],
    ['Dutch: a second value', inDutch(num('Los op: x^2 = 4.', '2', '', 'x = 2. Er is ook -2.'))],
    ['millions, shortened', num('2 mln plus 3 mln people: how many people?', '5', '', '5 mln')],
    ['a dozen the box does not show', num('A box holds 2 dozen eggs and a tray 3 dozen. How many eggs is that?', '5', '', '5 dozen')],
    ['the nearest centimetre, a key in whole metres', num('How long is the side, in metres, to the nearest centimetre?', '3', 'm', '3.16')],
    ['a small length written as nothing', num('Convert 0.5 nm to metres.', '0', 'm', '5e-10 m')],
    ['a small length, another one', num('Convert 0.5 pm to metres.', '3e-13', 'm', '5e-13 m')],
    ['a value taken back', num('How many vowels are there?', '5', '', '5; but really 6')],
    ['the first of two sentences', num('What are the two values?', '3', '', 'The first is 3. The second is 4.')],
    ['the end of a ratio', num('What is the ratio of boys to girls?', '4', '', '3:4')],
    ['the end of a ratio with its name', num('What is the ratio of boys to girls?', '4', '', 'ratio 3:4')],
    ['the end of a time', num('At what time does the train arrive?', '30', '', '5:30')],
    ['a gap: the end of a ratio', fill('A wide screen is ___.', '9', '16:9')],
    ['a factorial', num('In how many orders can five books stand?', '5', '', '5!')],
    ['a comma that groups thousands, for one', num('How many metres are in a kilometre?', '1', '', '1,000')],
    ['...with its unit', num('How far is a kilometre and a half, in m?', '1.5', 'm', '1,500 m')],
    ['a decimal point, for thousands', num('What is the ratio of the two lengths?', '1234', '', '1.234')],
    ['a gap: a comma that groups against a decimal point', fill('Together that is ___ m.', '1.250', '1,250')],
    ['Dutch: a dot that groups thousands, for one', inDutch(num('Hoeveel meter is anderhalve kilometer?', '1.5', 'm', '1.500 m'))],
    ['Dutch: a decimal comma, for thousands', inDutch(num('Wat is de verhouding?', '1250', '', '1,250'))],
    ['a decimal comma in the question, no course language', num('Hoeveel meter is 1,25 km?', '1.25', 'm', '1.250 m')],
    ['a gap: a unit below the line', fill('The unit is written 5 ___.', '5 J/(s·m)', '5 (J/s)·m')],
    ['a gap: two versions, the word not said', fill('Structural pattern matching came to Python in ___.', '3.1', '3.10')],
    ['the number the solver rules out', num('How many edges does a cube have?', '8', '', 'It is not 8, it is 12.')],
    ['a bound from the working', num('What is 7 × 6?', '40', '', 'Between 40 and 45, so 42.')],
];

const kept = async ({ said, q, locale }) => {
    says = JSON.stringify({ verdict: 'ok', answer: said, eliminable: 0, reason: 'worked out' });
    // As a writer's question reaches the check: through its format's own rules.
    const shaped = q.type === 'numeric' ? { ...normalizeQuestionFormat(q, {}), question: q.question, type: q.type } : q;
    const v = await verifyQuestion('Numbers', shaped, { locale });
    if (v.available === false) throw new Error(`the stub was not heard: ${v.reason}`);
    return v.ok;
};

section('right keys are kept, however the solver writes the number');
let refusedRight = 0;
for (const [name, row] of RIGHT_KEYS) {
    const ok = await kept(row);
    if (!ok) refusedRight++;
    check(`${name}: "${row.said}" confirms the key ${row.q.correct_answer}${row.q.unit ? ` ${row.q.unit}` : ''}`, ok);
}
section('wrong keys are still refused');
let passedWrong = 0;
for (const [name, row] of WRONG_KEYS) {
    const ok = await kept(row);
    if (ok) passedWrong++;
    check(`${name}: "${row.said}" disputes the key ${row.q.correct_answer}${row.q.unit ? ` ${row.q.unit}` : ''}`, !ok);
}
console.log(`\n  right keys refused: ${refusedRight} of ${RIGHT_KEYS.length}; wrong keys let through: ${passedWrong} of ${WRONG_KEYS.length}`);

// ---------------------------------------------------------------------------
section('the solver is told the box, and not the key');
says = JSON.stringify({ verdict: 'ok', answer: '3.43', eliminable: 0, reason: 'x' });
await verifyQuestion('Speed', { question: SPEED, type: 'numeric', correct_answer: '98765', unit: 'm/s', tolerance: 0.0123, explanation: 'x' }, {});
const boxed = seen.at(-1);
check('the unit beside the box is in the prompt', /ANSWER BOX: takes one number, in m\/s/.test(boxed.user), boxed.user.slice(0, 200));
check('...the number alone is asked for', /ANSWER BOX the number alone/.test(boxed.system));
check('...and neither the key nor its tolerance is', !/98765|0\.0123/.test(boxed.system + boxed.user));
await verifyQuestion('Speed', { question: SLOPE, type: 'multiple_choice', options: ['1', '2', '3', '4'], correct_answer: '1', explanation: 'x' }, {});
check('a question without a number box is asked as before', !/ANSWER BOX/.test(seen.at(-1).system + seen.at(-1).user));

// ---------------------------------------------------------------------------
const longAt = performance.now();
for (const run of ['`', '.', ')', ';', ' ', '5', '=', ',']) sameAnswer(`${run.repeat(20000)}x`, '5');
check('a reply of twenty thousand of one sign is read at once', performance.now() - longAt < 1000, `${Math.round(performance.now() - longAt)} ms`);

section('a learner\'s own answer is marked as it was');
// The quick accept (ai.js `checkAnswerWithAI`) reads `sameUpToFiller`: text, so
// none of these is waved through without the grader.
for (const [given, key] of [['m = 0.75', '0.75'], ['3.430', '3.43'], ['0.5', '1/2'], ['13 cm', '13'], ['13', '13 cm']]) {
    check(`"${given}" for "${key}" still goes to the grader`, sameUpToFiller(given, key) === false);
}
const box = { type: 'numeric', question: SPEED, correct_answer: '3.43', unit: 'm/s', tolerance: 0.005 };
for (const [given, want] of [['3.43', true], ['3,43', true], ['3.43 m/s', true], ['24/7', true], ['3.4', false], ['3.44', false], ['v = 3.43', true], ['v = 3.44', false]]) {
    check(`the number box marks "${given}" ${want ? 'right' : 'wrong'}`, gradeLocally(box, given) === want);
}

stub.close();
db.close();
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* Windows may hold the WAL */ }
console.log(`\n${fail ? 'FAILED' : 'PASSED'} — ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
