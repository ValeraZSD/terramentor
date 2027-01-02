import { useState } from 'react';
import { ImageOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { ChatPhoto } from '../types';
import { isChatPhotoSrc } from '../utils/chatPhotos';
import { listFormat } from '../utils/locale';
import MarkedImage from './attachments/MarkedImage';
import type { ViewerPicture } from './attachments/ImageViewer';
import { markLabels } from './PhotoMarks';
import { PhotoCredit, PhotoOpener } from './TopicPhoto';

/**
 * A photo the assistant placed in an answer (server/chatPhotos.js), drawn
 * where the answer put it.
 *
 * The file is the library's own copy, served by the app (`/api/ai/photos/<id>`),
 * so it shows offline and no archive learns the conversation was reread. Any
 * other address draws nothing. Nothing is written under it, as in a lesson: a
 * press opens it full screen, with its name and its credit (author, the licence
 * linked to its deed, the archive's page), and the answer's other photos a
 * swipe away. The parts the answer pointed at are boxed on it (`marks`), there
 * and here; the parts the learner asked for are drawn as a lesson's marks are
 * (`photoMarks`). A photo the learner sent has no credit to show.
 */
const textOf = (photo: ChatPhoto, t: TFunction): string => {
    const named = [photo.alt || photo.title, ...(photo.marks ?? []).map(m => m.label)].filter(Boolean).join('. ');
    const asked = markLabels(photo.photoMarks);
    return asked.length ? `${named}. ${t("Marked on the photo: {{parts}}.", { parts: listFormat(asked) })}` : named;
};

const asPicture = (photo: ChatPhoto, t: TFunction): ViewerPicture => ({
    key: photo.uuid, src: photo.src, name: photo.title, width: photo.width, height: photo.height,
    marks: photo.marks, photoMarks: photo.photoMarks, alt: textOf(photo, t),
    footer: photo.author || photo.licence || photo.sourceUrl ? <PhotoCredit photo={photo} marked={!!(photo.marks?.length || photo.photoMarks?.length)} /> : undefined,
});

export function ChatPhotoFigure({ photo, album }: { photo: ChatPhoto | undefined; album?: ChatPhoto[] }) {
    const { t } = useTranslation();
    const [broken, setBroken] = useState(false);
    if (!photo || !isChatPhotoSrc(photo.src)) return null;
    const w = photo.width && photo.width > 0 ? photo.width : undefined;
    const h = photo.height && photo.height > 0 ? photo.height : undefined;
    const alt = textOf(photo, t);
    return (
        // The figure is what the picture's width is measured against (`cqw`): the button is as wide as the picture.
        <figure className="my-3 min-w-0" data-chat-photo={photo.uuid} style={{ containerType: 'inline-size' }}>
            {broken ? (
                <div className="flex items-center justify-center gap-2 h-32 px-4 text-center rounded-lg bg-fill text-sm text-secondary">
                    <ImageOff className="w-4 h-4 shrink-0" aria-hidden="true" />
                    {t("This photo could not be loaded.")}
                </div>
            ) : (
                <PhotoOpener
                    picture={asPicture(photo, t)}
                    album={album?.filter(p => isChatPhotoSrc(p.src)).map(p => asPicture(p, t))}
                    className="w-fit rounded-lg"
                >
                    {photo.marks?.length || photo.photoMarks?.length ? (
                        <MarkedImage
                            src={photo.src}
                            alt={alt}
                            width={w}
                            height={h}
                            marks={photo.marks}
                            photoMarks={photo.photoMarks}
                            maxWidth="100cqw"
                            maxHeight="18rem"
                            className="rounded-lg"
                        />
                    ) : (
                        <img
                            src={photo.src}
                            alt={alt}
                            width={w}
                            height={h}
                            loading="lazy"
                            decoding="async"
                            onError={() => setBroken(true)}
                            className="block w-auto h-auto max-w-full max-h-72 rounded-lg bg-fill"
                        />
                    )}
                </PhotoOpener>
            )}
        </figure>
    );
}
