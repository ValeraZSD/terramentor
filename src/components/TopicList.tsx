import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useTranslation } from 'react-i18next';
import {
    Circle, CircleDot, CheckCircle, MinusCircle, FileText, MoreVertical, BookOpen, ArrowUp, ArrowDown,
    SkipForward, Trash2, FolderPlus, Pencil, Plus, GripVertical,
} from 'lucide-react';
import { useStore } from '../store';
import type { TreeNode } from '../types';
import { leafStatus, nextLeafStatus } from '../utils/tree';
import { useCanHover } from '../utils/platform';
import { ownPress } from '../utils/treeDnd';
import { useSiblingMove } from '../hooks/useDragA11y';
import { useDropFlash } from '../hooks/useDropFlash';
import { useDeleteRow } from '../hooks/useDeleteRow';
import { useElementWidth } from '../hooks/useElementWidth';
import { useRootFontSize } from '../hooks/useRootFontSize';
import DropdownMenu from './DropdownMenu';
import HeadStartMark from './HeadStartMark';
import { Button, IconButton } from './ui/Button';
import { TextInput } from './ui/Field';
import { MenuItem } from './ui/Popover';
import { FOCUS_RING } from './ui/vocabulary';
import { scrollIntoViewWithin } from '../utils/scrollWithin';

/** Below this width (in rem) a worded Study leaves the title too little room
 *  (a phone): the button is drawn as its book, its name unchanged. */
const NARROW_LIST_REM = 30;
export const isNarrowList = (px: number, rootPx: number) => px > 0 && px < NARROW_LIST_REM * rootPx;

/**
 * The topics at the top of a course, drawn as what they are: one list, each
 * row the topic itself (its status, its title, its cards if it has any, Study
 * and a menu). A course with no phases is one such list; a course with phases
 * and loose topics draws a list for each run of topics between its phase
 * cards. The column's last list ends with the row that adds a topic.
 *
 * One grid per list and every row a subgrid of it, so the columns line up
 * down the list: the status marks, the titles, and Study buttons of one width
 * whether they say Study or Continue.
 */
export const TOPIC_GRID = 'grid grid-cols-[auto_auto_minmax(0,1fr)_auto_auto] gap-x-3';
const ROW = 'relative col-span-5 grid grid-cols-subgrid items-center ps-2 pe-4 py-2 min-h-[3.25rem] first:rounded-t-xl last:rounded-b-xl';
const LIST = `${TOPIC_GRID} rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 shadow-sm divide-y divide-slate-100 dark:divide-slate-700`;

/** Where a dragged top row would land: before or after the row `id`. */
export interface TopicDrop {
    id: number;
    side: 'before' | 'after';
}

interface Props {
    /** This run's rows, in position order. */
    nodes: TreeNode[];
    /** The topic that carries the one primary Study button (`nextTopicId`), on any run. */
    nextId: number | null;
    /** The column's last list: it ends with the row that adds a topic. */
    addRow: boolean;
    drop: TopicDrop | null;
}

export default function TopicList({ nodes, nextId, addRow, drop }: Props) {
    const ref = useRef<HTMLUListElement>(null);
    const narrow = isNarrowList(useElementWidth(ref), useRootFontSize());
    return (
        <ul ref={ref} data-topic-list="" className={LIST}>
            {nodes.map(node => (
                <TopicRow key={node.id} node={node} isNext={node.id === nextId} narrow={narrow} dropSide={drop?.id === node.id ? drop.side : null} />
            ))}
            {addRow && <AddTopicRow />}
        </ul>
    );
}

/** The last row: type a title, Enter adds it at the end and keeps the field for the next. */
function AddTopicRow() {
    const { t } = useTranslation();
    const createNode = useStore(s => s.createNode);
    const [title, setTitle] = useState('');
    // A ref, not state: two Enters before a re-render must still add one topic.
    const busy = useRef(false);
    const inputRef = useRef<HTMLInputElement>(null);
    const add = async () => {
        const text = title.trim();
        if (!text || busy.current) return;
        busy.current = true;
        let created;
        try {
            created = await createNode({ title: text, parent_id: null });
        } finally {
            busy.current = false;
        }
        // A failed write keeps what was typed; the toast says why.
        if (!created) return;
        setTitle('');
        // The field moved down by the new row: keep it in sight for the next,
        // scrolling the Outline only, never the page around it.
        const input = inputRef.current;
        scrollIntoViewWithin(input, { boundary: input?.closest<HTMLElement>('[data-outline-scroll]') ?? null, padding: 8 });
    };
    return (
        <li className={ROW}>
            {/* The label spans the row, so a press on the plus starts typing too. */}
            <label className="contents cursor-text">
                <span aria-hidden="true" />
                <Plus className="w-5 h-5 justify-self-center text-accent-fg" aria-hidden="true" />
                <input
                    ref={inputRef}
                    data-add-topic=""
                    value={title}
                    onChange={e => setTitle(e.target.value)}
                    onKeyDown={e => {
                        // Enter that ends an input method's composition (Japanese,
                        // Chinese) confirms the text, it does not add the topic.
                        if (e.nativeEvent.isComposing) return;
                        if (e.key === 'Enter') { e.preventDefault(); void add(); }
                        else if (e.key === 'Escape' && title) { e.preventDefault(); setTitle(''); }
                    }}
                    aria-label={t("Add a topic")}
                    placeholder={t("Add a topic")}
                    enterKeyHint="done"
                    className={`col-span-3 min-w-0 -my-1 px-2 py-1 -ms-2 bg-transparent border-0 text-base text-slate-900 dark:text-white placeholder:text-accent-fg rounded ${FOCUS_RING}`}
                />
            </label>
        </li>
    );
}

function StatusMark({ node }: { node: TreeNode }) {
    if (node.is_note) return <FileText className="w-5 h-5 text-slate-500 dark:text-slate-400" />;
    switch (leafStatus(node)) {
        case 'completed': return <CheckCircle className="w-5 h-5 text-green-500" />;
        case 'skipped': return <MinusCircle className="w-5 h-5 text-slate-500 dark:text-slate-400" />;
        case 'in_progress': return <CircleDot className="w-5 h-5 text-blue-500" />;
        default: return <Circle className="w-5 h-5 text-slate-400 dark:text-slate-500" />;
    }
}

/** Study or Continue, the row's way in: worded, or its book alone on a narrow list. */
function StudyButton({ node, isNext, narrow, onClick }: { node: TreeNode; isNext: boolean; narrow: boolean; onClick?: (e: React.MouseEvent) => void }) {
    const { t } = useTranslation();
    const goOn = isNext && leafStatus(node) === 'in_progress';
    const label = goOn ? t("Continue {{title}}", { title: node.title }) : t("Study {{title}}", { title: node.title });
    const variant = isNext ? 'primary' : 'neutral';
    const icon = <BookOpen className="w-4 h-4" aria-hidden="true" />;
    if (narrow) return <IconButton data-study="icon" size="sm" variant={variant} tooltip={false} label={label} icon={icon} onClick={onClick} />;
    return (
        <Button size="sm" block variant={variant} onClick={onClick} icon={icon} aria-label={label}>
            {goOn ? t("Continue") : t("Study")}
        </Button>
    );
}

function TopicRow({ node, isNext, narrow, dropSide }: { node: TreeNode; isNext: boolean; narrow: boolean; dropSide: 'before' | 'after' | null }) {
    const { t } = useTranslation();
    const selectNode = useStore(s => s.selectNode);
    const selected = useStore(s => s.selectedNodeId === node.id);
    const updateNode = useStore(s => s.updateNode);
    const skipNode = useStore(s => s.skipNode);
    const askWrap = useStore(s => s.askWrap);
    const studyNode = useStore(s => s.studyNode);
    const currentProjectId = useStore(s => s.currentProjectId);
    const deleteRow = useDeleteRow();
    const hoverCapable = useCanHover();
    const move = useSiblingMove(node);
    const flash = useDropFlash(`node:${node.id}`);
    // A top row of the board, so a drag reorders the board's top level (the
    // `card` kind) and a row carried out of a phase card does not land here.
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: node.id, data: { kind: 'card', row: true } });

    const isNote = !!node.is_note;
    const status = leafStatus(node);
    const cards = node.cards ?? 0;

    const [renaming, setRenaming] = useState(false);
    const [draft, setDraft] = useState('');
    const renameRef = useRef<HTMLInputElement>(null);
    useEffect(() => {
        if (!renaming) return;
        renameRef.current?.focus();
        renameRef.current?.select();
    }, [renaming]);
    // Enter, Escape and the blur that removing the field can fire all end one
    // rename: the first of them decides (save or not), the rest do nothing.
    const renameOpen = useRef(false);
    const startRename = () => { setDraft(node.title); renameOpen.current = true; setRenaming(true); };
    const cancelRename = () => { renameOpen.current = false; setRenaming(false); };
    const commitRename = async () => {
        if (!renameOpen.current) return;
        renameOpen.current = false;
        setRenaming(false);
        const next = draft.trim();
        if (next && next !== node.title) await updateNode(node.id, { title: next });
    };

    const cycleStatus = async (e: React.MouseEvent) => {
        e.stopPropagation();
        if (isNote) return;
        if (e.shiftKey) { await skipNode(node.id); return; }
        await updateNode(node.id, { status: nextLeafStatus(node) });
    };

    const style: CSSProperties = { transform: CSS.Translate.toString(transform), transition, ...flash?.style };
    return (
        <li
            ref={setNodeRef}
            style={style}
            data-topic-row={node.id}
            data-node-id={node.id}
            className={`${ROW} ${hoverCapable ? '' : 'select-none [-webkit-touch-callout:none]'} ${flash?.className ?? ''} ${isDragging
                ? 'opacity-40'
                : `cursor-pointer transition-colors ${selected ? 'bg-accent/20' : 'can-hover:hover:bg-slate-50 dark:can-hover:hover:bg-slate-700/50'}`}`}
        >
            {/* Where a dragged row lands: a line on the edge it goes in at. */}
            {dropSide && (
                <span aria-hidden="true" className={`absolute start-2 end-2 h-1 rounded-full bg-accent z-10 ${dropSide === 'before' ? '-top-0.5' : '-bottom-0.5'}`} />
            )}
            <button data-drag-handle
                type="button"
                {...attributes}
                {...listeners}
                onClick={e => e.stopPropagation()}
                aria-label={t("Drag to reorder")}
                className={`relative z-[1] self-stretch flex items-center rounded cursor-grab active:cursor-grabbing touch-pan-y text-slate-500 dark:text-slate-400 ${FOCUS_RING}`}
            >
                <GripVertical className="w-4 h-4" aria-hidden="true" />
            </button>
            <button data-row-status
                type="button"
                onClick={cycleStatus}
                disabled={isNote}
                aria-label={isNote ? t("Note") : t("Cycle status of {{title}}", { title: node.title })}
                title={!isNote && hoverCapable ? t("Click to cycle status · Shift-click to skip") : undefined}
                className={`relative z-[1] -m-1 p-1 rounded-lg ${isNote ? '' : 'can-hover:hover:bg-slate-100 dark:can-hover:hover:bg-slate-700'} ${FOCUS_RING}`}
            >
                <StatusMark node={node} />
            </button>
            <div className="min-w-0">
                {renaming ? (
                    <TextInput
                        ref={renameRef}
                        size="sm"
                        value={draft}
                        onChange={e => setDraft(e.target.value)}
                        onClick={e => e.stopPropagation()}
                        onBlur={() => void commitRename()}
                        onKeyDown={e => {
                            if (e.nativeEvent.isComposing) return;
                            if (e.key === 'Enter') { e.preventDefault(); void commitRename(); }
                            else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancelRename(); }
                        }}
                        aria-label={isNote ? t("Title") : t("Topic title")}
                    />
                ) : (
                    <>
                        {/* The title is the row's select control, and its overlay
                            spreads it over the whole row under the row's other
                            controls: a press on the row selects it, and drags it
                            under a pointer (a mouse once it has moved, a finger
                            after the press-and-hold); the grip is the keyboard's. */}
                        <button data-row="title"
                            type="button"
                            onClick={() => selectNode(node.id)}
                            onMouseDown={ownPress(listeners?.onMouseDown as React.MouseEventHandler | undefined)}
                            onTouchStart={ownPress(listeners?.onTouchStart as React.TouchEventHandler | undefined)}
                            data-larger-wraps
                            aria-current={selected ? 'true' : undefined}
                            className={`after:absolute after:inset-0 max-w-full text-start text-base leading-snug line-clamp-2 break-words rounded ${FOCUS_RING} ${selected ? 'font-medium text-accent-fg' : 'text-slate-900 dark:text-white'}`}
                        >
                            <span dir="auto">{node.title}</span>
                            {!isNote && <span className="inline-block align-middle ms-1.5 empty:hidden"><HeadStartMark node={node} /></span>}
                        </button>
                        {/* The one fact a row adds: its cards. The mark says the rest. */}
                        {!isNote && cards > 0 && <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{t("{{count}} cards", { count: cards })}</p>}
                    </>
                )}
            </div>
            {!isNote && currentProjectId != null && status !== 'skipped' ? (
                <div className="relative z-[1]">
                    <StudyButton node={node} isNext={isNext} narrow={narrow} onClick={() => studyNode(currentProjectId, node.id)} />
                </div>
            ) : <span aria-hidden="true" />}
            <div className="relative z-[1]">
                <DropdownMenu
                    trigger={<IconButton size="sm" tooltip={false} label={t("Actions for {{title}}", { title: node.title })} icon={<MoreVertical className="w-4 h-4" />} />}
                >
                    <MenuItem onSelect={startRename} icon={<Pencil className="w-4 h-4" />}>
                        {t("Rename")}
                    </MenuItem>
                    {move.up && <MenuItem onSelect={move.up} icon={<ArrowUp className="w-4 h-4" />}>{t("Move earlier")}</MenuItem>}
                    {move.down && <MenuItem onSelect={move.down} icon={<ArrowDown className="w-4 h-4" />}>{t("Move later")}</MenuItem>}
                    {!isNote && status !== 'skipped' && (
                        <MenuItem onSelect={() => skipNode(node.id)} icon={<SkipForward className="w-4 h-4" />}>
                            {t("Skip topic")}
                        </MenuItem>
                    )}
                    {!isNote && (
                        <MenuItem onSelect={() => askWrap(node)} icon={<FolderPlus className="w-4 h-4" />}>
                            {t("Put it in a phase")}
                        </MenuItem>
                    )}
                    <MenuItem tone="danger" onSelect={() => deleteRow(node)} icon={<Trash2 className="w-4 h-4" />}>
                        {t("Delete")}
                    </MenuItem>
                </DropdownMenu>
            </div>
        </li>
    );
}

/** Whether a rendered row draws its Study as the book alone: the copy draws the same. */
export const showsStudyIcon = (row: Element): boolean => row.querySelector('[data-study="icon"]') !== null;

/**
 * The dragged row under the pointer: the row's own cells, laid on the columns
 * its list measured (`columns`, the list's resolved template), so it keeps its
 * form from pick-up to landing.
 */
export function TopicRowCopy({ node, isNext, columns, width, narrow }: { node: TreeNode; isNext: boolean; columns: string; width: number; narrow: boolean }) {
    const { t } = useTranslation();
    const isNote = !!node.is_note;
    const status = leafStatus(node);
    const cards = node.cards ?? 0;
    return (
        <div
            data-topic-copy=""
            inert
            style={{ width, gridTemplateColumns: columns }}
            className="grid gap-x-3 items-center ps-2 pe-4 py-2 min-h-[3.25rem] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 shadow-2xl drag-ring cursor-grabbing"
        >
            <span className="self-stretch flex items-center text-slate-500 dark:text-slate-400"><GripVertical className="w-4 h-4" aria-hidden="true" /></span>
            <span className="flex"><StatusMark node={node} /></span>
            <div className="min-w-0">
                <p className="text-base leading-snug line-clamp-2 break-words text-slate-900 dark:text-white">
                    <span dir="auto">{node.title}</span>
                    {!isNote && <span className="inline-block align-middle ms-1.5 empty:hidden"><HeadStartMark node={node} /></span>}
                </p>
                {!isNote && cards > 0 && <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{t("{{count}} cards", { count: cards })}</p>}
            </div>
            {!isNote && status !== 'skipped' ? <StudyButton node={node} isNext={isNext} narrow={narrow} /> : <span />}
            <IconButton size="sm" tooltip={false} label={t("Actions for {{title}}", { title: node.title })} icon={<MoreVertical className="w-4 h-4" />} />
        </div>
    );
}
