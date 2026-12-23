// server/rememberOffers.js — whether the assistant may offer a sentence for
// About you (rememberLine.js). The learner's own switch in Settings, Learning
// decides; until they touch it, on, or off where the deployment says so
// (extension.js `rememberOffers`). Apart from rememberLine.js because the
// assistant's prompt (ai.js) reads it, and that module calls ai.js.
import { extension } from './extension.js';
import { getSetting } from './settingsStore.js';

export function offersRemembering() {
    const own = String(getSetting('remember_offers', '') ?? '');
    return own ? own === 'true' : extension().rememberOffers !== false;
}
