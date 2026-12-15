// What the live screen teacher's page decides about what it shares and sends.
// Pure functions, so a gate can run them without a browser
// (tools/live-session-gates.mjs, section 9).

/** The size of the grey thumbnail two frames are compared at. */
export const THUMB_WIDTH = 128;
export const THUMB_HEIGHT = 72;
/** A thumbnail pixel that moved less than this is sensor or encoder noise. */
const PIXEL_NOISE = 10;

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
 * Whether a frame differs from an earlier one enough to send. Both are grey
 * thumbnails of the same size; one pixel past the noise is a change (a typed
 * character moves a pixel well past it at this size).
 */
export function frameChanged(prev: Uint8Array | Uint8ClampedArray | null, next: Uint8Array | Uint8ClampedArray): boolean {
    if (!prev || prev.length !== next.length) return true;
    for (let i = 0; i < next.length; i++) {
        if (Math.abs(next[i] - prev[i]) > PIXEL_NOISE) return true;
    }
    return false;
}

/** RGBA pixels to the grey values `frameChanged` compares. */
export function toGrey(rgba: Uint8ClampedArray): Uint8Array {
    const out = new Uint8Array(rgba.length / 4);
    for (let i = 0, j = 0; j < out.length; i += 4, j++) {
        out[j] = (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8;
    }
    return out;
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
