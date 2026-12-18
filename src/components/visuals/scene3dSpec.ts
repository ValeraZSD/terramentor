/**
 * What a ```scene3d fence holds, read without running it: drawn code, or a
 * plain-words brief the specialist pass draws (resolveBrief.ts), and the
 * words a drawn scene shows, for its text twin (textTwin.ts).
 *
 * Small on purpose: the toolkit itself (scene3dKit.ts) is a big string that
 * only the renderer's own chunk loads.
 */
import type { TextTwin } from './textTwin';

// The toolkit's calls a drawing is made of. Written with no space before the
// bracket: a brief's prose says "a blue sphere (the Earth)", and code says
// `sphere({`. Mirrored on the server (server/visualAuthor.js `isSceneCode`).
const KIT_CALL = /\b(sphere|box|cylinder|cone|torus|rod|arrow|line|tube|ring|plane|group|pivot|label|views|onFrame|caption|title)\(/g;
const CODE_SHAPE = /\b(const|let|var)\s+\w+\s*=|\);\s*$/m;

/** Drawn toolkit code (two or more of its calls, written as code), not a brief. */
export function isSceneCode(code: string): boolean {
    const calls = new Set((code.match(KIT_CALL) ?? []).map(c => c.slice(0, -1)));
    return calls.size >= 2 && CODE_SHAPE.test(code);
}

const STRING = String.raw`(['"\x60])((?:\\.|(?!\1)[^\\])*)\1`;

function literals(code: string, call: RegExp): string[] {
    const out: string[] = [];
    for (const m of code.matchAll(call)) {
        const text = m[2].replace(/\\(.)/g, '$1').replace(/\$\{[^}]*\}/g, '…').trim();
        if (text && !out.includes(text)) out.push(text);
    }
    return out;
}

const QUOTES = new Set(['\'', '"', '`']);

/** Where the string that opens at `i` ends (its closing quote), or the text's end. */
function stringEnd(code: string, i: number): number {
    for (let j = i + 1; j < code.length; j++) {
        if (code[j] === '\\') j++;
        else if (code[j] === code[i]) return j;
    }
    return code.length;
}

/**
 * The arguments of every `name(` call, each split at its top-level commas,
 * read in one pass: brackets and strings inside an argument do not split it.
 * A call the text ends inside gives what it has.
 */
function callArgs(code: string, name: string): string[][] {
    const out: string[][] = [];
    const at = new RegExp(String.raw`\b${name}\(`, 'g');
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

function words(raw: string): string {
    return raw.replace(/\\(.)/g, '$1').replace(/\$\{[^}]*\}/g, '…').trim();
}

/** A drawn scene's twin: its title, the parts it names, and what its captions say. */
export function sceneTwin(code: string): TextTwin {
    const title = literals(code, new RegExp(String.raw`\btitle\(\s*` + STRING, 'g'))[0] ?? '';
    const named: string[] = [], captions: string[] = [];
    const add = (to: string[], raw: string) => { const w = words(raw); if (w && !to.includes(w)) to.push(w); };
    // label(part or [x, y, z], 'Name', ...): the name is the second argument's string.
    for (const args of callArgs(code, 'label')) {
        const name = /^\s*(['"`])/.test(args[1] ?? '') ? stringsIn(args[1])[0] : undefined;
        if (name != null) add(named, name);
    }
    // caption('Text') or caption(t < 3 ? 'Before' : 'After'): every string in it.
    for (const args of callArgs(code, 'caption')) stringsIn(args[0] ?? '').forEach(s => add(captions, s));
    const lines = [...captions];
    if (named.length) lines.unshift(named.join(', '));
    return { title, ...(lines.length ? { lines } : {}) };
}
