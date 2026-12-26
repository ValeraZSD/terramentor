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
    const shown = useRef(false);

    const loadEmbStatus = async ({ only, ...opts }: { force?: boolean; probe?: boolean; only?: 'probe' } = {}) => {
        const turn = opts.probe === false ? 0 : ++asked.current;
        try {
            const s = await api.getEmbeddingStatus(opts);
            // Something newer was asked and something is on screen: leave it,
            // the model named here may be the one before the change.
            if (turn !== 0 && turn !== asked.current && shown.current) return null;
            shown.current = true;
            // The model's answer can come long after the counts that were read
            // meanwhile: it says whether the model is there and nothing else.
            if (only === 'probe') {
                setEmbStatus(prev => (prev ? { ...prev, probe: s.probe } : s));
                return s.probe;
            }
            // A read that skips the probe answers `probe: null`, which means
            // "not asked", not "no longer connected": the last answer stands,
            // and so does a model name being typed while the count is watched.
            const quiet = opts.probe === false && embStatus !== null;
            setEmbStatus(prev => (quiet && prev ? { ...s, probe: prev.probe } : s));
            if (!quiet) setEmbModelInput(s.config.model);
            return s.probe;
        } catch (e) {
            // Backend older or offline: the section shows no answer about the
            // model, rather than one from before this question.
            if (turn !== 0 && turn === asked.current) setEmbStatus(prev => (prev ? { ...prev, probe: null } : prev));
            return null;
        }
    };

    return { embStatus, embModelInput, setEmbModelInput, loadEmbStatus };
}

export type EmbeddingStatusHandle = ReturnType<typeof useEmbeddingStatus>;
