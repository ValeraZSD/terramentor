/**
 * The parts of a course's files with a box each, file by file and foldable:
 * where the parts of a finished course are changed (CourseParts.tsx) and where
 * a course being made asks for them (PartsQuestion.tsx).
 */
import type { Dispatch, SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronRight } from 'lucide-react';
import Checkbox from '../Checkbox';
import { IconButton } from '../ui/Button';
import { num } from '../../utils/numberFormat';
import { scrollIntoViewWithin } from '../../utils/scrollWithin';
import type { Files } from './unsureParts';
import type { CoursePart } from '../../types';

/** The rows of one file that show: a row is hidden while any row above it is folded. */
function shown(parts: CoursePart[], file: number, open: Set<string>) {
    const out: { part: CoursePart; key: string; folds: boolean }[] = [];
    let folded: number | null = null;
    parts.forEach((part, i) => {
        if (folded != null && part.depth > folded) return;
        folded = null;
        const key = `${file}:${i}`;
        const folds = (parts[i + 1]?.depth ?? -1) > part.depth;
        out.push({ part, key, folds });
        if (folds && !open.has(key)) folded = part.depth;
    });
    return out;
}

/** The rows that start open: those that hold both ticked and unticked parts. */
export function startOpen(files: Files, picked: string[]) {
    const on = new Set(picked);
    return new Set(files.flatMap(f => f.parts.map((p, i) => {
        const mixed = p.units.some(u => on.has(u)) && p.units.some(u => !on.has(u));
        return mixed ? `${f.documentId}:${i}` : '';
    })).filter(Boolean));
}

/** `picked` with these units in it or out of it. */
export const ticked = (picked: Set<string>, units: string[], on: boolean) => {
    const next = new Set(picked);
    for (const u of units) if (on) next.add(u); else next.delete(u);
    return next;
};
export const samePicked = (picked: Set<string>, before: string[]) => picked.size === before.length && before.every(u => picked.has(u));

/** The rows an opened part just showed come into view, with the part itself above them. */
function showRows(row: HTMLElement | null, depth: number) {
    requestAnimationFrame(() => {
        let end = row;
        while (end?.nextElementSibling instanceof HTMLElement && Number(end.nextElementSibling.dataset.depth) > depth) end = end.nextElementSibling;
        const boundary = row?.closest<HTMLElement>('[role="dialog"]') ?? null;
        for (const el of [end, row]) scrollIntoViewWithin(el, { boundary });
    });
}

/** One box and its title: a part, or a whole file (`whole`) over its parts. */
function PartRow({ part, picked, disabled, onTick, pages, note, whole = false }: {
    part: Pick<CoursePart, 'title' | 'units'>; picked: Set<string>; disabled: boolean; onTick: (units: string[], on: boolean) => void; pages?: string; note?: string; whole?: boolean;
}) {
    const on = part.units.filter(u => picked.has(u)).length;
    return (
        <label className={`flex min-w-0 flex-1 items-start gap-3 py-1.5 touch:py-2.5 ${disabled ? '' : 'cursor-pointer'}`}>
            <Checkbox className="mt-0.5" checked={on === part.units.length} indeterminate={on > 0 && on < part.units.length}
                disabled={disabled} onChange={v => onTick(part.units, v)} />
            <span className={`min-w-0 flex-1 text-body text-primary ${whole ? 'font-medium' : ''}`}>
                <bdi className="break-words">{part.title}</bdi>
                {pages && <span className="ms-2 whitespace-nowrap text-caption text-muted">{pages}</span>}
                {note && <span className="block break-words text-help text-muted">{note}</span>}
            </span>
        </label>
    );
}

/** `heading` stands over the rows instead of a file's box. `note` is a part's second line; `opened` says its own parts stand under it. */
export default function PartsList({ files, heading, picked, setPicked, open, setOpen, disabled, note }: {
    files: Files; heading?: string; picked: Set<string>; setPicked: Dispatch<SetStateAction<Set<string>>>;
    open: Set<string>; setOpen: Dispatch<SetStateAction<Set<string>>>; disabled: boolean;
    note?: (part: CoursePart, opened: boolean) => string | undefined;
}) {
    const { t } = useTranslation();
    const tick = (units: string[], on: boolean) => setPicked(prev => ticked(prev, units, on));
    const pages = (p: CoursePart) => (p.from == null ? '' : p.to != null && p.to !== p.from
        ? t("pp. {{from}}–{{to}}", { from: num(p.from), to: num(p.to) })
        : t("p. {{page}}", { page: num(p.from) }));
    return files.map(file => (
        <section key={file.documentId} role="group" aria-label={heading ?? file.title}>
            {heading ? <h3 className="text-body font-medium text-primary">{heading}</h3> : <PartRow part={{ title: file.title, units: file.parts.flatMap(p => p.units) }} picked={picked} disabled={disabled} onTick={tick} whole />}
            <ul className="mt-1 border-t border-line pt-1">
                {(file.rows || file.parts.length > 1) && shown(file.parts, file.documentId, open).map(({ part, key, folds }) => (
                    <li key={key} data-depth={part.depth} aria-level={part.depth + 1} className="flex items-start gap-1" style={{ paddingInlineStart: `${part.depth * 1.5}rem` }}>
                        <PartRow part={part} picked={picked} disabled={disabled} onTick={tick} pages={pages(part)} note={note?.(part, folds && open.has(key))} />
                        {folds && <IconButton size="sm" label={t("Parts of {{name}}", { name: part.title })} aria-expanded={open.has(key)}
                            tooltip={false} className="mt-px touch:mt-0" icon={open.has(key) ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                            onClick={e => {
                                if (!open.has(key)) showRows(e.currentTarget.closest('li'), part.depth);
                                setOpen(prev => { const next = new Set(prev); if (!next.delete(key)) next.add(key); return next; });
                            }} />}
                    </li>
                ))}
            </ul>
        </section>
    ));
}
