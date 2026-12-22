// What adding files to a course says, wherever they were added from: its own
// upload (components/VaultPanel.tsx) or a file shared with the phone app.
import i18n from '../i18n';
import { phoneApp } from '../phoneApp';
import { useStore } from '../store';
import type { Toast, UploadedDocument } from '../types';
import { failureText } from './failureText';
import { isUnreached } from './serverReach';
import { serverText } from './serverText';
import { KEEP_ORIGINAL_BYTES } from './uploadLimits';

/** Files were added to a course from outside its Vault: an open one reads its list again. */
export const VAULT_CHANGED = 'terramentor:vault-changed';

/** One toast for what was added, one for each file kept in part or refused. */
export function reportAdded(documents: UploadedDocument[], action?: Toast['action']): void {
    const { addToast } = useStore.getState();
    const t = i18n.t.bind(i18n);
    const ok = documents.filter(d => d.ok).length;
    if (ok) addToast('success', t("Added {{count}} files to the vault", { count: ok }), undefined, action);
    documents.filter(d => d.ok && d.text_only).forEach(d => addToast('info', t("Only the text of \"{{title}}\" is kept", { title: d.title }),
        t("The file is over {{mb}} MB, so the file itself is not stored.", { mb: Math.round(KEEP_ORIGINAL_BYTES / 1024 / 1024) })));
    documents.filter(d => d.ok && d.truncated).forEach(d => addToast('info', t("Only part of \"{{title}}\" is used", { title: d.title }),
        t("Only the first part of its text is used: it is longer than one file may be.")));
    documents.filter(d => !d.ok).forEach(d => addToast('error', t("Couldn't read \"{{title}}\"", { title: d.title }), serverText(d) ?? d.error));
}

/** Why an upload did not arrive, in the reader's language. */
export function uploadFailure(error: unknown): string {
    return phoneApp() && isUnreached(error)
        ? i18n.t("The app could not reach the site. Check the connection and try again.")
        : failureText(error, i18n.t("Upload failed"));
}
