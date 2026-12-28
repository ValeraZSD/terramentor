// A finished or archived course on the Projects page's
// Finished and Archived views: the small card (CompactCard), since a record
// needs its name, what it was, when it ended and the way back, not a plan.
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
    Archive, BookOpen, CheckCircle2, ExternalLink, MoreVertical,
    Layers, RotateCcw, Trash2, Trophy,
} from 'lucide-react';
import { cardsOrWaiting, countsInCards } from '../../utils/projectShape';
import { useStore } from '../../store';
import type { Project } from '../../types';
import { IconButton } from '../ui/Button';
import { MenuItem, MenuPopover, menuTriggerKeys } from '../ui/Popover';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { dayLabel } from '../../utils/locale';
import { useServerDown } from '../../hooks/useServerDown';
import { AwayCard } from './AwayCard';
import { CompactCard } from './CompactCard';
import { useCourseDownload } from './download';
import { SOURCE_ICON, madeFrom, sourceOf } from './madeFrom';

/** `away`: it is not on this device, and the computer cannot be reached. */
export function RecordCard({ project, away = false, onChanged }: { project: Project; away?: boolean; onChanged?: () => void }) {
    const { t } = useTranslation();
    const num = useNumberFormat();
    const openProject = useStore(s => s.openProject);
    const updateProject = useStore(s => s.updateProject);
    const deleteProject = useStore(s => s.deleteProject);
    const openCompletion = useStore(s => s.openCompletion);
    const showConfirm = useStore(s => s.showConfirm);
    const down = useServerDown();
    const [menuOpen, setMenuOpen] = useState(false);
    if (away && menuOpen) setMenuOpen(false);
    const menuRef = useRef<HTMLButtonElement>(null);
    const download = useCourseDownload(project, { menuRef, close: () => setMenuOpen(false) });

    const from = madeFrom(project);
    const source = sourceOf(project);
    const archived = project.status === 'archived';
    const done = project.completed_topic_count ?? 0;
    const total = project.topic_count ?? 0;
    // A deck is measured in cards, as on its Active card (`countsInCards`): a
    // collection with no topics would otherwise read "0 / 0 topics".
    const cards = project.card_count ?? 0;
    const isDeck = countsInCards({ teaches: project.teaches, topics: total, cards: cardsOrWaiting(project) });
    const allDone = !isDeck && total > 0 && done >= total;

    const setStatus = async (status: 'active' | 'completed' | 'archived') => {
        setMenuOpen(false);
        if (await updateProject(project.id, { status })) onChanged?.();
    };
    const remove = async () => {
        setMenuOpen(false);
        const confirmed = await showConfirm({
            title: t("Delete Course"),
            message: t("Delete \"{{name}}\" and all its contents? You can bring it back from Recently deleted in Settings.", { name: project.name }),
            confirmLabel: t("Delete"),
            variant: 'danger',
        });
        if (!confirmed) return;
        await deleteProject(project.id);
        onChanged?.();
    };

    // What it was, then how it ended, a line each: a record needs no ring and
    // no button (every ring in Finished would read 100%), so the card stays
    // short. One shared line cut most sites to "howtomechatr…" beside the date.
    // A source with no name to show still has its kind's icon (an older import).
    const KindIcon = source ? source.Icon : (from?.kind && SOURCE_ICON[from.kind]) || (isDeck ? Layers : BookOpen);
    const what = source?.name ?? (from?.kind === 'topic' ? t("Written from its title") : isDeck ? t("Deck") : t("Course"));
    // Finished: when, if every topic was done; how far, if it was filed early
    // or put away.
    const day = project.last_done_at ? dayLabel(project.last_done_at) : '';
    const when = !archived && allDone && day
        ? t("Finished {{date}}", { date: day })
        : isDeck && cards === 0 ? t("No cards yet") : isDeck
            ? t("{{value}} / {{value2}} cards met", { count: cards, value: num(project.seen_card_count ?? 0), value2: num(cards) })
            : t("{{done}} / {{total}} topics", { count: total, done: num(done), total: num(total) });
    const meta = (
        <span className="flex flex-col min-w-0">
            <span className="flex items-center gap-1.5 min-w-0">
                <KindIcon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span dir="auto" className="truncate" title={what}>{what}</span>
            </span>
            {download.row ?? (
                <span className="flex flex-wrap gap-x-3 min-w-0">
                    <span className="truncate">{when}</span>
                    {download.mark}
                </span>
            )}
        </span>
    );

    const restore = <MenuItem disabled={down} icon={<RotateCcw className="w-4 h-4" />} onSelect={() => void setStatus('active')}>{t("Move to active")}</MenuItem>;
    const menu = (
        <>
            <IconButton
                ref={menuRef}
                label={t("Course options")}
                tooltip={false}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                icon={<MoreVertical className="w-4 h-4" />}
                onClick={() => setMenuOpen(o => !o)}
                onKeyDown={menuTriggerKeys(() => setMenuOpen(true))}
            />
            <MenuPopover open={menuOpen} onClose={() => setMenuOpen(false)} anchorRef={menuRef} label={t("Course options")} align="end">
                {/* Archived: the way back comes first, it is why the view is opened. */}
                {archived && restore}
                {(allDone || project.status === 'completed') && (
                    <MenuItem disabled={down} icon={<Trophy className="w-4 h-4 text-amber-500" />} onSelect={() => { setMenuOpen(false); openCompletion(project.id); }}>{t("Summary")}</MenuItem>
                )}
                {source?.url && (
                    <MenuItem icon={<ExternalLink className="w-4 h-4" />} href={source.url} onSelect={() => setMenuOpen(false)}>{t("Open the source")}</MenuItem>
                )}
                {download.item}
                <div className="my-1 h-px bg-slate-100 dark:bg-slate-600" />
                {!archived && restore}
                {archived
                    ? <MenuItem disabled={down} icon={<CheckCircle2 className="w-4 h-4 text-emerald-500" />} onSelect={() => void setStatus('completed')}>{t("Mark completed")}</MenuItem>
                    : <MenuItem disabled={down} icon={<Archive className="w-4 h-4" />} onSelect={() => void setStatus('archived')}>{t("Archive")}</MenuItem>}
                <div className="my-1 h-px bg-slate-100 dark:bg-slate-600" />
                <MenuItem disabled={down} tone="danger" icon={<Trash2 className="w-4 h-4" />} onSelect={() => void remove()}>{t("Delete")}</MenuItem>
            </MenuPopover>
        </>
    );

    if (away) return <AwayCard course={project} row={download.row} />;
    return (
        <CompactCard
            data={archived ? 'archived' : 'finished'}
            color={project.color}
            icon={project.icon}
            name={project.name}
            meta={meta}
            menu={menu}
            onOpen={() => void openProject(project.id)}
        />
    );
}
