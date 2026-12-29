// A number as a learner types it. The browser imports this file too: both
// graders, the answer measures and the line under the box read one way.
//
// Generous about notation, strict about value. What it cannot read whole is
// null ("3 or 4" is not 3), and the box asks for it again before it is marked.
// A stored KEY is read by `parseNumber` (answerFormats.js), which stays as it
// is, so no key and no past mark changes with this file.
//
// No lookbehind: this ships to browsers that did not all have it.

const LONGEST = 100;

/** The zero of each script whose digits an interface language here is typed with, and the full-width ones. */
const ZEROS = [0x0660, 0x06f0, 0x0966, 0x0e50, 0xff10];
/** @param {string} ch */
const plainDigit = (ch) => {
    const code = ch.charCodeAt(0);
    const zero = ZEROS.find(z => code >= z && code < z + 10);
    return zero === undefined ? ch : String(code - zero);
};

const RAISED = '⁰¹²³⁴⁵⁶⁷⁸⁹';

/**
 * The text with one way to write each sign: ASCII digits, `-`, `^` for a raised power, `/` for a fraction.
 * @param {unknown} raw
 */
const inPlainSigns = (raw) => String(raw ?? '')
    .replace(/\p{Cf}/gu, '')
    .replace(/[٠-٩۰-۹०-९๐-๙０-９]/g, plainDigit)
    .replace(/[−‒–﹣－]/g, '-').replace(/٫|．/g, '.').replace(/，/g, ',').replace(/٬/g, "'").replace(/⁄/g, '/').replace(/[٪％]/g, '%')
    .replace(/[⁺⁻]?[⁰¹²³⁴-⁹]+/g, power => `^${[...power].map(c => (c === '⁻' ? '-' : c === '⁺' ? '' : RAISED.indexOf(c))).join('')}`).replace(/⁻/g, '^-')
    .replace(/[¼-¾⅐-⅞]/g, part => ` ${part.normalize('NFKC').replace('⁄', '/')} `)
    .replace(/\s+/g, ' ').trim();

// One number, longest form first. The groups say which marks only group.
const END = String.raw`(?!\d|[.,]\d)`;
const FORMS = [
    // 1,234.56 and, as India groups it, 12,34,567; 1.234,56
    { re: new RegExp(String.raw`^(?:\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3})\.\d+${END}`), group: /,/g, parts: ',' },
    { re: new RegExp(String.raw`^\d{1,3}(?:\.\d{3})+,\d+${END}`), group: /\./g, parts: '.' },
    // 1,000,000 and 1.000.000
    { re: new RegExp(String.raw`^(?:\d{1,3}(?:,\d{3}){2,}|\d{1,2}(?:,\d{2})+,\d{3})${END}`), group: /,/g, parts: ',' },
    { re: new RegExp(String.raw`^\d{1,3}(?:\.\d{3}){2,}${END}`), group: /\./g, parts: '.' },
    // Spaces, apostrophes or underscores between thousands (and between threes after the point); one decimal mark.
    { re: new RegExp(String.raw`^(?:(?:\d{1,3}(?:[ '’_]\d{3})+(?!\d)|\d+)(?:[.,](?:\d{3}(?: \d{3})*(?: \d{1,3})?(?!\d)|\d+)|[.,](?!\d))?|[.,]\d+)${END}`), group: /[ '’_]/g },
];
/** One mark before exactly three digits: a decimal in one country, thousands in the next. */
const EITHER = /^[1-9]\d{0,2}([.,])\d{3}$/;

/**
 * The number `s` starts with: its value, the value if its one mark parts
 * thousands (null when it cannot), that decimal mark, the mark that can only
 * part thousands in it, and the characters read.
 * @param {string} s
 */
function numberAtStart(s) {
    for (const { re, group, parts = '' } of FORMS) {
        const text = re.exec(s)?.[0];
        if (!text) continue;
        const either = EITHER.exec(text);
        const digits = text.replace(group, '').replace(',', '.');
        return {
            value: Number(digits),
            digits,
            thousands: either ? Number(text.replace(either[1], '')) : null,
            mark: /[.,]/.exec(text.replace(group, ''))?.[0] ?? '',
            parts,
            length: text.length,
        };
    }
    return null;
}

/** "3 1/2", "1,000 1/2": a whole number, a space and a fraction smaller than one. */
const MIXED = /^([1-9]\d{0,2}([ '’_,.])\d{3}(?:\2\d{3})*|\d+) ([1-9]\d*) ?\/ ?(\d+)(?!\d|[.,]\d)/;
/** "× 10^8". Pasted text loses the raised type ("2 × 105"), so the caret may be missing. */
const TIMES_POWER = /^ ?[×x*·⋅∙] ?10 ?(?:(?:\^|\*\*) ?\(?([-+]?\d+)\)?|([-+]\d+|[1-9]\d?)(?![\d.,]))/i;
const POWER = /^10 ?(?:\^|\*\*) ?\(?([-+]?\d+)\)?/;

/**
 * What stands after the number, when it can be a unit; null when it is more
 * maths, a second number or a sentence, and the number in front is not the answer.
 * @param {string} rest
 */
function unitOf(rest) {
    const unit = rest.trim();
    if (!unit) return '';
    if (/^(?:e(?!\p{L})|pi(?!\p{L})|π|x ?\d)/iu.test(unit) || /[,;:=<>+±≈?!√∞×]/.test(unit)) return null;
    if (!/^(?:[\p{L}∆%‰°℃℉$€£¥₽₴₹'’"″′(]|\/ ?\p{L})/u.test(unit)) return null;
    // The only digits a unit has are its powers: m/s2, m^-3.
    return /\d/.test(unit.replace(/[\p{L})]\^?\(?-?\d{1,2}(?!\d)\)?/gu, '')) ? null : unit;
}

/**
 * @typedef {object} TypedNumber
 * @property {number} value The number it is marked as.
 * @property {number | null} other The other number the same characters can mean ("1,250": 1250), or null.
 * @property {string} mark The decimal mark `value` was read with (the one in doubt, where there is another reading), '' for none.
 * @property {string} unit What was typed after the number.
 * @property {boolean} worked The value is not simply the digits typed (a mixed number, a fraction sign).
 */

/**
 * The number a learner typed, or null when the text is not one number.
 * @param {unknown} raw @returns {TypedNumber | null}
 */
export function typedNumber(raw) {
    if (String(raw ?? '').length > LONGEST) return null;
    let s = inPlainSigns(raw);
    // "v = 9.81", "v = s/t = 4": the name before the equals sign is no part of the number.
    // "x + 1 = 5" is an equation still to be solved, not an answer called x + 1.
    if (/^\p{L}[^=≈]*(?:[+*×·]|\/ ?\d| - |- ?\d)[^=≈]*[=≈]/u.test(s)) return null;
    const whole = s;
    for (let name; (name = /^[\p{L}∆][^=≈<>≤≥≠!]*[=≈] ?/u.exec(s));) s = s.slice(name[0].length);
    // "y = 3x" is a line, not the number 3.
    if (s !== whole && /\d ?[xyz]$/i.test(s)) return null;
    // "≈ 9.8", "5,-" (five euros flat), a closing full stop.
    s = s.replace(/^[=~≈≃]+ ?/, '')
        // "1.250,-": the mark before the dash is the decimal one, so the other only parts thousands.
        .replace(/(^|[^\d.,])([1-9]\d{0,2}([.,])\d{3}(?:\3\d{3})*)([.,])-+$/, (all, before, n, parts, last) => (parts === last ? all : before + n.replace(/\D/g, '')))
        .replace(/[.,]-+$/, '');
    // "1.250,": a stray comma, or the decimal one with nothing after it. No reader's own mark settles that.
    const unsure = /\.\d{3},$/.test(s);
    s = s.replace(/[.,;]$/, '');
    const front = /^([-+]?) ?[$€£¥₽₴₹]? ?([-+]?) ?/.exec(s) ?? ['', '', ''];
    if (front[1] && front[2]) return null;
    s = s.slice(front[0].length);
    const sign = front[1] === '-' || front[2] === '-' ? -1 : 1;

    /** @param {number} value @param {number | null} other @param {string} rest */
    const read = (value, other, rest, mark = '', worked = false) => {
        const unit = unitOf(rest);
        if (unit === null || !Number.isFinite(value)) return null;
        const second = other !== null && Number.isFinite(other) && other !== value ? sign * other : null;
        return { value: value === 0 ? 0 : sign * value, other: second, mark, unit, worked };
    };

    const power = POWER.exec(s);
    if (power) return read(Number(`1e${power[1]}`), null, s.slice(power[0].length));

    const mixed = MIXED.exec(s);
    if (mixed && Number(mixed[3]) < Number(mixed[4])) {
        const whole = Number(mixed[1].replace(/\D/g, ''));
        const value = whole + Number(mixed[3]) / Number(mixed[4]);
        // "2 100/300" is also 2100/300, the space between thousands: neither is guessed.
        const joined = mixed[3].length === 3 && /^\d{1,3}(?:\D\d{3})*$/.test(mixed[1])
            ? Number(`${whole}${mixed[3]}`) / Number(mixed[4]) : null;
        const same = joined !== null && Math.abs(joined - value) < 1e-9 * value;
        return joined !== null && !same ? null : read(value, null, s.slice(mixed[0].length), '', true);
    }

    const first = numberAtStart(s);
    if (!first) return null;
    const rest = s.slice(first.length);

    const exponent = /^e([-+]?\d+)/i.exec(rest);
    /** @param {string} n */
    const grouped = (n) => (first.thousands === null ? null : Number(`${first.thousands}e${n}`));
    if (exponent) return read(Number(`${first.digits}e${exponent[1]}`), grouped(exponent[1]), rest.slice(exponent[0].length), first.mark);
    const times = TIMES_POWER.exec(rest);
    if (times) {
        const n = times[1] ?? times[2];
        // Without the caret "2 × 105" may be the product it looks like.
        const product = times[1] === undefined && /^\d/.test(n) ? Number((first.value * Number(`10${n}`)).toPrecision(15)) : null;
        // Three numbers at once ("1,250 × 105") is no question to put.
        if (product !== null && first.thousands !== null) return null;
        // Which of the two it is has nothing to do with the decimal mark, so none is named.
        return read(Number(`${first.digits}e${n}`), product ?? grouped(n), rest.slice(times[0].length), product === null ? first.mark : '', times[1] === undefined);
    }

    const slash = /^ ?\/ ?(?=[\d.,])/.exec(rest);
    if (slash) {
        const under = numberAtStart(rest.slice(slash[0].length));
        // "0.234 5/6": digits after the point set apart, or a second number? Neither is guessed.
        if (!under || !under.value || /[.,]\d+ /.test(s.slice(0, first.length))) return null;
        // "1,234,567/1,234": the mark that parts thousands above does so below.
        for (const [a, b] of [[first, under], [under, first]]) {
            if (a.parts && a.parts === b.mark && b.thousands !== null) Object.assign(b, { value: b.thousands, thousands: null, mark: '' });
        }
        const joined = first.thousands === null && under.thousands === null ? null
            : (first.thousands ?? first.value) / (under.thousands ?? under.value);
        const same = first.thousands !== null && under.thousands !== null;
        // "1,250/2.500" is 500 to one reader and 0.0005 to the next, never the 0.5 both marks as decimals give.
        if (same && first.mark !== under.mark) return null;
        return read(first.value / under.value, same ? null : joined, rest.slice(slash[0].length + under.length),
            // The mark in doubt: "1.5/1,250" turns on the comma.
            (first.thousands === null && under.thousands !== null ? under.mark : first.mark) || under.mark);
    }
    return read(first.value, first.thousands, rest, unsure ? '' : first.mark);
}

/**
 * The number an answer is marked as, for both graders and the measures.
 * A stored key can be written in a way the key's parser misreads ("3×10⁸"): the
 * same text is still right, unless it was read as the other of its two numbers.
 * @param {unknown} answer @param {unknown} key The stored key. @param {number | null} keyValue What its parser made of it.
 * @returns {number | null}
 */
export function markedNumber(answer, key, keyValue) {
    const read = typedNumber(answer);
    const typed = String(answer ?? '').trim();
    if (typed && typed === String(key ?? '').trim() && read?.other !== keyValue) return keyValue;
    return read?.value ?? null;
}
