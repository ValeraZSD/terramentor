import type { SyncState } from '../types';

// Apart from SyncSettings, as SyncCopy is: Today is in the first load, that page is not.

/** The site this project runs. */
export const OUR_HOST = 'learn.terramentor.com';
export const OUR_ORIGIN = `https://${OUR_HOST}`;

function urlOf(address: string): URL | null {
    const raw = address.trim();
    if (!raw) return null;
    try { return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`); } catch { return null; }
}
export const hostOf = (address: string) => urlOf(address)?.host || null;
/** Where the library would go: the address typed, or this app's own. Null for one that cannot be read. */
export const goesToOf = (address: string, state: SyncState | null) => (address.trim() ? originOf(address) : originOf(state?.defaultMaster ?? '') ?? OUR_ORIGIN);
/** Scheme and all: what is promised about our own site holds over https only. */
const originOf = (address: string) => {
    const url = urlOf(address);
    return url && /^https?:$/.test(url.protocol) ? url.origin : null;
};
