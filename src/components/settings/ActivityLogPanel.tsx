import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { settingTargetId } from '../../utils/settingTarget';
import type { TFunction } from 'i18next';
import { ScrollText, RefreshCw, Download, Trash2 } from 'lucide-react';
import { api, type ConnectionKind } from '../../api';
import { k, currentLocale } from '../../i18n';
import { providerOf } from './connections/providers';
import { switchSaver } from '../../utils/switchSaver';
import { useStore } from '../../store';
import type { ActivityEvent, ActivityStats } from '../../types';
import { Button, ButtonLink, IconButton } from '../ui/Button';
import ActionLine, { ACTION_LINE_TEXT } from '../ui/ActionLine';
import Switch from '../ui/Switch';
import SegmentedControl from '../ui/SegmentedControl';
import ScrollShade from '../ui/ScrollShade';
import { SettingNote } from '../ui/SettingRow';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { LoadFailed, useReloadOnReturn } from '../LoadFailed';

/**
 * Settings → Library & about → "Activity log": what the app has been doing, on this
 * machine, in a place a person can actually look.
 *
 * The console already had all of this and the console is not a place — it is
 * behind a terminal the reader never started, and it is gone when the window
 * closes. So the same events are rows now, and this panel is the tail of them
 * plus the two things you do with a log: take the file, or throw it away.
 *
 * What it deliberately does NOT do:
 *
 *  * poll. A log is read when someone opens it, and the refresh is a button.
 *    (`NodeTree` polling `/api/projects` every three seconds is the mistake
 *    this app already made once.)
 *  * hold the whole log. The panel asks for the last 50 events, and the rest
 *    lives in the file — a screen that renders 20,000 rows is not a log viewer,
 *    it is a way to make Settings slow.
 *  * send anything. The download is a link the browser follows; the app makes
 *    no request to anyone. Same shape as the bug-report block.
 */

const PAGE = 50;

/** Timestamp as a person reads it: the clock, plus the day when it is not today. */
function when(iso: string, locale: string): string {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const today = new Date();
    const sameDay = d.toDateString() === today.toDateString();
    const time = d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    return sameDay ? time : `${d.toLocaleDateString(locale, { day: 'numeric', month: 'short' })} ${time}`;
}

/** A saved key put in, swapped or taken out (server `logKeyChange`), in words.
 *  The row's detail names only WHICH key — `connection=3 kind=openrouter` or
 *  `search=brave` — so this is all there is to say about it. */
const KEY_EVENT_TEXT: Record<string, { connection: string; search: string }> = {
    'key.added': { connection: k("Key added: {{provider}}"), search: k("Search key added: {{engine}}") },
    'key.replaced': { connection: k("Key replaced: {{provider}}"), search: k("Search key replaced: {{engine}}") },
    'key.removed': { connection: k("Key removed: {{provider}}"), search: k("Search key removed: {{engine}}") },
};
/** The search engines' names as Settings → Web & research shows them. */
const SEARCH_ENGINE: Record<string, string> = { tavily: 'Tavily', brave: 'Brave', jina: 'Jina' };

function keyEventText(e: ActivityEvent, t: TFunction): string | null {
    const text = KEY_EVENT_TEXT[e.event];
    if (!text || !e.detail) return null;
    const connection = /^connection=\d+ kind=([a-z]+)$/.exec(e.detail);
    if (connection) return t(text.connection, { provider: t(providerOf(connection[1] as ConnectionKind).name) });
    const search = /^search=([a-z]+)$/.exec(e.detail);
    if (search) return t(text.search, { engine: SEARCH_ENGINE[search[1]] ?? search[1] });
    return null;
}

const LEVEL_DOT: Record<string, string> = {
    info: 'bg-slate-300 dark:bg-slate-600',
    warn: 'bg-amber-500',
    error: 'bg-red-500',
};

export default function ActivityLogPanel() {
    const { t } = useTranslation();
    const num = useNumberFormat();
    const { t: tr } = useTranslation();
    const addToast = useStore(s => s.addToast);
    const showConfirm = useStore(s => s.showConfirm);

    const [events, setEvents] = useState<ActivityEvent[]>([]);
    const [stats, setStats] = useState<ActivityStats | null>(null);
    const [filter, setFilter] = useState<'all' | 'problems'>('all');
    const [loading, setLoading] = useState(false);
    /** The last read's failure, said in the list's place (it ran as a toast
     *  over whichever Settings page was open, the tabs being mounted). */
    const [loadError, setLoadError] = useState<unknown>(null);
    /** Rows are on screen: a failed refresh leaves them and says so in a toast. */
    const shownRef = useRef(false);
    shownRef.current = events.length > 0;

    /** Only the latest read speaks: an older filter's answer, or its failure,
     *  arriving after a newer one's would put the wrong list on screen. */
    const readSeq = useRef(0);
    const load = useCallback(async (level: 'all' | 'problems') => {
        const mine = ++readSeq.current;
        setLoading(true);
        try {
            const r = await api.getActivity({ limit: PAGE, level: level === 'problems' ? 'problems' : undefined });
            if (mine !== readSeq.current) return;
            setEvents(r.events);
            setStats(r.stats);
            setLoadError(null);
        } catch (e: any) {
            if (mine !== readSeq.current) return;
            setLoadError(e ?? new Error(''));
            // Rows already on screen stay; a refresh that did not happen is
            // still said (a toast the computer being gone holds back).
            if (shownRef.current) addToast('error', tr("Couldn't read the activity log"), e?.message);
        } finally {
            if (mine === readSeq.current) setLoading(false);
        }
    }, [addToast, tr]);

    useEffect(() => { void load(filter); }, [load, filter]);
    // Not while a read is out: Refresh's own answer brings the line down.
    useReloadOnReturn(loadError != null, () => load(filter), loading);
    const unread = stats == null && loadError != null;

    // Optimistic: the switch is the one control here whose lag would be felt.
    const enabledSaver = useRef(switchSaver()).current;
    const toggle = async (on: boolean) => {
        try {
            await enabledSaver(on, v => setStats(s => (s ? { ...s, enabled: v } : s)), () => api.setSetting('activity_log_enabled', on ? 'true' : 'false'));
        } catch (e: any) {
            addToast('error', tr("Could not save"), e.message);
            return;
        }
        // Saved; a list that will not reload is not a failed save.
        load(filter).catch(() => { });
    };

    const clear = async () => {
        const ok = await showConfirm({
            title: tr("Clear the activity log?"),
            message: tr("Every recorded event is deleted. Nothing else is touched — your courses, cards and notes are not in this log."),
            confirmLabel: tr("Clear"),
            variant: 'danger',
        });
        if (!ok) return;
        try {
            await api.clearActivity();
            await load(filter);
        } catch (e: any) {
            addToast('error', tr("Could not clear the log"), e.message);
        }
    };

    // ONE BLOCK OF A DIVIDED CARD, not a card of its own. It is mounted inside
    // the "Records & diagnostics" section, which is already a card: drawn as a
    // second white card on the first it would read as a box in a box, indented
    // twice, and — rendered as a FRAGMENT into the parent's `space-y-8` — every
    // one of its three top-level pieces would take a 32px top margin, so the
    // caption stood 32px above its own paragraph and the paragraph 32px above
    // the card it introduced. One root element, and the parent owns the
    // spacing between blocks.
    return (
        <div id={settingTargetId('activity-log')} className="px-4 py-4">
            {/* The name and the switch share a line; the explanation runs the
                full width under both, so four lines of prose never push the
                switch into the middle of a paragraph. */}
            <div className="flex items-center justify-between gap-4">
                <h3 className="flex min-w-0 items-center gap-2 font-medium text-slate-900 dark:text-white">
                    <ScrollText className="w-4 h-4 shrink-0 text-accent-fg" aria-hidden="true" />
                    {tr("Activity log")}
                </h3>
                <Switch
                    className="shrink-0"
                    checked={stats ? stats.enabled : true}
                    onChange={toggle}
                    label={tr("Keep a local log")}
                />
            </div>
            <SettingNote className="mt-1">
                {tr("Model calls, background jobs, and courses added or removed. It records what the app did, never the content of your courses: no topic titles, questions, notes or answers.")}
            </SettingNote>
            {/* Said before the button, not after the file is open: the
                download carries the study summary (server/studySummary.js). */}
            <SettingNote className="mt-1">
                {tr("The download starts with a summary of how much and when you studied, in numbers only: study days, minutes, topics proven by a check, checks and card reviews, one line per week. Nothing is sent automatically; you decide who gets the file.")}
            </SettingNote>

            {/* What filters and re-reads the list sits ABOVE it; what takes the
                file away or throws it out sits BELOW it, which is also where a
                destructive control belongs — not under the reader's thumb on
                the way down the page. */}
            <div className="mt-4 flex items-center gap-2">
                <SegmentedControl
                    // The line is the two controls': `block` shares the track
                    // between the segments (stretched without it, the track
                    // grew and the segments did not). Capped, so on a desktop
                    // Refresh stays beside the switch it belongs to.
                    block
                    className="min-w-0 max-w-xs flex-1"
                    label={tr("Which events")}
                    value={filter}
                    onChange={v => setFilter(v as 'all' | 'problems')}
                    options={[
                        { value: 'all', label: tr("Everything") },
                        { value: 'problems', label: tr("Problems only") },
                    ]}
                />
                <IconButton
                    onClick={() => void load(filter)}
                    busy={loading}
                    label={tr("Refresh")}
                    icon={<RefreshCw className="w-4 h-4" aria-hidden="true" />}
                />
            </div>

            {/* The tail. Fixed-width time and area so the eye can run down a
                column, the detail free to wrap, and the whole thing scrolls
                inside its own box rather than pushing the page around. The
                hairline frame is what says where that box is: without it the
                rows ran straight into the controls above and below. */}
            <div className="mt-3 overflow-hidden rounded-lg border border-slate-300 dark:border-slate-600">
                <ScrollShade className="max-h-80" data-testid="activity-events">
                    {events.length === 0 && loadError != null ? (
                        <div className="px-3">
                            {/* No Try again of its own: Refresh above is the one way to ask again. */}
                            <LoadFailed compact title={tr("Couldn't read the activity log")} waiting={tr("Waiting for the activity log")} error={loadError} />
                        </div>
                    ) : events.length === 0 ? (
                        <p className="px-3 py-6 text-sm text-slate-500 dark:text-slate-400">
                            {stats && !stats.enabled
                                ? tr("Recording is off, so nothing new is being written.")
                                : filter === 'problems'
                                    ? tr("Nothing has gone wrong since the log was cleared.")
                                    : tr("No events yet.")}
                        </p>
                    ) : (
                        <ul className="divide-y divide-slate-100 dark:divide-slate-700/70">
                            {events.map(e => (
                                /* Two lines, not one: on a phone the single-line
                                    row wrapped its detail into fragments UNDER a
                                    fixed-width kind column the detail no longer sat
                                    beside — the eye met the kind, then had to skip
                                    over it to find the rest of the sentence. The
                                    first line is the scan path (dot, when, what
                                    kind, how long); the second is what happened,
                                    reading from the left at the row's full width,
                                    indented past the dot so it stays the row's
                                    child. */
                                <li key={e.id} className="px-3 py-2 text-sm">
                                    <div className="flex items-center gap-2.5">
                                        <span className={`w-1.5 h-1.5 shrink-0 rounded-full ${LEVEL_DOT[e.level] || LEVEL_DOT.info}`} aria-hidden="true" />
                                        <span className="shrink-0 tabular-nums text-slate-500 dark:text-slate-400">
                                            {when(e.at, currentLocale())}
                                        </span>
                                        <span className="shrink-0 w-24 truncate text-slate-600 dark:text-slate-300" title={e.event}>
                                            {e.event}
                                        </span>
                                        <span className="flex-1" />
                                        {e.ms != null && (
                                            <span className="shrink-0 tabular-nums text-slate-500 dark:text-slate-400">
                                                {e.ms >= 1000 ? t("{{seconds}}s", { seconds: num(e.ms / 1000, { decimals: 1 }) }) : t("{{ms}}ms", { ms: e.ms })}
                                            </span>
                                        )}
                                    </div>
                                    {/* The dash is for an event with nothing to say at
                                        all — a project's name is something to say,
                                        so "— · Log probe" is not a thing. */}
                                    <div className="ps-4 mt-0.5 text-slate-700 dark:text-slate-200 break-words">
                                        {keyEventText(e, tr) ?? e.detail}
                                        {e.detail && e.projectTitle ? ' · ' : ''}
                                        {e.projectTitle && (
                                            <span className="text-slate-500 dark:text-slate-400">{e.projectTitle}</span>
                                        )}
                                        {!e.detail && !e.projectTitle && (
                                            // slate-400 is only 2.56:1 on white — the
                                            // pair the rest of the row uses reads
                                            // everywhere it is drawn.
                                            <span className="text-slate-500 dark:text-slate-400">—</span>
                                        )}
                                    </div>
                                </li>
                            ))}
                        </ul>
                    )}
                </ScrollShade>
            </div>

            {/* The count is the WHOLE log's, not the fifty rows above, so it
                sits beside the two actions on the whole log. Narrow, it takes
                its own line and the actions share the next. */}
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
                <p className={`${ACTION_LINE_TEXT} text-sm text-slate-500 dark:text-slate-400`} data-testid="activity-stats">
                    {stats
                        ? tr("{{rows}} of {{max}} events kept · {{problems}} warning or error", { count: stats.max,
                            rows: num(stats.rows), max: num(stats.max), problems: num(stats.problems),
                        })
                        // A failed read says so above; a "…" under it would wait forever.
                        : loadError != null ? '' : '…'}
                </p>
                <ActionLine>
                    {/* A real link, not a fetch: the file goes straight from the
                        server to the browser's downloads, so a 20,000-line log
                        never passes through a string in this tab. */}
                    {/* A log that could not be read cannot be downloaded or cleared either. */}
                    <ButtonLink
                        href={api.activityExportUrl()}
                        download
                        className={unread ? 'pointer-events-none opacity-45' : undefined}
                        aria-disabled={unread}
                        tabIndex={unread ? -1 : undefined}
                        icon={<Download className="w-4 h-4" aria-hidden="true" />}
                    >
                        {tr("Download the full log")}
                    </ButtonLink>
                    <Button
                        variant="danger"
                        onClick={clear}
                        disabled={unread}
                        icon={<Trash2 className="w-4 h-4" aria-hidden="true" />}
                    >
                        {tr("Clear")}
                    </Button>
                </ActionLine>
            </div>
        </div>
    );
}
