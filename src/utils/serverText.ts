// The global instance `src/i18n` initialises, imported bare so a module that
// reads a server body does not pull in the app's i18n setup (React bindings,
// locale loading) with it.
import i18n from 'i18next';

/**
 * What the server said, in the interface language.
 *
 * An error body or stream frame carries `error`, the server's English, and,
 * when it was written as a key, `messageKey` (the English template, which is
 * the key in en.json) with the `params` it was filled from (server/clientError.js
 * `keyed`). The key is rendered only when the current language holds it, so a
 * key a locale has not translated yet, or an English line that only looks like
 * a key, reads as the server's own filled-in English, never as a raw template.
 */
export function serverText(body: unknown): string | undefined {
    if (!body || typeof body !== 'object') return undefined;
    const { error, messageKey, params } = body as { error?: unknown; messageKey?: unknown; params?: unknown };
    const values = params && typeof params === 'object' ? (params as Record<string, unknown>) : undefined;
    // `exists` with the values, so a plural key (`count`) is found by its form.
    if (typeof messageKey === 'string' && messageKey && i18n.exists(messageKey, values)) {
        return i18n.t(messageKey, values);
    }
    return typeof error === 'string' && error ? error : undefined;
}

/**
 * A failure line the server kept and shows later, in the interface language:
 * a task's line in the dock, a course creation's error line, the last update
 * check. It is `error` with `errorKey` + `errorParams` beside it, named so
 * because the same object already has a `messageKey` or `params` of its own
 * (a creation's progress line, a task's label).
 */
export function storedError(row: { error?: unknown; errorKey?: unknown; errorParams?: unknown } | null | undefined): string | undefined {
    if (!row) return undefined;
    return serverText({ error: row.error, messageKey: row.errorKey, params: row.errorParams });
}

/** The step a running job says it is on, in the interface language. */
export function progressLine(p: { message?: unknown; messageKey?: unknown; params?: unknown }): string | undefined {
    return serverText({ error: p.message, messageKey: p.messageKey, params: p.params });
}

/** What the model is doing for a job that reports no step and no percentage. */
export function progressWord(p: { phase?: string | null; content: number; thinking: number }): string {
    if (p.phase === 'loading_model') return i18n.t("starting…");
    // A quiz's second pass: everything is written, each answer is worked out again.
    if (p.phase === 'verifying') return i18n.t("checking…");
    if (p.content > 0) return i18n.t("writing…");
    if (p.thinking > 0) return i18n.t("thinking…");
    return i18n.t("starting…");
}

/** A failure record's sentence (`message`, `messageKey`, `params`; server/tasks.js describeFailure), in the interface language. */
export function failureMessage(record: { message?: unknown; messageKey?: unknown; params?: unknown } | null | undefined): string | undefined {
    if (!record) return undefined;
    return serverText({ error: record.message, messageKey: record.messageKey, params: record.params });
}

/**
 * The notice for files refused for room: which ones, then the sentence that
 * holds for them all, how full the library is and how to make room. The names
 * keep two batches of one upload apart, where the sentence alone is the same.
 * With more than three, every name is in the details.
 */
export function noRoomNotice(files: ({ title: string } & Parameters<typeof serverText>[0])[]): [message: string, details?: string] | undefined {
    // The last one asked about: files taken before it are in its numbers.
    const said = serverText(files[files.length - 1]);
    if (!said) return undefined;
    const message = `${files.slice(0, 3).map(f => `"${f.title}"`).join(', ')}${files.length > 3 ? '…' : ''}: ${said}`;
    return files.length > 3 ? [message, files.map(f => f.title).join(', ')] : [message];
}

/**
 * What a notice says of a file that did not come in: its message and its
 * details. A file refused for room says so on the notice itself, how full the
 * library is and how to make room; any other failure is `title`, its reason
 * behind a press.
 */
export function fileNotice(title: string, e: unknown): [message: string, details?: string] {
    const said = e instanceof Error ? e.message : String(e);
    const reason = (e as { data?: { reason?: unknown } } | null)?.data?.reason;
    return reason === 'no_room' ? [said] : [title, said];
}
