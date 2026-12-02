// Today's one next step before the first lesson exists. With no course it
// opens the New course form itself (not the Projects page, where the form is
// one more press away); while a course is being written it names the course
// and says the first lesson lands here. Once a lesson is on Today the lesson is
// the next step, and this card is gone.
import { Compass, Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '../ui/Button';
import { useAppNavigate } from '../../hooks/useAppNavigate';

/** `writing`: the course being written ('' when it has no name yet), or null. */
export default function StartHereCard({ writing }: { writing: string | null }) {
    const { t } = useTranslation();
    const navigate = useAppNavigate();
    return (
        <section aria-label={t("Start here")} className="rounded-2xl border border-accent/30 bg-accent/5 px-4 sm:px-5 py-4">
            <p className="flex items-center gap-2 text-sm font-semibold text-accent-fg">
                <Compass className="h-4 w-4 shrink-0" aria-hidden="true" />
                {t("Start here")}
            </p>
            {writing == null ? (
                <>
                    <p className="mt-2 text-lg font-semibold text-slate-900 dark:text-white">{t("Create your first course")}</p>
                    <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
                        {t("Say what you want to learn. The AI plans the course and writes your first lesson.")}
                    </p>
                    <div className="mt-3">
                        <Button variant="primary" onClick={() => navigate('/projects', { state: { create: true, form: true } })}>
                            {t("Create a course")}
                        </Button>
                    </div>
                </>
            ) : (
                <>
                    <p className="mt-2 text-lg font-semibold text-slate-900 dark:text-white break-words">{writing || t("Your new course")}</p>
                    <p role="status" className="mt-1 flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
                        <Loader2 className="h-4 w-4 shrink-0 animate-spin motion-reduce:animate-none text-accent-fg" aria-hidden="true" />
                        {t("Writing your first lesson. It opens here when it is ready.")}
                    </p>
                </>
            )}
        </section>
    );
}
