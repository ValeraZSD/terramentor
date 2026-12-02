#!/usr/bin/env node
// date-field-gates.mjs — every date field stops at a four-digit year.
//
// A native date field with no `max` lets Chromium's year segment run to six
// digits (its own limit is 275760), so the Projects card's deadline could be
// typed as "01.01.222225". The server refuses such a date, but the field
// should not take it in the first place. A `max` with a four-digit year keeps
// the segment to four digits.
//
//   1. `TextInput` (src/components/ui/Field.tsx) gives a date field without its
//      own `max` the last date, `LAST_DATE`, which has a four-digit year.
//   2. Every raw `<input type="date">` under src/ names a `max` that always
//      has a value: `LAST_DATE`, or an expression falling back to it.
//
//   node tools/date-field-gates.mjs              # this checkout
//   node tools/date-field-gates.mjs --root DIR   # another checkout (a pre-fix tree must fail)

import { readFileSync, globSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rootArg = process.argv.indexOf('--root');
const ROOT = rootArg > 0 ? path.resolve(process.argv[rootArg + 1]) : HERE;

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
    if (ok) { pass++; console.log(`  ok    ${name}`); }
    else { fail++; console.log(`  FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
};

// 1. The shared field.
const field = readFileSync(path.join(ROOT, 'src/components/ui/Field.tsx'), 'utf8');
const last = field.match(/export const LAST_DATE = '(\d+)-(\d{2})-(\d{2})'/);
check('ui/Field.tsx exports LAST_DATE with a four-digit year', !!last && last[1].length === 4, last ? last[0] : 'no LAST_DATE export');
// The server saves schedule dates from 1900 to 2199 (isScheduleDate's
// `(19|20|21)\d{2}`): a field that goes further lets a learner pick a date
// the save then refuses.
const server = readFileSync(path.join(ROOT, 'server/scheduling.js'), 'utf8');
check('…and it is the last year the server saves, 2199', !!last && last[1] === '2199' && server.includes('(19|20|21)\\d{2}-'),
    last ? last[0] : 'no LAST_DATE export');
check('TextInput gives a date field without its own max LAST_DATE (an empty max too)',
    /max \|\| \(rest\.type === 'date' \? LAST_DATE : undefined\)/.test(field) && /max=\{last\}/.test(field),
    'TextInput must default max to LAST_DATE for type="date"');

// 2. Raw date inputs: the tag around each `type="date"` on a lowercase <input>.
const files = globSync('src/**/*.tsx', { cwd: ROOT }).map(f => f.split(path.sep).join('/'));
let raw = 0;
for (const file of files) {
    const text = readFileSync(path.join(ROOT, file), 'utf8');
    for (const m of text.matchAll(/type=["']date["']|type=\{["']date["']\}/g)) {
        const open = text.lastIndexOf('<', m.index);
        const tagName = text.slice(open + 1).match(/^[A-Za-z.]+/)?.[0] ?? '';
        if (tagName !== 'input') continue; // TextInput is covered by part 1
        raw++;
        const end = text.indexOf('/>', m.index);
        const tag = text.slice(open, end < 0 ? undefined : end);
        const line = text.slice(0, m.index).split('\n').length;
        const max = tag.match(/\bmax=\{([^}]*)\}/)?.[1] ?? tag.match(/\bmax=["']([^"']*)["']/)?.[1] ?? null;
        const always = max != null && (/^\s*LAST_DATE\s*$/.test(max) || /\|\|\s*LAST_DATE\s*$/.test(max) || /\?\?\s*LAST_DATE\s*$/.test(max) || /^\d{4}-\d{2}-\d{2}$/.test(max));
        check(`${file}:${line} date field stops at a four-digit year`, always, `max is ${max == null ? 'missing' : `{${max}}`}`);
    }
}
check('the scan found the raw date fields (the Projects card editor has two)', raw >= 2, `found ${raw}`);

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exitCode = fail === 0 ? 0 : 1;
