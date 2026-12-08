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
