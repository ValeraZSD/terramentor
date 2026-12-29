import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import PhoneGate from './components/phone/PhoneGate';
import './index.css';
import { registerSW } from './sw-register';
import { i18nReady } from './i18n';
import { revealFirstScreen } from './utils/screenSwap';
import { finishUpdateMoment, updateMomentShowing } from './utils/updateMoment';
import { finishReloadWater, reloadWaterShowing } from './utils/reloadWater';
import { watchOpenedCourseLinks } from './utils/openedCourseLink';
// A course kept on this device answers when the computer does not.
import './offline/deviceReplies';

// A course link the app was opened with leaves the address before anything
// routes (see openedCourseLink.ts); the course list offers it once it shows.
watchOpenedCourseLinks();

// The interface language is applied BEFORE the first render: the cached choice
// is read synchronously, but a non-English locale is a chunk that has to
// arrive, and mounting first would paint English and then swap every label.
void i18nReady.then(() => {
    // Kept out of sight until the first screen is whole (utils/screenSwap.ts).
    // After an update that is also when its film leaves (utils/updateMoment.ts),
    // and after a reload when its water does (utils/reloadWater.ts).
    const film = updateMomentShowing();
    const shown = revealFirstScreen({ covered: film || reloadWaterShowing(), cards: film });
    finishUpdateMoment(shown);
    finishReloadWater(shown);
    ReactDOM.createRoot(document.getElementById('root')!).render(
        <React.StrictMode>
            <BrowserRouter>
                <PhoneGate>
                    <App />
                </PhoneGate>
            </BrowserRouter>
        </React.StrictMode>
    );
});

// Register the service worker (prod standalone build only) so the app is
// installable as a standalone PWA and picks up new builds via an in-app "Update
// available" prompt. In dev it unregisters instead — HMR handles live updates,
// and a lingering SW only serves stale assets. See `sw-register.ts`.
registerSW();
