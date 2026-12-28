import { useEffect, useRef, type ComponentProps, type ComponentType, type ReactNode } from 'react';
import { Loader2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useStore } from '../store';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { mathFonts } from '../utils/mathFonts';
import { confirmUnreachable } from '../utils/serverReach';
import { checkFreshness, reloadOntoNewBuild } from '../utils/freshness';
import { onDemand, useOnDemand, type OnDemand } from './onDemand';
import { IconButton } from './ui/Button';
import AssistantHeader from './AssistantHeader';
import { cardCode } from './feed/feedCards';

/**
 * What the app frame opens over a page: the assistant, the mastery check,
 * placement, the Anki import, Explain on selected text, the day's activity, the
 * record of a task.
 *
 * None is on the first screen of a visit, and most draw course text, so they
 * bring Markdown and KaTeX. Their code is fetched in the first idle moment
 * (`preloadOverlays`), and here each keeps its own name and props, so a place
 * that mounts one reads as it would with the component itself. The same reason
 * as `ScheduleModalHost`, for what the frame mounts directly.
 *
 * One pressed before its code is here opens as soon as it lands. One whose code
 * cannot be fetched closes and says so, with the reload that cures it (the
 * browser remembers a failed module for the life of the page: `RouteChunk`).
 */
function overlay<P extends object>(
    source: OnDemand<ComponentType<P>>,
    // `open`: somebody is waiting for it. `close`: takes the request back.
    ask: (props: P) => { open: boolean; close?: () => void },
    waiting?: (props: P) => ReactNode,
) {
    return function Overlay(props: P) {
        const { t } = useTranslation();
        const addToast = useStore(s => s.addToast);
        const { open, close } = ask(props);
        const { code: Loaded, error } = useOnDemand(source, open);
        const failed = open && error != null;
        useEffect(() => {
            if (!failed) return;
            source.forget();
            close?.();
            void confirmUnreachable();
            void checkFreshness(true);
            addToast('error', t("Could not load this view"), undefined, { label: t("Reload"), run: () => void reloadOntoNewBuild() });
            // Once per failure: `close` is a new function on every render.
            // eslint-disable-next-line react-hooks/exhaustive-deps
        }, [failed]);
        if (Loaded) return <Loaded {...props} />;
        return open && !failed ? waiting?.(props) ?? null : null;
    };
}

type Assistant = typeof import('./AssistantDrawer')['default'];
type Mastery = typeof import('./MasteryGateModal')['default'];
type Placement = typeof import('./PlacementModal')['default'];
type Anki = typeof import('./AnkiImportModal')['default'];
/** A run through a topic's cards. */
type CardsRun = typeof import('./feed/CardsOverPage')['default'];
/** The preview of a course's update. */
type CourseUpdate = ComponentType<{ open: boolean; onClose: () => void }>;
type Explain = typeof import('./SelectionExplain')['default'];
type Activity = typeof import('./feed/TodayActivityModal')['default'];
type TaskDetail = typeof import('./TaskDetailModal')['default'];
type TaskFailure = typeof import('./TaskFailureModal')['default'];

/** The panel once KaTeX's faces are here too, so a formula in it does not change
 *  width a moment after it is drawn (`feed/feedCards.tsx` does the same). */
const withFonts = async <M,>(code: Promise<{ default: M }>): Promise<M> => {
    const { default: panel } = await code;
    await mathFonts();
    return panel;
};

const assistant = onDemand<Assistant>(() => withFonts(import('./AssistantDrawer')));
const mastery = onDemand<Mastery>(() => withFonts(import('./MasteryGateModal')));
const placement = onDemand<Placement>(() => withFonts(import('./PlacementModal')));
const anki = onDemand<Anki>(() => withFonts(import('./AnkiImportModal')));
const cardsRun = onDemand<CardsRun>(() => withFonts(import('./feed/CardsOverPage')));
const courseUpdate = onDemand<CourseUpdate>(async () => (await import('./CourseUpdateModal')).default);
const explain = onDemand<Explain>(() => withFonts(import('./SelectionExplain')));
const activity = onDemand<Activity>(() => withFonts(import('./feed/TodayActivityModal')));
const taskDetail = onDemand<TaskDetail>(() => import('./TaskDetailModal').then(m => m.default));
const taskFailure = onDemand<TaskFailure>(() => import('./TaskFailureModal').then(m => m.default));

/**
 * The assistant's panel while its code is on the way: the same surface in the
 * same place, its mark and name too, so the panel fills in rather than arriving. With its Close, since
 * on a phone it covers the page and a slow connection may keep it waiting.
 */
function AssistantOnItsWay({ docked, width, onClose }: ComponentProps<Assistant>) {
    const { t } = useTranslation();
    // Over the page it is a dialog already: Escape and Back close it.
    const ref = useRef<HTMLDivElement>(null);
    useDialogFocus(!docked, ref, { onEscape: onClose });
    const panel = (
        <aside
            aria-label={t("Assistant")}
            aria-busy="true"
            className={`relative h-full min-h-0 safe-pt-0 safe-pb-0 safe-pe-0 bg-surface border-s border-line flex flex-col ${docked ? 'shrink-0' : 'w-full sm:w-[28rem] max-w-full shadow-2xl'}`}
            style={docked ? { width } : undefined}
        >
            <AssistantHeader status={null} loading>
                <IconButton size="sm" onClick={onClose} label={t("Close assistant")} tooltip={false} icon={<X className="w-5 h-5" />} />
            </AssistantHeader>
            <div className="flex-1 flex items-center justify-center">
                <Loader2 className="w-5 h-5 animate-spin text-normal" aria-hidden="true" />
            </div>
        </aside>
    );
    if (docked) return panel;
    return (
        <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={t("Assistant")} className="fixed inset-0 z-50 flex justify-end safe-ps-0 outline-none">
            <div className="absolute inset-0 bg-scrim" onClick={onClose} aria-hidden="true" />
            {panel}
        </div>
    );
}

/** A second press on what opened a dialog lands beside it: not a wish to close. */
const SECOND_PRESS_MS = 1000;

/** A dialog on its way: said, and taken back with Escape, Back or a press beside it. */
function DialogOnItsWay({ onClose }: { onClose: () => void }) {
    const { t } = useTranslation();
    const ref = useRef<HTMLDivElement>(null);
    useDialogFocus(true, ref, { onEscape: onClose });
    const shownAt = useRef(Infinity);
    useEffect(() => { shownAt.current = performance.now(); }, []);
    const beside = () => { if (performance.now() - shownAt.current > SECOND_PRESS_MS) onClose(); };
    return (
        <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={t("Loading…")} className="fixed inset-0 z-[55] flex items-center justify-center safe-p-4 outline-none">
            <div className="absolute inset-0 bg-scrim" onClick={beside} aria-hidden="true" />
            <p className="relative flex items-center gap-3 px-5 py-4 rounded-xl shadow-2xl bg-surface border border-line text-normal">
                <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" /> {t("Loading…")}
            </p>
        </div>
    );
}

export const AssistantDrawer = overlay<ComponentProps<Assistant>>(assistant, p => ({ open: p.open, close: p.onClose }), p => <AssistantOnItsWay {...p} />);
export const MasteryGateModal = overlay<ComponentProps<Mastery>>(mastery, p => ({ open: p.isOpen, close: p.onClose }), p => <DialogOnItsWay onClose={p.onClose} />);
export const PlacementModal = overlay<ComponentProps<Placement>>(placement, p => ({ open: p.isOpen, close: p.onClose }), p => <DialogOnItsWay onClose={p.onClose} />);
export const CardsOverPage = overlay<ComponentProps<CardsRun>>(cardsRun, p => ({ open: true, close: p.onClose }), p => <DialogOnItsWay onClose={p.onClose} />);
const CourseUpdateOverPage = overlay(courseUpdate, p => ({ open: p.open, close: p.onClose }), p => <DialogOnItsWay onClose={p.onClose} />);
/** Opened by the import doors through the store, so it is asked for there too. */
export function CourseUpdateModal() {
    const open = useStore(s => s.courseUpdate != null);
    const close = useStore(s => s.closeCourseUpdate);
    return <CourseUpdateOverPage open={open} onClose={close} />;
}
export const AnkiImportModal = overlay<ComponentProps<Anki>>(anki, p => ({ open: p.open, close: p.onClose }), p => <DialogOnItsWay onClose={p.onClose} />);
export const TodayActivityModal = overlay<ComponentProps<Activity>>(activity, p => ({ open: true, close: p.onClose }), p => <DialogOnItsWay onClose={p.onClose} />);
export const TaskDetailModal = overlay<ComponentProps<TaskDetail>>(taskDetail, p => ({ open: true, close: p.onClose }), p => <DialogOnItsWay onClose={p.onClose} />);
export const TaskFailureModal = overlay<ComponentProps<TaskFailure>>(taskFailure, p => ({ open: true, close: p.onClose }), p => <DialogOnItsWay onClose={p.onClose} />);

/** Waits for a selection, not a press: nobody is kept waiting, so nothing is
 *  said when it is late. A first selection made before its code asks for it. */
export function SelectionExplain() {
    const { code: Loaded } = useOnDemand(explain, false);
    useEffect(() => {
        if (Loaded) return;
        const ask = () => { if (!document.getSelection()?.isCollapsed) void explain.preload(); };
        document.addEventListener('selectionchange', ask);
        return () => document.removeEventListener('selectionchange', ask);
    }, [Loaded]);
    // It listens for a change of selection, and the one that asked for it is
    // already made: said again, so the first selection is offered Explain too.
    useEffect(() => {
        if (Loaded && document.getSelection()?.isCollapsed === false) document.dispatchEvent(new Event('selectionchange'));
    }, [Loaded]);
    return Loaded ? <Loaded /> : null;
}

/** What a course page opens, fetched after the rest: the page asks for it later. */
export async function preloadCourseOverlays(): Promise<void> {
    await Promise.all([cardsRun, courseUpdate].map(o => o.preload()));
}

/**
 * Fetch it all ahead of need, the stream's cards first: they are what a new
 * course shows. A failure is left to the opening that needs it.
 */
export async function preloadOverlays(): Promise<void> {
    await cardCode.preload();
    await Promise.all([assistant, explain, mastery, placement, activity, anki, taskDetail, taskFailure].map(o => o.preload()));
}
