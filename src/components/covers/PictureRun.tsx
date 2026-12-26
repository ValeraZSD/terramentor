import { useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useDialogFocus } from '../../hooks/useDialogFocus';
import { usePortalAccent } from '../../hooks/usePortalAccent';
import { useTapGuard } from '../../hooks/useTapGuard';
import { FILL_OVERLAY, FILL_PANEL } from '../ui/Dialog';
import { cx } from '../ui/vocabulary';
import { TalkLineOverPage } from '../talk/TalkLine';
import { TalkWayHere } from '../talk/TalkWay';

/**
 * A run through a topic's cards when some of them ask about a picture: over the
 * page instead of in the topic's side panel, where a labelled diagram was the
 * size of a stamp. The run itself is the same one (`FlashcardView`).
 */
export default function PictureRun({ onClose, children }: { onClose: () => void; children: ReactNode }) {
    const { t } = useTranslation();
    const dialogRef = useRef<HTMLDivElement>(null);
    useDialogFocus(true, dialogRef, { onEscape: onClose });
    const { anchor, accent } = usePortalAccent(true);
    const backdrop = useTapGuard(onClose, true);
    return (
        <>
            <span ref={anchor} className="hidden" aria-hidden="true" />
            {createPortal((
                <div className={cx('fixed inset-0 z-50 flex items-stretch justify-center sm:items-center', FILL_OVERLAY, '[@media(max-height:30rem)]:!p-0')} style={accent}>
                    <div className="absolute inset-0 bg-scrim" {...backdrop} aria-hidden="true" />
                    <div
                        ref={dialogRef}
                        tabIndex={-1}
                        role="dialog"
                        aria-modal="true"
                        aria-label={t("Flashcard Review")}
                        className={cx('board-frame relative flex w-full flex-col overflow-hidden bg-surface shadow-xl outline-none sm:max-w-5xl sm:rounded-2xl', FILL_PANEL,
                            // A phone on its side: every line of height goes to the card.
                            '[@media(max-height:30rem)]:safe-p-0 [@media(max-height:30rem)]:!h-full [@media(max-height:30rem)]:!max-w-none [@media(max-height:30rem)]:!rounded-none')}
                    >
                        <TalkLineOverPage canOpen={false} />
                        <div className="flex shrink-0 justify-end px-4 pt-2 empty:hidden"><TalkWayHere /></div>
                        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
                    </div>
                </div>
            ), document.body)}
        </>
    );
}
