import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Download, Loader2, RotateCcw, Square, Trash2 } from 'lucide-react';
import { useStore } from '../../store';
import { useAppNavigate } from '../../hooks/useAppNavigate';
import { useFocusGoesTo } from '../../hooks/useFocusGoesTo';
import { useServerDown } from '../../hooks/useServerDown';
import { canKeep, libraryNames, type HeldCourse, type NotKept } from '../../offline/courses';
import { useDownload, useHeld, useUnderway } from '../../offline/downloads';
import { coursesKnown, isStudied, setAutomatic, tryAgain, useAutomatic, useToCome } from '../../offline/keepAll';
import { uiLocale } from '../../utils/locale';
import { num } from '../../utils/numberFormat';
import { settingTargetId } from '../../utils/settingTarget';
import { isThisComputer, REMOTE_ACCESS_GUIDE } from '../../utils/thisComputer';
import { download, isUnwritten, removeDownload, sizeOf, stop, wayOut, WHY } from '../projects/download';
import ActionLine, { ACTION_LINE_TEXT } from '../ui/ActionLine';
import { Button, ButtonLink } from '../ui/Button';
import { ListSection } from '../ui/List';
import { SettingRow } from '../ui/SettingRow';
import Switch from '../ui/Switch';
import { cx } from '../ui/vocabulary';
import type { Project } from '../../types';

/**
 * `ACTION_LINE_TEXT` for this list, a little narrower: at 12rem the buttons went
 * under the names on every phone, and a list of ten courses was three screens.
 * Narrower still, and a long word of a name lost its last letter to the next line.
 */
const ROW_TEXT = 'min-w-0 flex-[999_1_10.75rem]';

/** One known by its name alone has no `uuid`. */
type Listed = Pick<Project, 'id' | 'name' | 'uuid' | 'creation_state'> & { status?: string };

/**
 * `words`: what the rows' buttons say. Each is as wide as the longest of them:
 * at their own widths they ended the names above each other at three places, and
 * in German one stood beside its course and the next one under it. The way out of
 * a failure is wider where its words are: it is one row's, for a while.
 * `page`: where the focus goes when the button goes with it, or is greyed under it.
 */
function RowButton({ label, words, name, icon, disabled, onClick, page }: { label: string; words: string[]; name: string; icon: ReactNode; disabled?: boolean; onClick: () => void; page: RefObject<HTMLElement | null> }) {
    const ref = useFocusGoesTo<HTMLButtonElement>(page);
    useLayoutEffect(() => { if (disabled && ref.current === document.activeElement) page.current?.focus({ preventScroll: true }); }, [disabled, ref, page]);
    return (
        <ActionLine>
            <Button ref={ref} disabled={disabled} aria-label={`${label}: ${name}`} onClick={onClick}>
                <span className="grid">
                    {[...new Set([...words, label])].map(w => <span key={w} className={cx('col-start-1 row-start-1 flex items-center justify-center gap-1.5', w !== label && 'invisible')}>{icon}{w}</span>)}
                </span>
            </Button>
        </ActionLine>
    );
}

/**
 * One course, in the one row it keeps whatever becomes of it: `here`, on its way,
 * to come after another one (`comes`), or none of these. The button that had the
 * focus is still the one in its place then. `stuck`: none can come, and the way
 * out is over the list.
 */
function CourseRow({ course, here, comes, stuck, words, page }: { course: Listed; here?: HeldCourse; comes: boolean; stuck: boolean; words: string[]; page: RefObject<HTMLElement | null> }) {
    const { t } = useTranslation();
    const going = useDownload(course.id);
    const down = useServerDown();
    const failed = going?.is === 'failed' ? going.why : null;
    const icon = (Icon: typeof Download) => <Icon className="w-4 h-4" aria-hidden="true" />;

    let says: ReactNode, button: { label: string; icon: ReactNode; disabled?: boolean; onClick: () => void } | undefined;
    if (failed) {
        const way = wayOut(failed, () => void download(course));
        says = <p role="alert" className="text-sm text-warning">{WHY[failed]()}</p>;
        button = way && { label: way.label, icon: icon(RotateCcw), disabled: down, onClick: way.run };
    } else if (going || (comes && !here)) {
        const percent = going?.is === 'running' ? going.percent : null;
        const Icon = percent === null ? Download : Loader2;
        says = (
            <p className="flex items-center gap-1.5 text-sm tabular-nums text-muted">
                <Icon className={`w-3.5 h-3.5 shrink-0 ${percent === null ? '' : 'animate-spin'}`} aria-hidden="true" />
                {percent === null ? t("Waiting its turn") : t("Downloading {{percent}}%", { percent: num(percent) })}
            </p>
        );
        button = { label: t("Stop"), icon: <Square className="w-4 h-4 p-0.5 fill-current" aria-hidden="true" />, onClick: () => stop(course) };
    } else if (here) {
        const { topics = 0, lessons = 0 } = here.holds ?? {};
        says = <>
            <p className="text-sm tabular-nums text-muted">{sizeOf([here])}</p>
            {isUnwritten(here) && <p className="text-sm tabular-nums text-muted">{t("{{lessons}} of {{total}} lessons written", { count: topics, lessons: num(lessons), total: num(topics) })}</p>}
        </>;
        button = { label: t("Remove"), icon: icon(Trash2), onClick: () => void removeDownload(here) };
    } else {
        says = <p className="text-sm text-muted">{t("Not downloaded")}</p>;
        button = stuck ? undefined : { label: t("Download"), icon: icon(Download), disabled: down || !course.uuid, onClick: () => void download(course) };
    }
    return (
        <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-gutter py-row">
            <div className={ROW_TEXT}>
                <p className="break-words font-medium text-strong"><bdi>{course.name}</bdi></p>
                {says}
            </div>
            {button && <RowButton name={course.name} words={words} page={page} {...button} />}
        </li>
    );
}

/** Why none comes by itself, until something is done about it. */
function Halted({ why, page }: { why: NotKept; page: RefObject<HTMLElement | null> }) {
    const ref = useFocusGoesTo<HTMLDivElement>(page);
    const down = useServerDown();
    const way = wayOut(why, tryAgain);
    return (
        <div ref={ref} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-gutter py-row">
            <p className={`${ACTION_LINE_TEXT} text-sm text-warning`}>{WHY[why]()}</p>
            {way && <ActionLine><Button disabled={down} icon={<RotateCcw className="w-4 h-4" aria-hidden="true" />} onClick={way.run}>{way.label}</Button></ActionLine>}
        </div>
    );
}

/**
 * Settings → Library & about → Downloads: the courses this device has with it,
 * how large each is and all of them are, what of them still needs the computer,
 * and the way to remove one. A course is downloaded from its card (projects/download.tsx); one
 * on its way stands here too, and has its place in the list already. The app on
 * the Home Screen brings them by itself (offline/keepAll.ts). It has the switch
 * for that here, and lists every course being studied: one that is not here was
 * otherwise nowhere to be seen, nor how to have it after all.
 */
export default function DownloadsSection({ active }: { active: boolean }) {
    const { t } = useTranslation();
    const navigate = useAppNavigate();
    const projects = useStore(s => s.projects);
    const held = useHeld();
    const underway = useUnderway();
    const automatic = useAutomatic();
    const toCome = useToCome();
    const loaded = useStore(s => s.projectsLoaded || s.projectsLoadError != null);
    const section = useRef<HTMLElement>(null);
    const stuck = automatic === 'room' || automatic === 'newer' || automatic === 'unsupported';

    const heldAs = (id: number) => held.find(c => c.id === id);
    const known: Listed[] = [...projects, ...held, ...(coursesKnown() ? [] : libraryNames())];
    const rows = known.filter((c, i) => known.findIndex(k => k.id === c.id) === i && (heldAs(c.id) || underway.includes(c.id) || (automatic && isStudied(c))))
        .sort((a, b) => a.name.localeCompare(b.name, uiLocale()) || a.id - b.id);

    const words = [t("Stop"), t("Remove"), ...(automatic ? [t("Download")] : [])];
    const limits = [
        held.some(isUnwritten) && t("Lessons that are not written yet need your computer."),
        held.some(c => c.holds?.files) && t("Pictures and sounds need a connection."),
    ].filter(Boolean).join(' ');

    const here = isThisComputer(window.location.hostname);
    const none: { text: string; action?: ReactNode } = here ? {
        text: t("Every course is on this computer already. To study away from it, open Terramentor on your phone and download a course there."),
        action: <Button onClick={() => navigate('/settings#devices')}>{t("Connect a phone")}</Button>,
    } : !window.isSecureContext ? {
        text: t("A browser keeps courses only from a secure address, one that starts with https. This device opens Terramentor over http. Tailscale gives your computer a secure address."),
        action: <ButtonLink href={REMOTE_ACCESS_GUIDE} target="_blank" rel="noopener noreferrer">{t("How to set it up")}</ButtonLink>,
    } : !canKeep() ? { text: WHY.unsupported() } : {
        text: t("Nothing downloaded yet. Open a course's menu on the Courses page and choose Download."),
        action: <Button onClick={() => navigate('/projects')}>{t("Go to Courses")}</Button>,
    };

    return (
        <section ref={section} id={settingTargetId('downloads')} tabIndex={-1} className="focus:outline-none">
            {automatic && (
                <ListSection>
                    <SettingRow
                        id={settingTargetId('automatic-downloads')}
                        label={t("Automatic downloads")}
                        hint={stuck ? undefined // The row under it says it.
                            : automatic === 'off' ? t("Downloaded courses stay on this device and are kept up to date. No others are downloaded automatically.")
                                : automatic === 'data' ? t("Paused while Data Saver is on.") : t("Downloads every active course, except those you stop or remove.")}
                        control={<Switch checked={automatic !== 'off'} onChange={on => { setAutomatic(on); }} label={t("Automatic downloads")} />}
                    />
                    {stuck && <Halted why={automatic} page={section} />}
                </ListSection>
            )}
            {rows.length > 0 ? (
                <ListSection
                    list
                    className="mb-0"
                    // There from the first row on: it takes no room of the list when the first course is here.
                    heading={held.length ? t("{{count}} courses downloaded, {{size}}", { count: held.length, size: sizeOf(held) }) : t("Nothing downloaded yet")}
                    intro={t("Downloaded courses open on this device without a connection. They are brought up to date whenever your computer can be reached.")}
                    // Under the list, for the same reason: it comes with the course it is about.
                    footer={limits}
                >
                    {/* Drawn only while they are looked at: a download that a screen follows says its
                        end there, and this page stays mounted behind the others. */}
                    {active && rows.map(r => <CourseRow key={r.id} course={r} here={heldAs(r.id)} comes={toCome.includes(r.id)} stuck={stuck} words={words} page={section} />)}
                </ListSection>
            ) : (loaded || !automatic) && ( // Which courses there are is not known yet: nothing, or it would say for a moment that there is none.
                <ListSection className="mb-0">
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-gutter py-row">
                        <p className={`${ACTION_LINE_TEXT} text-sm text-muted`}>{none.text}</p>
                        {none.action && <ActionLine>{none.action}</ActionLine>}
                    </div>
                </ListSection>
            )}
        </section>
    );
}
