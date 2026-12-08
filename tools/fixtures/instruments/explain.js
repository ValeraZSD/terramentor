// Test fixture (never shipped): a short written explanation, graded by rubric.
// Correct by construction; the mutants in mutants.mjs break it.

const OBJECTS = {
    plain: ['a kettle', 'a bicycle pump', 'a desk lamp', 'a padlock'],
    technical: ['a heat pump', 'a smoke detector', 'a bicycle gear hub', 'a thermostat'],
};
const READERS = ['a ten-year-old', 'a visitor who has never seen one', 'a new colleague'];

export function brief(knobs, rng) {
    const object = rng.pick(OBJECTS[knobs.level]);
    const reader = rng.pick(READERS);
    return {
        task: `Explain how ${object} works to ${reader}.`,
        constraints: ['At most 120 words.', 'Explain any technical word you use.'],
    };
}
