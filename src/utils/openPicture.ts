import { api, type FoundPicture } from '../api';
import { prepareImage } from './attachImage';
import type { NewPicture } from './covers';

/** A picture's bytes with its size as the browser draws it; throws when it cannot draw them. */
async function opened(blob: Blob, name: string): Promise<NewPicture> {
    const src = URL.createObjectURL(blob);
    const img = new Image();
    img.src = src;
    try {
        await img.decode();
        if (!img.naturalWidth || !img.naturalHeight) throw new Error('no size');
        return { src, blob, name, w: img.naturalWidth, h: img.naturalHeight };
    } catch (e) {
        URL.revokeObjectURL(src);
        throw e;
    }
}

/** The learner's own file made ready to send; null when it cannot be opened as a picture. */
export async function openFile(file: File): Promise<NewPicture | null> {
    const ready = await prepareImage(file);
    return ready && opened(ready.blob, ready.name).catch(() => null);
}

/** A found picture with the credit its cards will carry. */
export async function openFound(found: FoundPicture): Promise<NewPicture> {
    const blob = await api.foundPicture(found.id);
    return { ...await opened(blob, `${found.name}.${blob.type.split('/')[1] || 'png'}`), credit: found.credit };
}
