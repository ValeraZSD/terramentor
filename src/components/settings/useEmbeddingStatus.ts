import { useRef, useState } from 'react';
import { api } from '../../api';

/** The vault-embedding status, shared by the model section (a provider
 *  change re-probes it) and the Model jobs panel (which draws it). */
export function useEmbeddingStatus() {
    // Semantic search (Vault embeddings)
    const [embStatus, setEmbStatus] = useState<import('../../types').EmbeddingStatus | null>(null);
    const [embModelInput, setEmbModelInput] = useState('');

    // Reads overlap: the count is polled, and a model that is gone takes seconds
    // to say so. Every read has a number, and an answer older than what is on
    // screen changes nothing. The model's own answer is counted apart, so that
    // polling the count does not discard it.
    const reads = useRef(0);
    const probes = useRef(0);
    /** The read whose counts and settings are on screen; 0 while there are none. */
    const drawn = useRef(0);
    /** The newest whole read. One follows every change of the settings, so an
     *  answer asked for before it may name the model from before the change. */
    const whole = useRef(0);

    const loadEmbStatus = async ({ only, ...opts }: { force?: boolean; probe?: boolean; only?: 'probe' } = {}) => {
        const read = ++reads.current;
        const probe = opts.probe === false ? 0 : ++probes.current;
        if (probe && only !== 'probe') whole.current = read;
        try {
            const s = await api.getEmbeddingStatus(opts);
            const first = drawn.current === 0;
            const newer = first || (read > drawn.current && read >= whole.current);
            const answered = probe !== 0 && probe === probes.current;
            if (newer) drawn.current = read;
            // A read that skips the probe answers `probe: null`, which means
            // "not asked", not "no longer connected": the last answer stands.
            setEmbStatus(prev => (prev ? { ...(newer ? s : prev), probe: answered ? s.probe : prev.probe } : s));
            // Only a whole read names the model in the field, so a name being
            // typed while the count is watched stays.
            if (first || read === whole.current) setEmbModelInput(s.config.model);
            return answered ? s.probe : null;
        } catch (e) {
            // Backend older or offline: the section shows no answer about the
            // model, rather than one from before this question.
            if (probe !== 0 && probe === probes.current) setEmbStatus(prev => (prev ? { ...prev, probe: null } : prev));
            return null;
        }
    };

    return { embStatus, embModelInput, setEmbModelInput, loadEmbStatus };
}

export type EmbeddingStatusHandle = ReturnType<typeof useEmbeddingStatus>;
