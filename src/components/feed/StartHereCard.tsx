// The one next step of a library with no course, the same card in the same
// place on Today, Courses and the Atlas: its button opens the New course form. While a course is being
// written Today's names the course and says the first lesson lands here. Once a
// lesson is on Today the lesson is the next step, and this card is gone.
// It is the only thing on the page, so the page centres it and it is drawn
// large and centred: a small card at the top left the middle empty and read
// as less important than it is.
// When no course can be written (no model, AI off, a model that does not
// answer) it also offers the sample course, which needs none: its lessons,
// questions and cards come with it, and it opens on Today.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useRowOrStack } from '../../hooks/useRowOrStack';
import { BookOpen, Compass, Loader2, Map as MapIcon, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '../ui/Button';
import { cx } from '../ui/vocabulary';
import { useAppNavigate } from '../../hooks/useAppNavigate';
import { usePhoneNav } from '../../hooks/usePhoneNav';
import ArrivingCourses from './ArrivingCourses';
import LivingWater from '../welcome/LivingWater';
import { api } from '../../api';
import { useStore } from '../../store';
import { offersSampleCourse } from '../../utils/aiStatus';
import { addSampleCourse } from '../../samples/sampleCourse';

/** Courses and the Atlas with no course: a page that is nothing but the card, on its own
 *  scrolling canvas. A column as tall as the view holds the card a little above its middle,
 *  as on Today; courses on their way take its place. `heading`: the page's name, for a
 *  screen reader only. */
export function StartHereCanvas({ heading, children }: { heading: ReactNode; children: ReactNode }) {
    return <div className="h-full overflow-y-auto page-canvas" data-page-canvas="">{heading}<StartHerePage>{children}</StartHerePage></div>;
}

function StartHerePage({ children }: { children: ReactNode }) {
    return (
        <div className="max-w-2xl mx-auto px-4 pt-4 min-h-full flex flex-col gap-5" style={{ paddingBottom: 'calc(1rem + var(--task-dock-h, 0px))' }}>
            <ArrivingCourses>
                <div className="flex-[2]" aria-hidden="true" />
                {children}
                <div className="flex-[3]" aria-hidden="true" />
            </ArrivingCourses>
        </div>
    );
}

/**
 * `writing`: the course being written ('' when it has no name yet), or null.
 * `onCreate`: what New course does where the form is on this page; elsewhere it
 * goes there. `paused`: a window stands over the card, so its water rests.
 * `atlas`: on the Atlas, where it says what will be shown there.
 */
export default function StartHereCard({ writing = null, onCreate, paused = false, atlas = false }: { writing?: string | null; onCreate?: () => void; paused?: boolean; atlas?: boolean }) {
    const { t } = useTranslation();
    const Icon = atlas ? MapIcon : Compass;
    return (
        <section aria-label={t("Start here")} className="rounded-2xl border border-accent/40 canvas-card-accent px-5 sm:px-8 py-8 text-center">
            <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-accent/15 text-accent-fg" aria-hidden="true">
                {/* While the course is written the spinner takes the icon's place: beside
                    a centred line it hung apart from the text once the line wrapped. */}
                {writing == null
                    ? <Icon className="h-6 w-6" />
                    : <Loader2 className="h-6 w-6 animate-spin" />}
            </span>
            {/* Over "Nothing to map yet" it would name a step that line does not give. */}
            {!atlas && <p className="mt-3 text-sm font-semibold text-accent-fg">{t("Start here")}</p>}
            {writing == null ? <FirstCourse onCreate={onCreate} paused={paused} atlas={atlas} /> : (
                <>
                    <p className="mt-1 text-2xl font-semibold text-slate-900 dark:text-white break-words">{writing || t("Your new course")}</p>
                    <p role="status" className="mx-auto mt-2 max-w-md text-base text-slate-600 dark:text-slate-300">
                        {t("Writing your first lesson. It opens here when it is ready.")}
                    </p>
                </>
            )}
        </section>
    );
}

/**
 * The heading, its line and the button row. Its own component so the row's
 * measurement starts when the row itself mounts: a card that first showed a
 * course being written had no row to measure, and never measured it later.
 */
function FirstCourse({ onCreate, paused, atlas }: { onCreate?: () => void; paused: boolean; atlas: boolean }) {
    const { t, i18n } = useTranslation();
    const phone = usePhoneNav();
    const confirming = useStore(s => s.confirmDialog.isOpen);
    const navigate = useAppNavigate();
    const loadProjects = useStore(s => s.loadProjects);
    const loadFeed = useStore(s => s.loadFeed);
    const addToast = useStore(s => s.addToast);
    const [sample, setSample] = useState(false);
    // Whether the card may show yet: once the status answers (or fails), or
    // after a wait longer than the server's model check (5 s, for a model
    // that does not answer). Shown at once, a library with no model saw the
    // AI pitch with New course as the primary, then both flipped; so an
    // answer that comes after the card has shown changes nothing.
    const [known, setKnown] = useState(false);
    const [adding, setAdding] = useState(false);
    const live = useRef(true);
    const shown = useRef(false);
    useEffect(() => {
        live.current = true;
        shown.current = false;
        const show = () => { shown.current = true; setKnown(true); };
        const wait = window.setTimeout(show, 6000);
        api.getAIStatus()
            .then(s => { if (live.current && !shown.current) setSample(offersSampleCourse(s)); })
            .catch(() => { })
            .finally(() => { if (live.current) show(); });
        return () => { live.current = false; window.clearTimeout(wait); };
    }, []);
    // The stream first: once it holds the lesson, FeedView takes this card
    // away and the lesson stands in its place. Then the course list. A card
    // still here afterwards (no lesson came back) is free to press again; while
    // the course it added is still there, a press only reloads (`addSampleCourse`).
    // The toast is the import's alone: each reload reports its own failure.
    const openSample = async () => {
        setAdding(true);
        try {
            try {
                await addSampleCourse();
            } catch (e) {
                addToast('error', t("The sample course could not be added"), e instanceof Error ? e.message : undefined);
                return;
            }
            await loadFeed();
            await loadProjects();
            // Elsewhere it would only be one card more: its lesson is on Today.
            if (onCreate || atlas) navigate('/');
        } finally {
            if (live.current) setAdding(false);
        }
    };
    const english = (i18n.resolvedLanguage ?? i18n.language ?? 'en').startsWith('en');
    const rowRef = useRef<HTMLDivElement>(null);
    // `adding` sizes the row too: the busy button gains a spinner beside its
    // label, so a row that only just fit is measured again and may stack.
    const tooWide = useRowOrStack(rowRef, sample ? [t("New course"), t("Open the sample course"), adding ? 'busy' : ''] : [t("New course")]);
    // A button alone fills a phone's line, as every other one there does.
    const stacked = tooWide || (phone && !sample);
    return (
        // Held invisible (its space kept) until `known`.
        <div className={known ? undefined : 'invisible'}>
            {/* With no model the AI cannot plan anything yet, so the heading
                and its line speak for the sample: what it is about, and its
                language before the press, not under the buttons. */}
            <p className={cx('text-2xl font-semibold text-slate-900 dark:text-white', atlas ? 'mt-4' : 'mt-1')}>
                {atlas ? t("Nothing to map yet") : sample ? t("A sample course is ready") : t("Create your first course")}
            </p>
            <p className="mx-auto mt-2 max-w-md text-base text-slate-600 dark:text-slate-300">
                {!sample
                    ? atlas ? t("Once you have a course, its topics appear here, grouped by meaning.") : t("Say what you want to learn. The AI plans the course and writes your first lesson.")
                    : english
                        ? t("A short course on how memory works, with lessons, questions and flashcards.")
                        : t("A short course in English on how memory works, with lessons, questions and flashcards.")}
            </p>
            {/* One group: the alternative outlined, the primary last, both one
                width; one row when both fit, else an even stack. The sample is
                the primary when offered: it is the one that works now (New
                course still opens, says no model is connected, and imports
                a file). The row measures the grid, its one child, at its
                natural width (w-max, shrink-0): a grid allowed to shrink wraps the
                labels inside the buttons and never reads as too wide. */}
            <div ref={rowRef} className={stacked ? 'mt-5' : 'mt-5 flex justify-center'}>
                <div className={stacked ? 'grid gap-2' : 'grid w-max shrink-0 grid-flow-col auto-cols-fr gap-2'}>
                    {/* The key: a new button per look, so the change made while
                        the card is still hidden is not seen as a colour fade. */}
                    <Button key={sample ? 'beside' : 'alone'} variant={sample ? 'neutral' : 'primary'} size="lg" block disabled={adding} className={sample ? undefined : 'relative isolate'} icon={<Plus className="h-4 w-4" aria-hidden="true" />} onClick={onCreate ?? (() => navigate('/projects', { state: { create: true } }))}>
                        {/* Once the card shows: the water coming in from the welcome lands in a button that can take the focus. */}
                        {!sample && known && <LivingWater paused={paused || confirming} />}
                        {t("New course")}
                    </Button>
                    {sample && (
                        <Button variant="primary" size="lg" block busy={adding} icon={<BookOpen className="h-4 w-4" aria-hidden="true" />} onClick={() => void openSample()}>
                            {t("Open the sample course")}
                        </Button>
                    )}
                </div>
            </div>
        </div>
    );
}
