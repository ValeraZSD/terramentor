import { lazy, Suspense, useEffect, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { useAppNavigate } from '../../hooks/useAppNavigate';
import { onAccount, onReview, onToday, phoneApp } from '../../phoneApp';
import { askPhoneSession, phoneSignedOut, takeAccount, usePhoneSession } from '../../phoneSession';
import { followSystemLook, isDarkTheme, useStore } from '../../store';
import { handOverDueTimes, watchReviews } from '../../utils/dueHandOver';
import { ownBuildId } from '../../utils/freshness';
import { watchFileLinks } from '../../utils/openOrSave';

const PhoneStart = lazy(() => import('./PhoneStart'));
const SharedPdf = lazy(() => import('./SharedPdf'));

/**
 * Around the whole app, whose page follows the device's dark mode from here, so
 * also while nobody is signed in. In a browser it draws only its children. In
 * the phone app nothing is drawn, and nothing asked of the site, until the app
 * has said who is signed in; signed out, the app's start screen stands in the
 * app's place, and whatever it had running is unmounted.
 */
export default function PhoneGate({ children }: { children: ReactNode }) {
    useEffect(followSystemLook, []);
    return phoneApp() ? <InPhone>{children}</InPhone> : <>{children}</>;
}

/** How often to look whether the first screen is up. */
const LOOK_MS = 50;

function InPhone({ children }: { children: ReactNode }) {
    const navigate = useAppNavigate();
    const addToast = useStore(s => s.addToast);
    const recheckAuth = useStore(s => s.recheckAuth);
    const showTodayTopics = useStore(s => s.showTodayTopics);
    const sendKeptAnswers = useStore(s => s.sendKeptAnswers);
    const dark = useStore(s => isDarkTheme(s.theme));
    const followsPhone = useStore(s => s.themeChoice === 'system');
    const session = usePhoneSession();
    const asking = session === 'asking';
    const signedIn = session === 'in';
    const { pathname, search } = useLocation();
    // The address the app starts at for a tapped reminder that counts topics.
    const startsWithTopics = signedIn && pathname === '/' && new URLSearchParams(search).has('topics');

    useEffect(() => { void askPhoneSession(); }, []);
    useEffect(() => onAccount(takeAccount), []);
    useEffect(() => { void phoneApp()?.look({ dark, followsPhone }).catch(() => { }); }, [dark, followsPhone]);

    // The app is told once a screen is drawn and shown (utils/screenSwap.ts takes the start-up mark off the first one).
    // The due times go after it: they are for the reminder, never for the screen.
    useEffect(() => {
        if (asking) return;
        const timer = window.setInterval(() => {
            if (!document.getElementById('root')?.childElementCount || document.documentElement.hasAttribute('data-starting')) return;
            window.clearInterval(timer);
            void phoneApp()?.ready({ buildId: ownBuildId() ?? undefined }).catch(() => { }).then(handOverDueTimes);
        }, LOOK_MS);
        return () => window.clearInterval(timer);
    }, [asking]);

    // The store's own try at start comes before the app has said who is signed in.
    useEffect(() => { if (signedIn) void sendKeptAnswers(); }, [signedIn, sendKeptAnswers]);
    useEffect(() => (signedIn ? watchReviews() : undefined), [signedIn]);
    useEffect(() => (signedIn ? onReview(() => navigate('/review')) : undefined), [signedIn, navigate]);
    useEffect(() => (signedIn ? onToday(() => { navigate('/'); void showTodayTopics(); }) : undefined), [signedIn, navigate, showTodayTopics]);
    useEffect(() => {
        if (!startsWithTopics) return;
        navigate('/', { replace: true });
        void showTodayTopics();
    }, [startsWithTopics, navigate, showTodayTopics]);
    useEffect(() => watchFileLinks((error) => {
        const say = () => addToast('error', error.message);
        // The app's own fetch was refused: a session that is over leads to the start screen.
        if (error.code === 'denied') void recheckAuth().then(() => { if (!phoneSignedOut()) say(); });
        else say();
    }), [addToast, recheckAuth]);

    if (asking) return null;
    if (!signedIn) return <Suspense fallback={null}><PhoneStart ended={session === 'ended'} /></Suspense>;
    return (
        <>
            {children}
            <Suspense fallback={null}><SharedPdf /></Suspense>
        </>
    );
}
