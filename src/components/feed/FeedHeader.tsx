import { Fragment, useEffect, useState } from 'react';
import { useStore } from '../../store';
import { FeedHeaderData } from '../../types';
import { parseDate } from '../../utils/tree';
import { TodayActivityModal } from '../overlays';
import TodayTopicsModal from './TodayTopicsModal';
import { BookOpen, CalendarDays, CheckCircle2, Clock, RefreshCw, Target } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { uiLocale } from '../../utils/locale';
import { useStudyTimeToday } from '../../hooks/useStudyClock';
import { useDuration } from '../studyTime/StudyTime';
import { IconButton } from '../ui/Button';
// One chip, whether it counts or navigates: the row must stay one line tall on
// a phone, so the touch rule is met by the header's own padding (see `Chip`).
import { Chip } from '../ui/Chip';
import { LABEL, MISSES } from '../plan/verdict';

interface Props {
    header: FeedHeaderData;
    loading: boolean;
}


/** Separators projects title themselves with: "Physics — Higher Level / Mock Exam". */
const TITLE_TAIL = /\s+[—–|/]\s+|\s+-\s+|:\s+/;

/** First segment of a project name: the whole name is in the heading below. */
function shortProjectName(name: string): string {
    const head = name.split(TITLE_TAIL)[0]?.trim();
    return head && head.length >= 3 ? head : name;
}

/**
 * Slim strip above the feed: date, the topics planned for today, today's
 * activity, the most-pressed deadline. The chips wrap: a deadline that does not
 * fit beside the counts takes a line of its own, and a chip wider than the row
 * breaks between its parts.
 * Deliberately no lists, no per-project breakdown — the feed IS the plan.
 *
 * **Every chip is a control**, because each one is a counter over records the
 * app still holds and a number you cannot open is a number you cannot check.
 * The topics chip says what a phone's reminder and widget say, and opens those
 * topics and the cards to review; a tap on the reminder or the widget lands here with them open
 * (`showTodayTopics`). It wears the accent: it is what to do today, the others
 * are what was done. The activity chips open today's ledger (every card,
 * question, lesson and closed topic, with its timestamp); the deadline chip
 * opens the plan that holds the date it names. The course itself opens from
 * its heading below (`CourseBlock`).
 */
export default function FeedHeader({ header, loading }: Props) {
    const { t } = useTranslation();
    const loadFeed = useStore(s => s.loadFeed);
    const openPlan = useStore(s => s.setShowScheduleModal);
    const [showActivity, setShowActivity] = useState(false);
    const showTopics = useStore(s => s.todayTopicsOpen);
    const setShowTopics = useStore(s => s.setTodayTopicsOpen);
    const openTopics = useStore(s => s.showTodayTopics);
    const studiedToday = useStudyTimeToday();
    const duration = useDuration();

    // The interface locale, not the device locale: the date is read under chrome in
    // the language the reader chose, and a Dutch date under English labels (or
    // the reverse) reads as a bug.
    const dateLabel = parseDate(header.date).toLocaleDateString(uiLocale(), {
        weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC',
    });
    const { stats, topics = [], deadline } = header;
    const listsNothing = showTopics && topics.length === 0;
    useEffect(() => { if (listsNothing) setShowTopics(false); }, [listsNothing, setShowTopics]);
    const accuracyPct = stats.accuracyToday != null ? Math.round(stats.accuracyToday * 100) : null;

    return (
        // The dialog is a SIBLING of the strip, never a child of it. A
        // backdrop-filter (the strip once had `backdrop-blur-sm`) or a
        // transform makes the element the containing block for every
        // `position: fixed` descendant — so a modal mounted inside it was
        // centred in a 76px-tall strip instead of the viewport, clipped and
        // half off-screen.
        //
        // No fill of its own: the strip scrolls away with the page (the
        // course block's header is what pins, CourseBlock), so a fill only
        // hid a band of the page pattern until it scrolled off. Its rule is
        // the column's width, like the course header's under it.
        <>
        <div className="max-w-2xl mx-auto px-3 sm:px-4">
            <div className="py-2 border-b border-line">
                {/* The date and the reload, then the chips on their own line. */}
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <h2 className="text-sm sm:text-lg font-bold text-strong truncate shrink-0 max-w-full">{dateLabel}</h2>

                    <div className="order-last basis-full min-w-0 flex flex-wrap items-center gap-1.5">
                        {topics.length > 0 && (
                            <Chip
                                tone="accent"
                                onClick={() => void openTopics()}
                                aria-haspopup="dialog"
                                icon={<BookOpen className="w-3 h-3" aria-hidden="true" />}
                            >
                                {t("{{count}} topics for today", { count: topics.length })}
                            </Chip>
                        )}
                        {/* Nothing done yet needs no counter: "0 done" read as "never studied". */}
                        {stats.itemsDoneToday > 0 && (
                            <Chip
                                onClick={() => setShowActivity(true)}
                                title={t("See everything you did today")}
                                icon={<CheckCircle2 className="w-3 h-3 text-emerald-500" aria-hidden="true" />}
                            >
                                {t("{{itemsDoneToday}} done", { itemsDoneToday: stats.itemsDoneToday })}
                            </Chip>
                        )}
                        {/* Today's study time, live: it moves as the study clock
                            counts, and opens the same ledger, where the time
                            is broken down by topic and by day of the week. */}
                        {studiedToday != null && studiedToday > 0 && (
                            <Chip
                                onClick={() => setShowActivity(true)}
                                title={t("Time studied today — see where it went")}
                                icon={<Clock className="w-3 h-3 text-accent-fg" aria-hidden="true" />}
                            >
                                {/* Says what it is: "2 min" alone beside "0 done"
                                    was read as the last item's length. */}
                                <span className="tabular-nums">{t("{{time}} studied", { time: duration(studiedToday) })}</span>
                            </Chip>
                        )}
                        {accuracyPct != null && (
                            <Chip
                                onClick={() => setShowActivity(true)}
                                title={t("{{accuracyPct}}% correct today — see which", { accuracyPct })}
                                icon={<Target className="w-3 h-3 text-accent-fg" aria-hidden="true" />}
                            >
                                {accuracyPct}%<span className="hidden sm:inline">{t("correct")}</span>
                            </Chip>
                        )}
                        {stats.cardsReviewedToday > 0 && (
                            <Chip
                                onClick={() => setShowActivity(true)}
                                title={t("See the cards you reviewed today")}
                                className="hidden sm:inline-flex"
                            >
                                {t("{{cardsReviewedToday}} cards", { count: stats.cardsReviewedToday, cardsReviewedToday: stats.cardsReviewedToday })}
                            </Chip>
                        )}
                        {deadline && (() => {
                            // The dated course under the MOST time pressure (its
                            // verdict against the learner's pace, then the soonest
                            // date). A course that will miss its date says so in
                            // the same words as its own page, beside the days
                            // left: a colour alone explains nothing.
                            const daysLeft = deadline.daysLeft < 0 ? null
                                : deadline.daysLeft === 0 ? t("Due today")
                                    : t("{{count}} days left", { count: deadline.daysLeft });
                            const asks = MISSES.has(deadline.band) || deadline.band === 'passed';
                            const verdict = asks ? t(LABEL[deadline.band]) : null;
                            const parts = [daysLeft, verdict].filter(p => p != null);
                            const tooltip = [deadline.name, daysLeft, t(LABEL[deadline.band])].filter(Boolean).join(' · ');
                            return (
                            <Chip
                                onClick={() => openPlan(true, deadline.projectId)}
                                tone={!asks ? 'neutral' : deadline.paceStatus === 'critical' ? 'red' : 'amber'}
                                shrink
                                title={t("{{tooltip}} — open the plan", { tooltip })}
                                className="max-w-full"
                                icon={<CalendarDays className="w-3 h-3 shrink-0" aria-hidden="true" />}
                            >
                                <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: deadline.color }} aria-hidden="true" />
                                {/* On a narrow row it breaks between its parts; nothing is cut. */}
                                <span className="min-w-0 whitespace-normal break-words text-start">
                                    <bdi>{shortProjectName(deadline.name)}</bdi>
                                    {parts.map(part => <Fragment key={part}> · <span className="inline-block">{part}</span></Fragment>)}
                                </span>
                            </Chip>
                            );
                        })()}
                    </div>

                    <IconButton
                        size="sm"
                        onClick={() => loadFeed()}
                        label={t("Rebuild the feed")}
                        className="ms-auto -me-1"
                        icon={<RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />}
                    />
                </div>
            </div>
        </div>

        {showActivity && (
            <TodayActivityModal date={header.date} onClose={() => setShowActivity(false)} />
        )}
        {showTopics && topics.length > 0 && (
            <TodayTopicsModal topics={topics} reviews={header.reviews ?? 0} onClose={() => setShowTopics(false)} />
        )}
        </>
    );
}
