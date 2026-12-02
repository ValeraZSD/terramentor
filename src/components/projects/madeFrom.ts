// Where a course made from a link, a file or a title came from, read from its
// `made_from` (server/shortCourses.js writes it), for the cards that name it:
// the Active card (ProjectCard) and the Finished / Archived card (RecordCard).
import { File, FileText, Globe, PenLine, SquarePlay } from 'lucide-react';
import type { Project } from '../../types';

export const SOURCE_ICON = { video: SquarePlay, page: Globe, pdf: FileText, file: File, topic: PenLine } as const;

export interface MadeFrom {
    kind?: keyof typeof SOURCE_ICON;
    host?: string;
    file?: string;
    url?: string;
    title?: string;
    /** Made from several sources: how many in all. */
    sources?: number;
}

export function madeFrom(p: Pick<Project, 'made_from'>): MadeFrom | null {
    if (!p.made_from) return null;
    try {
        const v = JSON.parse(p.made_from) as unknown;
        return v && typeof v === 'object' ? v as MadeFrom : null;
    } catch { return null; }
}

/**
 * The source as the learner would recognise it (a site, a file name, a
 * title), its icon, how many more sources there were, and the link to open;
 * null for a course written from its title alone, or made from nothing.
 */
export function sourceOf(p: Pick<Project, 'made_from'>) {
    const from = madeFrom(p);
    if (!from || from.kind === 'topic') return null;
    const name = from.host || from.file || from.title || '';
    if (!name) return null;
    const url = typeof from.url === 'string' && /^https?:\/\//i.test(from.url) ? from.url : null;
    return {
        name,
        Icon: SOURCE_ICON[from.kind ?? 'file'] ?? File,
        more: Number.isInteger(from.sources) && (from.sources as number) > 1 ? (from.sources as number) - 1 : 0,
        url,
    };
}
