/**
 * What a ```scene3d fence holds, read without running it: drawn code, or a
 * plain-words brief the specialist pass draws (resolveBrief.ts), and the
 * words a drawn scene shows, for its text twin (textTwin.ts).
 *
 * Small on purpose: the toolkit itself (scene3dKit.ts) is a big string that
 * only the renderer's own chunk loads.
 */
import type { TextTwin } from './textTwin';

// The toolkit's calls a drawing is made of. JavaScript allows space before the
// bracket (`sphere ({r: 1})`), and so does a brief's prose ("a blue sphere (the
// Earth)"), so CODE_SHAPE is what tells the two apart. Mirrored on the server
// (server/scene3dCheck.js `isSceneCode`).
const KIT_CALL = /\b(sphere|box|cylinder|cone|torus|solid|rod|arrow|line|tube|ring|plane|group|pivot|label|views|onFrame|caption|title)\s*\(/g;
// A declaration, or a line that is one call statement (`label(b, 'Ball');`,
// or the `});` that closes one). Prose ends a line with `);` too ("a plane (the
// cut face);") but does not open that line with the call. Space within the line
// only: `^\s*` would run on over every blank line after each line start. A
// statement may end in a line comment, or (JavaScript needs no semicolons) be a
// toolkit call alone on its line, written as code: no space before its bracket.
const CODE_SHAPE = /\b(const|let|var)\s+[\w$]+\s*=|^[ \t]*(?:[\w$.]+[ \t]*\(.*|[}\])]+)\);[ \t]*(?:\/\/.*)?\r?$|^[ \t]*(?:sphere|box|cylinder|cone|torus|solid|rod|arrow|line|tube|ring|plane|group|pivot|label|views|onFrame|caption|title)\(.*\)[ \t]*(?:\/\/.*)?\r?$/m;

/** Drawn toolkit code (two or more of its calls, written as code), not a brief. */
export function isSceneCode(code: string): boolean {
    const calls = new Set((code.match(KIT_CALL) ?? []).map(c => c.replace(/\s*\($/, '')));
    return calls.size >= 2 && CODE_SHAPE.test(code);
}

const QUOTES = new Set(['\'', '"', '`']);

/** Where the string that opens at `i` ends (its closing quote), or the text's end; a template's `${…}` is skipped whole. */
function stringEnd(code: string, i: number): number {
    for (let j = i + 1; j < code.length; j++) {
        if (code[j] === '\\') j++;
        else if (code[j] === code[i]) return j;
        else if (code[i] === '`' && code[j] === '$' && code[j + 1] === '{') j = exprEnd(code, j + 2);
    }
    return code.length;
}

/** The last character of the comment that opens at `i` (a line comment stops before its newline), or -1 when none opens there. */
function commentEnd(code: string, i: number): number {
    if (code[i] !== '/') return -1;
    if (code[i + 1] === '/') { const n = code.indexOf('\n', i); return n < 0 ? code.length - 1 : n - 1; }
    if (code[i + 1] === '*') { const n = code.indexOf('*/', i + 2); return n < 0 ? code.length - 1 : n + 1; }
    return -1;
}

/** The `}` that closes a `${` whose body starts at `i`: strings (backticks too) and braces inside it nest; comments in it are skipped. */
function exprEnd(code: string, i: number): number {
    let depth = 0;
    for (let j = i; j < code.length; j++) {
        const c = code[j];
        const comment = commentEnd(code, j);
        if (comment >= 0) j = comment;
        else if (QUOTES.has(c)) j = stringEnd(code, j);
        else if (c === '{') depth++;
        else if (c === '}') { if (depth === 0) return j; depth--; }
    }
    return code.length;
}

/** The code with its comments blanked: an apostrophe in `// Earth's` is a word, not a quote. Strings are kept whole. */
function withoutComments(code: string): string {
    let out = '';
    for (let i = 0; i < code.length; i++) {
        const end = commentEnd(code, i);
        if (end >= 0) { out += ' '; i = end; continue; }
        if (QUOTES.has(code[i])) { const j = stringEnd(code, i); out += code.slice(i, j + 1); i = j; continue; }
        out += code[i];
    }
    return out;
}

/**
 * The arguments of every `name(` call, each split at its top-level commas,
 * read in one pass: brackets and strings inside an argument do not split it.
 * A call the text ends inside gives what it has.
 */
function callArgs(code: string, name: string): string[][] {
    const out: string[][] = [];
    const at = new RegExp(String.raw`\b${name}\s*\(`, 'g');
    for (let m = at.exec(code); m; m = at.exec(code)) {
        const args: string[] = [];
        let depth = 0, from = m.index + m[0].length, i = from;
        for (; i < code.length; i++) {
            const c = code[i];
            if (QUOTES.has(c)) i = stringEnd(code, i);
            else if (c === '(' || c === '[' || c === '{') depth++;
            else if (c === ')' || c === ']' || c === '}') {
                if (depth === 0) break;
                depth--;
            } else if (c === ',' && depth === 0) { args.push(code.slice(from, i)); from = i + 1; }
        }
        args.push(code.slice(from, i));
        out.push(args);
        at.lastIndex = Math.max(at.lastIndex, Math.min(i, code.length));
    }
    return out;
}

/** The string literals in `arg` (both sides of `t < 3 ? 'A' : 'B'`), unescaped; `${…}` becomes `…`. */
function stringsIn(arg: string): string[] {
    const out: string[] = [];
    for (let i = 0; i < arg.length; i++) {
        if (!QUOTES.has(arg[i])) continue;
        const end = stringEnd(arg, i);
        if (end >= arg.length) break;
        out.push(arg.slice(i + 1, end));
        i = end;
    }
    return out;
}

// The one-letter escapes, as character codes: \n, \t and the rest.
const LETTER_ESCAPES: Record<string, number> = { n: 10, t: 9, r: 13, b: 8, f: 12, v: 11 };

/** `len` hex digits from `from` as a number, or -1 when they are not all there. */
function hexAt(raw: string, from: number, len: number): number {
    const digits = raw.slice(from, from + len);
    return len > 0 && digits.length === len && /^[0-9a-fA-F]+$/.test(digits) ? parseInt(digits, 16) : -1;
}

/**
 * The escape whose backslash is at `i`, read as JavaScript reads it: what it
 * stands for, and the index of its last character. A line continuation stands
 * for nothing; an escaped quote or any other character for that character.
 */
function escapeAt(raw: string, i: number): [string, number] {
    const c = raw[i + 1] ?? '';
    if (c in LETTER_ESCAPES) return [String.fromCharCode(LETTER_ESCAPES[c]), i + 1];
    if (c === '0' && !/[0-9]/.test(raw[i + 2] ?? '')) return [String.fromCharCode(0), i + 1];
    if (c === 'x') { const n = hexAt(raw, i + 2, 2); if (n >= 0) return [String.fromCharCode(n), i + 3]; }
    if (c === 'u' && raw[i + 2] === '{') {
        const close = raw.indexOf('}', i + 3);
        const n = close < 0 ? -1 : hexAt(raw, i + 3, close - i - 3);
        if (n >= 0 && n <= 0x10ffff) return [String.fromCodePoint(n), close];
    } else if (c === 'u') { const n = hexAt(raw, i + 2, 4); if (n >= 0) return [String.fromCharCode(n), i + 5]; }
    if (c === '\r' && raw[i + 2] === '\n') return ['', i + 2];
    if (c === '\r' || c === '\n' || LINE_BREAKS.has(c.charCodeAt(0))) return ['', i + 1];
    return [c, i + 1];
}
// The line and paragraph separators (U+2028, U+2029): after a backslash they
// end a line continuation too.
const LINE_BREAKS = new Set([0x2028, 0x2029]);

/** A string's words as shown: escapes read, each `${…}` (however nested) one `…`. */
function words(raw: string): string {
    let out = '';
    for (let i = 0; i < raw.length; i++) {
        if (raw[i] === '\\') { const [ch, end] = escapeAt(raw, i); out += ch; i = end; }
        else if (raw[i] === '$' && raw[i + 1] === '{') { out += '…'; i = exprEnd(raw, i + 2); }
        else out += raw[i];
    }
    return out.trim();
}

/** A drawn scene's twin: its title, the parts it names, and what its captions say. */
export function sceneTwin(source: string): TextTwin {
    // Comments are not what the reader sees, and an apostrophe in one would open a string.
    const code = withoutComments(source);
    const first = (arg?: string) => (/^\s*(['"`])/.test(arg ?? '') ? stringsIn(arg as string)[0] : undefined);
    const title = words(first(callArgs(code, 'title')[0]?.[0]) ?? '');
    const named: string[] = [], captions: string[] = [];
    const add = (to: string[], raw: string) => { const w = words(raw); if (w && !to.includes(w)) to.push(w); };
    // label(part or [x, y, z], 'Name', ...): the name is the second argument's string.
    for (const args of callArgs(code, 'label')) {
        const name = first(args[1]);
        if (name != null) add(named, name);
    }
    // caption('Text') or caption(t < 3 ? 'Before' : 'After'): every string in it.
    for (const args of callArgs(code, 'caption')) stringsIn(args[0] ?? '').forEach(s => add(captions, s));
    const lines = [...captions];
    if (named.length) lines.unshift(named.join(', '));
    return { title, ...(lines.length ? { lines } : {}) };
}
