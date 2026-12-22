// Files given to the New course form from outside it: a PDF shared with the
// phone app. The form that is open takes them; with none open they wait for
// the one about to open.

type Take = (files: File[]) => void;

let form: Take | null = null;
let waiting: File[] = [];

/** The open form takes what is given, and what waited for it. Returns the unsubscribe. */
export function onFormFiles(take: Take): () => void {
    form = take;
    const held = waiting;
    waiting = [];
    if (held.length) take(held);
    return () => { if (form === take) form = null; };
}

/** False when no form is open: the files wait, and the caller opens one. */
export function giveFormFiles(files: File[]): boolean {
    if (form) { form(files); return true; }
    waiting = files;
    return false;
}
