import { k } from '../../i18n';

/**
 * Why an undo can never be done, as an i18n key, or null when it only failed
 * this time.
 *
 * The card was rated again since, or deleted since, in another tab or on another
 * device: the rating stays for good, so its step leaves the undo stack and the
 * one before it still undoes. The server names the reason in `conflict`
 * (`request` in api.ts keeps the body on `err.data`, not the status).
 */
export function whyRatingStays(error: unknown): string | null {
    switch ((error as { data?: { conflict?: string } } | null)?.data?.conflict) {
        case 'reviewed_since': return k("This card was reviewed again since, so that rating stays.");
        case 'deleted': return k("This card has been deleted since, so that rating stays.");
        default: return null;
    }
}
