import { useState, useCallback, useEffect, useRef } from 'react';
import {
    X, Upload, Loader2, AlertTriangle, Check, ArrowLeftRight, Undo2, ArrowRight, Layers,
    Image as ImageIcon, Volume2, ChevronLeft, ChevronRight,
} from 'lucide-react';
import { api } from '../api';
import CardMedia from './CardMedia';
import Checkbox from './Checkbox';
import CardExtra from './CardExtra';
import CardText from './CardText';
import CoverFace from './covers/CoverFace';
import { useStore } from '../store';
import type { AnkiPreview, AnkiImportResult } from '../types';
import { useTranslation } from 'react-i18next';
import { failureText } from '../utils/failureText';
import { holdReload } from '../utils/freshness';
import { useNumberFormat } from '../hooks/useNumberFormat';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { useTapGuard } from '../hooks/useTapGuard';
import { Button, IconButton } from './ui/Button';
import { Field } from './ui/Field';
import NameWithLook from './creation/NameWithLook';
import { useCourseLook } from './creation/useCourseLook';
import { freeColour } from '../utils/freeColour';
import { wearLook } from '../utils/lateLook';
import ProgressBar from './ui/ProgressBar';
import { DIALOG_BODY, DIALOG_SHELL, DialogFooter, SHEET_OVERLAY, SHEET_PANEL } from './ui/Dialog';
import MarkedText, { marked } from './ui/MarkedText';

/** Sizes a person can judge a download by. */
function formatBytes(n: number): string {
    if (!n) return '0 MB';
    if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
    const mb = n / (1024 * 1024);
    return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}

/**
 * Import an Anki deck.
 *
 * This screen is the first thing a lot of people will ever do in this app —
 * they arrive with a deck they have been building for years — so it is designed
 * around five rules, each one earned from how importers usually go wrong:
 *
 *  1. **Never ask a question before you can show its consequence.** The first
 *     screen has no options at all, just a dropzone. Every decision appears
 *     only once there is a preview to judge it against. An importer that opens
 *     with a field-mapping matrix is asking people to predict an outcome they
 *     have not been shown.
 *
 *  2. **Samples, not settings.** Field picking is a guess — by name where the
 *     deck's author named its fields usefully, by position where they did not
 *     (see server/ankiFields.js) — and the mistake it can make is a reversed
 *     front/back. No amount of explaining catches that; one real card catches
 *     it instantly. So the preview shows an actual card — labelled Question and
 *     Answer, complete with the picture, the clips and the supporting lines —
 *     and "Swap front/back" flips it *live*, change and consequence in the same
 *     glance, which is what makes one toggle enough where a mapping table would
 *     not be. The other samples are a step away rather than stacked underneath:
 *     several of them, each carrying a sentence, clips and a picture, would push
 *     the actual decisions far below the fold and prove nothing the first had
 *     not.
 *
 *  3. **Every dropped card is visible with a reason.** Not "1,400 of 2,000
 *     imported" — a count with causes, on screen without clicking. A silent
 *     partial import is the worst outcome here, because it is discovered months
 *     later when the card you meant to study never came up.
 *
 *  4. **Undo in one click, and say so up front.** Import always creates a NEW
 *     project, so undo is a single delete that cascades. Without a visible undo,
 *     trying the importer is a risk, and then nobody tries it.
 *
 *  5. **The button says what will happen.** "Import 2,847 cards", never
 *     "Continue" — the number is the whole commitment being made.
 *
 * The other thing this screen does is tell people how to get an .apkg at all
 * (File → Export → Anki Deck Package). That sentence removes more friction than
 * any feature here: most people have never exported one.
 */
export default function AnkiImportModal({ open, onClose }: { open: boolean; onClose: () => void }) {
    const { t } = useTranslation();
    const num = useNumberFormat();
    const [phase, setPhase] = useState<'drop' | 'reading' | 'preview' | 'done'>('drop');
    const [preview, setPreview] = useState<AnkiPreview | null>(null);
    const [result, setResult] = useState<AnkiImportResult | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [progress, setProgress] = useState(0);
    const [dragging, setDragging] = useState(false);
    const [busy, setBusy] = useState(false);

    // The decisions, all of which have sensible defaults.
    const [projectName, setProjectName] = useState('');
    // The icon and colour suit the deck's name as a new course's suit its title
    // (useCourseLook), from the moment the preview names it. Without a model it
    // is a book in the colour the library uses least.
    const [writingName, setWritingName] = useState(false);
    const deckLook = useCourseLook({
        start: { icon: 'book', color: freeColour([]) },
        chosen: false,
        subject: preview ? projectName.trim() || preview.suggestedName : '',
        shown: phase === 'preview',
        settled: !writingName || projectName === preview?.suggestedName,
    });
    const { restart } = deckLook;
    const [swap, setSwap] = useState(false);
    const [keepSchedule, setKeepSchedule] = useState(true);
    const [includeMedia, setIncludeMedia] = useState(true);
    // Which sample card is on screen. ONE at a time: three stacked samples —
    // each with a sentence, two clips and a picture — pushed the actual
    // decisions a page and a half below the fold, and the second and third
    // proved nothing the first had not. Stepping through them is the same
    // check at a tenth of the height.
    const [sample, setSample] = useState(0);

    // A reload would lose the deck and the choices made about it.
    const holding = open && (phase === 'reading' || phase === 'preview');
    useEffect(() => (holding ? holdReload('anki-import') : undefined), [holding]);

    const fileRef = useRef<HTMLInputElement>(null);
    const addToast = useStore(s => s.addToast);
    const consumePendingFile = useStore(s => s.consumeAnkiImportFile);
    const loadProjects = useStore(s => s.loadProjects);
    const openProject = useStore(s => s.openProject);

    // Which upload the screen is waiting on. Closing while a deck is still being
    // read moves it on, so that upload's late answer is dropped (and its staged
    // parse released) instead of opening the next visit on a stale preview.
    const upload = useRef(0);

    const reset = useCallback(() => {
        upload.current++;
        setPhase('drop'); setPreview(null); setResult(null); setError(null);
        setProgress(0); setProjectName(''); setSwap(false); setKeepSchedule(true);
        setIncludeMedia(true); setSample(0);
    }, []);

    const close = useCallback(() => {
        // Release the staged parse rather than leaving it to time out.
        if (preview && phase === 'preview') api.cancelAnkiImport(preview.stagingId).catch(() => { });
        reset();
        onClose();
    }, [preview, phase, reset, onClose]);

    // Escape, the X and the backdrop. The commit cannot be called back once it
    // is sent, so while it runs they wait for it rather than close on a "done"
    // screen nobody is looking at.
    const dismiss = useCallback(() => { if (!busy) close(); }, [busy, close]);

    // `Modal`'s contract (focus in and back, Tab kept inside, topmost-only
    // Escape, the counted scroll lock) — it had only an Escape of its own.
    const dialogRef = useRef<HTMLDivElement>(null);
    useDialogFocus(open, dialogRef, { onEscape: dismiss });

    // A backdrop TAP closes, not a drag that ends there: selecting the project
    // name or a sample's text and letting go over the dimmed area must not throw
    // away a deck that took a minute to read (`Modal` does the same).
    const backdrop = useTapGuard(dismiss, true);

    // A deck dropped on the create-project dropzone opens this already holding
    // the file: someone who has a deck goes to "new project" first, and being
    // sent back to find a second dropzone is a step that teaches nothing. The
    // file is consumed (not just read), so re-opening the importer by hand
    // later never re-parses it.
    useEffect(() => {
        if (!open) return;
        const pending = consumePendingFile();
        if (pending) handleFile(pending);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    async function handleFile(file: File) {
        if (!file) return;
        if (!/\.(apkg|colpkg)$/i.test(file.name)) {
            setError(t("That is not an Anki deck. Look for a file ending in .apkg."));
            return;
        }
        const mine = ++upload.current;
        setError(null); setPhase('reading'); setProgress(0);
        try {
            const p = await api.inspectAnkiDeck(file, n => { if (upload.current === mine) setProgress(n); });
            if (upload.current !== mine) {
                api.cancelAnkiImport(p.stagingId).catch(() => { });
                return;
            }
            setPreview(p);
            setSample(0);
            setProjectName(p.suggestedName);
            restart({ icon: 'book', color: freeColour(useStore.getState().projects) });
            setPhase('preview');
        } catch (err: any) {
            if (upload.current !== mine) return;
            setError(failureText(err, t("That deck could not be read.")));
            setPhase('drop');
        }
    }

    async function commit() {
        if (!preview) return;
        // A failure shown by an earlier try must not outlive the one that worked.
        setError(null);
        setBusy(true);
        const { look } = deckLook;
        const { coming } = deckLook.handOver();
        try {
            const res = await api.commitAnkiImport({
                icon: look.icon,
                color: look.color,
                stagingId: preview.stagingId,
                projectName: projectName.trim() || preview.suggestedName,
                swapFrontBack: swap,
                keepSchedule,
                includeMedia,
            });
            setResult(res);
            setPhase('done');
            void coming?.then(late => wearLook(res.projectId, look, late));
        } catch (err: any) {
            setError(failureText(err, t("The import could not be completed.")));
            setBusy(false);
            return;
        }
        // The import is done and the screen says so: closing is allowed again,
        // and a project list that will not refresh does not turn it into a failure.
        setBusy(false);
        try { await loadProjects(); } catch { /* the list refreshes on the next visit */ }
    }

    async function undo() {
        if (!result) return;
        setError(null);
        setBusy(true);
        try {
            // A 404: the course was already deleted elsewhere, which is what Undo asked for.
            await api.deleteProject(result.projectId).catch((err: any) => { if (err?.status !== 404) throw err; });
            // Undo removes the import for good, its media and review history
            // with it, rather than leaving it in Recently deleted.
            await api.purgeDeleted('projects', result.projectId).catch((err: any) => { if (err?.status !== 404) throw err; });
            await loadProjects({ silent: true });
            addToast('success', t("Import undone — every card it added has been removed."));
            close();
        } catch (err: any) {
            setError(failureText(err, t("The import could not be undone.")));
        } finally {
            setBusy(false);
        }
    }

    if (!open) return null;

    const stats = preview?.stats;
    // Samples flip with the toggle, so the decision and its consequence are in
    // the same glance. Media flips WITH its side — the commit does the same
    // (a picture belongs to the side it was written on, not to a position), and
    // a preview that showed otherwise would be showing a different import.
    // A covered picture has no sides to swap, and does not come without its picture.
    const samples = (preview?.samples ?? []).filter(s => includeMedia || !s.covers).map(s => (swap && !s.covers
        ? { ...s, front: s.back, back: s.front, media: { front: s.media.back, back: s.media.front } }
        : s));
    // Clamped rather than trusted: a second deck can have fewer samples than
    // the one before it, and an out-of-range index would render nothing at all
    // where the whole point of this screen is that something is visible.
    const shown = samples.length ? Math.min(sample, samples.length - 1) : 0;
    const coverCards = stats?.coverCards ?? 0;
    // What the button brings in, with the pictures or without them.
    const coming = (includeMedia ? undefined : stats?.withoutPictures) ?? stats;
    const cardCount = coming?.cards ?? 0;
    const decks = coming?.decks ?? [];
    // Nothing would be left to import: the pictures are not a choice then.
    const mediaCount = stats && coverCards < stats.cards ? stats.mediaFiles ?? 0 : 0;

    return (
        <div className={`fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/60 backdrop-blur-sm ${SHEET_OVERLAY}`}
            {...backdrop}>
            <div
                ref={dialogRef}
                tabIndex={-1}
                className={`w-full sm:max-w-2xl ${DIALOG_SHELL} ${SHEET_PANEL} rounded-t-2xl sm:rounded-2xl bg-white dark:bg-slate-800 shadow-xl outline-none`}
                onClick={e => e.stopPropagation()}
                role="dialog" aria-modal="true" aria-label={t("Import an Anki deck")}
            >
                <header className="shrink-0 flex items-start gap-3 p-5 border-b border-slate-200 dark:border-slate-700">
                    <span className="mt-0.5 shrink-0 w-9 h-9 rounded-lg bg-accent/10 text-accent-fg flex items-center justify-center">
                        <Layers size={20} />
                    </span>
                    <div className="min-w-0 flex-1">
                        <h2 className="font-semibold text-slate-900 dark:text-slate-100">{t("Import an Anki deck")}</h2>
                        <p className="text-sm text-slate-500 dark:text-slate-400">
                            {t("Your cards, plus everything this app adds on top.")}
                        </p>
                    </div>
                    <IconButton size="sm" onClick={dismiss} disabled={busy} label={t("Close")} tooltip={false} icon={<X size={18} />} className="-m-1" />
                </header>

                <div className={DIALOG_BODY}>
                {error && (
                    <div className="mx-5 mt-4 flex items-start gap-2 rounded-lg bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 p-3 text-sm text-amber-900 dark:text-amber-200">
                        <AlertTriangle size={16} className="mt-0.5 shrink-0" />
                        <span>{error}</span>
                    </div>
                )}

                {/* ---- 1. drop: no options at all ---- */}
                {phase === 'drop' && (
                    <div className="p-5">
                        <div
                            onDragOver={e => { e.preventDefault(); setDragging(true); }}
                            onDragLeave={() => setDragging(false)}
                            onDrop={e => { e.preventDefault(); setDragging(false); handleFile(e.dataTransfer.files[0]); }}
                            onClick={() => fileRef.current?.click()}
                            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileRef.current?.click(); } }}
                            role="button" tabIndex={0}
                            className={`rounded-xl border-2 border-dashed p-10 text-center cursor-pointer transition
                                ${dragging
                                    ? 'border-accent bg-accent/5'
                                    : 'border-slate-300 dark:border-slate-600 hover:border-accent can-hover:hover:bg-accent/5'}`}
                        >
                            <Upload className="w-8 h-8 mx-auto text-slate-400 dark:text-slate-500 mb-3" />
                            <p className="font-medium text-slate-900 dark:text-slate-100">{t("Drop your .apkg here")}</p>
                            <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">{t("or choose a file")}</p>
                        </div>
                        <input ref={fileRef} type="file" accept=".apkg,.colpkg" className="hidden"
                            onChange={e => e.target.files?.[0] && handleFile(e.target.files[0])} />
                        {/* The single highest-value sentence on this screen: most
                            people have never exported a deck and would stop here. */}
                        <p className="mt-4 text-sm text-slate-500 dark:text-slate-400 leading-relaxed">
                            <MarkedText text={t("In Anki: {{menu}}. Leave “Include scheduling information” ticked to keep your review history. Your pictures and audio come across too.", { menu: marked(t("File → Export → Anki Deck Package (.apkg)")) })} className="font-medium text-slate-700 dark:text-slate-300" />
                        </p>
                    </div>
                )}

                {/* ---- 2. reading ---- */}
                {phase === 'reading' && (
                    <div className="p-10 flex flex-col items-center gap-3 text-center">
                        <Loader2 size={28} className="animate-spin text-accent" />
                        <p className="text-sm text-slate-600 dark:text-slate-300">
                            {progress < 100 ? t("Uploading… {{progress}}%", { progress }) : t("Reading your deck…")}
                        </p>
                        <ProgressBar value={progress} minVisible={4} size="sm" decorative className="w-full max-w-xs" />
                        <p className="text-sm text-slate-500 dark:text-slate-400">{t("Nothing is added to your library yet.")}</p>
                    </div>
                )}

                {/* ---- 3. preview: decide against something visible ---- */}
                {phase === 'preview' && preview && stats && coming && (
                    <div className="p-5 space-y-5">
                        <p className="text-sm text-slate-700 dark:text-slate-200">
                            <span className="font-semibold text-slate-900 dark:text-white">{t("{{cards}} cards", { count: cardCount, cards: num(cardCount) })}</span>
                            {' '}{t("from {{count}} decks", { count: decks.length })}.
                            {/* Links are not an option to tick — they are part of
                                the card, like its formatting. Saying so here is
                                the point: a deck whose answers are half Khan
                                Academy links is a deck whose value would be
                                halved by dropping them, and the previous
                                importer dropped every one. */}
                            {(coming.links ?? 0) > 0 && (
                                <> {t("{{value}} links come across — on the cards, and gathered under their topics.", { count: coming.links ?? 0, value: num(coming.links ?? 0) })}</>
                            )}
                        </p>

                        {/* The field-mapping check, done by looking rather than configuring. */}
                        <div>
                            <div className="flex items-center justify-between gap-3 mb-2">
                                <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                                    {t("How your cards will look")}
                                </h3>
                                {samples.length > 1 && (
                                    <div className="flex items-center gap-1">
                                        <IconButton onClick={() => setSample(i => (i - 1 + samples.length) % samples.length)} label={t("Previous example")} icon={<ChevronLeft size={16} />} />
                                        <span className="text-xs tabular-nums text-slate-500 dark:text-slate-400 select-none">
                                            <span dir="ltr">{shown + 1} / {samples.length}</span>
                                        </span>
                                        <IconButton onClick={() => setSample(i => (i + 1) % samples.length)} label={t("Next example")} icon={<ChevronRight size={16} />} />
                                    </div>
                                )}
                            </div>
                            <div className="space-y-2">
                                {samples.slice(shown, shown + 1).map((s, i) => (s.covers ? (
                                    // Both sides at once, as for a card of words:
                                    // beside each other where there is room.
                                    <div key={i} data-testid="anki-sample"
                                        className="grid grid-cols-[repeat(auto-fit,minmax(15rem,1fr))] gap-px overflow-hidden rounded-xl border border-line text-sm text-strong">
                                        {[false, true].map(flipped => (
                                            // `border-line`'s colour, in a style: a class used once would stand in the first load.
                                            <div key={String(flipped)} style={{ outlineColor: 'rgb(var(--color-border-line) / var(--color-border-line-a, 1))' }}
                                                className={`min-w-0 px-3 pt-2.5 pb-3 outline outline-1 ${flipped ? 'bg-sunken' : 'bg-surface'}`}>
                                                <span className="mb-1.5 block text-xs font-semibold text-muted">{flipped ? t("Answer") : t("Question")}</span>
                                                <CoverFace covers={s.covers!} picture={s.media.front[0]} heading={s.front} name={s.back} note={s.extra} flipped={flipped} size="feed" />
                                            </div>
                                        ))}
                                    </div>
                                ) : (
                                    <div key={i} data-testid="anki-sample"
                                        className="rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden text-sm bg-white dark:bg-slate-800">
                                        {/* Both sides are LABELLED. The swap
                                            toggle asks "are these the wrong way
                                            round?", which is not answerable while
                                            the only thing telling them apart is
                                            which one happens to be on top. */}
                                        <div className="px-3 pt-2.5 pb-2.5 text-slate-900 dark:text-slate-100 whitespace-pre-wrap break-words">
                                            <span className="mb-1.5 block text-2xs font-semibold text-slate-500 dark:text-slate-400">{t("Question")}</span>
                                            {/* Rendered exactly as the imported card will
                                                render it — readings above their kanji, the
                                                target word marked. A preview that showed the
                                                raw `好[す]き` would be a preview of a
                                                different import. */}
                                            <CardText content={s.front} />
                                            {/* The real files, from the same URL the imported
                                                card will use — a preview of media you cannot
                                                see or hear is not a preview of it. */}
                                            {includeMedia && <CardMedia media={s.media.front} size="preview" className="mt-2" />}
                                        </div>
                                        <div className="px-3 pt-2.5 pb-3 border-t border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/40 text-slate-700 dark:text-slate-200 whitespace-pre-wrap break-words">
                                            <span className="mb-1.5 block text-2xs font-semibold text-slate-500 dark:text-slate-400">{t("Answer")}</span>
                                            <CardText content={s.back} />
                                            {/* The reading / sentence / translation the deck's
                                                own template shows under the answer. Visible in
                                                the preview because it is the clearest evidence
                                                that the right field became the answer. */}
                                            <CardExtra text={s.extra} className="mt-1.5 text-xs" />
                                            {includeMedia && <CardMedia media={s.media.back} size="preview" className="mt-2" />}
                                        </div>
                                    </div>
                                )))}
                            </div>
                            {/* The swap control sits UNDER the card it changes,
                                next to the question it answers — at the top of
                                the block it was a setting to be configured
                                before there was anything to judge it against. */}
                            {!samples[shown]?.covers && <div className="mt-2 flex items-center justify-between gap-3">
                                <p className="text-sm text-slate-500 dark:text-slate-400">
                                    {t("Wrong way round?")}
                                </p>
                                <Button
                                    size="sm"
                                    variant={swap ? 'subtle' : 'neutral'}
                                    onClick={() => setSwap(v => !v)}
                                    aria-pressed={swap}
                                    icon={<ArrowLeftRight size={14} aria-hidden="true" />}
                                >
                                    {swap ? t("Swapped") : t("Swap front/back")}
                                </Button>
                            </div>}
                        </div>

                        {/* What is coming — the deck tree becomes topics. */}
                        <details className="rounded-lg border border-slate-200 dark:border-slate-700">
                            {/* The app's own chevron, not the browser's ▸ — which is
                                a different shape, weight and size in every engine and
                                half the size of every other disclosure's mark. */}
                            <summary className="flex items-center gap-2 px-3 py-2 text-sm text-slate-700 dark:text-slate-200 cursor-pointer select-none list-none [&::-webkit-details-marker]:hidden">
                                <ChevronRight className="w-4 h-4 shrink-0 text-slate-400 transition-transform [details[open]>summary>&]:rotate-90" aria-hidden="true" />
                                {/* Say what the tree will actually look like.
                                    A big deck is cut into stages in its own
                                    order, which is a consequence worth showing
                                    BEFORE the commit — the same rule the rest of
                                    this screen follows. */}
                                <span className="min-w-0">
                                    {decks.length === 1
                                        ? ((decks[0]?.stages ?? 0) > 1 ? t("How this deck will be laid out") : t("1 deck becomes a topic"))
                                        : t("{{length}} decks become topics", { count: decks.length, length: decks.length })}
                                </span>
                            </summary>
                            <ul className="px-3 pb-3 space-y-1 max-h-40 overflow-y-auto">
                                {decks.map(d => (
                                    <li key={d.name} className="flex justify-between gap-3 text-xs text-slate-600 dark:text-slate-400">
                                        <span className="truncate">{d.name.replace(/::/g, ' › ')}</span>
                                        <span className="shrink-0 tabular-nums">
                                            {num(d.count)}
                                            {/* A JSX line break is no space: without this the
                                                count and the dot read "1,100· 22 sections". */}
                                            {(d.stages ?? 0) > 1 && ' '}
                                            {(d.stages ?? 0) > 1 && t("· {{stages}} sections", { count: d.stages ?? 0, stages: d.stages })}
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        </details>

                        {/* What is NOT coming — always visible, never behind a click. */}
                        {(coming.skipped > 0 || preview.warnings.length > 0) && (
                            <div className="rounded-lg bg-slate-50 dark:bg-slate-900/40 p-3 space-y-1.5">
                                {coming.skipped > 0 && (
                                    <p className="text-sm text-slate-600 dark:text-slate-300">
                                        <span className="font-medium">
                                            {coming.skipped === 1
                                                ? t("1 note will not become a card:")
                                                : t("{{skipped}} notes will not become cards:", { count: coming.skipped, skipped: coming.skipped })}
                                        </span>{' '}
                                        {Object.entries(coming.skipReasons)
                                            .map(([reason, n]) => `${n} ${reason}`)
                                            .join(', ')}.
                                    </p>
                                )}
                                {preview.warnings.map((w, i) => (
                                    <p key={i} className="text-sm text-slate-500 dark:text-slate-400">{w}</p>
                                ))}
                            </div>
                        )}

                        {/* The only three settings. */}
                        <div className="space-y-2.5">
                            <Field label={t("Course name")}>
                                {id => (
                                    <NameWithLook id={id} value={projectName} onChange={setProjectName} onFocused={setWritingName}
                                        picker={deckLook} placeholder={preview.suggestedName} disabled={busy} />
                                )}
                            </Field>
                            {mediaCount > 0 && (
                                <OptionRow
                                    checked={includeMedia}
                                    onChange={setIncludeMedia}
                                    title={t("Bring the pictures and audio")}
                                >
                                    <span className="inline-flex items-center gap-1 align-middle">
                                        {(stats.mediaImages ?? 0) > 0 && (
                                            <><ImageIcon size={12} aria-hidden="true" />{num((stats.mediaImages ?? 0))}</>
                                        )}
                                        {(stats.mediaSounds ?? 0) > 0 && (
                                            <><Volume2 size={12} aria-hidden="true" className="ms-1.5" />{num((stats.mediaSounds ?? 0))}</>
                                        )}
                                    </span>
                                    {' '}
                                    {t("· {{bytes}} kept on this machine.", { bytes: formatBytes(stats.mediaBytes ?? 0) })}
                                    {!includeMedia && coverCards > 0 && (
                                        <span className="block">{t("{{value}} cards ask about a part of a picture and stay out without it.", { count: coverCards, value: num(coverCards) })}</span>
                                    )}
                                </OptionRow>
                            )}
                            <OptionRow
                                checked={keepSchedule}
                                onChange={setKeepSchedule}
                                title={t("Keep my Anki review schedule")}
                            >
                                {t("Cards keep the intervals they earned, so you carry on instead of starting over.")}
                            </OptionRow>
                        </div>
                    </div>
                )}

                {/* ---- 4. done ---- */}
                {phase === 'done' && result && (
                    <div className="p-5 space-y-4">
                        <div className="flex items-start gap-3">
                            <span className="mt-0.5 w-8 h-8 rounded-full bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300 flex items-center justify-center shrink-0">
                                <Check size={18} />
                            </span>
                            <div>
                                <p className="font-medium text-slate-900 dark:text-slate-100">
                                    {t("{{imported}} cards imported into “{{name}}”.", { count: result.imported, imported: num(result.imported), name: result.name })}
                                </p>
                                {result.skipped > 0 && (
                                    <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
                                        {t("{{skipped}} notes were left behind, as listed before the import.", { count: result.skipped, skipped: num(result.skipped) })}
                                    </p>
                                )}
                            </div>
                        </div>
                        <p className="text-sm text-slate-500 dark:text-slate-400 leading-relaxed">
                            {result.stages
                                ? <>
                                    <MarkedText text={t("Cut into {{stages}} sections in the deck’s own order, so you can see where you are in it.", { count: result.stages, stages: marked(num(result.stages)) })} className="font-medium text-slate-700 dark:text-slate-200" />{' '}
                                    {result.stages > 1
                                        ? t("Reviews are scheduled by FSRS, and new cards arrive a few a day rather than all at once.")
                                        : t("Reviews are scheduled by FSRS, and the rest of the app works on them from here.")}
                                </>
                                : t("Your decks are now topics. Reviews are scheduled by FSRS, and the rest of the app works on them from here.")}
                        </p>
                    </div>
                )}
                </div>

                {/* The commit is the one control that must never be somewhere
                    else on the page: the deck list, the skipped-notes block and
                    the options all grow with the deck, and on a phone that put
                    the button below the fold on exactly the decks that took
                    longest to read. */}
                {phase === 'preview' && preview && stats && (
                    <DialogFooter>
                        <Button variant="quiet" onClick={close} disabled={busy}>
                            {t("Cancel")}
                        </Button>
                        <Button variant="primary" onClick={commit} busy={busy}>
                            {busy ? t("Importing…") : t("Import {{n}} cards", { count: cardCount, n: num(cardCount) })}
                        </Button>
                        {/* Said BEFORE they commit, not after — that is what
                            makes pressing the button feel cheap. */}
                        <p className="basis-full text-sm text-slate-500 dark:text-slate-400 text-center">
                            {t("This creates a new course. You can undo it afterwards.")}
                        </p>
                    </DialogFooter>
                )}
                {phase === 'done' && result && (
                    <DialogFooter>
                        <Button onClick={undo} disabled={busy} icon={<Undo2 size={16} aria-hidden="true" />}>
                            {t("Undo")}
                        </Button>
                        <Button variant="primary" onClick={() => { openProject(result.projectId); close(); }} disabled={busy} icon={<ArrowRight size={16} aria-hidden="true" />}>
                            {t("Open it")}
                        </Button>
                    </DialogFooter>
                )}
            </div>
        </div>
    );
}

/**
 * One yes/no choice, as a row you press rather than a native checkbox.
 *
 * The native control is 13px, painted by the OS, and ignores everything this
 * app knows about its own surfaces — next to a card preview and an accent
 * button it reads as an unstyled form left over from somewhere else, and its
 * hit area is a tenth of the row of text explaining it. So: the real input is
 * kept (it is what makes the label, the keyboard and the screen reader work)
 * and moved off screen, the box beside it is drawn from the app's own accent,
 * and the whole row — title, description, box — is the target.
 *
 * `peer-focus-visible` is what keeps that honest: the focus ring has to move to
 * the thing that looks like the control, or a keyboard user sees nothing at all.
 */
function OptionRow({ checked, onChange, title, children }: {
    checked: boolean;
    onChange: (v: boolean) => void;
    title: string;
    children: React.ReactNode;
}) {
    return (
        <label className={`flex items-start gap-3 rounded-xl border p-3 cursor-pointer transition-colors ${checked
            ? 'border-accent/40 bg-accent/5'
            : 'border-slate-200 dark:border-slate-700 can-hover:hover:bg-slate-50 dark:can-hover:hover:bg-slate-700/40'}`}>
            <Checkbox checked={checked} onChange={onChange} className="mt-0.5" />
            <span className="min-w-0">
                <span className="block text-sm font-medium text-slate-900 dark:text-slate-100">{title}</span>
                <span className="mt-0.5 block text-sm text-slate-500 dark:text-slate-400 leading-relaxed">{children}</span>
            </span>
        </label>
    );
}
