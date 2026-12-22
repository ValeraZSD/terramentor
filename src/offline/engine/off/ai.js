// No model on the phone. What only a model can do says so when it is asked for.
export const getAISettings = () => ({ provider: '', model: '', enabled: false });
export const aiConfigured = () => false;
export const aiProvenance = () => null;
export const aiProvenanceFields = () => ({});
export const visionAvailability = async () => 'no';
