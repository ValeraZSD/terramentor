// Taking a course along, on its card: the item in the card's menu, the row
// that says how the download goes, and the word on a course that is here.
// Both cards draw it from this one hook, an active course's (ProjectCard) and
// a finished one's (RecordCard).
import type { ReactNode, RefObject } from 'react';
import { CircleAlert, CircleArrowDown, CircleMinus, Download, Loader2, RotateCcw, Square } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import i18n from '../../i18n';
import { useStore } from '../../store';
import { heldCourses, removeCourse, type HeldCourse } from '../../offline/courses';
import { canDownload, downloadOf, isWatched, startDownload, stopDownload, useDownload, useHeld, type Download as Going } from '../../offline/downloads';
import { automatic, leaveOut, letIn, useToCome } from '../../offline/keepAll';
import { countAnswers, waitingAnswers } from '../../offline/answerStore';
import { useFocusGoesTo } from '../../hooks/useFocusGoesTo';
import { useServerDown } from '../../hooks/useServerDown';
import { announce } from '../../utils/a11y';
import { sizeLabel } from '../../utils/attachments';
import { isolate } from '../../utils/direction';
import { iosBrowserTab } from '../../utils/homeScreen';
import { installNewBuild } from '../../utils/installUpdate';
import { num } from '../../utils/numberFormat';
import { serverDown } from '../../utils/serverReach';
import { Button } from '../ui/Button';
import { MenuItem } from '../ui/Popover';

type Course = { id: number; name: string };
type Why = Extract<Going, { is: 'failed' }>['why'];

export const WHY: Record<Why, () => string> = {
    room: () => (heldCourses().length
        ? i18n.t("Not enough space on this device. Remove a download or free some space.")
        : i18n.t("Not enough space on this device. Free some space.")),
    newer: () => i18n.t("Downloads need the latest version of the app. Reload to get it."),
    unsupported: () => i18n.t("This browser cannot keep a course on this device."),
    lost: () => i18n.t("Could not download it."),
};
/** The one thing to do about it; `again`: of whichever it was. */
export const wayOut = (why: Why, again: () => void) => (why === 'unsupported' ? undefined
    : why === 'newer' ? { label: i18n.t("Reload"), run: () => void installNewBuild() }
        : { label: i18n.t("Try again"), run: again });

/** What these courses take up here. */
export const sizeOf = (courses: readonly HeldCourse[]): string => sizeLabel(courses.reduce((all, c) => all + c.size, 0), n => num(n));

/** Are there lessons in it that are still to be written? */
export const isUnwritten = ({ holds }: HeldCourse): boolean => !!holds && holds.lessons < holds.topics;

/** What of a course that is here still needs the computer, a sentence each. */
function limitsOf(course: HeldCourse): string[] {
    const { topics = 0, lessons = 0, files = false } = course.holds ?? {};
    return [
        isUnwritten(course) && i18n.t("Lessons written so far: {{lessons}} of {{total}}. Writing the rest needs your computer.", { lessons: num(lessons), total: num(topics) }),
        files && i18n.t("Pictures and sounds need a connection."),
    ].filter(s => s !== false);
}

export async function download(course: Course): Promise<void> {
    const { addToast } = useStore.getState();
    letIn(course.id);
    const end = await startDownload(course.id);
    if (!end) return;
    // Its card says how it ended, where there is one on the screen.
    const shown = isWatched(course.id);
    if ('why' in end) {
        if (!shown) addToast('error', [i18n.t("“{{name}}” was not downloaded.", { name: isolate(course.name) }), end.why !== 'lost' && WHY[end.why]()].filter(Boolean).join(' '), undefined, wayOut(end.why, () => void download(course)));
        return;
    }
    // What is missing without the computer is said in full, for whoever is about to leave with it.
    const limits = limitsOf(end.course), said = [i18n.t("“{{name}}” is downloaded.", { name: isolate(end.course.name) }), ...limits].join(' ');
    if (shown && !limits.length) announce(said);
    else addToast('success', said);
}

/** A tab on an iPhone is the wrong place for it: Safari clears what a site keeps after a week without a visit, and the Home Screen app has its own. */
async function ask(course: Course): Promise<void> {
    if (iosBrowserTab() && !await useStore.getState().showConfirm({
        title: i18n.t("First, add it to the Home Screen"),
        message: i18n.t("Safari deletes a tab's downloads after a week without a visit, and they do not move to the app on the Home Screen. Tap Share (the square with an arrow). If you don't see it, first open the menu next to the address. Then tap Add to Home Screen and open the new Terramentor icon. Your active courses download there automatically."),
        confirmLabel: i18n.t("Download here anyway"),
        cancelLabel: i18n.t("Got it"),
        advise: 'cancel',
    })) return;
    await download(course);
}

/** Do courses come here by themselves, whatever stands in their way now? */
const comeAlone = () => ![null, 'off'].includes(automatic());

/** By hand: it does not start again by itself. Undo leaves it as it was: one that came by itself has its place among those again, and nothing says how it went. */
export function stop(course: Course): void {
    const going = downloadOf(course.id), asked = !!going && !(going.is !== 'failed' && going.quiet);
    leaveOut(course.id);
    stopDownload(course.id);
    if (comeAlone()) useStore.getState().addToast('info', i18n.t("Download stopped. “{{name}}” won't be downloaded automatically.", { name: isolate(course.name) }),
        undefined, { label: i18n.t("Undo"), run: () => { if (asked) void download(course); else letIn(course.id); } });
}

/** Asked first, everywhere it can be pressed. True: it is gone. */
export async function removeDownload({ id, uuid, name }: HeldCourse): Promise<boolean> {
    const { showConfirm, addToast } = useStore.getState();
    const waiting = countAnswers(waitingAnswers());
    const yes = await showConfirm({
        title: i18n.t("Remove this download?"),
        message: [
            i18n.t("“{{name}}” stays on your computer. Without a connection it no longer opens on this device.", { name: isolate(name) }),
            comeAlone() && i18n.t("It won't be downloaded again automatically."),
            serverDown() && i18n.t("You can't download it again until your computer can be reached."),
            waiting > 0 && i18n.t("{{value}} answers still to be sent are kept.", { count: waiting, value: num(waiting) }),
        ].filter(Boolean).join(' '),
        confirmLabel: i18n.t("Remove"),
        variant: 'warning',
    });
    if (!yes) return false;
    try {
        leaveOut(id);
        await removeCourse(uuid);
        addToast('success', i18n.t("Download removed"));
        return true;
    } catch (e) {
        addToast('error', i18n.t("Could not remove it"), (e as Error).message);
        return false;
    }
}

/** Both buttons of a download go with what they are about, and the focus to the card's menu. */
interface Ends { course: Course; menuRef: RefObject<HTMLButtonElement | null> }

function StopButton({ course, menuRef }: Ends) {
    const { t } = useTranslation();
    const ref = useFocusGoesTo<HTMLButtonElement>(menuRef);
    return (
        // As high as the line it is in, where a finger does not need more: the card does not grow by it.
        <Button
            ref={ref}
            size="sm"
            className="-my-1.5 touch:my-0"
            aria-label={`${t("Stop")}: ${course.name}`}
            icon={<Square className="w-3 h-3 fill-current" aria-hidden="true" />}
            onClick={e => { e.stopPropagation(); stop(course); }}
        >
            {t("Stop")}
        </Button>
    );
}

function WayOut({ course, menuRef, way }: Ends & { way: NonNullable<ReturnType<typeof wayOut>> }) {
    const ref = useFocusGoesTo<HTMLButtonElement>(menuRef);
    const down = useServerDown();
    return (
        <Button
            ref={ref}
            size="sm"
            disabled={down}
            title={`${way.label}: ${course.name}`}
            icon={<RotateCcw className="w-4 h-4" aria-hidden="true" />}
            onClick={e => { e.stopPropagation(); way.run(); }}
        >
            {way.label}
        </Button>
    );
}

/** A word on the course, after its counts. */
const MARK = 'inline-flex items-center gap-1 whitespace-nowrap align-bottom';

/**
 * `item`: for the card's menu, which `close` shuts. `row`: in place of the
 * course's counts while there is something to say; how far a download is stands
 * there, and the card's bar stays the course's own. `mark`: the course is here,
 * or so many of its lessons: "Downloaded" on one with a lesson for 4 of its 24
 * topics promised the rest. One that nobody asked for says how far it is in that
 * place too, with its Stop in the menu: a row for it moved every card below it,
 * twice for each course, under the finger of whoever was reading. It says so from
 * the start, while it waits for the others: the word may take a line of its own.
 */
export function useCourseDownload(course: Course, { menuRef, close }: { menuRef: RefObject<HTMLButtonElement | null>; close: () => void }): { item: ReactNode; row: ReactNode; mark: ReactNode } {
    const { t } = useTranslation();
    const down = useServerDown();
    const comes = useToCome().includes(course.id);
    const going = useDownload(course.id) ?? (comes ? { is: 'waiting', quiet: true } as const : undefined);
    const held = useHeld().find(c => c.id === course.id);

    if (going?.is === 'waiting' || going?.is === 'running') {
        const icon = going.is === 'running'
            ? <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
            : <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
        const says = going.is === 'running' ? t("Downloading {{percent}}%", { percent: num(going.percent) }) : t("Waiting its turn");
        if (going.quiet) return {
            item: <MenuItem icon={<Square className="w-4 h-4 p-0.5 fill-current" />} onSelect={e => { e.stopPropagation(); close(); stop(course); }}>{t("Stop download")}</MenuItem>,
            row: null,
            mark: <span data-downloading="" className={`${MARK} tabular-nums`}>{icon} {says}</span>,
        };
        const row = (
            // Neutral, not the course's colour: on a rust-coloured course "Waiting its turn" read as an error.
            <span data-row="download" className="flex flex-1 flex-wrap items-center gap-x-3 gap-y-2 min-w-0">
                <span className="flex items-center gap-1.5 min-w-0">{icon}<span className="min-w-0 tabular-nums">{says}</span></span>
                <StopButton course={course} menuRef={menuRef} />
            </span>
        );
        return { item: null, row, mark: null };
    }

    const item = held ? (
        <MenuItem icon={<CircleMinus className="w-4 h-4" />} onSelect={e => { e.stopPropagation(); close(); void removeDownload(held); }}>{t("Remove download")}</MenuItem>
    ) : canDownload() ? (
        <MenuItem disabled={down} icon={<Download className="w-4 h-4" />} onSelect={e => { e.stopPropagation(); close(); void ask(course); }}>{t("Download")}</MenuItem>
    ) : null;
    const mark = held && (
        <span data-downloaded="" className={MARK}>
            <CircleArrowDown className="w-3.5 h-3.5 shrink-0" aria-hidden="true" /> {isUnwritten(held) ? t("{{count}} lessons downloaded", { count: held.holds?.lessons ?? 0 }) : t("Downloaded")}
        </span>
    );
    if (going?.is !== 'failed') return { item, row: null, mark };

    const way = wayOut(going.why, () => void download(course));
    const row = (
        // The button after a short text, under a long one.
        <span data-row="download" className="flex flex-1 flex-wrap items-center gap-x-3 gap-y-2 min-w-0">
            <span role="alert" className="flex items-start gap-1.5 min-w-0 text-warning">
                <CircleAlert className="w-3.5 h-3.5 mt-[0.2em] shrink-0" aria-hidden="true" /> <span className="min-w-0">{WHY[going.why]()}</span>
            </span>
            {way && <WayOut course={course} menuRef={menuRef} way={way} />}
        </span>
    );
    return { item, row, mark };
}
