/**
 * A spending limit the learner set at the provider is used up.
 *
 * OpenRouter names it in `error.metadata.limit_source` (a 403): the key's own
 * limit, a guardrail or a workspace budget; errorSummary (httpBody.js) keeps
 * that field as `source`. Its in-flight budget (a 402,
 * `openrouter_in_flight_budget`) is a short wait, not a limit, and is left out.
 * OpenAI: a project or organization limit (a 429). Anthropic: a workspace
 * limit (a 400). An answer, not a wait: it lifts only when the learner raises
 * it or its period turns.
 *
 * Read from the provider's reduced error body. Its own module because ai.js
 * and clientError.js both need it, and ai.js imports clientError.js.
 * Mirrored in src/utils/failureCause.ts.
 */
export const SPEND_LIMIT_RE = /openrouter_(key_limit|guardrail_budget|workspace_budget)|(project|organization)_spend_limit_exceeded|specified workspace API usage limits/i;

/** The account has no credit left. Some providers say it with a 429 (OpenAI's
 *  insufficient_quota, Z.ai's 1113, Kimi's exceeded_current_quota_error),
 *  Anthropic with a 400, OpenRouter with a 402 ("Insufficient credits", or
 *  "requires more credits, or fewer max_tokens"). An answer too: it lifts when
 *  the learner pays. Mirrored in src/utils/failureCause.ts (NO_CREDIT). */
export const NO_BALANCE_RE = /insufficient[_ ](credits?|quota|funds|(account )?balance)|openrouter_credits|requires more credits|credit balance is too low|exceeded_current_quota|no resource package|package has expired|arrearage/i;

/** A failure's message cut short, with the provider's mark of a spent limit or
 *  an empty account behind it when that stands further down its reply: a
 *  screen that gets the message without the reply reads the cause from it.
 *  @param {unknown} message
 *  @param {unknown} responseBody
 *  @param {number} [max] */
export function withAccountMark(message, responseBody, max = Infinity) {
    const line = String(message).slice(0, max);
    const mark = [SPEND_LIMIT_RE, NO_BALANCE_RE].map(re => re.exec(String(responseBody ?? ''))?.[0]).find(Boolean);
    return mark && !line.includes(mark) ? `${line} … ${mark}` : line;
}
