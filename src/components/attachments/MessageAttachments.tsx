import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import type { ChatAttachment } from '../../types';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { FileGlyph, fileFacts } from './AttachmentChips';
import { shortName } from '../../utils/attachments';
import ImageViewer from './ImageViewer';

/**
 * The files a question was sent with, above its bubble: a picture as itself
 * (a thumbnail that opens the message's pictures in the viewer, over the app,
 * as an album to swipe through), anything else as a card with its name
 * and what it is. The way the five big chat apps show them — the file stays in
 * the conversation, where it was asked about.
 */
export default function MessageAttachments({ attachments }: { attachments: ChatAttachment[] }) {
    const { t } = useTranslation();
    const num = useNumberFormat();
    // Which of the message's pictures is open: the viewer shows them as one album.
    const [viewing, setViewing] = useState<number | null>(null);
    const pictures = (attachments ?? []).filter(a => a.kind === 'image');
    // The picture opened is no longer in the message: the viewer is closed, not
    // left to open by itself should the message get it back.
    if (viewing != null && !pictures[viewing]) setViewing(null);
    if (!attachments?.length) return null;
    return (<>
        <ul className="flex flex-wrap justify-end gap-1.5 max-w-[85%] ms-auto" aria-label={t("Attached files")}>
            {attachments.map(a => (
                <li key={a.id}>
                    {a.kind === 'image' ? (
                        <button
                            type="button"
                            data-attachment-link
                            onClick={() => setViewing(pictures.indexOf(a))}
                            aria-haspopup="dialog"
                            title={a.name}
                            className="block cursor-zoom-in rounded-xl overflow-hidden border border-slate-200 dark:border-slate-600 bg-slate-100 dark:bg-slate-700 outline-none focus-visible:ring-2 focus-visible:ring-accent"
                        >
                            <img
                                src={api.attachmentFileUrl(a.id)}
                                alt={a.name}
                                loading="lazy"
                                width={a.width ?? undefined}
                                height={a.height ?? undefined}
                                className="block h-28 w-auto max-w-[14rem] object-cover"
                            />
                        </button>
                    ) : (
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
                    )}
                </li>
            ))}
        </ul>
        <ImageViewer items={pictures} index={viewing} onClose={() => setViewing(null)} />
    </>);
}
