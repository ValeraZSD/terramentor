/**
 * Code that tries to leave its frame in a recognisable way. One list for both
 * sides: `finalizeWidgetHtml` (server/ai.js) and `leavesTheFrame` in renderP5.ts
 * send a match to the repair loop.
 *
 * Not the boundary: `frame-src` and the frame's first script
 * (src/components/visuals/sandboxLockdown.ts) stop these in the browser. This
 * catches plain spellings early. `layout(location = 0)` in a WebGL2 shader
 * numbers an input or output and is no navigation: a shader type and a name
 * must follow, which no script can say.
 * @type {[RegExp, string][]}
 */
export const LEAVING_FRAME = [
    [/(?<![\w$.])(?:window|self|top|parent|document|globalThis|frames)\s*\.\s*location\b|(?<![\w$.-])location\s*\.\s*(?:href|assign|replace)\b|(?<![\w$.-]|(?:var|let|const)\s+)(?!location\s*=\s*\d+\s*(?:,[^()]{0,99})?\)\s*(?:(?:flat|smooth|centroid)\s+)*(?:in|out)\s+(?:(?:low|medium|high)p|float|u?int|[iu]?vec[234]|mat[234](?:x[234])?)[ \t]+(?!in(?:stanceof)?\b)\w)location\s*=(?!=)/,
        'a navigation (location) — a visual never leaves its frame'],
    [/\b(?:webkit)?RTC(?:PeerConnection|DataChannel)\b/, 'a WebRTC connection — a visual never opens a connection'],
    [/\bsendBeacon\b/, 'navigator.sendBeacon — a visual never sends anything out'],
    [/(?<![\w$.])(?:window|self|top|parent|globalThis)\s*\.\s*open\s*\(/, 'window.open — a visual never opens another window'],
    [/\bsrcdoc\b|\bcreateElement\s*\(\s*['"`](?:i?frame|object|embed)['"`]|\battachShadow\b/i,
        'a nested frame — a visual draws in the frame it was given'],
];

/**
 * What `code` does to leave its frame (for the repair loop), or null.
 * @param {unknown} code
 */
export function leavesTheFrame(code) {
    for (const [re, why] of LEAVING_FRAME) if (re.test(String(code ?? ''))) return why;
    return null;
}
