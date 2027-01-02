/** Where a JSON object, or a list of them, begins. Brackets in prose, `{title}` or `[1]`, do not. */
const START = /\{\s*"|\[\s*\{/;

/** The index just past the value that opens at `start`, or the end of the text if it never closes. */
function endOfValue(text: string, start: number): number {
    let depth = 0, quoted = false;
    for (let i = start; i < text.length; i++) {
        const c = text[i];
        if (quoted) {
            if (c === '\\') i++;
            else if (c === '"') quoted = false;
        } else if (c === '"') quoted = true;
        else if (c === '{' || c === '[') depth++;
        else if ((c === '}' || c === ']') && --depth === 0) return i + 1;
    }
    return text.length;
}

/**
 * The JSON in a chat reply that was copied whole, with the model's own words before and after it.
 * It must be the only JSON there: beside an example, a second part or a loose end, reading one of
 * them would add the wrong course, or half of it, and say nothing. Throws `JSON.parse`'s error.
 */
export function parseChatReply(reply: string): unknown {
    const text = reply.trim();
    try { return JSON.parse(text); } catch { /* there is something around it */ }
    const start = text.search(START);
    if (start < 0) return JSON.parse(text);
    const end = endOfValue(text, start);
    const rest = text.slice(end);
    const alone = !START.test(rest) && !/^\s*[,:"}\]]/.test(rest);
    return JSON.parse(text.slice(start, alone ? end : undefined));
}
