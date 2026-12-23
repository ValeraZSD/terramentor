import { api, type BundleExportOptions } from '../api';
import type { PhoneError } from '../phoneApp';
import { useStore } from '../store';
import type { CourseUpdatePreview, ImportResult } from '../types';
import { saveBlob, saveFromServer } from './openOrSave';
import { noRoomNotice } from './serverText';
import { todayStr } from './tree';

/**
 * The two file formats a project travels in, and the one place that knows how
 * each is written and read. Every screen that offers an import or an export
 * goes through here, so a door cannot quietly support only one of them.
 *
 * - `.studyvault`: the whole course in one zip. Topics, questions and cards,
 *   the pictures and audio the cards name, the files uploaded to the vault.
 * - `.json`: the structure alone. Human-readable, and it carries no bytes, so a
 *   card's media and the vault's originals stay behind.
 *
 * A whole library is a `.studyvault` too (one course per project, side by side);
 * the importer tells the two apart by what the archive holds.
 */
export type ExportFormat = 'studyvault' | 'json';

/** What the learner chose to add to the curriculum, which always ships. */
export interface ExportChoices {
    format: ExportFormat;
    /** Private notes: off unless the learner turned them on. */
    includeNotes: boolean;
    includeProgress: boolean;
    includeResources: boolean;
}

/** The `accept` of every file picker that takes a course. */
export const IMPORT_ACCEPT = '.json,.studyvault';

/** The file name a JSON export is saved under: Latin-only slugs made every
 *  Russian or Japanese course save as `______`, so letters of any script stay. */
function jsonFileName(projectName: string): string {
    const slug = projectName.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '') || 'project';
    return `${slug}-${todayStr()}.json`;
}

/** Export a course with its files and save it. False when the save was cancelled. */
export async function exportBundleToFile(projectId: number, options: BundleExportOptions): Promise<boolean> {
    const inApp = await saveFromServer(api.bundlePath(projectId, options)).catch(async (e: PhoneError) => {
        // A session that is over leads to the start screen, as from a download link (phone/PhoneGate.tsx).
        if (e.code === 'denied') await useStore.getState().recheckAuth();
        throw e;
    });
    if (inApp !== null) return inApp;
    const { blob, filename } = await api.exportBundle(projectId, options);
    return saveBlob(blob, filename);
}

/** Export one project in the chosen format and save it. False when the save was cancelled (`saveBlob`). */
export async function exportProjectToFile(projectId: number, c: ExportChoices): Promise<boolean> {
    if (c.format === 'studyvault') return exportBundleToFile(projectId, c);
    const data = await api.exportProject(projectId, c);
    return saveBlob(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), jsonFileName(data.project.name));
}

/**
 * What a course file would change in the copy of its course the library
 * already holds, or null when it holds none (or the file is not one course:
 * a whole library, an unreadable file). Every import door asks this first, so
 * a newer edition updates the course instead of making a second copy; null
 * sends the file on to the importer, which reports its own errors.
 */
export async function installedEditionOf(file: File): Promise<CourseUpdatePreview | null> {
    if (!/\.(json|studyvault|zip)$/i.test(file.name)) return null;
    try {
        const preview = await api.inspectCourseUpdate(file);
        return preview.match ? preview : null;
    } catch (e: any) {
        // A file the update door refuses (a whole library, a malformed file) is the
        // import door's to judge. A server that failed could not say whether the
        // course is installed, and importing anyway would make the duplicate this avoids.
        if (typeof e?.status === 'number' && e.status < 500) return null;
        throw e;
    }
}

/**
 * The courses of a library whose files did not fit, as a notice of its own:
 * the import went on without them, and they are named with how to make room.
 */
export function importNoRoom(result: ImportResult): ReturnType<typeof noRoomNotice> {
    const noRoom = (result.failed ?? []).filter(f => f.reason === 'no_room');
    return noRoom.length ? noRoomNotice(noRoom.map(f => ({ ...f, title: f.name }))) : undefined;
}

/** Import a `.studyvault` (a course or a whole library) or a `.json` file
 *  through the matching server door. Always makes NEW projects. */
export async function importProjectFile(file: File): Promise<ImportResult> {
    if (/\.studyvault$/i.test(file.name)) return api.importBundle(file);
    const data = JSON.parse(await file.text());
    if (!data?.project?.name || !Array.isArray(data.nodes)) throw new Error('Invalid project file format');
    return api.importProject(data);
}
