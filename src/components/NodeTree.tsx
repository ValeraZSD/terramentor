import { useState, useEffect, useRef, useMemo } from 'react';
import { DndContext, DragEndEvent, DragStartEvent, DragMoveEvent, DragOverEvent, DragOverlay, Over, pointerWithin, closestCenter, MouseSensor, TouchSensor, useSensor, useSensors, CollisionDetection, MeasuringStrategy } from '@dnd-kit/core';
import { SortableContext } from '@dnd-kit/sortable';
import { useStore } from '../store';
import { api } from '../api';
import type { TreeNode } from '../types';
import Modal from './Modal';
import CategoryCard, { CardRowDrag } from './CategoryCard';
import { BoardHost, boardRows, boardProjection, cardOfNode, hostOver, settleRowDrop, OUTLINE_INDENT_REM } from '../utils/treeDnd';
import { useRootFontSize } from '../hooks/useRootFontSize';
import { categoryOrderAfterDrop, categoryDropSide, moveChangesPlace } from '../utils/dragOrder';
import { endDropFlash, flashAfterDrop } from '../utils/dropFlash';
import { Plus, Eye, Loader2 } from 'lucide-react';
import { useAICreationContext } from './aiCreationContext';
import { useScrollToSelected } from '../hooks/useScrollToSelected';
import { useDragA11y, useDragKeyboard, nodeTitle } from '../hooks/useDragA11y';
import { useTranslation } from 'react-i18next';
import ActionLine from './ui/ActionLine';
import { Button } from './ui/Button';
import { Field, TextInput } from './ui/Field';
import { inlineDelta } from '../utils/direction';
import { addsPhases, topLevelWords, MIXED_HEADING, PHASE_WORDS, type TopLevelWords } from '../utils/outlineWords';
import { drawnAsRow, nextTopicId, outlineRuns, outlineShape } from '../utils/outlineShape';
import TopicList, { showsStudyIcon, TopicRowCopy, type TopicDrop } from './TopicList';

/**
 * The dragged row copy's columns. A row is a subgrid of its list, so the
 * list's first and last tracks hold the row's own inline padding too; the
 * copy pads itself, so those tracks lose it again, or every cell after the
 * grip would sit a padding further along than in the row. The copy also
 * draws a 1px border the row does not have (`COPY_BORDER_PX`).
 */
const COPY_BORDER_PX = 1;
function copyColumns(template: string, row: CSSStyleDeclaration): string {
    const tracks = template.trim().split(/\s+/);
    if (tracks.length < 2 || !tracks.every(t => /^[\d.]+px$/.test(t))) return template;
    const px = tracks.map(parseFloat);
    px[0] -= (parseFloat(row.paddingInlineStart) || 0) + COPY_BORDER_PX;
    px[px.length - 1] -= (parseFloat(row.paddingInlineEnd) || 0) + COPY_BORDER_PX;
    return px.map(v => `${Math.max(0, v)}px`).join(' ');
}

export default function NodeTree() {
    const { t } = useTranslation();
    const tree = useStore(s => s.tree);
    const projects = useStore(s => s.projects);
    const loadProjects = useStore(s => s.loadProjects);
    const createNode = useStore(s => s.createNode);
    const reorderNodes = useStore(s => s.reorderNodes);
    const moveNode = useStore(s => s.moveNode);
    const openForNow = useStore(s => s.openForNow);
    const selectedNodeId = useStore(s => s.selectedNodeId);
    const currentProjectId = useStore(s => s.currentProjectId);
    const { isProjectGenerating, openGenerationModal } = useAICreationContext();

    // Scroll the selected node (a category card or a nested row) into view.
    const scrollRef = useRef<HTMLDivElement>(null);
    useScrollToSelected(selectedNodeId, scrollRef);

    // THIS project is being written by a creation run. Any other project's run
    // is no reason to say so here: several may be live, and this tree is not
    // theirs.
    const generatingProject = currentProjectId != null && isProjectGenerating(currentProjectId)
        ? projects.find(p => p.id === currentProjectId) : undefined;

    // Watch for ai_generating changing on the server. Refetching the WHOLE
    // project list on a timer would parse it into the store as a new array, so
    // every component reading `projects` would re-render for a flag. It asks
    // the endpoint that answers only that question (a few bytes), and pulls
    // the real list only when the answer has actually changed.
    //
    // Skipped while the document is hidden — a backgrounded PWA can't reach the
    // server anyway, and the tick right after resume refreshes.
    const generatingKey = useRef('');
    useEffect(() => {
        const interval = setInterval(async () => {
            if (document.visibilityState === 'hidden') return;
            try {
                const { generating } = await api.getGenerationStatus();
                const key = generating.map(p => p.id).sort((a, b) => a - b).join(',');
                if (key === generatingKey.current) return;
                generatingKey.current = key;
                loadProjects({ silent: true });
            } catch { /* a failed background poll is not the learner's problem */ }
        }, 3000);
        return () => clearInterval(interval);
    }, [loadProjects]);
    const [newTitle, setNewTitle] = useState('');
    const expanded = useStore(s => s.expanded);
    // Phases, or topics in a course with no phases: the sidebar and the
    // dashboard decide it by the same rule.
    const project = projects.find(p => p.id === currentProjectId);
    const words = useMemo(() => topLevelWords(tree, project), [tree, project]);
    // A course with topics at its top is drawn as a list of them, centred at
    // the reading width (Today's), in runs between its phase cards when it has
    // both; a course of phases keeps its grid of cards (`outlineShape`).
    const shape = useMemo(() => outlineShape(tree, project), [tree, project]);
    const listed = shape !== 'phases';
    const runs = useMemo(() => outlineRuns(tree, shape), [tree, shape]);
    const nextId = useMemo(() => nextTopicId(runs.flatMap(r => (r.kind === 'rows' ? r.nodes : []))), [runs]);
    // The add dialog is open while it holds the words it opened with (null:
    // closed). Opening it is the only way to set them, so it never shows words
    // from an older render. It always adds a phase, with its first topic: a
    // topic is added by the list's own last row.
    const [createWords, setCreateWords] = useState<TopLevelWords | null>(null);
    const dialogWords = createWords ?? words;
    // A phase is made with its first topic, so the board never holds an empty one.
    const withFirstTopic = addsPhases(dialogWords);
    const [firstTopic, setFirstTopic] = useState('');
    const firstTopicRef = useRef<HTMLInputElement>(null);
    const canCreate = !!newTitle.trim() && (!withFirstTopic || !!firstTopic.trim());
    const [creating, setCreating] = useState(false);

    // ONE drag context for the whole board, so a row can be carried from one
    // category card into another (a context per card would keep a row inside
    // the card it started in). A drag is a CARD (reordering
    // categories) or a ROW (moving an item), told apart by the `kind` each
    // sortable carries in its data.
    const [drag, setDrag] = useState<{ kind: 'card' | 'row'; id: number; sourceCardId: number } | null>(null);
    const [over, setOver] = useState<{ kind: 'card' | 'row'; id: number } | null>(null);
    // The card a row is carried into, and where in its list it is drawn.
    const [host, setHost] = useState<BoardHost | null>(null);
    const [dragOffsetX, setDragOffsetX] = useState(0);
    // A level is the drawn indent at the current text size, so a row lands
    // under the pointer.
    const indentPx = OUTLINE_INDENT_REM * useRootFontSize();
    // Absolute pointer position at drag start, so the live pointer can be
    // rebuilt from dnd-kit's delta (no stale activatorEvent guessing).
    const startPointer = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

    const sensors = useSensors(
        // Desktop: start dragging as soon as the mouse moves a little.
        useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
        // Touch: require a short press-and-hold before a drag begins, so a normal
        // swipe scrolls the page and only a deliberate long-press moves anything.
        useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 8 } }),
        useDragKeyboard(),
    );
    const dragA11y = useDragA11y(nodeTitle);

    const activeRowId = drag?.kind === 'row' ? drag.id : null;
    // A top row is dragged as what it is drawn as: a topic row, or a card.
    const draggedTop = drag?.kind === 'card' ? (tree.find(n => n.id === drag.id) ?? null) : null;
    const activeTopic = draggedTop && drawnAsRow(draggedTop, shape) ? draggedTop : null;
    const activeCategory = activeTopic ? null : draggedTop;
    // The dragged topic row's columns and width, read off its list at pick-up,
    // so the copy under the pointer is the row as it was drawn.
    const [copyFrame, setCopyFrame] = useState<{ columns: string; width: number; narrow: boolean } | null>(null);
    const lists = useMemo(() => boardRows(tree, expanded, activeRowId, host), [tree, expanded, activeRowId, host]);
    // The card drawing the dragged row. Collision detection runs inside
    // DndContext's render, after this one, so it reads this value directly.
    const drawingCard = drag?.kind === 'row' ? (host?.cardId ?? drag.sourceCardId) : null;

    const kindOf = (d: { data: { current?: Record<string, unknown> } } | null | undefined) =>
        d?.data.current?.kind === 'row' ? 'row' : 'card';

    // A card drag looks at the board's top rows only (cards and topic rows):
    // whichever the pointer is inside, else the nearest. A row drag first
    // finds the card under the pointer, then the nearest of THAT card's rows;
    // a card showing no rows (empty, collapsed) is a target itself. In the
    // gutter the rows of the card drawing the dragged row answer, so the line
    // does not jump to a random card. A topic row of the list is no card a row
    // can go into: it is no target for a row carried out of a phase card.
    const collisionDetection: CollisionDetection = (args) => {
        const cards = args.droppableContainers.filter(c => c.data.current?.kind === 'card');
        if (args.active.data.current?.kind !== 'row') {
            const within = pointerWithin({ ...args, droppableContainers: cards });
            return within.length ? within : closestCenter({ ...args, droppableContainers: cards });
        }
        const underPointer = pointerWithin({ ...args, droppableContainers: cards.filter(c => !c.data.current?.row) });
        const cardId = (underPointer[0]?.id as number | undefined) ?? drawingCard;
        const rows = args.droppableContainers.filter(c => c.data.current?.kind === 'row' && c.data.current?.cardId === cardId);
        if (rows.length) return closestCenter({ ...args, droppableContainers: rows });
        return underPointer;
    };

    const handleCreate = async () => {
        if (!canCreate || creating) return;
        setCreating(true);
        const created = await createNode(withFirstTopic
            ? { title: newTitle, parent_id: null, first_topic: firstTopic }
            : { title: newTitle, parent_id: null });
        setCreating(false);
        // Refused: the dialog stays open with what was typed (the toast says why).
        if (!created) return;
        setCreateWords(null);
        setNewTitle('');
        setFirstTopic('');
    };

    const resetDrag = () => {
        setDrag(null);
        setOver(null);
        setHost(null);
        setDragOffsetX(0);
    };

    const pointerFrom = (e: any): { x: number; y: number } => {
        if (e?.touches?.[0]) return { x: e.touches[0].clientX, y: e.touches[0].clientY };
        if (e?.changedTouches?.[0]) return { x: e.changedTouches[0].clientX, y: e.changedTouches[0].clientY };
        return { x: e?.clientX ?? 0, y: e?.clientY ?? 0 };
    };

    const handleDragStart = (event: DragStartEvent) => {
        const id = event.active.id as number;
        const kind = kindOf(event.active);
        const sourceCardId = kind === 'row' ? (cardOfNode(tree, id) ?? id) : id;
        setDrag({ kind, id, sourceCardId });
        const topicRow = kind === 'card' ? document.querySelector<HTMLElement>(`[data-topic-row="${id}"]`) : null;
        const list = topicRow?.parentElement;
        setCopyFrame(topicRow && list
            ? { columns: copyColumns(getComputedStyle(list).gridTemplateColumns, getComputedStyle(topicRow)), width: topicRow.getBoundingClientRect().width, narrow: showsStudyIcon(topicRow) }
            : null);
        endDropFlash(`node:${id}`);
        setOver(null);
        setHost(null);
        setDragOffsetX(0);
        startPointer.current = pointerFrom(event.activatorEvent);
    };

    // The host a row would have over `target`: a row of another card draws it
    // there, a row of its own card puts it back in its own place.
    const hostFor = (activeId: number, sourceCardId: number, target: Over, deltaY: number): BoardHost | null => {
        if (kindOf(target) !== 'row') return null;
        const cardId = target.data.current?.cardId as number;
        if (cardId === (host?.cardId ?? sourceCardId)) return host;
        const pointerY = startPointer.current.y + deltaY;
        const below = pointerY > target.rect.top + target.rect.height / 2;
        return hostOver(activeId === activeRowId ? lists : boardRows(tree, expanded, activeId, host), activeId, sourceCardId, cardId, target.id as number, below);
    };

    const track = (event: DragMoveEvent | DragOverEvent) => {
        const target = event.over;
        // Kept as whole indentation levels, so a drag re-renders the board when
        // the depth can change, not on every pixel.
        setDragOffsetX(Math.round(inlineDelta(event.delta.x) / indentPx) * indentPx);
        if (!target || (target.id === event.active.id && drag?.kind === 'card')) { setOver(null); return; }
        setOver({ kind: kindOf(target), id: target.id as number });
        if (drag?.kind !== 'row') return;
        // Over an empty or collapsed card the row is shown nowhere else.
        const next = kindOf(target) === 'card' ? null : hostFor(drag.id, drag.sourceCardId, target, event.delta.y);
        if (next !== host) setHost(next);
    };

    // What the cards draw while a row is dragged: its projected depth and the
    // row it would nest inside, on the card drawing it.
    const rowPlacement = drag?.kind === 'row' && over?.kind === 'row'
        ? boardProjection(lists, drag.id, over.id, dragOffsetX, drag.sourceCardId, indentPx)
        : null;
    const rowDragFor = (cardId: number): CardRowDrag | null => {
        if (drag?.kind !== 'row' || drawingCard !== cardId) return null;
        const projection = rowPlacement?.projection ?? null;
        const dropParentId = projection && projection.depth > 0 ? projection.parentId : null;
        return {
            activeId: drag.id,
            projectedDepth: projection ? projection.depth : null,
            dropParentId,
            dropParentTitle: dropParentId != null
                ? (lists.get(cardId)?.find(i => i.id === dropParentId)?.node.title ?? null)
                : null,
        };
    };
    const ids = tree.map(n => n.id);
    const cardSide = drag?.kind === 'card' && over?.kind === 'card' ? categoryDropSide(ids, drag.id, over.id) : null;
    // Over a topic row, the line goes on the edge the dragged top row lands at.
    const topicDrop: TopicDrop | null = cardSide && over ? { id: over.id, side: cardSide } : null;

    const handleDragEnd = async (event: DragEndEvent) => {
        // Read from the event and the tree, not from the drag state: the state
        // is whatever the last render saw, and a release can arrive before it.
        const kind = kindOf(event.active);
        const activeId = event.active.id as number;
        const sourceCardId = kind === 'row' ? cardOfNode(tree, activeId) : null;
        const target = event.over;
        const drawn = host;
        // The host the final pointer asks for: a drop can arrive before the
        // host its last move asked for was drawn.
        const finalHost = target && sourceCardId != null ? hostFor(activeId, sourceCardId, target, event.delta.y) : drawn;
        resetDrag();
        if (!target) return;

        if (kind === 'card') {
            if (kindOf(target) !== 'card') return;
            const next = categoryOrderAfterDrop(ids, activeId, target.id as number);
            if (!next) return;
            flashAfterDrop(`node:${activeId}`);
            await reorderNodes(next, null, activeId);
            return;
        }

        const placed = settleRowDrop(tree, expanded, activeId, drawn, finalHost,
            { kind: kindOf(target), id: target.id as number }, inlineDelta(event.delta.x), indentPx);
        if (!placed) return;
        if (moveChangesPlace(useStore.getState().nodes, activeId, placed.parentId, placed.position)) {
            flashAfterDrop(`node:${activeId}`);
        }
        // Open the target before the write, so the row lands in sight rather than vanishing into a closed section for a round trip. For this visit only: the move is the choice, not the open.
        openForNow(placed.parentId, activeId);
        await moveNode(activeId, placed.parentId, placed.position);
    };

    const handleDragCancel = () => resetDrag();

    const card = (node: TreeNode) => (
        <CategoryCard
            key={node.id}
            node={node}
            words={words}
            rows={lists.get(node.id) ?? []}
            rowDrag={rowDragFor(node.id)}
            rowTarget={drag?.kind === 'row' && over?.kind === 'card' && over.id === node.id}
            dropIndicator={over?.kind === 'card' && over.id === node.id ? cardSide : null}
        />
    );

    return (
        <div className="flex-1 flex flex-col overflow-hidden">
            {/* Over a list, the header's row is the list's column: centred at
                the same width, with the same scrollbar gutter on both sides as
                the scroller under it, so their edges line up at any width. */}
            <div className={`px-4 sm:px-6 py-4 border-b border-slate-200 dark:border-slate-700 shrink-0 ${listed ? 'overflow-hidden [scrollbar-gutter:stable_both-edges]' : ''}`}>
            <div data-outline-header="" className={`flex flex-wrap items-center justify-between gap-x-3 gap-y-2 ${listed ? 'max-w-2xl mx-auto' : ''}`}>
                {/* Left section - the heading: Phases, Topics, or both */}
                <div className="flex grow-[999] flex-wrap items-center justify-between gap-x-3 gap-y-2 min-w-0">
                    <div>
                        <h2 className="font-semibold text-slate-800 dark:text-white">{shape === 'mixed' ? t(MIXED_HEADING) : t(words.heading)}</h2>
                        <p className="text-xs text-slate-500 dark:text-slate-400">{t("Drag to reorder")}</p>
                    </div>

                    {/* Middle - AI generation status. In the row's flow, between the
                        title and the button: the row is not positioned, so an
                        absolute centre was the page's, and it sat over the title
                        or the button whenever the tree pane was not centred on the
                        page. When the row is too narrow it wraps to a line of its
                        own. */}
                    {generatingProject && (
                        <div className="flex items-center gap-2 px-3 py-1.5 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-700 rounded-lg">
                            <Loader2 className="w-4 h-4 text-amber-500 animate-spin shrink-0" />
                            <span className="text-sm text-amber-700 dark:text-amber-300 font-medium whitespace-nowrap">{t("In progress — AI generation")}</span>
                            <div className="w-px h-4 bg-amber-300 dark:bg-amber-600 shrink-0" />
                            <Button
                                size="sm"
                                variant="quiet"
                                onClick={() => openGenerationModal(generatingProject.id)}
                                title={t("View AI generation progress")}
                                icon={<Eye className="w-4 h-4" aria-hidden="true" />}
                                className="shrink-0"
                            >
                                {t("View")}
                            </Button>
                        </div>
                    )}
                </div>

                {/* Right section - Add phase. The board's one primary on a
                    board of phases; over a list it is outlined, as the list's
                    own last row adds a topic and a Study button is the
                    primary. `whitespace-nowrap`: beside a narrow pane (detail
                    panel open) its label would wrap onto the heading; the row
                    wraps instead, and the button fills its line. */}
                <ActionLine end>
                    <Button
                        size="sm"
                        variant={listed ? 'neutral' : 'primary'}
                        onClick={() => setCreateWords(PHASE_WORDS)}
                        icon={<Plus className="w-4 h-4" aria-hidden="true" />}
                        className="shrink-0 whitespace-nowrap"
                    >
                        {t(PHASE_WORDS.add)}
                    </Button>
                </ActionLine>
            </div>
            </div>

            <div ref={scrollRef} data-outline-scroll="" className={`flex-1 overflow-auto px-4 sm:px-6 py-6 ${listed ? '[scrollbar-gutter:stable_both-edges]' : ''}`}>
                <DndContext
                    sensors={sensors}
                    accessibility={dragA11y}
                    collisionDetection={collisionDetection}
                    onDragStart={handleDragStart}
                    onDragMove={track}
                    onDragOver={track}
                    onDragEnd={handleDragEnd}
                    onDragCancel={handleDragCancel}
                    measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
                >
                    {/* Static strategy: cards don't reflow while dragging — a single
                        gutter bar on the side the card lands shows the drop, so nothing jumps. */}
                    <SortableContext items={ids} strategy={() => null}>
                        {listed ? (
                            /* One column at Today's width, centred in the pane:
                               runs of topic rows and runs of phase cards in
                               position order. The last list ends with the row
                               that adds a topic; when cards end the column, a
                               list of that row alone follows them. Keyed
                               `tail` either way, in the same array, so the
                               field keeps focus when the topic it adds starts
                               a run of its own. The other runs are keyed by
                               place, so a move that changes a run's first row
                               does not remount the run. */
                            <div data-outline-column="" className="max-w-2xl mx-auto space-y-4">
                                {(runs[runs.length - 1]?.kind === 'rows' ? runs : [...runs, { kind: 'rows' as const, nodes: [] }]).map((run, i, all) => {
                                    const last = i === all.length - 1;
                                    if (run.kind === 'rows') {
                                        return (
                                            <TopicList
                                                key={last ? 'tail' : `rows-${i}`}
                                                nodes={run.nodes}
                                                nextId={nextId}
                                                addRow={last}
                                                drop={topicDrop && run.nodes.some(n => n.id === topicDrop.id) ? topicDrop : null}
                                            />
                                        );
                                    }
                                    return (
                                        <div key={`cards-${i}`} className="grid gap-4 grid-cols-1 items-start" data-card-grid="">
                                            {run.nodes.map(node => card(node))}
                                        </div>
                                    );
                                })}
                            </div>
                        ) : (
                            /* items-start: a grid row stretches every card to its
                               tallest, so one open category gave each closed card
                               beside it an empty panel the open card's height. */
                            <div className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(17rem,1fr))] items-start" data-card-grid="">
                                {tree.map(node => card(node))}
                            </div>
                        )}
                    </SortableContext>

                    {/* A row drag keeps an invisible overlay: it holds dnd-kit in
                        "sorting" mode, so the in-list placeholder snaps between
                        rows instead of following the cursor. */}
                    <DragOverlay dropAnimation={null}>
                        {activeRowId != null && <div className="h-7 opacity-0 pointer-events-none" />}
                        {activeTopic && copyFrame && (
                            <TopicRowCopy node={activeTopic} isNext={activeTopic.id === nextId} columns={copyFrame.columns} width={copyFrame.width} narrow={copyFrame.narrow} />
                        )}
                        {activeCategory && (
                            <div className="drag-ring bg-white dark:bg-slate-800 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-2xl p-4 opacity-95 w-80">
                                <div className="flex items-center gap-3">
                                    <div className="flex gap-1">
                                        {[...Array(5)].map((_, i) => (
                                            <div key={i} className="w-1.5 h-1.5 rounded-full bg-slate-400" />
                                        ))}
                                    </div>
                                    <span className="font-semibold text-slate-900 dark:text-white truncate">
                                        {activeCategory.title}
                                    </span>
                                    <span className="text-sm text-slate-500 dark:text-slate-400 shrink-0">
                                        ({activeCategory.children.length})
                                    </span>
                                </div>
                            </div>
                        )}
                    </DragOverlay>
                </DndContext>

                {/* A course of phases with none yet (being written). An empty
                    course of topics shows its list, holding only the row that
                    adds the first one. */}
                {!listed && tree.length === 0 && (
                    <div className="text-center py-16">
                        <p className="text-slate-500 dark:text-slate-400 text-lg">{t(words.empty)}</p>
                        <p className="text-slate-500 dark:text-slate-400 mt-1">{t(words.emptyHint)}</p>
                    </div>
                )}
            </div>

            <Modal isOpen={createWords !== null} onClose={() => setCreateWords(null)} title={t(dialogWords.create)} footer={<>
                <Button variant="quiet" onClick={() => setCreateWords(null)}>
                    {t("Cancel")}
                </Button>
                <Button variant="primary" onClick={handleCreate} busy={creating} disabled={!canCreate}>
                    {t("Create")}
                </Button>
            </>}>
                <div className="space-y-4">
                    <Field label={t(dialogWords.name)}>
                        {id => (
                            <TextInput
                                id={id}
                                value={newTitle}
                                onChange={e => setNewTitle(e.target.value)}
                                placeholder={t(dialogWords.example)}
                                autoFocus
                                onKeyDown={e => {
                                    if (e.key !== 'Enter') return;
                                    // Enter on the phase's name goes on to its first topic.
                                    if (withFirstTopic && !firstTopic.trim()) firstTopicRef.current?.focus();
                                    else handleCreate();
                                }}
                            />
                        )}
                    </Field>
                    {withFirstTopic && (
                        <Field label={t("First topic")}>
                            {id => (
                                <TextInput
                                    id={id}
                                    ref={firstTopicRef}
                                    value={firstTopic}
                                    onChange={e => setFirstTopic(e.target.value)}
                                    placeholder={t("e.g., Fractions")}
                                    onKeyDown={e => e.key === 'Enter' && handleCreate()}
                                />
                            )}
                        </Field>
                    )}
                </div>
            </Modal>
        </div>
    );
}