import { useState, useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { refusedHere } from '../../refusedSettings';
import { useStore } from '../../store';
import { api, OllamaModel } from '../../api';
import {
    RefreshCw, Loader2, Search, Database,
    Image as ImageIcon, Map as MapIcon, FileText, Camera,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Button } from '../ui/Button';
import ActionLine, { ACTION_LINE_TEXT } from '../ui/ActionLine';
import SegmentedControl from '../ui/SegmentedControl';
import ProgressBar from '../ui/ProgressBar';
import Switch from '../ui/Switch';
import Radio from '../ui/Radio';
import { Explain, ExpandableSection } from '../ui/Disclosure';
import ModelPicker from '../ModelPicker';
import ImageDescriptionsDialog from './ImageDescriptionsDialog';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { Panel, Collapse } from './SettingsParts';
import type { SettingsSnapshot } from './settingsSnapshot';
import type { AtlasNamingStats } from '../../types';
import type { EmbeddingStatusHandle } from './useEmbeddingStatus';
import { settingTargetId } from '../../utils/settingTarget';
import { switchSaver, valueSaver } from '../../utils/switchSaver';
import { serverText } from '../../utils/serverText';
import { announce } from '../../utils/a11y';
import MarkedText, { marked } from '../ui/MarkedText';

// How to recover math from PDFs whose text layer drops formulas. One UI control
// over two backend settings (pdf_math_recovery + pdf_recovery_vision).
type RecoveryMode = 'off' | 'ocr' | 'auto' | 'vision';

/** The single recovery control, read from the two backend settings. */
function recoveryModeOf(recovery: string | undefined, vision: string | undefined): RecoveryMode {
    if ((recovery ?? 'auto') === 'off') return 'off';
    const vis = vision ?? 'auto';
    return vis === 'never' ? 'ocr' : vis === 'always' ? 'vision' : 'auto';
}

/**
 * One row of the Model-jobs panel: a background job that uses a model. It is
 * the shared `ExpandableSection` in its `row` variant and nothing else — the
 * open tint, the accent rule, the narrow-screen handling of the state line and
 * the indented body all live there now, because "Fit the app to your
 * history", "Records & diagnostics" and "Background, sign-in and quitting"
 * were three hand-written copies of this same shape that each got one detail
 * different.
 *
 * `aside` is the read-only answer on the summary line — each body carries the
 * control that sets it — so a closed row still says whether the job is on.
 */
function ModelJobRow({ icon, title, desc, aside, children, id }: {
    icon: LucideIcon;
    title: React.ReactNode;
    desc: React.ReactNode;
    aside?: React.ReactNode;
    children: React.ReactNode;
    /** A link target (`/settings#jobs/<target>`), as `settingTargetId` builds it. */
    id?: string;
}) {
    return (
        <ExpandableSection id={id} variant="row" icon={icon} title={title} desc={desc} aside={aside}>
            {children}
        </ExpandableSection>
    );
}

/** Settings → AI & Models → Model jobs. The model list, the chat model and the
 *  embedding status are the model section's, handed down. */
export default function ModelJobsSection({ active, snapshot, models, modelsLoading, loadModels, currentModel, emb }: {
    active: boolean;
    snapshot: SettingsSnapshot | null;
    models: OllamaModel[];
    modelsLoading: boolean;
    loadModels: () => void;
    currentModel: string;
    emb: EmbeddingStatusHandle;
}) {
    const { t: tr } = useTranslation();
    const num = useNumberFormat();
    const addToast = useStore(s => s.addToast);
    // Whether project creation curates web resources for every leaf topic — by
    // far its most expensive phase (a search + a model call per topic).
    const [findResources, setFindResources] = useState(true);
    // Whether a lesson part reads an excerpt of its topic's first two links.
    const [readLinks, setReadLinks] = useState(true);
    // Whether creation looks for photos for the topics learned by sight.
    const [findPhotos, setFindPhotos] = useState(true);
    const [recoveryMode, setRecoveryMode] = useState<RecoveryMode>('auto');
    // Optional dedicated vision model for PDF recovery ('' = use the chat model).
    const [recoveryVisionModel, setRecoveryVisionModel] = useState('');
    // Optional dedicated model for naming atlas regions ('' = use the chat model).
    const [atlasNamingModel, setAtlasNamingModel] = useState('');
    // Regions the naming model gave up on, counted by the server against the
    // last map it built (it never builds one for this). Asked again once a new
    // naming model is SAVED, because the count is per model and a read sent
    // before the write lands counts for the old one.
    const [naming, setNaming] = useState<AtlasNamingStats | null>(null);
    const [namingSaved, setNamingSaved] = useState(0);
    useEffect(() => {
        if (!active) return;
        let live = true;
        api.getAtlasNaming().then(s => { if (live) setNaming(s); }).catch(() => { if (live) setNaming(null); });
        return () => { live = false; };
    }, [active, namingSaved]);
    const { embStatus, embModelInput, setEmbModelInput, loadEmbStatus } = emb;
    // While files wait for the index, the count below is read again, so it moves
    // by itself. Off, the waiting ones wait on purpose, and nothing is asked.
    const embWaiting = active && !!embStatus?.config.enabled && embStatus.stats?.pending > 0;
    useEffect(() => {
        if (!embWaiting) return;
        const timer = setInterval(() => { void loadEmbStatus({ probe: false }); }, 2000);
        return () => clearInterval(timer);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- `loadEmbStatus` is a new function every render
    }, [embWaiting]);
    // A refused embedding setting is said. The switch and the provider are
    // drawn from the status, so they never moved; the model field is put back.
    const embSaveFailed = (e: any) => { addToast('error', tr("That wasn't saved"), e?.message); };
    const [embReindexing, setEmbReindexing] = useState(false);
    // What the endpoint serving embeddings lists as embedding models — asked
    // again whenever which endpoint that is could have changed.
    const [embList, setEmbList] = useState<{ provider: string; available: boolean; models: string[] } | null>(null);
    const loadEmbList = () => { api.getEmbeddingModels().then(setEmbList).catch(() => setEmbList(null)); };
    useEffect(loadEmbList, [embStatus?.config.provider, currentModel]);  // eslint-disable-line react-hooks/exhaustive-deps
    const embPickerModels = useMemo<OllamaModel[]>(
        () => (embList?.models ?? []).map(name => ({ name, size: 0, modified_at: '', digest: '' })),
        [embList],
    );

    // Card-image descriptions. Polled while a sweep runs — it is a background
    // chain with no stream of its own, and a progress bar that only moves on a
    // reload is worse than no progress bar.
    const [mediaStats, setMediaStats] = useState<import('../../types').MediaDescriptionStatus | null>(null);
    const [descriptionsOpen, setDescriptionsOpen] = useState(false);
    const loadMediaStats = async () => {
        try { setMediaStats(await api.getMediaDescriptionStatus()); }
        catch { /* older backend — the section simply shows nothing */ }
    };
    useEffect(() => {
        if (!mediaStats?.running) return;
        const t = setInterval(loadMediaStats, 2000);
        return () => clearInterval(t);
    }, [mediaStats?.running]);
    useEffect(() => { loadMediaStats(); }, []);

    // This panel's half of the one settings read (see settingsSnapshot.ts).
    useEffect(() => {
        if (!snapshot?.ok) return;
        const settings = snapshot.values;
        setFindResources(settings.creation_find_resources !== 'false');
        setReadLinks(settings.lesson_reads_links !== 'false');
        setFindPhotos(settings.creation_find_photos !== 'false');
        recoveryStored.current = { recovery: settings.pdf_math_recovery, vision: settings.pdf_recovery_vision };
        setRecoveryMode(recoveryModeOf(settings.pdf_math_recovery, settings.pdf_recovery_vision));
        if (settings.pdf_recovery_vision_model !== undefined) setRecoveryVisionModel(settings.pdf_recovery_vision_model);
        if (settings.atlas_naming_model !== undefined) setAtlasNamingModel(settings.atlas_naming_model);
    }, [snapshot]);

    const findResourcesSaver = useRef(switchSaver()).current;
    const saveFindResources = async (enabled: boolean) => {
        try {
            await findResourcesSaver(enabled, setFindResources, () => api.setSetting('creation_find_resources', enabled ? 'true' : 'false'));
        } catch (e: any) {
            addToast('error', tr("That wasn't saved"), e.message);
        }
    };

    const readLinksSaver = useRef(switchSaver()).current;
    const saveReadLinks = async (enabled: boolean) => {
        try {
            await readLinksSaver(enabled, setReadLinks, () => api.setSetting('lesson_reads_links', enabled ? 'true' : 'false'));
        } catch (e: any) {
            addToast('error', tr("That wasn't saved"), e.message);
        }
    };

    const findPhotosSaver = useRef(switchSaver()).current;
    const saveFindPhotos = async (enabled: boolean) => {
        try {
            await findPhotosSaver(enabled, setFindPhotos, () => api.setSetting('creation_find_photos', enabled ? 'true' : 'false'));
        } catch (e: any) {
            addToast('error', tr("That wasn't saved"), e.message);
        }
    };

    // One UI control → two backend settings (feature on/off, and how vision is used).
    // The control shows the new mode at once; once the last press is answered
    // it shows the mode the stored pair makes. Each half is recorded as it is
    // written, so a half-written pair (neither the old mode nor the new one)
    // is shown as what it is, with no read-back that could fail or be dropped.
    const recoveryStored = useRef<{ recovery?: string; vision?: string }>({});
    const recoveryPending = useRef(0);
    const saveRecoveryMode = async (mode: RecoveryMode) => {
        const recovery = mode === 'off' ? 'off' : 'auto';
        const vision = mode === 'ocr' ? 'never' : mode === 'vision' ? 'always' : 'auto';
        recoveryPending.current++;
        setRecoveryMode(mode);
        const results = await Promise.allSettled([
            api.setSetting('pdf_math_recovery', recovery).then(() => { recoveryStored.current = { ...recoveryStored.current, recovery }; }),
            api.setSetting('pdf_recovery_vision', vision).then(() => { recoveryStored.current = { ...recoveryStored.current, vision }; }),
        ]);
        if (--recoveryPending.current === 0) {
            setRecoveryMode(recoveryModeOf(recoveryStored.current.recovery, recoveryStored.current.vision));
        }
        const refused = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
        if (refused) addToast('error', tr("That wasn't saved"), refused.reason?.message);
    };

    const recoveryModelSaver = useRef(valueSaver<string>()).current;
    const saveRecoveryVisionModel = async (model: string) => {
        try {
            await recoveryModelSaver(model, recoveryVisionModel, setRecoveryVisionModel,
                () => api.setSetting('pdf_recovery_vision_model', model));
        } catch (e: any) {
            addToast('error', tr("That wasn't saved"), e?.message);
        }
    };

    const namingModelSaver = useRef(valueSaver<string>()).current;
    const saveAtlasNamingModel = async (model: string) => {
        try {
            await namingModelSaver(model, atlasNamingModel, setAtlasNamingModel,
                () => api.setSetting('atlas_naming_model', model));
            setNamingSaved(n => n + 1);
        } catch (e: any) {
            addToast('error', tr("That wasn't saved"), e?.message);
        }
    };

    return (
        <>
            {/* MODEL JOBS — the five background jobs that can spend model
                calls. Five sections with a heading and paragraph each
                would be a wall of headings under the model setup,
                and answering "what uses my model while I am
                not looking" would mean reading all five. They are one
                panel: one row
                per job — name, one line on what it does, its current
                state on the CLOSED row — and the job's own controls in
                the opened body, unchanged. The state on the closed row
                is the read-only answer and each body carries the
                control that sets it, so nothing a reader would act on
                hides behind a closed row. The long paragraphs keep
                their keys by moving verbatim into the disclosure. */}
            <section>
                {/* No intro: each row says its own state, and resource
                    hunting ships on, so no promise that nothing runs unasked. */}
                {/* A full-strength divider, not the hairline the other lists
                    use: these rows OPEN, and two open neighbours are two grey
                    bodies that a `slate-100` line could not part. */}
                <Panel flush className="divide-y divide-line">
                    <ModelJobRow
                        id={settingTargetId('resource-hunting')}
                        icon={Search}
                        title={tr("Resource hunting")}
                        desc={tr("Searches the web for links for every topic while a course is created.")}
                        aside={findResources && readLinks ? tr("On") : !findResources && !readLinks ? tr("Off") : tr("Partly on")}
                    >
                        {/* The same shape as "Enable semantic search" further
                            down: name left, switch right, so the two on/off
                            settings in one list are drawn one way. */}
                        <div className="flex items-center justify-between gap-4">
                            <div className="min-w-0">
                                <label htmlFor="creation-find-resources" className="block cursor-pointer font-medium text-strong">
                                    {tr("Find resources for every topic during creation")}
                                </label>
                                <p className="text-sm text-muted">
                                    {tr("Turn this off for large courses. Existing courses are unaffected, and you can always use “Find” on a topic to fetch links on demand.")}
                                </p>
                            </div>
                            <Switch
                                id="creation-find-resources"
                                checked={findResources}
                                onChange={v => void saveFindResources(v)}
                                label={tr("Find resources for every topic during creation")}
                            />
                        </div>
                        <div className="mt-3 flex items-center justify-between gap-4">
                            <div className="min-w-0">
                                <label htmlFor="lesson-reads-links" className="block cursor-pointer font-medium text-strong">
                                    {tr("Let lessons read their topic’s links")}
                                </label>
                                <p className="text-sm text-muted">
                                    {tr("When a lesson is written, the app opens the topic’s first two web links and gives the model the passage that matches the lesson. Your course’s own files come first, and a lesson that uses a page links to it.")}
                                </p>
                                <p className="mt-1 text-sm text-muted">
                                    {tr("The app also opens a link you paste into a topic, to name it by its page’s title.")}
                                </p>
                            </div>
                            <Switch
                                id="lesson-reads-links"
                                checked={readLinks}
                                onChange={v => void saveReadLinks(v)}
                                label={tr("Let lessons read their topic’s links")}
                            />
                        </div>
                    </ModelJobRow>

                    <ModelJobRow
                        id={settingTargetId('photos')}
                        icon={Camera}
                        title={tr("Photos")}
                        desc={tr("Finds freely licensed photos for topics you learn by looking.")}
                        aside={findPhotos ? tr("On") : tr("Off")}
                    >
                        <div className="flex items-center justify-between gap-4">
                            <div className="min-w-0">
                                <label htmlFor="creation-find-photos" className="block cursor-pointer font-medium text-strong">
                                    {tr("Find photos for topics learned by sight")}
                                </label>
                                <p className="text-sm text-muted">
                                    {tr("When a course is created, the model marks the topics you learn by looking and names examples. The app searches Wikimedia Commons for each one, keeps only photos under CC0, public domain, CC BY or CC BY-SA, and stores them with their credit in the course so they show offline. From your course it sends Commons only the search words. The model picks by each file’s title and description; when your vision model can see images, it also looks at the photo it picked.")}
                                </p>
                            </div>
                            <Switch
                                id="creation-find-photos"
                                checked={findPhotos}
                                onChange={v => void saveFindPhotos(v)}
                                label={tr("Find photos for topics learned by sight")}
                            />
                        </div>
                    </ModelJobRow>

                    <ModelJobRow
                        id={settingTargetId('pdf-math')}
                        icon={FileText}
                        title={tr("PDF math recovery")}
                        desc={tr("Re-reads PDF pages whose formulas were lost.")}
                        aside={recoveryMode === 'auto' ? tr("Auto (recommended)")
                            : recoveryMode === 'vision' ? tr("Prefer vision model")
                                : recoveryMode === 'ocr' ? tr("OCR only")
                                    : tr("Off")}
                    >
                        <div className="space-y-2">
                            {([
                                { value: 'auto', label: tr("Auto (recommended)"), desc: tr("Use a vision model when the app can confirm the model supports images (Ollama); otherwise OCR.") },
                                { value: 'vision', label: tr("Prefer vision model"), desc: tr("Always send pages to your model as images. Choose this only if your API endpoint serves a vision model — a text-only model will invent formulas.") },
                                { value: 'ocr', label: tr("OCR only"), desc: tr("Never use the model; recover with local OCR. Fully offline; OCR misreads some notation.") },
                                { value: 'off', label: tr("Off"), desc: tr("Don't recover — keep the raw text layer even when formulas are missing.") },
                            ] as const).map(opt => (
                                <label
                                    key={opt.value}
                                    className={`flex items-start gap-3 p-3 rounded-lg border cursor-pointer transition ${recoveryMode === opt.value
                                        ? 'border-accent bg-accent/5'
                                        : 'border-control can-hover:hover:bg-hover'}`}
                                >
                                    <Radio
                                        name="recovery-mode"
                                        value={opt.value}
                                        checked={recoveryMode === opt.value}
                                        onChange={() => saveRecoveryMode(opt.value)}
                                        className="mt-0.5"
                                    />
                                    <span className="min-w-0">
                                        <span className="block font-medium text-strong">{opt.label}</span>
                                        <span className="block text-sm text-secondary">{opt.desc}</span>
                                    </span>
                                </label>
                            ))}

                            {/* Dedicated vision model — so chat can stay on a text-only
                                model while pages are transcribed by a vision model on the
                                same provider. Only relevant when vision may run. */}
                            {(recoveryMode === 'auto' || recoveryMode === 'vision') && !refusedHere('pdf_recovery_vision_model') && (
                                <div className="pt-2 mt-1 border-t border-line">
                                    <label className="block text-sm font-medium text-normal mb-1">
                                        {tr("Vision model")}
                                    </label>
                                    <p className="text-sm text-muted mb-2">
                                        {tr("Which model transcribes the pages. Leave as the chat model, or pick a vision-capable one (e.g. run tutoring on a text model and recovery on a vision model).")}
                                    </p>
                                    <ModelPicker
                                        label={tr("Vision model")}
                                        value={recoveryVisionModel}
                                        onChange={saveRecoveryVisionModel}
                                        models={models}
                                        loading={modelsLoading}
                                        onRefresh={loadModels}
                                        inherit={{ label: tr("Same as the chat model"), detail: currentModel || undefined }}
                                    />
                                </div>
                            )}
                        </div>
                    </ModelJobRow>

                    {!refusedHere('atlas_naming_model') && <ModelJobRow
                        id={settingTargetId('atlas-names')}
                        icon={MapIcon}
                        title={tr("Atlas region names")}
                        desc={tr("Names each region of your map from its topics. Without a model, a region takes its central topic’s title.")}
                        aside={naming?.givenUp
                            ? tr("{{count}} regions unnamed", { count: naming.givenUp })
                            : (atlasNamingModel || tr("Same as the chat model"))}
                    >
                        <label className="block text-sm font-medium text-normal mb-1">
                            {tr("Naming model")}
                        </label>
                        <p className="text-sm text-muted mb-2">
                            {tr("Leave as the chat model, or pick a smaller, faster one for these short names.")}
                        </p>
                        <ModelPicker
                            label={tr("Naming model")}
                            value={atlasNamingModel}
                            onChange={saveAtlasNamingModel}
                            models={models}
                            loading={modelsLoading}
                            onRefresh={loadModels}
                            inherit={{ label: tr("Same as the chat model"), detail: currentModel || undefined }}
                        />
                        {!!naming?.givenUp && (
                            <p className="text-sm text-normal mt-2">
                                {tr("{{count}} regions could not be named by {{model}} and keep their most central topic’s title. Pick a different naming model, or rename them yourself on the Atlas page.",
                                    { count: naming.givenUp, model: naming.model || tr("the current model") })}
                            </p>
                        )}
                        <p className="text-sm text-muted mt-2">
                            {tr("Names are kept per region and survive a model change — switching this only affects regions that have no name yet. You can rename any region by hand on the Atlas page.")}
                        </p>
                    </ModelJobRow>}

                    <ModelJobRow
                        id={settingTargetId('card-pictures')}
                        icon={ImageIcon}
                        title={tr("Describe card pictures")}
                        desc={tr("Describes photo questions, so the AI and screen readers can read them.")}
                        aside={mediaStats
                            ? (mediaStats.images > 0
                                ? tr("{{described}} of {{images}} described", { described: num(mediaStats.described), images: num(mediaStats.images) })
                                : tr("No pictures yet"))
                            : '…'}
                    >
                        {!mediaStats || mediaStats.images === 0 ? (
                            <p className="text-sm text-secondary">
                                {tr("No cards in your library have pictures yet. Importing an Anki deck is the usual way they arrive.")}
                            </p>
                        ) : (
                            <>
                                <div className="flex items-baseline justify-between gap-3 flex-wrap">
                                    <p className="text-sm text-normal">
                                        <MarkedText
                                            text={tr("{{described}} of {{images}} pictures described.", { count: mediaStats.images, described: marked(num(mediaStats.described)), images: marked(num(mediaStats.images)) })}
                                            className="font-semibold text-strong"
                                        />
                                    </p>
                                    <p className="text-sm text-muted">
                                        {[
                                            tr("{{byAuthor}} by the deck author", { byAuthor: num(mediaStats.byAuthor) }),
                                            mediaStats.byVision > 0 && tr("{{byVision}} by your model", { byVision: num(mediaStats.byVision) }),
                                            (mediaStats.byLearner ?? 0) > 0 && tr("{{byLearner}} by you", { byLearner: num(mediaStats.byLearner ?? 0) }),
                                        ].filter(Boolean).join(' · ')}
                                    </p>
                                </div>
                                <ProgressBar value={mediaStats.described} max={mediaStats.images} decorative />
                                {mediaStats.running ? (
                                    <div className="flex items-center justify-between gap-3">
                                        <p className="text-sm text-secondary flex items-center gap-2">
                                            <Loader2 className="w-4 h-4 animate-spin" />
                                            {/* One sentence, not "done," and "failed of" glued around
                                                the numbers: no language could order those pieces. */}
                                            {tr("{{done}} done, {{failed}} failed of {{total}}", { done: num(mediaStats.done ?? 0), failed: num(mediaStats.failed ?? 0), total: num(mediaStats.total ?? 0) })}
                                        </p>
                                        <Button
                                            onClick={async () => { await api.cancelMediaDescriptions().catch(() => { }); loadMediaStats(); }}
                                        >
                                            {tr("Stop")}
                                        </Button>
                                    </div>
                                ) : mediaStats.pending > 0 ? (
                                    <div className="flex items-center justify-between gap-3 flex-wrap">
                                        <p className="text-sm text-muted">
                                            {tr("{{pending}} still to describe — one call to your vision model per picture. You can stop it at any point and what is done stays done.", { pending: num(mediaStats.pending) })}
                                        </p>
                                        <Button
                                            variant="primary"
                                            onClick={async () => {
                                                const r = await api.runMediaDescriptions().catch((e: any) => ({ started: false, reason: e.message }));
                                                if (!r.started) addToast('error', tr("Could not start"), r.reason);
                                                loadMediaStats();
                                            }}
                                        >
                                            {tr("Describe {{pending}} pictures", { count: mediaStats.pending, pending: num(mediaStats.pending) })}
                                        </Button>
                                    </div>
                                ) : (
                                    <p className="text-sm text-success">
                                        {tr("Every picture has a description.")}
                                    </p>
                                )}
                            </>
                        )}
                        {mediaStats && mediaStats.images > 0 && (
                            <div className="mt-3">
                                <Button onClick={() => setDescriptionsOpen(true)}>
                                    {mediaStats.byVision > 0 ? tr("Check the descriptions") : tr("See the descriptions")}
                                </Button>
                                <ImageDescriptionsDialog open={descriptionsOpen} onClose={() => setDescriptionsOpen(false)} onChanged={() => void loadMediaStats()} />
                            </div>
                        )}
                    </ModelJobRow>

                    {!refusedHere('embedding_enabled') && <ModelJobRow
                        id={settingTargetId('embeddings')}
                        icon={Database}
                        title={tr("Vault semantic search")}
                        desc={tr("Draws the atlas and searches your files by meaning. Keyword search works without it.")}
                        aside={embStatus ? (embStatus.config.enabled ? tr("On") : tr("Off")) : '…'}
                    >
                        {embStatus && !embStatus.config.vecAvailable ? (
                            <p className="text-sm text-warning">
                                {tr("Searching by meaning isn’t available in this copy. Searching by words still works.")}
                            </p>
                        ) : (
                            <>
                                {/* Enable toggle */}
                                <div className="flex items-center justify-between">
                                    <div>
                                        <p className="font-medium text-strong">{tr("Enable semantic search")}</p>
                                        <p className="text-sm text-muted">{tr("Embed and vector-search your vault files.")}</p>
                                    </div>
                                    <Switch
                                        checked={!!embStatus?.config.enabled}
                                        label={tr("Enable semantic search")}
                                        onChange={async next => {
                                            await api.setEmbeddingSettings({ enabled: next }).catch(embSaveFailed);
                                            loadEmbStatus({ force: true });
                                        }}
                                    />
                                </div>

                                {/* Provider/model/status only matter while the feature
                                    is on — the toggle collapses them away. */}
                                <Collapse open={!!(embStatus?.config.enabled ?? true)}>
                                <div className="mt-4 space-y-4">
                                {/* Embedding provider — may differ from the chat provider */}
                                <div className="pt-4 border-t border-line">
                                    <label className="block font-medium text-strong mb-1">{tr("Embedding provider")}</label>
                                    <p className="text-sm text-muted mb-2">
                                        {tr("Embeddings don’t have to run where chat runs — e.g. chat on an API endpoint, embeddings on Ollama. “Same as chat” follows the provider above.")}
                                    </p>
                                    <SegmentedControl
                                        label={tr("Embedding provider")}
                                        value={embStatus?.config.provider ?? 'auto'}
                                        onChange={async next => {
                                            await api.setEmbeddingSettings({ provider: next as 'auto' | 'ollama' | 'openai' }).catch(embSaveFailed);
                                            loadEmbStatus({ force: true });
                                        }}
                                        options={[
                                            { value: 'auto', label: tr("Same as chat") },
                                            { value: 'ollama', label: tr("Ollama") },
                                            { value: 'openai', label: tr("OpenAI-compatible API") },
                                        ]}
                                        block="narrow"
                                    />
                                </div>

                                {/* Embedding model */}
                                <div className="pt-4 border-t border-line">
                                    <div className="flex flex-wrap items-baseline gap-x-1.5 mb-1">
                                        <label className="font-medium text-strong">{tr("Embedding model")}</label>
                                        {embStatus?.probe?.ok && (
                                            <span className="text-sm text-success">
                                                <span className="inline-block w-1.5 h-1.5 rounded-full bg-success me-1 align-middle" />
                                                {embStatus.probe.dim ? tr("Connected ({{dim}}-dim).", { dim: embStatus.probe.dim }) : tr("Connected.")} {tr("Vault files will be indexed automatically.")}
                                            </span>
                                        )}
                                    </div>
                                    {embList?.available ? (
                                        <p className="text-sm text-muted mb-2">
                                            {/* Nothing chosen yet, and the server's
                                                default for this endpoint is on its
                                                list: say the app picked it, so the
                                                field is not mistaken for a choice. */}
                                            {embStatus?.config.modelIsDefault && embList.models.includes(embStatus.config.model)
                                                ? tr("The app picked this one for your endpoint. Choose another from the list to change it.")
                                                : tr("Pick one of the embedding models your endpoint offers.")}
                                        </p>
                                    ) : (
                                        <p className="text-sm text-muted mb-2">
                                            <MarkedText as="code" className="text-xs whitespace-nowrap" text={tr("Name of the embedding model on the embedding provider above, for example {{model}}. For Ollama, pull it first: {{command}}.", { model: marked('nomic-embed-text'), command: marked('ollama pull nomic-embed-text') })} />
                                        </p>
                                    )}
                                    {/* The endpoint's own EMBEDDING list when it
                                        publishes one; otherwise the chat
                                        provider's list, which is not always
                                        where embeddings run — a suggestion then,
                                        and typing an id the list does not carry
                                        stays first-class either way. */}
                                    <ModelPicker
                                        label={tr("Embedding model")}
                                        value={embModelInput}
                                        onChange={async next => {
                                            setEmbModelInput(next);
                                            if (next.trim() && next.trim() !== embStatus?.config.model) {
                                                await api.setEmbeddingSettings({ model: next.trim() }).catch((e) => {
                                                    embSaveFailed(e);
                                                    // The status read below may fail too; the field is put back now.
                                                    setEmbModelInput(embStatus?.config.model ?? '');
                                                });
                                                loadEmbStatus({ force: true });
                                            }
                                        }}
                                        models={embList?.available ? embPickerModels : models}
                                        loading={modelsLoading}
                                        onRefresh={() => { loadModels(); loadEmbList(); }}
                                        placeholder={tr("nomic-embed-text")}
                                        sizeTiers={false}
                                    />
                                    {/* The built-in default is an Ollama name; on
                                        a hosted endpoint it is simply not there,
                                        and the probe's error alone does not say
                                        what to do about it. */}
                                    {embList?.available && embStatus?.config.model
                                        && !embList.models.includes(embStatus.config.model) && (
                                        <p className="mt-2 text-sm text-warning">
                                            {tr("Your endpoint does not offer “{{model}}”. Pick one of its embedding models from the list.", { model: embStatus.config.model })}
                                        </p>
                                    )}
                                </div>

                                {/* Connection / index status */}
                                <div className="pt-4 border-t border-line space-y-2">
                                    {embStatus?.probe && !embStatus.probe.ok && (
                                        <div className="text-sm">
                                            <p className="text-warning">{tr("Searching by meaning isn't working with this model, so search uses words for now. Pick another model above.")}</p>
                                            {embStatus.probe.reason ? <Explain summary={tr("Technical details")}><p className="break-words text-muted">{serverText(embStatus.probe) || embStatus.probe.reason}</p></Explain> : null}
                                        </div>
                                    )}
                                    {/* `flex-wrap` below: the count is a sentence whose
                                        length is the language's business, and the button
                                        beside it is `shrink-0`, so at 375px in ru the
                                        pair was 34px wider than the panel and
                                        "Переиндексировать всё" was cut by it. A row that
                                        cannot fit both puts the button on its own line,
                                        which it then fills. */}
                                    {embStatus?.stats && (
                                        <div className="flex flex-wrap items-center justify-between gap-3">
                                            <p className={`${ACTION_LINE_TEXT} text-sm text-secondary tabular-nums`}>
                                                <span className="font-medium">{embStatus.stats.indexed}</span> {tr("/ {{total}} files indexed", { count: embStatus.stats.total, total: embStatus.stats.total })}
                                                <span className="text-muted"> {tr("· {{vectors}} vectors", { count: embStatus.stats.vectors, vectors: num(embStatus.stats.vectors) })}</span>
                                                {embStatus.stats.error > 0 && <span className="text-danger"> {tr("· {{error}} failed", { count: embStatus.stats.error, error: num(embStatus.stats.error) })}</span>}
                                            </p>
                                            <ActionLine>
                                            <Button
                                                onClick={async () => {
                                                    setEmbReindexing(true);
                                                    try {
                                                        await api.reindexEmbeddings();
                                                        announce(tr("Re-indexing started"));
                                                        // Read at once: the count starts over, which is the answer to
                                                        // the press, and the reads above follow it from here.
                                                        await loadEmbStatus({ probe: false });
                                                        // With the model gone every file is skipped and none
                                                        // fails, so only asking it again says why nothing moves.
                                                        void loadEmbStatus({ force: true, only: 'probe' }).then(probe => {
                                                            if (probe && !probe.ok) announce(tr("Searching by meaning isn't working with this model, so search uses words for now. Pick another model above."));
                                                        });
                                                    } catch (e: any) {
                                                        addToast('error', tr("Search wasn't updated"), e?.message);
                                                    } finally {
                                                        setEmbReindexing(false);
                                                    }
                                                }}
                                                disabled={!embStatus.config.enabled}
                                                busy={embReindexing}
                                                variant="subtle"
                                                icon={<RefreshCw className="w-4 h-4" aria-hidden="true" />}
                                            >
                                                {tr("Re-index all")}
                                            </Button>
                                            </ActionLine>
                                        </div>
                                    )}
                                </div>
                                </div>
                                </Collapse>
                            </>
                        )}
                    </ModelJobRow>}
                </Panel>
            </section>
        </>
    );
}
