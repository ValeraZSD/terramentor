// Today's one next step before the first lesson exists. With no course it
// opens the New course form itself (not the Projects page, where the form is
// one more press away); while a course is being written it names the course
// and says the first lesson lands here. Once a lesson is on Today the lesson is
// the next step, and this card is gone.
// It is the only thing on the page, so FeedView centres it and it is drawn
// large and centred: a small card at the top left the middle empty and read
// as less important than it is.
// When no course can be written (no model, AI off, a model that does not
// answer) it also offers the sample course, which needs none: its lessons,
// questions and cards come with it, and it opens here on Today.
import { useEffect, useRef, useState } from 'react';
import { useRowOrStack } from '../../hooks/useRowOrStack';
import { Compass, Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '../ui/Button';
import { useAppNavigate } from '../../hooks/useAppNavigate';
import { api } from '../../api';
import { useStore } from '../../store';
import { offersSampleCourse } from '../../utils/aiStatus';
import { addSampleCourse } from '../../samples/sampleCourse';

/** `writing`: the course being written ('' when it has no name yet), or null. */
export default function StartHereCard({ writing }: { writing: string | null }) {
    const { t } = useTranslation();
    return (
        <section aria-label={t("Start here")} className="rounded-2xl border border-accent/30 canvas-card-accent px-5 sm:px-8 py-8 text-center">
            <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-accent/10 text-accent-fg" aria-hidden="true">
                {/* While the course is written the spinner takes the icon's place: beside
                    a centred line it hung apart from the text once the line wrapped. */}
                {writing == null
                    ? <Compass className="h-6 w-6" />
                    : <Loader2 className="h-6 w-6 animate-spin" />}
            </span>
            <p className="mt-3 text-sm font-semibold text-accent-fg">{t("Start here")}</p>
            {writing == null ? <FirstCourse /> : (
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
function FirstCourse() {
    const { t, i18n } = useTranslation();
    const navigate = useAppNavigate();
    const loadProjects = useStore(s => s.loadProjects);
    const loadFeed = useStore(s => s.loadFeed);
    const addToast = useStore(s => s.addToast);
    const [sample, setSample] = useState(false);
    // Whether the card may show yet: once the status answers (or fails), or
    // after a wait longer than the server's model check (5 s, for a model
    // that does not answer). Shown at once, a library with no model saw the
    // AI pitch with Create a course as the primary, then both flipped; so an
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
        } finally {
            if (live.current) setAdding(false);
        }
    };
    const english = (i18n.resolvedLanguage ?? i18n.language ?? 'en').startsWith('en');
    const rowRef = useRef<HTMLDivElement>(null);
    // `adding` sizes the row too: the busy button gains a spinner beside its
    // label, so a row that only just fit is measured again and may stack.
    const stacked = useRowOrStack(rowRef, sample ? [t("Create a course"), t("Open the sample course"), adding ? 'busy' : ''] : [t("Create a course")]);
    return (
        // Held invisible (its space kept) until `known`.
        <div className={known ? undefined : 'invisible'}>
            {/* With no model the AI cannot plan anything yet, so the heading
                and its line speak for the sample: what it is about, and its
                language before the press, not under the buttons. */}
            <p className="mt-1 text-2xl font-semibold text-slate-900 dark:text-white">
                {sample ? t("A sample course is ready") : t("Create your first course")}
            </p>
            <p className="mx-auto mt-2 max-w-md text-base text-slate-600 dark:text-slate-300">
                {!sample
                    ? t("Say what you want to learn. The AI plans the course and writes your first lesson.")
                    : english
                        ? t("A short course on how memory works, with lessons, questions and flashcards.")
                        : t("A short course in English on how memory works, with lessons, questions and flashcards.")}
            </p>
            {/* One group: the alternative outlined, the primary last, both one
                width; one row when both fit, else an even stack. The sample is
                the primary when offered: it is the one that works now (Create
                a course still opens, says no model is connected, and imports
                a file). The row measures the grid, its one child, at its
                natural width (w-max, shrink-0): a grid allowed to shrink wraps the
                labels inside the buttons and never reads as too wide. */}
            <div ref={rowRef} className={stacked ? 'mt-5' : 'mt-5 flex justify-center'}>
                <div className={stacked ? 'grid gap-2' : 'grid w-max shrink-0 grid-flow-col auto-cols-fr gap-2'}>
                    {/* The key: a new button per look, so the change made while
                        the card is still hidden is not seen as a colour fade. */}
                    <Button key={sample ? 'beside' : 'alone'} variant={sample ? 'neutral' : 'primary'} size="lg" block disabled={adding} onClick={() => navigate('/projects', { state: { create: true, form: true } })}>
                        {t("Create a course")}
                    </Button>
                    {sample && (
                        <Button variant="primary" size="lg" block busy={adding} onClick={() => void openSample()}>
                            {t("Open the sample course")}
                        </Button>
                    )}
                </div>
            </div>
        </div>
    );
}
