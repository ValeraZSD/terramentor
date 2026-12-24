import { useRef, type ReactNode, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Download, Loader2, RotateCcw, Square, Trash2 } from 'lucide-react';
import { useStore } from '../../store';
import { useAppNavigate } from '../../hooks/useAppNavigate';
import { useFocusGoesTo } from '../../hooks/useFocusGoesTo';
import { useServerDown } from '../../hooks/useServerDown';
import { canKeep, type HeldCourse, type NotKept } from '../../offline/courses';
import { useDownload, useHeld, useUnderway } from '../../offline/downloads';
import { setAutomatic, tryAgain, useAutomatic } from '../../offline/keepAll';
import { uiLocale } from '../../utils/locale';
import { num } from '../../utils/numberFormat';
import { settingTargetId } from '../../utils/settingTarget';
import { isThisComputer, REMOTE_ACCESS_GUIDE } from '../../utils/thisComputer';
import { download, limitsOf, removeDownload, sizeOf, stop, wayOut, WHY } from '../projects/download';
import ActionLine, { ACTION_LINE_TEXT } from '../ui/ActionLine';
import { Button, ButtonLink } from '../ui/Button';
import { ListSection } from '../ui/List';
import { SettingNote, SettingRow } from '../ui/SettingRow';
import Switch from '../ui/Switch';

type Named = { id: number; name: string };

/** `page`: where the focus goes when the row goes with it. */
function Row({ name, button, children, more, page }: { name: string; button: ReactNode; children: ReactNode; more?: string; page: RefObject<HTMLElement | null> }) {
    const ref = useFocusGoesTo<HTMLLIElement>(page);
    return (
        <li ref={ref} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-gutter py-row">
            <div className={ACTION_LINE_TEXT}>
                <p className="break-words font-medium text-strong"><bdi>{name}</bdi></p>
                {children}
                {more && <p className="text-sm text-muted">{more}</p>}
            </div>
            {button && <ActionLine>{button}</ActionLine>}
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

/** On its way, or not arrived: what its card says of it. */
function UnderwayRow({ course, page }: { course: Named; page: RefObject<HTMLElement | null> }) {
    const { t } = useTranslation();
    const going = useDownload(course.id);
    const down = useServerDown();
    if (!going) return null;
    if (going.is === 'failed') {
        const way = wayOut(going.why, () => void download(course));
        return (
            <Row name={course.name} page={page} button={way && (
                <Button disabled={down} aria-label={`${way.label}: ${course.name}`} icon={<RotateCcw className="w-4 h-4" aria-hidden="true" />} onClick={way.run}>{way.label}</Button>
            )}>
                <p role="alert" className="text-sm text-warning">{WHY[going.why]()}</p>
            </Row>
        );
    }
    const Icon = going.is === 'running' ? Loader2 : Download;
    return (
        <Row name={course.name} page={page} button={
            <Button aria-label={`${t("Stop")}: ${course.name}`} icon={<Square className="w-3 h-3 fill-current" aria-hidden="true" />} onClick={() => stop(course.id)}>{t("Stop")}</Button>
        }>
            <p className="flex items-center gap-1.5 text-sm tabular-nums text-muted">
                <Icon className={`w-3.5 h-3.5 shrink-0 ${going.is === 'running' ? 'animate-spin' : ''}`} aria-hidden="true" />
                {going.is === 'running' ? t("Downloading {{percent}}%", { percent: num(going.percent) }) : t("Waiting its turn")}
            </p>
        </Row>
    );
}

/**
 * Settings → Library & about → Downloads: the courses this device has with it,
 * how large each is, what of it still needs the computer, and the way to
 * remove one. A course is downloaded from its card (projects/download.tsx), or
 * by itself in the app on the Home Screen (offline/keepAll.ts), which has the
 * switch for that here; one on its way stands here too, and has its place in
 * the list already.
 */
export default function DownloadsSection({ active }: { active: boolean }) {
    const { t } = useTranslation();
    const navigate = useAppNavigate();
    const projects = useStore(s => s.projects);
    const held = useHeld();
    const underway = useUnderway();
    const automatic = useAutomatic();
    const section = useRef<HTMLElement>(null);

    // Drawn only while it is looked at: a download that a screen follows says
    // its end there, and this page stays mounted behind the others.
    const going: Named[] = active ? projects.filter(p => underway.includes(p.id)) : [];
    const rows: (Named & { here?: HeldCourse })[] = [...going, ...held.filter(c => !underway.includes(c.id)).map(here => ({ id: here.id, name: here.name, here }))]
        .sort((a, b) => a.name.localeCompare(b.name, uiLocale()));

    const remove = async (course: HeldCourse) => {
        // The button that had the focus went with its row.
        if (await removeDownload(course)) section.current?.focus({ preventScroll: true });
    };

    const here = isThisComputer(window.location.hostname);
    const none: { text: string; action?: ReactNode } = here ? {
        text: t("Every course is on this computer already. To study away from it, open Terramentor on your phone and download a course there."),
        action: <Button onClick={() => navigate('/settings#devices')}>{t("Connect a phone")}</Button>,
    } : !window.isSecureContext ? {
        text: t("A browser keeps courses only from a secure address, one that starts with https. This device opens Terramentor over http. Tailscale gives your computer a secure address."),
        action: <ButtonLink href={REMOTE_ACCESS_GUIDE} target="_blank" rel="noopener noreferrer">{t("How to set it up")}</ButtonLink>,
    } : !canKeep() ? { text: WHY.unsupported() } : automatic && automatic !== 'off' ? { text: t("Nothing downloaded yet.") } : {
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
                        hint={automatic === 'data' ? t("Paused while Data Saver is on.") : t("Keeps every active course on this device.")}
                        control={<Switch checked={automatic !== 'off'} onChange={on => { setAutomatic(on); }} label={t("Automatic downloads")} />}
                    />
                    {(automatic === 'room' || automatic === 'newer' || automatic === 'unsupported') && <Halted why={automatic} page={section} />}
                </ListSection>
            )}
            {rows.length > 0 && (
                <div className="mb-2 px-1">
                    <SettingNote>{t("Downloaded courses open on this device without a connection. They are brought up to date whenever your computer can be reached.")}</SettingNote>
                </div>
            )}
            <div className="bg-surface rounded-xl shadow-sm">
                {rows.length > 0 ? (
                    <ul className="divide-y divide-hairline">
                        {rows.map(r => (r.here ? (
                            <Row
                                key={r.id}
                                name={r.name}
                                page={section}
                                more={limitsOf(r.here).join(' ')}
                                button={<Button aria-label={`${t("Remove")}: ${r.name}`} icon={<Trash2 className="w-4 h-4" aria-hidden="true" />} onClick={() => void remove(r.here!)}>{t("Remove")}</Button>}
                            >
                                <p className="text-sm tabular-nums text-muted">{sizeOf([r.here])}</p>
                            </Row>
                        ) : <UnderwayRow key={r.id} course={r} page={section} />))}
                    </ul>
                ) : (
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-gutter py-row">
                        <p className={`${ACTION_LINE_TEXT} text-sm text-muted`}>{none.text}</p>
                        {none.action && <ActionLine>{none.action}</ActionLine>}
                    </div>
                )}
                {held.length > 1 && (
                    <p className="border-t border-hairline px-gutter py-row text-sm text-muted">{t("{{count}} courses downloaded, {{size}}", { count: held.length, size: sizeOf(held) })}</p>
                )}
            </div>
        </section>
    );
}
