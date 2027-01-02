import { Globe, FolderSearch, Gauge, Loader2, Check, X, Search, Files, FileText, BookOpen, MessagesSquare, Calculator, ListX, Images, ScanSearch, SlidersHorizontal } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { AiAction } from '../types';
import { useNumberFormat } from '../hooks/useNumberFormat';
import { summarizeLookups } from '../utils/turnTimeline';

/**
 * What the answer DID, shown where it happened.
 *
 * The lookups a turn runs (server/aiTools.js) are not a transient status line
 * (gone the moment the first token arrives) and not a line appended under the
 * finished answer (a thing that happened first, filed below the thing it
 * happened for, reads as a footnote about the app rather than a step the
 * answer took).
 *
 * So a row appears the moment the model asks for a lookup and fills in when it
 * lands, AT ITS PLACE in the turn: inside the reasoning panel when the model
 * looked while still thinking, between the answer's paragraphs when it looked
 * after it had begun (utils/turnTimeline.ts). This component draws one group
 * of rows wherever it is put; `compact` is the size it takes inside the
 * reasoning panel, whose text is a size smaller than the answer's.
 *
 * WHAT A ROW MAY SAY. The verb and the outcome are the APP's words; the only
 * thing here the model wrote is the argument, and it is quoted so it reads as
 * one. A tool this build does not know still renders — a row saying something
 * happened is always better than a silent gap, and the name is at least true.
 */

const TOOL_ICON: Record<string, typeof Globe> = {
    search_web: Globe,
    find_in_library: FolderSearch,
    // A talk's own search, which stays inside its course (server/talk/store.js).
    find_in_course: FolderSearch,
    project_state: Gauge,
    list_documents: Files,
    read_document: FileText,
    read_topic: BookOpen,
    find_in_chats: MessagesSquare,
    find_photos: Images,
    mark_photo: ScanSearch,
    // Not `History`: that clock is the drawer header's chat-list button.
    past_mistakes: ListX,
    calculate_exact: Calculator,
    find_setting: SlidersHorizontal,
    read_settings: SlidersHorizontal,
    open_setting: SlidersHorizontal,
    change_setting: SlidersHorizontal,
    add_search_link: SlidersHorizontal,
    switch_search_link: SlidersHorizontal,
    remove_search_link: SlidersHorizontal,
};

/** The calls that change something, or prepare it: their row says which of the two it came to. */
const CHANGES = new Set(['change_setting', 'add_search_link', 'switch_search_link', 'remove_search_link']);

/** Tools whose single result is the thing named on the row, never "1 result". */
const ONE_THING = new Set(['project_state', 'read_document', 'read_topic', 'calculate_exact', 'read_settings', 'open_setting']);

export default function AiActions({ actions, className = '', compact = false }: {
    actions: AiAction[] | null | undefined;
    className?: string;
    /** Inside the reasoning panel: the panel's own text size. */
    compact?: boolean;
}) {
    const { t: tr } = useTranslation();
    const num = useNumberFormat();
    if (!actions?.length) return null;

    const icon = compact ? 'w-3.5 h-3.5' : 'w-4 h-4';
    return (
        <ul className={`space-y-1 ${className}`}>
            {actions.map((a, i) => {
                // "4 found", not "4 photos": the answer places only the ones
                // that fit, so "4 photos" over one shown photo reads as three lost.
                const photosFound = (n: number) => tr("{{photos}} found", { count: n, photos: num(n) });
                const partsMarked = (n: number) => tr("{{marks}} marked", { count: n, marks: num(n) });
                const Icon = TOOL_ICON[a.tool] ?? Search;
                const running = a.state === 'running';
                // A lookup that could not run (an engine that refused, a tool
                // that broke) is not one that found nothing: it gets its own
                // word and mark. `failed` is set by server/aiTools.js; the
                // summary test reads web rows stored before the flag existed.
                const failed = !running && (a.failed === true || a.summary === 'the search failed');
                // Past the photo lookups one answer has (server/chatPhotos.js):
                // nothing was looked for, so the row never says that it was.
                const notRun = !running && a.tool === 'find_photos' && a.summary === 'not run';
                // The verb says which machine was asked, because that is the
                // difference the learner cares about: one of these opened a
                // socket and the others read their own database.
                const verb = a.tool === 'search_web' ? tr("Searched the web")
                    : a.tool === 'find_in_library' ? tr("Looked through your library")
                    : a.tool === 'find_in_course' ? tr("Looked through this course")
                    : a.tool === 'find_in_chats' ? tr("Looked through your old chats")
                    : notRun ? tr("Photos")
                    : a.tool === 'find_photos' ? tr("Looked for photos of")
                    : a.tool === 'mark_photo' ? tr("Looked on the photo for")
                        // A label, not a verb: "Read the state of" before a
                        // quoted name has an English word order.
                        : a.tool === 'project_state' ? tr("Course state")
                            : a.tool === 'list_documents' ? tr("Listed the documents in")
                                : a.tool === 'read_document' ? tr("Read the document")
                                    : a.tool === 'read_topic' ? tr("Read the topic")
                                        : a.tool === 'past_mistakes' ? tr("Looked through your past answers")
                                            : a.tool === 'calculate_exact' ? tr("Calculated")
                                            : a.tool === 'find_setting' ? tr("Looked for a setting")
                                            : a.tool === 'read_settings' ? tr("Read the settings")
                                            : a.tool === 'open_setting' ? tr("Read about the setting")
                                            // What it is about; whether it happened is the outcome's to say.
                                            : a.tool === 'change_setting' ? tr("Setting")
                                            : a.tool === 'add_search_link' ? tr("New search link")
                                            : a.tool === 'switch_search_link' ? tr("Search link")
                                            : a.tool === 'remove_search_link' ? tr("Removing the search link")
                                                : a.tool;
                // A read or a project has one answer, not "1 result": the row
                // names the thing it read, and says so only when there was none.
                const oneThing = ONE_THING.has(a.tool);
                const part = a.part;
                const partText = !part ? ''
                    : part.unit === 'page'
                        ? (part.from === part.to
                            ? tr("page {{from}} of {{total}}", { from: num(part.from), total: num(part.of) })
                            : tr("pages {{from}}–{{to}} of {{total}}", { from: num(part.from), to: num(part.to), total: num(part.of) }))
                        : tr("characters {{from}}–{{to}} of {{total}}", { from: num(part.from), to: num(part.to), total: num(part.of) });
                const changing = CHANGES.has(a.tool) && !running && !failed;
                // English, and the server's own word (server/settingActions.js).
                const waiting = changing && (a.change?.state === 'waiting' || a.summary === 'already prepared');
                const outcome = running ? ''
                    : failed ? tr("failed")
                    : notRun ? tr("not searched")
                    : waiting ? tr("prepared")
                    : changing ? (a.change ? tr("saved") : a.count === 0 ? tr("not changed") : tr("already so"))
                    : typeof a.count !== 'number' ? ''
                    : a.count === 0 ? (a.tool === 'mark_photo' ? tr("not marked") : tr("nothing"))
                        : oneThing ? partText
                            : a.tool === 'list_documents' ? tr("{{documents}} documents", { count: a.count, documents: num(a.count) })
                                : a.tool === 'past_mistakes' ? tr("{{answers}} wrong answers", { count: a.count, answers: num(a.count) })
                                : a.tool === 'find_photos' ? photosFound(a.count)
                                : a.tool === 'mark_photo' ? (/[;\uff1b\n]/.test(a.arg) ? partsMarked(a.count) : '')
                                : `${a.count} ${a.count === 1 ? tr("result") : tr("results")}`;
                // The mark sits INSIDE the text, after its last word: a mark
                // beside a wrapped text box lands at the panel's far edge,
                // away from the row it belongs to, while a short row's sits
                // right after its words.
                const markCls = `${compact ? 'w-3 h-3' : 'w-3.5 h-3.5'} inline-block ms-1.5 align-[-0.125em] text-slate-400`;
                const mark = running
                    ? <Loader2 className={`${markCls} animate-spin`} aria-hidden="true" />
                    : failed
                        ? <X className={`${markCls} dark:text-slate-500`} aria-hidden="true" />
                        // Nothing was done: no tick to say it was.
                        : waiting || notRun || (changing && a.count === 0) ? null
                        : <Check className={`${markCls} dark:text-slate-500`} aria-hidden="true" />;
                // read_settings is asked by id ("text-size, theme"): the row waits
                // for the names the lookup sends back, and never shows the ids.
                // mark_photo is asked "photo | parts": only the parts are words for the learner.
                const quoted = a.label || (a.tool === 'read_settings' ? '' : a.tool === 'mark_photo' ? a.arg.slice(a.arg.indexOf('|') + 1).trim() : a.arg);
                return (
                    <li
                        key={`${a.tool}:${a.arg}:${i}`}
                        className={`flex items-start gap-2 ${compact ? 'text-xs' : 'text-sm'} text-slate-500 dark:text-slate-400`}
                    >
                        <Icon className={`${icon} mt-0.5 shrink-0 text-slate-400 dark:text-slate-500`} aria-hidden="true" />
                        <span className="min-w-0 break-words">
                            <span className="text-slate-600 dark:text-slate-300">{verb}</span>
                            {' '}
                            {/* The count and its word wrap as one (never "7"
                                ending a line and "wrong answers" starting the
                                next), and the mark wraps with whatever ends the
                                row, never alone. A colon, which stays with the
                                name: a dot between them began the next line. */}
                            {outcome ? (
                                <>
                                    {quoted ? <><span className="text-slate-500 dark:text-slate-400">“{quoted}”:</span>{' '}</> : '· '}
                                    <span className="whitespace-nowrap">{outcome}{mark}</span>
                                </>
                            ) : !quoted ? mark : (
                                <span className="text-slate-500 dark:text-slate-400">
                                    “{quoted}<span className="whitespace-nowrap">”{mark}</span>
                                </span>
                            )}
                        </span>
                    </li>
                );
            })}
        </ul>
    );
}

const LINK_CHANGES = new Set(['add_search_link', 'switch_search_link', 'remove_search_link']);

/** A name as the header quotes it: short enough that two fit on one line. */
const quoteName = (s: string) => `“${s.length > 48 ? `${s.slice(0, 47).trimEnd()}…` : s}”`;

/**
 * What a group of rows did, in words, one phrase per tool — the reasoning
 * panel's header, which has to say what the turn looked up even while the
 * panel is folded shut ("searched the web 2 times · looked up “Wave physics”").
 * Every phrase is a `count` key, so it plurals in every language.
 */
export function describeLookups(actions: AiAction[] | null | undefined, tr: TFunction): string[] {
    // Three calls, one thing to say of them.
    const rows = actions?.map(a => (LINK_CHANGES.has(a.tool) ? { ...a, tool: 'switch_search_link' } : a));
    return summarizeLookups(rows).map(({ tool, count, names }) => {
        const named = names.slice(0, 2).map(quoteName).join(', ');
        switch (tool) {
            case 'search_web':
                return tr("searched the web {{count}} times", { count });
            case 'find_in_course': {
                const looked = tr("Looked through this course");
                return looked.charAt(0).toLocaleLowerCase() + looked.slice(1);
            }
            case 'find_in_library':
                return tr("looked through your library {{count}} times", { count });
            case 'find_in_chats':
                return tr("looked through your old chats {{count}} times", { count });
            case 'find_photos':
                return tr("looked for photos {{count}} times", { count });
            case 'mark_photo':
                return tr("looked for parts on a photo {{count}} times", { count });
            case 'past_mistakes':
                return tr("looked through your past answers {{count}} times", { count });
            case 'calculate_exact':
                return tr("calculated {{count}} times", { count });
            case 'find_setting':
                return tr("looked for a setting {{count}} times", { count });
            case 'read_settings':
                return tr("read the settings {{count}} times", { count });
            case 'open_setting':
                return names.length && names.length <= 2
                    ? tr("read about {{names}}", { names: named })
                    : tr("read about {{count}} settings", { count: names.length || count });
            // Asked for, not made: the rows and the box under the answer say what came of each.
            case 'change_setting':
                return tr("asked for {{count}} setting changes", { count });
            case 'add_search_link':
            case 'switch_search_link':
            case 'remove_search_link':
                return tr("asked for {{count}} search link changes", { count });
            case 'project_state':
                return names.length && names.length <= 2
                    ? tr("looked up {{names}}", { names: named })
                    : tr("looked up {{count}} courses", { count: names.length || count });
            case 'list_documents':
                return names.length && names.length <= 2
                    ? tr("listed the documents in {{names}}", { names: named })
                    : tr("listed documents {{count}} times", { count });
            case 'read_document':
                return names.length && names.length <= 2
                    ? tr("read {{names}}", { names: named })
                    : tr("read {{count}} documents", { count: names.length || count });
            case 'read_topic':
                return names.length && names.length <= 2
                    ? tr("read the topic {{names}}", { names: named })
                    : tr("read {{count}} topics", { count: names.length || count });
            default:
                return tool;
        }
    });
}
