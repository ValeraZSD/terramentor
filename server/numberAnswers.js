/**
 * Numbers in an answer key, compared by value.
 *
 * For the answer-key CROSS-CHECK only (feedQuality.js `sameAnswer` and
 * `verifyQuestion`): a second solver writes "m = 0.75", "3.430" or "24/7 ≈
 * 3.43" where the key says 0.75 or 3.43, and compared as text a right key was
 * thrown away. A learner's own answer is never marked here (answerFormats.js
 * `gradeLocally`, ai.js `checkAnswerWithAI`).
 *
 * The reader is narrow on purpose: one number, with the label before it and the
 * unit after it, and nothing it does not understand. What it cannot read is
 * `null`, and the caller compares the text as before. A different unit, a unit
 * one side leaves out, another symbol's value or another rounding than the
 * question asked for is a different answer.
 */
import { getLanguage } from './language.js';
import { defaultTolerance, numericWindow, parseNumber, statedTolerance } from './answerFormats.js';

/**
 * One number as it was written. `decimals` is null where none were counted (a
 * fraction), `grouped` the other reading of "1,234" until `oneReading` settles it.
 * @typedef {{ value: number, decimals: number | null, grouped?: number }} Digits
 * @typedef {Digits & { notation: string, written: string, unit: string }} Value
 * @typedef {{ label: string, values: Value[] }} Quantity
 */

// ---- units -------------------------------------------------------------------

/** Unit names a solver writes out, to the symbol they stand for. */
const UNIT_NAMES = new Map(Object.entries({
    m: 'met(?:er|re)s?', km: 'kilomet(?:er|re)s?', cm: 'centimet(?:er|re)s?', mm: 'millimet(?:er|re)s?',
    s: 'sec(?:ond(?:e[ns]?|s)?)?s?|sekunden?', min: 'min(?:ute[ns]?|uut|uten)?s?', h: 'hours?|hrs?|uur|uren|stunden?|heures?',
    g: 'gram(?:me)?s?', kg: 'kilo(?:gram(?:me)?)?s?', mg: 'milligram(?:me)?s?',
    N: 'newtons?', J: 'joules?', kJ: 'kilojoules?', W: 'watts?', kW: 'kilowatts?', V: 'volts?', A: 'amp(?:ere|ère)?s?',
    Ω: 'ohms?|ом(?:а|ов|ів|и)?', Hz: 'hertz', kHz: 'kilohertz', Pa: 'pascals?', kPa: 'kilopascals?', K: 'kelvins?', C: 'coulombs?', T: 'teslas?', F: 'farads?',
    L: 'lit(?:er|re)s?', mL: 'millilit(?:er|re)s?', mol: 'moles?', rad: 'radians?|radialen',
    '°': 'deg(?:ree)?s?|graden|graad|grad|degrés?', '%': 'percent|procent|prozent',
    '€': 'euros?|eur', $: 'dollars?|usd', '₽': 'руб(?:л\\S*)?', 'km/h': 'kph|kmh',
}).map(([symbol, names]) => [symbol, new RegExp(`^(?:${names})$`, 'iu')]));

const SYMBOL = /^(?:(?:da|[QRYZEPTGMkhdcmµunpfazyrq])?(?:m|g|s|A|K|mol|cd|Hz|N|Pa|J|W|C|V|F|Ω|S|Wb|T|H|lm|lx|Bq|Gy|Sv|L|eV|bar|B|b|Wh|rad|M)|min|h|°|°C|°F|%|‰|€|£|¥|₽|\$)$/u;

/**
 * One factor of a unit as it is compared: its symbol, or the plain word without a plural s.
 * @param {string} word
 */
function unitFactor(word) {
    const w = word.replace(/^μ/, 'µ').replace(/^(m|c|d)?l$/, '$1L');
    if (SYMBOL.test(w)) return w;
    for (const [symbol, names] of UNIT_NAMES) if (names.test(w)) return symbol;
    return /^\p{L}{3,}$/u.test(w) && !/\p{Ll}\p{Lu}/u.test(w) ? w.toLowerCase().replace(/(?<=\p{L}{2})s$/u, '') : w;
}

/** @type {Record<string, string>} */
const SUPERSCRIPTS = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '⁻': '-', '⁺': '+' };

/**
 * A unit as its factors and their powers, sorted: "m/s²", "m s^-2" and "metres
 * per second^2" are one unit, "mW" and "MW" are two. '' for none, null for
 * text that is no unit.
 * @param {unknown} raw @returns {string | null}
 */
export function canonicalUnit(raw) {
    const u = cleaned(raw)
        .replace(/\b(?:degrees?|graden|grad)\s+celsius\b|°\s*C\b|℃|\bcelsius\b/giu, '°C')
        .replace(/\b(?:degrees?|graden|grad)\s+fahrenheit\b|°\s*F\b|℉/giu, '°F')
        .replace(/(?<!\p{L})(square|cubic|vierkante|kubieke)\s+(\p{L}+)/giu, (_, power, name) => `${name}^${/^[sv]/i.test(power) ? 2 : 3}`)
        .replace(/\bsquared\b/gi, '^2').replace(/\bcubed\b/gi, '^3')
        .replace(/\s+(?:per|pro|par)\s+/giu, '/')
        .replace(/\s*\^\s*/g, '^').replace(/\^\(([+-]?\d+)\)/g, '^$1')
        .replace(/(?<![().])[().]+$/, '').trim();
    if (!u) return '';
    const powers = new Map();
    // After a bracket, or with a slash inside one under a slash, what is above the line is not certain.
    if (/\)\s*[^\s)/]|\/\s*\([^)]*\//.test(u)) return null;
    let sign = 1;
    let rest = u.replace(/\*/g, '·');
    while (rest) {
        const m = /^(\/)?[\s·()]*((?:°[CF]?)|[%‰€£¥₽$]|[\p{L}Ωµ]+)(?:\^?([+-]?\d))?[\s·)]*/u.exec(rest);
        if (!m) return null;
        if (m[1]) sign = -1;
        const factor = unitFactor(m[2]);
        if (factor === 'km/h') { powers.set('km', 1); powers.set('h', -1); }
        else powers.set(factor, (powers.get(factor) || 0) + sign * (m[3] ? Number(m[3]) : 1));
        rest = rest.slice(m[0].length);
    }
    if (powers.size > 4) return null;
    return [...powers].filter(([, p]) => p).map(([f, p]) => `${f}^${p}`).sort().join(' ');
}

const SCALES = String.raw`(?:(?:hundred|thousand|million|billion|trillion|honderd|duizend|miljoen|miljard|biljoen|hundert|tausend|milliard|dozen|lakh|crore)(?:s|e|en|n)?|dozijn(?:en)?|dutzend|douzaines?|docenas?|mille|mil|mill[oó]n(?:es)?|milion[ei]|miliard[oi]|mln|mio|mld|mrd|bn|тыс|млн|млрд|тис|(?:тысяч|миллион|миллиард|дюжин|тисяч|мільйон|мільярд)\p{L}{0,3})`;
/** "5 million" where the box shows no unit is not 5... */
const SCALE = new RegExp(String.raw`(?<!\p{L})${SCALES}(?!\p{L})`, 'iu');
/** ...unless the question asks how many millions there are, or for a number in millions. */
const ASKED_SCALE = new RegExp(String.raw`(?<!\p{L})(?:how many|in|hoeveel|wie\s?viele|combien de|en|cu[aá]nt[oa]s|сколько|скільки|в|у)\s+(${SCALES})(?!\p{L})`, 'giu');
/** @type {[RegExp, number][]} */
const SCALE_SIZES = [
    [/^(?:hundred|honderd|hundert)/iu, 1e2], [/^(?:thousand|duizend|tausend|milles?$|mil$|тыс|тис)/iu, 1e3],
    [/^(?:million|miljoen|mill[oó]n|milion|mln|mio|миллион|млн|мільйон)/iu, 1e6],
    [/^(?:billions?$|bn|milliard|miljard|miliard|mld|mrd|миллиард|млрд|мільярд)/iu, 1e9], [/^(?:do[zuc]|dutz|дюж)/iu, 12],
];
/** @param {string} word */
const scaleSize = (word) => SCALE_SIZES.find(([words]) => words.test(word))?.[1] ?? word.toLowerCase();
/** Is this unit a scale word ("5 million") the question does not ask to count in? @param {unknown} stem @param {string} unit */
function unaskedScale(stem, unit) {
    const said = SCALE.exec(unit)?.[0];
    return !!said && ![...String(stem ?? '').matchAll(ASKED_SCALE)].some(m => scaleSize(m[1]) === scaleSize(said));
}

/** @param {string} unit */
const factorsOf = (unit) => unit.split(' ').map(f => f.slice(0, f.lastIndexOf('^')));
/** @param {string} unit */
const isKnownUnit = (unit) => unit !== '' && factorsOf(unit).every(f => SYMBOL.test(f));

// ---- one stated number ---------------------------------------------------------

/**
 * The text without what only typesets it: TeX, math delimiters, invisible characters, bold and ticks.
 * @param {unknown} raw
 */
function cleaned(raw) {
    let s = String(raw ?? '').normalize('NFC')
        .replace(/[\u00a0\u2009\u202f]/g, ' ').replace(/\u2064/g, '+').replace(/\p{Cf}/gu, '')
        .replace(/[−‒–]/g, '-')
        .replace(/^\s*(`+(?!`)|\*\*)(.+)\1\s*$/su, '$2')
        .replace(/\\\$/g, '＄');
    // An odd number of "$" is money ("$5"), an even one is maths ("$5$").
    s = (s.match(/\$/g) || []).length % 2 ? s : s.replace(/\$/g, '');
    return s.replace(/＄/g, '$')
        .replace(/\\(?:left|right|displaystyle)(?![A-Za-z])|\\[()[\]]/g, '')
        .replace(/\\[,;:! ]|\\q?quad(?![A-Za-z])|~/g, ' ')
        .replace(/\\(?:text|mathrm|textbf|mathbf|operatorname|boxed)\s*\{([^{}]*)\}/g, ' $1 ')
        .replace(/(?:([+-])\s*)?\\[dt]?frac\s*\{\s*([+-]?)([\d.,]+)\s*\}\s*\{\s*([\d.,]+)\s*\}/g,
            (_, a, b, n, d) => `${(a === '-') !== (b === '-') ? '-' : a === '+' ? '+' : ''}${n}/${d}`)
        .replace(/\\approx(?![A-Za-z])/g, '≈').replace(/\\times(?![A-Za-z])/g, '×').replace(/\\cdot(?![A-Za-z])/g, '·')
        .replace(/\\pm(?![A-Za-z])/g, '±').replace(/\\(?:Omega|ohm)(?![A-Za-z])/g, 'Ω').replace(/\\mu(?![A-Za-z])/g, 'µ')
        .replace(/\^\s*\{?\s*\\circ\s*\}?|\\degree(?![A-Za-z])/g, '°').replace(/\\%/g, '%')
        .replace(/\{,\}/g, ',').replace(/\^\s*\{\s*([+-]?\d+)\s*\}/g, '^$1')
        .replace(/[⁰¹²³⁴-⁹⁻⁺]+/g, (x) => `^${[...x].map(c => SUPERSCRIPTS[c]).join('')}`)
        .replace(/\s+/g, ' ').trim();
}

const DIGITS = String.raw`(?:\d{1,3}(?:[ '’]\d{3})+(?!\d)(?:[.,]\d+)?|\d+(?:[.,]\d+)*|[.,]\d+)`;
const NUMBER = new RegExp(String.raw`^([+-]?)\s*(?:(\d+)\s+(\d+)\s*/\s*(\d+)(?![\d.,])|(${DIGITS})\s*/\s*(${DIGITS})|(${DIGITS})(?:\s*[×x*·]\s*10\s*(?:\^|\*\*)\s*\(?([+-]?\d+)\)?|[eE]([+-]?\d+)(?!\p{L}))?)`, 'u');

/**
 * Digits with their separators: the value, how many decimals are written, and the value when the separator could be grouping ("1,234").
 * @param {string} raw @returns {Digits | null}
 */
function readDigits(raw) {
    const s = raw.replace(/[ '’]/g, '');
    const seps = s.match(/[.,]/g) || [];
    // Past 2^53 two whole numbers can read as one value.
    if (!seps.length) return Number.isSafeInteger(Number(s)) ? { value: Number(s), decimals: 0 } : null;
    if (seps.length === 1) {
        const [whole, part] = s.split(/[.,]/);
        const read = { value: Number(`${whole || 0}.${part}`), decimals: part.length };
        return /^[1-9]\d{0,2}[.,]\d{3}$/.test(s) ? { ...read, grouped: Number(whole + part) } : read;
    }
    const last = seps.at(-1);
    const grouping = seps[0];
    const mixed = last !== grouping;
    // Groups of three, or it is a version, a date or a list, not a number.
    const whole = mixed ? s.slice(0, s.lastIndexOf(last ?? '')) : s;
    if (seps.slice(0, mixed ? -1 : undefined).some(x => x !== grouping)) return null;
    if (!/^\d{1,3}(?:[.,]\d{3})+$/.test(whole)) return null;
    if (!Number.isSafeInteger(Number(whole.replace(/[.,]/g, '')))) return null;
    const part = mixed ? s.slice(s.lastIndexOf(last ?? '') + 1) : '';
    return { value: Number(whole.replace(/[.,]/g, '') + (part ? `.${part}` : '')), decimals: part.length };
}

/**
 * "13 cm", "-2.8", "24/7", "€5": `{ value, decimals, notation, unit }`, or null for anything else.
 * @param {string} text @returns {Value | null}
 */
function readNumberWithUnit(text) {
    let s = text.trim();
    let currency = '';
    const money = /^([+-]?)\s*([€£¥$])\s*(?=[\d.,])/.exec(s);
    if (money) { currency = money[2]; s = money[1] + s.slice(money[0].length); }
    const m = NUMBER.exec(s);
    if (!m) return null;
    const sign = m[1] === '-' ? -1 : 1;
    /** @type {Omit<Value, 'unit'>} */
    let read;
    if (m[2] !== undefined) {
        const [whole, top, bottom] = [m[2], m[3], m[4]].map(Number);
        if (!bottom || top >= bottom) return null;
        read = { value: whole + top / bottom, decimals: null, notation: 'mixed', written: `${whole} ${top}/${bottom}` };
    } else if (m[5] !== undefined) {
        const top = readDigits(m[5]);
        const bottom = readDigits(m[6]);
        if (!top || !bottom?.value || top.grouped || bottom.grouped) return null;
        read = { value: top.value / bottom.value, decimals: null, notation: 'fraction', written: `${top.value}/${bottom.value}` };
    } else {
        let n = readDigits(m[7]);
        if (!n) return null;
        const power = m[8] ?? m[9];
        // "6.022 × 10^23" groups no thousands.
        if (power !== undefined && /^\d\.\d{3}$/.test(m[7])) n = { value: n.value, decimals: n.decimals };
        if (power !== undefined && n.grouped) return null;
        read = power === undefined
            ? { ...n, notation: 'decimal', written: m[7] }
            // Its precision is the mantissa's, moved by the power.
            : { value: Number(`${n.value}e${Number(power)}`), decimals: (n.decimals ?? 0) - Number(power), notation: 'power', written: `${m[7]}e${Number(power)}` };
    }
    const tail = s.slice(m[0].length);
    // A power, a product or a second number is not a unit.
    if (/^\s*(?:[\^+*×=,:]|[-/]\s*[\d(])/.test(tail)) return null;
    const unit = currency && tail.trim() ? null : currency ? `${currency}^1` : canonicalUnit(tail);
    if (unit === null || !Number.isFinite(read.value) || /decimal|digit|figure|place|cijfer|stelle|знак|цифр/iu.test(unit)) return null;
    // Money has no third decimal: "€2.400" is two thousand four hundred.
    if (read.grouped && /[€£¥₽$]/u.test(unit)) read = { ...read, value: read.grouped, decimals: 0, grouped: undefined };
    return { ...read, value: sign * read.value, ...(read.grouped ? { grouped: sign * read.grouped } : {}), unit };
}

const ABOUT = /^(?:≈|(?:about|approximately|approx\.?|roughly|around|circa|ca\.|ongeveer|ungefähr|etwa|environ|aproximadamente|примерно|приблизительно|около|приблизно|близько|exactly|precisely|precies|genau|exactement|точно|ровно)(?=[\s\d.,-]))\s*/iu;
/**
 * Words that give a value, right before the number. "Is at least 13" and "is
 * not 13" do not match: the number does not follow.
 */
const GIVES = new RegExp(String.raw`^(?:(?:(.*\S)\s+)?(?:(?:is|are|ist|sind|est|es|è)(?:\s+(?:equal to|gelijk aan|gleich|égale? à|igual a))?`
    + '|equals|gives|takes|costs|weighs|has|have|gets?|needs|makes|contains|becomes|reads'
    + '|bedraagt|wordt|duurt|kost|weegt|heeft|hebt|krijgt?|beträgt|dauert|kostet|wiegt|hat|hast|ergibt|vaut|fait|coûte|dure'
    + '|равен|равна|равно|равны|составляет|составит|получится|получается|получим|будет|стоит|длится|весит|это|дорівнює|становить|буде|це'
    + String.raw`)\s+|(.*\S)\s*:\s*)(.+)$`, 'iu');
const NEGATED = /(?<!\p{L})(?:not|never|cannot|niet|nooit|geen|nicht|nie|kein\p{L}*|pas|jamais|не|нет|ні)(?!\p{L})|n['’]t(?!\p{L})/iu;
/** Where the reason starts: after a colon, a semicolon, a sentence, or "because". */
const REASON = /[:;]\s|\.\s+(?=\D)|\n|,?\s+(?=(?:because|since|omdat|want|weil|denn|car|parce|porque|потому|так как|бо|оскільки)\s)|\s+(?=\((?:rounded|afgerond|gerundet|exactly|approx))/giu;
/** The reason takes the answer back or adds a second one. */
const SECOND_THOUGHT = /^(?:or|and|also|but|of|en|maar|oder|und|aber|ou|et|mais|o|y|pero|или|и|но|або|і|та|але)\s|^(?:the\s+)?(?:second|other|another|otherwise|then|plus)\s|^\p{L}(?:_?\{?\p{N}{1,2}\}?)?\s*[=≈]|^[+-]?\d[\d.,]*\s+(?:and|or|en|of|und|oder|et|ou|и|или)\s+[+-]?\d|(?:^|\s)(?:wait|actually|correction|alternatively|instead|no,)(?=\s|,|$)/iu;
/** Words that bring in another value: "There is also -2", "-2 works too". German "also" only concludes, so the number beside it decides. */
const ANOTHER = /(?<!\p{L})(?:also|as well|another|one more|additionally|ook|nog\s+(?:een|één)|eveneens|auch|noch\s+ein\p{L}*|ebenfalls|aussi|également|encore\s+une?|también|otr[oa]s?|также|тоже|ещё|еще|друг(?:ой|ая|ое)|також|теж|ще|інш\p{L}*|too(?=\s*(?:[.,;!)]|$))|(?:the\s+)?(?:other|second)\s+(?:one|root|solution|answer|value|is))(?!\p{L})/giu;
/** More than one of them is spoken of. */
const SOLUTIONS = /(?<!\p{L})(?:(?<!square |cube )roots|solutions|oplossingen|wortels|lösungen|nullstellen|racines|soluciones|raíces|корни|корня|решени[яй]|корені|розв['’]язк[иі])(?!\p{L})/iu;
const LISTED = /([+-]?\d+(?:[.,]\d+)*)\s*(?:,|and|or|en|of|und|oder|et|ou|y|o|и|или|і|та|або)\s+(?=([+-]?\d+(?:[.,]\d+)*))/giu;
/** @param {string} n */
const plainNumber = (n) => Number(n.replace(',', '.'));
/**
 * Does the reason after an answer name another value for it: its negative, a
 * list it stands in ("2 and -2"), more than one solution, or a number beside
 * "also"?
 * @param {string} reason @param {number} value
 */
function namesAnother(reason, value) {
    if (SOLUTIONS.test(reason)) return true;
    // A minus after a number or a bracket subtracts.
    const signed = [...reason.matchAll(/(?<![\d\p{L})²³^]\s*)(?<![.,])[+-]?\d+(?:[.,]\d+)*|(?<=\p{L}\s+)-\d+(?:[.,]\d+)*/gu)].map(m => ({ at: m.index, n: plainNumber(m[0]) }));
    if (value !== 0 && signed.some(s => s.n === -value)) return true;
    for (const m of reason.matchAll(LISTED)) {
        const pair = [plainNumber(m[1]), plainNumber(m[2])];
        if (pair.includes(value) && pair[0] !== pair[1]) return true;
    }
    const all = [...reason.matchAll(/(?<![\d.,])(?:(?<![\d)]\s*)-)?\d+(?:[.,]\d+)*/gu)].map(m => ({ at: m.index, n: plainNumber(m[0]) }));
    return [...reason.matchAll(ANOTHER)].some(m => {
        const beside = all.find(s => s.at > m.index) ?? all.findLast(s => s.at < m.index);
        return beside !== undefined && Number.isFinite(beside.n) && beside.n !== value;
    });
}
/** What follows is the answer, and what came before it the working. */
const CONCLUSION = /(?:^|[\s,;(])(?:so|thus|hence|therefore|i\.e\.|(?:which )?rounds to|rounded to|dus|oftewel|afgerond op|daher|somit|gerundet auf|donc|soit|значит|то есть|итак|поэтому|следовательно|отже|тобто)[\s,:]+/giu;
const LETTER_LABEL = /(?:^|\s)(\p{L}(?:_?\{?[\p{L}\d]{1,3}\}?|\([^()]*\)|['′])?)$/u;

/** @param {string} t */
const bareNumber = (t) => readNumberWithUnit(t.trim().replace(ABOUT, '').replace(ABOUT, ''));

/**
 * One statement read whole: a number, "it is" a number, or a chain of "=" and "≈"; else null.
 * @param {string} text @returns {Quantity | null}
 */
function readStatement(text) {
    // "5!" is 120.
    if (/\d\s*!/.test(text)) return null;
    const s = text.trim().replace(/(?<![.,!;)])[.,!;)]+$/, (end) => (end.includes(')') && text.includes('(') ? end.replace(/(?<![.,!;])[.,!;]+$/, '') : '')).trim();
    const parts = s.split(/\s*[=≈]\s*/);
    let label = '';
    /** @type {Value[]} */
    let values = [];
    if (parts.length === 1) {
        const whole = bareNumber(s);
        if (whole) values = [whole];
        else {
            const m = GIVES.exec(s);
            // A label that states a number itself says two things, and "2:3" or "5:30" is no label.
            const subject = m?.[1] ?? m?.[2] ?? '';
            if (m?.[2] && (/\d$/.test(subject) || !/\p{L}/u.test(subject))) return null;
            if (!m || NEGATED.test(subject) || GIVES.test(subject) && /\d/.test(subject)) return null;
            const value = bareNumber(m[3]);
            if (!value) return null;
            values = [value];
            label = subject.trim();
        }
    } else {
        const last = bareNumber(parts[parts.length - 1]);
        if (!last || NEGATED.test(parts[0])) return null;
        if (!bareNumber(parts[0])) label = parts[0].trim();
        // "x = 1, y = 2" splits here.
        if (/\d\s*,\s*\D|,\s*\p{L}/u.test(label) || parts.slice(1, -1).some(p => /,\s*\p{L}/u.test(p))) return null;
        values = parts.map(bareNumber).filter(v => v !== null);
        const unit = last.unit || values.find(v => v.unit)?.unit || '';
        for (const v of values) if (!v.unit) v.unit = unit;
        // Steps that contradict each other state no answer.
        const slack = last.decimals === null ? 0 : 0.5 * 10 ** -last.decimals;
        if (values.some(v => v.unit === last.unit && !within(v.value, last.value, slack))) return null;
    }
    const symbol = LETTER_LABEL.exec(label);
    return { label: symbol && (symbol[1].length === label.length || parts.length > 1) ? symbol[1].replace(/[{}]/g, '') : '', values };
}

/**
 * The one number an answer states, or null. `values` is every form it is given
 * in ("c = -14/5 = -2.8" states two, equal to the precision of the later one);
 * `label` is the symbol it is the value of.
 *
 * What a conclusion says ("…, so 9 cm") is the answer. Without one it is the
 * first statement, whatever reason follows; working that states no value of its
 * own ("Sorted: 3, 5, 8.") leaves it to the last sentence.
 * @param {unknown} raw @returns {Quantity | null}
 */
export function readQuantity(raw) {
    // An answer is short; a reply that ran on states none.
    if (String(raw ?? '').length > 2000) return null;
    const s = cleaned(raw);
    if (!s || /[<>≤≥≠±∓]|\?/.test(s) || /(?:^|\s)(?:wait|actually|correction)(?=\s|,|$)/iu.test(s)) return null;
    for (const m of [...s.matchAll(CONCLUSION)].reverse()) {
        const said = s.slice(m.index + m[0].length);
        const read = readStatement(said);
        if (read) return read;
        // "(rounded to two decimals)" concludes nothing; "so 3 or 4" does.
        if (!/round|afgerond|gerundet/i.test(m[0]) && /\d/.test(said)) return null;
    }
    for (const m of s.matchAll(REASON)) {
        const before = s.slice(0, m.index);
        if (!/\d/.test(before)) continue;
        const after = s.slice(m.index + m[0].length).trim();
        // "5; 6" gives two values.
        if (after && (SECOND_THOUGHT.test(after) || bareNumber(after.split(/[;,.](?:\s|$)/)[0]))) return null;
        // "2. Boil" is an item of a list.
        if (/^\d{1,2}$/.test(before.trim()) && m[0].startsWith('.') && after) return null;
        const first = readStatement(before);
        if (first) return namesAnother(after, lastOf(first).value) ? null : first;
        const sentence = s.split(/[.\n]\s+(?=\D)/).at(-1);
        return sentence === s ? null : readStatement(sentence ?? '');
    }
    return readStatement(s);
}

/** Whether numbers around this text are written with a decimal comma: the course language says, or the question's own numbers do. */
function decimalComma(/** @type {string} */ language, /** @type {unknown} */ stem) {
    if (/(?<![\d.,])\d+,(?:\d{1,2}|\d{4,})(?![\d,])/.test(cleaned(stem))) return true;
    const code = getLanguage(language)?.code;
    return !!code && new Intl.NumberFormat(code).formatToParts(1.5).some(p => p.type === 'decimal' && p.value === ',');
}

/**
 * `readQuantity` with "1,250" settled to one value: in a decimal-point language
 * a comma groups and a dot does not. With a decimal comma either may be meant (a
 * solver often keeps the dot), a factor of a thousand apart, so it is null,
 * unless `twin`, the number on the other side, is written the very same way.
 * @param {unknown} raw @param {boolean} comma @param {string} [twin] @returns {Quantity | null}
 */
function oneReading(raw, comma, twin = '') {
    const q = readQuantity(raw);
    if (!q || !q.values.some(v => v.grouped !== undefined)) return q;
    if (comma && q.values.some(v => v.grouped !== undefined && v.written !== twin)) return null;
    return { ...q, values: q.values.map(({ grouped, ...v }) => (!comma && grouped !== undefined && v.written.includes(',') ? { ...v, value: grouped, decimals: 0 } : v)) };
}

// ---- what the question asks for ------------------------------------------------

const COUNTS = [
    ['0', 'zero|no'], ['1', 'one|één|een|eine?r?|une?|один|одного|одной|одну|одного'], ['2', 'two|twee|zwei|deux|dos|два|двух|двох|дві'],
    ['3', 'three|drie|drei|trois|tres|три|тр[её]х|трьох'], ['4', 'four|vier|quatre|cuatro|четыре|четыр[её]х|чотири|чотирьох'],
];
const COUNT = String.raw`(\d|${COUNTS.map(([, names]) => names).join('|')})`;
/** The question holds a number to work with, in digits or in words. */
const COUNTED = new RegExp(String.raw`\p{Nd}|(?<!\p{L})(?:${COUNTS.slice(2).map(([, names]) => names).join('|')}|five|six|seven|eight|nine|ten|half|thirds?|quarters?)(?!\p{L})`, 'iu');
const DECIMALS = new RegExp(String.raw`(?<![\p{L}\d.,])${COUNT}[\s-]+(?:decimals?(?:\s+places?)?|d\.?\s?p\b|places?\s+after|decimalen|cijfers?\s+achter|dezimal(?:stellen?|en)|nachkommastellen?|stellen?\s+nach|décimales?|chiffres?\s+après|decimales|cifras\s+decimales|десятичн|десятков|знак\S*\s+(?:после|після)|цифр\S*\s+(?:после|після))`, 'iu');
const FIGURES = new RegExp(String.raw`(?<![\p{L}\d.,])${COUNT}[\s-]+(?:signifi[ck]ant(?:en?)?[\s-]+(?:figures?|digits?|cijfers?|stellen?|ziffern?)|s\.?\s?f\b|chiffres?\s+significatifs?|cifras\s+significativas|значащ|значущ)`, 'iu');
/** @type {[RegExp, number][]} */
const PLACES = [
    [/nearest\s+(?:whole|integer|unit)|whole\s+number|heel\s+getal|gehelen|ganze\s+zahl|(?:à l'|au\s+nombre\s+)entier|número\s+entero|до\s+цел|до\s+ціл/iu, 0],
    [/nearest\s+tenth|tienden/iu, 1], [/nearest\s+(?:hundredth|cent)\b|honderdsten/iu, 2], [/nearest\s+thousandth|duizendsten/iu, 3],
    [/nearest\s+ten[\s-]+thousandth/iu, 4], [/nearest\s+hundred[\s-]+thousandth/iu, 5], [/nearest\s+millionth/iu, 6],
    [/nearest\s+ten[\s-]+thousand\b/iu, -4], [/nearest\s+hundred[\s-]+thousand\b/iu, -5], [/nearest\s+million\b/iu, -6],
    [/nearest\s+ten\b(?![\s-]+(?:thousand|million))|tientallen/iu, -1], [/nearest\s+hundred\b(?![\s-]+(?:thousand|million))|honderdtallen/iu, -2], [/nearest\s+thousand\b|duizendtallen/iu, -3],
];
const ROUNDS = /\bround|\bnearest|\bapprox|\babout\b|\broughly|\bestimate|afgerond|\brond\s|ongeveer|\bschat|gerundet|\brunde|ungefähr|\betwa\b|arrondi|environ|redonde|aproxim|округл|приблиз|примерно|≈/iu;
const MOST = 'smallest|largest|least|greatest|lowest|highest|shortest|longest|minimum|maximum|kleinste?|grootste|laagste|hoogste|minimale?|maximale?|größte?|niedrigste|höchste|petite?|grande?|наименьш\\p{L}*|наибольш\\p{L}*|минимальн\\p{L}*|максимальн\\p{L}*|найменш\\p{L}*|найбільш\\p{L}*';
const POSSIBLE = 'possible|could|can|might|mogelijke?|kan|kon|möglich\\p{L}*|kann|könnte|возможн\\p{L}*|может|можлив\\p{L}*|може';
/** It asks how far a rounded number may be off: 8.5 is the upper bound of 8, not a way to write it. */
const BOUNDS = new RegExp(String.raw`(?<!\p{L})(?:(?:upper|lower)\s+(?:bound|limit)s?|bounds|(?:boven|onder)grens|(?:obere|untere)\s+(?:grenze|schranke)|(?:верхн|нижн)\p{L}*\s+(?:границ|меж)\p{L}*|(?:${MOST})(?!\p{L})[^.?!]{0,60}(?<!\p{L})(?:${POSSIBLE})|(?:${POSSIBLE})(?!\p{L})[^.?!]{0,60}(?<!\p{L})(?:${MOST})|(?:${MOST})(?!\p{L})[^.?!]{0,60}\s(?:(?:that|which)\s+rounds?|d(?:at|ie)\s+afgerond|d(?:ie|as|er)\s+gerundet))(?!\p{L})`, 'iu');
const EXACT = /\bexact|\bprecies|\bgenau|\bточн/iu;

/** @param {string} word */
const countOf = (word) => {
    const w = word.toLowerCase();
    return /^\d$/.test(w) ? Number(w) : Number(COUNTS.find(([, names]) => new RegExp(`^(?:${names})$`, 'iu').test(w))?.[0]);
};

/**
 * The rounding a question asks for: `{ decimals }`, `{ figures }`, `{ some: true }` for one it only mentions, or null.
 * @param {unknown} stem @returns {{ decimals?: number, figures?: number, some?: true } | null}
 */
export function askedRounding(stem) {
    const s = String(stem ?? '');
    const figures = FIGURES.exec(s);
    if (figures && countOf(figures[1]) > 0) return { figures: countOf(figures[1]) };
    const decimals = DECIMALS.exec(s);
    if (decimals) return { decimals: countOf(decimals[1]) };
    if (ROUNDS.test(s)) {
        const place = PLACES.find(([words]) => words.test(s));
        return place ? { decimals: place[1] } : { some: true };
    }
    return null;
}

/**
 * Does the question itself name this unit, by symbol after a number or by name?
 * @param {unknown} stem @param {string} unit
 */
function stemNames(stem, unit) {
    const s = cleaned(stem);
    const words = s.match(/[\p{L}Ωµ]+|°[CF]?|[%‰€£¥₽$]/gu) || [];
    const named = new Set(words.filter(w => w.length > 2 || /\P{L}/u.test(w)).map(unitFactor));
    // One and two letters are a unit only where one stands: after a number, a
    // slash or an "in".
    for (const m of s.matchAll(/(?:\d\s*|\/\s*|\bin\s+|·\s*)([\p{L}Ωµ]{1,2})(?![\p{L}])/gu)) named.add(unitFactor(m[1]));
    return factorsOf(unit).every(f => named.has(f));
}

/** The value an answer ends on. @param {Quantity} q */
const lastOf = (q) => q.values[q.values.length - 1];

/**
 * The same value, give or take what binary fractions lose; whole numbers to the last digit (2147483647 is not 2147483648).
 * @param {number} a @param {number} b
 */
const near = (a, b) => a === b || !(Number.isInteger(a) && Number.isInteger(b)) && Math.abs(a - b) <= 1e-12 * Math.max(Math.abs(a), Math.abs(b));
/**
 * `numericWindow` without its fixed part, which half a picometre in metres would fall inside.
 * @param {number} a @param {number} b @param {number} slack
 */
const within = (a, b, slack) => Math.abs(a - b) <= slack * (1 + 1e-9) || near(a, b);

/** "y = 3" is no answer where the question asks for x. */
const ASKED_SYMBOL = /(?:what is|what's|find|solve for|value of|calculate|compute|determine|wat is|bereken|bepaal|waarde van|was ist|berechne|bestimme|quelle est|calcule[rz]?|чему равн\p{L}*|найд?ите|найди|знайд\p{L}+)\s+(?:the value of\s+|de waarde van\s+)?(\p{L}(?:_?[\p{L}\d]{1,3})?)(?=\s*(?:[?.,=]|$|if|when|als|wenn|si|если|якщо))/giu;
/** @param {string} label @param {unknown} stem */
function otherSymbol(label, stem) {
    if (!label) return false;
    const asked = [...cleaned(stem).matchAll(ASKED_SYMBOL)].map(m => m[1]);
    return asked.length > 0 && !asked.includes(label);
}

/**
 * Does the solver's `answer` name the key of a `numeric` question? True, false,
 * or null when it states no number this can read.
 *
 * The box takes one number and shows the unit beside it, so an answer without a
 * unit is in that unit, and one with a unit must name the same one (or, where
 * the box shows none, one the question names). How close is what the question
 * grants a learner (`tolerance`), held to the rounding it asks for: a key with
 * more digits than asked would mark a rightly rounded answer wrong. Where the
 * question never speaks of rounding and gives no wider tolerance, a key may
 * still be rounded as its digits say, by a fortieth of itself at most: 14 for
 * 14.29, never 2 for 2.4.
 * `language` is the course language's code (`oneReading`).
 * @param {unknown} answer @param {{ question?: string, correct_answer?: string, unit?: string | null, tolerance?: unknown }} question
 * @param {{ language?: string }} [course]
 */
export function numberKeyAgrees(answer, question, { language = '' } = {}) {
    const said = oneReading(answer, decimalComma(language, question?.question), String(question?.correct_answer ?? '').trim());
    const key = parseNumber(question?.correct_answer);
    if (!said || key === null || otherSymbol(said.label, question.question)) return null;
    const boxUnit = canonicalUnit(question.unit ?? '');
    const v = lastOf(said);
    if (v.unit && (boxUnit ? v.unit !== boxUnit : unaskedScale(question.question, v.unit) || !stemNames(question.question, v.unit))) return false;
    const asked = askedRounding(question.question);
    const written = defaultTolerance(question.correct_answer);
    const stated = statedTolerance(question.tolerance);
    const tolerance = Number.isFinite(stated) && stated >= 0 ? stated : written;
    const widened = tolerance > numericWindow(written);
    if (near(v.value, key)) return true;
    if (BOUNDS.test(question.question ?? '')) return false;
    if (asked && !asked.some) {
        // Figures count from the smaller of the two: 99.6 rounds to 100 in two, 96 does not.
        const unitAt = (/** @type {number} */ size) => 10 ** -(asked.decimals ?? (asked.figures ?? 0) - 1 - Math.floor(Math.log10(size || 1)));
        const own = unitAt(Math.abs(key));
        if (Math.abs(Math.round(key / own) * own - key) > 1e-12 * Math.abs(key)) return false;
        const unit = unitAt(Math.min(Math.abs(key), Math.abs(v.value)));
        // Half-way goes up: 13.5 is 14 as a whole number, not 13.
        const off = Math.abs(v.value - key);
        if (!widened && Math.abs(off - 0.5 * unit) <= 1e-9 * unit && Math.abs(key) < Math.abs(v.value)) return false;
        return within(v.value, key, widened ? tolerance : 0.5 * unit);
    }
    const slack = !widened ? Math.min(tolerance, Math.abs(key) / 40) : tolerance;
    return within(v.value, key, slack);
}

// Where two ways to write one value are two answers: a version, a chapter, a
// time signature, a count of significant figures.
const WRITTEN_FORM = /\bas an? (?:decimal|fraction|percentage|mixed number)|\bals (?:een )?(?:decimaal|kommagetal|breuk|dezimalzahl|bruch)|в виде|у вигляді|version|versie|верси|версі|\brelease|\bchapter|hoofdstuk|kapitel|chapitre|\bsection\b|paragraaf|time signature|maatsoort|taktart|significant|signifikant|значащ|значущ|\bnotation|notatie|\bdate\b|\bdatum|\bratio\b|\bscore\b/iu;

/**
 * Every value the question itself states.
 * @param {unknown} stem
 */
function stemValues(stem) {
    const s = cleaned(stem);
    const out = [];
    for (const m of s.matchAll(new RegExp(String.raw`(?<![\p{L}\d.,/])[+-]?(?:\d+\s+\d+\s*/\s*\d+|${DIGITS}\s*/\s*${DIGITS}|${DIGITS}(?:\s*[×x*·]\s*10\s*\^\s*[+-]?\d+)?)`, 'gu'))) {
        const n = NUMBER.exec(m[0]) && readNumberWithUnit(m[0]);
        if (n) out.push(n.value, ...(n.grouped !== undefined ? [n.grouped] : []));
    }
    return out;
}

/**
 * Do two written answers state the same number? True; false when they read alike
 * as text and are two quantities ("5 MW", "5 mW"); null when this cannot tell,
 * and the text decides.
 *
 * Exact, both ways: the same value, the same unit (none is not some), and no
 * other symbol's. A value written another way ("0.5" for "1/2", "3.430" for
 * "3.43") is the same answer unless the question is about how it is written: it
 * states that value itself, asks for a rounding, or numbers something. For a
 * choice, `options` must not hold another option that fits as well. `language`
 * is the course language's code (`oneReading`).
 * @param {unknown} answer @param {unknown} key @param {{ stem?: string, options?: string[] | null, language?: string }} [asked]
 */
export function sameQuantity(answer, key, { stem = '', options = null, language = '' } = {}) {
    const comma = decimalComma(language, stem);
    const said = oneReading(answer, comma, readQuantity(key)?.values.at(-1)?.written);
    const kept = oneReading(key, comma, readQuantity(answer)?.values.at(-1)?.written);
    if (!said || !kept) return null;
    if (said.label && (kept.label ? said.label !== kept.label : otherSymbol(said.label, stem))) return null;
    const k = lastOf(kept);
    const units = lastOf(said);
    if (units.unit !== k.unit) {
        const twins = units.unit.toLowerCase() === k.unit.toLowerCase();
        return twins && isKnownUnit(units.unit) && isKnownUnit(k.unit) ? false : null;
    }
    /** @param {Value} v */
    const equal = (v) => v.unit === k.unit && near(v.value, k.value);
    const match = said.values.filter(equal);
    /** @param {Value} v */
    const plain = (v) => String(v.written).replace(',', '.').replace(/[ '’]/g, '');
    // "1,250" and "1.250" are one text and two values.
    if (!match.length) return plain(units) === plain(k) ? false : null;
    if (!match.some(v => plain(v) === plain(k))) {
        // 3/4 and 6/8 are two answers (a time signature, a fraction to simplify).
        if (k.notation === 'fraction' && match.every(v => v.notation === 'fraction')) return null;
        // "3.10" for "3.1" in a question with no number in it is a name (a version, a section).
        if (!k.unit && stem && !COUNTED.test(stem) && match.every(v => v.notation === 'decimal') && k.notation === 'decimal') return null;
        if (askedRounding(stem) || WRITTEN_FORM.test(stem) || stemValues(stem).some(x => near(x, k.value))) return null;
    }
    // "24/7 ≈ 3.43" is no agreement with 3.43 where the exact value is asked.
    if (EXACT.test(stem) && said.values.some(v => !near(v.value, k.value))) return null;
    // "3.43 ≈ 3" rounds to 3, not to 3.43.
    const rounding = askedRounding(stem);
    if (rounding && !rounding.some && !equal(units)) return null;
    if (Array.isArray(options)) {
        const fits = options.filter(o => {
            const other = oneReading(o, comma)?.values.at(-1);
            return other && said.values.some(v => v.unit === other.unit && near(v.value, other.value));
        });
        if (fits.length > 1) return null;
    }
    return true;
}
