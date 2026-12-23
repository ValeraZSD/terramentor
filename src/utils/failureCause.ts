import type { AITaskFailure, LessonWrite } from '../types';
import { k } from '../i18n';
import { phoneApp } from '../phoneApp';

/** What a failure record must carry for a cause to be named: the message, and
 *  whichever of the record's facts the thrower knew. */
export type FailureFacts = Pick<AITaskFailure, 'message'> & Partial<AITaskFailure>;

/** A request longer than the model's context. Read from the message, not the
 *  status: providers send it as a 400, a 413 or a 500, each in its own words. */
const TOO_LONG = /context[_ -]?(length|size|window)|maximum context|prompt (is )?too long|too many tokens|input token count/i;

/** A spending limit the learner set at the provider is used up. Each provider
 *  sends it with another status (OpenRouter 403 or 402, OpenAI 429, Anthropic
 *  400), so it is read from the words. Mirrors SPEND_LIMIT_RE in
 *  server/spendLimit.js. Read from the record's body too: the message keeps
 *  only the body's first 300 characters, and OpenRouter's `source` comes last. */
const SPEND_LIMIT = /openrouter_(key_limit|guardrail_budget|workspace_budget)|(project|organization)_spend_limit_exceeded|specified workspace api usage limits/i;
const spentLimit = (f: FailureFacts): boolean => SPEND_LIMIT.test(`${f.message || ''} ${f.responseBody || ''}`);

/** The account at the provider has no credit left: OpenRouter's 402
 *  ("Insufficient credits", `openrouter_credits`), OpenAI's 429
 *  `insufficient_quota`, Anthropic's 400 "credit balance is too low", and the
 *  labs' shapes server/ai.js NO_BALANCE_RE knows (Z.ai, Qwen). Like a
 *  spent limit, each comes with its own status, so it is read from the words;
 *  and like one, sending it again changes nothing until the learner pays.
 *  Not OpenAI's wording "exceeded your current quota": Gemini's free-tier
 *  rate limit says it too, and that one lifts in a minute; OpenAI's own
 *  empty account carries `insufficient_quota` beside it. */
const NO_CREDIT = /insufficient[_ ](credits?|quota|funds|(account )?balance)|openrouter_credits|credit balance is too low|exceeded_current_quota|no resource package|package has expired|arrearage/i;
/** The sentence for it: a card shows "Add credits" only under this one. */
export const OUT_OF_CREDIT = k("Your account at the AI provider is out of credit. Add credit there, then try again.");
/** In the phone app: it sends nobody to pay elsewhere. */
const NO_CREDIT_LEFT = k("The account at the AI provider is out of credit.");
const outOfCredit = (f: FailureFacts): boolean => NO_CREDIT.test(`${f.message || ''} ${f.responseBody || ''}`);

/** Where the learner adds credit, for the providers whose page is known: the
 *  one OpenRouter's own 402 names. Read from the endpoint's host, never from a
 *  link in the reply's body, which any endpoint could fill. None in the phone
 *  app (`NO_CREDIT_LEFT`). */
export function addCreditUrl(f: FailureFacts | null | undefined): string | null {
    if (!f || !outOfCredit(f) || phoneApp()) return null;
    let host = '';
    try { host = new URL(f.endpoint || '').hostname; } catch { return null; }
    return host === 'openrouter.ai' || host.endsWith('.openrouter.ai') ? 'https://openrouter.ai/settings/credits' : null;
}

/** What the provider itself said, without the request line and the JSON
 *  around it: the `error.message` of its body when it sent one, else the
 *  failure's own message. For a failure `plainCause` does not recognise. */
export function providerWords(f: FailureFacts): string {
    const fromBody = (body: string | null | undefined): string | null => {
        if (!body) return null;
        try {
            const json = JSON.parse(body);
            const said = json?.error?.message ?? json?.message ?? (typeof json?.error === 'string' ? json.error : null);
            return typeof said === 'string' && said.trim() ? said.trim() : null;
        } catch { return null; }
    };
    const message = f.message || '';
    // The message carries the body after "failed (NNN): " when the record
    // kept none of its own.
    const tail = /failed \(\d{3}\):\s*([\s\S]+)$/.exec(message)?.[1];
    return fromBody(f.responseBody) ?? fromBody(tail) ?? message;
}

/** Would the same request, sent again unchanged, likely get through? Yes for a
 *  passing fault (a rate limit, a server error, a timeout, a model that looped
 *  or answered empty or out of shape); no for one that only a settings change
 *  fixes (a refused key, an unknown model, nothing listening, no model chosen),
 *  and no when the record says too little to tell. Decides which of "Try
 *  again" and "Set up AI" a creation that stopped before it made a project
 *  offers first. */
export function retryMayHelp(f: FailureFacts | null): boolean {
    if (!f) return false;
    // A refusal that says it is final: sending it again changes nothing.
    if (f.final) return false;
    const msg = (f.message || '').toLowerCase();
    if (f.looped || f.emptyReply || f.stalled || f.interrupted) return true;
    if (TOO_LONG.test(msg)) return false;
    if (spentLimit(f) || outOfCredit(f)) return false;
    if (f.httpStatus != null) return f.httpStatus === 408 || f.httpStatus === 425 || f.httpStatus === 429 || f.httpStatus >= 500;
    if (/econnrefused|failed to fetch|fetch failed|networkerror|no model selected/i.test(msg)) return false;
    return /abort|timeout|timed out|did not answer in time|json|parse|unexpected token/i.test(msg);
}

/** The likeliest cause, in words, for the handful of failures that are
 *  recognisable from the record alone. Returns a messageKey plus params — the
 *  SAME shape the server's creation frames use, and callers render it
 *  through t(), so the diagnosis arrives in the reader's language like every
 *  other sentence. Returns null rather than speculating — an
 *  unrecognised failure gets the raw message and no invented explanation.
 *  Plain ifs, not ternaries: each arm is now an object, and an object literal
 *  inside a ternary is the shape i18n-source-gates' colon rule reads as an
 *  untranslated false branch.
 *
 *  Read by the failure dialog of a background task (TaskFailureModal) and by
 *  the screen of a course creation that stopped (CreationProgress), and by a
 *  topic's page whose lesson could not be written, which shows no raw reply
 *  (`rawShown: false`). */
export function plainCause(f: FailureFacts, { rawShown = true }: { rawShown?: boolean } = {}): { messageKey: string; params?: Record<string, unknown> } | null {
    const msg = (f.message || '').toLowerCase();
    // A final refusal names its own cause (server/tasks.js finalSentence).
    if (f.final && f.messageKey) {
        return { messageKey: f.messageKey, ...(f.params ? { params: f.params } : {}) };
    }
    if (f.interrupted) {
        return { messageKey: k('The app was closed or restarted while this was running. Anything it saved before then is kept. To finish, start it again.') };
    }
    if (f.stalled) {
        return { messageKey: k("The model sent nothing for too long, so the app stopped waiting. Try again; if it keeps happening, the model's server may be busy, so pick another model in Settings → AI & Models.") };
    }
    // Before the status rules: a spent limit comes as a 403, a 429 or a 400,
    // and each of those would otherwise be named as something else.
    if (spentLimit(f)) {
        return { messageKey: k("The provider refused the request because a spending limit set there is used up. Raise the limit on the provider's site to go on.") };
    }
    if (outOfCredit(f)) {
        return { messageKey: phoneApp() ? NO_CREDIT_LEFT : OUT_OF_CREDIT };
    }
    if (f.looped) {
        return { messageKey: k('The model went round in circles in its reasoning — the same few lines over and over — and was stopped. Local models do this most on long lists of instructions; a shorter question, or a different model in Settings → AI & Models, usually avoids it.') };
    }
    if (f.emptyReply) {
        // The message already carries the numbers (emptyReplyReason in
        // server/ai.js); this says what kind of failure they add up to, which
        // is the part that reads as an app fault when it is not one.
        if (f.reasoningTokens || f.produced?.thinkingChars) {
            return { messageKey: k('The endpoint answered, but the answer was empty: the model spent the reply thinking and never wrote any of it down. Reasoning-first models do this when their budget runs out mid-thought — ask for less thinking, or pick a model that answers directly.') };
        }
        return { messageKey: k('The endpoint answered with an empty reply. Nothing was generated, and nothing about the request explains why — if it repeats, the model or the endpoint is the thing to change.') };
    }
    if (f.httpStatus === 401 || f.httpStatus === 403) {
        return { messageKey: k('The endpoint rejected the API key. Check the key in Settings → AI & Models.') };
    }
    if (f.httpStatus === 402) {
        return { messageKey: k('The provider refused the request for billing reasons — the account is out of credit or the model is not on your plan.') };
    }
    if (f.httpStatus === 404) {
        if (f.model) {
            return { messageKey: k('The endpoint does not know the model "{{model}}". It may have been renamed, unloaded, or never installed.'), params: { model: f.model } };
        }
        return { messageKey: k('The endpoint does not know the model. It may have been renamed, unloaded, or never installed.') };
    }
    if (TOO_LONG.test(msg)) {
        return { messageKey: k('What was sent was longer than the model can read at once (its context window). Send less — fewer or shorter files, a shorter conversation — or pick a model with a larger context in Settings → AI & Models.') };
    }
    if (f.httpStatus === 429) {
        // The server already backs off and retries a 429 (see aiFetchWithRetry
        // in server/ai.js), so saying "retrying usually works" after several
        // attempts is advice that has already been taken and failed.
        if ((f.attempts ?? 1) > 1) {
            return { messageKey: k('The provider rate-limited the request and was still refusing after {{attempts}} attempts — the quota is spent rather than momentarily busy. Wait for the window to reset, or switch model in Settings → AI & Models.'), params: { attempts: f.attempts } };
        }
        return { messageKey: k('The provider rate-limited the request. Waiting and retrying usually works.') };
    }
    if (f.httpStatus != null && f.httpStatus >= 500) {
        return { messageKey: k('The endpoint itself errored. With a local server this usually means the model failed to load — often not enough free VRAM.') };
    }
    if (/econnrefused|failed to fetch|fetch failed|networkerror/i.test(msg)) {
        return { messageKey: k('Nothing answered at the endpoint. The model server is probably not running.') };
    }
    if (/abort|timeout|timed out|did not answer in time/i.test(msg)) {
        // A timeout reads as a dead endpoint, and the commonest one here is the
        // opposite: a model that talked the whole time without answering. The
        // record distinguishes them, so let it.
        if ((f.produced?.thinkingChars ?? 0) > 0 && !f.produced?.contentChars) {
            return { messageKey: k('The request ran out of time, and everything the model sent before it did was reasoning — it never began the answer. Ask for less thinking in Settings → AI & Models, or pick a model that answers directly.') };
        }
        return { messageKey: k('The request took too long and was given up on.') };
    }
    if (/no model selected/i.test(msg)) {
        return { messageKey: k('No model is configured. Pick one in Settings → AI & Models.') };
    }
    if (/json|parse|unexpected token/i.test(msg)) {
        if (!rawShown) {
            return { messageKey: k('The model replied, but not in the shape this step needs. Smaller models do this more often.') };
        }
        return { messageKey: k('The model replied, but not in the shape this step needs. Smaller models do this more often; the raw reply is below.') };
    }
    return null;
}

/** A topic's failed lesson write (`LessonWrite`, from feedGen's record of the
 *  burst that failed) as the facts `plainCause` and `retryMayHelp` read. */
export function lessonFailureFacts(write: LessonWrite): FailureFacts {
    return {
        message: write.reason || '',
        httpStatus: write.httpStatus ?? null,
        model: write.model ?? null,
        attempts: write.attempts ?? null,
        looped: write.looped ?? null,
        emptyReply: write.emptyReply ?? null,
        reasoningTokens: write.reasoningTokens ?? null,
        final: write.final ?? null,
        messageKey: write.messageKey ?? null,
        params: write.params ?? null,
        // Only an empty reply says what it spent; nothing else is claimed.
        ...(write.thinkingChars != null ? { produced: { thinkingChars: write.thinkingChars, contentChars: 0, percent: null } } : {}),
    };
}
