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
 * A press while an import runs joins it (React disables the button in a
 * microtask, so two clicks in one task both reach here). A press after one
 * worked imports nothing while that course is still in the library: the
 * feed's reload takes the card away and may bring a new one back, with no
 * memory of the first. Once it is deleted, a press adds it again. One that
 * failed may be tried again. The course is known by the id the import gave
 * it, not the file's uuid: the import gives a copy a new uuid when the
 * file's one is taken.
 */
let running: Promise<void> | null = null;
let importedId: number | null = null;

export function addSampleCourse() {
    running ??= importSample().finally(() => { running = null; });
    return running;
}

async function importSample() {
    if (importedId != null) {
        const id = importedId;
        if ((await api.getProjects()).some(p => p.id === id)) return;
    }
    const { default: course } = await import('./how-memory-works.json');
    importedId = (await api.importProject(course as unknown as ExportData)).id;
}
