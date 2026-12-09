import { api } from '../api';
import type { ExportData } from '../types';

/**
 * Adds the sample course: four short topics on how memory works, each with a
 * reading, questions the app grades itself and flashcards, so a library with
 * no model has something to study end to end (Today's Start here card,
 * `offersSampleCourse`). It is an ordinary course file through the ordinary
 * import, loaded only when asked for. Written in English; the card says so in
 * any other interface language. `tools/sample-course-gates.mjs` studies it
 * end to end with no model.
 *
 * A press while an import is running joins it rather than starting another:
 * React disables the button in a microtask, so two clicks in one task both
 * reach here, and each would import the course. One that failed may be
 * tried again.
 */
let running: ReturnType<typeof importSample> | null = null;

export function addSampleCourse() {
    running ??= importSample().finally(() => { running = null; });
    return running;
}

async function importSample() {
    const { default: course } = await import('./how-memory-works.json');
    return api.importProject(course as unknown as ExportData);
}
