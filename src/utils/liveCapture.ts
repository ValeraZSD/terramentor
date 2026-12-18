// What the live screen teacher's page decides about what it shares and sends.
// Pure functions, so a gate can run them without a browser
// (tools/live-session-gates.mjs, section 9).

/** The size of the colour thumbnail two frames are compared at. */
export const THUMB_WIDTH = 128;
export const THUMB_HEIGHT = 72;
/** A thumbnail colour channel that moved less than this is sensor or encoder noise. */
const PIXEL_NOISE = 10;
/**
 * Beats a return to the picture sent before the last must hold before it is
 * sent: a blinking text cursor flips back within one beat, a closed dialog
 * stays closed. Three beats (1.5 s) outlast any cursor's half of a blink.
 */
export const RETURN_BEATS = 3;

export type ShareProblem = 'screen' | 'unknown';

/**
 * Whether the share the learner picked may be sent: one window or one browser
 * tab, never a whole screen (it would carry every other window, notification
 * and tray icon). A browser that does not say what was picked is refused too.
 */
export function shareProblem(settings: { displaySurface?: string }): ShareProblem | null {
    const surface = settings.displaySurface;
    if (surface === 'window' || surface === 'browser') return null;
    if (surface === 'monitor') return 'screen';
    return 'unknown';
}

/**
 * Whether a frame differs from an earlier one enough to send. Both are colour
 * thumbnails of the same size; one channel of one pixel past the noise is a
 * change (a typed character moves a pixel well past it at this size, and a
 * red that turns a green of the same brightness moves two channels).
 */
export function frameChanged(prev: Uint8Array | Uint8ClampedArray | null, next: Uint8Array | Uint8ClampedArray): boolean {
    if (!prev || prev.length !== next.length) return true;
    for (let i = 0; i < next.length; i++) {
        if (Math.abs(next[i] - prev[i]) > PIXEL_NOISE) return true;
    }
    return false;
}

/** RGBA pixels to the RGB values `frameChanged` compares (alpha says nothing on a screen). */
export function toThumb(rgba: Uint8ClampedArray): Uint8Array {
    const out = new Uint8Array((rgba.length / 4) * 3);
    for (let i = 0, j = 0; j < out.length; i += 4, j += 3) {
        out[j] = rgba[i];
        out[j + 1] = rgba[i + 1];
        out[j + 2] = rgba[i + 2];
    }
    return out;
}

/** The last two pictures sent, and how many beats in a row the window has looked like the older one. */
export interface SentPictures { last: Uint8Array | null; before: Uint8Array | null; back: number }
export const noPicturesSent = (): SentPictures => ({ last: null, before: null, back: 0 });

/**
 * Whether this beat's thumbnail is sent. The same as the last picture: no. The
 * same as the one before it: only once it has held for RETURN_BEATS beats, so
 * a blinking cursor is not sent twice a second but a dialog closed back onto
 * the earlier view is. Anything else: yes. Record what was sent with
 * `pictureSent`, once it was encoded.
 */
export function pictureToSend(sent: SentPictures, thumb: Uint8Array): boolean {
    if (sent.last && !frameChanged(sent.last, thumb)) { sent.back = 0; return false; }
    if (sent.before && !frameChanged(sent.before, thumb)) return ++sent.back >= RETURN_BEATS;
    sent.back = 0;
    return true;
}

export function pictureSent(sent: SentPictures, thumb: Uint8Array): void {
    sent.before = sent.last;
    sent.last = thumb;
    sent.back = 0;
}

/** The engine hears 16 kHz. */
export const ENGINE_RATE = 16000;

/**
 * Microphone samples (-1 to 1, at the audio context's rate) to 16 kHz 16-bit
 * audio. Each output sample averages the input samples it covers, which also
 * keeps sound above 8 kHz from folding back into speech.
 */
export function toPcm16(samples: Float32Array, rate: number): Int16Array {
    const ratio = rate / ENGINE_RATE;
    const length = Math.floor(samples.length / ratio);
    const out = new Int16Array(length);
    for (let i = 0; i < length; i++) {
        const from = Math.floor(i * ratio);
        const to = Math.max(from + 1, Math.floor((i + 1) * ratio));
        let sum = 0;
        for (let j = from; j < to; j++) sum += samples[j];
        const s = Math.max(-1, Math.min(1, sum / (to - from)));
        out[i] = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
    }
    return out;
}

/** The engine's 24 kHz 16-bit voice (base64) to samples an AudioBuffer takes. */
export function fromPcm16Base64(data: string): Float32Array<ArrayBuffer> {
    const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const out = new Float32Array(Math.floor(bytes.byteLength / 2));
    for (let i = 0; i < out.length; i++) out[i] = view.getInt16(i * 2, true) / 32768;
    return out;
}

/**
 * Whether a session state from the server may replace the one the page took
 * last. Answers and events come on separate connections and can land out of
 * order; the server numbers every state it makes (`seq`), so one made before
 * the newest taken is old news: taking it would undo a pause or bring back an
 * old epoch. Another session's state always takes over.
 */
export function takesOver(last: { id: string; seq: number } | null, next: { id: string; seq: number }): boolean {
    return !last || last.id !== next.id || next.seq >= last.seq;
}

/**
 * Whether a paused state from the server lets go of the page's Pause hold in a
 * window session. `out` holds the Pause presses whose request is still on its
 * way, `latest` the newest press. With an older press still out the state may
 * be that press's, and the newest one (on its way, or not heard at all) still
 * holds: a late Resume made before it would otherwise let the microphone flow.
 */
export function pausedStateReleases(out: Iterable<number>, latest: number): boolean {
    for (const press of out) if (press !== latest) return false;
    return true;
}
