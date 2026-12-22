import i18n from '../i18n';

/**
 * A model by name, and where a chat changed from one to another.
 *
 * One table of provider names for every surface that says who is answering:
 * the badge in the assistant's header, the health texts, and the marks between
 * a chat's messages. The names are the ones Settings lists its connections by
 * (`settings/connections/providers.ts`).
 */
export interface ModelIdentity {
    /** The wire the call went over: `ollama`, or `openai` for everything else. */
    provider?: string | null;
    model: string;
    /** The host that answered. Missing on Ollama, and on rows stored before it was kept. */
    host?: string | null;
}

/** Each provider by the domain it answers on, itself or a name under it. */
const PROVIDER_DOMAINS: ReadonlyArray<readonly [domain: string, name: string]> = [
    ['openrouter.ai', 'OpenRouter'],
    ['anthropic.com', 'Anthropic'],
    ['openai.com', 'OpenAI'],
    ['chatgpt.com', 'ChatGPT'],
    ['generativelanguage.googleapis.com', 'Google'],
    ['deepseek.com', 'DeepSeek'],
    ['z.ai', 'Z.ai'],
    ['bigmodel.cn', 'Z.ai'],
    ['aliyuncs.com', 'Alibaba'],
    ['moonshot.ai', 'Moonshot AI'],
    ['moonshot.cn', 'Moonshot AI'],
];

/** What a host is called: the provider it belongs to, "Local" for this computer, else itself. */
export function hostName(host: string): string {
    const h = host.trim().toLowerCase();
    if (h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]') return i18n.t('Local');
    return PROVIDER_DOMAINS.find(([domain]) => h === domain || h.endsWith(`.${domain}`))?.[1] ?? h;
}

/** The provider's name, or null when the record does not hold enough to say. */
export function providerName(id: ModelIdentity): string | null {
    if (id.provider === 'ollama') return 'Ollama';
    return id.host ? hostName(id.host) : null;
}

/** "Anthropic · model-id", or the model alone. */
export function modelLine(id: ModelIdentity): string {
    const provider = providerName(id);
    return provider ? `${provider} · ${id.model}` : id.model;
}

/** One model at one provider. An unrecorded host is unknown, not different. */
export function sameModel(a: ModelIdentity, b: ModelIdentity): boolean {
    if (a.model !== b.model) return false;
    if (a.provider && b.provider && a.provider !== b.provider) return false;
    return !a.host || !b.host || a.host === b.host;
}

export interface ModelMark {
    /** `named`: who had been answering so far. `switched`: from here on, another model. */
    kind: 'named' | 'switched';
    model: ModelIdentity;
}

interface MarkedMessage {
    id: number;
    role: string;
    /** Who wrote an answer, as stored with it. */
    answered_by?: ModelIdentity | null;
    /** On a question sent from this screen: the model the chat was set to. */
    asked_with?: ModelIdentity | null;
}

/**
 * The marks a chat carries, by the message each one goes above.
 *
 * A chat that used one model carries none. Once a second one is used, the
 * first is named where it began and every change is marked on the message that
 * started it, so scrolling back says who wrote what. Each turn is compared
 * with the last turn whose model is KNOWN: an answer stored before models were
 * recorded is a gap, not a change.
 *
 * Who answered outranks who was asked: a backup that took over is what wrote
 * the answer. Until an answer says so, a question whose pick is the same as
 * the one before it is taken as no change, or a chat running on its backup
 * would show a switch at every send and take it back at every answer.
 *
 * `live` is the model set now, for a running turn this screen did not send.
 */
export function modelMarks(messages: readonly MarkedMessage[], live: ModelIdentity | null = null): Map<number, ModelMark> {
    const turns: { firstId: number; asked: ModelIdentity | null; answered: ModelIdentity | null }[] = [];
    for (const m of messages) {
        const turn = turns[turns.length - 1];
        if (m.role === 'user' || !turn) {
            turns.push({ firstId: m.id, asked: m.asked_with ?? null, answered: m.answered_by ?? null });
        } else if (m.answered_by) {
            turn.answered = m.answered_by;
        }
    }
    const last = turns[turns.length - 1];
    if (last && live && !last.asked && !last.answered) last.asked = live;

    const marks = new Map<number, ModelMark>();
    let first: { id: number; model: ModelIdentity } | null = null;
    let current: ModelIdentity | null = null;
    let picked: ModelIdentity | null = null;
    for (const turn of turns) {
        const samePick = !!turn.asked && !!picked && sameModel(turn.asked, picked);
        const model: ModelIdentity | null = turn.answered ?? (samePick ? current : turn.asked);
        if (turn.asked) picked = turn.asked;
        if (!model) continue;
        if (!current || !first) {
            first = { id: turn.firstId, model };
        } else if (!sameModel(current, model)) {
            if (marks.size === 0) marks.set(first.id, { kind: 'named', model: first.model });
            marks.set(turn.firstId, { kind: 'switched', model });
        }
        current = model;
    }
    return marks;
}
