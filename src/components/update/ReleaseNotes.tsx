import { useTranslation } from 'react-i18next';
import { ExternalLink } from 'lucide-react';
import type { ReleaseNote, ReleaseNotes as Notes } from '../../types';
import { uiLocale } from '../../utils/locale';
import { ButtonLink } from '../ui/Button';
import { Explain } from '../ui/Disclosure';
import { bySize, noteIn, releasePage, unbroken } from './updateView';

/**
 * What changed, in the app: one section per release, newest first, each a
 * short list. The check already holds these lines (server/version.js
 * `notesSince`), so reading them asks nothing of the network; GitHub is the
 * link at the end, for the rest.
 *
 * A release whose build sized its lines shows the big ones always and folds
 * the small ones under one "N smaller changes" line that opens in place;
 * one that did not shows every line. GitHub is only for what is never
 * listed: build and library changes, and lines past the stored cap.
 *
 * `limit` is for the header's hover card: the first lines of the newest
 * release, big ones first, and a count of the rest, never a scroll inside a
 * tooltip. A
 * release with a headline (a stable one) stands there as its headline: its
 * sentences are paragraphs, too long for a card read in passing.
 */
export default function ReleaseNotesList({ notes, repoUrl, limit }: { notes: Notes; repoUrl: string; limit?: number }) {
    const { t, i18n } = useTranslation();
    // Each release in the interface language, where it carries one.
    const releases = notes.releases.map((r) => ({ ...r, ...noteIn(r, i18n.language) }));
    if (limit != null) {
        const lines = releases.flatMap((r) => {
            if (r.title) return [r.title];
            const { big, small } = bySize(r.items, r.sizes);
            return [...big, ...small];
        });
        const shown = lines.slice(0, limit);
        const rest = lines.length - shown.length
            + releases.reduce((n, r) => n + hidden(r) + (r.title ? r.items.length : 0), 0);
        return (
            <>
                <ul className="list-disc ps-4 space-y-1">
                    {/* The clamp sits on a span: on the li it would replace
                        list-item display and drop the bullet. */}
                    {shown.map((item, i) => <li key={i} className="break-words"><span className="line-clamp-2">{item}</span></li>)}
                </ul>
                {rest > 0 && <p className="mt-1 text-slate-500 dark:text-slate-400">{t("and {{count}} more change", { count: rest })}</p>}
            </>
        );
    }
    return (
        <div className="space-y-4">
            {byHeading(releases).map((group) => (
                <Day key={group.releases[0].release.version} group={group} repoUrl={repoUrl} />
            ))}
            {notes.omitted > 0 && (
                <NotesLink href={`${repoUrl}/releases`}>{t("{{count}} earlier release on GitHub", { count: notes.omitted })}</NotesLink>
            )}
        </div>
    );
}

interface Labelled { release: ReleaseNote; under: string }
interface Group { heading: string; byDay: boolean; releases: Labelled[] }

/** A nightly's number is a date stamp; the date it was published reads better
 *  as the heading, with the number under it for a bug report. Nightlies
 *  published on the same day share that heading once, each listing its own
 *  changes under its own number, never the same date twice in a row. */
function byHeading(releases: ReleaseNote[]): Group[] {
    const groups: Group[] = [];
    for (const release of releases) {
        const date = release.publishedAt ? formatDay(release.publishedAt) : null;
        const version = unbroken(release.version);
        // Only a day merges: two stable releases may share a headline.
        const byDay = !release.title && release.version.includes('-') && !!date;
        const heading = release.title || (byDay && date ? date : version);
        const under = [version, date].filter((s) => s && s !== heading).join(' · ');
        const last = groups[groups.length - 1];
        if (byDay && last?.byDay && last.heading === heading) last.releases.push({ release, under });
        else groups.push({ heading, byDay, releases: [{ release, under }] });
    }
    return groups;
}

function Day({ group, repoUrl }: { group: Group; repoUrl: string }) {
    return (
        <section>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{group.heading}</h3>
            {group.releases.map(({ release, under }, i) => (
                <div key={release.version} className={i > 0 ? 'mt-3' : undefined}>
                    {under && <p className="text-xs text-slate-500 dark:text-slate-400">{under}</p>}
                    <Lines release={release} repoUrl={repoUrl} />
                </div>
            ))}
        </section>
    );
}

/** One release's lines: the big ones, the small ones folded under a count,
 *  and a link to GitHub for what the app never lists. */
function Lines({ release, repoUrl }: { release: ReleaseNote; repoUrl: string }) {
    const { t } = useTranslation();
    const { big, small } = bySize(release.items, release.sizes);
    const rest = hidden(release);
    return (
        <>
            {big.length > 0 && <NoteList items={big} />}
            {small.length > 0 && (
                <Explain summary={t("{{count}} smaller change", { count: small.length })} className={big.length ? 'mt-2' : 'mt-1'}>
                    <NoteList items={small} />
                </Explain>
            )}
            {rest > 0 && (
                <NotesLink href={releasePage(repoUrl, release.version)}>
                    {release.more > 0
                        ? t("{{count}} more change on GitHub", { count: rest })
                        : t("{{count}} technical change on GitHub", { count: rest })}
                </NotesLink>
            )}
        </>
    );
}

function NoteList({ items }: { items: string[] }) {
    return (
        <ul className="mt-2 list-disc ps-5 space-y-1.5 text-sm text-slate-700 dark:text-slate-200">
            {items.map((item, j) => <li key={j} className="break-words">{item}</li>)}
        </ul>
    );
}

/** The changes a release has that its list does not show: build and tooling
 *  changes the release build marked as not news, library updates (to a
 *  learner "libraries" are books, and the line was noise), and lines past
 *  the stored cap or a full release's paragraph (`more`). */
const hidden = (release: ReleaseNote) => release.more + (release.technical ?? 0) + release.libraries;

/** A link out to GitHub. Inside the list it is inset by its own padding, so
 *  its text lines up with the lines above it. */
export function NotesLink({ href, children, inList = true }: { href: string; children: string; inList?: boolean }) {
    return (
        <ButtonLink href={href} target="_blank" rel="noopener noreferrer" variant="quiet" size="sm" className={inList ? 'mt-1 -ms-2.5' : ''} trailing={<ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />}>
            {children}
        </ButtonLink>
    );
}

/** "26 October 2026" in the interface language. */
function formatDay(iso: string): string | null {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return null;
    return new Intl.DateTimeFormat(uiLocale(), { day: 'numeric', month: 'long', year: 'numeric' }).format(d);
}
