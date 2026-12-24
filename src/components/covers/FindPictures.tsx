import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Check, ImageOff, Loader2, Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api, type FoundPicture } from '../../api';
import type { FoundLabel } from '../../utils/covers';
import { failureText } from '../../utils/failureText';
import { Button } from '../ui/Button';
import { Field, TextInput } from '../ui/Field';
import { cx, FOCUS_RING } from '../ui/vocabulary';

/** The search as the editor keeps it, so the way back from a picture finds it as it was. */
export interface PictureSearch {
    words: string;
    state: 'idle' | 'looking' | 'done' | 'failed';
    problem?: string;
    /** The pictures chosen in the searches before this one: a new search does not let them go. */
    kept: FoundPicture[];
    pictures: FoundPicture[];
    /** The chosen ones' ids, in the order they were chosen. */
    picked: string[];
    /** The labels on each picture, once they are looked for; null where that failed. */
    labels: Record<string, FoundLabel[] | null>;
    /** What the archive was asked, and whether a model put the words that way. */
    asked?: { searches: string[]; written: boolean };
    /** Pictures were found, and the archive handed over none of them. */
    lost?: boolean;
}

/**
 * Pictures from an archive for the learner's own words. A press on a result
 * chooses it and another press lets it go: a topic often needs several.
 * Nothing is searched for before Search is pressed. Each picture says how many
 * labels it has, found on this machine: one without any has nothing to cover.
 */
export default function FindPictures({ nodeId, search, onSearch }: {
    nodeId: number;
    search: PictureSearch;
    onSearch: (change: (was: PictureSearch) => PictureSearch) => void;
}) {
    const { t } = useTranslation();
    const asked = useRef<AbortController | null>(null);
    const change = useRef(onSearch);
    change.current = onSearch;
    // A search left behind is stopped, and must not be found still looking on the way back.
    useEffect(() => () => {
        asked.current?.abort();
        change.current(was => (was.state === 'looking' ? { ...was, state: 'idle' } : was));
    }, []);
    const looking = search.state === 'looking';

    // One picture's labels at a time, in the order the pictures appear: the finder does one at a time
    // anyway, and a dozen waiting requests would hold up the pictures themselves.
    const counting = useRef<{ stop: AbortController; last: Promise<void> } | null>(null);
    useEffect(() => () => { counting.current?.stop.abort(); counting.current = null; }, []);
    const count = (id: string) => {
        if (id in search.labels) return;
        const run = counting.current ??= { stop: new AbortController(), last: Promise.resolve() };
        run.last = run.last.then(async () => {
            if (run.stop.signal.aborted) return;
            const labels = await api.foundLabels(id, run.stop.signal).catch(() => null);
            if (!run.stop.signal.aborted) onSearch(was => ({ ...was, labels: { ...was.labels, [id]: labels } }));
        });
    };
    const uncounted = search.pictures.some(p => !(p.id in search.labels));
    const unlabelled = search.pictures.length > 0 && search.pictures.every(p => search.labels[p.id]?.length === 0);

    // A picture the archive does not hand over leaves the list, once every other one is there:
    // the list then moves one time, not under a finger again and again.
    const settled = useRef(new Map<string, boolean>());
    const settle = (id: string, shown: boolean) => {
        settled.current.set(id, shown);
        const gone = search.pictures.filter(p => settled.current.get(p.id) === false).map(p => p.id);
        if (!gone.length || !search.pictures.every(p => settled.current.has(p.id))) return;
        onSearch(was => ({
            ...was, pictures: was.pictures.filter(p => !gone.includes(p.id)), picked: was.picked.filter(id => !gone.includes(id)),
            lost: was.pictures.every(p => gone.includes(p.id)),
        }));
    };

    const look = async (e: FormEvent) => {
        e.preventDefault();
        const words = search.words.trim();
        if (!words) return;
        asked.current?.abort();
        const mine = new AbortController();
        asked.current = mine;
        counting.current?.stop.abort();
        counting.current = null;
        const kept = [...search.kept, ...search.pictures].filter(p => search.picked.includes(p.id));
        onSearch(was => ({
            ...was, state: 'looking', problem: undefined, kept, pictures: [], asked: undefined, lost: false,
            labels: Object.fromEntries(kept.flatMap(p => (p.id in was.labels ? [[p.id, was.labels[p.id]]] : []))),
        }));
        // The count that was stopped may have been of one of these.
        kept.forEach(p => count(p.id));
        try {
            const { pictures, ...how } = await api.findPictures(nodeId, words, mine.signal);
            if (!mine.signal.aborted) onSearch(was => ({ ...was, state: 'done', pictures: pictures.filter(p => !was.kept.some(k => k.credit.sourceUrl === p.credit.sourceUrl)), asked: how }));
        } catch (err) {
            if (!mine.signal.aborted) onSearch(was => ({ ...was, state: 'failed', problem: failureText(err, '') || t("Could not reach the picture archive.") }));
        }
    };
    const toggle = (id: string) => onSearch(was => ({
        ...was, picked: was.picked.includes(id) ? was.picked.filter(x => x !== id) : [...was.picked, id],
    }));

    const loose = search.pictures.filter(p => !p.close);
    const list = (pictures: FoundPicture[], label: string) => pictures.length > 0 && (
        <ul className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(max(9.5rem, 22%), 1fr))' }} aria-label={label}>
            {pictures.map(p => <Tile key={p.id} picture={p} labels={search.labels[p.id]?.length} chosen={search.picked.includes(p.id)} onPress={() => toggle(p.id)} onSettled={shown => { if (shown) count(p.id); settle(p.id, shown); }} />)}
        </ul>
    );

    return (
        <section className="space-y-4">
            <form onSubmit={e => void look(e)}>
                <Field label={t("Or find one")} hint={t("Searches Wikimedia Commons, where every picture is free to use.")}>
                    {id => (
                        <div className="flex gap-2">
                            <TextInput
                                id={id}
                                type="search"
                                enterKeyHint="search"
                                dir="auto"
                                maxLength={120}
                                value={search.words}
                                onChange={e => onSearch(was => ({ ...was, words: e.target.value }))}
                                className="min-w-0 flex-1"
                            />
                            <Button type="submit" busy={looking} disabled={!search.words.trim()} icon={<Search className="h-4 w-4" aria-hidden="true" />}>{t("Search")}</Button>
                        </div>
                    )}
                </Field>
            </form>
            {search.kept.length > 0 && (
                <>
                    <p className="text-body text-secondary">{t("Chosen before this search")}</p>
                    {list(search.kept, t("Chosen before this search"))}
                </>
            )}
            {looking && (
                <p role="status" className="flex min-h-40 items-center justify-center gap-2 text-body text-secondary">
                    <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />{t("Looking for pictures…")}
                </p>
            )}
            {search.state === 'failed' && <p role="alert" className="text-body text-danger">{search.problem}</p>}
            {search.state === 'done' && search.asked && (
                <p className="text-help text-muted" dir="auto">
                    {t("Searched for {{words}}.", { words: search.asked.searches.map(s => `“${s}”`).join(', ') })}
                    {!search.asked.written && <> {t("English words find the most.")}</>}
                </p>
            )}
            {search.state === 'done' && !search.pictures.length && (
                <p role="status" className="text-body text-secondary">{search.lost
                    ? t("The archive did not hand over these pictures. Search again in a minute.")
                    : t("No picture found. Try fewer words, or other ones.")}</p>
            )}
            {search.pictures.length > 0 && (
                <>
                <p className="flex flex-wrap items-center gap-x-3 text-body text-secondary">
                    {t("Choose one or more to cover.")}
                    {uncounted && <span className="flex items-center gap-1.5 text-help text-muted"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />{t("Counting the labels…")}</span>}
                </p>
                {unlabelled && <p className="text-body text-secondary">{t("None of these has labels. You can still cover any part of one by hand, or try other words.")}</p>}
                {list(search.pictures.filter(p => p.close), t("Pictures found"))}
                {loose.length > 0 && <p className="text-body text-secondary">{t("These only mention your words. Other words may find better ones.")}</p>}
                {list(loose, t("Pictures that only mention your words"))}
                </>
            )}
        </section>
    );
}

function Tile({ picture, labels, chosen, onPress, onSettled }: {
    picture: FoundPicture;
    /** How many labels it has; undefined until they are counted. */
    labels: number | undefined;
    chosen: boolean;
    onPress: () => void;
    /** The picture is on the screen, or cannot be shown. */
    onSettled: (shown: boolean) => void;
}) {
    const { t } = useTranslation();
    const [state, setState] = useState<'loading' | 'shown' | 'failed'>('loading');
    const credit = [picture.credit.author, picture.credit.licence].filter(Boolean).join(' · ');
    const creditId = useId();
    return (
        <li className="min-w-0">
            <button
                type="button"
                data-tile=""
                aria-pressed={chosen}
                aria-label={picture.name}
                aria-describedby={creditId}
                disabled={state === 'failed'}
                onClick={onPress}
                className={cx('group block w-full rounded-xl text-start', FOCUS_RING)}
            >
                <span className={cx('relative grid aspect-[4/3] place-items-center overflow-hidden rounded-xl border-2 transition-colors', state === 'shown' ? 'bg-[rgb(var(--picture-page))]' : 'bg-fill',
                    chosen ? 'border-accent' : 'border-line can-hover:group-hover:border-control')}>
                    {state === 'failed' ? (
                        <span className="flex items-center gap-2 px-2 text-help text-muted"><ImageOff className="h-4 w-4 shrink-0" aria-hidden="true" />{t("picture unavailable")}</span>
                    ) : (
                        <>
                            {state === 'loading' && <Loader2 className="h-5 w-5 animate-spin text-muted [grid-area:1/1]" aria-hidden="true" />}
                            <img
                                src={api.foundPictureUrl(picture.id)}
                                alt=""
                                draggable={false}
                                onLoad={() => { setState('shown'); onSettled(true); }}
                                onError={() => { setState('failed'); onSettled(false); }}
                                className={cx('absolute inset-0 h-full w-full object-contain p-1', state === 'loading' && 'opacity-0')}
                            />
                        </>
                    )}
                    {chosen && (
                        <span className="absolute end-2 top-2 grid h-7 w-7 place-items-center rounded-full bg-accent text-on-accent"><Check className="h-4 w-4" aria-hidden="true" /></span>
                    )}
                </span>
                <span className="mt-1.5 line-clamp-2 text-help text-strong [overflow-wrap:anywhere]" dir="auto">{picture.name}</span>
            </button>
            <div id={creditId}>
                {/* Its line is there from the start, so the pictures below do not move when the count comes. */}
                <p className="min-h-[1lh] text-help font-medium text-secondary">{labels === undefined ? null : labels ? t("{{count}} labels", { count: labels }) : t("No labels")}</p>
                {picture.used && <p className="text-help font-medium text-secondary">{t("Already in this topic")}</p>}
                <p dir="auto" title={credit} className="line-clamp-2 text-help text-muted [overflow-wrap:anywhere]">{credit}</p>
            </div>
        </li>
    );
}
