import type { TFunction } from 'i18next';
import type { ReleaseNote, UpdateInstall, UpdateResult, UpdateStatus } from '../../types';
import { num } from '../../utils/numberFormat';
import { interfaceCodeOf } from '../../../server/interfaceCode.js';

/**
 * What the update control shows, decided in one place from the server's
 * answer. The header button, the dialog and Settings → About all read this, so
 * the three cannot disagree about whether an update is downloading or ready.
 *
 *   none         nothing to say (no check yet, up to date, or ahead)
 *   available    a newer version exists; `canInstall` says whether this copy
 *                fetches it itself or the person is shown how (Docker, git, a
 *                folder it cannot write to)
 *   downloading  fetching it now; `percent` is of the whole job, from the
 *                press to ready, and null until its size is known
 *   ready        downloaded and checked: "Restart to update"
 *   failed       the download failed; `error.kind` picks the sentence
 */
export type UpdateView =
    | { kind: 'none' }
    | { kind: 'available'; version: string; canInstall: boolean }
    | { kind: 'downloading'; version: string; percent: number | null; step: 'checking' | 'downloading' | 'finishing' }
    | { kind: 'ready'; version: string }
    | { kind: 'failed'; version: string; error: { kind: string; message: string } };

export function updateView(status: UpdateStatus | null | undefined): UpdateView {
    const install = status?.install;
    if (install?.phase === 'ready' && install.version) return { kind: 'ready', version: install.version };
    if (install?.phase === 'downloading') {
        // 100 is the ready state's to say.
        const percent = typeof install.progress === 'number' ? Math.min(99, Math.floor(install.progress * 100)) : null;
        return { kind: 'downloading', version: install.version || status?.latest?.version || '', percent, step: install.step ?? 'checking' };
    }
    if (!status?.available || !status.latest) return { kind: 'none' };
    if (install?.phase === 'failed' && install.error) return { kind: 'failed', version: status.latest.version, error: install.error };
    return { kind: 'available', version: status.latest.version, canInstall: install?.supported === true };
}

/** The version on offer is the one that just did not go in here. The strip
 *  that says so has the button that tries it again (UpdateNotice.tsx), so
 *  nothing else offers it beside that; Settings → About still does. */
export function failedHere(status: UpdateStatus | null | undefined): boolean {
    const view = updateView(status);
    const result = status?.install?.result;
    return (view.kind === 'available' || view.kind === 'ready') && result?.ok === false && (result.failed || result.to) === view.version;
}

/** Whether an update waits for the person: something to press, which the phone's
 *  Settings place carries a mark for. Not while it downloads, and not where
 *  Settings shows no button for it (UpdateCard.tsx). */
export const updateWaits = (status: UpdateStatus | null | undefined): boolean =>
    status?.controls !== false && status?.offered !== false && !failedHere(status) && ['available', 'ready', 'failed'].includes(updateView(status).kind);

/**
 * What an update that did not go in says, in the strip and in the dialog that
 * was waiting for the restart. A result written before the updater could even
 * start names no version on older copies, so the staged one stands in. A full
 * disk is said plainly with what to do, never as its system code.
 */
export function failedUpdateText(t: TFunction, result: UpdateResult, status: UpdateStatus): string {
    const version = result.failed || result.to || status.install?.version || '';
    if (result.step === 'start') {
        return t("The update to {{version}} did not start, so Terramentor went back to {{current}}. Nothing in your library was lost.", { version, current: status.current });
    }
    if (result.code === 'ENOSPC') {
        return t("The update to {{version}} could not be installed because the disk is full. Nothing was changed. Free some space, then press Restart to update again.", { version });
    }
    return t("The update to {{version}} could not be installed. Nothing was changed.", { version });
}

/** Whether a failed check's message (the server keeps the transport's own,
 *  "fetch failed") means the network could not be reached, which the panel
 *  says in plain words instead. */
export const isOfflineError = (error: string | null | undefined): boolean =>
    !!error && /fetch failed|timed out|ENOTFOUND|ECONN|EAI_AGAIN|network/i.test(error);

/** Megabytes for a person, in their own number style: one decimal under 10,
 *  none above. */
export function megabytes(bytes: number): string {
    const mb = bytes / 1e6;
    return mb < 10 ? num(mb, { decimals: 1 }) : num(Math.round(mb));
}

/** "8.2 of 20.5 MB" of a download, or nothing while its size is not known. */
export const megabytesOf = ({ received, total }: UpdateInstall, t: TFunction): string =>
    total > 0 ? t("{{received}} of {{total}} MB", { received: megabytes(received), total: megabytes(total) }) : '';

/** The plain-words reason a download failed; the raw message sits under it. */
export function failureSentence(kind: string, t: TFunction): string {
    switch (kind) {
        case 'network': return t("Terramentor could not reach GitHub. Check the internet connection and try again.");
        case 'hash': return t("The download did not match the release, so it was thrown away. Nothing was installed.");
        case 'origin': return t("The release information did not look right, so nothing was downloaded.");
        case 'space': return t("There is not enough free space on this disk for the update.");
        case 'disk': return t("Terramentor could not write into its own folder.");
        case 'manual': return t("This version cannot be installed with one click. Download it from the release page instead.");
        default: return t("Nothing was installed. Press Try again.");
    }
}

/** A version for a sentence: non-breaking hyphens, so a phone never ends a
 *  line on "1.3.0-" and starts the next with "nightly.20261026.1", and a
 *  left-to-right mark before it, or Arabic and Hebrew put the nightly part
 *  in front of the number. */
export const unbroken = (version: string): string =>
    version.includes('-') ? `\u200E${version.replace(/-/g, '‑')}` : version;

/** The app's name and a version. A name, so no language has words for it. */
export const named = (version: string): string => `Terramentor ${unbroken(version)}`;

/** A release's headline and lines in the interface language: its own
 *  translation, else its English (reworded when the release carries that),
 *  else the lines as written. Each language is whole or not used, so a list
 *  never mixes two languages. */
export function noteIn(release: ReleaseNote, language: string): { title: string | null; items: string[] } {
    const local = release.local;
    const own = local?.[interfaceCodeOf(language)] ?? local?.en;
    return own && own.items.length === release.items.length
        ? { title: own.title ?? release.title, items: own.items }
        : { title: release.title, items: release.items };
}

/** A release's lines split by the size its build gave each: `big` always
 *  shown, `small` folded. Without sizes for every line (an older release, or
 *  an answer from before sizes) every line is big, so nothing is hidden; and
 *  a release of small lines only lists them, with nothing to be smaller than. */
export function bySize(items: string[], sizes: ReadonlyArray<'big' | 'small'> | undefined): { big: string[]; small: string[] } {
    if (!sizes || sizes.length !== items.length) return { big: items, small: [] };
    const big = items.filter((_, i) => sizes[i] !== 'small');
    return big.length ? { big, small: items.filter((_, i) => sizes[i] === 'small') } : { big: items, small: [] };
}

/** A release's page on GitHub. The version comes from a release body or tag,
 *  so it is encoded rather than trusted to be URL-shaped. */
export const releasePage = (repoUrl: string, version: string): string =>
    `${repoUrl}/releases/tag/v${encodeURIComponent(version)}`;
