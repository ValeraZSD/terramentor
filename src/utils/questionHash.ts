/**
 * A short fingerprint of a question's full text, for a stored task record too
 * long to keep the question itself (server/taskStore.js keptMeta): the
 * assistant panel matches the conversation's last row by it
 * (AssistantDrawer.tsx). One function for both, so the two always agree; not
 * a security measure, only a way to tell two different questions apart.
 *
 * Two 32-bit FNV-1a passes over the UTF-16 code units with different offset
 * bases, as 16 hex digits. Synchronous, and needs no `crypto.subtle`, which a
 * page served over plain http on a LAN does not have.
 */
export function questionHash(text: string): string {
    let a = 0x811c9dc5;
    let b = 0x050c5d1f;
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        a = Math.imul(a ^ c, 0x01000193) >>> 0;
        b = Math.imul(b ^ c, 0x01000193) >>> 0;
        b = (b ^ (b >>> 15)) >>> 0;
    }
    return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
}
