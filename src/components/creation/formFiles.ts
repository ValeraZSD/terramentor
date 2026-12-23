// Files given to the New course form from outside it: a PDF shared with the
// phone app. The form that is open takes them; with none open they wait for
// the one about to open. Whoever gave them hears when that form is closed.

type Take = (files: File[]) => void;

let form: Take | null = null;
let waiting: File[] = [];
let closed: (() => void)[] = [];

/** Whether the form about to open is given files: it then shows them first. */
export const filesWait = () => waiting.length > 0;

/** The open form takes what is given, and what waited for it. Returns the unsubscribe, called as the form closes. */
export function onFormFiles(take: Take): () => void {
    form = take;
    const held = waiting;
    waiting = [];
    if (held.length) take(held);
    return () => {
        if (form !== take) return;
        form = null;
        const told = closed;
        closed = [];
        told.forEach(tell => tell());
    };
}

/**
 * False when no form is open: the files wait, and the caller opens one.
 * `onClosed` runs once that form is gone, with a course made or without.
 */
export function giveFormFiles(files: File[], onClosed: () => void): boolean {
    closed.push(onClosed);
    if (form) { form(files); return true; }
    waiting = files;
    return false;
}
