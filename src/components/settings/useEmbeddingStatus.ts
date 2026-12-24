import { useState } from 'react';
import { api } from '../../api';

/** The vault-embedding status, shared by the model section (a provider
 *  change re-probes it) and the Model jobs panel (which draws it). */
export function useEmbeddingStatus() {
    // Semantic search (Vault embeddings)
    const [embStatus, setEmbStatus] = useState<import('../../types').EmbeddingStatus | null>(null);
    const [embModelInput, setEmbModelInput] = useState('');

    const loadEmbStatus = async (opts: { force?: boolean; probe?: boolean } = {}) => {
        try {
            const s = await api.getEmbeddingStatus(opts);
            // A read that skips the probe answers `probe: null`, which means
            // "not asked", not "no longer connected": the last answer stands,
            // and so does a model name being typed while the count is watched.
            const quiet = opts.probe === false && embStatus !== null;
            setEmbStatus(prev => (quiet && prev ? { ...s, probe: prev.probe } : s));
            if (!quiet) setEmbModelInput(s.config.model);
        } catch (e) { /* backend older / offline — section just shows nothing */ }
    };

    return { embStatus, embModelInput, setEmbModelInput, loadEmbStatus };
}

export type EmbeddingStatusHandle = ReturnType<typeof useEmbeddingStatus>;
