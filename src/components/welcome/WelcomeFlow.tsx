import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useLocation } from 'react-router-dom';
import { useAppNavigate } from '../../hooks/useAppNavigate';
import { screenOf } from '../../hooks/useShownLocation';
import { moveAtOnce } from '../../utils/screenSwap';
import { ArrowLeft } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import type { AIStatus } from '../../types';
import { useStore } from '../../store';
import { useStartAtLogin } from '../../hooks/useStartAtLogin';
import { useSyncState } from '../../hooks/useSyncState';
import { PROFILE_MAX, saveAboutYou } from '../../utils/aboutYou';
import { BrandMark } from '../BrandMark';
import Checkbox from '../Checkbox';
import { Button } from '../ui/Button';
import { Field, TextArea } from '../ui/Field';
import { LanguageRow, ThemeCards } from '../settings/AppearanceControls';
import ConnectModel from './ConnectModel';
import StepBar, { useSaidInView } from './StepBar';
import SignInStep from './SignInStep';
import { hostOf, OUR_HOST } from '../../utils/syncHost';
import { enterThroughWater, prepareEntryWater, putEntryWaterAway } from './entryWater';

/**
 * The first screen of a new library, before the app itself.
 *
 * The language and theme, then About you, then a model where the library has
 * none, and on to the Courses page, where the New course button waits for the
 * first course: water carries the reader there from the last button pressed
 * (`entryWater.ts`). A server that sets the model itself (the status says
 * `modelFixed`) has no model step. A summary of the answers just given was one
 * more press and said nothing new. About you is one optional field, asked here
 * so the first course can start at the learner's level; skipped, Today asks
 * once more after a first lesson (`feed/AboutYouCard`).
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
const ABOUT_STEP = 1;
const MODEL_STEP = 2;
const SIGN_IN_STEP = 3;      // beside the numbered steps, for someone with a library online
const ARRIVE_MS = 500;       // the most the way out waits for the router; a render takes a few ms
const STATUS_WAIT_MS = 3000; // from opening; how long About you may wait to learn whether the server sets the model

function readStep(): number {
    try {
        const n = Number(sessionStorage.getItem(STEP_KEY));
        return n === ABOUT_STEP || n === MODEL_STEP || n === SIGN_IN_STEP ? n : 0;
    } catch { return 0; }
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
    // The button that was pressed is gone with its step, so focus goes to the
    // new step's heading, which also says where the reader is now.
    const title = useRef<HTMLHeadingElement>(null);
    const shown = useRef(step);
    useEffect(() => {
        if (shown.current === step) return;
        shown.current = step;
        title.current?.focus({ preventScroll: true });
    }, [step]);

    // Whether the server sets the model itself, asked once. The status probes
    // the model, so it can take seconds: About you waits for it, bounded, and
    // one slower than that, or a failed one, is the usual three steps. If it then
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

    // The page first, then the welcome's end: the other way round Today is
    // drawn, and asks for its feed, until the new address arrives. The router
    // brings that in a render of its own, so it is waited for.
    const { pathname } = useLocation();
    const arrived = useRef<() => void>(undefined);
    useLayoutEffect(() => { arrived.current?.(); }, [pathname]);
    // Once: two ways out can meet (a press and the late status below).
    const finished = useRef(false);
    const fromAccount = useRef(false);
    // The lock screen can take the page while an answer is waited for: the
    // welcome is then not over, and is there again, on its step, once unlocked.
    const here = useRef(true);
    useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
    const finish = async (to: string) => {
        if (finished.current || !here.current) return;
        finished.current = true;
        if (pathname === to) navigate(to);
        else await new Promise<void>((done) => {
            arrived.current = done;
            setTimeout(done, ARRIVE_MS);
            // `/projects/` is Courses already: no swap would use it up
            if (screenOf(pathname) !== screenOf(to)) moveAtOnce();
            navigate(to);
        });
        const { authEnabled, authenticated } = useStore.getState();
        // locked now, or locked and opened again while the page was waited for
        if ((authEnabled && !authenticated) || !here.current) return;
        try { sessionStorage.removeItem(STEP_KEY); } catch { /* nothing to clear */ }
        await finishWelcome(fromAccount.current ? null : !!savedAbout.current);
        // The store mirrors the provider and model for the rest of the app.
        void useStore.getState().loadSettings();
    };
    // On to the Courses page, from the button that was pressed.
    const entering = useRef(false);
    const createCourse = (button: HTMLElement | null) => {
        if (entering.current || finished.current) return;
        entering.current = true;
        enterThroughWater(button, () => void finish('/projects'));
    };
    // Made ready while About you is read, so the press never waits for it; and
    // given back when the welcome is left another way.
    useEffect(() => { if (step !== 0) void prepareEntryWater(); }, [step]);
    useEffect(() => putEntryWaterAway, []);

    // About you: what is saved already comes back into the field, so a Back or
    // a reload shows it, and what is changed then replaces it.
    const aboutId = useId();
    const [about, setAbout] = useState('');
    const [aboutError, setAboutError] = useState('');
    const aboutSaid = useSaidInView<HTMLParagraphElement>(aboutError);
    const savedAbout = useRef('');
    const typed = useRef(false);     // a read slower than the typing must not claim these words replaced it
    useEffect(() => {
        let live = true;
        api.getSettings().then(s => {
            const text = String(s.user_profile ?? '').trim();
            if (!live || !text || typed.current) return;
            savedAbout.current = text;
            setAbout(text);
        }).catch(() => { /* an empty field; Save reads the text again */ });
        return () => { live = false; };
    }, []);

    const [waiting, setWaiting] = useState(false);
    /** Save what the field holds; false, with the reason shown there, when it could not be. */
    const keepAbout = async () => {
        setAboutError('');
        const mine = about.trim();
        if (mine === savedAbout.current) return true;
        let now: string | null = null;
        let error = t("About you is full. Remove a line in Settings, Learning, then add this one.");
        try { now = await saveAboutYou(mine, savedAbout.current); } catch { error = t("Failed to save learner profile"); }
        if (now === null) {
            setAboutError(error);
            return false;
        }
        // The whole text, with what another tab wrote: Back shows it all.
        savedAbout.current = now;
        setAbout(now);
        return true;
    };
    // Words typed before a Back leave with the reader; not saved, they are shown with why.
    const setUpLater = async () => {
        setWaiting(true);
        const kept = await keepAbout();
        setWaiting(false);
        if (kept) await finish('/');
        else if (here.current) setStep(ABOUT_STEP);
    };
    const leaveAbout = async (button: HTMLElement) => {
        setWaiting(true);
        if (!await keepAbout()) {
            setWaiting(false);
            return;
        }
        const status = await statusAsk.current;
        if (finished.current || !here.current) return;
        // At once: the water starts from the button as it reads, not as it waits.
        flushSync(() => setWaiting(false));
        if (status?.modelFixed) createCourse(button);
        else setStep(MODEL_STEP);
    };
    // A model step the server would refuse: a late answer, or a reload on it.
    const leaving = fixed && step === MODEL_STEP;
    useEffect(() => {
        if (leaving) createCourse(null);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [leaving]);

    // The model step reports back, so its own button can change with it.
    const [ready, setReady] = useState(false);
    const onAiStatus = useCallback((s: { ready: boolean }) => setReady(s.ready), []);

    // Someone with a library online: only where this computer can sign in to it.
    const sync = useSyncState(false);
    // Not over courses made here already: signing in would ask which library to keep.
    const hasCourses = useStore(s => s.projects.length > 0);
    const canSignIn = !!sync?.available && sync.onComputer && sync.mayPress && !sync.isMaster && !hasCourses;
    // Connected (the browser was faster than Back, or the app was restarted):
    // the first card would say no account is needed over one that is signed in.
    const signedInHere = !!sync?.connection;
    useEffect(() => { if (signedInHere && step === 0) setStep(SIGN_IN_STEP); }, [signedInHere, step]);
    // What the account brought ends the welcome: the language and About you came
    // with it, and its lessons can be read at once. A model, which is this
    // computer's own, is asked for on Today: asked here, right after the courses
    // came, it read as if they had not.
    const signedIn = (brought: boolean) => {
        fromAccount.current = brought;
        if (brought) void finish('/');
        else setStep(ABOUT_STEP);
    };

    const login = useStartAtLogin();
    const [loginError, setLoginError] = useState(false);
    const loginSaid = useSaidInView<HTMLParagraphElement>(loginError);
    const setStartAtLogin = async (next: boolean) => {
        setLoginError(false);
        if (!await login.set(next)) setLoginError(true);
    };

    return (
        <div className="min-h-screen bg-slate-100 dark:bg-slate-900 safe-px-4 safe-py-6 sm:safe-py-12 flex justify-center">
            <main className="w-full max-w-xl">
                {/* Wraps: in large text the row is wider than a small phone, and a page
                    wider than the window puts the buttons held to its bottom off screen. */}
                <header className="flex flex-wrap items-center justify-between gap-x-3 mb-4 sm:mb-6">
                    <span className="flex items-center gap-2 min-h-8 touch:min-h-11 larger-ui:min-h-11 text-base font-semibold text-slate-900 dark:text-white">
                        {/* The cut follows the app icon setting, as the assistant's
                            header does; the default is the detailed one. */}
                        <BrandMark grid={iconDetailed} className="w-6 h-6" /> Terramentor
                    </span>
                    {/* min-h: the later steps have no "Set up later" (their own
                        "Skip for now" is that), and the row must not shrink
                        and pull the card up when it goes. */}
                    <span className="ms-auto flex items-center gap-3 min-h-8 touch:min-h-11 larger-ui:min-h-11">
                        {/* Two numerals and a slash: how far through, with
                            nothing for a translator to get wrong. Not drawn
                            before the server says whether there is a model step. */}
                        {asked && step !== SIGN_IN_STEP && (
                            <span role="img" className="shrink-0 whitespace-nowrap text-sm tabular-nums text-muted" aria-label={t("Step {{n}} of {{total}}", { n: step + 1, total: fixed ? 2 : 3 })}>
                                <span dir="ltr">{step + 1} / {fixed ? 2 : 3}</span>
                            </span>
                        )}
                        {step === 0 && (
                            <Button size="sm" variant="quiet" onClick={() => void setUpLater()} busy={waiting}>
                                {t("Set up later")}
                            </Button>
                        )}
                    </span>
                </header>

                <section className="bg-white dark:bg-slate-800 rounded-2xl shadow-sm p-5 sm:p-8">
                    {step === 0 && (
                        <div className="space-y-6">
                            <div>
                                <h1 ref={title} tabIndex={-1} className="outline-none text-2xl font-semibold text-strong">{t("Welcome to Terramentor")}</h1>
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
                                    {loginError && <p ref={loginSaid} role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400">{t("Could not change the setting")}</p>}
                                </div>
                            )}
                            <p className="text-sm text-slate-500 dark:text-slate-400">{canSignIn ? t("New here? You need no account: your courses are kept on this computer. Everything here can be changed later in Settings.") : t("Everything here can be changed later in Settings.")}</p>
                            <StepBar>
                                {canSignIn
                                    ? <Button variant="neutral" onClick={() => setStep(SIGN_IN_STEP)} disabled={waiting}>{t("I already have an account")}</Button>
                                    : <span />}
                                <Button variant="primary" className="ms-auto" onClick={() => setStep(ABOUT_STEP)} disabled={waiting}>{t("Continue")}</Button>
                            </StepBar>
                        </div>
                    )}

                    {step === SIGN_IN_STEP && <SignInStep title={title} onBack={() => setStep(0)} onDone={signedIn} onChoose={() => { fromAccount.current = true; void finish('/settings#sync'); }} />}

                    {step === ABOUT_STEP && (
                        <div className="space-y-5">
                            <div>
                                <h1 ref={title} tabIndex={-1} className="outline-none text-2xl font-semibold text-strong">{t("About you")}</h1>
                                <p className="mt-2 text-base text-secondary">{t("A few lines make your lessons and chats more personal right away. The more you study, the better the app fits you.")}</p>
                            </div>
                            <Field label={t("What do you do, and what do you already know?")}>
                                {id => (
                                    <TextArea
                                        id={id}
                                        rows={4}
                                        maxLength={PROFILE_MAX}
                                        value={about}
                                        readOnly={waiting}
                                        onChange={e => { typed.current = true; setAbout(e.target.value); }}
                                        aria-describedby={`${aboutId}-note`}
                                        placeholder={t("e.g. second-year nursing student; comfortable with algebra, rusty on statistics")}
                                    />
                                )}
                            </Field>
                            <p id={`${aboutId}-note`} className="text-sm text-muted">
                                {t("Sent to the AI model with your lesson, question and chat requests. Change or delete it in Settings → Learning.")}
                            </p>
                            {aboutError && <p ref={aboutSaid} role="alert" className="text-sm text-danger">{aboutError}</p>}
                            <StepActions onBack={() => { setAboutError(''); setStep(signedInHere ? SIGN_IN_STEP : 0); }} waiting={waiting}>
                                <Button variant={about.trim() ? 'primary' : 'neutral'} onClick={(e) => void leaveAbout(e.currentTarget)} busy={waiting}>
                                    {about.trim() ? t("Continue") : t("Skip for now")}
                                </Button>
                            </StepActions>
                        </div>
                    )}

                    {step === MODEL_STEP && !fixed && (
                        <div className="space-y-5">
                            <div>
                                <h1 ref={title} tabIndex={-1} className="outline-none text-2xl font-semibold text-strong">{t("Connect an AI model")}</h1>
                                <p className="mt-2 text-base text-slate-600 dark:text-slate-300">
                                    {t("The model does the teaching: it writes your lessons, diagrams and questions, marks your answers and answers your questions. A better model teaches better, and a hosted one is the quickest way to a good one. Each lesson is written once and kept, so you pay for it once, not every time you read it.")}
                                </p>
                            </div>
                            {canSignIn && !ready && (sync?.connection?.host ?? hostOf(sync?.defaultMaster ?? '')) === OUR_HOST && (
                                <p className="text-base text-secondary">
                                    {sync?.connection?.host === OUR_HOST
                                        ? t("Nothing to connect? Skip for now: the sample course needs no model. Your account also includes some AI every month when you study in your browser.")
                                        : t("Nothing to connect? Skip for now: the sample course needs no model. Or study in your browser, where a free account includes some AI every month.")}{' '}
                                    <a href={`https://${OUR_HOST}`} target="_blank" rel="noopener noreferrer" className="text-accent-fg underline">{OUR_HOST}</a>
                                </p>
                            )}
                            <ConnectModel onStatus={onAiStatus} />
                            {/* Skipping lands on Today, whose Start here card
                                offers the sample course: it needs no model. */}
                            <StepActions onBack={() => setStep(ABOUT_STEP)}>
                                {ready
                                    ? <Button variant="primary" onClick={(e) => createCourse(e.currentTarget)}>{t("Create your first course")}</Button>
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
function StepActions({ onBack, waiting = false, children }: { onBack?: () => void; waiting?: boolean; children: React.ReactNode }) {
    const { t } = useTranslation();
    return (
        <StepBar>
            {onBack
                ? <Button variant="quiet" edge onClick={onBack} disabled={waiting} icon={<ArrowLeft className="w-4 h-4" aria-hidden="true" />}>{t("Back")}</Button>
                : <span />}
            <div className="ms-auto flex flex-wrap justify-end gap-2">{children}</div>
        </StepBar>
    );
}
