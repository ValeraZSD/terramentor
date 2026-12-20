import { Fragment, useState, type ReactNode } from 'react';
import { ImageOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { safeHref } from '../utils/url';
import type { TopicPhoto } from '../types';
import ImageViewer, { type ViewerPicture } from './attachments/ImageViewer';
import { cx } from './ui/vocabulary';

/**
 * A photo of a topic learned by sight (server/topicPhotos.js).
 *
 * The file is the library's own copy (`/api/media/<hash>`), so it shows offline.
 * Under it stand only the example's name and what to look at: a press opens the
 * photo full screen, and its credit (the author, the licence linked to its deed,
 * the archive's page for the file) is written there, along the bottom, the way
 * an encyclopedia credits its pictures on the page a press opens. The free
 * licences ask for the credit in any reasonable manner for the medium, a link
 * to a page that holds it included. Nothing here comes from a model but `shows`:
 * the address is built from the stored hash, never from lesson text.
 */

const HASH = /^[a-f0-9]{64}$/;

/** "Photo: Ann Lee · CC BY-SA 4.0 · Wikimedia Commons" ("Drawing:" for a drawing), each part a link where it has one. */
export type PhotoCreditFields = Pick<TopicPhoto, 'author' | 'licence' | 'licenceUrl' | 'sourceUrl'>;

/**
 * The credit. `viewer`: for the viewer's footer, on its black whatever the
 * theme; `page`: a quiet line under a photo on the page (an assistant answer).
 */
export function PhotoCredit({ photo, tone = 'viewer' }: { photo: PhotoCreditFields; tone?: 'viewer' | 'page' }) {
    const { t } = useTranslation();
    const source = safeHref(photo.sourceUrl);
    const licence = safeHref(photo.licenceUrl);
    // A drawing (a road sign, a symbol) is kept as the PNG the archive renders
    // of its SVG; its file page still names the SVG.
    const drawing = /\.svg$/i.test(photo.sourceUrl || '');
    // No key is stopped here: Escape and Tab on a link belong to the viewer.
    const link = (href: string | undefined, label: string) => href
        ? <a href={href} target="_blank" rel="noopener noreferrer" data-link className={cx('inline-block rounded-sm underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-accent', tone === 'viewer'
            ? 'text-white decoration-white/50 can-hover:hover:decoration-white'
            : 'decoration-slate-400 dark:decoration-slate-500 can-hover:hover:decoration-current')}>{label}</a>
        : <span>{label}</span>;
    const parts: ReactNode[] = [];
    if (photo.author) parts.push(<span key="a">{photo.author}</span>);
    if (photo.licence) parts.push(<span key="l">{link(licence, photo.licence)}</span>);
    parts.push(<span key="s">{link(source, 'Wikimedia Commons')}</span>);
    return (
        <p className={tone === 'page' ? 'text-xs leading-5 text-slate-600 dark:text-slate-300' : undefined}>
            {drawing ? t("Drawing:") : t("Photo:")}{' '}
            {/* Each dot stays with the item after it, so a wrapped credit never
                ends a line on a dot. Only the author runs long; it comes first
                and never carries a dot, so the items held together are short. */}
            {parts.map((p, i) => i > 0
                ? <Fragment key={i}>{' '}<span className="whitespace-nowrap">· {p}</span></Fragment>
                : <span key={i}>{p}</span>)}
        </p>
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

/** A photo (`children`, its `<img>`) that opens full screen with its credit. */
export function PhotoOpener({ picture, className, children }: { picture: ViewerPicture; className: string; children: ReactNode }) {
    const [open, setOpen] = useState(false);
    return (
        <>
            <OpenButton onOpen={() => setOpen(true)} className={className}>{children}</OpenButton>
            <ImageViewer items={[picture]} index={open ? 0 : null} onClose={() => setOpen(false)} />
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
    const alt = photo.shows ? `${photo.subject}. ${photo.shows}` : photo.subject;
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
                </OpenButton>
            )}
            <figcaption className="mt-2 space-y-0.5">
                <p className="text-sm font-medium text-slate-800 dark:text-slate-100">{photo.subject}</p>
                {photo.shows && <p className="text-sm text-slate-600 dark:text-slate-300">{photo.shows}</p>}
            </figcaption>
            {!onOpen && <ImageViewer items={[creditedPicture(photo, photo.subject)]} index={open ? 0 : null} onClose={() => setOpen(false)} />}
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
                items={shown.map(p => creditedPicture(p, p.subject))}
                index={viewing}
                albumLabel={t("Photos")}
                onClose={() => setViewing(null)}
            />
        </div>
    );
}
