import { useState } from 'react';
import { ImageOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ChatPhoto } from '../types';
import { isChatPhotoSrc } from '../utils/chatPhotos';
import { PhotoCredit, PhotoOpener } from './TopicPhoto';

/**
 * A photo the assistant placed in an answer (server/chatPhotos.js), drawn
 * where the answer put it.
 *
 * The file is the library's own copy, served by the app (`/api/ai/photos/<id>`),
 * so it shows offline and no archive learns the conversation was reread. Any
 * other address draws nothing. Under it stands its credit (author, the licence
 * linked to its deed, the archive's page): in a chat the credit also says the
 * picture is a real photo from an archive, not one a model made. A press
 * opens it full screen with the same credit.
 */
export function ChatPhotoFigure({ photo }: { photo: ChatPhoto | undefined }) {
    const { t } = useTranslation();
    const [broken, setBroken] = useState(false);
    if (!photo || !isChatPhotoSrc(photo.src)) return null;
    const w = photo.width && photo.width > 0 ? photo.width : undefined;
    const h = photo.height && photo.height > 0 ? photo.height : undefined;
    const alt = photo.alt || photo.title;
    return (
        <figure className="my-3 min-w-0" data-chat-photo={photo.uuid}>
            {broken ? (
                <div className="flex items-center justify-center gap-2 h-32 px-4 text-center rounded-lg bg-slate-100 dark:bg-slate-800 text-sm text-slate-500 dark:text-slate-400">
                    <ImageOff className="w-4 h-4 shrink-0" aria-hidden="true" />
                    {t("This photo could not be loaded.")}
                </div>
            ) : (
                <PhotoOpener
                    picture={{ key: photo.uuid, src: photo.src, name: photo.title, width: w, height: h, footer: <PhotoCredit photo={photo} /> }}
                    className="w-fit rounded-lg"
                >
                    <img
                        src={photo.src}
                        alt={alt}
                        width={w}
                        height={h}
                        loading="lazy"
                        decoding="async"
                        onError={() => setBroken(true)}
                        className="block w-auto h-auto max-w-full max-h-72 rounded-lg bg-slate-100 dark:bg-slate-800"
                    />
                </PhotoOpener>
            )}
            <figcaption className="mt-1.5">
                <PhotoCredit photo={photo} tone="page" />
            </figcaption>
        </figure>
    );
}
