import { api, type FoundPicture } from '../api';
import { prepareImage } from './attachImage';
import type { NewPicture } from './covers';
import { COVER_PICTURE_SIDE } from '../../server/pictureCovers.js';

/** A picture's bytes with its size as the browser draws it; throws when it cannot draw them, or the server would refuse the size. */
async function opened(blob: Blob, name: string): Promise<NewPicture> {
    const src = URL.createObjectURL(blob);
    const img = new Image();
    img.src = src;
    try {
        await img.decode();
        if (!img.naturalWidth || !img.naturalHeight) throw new Error('no size');
        if (Math.max(img.naturalWidth, img.naturalHeight) > COVER_PICTURE_SIDE) throw new Error('too large');
        return { src, blob, name, w: img.naturalWidth, h: img.naturalHeight };
    } catch (e) {
        URL.revokeObjectURL(src);
        throw e;
    }
}

/** Is it, by its bytes and not its name, one of the kinds the server keeps (`PICTURE_MIMES`, server/coverCards.js)? */
async function isKept(blob: Blob): Promise<boolean> {
    const head = String.fromCharCode(...new Uint8Array(await blob.slice(0, 12).arrayBuffer()));
    return /^(\x89PNG|\xff\xd8\xff|GIF8|RIFF[^]{4}WEBP)/.test(head);
}

/** The learner's own file made ready to send; null when it cannot be opened as a picture. */
export async function openFile(file: File): Promise<NewPicture | null> {
    let ready = await prepareImage(file);
    // Another kind the browser can draw is drawn again as one the server keeps.
    if (ready && !await isKept(ready.blob)) ready = await prepareImage(file, { always: true });
    return ready && opened(ready.blob, ready.name).catch(() => null);
}

/** A found picture with the credit its cards will carry. */
export async function openFound(found: FoundPicture): Promise<NewPicture> {
    const blob = await api.foundPicture(found.id);
    return { ...await opened(blob, `${found.name}.${blob.type.split('/')[1] || 'png'}`), credit: found.credit };
}
