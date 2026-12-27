/**
 * Pictures and sounds of a card that is not saved yet, so that its preview is
 * drawn by the same components as a saved one. Each gets a made-up id of the
 * shape a stored file's hash has; `CardMedia` asks here first where an id's
 * bytes are. The address never goes into a card's media itself, where one that
 * came with an import could point anywhere.
 */
const urls = new Map<string, string>();

export function holdFile(file: Blob): string {
    // Not randomUUID: a phone opens the app over plain http, where there is none.
    const id = Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('');
    urls.set(id, URL.createObjectURL(file));
    return id;
}

export const heldFileUrl = (id: string): string | undefined => urls.get(id);

export function releaseFile(id: string) {
    const url = urls.get(id);
    if (url) URL.revokeObjectURL(url);
    urls.delete(id);
}
