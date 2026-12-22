// May this library ask its model now? Where a deployment must have the
// learner's yes first (server/modelPermission.js), a request that needs it is
// refused with 403 and `X-Model-Permission: needed`. The client extension's
// `ModelPermission` screen asks (components/ModelPermissionHost.tsx); after a
// yes the same request is sent again (`apiFetch`, api.ts), so no screen that
// uses AI has a line about it. Without that member nothing here does anything.
import { clientExtension } from './clientExtension';
import { noteCancelledRefusal } from './cancelledRefusal';

/** How the question ended: a yes, "Not now", or its screen went away. */
export type PermissionAnswer = 'allowed' | 'declined' | 'gone';

let ask: (() => Promise<PermissionAnswer>) | null = null;
export function setModelPermissionHandler(fn: (() => Promise<PermissionAnswer>) | null) {
    ask = fn;
}

/** Does this deployment ask at all? */
export const asksForModel = (): boolean => !!clientExtension.ModelPermission;

/** The refusal that a yes would lift. */
export const needsModelPermission = (res: Response): boolean =>
    res.status === 403 && res.headers.get('X-Model-Permission') === 'needed';

// One press, one question. A check sends an answer at a time and a page may
// send several requests: after "Not now" the rest of them take the same answer,
// and the next press on anything that needs the model asks again.
let pressedAt = 0;
let declinedAt = -1;
let allowedAt = -1;
if (typeof window !== 'undefined') {
    const pressed = () => { pressedAt = performance.now(); };
    window.addEventListener('pointerdown', pressed, true);
    window.addEventListener('keydown', pressed, true);
    // A screen reader's activation may be a click alone.
    window.addEventListener('click', pressed, true);
}

/** Ask, unless "Not now" was the answer to this same press, or the yes came after `sentAt`, when the refused request left. */
export async function askForModel(sentAt = Infinity): Promise<PermissionAnswer> {
    if (!ask) return 'gone';
    if (allowedAt >= sentAt) return 'allowed';
    if (declinedAt >= pressedAt) return 'declined';
    const answer = await ask();
    if (answer === 'declined') declinedAt = performance.now();
    if (answer === 'allowed') allowedAt = performance.now();
    return answer;
}

/** The refusal's text, kept out of the toasts: the learner has just chosen it. */
export async function keepRefusalQuiet(res: Response, textOf: (body: any) => string | null | undefined) {
    try {
        const text = textOf(await res.clone().json());
        if (text) noteCancelledRefusal(text);
    } catch { /* no text to keep */ }
}
