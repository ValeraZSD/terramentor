import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ExternalLink, Loader2 } from 'lucide-react';
import Modal from './Modal';
import { Button, ButtonLink } from './ui/Button';
import { api } from '../api';
import { failureText } from '../utils/failureText';
import { bestHit, canMarkFoundWords, drawFoundBoxes, FOUND_MAX, foundRanges, queryParts } from '../utils/foundWords';

/** The document a dialog shows: its id, its title, whether its original file can be
 *  opened (left out, the text's own answer says), and the words a search found it by. */
export interface TextDocument {
    id: number;
    title: string;
    original?: boolean;
    find?: string;
}

/**
 * A library document's extracted text, exactly what the AI reads of it: from
 * the vault's eye button, and from a Sources entry whose file the browser
 * cannot show itself (a Word file, a slide deck) or that has no file at all.
 * Built on `Modal`, so it portals out of a drawer and owns focus and Escape.
 */
export default function DocumentTextDialog({ doc, onClose }: { doc: TextDocument | null; onClose: () => void }) {
    const { t } = useTranslation();
    const [loaded, setLoaded] = useState<{ id: number; text: string; original?: boolean; failed?: string } | null>(null);
    // Bumped by Retry, so the request runs again for the same document.
    const [attempt, setAttempt] = useState(0);
    const id = doc?.id;
    const current = loaded && loaded.id === id ? loaded : null;
    // The text of the document open NOW, or null while it loads: the one
    // shown last time is never drawn under another document's title.
    const text = current ? current.text : null;
    const failed = current?.failed;

    useEffect(() => {
        if (id == null) {
            // Closed: a failure shown for this document must not be what the
            // same document opens on next time, before its request has answered.
            setLoaded(prev => (prev?.failed ? null : prev));
            return;
        }
        let live = true;
        api.getDocumentText(id)
            .then(({ content, original }) => { if (live) setLoaded({ id, text: content ?? '', original }); })
            .catch((e: unknown) => {
                // A failed request is not an empty file: the dialog says so.
                if (live) setLoaded({ id, text: '', failed: failureText(e, t("The text didn't load.")) });
            });
        return () => { live = false; };
    }, [id, attempt, t]);

    // Opened from a search: its words are marked, and the text opens at the
    // first place they stand together. Drawn again when the lines rewrap.
    const find = doc?.find ?? '';
    const bodyRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const body = bodyRef.current;
        const parts = queryParts(find);
        if (!body || !text || !parts.length || !canMarkFoundWords()) return;
        const all = foundRanges(body, parts);
        if (!all.length) return;
        // In a long file a common word alone passes the limit: the marks go around the place it opens at.
        const best = bestHit(text, all.map(r => r.startOffset), parts);
        const from = Math.max(0, best - FOUND_MAX / 2);
        const ranges = all.slice(from, from + FOUND_MAX);
        let clear = drawFoundBoxes(body, ranges);
        const scroller = body.parentElement!;
        const at = all[best].getBoundingClientRect();
        scroller.scrollTop += at.top - scroller.getBoundingClientRect().top - scroller.clientHeight / 3;
        const watch = typeof ResizeObserver === 'undefined' ? null
            : new ResizeObserver(() => { clear(); clear = drawFoundBoxes(body, ranges); });
        watch?.observe(body);
        return () => { watch?.disconnect(); clear(); };
    }, [text, find]);

    return (
        <Modal isOpen={!!doc} onClose={onClose} title={doc?.title ?? ''} maxWidth="max-w-2xl" fill>
            <div className="flex shrink-0 items-center gap-3 px-6 py-2 border-b border-slate-200 dark:border-slate-700">
                {/* Said for a learner, not a developer: what this text IS, with
                    no character count (the vault's list carries the size). */}
                <span className="min-w-0 flex-1 text-sm text-slate-500 dark:text-slate-400">
                    {t("Text the assistant reads")}
                </span>
                {doc && (doc.original ?? current?.original) && (
                    <ButtonLink
                        size="sm"
                        href={api.documentOriginalUrl(doc.id)}
                        target="_blank"
                        rel="noreferrer"
                        icon={<ExternalLink className="w-4 h-4" />}
                    >
                        {t("Open original")}
                    </ButtonLink>
                )}
            </div>
            <div className="min-h-0 flex-1 overflow-auto px-6 py-4">
                {text == null ? (
                    <div className="flex items-center gap-2 text-sm text-slate-500 dark:text-slate-400">
                        <Loader2 className="w-4 h-4 animate-spin" /> {t("Loading…")}
                    </div>
                ) : failed ? (
                    <div className="flex flex-wrap items-center gap-3 text-sm text-slate-500 dark:text-slate-400">
                        <p role="alert">{failed}</p>
                        <Button size="sm" onClick={() => { setLoaded(null); setAttempt(n => n + 1); }}>{t("Try again")}</Button>
                    </div>
                ) : text ? (
                    // The reading font, not a log's: line breaks kept, nothing monospaced.
                    <div ref={bodyRef} className="whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-700 dark:text-slate-300">
                        {text}
                    </div>
                ) : (
                    <p className="text-sm text-slate-500 dark:text-slate-400">{t("No text was extracted from this file.")}</p>
                )}
            </div>
        </Modal>
    );
}
