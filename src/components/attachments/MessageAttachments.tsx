import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import type { ChatAttachment } from '../../types';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { FileGlyph, fileFacts } from './AttachmentChips';
import { shortName } from '../../utils/attachments';
import ImageViewer, { attachmentPictures } from './ImageViewer';
import { cx } from '../ui/vocabulary';

/** Tiles an album shows before the last one shown says how many more. */
const ALBUM_TILES = 4;

/**
 * How a picture sits in its tile. A photo fills it, as in the messaging
 * apps, losing a little at two sides; one far from the tile's shape (a long
 * screenshot, a panorama) is shown whole instead. So is any picture whose
 * edges are one flat colour (`page`: a drawing, a scan): its ink can come
 * within a few pixels of the edge, and it runs on to the tile's edge in its
 * own page colour. A picture of unknown size, or edges not yet read, fills it.
 */
export function tileFit(width: number | null | undefined, height: number | null | undefined, tile: number, page: boolean | null = null): 'cover' | 'contain' {
    if (!width || !height) return 'cover';
    const off = (width / height) / tile;
    if (page || Math.max(off, 1 / off) > 2.5) return 'contain';
    return 'cover';
}

/** What a tile read from its picture once it was in. */
export type PictureEdges = { colour: string; page: boolean; width: number; height: number };

/**
 * Whether a picture's edges are one flat colour, and which: given the
 * samples along the two edges that face the tile's open space when it is
 * shown whole, as RGBA. Flat when nearly all sit close to their median (a
 * grid line, a speck may stray; a photo's edge strays all along). Any
 * see-through sample says nothing about the colour behind it: not a page.
 */
export function flatEdges(rgba: ArrayLike<number>): { colour: string; page: boolean } {
    const px: number[][] = [];
    let clear = false;
    for (let i = 0; i < rgba.length; i += 4) {
        px.push([rgba[i], rgba[i + 1], rgba[i + 2]]);
        if (rgba[i + 3] < 250) clear = true;
    }
    const median = [0, 1, 2].map(c => { const v = px.map(p => p[c]).sort((x, y) => x - y); return v[v.length >> 1]; });
    const near = px.filter(p => p.every((v, c) => Math.abs(v - median[c]) < 12)).length;
    return { colour: `rgb(${median.join(' ')})`, page: !clear && px.length > 0 && near >= px.length * 0.8 };
}

/**
 * Reads the picture's edges that face the tile's open space when it is
 * shown whole: top and bottom of one wider than the tile, left and right of
 * a taller one. Null where the picture cannot be read.
 */
function readEdges(img: HTMLImageElement, tile: number): PictureEdges | null {
    try {
        const n = 16;
        const w = img.naturalWidth, h = img.naturalHeight;
        if (!w || !h) return null;
        const wide = w / h > tile;
        const canvas = document.createElement('canvas');
        canvas.width = wide ? n : 2; canvas.height = wide ? 2 : n;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return null;
        ctx.imageSmoothingQuality = 'high';
        // Only the outer 3% of each edge, in n samples along it: a drawing's
        // ink keeps a margin wider than that, so it never counts as edge.
        if (wide) {
            const s = Math.max(1, h * 0.03);
            ctx.drawImage(img, 0, 0, w, s, 0, 0, n, 1);
            ctx.drawImage(img, 0, h - s, w, s, 0, 1, n, 1);
        } else {
            const s = Math.max(1, w * 0.03);
            ctx.drawImage(img, 0, 0, s, h, 0, 0, 1, n);
            ctx.drawImage(img, w - s, 0, s, h, 1, 0, 1, n);
        }
        // The picture's own size as the browser shows it (a phone photo turned upright).
        return { ...flatEdges(ctx.getImageData(0, 0, canvas.width, canvas.height).data), width: w, height: h };
    } catch {
        return null;
    }
}

/** One tile of a message's album: its picture, filling the tile or shown whole on its own edge colour. */
function AlbumTile({ picture: a, wide, rest, onOpen }: { picture: ChatAttachment; wide: boolean; rest: { text: string; label: string } | null; onOpen: () => void }) {
    const shape = wide ? 2 : 4 / 3;
    // Read once the picture is in; until then it waits unseen, so a drawing
    // never shows cut first and then whole. (The tile is keyed by its shape
    // too: a reading belongs to the edges of the shape it was read for.)
    const [edges, setEdges] = useState<PictureEdges | null | undefined>(undefined);
    const fit = tileFit(edges?.width ?? a.width, edges?.height ?? a.height, shape, edges?.page ?? null);
    return (
        <button
            type="button"
            data-attachment-link
            data-fit={fit}
            onClick={onOpen}
            aria-haspopup="dialog"
            title={a.name}
            // The last tile of a long album says how many more, aloud too ("+3" read out is only "plus three").
            aria-label={rest ? `${a.name}, ${rest.label}` : undefined}
            style={fit === 'contain' && edges ? { backgroundColor: edges.colour } : undefined}
            className={cx(
                'group relative block overflow-hidden cursor-zoom-in bg-slate-100 dark:bg-slate-700 outline-none',
                wide ? 'col-span-2 aspect-[2/1]' : 'aspect-[4/3]',
            )}
        >
            <img
                src={api.attachmentFileUrl(a.id)}
                alt={a.name}
                loading="lazy"
                width={a.width ?? undefined}
                height={a.height ?? undefined}
                // A picture already complete when the tile mounts is read at once, without waiting on its
                // load event; one already broken (complete, no size) is shown as onError would.
                ref={img => { if (edges === undefined && img?.complete) setEdges(img.naturalWidth ? readEdges(img, shape) : null); }}
                onLoad={e => setEdges(readEdges(e.currentTarget, shape))}
                onError={() => setEdges(null)}
                className={cx('block w-full h-full', fit === 'cover' ? 'object-cover' : 'object-contain', edges === undefined && 'opacity-0')}
            />
            {rest && (
                <span data-album-more className="absolute inset-0 flex items-center justify-center bg-black/55 text-white text-2xl font-semibold">{rest.text}</span>
            )}
            {/* The focus ring over the picture: on the button itself it would sit under it. */}
            <span aria-hidden="true" className="pointer-events-none absolute inset-0 hidden group-focus-visible:block ring-2 ring-inset ring-accent" />
        </button>
    );
}

/**
 * The files a question was sent with, above its bubble. Its pictures sit
 * together as one album, as in the messaging apps: one picture keeps its own
 * shape; two to four are tiles (side by side, one wide over two, two by two);
 * past four, the fourth tile says how many more. Any tile opens the viewer
 * at its picture, with all of them to swipe through. Anything else is a card
 * with its name and what it is, under the album: the file stays in the
 * conversation, where it was asked about.
 */
export default function MessageAttachments({ attachments }: { attachments: ChatAttachment[] }) {
    const { t } = useTranslation();
    const num = useNumberFormat();
    // Which of the message's pictures is open: the viewer shows them as one album.
    const [viewing, setViewing] = useState<number | null>(null);
    const pictures = (attachments ?? []).filter(a => a.kind === 'image');
    const files = (attachments ?? []).filter(a => a.kind !== 'image');
    // The picture opened is no longer in the message: the viewer is closed, not
    // left to open by itself should the message get it back.
    if (viewing != null && !pictures[viewing]) setViewing(null);
    if (!attachments?.length) return null;
    const shown = pictures.length > ALBUM_TILES ? pictures.slice(0, ALBUM_TILES) : pictures;
    // The pictures no tile shows, as the fourth tile counts them ("+3" over seven).
    const hidden = pictures.length - shown.length;
    return (<>
        <ul className="flex flex-wrap justify-end gap-1.5 max-w-[85%] ms-auto" aria-label={t("Attached files")}>
            {pictures.length === 1 && (
                <li>
                    <button
                        type="button"
                        data-attachment-link
                        onClick={() => setViewing(0)}
                        aria-haspopup="dialog"
                        title={pictures[0].name}
                        className="block cursor-zoom-in rounded-xl overflow-hidden border border-slate-300 dark:border-slate-600 bg-slate-100 dark:bg-slate-700 outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    >
                        <img
                            src={api.attachmentFileUrl(pictures[0].id)}
                            alt={pictures[0].name}
                            loading="lazy"
                            width={pictures[0].width ?? undefined}
                            height={pictures[0].height ?? undefined}
                            className="block h-28 w-auto max-w-[14rem] object-cover"
                        />
                    </button>
                </li>
            )}
            {pictures.length > 1 && (
                <li className="w-72 max-w-full">
                    <div data-album-grid className="grid grid-cols-2 gap-0.5 rounded-xl overflow-hidden border border-slate-300 dark:border-slate-600 bg-slate-300 dark:bg-slate-600">
                        {shown.map((a, i) => (
                            <AlbumTile
                                // Three: the first is one wide tile over the other two.
                                key={`${a.id}:${shown.length === 3 && i === 0}`}
                                picture={a}
                                wide={shown.length === 3 && i === 0}
                                rest={i === shown.length - 1 && hidden > 0 ? { text: `+${num(hidden)}`, label: t("{{count}} more photos", { count: hidden }) } : null}
                                onOpen={() => setViewing(i)}
                            />
                        ))}
                    </div>
                </li>
            )}
            {files.map(a => (
                <li key={a.id}>
                    <a
                        data-attachment-link
                        href={api.attachmentFileUrl(a.id)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center gap-2 w-64 h-14 ps-2 pe-3 rounded-xl border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-800 can-hover:hover:bg-slate-50 dark:can-hover:hover:bg-slate-700 outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    >
                        <span className="flex items-center justify-center w-9 h-9 shrink-0 rounded-lg bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-200">
                            <FileGlyph fileType={a.fileType} name={a.name} />
                        </span>
                        <span className="min-w-0">
                            <span className="block truncate text-sm font-medium text-slate-800 dark:text-slate-100" title={a.name}>{shortName(a.name, 22)}</span>
                            <span className="block truncate text-xs text-slate-500 dark:text-slate-400">{fileFacts(t, num, a)}</span>
                        </span>
                    </a>
                </li>
            ))}
        </ul>
        <ImageViewer items={attachmentPictures(pictures)} index={viewing} onClose={() => setViewing(null)} />
    </>);
}
