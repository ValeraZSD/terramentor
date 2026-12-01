// src/utils/homeScreen.ts — is this page an iPhone or iPad browser tab that
// could be on the Home Screen instead?
//
// iOS offers no install prompt: a web app goes on the Home Screen only through
// Share → Add to Home Screen, which few find unasked. Android browsers offer
// their own install, so they are left alone.

/** iPhone, iPod, or an iPad (iPadOS asks for the desktop site and names itself a Mac with a touch screen). */
export function isIOSDevice(nav: Pick<Navigator, 'userAgent' | 'platform' | 'maxTouchPoints'> = navigator): boolean {
    return /iPhone|iPad|iPod/.test(nav.userAgent)
        || (nav.platform === 'MacIntel' && (nav.maxTouchPoints ?? 0) > 1);
}

/** Opened from the Home Screen: iOS sets `navigator.standalone`, and the manifest's display mode applies. */
export function isHomeScreenApp(): boolean {
    if ((navigator as Navigator & { standalone?: boolean }).standalone === true) return true;
    try { return window.matchMedia('(display-mode: standalone)').matches; } catch { return false; }
}

/** A link opened inside another app (Facebook, Instagram, LINE): its Share has no Add to Home Screen. */
const IN_APP_VIEW = /FBAN|FBAV|Instagram|\bLine\//;

/** An iOS browser tab, where Share → Add to Home Screen is the way to an app icon. */
export const iosBrowserTab = (): boolean => isIOSDevice() && !IN_APP_VIEW.test(navigator.userAgent) && !isHomeScreenApp();
