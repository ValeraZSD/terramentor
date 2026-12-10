// server/instruments/families.js — which model family a model id belongs to.
//
// A check that judges a model's work runs on a model from another family
// (verifier and graders, modelChecks.js), because models of one family share
// blind spots. The family is read from the model id alone, by its name's
// prefix, after the parts a router or a local server adds around it: a
// provider path ("anthropic/claude-...", "models/gemini-..."), a fine-tune
// mark ("ft:"), a tag (":27b"). An id this table does not know has no family,
// and a model with no family counts as the same family as any other: the
// harness never claims two models differ when it cannot tell.

/** Family name -> the prefixes of its models' names. */
export const FAMILY_PREFIXES = Object.freeze({
    anthropic: Object.freeze(['claude']),
    google: Object.freeze(['gemini', 'gemma', 'learnlm']),
    openai: Object.freeze(['gpt', 'chatgpt', 'codex', 'o1', 'o3', 'o4', 'o5']),
    meta: Object.freeze(['llama']),
    mistral: Object.freeze(['mistral', 'mixtral', 'magistral', 'codestral', 'devstral', 'ministral', 'pixtral', 'voxtral']),
    alibaba: Object.freeze(['qwen', 'qwq']),
    deepseek: Object.freeze(['deepseek']),
    zhipu: Object.freeze(['glm', 'chatglm']),
    moonshot: Object.freeze(['kimi', 'moonshot']),
    xai: Object.freeze(['grok']),
    microsoft: Object.freeze(['phi']),
    cohere: Object.freeze(['command', 'aya']),
    nvidia: Object.freeze(['nemotron']),
    ibm: Object.freeze(['granite']),
});

/** The bare name of a model: no provider path, fine-tune mark or tag, lower case. */
export function bareModelName(model) {
    if (typeof model !== 'string') return '';
    // The mark may stand before the router path or after it ("openai/ft:gpt-4o:org::id").
    let s = model.trim().toLowerCase().replace(/^ft:/, '');
    s = (s.split('/').filter(Boolean).pop() || '').replace(/^ft:/, '');
    s = s.split(':')[0];
    return s;
}

// A prefix matches the whole name or a name that goes on with a separator or
// a digit: "o3-mini" and "o3" are OpenAI's, "omni-x" and "orca" are not, and
// neither is "llamafile" (a name run on from a prefix has no family).
const matches = (name, prefix) => name === prefix
    || (name.startsWith(prefix) && /^[-_.\d]/.test(name.slice(prefix.length)));

/** The family of a model id, or null when the table does not know it. */
export function familyOf(model) {
    const name = bareModelName(model);
    if (!name) return null;
    for (const [family, prefixes] of Object.entries(FAMILY_PREFIXES)) {
        if (prefixes.some((p) => matches(name, p))) return family;
    }
    return null;
}

/** Whether two models count as one family: the same family, or either unknown. */
export function sameFamily(a, b) {
    const fa = familyOf(a);
    const fb = familyOf(b);
    if (!fa || !fb) return true;
    return fa === fb;
}
