import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Share } from 'lucide-react';
import { iosBrowserTab } from '../utils/homeScreen';
import { Strip } from './update/UpdateNotice';

/** Per browser, not per library: it is this phone's tab that is not on the Home Screen. */
const DISMISS_KEY = 'terramentor-home-screen-tip-closed';

/**
 * On an iPhone or iPad, in a browser tab, how to put the app on the Home
 * Screen: iOS has no install button, only Share → Add to Home Screen. Said in
 * the strip under the header until it is closed; opened from the Home Screen,
 * the app has no tab to leave, so it says nothing.
 */
export default function HomeScreenTip() {
    const { t } = useTranslation();
    const [show, setShow] = useState(() => {
        if (!iosBrowserTab()) return false;
        try { return localStorage.getItem(DISMISS_KEY) !== '1'; } catch { return true; }
    });
    if (!show) return null;
    const close = () => {
        setShow(false);
        try { localStorage.setItem(DISMISS_KEY, '1'); } catch { /* private mode: shown again next time */ }
    };
    return (
        <Strip onClose={close} closeLabel={t("Dismiss")}>
            <Share className="w-5 h-5 text-accent-fg shrink-0 self-start" aria-hidden="true" />
            <p className="min-w-0 flex-1 basis-56">
                {t("To open Terramentor like an app, tap Share (the square with an arrow). If you don't see it, first open the menu next to the address. Then tap Add to Home Screen.")}
            </p>
        </Strip>
    );
}
