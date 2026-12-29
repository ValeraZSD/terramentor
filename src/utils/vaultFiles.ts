// What adding files to a course says, wherever they were added from: its own
// upload (components/VaultPanel.tsx) or a file shared with the phone app.
import i18n from '../i18n';
import { phoneApp } from '../phoneApp';
import { useStore } from '../store';
import type { Toast, UploadedDocument } from '../types';
import { failureText } from './failureText';
import { isUnreached } from './serverReach';
import { noRoomNotice, serverText } from './serverText';
import { KEEP_ORIGINAL_BYTES } from './uploadLimits';

/** Files were added to a course from outside its Vault: an open one reads its list again. */
export const VAULT_CHANGED = 'terramentor:vault-changed';

/** One toast for what was added, one for each file kept in part or refused, one for all that had no room. */
export function reportAdded(documents: UploadedDocument[], action?: Toast['action']): void {
    const { addToast } = useStore.getState();
    const t = i18n.t.bind(i18n);
    const ok = documents.filter(d => d.ok).length;
    if (ok) addToast('success', t("Added {{count}} files to the vault", { count: ok }), undefined, action);
    reportProblems(documents);
}

/** The rest of it, where the screen itself says how many were added. */
export function reportProblems(documents: UploadedDocument[]): void {
    const { addToast } = useStore.getState();
    const t = i18n.t.bind(i18n);
    documents.filter(d => d.ok && d.text_only).forEach(d => addToast('info', t("Only the text of \"{{title}}\" is kept", { title: d.title }),
        t("The file is over {{mb}} MB, so the file itself is not stored.", { mb: Math.round(KEEP_ORIGINAL_BYTES / 1024 / 1024) })));
    documents.filter(d => d.ok && d.truncated).forEach(d => addToast('info', t("Only part of \"{{title}}\" is used", { title: d.title }),
        t("Only the first part of its text is used: it is longer than one file may be.")));
    // Nothing is wrong with these files, and one sentence holds for them all. It stands on
    // the notice itself: which files, how full the library is and how to make room, not behind a press.
    const noRoom = documents.filter(d => !d.ok && d.reason === 'no_room');
    if (noRoom.length) {
        const [message, names] = noRoomNotice(noRoom) ?? [t("The upload didn't finish")];
        addToast('error', message, names && `${t("{{count}} files were not added", { count: noRoom.length })}\n${names}`);
    }
    documents.filter(d => !d.ok && d.reason !== 'no_room').forEach(d => addToast('error', t("Couldn't read \"{{title}}\"", { title: d.title }), serverText(d) ?? d.error));
}

/** Why an upload did not arrive, in the reader's language. */
export function uploadFailure(error: unknown): string {
    return phoneApp() && isUnreached(error)
        ? i18n.t("The app could not reach the site. Check the connection and try again.")
        : failureText(error, i18n.t("The upload didn't finish"));
}
