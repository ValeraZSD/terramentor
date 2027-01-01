import { FeedNoticeCard } from '../../types';
import { Info } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { k } from '../../i18n';
import { modelSetHere } from '../../refusedSettings';
import { useAppNavigate } from '../../hooks/useAppNavigate';
import { Button } from '../ui/Button';

const AI_OFF = k("AI is off: the feed shows lessons already written, your notes, saved questions and reviews. Turn it on in Settings → AI & Models for new lessons.");
const NO_MODEL = k("New lessons need an AI model. Everything already here keeps working.");
/** The notices with one thing to do about them: the button does it. */
const NEEDS_AI = new Set<string>([AI_OFF, NO_MODEL]);

/**
 * The sentences `composeFeed` can send, mirrored so the extractor sees
 * them.
 *
 * A notice is written by the SERVER, in English, and arrives as `card.message`
 * — so the one card on the home page that explains itself was the one card that
 * stayed English in every language. The set is closed and short, so the English
 * is the key and `t()` resolves it here; `feed-gates.mjs` asserts the server's
 * own set against these, so a new notice fails a gate instead of shipping
 * untranslated — which is exactly what the course scope's all-clear did.
 */
export const NOTICE_MESSAGES = [
    k("Personalized lessons are being prepared in the background — meanwhile the feed serves each topic's overview and saved questions."),
    // Says "lessons already written" because the stream under it serves them:
    // "built from your notes" sat above a full AI lesson and read as a lie.
    AI_OFF,
    k("You're all caught up — nothing scheduled, no reviews due. Open a course to get ahead."),
    k("You're all caught up in this course — every topic is finished and no review is due."),
    NO_MODEL,
    k("This course has no topics yet — add some from its Outline tab."),
    k("None of your courses has any topics yet — open one and add some from its Outline tab."),
    k("That's today's cards done — more come back tomorrow."),
    k("Nothing is planned and your reviews wait."),
    k("That's everything this course has ready right now."),
    k("That's everything for now — come back later or open a course to go deeper."),
    k("Cards that ask with a picture or a sound wait for your computer."),
    // The two a phone says by itself (src/offline/engine/across.js).
    k("Without your computer, the feed shows lessons already written, your notes, saved questions and reviews."),
    k("That's everything for now from the courses on this device. Your other courses are on your computer."),
];

/** Quiet system card: AI-off notice, all-caught-up, catch-up explainer. */
export default function NoticeCard({ card }: { card: FeedNoticeCard }) {
    const { t } = useTranslation();
    const navigate = useAppNavigate();
    // No model where the server sets it: the learner can only wait.
    const down = card.message === NO_MODEL && modelSetHere();
    return (
        <section
            aria-label={t("Notice")}
            className="flex flex-wrap items-center gap-3 p-4 rounded-2xl border border-slate-200 dark:border-slate-700 canvas-card-notice scroll-mt-20"
        >
            <div className="flex min-w-0 flex-1 basis-60 items-start gap-3">
                <Info className="w-4 h-4 text-muted shrink-0 mt-0.5" aria-hidden="true" />
                <div className="text-sm text-secondary">
                    {!down && <p>{t(card.message)}</p>}
                    {down && <p className="font-medium text-strong">{t("The AI can't be reached right now")}</p>}
                    {down && <p>{t('Nothing you did caused this. Try again in a few minutes.')}</p>}
                </div>
            </div>
            {NEEDS_AI.has(card.message) && !down && (
                <Button size="sm" onClick={() => navigate('/settings#ai')}>{t("Set up AI")}</Button>
            )}
        </section>
    );
}
