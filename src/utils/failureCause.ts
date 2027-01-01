import type { AITaskFailure, AITaskSummary, LessonWrite } from '../types';
import { k } from '../i18n';
import { phoneApp } from '../phoneApp';
import { modelSetHere } from '../refusedSettings';
import { failureMessage } from './serverText';

/** What a failure record must carry for a cause to be named: the message, and
 *  whichever of the record's facts the thrower knew. */
export type FailureFacts = Pick<AITaskFailure, 'message'> & Partial<AITaskFailure>;

/** A request longer than the model's context. Read from the message, not the
 *  status: providers send it as a 400, a 413 or a 500, each in its own words. */
const TOO_LONG = /context[_ -]?(length|size|window)|maximum context|prompt (is )?too long|too many tokens|input token count/i;
/** Not a 429: "too many tokens per minute" is a pace, and it lifts by itself. */
export const tooLong = (f: FailureFacts): boolean => f.httpStatus !== 429 && TOO_LONG.test(f.message || '');

/** A spending limit the learner set at the provider is used up. Each provider
 *  sends it with another status (OpenRouter 403 or 402, OpenAI 429, Anthropic
 *  400), so it is read from the words. Mirrors SPEND_LIMIT_RE in
 *  server/spendLimit.js. Read from the record's body too: the message keeps
 *  only the body's first 300 characters, and OpenRouter's `source` comes last. */
const SPEND_LIMIT = /openrouter_(key_limit|guardrail_budget|workspace_budget)|(project|organization)_spend_limit_exceeded|specified workspace api usage limits/i;
/** The app's own sentence for it (AI_LIMIT, server/clientError.js), passed on by a check that ran before the call. */
const SAID_LIMIT = /spending limit you set at your AI provider/i;
const spentLimit = (f: FailureFacts): boolean => SPEND_LIMIT.test(`${f.message || ''} ${f.responseBody || ''}`) || SAID_LIMIT.test(f.message || '');

/** The account at the provider has no credit left: OpenRouter's 402
 *  ("Insufficient credits", `openrouter_credits`), OpenAI's 429
 *  `insufficient_quota`, Anthropic's 400 "credit balance is too low", and the
 *  labs' shapes server/ai.js NO_BALANCE_RE knows (Z.ai, Qwen). Like a
 *  spent limit, each comes with its own status, so it is read from the words;
 *  and like one, sending it again changes nothing until the learner pays.
 *  Not OpenAI's wording "exceeded your current quota": Gemini's free-tier
 *  rate limit says it too, and that one lifts in a minute; OpenAI's own
 *  empty account carries `insufficient_quota` beside it. */
const NO_CREDIT = /insufficient[_ ](credits?|quota|funds|(account )?balance)|openrouter_credits|requires more credits|credit balance is too low|exceeded_current_quota|no resource package|package has expired|arrearage/i;
/** In the phone app: it sends nobody to pay elsewhere. */
export const NO_CREDIT_LEFT = k("The account at the AI provider is out of credit.");
const outOfCredit = (f: FailureFacts): boolean => NO_CREDIT.test(`${f.message || ''} ${f.responseBody || ''}`);

/** What a ChatGPT plan refuses with: it has no key and no credit to speak of.
 *  Mirrors CHATGPT_SAID in server/clientError.js. */
const PLAN_USED_UP = /subscription_sharing_usage_limit_exceeded|ChatGPT plan's limit for this app is used up/i;
const CHATGPT_SAID: [RegExp, string][] = [
    [/sign-in has ended|not signed in to ChatGPT|ChatGPT no longer accepts this sign-in/i, k("The ChatGPT sign-in has ended. Sign in again under Settings → AI & Models.")],
    [PLAN_USED_UP, k("Your ChatGPT plan's limit for this app is used up for now. Review it in ChatGPT under Settings, Usage.")],
    [/ChatGPT account or workspace cannot use its plan/i, k("This ChatGPT account cannot use its plan in other apps. ChatGPT Plus or Pro is needed, and a work account may not allow it.")],
];

/** Where the learner adds credit, for the providers whose page is known: the
 *  one OpenRouter's own 402 names. Read from the endpoint's host, never from a
 *  link in the reply's body, which any endpoint could fill. None in the phone
 *  app (`NO_CREDIT_LEFT`), nor where the account is the server's own. */
export function addCreditUrl(f: FailureFacts | null | undefined): string | null {
    return f && !phoneApp() && !modelSetHere() && outOfCredit(f) && atOpenRouter(f.endpoint) ? 'https://openrouter.ai/settings/credits' : null;
}

/** The app set this address itself, so it is said by its name and is never the
 *  thing to check. */
function atOpenRouter(endpoint: string | null | undefined): boolean {
    let host = '';
    try { host = new URL(endpoint || '').hostname; } catch { return false; }
    return host === 'openrouter.ai' || host.endsWith('.openrouter.ai');
}

/** Nothing answered at the model's address: the one thing to check, by where
 *  it is. The words and the local names are server/ai.js `unreachable`'s. */
function unreachable(endpoint: string | null | undefined): { messageKey: string; params?: Record<string, unknown> } {
    let url: URL;
    try { url = new URL(endpoint || ''); } catch {
        return { messageKey: k("Can't reach your AI model. Check that it is running, or that you are online.") };
    }
    if (/^(localhost|127(\.\d+){3}|\[::1\]|0\.0\.0\.0|host\.docker\.internal)$/i.test(url.hostname)) {
        return { messageKey: k("The AI model app on this computer isn't running. Open it, then try again.") };
    }
    if (atOpenRouter(endpoint)) return { messageKey: k("Can't reach {{who}}. Check your internet connection, then try again."), params: { who: 'OpenRouter' } };
    return { messageKey: k("Can't reach {{who}}. Check its address and your connection."), params: { who: url.host } };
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

/** Time ran out. Only where no status came back: a refusal that has one said why itself. */
const timedOut = (f: FailureFacts): boolean => f.httpStatus == null && /abort|timeout|timed out|did not answer in time/i.test(f.message || '');

/** The model thought and never answered: the same model does it again, so the way on is another one, or less thinking. */
const onlyThought = (f: FailureFacts): boolean => f.emptyReply
    ? !!(f.reasoningTokens || f.produced?.thinkingChars)
    : timedOut(f) && (f.produced?.thinkingChars ?? 0) > 0 && !f.produced?.contentChars;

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
 *  No sentence points at the raw reply or names the model's id: where those
 *  are kept, they wait under a closed "Technical details". */
export function plainCause(f: FailureFacts): { messageKey: string; params?: Record<string, unknown> } | null {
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
        if (phoneApp()) return { messageKey: NO_CREDIT_LEFT };
        // Named where the page to pay on is known: the button beside it goes there.
        if (addCreditUrl(f)) return { messageKey: k("Your {{who}} account is out of credit. Add credit there, then try again."), params: { who: 'OpenRouter' } };
        return { messageKey: k("Your account at the AI provider is out of credit. Add credit there, then try again.") };
    }
    const plan = CHATGPT_SAID.find(([said]) => said.test(`${f.message || ''} ${f.responseBody || ''}`));
    if (plan) return { messageKey: plan[1] };
    if (f.looped) {
        return { messageKey: k('The model went round in circles, saying the same thing over and over, and was stopped. Try again, or pick another model in Settings → AI & Models.') };
    }
    if (f.finishReason === 'content_filter') {
        return { messageKey: k('The AI model declined this request. Word it differently, or pick another model in Settings → AI & Models.') };
    }
    if (f.emptyReply) {
        // The message already carries the numbers (emptyReplyReason in
        // server/ai.js); this says what kind of failure they add up to, which
        // is the part that reads as an app fault when it is not one.
        if (onlyThought(f)) {
            return { messageKey: k('The model spent its whole reply on thinking and never wrote an answer. Pick another model in Settings → AI & Models, or choose less thinking there if the model offers it.') };
        }
        return { messageKey: k('The model sent back an empty reply. Try again; if it keeps happening, pick another model in Settings → AI & Models.') };
    }
    if (f.finishReason === 'length') {
        return { messageKey: k("The AI model's reply was cut off at its length limit before it was finished. Try again, or pick another model in Settings → AI & Models.") };
    }
    if (f.httpStatus === 401 || f.httpStatus === 403) {
        // Its 403 is not about the key (a wrong one is a 401) but about the
        // request or the model: a moderated text, a provider's terms.
        if (f.httpStatus === 403 && atOpenRouter(f.endpoint)) return { messageKey: k("{{who}} didn't let this AI model answer. Try again, or pick another one in Settings → AI & Models."), params: { who: 'OpenRouter' } };
        if (atOpenRouter(f.endpoint)) return { messageKey: k("{{who}} didn't accept the key. Paste it again."), params: { who: 'OpenRouter' } };
        return { messageKey: k("The AI provider didn't accept your key. Check it in Settings → AI & Models.") };
    }
    if (f.httpStatus === 402) {
        return { messageKey: k("Your account at the AI provider has no credit left, or this model isn't on your plan. Check it on the provider's site.") };
    }
    if (f.httpStatus === 404) {
        return { messageKey: k("The AI model wasn't found. Pick another one in Settings → AI & Models.") };
    }
    if (tooLong(f)) {
        return { messageKey: k('What was sent was longer than the model can read at once. Send less (fewer or shorter files, a shorter conversation), or pick a model that can read more in Settings → AI & Models.') };
    }
    if (f.httpStatus === 429) {
        // The server already backs off and retries a 429 (see aiFetchWithRetry
        // in server/ai.js), so saying "retrying usually works" after several
        // attempts is advice that has already been taken and failed.
        if ((f.attempts ?? 1) > 1) {
            return { messageKey: k('The AI provider is limiting requests right now. Wait a few minutes and try again, or pick another model in Settings → AI & Models.') };
        }
        return { messageKey: k('The provider is limiting requests right now. Wait a moment and try again.') };
    }
    if (f.httpStatus != null && f.httpStatus >= 500) {
        return { messageKey: k("The AI model had a problem on its side. Try again in a moment.") };
    }
    if (/econnrefused|failed to fetch|fetch failed|networkerror/i.test(msg)) {
        return unreachable(f.endpoint);
    }
    if (f.httpStatus === 408) return { messageKey: k("The AI model took too long to answer. Try again.") };
    if (timedOut(f)) {
        // A timeout reads as a dead endpoint, and the commonest one here is the
        // opposite: a model that talked the whole time without answering. The
        // record distinguishes them, so let it.
        if (onlyThought(f)) {
            return { messageKey: k('The time ran out while the model was still thinking, before it began the answer. Pick another model in Settings → AI & Models, or choose less thinking there if the model offers it.') };
        }
        return { messageKey: k("The AI model took too long to answer. Try again.") };
    }
    if (/no model selected/i.test(msg)) {
        return { messageKey: k("No AI model is chosen yet. Pick one in Settings → AI & Models.") };
    }
    if (f.httpStatus == null && /json|parse|unexpected token/i.test(msg)) {
        return { messageKey: k("The AI's answer could not be used. Try again; if it keeps happening, pick another model in Settings → AI & Models.") };
    }
    return null;
}

/** What did not happen, as the learner would say it: the heading of a failure
 *  dialog. The job's own title (the topic, the course) stands under it. */
const NOT_DONE: Record<AITaskSummary['kind'], string> = {
    today_chat: k("Your question wasn't answered"),
    quiz: k("Your quiz wasn't made"),
    mastery_check: k("Your mastery check wasn't made"),
    flashcards: k("Your flashcards weren't made"),
    create_project: k("Your course wasn't created"),
    short_course: k("Your short course wasn't created"),
    widget: k("The visual wasn't made"),
    visual: k("The visual wasn't made"),
    feed: k("The next lessons weren't written"),
    embed: k("Search wasn't updated"),
    bulk: k("The study material wasn't finished"),
    recover: k("The maths in your PDF wasn't restored"),
    scan: k("Your scanned pages weren't all read"),
    placement: k("Your placement wasn't prepared"),
    atlas: k("The names on your atlas weren't written"),
    media_describe: k("Your pictures weren't described"),
    srs_optimize: k("Your review times weren't adjusted"),
    search_words: k("The search words weren't written"),
    instruments: k("Your practice wasn't made"),
    find_photos: k("The photos weren't added"),
};
export function notDoneKey(f: Pick<AITaskFailure, 'kind' | 'projectId'>): string {
    // A course that has its row keeps what was written: it is unfinished, not gone.
    if (f.kind === 'create_project' && f.projectId != null) return k("Your course isn't finished yet");
    return NOT_DONE[f.kind as AITaskSummary['kind']] ?? k("This wasn't finished");
}

/**
 * Why it failed, in one sentence a person can use, already translated. The
 * dialog and the task bar both say this one: a cause the app recognises, else
 * the app's own sentence, else a plain line. What the provider or the program
 * wrote ("Chat request to https://… failed (402): {…") is never it; that stays
 * under the dialog's details.
 */
export function failureReason(f: FailureFacts, t: (key: string, params?: Record<string, unknown>) => string): string {
    const cause = plainCause(f);
    if (cause) return t(cause.messageKey, cause.params);
    return (f.messageKey ? failureMessage(f) : undefined)
        ?? t("Something unexpected stopped it. Try again; if it keeps happening, pick another model in Settings → AI & Models.");
}

/** AI is held back on purpose (a site's or an account's pause), said in a
 *  sentence of its own. Not every final refusal is one: no model connected is
 *  for the learner to put right, a yes to the model they can still give
 *  (server/modelPermission.js), and one without a sentence only ended the run. */
export const isPause = (f: FailureFacts): boolean => !!f.final && !f.noModel && !f.modelPermission && !!f.messageKey;

/** The app's own refusals that only Settings can lift: no model chosen, one
 *  that is not installed, a job's connection removed, a wrong address, a ChatGPT sign-in that ended. */
const NEEDS_SETTINGS = /no model selected|^model ".*" is not installed|choose another under settings|check the address and the key|sign in (again )?under settings/i;

/**
 * What the reader can do about it, for the one button that matters:
 * - `credit`: pay at the provider (its page is known, `addCreditUrl`);
 * - `settings`: a key, a model or a connection to put right;
 *   after either of them the reader comes back, so "Try again" stands beside it;
 * - `wait`: nothing to press here, it passes by itself, was said to be final,
 *   or the same again fails the same and no other model is the reader's to choose;
 * - `again`: start it once more. So is a model out of reach: the reason says
 *   what to check, and trying is what comes after it.
 */
export type FailureFix = 'credit' | 'settings' | 'wait' | 'again';
export function failureFix(f: FailureFacts): FailureFix {
    // The press asks for the yes that was missing.
    if (f.interrupted || f.modelPermission) return 'again';
    // The server sets the model: Settings has nothing to put right.
    if (modelSetHere()) return isPause(f) || tooLong(f) ? 'wait' : 'again';
    if (f.noModel) return 'settings';
    if (isPause(f)) return 'wait';
    if (!spentLimit(f) && addCreditUrl(f)) return 'credit';
    // A plan's limit lifts with time, whatever status it came with; so does a busy or broken server.
    const paid = !outOfCredit(f) && !spentLimit(f);
    const said = `${f.message || ''} ${f.responseBody || ''}`;
    if (paid && PLAN_USED_UP.test(said)) return 'again';
    if (paid && CHATGPT_SAID.some(([words]) => words.test(said))) return 'settings';
    if (paid && !tooLong(f) && (f.httpStatus === 429 || (f.httpStatus ?? 0) >= 500)) return 'again';
    if (outOfCredit(f) || spentLimit(f) || f.httpStatus === 402 || f.httpStatus === 401 || f.httpStatus === 403 || f.httpStatus === 404 || tooLong(f)) return 'settings';
    if (NEEDS_SETTINGS.test(f.message || '')) return 'settings';
    // The same words to the same model are declined again.
    if (f.finishReason === 'content_filter') return 'settings';
    if (!f.stalled && !f.looped && onlyThought(f)) return 'settings';
    return 'again';
}

/** The name of the button that goes to the AI settings: setting up is for a
 *  learner with nothing connected, not for one whose key or model needs a look. */
export const settingsKey = (f: FailureFacts): string =>
    f.noModel || /no model selected/i.test(f.message || '') ? k("Set up AI") : k("Open AI settings");

/** Nothing broke: the app was closed, or the site or the account has AI paused.
 *  Said without the red mark of a fault. */
export const failureIsCalm = (f: FailureFacts): boolean => !!f.interrupted || !!f.modelPermission || isPause(f);

/** A topic's failed lesson write (`LessonWrite`, from feedGen's record of the
 *  burst that failed) as the facts `plainCause` and `failureFix` read. */
export function lessonFailureFacts(write: LessonWrite): FailureFacts {
    return {
        message: write.reason || '',
        httpStatus: write.httpStatus ?? null,
        model: write.model ?? null,
        endpoint: write.endpoint ?? null,
        attempts: write.attempts ?? null,
        looped: write.looped ?? null,
        emptyReply: write.emptyReply ?? null,
        finishReason: write.finishReason ?? null,
        reasoningTokens: write.reasoningTokens ?? null,
        final: write.final ?? null,
        noModel: write.noModel ?? null,
        modelPermission: write.modelPermission ?? null,
        messageKey: write.messageKey ?? null,
        params: write.params ?? null,
        // Only an empty reply says what it spent; nothing else is claimed.
        ...(write.thinkingChars != null ? { produced: { thinkingChars: write.thinkingChars, contentChars: 0, percent: null } } : {}),
    };
}
