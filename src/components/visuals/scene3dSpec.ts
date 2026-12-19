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
const KIT_CALL = /\b(sphere|box|cylinder|cone|torus|rod|arrow|line|tube|ring|plane|group|pivot|label|views|onFrame|caption|title)\s*\(/g;
const CODE_SHAPE = /\b(const|let|var)\s+\w+\s*=|\);\s*$/m;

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

/** The `}` that closes a `${` whose body starts at `i`: strings (backticks too) and braces inside it nest. */
function exprEnd(code: string, i: number): number {
    let depth = 0;
    for (let j = i; j < code.length; j++) {
        const c = code[j];
        if (QUOTES.has(c)) j = stringEnd(code, j);
        else if (c === '{') depth++;
        else if (c === '}') { if (depth === 0) return j; depth--; }
    }
    return code.length;
}

/** The code with its comments blanked: an apostrophe in `// Earth's` is a word, not a quote. Strings are kept whole. */
function withoutComments(code: string): string {
    let out = '';
    for (let i = 0; i < code.length; i++) {
        if (code[i] === '/' && code[i + 1] === '/') { const n = code.indexOf('\n', i); out += ' '; i = (n < 0 ? code.length : n) - 1; continue; }
        if (code[i] === '/' && code[i + 1] === '*') { const n = code.indexOf('*/', i + 2); out += ' '; i = n < 0 ? code.length : n + 1; continue; }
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

/** A string's words as shown: escapes read, each `${…}` (however nested) one `…`. */
function words(raw: string): string {
    let out = '';
    for (let i = 0; i < raw.length; i++) {
        if (raw[i] === '\\') { out += raw[i + 1] ?? ''; i++; }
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
