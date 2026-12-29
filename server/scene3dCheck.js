/**
 * What can be told about a drawn ```scene3d from its text alone, before any
 * frame runs it.
 *
 * The frame's probe (src/components/visuals/scene3dKit.ts) catches what only
 * running shows: no shapes, a NaN position, a blank first view, a clock that
 * moves nothing. These are the faults that RUN fine and still leave the
 * reader worse off: nothing named, one viewpoint where the brief asked for
 * several, positions that pile up frame on frame, a second camera. They send
 * the drawing back once with what is wrong, as the layout pass does for an
 * animation (server/visualAuthor.js).
 */

// The toolkit's calls a drawing is made of. JavaScript allows space before the
// bracket (`sphere ({r: 1})`), and so does a brief's prose ("a blue sphere (the
// Earth)"), so CODE_SHAPE is what tells the two apart. Mirrors
// src/components/visuals/scene3dSpec.ts; tools/scene3d-gates.mjs holds them equal.
const KIT_CALL = /\b(sphere|box|cylinder|cone|torus|solid|rod|arrow|line|tube|ring|plane|group|pivot|label|views|onFrame|caption|title)\s*\(/g;
// A declaration, or a line that is one call statement (`label(b, 'Ball');`,
// or the `});` that closes one). Prose ends a line with `);` too ("a plane (the
// cut face);") but does not open that line with the call. Space within the line
// only: `^\s*` would run on over every blank line after each line start. A
// statement may end in a line comment, or (JavaScript needs no semicolons) be a
// toolkit call alone on its line, written as code: no space before its bracket.
const CODE_SHAPE = /\b(const|let|var)\s+[\w$]+\s*=|^[ \t]*(?:[\w$.]+[ \t]*\(.*|[}\])]+)\);[ \t]*(?:\/\/.*)?\r?$|^[ \t]*(?:sphere|box|cylinder|cone|torus|solid|rod|arrow|line|tube|ring|plane|group|pivot|label|views|onFrame|caption|title)\(.*\)[ \t]*(?:\/\/.*)?\r?$/m;
const SHAPE_CALL = /\b(sphere|box|cylinder|cone|torus|solid|rod|arrow|line|tube|ring|plane)\s*\(/g;
const callOf = (name) => new RegExp(`\\b${name}\\s*\\(`);

/** Drawn toolkit code (two or more of its calls, written as code), not a brief. */
export function isSceneCode(code) {
    const text = String(code || '');
    const calls = new Set((text.match(KIT_CALL) ?? []).map(c => c.replace(/\s*\($/, '')));
    return calls.size >= 2 && CODE_SHAPE.test(text);
}

/** Where the string opened by the quote at `i` ends (its closing quote), past escaped quotes and a template's `${…}`. */
function stringEnd(text, i) {
    const q = text[i];
    for (let j = i + 1; j < text.length; j++) {
        if (text[j] === '\\') j++;
        else if (text[j] === q) return j;
        else if (q === '`' && text[j] === '$' && text[j + 1] === '{') j = exprEnd(text, j + 2);
    }
    return text.length;
}

/** The `}` that closes a `${` whose body starts at `i`: strings (backticks too) and braces inside it nest; comments in it are skipped. */
function exprEnd(text, i) {
    let depth = 0;
    for (let j = i; j < text.length; j++) {
        const c = text[j];
        const comment = commentEnd(text, j);
        if (comment >= 0) j = comment;
        else if (QUOTE.has(c)) j = stringEnd(text, j);
        else if (c === '{') depth++;
        else if (c === '}') { if (depth === 0) return j; depth--; }
    }
    return text.length;
}
const QUOTE = new Set(['"', "'", '`']);

/** The last character of the comment opened at `i` (a line comment stops before its newline), or -1 when none opens there. */
function commentEnd(text, i) {
    if (text[i] !== '/') return -1;
    if (text[i + 1] === '/') { const n = text.indexOf('\n', i); return n < 0 ? text.length - 1 : n - 1; }
    if (text[i + 1] === '*') { const n = text.indexOf('*/', i + 2); return n < 0 ? text.length - 1 : n + 1; }
    return -1;
}

/** The text with its comments blanked: an apostrophe or bracket in one is a word, not code. */
function withoutComments(text) {
    let out = '';
    for (let i = 0; i < text.length; i++) {
        const end = commentEnd(text, i);
        if (end >= 0) { out += ' '; i = end; continue; }
        if (QUOTE.has(text[i])) { const j = stringEnd(text, i); out += text.slice(i, j + 1); i = j; continue; }
        out += text[i];
    }
    return out;
}

/**
 * The text with the words inside its strings blanked, quotes kept: a
 * caption's "box (the lid)" is words, not a shape. A template's `${…}` is
 * code that runs, so it is kept (its own strings blanked in turn).
 */
function withoutStrings(text) {
    let out = '';
    for (let i = 0; i < text.length; i++) {
        // A comment inside a `${…}` (withoutComments keeps template text whole): its apostrophe opens no string.
        const comment = commentEnd(text, i);
        if (comment >= 0) { out += ' '; i = comment; continue; }
        const q = text[i];
        if (!QUOTE.has(q)) { out += q; continue; }
        const j = stringEnd(text, i);
        out += q;
        for (let k = i + 1; k < j; k++) {
            if (text[k] === '\\') { out += k + 1 < j ? '  ' : ' '; k++; continue; }
            if (q === '`' && text[k] === '$' && text[k + 1] === '{') {
                const e = exprEnd(text, k + 2);
                out += '${' + withoutStrings(text.slice(k + 2, e)) + (e < text.length ? '}' : '');
                k = e;
                continue;
            }
            out += ' ';
        }
        if (j < text.length) out += text[j];
        i = j;
    }
    return out;
}

/** The text between the brackets of the call whose `name(` match is `at`, or null. Brackets inside strings do not count. */
function argsOf(code, at) {
    let depth = 0;
    for (let i = at.index + at[0].length - 1; i < code.length; i++) {
        const c = code[i];
        if (QUOTE.has(c)) i = stringEnd(code, i);
        else if (c === '(' || c === '[' || c === '{') depth++;
        else if (c === ')' || c === ']' || c === '}') {
            depth--;
            if (depth === 0) return code.slice(at.index + at[0].length, i);
        }
    }
    return null;
}

/** Whether the character at `at` is inside a string (a template's `${…}` counts as inside). */
function inString(text, at) {
    for (let i = 0; i < at; i++) {
        if (!QUOTE.has(text[i])) continue;
        const end = stringEnd(text, i);
        if (at <= end) return true;
        i = end;
    }
    return false;
}

/** The text between the brackets of every `name(` call, one after another. */
function everyCallArgs(code, name) {
    return [...code.matchAll(new RegExp(callOf(name).source, 'g'))].map(at => argsOf(code, at) ?? '').join('\n');
}

/**
 * How many viewpoints a `views({...})` call names: entries at the object's
 * top level (`Front: [...]` and shorthand `Front` alike). 0 with no views()
 * at all; null when it is handed a variable or a spread, whose keys cannot be
 * counted from the text.
 */
export function viewCount(code) {
    const text = withoutComments(String(code || ''));
    // The call itself, not a caption's "the two views (front and side)".
    const at = [...text.matchAll(new RegExp(callOf('views').source, 'g'))].find(m => !inString(text, m.index));
    const args = at ? argsOf(text, at) : null;
    if (args == null) return 0;
    const trimmed = args.trim();
    if (!trimmed.startsWith('{')) return null;
    // Keys, as the toolkit's Object.keys sees them: a repeated key is one view.
    // A spread or a computed key ([name]) cannot be read from the text.
    let depth = 0, key = null, entry = '';
    const keys = new Set();
    const body = trimmed.replace(/^\{/, '').replace(/\}$/, '');
    const close = () => {
        const k = (key ?? entry).trim();
        key = null; entry = '';
        if (!k) return true;
        if (k.startsWith('...') || k.startsWith('[')) return false;
        // A key as the toolkit sees it: an escaped quote or backslash is that
        // character; any other escape (a unicode escape that spells Front) is not decoded
        // here, so the count is unknown.
        if (/\\[^'"`\\]/.test(k)) return false;
        keys.add(k.replace(/^(['"`])([\s\S]*)\1$/, '$2').replace(/\\(.)/g, '$1'));
        return true;
    };
    for (let i = 0; i < body.length; i++) {
        const c = body[i];
        if (QUOTE.has(c)) { const end = stringEnd(body, i); entry += body.slice(i, end + 1); i = end; continue; }
        if (c === '(' || c === '[' || c === '{') depth++;
        else if (c === ')' || c === ']' || c === '}') depth--;
        else if (c === ',' && depth === 0) { if (!close()) return null; continue; }
        else if (c === ':' && depth === 0 && key === null) { key = entry; continue; }
        entry += c;
    }
    return close() ? keys.size : null;
}

// A loop: what runs one shape call many times. Space is allowed wherever
// JavaScript allows it (`.forEach (`, `Array . from(`).
const LOOPS = /\bfor\s*\(|\bwhile\s*\(|\bdo\s*\{|\.\s*(?:forEach|map|flatMap|reduce)\s*\(|\bArray\s*\.\s*from\s*\(/g;
// The words that open a block with a bracketed head, `if (…) {`, which is not a function.
const BLOCK_WORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'with']);
// Words a `(` can follow without it opening a call (`return (`, `typeof (`).
const NOT_CALLEES = new Set([...BLOCK_WORDS, 'function', 'return', 'typeof', 'void', 'await', 'yield', 'in', 'of', 'case', 'delete', 'instanceof', 'new', 'else', 'do', 'throw', 'async']);
const WORD_CHAR = /[\w$]/;
const SPACE = /\s/;

/** The index of the last character before `i` that is not a space, or -1. */
function backOverSpace(text, i) { let j = i - 1; while (j >= 0 && SPACE.test(text[j])) j--; return j; }
/** The word that ends at `j`, and the index it starts at. */
function wordEndingAt(text, j) { let k = j; while (k >= 0 && WORD_CHAR.test(text[k])) k--; return [text.slice(k + 1, j + 1), k + 1]; }

/**
 * How many functions the scene defines other than one handed straight to a
 * call: `function name(…) {`, a method (`name(…) {`, `'name'(…) {`,
 * `[key](…) {`), an arrow or function stored under a name (`const f = (…) =>`,
 * `parts.f = x =>`, `f: function (…) {`). Any of them may build its parts many
 * times or never. Only the toolkit onFrame's own callback (`onFrame((t) => {`)
 * is not counted; one handed to any other call, a member's `x.onFrame(` too,
 * counts, as it may never run. Brackets are matched
 * as JavaScript matches them, past strings, so a head with calls inside it
 * (`(x = Number(0)) {`) is read whole; brackets that do not pair up (a regular
 * expression with one in it) count as one helper, as the parts cannot be counted.
 */
function helperCount(text) {
    let count = 0;
    // The brackets open at this point, each `(` marked when it opens a call's
    // arguments (`onFrame(`) rather than a group (`: (() => …)`) or a head.
    const open = [];
    // Whether the function whose head starts at `at` is an argument of the
    // onFrame call whose bracket encloses it: first, or after a comma. One
    // handed to any other call (`builders.push(() => {`) may never run.
    const handedToCall = (at) => {
        const around = open[open.length - 1];
        if (!around || around.callee !== 'onFrame') return false;
        let j = backOverSpace(text, at);
        const [word, start] = wordEndingAt(text, j);
        if (word === 'async') j = backOverSpace(text, start);
        return j === around.at || (j > around.at && text[j] === ',');
    };
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (QUOTE.has(c)) {
            const end = stringEnd(text, i);
            // A template's `${…}` is code: a function made there counts as any other.
            if (c === '`') {
                for (let k = i + 1; k < end; k++) {
                    if (text[k] === '\\') { k++; continue; }
                    if (text[k] !== '$' || text[k + 1] !== '{') continue;
                    const e = exprEnd(text, k + 2);
                    count += helperCount(text.slice(k + 2, e));
                    k = e;
                }
            }
            i = end;
            continue;
        }
        if (c === '(') {
            const j = backOverSpace(text, i);
            const callee = j >= 0 && (text[j] === ')' || text[j] === ']'
                || (WORD_CHAR.test(text[j]) && !NOT_CALLEES.has(wordEndingAt(text, j)[0])));
            // A member's call (`builders.onFrame(`) is named with its dot: only the toolkit's own onFrame runs its callback.
            let name = callee ? '?' : null;
            if (callee && WORD_CHAR.test(text[j])) {
                const [word, start] = wordEndingAt(text, j);
                name = text[backOverSpace(text, start)] === '.' ? '.' + word : word;
            }
            open.push({ at: i, ch: c, callee: name });
            continue;
        }
        if (c === '[' || c === '{') { open.push({ at: i, ch: c, callee: null }); continue; }
        // An arrow with one bare parameter: `x => …`.
        if (c === '=' && text[i + 1] === '>') {
            const j = backOverSpace(text, i);
            if (j >= 0 && WORD_CHAR.test(text[j]) && !handedToCall(wordEndingAt(text, j)[1])) count++;
            continue;
        }
        if (c !== ')' && c !== ']' && c !== '}') continue;
        const top = open.pop();
        if (!top || top.ch !== { ')': '(', ']': '[', '}': '{' }[c]) { count++; continue; }
        if (c !== ')') continue;
        let next = i + 1;
        while (next < text.length && SPACE.test(text[next])) next++;
        if (text.startsWith('=>', next)) { if (!handedToCall(top.at)) count++; i = next + 1; continue; }
        if (text[next] !== '{') continue;
        const j = backOverSpace(text, top.at);
        if (j < 0) continue;
        if (WORD_CHAR.test(text[j])) {
            const [word, start] = wordEndingAt(text, j);
            if (BLOCK_WORDS.has(word)) continue;
            if (word === 'function') { if (!handedToCall(start)) count++; continue; }
            count++;
        } else if (QUOTE.has(text[j]) || text[j] === ']' || text[j] === '*') count++;
    }
    return count + (open.length ? 1 : 0);
}

/**
 * Shapes and labels, so a redraw that drops parts to pass the check is not
 * kept. Shapes are counted by call site, so `repeats` counts what can make a
 * call site build many (loops, helpers); see keepsParts.
 */
export function sceneCensus(code) {
    const text = withoutComments(String(code || ''));
    // Calls written inside a string (a caption's "box (the lid)") build nothing.
    const bare = withoutStrings(text);
    return {
        shapes: (bare.match(SHAPE_CALL) ?? []).length,
        labels: (bare.match(/\blabel\s*\(/g) ?? []).length,
        // A caption's "what it is for (and why)" is no loop.
        repeats: (bare.match(LOOPS) ?? []).length + helperCount(text),
    };
}

/**
 * Whether a redraw provably keeps the first drawing's parts. Only call sites
 * can be counted from the text, so a drawing built with loops or helpers, on
 * either side, is kept as first drawn: a redraw could shorten a loop (`i < 3`
 * to `i < 1`), or move a labelled part into a helper it never calls, and still
 * show the same counts.
 */
export function keepsParts(before, after) {
    return !!after && before.repeats === 0 && after.repeats === 0
        && after.labels >= before.labels && after.shapes >= before.shapes;
}

/** What is wrong with a drawn scene that the reader would see, as sentences for the drawer. */
export function sceneProblems(code) {
    // Commented-out code is not part of the scene.
    const text = withoutComments(String(code || ''));
    // A string's words are not code: a caption quoting "onFrame(x += 1)" adds nothing per frame.
    const bare = withoutStrings(text);
    const out = [];
    if (!callOf('label').test(bare)) out.push('Nothing in the scene is named. Give every part the brief names a label(part, \'its name\').');
    if (!callOf('title').test(bare)) out.push('The scene has no title(). Name what it shows in a few words.');
    const views = viewCount(text);
    if (views !== null && views < 2) out.push(`The scene offers ${views === 0 ? 'no views() at all' : 'one viewpoint'}. Give views() two to four named viewpoints that each show something the others do not (from above, from the side, along an axis).`);
    // Only inside onFrame: building a part with `.position.x += 0.5` once is fine.
    // Every onFrame callback runs each frame, so each one is read.
    const perFrame = everyCallArgs(bare, 'onFrame');
    if (/\.(position|rotation|scale)\.[xyz]\s*[+-]=|\.(position|rotation)\.[xyz]\s*\+\+/.test(perFrame)) {
        out.push('Inside onFrame a position or angle is added to each frame (+= or -=). Set it from t alone (x = 2 * Math.cos(t)), so the scene is in the same place at the same moment however it is sampled.');
    }
    if (/\bnew\s+(THREE\.)?(WebGLRenderer|PerspectiveCamera|OrthographicCamera|OrbitControls)\b|\brequestAnimationFrame\s*\(/.test(bare)) {
        out.push('The scene makes its own renderer, camera, controls or animation loop. The stage already has them: remove these, and move per-frame work into onFrame().');
    }
    return out;
}

/** The problems as a reader's note for the one redraw. */
export function sceneError(problems) {
    return `Fix these in the scene, and keep every shape and label that is already right:\n- ${problems.join('\n- ')}`;
}
