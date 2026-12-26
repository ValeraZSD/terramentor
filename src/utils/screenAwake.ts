/**
 * Keeps the screen on until the returned call. The browser drops the lock when
 * the tab is hidden, so it is asked for again when the tab comes back.
 */
export function keepScreenOn(): () => void {
    if (!('wakeLock' in navigator)) return () => { };
    type Lock = { release: () => Promise<void> };
    const wake = (navigator as unknown as { wakeLock: { request: (k: 'screen') => Promise<Lock> } }).wakeLock;
    let done = false;
    let lock: Lock | null = null;
    const ask = () => {
        if (document.visibilityState !== 'visible') return;
        wake.request('screen')
            .then(l => { if (done) void l.release().catch(() => { }); else lock = l; })
            .catch(() => { /* not granted: the screen follows the device's own rule */ });
    };
    ask();
    document.addEventListener('visibilitychange', ask);
    return () => {
        done = true;
        document.removeEventListener('visibilitychange', ask);
        void lock?.release().catch(() => { });
    };
}
