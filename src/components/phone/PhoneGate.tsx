import { lazy, Suspense, useEffect, type ReactNode } from 'react';
import { useAppNavigate } from '../../hooks/useAppNavigate';
import { onReview, phoneApp } from '../../phoneApp';
import { askPhoneSession, usePhoneSession } from '../../phoneSession';
import { useStore } from '../../store';
import { ownBuildId } from '../../utils/freshness';
import { watchFileLinks } from '../../utils/openOrSave';

const PhoneStart = lazy(() => import('./PhoneStart'));

/**
 * Around the whole app. In a browser it is its children and nothing else. In
 * the phone app nothing is drawn, and nothing asked of the site, until the app
 * has said who is signed in; signed out, the app's start screen stands in the
 * app's place, and whatever it had running is unmounted.
 */
export default function PhoneGate({ children }: { children: ReactNode }) {
    return phoneApp() ? <InPhone>{children}</InPhone> : <>{children}</>;
}

/** How often to look whether the first screen is up. */
const LOOK_MS = 50;

function InPhone({ children }: { children: ReactNode }) {
    const navigate = useAppNavigate();
    const addToast = useStore(s => s.addToast);
    const session = usePhoneSession();
    const asking = session === 'asking';
    const signedIn = session === 'in';

    useEffect(() => { void askPhoneSession(); }, []);

    // The app is told once a screen is drawn and shown (utils/screenSwap.ts hides the first one until it is whole).
    useEffect(() => {
        if (asking) return;
        const timer = window.setInterval(() => {
            if (!document.getElementById('root')?.childElementCount || document.documentElement.hasAttribute('data-first-screen')) return;
            window.clearInterval(timer);
            void phoneApp()?.ready({ buildId: ownBuildId() ?? undefined }).catch(() => { });
        }, LOOK_MS);
        return () => window.clearInterval(timer);
    }, [asking]);

    useEffect(() => (signedIn ? onReview(() => navigate('/review')) : undefined), [signedIn, navigate]);
    useEffect(() => watchFileLinks((message) => addToast('error', message)), [addToast]);

    if (asking) return null;
    if (signedIn) return <>{children}</>;
    return <Suspense fallback={null}><PhoneStart ended={session === 'ended'} /></Suspense>;
}
