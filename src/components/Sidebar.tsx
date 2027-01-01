import { useRef, useCallback, useEffect, useState, useMemo } from 'react';
import { FOCUS_RING } from './ui/vocabulary';
import {
    DndContext, DragEndEvent, DragStartEvent, DragMoveEvent, DragOverEvent, DragOverlay,
    closestCenter, PointerSensor, TouchSensor, useSensor, useSensors, MeasuringStrategy,
} from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useStore } from '../store';
import { getVisibleNodes, todayStr, isLeafNode, isReadyToProve } from '../utils/tree';
import { drawnAsRow, outlineShape, type OutlineShape } from '../utils/outlineShape';
import { hexToRgba } from '../utils/color';
import {
    FlatItem, flattenVisible, removeDescendants, getProjection, getDropPosition, illegalParent,
    ownPress, TREE_INDENT_REM,
} from '../utils/treeDnd';
import { useRootFontSize } from '../hooks/useRootFontSize';
import { useScrollToSelected } from '../hooks/useScrollToSelected';
import { useDropFlash } from '../hooks/useDropFlash';
import { useDragA11y, useDragKeyboard, nodeTitle, keyBelongsToDrag } from '../hooks/useDragA11y';
import { endDropFlash, flashAfterDrop } from '../utils/dropFlash';
import { moveChangesPlace } from '../utils/dragOrder';
import { useCanHover } from '../utils/platform';
import { fromInlineStart, inlineArrow, inlineDelta } from '../utils/direction';
import { scrollIntoViewWithin } from '../utils/scrollWithin';
import { ChevronRight, ChevronDown, Circle, CircleDot, CheckCircle, FileText, ChevronsUpDown, GripVertical, FolderOpen, AlertTriangle, MinusCircle, CornerDownRight, ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import HeadStartMark from './HeadStartMark';
import { IconButton } from './ui/Button';
import { percent } from '../utils/percent';


interface SidebarRowProps {
    item: FlatItem;
    projectColor: string;
    /** How the Outline draws the course's top level (`outlineShape`): a top row it draws as a topic is one here too. */
    shape: OutlineShape;
    isActive: boolean;
    /** Non-null only for the row being dragged: the live projected nesting depth. */
    projectedDepth: number | null;
    /** True when the dragged row would nest inside THIS row (highlight it). */
    isDropParent?: boolean;
    /** On the dragged row only: title of the row it will nest inside, or null for top level. */
    dropParentTitle?: string | null;
}

function SidebarRow({ item, projectColor, shape, isActive, projectedDepth, isDropParent, dropParentTitle }: SidebarRowProps) {
    const { t } = useTranslation();
    const { node, depth } = item;
    const expanded = useStore(s => s.expanded);
    const toggleExpanded = useStore(s => s.toggleExpanded);
    // Nodes nothing is teaching are never hand-marked complete — they are proven
    // by their cards maturing — so the leaf-status percentage that describes a
    // taught topic reads a permanent, meaningless "0%" beside every row. The
    // card panel carries the numbers that ARE true of them. The test is what
    // the project is doing, not where it came from, so a deck whose topics are
    // being taught shows its progress.
    const untaught = useStore(s => {
        const p = s.projects.find(x => x.id === s.currentProjectId);
        return !!p && p.teaches === false;
    });
    const selectedNodeId = useStore(s => s.selectedNodeId);
    const selectNode = useStore(s => s.selectNode);

    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
        id: node.id,
    });

    const style = {
        transform: CSS.Translate.toString(transform),
        transition,
    };
    const flash = useDropFlash(`node:${node.id}`);

    // While dragged, this row IS the snap-in-place placeholder: shown exactly
    // where, and at the nesting depth, it will land. `style` carries the
    // sortable's VERTICAL snap transform so it moves to the target slot as you
    // drag. That's the sorting displacement (not a pointer-follow) only because
    // an invisible DragOverlay is mounted; without one dnd-kit would make this
    // node chase the cursor and stretch the container. It is the row's own
    // markup, ringed and badged, drawn as it will be at the projected depth (a
    // topic taken to the top shows the course folder): a separate ghost drew
    // the title 46 px left of where it lands. With no projection (the pointer
    // off the list) it stands at its own depth with no badge, still ringed.
    const held = isActive;
    const shownDepth = held ? projectedDepth ?? depth : depth;

    const isExpanded = expanded[node.id] !== false;
    // `hasChildren` drives the expand chevron — notes are children worth
    // unfolding. Leafness (the status icon) ignores them: a topic
    // whose only children are notes is still the thing you prove.
    const hasChildren = node.children.length > 0;
    const isLeaf = isLeafNode(node);
    const isSelected = selectedNodeId === node.id;
    // A top row is a phase, drawn with the course badge, tint and percentage,
    // unless the Outline draws it as a topic (a course with no phases, or a
    // loose topic between phases): then it is a topic like any other.
    const isRoot = shownDepth === 0 && !drawnAsRow(node, shape);
    const isNote = !!node.is_note;

    const today = todayStr();
    const effectiveNodeStatus = node.effectiveStatus || (node.progress?.percentage === 100 ? 'completed' : node.progress?.percentage ? 'in_progress' : node.status);
    const isOverdue = !isNote &&
        !!node.scheduled_end &&
        node.scheduled_end < today &&
        effectiveNodeStatus !== 'completed' &&
        effectiveNodeStatus !== 'skipped';
    // Late and already known: no red, a shield that says what is left — the
    // proof (`isReadyToProve`). Still behind schedule wherever that is counted.
    const readyToProve = isLeaf && !isNote
        && isReadyToProve({ status: effectiveNodeStatus, scheduled_end: node.scheduled_end, provable: node.provable }, today);
    const showOverdue = isOverdue && !readyToProve;

    const getStatusIcon = () => {
        if (isNote) return <FileText className="w-4 h-4 text-slate-500 dark:text-slate-400" />;
        if (readyToProve) return <ShieldCheck className="w-4 h-4 text-accent-fg" role="img" aria-label={t("Ready to prove")} />;
        if (showOverdue) return <AlertTriangle className="w-4 h-4 text-red-500" />;
        if (!isLeaf) return null;
        switch (effectiveNodeStatus) {
            case 'completed': return <CheckCircle className="w-4 h-4 text-green-500" />;
            case 'skipped': return <MinusCircle className="w-4 h-4 text-slate-500 dark:text-slate-400" />;
            case 'in_progress': return <CircleDot className="w-4 h-4 text-blue-500" />;
            default: return <Circle className="w-4 h-4 text-slate-400 dark:text-slate-500" />;
        }
    };

    const getStatusColor = () => {
        if (isNote) return 'text-slate-500 dark:text-slate-400';
        if (showOverdue) return 'text-red-500 dark:text-red-400';
        const progress = node.progress?.percentage || 0;
        if (progress === 100) return 'text-green-600 dark:text-green-400';
        if (progress > 0) return 'text-blue-600 dark:text-blue-400';
        return 'text-slate-500 dark:text-slate-400';
    };

    // The whole row is what a pointer drags (`rowDrag`): a mouse once it has
    // moved 5px, a finger after the press-and-hold. A touch's own pointer
    // events are left to the touch sensor, or a swipe would scroll into a
    // drag. The grip stays for a keyboard and shows only while focused: a
    // grip in every row, 44px with the larger setting, took width from every
    // title (hidden under a mouse, it still held its slot).
    const canHover = useCanHover();
    const rowDrag = {
        onPointerDown: ownPress((e: React.PointerEvent) => {
            if (e.pointerType !== 'touch') (listeners?.onPointerDown as React.PointerEventHandler | undefined)?.(e);
        }),
        onTouchStart: ownPress(listeners?.onTouchStart as React.TouchEventHandler | undefined),
    };
    const handle = (
        <button data-drag-handle
            {...attributes}
            {...listeners}
            onClick={e => e.stopPropagation()}
            aria-label={t("Drag to reorder")}
            className={`shrink-0 cursor-grab active:cursor-grabbing touch-none sr-only focus-visible:not-sr-only focus-visible:p-0.5 ${held ? 'text-accent' : 'text-slate-500 dark:text-slate-400'}`}
        >
            <GripVertical className="w-3 h-3" />
        </button>
    );

    const rootBg = isRoot && !held
        ? { backgroundColor: isSelected ? hexToRgba(projectColor, 0.3) : hexToRgba(projectColor, 0.15) }
        : {};

    return (
        <div ref={setNodeRef} style={{ ...style, opacity: isDragging && !held ? 0.4 : 1 }}>
            <div
                data-node-id={node.id}
                data-sidebar-row
                data-depth={shownDepth}
                // A click target for the pointer, not a control: as a button
                // role holding the drag and expand buttons it was buttons inside
                // a button. The title below is the control.
                onClick={() => selectNode(node.id)}
                {...rowDrag}
                // `relative`: the drag handle is `sr-only` (absolute) until
                // focused; placed against this row it stays inside the list's
                // scroller, never at the page's foot.
                className={`relative flex items-center gap-1 px-2 py-1.5 rounded-lg mx-1 group ${canHover ? '' : 'select-none [-webkit-touch-callout:none]'} ${flash?.className ?? ''} ${isRoot ? 'font-medium' : ''} ${held
                    ? 'drag-ring bg-accent/10'
                    : `cursor-pointer transition-colors ${isDropParent ? 'drop-target -outline-offset-2 bg-accent/10' : ''} ${isSelected && !isRoot && !isDropParent ? 'bg-accent/20' : ''} ${!isRoot && !isSelected && !isDropParent ? 'hover:bg-slate-100 dark:hover:bg-slate-800' : ''
                    } ${showOverdue && !isSelected && !isDropParent ? 'bg-red-50/50 dark:bg-red-900/5' : ''}`}`}
                style={{
                    // Capped (`--row-tree-reserve`), so a deep row keeps its title.
                    paddingInlineStart: `calc(min(${shownDepth} * var(--row-indent-tree), max(0px, 100% - var(--row-tree-reserve))) + 0.5rem)`,
                    ...rootBg,
                    ...flash?.style,
                }}
            >
                {/* One column before the title: the fold chevron on a row with
                    rows under it, the topic's own status mark on one without.
                    Each level is indented by that column and its gap, so a
                    row's column sits under the title of the row it belongs to. */}
                {hasChildren ? (
                    <button data-row-fold
                        onClick={(e) => { e.stopPropagation(); toggleExpanded(node.id); }}
                        aria-label={t("Topics under {{title}}", { title: node.title })}
                        aria-expanded={isExpanded}
                        className="p-0.5 hover:bg-slate-200 dark:hover:bg-slate-600 rounded shrink-0"
                    >
                        {isExpanded
                            ? <ChevronDown data-row-chevron className="w-4 h-4 text-slate-500 dark:text-slate-400" />
                            : <ChevronRight data-row-chevron className="w-4 h-4 text-slate-500 dark:text-slate-400" />
                        }
                    </button>
                ) : (
                    <span data-fold-spacer className="w-5 shrink-0 flex items-center justify-center">
                        {!isRoot && !untaught && <span data-row-status aria-hidden="true">{getStatusIcon()}</span>}
                    </span>
                )}

                {isRoot && (
                    <div
                        data-course-badge
                        className="w-5 h-5 rounded flex items-center justify-center shrink-0"
                        style={{ backgroundColor: projectColor }}
                    >
                        <FolderOpen className="w-3 h-3 text-white" />
                    </div>
                )}

                <button data-row="title"
                    type="button"
                    onClick={(e) => { e.stopPropagation(); selectNode(node.id); }}
                    data-row-title
                    aria-current={isSelected ? 'true' : undefined}
                    className={`flex min-w-0 flex-1 items-center gap-1 px-1 text-start rounded ${FOCUS_RING}`}
                >
                    <span data-larger-wraps dir="auto" className={`truncate text-sm ${isSelected || held ? 'font-medium' : ''} ${held ? 'text-accent-fg' : isRoot ? 'text-slate-900 dark:text-white' : showOverdue ? 'text-red-700 dark:text-red-100' : 'text-slate-700 dark:text-slate-300'
                        }`}>
                        {node.title}
                    </span>

                    {showOverdue && isRoot && (
                        // The mark a topic's row has for it, with its word: a bare red dot named nothing.
                        <span className="shrink-0 ms-1" title={t("Overdue")}><AlertTriangle className="w-4 h-4 text-red-500" role="img" aria-label={t("Overdue")} /></span>
                    )}
                </button>
                {/* What a row with rows under it has done, at the row's end, the
                    chapter's and a topic's in one column. A topic with notes
                    under it shows its percentage, but a ready one shows the
                    shield: the notes are its material, not parts of it to
                    finish. Hidden from the title's name, so a voice user does
                    not have to say the percentage; outside the title button, so
                    in high contrast its frame holds the title alone. */}
                {(isRoot ? !isNote : hasChildren) && !untaught && (
                    <span data-row-progress className="shrink-0 ms-1" aria-hidden="true">
                        {isRoot ? (
                            // The chapter row is tinted with the course colour,
                            // where the status greys fall under 4.5:1.
                            <span className="text-xs font-medium text-slate-700 dark:text-slate-200">
                                {percent(node.progress?.percentage || 0)}
                            </span>
                        ) : !node.is_note && !readyToProve ? (
                            <span className={`text-xs font-medium ${getStatusColor()}`}>
                                {percent(node.progress?.percentage || 0)}
                            </span>
                        ) : (
                            getStatusIcon()
                        )}
                    </span>
                )}
                {isLeaf && !isNote && <HeadStartMark node={{ head_start: node.head_start, status: effectiveNodeStatus }} />}
                {/* -my-0.5: the badge may overhang its padding, never make the row taller than it lands */}
                {held && projectedDepth !== null && (
                    <span className="shrink-0 -my-0.5 text-2xs font-medium text-white bg-accent px-1.5 py-0.5 rounded-full whitespace-nowrap shadow-sm flex items-center gap-1 max-w-[40%]">
                        {dropParentTitle ? (
                            <>
                                <CornerDownRight className="w-3 h-3 shrink-0" />
                                <span className="truncate">{t("Inside {{dropParentTitle}}", { dropParentTitle })}</span>
                            </>
                        ) : (
                            t("Top level")
                        )}
                    </span>
                )}
                {handle}
            </div>
        </div>
    );
}

/**
 * `width` is the width it is drawn at (the stored one, or less when the row
 * has no room for it: utils/workspaceFit); `maxWidth` the widest a drag may
 * make it while the columns beside it keep their minimums.
 */
export default function Sidebar({ isDrawer = false, width, maxWidth }: { isDrawer?: boolean; width?: number; maxWidth?: number }) {
    const { t } = useTranslation();
    const tree = useStore(s => s.tree);
    const expanded = useStore(s => s.expanded);
    const selectedNodeId = useStore(s => s.selectedNodeId);
    const focusedNodeId = useStore(s => s.focusedNodeId);
    const selectNode = useStore(s => s.selectNode);
    const setFocusedNode = useStore(s => s.setFocusedNode);
    const setExpanded = useStore(s => s.setExpanded);
    const openForNow = useStore(s => s.openForNow);
    const toggleAllExpanded = useStore(s => s.toggleAllExpanded);
    const sidebarWidth = useStore(s => s.sidebarWidth);
    const setSidebarWidth = useStore(s => s.setSidebarWidth);
    const maxWidthRef = useRef(maxWidth);
    maxWidthRef.current = maxWidth;
    const moveNode = useStore(s => s.moveNode);
    const projects = useStore(s => s.projects);
    const currentProjectId = useStore(s => s.currentProjectId);

    const sidebarRef = useRef<HTMLDivElement>(null);
    const resizing = useRef(false);
    const [activeId, setActiveId] = useState<number | null>(null);
    // Read by the tree's key listener, which is not re-registered per drag.
    const dragging = useRef(false);
    dragging.current = activeId != null;
    const [overId, setOverId] = useState<number | null>(null);
    const [dragOffsetX, setDragOffsetX] = useState(0);

    const project = projects.find(p => p.id === currentProjectId);
    const projectColor = project?.color || '#8B5CF6';
    const shape = useMemo(() => outlineShape(tree, project), [tree, project]);

    // Keep the sidebar scrolled to whatever node is selected (from any view).
    useScrollToSelected(selectedNodeId, sidebarRef);

    const sensors = useSensors(
        useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
        // Touch: press-and-hold so a normal swipe scrolls and only a deliberate
        // long-press starts a reorder.
        useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 8 } }),
        useDragKeyboard(),
    );
    const dragA11y = useDragA11y(nodeTitle);

    // Flattened, currently-visible rows. During a drag we drop the active node's
    // own subtree so it can never be nested inside itself (and doesn't shift).
    const allFlatItems = useMemo(() => flattenVisible(tree, expanded, null, 0, []), [tree, expanded]);
    const flatItems = useMemo(() => {
        if (activeId == null) return allFlatItems;
        return removeDescendants(allFlatItems, activeId);
    }, [allFlatItems, activeId]);
    const flatIds = useMemo(() => flatItems.map(i => i.id), [flatItems]);

    // A level is the drawn indent at the current text size, so a row lands
    // under the pointer.
    const indentPx = TREE_INDENT_REM * useRootFontSize();
    const projection = useMemo(() => {
        if (activeId == null || overId == null) return null;
        return getProjection(flatItems, activeId, overId, dragOffsetX, null, indentPx);
    }, [flatItems, activeId, overId, dragOffsetX, indentPx]);

    // The row the dragged node would nest INSIDE (depth > 0). At depth 0 it lands
    // at the top level (its own project root), so there's no parent row to mark.
    const dropParentId = projection && projection.depth > 0 ? projection.parentId : null;
    const dropParentTitle = dropParentId != null
        ? (allFlatItems.find(i => i.id === dropParentId)?.node.title ?? null)
        : null;

    const resetDrag = () => {
        setActiveId(null);
        setOverId(null);
        setDragOffsetX(0);
    };

    const handleDragStart = (event: DragStartEvent) => {
        const id = event.active.id as number;
        setActiveId(id);
        endDropFlash(`node:${id}`);
        setOverId(id);
        setDragOffsetX(0);
    };

    const handleDragMove = (event: DragMoveEvent) => {
        setDragOffsetX(inlineDelta(event.delta.x));
        if (event.over) setOverId(event.over.id as number);
    };

    const handleDragOver = (event: DragOverEvent) => {
        if (event.over) setOverId(event.over.id as number);
    };

    const handleDragEnd = async (event: DragEndEvent) => {
        const currentActiveId = activeId;
        const currentProjection = projection;
        const { over } = event;
        resetDrag();

        if (currentActiveId == null || !over || !currentProjection) return;
        const newParentId = currentProjection.parentId;
        if (illegalParent(allFlatItems, currentActiveId, newParentId)) return;

        const overId = over.id as number;
        const position = getDropPosition(flatItems, currentActiveId, overId, currentProjection);
        if (moveChangesPlace(useStore.getState().nodes, currentActiveId, newParentId, position)) {
            flashAfterDrop(`node:${currentActiveId}`);
        }
        // Open the target before the write, so the row lands in sight. For
        // this visit only: the move is the choice, not the open.
        if (newParentId != null) openForNow(newParentId, currentActiveId);
        await moveNode(currentActiveId, newParentId, position);
    };

    const handleDragCancel = () => resetDrag();

    const handleMouseDown = useCallback((e: React.MouseEvent) => {
        e.preventDefault();
        resizing.current = true;
        document.body.style.cursor = 'col-resize';
        document.body.style.userSelect = 'none';
    }, []);

    useEffect(() => {
        const handleMouseMove = (e: MouseEvent) => {
            if (!resizing.current) return;
            const most = maxWidthRef.current;
            const wanted = Math.round(fromInlineStart(e.clientX));
            setSidebarWidth(most != null && most > 0 ? Math.min(wanted, Math.floor(most)) : wanted);
        };

        const handleMouseUp = () => {
            resizing.current = false;
            document.body.style.cursor = '';
            document.body.style.userSelect = '';
        };

        document.addEventListener('mousemove', handleMouseMove);
        document.addEventListener('mouseup', handleMouseUp);

        return () => {
            document.removeEventListener('mousemove', handleMouseMove);
            document.removeEventListener('mouseup', handleMouseUp);
        };
    }, [setSidebarWidth]);

    useEffect(() => {
        // The cursor IS keyboard focus: a move focuses that row's title, so the
        // focus ring shows where Enter will land. A cursor kept only in the store
        // was drawn nowhere.
        const focusRow = (id: number) => {
            setFocusedNode(id);
            const title = sidebarRef.current?.querySelector<HTMLElement>(`[data-node-id="${id}"] [data-row-title]`);
            if (title) {
                title.focus({ preventScroll: true });
                scrollIntoViewWithin(title, { boundary: sidebarRef.current, block: 'nearest' });
            }
        };
        const handleKeyDown = (e: KeyboardEvent) => {
            // Only from inside the tree. Answering while focus is on the page
            // body would make ↓ then Enter after a click anywhere open a topic
            // nobody saw being chosen.
            if (!sidebarRef.current?.contains(document.activeElement)) return;
            // During a keyboard drag (useDragKeyboard) every key is the drag's:
            // moving the cursor or folding a node under it would end the drag
            // somewhere else, and Escape there cancels the drag, not the
            // selection. On a resting handle only Space and Enter (they pick it
            // up); its arrows still move through the tree.
            const onHandle = !!(document.activeElement as HTMLElement | null)?.closest('[data-drag-handle]');
            if (keyBelongsToDrag(e.key, onHandle, dragging.current)) return;

            const visibleNodes = getVisibleNodes(tree, expanded);
            if (visibleNodes.length === 0) return;

            // The row holding focus is where the cursor is; the stored one is the
            // fallback when the tree's own box has focus.
            const rowEl = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-node-id]');
            const cursorId = rowEl ? Number(rowEl.dataset.nodeId) : focusedNodeId;
            const currentIndex = cursorId
                ? visibleNodes.findIndex(n => n.id === cursorId)
                : -1;

            // Right opens a row and Left closes it in left to right; in right
            // to left the tree hangs from the right, so the keys swap.
            switch (inlineArrow(e.key)) {
                case 'ArrowDown':
                    e.preventDefault();
                    if (currentIndex < visibleNodes.length - 1) {
                        focusRow(visibleNodes[currentIndex + 1].id);
                    }
                    break;

                case 'ArrowUp':
                    e.preventDefault();
                    if (currentIndex > 0) {
                        focusRow(visibleNodes[currentIndex - 1].id);
                    }
                    break;

                case 'ArrowRight':
                    e.preventDefault();
                    if (cursorId) {
                        const n = visibleNodes.find(n => n.id === cursorId);
                        if (n && n.children.length > 0 && expanded[n.id] === false) {
                            setExpanded(n.id, true);
                        }
                    }
                    break;

                case 'ArrowLeft':
                    e.preventDefault();
                    if (cursorId) {
                        const n = visibleNodes.find(n => n.id === cursorId);
                        if (n) {
                            if (expanded[n.id] !== false && n.children.length > 0) {
                                setExpanded(n.id, false);
                            } else if (n.parent_id) {
                                focusRow(n.parent_id);
                            }
                        }
                    }
                    break;

                case 'Enter':
                    // A focused control answers its own Enter: a row's title is a
                    // button that selects that row, and cancelling it here left
                    // Enter selecting only the arrow keys' cursor, or nothing.
                    if ((document.activeElement as HTMLElement | null)?.closest('button, a[href], input, textarea, select')) break;
                    e.preventDefault();
                    if (cursorId) {
                        selectNode(cursorId);
                    }
                    break;

                case 'Escape':
                    e.preventDefault();
                    selectNode(null);
                    setFocusedNode(null);
                    break;
            }
        };

        document.addEventListener('keydown', handleKeyDown);
        return () => document.removeEventListener('keydown', handleKeyDown);
    }, [tree, expanded, focusedNodeId, selectNode, setFocusedNode, setExpanded]);

    return (
        <div
            ref={sidebarRef}
            data-course-sidebar={isDrawer ? undefined : ''}
            className={`bg-white dark:bg-slate-800 border-e border-slate-200 dark:border-slate-700 flex flex-col relative ${isDrawer ? 'w-full h-full' : 'shrink-0'}`}
            style={isDrawer ? undefined : { width: width ?? sidebarWidth }}
            tabIndex={0}
        >
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-700 flex items-center justify-between shrink-0">
                <h2 className="font-semibold text-slate-800 dark:text-white text-sm">{t("Navigation")}</h2>
                <IconButton size="sm" onClick={toggleAllExpanded} label={t("Toggle all")} icon={<ChevronsUpDown className="w-4 h-4" />} className="-my-1.5 -me-1.5" />
            </div>

            <div className="flex-1 overflow-auto py-2" data-sidebar-node-list>
                <DndContext
                    sensors={sensors}
                    accessibility={dragA11y}
                    collisionDetection={closestCenter}
                    onDragStart={handleDragStart}
                    onDragMove={handleDragMove}
                    onDragOver={handleDragOver}
                    onDragEnd={handleDragEnd}
                    onDragCancel={handleDragCancel}
                    measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
                >
                    <SortableContext items={flatIds} strategy={verticalListSortingStrategy}>
                        {flatItems.map(item => (
                            <SidebarRow
                                key={item.id}
                                item={item}
                                projectColor={projectColor}
                                shape={shape}
                                isActive={activeId === item.id}
                                projectedDepth={activeId === item.id && projection ? projection.depth : null}
                                isDropParent={dropParentId != null && item.id === dropParentId}
                                dropParentTitle={activeId === item.id ? dropParentTitle : null}
                            />
                        ))}
                    </SortableContext>
                    {/* Invisible overlay: keeps dnd-kit in "sorting" mode so the
                        in-list placeholder snaps vertically instead of chasing the
                        cursor. The placeholder is the only visible drag feedback. */}
                    <DragOverlay dropAnimation={null}>
                        {activeId != null ? <div className="h-7 opacity-0 pointer-events-none" /> : null}
                    </DragOverlay>
                </DndContext>
            </div>

            {!isDrawer && (
                <div
                    className="absolute top-0 end-0 w-1 h-full cursor-col-resize hover:bg-accent transition-colors"
                    onMouseDown={handleMouseDown}
                />
            )}
        </div>
    );
}
