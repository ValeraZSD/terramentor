/// <reference lib="webworker" />
// The screen teacher's frames, off the page's thread. The worker keeps the
// beat (a page behind the taught program has its own timers slowed to once a
// minute; a worker's are not), the page grabs a picture of the shared window
// on each beat and hands it here, and only a picture that changed is encoded
// and sent back for the server.
//
// A blinking text cursor changes the picture every half second and back: a
// return to the picture sent before the last counts as a change only once it
// has held for a few beats (`pictureToSend`).
import { THUMB_HEIGHT, THUMB_WIDTH, noPicturesSent, pictureSent, pictureToSend, toThumb } from '../../utils/liveCapture';

/** A frame's long edge. The engine sees small text at this size; more only costs upload. */
const MAX_EDGE = 1600;
const BEAT_MS = 500;
const JPEG_QUALITY = 0.8;

type In = { type: 'start' } | { type: 'stop' } | { type: 'forget' } | { type: 'frame'; bitmap: ImageBitmap };

const scope = self as unknown as DedicatedWorkerGlobalScope;
let beat: ReturnType<typeof setInterval> | null = null;
let sent = noPicturesSent();
const thumbCanvas = new OffscreenCanvas(THUMB_WIDTH, THUMB_HEIGHT);
const thumbCtx = thumbCanvas.getContext('2d', { willReadFrequently: true })!;

async function onFrame(bitmap: ImageBitmap): Promise<void> {
    try {
        thumbCtx.drawImage(bitmap, 0, 0, THUMB_WIDTH, THUMB_HEIGHT);
        const thumb = toThumb(thumbCtx.getImageData(0, 0, THUMB_WIDTH, THUMB_HEIGHT).data);
        if (!pictureToSend(sent, thumb)) return;
        const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
        const w = Math.max(1, Math.round(bitmap.width * scale));
        const h = Math.max(1, Math.round(bitmap.height * scale));
        const canvas = new OffscreenCanvas(w, h);
        canvas.getContext('2d')!.drawImage(bitmap, 0, 0, w, h);
        const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: JPEG_QUALITY });
        const buffer = await blob.arrayBuffer();
        scope.postMessage({ type: 'jpeg', buffer, width: bitmap.width, height: bitmap.height }, [buffer]);
        // Counted as sent only once it was encoded and handed over: a picture the encoder
        // refused goes again on the next beat.
        pictureSent(sent, thumb);
    } catch { /* the next beat tries again */ } finally {
        bitmap.close();
        scope.postMessage({ type: 'ready' });
    }
}

scope.onmessage = (e: MessageEvent<In>) => {
    const m = e.data;
    if (m.type === 'start') {
        if (!beat) beat = setInterval(() => scope.postMessage({ type: 'beat' }), BEAT_MS);
    } else if (m.type === 'stop') {
        if (beat) { clearInterval(beat); beat = null; }
    } else if (m.type === 'forget') {
        sent = noPicturesSent();
    } else if (m.type === 'frame') {
        void onFrame(m.bitmap);
    }
};
