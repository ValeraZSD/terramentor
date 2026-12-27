// Pieces of SQL several modules put into their statements. Text alone: the
// phone's study engine (tools/lib/studyEngine.mjs) takes this file and leaves
// server/database.js, which opens the library, behind.

/**
 * `now` as a string that compares correctly against a stored ISO timestamp.
 *
 * **`datetime('now')` does not.** It renders `YYYY-MM-DD HH:MM:SS`, while
 * `Date.toISOString()`, which every writer stores, renders
 * `YYYY-MM-DDTHH:MM:SS.sssZ`. The comparison is a plain string compare and 'T'
 * sorts after ' ', so a card due earlier today read as not due until the next UTC
 * midnight.
 *
 * `strftime` with the ISO shape matches `toISOString()` and, unlike wrapping the
 * column in `datetime(...)`, keeps `idx_flashcards_next_review` usable.
 */
export const NOW_ISO = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

/**
 * A feed row the learner reported as wrong (server/itemReports.js) is closed
 * with `result.reported` and stays in its slot so the topic's plan moves past
 * it. It is neither taught text nor a lesson read, so every reader of either
 * adds this clause. `json_valid` first, so a non-JSON result reads as
 * unreported.
 */
export function NOT_REPORTED(col = 'result') {
  return `COALESCE(json_extract(CASE WHEN json_valid(${col}) THEN ${col} END, '$.reported'), 0) = 0`;
}
