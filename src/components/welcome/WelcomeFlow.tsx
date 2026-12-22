import { useCallback, useEffect, useRef, useState } from 'react';
import { useAppNavigate } from '../../hooks/useAppNavigate';
import { ArrowLeft } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import type { AIStatus } from '../../types';
import { useStore } from '../../store';
import { useStartAtLogin } from '../../hooks/useStartAtLogin';
import { BrandMark } from '../BrandMark';
import Checkbox from '../Checkbox';
import { Button } from '../ui/Button';
import { Field } from '../ui/Field';
import { LanguageRow, ThemeCards } from '../settings/AppearanceControls';
import ConnectModel from './ConnectModel';

/**
 * The first screen of a new library, before the app itself.
 *
 * It asks only what the first lesson cannot do without: the language and theme
 * to read it in, and, where the library has no model yet, a model. Both go
 * straight on to the New course form, so a server that sets the model itself
 * (the status says `modelFixed`) has one step here and the next screen is the
 * course. A summary of two answers just given was one more press and said
 * nothing new. About you is asked on Today, once a first lesson has been read
 * (`feed/AboutYouCard`): three empty fields before it stood between a new
 * person and the lesson, and nobody yet knew what they were for.
 *
 * Every step can be passed without answering, and "Set up later" leaves for
 * Today, because a learner who wants to look around first must be able to.
 * What is chosen is saved as it is chosen, so leaving half-way keeps the half.
 * It is shown once per library: the `welcome_done` setting, which the server's
 * migration also writes for a library that was in use before this existed.
 *
 * The step survives a reload in sessionStorage, which is also how the page
 * resumes on the model step after "Connect OpenRouter" comes back.
 */
const STEP_KEY = 'terramentor-welcome-step';
const MODEL_STEP = 1;
const STATUS_WAIT_MS = 3000; // how long Continue waits to learn whether the server sets the model

function readStep(): number {
    try { return Number(sessionStorage.getItem(STEP_KEY)) === MODEL_STEP ? MODEL_STEP : 0; } catch { return 0; }
}

export default function WelcomeFlow() {
    const { t } = useTranslation();
    const navigate = useAppNavigate();
    const finishWelcome = useStore(s => s.finishWelcome);
    const iconDetailed = useStore(s => s.appIcon.style === 'full');

    const [step, setStepState] = useState(readStep);
    const setStep = (n: number) => {
        setStepState(n);
        try { sessionStorage.setItem(STEP_KEY, String(n)); } catch { /* the step resets on reload */ }
        window.scrollTo({ top: 0 });
    };

    // Whether the server sets the model itself, asked once. The status probes
    // the model, so it can take seconds: Continue waits for it, bounded, and
    // one slower than that, or a failed one, is the usual two steps. If it then
    // says the server sets the model, the model step gives way to the course
    // (the effect below).
    const [fixed, setFixed] = useState(false);
    const [asked, setAsked] = useState(false);
    const statusAsk = useRef<Promise<AIStatus | null>>(Promise.resolve(null));
    useEffect(() => {
        let live = true;
        const ask = api.getAIStatus().catch(() => null);
        ask.then(s => { if (live && s?.modelFixed) setFixed(true); });
        let timer: ReturnType<typeof setTimeout> | undefined;
        const bounded = Promise.race([ask, new Promise<null>(r => { timer = setTimeout(() => r(null), STATUS_WAIT_MS); })]);
        statusAsk.current = bounded;
        bounded.finally(() => { clearTimeout(timer); if (live) setAsked(true); });
        return () => { live = false; clearTimeout(timer); };
    }, []);

    // The page first, then the welcome's end: the other way round Today was
    // drawn for as long as the save took, then replaced.
    // Once: "Set up later" pressed while Continue waits must not be followed
    // by the course form.
    const finished = useRef(false);
    const finish = async (to: string, state?: { create: boolean; form: boolean }) => {
        if (finished.current) return;
        finished.current = true;
        try { sessionStorage.removeItem(STEP_KEY); } catch { /* nothing to clear */ }
        navigate(to, state ? { state } : undefined);
        await finishWelcome();
        // The store mirrors the provider and model for the rest of the app.
        void useStore.getState().loadSettings();
    };
    const createCourse = () => finish('/projects', { create: true, form: true });

    const [waiting, setWaiting] = useState(false);
    const goOn = async () => {
        setWaiting(true);
        const status = await statusAsk.current;
        if (finished.current) return;
        setWaiting(false);
        if (status?.modelFixed) await createCourse();
        else setStep(MODEL_STEP);
    };
    // A model step the server would refuse: a late answer, or a reload on it.
    const leaving = fixed && step === MODEL_STEP;
    useEffect(() => {
        if (leaving) void createCourse();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [leaving]);

    // The model step reports back, so its own button can change with it.
    const [ready, setReady] = useState(false);
    const onAiStatus = useCallback((s: { ready: boolean }) => setReady(s.ready), []);

    const login = useStartAtLogin();
    const [loginError, setLoginError] = useState(false);
    const setStartAtLogin = async (next: boolean) => {
        setLoginError(false);
        if (!await login.set(next)) setLoginError(true);
    };

    return (
        <div className="min-h-screen bg-slate-100 dark:bg-slate-900 safe-px-4 safe-py-6 sm:safe-py-12 flex justify-center">
            <main className="w-full max-w-xl">
                <header className="flex items-center justify-between gap-3 mb-4 sm:mb-6">
                    <span className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
                        {/* The cut follows the app icon setting, as the assistant's
                            header does; the default is the detailed one. */}
                        <BrandMark grid={iconDetailed} className="w-6 h-6" /> Terramentor
                    </span>
                    {/* min-h: the model step has no "Set up later" (its own
                        "Skip for now" is that), and the row must not shrink
                        and pull the card up when it goes. */}
                    <span className="flex items-center gap-3 min-h-8 touch:min-h-11">
                        {/* Two numerals and a slash: how far through, with
                            nothing for a translator to get wrong. Not drawn
                            before the server says whether there are two. */}
                        {asked && !fixed && (
                            <span role="img" className="text-sm tabular-nums text-slate-500 dark:text-slate-400" aria-label={t("Step {{n}} of {{total}}", { n: step + 1, total: 2 })}>
                                <span dir="ltr">{step + 1} / 2</span>
                            </span>
                        )}
                        {step === 0 && (
                            <Button size="sm" variant="quiet" onClick={() => void finish('/')}>
                                {t("Set up later")}
                            </Button>
                        )}
                    </span>
                </header>

                <section className="bg-white dark:bg-slate-800 rounded-2xl shadow-sm p-5 sm:p-8">
                    {step === 0 && (
                        <div className="space-y-6">
                            <div>
                                <h1 className="text-2xl font-semibold text-slate-900 dark:text-white">{t("Welcome to Terramentor")}</h1>
                                <p className="mt-1 text-sm font-medium text-accent-fg">{t("AI gets better, so do you.")}</p>
                                <p className="mt-3 text-base text-slate-600 dark:text-slate-300">
                                    {t("Tell it what you want to learn. An AI model drafts the course and writes every lesson, diagram and question; the app plans it against your deadline, checks what you have really learned, and makes sure you remember it.")}
                                </p>
                            </div>
                            <Field label={t("Language")}>
                                {/* `fit` sizes the select to its options, but its
                                    wrapper is a block: in a stacked field it spans
                                    the row and the chevron lands at the far edge. */}
                                {id => <div className="w-fit max-w-full"><LanguageRow id={id} /></div>}
                            </Field>
                            <div>
                                <p className="text-sm font-medium text-slate-900 dark:text-white mb-2">{t("Theme")}</p>
                                <ThemeCards />
                            </div>
                            {/* Desktop only, and off until ticked: an app that
                                starts with the computer is a choice the learner
                                makes, never one made for them. Asked here because
                                the Settings switch is three levels deep, and
                                someone who studies from a phone needs the app
                                running before they ever think to look. Written
                                when ticked, as everything on these steps is. */}
                            {login.available && (
                                <div>
                                    <label className="flex items-start gap-3 cursor-pointer">
                                        <Checkbox checked={login.on} disabled={login.busy} onChange={next => void setStartAtLogin(next)} className="mt-0.5" />
                                        <span className="text-slate-800 dark:text-slate-100">
                                            {t("Start when I sign in")}
                                            <span className="block text-sm text-slate-500 dark:text-slate-400">
                                                {login.trayHosted
                                                    ? t("Starts quietly in the background when you sign in to this computer, so your phone can reach it any time.")
                                                    : t("Opens the app when you sign in to this computer.")}
                                            </span>
                                        </span>
                                    </label>
                                    {loginError && <p role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400">{t("Could not change the setting")}</p>}
                                </div>
                            )}
                            <p className="text-sm text-slate-500 dark:text-slate-400">{t("Everything here can be changed later in Settings.")}</p>
                            <StepActions>
                                <Button variant="primary" onClick={() => void goOn()} busy={waiting}>{t("Continue")}</Button>
                            </StepActions>
                        </div>
                    )}

                    {step === MODEL_STEP && !fixed && (
                        <div className="space-y-5">
                            <div>
                                <h1 className="text-2xl font-semibold text-slate-900 dark:text-white">{t("Connect an AI model")}</h1>
                                <p className="mt-2 text-base text-slate-600 dark:text-slate-300">
                                    {t("The model does the teaching: it writes your lessons, diagrams and questions, marks your answers and answers your questions. A better model teaches better, and a hosted one is the quickest way to a good one. Each lesson is written once and kept, so you pay for it once, not every time you read it.")}
                                </p>
                            </div>
                            <ConnectModel onStatus={onAiStatus} />
                            {/* Skipping lands on Today, whose Start here card
                                offers the sample course: it needs no model. */}
                            <StepActions onBack={() => setStep(0)}>
                                {ready
                                    ? <Button variant="primary" onClick={() => void createCourse()}>{t("Create your first course")}</Button>
                                    : <Button variant="neutral" onClick={() => void finish('/')}>{t("Skip for now")}</Button>}
                            </StepActions>
                        </div>
                    )}
                </section>
            </main>
        </div>
    );
}

/** Back on the left, the step's own buttons on the right. Every button keeps
 *  its own width at every size — on a narrow screen the group WRAPS, still
 *  right-aligned, rather than stretching into full-width bars. */
function StepActions({ onBack, children }: { onBack?: () => void; children: React.ReactNode }) {
    const { t } = useTranslation();
    return (
        <div className="pt-2 flex flex-wrap items-center justify-between gap-2">
            {onBack
                ? <Button variant="quiet" onClick={onBack} icon={<ArrowLeft className="w-4 h-4" aria-hidden="true" />}>{t("Back")}</Button>
                : <span />}
            <div className="ms-auto flex flex-wrap justify-end gap-2">{children}</div>
        </div>
    );
}
