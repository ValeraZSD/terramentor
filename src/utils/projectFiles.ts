import { api } from '../api';
import type { CourseUpdatePreview, ImportResult } from '../types';
import { serverText } from './serverText';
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

/** Save a blob under a name. The object URL is revoked late: the browser reads
 *  the blob after the click, and a synchronous revoke cancels a large download
 *  with no error anywhere. */
export function downloadBlob(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** The file name a JSON export is saved under: Latin-only slugs made every
 *  Russian or Japanese course save as `______`, so letters of any script stay. */
function jsonFileName(projectName: string): string {
    const slug = projectName.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '') || 'project';
    return `${slug}-${todayStr()}.json`;
}

/** Export one project in the chosen format and hand it to the browser. */
export async function exportProjectToFile(projectId: number, c: ExportChoices): Promise<{ filename: string }> {
    if (c.format === 'studyvault') {
        const { blob, filename } = await api.exportBundle(projectId, c);
        downloadBlob(blob, filename);
        return { filename };
    }
    const data = await api.exportProject(projectId, c);
    const filename = jsonFileName(data.project.name);
    downloadBlob(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), filename);
    return { filename };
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
 * What the importer has to say about a file it took, one line each: what it
 * changed on the way in, and the courses of a library whose files did not fit,
 * in the learner's language.
 */
export function importNotes(result: ImportResult): string[] {
    const noRoom = (result.failed ?? []).filter(f => f.reason === 'no_room').map(f => `"${f.name}": ${serverText(f)}`);
    return [...(result.warnings ?? []), ...noRoom];
}

/** Import a `.studyvault` (a course or a whole library) or a `.json` file
 *  through the matching server door. Always makes NEW projects. */
export async function importProjectFile(file: File): Promise<ImportResult> {
    if (/\.studyvault$/i.test(file.name)) return api.importBundle(file);
    const data = JSON.parse(await file.text());
    if (!data?.project?.name || !Array.isArray(data.nodes)) throw new Error('Invalid project file format');
    return api.importProject(data);
}
