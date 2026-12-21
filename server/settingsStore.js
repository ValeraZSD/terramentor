// Settings rows read and written by the routes and the startup jobs.
import { masteryCheckSize } from './questionLog.js';
import { readSetting, writeSetting } from './statements.js';

function getSetting(key, fallback) {
    return readSetting(key) ?? fallback;
}

/** A stored number, or the fallback when the row is missing or not a number. A 0 is kept. */
function numberSetting(key, fallback) {
    const value = parseFloat(getSetting(key, String(fallback)));
    return Number.isFinite(value) ? value : fallback;
}

function getGateConfig() {
    const mode = getSetting('mastery_gate_mode', 'enforced');
    return {
        mode: ['off', 'advisory', 'enforced'].includes(mode) ? mode : 'enforced',
        threshold: numberSetting('mastery_threshold', 0.85),
        checkPass: numberSetting('mastery_check_pass', 0.8),
        checkSize: masteryCheckSize(getSetting),
        decayDays: parseInt(getSetting('decay_days', '14'), 10) || 14,
    };
}

const setSettingValue = writeSetting;

export { getGateConfig, getSetting, setSettingValue };
