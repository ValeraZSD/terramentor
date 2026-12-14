/**
 * A name for ONE presentation of an answer (a feed card, a quiz sitting, a
 * mastery check), sent with the submission and sent again unchanged when the
 * same answer is retried, so the server records it once. A new sitting gets a
 * new one. `getRandomValues`, not `randomUUID`: the second exists only in a
 * secure context, and a phone reaching this over plain http is not one.
 */
export function newAttemptId(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}
