import { useLayoutEffect, useRef, useState } from 'react';
import { FOCUS_RING } from './ui/vocabulary';
import { useSortable, SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { takeOpenedForNow, useStore } from '../store';
import ProgressRing from './ProgressRing';
import TreeItemRow from './TreeItemRow';
import DropdownMenu from './DropdownMenu';
import Modal from './Modal';
import { TreeNode } from '../types';
import type { FlatItem } from '../utils/treeDnd';
import type { TopLevelWords } from '../utils/outlineWords';
import {
  ChevronDown,
  ChevronRight,
  Plus,
  Trash2,
  MoreVertical,
  FolderOpen,
  FileText,
  ArrowUp,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
} from 'lucide-react';
import { useSiblingMove, useSidewaysInGrid } from '../hooks/useDragA11y';
import { useTranslation } from 'react-i18next';
import { useNumberFormat } from '../hooks/useNumberFormat';
import { useDropFlash } from '../hooks/useDropFlash';
import { flashAdded } from '../utils/dropFlash';
import { countsInCards } from '../utils/projectShape';
import { listStartRow } from '../utils/defaultExpansion';
import { scrollIntoViewWithin } from '../utils/scrollWithin';
import { Button, IconButton } from './ui/Button';
import { Field, TextInput } from './ui/Field';
import { MenuItem } from './ui/Popover';
import OwnLine from './ui/OwnLine';

/** The row being dragged, when this card is the one drawing it. */
export interface CardRowDrag {
  activeId: number;
  projectedDepth: number | null;
  dropParentId: number | null;
  dropParentTitle: string | null;
}

interface Props {
  node: TreeNode;
  /** What the board calls its top rows: phases, or topics in a course with no phases. */
  words: TopLevelWords;
  /** This card's visible rows, worked out by the board: during a drag, a row carried in from another card is among them. */
  rows: FlatItem[];
  /** Set on the card drawing the dragged row. */
  rowDrag?: CardRowDrag | null;
  /** A dragged row would land in this card, which shows no rows to point between (empty or collapsed). */
  rowTarget?: boolean;
  /** Grid-level drop hint while another card is dragged over this one: the side it lands on. */
  dropIndicator?: 'before' | 'after' | null;
}

export default function CategoryCard({ node, words, rows, rowDrag, rowTarget, dropIndicator }: Props) {
  const { t } = useTranslation();
  const move = useSiblingMove(node);
  const selectNode = useStore((s) => s.selectNode);
  const createNode = useStore((s) => s.createNode);
  const deleteNode = useStore((s) => s.deleteNode);
  const expanded = useStore((s) => s.expanded);
  const toggleExpanded = useStore((s) => s.toggleExpanded);
  const openForNow = useStore((s) => s.openForNow);
  const selectedNodeId = useStore((s) => s.selectedNodeId);
  const projects = useStore((s) => s.projects);
  const currentProjectId = useStore((s) => s.currentProjectId);
  const showConfirm = useStore((s) => s.showConfirm);

  const [showAddModal, setShowAddModal] = useState(false);
  const [newItemTitle, setNewItemTitle] = useState('');

  const {
    attributes, listeners, setNodeRef, transform, transition, isDragging,
  } = useSortable({ id: node.id, data: { kind: 'card' } });
  const flash = useDropFlash(`node:${node.id}`);
  // Sections sit side by side on a wide board and in one column on a phone;
  // the move arrows follow (see useSidewaysInGrid).
  const cardRef = useRef<HTMLDivElement | null>(null);
  const sideways = useSidewaysInGrid(cardRef);
  const EarlierIcon = sideways ? ArrowLeft : ArrowUp;
  const LaterIcon = sideways ? ArrowRight : ArrowDown;

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.3 : 1,
    zIndex: isDragging ? 1000 : undefined,
    ...flash?.style,
  };

  const project = projects.find((p) => p.id === currentProjectId);
  const isExpanded = expanded[node.id] ?? true;
  const progress = node.progress?.percentage || 0;
  const isNote = !!node.is_note;
  const num = useNumberFormat();
  // Counted the way its project is (`countsInCards`, the Projects grid's rule):
  // a section of a deck nobody teaches is worked through its cards, and
  // "0 / 6 completed" under a ring reading 10% was two answers to one question.
  const subtreeCards = node.progress?.cards ?? 0;
  const inCards = countsInCards({ teaches: project?.teaches, topics: node.progress?.total, cards: subtreeCards });

  // An opened list starts at its first unfinished row (`listStartRow`) when
  // the card opens or the board is drawn again, never between: finishing a
  // topic or the learner's own scrolling is not undone by a jump. An open that
  // shows where an added or dropped row went (`openForNow`) brings that row
  // into view instead, once it is drawn here (a dropped row arrives after the
  // move's write). Only this card's list moves, never the page.
  const listRef = useRef<HTMLDivElement | null>(null);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const showRowRef = useRef<number | null>(null);
  useLayoutEffect(() => {
    const list = listRef.current;
    showRowRef.current = null;
    if (!isExpanded || !list) return;
    const opened = takeOpenedForNow(node.id);
    if (opened) { showRowRef.current = opened.row; return; }
    const id = listStartRow(rowsRef.current.map((r) => r.node), useStore.getState().expanded);
    if (id == null) return;
    const row = list.querySelector<HTMLElement>(`[data-tree-item-id="${id}"]`);
    scrollIntoViewWithin(row, { boundary: list, block: 'start', padding: 8 });
  }, [isExpanded]);
  useLayoutEffect(() => {
    const list = listRef.current;
    if (showRowRef.current == null || !list) return;
    const row = list.querySelector<HTMLElement>(`[data-tree-item-id="${showRowRef.current}"]`);
    if (!row) return;
    showRowRef.current = null;
    scrollIntoViewWithin(row, { boundary: list, block: 'nearest', padding: 8 });
  });

  const handleAddChild = async () => {
    if (!newItemTitle.trim()) return;
    const created = await createNode({ title: newItemTitle, parent_id: node.id });
    // Shows where the new row went, for this visit: no choice to keep.
    openForNow(node.id, created?.id ?? null);
    setShowAddModal(false);
    setNewItemTitle('');
    if (created) flashAdded(created.id);
  };

  const handleDelete = async () => {
    const confirmed = await showConfirm({
      title: isNote ? t("Delete note") : t(words.remove),
      message: t("Delete \"{{title}}\" and all its contents? You can bring it back from Recently deleted in Settings.", { title: node.title }),
      confirmLabel: t("Delete"),
      variant: 'danger',
    });
    if (!confirmed) return;
    await deleteNode(node.id);
  };

  const progressColor = progress === 100 ? '#22C55E' : project?.color || '#8B5CF6';
  const cardColor = isNote ? '#64748B' : project?.color || '#8B5CF6';

  return (
    <>
      {/* A card must read as a raised surface, not as an outline. In light mode
          the canvas is one step off white (slate-100) and the card is white +
          shadow — the treatment every other card in the app already had
          (StudyDashboard, ProjectCard) and this board did not, so twelve
          categories sat on the page as faint rectangles. The transition names
          its properties because a dragged card is drawn at opacity 0.3, and a
          plain `transition` faded it back in over 150 ms after every drop. */}
      <div
        ref={(el) => { setNodeRef(el); cardRef.current = el; }}
        style={style}
        data-category-id={node.id}
        data-node-id={node.id}
        className={`relative bg-white dark:bg-slate-800 rounded-2xl border shadow-sm transition-[border-color,box-shadow] ${selectedNodeId === node.id
          ? 'border-accent/40 dark:border-accent shadow-md'
          : 'border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600 hover:shadow-md'
          } ${isDragging ? 'shadow-2xl drag-ring' : ''} ${flash?.className ?? ''} ${rowTarget ? 'drop-target outline-offset-2' : ''}`}
      >
        {/* Drop hint: a bar in the gutter on the side the dragged card lands,
            beside the card in a grid of several columns, above or below it in
            one column (a phone, a board of phases and topics). */}
        {dropIndicator === 'before' && (
          <div className={`absolute rounded-full bg-accent z-10 ${sideways ? '-start-2.5 top-3 bottom-3 w-1' : '-top-2.5 start-3 end-3 h-1'}`} />
        )}
        {dropIndicator === 'after' && (
          <div className={`absolute rounded-full bg-accent z-10 ${sideways ? '-end-2.5 top-3 bottom-3 w-1' : '-bottom-2.5 start-3 end-3 h-1'}`} />
        )}
        {/* Header band. Light: slate-50 — a hair off the card's white, and
            distinct from the canvas. Dark: slate-700/50, a raised band over
            the slate-800 card. */}
        <div className={`bg-slate-50 dark:bg-slate-700/50 ${isExpanded ? 'rounded-t-2xl' : 'rounded-2xl'}`}>
          <div
            {...attributes}
            {...listeners}
            title={t("Drag to reorder (press and hold on touch)")}
            className="flex justify-center py-2.5 cursor-grab active:cursor-grabbing opacity-50 hover:opacity-100 transition touch-pan-y"
          >
            <div className="flex gap-1">
              {[...Array(5)].map((_, i) => (
                <div key={i} className="w-1.5 h-1.5 rounded-full bg-slate-400 dark:bg-slate-500" />
              ))}
            </div>
          </div>
          {/* The pointer opens the category anywhere on the card; the keyboard
              and a screen reader reach it through the title, a button of its
              own beside the ⋮ menu and the Expand toggle rather than around them. */}
          <div onClick={() => !isDragging && selectNode(node.id)} className="px-4 pb-4 cursor-pointer">
            <div className="flex items-start justify-between mb-3">
              {/* flex-1: shrink-wrapped, the title's box was measured without
                  the button's -mx-1/px-1 pair and came out 8px short, so a
                  title that fitted was cut with room to spare beside it. */}
              <div className="flex items-center gap-3 min-w-0 flex-1">
                <div className="w-10 h-10 rounded-xl flex items-center justify-center text-white shrink-0" style={{ backgroundColor: cardColor }}>
                  {isNote ? <FileText className="w-5 h-5" /> : <FolderOpen className="w-5 h-5" />}
                </div>
                <div className="min-w-0 flex-1">
                  {/* The button truncates, not the heading: a clipping heading
                      cut the button's high-contrast frame down to a "]".
                      align-top: a clipping inline-block sits on the baseline
                      and left a descender's gap under the heading. */}
                  <h3 data-larger-wraps className="font-semibold text-slate-900 dark:text-white">
                    <button data-row="title"
                      type="button"
                      onClick={(e) => { e.stopPropagation(); if (!isDragging) selectNode(node.id); }}
                      data-larger-wraps
                      aria-label={t("Open {{title}}", { title: node.title })}
                      className={`-mx-1 px-1 max-w-full truncate align-top text-start rounded ${FOCUS_RING}`}
                    >
                      <OwnLine>{node.title}</OwnLine>
                    </button>
                  </h3>
                  {!isNote && (
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {inCards
                        ? t("{{value}} / {{value2}} cards met", { count: subtreeCards, value: num(node.progress?.seen ?? 0), value2: num(subtreeCards) })
                        : <><span dir="ltr">{node.progress?.completed || 0} / {node.progress?.total || 0}</span> {t("completed")}</>}
                    </p>
                  )}
                  {isNote && <p className="text-xs text-slate-500 dark:text-slate-400">{t("Note")}</p>}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {!isNote && <ProgressRing progress={progress} color={progressColor} size={36} />}
                <DropdownMenu
                  trigger={<IconButton size="sm" tooltip={false} label={t("Actions for {{title}}", { title: node.title })} icon={<MoreVertical className="w-4 h-4" />} />}
                >
                  {!isNote && (
                    <MenuItem onSelect={() => setShowAddModal(true)} icon={<Plus className="w-4 h-4" />}>
                      {t("Add topic")}
                    </MenuItem>
                  )}
                  {move.up && (
                    <MenuItem onSelect={move.up} icon={<EarlierIcon className="w-4 h-4" />}>
                      {t("Move earlier")}
                    </MenuItem>
                  )}
                  {move.down && (
                    <MenuItem onSelect={move.down} icon={<LaterIcon className="w-4 h-4" />}>
                      {t("Move later")}
                    </MenuItem>
                  )}
                  <MenuItem tone="danger" onSelect={handleDelete} icon={<Trash2 className="w-4 h-4" />}>
                    {t("Delete")}
                  </MenuItem>
                </DropdownMenu>
              </div>
            </div>
            {node.children.length > 0 && (
              <Button
                size="sm"
                variant="quiet"
                aria-expanded={isExpanded}
                onClick={(e) => { e.stopPropagation(); toggleExpanded(node.id); }}
                icon={isExpanded ? <ChevronDown className="w-4 h-4" aria-hidden="true" /> : <ChevronRight className="w-4 h-4" aria-hidden="true" />}
                className="-ms-2.5"
              >
                {isExpanded ? t("Collapse") : t("Expand")}
              </Button>
            )}
          </div>
        </div>

        {isExpanded && node.children.length > 0 && (
          /* `rounded-b-2xl` on the SCROLLER, not just the card: a scrollbar is
             painted inside its own element's box, so an unrounded scroll
             container in a rounded card drew its track straight through the
             bottom-right corner. The card itself cannot simply clip
             (`overflow-hidden`) — the drag-and-drop indicators are positioned
             outside its edges on purpose. */
          <div ref={listRef} className="border-t border-slate-100 dark:border-slate-700 rounded-b-2xl px-2 py-2 max-h-80 overflow-auto">
            {/* The drag context is the board's (NodeTree), so a row can be
                carried into another card; this card only lists its rows. */}
            <SortableContext items={rows.map((i) => i.id)} strategy={verticalListSortingStrategy}>
              <div>
                {rows.map((item) => (
                  <TreeItemRow
                    key={item.id}
                    item={item}
                    cardId={node.id}
                    isActive={rowDrag?.activeId === item.id}
                    projectedDepth={rowDrag?.activeId === item.id ? rowDrag.projectedDepth : null}
                    isDropParent={rowDrag?.dropParentId != null && item.id === rowDrag.dropParentId}
                    dropParentTitle={rowDrag?.activeId === item.id ? rowDrag.dropParentTitle : null}
                  />
                ))}
              </div>
            </SortableContext>
          </div>
        )}
        {/* A phase the model is still writing has no topics yet; a note with
            nothing under it says nothing. */}
        {isExpanded && node.children.length === 0 && !isNote && (
          <div className="border-t border-slate-100 dark:border-slate-700 px-4 py-6 text-center">
            <p className="text-sm text-slate-500 dark:text-slate-400">{t("No topics yet")}</p>
          </div>
        )}
      </div>

      <Modal isOpen={showAddModal} onClose={() => setShowAddModal(false)} title={t("Add topic")} footer={<>
        <Button variant="quiet" onClick={() => setShowAddModal(false)}>{t("Cancel")}</Button>
        <Button variant="primary" onClick={handleAddChild} disabled={!newItemTitle.trim()}>{t("Add")}</Button>
      </>}>
        <Field label={t("Topic name")}>
          {(id) => (
            <TextInput
              id={id}
              value={newItemTitle}
              onChange={(e) => setNewItemTitle(e.target.value)}
              placeholder={t("e.g., Fractions")}
              autoFocus
              onKeyDown={(e) => e.key === 'Enter' && handleAddChild()}
            />
          )}
        </Field>
      </Modal>
    </>
  );
}