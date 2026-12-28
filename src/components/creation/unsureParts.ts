import type { CoursePart, CourseParts } from '../../types';

/** `rows`: its parts show even when only one is here, as the others are listed elsewhere. */
export type Files = (CourseParts['files'][number] & { rows?: boolean })[];

/**
 * The parts the app is unsure of, with their own parts, and the files without
 * them: each part has one box. `within`: the file or part an unsure one is from,
 * where its title alone may not say so.
 */
export function splitUnsure(files: Files) {
    const within = new Map<CoursePart, string>();
    const unsure: CoursePart[] = [];
    const rest = files.flatMap(file => {
        const out = new Set<CoursePart>();
        file.parts.forEach((top, i) => {
            if (!top.unsure || out.has(top)) return;
            const end = file.parts.findIndex((x, j) => j > i && x.depth <= top.depth);
            const above = file.parts.slice(0, i).reverse().find(x => x.depth < top.depth);
            const from = above?.title ?? (files.length > 1 ? file.title : '');
            for (const part of file.parts.slice(i, end < 0 ? undefined : end)) {
                out.add(part);
                const row = { ...part, depth: part.depth - top.depth, title: file.parts.length > 1 ? part.title : file.title };
                unsure.push(row);
                if (part === top && from) within.set(row, from);
            }
        });
        if (!out.size) return [file];
        const taken = new Set([...out].flatMap(p => p.units));
        // Parts that start on one page share a unit; such a part keeps its row.
        const parts = file.parts.filter(p => !out.has(p)).map(p => {
            const units = p.units.filter(u => !taken.has(u));
            return units.length ? { ...p, units } : p;
        });
        return parts.length ? [{ ...file, parts, rows: true }] : [];
    });
    return { unsure, rest, within };
}
