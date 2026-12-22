/** As much of a parsed Markdown node as this reads. */
interface TextNode { type: string; value?: string; tagName?: string; properties?: { className?: unknown }; children?: TextNode[] }

const LETTER = /\p{L}/u;
const RTL_LETTER = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u;

/** The first letter of a node's text. A formula's and code's are not words: both stand apart from the line's own direction (index.css). */
function firstLetter(node: TextNode): string | undefined {
    if (node.type === 'text') return LETTER.exec(node.value ?? '')?.[0];
    if (node.tagName === 'code' || node.tagName === 'pre') return undefined;
    if ([node.properties?.className].flat().some(c => String(c).startsWith('katex'))) return undefined;
    for (const child of node.children ?? []) {
        const letter = firstLetter(child);
        if (letter) return letter;
    }
    return undefined;
}

/**
 * The side a list reads from: the one most of its items open in, so a single
 * item that opens with a Latin name does not turn an Arabic list round. A tie
 * goes to the right-to-left side, where such openings are common. Undefined
 * (the answer's own side) where no item has a letter.
 */
export function listSide(list: unknown): 'rtl' | 'ltr' | undefined {
    const items = ((list as TextNode | undefined)?.children ?? []).filter(c => c.tagName === 'li');
    const letters = items.map(firstLetter).filter((l): l is string => !!l);
    if (!letters.length) return undefined;
    return letters.filter(l => RTL_LETTER.test(l)).length * 2 >= letters.length ? 'rtl' : 'ltr';
}
