// Which of the things a page has read came from a course kept on this device.
//
// Such a reply is as the computer had it when the course was last fetched, with
// what was answered here since. It is there to be shown. What is on the
// computer may be newer, so it is never what an edit starts from, and it is
// read again once the computer is back.

/** Set on every reply this device made (`engineClient.ts`). */
export const MARK = 'x-study-engine';
/** Its value on a reply the computer has none of: asked again, it would come from here again. */
export const ONLY_HERE = 'only';

const here = new WeakSet<object>();

/** Notes that it came from here. True when the computer has a word of its own on it. */
export function noteSource(res: Response, body: unknown): boolean {
    const mark = res.headers.get(MARK);
    if (mark && body && typeof body === 'object') here.add(body);
    return mark !== null && mark !== ONLY_HERE;
}
/** `made` is what a page has made of `read`: it comes from where that came from. */
export function sameSource<T extends object>(read: unknown, made: T): T {
    if (fromDevice(read)) here.add(made);
    return made;
}
export const fromDevice = (body: unknown): boolean => typeof body === 'object' && body !== null && here.has(body);
