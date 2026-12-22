// Files leaving the page: a blob saved under a name, a file of the server
// opened in a new tab or downloaded.
//
// A browser does all of it by itself. The phone app's web view has no viewer
// for a PDF and ignores downloads without a word, so there the same presses go
// to the app's native part (src/phoneApp.ts).
import i18n from '../i18n';
import { phoneApp, phoneErrorCode, PhoneError, type PhoneNative } from '../phoneApp';
import { takeSignedOut } from '../phoneSession';

/** The filename a download should be saved under, read off `Content-Disposition`.
 *
 * The server sends the RFC 5987 pair, and only the second half carries the real
 * name: `filename=` is Latin-1, so a Russian course arrives there as `_` and a
 * Japanese one as `___`. The browser prefers `filename*` on a plain navigation,
 * but a download that goes through a Blob has to make that choice itself —
 * otherwise every non-Latin course saves under the same indistinguishable name.
 */
export function filenameFrom(res: Response, fallback: string): string {
    const cd = res.headers.get('Content-Disposition') || '';
    const star = /filename\*=UTF-8''([^;]+)/i.exec(cd);
    if (star) {
        try { return decodeURIComponent(star[1].trim()); } catch { /* fall through to the ASCII half */ }
    }
    const plain = /filename="?([^";]+)"?/.exec(cd);
    return plain ? plain[1].trim() : fallback;
}

/** The refusal in the reader's language. */
function refused(e: unknown, doing: 'open' | 'save'): PhoneError {
    const code = phoneErrorCode(e);
    const text = code === 'offline' ? i18n.t("The app could not reach the site. Check the connection and try again.")
        : code === 'no_app' ? i18n.t("No app on this phone can open this file.")
        : code === 'too_big' ? i18n.t("This file is too large for the app. Open the website to download it.")
        : doing === 'open' ? i18n.t("Could not open this file.") : i18n.t("Could not save the file");
    return new PhoneError(code, text);
}

function base64Of(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
    });
}

async function saveThrough(phone: PhoneNative, blob: Blob, name: string): Promise<boolean> {
    try {
        return (await phone.saveFile({ name, type: blob.type || 'application/octet-stream', base64: await base64Of(blob) })).saved;
    } catch (e) {
        throw refused(e, 'save');
    }
}

/**
 * Save a blob under a name. False when the phone's save dialog was cancelled,
 * so nothing is called saved that was not; a browser does not say, and counts
 * as saved.
 *
 * The object URL is revoked late: the browser reads the blob after the click,
 * and a synchronous revoke cancels a large download with no error anywhere.
 */
export async function saveBlob(blob: Blob, filename: string): Promise<boolean> {
    const phone = phoneApp();
    if (phone) return saveThrough(phone, blob, filename);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return true;
}

/** A download link of the server, as the browser would do it: fetched, then saved. */
async function saveFromServer(phone: PhoneNative, address: URL, name: string): Promise<void> {
    let res: Response;
    try { res = await fetch(address.pathname + address.search, { credentials: 'same-origin' }); }
    catch { throw refused({ code: 'offline' }, 'save'); }
    if (!res.ok) {
        const body = res.status === 401 ? await res.json().catch(() => null) : null;
        if (body?.authRequired) { takeSignedOut(body); return; }
        throw refused(null, 'save');
    }
    await saveThrough(phone, await res.blob(), name || filenameFrom(res, address.pathname.split('/').pop() || 'file'));
}

/**
 * In the phone app, take every press on a link to a file of the server: one
 * that opens in a new tab is opened by the phone, one with `download` is saved.
 * One listener for the whole page, so a link is right without knowing about the
 * app. Links elsewhere are the web view's to hand to the browser. Does nothing
 * in a browser. Returns the stop.
 */
export function watchFileLinks(onError: (message: string) => void): () => void {
    const phone = phoneApp();
    if (!phone) return () => { };
    const press = (e: MouseEvent) => {
        const a = (e.target as Element | null)?.closest?.<HTMLAnchorElement>('a[href]');
        if (!a) return;
        const save = a.hasAttribute('download');
        if (!save && a.target !== '_blank') return;
        const address = new URL(a.href, window.location.href);
        // The site's own files sit outside /api (`/site/...`) and are only ever saved.
        const ours = address.origin === window.location.origin && address.protocol !== 'blob:'
            && (address.pathname.startsWith('/api/') || (save && address.pathname.startsWith('/site/')));
        if (!ours) return;
        e.preventDefault();
        const work = save
            ? saveFromServer(phone, address, a.getAttribute('download') ?? '')
            : phone.openFile({ path: address.pathname + address.search }).catch((err) => { throw refused(err, 'open'); });
        work.catch((err: Error) => onError(err.message));
    };
    // Captured: a handler on the way that stops the press cannot keep it from here.
    document.addEventListener('click', press, true);
    return () => document.removeEventListener('click', press, true);
}
