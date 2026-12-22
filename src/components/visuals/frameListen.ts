/**
 * Listen to a shown frame's messages, and let go when it has left the page.
 * A shell lets go of a render before the one replacing it is shown: a resize
 * or a theme change draws the new picture off screen and swaps it in when it
 * is ready, so for that time the old sketch is still on screen, still
 * running, and can still be clicked. Its pause must reach the shell then (or
 * no Play appears, and the redraw arrives running), so the returned release
 * only marks a frame still on the page as retired; the listener goes at the
 * first message after the frame has left it, or at the next look, once a
 * second, after it left (a source changed to a brief nobody has drawn mounts
 * no frame, so no message need ever come), or at once if it has already left.
 *
 * Its own module, so a renderer that shares it (renderP5, renderScene3d)
 * does not pull in the other's library.
 */
export function listenWhileShown<M>(frame: HTMLIFrameElement, onMessage: (e: MessageEvent<M>) => void): () => void {
    let retired = false;
    let looking: ReturnType<typeof setInterval> | null = null;
    const stop = () => {
        window.removeEventListener('message', listener);
        if (looking) clearInterval(looking);
        looking = null;
    };
    const listener = (e: MessageEvent<M>) => {
        if (retired && !frame.isConnected) {
            stop();
            return;
        }
        onMessage(e);
    };
    window.addEventListener('message', listener);
    return () => {
        if (!frame.isConnected) {
            stop();
            return;
        }
        retired = true;
        looking ??= setInterval(() => { if (!frame.isConnected) stop(); }, 1000);
    };
}
