// A form with files, sent by the app (mobile/ios/App/App/Uploads.swift).
//
// On an iPhone the app answers every request of the page itself, and WebKit
// loses a file's bytes on their way to it: the form would arrive empty. So the
// page hands the form over in pieces and gets the site's answer back.
import { onUpload, phoneErrorCode, type PhoneNative } from '../phoneApp';
import { base64Of } from './openOrSave';

const PIECE_BYTES = 1024 * 1024;

/**
 * What `fetch(url, init)` would have answered. Rejects with the signal's reason
 * once stopped, else with a PhoneError. `onProgress` hears how far the form is
 * on its way to the site: handing it over is short beside that.
 */
export async function sendFormThroughApp(
    phone: PhoneNative, url: string, form: FormData, { signal, headers }: RequestInit, onProgress?: (fraction: number) => void,
): Promise<Response> {
    signal?.throwIfAborted();
    const entries = [...form.entries()];
    /** The form the app holds, until it is sent or dropped. */
    let held: string | null = null;
    const drop = () => {
        if (held) void phone.uploadDrop({ id: held }).catch(() => { /* it is gone already */ });
        held = null;
    };
    const quiet = onUpload((which, fraction) => { if (which === held) onProgress?.(fraction); });
    signal?.addEventListener('abort', drop, { once: true });
    try {
        const { id } = await phone.uploadStart({
            path: url,
            zone: new Headers(headers).get('X-Time-Zone') ?? undefined,
            parts: entries.map(([name, value]) => (typeof value === 'string' ? { name, value }
                : { name, filename: value.name, type: value.type || 'application/octet-stream', size: value.size })),
        });
        held = id;
        for (const [part, [, value]] of entries.entries()) {
            if (typeof value === 'string') continue;
            for (let at = 0; at < value.size; at += PIECE_BYTES) {
                const base64 = await base64Of(value.slice(at, at + PIECE_BYTES));
                signal?.throwIfAborted();
                await phone.uploadPart({ id, part, base64 });
            }
        }
        signal?.throwIfAborted();
        const answer = await phone.uploadSend({ id });
        signal?.throwIfAborted();
        held = null;
        return new Response([204, 205, 304].includes(answer.status) ? null : answer.body, { status: answer.status, headers: answer.headers });
    } catch (e) {
        drop();
        // A stop makes whatever was under way fail: the stop is the reason, not that.
        if (signal?.aborted) throw signal.reason;
        // The site would say the same of a form this large.
        if (phoneErrorCode(e) === 'too_big') return new Response('{}', { status: 413, headers: { 'Content-Type': 'application/json' } });
        throw e;
    } finally {
        quiet();
        signal?.removeEventListener('abort', drop);
    }
}
