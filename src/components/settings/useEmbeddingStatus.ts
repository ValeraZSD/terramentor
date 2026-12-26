import { useRef, useState } from 'react';
import { api } from '../../api';

/** The vault-embedding status, shared by the model section (a provider
 *  change re-probes it) and the Model jobs panel (which draws it). */
export function useEmbeddingStatus() {
    // Semantic search (Vault embeddings)
    const [embStatus, setEmbStatus] = useState<import('../../types').EmbeddingStatus | null>(null);
    const [embModelInput, setEmbModelInput] = useState('');

    // Which read asked the model last: one asked before the model was changed
    // can answer after the newer one, and says nothing about it.
    const asked = useRef(0);

    const loadEmbStatus = async ({ only, ...opts }: { force?: boolean; probe?: boolean; only?: 'probe' } = {}) => {
        const turn = opts.probe === false ? 0 : ++asked.current;
        try {
            const s = await api.getEmbeddingStatus(opts);
            const late = turn !== 0 && turn !== asked.current;
            // The model's answer can come long after the counts that were read
            // meanwhile: it says whether the model is there and nothing else.
            if (only === 'probe') {
                if (late) return null;
                setEmbStatus(prev => (prev ? { ...prev, probe: s.probe } : s));
                return s.probe;
            }
            // A read that skips the probe answers `probe: null`, which means
            // "not asked", not "no longer connected": the last answer stands,
            // and so does a model name being typed while the count is watched.
            const quiet = opts.probe === false && embStatus !== null;
            setEmbStatus(prev => ((quiet || late) && prev ? { ...s, probe: prev.probe } : s));
            if (!quiet) setEmbModelInput(s.config.model);
            return s.probe;
        } catch (e) { /* backend older / offline — section just shows nothing */ return null; }
    };

    return { embStatus, embModelInput, setEmbModelInput, loadEmbStatus };
}

export type EmbeddingStatusHandle = ReturnType<typeof useEmbeddingStatus>;
