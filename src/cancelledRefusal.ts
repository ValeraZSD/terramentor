// After "Cancel" at the password question (components/PasswordAgainDialog.tsx)
// the write's caller still gets its error (its busy state has to end), but the
// person chose this: the error toast it would raise says nothing they do not
// know, so the store drops it (`addToast`). Only a toast whose message or
// details IS the refusal text, within a few seconds of the cancel, is dropped;
// a caller that wraps the text in a sentence of its own still shows it.
// Its own module, so the store reads it without importing api.ts.
let cancelledRefusal: { text: string; until: number } | null = null;

/** api.ts: the person cancelled the question this refusal raised. */
export function noteCancelledRefusal(text: string) {
    cancelledRefusal = { text, until: Date.now() + 5000 };
}

export function isCancelledRefusal(text: string | undefined): boolean {
    return !!text && !!cancelledRefusal && cancelledRefusal.until > Date.now() && cancelledRefusal.text === text;
}
