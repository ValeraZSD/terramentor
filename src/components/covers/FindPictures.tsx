import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Check, ImageOff, Loader2, Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api, type FoundPicture } from '../../api';
import { failureText } from '../../utils/failureText';
import { Button } from '../ui/Button';
import { Field, TextInput } from '../ui/Field';
import { cx, FOCUS_RING } from '../ui/vocabulary';

/** The search as the editor keeps it, so the way back from a picture finds it as it was. */
export interface PictureSearch {
    words: string;
    state: 'idle' | 'looking' | 'done' | 'failed';
    problem?: string;
    pictures: FoundPicture[];
    /** The chosen ones' ids, in the order they were chosen. */
    picked: string[];
}

/**
 * Pictures from an archive for the learner's own words. A press on a result
 * chooses it and another press lets it go: a topic often needs several.
 * Nothing is searched for before Search is pressed.
 */
export default function FindPictures({ nodeId, search, onSearch }: {
    nodeId: number;
    search: PictureSearch;
    onSearch: (change: (was: PictureSearch) => PictureSearch) => void;
}) {
    const { t } = useTranslation();
    const asked = useRef<AbortController | null>(null);
    useEffect(() => () => asked.current?.abort(), []);
    const looking = search.state === 'looking';

    const look = async (e: FormEvent) => {
        e.preventDefault();
        const words = search.words.trim();
        if (!words) return;
        asked.current?.abort();
        const mine = new AbortController();
        asked.current = mine;
        onSearch(was => ({ ...was, state: 'looking', problem: undefined, pictures: [], picked: [] }));
        try {
            const { pictures } = await api.findPictures(nodeId, words, mine.signal);
            if (!mine.signal.aborted) onSearch(was => ({ ...was, state: 'done', pictures }));
        } catch (err) {
            if (!mine.signal.aborted) onSearch(was => ({ ...was, state: 'failed', problem: failureText(err, '') || t("Could not reach the picture archive.") }));
        }
    };
    const toggle = (id: string) => onSearch(was => ({
        ...was, picked: was.picked.includes(id) ? was.picked.filter(x => x !== id) : [...was.picked, id],
    }));

    return (
        <section className="space-y-4">
            <form onSubmit={e => void look(e)}>
                <Field label={t("Or find one")} hint={t("Searches Wikimedia Commons, where every picture is free to use. English words find the most.")}>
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
            {looking && (
                <p role="status" className="flex min-h-40 items-center justify-center gap-2 text-body text-secondary">
                    <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />{t("Looking for pictures…")}
                </p>
            )}
            {search.state === 'failed' && <p role="alert" className="text-body text-danger">{search.problem}</p>}
            {search.state === 'done' && !search.pictures.length && (
                <p role="status" className="text-body text-secondary">{t("No picture found. Try fewer words, or other ones.")}</p>
            )}
            {search.pictures.length > 0 && (
                <>
                <p className="text-body text-secondary">{t("Choose one or more to cover.")}</p>
                <ul className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(max(9.5rem, 22%), 1fr))' }} aria-label={t("Pictures found")}>
                    {search.pictures.map(p => <Tile key={p.id} picture={p} chosen={search.picked.includes(p.id)} onPress={() => toggle(p.id)} />)}
                </ul>
                </>
            )}
        </section>
    );
}

function Tile({ picture, chosen, onPress }: { picture: FoundPicture; chosen: boolean; onPress: () => void }) {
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
                                onLoad={() => setState('shown')}
                                onError={() => setState('failed')}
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
            <p id={creditId} dir="auto" title={credit} className="line-clamp-2 text-help text-muted [overflow-wrap:anywhere]">{credit}</p>
        </li>
    );
}
