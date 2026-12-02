// Today's one next step before the first lesson exists. With no course it
// opens the New course form itself (not the Projects page, where the form is
// one more press away); while a course is being written it names the course
// and says the first lesson lands here. Once a lesson is on Today the lesson is
// the next step, and this card is gone.
// It is the only thing on the page, so FeedView centres it and it is drawn
// large and centred: a small card at the top left the middle empty and read
// as less important than it is.
import { Compass, Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '../ui/Button';
import { useAppNavigate } from '../../hooks/useAppNavigate';

/** `writing`: the course being written ('' when it has no name yet), or null. */
export default function StartHereCard({ writing }: { writing: string | null }) {
    const { t } = useTranslation();
    const navigate = useAppNavigate();
    return (
        <section aria-label={t("Start here")} className="rounded-2xl border border-accent/30 bg-accent/5 px-5 sm:px-8 py-8 text-center">
            <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-accent/10 text-accent-fg" aria-hidden="true">
                {/* While the course is written the spinner takes the icon's place: beside
                    a centred line it hung apart from the text once the line wrapped. */}
                {writing == null
                    ? <Compass className="h-6 w-6" />
                    : <Loader2 className="h-6 w-6 animate-spin" />}
            </span>
            <p className="mt-3 text-sm font-semibold text-accent-fg">{t("Start here")}</p>
            {writing == null ? (
                <>
                    <p className="mt-1 text-2xl font-semibold text-slate-900 dark:text-white">{t("Create your first course")}</p>
                    <p className="mx-auto mt-2 max-w-md text-base text-slate-600 dark:text-slate-300">
                        {t("Say what you want to learn. The AI plans the course and writes your first lesson.")}
                    </p>
                    <div className="mt-5">
                        <Button variant="primary" size="lg" onClick={() => navigate('/projects', { state: { create: true, form: true } })}>
                            {t("Create a course")}
                        </Button>
                    </div>
                </>
            ) : (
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
