// A newer build of the client inside the phone app, from the page's side.
//
// The app's native part fetches builds by itself, checks their signature and
// says `tm:build` once a new page would open a newer one. An open page keeps
// the build it was opened with; loading it again is what brings the new one, so
// that waits for a good moment like any other update (utils/installUpdate.ts).
// Without that word a reload would find the same files, and never end.

let ready = false;
let tell: (() => void) | null = null;

// From the first script on: the app may say it behind a lock, before the prompt is there.
if (typeof window !== 'undefined') {
    window.addEventListener('tm:build', () => {
        ready = true;
        tell?.();
    });
}

/** Whether loading the page again gets a newer build of the app's client. */
export function newBuildInApp(): boolean {
    return ready;
}

/** Hear of it, at once if it was said already. Returns the unsubscribe. */
export function onNewBuildInApp(cb: () => void): () => void {
    tell = cb;
    if (ready) cb();
    return () => { if (tell === cb) tell = null; };
}
