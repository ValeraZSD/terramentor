// No model on the phone: whatever needs one throws NeedsComputer when it is called.
export const getAISettings = () => ({ provider: '', model: '', enabled: false });
export const nothingConnected = () => true;
export const aiConfigured = () => false;
export const aiProvenance = () => null;
export const aiProvenanceFields = () => ({});
export const visionAvailability = async () => 'no';
