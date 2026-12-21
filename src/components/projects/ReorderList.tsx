// The Projects page's Reorder mode: the active courses as one column of rows,
// each with a handle to drag and an arrow up and down, until Done. The cards
// carry no handle of their own: a row of dots on every card was there all the
// time for something done now and then (iOS Reminders and Notes, Android's
// Google Tasks and Microsoft To Do reorder the same way, in a mode of its own).
//
// The arrows are the single-press way to move (WCAG 2.5.7); the handle is
// also a keyboard drag (Space, the arrows, Space), said aloud by `useDragA11y`.
import { useId, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { DndContext, closestCenter, type DragEndEvent, type DragStartEvent, type SensorDescriptor, type SensorOptions, type Announcements, type ScreenReaderInstructions } from '@dnd-kit/core';
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ArrowDown, ArrowUp, GripVertical } from 'lucide-react';
import type { Project } from '../../types';
import { ProjectIcon } from '../ProjectIcon';
import { IconButton } from '../ui/Button';
import { useAccentVars } from '../../hooks/useAccentVars';
import { useDropFlash } from '../../hooks/useDropFlash';
import { cx, FOCUS_RING } from '../ui/vocabulary';

export function ReorderList({ items, sensors, accessibility, onDragStart, onDragEnd, onSwap }: {
    items: Project[];
    sensors: SensorDescriptor<SensorOptions>[];
    accessibility: { announcements: Announcements; screenReaderInstructions: ScreenReaderInstructions };
    onDragStart: (event: DragStartEvent) => void;
    onDragEnd: (event: DragEndEvent) => void;
    /** Trade places with the neighbour `otherId`: the arrows' one write. */
    onSwap: (id: number, otherId: number) => void;
}) {
    const { t } = useTranslation();
    return (
        <DndContext sensors={sensors} accessibility={accessibility} collisionDetection={closestCenter} onDragStart={onDragStart} onDragEnd={onDragEnd}>
            <SortableContext items={items.map(p => p.id)} strategy={verticalListSortingStrategy}>
                <ol data-reorder-list="" aria-label={t("Course order")} className="mx-auto max-w-2xl rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 divide-y divide-slate-200 dark:divide-slate-700">
                    {items.map((project, i) => (
                        <ReorderRow
                            key={project.id}
                            project={project}
                            onUp={i > 0 ? () => onSwap(project.id, items[i - 1].id) : undefined}
                            onDown={i < items.length - 1 ? () => onSwap(project.id, items[i + 1].id) : undefined}
                        />
                    ))}
                </ol>
            </SortableContext>
        </DndContext>
    );
}

function ReorderRow({ project, onUp, onDown }: { project: Project; onUp?: () => void; onDown?: () => void }) {
    const { t } = useTranslation();
    const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: project.id });
    const accent = useAccentVars(project.color) as CSSProperties;
    const flash = useDropFlash(`project:${project.id}`);
    // Every row has the same two arrows: each is described by its row's name.
    const nameId = useId();
    const style: CSSProperties = {
        ...accent,
        ...flash?.style,
        transform: CSS.Translate.toString(transform),
        transition,
        zIndex: isDragging ? 10 : undefined,
        position: 'relative',
    };
    return (
        <li
            ref={setNodeRef}
            style={style}
            data-reorder-row={project.id}
            // Square at rest: the list's `divide-y` line is each row's top
            // border, and a rounded row bends it into two curves at every
            // seam. Only the end rows follow the list's corners. A dragged or
            // just-dropped row is rounded, so its ring traces a card's edge
            // rather than a square cut out of the list.
            className={cx('flex items-center gap-2 px-2 py-2 bg-white dark:bg-slate-800', isDragging || flash ? 'rounded-xl' : 'first:rounded-t-xl last:rounded-b-xl', isDragging && 'drag-ring shadow-lg', flash?.className)}
        >
            {/* The handle is the drag's only start, so the rest of the row
                scrolls the page under a finger (`touch-none` here alone). */}
            <button
                ref={setActivatorNodeRef}
                type="button"
                data-row="drag-handle"
                {...attributes}
                {...listeners}
                aria-label={t("Move {{name}}", { name: project.name })}
                className={cx('shrink-0 grid place-items-center w-10 h-11 rounded-lg touch-none cursor-grab active:cursor-grabbing text-slate-500 dark:text-slate-400', FOCUS_RING)}
            >
                <GripVertical className="w-5 h-5" aria-hidden="true" />
            </button>
            <span className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 text-white bg-accent" aria-hidden="true">
                <ProjectIcon icon={project.icon} className="h-4 w-4" />
            </span>
            <bdi id={nameId} className="min-w-0 flex-1 line-clamp-2 break-words font-medium leading-snug text-slate-900 dark:text-white" title={project.name}>{project.name}</bdi>
            <IconButton label={t("Move earlier")} aria-describedby={nameId} tooltip={false} disabled={!onUp} onClick={onUp} icon={<ArrowUp className="w-4 h-4" />} />
            <IconButton label={t("Move later")} aria-describedby={nameId} tooltip={false} disabled={!onDown} onClick={onDown} icon={<ArrowDown className="w-4 h-4" />} />
        </li>
    );
}
