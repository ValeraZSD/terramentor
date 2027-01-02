/** A fence on a line of its own, or straight after the last bracket. One inside a JSON string is
 *  neither: a line break there is written `\n`. */
const FENCE = /^[ \t]*```[^`\n]*$|[}\]][ \t]*```[ \t]*$/gm;

/**
 * The JSON in a chat reply that was copied whole. The model's own words often stand before and
 * after it, and sometimes a short example in a block of its own, so the longest block is the one
 * meant. Only that one is read: with another in its place, a reply that was cut off or is broken
 * would add the example and say nothing. Throws `JSON.parse`'s error when it is not whole.
 */
export function parseChatReply(reply: string): unknown {
    const text = reply.trim();
    for (const alone of [text, text.replace(/^```(?:json)?\s*/i, '').replace(/```$/, '')]) {
        try { return JSON.parse(alone); } catch { /* there is something around it */ }
    }
    const fences = [...text.matchAll(FENCE)].map(m => ({ from: m.index + m[0].indexOf('```'), to: m.index + m[0].length }));
    const blocks: string[] = [];
    for (let i = 0; i < fences.length; i += 2) blocks.push(text.slice(fences[i].to, fences[i + 1]?.from).trim());
    // A last one with no end: the reply was cut off there.
    if (fences.length % 2 === 1) return JSON.parse(blocks[blocks.length - 1]);
    const longest = blocks.filter(b => /^[{[]/.test(b)).sort((a, b) => b.length - a.length)[0];
    if (longest) return JSON.parse(longest);
    const start = text.indexOf('{'), end = text.lastIndexOf('}');
    return JSON.parse(start >= 0 && end > start ? text.slice(start, end + 1) : text);
}
