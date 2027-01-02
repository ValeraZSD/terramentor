import { useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { ImageOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { safeHref } from '../utils/url';
import { listFormat } from '../utils/locale';
import type { PhotoCreditFields, TopicPhoto } from '../types';
import ImageViewer, { type ViewerPicture } from './attachments/ImageViewer';
import PhotoMarks, { markLabels } from './PhotoMarks';
import { cx } from './ui/vocabulary';

/**
 * A photo of a topic learned by sight (server/topicPhotos.js).
 *
 * The file is the library's own copy (`/api/media/<hash>`), so it shows offline.
 * Under it stand only the example's name and what to look at: a press opens the
 * photo full screen, and its credit (the author, the licence linked to its deed,
 * the archive's page for the file) is written there, under its name, the way
 * an encyclopedia credits its pictures on the page a press opens. The free
 * licences ask for the credit in any reasonable manner for the medium, a link
 * to a page that holds it included. Nothing here comes from a model but `shows`:
 * the address is built from the stored hash, never from lesson text.
 */

const HASH = /^[a-f0-9]{64}$/;

/** The archive a picture came from, by its page: its name, or its address. */
function archiveName(source: string | undefined) {
    const host = source ? new URL(source, 'https://commons.wikimedia.org').hostname.replace(/^www\./, '') : '';
    return !host || host === 'commons.wikimedia.org' ? 'Wikimedia Commons' : host;
}

/**
 * The credit in the viewer: "Photo: Ann Lee" ("Drawing:" for a drawing), and
 * under it "CC BY-SA 4.0 · Wikimedia Commons", each a link where it has one.
 * The dot stays with the licence, so a line too narrow for both (large text, a
 * long licence) breaks behind it, never before it. `onPage`: under the picture
 * on a page of the app, not over it in the dark viewer. `recording`: a card's
 * recording, on one quiet line, so it does not compete with the answer above.
 * `marked`: the app draws marks over this photo, which the free licences ask to be said.
 */
export function PhotoCredit({ photo, onPage = false, recording = false, marked = false }: { photo: PhotoCreditFields; onPage?: boolean; recording?: boolean; marked?: boolean }) {
    const { t } = useTranslation();
    const source = safeHref(photo.sourceUrl);
    const licence = safeHref(photo.licenceUrl);
    // A drawing (a road sign, a symbol) is kept as the PNG the archive renders
    // of its SVG; its file page still names the SVG.
    const drawing = /\.svg$/i.test(photo.sourceUrl || '');
    const kind = recording ? t("Word recording:") : drawing ? t("Drawing:") : t("Photo:");
    // Escape and Tab on a link belong to the viewer. On a card a press opens the link and does not flip the card.
    const onCard = recording ? {
        onClick: (e: MouseEvent) => e.stopPropagation(),
        onKeyDown: (e: KeyboardEvent) => { if (e.key === ' ' || e.key === 'Enter') e.stopPropagation(); },
    } : {};
    const link = (href: string | undefined, label: string) => href
        ? <a href={href} target="_blank" rel="noopener noreferrer" data-link {...onCard} className={cx('inline-block rounded-sm underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-accent', recording ? 'py-1 text-muted' : onPage ? 'text-accent-fg' : 'text-white decoration-white/50 can-hover:hover:decoration-white')}>{label}</a>
        : <span>{label}</span>;
    return (
        <>
            {photo.author && <p className={recording ? 'inline' : 'line-clamp-2'}>{kind} {photo.author}{recording && ' · '}</p>}
            <p className={recording ? 'inline' : undefined}>
                {!photo.author && <>{kind} </>}
                {photo.licence && <><span className="whitespace-nowrap">{link(licence, photo.licence)}{' ·'}</span>{' '}</>}
                {link(source, archiveName(source))}
            </p>
            {marked && <p>{t("Marks added by Terramentor.")}</p>}
        </>
    );
}

/** A credited photo as the viewer shows it: `name` along the top, the credit along the bottom. */
export function creditedPicture(photo: { hash: string; uuid?: string; width?: number | null; height?: number | null } & PhotoCreditFields, name: string): ViewerPicture {
    return {
        // A topic may hold one file twice; its rows still differ.
        key: photo.uuid || photo.hash,
        src: `/api/media/${photo.hash}`,
        name,
        width: photo.width,
        height: photo.height,
        footer: <PhotoCredit photo={photo} />,
    };
}

/**
 * A lesson's photo for the viewer: credited, with the marks a model placed on
 * it, and a text that names them (the drawn layer is hidden from a screen
 * reader). Practice and cards open photos through `creditedPicture` alone.
 */
function lessonPicture(photo: TopicPhoto, text: string): ViewerPicture {
    return { ...creditedPicture(photo, photo.subject), photoMarks: photo.marks, alt: text, footer: <PhotoCredit photo={photo} marked={!!photo.marks?.length} /> };
}

/** The photo's text: the example, what to look at, and what is marked on it. */
function photoText(photo: TopicPhoto, t: TFunction): string {
    const base = photo.shows ? `${photo.subject}. ${photo.shows}` : photo.subject;
    const labels = markLabels(photo.marks);
    return labels.length ? `${base} ${t("Marked on the photo: {{parts}}.", { parts: listFormat(labels) })}` : base;
}

/**
 * The press target around a photo: it looks pressable (a zoom pointer, a focus
 * ring) and opens the viewer. The press stops here: a flash card's plate turns
 * on any click inside it. `className` carries the photo's rounding.
 */
function OpenButton({ onOpen, className, children }: { onOpen: () => void; className: string; children: ReactNode }) {
    return (
        <button
            type="button"
            onClick={e => { e.stopPropagation(); onOpen(); }}
            aria-haspopup="dialog"
            data-photo-open
            className={cx('block max-w-full cursor-zoom-in outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-slate-900', className)}
        >
            {children}
        </button>
    );
}

/**
 * A photo (`children`, its `<img>`) that opens full screen with its credit:
 * alone, or as one of the pictures it belongs with (`album`, `picture` in it).
 */
export function PhotoOpener({ picture, album, className, children }: { picture: ViewerPicture; album?: ViewerPicture[]; className: string; children: ReactNode }) {
    const [open, setOpen] = useState(false);
    const items = album?.some(p => p.key === picture.key) ? album : [picture];
    return (
        <>
            <OpenButton onOpen={() => setOpen(true)} className={className}>{children}</OpenButton>
            <ImageViewer items={items} index={open ? items.findIndex(p => p.key === picture.key) : null} onClose={() => setOpen(false)} />
        </>
    );
}

/**
 * One photo with its example name and what to look at. It keeps its own shape
 * (a crop or a frame could cut off what the learner is told to look at), up to
 * a height that leaves the text in view. `onOpen`: an album around it opens it
 * (TopicPhotoGrid); else it opens alone.
 */
export function TopicPhotoFigure({ photo, onOpen }: { photo: TopicPhoto; onOpen?: () => void }) {
    const { t } = useTranslation();
    const [broken, setBroken] = useState(false);
    const [open, setOpen] = useState(false);
    if (!HASH.test(photo.hash)) return null;
    const alt = photoText(photo, t);
    const marks = photo.marks ?? [];
    const w = photo.width && photo.width > 0 ? photo.width : undefined;
    const h = photo.height && photo.height > 0 ? photo.height : undefined;
    return (
        <figure className="min-w-0" data-topic-photo={photo.uuid}>
            {broken ? (
                <div className="flex items-center justify-center gap-2 h-40 px-4 text-center rounded-lg bg-slate-100 dark:bg-slate-800 text-sm text-slate-500 dark:text-slate-400">
                    <ImageOff className="w-4 h-4 shrink-0" aria-hidden="true" />
                    {t("This photo could not be loaded.")}
                </div>
            ) : (
                <OpenButton onOpen={onOpen ?? (() => setOpen(true))} className="mx-auto w-fit rounded-lg">
                    {/* Exactly the photo's box, so the marks (in fractions of it) sit on what they mark; as one frame, they leave the page with it while the viewer shows it. */}
                    <span data-marked-frame className="relative block overflow-hidden rounded-lg">
                        <img
                            src={`/api/media/${photo.hash}`}
                            alt={alt}
                            width={w}
                            height={h}
                            loading="lazy"
                            decoding="async"
                            onError={() => setBroken(true)}
                            className="block w-auto h-auto max-w-full max-h-[28rem] rounded-lg bg-slate-100 dark:bg-slate-800"
                        />
                        {marks.length > 0 && <PhotoMarks marks={marks} />}
                    </span>
                </OpenButton>
            )}
            <figcaption className="mt-2 space-y-0.5">
                <p className="text-sm font-medium text-slate-800 dark:text-slate-100">{photo.subject}</p>
                {photo.shows && <p className="text-sm text-slate-600 dark:text-slate-300">{photo.shows}</p>}
            </figcaption>
            {!onOpen && <ImageViewer items={[lessonPicture(photo, alt)]} index={open ? 0 : null} onClose={() => setOpen(false)} />}
        </figure>
    );
}

/**
 * Several photos in as many columns as the container fits, each in its own
 * shape: columns, not a grid, so a tall photo does not leave a gap beside it.
 * A press opens them as one album, at the photo pressed.
 */
export function TopicPhotoGrid({ photos, className = '' }: { photos: TopicPhoto[]; className?: string }) {
    const { t } = useTranslation();
    const [viewing, setViewing] = useState<number | null>(null);
    const shown = photos.filter(p => HASH.test(p.hash));
    if (shown.length === 0) return null;
    return (
        <div className={`columns-[13rem] gap-4 ${className}`}>
            {shown.map((p, i) => (
                <div key={p.uuid} className="break-inside-avoid mb-5">
                    <TopicPhotoFigure photo={p} onOpen={() => setViewing(i)} />
                </div>
            ))}
            <ImageViewer
                items={shown.map(p => lessonPicture(p, photoText(p, t)))}
                index={viewing}
                albumLabel={t("Photos")}
                onClose={() => setViewing(null)}
            />
        </div>
    );
}
