import type { AIStatus } from '../types';
import i18n from '../i18n';
import { hostName, providerName, sameModel, type ModelIdentity } from './modelNames';
import { modelSetHere } from '../refusedSettings';
import { serverText } from './serverText';

// Copy in a utility module cannot use the hook, so it reads `i18n.t` at call
// time — every caller is inside a render or an effect, which runs again on a
// language change, so the words follow the language the same as JSX does.
const t = (key: string, opts?: Record<string, unknown>) => i18n.t(key, opts);

// Friendly label for where the model runs, derived from the AI status. Ollama is
// named directly; OpenAI-compatible backends (llama-swap, LM Studio, OpenRouter…)
// are recognised by their base URL host (`hostName`), falling back to it bare.
// With nothing connected there is no provider to name: the stored defaults say
// `ollama`, which nobody chose.
export function providerLabel(status: AIStatus): string {
    if (isAINotConnected(status)) return t('No AI model');
    if (status.provider === 'ollama') return 'Ollama';
    const host = statusHost(status);
    return host ? hostName(host) : t('OpenAI-compatible');
}

/** The host the main model answers at. A ChatGPT plan is stored under OpenAI's address and is not it. */
function statusHost(status: AIStatus): string | null {
    if (status.apiFormat === 'chatgpt') return 'chatgpt.com';
    try { return new URL(status.baseUrl).hostname || null; } catch { return null; }
}

/**
 * Who a message sent to the assistant goes to, by name. `ownModel` when the
 * assistant's own list puts another model than the main one first: the status
 * was checked for the main model only, so its health says nothing here.
 */
export function chatAnswerer(status: AIStatus): { provider: string | null; model: string; ownModel: boolean } {
    const main: ModelIdentity = {
        provider: status.provider, model: status.model, host: status.provider === 'ollama' ? null : statusHost(status),
    };
    const chat = status.chatModel;
    if (status.enabled && chat && !sameModel(chat, main)) return { provider: providerName(chat), model: chat.model, ownModel: true };
    return { provider: providerLabel(status), model: isAINotConnected(status) ? '' : status.model, ownModel: false };
}

// True when the AI is actually usable — the single, canonical check every
// component shares, so "available" means the same thing everywhere.
// A reachable server with no model chosen is NOT usable: every call throws "No
// model selected" (server/ai.js has no default on purpose), and a machine that
// happens to run Ollama answers `available` for a library that never chose one.
export function isAIUsable(status: AIStatus | null): boolean {
    return !!status && status.enabled && status.available && !!status.model;
}

// No model has been connected at all: a new install, or a library whose last
// connection was removed. Without this state it would fall through to the
// stored defaults, and the assistant would say "Ollama · No model selected"
// beside a home card asking the learner to connect a model. Turning AI off
// outranks it.
export function isAINotConnected(status: AIStatus | null): boolean {
    return !!status && status.enabled && status.connected === false;
}

// Today's Start here card offers the sample course (`src/samples/`) when no
// course can be written right now: nothing connected, AI turned off, a model
// that does not answer, or no model on the course job's own list. Unknown
// (not asked yet, or the ask failed) offers nothing.
export function offersSampleCourse(status: AIStatus | null): boolean {
    return !!status && (!isAIUsable(status) || status.coursesReady === false);
}

// A course can be started this minute: the course job has a model, and nothing
// refuses it for now (a spent allowance). What invites the learner to start one
// asks this; unknown is a no. The server's answer is about the course job's own
// model, so the main one being down does not decide it.
export function canStartCourse(status: AIStatus | null): boolean {
    return !!status && status.enabled && (status.coursesNow ?? isAIUsable(status));
}

// The deck of a proposed word list can be made this minute, asked the same way.
// Unknown is a yes: the offer came from a model that has just answered.
export function canStartWordList(status: AIStatus | null): boolean {
    return !status || (status.enabled && (status.wordsNow ?? isAIUsable(status)));
}

/**
 * Four states, four colours — the vocabulary of the status dot next to a model
 * name. Deliberately distinguishes "off" from "broken": a grey dot because the
 * learner turned AI off is not a problem to investigate, a red one is.
 */
export type AIHealth = 'online' | 'offline' | 'warning' | 'error' | 'unknown';

export interface AIHealthInfo {
    level: AIHealth;
    /** One or two words, for a dot's accessible name. */
    label: string;
    /** Full sentence for the tooltip. */
    detail: string;
}

/** The dot's colour classes, keyed by level. Grey off, orange warn, red error. */
export const AI_HEALTH_DOT: Record<AIHealth, string> = {
    online: 'bg-emerald-500',
    offline: 'bg-slate-400 dark:bg-slate-500',
    warning: 'bg-amber-500',
    error: 'bg-red-500',
    unknown: 'bg-slate-300 dark:bg-slate-600',
};

/** No usable model where the server sets it (and has not paused it): whatever is
 *  missing, the learner can only wait, so every cause is the one sentence. */
const downWhereSet = (status: AIStatus): boolean => modelSetHere() && !status.paused && !isAIUsable(status);

/** Classify an AI status into the dot's state. Shares `describeAIUnavailable`'s rules. */
export function aiHealth(status: AIStatus | null): AIHealthInfo {
    if (!status) {
        return { level: 'unknown', label: t('Unknown'), detail: t('Could not reach the app server to check AI status.') };
    }
    if (!status.enabled) {
        return { level: 'offline', label: t('Off'), detail: t('AI features are turned off in Settings → AI & Models.') };
    }
    if (downWhereSet(status)) return { level: 'error', label: t('Unreachable'), detail: t("The AI can't be reached right now") };
    if (isAINotConnected(status)) {
        return { level: 'warning', label: t('No AI model'), detail: t('Connect an AI model') };
    }
    if (!status.model) {
        return { level: 'warning', label: t('No model'), detail: t('No model is selected. Choose one in Settings → AI & Models.') };
    }
    if (status.paused) return { level: 'offline', label: t('Paused'), detail: serverText(status) || t('Paused') };
    if (!status.available) {
        return {
            level: 'error',
            label: t('Unreachable'),
            detail: serverText(status) || t('Your AI model isn’t answering. Check that it is running, or choose another.'),
        };
    }
    return { level: 'online', label: t('Online'), detail: t('{{provider}} · {{model}} is responding.', { provider: providerLabel(status), model: status.model }) };
}

export interface AIUnavailableInfo {
    /** Short headline for the amber notice. */
    headline: string;
    /** One-line explanation, provider-aware. Prefers the server's own error text. */
    detail: string;
    /** Nothing is connected: offer the one-press connect and the other ways
     *  (`ConnectAIActions`), the same way in on every surface. */
    connect?: boolean;
    /** Held back for now, on purpose: nothing to repair, so no alarm and no Retry. */
    paused?: boolean;
}

// The single source of truth for *why* the AI is unavailable and what to tell the
// user. Provider-aware: it never mentions Ollama when an OpenAI-compatible endpoint
// is selected, and it distinguishes "disabled" / "no model" / "can't connect".
// The server already returns a provider-correct `error` string (checkOllamaHealth),
// so we surface that verbatim when present rather than reinventing the copy.
export function describeAIUnavailable(status: AIStatus | null): AIUnavailableInfo {
    if (!status) {
        return {
            headline: t('AI status unavailable'),
            detail: t('Could not reach the app server to check AI status.'),
        };
    }
    if (!status.enabled) {
        return {
            headline: t('AI features are turned off'),
            detail: t('Enable them in Settings → AI & Models.'),
        };
    }
    if (downWhereSet(status)) {
        return {
            headline: t("The AI can't be reached right now"),
            detail: t('Nothing you did caused this. Try again in a few minutes.'),
        };
    }
    if (isAINotConnected(status)) {
        return {
            headline: t('Connect an AI model'),
            detail: t('The model writes your lessons, questions and visuals and answers your questions. A hosted model through OpenRouter takes one press to connect; Settings has every other way.'),
            connect: true,
        };
    }
    if (!status.model) {
        return {
            headline: t('No model selected'),
            detail: t('Choose a model in Settings → AI & Models.'),
        };
    }
    if (status.paused) return { headline: serverText(status) || t('Paused'), detail: '', paused: true };
    if (status.provider === 'ollama') {
        return {
            headline: t('Can’t reach Ollama'),
            detail: serverText(status) || t("Ollama isn't running. Open it, then try again."),
        };
    }
    // OpenAI-compatible endpoint (llama-swap / llama.cpp / LM Studio / OpenRouter…).
    // The server's error text already names the endpoint and likely cause, so lead
    // with it; otherwise fall back to a generic, provider-named message.
    const label = providerLabel(status);
    return {
        headline: t('Can’t reach {{provider}}', { provider: label }),
        detail: serverText(status) || t('Your AI model isn’t answering. Check that it is running, or choose another.'),
    };
}
