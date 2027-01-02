import { create } from 'zustand';
import type { NavigateFunction } from 'react-router-dom';
import { SearchProvider } from './utils/searchProviders';
import { Project, ProjectUpdate, Node, NodeUpdate, TreeNode, Resource, Toast, EmptiedRow, WrapAsk, ScheduleConfig, PaceData, ConfirmDialogState, ShowConfirmOptions, DashboardData, SearchResults, FeedCard, FeedHeaderData, FeedResponse, FeedStats, FeedConsumeResult, GlobalDueFlashcard, AITaskSummary, TransferInfo, PlacementHeadStart, LessonRating, LessonWrite, CourseNext, TopicCards, AtlasColorMode, AtlasSurface, AppVersion, UpdateStatus, UpdateChannel, ProjectCompletion, FeedScope, FeedPractice, PaperUnreadPoint, scopeKey, AuthTailscaleHint, CourseUpdatePreview } from './types';
import { api, newAttemptId } from './api';
import { dueChanged, onPlanChanged } from './utils/dueChanged';
import { isCancelledRefusal } from './cancelledRefusal';
import { phoneApp } from './phoneApp';
import { beforeSignOut, PhoneError } from './phoneApp';
import { phoneSignedOut, takeSignedOut } from './phoneSession';
import type { ClientSettingKey } from './settingKeys';
import { configureSrs } from './utils/srs';
import { buildTree, getNodePath, todayStr } from './utils/tree';
import { createdToast } from './utils/outlineWords';
import { runsSettled } from './utils/settingRuns';
import { refreshOffers } from './utils/aboutYou';
import { outlineReread, rememberNodeText } from './utils/nodeText';
import { ruleExpansion, applyChoices, withChoices, choicesFromLegacy, choicesFromStorage, ExpansionChoices } from './utils/defaultExpansion';
import { createNodeWriter, nodesAfterMove, nodesAfterReorder } from './utils/dragOrder';
import { dropFlashStart, endDropFlashIf } from './utils/dropFlash';
import { PLAN_ROWS_MS, planChange, planChangeLine } from './utils/planChange';
import { deepReplaceStrings } from './utils/deepReplace';
import { failureText } from './utils/failureText';
import { endTalk } from './components/talk/talk';
import { isolate } from './utils/direction';
import { deliverAhead, frontIn, heldKeys, placeCheckpoints, placeSaved, pulledLessonWrite, pulledLessonWrites, pullGate, pullSlots, replacedKeys, streamWait, unseenAfterMerge } from './utils/feedPlacement';
import { blockEnd, heldCourses } from './components/feed/courseBlocks';
import { accentSolidTriplet, accentFgTriplet, isFormerDefaultAccent, parseCssColor } from './utils/color';
import { accentTextSurface } from './utils/accentVars';
import { themeVars, themeColorFor, themeRamp } from './utils/themeRamp';
import { type A11yPrefs, A11Y_KEYS, applyA11yToDom, cachedA11yPrefs, motionReduced, readA11yPrefs, resolveContrast, storedA11yValue, systemPrefersDark, watchSystemPreferences } from './utils/accessibility';
import { announce } from './utils/a11y';
import { glideSettled, glideStep, type Glide } from './utils/glide';
import i18n from './i18n';
// A cycle, and a safe one: each side reads the other only inside functions.
import { openCreationRunForTask } from './components/creation/creationRuns';
import { k, setUiLanguage as applyUiLanguage, resolveLanguagePreference } from './i18n';
import { noteServerReconnected, canReloadNow } from './utils/freshness';
import { confirmUnreachable, lostWithServer, onServerReachChange, seemsNoAnswer, serverDown } from './utils/serverReach';
import { asAnsweredHere } from './utils/keptAnswers';
import type { GradedAnswer } from './utils/grading';
import { allAnswers, answersKnown, QUIET, waitingAnswers, type WaitingAnswer } from './offline/answerStore';
import { answersToSend, giveAnswer, onAnswerSettled, onAnswersStuck, onAnswerUnkept, onWaitingSent, firstSendsOver, sendNow, sendWaiting } from './offline/answerSender';
import { onAnswersSent } from './offline/answersSent';
import { checkOnScreen, onCheckJudged } from './offline/checks';
import { computerSaid, withTheComputersWord } from './offline/topicEnds';
import { closeCourses, coursesOpen, forgetCourses, fromCopy, listKnown, noteLibrary } from './offline/courses';
import { coursesListed } from './offline/keepAll';
import { fromDevice, sameSource } from './offline/fromDevice';
import { topicName } from './offline/topicNames';
import { AUTO as NUMBER_AUTO, isNumberStyle, num, setNumberPreference } from './utils/numberFormat';
import { AppIcon, DEFAULT_APP_ICON, ICON_KEYS, applyAppIcon, normalizeIcon } from './utils/appIcon';
import {
    type PagePatternId, type PatternSize, type PatternSpacing, type PatternColour, type CustomDesign, DEFAULT_PAGE_PATTERN,
    clampSizeLevel, clampSpacingLevel, patternSizeLevel, patternSpacingLevel, patternStrengthLevel, storedPatternSize, storedPatternSpacing, storedPatternStrength,
    clampCustomDesign, storedCustomDesign, clampPatternStrength, clampPatternColour, isPagePatternId, laneVeil, narrowVeil, pagePatternImage, patternTileRem, patternFrame, patternTileCss, frameLevels,
    MIN_PATTERN_STRENGTH, MAX_PATTERN_STRENGTH, MIN_PATTERN_SIZE, MAX_PATTERN_SIZE, MIN_PATTERN_SPACING, MAX_PATTERN_SPACING, PATTERN_GLIDE_SETTLE,
    type PagePhoto, clampPagePhoto, storedPagePhoto, pagePhotoUrl, photoHide, photoVeils, photoWidthFor,
} from './utils/pagePattern';
import { dropRepaint, repaint } from './utils/pagePainter';
import { taskPlace, placeRoute } from './utils/taskPlace';
import { useItemReports } from './utils/itemReportStore';
import { feedRowRef, questionRef } from './utils/itemReports';
import { mergeTaskList } from './utils/taskList';
import { setSingleKeyShortcuts } from './utils/escapeKey';
import { normalizeDrillTimeScale, type DrillTimeScale } from './components/drills/parseDrill';
import { setRefusedSettings } from './refusedSettings';
import { loadedRunner } from './runner/load';
import type { AnswerTiming } from './utils/answerClock';
import type { ReviewRating } from './utils/srs';
import {
    AtlasSettings, ATLAS_SETTINGS_KEY, DEFAULT_ATLAS_SETTINGS, normalizeAtlasSettings,
} from './components/atlas/atlasSettings';

/** The server has not said whether this page is signed in: loadAuth got no answer, and let the app open. */
let authUnknown = false;
/** Answers the server refused: a feed load begun before that must not mark their cards done again. */
const refusedIds = new Set<string>();
/** The last rating tapped for each lesson text whose rating is being saved (`rateLesson`). */
const ratingsWanted = new Map<number, LessonRating | null>();
interface MissedCard { id: number; node_id: number }
/** The ratings given in the stream, by name (`again`: the card answered so, `listed`: this rating put it on the topic's list), and on which of its cards: one flashcard can stand in it twice. */
const ratedInFeed = new Map<string, { key: string; isNew: boolean; day?: string; again?: MissedCard; listed?: boolean }>();
/** The name of the last rating given here on this card of the stream, which can serve it again. */
export const ratingOfFeedCard = (key: string): string | undefined => [...ratedInFeed].filter(([, rated]) => rated.key === key).pop()?.[0];
const withRating = (s: FeedStats, by: 1 | -1, isNew: boolean): FeedStats => ({
    ...s,
    itemsDoneToday: Math.max(0, s.itemsDoneToday + by),
    cardsReviewedToday: Math.max(0, s.cardsReviewedToday + by),
    newCardsIntroducedToday: Math.max(0, s.newCardsIntroducedToday + (isNew ? by : 0)),
});
/** The server counts a rating once it has it: its next word on the day replaces this. */
function countFeedRating(by: 1 | -1, { isNew, day }: { isNew: boolean; day?: string }) {
    const { feedHeader, updateFeedStats } = useStore.getState();
    // A downloaded course's header has none.
    if (feedHeader?.stats && feedHeader.date === day) updateFeedStats(withRating(feedHeader.stats, by, isNew));
}
/** The cards a topic's end offers to practise again: one more, or one less. */
const withMissed = <C extends TopicCards | null>(cards: C, { id, node_id }: MissedCard, missed: boolean): C => {
    if (!cards?.nodeIds.includes(node_id)) return cards;
    const others = cards.missed.filter(x => x !== id);
    return { ...cards, missed: missed ? [...others, id] : others };
};
/** What was last changed on that list here, by card: when in the order of such changes, and by which rating (given, or taken back). */
const missedHere = new Map<number, { card: MissedCard; missed: boolean; seq: number; name: string }>();
let missedSeq = 0;
const noteMissed = (card: MissedCard, missed: boolean, name: string) => {
    missedHere.set(card.id, { card, missed, seq: ++missedSeq, name });
    useStore.setState(s => ({ feedTopicCards: withMissed(s.feedTopicCards, card, missed) }));
};
/**
 * The list as a page of the stream has it, with what changed here since that page was asked for
 * (`since`: `missedSeq` then) and what a rating or an undo of `before` changed:
 * held then (`heldNow`), it may not have been there yet.
 */
const missedSince = (cards: TopicCards | null | undefined, since: number, before: readonly WaitingAnswer[]): TopicCards | null => {
    const waits = before.filter(a => a.refused === undefined);
    // That very rating or its undo: another answer about the card says nothing of an older change.
    const held = (m: { missed: boolean; name: string }) => waits.some(a => (m.missed ? a.id === m.name : a.kind === 'undo' && a.body.undo_answer === m.name));
    return [...missedHere.values()].reduce((all, m) => (m.seq > since || held(m) ? withMissed(all, m.card, m.missed) : all), cards ?? null);
};
/** What the server counts on `day`, and the ratings given here that day which it does not have yet. */
const withWaiting = <S extends FeedStats | null>(stats: S, day: string | undefined): S => stats && waitingAnswers().reduce((s, { id }) => {
    const rated = ratedInFeed.get(id);
    return rated && rated.day === day ? withRating(s, 1, rated.isNew) as NonNullable<S> : s;
}, stats);
/** The answers held as a page of the stream is asked for, and when that was: one of them may arrive while the page is on its way. */
const heldNow = () => { const at = Date.now(); return answersKnown().then(() => ({ at, answers: allAnswers() })); };
/** A page of the stream as this device has answered it (`utils/keptAnswers.ts`), `before` being `heldNow` of its request. */
function answeredHere(page: { items: FeedCard[] }, before: { at: number; answers: readonly WaitingAnswer[] }) {
    // One refused since may have been given once more: then it is held again.
    const held = new Map([...before.answers.filter(a => !refusedIds.has(a.id)), ...allAnswers()].map(a => [a.id, a]));
    const cards = page.items.map((c) => {
        if (c.kind !== 'checkpoint') return c;
        // Composed on this device it can be from before the topic was closed, or opened again.
        if (fromDevice(page)) return withTheComputersWord(c, c);
        computerSaid(c.nodeId, c, before.at);
        return c;
    });
    return asAnsweredHere(cards, [...held.values()].filter(a => a.refused === undefined));
}

/**
 * A feed card's answer was saved (when given, or later):
 * its topic's numbers are read again, and when it was the topic's LAST
 * teaching card in the stream and no checkpoint stands after it (a topic whose
 * parts were not all written when the page was composed), the checkpoint is
 * asked for now. A stream whose first page was all there was never asks again,
 * so the chapter ended on "That's all of this topic" with no way to close it,
 * and the topic stayed open. `nodeId` stands in when the card left the stream.
 */
function feedAnswerSaved(key: string, nodeId?: number) {
    const { feedCards, feedDone, noteAnswerSaved, pullFeedUpdates, feedLoading } = useStore.getState();
    const card = feedCards.find(c => c.key === key);
    const topic = card && 'nodeId' in card ? card.nodeId : nodeId;
    if (topic != null) noteAnswerSaved(topic);
    // A question of a mixed round teaches no topic here: no checkpoint follows it.
    if (card && (card.kind === 'lesson' || (card.kind === 'question' && !card.mixed))) {
        const teaching = (c: FeedCard) => (c.kind === 'lesson' || c.kind === 'question') && c.nodeId === card.nodeId;
        const open = feedCards.some(c => teaching(c) && !feedDone[c.key]);
        const closed = feedCards.some(c => c.kind === 'checkpoint' && c.nodeId === card.nodeId);
        if (!open && !closed) {
            const pull = () => useStore.getState().pullFeedUpdates({ force: true });
            // A page already in flight was composed before this answer.
            if (feedLoading) setTimeout(() => void pull(), 1500);
            else void pullFeedUpdates({ force: true });
        }
    }
}

type View = 'today' | 'projects' | 'workspace' | 'settings' | 'atlas' | 'teacher' | 'review';
/**
 * TWO QUESTIONS, NOT FOUR ANSWERS.
 *
 * A person choosing how the app looks is answering two things — light or dark,
 * and what colour — and a fixed set of named themes answers both for them in a
 * handful of combinations. So the mode is the whole of this type and the colour
 * is `themeTint`, a value like any other; `src/utils/themeRamp.ts` turns the
 * pair into the twelve surface variables and explains the arithmetic.
 *
 * The `.dark` class still carries the light/dark axis, so every `dark:` variant
 * in the app is untouched by the change — which is the reason the type kept its
 * name and its two live values rather than becoming a `{mode, tint}` object
 * that every `isDarkTheme(theme)` call site would have had to be taught.
 */
export type Theme = 'light' | 'dark';

/** How the mastery check modal closed its topic, for the surface that opened it. */
export type MasteryGateResolved = (how: { outcome: 'completed' | 'skipped'; proven: boolean }) => void;
export const THEME_IDS: readonly Theme[] = ['light', 'dark'];
/** What the reader picks: a mode, or whatever the system asks for. */
export type ThemeChoice = Theme | 'system';
export const THEME_CHOICES: readonly ThemeChoice[] = ['system', 'light', 'dark'];
/** The mode a choice paints right now. */
export const resolveTheme = (choice: ThemeChoice): Theme =>
    choice === 'system' ? (systemPrefersDark() ? 'dark' : 'light') : choice;

/** What the four old names become. Warm's tint is SOLVED, not guessed: it is
 *  the colour whose generated ramp lands within 2.4/441 of the cream that
 *  shipped (`temp/ramp-solve.mjs`, and `theme-ramp-gates.mjs` re-checks it). */
export const LEGACY_THEMES: Record<string, { theme: Theme; tint: string }> = {
    light: { theme: 'light', tint: '#ffffff' },
    warm: { theme: 'light', tint: '#f0e1d0' },
    dark: { theme: 'dark', tint: '#ffffff' },
    black: { theme: 'dark', tint: '#000000' },
};

/** No tint: the app's own slate ramp, in either mode. Paper, which is the
 *  sixteenth swatch of every palette in this app. */
export const DEFAULT_THEME_TINT = '#ffffff';

/**
 * "The surfaces changed" as one value, for the render caches that have to
 * notice — the atlas canvases, every AI visual, a widget's iframe.
 *
 * The MODE is not that value: two themes can share a mode and share nothing
 * else, so a cache keyed on it keeps the palette it was first drawn with, which
 * is the failure `VisualBlock`'s dependency comment describes.
 */
export const themeKeyOf = (theme: Theme, tint: string) => `${theme}:${tint}`;

/** The single source of truth for "is dark". A function rather than the
 *  comparison it now is, because ninety-odd call sites read it and the day the
 *  axis grows a third answer is not the day to find them. */
export const isDarkTheme = (t: Theme): boolean => t === 'dark';
export type WorkspaceView = 'dashboard' | 'tree' | 'vault' | 'study' | 'practice' | 'exam' | 'sight';

/** The in-workspace views, used to validate the `:view` URL segment. `study`
 *  is the LEARNING view of a course: the feed scoped to the whole project
 *  (`/project/:id/study`) or to one topic (`/project/:id/study/:nodeId`).
 *  `practice` is the same feed with questions from the course's weakest topics
 *  (`/project/:id/practice/:sectionId?`). The other views administer the course. */
export const VALID_WORKSPACE_VIEWS: ReadonlySet<WorkspaceView> = new Set<WorkspaceView>([
    'dashboard', 'tree', 'vault', 'study', 'practice', 'exam', 'sight',
]);

/** FOUR SCOPES, ONE STREAM — defined in types.ts (api.ts names it too),
 *  re-exported here because every caller reaches it through the store. */
export type { FeedScope } from './types';
export { scopeKey } from './types';

/** Navigation state as decoded from the URL by `useRouterStoreSync`. */
export interface RouteState {
    view: View;
    projectId?: number | null;
    workspaceView?: WorkspaceView;
    nodeId?: number | null;
}

/** Default global accent: Sky (sky-700), `ACCENT_COLORS[0]`, so Settings ticks it. Matches the
 *  fallback in index.css, `DEFAULT_ACCENT_RGB` and the server's copy (`palette-order-gates.mjs`). */
const DEFAULT_ACCENT_COLOR = '#0369a1';

/**
 * Mirror of the resolved theme, read by the boot script in index.html BEFORE
 * the first paint. Settings on the server stay the source of truth — this only
 * removes the light-themed window between first paint and `loadSettings()`,
 * during which any AI visual that rendered baked the wrong palette into its SVG.
 */
const THEME_STORAGE_KEY = 'terramentor-theme';

interface ThemeCache {
    theme?: Theme;
    /** The phone's bottom bar draws its icons alone (`phone_nav_icons_only`):
     *  kept here so the first paint does not draw the names and then drop them. */
    phoneNavIconsOnly?: boolean;
    /** 'system' when the mode follows the system; then `otherVars` and
     *  `otherSurface` hold the other mode, so the boot script can paint
     *  whichever the system asks for on this load. */
    themeChoice?: ThemeChoice;
    otherVars?: Record<string, string>;
    otherSurface?: string;
    /** Accent text in the other mode, swapped in with them. */
    otherAccentFgRgb?: string;
    /** The tint, and the twelve variables it generates. BOTH, because the boot
     *  script in index.html runs before any module is parsed: it can apply a
     *  map of already-computed values, and it cannot import a ramp generator.
     *  The tint itself is cached beside them only so a corrupt `vars` can be
     *  told from an absent one. */
    themeTint?: string;
    themeVars?: Record<string, string>;
    /** The header's colour, for `<meta name="theme-color">` — computed here for
     *  the same reason. */
    themeSurface?: string;
    uiScale?: number;
    /** The accent as chosen: before the settings load, a repaint works from it. */
    accentColor?: string;
    accentRgb?: string;
    accentFgRgb?: string;
    /** The chosen icon as a data: URL, replayed by the boot script so the tab
     *  does not show the default mark for the first few hundred milliseconds of
     *  every load and then swap. */
    iconHref?: string;
    /** The page pattern (Settings → General → Appearance → Background) as the
     *  CSS `url()` the boot script puts on `--page-pattern`, for the painted
     *  mode and, when the theme follows the system, the other one. Null is no
     *  pattern. The choice itself rides beside it for the store's first state. */
    pagePattern?: string | null;
    otherPagePattern?: string | null;
    /** The veil a narrow canvas lays over it, per mode the same way. */
    pageVeilNarrow?: number;
    otherPageVeilNarrow?: number;
    /** The reading column's veil (`laneVeil`), per mode: more than the default only under a chosen colour. */
    pageVeilLane?: number;
    otherPageVeilLane?: number;
    /** The tile's drawn side in rem (Size and Spacing), on `--page-pattern-size`. */
    pagePatternTileRem?: number;
    pagePatternId?: string;
    /** The row's value, ten times the level (a number in caches written before the levels). */
    pagePatternStrength?: string | number;
    /** Size and Spacing as their rows hold them (the percent drawn); an older
     *  cache holds the same, or a step name. */
    pagePatternSize?: number | string;
    pagePatternSpacing?: number | string;
    pagePatternColour?: PatternColour;
    /** Your design, as its row holds it (`storedCustomDesign`). */
    pagePatternCustom?: string;
    /** Your photo, as its row holds it (`storedPagePhoto`), and the share of
     *  it the page colour hides at the strength (`photoHide`), for the boot
     *  script's `--page-photo-hide`. */
    pagePhoto?: string;
    pagePhotoHide?: number;
    /** The picture is one canvas-sized drawing (a gradient, or your design),
     *  not a repeated tile: the boot script sizes it to the canvas. */
    pagePatternWhole?: boolean;
}

const readThemeCache = (): ThemeCache => {
    try {
        const raw = localStorage.getItem(THEME_STORAGE_KEY);
        return raw ? JSON.parse(raw) as ThemeCache : {};
    } catch {
        return {};
    }
};

const patchThemeCache = (patch: ThemeCache) => {
    try {
        localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify({ ...readThemeCache(), ...patch }));
    } catch { /* private mode — the cache is an optimisation, never a requirement */ }
};

/** Theme to start with: the last one this device saw, else the system's, as
 *  `theme-boot.js` painted it. */
const initialTheme = (): Theme => {
    const cached = readThemeCache().theme;
    return cached && THEME_IDS.includes(cached) ? cached : resolveTheme('system');
};

const initialThemeChoice = (): ThemeChoice => {
    const cached = readThemeCache().themeChoice;
    if (cached && THEME_CHOICES.includes(cached)) return cached;
    return readThemeCache().theme ? initialTheme() : 'system';
};

/** A cache from before `accentColor` has only the painted accent. */
const initialAccent = (): string => {
    const { accentColor, accentRgb } = readThemeCache();
    return parseCssColor(accentColor) ?? parseCssColor(`rgb(${accentRgb})`) ?? DEFAULT_ACCENT_COLOR;
};

/** More contrast, resolved; set with the accessibility preferences and read by
 *  every paint of the theme. */
let contrastMore = false;

/** …and the tint that went with it. An unparseable one is no tint, never a
 *  half-applied one: `themeRamp` returns the base ramp for anything it cannot
 *  read, so the app is the untinted app rather than a guess. */
const initialThemeTint = (): string =>
    parseCssColor(readThemeCache().themeTint) || DEFAULT_THEME_TINT;

/** The page pattern this device painted last, until the settings load says. */
let pagePatternPref: {
    id: PagePatternId; strength: number; size: PatternSize; spacing: PatternSpacing; colour: PatternColour; custom: CustomDesign; photo: PagePhoto;
} = (() => {
    const cache = readThemeCache();
    return {
        id: isPagePatternId(cache.pagePatternId) ? cache.pagePatternId : DEFAULT_PAGE_PATTERN,
        strength: patternStrengthLevel(cache.pagePatternStrength),
        size: patternSizeLevel(cache.pagePatternSize),
        spacing: patternSpacingLevel(cache.pagePatternSpacing),
        colour: clampPatternColour(cache.pagePatternColour),
        custom: clampCustomDesign(cache.pagePatternCustom),
        photo: clampPagePhoto(cache.pagePhoto),
    };
})();

/** The width this screen asks Your photo for (`photoWidthFor`): from the
 *  screen, not the window, so resizing the window never asks for another picture. */
const pagePhotoWidth = () => (typeof window === 'undefined'
    ? 1280
    : photoWidthFor(Math.max(window.screen?.width || 0, window.screen?.height || 0), window.devicePixelRatio));

// Your photo in an ink look is drawn by the server, a picture per colour. A
// colour or tint changed again within DRAG_REST_MS of the last change is a drag
// through the picker: the page follows it with drafts the server does not keep,
// and once it rests that long the page and the cards take the picture kept.
const DRAG_REST_MS = 300;
let lastColourChangeAt = 0;
let dragRestTimer: ReturnType<typeof setTimeout> | undefined;
/** The colour Your photo is drawn in on the page, and whether as a draft. */
let photoInk: { colour: PatternColour; draft: boolean } = { colour: pagePatternPref.colour, draft: false };

/** What the page is painted in, for what is drawn from it (the background
 *  cards in Settings), so the two change together (`paintPage`). */
export interface Painted { theme: Theme; tint: string; colour: PatternColour; photo: PagePhoto }

/** The pictures the background cards on view would show for a page, while
 *  Settings shows them (PageBackground.tsx). */
let cardPictures: ((page: Painted) => string[]) | null = null;
export const watchCardPictures = (of: (page: Painted) => string[]) => {
    cardPictures = of;
    return () => { if (cardPictures === of) cardPictures = null; };
};

// ---- The page gliding to a new strength, size or spacing ----------------------
//
// A slider rests on 5% stops, and painting each stop as it is reached made the
// page jump in steps. Instead the page glides: each of the three values springs
// toward its target (`utils/glide.ts`), one frame at a time, and every frame is
// drawn at the value reached (`patternFrame`), between stops too. During a drag
// the target is where the thumb is, not the stop it rounds to, so the drawing
// follows the hand; on release it settles on the stop that is saved. Only CSS
// variables change per frame; the theme cache is written once, at rest, by
// `applyPagePatternToDom`. Motion turned off: every change paints at once.

type PatternValues = { strength: number; size: number; spacing: number };
const g = (value: number): Glide => ({ value, velocity: 0 });
let shown: { [K in keyof PatternValues]: Glide } = {
    strength: g(pagePatternPref.strength), size: g(pagePatternPref.size), spacing: g(pagePatternPref.spacing),
};
let aim: PatternValues = { strength: pagePatternPref.strength, size: pagePatternPref.size, spacing: pagePatternPref.spacing };
let glideFrame = 0;
let lastFrameAt = 0;
let lastFrameImage = '';
let lastPaint: { theme: Theme; tint: string; choice: ThemeChoice } | null = null;
const PATTERN_RANGE: { [K in keyof PatternValues]: [number, number] } = {
    strength: [MIN_PATTERN_STRENGTH, MAX_PATTERN_STRENGTH],
    size: [MIN_PATTERN_SIZE, MAX_PATTERN_SIZE],
    spacing: [MIN_PATTERN_SPACING, MAX_PATTERN_SPACING],
};

/** Send one of the three values toward `to` (any value in its range: the
 *  thumb's place during a drag, the saved stop otherwise) and keep the frames
 *  coming until all three arrive. */
const glidePattern = (key: keyof PatternValues, to: number, theme: Theme, tint: string, choice: ThemeChoice) => {
    const [min, max] = PATTERN_RANGE[key];
    aim = { ...aim, [key]: Math.min(max, Math.max(min, to)) };
    const id = pagePatternPref.id;
    if (motionReduced() || contrastMore || id === 'none' || typeof requestAnimationFrame !== 'function') {
        if (glideFrame) { cancelAnimationFrame(glideFrame); glideFrame = 0; }
        applyPagePatternToDom(theme, tint, choice);
        return;
    }
    if (glideFrame) return;
    lastFrameAt = performance.now();
    lastFrameImage = '';
    const frame = (now: number) => {
        try { step(now); } catch (err) {
            // A frame that failed must not leave the glide marked as running,
            // or no later change would start one or paint at rest.
            glideFrame = 0;
            throw err;
        }
    };
    const step = (now: number) => {
        const dt = (now - lastFrameAt) / 1000;
        lastFrameAt = now;
        let settled = true;
        for (const k of ['strength', 'size', 'spacing'] as const) {
            const next = glideStep(shown[k], aim[k], dt);
            if (glideSettled(next, aim[k], PATTERN_GLIDE_SETTLE)) shown[k] = g(aim[k]);
            else { shown[k] = next; settled = false; }
        }
        const pref = pagePatternPref;
        const atRest = settled
            && aim.strength === pref.strength && aim.size === pref.size && aim.spacing === pref.spacing;
        if (atRest || pref.id === 'none' || contrastMore) {
            // Arrived on the saved stops (or the pattern went away): the full
            // paint, which also writes the cache the next start draws from.
            glideFrame = 0;
            const at = lastPaint ?? { theme, tint, choice };
            applyPagePatternToDom(at.theme, at.tint, at.choice);
            return;
        }
        paintPatternFrame();
        // Held still between two stops mid-drag: nothing moves until the
        // thumb does, so no frames are asked for until then.
        glideFrame = settled ? 0 : requestAnimationFrame(frame);
    };
    glideFrame = requestAnimationFrame(frame);
};

/** The page at the values the glide has reached: the four CSS variables a
 *  frame changes, the picture only when it differs from the last frame's. */
const paintPatternFrame = () => {
    const { id, colour, custom, photo } = pagePatternPref;
    if (id === 'none' || !lastPaint) return;
    const root = document.documentElement;
    if (id === 'photo') {
        // Only Strength glides a photo: the page colour over it, and the veils.
        const veils = photoVeils(lastPaint.theme, lastPaint.tint, shown.strength.value, photo, photoInk.colour);
        root.style.setProperty('--page-photo-hide', String(photoHide(shown.strength.value)));
        root.style.setProperty('--page-veil-narrow', String(veils.narrow));
        root.style.setProperty('--page-veil-lane', String(veils.lane));
        return;
    }
    const rootPx = Number.parseFloat(root.style.fontSize) || BASE_ROOT_PX;
    // Within a device pixel of the stop it glides to, the frame draws that stop.
    const lv = frameLevels(shown.spacing.value, shown.size.value, aim.spacing, aim.size, rootPx, window.devicePixelRatio);
    const f = patternFrame(id, lastPaint.theme, lastPaint.tint, shown.strength.value, lv.spacing, lv.size, colour, rootPx, custom);
    if (f.image !== lastFrameImage) { root.style.setProperty('--page-pattern', f.image); lastFrameImage = f.image; }
    // Your design is sized to the canvas (`--page-pattern-box`), never as a tile.
    if (id !== 'custom') root.style.setProperty('--page-pattern-size', patternTileCss(f.tileRem, rootPx, window.devicePixelRatio));
    root.style.setProperty('--page-veil-narrow', String(f.narrow));
    root.style.setProperty('--page-veil-lane', String(f.lane));
};

/** The picture behind the page in a mode and tint, as CSS, or null for none.
 *  Your photo is one the server draws, named by its address, in `ink`. Higher
 *  contrast draws none. */
const pagePicture = (mode: Theme, tint: string, ink: PatternColour, draft = false): string | null => {
    if (contrastMore) return null;
    const { id, strength, size, spacing, colour, custom, photo } = pagePatternPref;
    const rootPx = Number.parseFloat(document.documentElement.style.fontSize) || BASE_ROOT_PX;
    if (id !== 'photo') return pagePatternImage(id, mode, tint, strength, spacing, size, colour, rootPx, custom);
    const url = pagePhotoUrl(photo, mode, tint, ink, pagePhotoWidth(), draft);
    return url ? `url("${url}")` : null;
};

/**
 * The page pattern onto the document: `--page-pattern` for the canvases that
 * draw it (`.page-canvas` in index.css) and `data-page-pattern` to switch them
 * on. Painted in the page's own colour, so it is redrawn with the theme: every
 * caller of `applyThemeToDom` lands here.
 */
const applyPagePatternToDom = (theme: Theme, tint: string, choice: ThemeChoice) => {
    lastPaint = { theme, tint, choice };
    const root = document.documentElement;
    const { id, strength, size, spacing, colour, custom, photo } = pagePatternPref;
    // A glide under way keeps the values it has reached (the next frame paints
    // them over this); at rest the page now shows the setting itself.
    // Its target too: a setting loaded from the server, or a drag that ended
    // without a release (the page closed mid-drag), must not leave the next
    // glide pulling toward a value that is no longer the setting.
    if (!glideFrame) {
        shown = { strength: g(strength), size: g(size), spacing: g(spacing) };
        aim = { strength, size, spacing };
    }
    // A gradient is one canvas-sized picture with the tile drawn in pixels,
    // so it is redrawn when the interface size changes the root font.
    // The size `applyUiScale` wrote, read back without a style recalculation.
    const rootPx = Number.parseFloat(root.style.fontSize) || BASE_ROOT_PX;
    // Higher contrast draws no pattern, and caches none, so the boot script
    // (which runs before the contrast is known) never paints one either.
    // Your photo is a picture the server draws, named by its address.
    const image = pagePicture(theme, tint, photoInk.colour, photoInk.draft);
    // Your design's veils read past each of its marks' colours.
    const drawn = id === 'custom' ? custom : undefined;
    // A canvas with no room beside its column (a phone) shows the drawing
    // behind the text under this veil (`.page-canvas` in index.css).
    const veilsFor = (mode: Theme) => (id === 'photo'
        ? photoVeils(mode, tint, strength, photo, photoInk.colour)
        : { narrow: narrowVeil(mode, tint, strength, colour, drawn), lane: laneVeil(mode, tint, strength, colour, drawn) });
    const { narrow: veil, lane } = veilsFor(theme);
    const tileRem = patternTileRem(spacing, size);
    // A gradient and your design are one picture the size of the canvas.
    const whole = id === 'custom' || colour.mode === 'gradient';
    const hide = id === 'photo' ? photoHide(strength) : undefined;
    if (image) {
        root.style.setProperty('--page-pattern', image);
        root.style.setProperty('--page-veil-narrow', String(veil));
        root.style.setProperty('--page-veil-lane', String(lane));
        if (hide === undefined) root.style.removeProperty('--page-photo-hide');
        else root.style.setProperty('--page-photo-hide', String(hide));
        root.style.setProperty('--page-pattern-size', patternTileCss(tileRem, rootPx, window.devicePixelRatio));
        if (whole) {
            root.style.setProperty('--page-pattern-box', '100% 100%');
            root.style.setProperty('--page-pattern-repeat', 'no-repeat');
            root.style.setProperty('--page-pattern-at', '0 0');
        } else {
            root.style.removeProperty('--page-pattern-box');
            root.style.removeProperty('--page-pattern-repeat');
            root.style.removeProperty('--page-pattern-at');
        }
        root.setAttribute('data-page-pattern', id);
    } else {
        for (const name of ['--page-pattern', '--page-veil-narrow', '--page-veil-lane', '--page-photo-hide', '--page-pattern-size', '--page-pattern-box', '--page-pattern-repeat', '--page-pattern-at']) {
            root.style.removeProperty(name);
        }
        root.removeAttribute('data-page-pattern');
    }
    const other: Theme = theme === 'dark' ? 'light' : 'dark';
    const otherVeils = choice === 'system' ? veilsFor(other) : undefined;
    patchThemeCache({
        // Never a draft: the next start asks for a picture that is kept.
        pagePattern: photoInk.draft ? pagePicture(theme, tint, colour) : image,
        otherPagePattern: choice === 'system' ? pagePicture(other, tint, colour) : undefined,
        pageVeilNarrow: veil,
        otherPageVeilNarrow: otherVeils?.narrow,
        pageVeilLane: lane,
        otherPageVeilLane: otherVeils?.lane,
        pagePhoto: storedPagePhoto(photo),
        pagePhotoHide: hide,
        pagePatternTileRem: tileRem,
        pagePatternId: id,
        pagePatternStrength: storedPatternStrength(strength),
        pagePatternSize: storedPatternSize(size),
        pagePatternSpacing: storedPatternSpacing(spacing),
        pagePatternColour: colour,
        pagePatternCustom: storedCustomDesign(custom),
        pagePatternWhole: whole,
    });
};

/** Push the global accent onto the document root so non-project screens
 *  (projects grid, settings) pick it up. The workspace overrides these per
 *  project via an inline style on a descendant. */
const applyAccentVars = (hex: string, theme: Theme, tint: string) => {
    const root = document.documentElement;
    const isDark = isDarkTheme(theme);
    const accentRgb = accentSolidTriplet(hex);
    // The TINT is half of what accent TEXT has to be legible against: the page
    // it lands on can be cream, slate or true black, and without it the answer
    // would be measured against stock white or stock slate-800 whatever the
    // reader had chosen.
    const accentFgRgb = accentFgTriplet(hex, isDark, accentTextSurface(isDark ? 'dark' : 'light', tint));
    const otherAccentFgRgb = accentFgTriplet(hex, !isDark, accentTextSurface(isDark ? 'light' : 'dark', tint));
    root.style.setProperty('--accent-rgb', accentRgb);
    root.style.setProperty('--accent-fg-rgb', accentFgRgb);
    patchThemeCache({ accentColor: hex, accentRgb, accentFgRgb, otherAccentFgRgb });
};

/**
 * Apply a theme to the document root.
 *
 * Three things, and the third is new: the `.dark` class carries the light/dark
 * axis (every `dark:` variant in the app), `data-theme` carries the mode for
 * the few places that read an attribute rather than a class, and the twelve
 * surface variables are WRITTEN HERE rather than declared per-theme in
 * `index.css`. That is the whole of the tint — every `bg-slate-*`,
 * `text-slate-*` and `border-slate-*` in the app resolves through them
 * (`tailwind.config.js`), so one assignment re-paints every surface without a
 * single component knowing a theme exists.
 *
 * Written as an inline style on `<html>`, which beats the `:root` block in
 * `index.css`: that block stays as the untinted fallback for the moment before
 * any script runs, and for anything rendering outside this document.
 */
const applyThemeToDom = (theme: Theme, tint: string, choice: ThemeChoice = theme) => {
    const root = document.documentElement;
    root.classList.toggle('dark', isDarkTheme(theme));
    root.setAttribute('data-theme', theme);
    const vars = themeVars(theme, tint, contrastMore);
    for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value);
    const surface = themeColorFor(theme, tint);
    const other: Theme = theme === 'dark' ? 'light' : 'dark';
    patchThemeCache({
        theme, themeChoice: choice, themeTint: tint, themeVars: vars, themeSurface: surface,
        otherVars: choice === 'system' ? themeVars(other, tint, contrastMore) : undefined,
        otherSurface: choice === 'system' ? themeColorFor(other, tint) : undefined,
    });
    applyThemeColorMeta(surface);
    rememberPaintedSurfaces(theme, tint, surface);
    applyPagePatternToDom(theme, tint, choice);
};

/**
 * The accessibility preferences onto the page, and the theme they colour (more
 * contrast is a different ramp). Also what runs when the system's own answers
 * change (dark mode at sunset, high contrast switched on), for every choice
 * that follows the system.
 */
const repaintA11y = (get: () => AppState, atOnce = false) => {
    const { a11y, themeChoice, themeTint, accentColor } = get();
    applyA11yToDom(a11y);
    contrastMore = resolveContrast(a11y.contrast) === 'more';
    if (!atOnce) { paintPage(get); return; }
    dropRepaint();
    const mode = resolveTheme(themeChoice);
    photoInk = { colour: pagePatternPref.colour, draft: false };
    applyThemeToDom(mode, themeTint, themeChoice);
    applyAccentVars(accentColor, mode, themeTint);
    useStore.setState({ theme: mode, pageTint: themeTint, painted: { theme: mode, tint: themeTint, colour: pagePatternPref.colour, photo: pagePatternPref.photo } });
};

/** Keeps the page with the device's own dark mode, contrast and motion, from the
 *  first screen on: a lock or start screen comes before any settings. */
export const followSystemLook = (): (() => void) => watchSystemPreferences(() => repaintA11y(useStore.getState));

/**
 * The page as the settings now say it: mode, tint, accent text and background,
 * changed in one step once its picture is ready (`utils/pagePainter.ts`). The
 * settings themselves (`themeChoice`, `themeTint`, `pagePattern`...) are set by
 * the caller before, so the control pressed answers at once; `theme` and
 * `pageTint`, what the page is IN, and `painted` change with the page.
 */
const paintPage = (get: () => AppState, dragging = false) => {
    const { themeChoice, themeTint: tint } = get();
    const mode = resolveTheme(themeChoice);
    const pref = pagePatternPref;
    const next: Painted = { theme: mode, tint, colour: pref.colour, photo: pref.photo };
    const showCards = () => useStore.setState({ painted: next });
    repaint({
        page: pagePicture(mode, tint, pref.colour, dragging),
        cards: dragging ? [] : cardPictures?.(next) ?? [],
        quick: dragging,
        paint: (cards) => {
            // A step of a drag, painted after the background itself changed.
            if (dragging && (pagePatternPref.id !== pref.id || pagePatternPref.photo !== pref.photo)) return;
            photoInk = { colour: pref.colour, draft: dragging };
            const recoloured = !lastPaint || lastPaint.theme !== mode || lastPaint.tint !== tint;
            // Controls fade their own colours over 150 ms; inside the page's
            // one step that is a second one, so they change with it.
            if (recoloured) holdTransitions();
            applyThemeToDom(mode, tint, themeChoice);
            // What clears AA as accent TEXT depends on the page under it.
            applyAccentVars(get().accentColor, mode, tint);
            useStore.setState({ theme: mode, pageTint: tint, ...(cards && !dragging && { painted: next }) });
        },
        paintCards: showCards,
    });
};

/** A colour or tint changed: a step of a drag, or a choice of its own. */
const paintColour = (get: () => AppState) => {
    const now = Date.now();
    const dragging = now - lastColourChangeAt < DRAG_REST_MS;
    lastColourChangeAt = now;
    clearTimeout(dragRestTimer);
    if (dragging) dragRestTimer = setTimeout(() => paintPage(get), DRAG_REST_MS);
    paintPage(get, dragging);
};

let heldTransitions = 0;
const holdTransitions = () => {
    if (typeof requestAnimationFrame !== 'function') return;
    const root = document.documentElement;
    root.setAttribute('data-recolouring', '');
    cancelAnimationFrame(heldTransitions);
    // Two frames: the new colours are computed in the first.
    heldTransitions = requestAnimationFrame(() => {
        heldTransitions = requestAnimationFrame(() => root.removeAttribute('data-recolouring'));
    });
};

/**
 * WHAT A PHONE PAINTS BEFORE THIS CODE HAS RUN AT ALL.
 *
 * An installed app's splash screen and its status strip come from the
 * `manifest.webmanifest` the platform fetched, so they are decided by the
 * SERVER, which has the mode and the tint but not the arithmetic between them
 * — that is this module, and the container ships no `src/`. Rather than a
 * second copy of the ramp over there, the two colours travel: the page and the
 * header, tagged with the pair they were generated from.
 *
 * `server/appIcon.js` uses the row only while that pair still matches the
 * theme settings, so there is no way for it to answer with a colour the app
 * would not paint — at worst it falls back to the untinted page.
 *
 * Sent once per distinct value per session, and seeded from the settings load,
 * so opening the app writes nothing and changing the theme writes one row. Until
 * then (null: a lock or start screen) nothing is sent.
 */
let paintedSurfaces: string | null = null;
export const seedPaintedSurfaces = (row: string | null | undefined) => { paintedSurfaces = row || ''; };
const rememberPaintedSurfaces = (theme: Theme, tint: string, header: string) => {
    const page = themeRamp(theme, tint)[theme === 'dark' ? '900' : '100'];
    const row = JSON.stringify({ mode: theme, tint, background: page, theme: header });
    if (paintedSurfaces === null || row === paintedSurfaces) return;
    paintedSurfaces = row;
    // A locked app, a server that has gone away: the splash keeps the colour it
    // had, which is the failure this whole path is already tolerant of.
    void api.setSetting('theme_surfaces', row).catch(() => { paintedSurfaces = ''; });
};

/**
 * The browser chrome above the app — a phone's status bar in an installed PWA,
 * the URL bar in a tab — is painted from `<meta name="theme-color">`. A fixed
 * accent colour there is neither a surface nor a colour that survives the
 * learner changing their accent, so the strip directly above the app would be
 * teal while the app was cream, slate or true black.
 *
 * The right value is the HEADER's colour, not the canvas: the header is the
 * surface the chrome actually abuts, so matching it makes the two read as one
 * plane. `themeColorFor` reads the same rung the header does out of the same
 * generated ramp, so there is nothing to keep in sync — a table of one hex per
 * theme could not hold the answer once a theme is a colour, and would leave the
 * strip above a lavender app painted slate.
 */
const applyThemeColorMeta = (surface: string) => {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', surface);
};

/**
 * UI scale — one number that resizes the whole interface.
 *
 * Not a font-size preference: it is set on the ROOT element, and every size in
 * this app that matters is expressed in `rem` (Tailwind's spacing, type and
 * radius scales all are), so the layout grows as a piece rather than turning
 * into large text in small boxes. Tailwind's breakpoints stay in `px`, so
 * scaling up does NOT trip the app into its desktop layout on a phone.
 *
 * It exists because the two devices this is used on ask opposite things of it:
 * a phone held at reading distance where a furigana reading is a fraction of a
 * fraction, and a desktop across a desk. Fixing that by picking bigger
 * constants would just move whose eyes are wrong. 80-160% covers "fit more on
 * screen" through "I need this large", and the cap is where the review card's
 * own controls start to crowd a 360px phone.
 */
export const MIN_UI_SCALE = 80;
export const MAX_UI_SCALE = 160;
export const DEFAULT_UI_SCALE = 100;
/** One increment, shared by the slider's `step` and the A−/A+ buttons. They
 *  must agree, or a value reached with the slider could not be nudged back to
 *  itself with the buttons. */
export const UI_SCALE_STEP = 5;
/** Root font size the whole rem scale is derived from. */
const BASE_ROOT_PX = 16;

export const clampUiScale = (value: unknown): number => {
    const n = Math.round(Number(value));
    if (!Number.isFinite(n)) return DEFAULT_UI_SCALE;
    return Math.max(MIN_UI_SCALE, Math.min(MAX_UI_SCALE, n));
};

const applyUiScale = (scale: number) => {
    const pct = clampUiScale(scale);
    document.documentElement.style.fontSize = `${(BASE_ROOT_PX * pct) / 100}px`;
    patchThemeCache({ uiScale: pct });
};

/** The scale to start with: the last one this device saw (the cache is replayed
 *  by the boot script in index.html, so this only has to agree with it). */
const initialUiScale = (): number => clampUiScale(readThemeCache().uiScale ?? DEFAULT_UI_SCALE);

/** Put the icon on the document, and mirror it for the next load's first paint. */
const applyIcon = (icon: AppIcon) => {
    const { href } = applyAppIcon(icon);
    patchThemeCache({ iconHref: href });
};

/** Before the expansion rule: every branch's state, defaults included. Read
 *  once into the choices below, then removed. */
const LEGACY_EXPANSION_KEY = 'terramentor-expansion';
/** The learner's own opens and closes (`ExpansionChoice`), across courses. */
const EXPANSION_CHOICES_KEY = 'terramentor-expansion-choices';

/** This device has seen the library past its welcome screen. Only a shortcut
 *  for the first paint: the settings row is the answer, and overwrites it. */
const WELCOME_CACHE_KEY = 'terramentor-welcome-done';
const readWelcomeCache = (): boolean => {
    try { return localStorage.getItem(WELCOME_CACHE_KEY) === '1'; } catch { return false; }
};
const writeWelcomeCache = (done: boolean) => {
    try {
        if (done) localStorage.setItem(WELCOME_CACHE_KEY, '1');
        else localStorage.removeItem(WELCOME_CACHE_KEY);
    } catch { /* private mode: the next start waits for the settings instead */ }
};

// Floor between background feed pulls (see `pullFeedUpdates`). The generator
// can finish an item every few seconds; the feed doesn't need to re-compose
// faster than this, and the guard keeps a burst of task events from stampeding.
const FEED_PULL_MIN_MS = 4000;
const admitFeedPull = pullGate(FEED_PULL_MIN_MS);

/** What a pressed search result names beyond its page. */
export type SearchTarget =
    | { kind: 'document'; id: number; title: string; projectId: number; words: string }
    | { kind: 'resource'; id: number; nodeId: number };

/** The course on screen, or null: Settings keeps the last one loaded under it. */
export const openCourse = (s: { view: string; currentProjectId: number | null }) =>
    s.view === 'workspace' ? s.currentProjectId : null;

/** Which performSearch call is the newest; an older answer is dropped. */
let searchSeq = 0;
/** Which applyRoute call is the newest. Every route bumps it — Settings and the
 *  global views too — and a route that awaited checks it before writing, so a
 *  slow answer for a page already left cannot select a topic, load resources
 *  or open a study scope on the page after it (A → B → A included, where the
 *  project id alone says the stale continuation is still current). */
let routeSeq = 0;
/** Reads of a topic's links, numbered, and the one last shown: a slower
 *  answer to an earlier read of the same topic does not replace it. */
let resourceReads = 0, resourcesShown = { nodeId: 0, read: 0 };
/** Which loadPaceData call is the newest. A save or a removal bumps it too, so
 *  a pace answer asked for before the plan changed is not drawn after it. */
let paceSeq = 0;
/** How many plan changes asked for Today's header again. Of two, the later one's
 *  header stays, and a feed page asked for before one keeps the topics, the
 *  deadline and catch-up on screen. */
let feedHeaderSeq = 0;
const headerAfter = (asked: number, shown: FeedHeaderData | null, page: FeedHeaderData) => ({
    ...page, stats: withWaiting(page.stats, page.date),
    ...(shown && asked !== feedHeaderSeq ? { topics: shown.topics, reviews: shown.reviews, deadline: shown.deadline, catchUp: shown.catchUp } : {}),
});
/** Today's topics and deadline chip after the plan or a topic changed. The stream and the reader's
 *  place in it are left alone; a feed loaded meanwhile brought its own header.
 *  An answer given meanwhile has newer counts than this header: they are
 *  kept while the day is the same. */
async function refreshFeedHeader() {
    const before = useStore.getState().feedHeader;
    if (!before) return;
    const seq = feedSeq;
    const mine = ++feedHeaderSeq;
    const header = await api.getFeedHeader().catch(() => null);
    if (!header || seq !== feedSeq || mine !== feedHeaderSeq) return;
    useStore.setState(({ feedHeader: shown }) => ({
        feedHeader: { ...header, stats: shown && shown.stats !== before.stats && shown.date === header.date ? shown.stats : withWaiting(header.stats, header.date) },
    }));
}
// A topic closed, moved or skipped on any screen, not only a plan changed on this one.
if (typeof window !== 'undefined') onPlanChanged(() => void refreshFeedHeader());
/**
 * The open course after its plan changed: its outline, its pace (none without
 * dates) and its dashboard. The learner can open another course while one of
 * them is on its way; what is left of it is not this one's to load any more.
 */
async function rereadCourse(projectId: number, { dated = true } = {}) {
    const open = () => useStore.getState().currentProjectId === projectId;
    await useStore.getState().refreshNodes();
    if (!open()) return;
    if (dated) await useStore.getState().loadPaceData(projectId);
    else useStore.setState({ paceData: null, paceLoading: false });
    if (open()) await useStore.getState().loadDashboard(projectId);
}
/** Which loadProjectData call is the newest: only it may paint the tree. */
let projectLoadSeq = 0;
/** The study hub is asked for on two paths at once (StudyDashboard's effect and
 *  loadProjectData once the outline arrives). Each call takes a number; an
 *  answer older than the one on screen is not drawn over it, and the hub stays
 *  "loading" while any call for that course is still out, so one call failing
 *  while another is on its way does not flash the failure page. */
let dashboardSeq = 0;
let dashboardShownSeq = 0;
const dashboardPending = new Map<number, number>(); // seq -> projectId
const dashboardStillLoading = (projectId: number) => [...dashboardPending.values()].includes(projectId);
/** Which stream the feed is showing: every loadFeed bumps it, and a load, a
 *  page or a pull acts on its answer only while it is still current. The scope
 *  alone cannot say so — after A → B → A the first A's late answer names the
 *  right scope and is still the older stream. */
let feedSeq = 0;
// Moves on each Try again on a failed lesson (`pulledLessonWrite`): at the
// press, and again once the server has taken it, so a pull the server answered
// before taking the press cannot put the failure back once "Writing" shows.
let lessonRetrySeq = 0;
/** Practice presses on the open finished topic's page; every load starts at none. */
let feedPractice: FeedPractice | null = null;
/** More practice was pressed and its questions are on their way. */
let moreAsked = false;
/**
 * A next or pulled page merged into the stream (`placeCheckpoints`). Cards on
 * screen never move, except that a lesson the page was waiting on goes where
 * its slot was drawn and replaces the Overview that stood in for it ("Writing
 * the lesson" was drawn there, so nobody read it): on a topic's own page its
 * one topic, on a stream each topic drawn so (`pullSlots`). The replaced
 * stand-in is still sent as held (`heldKeys`).
 * On the home and course streams new teaching then goes where the reader
 * will meet it (`deliverAhead`): ahead of them in the course they are
 * reading, never above them or under its cards. A topic's own page keeps the
 * order above: it is one topic, read top to bottom. `writes`: the stream's
 * write states as the page leaves them (`pulledLessonWrites`).
 */
function mergeFeedPage(
    state: Pick<AppState, 'feedCards' | 'feedLessonWrite' | 'feedLessonWrites' | 'feedReplacedKeys' | 'feedScope'>,
    fresh: FeedCard[],
    writes: Readonly<Record<number, LessonWrite>>,
) {
    const stream = state.feedScope?.kind !== 'node' && state.feedScope?.kind !== 'practice';
    if (!fresh.length) {
        // A page with nothing new can still end a topic's wait (its topic
        // closed, AI off): the topics that waited under it go ahead too.
        const unhidden = stream ? unseenAfterMerge([], state.feedCards, state.feedCards, state.feedLessonWrites, writes) : new Set<string>();
        return {
            feedCards: unhidden.size ? deliverAhead(state.feedCards, unhidden, readFeedFront(), streamWait(state.feedCards, state.feedLessonWrites).hidden) : state.feedCards,
            feedReplacedKeys: state.feedReplacedKeys,
        };
    }
    // A finished topic's kept lesson and the card under it are replaced in
    // place first (`placeSaved`); what they replaced is not sent as held.
    const saved = placeSaved(state.feedCards, fresh);
    const { slots, replace } = pullSlots(saved.cards, state.feedLessonWrite, state.feedLessonWrites, state.feedReplacedKeys);
    const placed = placeCheckpoints(saved.cards, saved.rest, slots, replace);
    const cards = !stream ? placed
        : deliverAhead(placed, unseenAfterMerge(fresh, saved.cards, placed, state.feedLessonWrites, writes), frontIn(saved.cards, placed, readFeedFront()),
            streamWait(saved.cards, state.feedLessonWrites).hidden);
    return { feedCards: cards, feedReplacedKeys: [...state.feedReplacedKeys, ...replacedKeys(saved.cards, placed)] };
}
/**
 * The first card below the reader's screen, read by the open feed page at the
 * moment a page is merged (`deliverAhead`); null with no page open, or with
 * nothing loaded below the screen.
 */
let readFeedFront: () => string | null = () => null;
let feedOpen = false;
/** What of this is on screen as a downloaded course has it (`fromDevice`): read again once the computer is back (`readAgain`).
 *  `courses`: the list has only those this device keeps, as the page has not been told of the others yet. */
const fromHere = { settings: false, courses: false, nodes: false, feed: false };

/** What answers change of a course's row. The rest of the row is the computer's: a course renamed there, or here since, is not shown by its old name. */
const COUNTED = ['completed_count', 'completed_topic_count', 'last_done_at', 'progress_fraction', 'seen_card_count', 'due_flashcard_count'] as const;
/** The computer's row, counted as `shown`, this device's: it has the answers that still wait. */
const countedAs = (shown: Project | undefined, row: Project): Project => (shown
    ? sameSource(shown, { ...row, ...Object.fromEntries(COUNTED.map(k => [k, shown[k]])) }) : row);
/** The feed page registers how to read its reader's front (`readFeedFront`), and clears it on leaving. */
export function setFeedReaderFront(read: (() => string | null) | null) {
    readFeedFront = read ?? (() => null);
    feedOpen = read !== null;
}
/** The project list request on its way, if any. The Dashboard badge's fallback
 *  (a course opened before the list arrived) waits for it instead of asking
 *  again, so a cold open sends one list request. loadProjects never reuses it:
 *  a refresh after a write must not be answered by a request sent before it. */
let projectsRequest: Promise<Project[]> | null = null;
/** Waits for the loads of the list that replaced `mine`, until none has replaced the last. */
const newerProjects = async (mine: Promise<Project[]>) => {
    for (let last = mine; projectsRequest && projectsRequest !== last;) {
        last = projectsRequest;
        await last.catch(() => undefined);
    }
};
/** The words of a caught value: an error's message (from any realm), else the value itself. */
const messageOf = (e: unknown): string => {
    const message = (e as { message?: unknown } | null)?.message;
    return typeof message === 'string' ? message : String(e);
};

/** Which `setUiLanguage` pick is the newest (see the store action). */
let uiLanguagePick = 0;

/**
 * Where each setting's writes stand. A setter shows its value at once and
 * stores it after; if the store refuses, the value goes back to the last one
 * that WAS saved and the learner is told, because Settings says every change
 * saves. Only the newest write for a key decides: a slider sends one per step,
 * and an older step failing after a newer one saved must not drag it back.
 */
const settingWrites = new Map<string, { seq: number; inFlight: number; saved: unknown; savedSeq: number; failedSeq: number; failure?: string }>();

async function saveSetting<T>(
    get: () => AppState, key: ClientSettingKey, stored: string, before: T, mine: T, restore: (value: T) => void,
    keepalive = false,
): Promise<void> {
    let w = settingWrites.get(key);
    if (!w) { w = { seq: 0, inFlight: 0, saved: before, savedSeq: 0, failedSeq: 0 }; settingWrites.set(key, w); }
    // With nothing in flight, what was on screen before this change is what
    // the server holds (loadSettings or an earlier save put it there).
    if (w.inFlight === 0) { w.saved = before; w.savedSeq = w.seq; }
    const seq = ++w.seq;
    w.inFlight++;
    try {
        await api.setSetting(key, stored, keepalive);
        if (seq > w.savedSeq) { w.saved = mine; w.savedSeq = seq; }
    } catch (e) {
        if (seq === w.seq) { w.failedSeq = seq; w.failure = messageOf(e); }
    } finally {
        w.inFlight--;
        // Put back only once every write for the key has answered: an OLDER
        // write still in flight may yet land, and restoring before it does
        // shows a value the server no longer holds.
        if (w.inFlight === 0 && w.failedSeq === w.seq) {
            // The server's reason (a value it cannot use, or a setting kept for
            // the computer itself) goes in the toast's details. It is kept on
            // the key, since an older write may be the one that settles last.
            const failure = w.failure;
            w.failedSeq = 0; w.failure = undefined;
            restore(w.saved as T);
            get().addToast('error', i18n.t("Couldn't save that setting. It has been put back."), failure);
        }
    }
}

// Module-level so the feed survives store updates; only ever started once.
let taskFeedStarted = false;
/** Download presses whose answer has not come back (see refreshUpdates). */
let downloadPressesInFlight = 0;
/** Every Download press started: a read sent before one carries the state from before it (loadVersion). */
let downloadPressesStarted = 0;
/** Changes to the update toggle or channel not answered yet, and a count of
 *  every one started: a background re-read sent before a change, or answered
 *  while one is on the wire, carries the state from before it (refreshUpdates). */
let updateWritesInFlight = 0;
let updateWritesStarted = 0;

/** Task ids the reader has dismissed, until the server's snapshots agree. */
const dismissedTasks = new Set<string>();

/** The choices when storage refuses them (private mode, a full quota): they
 *  last as long as the tab. */
let expansionFallback: ExpansionChoices = {};
/** Set once storage refused a write: from then on what it holds is older than
 *  the fallback, and reading it back would drop the choices made since. */
let expansionStorageRefused = false;

const saveExpansionChoices = (choices: ExpansionChoices): boolean => {
    expansionFallback = choices;
    try {
        localStorage.setItem(EXPANSION_CHOICES_KEY, JSON.stringify(choices));
        expansionStorageRefused = false;
        return true;
    } catch {
        expansionStorageRefused = true;
        return false;
    }
};

/** Read afresh each time, never cached: another tab may have kept a choice
 *  since, and a stale copy written back would undo it. */
const loadExpansionChoices = (): ExpansionChoices => {
    if (expansionStorageRefused) return expansionFallback;
    try {
        const stored = localStorage.getItem(EXPANSION_CHOICES_KEY);
        const legacy = localStorage.getItem(LEGACY_EXPANSION_KEY);
        if (stored !== null) {
            if (legacy !== null) dropLegacyExpansion();
            return choicesFromStorage(stored);
        }
        if (legacy === null) return expansionFallback;
        // The old map goes only once its choices are safely kept.
        const migrated = choicesFromLegacy(legacy);
        if (saveExpansionChoices(migrated)) dropLegacyExpansion();
        return migrated;
    } catch {
        return expansionFallback;
    }
};

/** A removal that fails leaves the old map for the next read to drop; it
 *  must not throw away the choices already read. */
const dropLegacyExpansion = () => {
    try { localStorage.removeItem(LEGACY_EXPANSION_KEY); } catch { /* next read */ }
};

/** Category cards `openForNow` opened, each with the row it was opened to
 *  show (null when not known): that card brings the row into view instead of
 *  starting at its first unfinished one. Only a category card asks, so only
 *  a category is kept; opening a course forgets them all. */
const openedForNow = new Map<number, number | null>();
/** The row `openForNow` opened this card to show, once; null if it did not. */
export const takeOpenedForNow = (id: number): { row: number | null } | null => {
    if (!openedForNow.has(id)) return null;
    const row = openedForNow.get(id) ?? null;
    openedForNow.delete(id);
    return { row };
};

/** Keep the learner's own open or close of these branches for later visits,
 *  against the rule as the course stands now: a topic finished since the
 *  page opened has already moved it. */
const rememberExpansion = (tree: TreeNode[], changes: Record<number, boolean>) => {
    saveExpansionChoices(withChoices(loadExpansionChoices(), changes, ruleExpansion(tree, todayStr())));
};

interface AppState {
    view: View;
    /** The mode on screen: the choice, or what the system asks for when the
     *  choice is to follow it. */
    theme: Theme;
    /** What the reader chose (Settings → General). */
    themeChoice: ThemeChoice;
    /** Settings → Accessibility (`utils/accessibility.ts`). */
    a11y: A11yPrefs;
    /** The colour every surface is tinted toward. `#ffffff` is no tint at all —
     *  see `src/utils/themeRamp.ts`. */
    themeTint: string;
    /** The tint the page is painted in now. What reads its colours back from
     *  the page (visuals, the atlas) follows this and `theme`, never the setting. */
    pageTint: string;
    accentColor: string;
    /** Which cut of the mark, on what colour, how round. See `utils/appIcon.ts`. */
    appIcon: AppIcon;
    /** The drawing behind a screen's content, and how strongly it is drawn. See `utils/pagePattern.ts`. */
    pagePattern: PagePatternId;
    patternStrength: number;
    patternSize: PatternSize;
    patternSpacing: PatternSpacing;
    patternColour: PatternColour;
    /** Your design (pattern `custom`): kept while another pattern is chosen. */
    patternCustom: CustomDesign;
    /** Your photo (pattern `photo`) and its look: kept while another pattern is chosen. */
    patternPhoto: PagePhoto;
    /** What the page is painted in now. The settings above change at once; this
     *  follows with the page itself, when its picture is ready. */
    painted: Painted;
    /** Whole-interface zoom, as a percentage. See `applyUiScale`. */
    uiScale: number;
    /** Interface language preference: 'auto' (follow the browser) or a locale code. */
    uiLanguage: string;
    /**
     * AI runtime facts, mirrored from settings purely so user-facing copy can
     * tell the truth about a slow generation (local hardware vs a remote
     * endpoint) — see `src/utils/aiHints.ts`. Never used to route a request.
     */
    aiProvider: string | null;
    aiModel: string | null;
    /**
     * Bumped by Settings → AI & Models each time a write that changes WHAT
     * answers (provider, model, address, key, the on/off switch) has landed on
     * the server. Every surface that shows the connection re-asks
     * `/api/ai/status` when it moves, so a model picked in Settings is the one
     * the open Assistant names at once, not a minute later.
     */
    aiConfigRev: number;
    /** Counts the settings written by something other than their own control: an open Settings page reads them again. */
    settingsRev: number;
    /**
     * Has this library been through the welcome screen? `unknown` until the
     * settings arrive, and App shows nothing rather than guess: guessing "done"
     * paints the empty feed under a new learner for a frame, guessing "needed"
     * paints the welcome over an old one. A device that has seen `done` before
     * starts there (WELCOME_CACHE_KEY), so an ordinary start waits for nothing.
     */
    welcome: 'unknown' | 'needed' | 'done';
    /**
     * May an answer go and look something up on the live web? Mirrors
     * `webSearchEnabled()` in server/webContext.js, which is the authority —
     * this copy exists so a chat surface can SAY so, under its composer, and
     * the learner is never guessing whether the answer they just read could
     * have checked anything.
     *
     * A boolean rather than three states and a composer switch, which is the
     * shape this needs while the APP writes the query and asking per question
     * means something. The model decides mid-answer, so the client has nothing
     * to decide: it reports.
     */
    aiWebSearch: boolean;
    // Single-user auth gate. `authChecked` guards the first render so we don't
    // flash the app before knowing whether a login is required.
    authEnabled: boolean;
    authenticated: boolean;
    authChecked: boolean;
    /** This device is not the server's machine and no password exists yet: the
     *  lock screen says how to connect it (a QR code from the computer, Tailscale,
     *  or the log's setup code). */
    authSetupRequired: boolean;
    /** A browser on the server's own computer that the desktop app did not open, while no
     *  password exists: the lock screen says to open the app from its icon (server/auth.js `launchRequired`). */
    authLaunchRequired: boolean;
    /** What the lock screen may say about Tailscale (`/api/auth/status`). */
    authTailscale: AuthTailscaleHint | null;
    /** No password, and the server is set up to be reachable from other machines (`/api/auth/status` `exposed`). */
    authExposed: boolean;
    /** No password, and this is a device let in without one, not the computer (`/api/auth/status` `elsewhere`). */
    authElsewhere: boolean;
    /** The rest of `/api/auth/status`: fields an extension adds (server/extension.js `authenticate`). */
    authExtra: Record<string, unknown>;
    projects: Project[];
    /** True once a project list has arrived: an empty `projects` before it is "not known yet", not "no courses". */
    projectsLoaded: boolean;
    /** Why the last course-list load failed, until one lands; null otherwise. */
    projectsLoadError: unknown;
    /** Search-provider manifests (server/searchProviders.js). Declarative data only. */
    searchProviders: SearchProvider[];
    /**
     * Identity of the running build, and what the last update check found.
     *
     * In the store rather than in each component because three surfaces need
     * the same answer (the About panel, the update banner, the bug-report
     * builder) and a second fetch is a second version of the truth. Both are
     * null until `loadVersion` lands, and every consumer must render fine
     * without them — an app that cannot say what it is must still work.
     */
    appVersion: AppVersion | null;
    updateStatus: UpdateStatus | null;
    currentProjectId: number | null;
    nodes: Node[];
    tree: TreeNode[];
    selectedNodeId: number | null;
    focusedNodeId: number | null;
    resources: Resource[];
    expanded: Record<number, boolean>;
    loading: boolean;
    sidebarWidth: number;
    detailPanelWidth: number;
    /** Single-key shortcuts (`a`, Space, 1-4, `z`) on or off. */
    keyShortcuts: boolean;
    /** What colour means on the atlas: how much is proven, or which course a
     *  topic belongs to. A preference rather than view state — a map you have
     *  chosen to read by course should still read that way tomorrow. */
    atlasColorMode: AtlasColorMode;
    /** Which surface the atlas is drawn on: the flat map, or Terra — the same
     *  library as a planet. A preference, for the same reason the colour mode
     *  is one: a reader who thinks in the globe should get the globe tomorrow. */
    atlasSurface: AtlasSurface;
    /** The phone's bottom bar draws its icons alone, its names kept for a
     *  screen reader (`phone_nav_icons_only`); off, each name sits under its icon. */
    phoneNavIconsOnly: boolean;
    /** The atlas's map fills the screen, over the header and the bottom bars. */
    mapFullscreen: boolean;
    /** The atlas VIEWER's own dials — how fast a course replays, how long it
     *  stands on each topic, whether the regions print their names, and the
     *  shape of a video made of it. One object because it is one panel, and a
     *  preference for the same reason the two above are. */
    atlasSettings: AtlasSettings;
    /** How much of a practice drill's own time limit the learner wants (normal,
     *  double, triple, or no clock). Chosen on a drill's intro screen and kept,
     *  so a slow typist does not have to ask again every round. */
    drillTimeScale: DrillTimeScale;
    /** Code answers in Python and JavaScript are run on this device and
     *  checked against the question's tests (src/runner/); off, the model
     *  judges them as before. On unless switched off. */
    codeRunner: boolean;
    /** `forgive_spelling`: a fill-in answer a letter or two off a long word is marked right. */
    forgiveSpelling: boolean;
    /** How numbers are WRITTEN: the thousands and decimal separators, as a
     *  style id from `utils/numberFormat`, or 'auto' to follow the interface
     *  language. Display only — what a learner may TYPE into a numeric answer
     *  is never narrowed by it. */
    numberFormat: string;
    toasts: Toast[];
    /** A studied topic a row was about to go under: the wrap dialog is open on it. */
    wrapAsk: WrapAsk | null;
    searchQuery: string;
    searchResults: SearchResults | null;
    /** The query `searchResults` answer — the box may already hold another. */
    searchResultsQuery: string | null;
    /** The query whose search FAILED, or null. Not an empty result. */
    searchError: string | null;
    searchLoading: boolean;
    searchOpen: boolean;
    workspaceView: WorkspaceView;
    /** A mock exam is being answered: the app's own chrome steps aside (ExamFrame). */
    examFocus: boolean;
    showScheduleModal: boolean;
    /** The list of today's topics is open on Today (FeedHeader). */
    todayTopicsOpen: boolean;
    scheduleModalProjectId: number | null;
    paceData: PaceData | null;
    paceLoading: boolean;
    confirmDialog: ConfirmDialogState;
    dashboardData: DashboardData | null;
    dashboardLoading: boolean;
    dueFlashcardCount: number;
    /** Learning feed (home page) — the card stream + header (GET /api/feed). */
    feedCards: FeedCard[];
    feedHeader: FeedHeaderData | null;
    feedLoading: boolean;
    /** Why the last feed load failed, while the page has no cards to show
     *  (`LoadFailed` says it there instead of a toast); null otherwise. */
    feedLoadError: unknown;
    feedExhausted: boolean;
    /**
     * "You proved this elsewhere" head starts for the topics on screen, by node
     * id. Kept beside the cards rather than on them: a chapter is one topic and
     * many cards, and the chapter header is what displays this — copying the
     * payload onto every lesson part would repeat it four times over.
     */
    feedTransfers: Record<number, TransferInfo>;
    /** Placement head starts, kept the same way and for the same reason. */
    feedPlacements: Record<number, PlacementHeadStart>;
    /** On a topic's own page, its first lesson while it is written (or failed
     *  to be): the newest page's word on it, never merged. */
    feedLessonWrite: LessonWrite | null;
    /** On the home and course streams, the same by topic, for each topic whose
     *  Overview stands in for its lesson (`streamWait`): the newest page's word. */
    feedLessonWrites: Record<number, LessonWrite>;
    /** On the home and course streams, what comes next at each course's
     *  `reviews` marker, where its lessons end and its cards begin: the newest
     *  page's word, by course. */
    feedCourseNext: Record<number, CourseNext>;
    /** The studied topic's cards, for what its page says when it has no more to show. */
    feedTopicCards: TopicCards | null;
    /** On practice of a course's weakest topics: what is practised and how many questions are left. */
    feedWeakest: FeedResponse['weakest'] | null;
    /** Keys of held cards a landed lesson replaced (the Overview standing in
     *  for it), still sent as held on every later page (`heldKeys`). */
    feedReplacedKeys: string[];
    /** Card keys consumed this session (cards collapse in place, never unmount). */
    feedDone: Record<string, boolean>;
    /** What this page's answered questions showed, by card: a round's score, and the verdict when its page is opened again. */
    feedAnswers: Record<string, GradedAnswer>;
    /** Whether each end-of-topic card last drew a filled button, by card key. */
    endCardFilled: Record<string, boolean>;
    setEndCardFilled: (key: string, filled: boolean) => void;
    /** Per topic: how many feed answers have been SAVED this session. A
     *  checkpoint standing at the topic's end re-reads its numbers on each. */
    feedSavedByNode: Record<number, number>;
    /** Count one answer saved on `nodeId` (call after the write resolved): a feed
     *  card's, or a drill round's played in a lesson above the checkpoint. */
    noteAnswerSaved: (nodeId: number) => void;
    /**
     * The feed_items row the reader is actually looking at, tracked by FeedView.
     * The home page has no selected node, so this is the only way the assistant
     * can answer "explain this" about the card on screen. An id, never text —
     * the server reads the row itself (buildPageContext).
     */
    feedFocusItemId: number | null;
    /**
     * What the loaded stream is scoped to; null for the whole library. One
     * slice serves all three scopes: every study surface IS the feed, pointed
     * at something, and every card component reads the same state.
     */
    feedScope: FeedScope;
    /** The node the workspace's `study` view is showing (from the URL). */
    studyNodeId: number | null;
    setFeedFocusItem: (feedItemId: number | null) => void;
    /** Initial load — replaces the stream. */
    loadFeed: (scope?: FeedScope) => Promise<void>;
    /** Days off or the catch-up changed: every course's dates and counts are read again, and Today when what it asks for changed. */
    planMoved: (askedToday: boolean) => Promise<void>;
    /** Open the feed scoped to one topic or section: `/project/:id/study/:nodeId`. */
    studyNode: (projectId: number, nodeId: number) => void;
    /** Open the feed scoped to one course: `/project/:id/study`. */
    studyProject: (projectId: number) => void;
    /** Practise a course's weakest topics: under one section, or (null) anywhere in it. */
    practiseWeakest: (projectId: number, section: number | null) => void;
    /** Fetch the next batch (exclude = keys already on screen); append-only. */
    extendFeed: () => Promise<void>;
    /** Below the reader's screen, the stream as the computer has it: what is there is a downloaded course's. */
    continueFeed: () => Promise<void>;
    /**
     * Append cards the background generator has produced since the last fetch.
     * Ignores `feedExhausted` (that is the state it exists to clear) and stays
     * silent on failure — driven by feed-task progress, not by the reader.
     */
    /** `force` skips the throttle: the caller knows a new card exists. */
    pullFeedUpdates: (opts?: { force?: boolean }) => Promise<void>;
    /** Try again on the topic whose first lesson could not be written. */
    retryLessonWrite: () => Promise<void>;
    /** The same on the home or course stream, for one of its topics (`feedLessonWrites`). */
    retryStreamLessonWrite: (nodeId: number) => Promise<void>;
    /** The same at a course's marker, for the next lesson part that could not be written (`feedCourseNext`). */
    retryCourseNext: (projectId: number) => Promise<void>;
    /** Practice on a finished or skipped topic's page: five more of its own questions. */
    practiseTopic: (nodeId: number) => void;
    /** Another round on the page of a course's weakest topics. */
    practiseMore: () => void;
    /** "Write a new version" (or "Write the lesson") on a finished or skipped topic's page. */
    writeTopicLesson: (nodeId: number) => Promise<void>;
    /**
     * A visual block inside a feed card was repaired: splice the fixed spec into
     * that card — lesson, question or practice alike — and persist it, so the
     * repair happens once rather than on every page load.
     */
    repairFeedVisual: (key: string, originalCode: string, repairedCode: string) => void;
    /** Rate a lesson text, or take its rating back (`null`). Shown at once; put back, and said, when it was not saved. */
    rateLesson: (lessonId: number, rating: LessonRating | null) => Promise<void>;
    /** The opening round of a lesson card was answered or skipped: drop it, so a remount does not ask it again. */
    settlePreQuestions: (key: string) => void;
    /** What a photo of a paper exercise left unread, so a remount still asks for it. */
    keepUnread: (key: string, unread: PaperUnreadPoint[]) => void;
    /**
     * Mark a card done locally and give its answer to the server
     * (lesson/question/recall; `src/offline/answerSender.ts`). `shown`: what
     * the card shows for it, for a card drawn again while the answer waits.
     * Resolves false only when the server refused it: the card is then NOT
     * done, and the caller retries with the same `attemptId`.
     */
    consumeFeedCard: (key: string, payload: {
        kind: 'lesson' | 'question' | 'recall' | 'reask';
        feedItemId?: number | null;
        nodeId?: number;
        result?: FeedConsumeResult;
        attemptId?: string;
        uuid?: string;
        timing?: AnswerTiming;
    }, shown?: unknown) => Promise<boolean>;
    /** Local-only done marker for cards that persist themselves (flashcard/checkpoint/notice). */
    markFeedCardDone: (key: string) => void;
    /** Takes a done mark back: a card its own report set aside, once that report no longer holds. */
    unmarkFeedCardDone: (key: string) => void;
    /** The check that closed this topic here does not count on the computer: the topic's end card is open again. */
    reopenFeedTopic: (nodeId: number) => void;
    /**
     * Put a flashcard back into the stream after a rating that kept it on a
     * (re)learning ladder. Appended, never inserted — see the implementation.
     */
    requeueFeedCard: (key: string, card: GlobalDueFlashcard, dueAt: number) => void;
    /** Takes back the copies a rating of `key` put further down the stream (`requeueFeedCard`): its Undo. */
    dropRequeuedFeedCards: (key: string) => void;
    /** The card `key` was rated, under that name: the header counts it before the server does. */
    feedCardRated: (key: string, name: string, rating: ReviewRating) => void;
    /** That rating does not stand, taken back or refused: its card is open again, its copy is gone and the header counts one less. */
    feedRatingGone: (name: string) => void;
    updateFeedStats: (stats: FeedStats) => void;
    /** Deep-link into another project's tree at a specific node. */
    openProjectNode: (projectId: number, nodeId: number) => void;
    /** react-router's navigate, injected by `useRouterStoreSync` so store actions
     *  can drive the URL (the source of truth) from outside React components. */
    _navigate: NavigateFunction | null;
    setNavigate: (fn: NavigateFunction) => void;
    /** Reconcile store nav state to a decoded URL. The ONLY writer of `view`,
     *  `currentProjectId`, `workspaceView`, and `selectedNodeId`. */
    applyRoute: (route: RouteState) => Promise<void>;
    /** Load a project's nodes/tree/pace/dashboard without touching the URL. */
    loadProjectData: (id: number) => Promise<void>;
    /** Expand a node's ancestors so views can scroll it into view. */
    revealNode: (id: number) => void;
    /** Open one branch for this visit only: the app showing where a row it
     *  just added or moved went (`row`), which is no choice of the learner's to keep. */
    openForNow: (id: number, row?: number | null) => void;
    /**
     * The mastery check modal, opened from anywhere — a completion the server
     * intercepted, or the learner choosing to prove a topic. `projectId` and
     * `onResolved` exist because the feed opens it too: the home page has no
     * "current project", so the gate has to carry its own, and the checkpoint
     * card needs to hear that its topic just closed (it can't reload the feed
     * without throwing away the reader's scroll position).
     */
    /**
     * The global assistant's open state lives here, not in Layout, so ANY screen
     * can hand it a question — "ask about this project" from the dashboard, and
     * whatever else earns the affordance later. `assistantPrefill` is consumed
     * once by the drawer: it fills the composer and does NOT send, because the
     * learner still owns a message a screen wrote. `send` is for the learner's
     * own words under a button that says "Ask" (search with no results).
     */
    assistantOpen: boolean;
    assistantPrefill: string | null;
    assistantPrefillSends: boolean;
    /** The file or link a pressed search result names, which its address alone
     *  cannot: the page it leads to opens or shows it once, then clears this. */
    searchTarget: SearchTarget | null;
    setSearchTarget: (target: SearchTarget | null) => void;
    openAssistant: (prefill?: string, how?: { send?: boolean }) => void;
    closeAssistant: () => void;
    /** Read-and-clear, so re-opening the drawer doesn't refill an old question. */
    consumeAssistantPrefill: () => { text: string; send: boolean } | null;

    ankiImportOpen: boolean;
    /** A deck dropped somewhere else in the app (the create-project dropzone
     *  takes .apkg too, because that is where someone with a deck looks first).
     *  Read once by the modal, then cleared — a stale File must never be
     *  re-parsed the next time the importer is opened by hand. */
    ankiImportFile: File | null;
    openAnkiImport: (file?: File) => void;
    closeAnkiImport: () => void;
    consumeAnkiImportFile: () => File | null;

    /** The word-list dialog; a .csv/.tsv/.txt dropped on the import zone
     *  arrives here, read once like the Anki file above. */
    wordListOpen: boolean;
    wordListFile: File | null;
    openWordList: (file?: File) => void;
    closeWordList: () => void;
    consumeWordListFile: () => File | null;

    /** A course file whose course is already in the library, and what it
     *  would change there: the update preview is open while this is set. */
    courseUpdate: { file: File; preview: CourseUpdatePreview } | null;
    openCourseUpdate: (file: File, preview: CourseUpdatePreview) => void;
    closeCourseUpdate: () => void;

    /** The placement probe (server/placement.js). Mounted at the app root like
     *  the mastery gate, and for the same reason: it is offered from the project
     *  dashboard but must be openable from anywhere without navigating. */
    placement: {
        isOpen: boolean;
        projectId: number | null;
        projectName: string;
    };
    openPlacement: (projectId: number, projectName: string) => void;
    closePlacement: () => void;

    masteryGate: {
        isOpen: boolean;
        nodeId: number | null;
        nodeTitle: string;
        advisory: boolean;
        projectId: number | null;
        onResolved: MasteryGateResolved | null;
    };
    openMasteryGate: (
        nodeId: number,
        nodeTitle: string,
        advisory?: boolean,
        projectId?: number | null,
        onResolved?: MasteryGateResolved | null,
    ) => void;
    closeMasteryGate: () => void;
    /** Close the gate by completing (override) or skipping the node it holds;
     *  `proven` = completed by passing the check, not marked done without it. */
    /** `written`: the server already completed the topic with the pass it
     *  recorded, so this only refreshes and notifies. A second completion write
     *  would overwrite a status set since (a skip from another tab). */
    resolveMasteryGate: (outcome: 'completed' | 'skipped', proven?: boolean, written?: boolean) => Promise<void>;

    /** The finished-project summary, when one is on screen. */
    completion: ProjectCompletion | null;
    /** It was opened from the course's menu, so it opens on the finished picture. */
    completionKept: boolean;
    /** A project that finished at a bad moment (mid review session, mid stream).
     *  `useFinishedProjects` retries until the moment is right. */
    completionPending: number | null;
    /** Projects that finished while another already waited, in order. */
    completionWaiting: number[];
    /** Ask the server whether a project is finished, and open the summary if it
     *  is and has not been seen. Safe to call often — it answers `complete:
     *  false` for everything else and opens nothing. */
    checkProjectCompletion: (projectId: number) => Promise<void>;
    /** Open it unconditionally, from the project's own menu. */
    openCompletion: (projectId: number) => Promise<void>;
    /** `seen: true` also records the dismissal, so it stops opening itself. */
    closeCompletion: (seen?: boolean) => void;

    setView: (view: View) => void;
    setTheme: (theme: ThemeChoice) => void;
    /** One accessibility preference, applied at once and then stored. */
    setA11y: <K extends keyof A11yPrefs>(field: K, value: A11yPrefs[K]) => Promise<void>;
    /** The colour the surfaces take. Applied before it is stored, like the
     *  theme, the accent and the language: the change is the confirmation. */
    setThemeTint: (tint: string) => void;
    loadAuth: () => Promise<void>;
    /** True once the server has answered. */
    recheckAuth: () => Promise<boolean>;
    login: (password: string) => Promise<void>;
    /** Set the first password from another device, with the server log's code. */
    setupFromRemote: (password: string, setupCode: string) => Promise<void>;
    logout: () => Promise<void>;
    lockApp: () => void;
    setAccentColor: (hex: string) => Promise<void>;
    /** Change one or more of the three icon choices; the rest are kept. */
    setAppIcon: (patch: Partial<AppIcon>) => Promise<void>;
    setUiScale: (scale: number) => Promise<void>;
    setPagePattern: (id: PagePatternId) => Promise<void>;
    setPatternStrength: (strength: number) => Promise<void>;
    setPatternSize: (size: PatternSize) => Promise<void>;
    setPatternSpacing: (spacing: PatternSpacing) => Promise<void>;
    setPatternColour: (colour: PatternColour) => Promise<void>;
    setPatternCustom: (design: CustomDesign) => Promise<void>;
    setPatternPhoto: (photo: PagePhoto) => Promise<void>;
    setUiLanguage: (code: string) => Promise<void>;
    setSidebarWidth: (width: number) => Promise<void>;
    setDetailPanelWidth: (width: number) => Promise<void>;
    setKeyShortcuts: (on: boolean) => Promise<void>;
    setNumberFormat: (style: string) => Promise<void>;
    setAtlasColorMode: (mode: AtlasColorMode) => Promise<void>;
    setAtlasSurface: (surface: AtlasSurface) => Promise<void>;
    setPhoneNavIconsOnly: (on: boolean) => Promise<void>;
    setDrillTimeScale: (scale: DrillTimeScale) => Promise<void>;
    setCodeRunner: (on: boolean) => Promise<void>;
    setForgiveSpelling: (on: boolean) => Promise<void>;
    /** Change some of the viewer's dials; the rest keep their values. */
    setAtlasSettings: (patch: Partial<AtlasSettings>) => Promise<void>;
    resetAtlasSettings: () => Promise<void>;
    setProjects: (projects: Project[]) => void;
    setTree: (tree: TreeNode[]) => void;
    /**
     * `silent` suppresses the error toast — for background refreshes (the 3s
     * poll) where a failure is not user-actionable and the next tick retries.
     */
    loadProjects: (opts?: { silent?: boolean }) => Promise<void>;
    loadSearchProviders: () => Promise<void>;
    /** Fetch identity + the cached update verdict. No network beyond this app. */
    loadVersion: () => Promise<void>;
    /** The button. User-initiated, so it is allowed to reach GitHub. */
    checkForUpdates: () => Promise<void>;
    setAutoUpdateCheck: (enabled: boolean) => Promise<void>;
    /** Re-read the stored status (no network): download progress, a result. */
    refreshUpdates: () => Promise<void>;
    setUpdateChannel: (channel: UpdateChannel) => Promise<void>;
    /** Desktop copies: fetch the update the last check found. */
    downloadUpdate: () => Promise<void>;
    dismissUpdateResult: () => Promise<void>;
    /** Stop a download; what arrived is kept for the next press. */
    cancelUpdateDownload: () => Promise<void>;
    setSearchProviderEnabled: (id: string, enabled: boolean) => Promise<void>;
    addSearchProvider: (manifest: unknown) => Promise<boolean>;
    /** Answers whether it was removed; a refusal is said here. */
    removeSearchProvider: (id: string) => Promise<boolean>;
    /** Settings the assistant wrote on the server: the screens read them again. */
    adoptAssistantChanges: (changes: { what: string; key?: string }[]) => Promise<void>;
    /** Whether the settings were read; what is shown stays when they were not. */
    loadSettings: () => Promise<boolean>;
    /** Leave the welcome screen for good on this library, finished or skipped.
     *  `aboutYou`: About you was answered there, so Today does not ask. */
    finishWelcome: (aboutYou?: boolean | null) => Promise<void>;
    /** Signing in from the welcome brings the account's `welcome_done`: this window's welcome ends by its own button. */
    welcomeHeld: boolean;
    holdWelcome: () => void;
    openProject: (id: number) => Promise<void>;
    closeProject: () => void;
    selectNode: (id: number | null) => Promise<void>;
    setFocusedNode: (id: number | null) => void;
    toggleExpanded: (id: number) => void;
    expandAll: () => void;
    collapseAll: () => void;
    toggleAllExpanded: () => void;
    /** Open or close every branch of the open course, kept as the learner's choice. */
    setAllExpanded: (open: boolean) => void;
    setExpanded: (id: number, value: boolean) => void;
    createProject: (projectData: Partial<Project>) => Promise<Project>;
    /** False when the server refused the edit; the toast has already said why. */
    updateProject: (id: number, updates: ProjectUpdate) => Promise<boolean>;
    deleteProject: (id: number) => Promise<void>;
    reorderProjects: (projectIds: number[]) => Promise<void>;
    /**
     * The created node, or null when the write failed (a toast says so) or the
     * parent is a studied topic (the wrap dialog opens on it instead).
     * `first_topic` makes a phase with its first topic in one write.
     */
    createNode: (nodeData: Partial<Node> & { first_topic?: string }) => Promise<Node | null>;
    /** Open the wrap dialog on a topic, asked from its menu ("Put it in a phase", "Put it in a section"). */
    askWrap: (topic: Pick<Node, 'id' | 'title' | 'parent_id'>) => void;
    /** Put the wrap dialog's topic in a new phase or section named `title`; false when it failed (a toast says so). */
    wrapTopic: (title: string) => Promise<boolean>;
    closeWrapAsk: () => void;
    updateNode: (id: number, updates: NodeUpdate) => Promise<boolean>;
    skipNode: (id: number) => Promise<boolean>;
    deleteNode: (id: number) => Promise<void>;
    moveNode: (id: number, parentId: number | null, position: number) => Promise<void>;
    /** `movedId`: the item that was dragged, whose drop flash a refusal ends. */
    reorderNodes: (nodeIds: number[], parentId: number | null, movedId?: number) => Promise<void>;
    refreshNodes: () => Promise<void>;
    loadResources: (nodeId: number) => Promise<void>;
    /** `nameByPage`: a pasted link, which takes its page's title once that is read. */
    createResource: (resData: Partial<Resource>, options?: { nameByPage?: boolean }) => Promise<void>;
    updateResource: (id: number, updates: Partial<Resource>) => Promise<void>;
    deleteResource: (id: number) => Promise<void>;
    reorderResources: (resourceIds: number[]) => Promise<void>;
    /** `action`: one button on the toast (an Undo); such a toast stays 8 s and never merges with another. */
    addToast: (type: Toast['type'], message: string, details?: string, action?: Toast['action']) => void;
    removeToast: (id: string) => void;
    pauseToast: (id: string) => void;
    resumeToast: (id: string) => void;
    setSearchQuery: (query: string) => void;
    setSearchOpen: (open: boolean) => void;
    performSearch: (query: string) => Promise<void>;
    clearSearch: () => void;
    setWorkspaceView: (view: WorkspaceView) => void;
    setExamFocus: (on: boolean) => void;
    setShowScheduleModal: (show: boolean, projectId?: number | null) => void;
    setTodayTopicsOpen: (open: boolean) => void;
    /** Opens the list, and counts it anew: a card reviewed since moves no header by itself. */
    showTodayTopics: () => Promise<void>;
    /** `before`: the course's rows before this save, when it began with another write (days off); null when they could not be read. */
    scheduleProject: (projectId: number, config: ScheduleConfig, before?: Node[] | null) => Promise<boolean>;
    removeSchedule: (projectId: number) => Promise<boolean>;
    loadPaceData: (projectId: number) => Promise<void>;
    showConfirm: (options: ShowConfirmOptions) => Promise<boolean>;
    hideConfirm: (result: boolean) => void;
    loadDashboard: (projectId: number) => Promise<{ success: boolean; error?: string; cause?: unknown }>;
    loadDueFlashcardCount: (projectId: number) => Promise<void>;

    /** Live snapshot of background AI generations (server task registry),
     *  rendered by the global TaskDock at the bottom of the screen. */
    aiTasks: AITaskSummary[];
    /** Conversations the server said were rewritten in place (a repaired
     *  visual written back): `n` counts every change, `at` holds the `n` of
     *  each conversation's latest one, so a reader that was away can tell
     *  whether ITS conversation changed among several. Carried on the task feed. */
    chatChange: { n: number; at: Record<number, number> } | null;
    /** Start the global task feed (SSE, auto-reconnect). Idempotent; called
     *  once from Layout on mount. */
    startAiTaskFeed: () => void;
    cancelAiTask: (id: string) => Promise<void>;
    dismissAiTask: (id: string) => Promise<void>;
    /**
     * Go to where a background task belongs (a dock chip press). Returns FALSE
     * when the task has no screen of its own — a visual repaired inside a feed
     * card, a document indexed because it was uploaded — and the dock then
     * opens the task's detail dialog instead, so a press is never nothing.
     */
    openAiTask: (task: AITaskSummary) => boolean;
}

/** Auto-dismiss timers keyed by toast id, so a re-bumped toast can reset its own countdown. */
const TOAST_DURATION = 4000;
/** An error says why something did not happen: long enough to read it and reach for it. */
const TOAST_ERROR_DURATION = 8000;
/** What is left of a held toast is never handed back shorter than this, or it blinks out. */
const TOAST_RESUME_FLOOR = 1500;
const toastTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** `since` is null while the toast is held (pointer over it, or focus inside it). */
const toastClock = new Map<string, { left: number; since: number | null }>();
/** True while a held no-answer toast is shown after its probe found the computer there, or one about kept answers (`sayOfAnswers`). */
let toastAsIs = false;
/** What is said of kept answers takes as long to read as an error, whichever it is. */
const toastDuration = (type: Toast['type']) => (type === 'error' || toastAsIs ? TOAST_ERROR_DURATION : TOAST_DURATION);
function armToast(id: string, ms: number, expire: () => void, held = false) {
    const prev = toastTimers.get(id);
    if (prev) clearTimeout(prev);
    if (held) { toastTimers.delete(id); toastClock.set(id, { left: ms, since: null }); return; }
    toastTimers.set(id, setTimeout(expire, ms));
    toastClock.set(id, { left: ms, since: Date.now() });
}

// Every tree move goes through ONE writer (`createNodeWriter`), so two quick
// drops reach the server in order and the first one's refetch cannot put the
// second row back.
let nodeWriter: ReturnType<typeof createNodeWriter> | null = null;
function writeNodes() {
    nodeWriter ??= createNodeWriter({
        getNodes: () => useStore.getState().nodes,
        show: (nodes) => {
            if (nodes.length && nodes[0].project_id !== useStore.getState().currentProjectId) return;
            useStore.setState({ nodes, tree: buildTree(nodes) });
        },
        fetch: async () => {
            const projectId = useStore.getState().currentProjectId;
            if (!projectId) return null;
            const nodes = await api.getNodes(projectId);
            return useStore.getState().currentProjectId === projectId ? nodes : null;
        },
        fail: (message, e) => useStore.getState().addToast('error', message, e instanceof Error ? e.message : String(e)),
    });
    return nodeWriter;
}

/** The studied topic a 409 names when a row may not go under it, or null. */
function topicRefusal(e: unknown): EmptiedRow | null {
    const err = e as { status?: number; data?: { code?: string; topic?: EmptiedRow } };
    return err?.status === 409 && err.data?.code === 'topic_has_work' && err.data.topic ? err.data.topic : null;
}

/**
 * The phase or section a move took away with it: the highest row above where
 * the moved row was (`parentId`) that the server's answer no longer lists.
 */
function emptiedBy(before: Node[], after: Node[], parentId: number | null): EmptiedRow | null {
    const live = new Set(after.map(n => n.id));
    const byId = new Map(before.map(n => [n.id, n]));
    let top: Node | undefined;
    for (let cur = parentId == null ? undefined : byId.get(parentId); cur && !live.has(cur.id); cur = cur.parent_id == null ? undefined : byId.get(cur.parent_id)) {
        top = cur;
    }
    return top ? { id: top.id, title: top.title, parent_id: top.parent_id ?? null } : null;
}

/** The outline could not be read after a write: it is read when the computer answers again (`readAgain`). */
let outlineMissed = false;

/** The outline after a write that went through. A read that fails now must not say the write did: it is asked for again. */
const reread = (read: () => Promise<void>) => read().catch(() => {
    outlineMissed = true;
    void readMissed();
});

/** Pauses before the outline is asked for once more, while the computer answers and the read still fails. */
const MISSED_PAUSES_MS = [2_000, 10_000, 30_000];
async function readMissed(tries = 0): Promise<void> {
    if (!outlineMissed || downloadedStays() || await confirmUnreachable()) return;
    await refreshCourse().catch(() => {
        if (tries < MISSED_PAUSES_MS.length) setTimeout(() => void readMissed(tries + 1), MISSED_PAUSES_MS[tries]);
    });
}

/** A downloaded outline counts the answers that wait here, the computer's does not yet: it is read once they are sent (`onWaitingSent`). */
const downloadedStays = () => fromHere.nodes && answersToSend();

/** Nodes, then the plan figures and the dashboard the course's shape feeds. */
export async function refreshCourse() {
    const { refreshNodes, loadPaceData, loadDashboard, currentProjectId, projects } = useStore.getState();
    await refreshNodes();
    if (!currentProjectId) return;
    const project = projects.find(p => p.id === currentProjectId);
    if (project?.deadline) loadPaceData(currentProjectId);
    loadDashboard(currentProjectId);
}

/**
 * Moving a phase's last topic out removed the phase. Say so, with Undo: the
 * phase comes back with its id, place and name, and the topic goes back in it.
 * `from` is where the move put the topic (null at the top level).
 */
function offerUndoMove(moving: Node, removed: EmptiedRow, from: number | null) {
    // It came out of the removed row, so it had a parent.
    const parentId = moving.parent_id;
    if (parentId == null) return;
    const { addToast } = useStore.getState();
    addToast('info', i18n.t('"{{title}}" had no topics left, so it was removed.', { title: removed.title }), undefined, {
        label: i18n.t('Undo'),
        run: async () => {
            try {
                await api.undoMove(moving.id, { parent_id: parentId, position: moving.position, restore: removed.id, from });
            } catch (e) {
                useStore.getState().addToast('error', i18n.t("Couldn't undo that"), failureText(e, '') || undefined);
            }
            await refreshCourse();
        },
    });
}

const COURSE_MOVED = {
    active: k('"{{name}}" moved to Active'),
    completed: k('"{{name}}" moved to Finished'),
    archived: k('"{{name}}" moved to Archived'),
};
/** What a course's card shows, so a change to it needs no notice; a status it already had changed nothing. */
const ON_THE_CARD = ['name', 'description', 'icon', 'color', 'status'];

/**
 * What a save wrote, on the course's row. The list may fail to load after: what was saved is known all the same.
 * Only the fields it wrote: another save may have ended while this one was under way.
 */
function showSaved(now: Project, updates: ProjectUpdate) {
    const saved = Object.fromEntries(Object.entries(now).filter(([field]) => field in updates));
    useStore.setState(s => ({ projects: s.projects.map(p => p.id === now.id ? sameSource(p, { ...p, ...saved }) : p) }));
}

/**
 * What a change to a course did. One that moved it to another view took its
 * card off the screen: said by name, with the way back.
 */
function sayCourseChanged(was: Project | undefined, now: Project, updates: ProjectUpdate) {
    const { addToast } = useStore.getState();
    const from = was?.status ?? 'active';
    const to = now.status ?? 'active';
    const undo = async () => {
        const { loadProjects } = useStore.getState();
        try {
            // Another window or device may have moved it since: asked, not
            // remembered, and nothing is written when that cannot be told: a
            // copy kept on this device may be older than the move itself.
            const course = (await api.getProjects(true)).find(p => p.id === now.id);
            // Moved again since: this press is about the move it stands beside.
            if (!course || (course.status ?? 'active') === to) showSaved(await api.updateProject(now.id, { status: from }), { status: from });
            await loadProjects({ silent: true });
        } catch (e) {
            addToast('error', i18n.t("Couldn't undo that"), failureText(e, '') || undefined);
        }
    };
    if (updates.status && was && from !== to) {
        addToast('success', i18n.t(COURSE_MOVED[to], { name: now.name }), undefined, { label: i18n.t('Undo'), run: undo });
    } else if (Object.keys(updates).some(field => !ON_THE_CARD.includes(field))) {
        const dates = 'deadline' in updates || 'start_date' in updates;
        addToast('success', dates ? i18n.t('Plan saved') : i18n.t('Changes to "{{name}}" saved', { name: now.name }));
    }
}

/**
 * The first question about signing in had no answer in time (a library that is
 * still starting): the app opened without one, so it asks again until it has
 * it. What an extension shows hangs on that answer (`authExtra`), and nothing
 * else would ask before the next start.
 */
const askAuthAgain = (get: () => AppState, wait = 1000): void => {
    setTimeout(() => {
        void get().recheckAuth().then((answered) => { if (!answered) askAuthAgain(get, Math.min(wait * 2, 30_000)); });
    }, wait);
};

/** How many times each project was asked about, so an older answer cannot end a newer question. */
const completionAsked = new Map<number, number>();

/** The line of waiting endings without this project; the next one moves up. */
function lineWithout(projectId: number, { completionPending, completionWaiting }: AppState) {
    const [first = null, ...rest] = [completionPending, ...completionWaiting]
        .filter(id => id != null && id !== projectId) as number[];
    return { completionPending: first, completionWaiting: rest };
}

/** This practice round is the one on the page, with a question still to answer. One reported is not asked any more, as on the page. */
const midPractice = (state: Pick<AppState, 'feedScope' | 'feedCards' | 'feedDone'>, scope: FeedScope) =>
    scopeKey(state.feedScope) === scopeKey(scope) && state.feedCards.some(c => c.kind === 'question' && !state.feedDone[c.key]
        && useItemReports.getState().byRef[feedRowRef(c.feedItemId) ?? questionRef(c.question) ?? ''] == null);

export const useStore = create<AppState>((set, get) => ({
    view: 'today',
    theme: initialTheme(),
    themeChoice: initialThemeChoice(),
    a11y: cachedA11yPrefs(),
    themeTint: initialThemeTint(),
    pageTint: initialThemeTint(),
    accentColor: initialAccent(),
    appIcon: DEFAULT_APP_ICON,
    pagePattern: pagePatternPref.id,
    patternStrength: pagePatternPref.strength,
    patternSize: pagePatternPref.size,
    patternSpacing: pagePatternPref.spacing,
    patternColour: pagePatternPref.colour,
    patternCustom: pagePatternPref.custom,
    patternPhoto: pagePatternPref.photo,
    painted: { theme: initialTheme(), tint: initialThemeTint(), colour: pagePatternPref.colour, photo: pagePatternPref.photo },
    uiScale: initialUiScale(),
    aiProvider: null,
    aiModel: null,
    aiConfigRev: 0,
    settingsRev: 0,
    welcome: readWelcomeCache() ? 'done' : 'unknown',
    aiWebSearch: false,
    authEnabled: false,
    authenticated: true,
    authChecked: false,
    authSetupRequired: false,
    authLaunchRequired: false,
    authTailscale: null,
    authExposed: false,
    authElsewhere: false,
    authExtra: {},
    projects: [],
    projectsLoaded: false,
    projectsLoadError: null,
    searchProviders: [],
    appVersion: null,
    updateStatus: null,
    currentProjectId: null,
    nodes: [],
    tree: [],
    selectedNodeId: null,
    focusedNodeId: null,
    resources: [],
    expanded: {},
    loading: false,
    sidebarWidth: 256,
    detailPanelWidth: 420,
    keyShortcuts: true,
    atlasColorMode: 'course',
    atlasSurface: 'map',
    phoneNavIconsOnly: readThemeCache().phoneNavIconsOnly === true,
    mapFullscreen: false,
    atlasSettings: { ...DEFAULT_ATLAS_SETTINGS },
    drillTimeScale: '1',
    codeRunner: true,
    forgiveSpelling: false,
    numberFormat: NUMBER_AUTO,
    uiLanguage: 'auto',
    toasts: [],
    wrapAsk: null,
    searchQuery: '',
    searchResults: null,
    searchResultsQuery: null,
    searchError: null,
    searchLoading: false,
    searchOpen: false,
    workspaceView: 'dashboard',
    examFocus: false,
    showScheduleModal: false,
    todayTopicsOpen: false,
    scheduleModalProjectId: null,
    paceData: null,
    paceLoading: false,
    confirmDialog: {
        isOpen: false,
        title: '',
        message: '',
        confirmLabel: '',
        cancelLabel: '',
        variant: 'info',
        resolvePromise: null,
    },
    dashboardData: null,
    dashboardLoading: false,
    dueFlashcardCount: 0,
    feedCards: [],
    feedHeader: null,
    feedTransfers: {},
    feedPlacements: {},
    feedLessonWrite: null,
    feedLessonWrites: {},
    feedCourseNext: {},
    feedTopicCards: null,
    feedWeakest: null,
    feedReplacedKeys: [],
    feedLoading: false,
    feedLoadError: null,
    feedExhausted: false,
    feedDone: {},
    feedAnswers: {},
    endCardFilled: {},
    setEndCardFilled: (key, filled) => set(state => state.endCardFilled[key] === filled ? state
        : { endCardFilled: { ...state.endCardFilled, [key]: filled } }),
    feedSavedByNode: {},
    noteAnswerSaved: (nodeId) => set(state => ({ feedSavedByNode: { ...state.feedSavedByNode, [nodeId]: (state.feedSavedByNode[nodeId] ?? 0) + 1 } })),
    feedFocusItemId: null,
    feedScope: null,
    studyNodeId: null,
    _navigate: null,
    searchTarget: null,
    setSearchTarget: (target) => {
        set({ searchTarget: target });
        // Its topic is open already, so no route loads the links: one added
        // elsewhere is read now, and one deleted since is given up.
        const missing = () => target?.kind === 'resource' && get().selectedNodeId === target.nodeId && !get().resources.some(r => r.id === target.id);
        if (target?.kind !== 'resource' || !missing()) return;
        void get().loadResources(target.nodeId).catch(() => { /* given up below */ }).then(() => {
            if (get().searchTarget === target && missing()) set({ searchTarget: null });
        });
    },
    assistantOpen: false,
    assistantPrefill: null,
    assistantPrefillSends: false,
    // Opened with nothing in hand, it keeps a question the panel has not read
    // yet (its code may still be on the way). Closed, or put away by an exam,
    // that question waits in the box: it never goes out later by itself.
    openAssistant: (prefill, how) => set(prefill
        ? { assistantOpen: true, assistantPrefill: prefill, assistantPrefillSends: !!how?.send }
        : { assistantOpen: true }),
    closeAssistant: () => set({ assistantOpen: false, assistantPrefillSends: false }),
    consumeAssistantPrefill: () => {
        const { assistantPrefill: text, assistantPrefillSends: send } = get();
        if (text === null) return null;
        set({ assistantPrefill: null, assistantPrefillSends: false });
        return { text, send };
    },
    ankiImportOpen: false,
    ankiImportFile: null,
    openAnkiImport: (file) => set({ ankiImportOpen: true, ankiImportFile: file ?? null }),
    closeAnkiImport: () => set({ ankiImportOpen: false, ankiImportFile: null }),
    consumeAnkiImportFile: () => {
        const pending = get().ankiImportFile;
        if (pending) set({ ankiImportFile: null });
        return pending;
    },
    wordListOpen: false,
    wordListFile: null,
    openWordList: (file) => set({ wordListOpen: true, wordListFile: file ?? null }),
    closeWordList: () => set({ wordListOpen: false, wordListFile: null }),
    consumeWordListFile: () => {
        const pending = get().wordListFile;
        if (pending) set({ wordListFile: null });
        return pending;
    },
    courseUpdate: null,
    openCourseUpdate: (file, preview) => set({ courseUpdate: { file, preview } }),
    closeCourseUpdate: () => set({ courseUpdate: null }),

    placement: { isOpen: false, projectId: null, projectName: '' },
    openPlacement: (projectId, projectName) => set({ placement: { isOpen: true, projectId, projectName } }),
    closePlacement: () => set({ placement: { isOpen: false, projectId: null, projectName: '' } }),

    masteryGate: { isOpen: false, nodeId: null, nodeTitle: '', advisory: true, projectId: null, onResolved: null },
    openMasteryGate: (nodeId, nodeTitle, advisory = true, projectId = null, onResolved = null) =>
        set({
            masteryGate: {
                isOpen: true, nodeId, nodeTitle, advisory,
                projectId: projectId ?? get().currentProjectId,
                onResolved: onResolved ?? null,
            },
        }),
    closeMasteryGate: () =>
        set({ masteryGate: { isOpen: false, nodeId: null, nodeTitle: '', advisory: true, projectId: null, onResolved: null } }),

    resolveMasteryGate: async (outcome, proven = false, written = false) => {
        const gate = get().masteryGate;
        const nodeId = gate.nodeId;
        if (!nodeId) return;
        const onResolved = gate.onResolved;
        const inLoadedProject = gate.projectId != null && gate.projectId === get().currentProjectId;
        get().closeMasteryGate();

        let ok = false;
        if (written && outcome === 'completed') {
            computerSaid(nodeId, { nodeStatus: 'completed', eligible: proven });
            // Nothing to write, so the caller hears it before the reload: a
            // check passed on this device may be a fail on the computer, and
            // that can come while the outline loads.
            onResolved?.({ outcome, proven });
            ok = true;
            // Refresh what a completion write would have.
            if (inLoadedProject) {
                // The topic is completed whatever this reload does.
                try {
                    await get().refreshNodes();
                } catch {
                    // The tree still shows the old status: say what the server holds.
                    get().addToast('success', i18n.t('"{{title}}" completed', { title: gate.nodeTitle }));
                }
                const project = get().projects.find(p => p.id === gate.projectId);
                if (project?.deadline) get().loadPaceData(gate.projectId!);
                get().loadDashboard(gate.projectId!);
            } else {
                get().addToast('success', i18n.t('"{{title}}" completed', { title: gate.nodeTitle }));
            }
        } else if (inLoadedProject) {
            // A workspace is open: go through the normal actions so the tree,
            // pace and dashboard all refresh from one place.
            ok = outcome === 'skipped'
                ? await get().skipNode(nodeId)
                : await get().updateNode(nodeId, { status: 'completed', override: true });
        } else {
            // Opened from the feed — no project tree is loaded to refresh, so
            // write directly and let the caller update its own card.
            try {
                await api.updateNode(nodeId, outcome === 'skipped'
                    ? { status: 'skipped' }
                    : { status: 'completed', override: true });
                computerSaid(nodeId, { nodeStatus: outcome });
                ok = true;
                get().addToast(
                    outcome === 'skipped' ? 'info' : 'success',
                    outcome === 'skipped'
                        ? i18n.t('Marked as skipped')
                        : i18n.t('"{{title}}" completed', { title: gate.nodeTitle }),
                );
            } catch (e: any) {
                get().addToast('error', i18n.t("Your progress wasn't saved"), e.message);
            }
        }
        if (ok && !written) onResolved?.({ outcome, proven });
        if (ok && gate.projectId) get().checkProjectCompletion(gate.projectId);
    },

    completion: null,
    completionKept: false,
    completionPending: null,
    completionWaiting: [],

    checkProjectCompletion: async (projectId) => {
        // Never over the top of something. A project can be finished by the last
        // card of a review session or the last answer of a streaming turn, and a
        // full-screen celebration arriving mid-rating is a dialog you dismiss
        // without reading. `holdReload` is already the app's register of "this
        // is a bad moment to interrupt" (a session, a stream, a half-typed
        // field), so it decides here too — the next call finds the project just
        // as finished as it was.
        // One that waits already keeps its place; the others line up behind it.
        const waitItsTurn = () => {
            const { completionPending: first, completionWaiting: rest } = get();
            if (first == null) set({ completionPending: projectId });
            else if (first !== projectId && !rest.includes(projectId)) set({ completionWaiting: [...rest, projectId] });
        };
        const shown = get().completion;
        if (shown?.project.id === projectId) return;
        const asked = (completionAsked.get(projectId) ?? 0) + 1;
        completionAsked.set(projectId, asked);
        // One that already stands behind another opens after it, not before.
        const behind = get().completionWaiting.includes(projectId);
        if (shown || behind || !canReloadNow()) { waitItsTurn(); return; }
        // It keeps its place while the question is out, and leaves the line
        // once the answer is used; then the next one moves up.
        const leaveTheLine = () => set(s => lineWithout(projectId, s));
        // Asked about again since: the newer question decides (it is out, in
        // the line, or was shown and closed), so this answer changes nothing.
        const outdated = () => completionAsked.get(projectId) !== asked;
        try {
            const data = await api.getProjectCompletion(projectId);
            if (outdated()) return;
            // `?.`: an answer without the summary in it has nothing to show.
            if (!data?.complete || data.celebrated) { leaveTheLine(); return; }
            // Only an ACTIVE project interrupts: one already filed as completed
            // or archived has had its ending, whatever the setting row says.
            if (data.project?.status !== 'active') { leaveTheLine(); return; }
            // The answer takes a moment: a session can have begun or another
            // ending can have opened since the question. Then it waits its turn.
            const open = get().completion;
            if (open?.project.id === projectId) { leaveTheLine(); return; }
            if (open || !canReloadNow()) { waitItsTurn(); return; }
            leaveTheLine();
            set({ completion: data, completionKept: false });
        } catch (e) {
            if (outdated()) return;
            // Not worth a toast. An error with a status is the server's answer,
            // and so is one that came whole but cannot be read; with neither it
            // was away, so the ending waits in the line.
            if ((e as { status?: number })?.status === undefined && !(e instanceof SyntaxError)) waitItsTurn();
            else leaveTheLine();
        }
    },

    openCompletion: async (projectId) => {
        try {
            const data = await api.getProjectCompletion(projectId);
            // On the screen now, so a check that is still out changes nothing
            // and its place in the line is used up.
            completionAsked.set(projectId, (completionAsked.get(projectId) ?? 0) + 1);
            set(s => ({ completion: data, completionKept: true, ...lineWithout(projectId, s) }));
        } catch (e: any) {
            get().addToast('error', i18n.t('Could not open the summary'), e.message);
        }
    },

    closeCompletion: (seen = true) => {
        const open = get().completion;
        set({ completion: null });
        if (seen && open?.complete) api.markCompletionSeen(open.project.id).catch(() => { /* it will offer again */ });
    },

    setView: (view) => {
        const nav = get()._navigate;
        if (!nav) { set({ view }); return; }
        if (view === 'settings') nav('/settings');
        else if (view === 'today') nav('/');
        else if (view === 'projects') nav('/projects');
        else if (view === 'atlas') nav('/atlas');
        else if (view === 'teacher') nav('/teacher');
        else if (view === 'review') nav('/review');
        else { const pid = get().currentProjectId; nav(pid ? `/project/${pid}` : '/'); }
    },

    setTheme: async (choice) => {
        const before = get().themeChoice;
        const paint = (value: ThemeChoice) => {
            set({ themeChoice: value });
            paintPage(get);
        };
        paint(choice);
        await saveSetting(get, 'theme', choice, before, choice, paint);
    },

    setA11y: async (field, value) => {
        const before = get().a11y[field];
        const paint = (v: typeof value) => {
            const a11y = { ...get().a11y, [field]: v };
            set({ a11y });
            repaintA11y(get);
        };
        paint(value);
        await saveSetting(get, A11Y_KEYS[field], storedA11yValue(value), before, value, paint);
    },

    setThemeTint: async (tint) => {
        const hex = parseCssColor(tint) || DEFAULT_THEME_TINT;
        const before = get().themeTint;
        const paint = (value: string) => {
            set({ themeTint: value });
            paintColour(get);
        };
        paint(hex);
        await saveSetting(get, 'theme_tint', hex, before, hex, paint);
    },

    loadAuth: async () => {
        // The computer is silent, and the courses here are open: they do not wait
        // for its answer. One that says "signed out" shuts them when it comes.
        if (fromCopy && !get().authChecked) await listKnown();
        if (!get().authChecked && serverDown() && coursesOpen()) {
            set({ authChecked: true });
            void get().loadAuth();
            return;
        }
        try {
            const status = await api.getAuthStatus();
            const { enabled, authenticated, setupRequired, launchRequired, tailscale, exposed, elsewhere, refused, ...extra } = status;
            setRefusedSettings(refused);
            authUnknown = false;
            closeCourses(enabled && !authenticated);
            // A client extension or the phone app may take a signed-out page elsewhere (src/phoneSession.ts).
            if (enabled && !authenticated && takeSignedOut(status)) return;
            set({ authEnabled: enabled, authenticated, authChecked: true, authSetupRequired: !!setupRequired, authLaunchRequired: !!launchRequired, authTailscale: tailscale ?? null, authExposed: !!exposed, authElsewhere: !!elsewhere, authExtra: extra });
            // A QR code's `#pair=` on a page that opens anyway (its Tailscale
            // account let it in) is never spent by the lock screen; it leaves the
            // address bar and the history all the same.
            if (!setupRequired && (!enabled || authenticated) && /(?:^#|&)pair=/.test(window.location.hash)) {
                window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
            }
        } catch {
            // If even the status probe fails, don't hard-lock the user out of a
            // local session — assume open and let real requests surface errors.
            authUnknown = true;
            set({ authChecked: true });
            askAuthAgain(get);
            // Only that one was lost: the computer never went, so it is asked at once.
            void confirmUnreachable().then((gone) => { if (!gone && authUnknown) void get().recheckAuth(); });
        }
    },

    /**
     * Ask the server again whether this device is still locked out.
     *
     * `loadAuth` runs ONCE, at mount, which is right for a first paint and
     * wrong for the lock screen: turning the password off on the desktop leaves
     * every other device sitting on a login form for a gate that no longer
     * exists, with no way back except a full page reload. The lock screen is
     * precisely the surface with no other route to fresh state — nothing else
     * on it talks to the server — so it has to ask.
     *
     * Unlocking here must also do what a successful login does: the data loads
     * are gated on being through the gate, so a device that becomes unlocked
     * without logging in would otherwise land on an empty app.
     */
    recheckAuth: async () => {
        try {
            const status = await api.getAuthStatus();
            const { enabled, authenticated, setupRequired, launchRequired, tailscale, exposed, elsewhere, refused, ...extra } = status;
            const refusedNew = setRefusedSettings(refused);
            authUnknown = false;
            closeCourses(enabled && !authenticated);
            // As in loadAuth: a signed-out page may be taken elsewhere.
            if (enabled && !authenticated && takeSignedOut(status)) return true;
            const before = get();
            const wasLocked = before.authEnabled && !before.authenticated;
            if (!refusedNew && before.authEnabled === enabled && before.authenticated === authenticated
                && before.authSetupRequired === !!setupRequired && before.authLaunchRequired === !!launchRequired
                && before.authTailscale === (tailscale ?? null)
                && before.authExposed === !!exposed && before.authElsewhere === !!elsewhere
                && JSON.stringify(before.authExtra) === JSON.stringify(extra)) return true;
            set({ authEnabled: enabled, authenticated, authChecked: true, authSetupRequired: !!setupRequired, authLaunchRequired: !!launchRequired, authTailscale: tailscale ?? null, authExposed: !!exposed, authElsewhere: !!elsewhere, authExtra: extra });
            if (wasLocked && (!enabled || authenticated)) {
                await Promise.all([get().loadSettings(), get().loadProjects(), get().loadSearchProviders()]);
                get().loadVersion();
            }
            return true;
        } catch {
            // A failed probe is not a verdict — leave whatever we last knew
            // standing rather than locking or unlocking on a dropped request.
            // Signed out is an answer: the phone app sends nothing until someone is in.
            return phoneSignedOut();
        }
    },

    login: async (password) => {
        await api.login(password); // throws on wrong password / lockout — caller shows it
        closeCourses(false);
        set({ authenticated: true, authEnabled: true });
        // Pull the data that was blocked while locked.
        await Promise.all([get().loadSettings(), get().loadProjects(), get().loadSearchProviders()]);
        get().loadVersion();
    },

    setupFromRemote: async (password, setupCode) => {
        await api.setupPassword(password, setupCode); // throws on a wrong code / lockout — caller shows it
        // Setting the password also signs this device in (the route sets the cookie).
        closeCourses(false);
        set({ authenticated: true, authEnabled: true, authSetupRequired: false, authExposed: false });
        await Promise.all([get().loadSettings(), get().loadProjects(), get().loadSearchProviders()]);
        get().loadVersion();
    },

    logout: async () => {
        // While this device may still say so; its microphone is off at once, and a server that
        // does not answer holds the sign-out up for two seconds at most.
        await Promise.race([endTalk(), new Promise(res => setTimeout(res, 2000))]);
        try { await api.logout(); } catch { /* best effort */ }
        closeCourses(true);
        void forgetCourses().catch((e) => { console.error('[courses] they could not be taken off this device:', e); });
        // As lockApp: with no password set the page read as open. The lock screen asks which way in there is.
        set({ authenticated: false, authEnabled: true });
    },

    // Called when a protected request returns 401 mid-session (session expired or
    // the gate was switched on elsewhere) — flip to the locked screen.
    lockApp: () => {
        if (!get().authenticated) return;
        set({ authenticated: false, authEnabled: true });
        // The lock screen has no End button.
        void endTalk();
    },

    setAccentColor: async (hex) => {
        const before = get().accentColor;
        const paint = (value: string) => {
            // The page first: a widget reads its colours when the store changes.
            applyAccentVars(value, get().theme, get().pageTint);
            set({ accentColor: value });
        };
        paint(hex);
        await saveSetting(get, 'accent_color', hex, before, hex, paint);
    },

    setAppIcon: async (patch) => {
        const before = get().appIcon;
        const icon = normalizeIcon({ ...before, ...patch });
        set({ appIcon: icon });
        applyIcon(icon);
        // One row per choice, and only the ones that moved: the three are
        // independent settings, not one JSON blob, so a value written by an
        // older build (or by hand) still reads.
        const fields = (['style', 'background', 'radius'] as const).filter(f => patch[f] !== undefined);
        for (const field of fields) {
            const putBack = (value: unknown) => {
                const restored = normalizeIcon({ ...get().appIcon, [field]: value });
                set({ appIcon: restored });
                applyIcon(restored);
            };
            await saveSetting(get, ICON_KEYS[field], String(icon[field]), before[field] as unknown, icon[field] as unknown, putBack);
        }
    },

    setUiScale: async (scale) => {
        const pct = clampUiScale(scale);
        const before = get().uiScale;
        const paint = (value: number) => {
            set({ uiScale: value });
            applyUiScale(value);
            if (pagePatternPref.colour.mode === 'gradient') paintPage(get);
        };
        paint(pct);
        await saveSetting(get, 'ui_scale', String(pct), before, pct, paint);
    },

    setPagePattern: async (id) => {
        const value = isPagePatternId(id) ? id : DEFAULT_PAGE_PATTERN;
        const before = get().pagePattern;
        const paint = (next: PagePatternId) => {
            set({ pagePattern: next });
            pagePatternPref = { ...pagePatternPref, id: next };
            paintPage(get);
        };
        paint(value);
        await saveSetting(get, 'page_pattern', value, before, value, paint);
    },

    setPatternStrength: async (strength) => {
        const value = clampPatternStrength(strength);
        const before = get().patternStrength;
        // The stop is what is kept; the page glides to the value itself, so a
        // drag between two stops moves the drawing with the thumb.
        const paint = (next: number, to: number = next) => {
            set({ patternStrength: next });
            pagePatternPref = { ...pagePatternPref, strength: next };
            glidePattern('strength', to, get().theme, get().pageTint, get().themeChoice);
        };
        paint(value, Number.isFinite(strength) ? strength : value);
        // A drag sends every pixel; only a new stop is a new setting to save.
        if (value === before) return;
        await saveSetting(get, 'page_pattern_strength', storedPatternStrength(value), before, value, paint);
    },

    setPatternSize: async (size) => {
        const value = clampSizeLevel(size);
        const before = get().patternSize;
        // The stop is what is kept; the page glides to the value itself, so a
        // drag between two stops moves the drawing with the thumb.
        const paint = (next: PatternSize, to: number = next) => {
            set({ patternSize: next });
            pagePatternPref = { ...pagePatternPref, size: next };
            glidePattern('size', to, get().theme, get().pageTint, get().themeChoice);
        };
        paint(value, Number.isFinite(size) ? size : value);
        // A drag sends every pixel; only a new stop is a new setting to save.
        if (value === before) return;
        // The row keeps the percent the level draws (`storedPatternSize`).
        await saveSetting(get, 'page_pattern_size', storedPatternSize(value), before, value, paint);
    },

    setPatternSpacing: async (spacing) => {
        const value = clampSpacingLevel(spacing);
        const before = get().patternSpacing;
        // The stop is what is kept; the page glides to the value itself, so a
        // drag between two stops moves the drawing with the thumb.
        const paint = (next: PatternSpacing, to: number = next) => {
            set({ patternSpacing: next });
            pagePatternPref = { ...pagePatternPref, spacing: next };
            glidePattern('spacing', to, get().theme, get().pageTint, get().themeChoice);
        };
        paint(value, Number.isFinite(spacing) ? spacing : value);
        // A drag sends every pixel; only a new stop is a new setting to save.
        if (value === before) return;
        await saveSetting(get, 'page_pattern_spacing', storedPatternSpacing(value), before, value, paint);
    },

    setPatternColour: async (colour) => {
        const value = clampPatternColour(colour);
        const before = get().patternColour;
        const paint = (next: PatternColour) => {
            set({ patternColour: next });
            pagePatternPref = { ...pagePatternPref, colour: next };
            paintColour(get);
        };
        paint(value);
        await saveSetting(get, 'page_pattern_colour', JSON.stringify(value), before, value, paint);
    },

    setPatternCustom: async (design) => {
        const value = clampCustomDesign(storedCustomDesign(design));
        const before = get().patternCustom;
        const paint = (next: CustomDesign) => {
            set({ patternCustom: next });
            pagePatternPref = { ...pagePatternPref, custom: next };
            if (pagePatternPref.id === 'custom') applyPagePatternToDom(get().theme, get().pageTint, get().themeChoice);
            else patchThemeCache({ pagePatternCustom: storedCustomDesign(next) });
        };
        paint(value);
        // The editor writes its last change as the page is hidden or left (a
        // reload, a closed tab): `keepalive` lets that write outlive the page.
        await saveSetting(get, 'page_pattern_custom', storedCustomDesign(value), before, value, paint, true);
    },

    setPatternPhoto: async (photo) => {
        const value = clampPagePhoto(photo);
        const before = get().patternPhoto;
        const paint = (next: PagePhoto) => {
            set({ patternPhoto: next });
            pagePatternPref = { ...pagePatternPref, photo: next };
            if (pagePatternPref.id !== 'photo') patchThemeCache({ pagePhoto: storedPagePhoto(next) });
            // Not behind the page, the photo still shows on its card.
            paintPage(get);
        };
        paint(value);
        await saveSetting(get, 'page_pattern_photo', storedPagePhoto(value), before, value, paint);
    },

    setSidebarWidth: async (width) => {
        // Cap against the viewport so a narrow laptop can't let the sidebar
        // starve the center pane.
        const vwCap = typeof window !== 'undefined' ? Math.round(window.innerWidth * 0.4) : 600;
        const clamped = Math.max(200, Math.min(600, vwCap, width));
        const before = get().sidebarWidth;
        set({ sidebarWidth: clamped });
        await saveSetting(get, 'sidebarWidth', String(clamped), before, clamped, value => set({ sidebarWidth: value }));
    },

    setDetailPanelWidth: async (width) => {
        // The learner's choice, nothing else: the room it is drawn in (the
        // window less a docked assistant and the sidebar) is decided where it
        // is drawn, utils/workspaceFit, and the drag already stops at it.
        const clamped = Math.max(300, Math.min(600, Math.round(width)));
        const before = get().detailPanelWidth;
        set({ detailPanelWidth: clamped });
        await saveSetting(get, 'detailPanelWidth', String(clamped), before, clamped, value => set({ detailPanelWidth: value }));
    },

    setKeyShortcuts: async (on) => {
        const before = get().keyShortcuts;
        const paint = (value: boolean) => { set({ keyShortcuts: value }); setSingleKeyShortcuts(value); };
        paint(on);
        await saveSetting(get, 'key_shortcuts', on ? 'true' : 'false', before, on, paint);
    },

    setNumberFormat: async (style) => {
        // Applied before it is stored, like the theme and the language: the
        // change IS the feedback, and every number on screen is the preview.
        const before = get().numberFormat;
        const paint = (value: string) => { set({ numberFormat: value }); setNumberPreference(value); };
        paint(style);
        await saveSetting(get, 'number_format', style, before, style, paint);
    },

    setAtlasColorMode: async (mode) => {
        const before = get().atlasColorMode;
        set({ atlasColorMode: mode });
        await saveSetting(get, 'atlas_color_mode', mode, before, mode, value => set({ atlasColorMode: value }));
    },

    setAtlasSurface: async (surface) => {
        const before = get().atlasSurface;
        set({ atlasSurface: surface });
        await saveSetting(get, 'atlas_surface', surface, before, surface, value => set({ atlasSurface: value }));
    },

    setPhoneNavIconsOnly: async (on) => {
        const before = get().phoneNavIconsOnly;
        const paint = (value: boolean) => { set({ phoneNavIconsOnly: value }); patchThemeCache({ phoneNavIconsOnly: value }); };
        paint(on);
        await saveSetting(get, 'phone_nav_icons_only', on ? 'true' : 'false', before, on, paint);
    },

    setDrillTimeScale: async (scale) => {
        const before = get().drillTimeScale;
        set({ drillTimeScale: scale });
        await saveSetting(get, 'drill_time_scale', scale, before, scale, value => set({ drillTimeScale: value }));
    },

    setCodeRunner: async (on) => {
        const before = get().codeRunner;
        set({ codeRunner: on });
        // A Python frame kept ready has no further use.
        if (!on) void loadedRunner()?.then((m) => m.closeSpareRunner()).catch(() => { /* it did not load */ });
        await saveSetting(get, 'code_runner', on ? 'on' : 'off', before, on, value => set({ codeRunner: value }));
    },

    setForgiveSpelling: async (on) => {
        const before = get().forgiveSpelling;
        set({ forgiveSpelling: on });
        await saveSetting(get, 'forgive_spelling', on ? 'on' : 'off', before, on, value => set({ forgiveSpelling: value }));
    },

    // Applied before it is stored, like the theme and the accent: the map is
    // redrawn from this state, so the change IS the preview — a slider whose
    // effect only landed after a round trip would be a control you cannot feel.
    // Normalised on the way out as well as on the way in, so a patch can never
    // put a speed of 0 into the running app and only fail on the next load.
    setAtlasSettings: async (patch) => {
        const before = get().atlasSettings;
        const next = normalizeAtlasSettings({ ...before, ...patch });
        set({ atlasSettings: next });
        await saveSetting(get, ATLAS_SETTINGS_KEY, JSON.stringify(next), before, next, value => set({ atlasSettings: value }));
    },

    resetAtlasSettings: async () => {
        const before = get().atlasSettings;
        const next = { ...DEFAULT_ATLAS_SETTINGS };
        set({ atlasSettings: next });
        await saveSetting(get, ATLAS_SETTINGS_KEY, JSON.stringify(next), before, next, value => set({ atlasSettings: value }));
    },

    setUiLanguage: async (code) => {
        // Applied before it is stored, like the theme: the change is the
        // feedback, and a setting that only lands after a round trip reads as
        // a control that did nothing.
        const before = get().uiLanguage;
        const pick = ++uiLanguagePick;
        set({ uiLanguage: code });
        await applyUiLanguage(resolveLanguagePreference(code));
        // Only the newest pick is stored. The applier drops an older pick whose
        // chunk lands late, so if that older pick still saved it would be the
        // last write: the screen in one language and the server holding another.
        if (pick !== uiLanguagePick) return;
        await saveSetting(get, 'ui_language', code, before, code, value => {
            set({ uiLanguage: value });
            void applyUiLanguage(resolveLanguagePreference(value));
        });
    },

    setProjects: (projects) => set({ projects }),
    setTree: (tree) => set({ tree }),

    loadSettings: async () => {
        try {
            const settings = await api.getSettings({ here: true });
            const here = fromHere.settings = fromDevice(settings);
            // THE FOUR OLD NAMES. `light` and `dark` are still themselves, so
            // most libraries need no migration at all; `warm` and `black` become
            // the mode they always were plus the tint that reproduces them. The
            // stored row is left alone — it is read through this table on every
            // load, so a library opened by an older build still works and one
            // opened by this build does not have to be written to be right.
            // Anything unrecognised is light, as before.
            const legacy = LEGACY_THEMES[String(settings.theme)];
            // No row follows the system, as 'system' does; anything else
            // unrecognised is light, as before.
            const themeChoice: ThemeChoice = legacy?.theme
                ?? (settings.theme == null || settings.theme === '' ? 'system'
                    : THEME_CHOICES.includes(settings.theme as ThemeChoice) ? settings.theme as ThemeChoice : 'light');
            const a11y = readA11yPrefs(settings);
            // An explicit tint wins over the legacy one: a learner who has
            // chosen a colour since the migration is not sent back to cream.
            const themeTint = parseCssColor(settings.theme_tint)
                || legacy?.tint || DEFAULT_THEME_TINT;
            const sidebarWidth = settings.sidebarWidth ? parseInt(settings.sidebarWidth) : 256;
            const detailPanelWidth = settings.detailPanelWidth ? parseInt(settings.detailPanelWidth) : 420;
            // A stored former default reads as today's (`FORMER_DEFAULT_ACCENTS`).
            const accentColor = settings.accent_color && !isFormerDefaultAccent(settings.accent_color)
                ? settings.accent_color : DEFAULT_ACCENT_COLOR;
            const appIcon = normalizeIcon({
                style: settings[ICON_KEYS.style],
                background: settings[ICON_KEYS.background],
                radius: settings[ICON_KEYS.radius],
            });
            // Course colour is the default: a map where each course has its own
            // hue, and proof still strengthens it, reads better than one colour
            // for every region. Only an explicit choice of the other mode keeps it.
            const atlasColorMode: AtlasColorMode =
                settings.atlas_color_mode === 'mastery' ? 'mastery' : 'course';
            // The flat map is the default and anything unrecognised falls back
            // to it — a stored value from a future build must never leave the
            // atlas with no surface to draw on.
            const atlasSurface: AtlasSurface =
                settings.atlas_surface === 'globe' ? 'globe' : 'map';
            // Stored as JSON and normalised rather than trusted: an absent row,
            // a half-written one and one from a build that knew a fourth aspect
            // ratio all have to come out as something the map can draw.
            const atlasSettings = normalizeAtlasSettings(settings[ATLAS_SETTINGS_KEY]);
            const drillTimeScale = normalizeDrillTimeScale(settings.drill_time_scale);
            const uiScale = clampUiScale(settings.ui_scale ?? DEFAULT_UI_SCALE);
            // Unknown (a pattern a later build added) is no pattern, never a guess.
            const pagePattern = isPagePatternId(settings.page_pattern) ? settings.page_pattern : DEFAULT_PAGE_PATTERN;
            const patternStrength = patternStrengthLevel(settings.page_pattern_strength);
            const patternSize = patternSizeLevel(settings.page_pattern_size);
            const patternSpacing = patternSpacingLevel(settings.page_pattern_spacing);
            const patternColour = clampPatternColour(settings.page_pattern_colour);
            const patternCustom = clampCustomDesign(settings.page_pattern_custom);
            const patternPhoto = clampPagePhoto(settings.page_pattern_photo);
            pagePatternPref = { id: pagePattern, strength: patternStrength, size: patternSize, spacing: patternSpacing, colour: patternColour, custom: patternCustom, photo: patternPhoto };
            const uiLanguage = settings.ui_language || 'auto';
            // An unknown or absent value follows the interface language.
            const numberFormat = isNumberStyle(settings.number_format) ? settings.number_format : NUMBER_AUTO;
            // The scheduler runs the fitted FSRS parameters when the optimiser
            // has produced an accepted set (Settings → Learning), else the
            // published defaults. Applied here, on every settings load, so a
            // fit done on another device reaches this one without a reload.
            try {
                configureSrs({ w: settings.fsrs_params ? JSON.parse(settings.fsrs_params) : null });
            } catch {
                configureSrs({ w: null });
            }
            // Mirror of the server's own provider→model resolution in
            // getAISettings(): the OpenAI-compatible path has its own model key.
            const aiProvider = settings.ai_provider === 'openai' ? 'openai' : 'ollama';
            const aiModel = (aiProvider === 'openai' ? settings.ai_openai_model : settings.ai_model) || null;
            // One shape in the column, normalised once by the migration in
            // server/database.js, so this is the same single comparison the
            // server makes and it fails closed on anything else.
            const aiWebSearch = settings.ai_web_search === 'on';
            const codeRunner = settings.code_runner !== 'off';
            const forgiveSpelling = settings.forgive_spelling === 'on';
            // Written by the welcome screen, or by the migration in
            // server/database.js for a library that was already in use.
            const welcome = settings.welcome_done === 'true' && !get().welcomeHeld ? 'done' : 'needed';
            writeWelcomeCache(welcome === 'done');
            const keyShortcuts = settings.key_shortcuts !== 'false';
            setSingleKeyShortcuts(keyShortcuts);
            const phoneNavIconsOnly = settings.phone_nav_icons_only === 'true';
            patchThemeCache({ phoneNavIconsOnly });
            // `theme` and `pageTint` follow with the page itself (repaintA11y
            // below). The accent is on the page before the store names it: a
            // widget reads its colours when the store changes.
            applyAccentVars(accentColor, get().theme, get().pageTint);
            set({ themeChoice, a11y, themeTint, sidebarWidth, detailPanelWidth, accentColor, appIcon, pagePattern, patternStrength, patternSize, patternSpacing, patternColour, patternCustom, patternPhoto, uiScale, keyShortcuts, atlasColorMode, atlasSurface, phoneNavIconsOnly, atlasSettings, drillTimeScale, numberFormat, uiLanguage, codeRunner, forgiveSpelling, welcome });
            // A downloaded course does not say: which model answers is the computer's to know.
            if (!here) set({ aiProvider, aiModel, aiWebSearch });
            // As in setCodeRunner: a library loaded with the runner off keeps
            // no Python frame ready from before (an unlock, another library).
            if (!codeRunner) void loadedRunner()?.then((m) => m.closeSpareRunner()).catch(() => { /* it did not load */ });
            // The non-component call sites read a module variable rather than
            // the store, so it has to be written here too.
            setNumberPreference(numberFormat);
            // Before the theme is applied: what the server already holds is what
            // the next manifest fetch will answer with, so a load that changes
            // nothing writes nothing.
            seedPaintedSurfaces(settings.theme_surfaces);
            // The interface size first: a gradient pattern is drawn in pixels
            // from the root font size, so it has to see the loaded one.
            applyUiScale(uiScale);
            repaintA11y(get, true);
            applyIcon(appIcon);
            // The server's choice wins over this device's cache — a language picked
            // on the desktop reaches the phone on its next load.
            void applyUiLanguage(resolveLanguagePreference(uiLanguage));
            return true;
        } catch {
            // No settings, no verdict — and the welcome must never be the
            // reason the app does not open, so an unanswered question is "done".
            if (get().welcome === 'unknown') set({ welcome: 'done' });
            return false;
        }
    },

    adoptAssistantChanges: async (changes) => {
        const keys = changes.filter(c => c.what === 'setting').map(c => c.key ?? '');
        await Promise.all([
            keys.length < changes.length ? get().loadSearchProviders() : null,
            keys.length ? runsSettled().then(() => get().loadSettings()) : null,
            keys.includes('remember_offers') ? refreshOffers() : null,
        ]);
        if (keys.length) set(s => ({ settingsRev: s.settingsRev + 1, ...(keys.some(key => key.startsWith('ai_')) ? { aiConfigRev: s.aiConfigRev + 1 } : {}) }));
    },

    welcomeHeld: false,
    holdWelcome: () => set({ welcomeHeld: true }),
    finishWelcome: async (aboutYou: boolean | null = false) => {
        set({ welcome: 'done', welcomeHeld: false });
        writeWelcomeCache(true);
        await Promise.all([
            api.setSetting('welcome_done', 'true').catch(() => { /* shown again next start; harmless */ }),
            // Skipped, Today asks for it once a first lesson is read (feed/AboutYouCard).
            // Null: a library from an account came with its own answer.
            aboutYou === null ? null : api.setSetting('about_you_ask', String(!aboutYou)).catch(() => { /* never asked; Settings has it */ }),
        ]);
    },

    loadVersion: async () => {
        // Two calls, both local: identity never changes, and the update verdict
        // is whatever the last check stored. Neither reaches the network, so
        // this is safe to fire on every app start regardless of the setting.
        // Settled one by one: a failed update verdict must not drop the identity.
        // A server too old to serve /api/version simply shows nothing in About.
        // A toggle pressed while these were on the wire wins, as in refreshUpdates.
        // A toggle already on the wire when the load starts wins too: the read may
        // have been answered before that toggle reached the server.
        // A Download press works the same way, before or during the load.
        const writePending = updateWritesInFlight > 0 || downloadPressesInFlight > 0;
        const startedBefore = updateWritesStarted;
        const downloadsBefore = downloadPressesStarted;
        // In the phone app the updates are the site's own, for whoever runs it:
        // not asked for, so nothing in the app offers one.
        const [version, updates] = await Promise.allSettled([api.getVersion(), phoneApp() ? null : api.getUpdates()]);
        if (version.status === 'fulfilled') set({ appVersion: version.value });
        if (updates.status === 'fulfilled' && !writePending && downloadPressesInFlight === 0 && updateWritesInFlight === 0
            && updateWritesStarted === startedBefore && downloadPressesStarted === downloadsBefore) {
            set({ updateStatus: updates.value });
        }
    },

    checkForUpdates: async () => {
        try {
            set({ updateStatus: await api.checkUpdates() });
        } catch (e: unknown) {
            get().addToast('error', i18n.t('Could not check for updates'), messageOf(e));
        }
    },

    setAutoUpdateCheck: async (enabled: boolean) => {
        // Optimistic on the toggle only — flipping a switch must feel immediate
        // even though turning it ON performs a check before it answers.
        const prev = get().updateStatus;
        if (prev) set({ updateStatus: { ...prev, enabled } });
        updateWritesInFlight++; updateWritesStarted++;
        try {
            set({ updateStatus: await api.setAutoUpdateCheck(enabled) });
        } catch (e: unknown) {
            if (prev) set({ updateStatus: prev });
            get().addToast('error', i18n.t('Could not change the update setting'), messageOf(e));
        } finally {
            updateWritesInFlight--;
        }
    },

    refreshUpdates: async () => {
        const startedBefore = updateWritesStarted;
        try {
            const status = await api.getUpdates();
            // While a Download press is still asking GitHub for the newest
            // release, the server has not started anything yet; its "available"
            // would flip the button back from "Preparing" under the press.
            // Likewise a toggle or channel change: until it is answered, the
            // read would put the old setting back under the person's hand.
            if (downloadPressesInFlight === 0 && updateWritesInFlight === 0 && updateWritesStarted === startedBefore) {
                set({ updateStatus: status });
            }
        } catch { /* the next poll tries again */ }
    },

    setUpdateChannel: async (channel: UpdateChannel) => {
        const prev = get().updateStatus;
        if (prev) set({ updateStatus: { ...prev, channel } });
        updateWritesInFlight++; updateWritesStarted++;
        try {
            set({ updateStatus: await api.setUpdateChannel(channel) });
        } catch (e: unknown) {
            if (prev) set({ updateStatus: prev });
            get().addToast('error', i18n.t('Could not change the update channel'), messageOf(e));
        } finally {
            updateWritesInFlight--;
        }
    },

    downloadUpdate: async () => {
        // Shown as started at once, so a second press while the request is
        // in flight finds a download running instead of sending another.
        const prev = get().updateStatus;
        if (prev?.install) set({ updateStatus: { ...prev, install: { ...prev.install, phase: 'downloading', received: 0, total: 0, error: null } } });
        downloadPressesInFlight++; downloadPressesStarted++;
        let failed = false;
        try {
            set({ updateStatus: await api.downloadUpdate() });
        } catch (e: unknown) {
            failed = true;
            if (prev) set({ updateStatus: prev });
            get().addToast('error', i18n.t('Could not start the download'), messageOf(e));
        } finally {
            downloadPressesInFlight--;
        }
        // The press asked GitHub again before it failed, so what the server
        // knows now can differ from `prev` (a newer version, or none at all).
        if (failed) await get().refreshUpdates();
    },

    cancelUpdateDownload: async () => {
        try { set({ updateStatus: await api.cancelUpdateDownload() }); } catch { /* the next poll shows where it is */ }
    },

    dismissUpdateResult: async () => {
        const prev = get().updateStatus;
        if (prev?.install) set({ updateStatus: { ...prev, install: { ...prev.install, result: null } } });
        try { set({ updateStatus: await api.dismissUpdateResult() }); } catch { /* a failure is shown again next start; a success is gone by then */ }
    },

    loadSearchProviders: async () => {
        try {
            const { providers } = await api.getSearchProviders();
            set({ searchProviders: providers });
        } catch {
            // Providers are an enhancement, never a dependency: with none loaded
            // the outbound-search buttons simply don't render.
        }
    },

    setSearchProviderEnabled: async (id, enabled) => {
        // Optimistic: this is a checkbox, and a round trip before the tick moves
        // reads as a broken control.
        set({ searchProviders: get().searchProviders.map(p => (p.id === id ? { ...p, enabled } : p)) });
        try {
            await api.setSearchProviderEnabled(id, enabled);
        } catch (e: any) {
            set({ searchProviders: get().searchProviders.map(p => (p.id === id ? { ...p, enabled: !enabled } : p)) });
            get().addToast('error', i18n.t('Could not change that search provider'), e.message);
        }
    },

    addSearchProvider: async (manifest) => {
        try {
            const provider = await api.addSearchProvider(manifest);
            await get().loadSearchProviders();
            get().addToast('success', i18n.t('Added "{{label}}"', { label: provider.label }));
            return true;
        } catch (e: any) {
            get().addToast('error', i18n.t('Search provider rejected'), e.message);
            return false;
        }
    },

    removeSearchProvider: async (id) => {
        try {
            await api.removeSearchProvider(id);
            // It is gone whether or not the list below can be read.
            set({ searchProviders: get().searchProviders.filter(p => p.id !== id) });
            await get().loadSearchProviders();
            return true;
        } catch (e: any) {
            get().addToast('error', i18n.t('Could not remove that search provider'), e.message);
            return false;
        }
    },

    loadProjects: async ({ silent = false } = {}) => {
        set({ loading: true });
        const request = api.getProjects();
        projectsRequest = request;
        try {
            const projects = await request;
            // A list asked for before another one is older than it: drawn last,
            // it would put back a row a write had already changed (a recall
            // target set on the answer to its save). The newer load draws its
            // own; this caller waits for it, so it still reads a list at least
            // as new as the one it asked for.
            if (projectsRequest !== request) {
                await newerProjects(request);
                return;
            }
            // This device knows only the courses it keeps. The others this page has been told of are still there.
            const here = fromDevice(projects) ? new Map(projects.map(p => [p.id, sameSource(projects, p)])) : null;
            if (!here) { noteLibrary(projects); coursesListed(projects); }
            // The computer does not count the answers that still wait; the rows shown from this device do, so their counts stay until those are sent.
            const shown = !here && answersToSend() ? new Map(get().projects.filter(fromDevice).map(p => [p.id, p])) : null;
            fromHere.courses = !!here && (fromHere.courses || !get().projectsLoaded);
            set(state => ({
                projects: here ? [...state.projects.map(p => here.get(p.id) ?? p), ...projects.filter(p => !state.projects.some(q => q.id === p.id))]
                    : shown ? projects.map(p => countedAs(shown.get(p.id), p)) : projects,
                projectsLoaded: true, projectsLoadError: null, loading: false,
            }));
            const currentId = get().currentProjectId;
            if (currentId) {
                const current = shown?.get(currentId) ?? projects.find(p => p.id === currentId);
                if (current && current.due_flashcard_count !== undefined) {
                    set({ dueFlashcardCount: current.due_flashcard_count });
                }
            }
        } catch (e: any) {
            set({ loading: false });
            // As above: a newer load owns the list, and this caller waits for it.
            if (projectsRequest !== request) {
                await newerProjects(request);
                return;
            }
            set({ projectsLoadError: e ?? new Error('') });
            // A backgrounded phone (PWA switched away, screen off) drops in-flight
            // fetches; the 3s poll then piles up failures that all surface at once
            // on resume. Nothing is wrong and nothing is actionable — the next tick
            // refetches — so background callers stay quiet. Only a load the learner
            // actually triggered (app start, manual refresh) reports.
            // A newer load (one started while this one's probe was out) owns
            // the list and says its own failure.
            if (silent || await lostWithServer(e) || projectsRequest !== request) return;
            // Before any list has come, the Projects page says it in its body
            // (`LoadFailed`), so a toast there would say it twice.
            if (!get().projectsLoaded && get().view === 'projects') return;
            get().addToast('error', i18n.t("Couldn't load your courses"), e.message);
        } finally {
            if (projectsRequest === request) projectsRequest = null;
        }
    },

    setNavigate: (fn) => set({ _navigate: fn }),

    // Navigation actions below are thin wrappers over the router: they change the
    // URL, and `applyRoute` (driven by `useRouterStoreSync`) reconciles the store.
    // This keeps the URL authoritative — back/forward, deep links and refresh all
    // "just work" — while every existing call-site keeps the same signature.
    openProject: async (id) => {
        const nav = get()._navigate;
        if (nav) nav(`/project/${id}`);
        else { set({ view: 'workspace' }); await get().loadProjectData(id); }
    },

    closeProject: () => {
        // "Up" from a workspace is the project list, not the Today hub.
        const nav = get()._navigate;
        if (nav) nav('/projects');
        else set({
            currentProjectId: null, view: 'projects', nodes: [], tree: [],
            selectedNodeId: null, focusedNodeId: null, resources: [], paceData: null,
            workspaceView: 'dashboard', dashboardData: null, dashboardLoading: false, dueFlashcardCount: 0,
        });
    },

    openProjectNode: (projectId, nodeId) => {
        // Cross-project deep link (the atlas, a bridge, the assistant).
        // applyRoute → loadProjectData → revealNode handles the cold load.
        const nav = get()._navigate;
        if (nav) nav(`/project/${projectId}/tree/${nodeId}`);
    },

    studyNode: (projectId, nodeId) => {
        const nav = get()._navigate;
        if (nav) nav(`/project/${projectId}/study/${nodeId}`);
    },

    studyProject: (projectId) => {
        const nav = get()._navigate;
        if (nav) nav(`/project/${projectId}/study`);
    },

    practiseWeakest: (projectId, section) => {
        const scope: FeedScope = { kind: 'practice', id: projectId, section };
        // Pressed on the practice page itself: the address may not change, so
        // the next round is asked for here. Pressed elsewhere, Settings say, a
        // finished round makes way and the page asks for its own.
        const onPage = get().view === 'workspace' && get().workspaceView === 'practice';
        if ((onPage || get().feedScope?.kind === 'practice') && !midPractice(get(), scope)) {
            set({ feedScope: null, feedCards: [], feedWeakest: null });
            if (onPage) void get().loadFeed(scope);
        }
        const nav = get()._navigate;
        if (nav) nav(`/project/${projectId}/practice${section == null ? '' : `/${section}`}`);
    },

    loadFeed: async (scope = null) => {
        const seq = ++feedSeq;
        const headerSeq = feedHeaderSeq;
        const retrySeq = lessonRetrySeq;
        // Another topic's lesson state is not this one's: kept until the load
        // lands, the new topic's header sat over it and its Try again asked
        // for the topic the learner had left.
        const sameScope = scopeKey(get().feedScope) === scopeKey(scope);
        // Practice and lessons never stand in for each other: a load that failed
        // would leave the one under the other's name.
        if (!sameScope && [scope?.kind, get().feedScope?.kind].includes('practice')) set({ feedCards: [], feedWeakest: null });
        set(sameScope
            ? { feedLoading: true, feedLoadError: null, feedScope: scope }
            : { feedLoading: true, feedLoadError: null, feedScope: scope, feedLessonWrite: null, feedLessonWrites: {}, feedCourseNext: {}, feedTopicCards: null, feedReplacedKeys: [] });
        feedPractice = null;
        moreAsked = false;
        const before = heldNow();
        const missedBefore = missedSeq;
        try {
            const res = await api.getFeed(undefined, 15, scope);
            const held = await before;
            const here = answeredHere(res, held);
            // A slower load — for another scope, or an older load of this one —
            // must not land on the stream that replaced it.
            if (seq !== feedSeq) return;
            fromHere.feed = fromDevice(res);
            set({
                feedCards: here.cards,
                feedHeader: headerAfter(headerSeq, get().feedHeader, res.header),
                feedTransfers: res.transfers || {},
                feedPlacements: res.placements || {},
                feedLessonWrite: sameScope
                    ? pulledLessonWrite(res.lessonWrite, get().feedLessonWrite, retrySeq !== lessonRetrySeq)
                    : res.lessonWrite ?? null,
                feedLessonWrites: pulledLessonWrites(res.lessonWrites, sameScope ? get().feedLessonWrites : {}, sameScope && retrySeq !== lessonRetrySeq),
                feedCourseNext: pulledLessonWrites(res.courseNext, sameScope ? get().feedCourseNext : {}, sameScope && retrySeq !== lessonRetrySeq),
                feedReplacedKeys: [],
                feedTopicCards: missedSince(res.topicCards, missedBefore, held.answers),
                feedWeakest: res.weakest ?? null,
                feedExhausted: res.exhausted,
                // A card answered while the computer was gone is done on this
                // device: the server does not know it yet, so it served it again.
                feedDone: here.done,
                feedAnswers: here.answers,
                feedFocusItemId: null,
                feedLoading: false,
            });
        } catch (e: any) {
            if (seq !== feedSeq) return;
            set({ feedLoading: false, feedLoadError: e?.data?.authRequired ? null : e ?? new Error('') });
            // A locked app answers the boot's feed request with 401: the lock
            // screen is already the message, and the feed loads once it opens.
            // Toasting it would show "Failed to load your feed" on the first
            // screen after a phone is connected by its code, which unlocks in a second.
            // The probe can take seconds: a newer load started meanwhile owns the stream.
            if (e?.data?.authRequired || await lostWithServer(e) || seq !== feedSeq) return;
            // With no cards the page says it, with its reason and Try again
            // (`LoadFailed`); a toast as well said it twice.
            if (get().feedCards.length === 0) return;
            get().addToast('error', i18n.t("Couldn't load your lessons"), e.message);
        }
    },

    extendFeed: async () => {
        if (get().feedLoading || get().feedExhausted) return;
        set({ feedLoading: true });
        const seq = feedSeq;
        const headerSeq = feedHeaderSeq;
        const retrySeq = lessonRetrySeq;
        try {
            const exclude = heldKeys(get().feedCards, get().feedReplacedKeys);
            const before = heldNow();
            const missedBefore = missedSeq;
            const res = await api.getFeed(exclude, 15, get().feedScope, heldCourses(get().feedCards), feedPractice);
            const held = await before;
            const here = answeredHere(res, held);
            // A page for the stream the learner has left is not a page of this
            // one; the load that replaced it owns the spinner now.
            if (seq !== feedSeq) return;
            fromHere.feed ||= fromDevice(res);
            // Deduped by key; cards already on screen are never reordered or
            // replaced. Appended, except a topic's CHECKPOINT, which goes
            // straight after its topic's last card (`placeCheckpoints`, as in
            // `pullFeedUpdates`): a topic taught through its Overview gets its
            // checkpoint only once the Overview is held, so it comes a page
            // later, and appended it would reopen its course at the bottom.
            const seen = new Set(exclude);
            const fresh = here.cards.filter(c => !seen.has(c.key));
            set(state => {
                const writes = pulledLessonWrites(res.lessonWrites, state.feedLessonWrites, retrySeq !== lessonRetrySeq);
                return {
                    ...mergeFeedPage(state, fresh, writes),
                    feedDone: { ...state.feedDone, ...here.done },
                    feedAnswers: { ...state.feedAnswers, ...here.answers },
                    feedHeader: headerAfter(headerSeq, state.feedHeader, res.header),
                    // Merged, not replaced: a later page carries head starts only
                    // for the topics IT holds, and dropping the earlier ones would
                    // blank the banner on chapters still on screen.
                    feedTransfers: { ...state.feedTransfers, ...(res.transfers || {}) },
                    feedPlacements: { ...state.feedPlacements, ...(res.placements || {}) },
                    feedLessonWrite: pulledLessonWrite(res.lessonWrite, state.feedLessonWrite, retrySeq !== lessonRetrySeq),
                    feedLessonWrites: writes,
                    feedCourseNext: pulledLessonWrites(res.courseNext, state.feedCourseNext, retrySeq !== lessonRetrySeq),
                    feedTopicCards: missedSince(res.topicCards, missedBefore, held.answers),
                    feedWeakest: res.weakest ?? null,
                    feedExhausted: res.exhausted,
                    feedLoading: false,
                };
            });
        } catch (e: any) {
            if (seq !== feedSeq) return;
            set({ feedLoading: false });
            if (await lostWithServer(e) || seq !== feedSeq) return;
            get().addToast('error', i18n.t("Couldn't load more cards"), e.message);
        }
    },

    continueFeed: async () => {
        // The cards down to the end of the reader's screen stay as they are.
        // What comes below them is the computer's, and nothing is taken away
        // before it is there. Two are the computer's then wherever they are.
        // What this device said of itself goes, or makes room for what the
        // computer says there. And the card under a finished topic's lesson is
        // the computer's, in its place: what it offers is done there. It goes
        // if the topic is not finished on the computer, and stays while that
        // has not got the check that finished it.
        const isAway = (c: FeedCard) => c.kind === 'notice' && !!c.away;
        const checksOut = new Set(waitingAnswers().flatMap(a => (a.kind === 'check' ? [a.body.nodeId] : [])));
        const awayCard = (c: FeedCard) => c.kind === 'revisit' && !!c.needsComputer && !checksOut.has(c.nodeId);
        const heldOf = (cards: FeedCard[]) => heldKeys(cards.filter(c => !awayCard(c)), get().feedReplacedKeys);
        const kept = (cards: FeedCard[], atLeast = 0) => {
            // A practice round is one set, and its score counts every answer in it.
            if (get().feedScope?.kind === 'practice') return cards;
            const front = readFeedFront();
            const at = front === null ? -1 : cards.findIndex(c => c.key === front);
            return at < 0 ? cards : cards.slice(0, Math.max(at, atLeast));
        };
        set({ feedLoading: true });
        const seq = feedSeq;
        const headerSeq = feedHeaderSeq;
        const retrySeq = lessonRetrySeq;
        try {
            const cards = kept(get().feedCards);
            const before = heldNow();
            const missedBefore = missedSeq;
            const res = await api.getFeed(heldOf(cards.filter(c => !isAway(c))), 15, get().feedScope, heldCourses(cards), feedPractice);
            const held = await before;
            const here = answeredHere(res, held);
            if (seq !== feedSeq) return;
            // Gone again, and this device has answered.
            if (fromDevice(res)) { set({ feedLoading: false }); return; }
            fromHere.feed = false;
            set(state => {
                // By now the reader may be further down, or further up: an
                // answer above says that it is saved and pushes the rest down.
                // What was named as held is not in the page and stays.
                const named = new Set(cards.map(c => c.key));
                const stay = kept(state.feedCards, state.feedCards.reduce((n, c, i) => (named.has(c.key) ? i + 1 : n), 0));
                const seen = new Set(heldOf(stay));
                const writes = pulledLessonWrites(res.lessonWrites, state.feedLessonWrites, retrySeq !== lessonRetrySeq);
                const page = mergeFeedPage({ ...state, feedCards: stay }, here.cards.filter(c => !seen.has(c.key)), writes);
                const said = new Map(here.cards.map(c => [c.key, c]));
                return {
                    ...page,
                    feedCards: page.feedCards.flatMap(c => (isAway(c) ? said.get(c.key) ?? [] : awayCard(c) ? [] : [c])),
                    feedDone: { ...state.feedDone, ...here.done },
                    feedAnswers: { ...state.feedAnswers, ...here.answers },
                    feedHeader: headerAfter(headerSeq, state.feedHeader, res.header),
                    feedTransfers: { ...state.feedTransfers, ...(res.transfers || {}) },
                    feedPlacements: { ...state.feedPlacements, ...(res.placements || {}) },
                    feedLessonWrite: pulledLessonWrite(res.lessonWrite, state.feedLessonWrite, retrySeq !== lessonRetrySeq),
                    feedLessonWrites: writes,
                    feedCourseNext: pulledLessonWrites(res.courseNext, state.feedCourseNext, retrySeq !== lessonRetrySeq),
                    feedTopicCards: missedSince(res.topicCards, missedBefore, held.answers),
                    feedWeakest: res.weakest ?? null,
                    feedExhausted: res.exhausted,
                    feedLoading: false,
                    feedLoadError: null,
                };
            });
        } catch {
            // The cards are all still there, and the next return asks again.
            if (seq === feedSeq) set({ feedLoading: false });
        }
    },

    pullFeedUpdates: async ({ force = false } = {}) => {
        // Background generation (server/feedGen.js) writes lessons into
        // feed_items while the learner is sitting on the page. Without this they
        // only surface on a full reload — the dead end you hit after burning
        // through the feed while the AI was unavailable: generation resumes, new
        // lessons exist, and the page keeps showing "that's everything".
        //
        // Unlike extendFeed this deliberately ignores `feedExhausted`: exhausted
        // was true a moment ago, and the entire point is that it no longer is.
        // Failures are silent — this is a background poll, not a user action.
        // Throttled, never dropped: a signal inside the window, or while a page
        // composed before it is in flight, pulls once at the window's end.
        if (!admitFeedPull({ busy: get().feedLoading, force }, () => void get().pullFeedUpdates({ force }))) return;

        set({ feedLoading: true });
        const seq = feedSeq;
        const headerSeq = feedHeaderSeq;
        const retrySeq = lessonRetrySeq;
        try {
            const exclude = heldKeys(get().feedCards, get().feedReplacedKeys);
            // `updates: true`: new teaching of the courses on screen, never the
            // next page of flashcards. Each pull used to bring fifteen more
            // cards, so a minute of the writer's signals loaded the day's cards
            // nobody had scrolled to, and the next lesson went under them all.
            // Cards still come as the reader scrolls (`extendFeed`).
            const before = heldNow();
            const missedBefore = missedSeq;
            const res = await api.getFeed(exclude, 15, get().feedScope, heldCourses(get().feedCards), feedPractice, { updates: true });
            const held = await before;
            const here = answeredHere(res, held);
            if (seq !== feedSeq) return;
            moreAsked = false;
            fromHere.feed ||= fromDevice(res);
            const seen = new Set(exclude);
            const fresh = here.cards.filter(c => !seen.has(c.key));
            set(state => {
                // Cards already on screen never move under the reader, same
                // contract as extendFeed. Two exceptions keep a chapter's end
                // its END: a topic's CHECKPOINT goes straight after that
                // topic's last card (appended, it sat below the next topics the
                // learner had moved on to), and on a topic's own page a lesson
                // written after its checkpoint arrived goes in before that
                // checkpoint (`placeCheckpoints`). A lesson the page was waiting
                // on goes where its slot was drawn, and on a stream new teaching
                // then goes ahead of the reader (`mergeFeedPage`).
                const writes = pulledLessonWrites(res.lessonWrites, state.feedLessonWrites, retrySeq !== lessonRetrySeq);
                return {
                    ...mergeFeedPage(state, fresh, writes),
                    feedDone: { ...state.feedDone, ...here.done },
                    feedAnswers: { ...state.feedAnswers, ...here.answers },
                    feedHeader: headerAfter(headerSeq, state.feedHeader, res.header),
                    feedTransfers: { ...state.feedTransfers, ...(res.transfers || {}) },
                    feedPlacements: { ...state.feedPlacements, ...(res.placements || {}) },
                    feedLessonWrite: pulledLessonWrite(res.lessonWrite, state.feedLessonWrite, retrySeq !== lessonRetrySeq),
                    feedLessonWrites: writes,
                    feedCourseNext: pulledLessonWrites(res.courseNext, state.feedCourseNext, retrySeq !== lessonRetrySeq),
                    feedTopicCards: missedSince(res.topicCards, missedBefore, held.answers),
                    feedWeakest: res.weakest ?? null,
                    feedExhausted: res.exhausted,
                    feedLoading: false,
                    // The page came after all: a failure said earlier is over.
                    feedLoadError: null,
                };
            });
        } catch (e) {
            if (seq !== feedSeq) return;
            set({ feedLoading: false });
            // Pressed, so its failure is said, and the next press asks for the same round.
            if (moreAsked && feedPractice) {
                moreAsked = false;
                feedPractice = { ...feedPractice, rounds: feedPractice.rounds - 1 };
                get().addToast('error', i18n.t("Couldn't load these questions"), messageOf(e));
            }
        }
    },

    retryLessonWrite: async () => {
        const write = get().feedLessonWrite;
        if (write?.state !== 'failed') return;
        lessonRetrySeq++;
        try {
            const res = await api.retryLessonWrite(write.nodeId);
            lessonRetrySeq++;
            // The page shows "Writing the lesson" at once; the burst's task
            // signal pulls the lesson when it lands. Ignored when the page has
            // moved to another topic meanwhile.
            if (get().feedLessonWrite?.nodeId !== write.nodeId) return;
            set({ feedLessonWrite: res.lessonWrite });
            if (!res.lessonWrite) void get().pullFeedUpdates({ force: true });
        } catch (e) {
            get().addToast('error', i18n.t("Couldn't start the lesson again."), messageOf(e));
        }
    },

    practiseTopic: (nodeId) => {
        feedPractice = { nodeId, rounds: (feedPractice?.nodeId === nodeId ? feedPractice.rounds : 0) + 1 };
        void get().pullFeedUpdates({ force: true });
    },

    practiseMore: () => {
        // The page came with its first round.
        if (moreAsked) return;
        moreAsked = true;
        feedPractice = { nodeId: null, rounds: (feedPractice?.rounds ?? 1) + 1 };
        void get().pullFeedUpdates({ force: true });
    },

    writeTopicLesson: async (nodeId) => {
        const seq = feedSeq;
        try {
            const res = await api.writeClosedLesson(nodeId);
            if (seq !== feedSeq) return;
            // A topic with no lesson kept shows "Writing the lesson" at once,
            // as its first lesson does; a new version is drawn on the card
            // under the old one, which the next page brings.
            if (res.lessonWrite) set({ feedLessonWrite: res.lessonWrite });
            void get().pullFeedUpdates({ force: true });
        } catch (e) {
            get().addToast('error', i18n.t("Couldn't start writing the lesson."), messageOf(e));
        }
    },

    retryStreamLessonWrite: async (nodeId) => {
        if (get().feedLessonWrites[nodeId]?.state !== 'failed') return;
        lessonRetrySeq++;
        const seq = feedSeq;
        try {
            const res = await api.retryLessonWrite(nodeId);
            lessonRetrySeq++;
            // As on a topic's page: "Writing the lesson" at once, the lesson
            // pulled when it lands; ignored once the page left this stream.
            if (seq !== feedSeq) return;
            set(state => {
                const { [nodeId]: _, ...rest } = state.feedLessonWrites;
                return { feedLessonWrites: res.lessonWrite ? { ...rest, [nodeId]: res.lessonWrite } : rest };
            });
            if (!res.lessonWrite) void get().pullFeedUpdates({ force: true });
        } catch (e) {
            get().addToast('error', i18n.t("Couldn't start the lesson again."), messageOf(e));
        }
    },

    retryCourseNext: async (projectId) => {
        const next = get().feedCourseNext[projectId];
        if (next?.state !== 'failed') return;
        lessonRetrySeq++;
        const seq = feedSeq;
        try {
            await api.retryLessonWrite(next.nodeId);
            lessonRetrySeq++;
            // The marker says "Writing your next lesson" at once, the same
            // part named; the part is pulled when it lands, and each page
            // after says the writer's word.
            if (seq !== feedSeq) return;
            set(state => ({
                feedCourseNext: { ...state.feedCourseNext, [projectId]: { nodeId: next.nodeId, title: next.title, state: 'writing', part: next.part } },
            }));
            void get().pullFeedUpdates({ force: true });
        } catch (e) {
            get().addToast('error', i18n.t("Couldn't start the lesson again."), messageOf(e));
        }
    },

    repairFeedVisual: (key, originalCode, repairedCode) => {
        const card = get().feedCards.find(c => c.key === key);
        if (!card) return;
        // Shape-agnostic on purpose: a lesson keeps its spec in `markdown`, a
        // question in its stem, a practice card in its brief. Identity tells us
        // whether anything actually matched.
        const patched = deepReplaceStrings(card, originalCode, repairedCode);
        if (patched === card) return;
        set(state => ({
            feedCards: state.feedCards.map(c => (c.key === key ? patched : c)),
        }));
        // Degraded cards (built from the node's own notes) have no row to write to.
        // Best-effort: the on-screen render is already fixed either way.
        const feedItemId = 'feedItemId' in card ? card.feedItemId : null;
        if (feedItemId) api.repairFeedVisual(feedItemId, originalCode, repairedCode).catch(() => { });
    },

    rateLesson: async (lessonId, rating) => {
        const show = (to: LessonRating | null) => set(state => ({
            feedCards: state.feedCards.map(c => (c.kind === 'lesson' && c.lessonId === lessonId ? { ...c, rating: to } : c)),
        }));
        const card = get().feedCards.find(c => c.kind === 'lesson' && c.lessonId === lessonId);
        let stored = (card?.kind === 'lesson' && card.rating) || null;
        const sending = ratingsWanted.has(lessonId);
        ratingsWanted.set(lessonId, rating);
        show(rating);
        // One request at a time per text: two quick taps sent side by side
        // could land the wrong way round. The one running sends the last tap.
        if (sending) return;
        try {
            while (stored !== ratingsWanted.get(lessonId)) {
                const wanted = ratingsWanted.get(lessonId) ?? null;
                await api.rateLesson(lessonId, wanted);
                stored = wanted;
            }
            // A page of the stream loaded meanwhile may have come without it.
            show(stored);
        } catch (e) {
            show(stored);
            // 404: the text is gone, or its topic was deleted (and may be restored).
            get().addToast('error', (e as { status?: number }).status === 404
                ? i18n.t("This part is no longer in the course, so it can't be rated.")
                : i18n.t("Your rating was not saved. Try again."));
        } finally {
            ratingsWanted.delete(lessonId);
        }
    },

    settlePreQuestions: (key) => set(state => ({
        feedCards: state.feedCards.map(c => (c.key === key && c.kind === 'lesson' && c.preQuestions
            ? { ...c, preQuestions: undefined }
            : c)),
    })),

    keepUnread: (key, unread) => set(state => ({
        feedCards: state.feedCards.map(c => (c.key === key && c.kind === 'practice' ? { ...c, unread } : c)),
    })),

    consumeFeedCard: async (key, payload, shown) => {
        // Optimistic: collapse the card immediately; the server call settles stats.
        // What a question showed goes with it, or a round's score would lag its last answer.
        set(state => ({
            feedDone: { ...state.feedDone, [key]: true },
            ...(payload.kind === 'question' && shown ? { feedAnswers: { ...state.feedAnswers, [key]: shown as GradedAnswer } } : {}),
        }));
        const attemptId = payload.attemptId ?? newAttemptId();
        try {
            await giveAnswer({
                kind: 'feed', method: 'POST', path: '/feed/consume', id: attemptId, subject: `feed:${key}`,
                body: { key, ...payload, attemptId }, node: topicName(payload.nodeId) ?? undefined, shown,
            });
            return true;
        } catch (e: unknown) {
            // The server refused it: the card opens again, so the learner can
            // answer again or send the same once more.
            get().unmarkFeedCardDone(key);
            get().addToast('error', i18n.t("Your progress wasn't saved"), messageOf(e));
            return false;
        }
    },

    setFeedFocusItem: (feedItemId) => {
        // Fires on scroll, so guard the no-op: a set() with an unchanged value
        // still notifies every subscriber.
        if (get().feedFocusItemId !== feedItemId) set({ feedFocusItemId: feedItemId });
    },

    markFeedCardDone: (key) => {
        set(state => ({ feedDone: { ...state.feedDone, [key]: true } }));
    },

    reopenFeedTopic: (nodeId) => {
        const skipped = get().feedCards.some(c => c.kind === 'checkpoint' && c.nodeId === nodeId && c.nodeStatus === 'skipped');
        computerSaid(nodeId, { nodeStatus: skipped ? 'skipped' : 'in_progress', eligible: false });
        for (const c of get().feedCards) if (c.kind === 'checkpoint' && c.nodeId === nodeId) get().unmarkFeedCardDone(c.key);
        // A new card, also when it said nothing of this itself: what a card has heard is kept with it (`CheckpointCard`).
        set(state => ({
            feedCards: state.feedCards.map(c => (c.kind === 'checkpoint' && c.nodeId === nodeId
                ? { ...c, eligible: false, nodeStatus: c.nodeStatus === 'completed' ? 'in_progress' : c.nodeStatus } : c)),
        }));
        // The card asks the computer for its facts again.
        get().noteAnswerSaved(nodeId);
    },

    unmarkFeedCardDone: (key) => {
        if (!get().feedDone[key]) return;
        set(state => {
            const feedDone = { ...state.feedDone };
            delete feedDone[key];
            return { feedDone };
        });
    },

    /**
     * A card rated Again in the feed comes back in the feed.
     *
     * Without this the ladder was half-built: the rating scheduled the card ten
     * minutes out, correctly, and the stream then never showed it — the learner
     * met it again on the next feed load, whenever that happened to be. Anki
     * treats learning cards as their own time-ordered queue that is served
     * before anything else; a stream cannot do "before", but it can do "later in
     * this scroll", which is the same promise kept in the shape this surface has.
     *
     * **Appended, not inserted.** The feed's standing contract is that cards
     * already rendered never move (`extendFeed`, `pullFeedUpdates`): splicing a
     * card in above the reader's position would shift everything below it and
     * take the scroll with it. Appending puts the repetition after whatever is
     * loaded — which is what the reader reaches next — and `extendFeed` then
     * appends the next server page after THAT, so the gap grows naturally rather
     * than being a number somebody picked.
     *
     * A fresh `key` (never the server's) is what makes it a new card to React,
     * so it mounts unflipped and unanswered instead of inheriting the done state
     * of the copy above it. The row travels with it, so the next rating is
     * computed from the state the ladder actually left the card in.
     *
     * On Today it goes at the end of its own course's block, not after the
     * next course's cards (`courseBlocks.ts`): still below the reader, so
     * nothing above them moves. A course's page is one block, so there it is
     * the end of the stream, as before.
     */
    requeueFeedCard: (key, card, dueAt) => {
        set(state => {
            const at = state.feedCards.findIndex(c => c.key === key);
            const original = state.feedCards[at];
            if (!original || original.kind !== 'flashcard') return {};
            // Count from the ORIGINAL key, so a card that goes round three times
            // gets three distinct keys rather than colliding on the second.
            const round = state.feedCards.filter(
                c => c.kind === 'flashcard' && c.card.id === card.id
            ).length;
            const end = blockEnd(state.feedCards, at);
            const again = {
                ...original,
                key: `${key}-again${round}`,
                card,
                isNew: false,
                requeuedAt: dueAt,
            };
            return {
                feedCards: [...state.feedCards.slice(0, end), again, ...state.feedCards.slice(end)],
            };
        });
    },

    dropRequeuedFeedCards: (key) => {
        // Only the copy THIS rating put there, and only while it is unrated: a
        // rating given on a copy stands, and so does what that one put further
        // down (`…-again1-again2`).
        const prefix = `${key}-again`;
        set((state) => {
            const left = state.feedCards.filter(c => !(c.key.startsWith(prefix) && /^\d+$/.test(c.key.slice(prefix.length)) && !state.feedDone[c.key]));
            return left.length < state.feedCards.length ? { feedCards: left } : {};
        });
    },

    feedCardRated: (key, name, rating) => {
        const card = get().feedCards.find(c => c.key === key);
        const isNew = card?.kind === 'flashcard' && card.isNew;
        const again = card?.kind === 'flashcard' && rating === 'again' ? { id: card.card.id, node_id: card.card.node_id } : undefined;
        // Not where the card was on the list before: Undo must not take an earlier Again off it.
        const listed = !!again && !get().feedTopicCards?.missed.includes(again.id);
        const rated = { key, isNew, day: get().feedHeader?.date, again, listed };
        if (again && listed) noteMissed(again, true, name);
        ratedInFeed.set(name, rated);
        countFeedRating(1, rated);
    },

    feedRatingGone: (name) => {
        const rated = ratedInFeed.get(name);
        if (!rated) return;
        ratedInFeed.delete(name);
        get().dropRequeuedFeedCards(rated.key);
        countFeedRating(-1, rated);
        if (rated.again && rated.listed) {
            // Another Again of the card that day keeps it there, and takes it off when it goes too.
            const other = [...ratedInFeed].find(([, r]) => r.again?.id === rated.again!.id && r.day === rated.day);
            if (other) other[1].listed = true;
            noteMissed(rated.again, !!other, other?.[0] ?? name);
        }
        get().unmarkFeedCardDone(rated.key);
    },

    updateFeedStats: (stats) => {
        set(state => state.feedHeader
            ? { feedHeader: { ...state.feedHeader, stats } }
            : {});
    },

    selectNode: async (id) => {
        const nav = get()._navigate;
        const pid = get().currentProjectId;
        if (nav && pid) {
            const view = get().workspaceView || 'tree';
            nav(`/project/${pid}/${view}${id != null ? `/${id}` : ''}`);
            return;
        }
        // Fallback (router not yet wired): select directly.
        if (id != null) get().revealNode(id);
        set({ selectedNodeId: id, focusedNodeId: id, resources: [] });
        if (id) await get().loadResources(id);
    },

    loadProjectData: async (id) => {
        const seq = ++projectLoadSeq;
        // Another project's tree goes as the id changes. Left in place, a
        // second route to this project (A loading → Settings → A again) found
        // "a project loaded" and selected its topic in the OLD tree, and then
        // this load painted over that selection with nobody left to redo it.
        // The study hub goes with it, and is marked as coming: the dashboard's first
        // render lands before its effect asks for it, and without the mark it read
        // "nothing loading, nothing loaded" as an empty page for a frame.
        set(get().currentProjectId === id
            ? { loading: true }
            : { loading: true, currentProjectId: id, nodes: [], tree: [], dashboardData: null, dashboardLoading: true, paceData: null });
        // A newer load owns the tree and the spinner. Without the sequence an
        // older answer for the SAME project (A → B → A) painted over the newer
        // one and cleared the selection its route had just made.
        const superseded = () => {
            if (seq !== projectLoadSeq) return true;
            // A slow answer for a project the learner has already left must
            // not paint that project's tree under the one now open.
            if (get().currentProjectId !== id) { set({ loading: false }); return true; }
            return false;
        };
        try {
            const nodes = await api.getNodes(id);
            if (superseded()) return;
            fromHere.nodes = fromDevice(nodes);
            const tree = buildTree(nodes);
            // A big course opens where the learner is, a small one everywhere
            // (src/utils/defaultExpansion.ts); their own opens and closes win
            // while the rule still says what it said when they made them.
            const before = loadExpansionChoices();
            const { expanded, choices } = applyChoices(ruleExpansion(tree, todayStr()), before);
            openedForNow.clear();
            set({ nodes, tree, expanded, loading: false, selectedNodeId: null, focusedNodeId: null, resources: [] });
            if (choices !== before) saveExpansionChoices(choices);
            get().loadPaceData(id);
            // A background refresh: the hub on screen (often loaded a moment ago by
            // StudyDashboard's own effect) stays until the new one replaces it.
            // Clearing it here put the full-page spinner back over a page the
            // learner was already reading.
            get().loadDashboard(id);
            get().loadDueFlashcardCount(id);
        } catch (e: any) {
            if (superseded()) return;
            set({ loading: false });
            // The line under the header already says the computer is gone.
            if (await lostWithServer(e) || superseded()) return;
            get().addToast('error', i18n.t("Couldn't open this course"), e.message);
        }
    },

    revealNode: (id) => {
        // Expand a node's ancestors so tree/sidebar (which only render nodes whose
        // ancestors are expanded) can scroll it into view. For this visit only:
        // a search hit or a link is not the learner choosing to keep a branch
        // open, so the next visit asks the rule again.
        const path = getNodePath(get().tree, id);
        if (path.length > 1) {
            const expanded = { ...get().expanded };
            let changed = false;
            for (let i = 0; i < path.length - 1; i++) {
                if (expanded[path[i].id] !== true) { expanded[path[i].id] = true; changed = true; }
            }
            if (changed) set({ expanded });
        }
    },

    openForNow: (id, row = null) => {
        if (get().expanded[id] !== false) return;
        if (get().nodes.find(n => n.id === id)?.parent_id === null) openedForNow.set(id, row);
        set({ expanded: { ...get().expanded, [id]: true } });
    },

    applyRoute: async ({ view, projectId = null, workspaceView = 'dashboard', nodeId = null }) => {
        const route = ++routeSeq;
        // A pressed search result is for the page it leads to. Any other page
        // drops it, or it would open there on a later visit.
        const target = get().searchTarget;
        if (target && !(view === 'workspace' && (target.kind === 'document'
            ? projectId === target.projectId && workspaceView === 'vault' : workspaceView === 'tree' && nodeId === target.nodeId))) set({ searchTarget: null });
        // SETTINGS: render as an overlay; leave any loaded project intact so
        // returning to it is instant (no reload).
        if (view === 'settings') {
            if (get().view !== 'settings') set({ view: 'settings' });
            return;
        }
        // GLOBAL VIEWS (Today hub, projects grid, atlas, screen teacher): clear any open project.
        if (view === 'today' || view === 'projects' || view === 'atlas' || view === 'teacher' || view === 'review') {
            const s = get();
            if (s.view !== view || s.currentProjectId !== null) {
                set({
                    view, currentProjectId: null, nodes: [], tree: [],
                    selectedNodeId: null, focusedNodeId: null, resources: [], paceData: null,
                    workspaceView: 'dashboard', dashboardData: null, dashboardLoading: false, dueFlashcardCount: 0,
                });
            }
            // Refresh the feed on every entry to the home page (non-blocking;
            // FeedView renders the cached stream first). Skip when a stream is
            // already on screen — re-entering must not reset reading position.
            // A stream scoped to one topic (the study page) is not the home
            // feed, so coming home from it always reloads.
            if (view === 'today' && (get().feedCards.length === 0 || get().feedScope !== null)) void get().loadFeed(null);
            if (get().studyNodeId !== null) set({ studyNodeId: null });
            return;
        }
        // WORKSPACE
        if (projectId == null || Number.isNaN(projectId)) { get()._navigate?.('/'); return; }
        const wsView = VALID_WORKSPACE_VIEWS.has(workspaceView) ? workspaceView : 'dashboard';
        const node = nodeId != null && nodeId > 0 ? nodeId : null;
        // A round left in the middle is still there on the way back. A finished
        // one is not: the weakest topics may be others by now.
        if (wsView === 'practice' && get().workspaceView !== 'practice' && get().feedScope?.kind === 'practice'
            && !midPractice(get(), { kind: 'practice', id: projectId, section: node })) {
            set({ feedScope: null, feedCards: [], feedWeakest: null });
        }
        // Switch the shell to workspace up front so the header updates immediately,
        // even while a cold deep-link is still loading its data below.
        if (get().view !== 'workspace' || get().workspaceView !== wsView) {
            set({ view: 'workspace', workspaceView: wsView });
        }
        // Load when entering a different project (or when nothing is loaded, e.g. a
        // deep-link / refresh straight into a workspace URL).
        if (get().currentProjectId !== projectId || get().nodes.length === 0) {
            await get().loadProjectData(projectId);
            // Another route was applied while this project loaded: the topic,
            // the resources and the study scope below are that route's to set.
            if (route !== routeSeq) return;
        }
        // STUDY: the feed scoped to the URL. With a `:nodeId` it teaches that
        // topic or section; WITHOUT one it teaches the whole course, by the
        // same urgency rules the home feed uses — which is what makes a course
        // something you can sit down and learn rather than a list of topics to
        // open one at a time. The node (when there is one) is the page, not a
        // selection: the detail panel stays closed, so on a phone the study
        // stream is not covered by the panel's full-screen overlay.
        // PRACTICE: the same page with questions from the course's weakest
        // topics; its node is the section they are under.
        if (wsView === 'study' || wsView === 'practice') {
            const scope: FeedScope = wsView === 'practice' ? { kind: 'practice', id: projectId, section: node }
                : node != null ? { kind: 'node', id: node }
                    : { kind: 'project', id: projectId };
            if (get().selectedNodeId !== null) set({ selectedNodeId: null, focusedNodeId: null, resources: [] });
            if (get().studyNodeId !== node) set({ studyNodeId: node });
            if (scopeKey(get().feedScope) !== scopeKey(scope)) void get().loadFeed(scope);
            return;
        }
        if (get().studyNodeId !== null) set({ studyNodeId: null });
        // Node selection is driven by the URL's optional :nodeId segment.
        if (nodeId == null || Number.isNaN(nodeId)) {
            if (get().selectedNodeId !== null) set({ selectedNodeId: null, focusedNodeId: null, resources: [] });
        } else if (get().selectedNodeId !== nodeId) {
            set({ selectedNodeId: nodeId, focusedNodeId: nodeId, resources: [] });
            get().revealNode(nodeId);
            try {
                await get().loadResources(nodeId);
            } catch { /* resource load is best-effort */ }
            // The link was deleted since the search, or the list did not load.
            const wanted = get().searchTarget;
            if (route === routeSeq && wanted?.kind === 'resource' && wanted.nodeId === nodeId && !get().resources.some(r => r.id === wanted.id)) set({ searchTarget: null });
        }
    },

    setFocusedNode: (id) => set({ focusedNodeId: id }),

    toggleExpanded: (id) => {
        // No entry means open (a topic added since the course loaded), as the
        // tree draws it.
        const open = get().expanded[id] === false;
        set({ expanded: { ...get().expanded, [id]: open } });
        rememberExpansion(get().tree, { [id]: open });
    },

    setExpanded: (id, value) => {
        set({ expanded: { ...get().expanded, [id]: value } });
        rememberExpansion(get().tree, { [id]: value });
    },

    expandAll: () => get().setAllExpanded(true),

    collapseAll: () => get().setAllExpanded(false),

    toggleAllExpanded: () => {
        const currentExpanded = get().expanded;
        get().setAllExpanded(!get().nodes.every(n => currentExpanded[n.id] !== false));
    },

    setAllExpanded: (open) => {
        const nodes = get().nodes;
        const expanded: Record<number, boolean> = {};
        nodes.forEach(n => { expanded[n.id] = open; });
        set({ expanded });
        // Only a branch's state is a choice: a topic with nothing under it has
        // nothing to open.
        const branches = new Set(nodes.map(n => n.parent_id).filter((p): p is number => p != null));
        rememberExpansion(get().tree, Object.fromEntries([...branches].map(id => [id, open])));
    },

    createProject: async (projectData) => {
        try {
            const project = await api.createProject(projectData);
            await get().loadProjects();
            get().addToast('success', i18n.t('Course "{{name}}" created', { name: project.name }));
            return project;
        } catch (e: any) {
            get().addToast('error', i18n.t("Your course wasn't created"), e.message);
            throw e;
        }
    },

    updateProject: async (id, updates) => {
        // Saved as it was opened.
        if (!Object.keys(updates).length) return true;
        const was = get().projects.find(p => p.id === id);
        try {
            const now = await api.updateProject(id, updates);
            showSaved(now, updates);
            await get().loadProjects();
            sayCourseChanged(was, now, updates);
            return true;
        } catch (e: any) {
            get().addToast('error', i18n.t("The course wasn't changed"), e.message);
            return false;
        }
    },

    deleteProject: async (id) => {
        try {
            await api.deleteProject(id);
            await get().loadProjects();
            get().addToast('success', i18n.t('Course deleted'));
        } catch (e: any) {
            get().addToast('error', i18n.t("The course wasn't deleted"), e.message);
            // A 404 means it was already gone: read the list again so its card
            // goes too. Quietly: the toast above already says it failed.
            await get().loadProjects({ silent: true });
        }
    },

    reorderProjects: async (projectIds) => {
        try {
            const projects = await api.reorderProjects(projectIds);
            set({ projects });
        } catch (e: any) {
            await get().loadProjects();
            get().addToast('error', i18n.t("The course wasn't moved"), e.message);
        }
    },

    createNode: async (nodeData) => {
        const projectId = get().currentProjectId;
        if (!projectId) return null;
        const toast = createdToast(nodeData);
        try {
            const created = await api.createNode({ ...nodeData, project_id: projectId });
            await reread(get().refreshNodes);
            get().addToast('success', i18n.t(toast));
            return created;
        } catch (e: any) {
            // Under a studied topic: offer to put the topic in a phase first.
            const topic = topicRefusal(e);
            if (topic && typeof nodeData.title === 'string') {
                set({ wrapAsk: { topic, add: nodeData.title.trim() } });
                return null;
            }
            get().addToast('error', i18n.t("\"{{title}}\" wasn't added", { title: nodeData.title ?? '' }), e.message);
            return null;
        }
    },

    askWrap: (topic) => set({ wrapAsk: { topic: { id: topic.id, title: topic.title, parent_id: topic.parent_id } } }),

    wrapTopic: async (title) => {
        const ask = get().wrapAsk;
        if (!ask) return false;
        const before = get().nodes;
        let wrapped: Awaited<ReturnType<typeof api.wrapNode>>;
        try {
            wrapped = await api.wrapNode(ask.topic.id, { title: title.trim(), add: ask.add, move: ask.move });
        } catch (e) {
            get().addToast('error', i18n.t("Your changes weren't saved"), failureText(e, '') || undefined);
            return false;
        }
        // Written: a refetch that fails now must not say the wrap failed.
        set({ wrapAsk: null });
        await reread(refreshCourse);
        get().addToast('success', ask.topic.parent_id == null ? i18n.t('Phase created') : i18n.t('Section created'));
        const moved = ask.move == null ? undefined : before.find(n => n.id === ask.move);
        if (moved && wrapped.removed?.[0]) offerUndoMove(moved, wrapped.removed[0], wrapped.container.id);
        return true;
    },

    closeWrapAsk: () => set({ wrapAsk: null }),

    updateNode: async (id, updates) => {
        try {
            await api.updateNode(id, updates);
            if (updates.status) computerSaid(id, { nodeStatus: updates.status });
            // Completed because it is proven, or because nothing asks for that: a course kept here cannot know.
            if (updates.status === 'completed' && !updates.override && coursesOpen()) {
                const at = Date.now();
                void api.getCheckpointFacts(id).then(f => { if (!fromDevice(f)) computerSaid(id, f, at); }).catch(() => { /* then it is as proven as it was */ });
            }
            rememberNodeText(id, updates);
            await reread(get().refreshNodes);
            const projectId = get().currentProjectId;
            if (projectId) {
                const project = get().projects.find(p => p.id === projectId);
                if (project?.deadline) {
                    get().loadPaceData(projectId);
                }
                get().loadDashboard(projectId);
            }
            if (updates.status === undefined || Object.keys(updates).length > 1) {
                get().addToast('success', i18n.t('Changes saved'));
            }
            // Closing a topic is the commonest way a project reaches its end.
            if (updates.status && projectId) get().checkProjectCompletion(projectId);
            return true;
        } catch (e: any) {
            const msg = e.message || '';
            if (e.data?.mastery_gate || msg.includes('mastery_gate')) {
                // Completion was intercepted by the mastery gate. Open the mastery
                // check modal; in advisory mode it also offers "mark done anyway".
                const node = get().nodes.find(n => n.id === id);
                if (node) get().openMasteryGate(id, node.title, e.data?.advisory ?? true);
                return false;
            } else {
                // The title already says it failed; the line under it is the
                // server's reason, or nothing.
                get().addToast('error', i18n.t("Your changes weren't saved"), failureText(e, '') || undefined);
                return false;
            }
        }
    },

    skipNode: async (id) => {
        // Mark a topic "skipped" — honestly closed without proving mastery.
        // Bypasses the gate entirely (handled server-side).
        try {
            await api.updateNode(id, { status: 'skipped' });
            computerSaid(id, { nodeStatus: 'skipped' });
            await reread(get().refreshNodes);
            const projectId = get().currentProjectId;
            if (projectId) {
                const project = get().projects.find(p => p.id === projectId);
                if (project?.deadline) get().loadPaceData(projectId);
                get().loadDashboard(projectId);
            }
            get().addToast('info', i18n.t('Marked as skipped'), i18n.t('Counted apart from the topics you completed.'));
            if (projectId) get().checkProjectCompletion(projectId);
            return true;
        } catch (e: any) {
            get().addToast('error', i18n.t("The topic wasn't skipped"), e.message);
            return false;
        }
    },

    deleteNode: async (id) => {
        const selectedId = get().selectedNodeId;
        const title = get().nodes.find(n => n.id === id)?.title ?? '';
        try {
            const { removed } = await api.deleteNode(id);
            // Drop the deleted node from the URL/selection if it was open.
            if (selectedId === id) get().selectNode(null);
            await reread(refreshCourse);
            if (!removed) {
                get().addToast('success', i18n.t('"{{title}}" deleted', { title }));
                return;
            }
            // The phase or section it was the last topic of went with it, as
            // one entry in Recently deleted: Undo brings both back from there.
            const undo = async () => {
                try {
                    await api.restoreDeleted('nodes', removed.id);
                } catch (e) {
                    get().addToast('error', i18n.t("Couldn't undo that"), failureText(e, '') || undefined);
                }
                await refreshCourse();
            };
            get().addToast('success', i18n.t('"{{title}}" and "{{container}}" deleted', { title, container: removed.title }), undefined, {
                label: i18n.t('Undo'),
                run: undo,
            });
        } catch (e: any) {
            get().addToast('error', i18n.t("\"{{title}}\" wasn't deleted", { title }), e.message);
        }
    },

    moveNode: async (id, parentId, position) => {
        const projectId = get().currentProjectId;
        if (!projectId) return;
        // The flash this drop asked for, read before the write is queued.
        const flash = dropFlashStart(`node:${id}`);
        const before = get().nodes;
        const moving = before.find(n => n.id === id);
        let refusedBy: EmptiedRow | null = null;
        let emptied: EmptiedRow | null = null;
        // The row lands where it was dropped NOW; the refetch afterwards only
        // brings the server's figures. Waiting for it first put the row back
        // in its old place for a round trip and then jumped it.
        await writeNodes()(
            nodesAfterMove(before, id, parentId, position),
            async () => {
                try {
                    const rows = await api.moveNode(id, parentId, position);
                    if (moving && moving.parent_id !== parentId) emptied = emptiedBy(before, rows, moving.parent_id);
                } catch (e) {
                    // Onto a studied topic: no failure to report. The refetch
                    // puts the row back, and the wrap dialog asks instead.
                    refusedBy = topicRefusal(e);
                    if (!refusedBy) throw e;
                    endDropFlashIf(`node:${id}`, flash);
                }
            },
            i18n.t("\"{{title}}\" wasn't moved", { title: moving?.title ?? '' }),
            // Refused, so it goes back: its flash would point where it never went.
            () => endDropFlashIf(`node:${id}`, flash),
        );
        if (refusedBy) set({ wrapAsk: { topic: refusedBy, move: id, moveTitle: moving?.title } });
        else if (emptied && moving) offerUndoMove(moving, emptied, parentId);
    },

    reorderNodes: async (nodeIds, parentId, movedId) => {
        // Only the item that was dragged flashes; the others keep theirs.
        const flash = movedId == null ? undefined : dropFlashStart(`node:${movedId}`);
        const moved = movedId == null ? undefined : get().nodes.find(n => n.id === movedId);
        await writeNodes()(
            nodesAfterReorder(get().nodes, nodeIds, parentId),
            () => api.reorderNodes(nodeIds, parentId),
            moved ? i18n.t("\"{{title}}\" wasn't moved", { title: moved.title }) : i18n.t("Your changes weren't saved"),
            () => endDropFlashIf(`node:${movedId}`, flash),
        );
    },

    refreshNodes: async () => {
        const projectId = get().currentProjectId;
        if (!projectId) return;
        const nodes = await api.getNodes(projectId);
        if (get().currentProjectId !== projectId) return;
        fromHere.nodes = fromDevice(nodes);
        outlineMissed = false;
        const tree = buildTree(nodes);
        const before = new Set(get().nodes.map(n => n.id));
        set({ nodes, tree });
        // A topic deleted with its parent, or elsewhere, left its panel open on
        // an empty message at a dead URL (on a phone, a full-screen overlay).
        // Only a node this list HAD counts as gone: one not loaded yet (just
        // created, opened by a link) is not this refresh's to close.
        const now = new Set(nodes.map(n => n.id));
        const gone = (id: number | null) => id != null && before.has(id) && !now.has(id);
        if (gone(get().selectedNodeId) || gone(get().studyNodeId)) void get().selectNode(null);
        // What made this refresh (an assistant edit, an import) may have
        // rewritten the open topic's text, which the outline does not carry.
        outlineReread();
    },

    loadResources: async (nodeId) => {
        const read = ++resourceReads;
        const resources = await api.getResources(nodeId);
        if (get().selectedNodeId !== nodeId || (resourcesShown.nodeId === nodeId && read < resourcesShown.read)) return;
        resourcesShown = { nodeId, read };
        set({ resources });
    },

    createResource: async (resData, { nameByPage = false } = {}) => {
        try {
            const made = await api.createResource(resData);
            if (resData.node_id) await get().loadResources(resData.node_id);
            // The row itself says it to the eye.
            announce(i18n.t('Resource added'));
            // Said by the name changing, and by nothing when it cannot be read.
            if (nameByPage) void api.nameResource(made.id).then(({ title }) => set(s => ({
                resources: s.resources.map(r => (r.id === made.id && r.title === made.title ? { ...r, title } : r)),
            })), () => { /* it keeps its site's name */ });
        } catch (e: any) {
            get().addToast('error', i18n.t("The resource wasn't added"), e.message);
        }
    },

    updateResource: async (id, updates) => {
        try {
            await api.updateResource(id, updates);
            const nodeId = get().selectedNodeId;
            if (nodeId) await get().loadResources(nodeId);
        } catch (e: any) {
            get().addToast('error', i18n.t("The resource wasn't changed"), e.message);
        }
    },

    deleteResource: async (id) => {
        try {
            await api.deleteResource(id);
            const nodeId = get().selectedNodeId;
            if (nodeId) await get().loadResources(nodeId);
            get().addToast('success', i18n.t('Resource deleted'));
        } catch (e: any) {
            get().addToast('error', i18n.t("The resource wasn't deleted"), e.message);
        }
    },

    reorderResources: async (resourceIds) => {
        try {
            await api.reorderResources(resourceIds);
            const nodeId = get().selectedNodeId;
            if (nodeId) await get().loadResources(nodeId);
        } catch (e: any) {
            get().addToast('error', i18n.t("The resource wasn't moved"), e.message);
        }
    },

    addToast: (type, message, details, action) => {
        // A write the person cancelled at the password question is no failure to report.
        if (type === 'error' && (isCancelledRefusal(details) || isCancelledRefusal(message))) return;
        // A failure because the computer gave no answer is the line under the
        // header's to say, once, on every screen; a toast per request said
        // "Could not read the activity log / Failed to fetch" over it. Such a
        // toast waits for the probe: the computer gone drops it, an answer
        // shows it. Only an error from a request that got no answer is held
        // (`seemsNoAnswer`); any other is shown at once.
        if (type === 'error' && !action && !toastAsIs && seemsNoAnswer(details, message)) {
            if (serverDown()) return;
            void confirmUnreachable().then(gone => {
                if (gone) return;
                // The computer answered: a blip, shown, but never with the
                // browser's "Failed to fetch" in its details.
                const shown = details?.trim() && !seemsNoAnswer(details) ? details : undefined;
                toastAsIs = true;
                try { get().addToast(type, message, shown); } finally { toastAsIs = false; }
            });
            return;
        }
        // A toast with an action (Undo) is its own: never folded into another,
        // and up as long as an error, so there is time to reach the button.
        if (action) {
            const id = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
            set(state => ({ toasts: [...state.toasts, { id, type, message, details, action, timestamp: Date.now(), count: 1 }] }));
            armToast(id, TOAST_ERROR_DURATION, () => { get().removeToast(id); });
            return;
        }
        // Collapse into an existing floating toast with the identical type + message:
        // bump its counter and restart its countdown so it
        // lingers while duplicates keep arriving (the component re-blips on the count change).
        // An error keeps the first one's details; a success says what the newest did.
        const existing = get().toasts.find(t => t.type === type && t.message === message);
        if (existing) {
            set(state => ({
                toasts: state.toasts.map(t =>
                    t.id === existing.id
                        ? { ...t, details: type === 'success' ? details : t.details, count: t.count + 1, timestamp: Date.now() }
                        : t
                ),
            }));
            // A duplicate arriving under the pointer restarts the clock, but does not start it.
            const held = toastClock.get(existing.id)?.since === null;
            armToast(existing.id, toastDuration(type),() => { get().removeToast(existing.id); }, held);
            return;
        }
        const id = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
        const toast: Toast = { id, type, message, details, timestamp: Date.now(), count: 1 };
        set(state => ({ toasts: [...state.toasts, toast] }));
        armToast(id, toastDuration(type),() => { get().removeToast(id); });
    },

    removeToast: (id) => {
        const timer = toastTimers.get(id);
        if (timer) { clearTimeout(timer); toastTimers.delete(id); }
        toastClock.delete(id);
        set(state => ({ toasts: state.toasts.filter(t => t.id !== id) }));
    },

    // Hover or focus holds a toast; what was left of its clock is kept and handed back.
    pauseToast: (id) => {
        const clock = toastClock.get(id);
        if (!clock || clock.since === null) return;
        const timer = toastTimers.get(id);
        if (timer) { clearTimeout(timer); toastTimers.delete(id); }
        clock.left = Math.max(0, clock.left - (Date.now() - clock.since));
        clock.since = null;
    },

    resumeToast: (id) => {
        const clock = toastClock.get(id);
        if (!clock || clock.since !== null) return;
        armToast(id, Math.max(clock.left, TOAST_RESUME_FLOOR), () => { get().removeToast(id); });
    },

    setSearchQuery: (query) => {
        set({ searchQuery: query });
    },

    setSearchOpen: (open) => {
        set({ searchOpen: open });
        if (!open) {
            searchSeq++;
            set({ searchQuery: '', searchResults: null, searchResultsQuery: null, searchError: null, searchLoading: false });
        }
    },

    performSearch: async (query) => {
        const trimmed = query.trim();
        if (trimmed.length < 2) {
            searchSeq++;
            set({ searchResults: null, searchResultsQuery: null, searchError: null, searchLoading: false });
            return;
        }

        set({ searchLoading: true, searchError: null });
        // Typing "ab", then "abc", sends two searches; the shorter one is often
        // the slower, and landing second it put "ab"'s results under "abc".
        const seq = ++searchSeq;

        try {
            const results = await api.search(trimmed, {
                near: openCourse(get()) ?? undefined,
                limit: 10,
                lang: i18n.language,
            });
            if (seq !== searchSeq) return;
            set({ searchResults: results, searchResultsQuery: trimmed, searchLoading: false });
        } catch {
            // A failure is its own state, not an empty answer: "No results"
            // over a dropped connection tells the learner their library has
            // nothing on it. The last query's results go too, or they would
            // stand under this one as if they were its matches.
            if (seq === searchSeq) set({ searchResults: null, searchResultsQuery: null, searchError: trimmed, searchLoading: false });
        }
    },

    clearSearch: () => {
        searchSeq++; // a search still in flight must not refill a cleared box
        set({ searchQuery: '', searchResults: null, searchResultsQuery: null, searchError: null, searchLoading: false, searchOpen: false });
    },

    setExamFocus: (on) => set(on ? { examFocus: true, assistantPrefillSends: false } : { examFocus: false }),
    setWorkspaceView: (view) => {
        const nav = get()._navigate;
        const pid = get().currentProjectId;
        if (!nav || !pid) { set({ workspaceView: view }); return; }
        // The `:nodeId` segment means two different things. On every other
        // view it is a SELECTION (keep the detail panel open across a tab
        // change); on `study` it is the SCOPE. Pressing the Study tab means
        // "teach me this course", so the selection is deliberately not
        // carried — otherwise whichever topic happened to be open silently
        // narrowed the whole course down to itself.
        // The photo practice carries none either: an open topic's photos
        // beside it would name the answers.
        const nodeId = view === 'study' || view === 'practice' || view === 'sight' ? null : get().selectedNodeId;
        nav(`/project/${pid}/${view}${nodeId ? `/${nodeId}` : ''}`);
    },

    setShowScheduleModal: (show, projectId) => set({
        showScheduleModal: show,
        scheduleModalProjectId: projectId ?? get().currentProjectId,
    }),

    setTodayTopicsOpen: (open) => set({ todayTopicsOpen: open }),

    showTodayTopics: async () => {
        const known = () => !!get().feedHeader?.topics?.length;
        // Before the page has loaded it waits for it: Today's header opens the list, or drops the wish when there is nothing to list.
        const now = !get().feedHeader || known();
        if (now) set({ todayTopicsOpen: true });
        await refreshFeedHeader();
        if (!now && known()) set({ todayTopicsOpen: true });
    },

    planMoved: async (askedToday) => {
        if (get().currentProjectId) paceSeq++;
        await get().loadProjects();
        void refreshFeedHeader();
        const projectId = get().currentProjectId;
        if (projectId) await rereadCourse(projectId);
        // Today's stream is drawn again only when what it asks for changed.
        if (askedToday && get().feedScope === null && get().feedHeader) await get().loadFeed(null);
    },

    scheduleProject: async (projectId, config, before) => {
        try {
            // Only for the line that says what moved: unread, the plan is saved all the same.
            const rows = before !== undefined ? before : await (async () => api.getNodes(projectId, PLAN_ROWS_MS))().catch(() => null);
            const result = await api.scheduleProject(projectId, config);
            if (!result.success) { get().addToast('error', i18n.t("Your plan wasn't made"), result.error); return false; }
            // Only a change to the open course outdates the pace on screen.
            if (projectId === get().currentProjectId) paceSeq++;
            // The allocator's English warnings are not shown. The pace ones
            // ("Pace is very intense…"): the plan panel's verdict says whether
            // the date works, measured against the learner's own pace. "Some
            // phases will overlap" (fewer study days than phases): the
            // verdict says whether a window that short can be met.
            await get().loadProjects();
            if (projectId === get().currentProjectId) await rereadCourse(projectId);
            const change = rows && result.nodes ? planChange(rows, result.nodes) : null;
            get().addToast('success', i18n.t('Plan saved'), change ? planChangeLine(change, i18n.t, todayStr(), before !== undefined) : undefined);
            return true;
        } catch (e: any) {
            get().addToast('error', i18n.t("Your plan wasn't made"), e.message);
            return false;
        }
    },

    removeSchedule: async (projectId) => {
        try {
            await api.removeSchedule(projectId);
            if (projectId === get().currentProjectId) paceSeq++;
            await get().loadProjects();
            if (projectId === get().currentProjectId) await rereadCourse(projectId, { dated: false });
            get().addToast('success', i18n.t('Schedule removed'));
            return true;
        } catch (e: any) {
            get().addToast('error', i18n.t("Your plan wasn't removed"), e.message);
            return false;
        }
    },

    loadPaceData: async (projectId) => {
        const seq = ++paceSeq;
        set({ paceLoading: true });
        const current = () => seq === paceSeq && get().currentProjectId === projectId;
        try {
            const pace = await api.getProjectPace(projectId);
            if (current()) set({ paceData: pace, paceLoading: false });
        } catch {
            if (current()) set({ paceLoading: false });
        }
    },

    showConfirm: (options: ShowConfirmOptions) => {
        return new Promise<boolean>((resolve) => {
            // One dialog at a time: a question asked over an open one answers
            // the old one "no", so its caller is not left waiting forever.
            get().confirmDialog.resolvePromise?.(false);
            set({
                confirmDialog: {
                    isOpen: true,
                    title: options.title,
                    message: options.message,
                    confirmLabel: options.confirmLabel || i18n.t('Confirm'),
                    cancelLabel: options.cancelLabel || i18n.t('Cancel'),
                    // Default is benign: a confirm with no variant must never
                    // imply destruction. Destructive callers pass 'danger'
                    // explicitly (they all already do).
                    variant: options.variant || 'info',
                    advise: options.advise,
                    resolvePromise: resolve,
                }
            });
        });
    },

    hideConfirm: (result: boolean) => {
        const { resolvePromise } = get().confirmDialog;
        resolvePromise?.(result);
        set({
            confirmDialog: {
                isOpen: false,
                title: '',
                message: '',
                confirmLabel: '',
                cancelLabel: '',
                variant: 'info',
                resolvePromise: null,
            }
        });
    },

    loadDashboard: async (projectId) => {
        const seq = ++dashboardSeq;
        dashboardPending.set(seq, projectId);
        set({ dashboardLoading: true });
        try {
            const data = await api.getStudyDashboard(projectId);
            dashboardPending.delete(seq);
            if (get().currentProjectId !== projectId) return { success: true }; // superseded, not failed
            if (seq < dashboardShownSeq) {
                // A newer answer is already on screen; this older one would undo it.
                set({ dashboardLoading: dashboardStillLoading(projectId) });
                return { success: true };
            }
            dashboardShownSeq = seq;
            set({ dashboardData: data, dashboardLoading: dashboardStillLoading(projectId) });
            return { success: true };
        } catch (e: any) {
            console.error('Failed to load dashboard:', e);
            dashboardPending.delete(seq);
            if (get().currentProjectId === projectId) set({ dashboardLoading: dashboardStillLoading(projectId) });
            // A newer answer is on screen: this older failure says nothing of it.
            if (seq < dashboardShownSeq) return { success: true };
            return { success: false, error: e?.message, cause: e ?? new Error('') };
        }
    },

    loadDueFlashcardCount: async (projectId) => {
        // Use count from project list first (avoids a separate API call)
        const project = get().projects.find(p => p.id === projectId);
        if (project && project.due_flashcard_count !== undefined) {
            set({ dueFlashcardCount: project.due_flashcard_count });
            return;
        }
        // The list is not here yet (a course URL opened directly, a reload):
        // ask it, never the session queue. That queue is the reviews owed PLUS
        // the day's new cards, so its length is not a count of anything due.
        // A list request already on its way is waited for, not sent again.
        // Write only while this course is open and the list has not landed in
        // the meantime: once it has, it wrote the count itself, and this answer
        // may be the older of the two.
        const mayWrite = () => get().currentProjectId === projectId && !get().projects.some(p => p.id === projectId);
        try {
            const row = (await (projectsRequest ?? api.getProjects())).find(p => p.id === projectId);
            if (mayWrite()) set({ dueFlashcardCount: row?.due_flashcard_count ?? 0 });
        } catch {
            if (mayWrite()) set({ dueFlashcardCount: 0 });
        }
    },

    aiTasks: [],
    chatChange: null,

    startAiTaskFeed: () => {
        if (taskFeedStarted) return;
        taskFeedStarted = true;
        (async () => {
            // Reconnect forever with a short backoff — this feed is the task
            // dock's only data source and must survive server restarts.
            let dropped = false;
            while (true) {
                try {
                    await api.streamTaskList((tasks) => {
                        // The first snapshot of a stream that replaces a dropped
                        // one means the server came back. That is what a relaunch
                        // looks like from in here, and the build on disk may not
                        // be the build this page is running — so ask.
                        if (dropped) { dropped = false; noteServerReconnected(); }
                        // A chip the reader has dismissed stays gone. The
                        // server's snapshots are coalesced over 250ms, so one
                        // sent just before the DELETE landed can still carry the
                        // task — and putting it back for a quarter of a second
                        // reads as the ✕ having failed. Each id is forgotten as
                        // soon as a snapshot agrees it is gone.
                        for (const id of dismissedTasks) {
                            if (!tasks.some(t => t.id === id)) dismissedTasks.delete(id);
                        }
                        // Search words are written in the background and live on
                        // the project rows, so the links pick them up only once
                        // the projects are read again.
                        const prev = get().aiTasks;
                        const wordsLanded = tasks.some(t => t.kind === 'search_words' && t.status === 'done'
                            && !prev.some(p => p.id === t.id && p.status === 'done'));
                        // Nothing moved since the last one: nothing to write,
                        // and nobody who reads the list draws again.
                        const list = mergeTaskList(prev, dismissedTasks.size ? tasks.filter(t => !dismissedTasks.has(t.id)) : tasks);
                        if (list !== prev) set({ aiTasks: list });
                        if (wordsLanded) void get().loadProjects();
                    }, undefined, ({ conversationId }) => {
                        set(s => {
                            const n = (s.chatChange?.n ?? 0) + 1;
                            return { chatChange: { n, at: { ...s.chatChange?.at, [conversationId]: n } } };
                        });
                    });
                } catch { /* server unreachable — retry below */ }
                dropped = true;
                // Keep the last known list across a transient reconnect so the
                // dock doesn't flash empty on a blip; the fresh full snapshot the
                // server sends on (re)connect replaces it (empty if it restarted).
                await new Promise(resolve => setTimeout(resolve, 3000));
            }
        })();
    },

    // Cancel and dismiss both change the list HERE first, and let the server's
    // next snapshot confirm it.
    //
    // Waiting for the feed to say the task has gone would cost one round trip
    // on a desktop and forever on a phone — the OS drops a backgrounded SSE
    // socket without erroring, so the reader sits on a stream that will never
    // speak again until it times out (SSE_STALE_MS) and reconnects, and the ✕
    // would appear to do nothing. A control that has been pressed must show
    // that it has been pressed; the snapshot is the confirmation, not the
    // feedback.
    cancelAiTask: async (id) => {
        try {
            await api.cancelTask(id);
            set(s => ({
                aiTasks: s.aiTasks.map(t => (t.id === id ? { ...t, status: 'cancelled' as const } : t)),
            }));
        } catch (e: any) {
            get().addToast('error', i18n.t("Couldn't stop it. Try again."), e.message);
        }
    },

    dismissAiTask: async (id) => {
        const before = get().aiTasks;
        dismissedTasks.add(id);
        set({ aiTasks: before.filter(t => t.id !== id) });
        try {
            await api.dismissTask(id);
        } catch {
            dismissedTasks.delete(id);
            // The server still has it and still thinks it is live — a running
            // task cannot be dismissed, only cancelled. Put the chip back rather
            // than leave the dock disagreeing with the server until the next
            // snapshot lands (which, on a stale stream, is a minute away).
            // (Order is the dock's own business — it sorts what it is given.)
            set(s => (s.aiTasks.some(t => t.id === id)
                ? s
                : { aiTasks: [...s.aiTasks, ...before.filter(t => t.id === id)] }));
        }
    },

    openAiTask: (task) => {
        const place = taskPlace(task);
        if (!place) return false;
        const nav = get()._navigate;
        switch (place.go) {
            // One copy of each page's address: the record's "already here"
            // check reads the same placeRoute(), so the two cannot drift.
            case 'node':
            case 'project':
            case 'route': {
                const route = placeRoute(place);
                if (!nav || !route) return false;
                nav(route);
                return true;
            }
            // The planner's own surface is a DRAWER over whatever is on
            // screen, so reaching it must not navigate: sending the reader to
            // '/' would take them off their page and still not open the drawer,
            // which is the one thing the press is for.
            case 'assistant':
                get().openAssistant();
                return true;
            case 'creation':
                // A creation's screen opens over whatever page the reader is
                // on (creation/creationRuns.ts), for THAT run — several may be
                // live. Only a run this page has never heard of falls back to
                // the projects page.
                if (openCreationRunForTask(task)) return true;
                if (!nav) return false;
                nav(place.route!);
                return true;
        }
        return false;
    },
}));

// What the computer made of a check it got later, or that it did not take it.
onCheckJudged(({ projectId, nodeId, outcome, told, onScreen }) => {
    const { currentProjectId, nodes, feedCards, refreshNodes, continueFeed, noteAnswerSaved, reopenFeedTopic, checkProjectCompletion, masteryGate, addToast } = useStore.getState();
    if (projectId === currentProjectId) void refreshNodes().catch(() => { /* read again at the next return */ });
    if (outcome) noteAnswerSaved(nodeId);
    if (told.passed && !outcome?.passed && !outcome?.completed) reopenFeedTopic(nodeId);
    // The feed was read while the check was still on its way: the card under this topic's lesson waited for it.
    if (feedOpen && !fromHere.feed && !serverDown() && feedCards.some(c => c.kind === 'revisit' && c.needsComputer && c.nodeId === nodeId)) void continueFeed();
    // The dialog says it itself, and closing it asks for the rest (`resolveMasteryGate`). A refusal is said like any other, below.
    if (onScreen || !outcome) return;
    const topic = told.topic ?? nodes.find(n => n.id === nodeId)?.title ?? feedCards.flatMap(c => ('nodeTitle' in c && c.nodeId === nodeId ? [c.nodeTitle] : []))[0];
    const title = isolate(topic);
    // Taken, and no check after all: its questions have changed on the computer since.
    if (outcome.unproven) sayOfAnswers('info', i18n.t("Too few of this topic's questions have been checked yet to count as a mastery check. The rest will be checked again in the background. Try again later."), topic);
    else if (title && outcome.passed && !told.passed) addToast('success', i18n.t('"{{title}}" completed', { title }));
    else if (title && !outcome.passed && told.passed) sayOfAnswers('info', i18n.t('You have not passed the mastery check of "{{title}}" after all: its questions or the pass mark have changed on your computer since this course was downloaded.', { title }));
    else if (title && !outcome.passed && told.passed === undefined) sayOfAnswers('info', i18n.t('You have not passed the mastery check of "{{title}}" yet: {{score}} of {{total}} right.', { title, score: outcome.proven_score, total: outcome.proven_total }));
    if (outcome.passed && !masteryGate.isOpen) void checkProjectCompletion(projectId);
});

/** The feed card a refused rating was given on is open again. Another copy of it may have a rating that stands. */
function feedRatingRefused(answer: WaitingAnswer) {
    const { feedCards, feedRatingGone, unmarkFeedCardDone, dropRequeuedFeedCards } = useStore.getState();
    const rated = ratedInFeed.get(answer.id);
    if (rated) {
        feedRatingGone(answer.id);
        // A copy the refused rating of the card above had put there.
        const above = /^(.*)-again\d+$/.exec(rated.key)?.[1];
        if (above && !useStore.getState().feedDone[above]) dropRequeuedFeedCards(above);
        return;
    }
    // Given before this page was loaded: the stream came with it done (`asAnsweredHere`).
    const id = Number(/^\/ai\/flashcards\/(\d+)$/.exec(answer.path)?.[1]);
    const here = new Set([...ratedInFeed.values()].map(r => r.key));
    for (const c of feedCards) if (c.kind === 'flashcard' && c.card.id === id && !here.has(c.key)) unmarkFeedCardDone(c.key);
}

// What the server says of an answer, when it was given or a day later.
onAnswerSettled(({ answer, outcome, watched, reply, error }) => {
    const { key, nodeId } = answer.body as { key?: string; nodeId?: number };
    if (outcome === 'recorded') {
        if (answer.kind === 'rating' || answer.kind === 'undo') dueChanged('review');
        refusedIds.delete(answer.id);
        if (answer.kind === 'feed' && key) {
            const { feedHeader, updateFeedStats } = useStore.getState();
            const stats = (reply as { stats?: FeedStats } | undefined)?.stats;
            if (stats) updateFeedStats(withWaiting(stats, feedHeader?.date));
            // Sent by another tab: the count is asked for, once the last of them is there.
            else if (!waitingAnswers().some(a => a.kind === 'feed')) void refreshFeedHeader();
            feedAnswerSaved(key, nodeId);
        } else if (answer.kind === 'drill') {
            useStore.getState().noteAnswerSaved(Number(/^\/nodes\/(\d+)\//.exec(answer.path)?.[1]));
        }
        return;
    }
    refusedIds.add(answer.id);
    // The screen that waits for it, or shows the check, says so itself.
    if (watched || QUIET.has(answer.kind) || (answer.kind === 'check' && checkOnScreen(answer.id))) return;
    if (answer.kind === 'feed' && key) useStore.getState().unmarkFeedCardDone(key);
    if (answer.kind === 'rating') feedRatingRefused(answer);
    useStore.getState().addToast('error', i18n.t("Your progress wasn't saved"), messageOf(error));
});
// Unlocked: what met the lock goes now, whatever pause it is in.
const isLocked = (s: { authEnabled: boolean; authenticated: boolean }) => s.authEnabled && !s.authenticated;
useStore.subscribe((now, before) => { if (isLocked(before) && !isLocked(now)) void sendNow(); });
/** Said at once, and for as long as an error: none is about a request that got no answer, which `addToast` would hold back or drop. */
function sayOfAnswers(type: Toast['type'], message: string, details?: string): void {
    toastAsIs = true;
    try { useStore.getState().addToast(type, message, details); } finally { toastAsIs = false; }
}
onAnswerUnkept(() => sayOfAnswers('error', i18n.t("This device couldn't store your answer. Keep this page open until your computer is on and saves it.")));
// Nothing is lost and nothing is asked of the learner: not in red, and where the answers are comes first.
onAnswersStuck(() => sayOfAnswers('info', i18n.t("Your computer can't save your answers right now. They're saved on this device and sent when the app is open and your computer can save them.")));
// The phone app empties the page's storage at a sign-out, so they go first.
beforeSignOut(async () => {
    await answersKnown();
    await firstSendsOver();
    if (!waitingAnswers().length) return;
    if (serverDown()) await confirmUnreachable();
    await sendNow();
}, async () => {
    // Minutes and guesses are not asked about, nor what the server refused for good.
    if (!allAnswers().some(a => a.refused === undefined && !QUIET.has(a.kind))) return true;
    // The session ran out meanwhile: the start screen is up, no question can be seen, and the answers go after the next sign-in.
    if (phoneSignedOut()) return false;
    // The app cannot sign out without the site, so there is nothing to choose. Asked now: a connection just lost may not be known yet.
    if (await confirmUnreachable()) throw new PhoneError('offline', 'signOut');
    return useStore.getState().showConfirm({
        title: i18n.t("Sign out and lose answers?"),
        message: i18n.t("Some of your answers couldn't be saved yet. Signing out deletes them from this phone. If you stay signed in, they are saved as soon as possible."),
        confirmLabel: i18n.t("Sign out"),
        variant: 'warning',
    });
});
onAnswersSent(count => useStore.getState().addToast('success', i18n.t("{{value}} answers sent to your computer.", { count, value: num(count) })));

// Asked again when the computer is back: a library with a password read as open until a reload.
onServerReachChange(() => { if (authUnknown && !serverDown()) void useStore.getState().recheckAuth(); });

// The course list a load lost while the computer was gone is asked for again
// the moment it answers, whatever screen is open: otherwise the empty list from
// the failed load (the app's first load, often) asked for a first course on the
// Courses page until a reload.
let reachLost = false;
const askForCourses = () => useStore.getState().loadProjects({ silent: true });
onWaitingSent(() => {
    // Also said after a round that did not get them all there: what is on the
    // screen counts the rest, the computer does not. It is said once more when none is left.
    const waits = answersToSend();
    if (!waits || fromHere.courses || !useStore.getState().projectsLoaded) void askForCourses();
    if (!waits || !fromHere.nodes) void useStore.getState().refreshNodes().catch(() => { /* gone again: so it is asked at the next return */ });
});
onServerReachChange(() => {
    if (serverDown()) { reachLost = true; return; }
    if (!reachLost) return;
    reachLost = false;
    // The answer that said it is back may be a course-list load's own: a new
    // load now would supersede it and drop its list. Ask again only if it fails.
    const inFlight = projectsRequest;
    if (inFlight) void inFlight.then(list => (fromDevice(list) ? askForCourses() : undefined), askForCourses);
    // Answers that wait go first: the computer does not count them yet, and the
    // list on the screen does. It is asked for once they are there, below.
    else if (!useStore.getState().projectsLoaded || !answersToSend()) void askForCourses();
    void readAgain().catch(() => { /* gone again: so it is asked at the next return */ });
});

/** What this page shows as a downloaded course has it is read again from the computer. */
async function readAgain(): Promise<void> {
    const { getState } = useStore;
    if (fromHere.settings) void getState().loadSettings();
    // The outline and the feed have what a check came to once the computer has the check.
    const checksSent = waitingAnswers().some(a => a.kind === 'check') ? sendWaiting() : null;
    // The open topic's text is read again with the outline (`outlineReread`).
    void (async () => {
        await checksSent;
        if (downloadedStays()) { /* read once they are sent, above */ }
        else if (outlineMissed) await refreshCourse();
        else if (fromHere.nodes) await getState().refreshNodes();
        const open = getState().selectedNodeId;
        if (open != null && fromDevice(getState().resources)) await getState().loadResources(open);
    })().catch(() => { /* the same */ });
    await checksSent;
    // A page of it that is out has its own say about where it came from.
    if (getState().feedLoading) await new Promise<void>((ok) => { const stop = useStore.subscribe((s) => { if (!s.feedLoading) { stop(); ok(); } }); });
    if (!fromHere.feed || serverDown()) return;
    // A practice round left in the middle is still there on the way back to it.
    if (feedOpen || getState().feedScope?.kind === 'practice') await getState().continueFeed();
    else await getState().loadFeed(getState().feedScope);
}
