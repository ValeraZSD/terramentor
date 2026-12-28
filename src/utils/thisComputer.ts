// Which addresses are this very computer's: what is sent there stays here, and
// no other device can open them.

/** How another device gets to it. */
export const REMOTE_ACCESS_GUIDE = 'https://github.com/ValeraZSD/terramentor/blob/main/docs/REMOTE_ACCESS.md';

/** A host as `location` and `URL` give it: an IPv6 address may stand in its brackets. */
export function isThisComputer(host: string): boolean {
    const name = host.replace(/^\[|\]$/g, '').toLowerCase();
    return name === 'localhost' || name.endsWith('.localhost') || /^127\.\d+\.\d+\.\d+$/.test(name) || name === '::1' || name === '0.0.0.0';
}

/** The same for a whole address. One that cannot be read is not here. */
export function urlIsThisComputer(url: string | undefined): boolean {
    try { return isThisComputer(new URL(url ?? '').hostname); } catch { return false; }
}
