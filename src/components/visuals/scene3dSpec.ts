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

/** A drawn scene's twin: its title, the parts it names, and what its captions say. */
export function sceneTwin(code: string): TextTwin {
    const title = literals(code, new RegExp(String.raw`\btitle\(\s*` + STRING, 'g'))[0] ?? '';
    const named = literals(code, new RegExp(String.raw`\blabel\(\s*[^,()]*(?:\([^()]*\))?[^,()]*,\s*` + STRING, 'g'));
    const captions = literals(code, new RegExp(String.raw`\bcaption\(\s*` + STRING, 'g'));
    const lines = [...captions];
    if (named.length) lines.unshift(named.join(', '));
    return { title, ...(lines.length ? { lines } : {}) };
}
