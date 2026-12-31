import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';
import { AtlasRegion, AtlasTopic } from '../../types';
import { AtlasColorMode, CourseHue } from './atlasColors';
import { CourseTrace, DEFAULT_PACE, Flight, ReplayPace, advanceFlight, flightMs, headMorph, newFlight } from './coursePaths';
import { AtlasCapture, captureRatio } from './atlasCapture';
import { atlasSurfaces, darken, rung, rungMix } from '../../utils/themeSurfaces';
import { landLines, parseColour, terraGround, terraSea } from './globeSea';
import {
    SphereLeg, meanDirection, slerp, sphereLegAt, sphereLegParam, spherePath,
} from './globeFlight';
import { spring } from './cameraSpring';
import { drawAir, drawDusk, drawFall, glowPicture, keepsColour } from './globeAir';
import {
    createLabeller, clearStamps, VISIBLE_ALPHA, labelPx, labelScale, LABEL_GAP_Y, refreshRootFontScale, labelOrder,
    MIN_LABEL_PX, MAX_NAME_PX, TOPIC_NAME_PX, MIN_NAMED_RADIUS, NAME_EASE,
    type LabelClaim, type Box,
} from './mapLabels';
import {
    CLICK_SLOP, JOURNEY_MIN_ALPHA, JOURNEY_MIN_WIDTH, JOURNEY_MAX_WIDTH, JOURNEY_HALO_WIDTH, JOURNEY_STOP_RADIUS, JOURNEY_STOP_HALO,
    JOURNEY_HALO_ALPHA, ARROW_MIN_LENGTH, ARROW_SIZE, TRACE_REGION_DIM, TRACE_VISIT_NAME, LOOK_AHEAD, FIT_AHEAD,
    ZOOM_DEAD_OUT, ZOOM_DEAD_IN, ZOOM_OUT_OMEGA, ZOOM_IN_OMEGA, END_OMEGA, END_ZOOM_OMEGA,
    IDLE_GAP_MS, paintHead,
} from './journeyStyle';
import AtlasCard, { AtlasFocus } from './AtlasCard';
import MapOverlay from './MapOverlay';
import { discView, liftAt, liftLeft, seatOf, viewAbove, type SwitchBox } from './framing';
import { regionNamesShown, replayHushes } from './atlasSettings';
import { GlobeKeyAction, HeldHit, globeKeyAction, pressesMap, resolveHeld, wheelPixels } from './globeInput';
import {
    CAP_FILL, CapEllipse, Vec3, angleBetween, capEllipse, capPoint, faceOn, project, rotate,
    tangentBasis, topicOffset, unit3, unrotate, flatXY, flatLonLat, viewOfLonLat,
    FLAT_DX_DLON, FLAT_HALF_H, flatScale, flatScaleMax, flatCosLat, flatUnit, flatMinK, flatRow,
} from './globeProjection';
import { CityMap, CityRegion, citiesFor, citiesReady, cityKey } from './cityBuild';
import { cityAt } from './globeCities';
import { cityLines, waterlines, type CityLines } from './cityLines';
import { CLOSED, PICKED_WASH, arrive, circleRadius, groundOf, mixCss, openingOf, proofColor, topicShare, type Ground, type GroundTopic, type Opening } from './cityLook';
import { STRANGER, nameSpot, nameSpots, type NameSpot } from './countryNames';
import { stageSpot, strays } from './stageNames';
import type { NameLayout } from './topicNames';
import { MOST_OVER, STAY, nameInside, overCost, placeOffset, placesRound, samePlace, type NamePlace } from './topicNames';
import { importanceOf, keptOnSheet, sheetTolerance } from './lineDetail';
import { flatHomeYaw, keepHome, landView, lastHome } from './homeView';
import { OCEAN, SphereLine, Terrain, buildTerrain } from './globeTerritories';
import { tracedLand } from './landBuild';
import { Locate, Maximize2, Minimize2, Minus, Plus, RotateCcw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { motionReduced } from '../../utils/accessibility';
import { clamp } from '../../utils/clamp';

/**
 * The atlas: the library as a planet, drawn as a globe (Terra) or unrolled
 * onto a sheet (the Map).
 *
 * A sheet has an edge. Whatever the projection pushes to the margin reads as
 * peripheral, the corners are dead ground, and a region can only ever have
 * neighbours in the directions the paper allows. None of that is a fact about
 * the material — it is a fact about paper. A sphere has no edge and no corner:
 * every region sits in the middle of its own view, and a subject bordering
 * four others is drawn bordering four others.
 *
 * So both surfaces are the SAME planet. Terra is it seen from space; the Map is
 * it unrolled around the camera onto a rectangle (Braun stereographic, `flat`), which keeps what the
 * reader faces unsquashed and still takes the whole library in at a glance.
 * The land, the cities inside each country, the course trace and the replay
 * are one set of things drawn through two projections; nothing is laid out
 * twice.
 *
 * The regions are projected onto the sphere from the embedding space directly
 * — three components rather than two, refined against the real distances
 * between centroids (`server/globe.js`), and measured against the plane in
 * `tools/globe-gates.mjs` rather than asserted here. Inside a region the
 * topics keep the arrangement the server gives them, walked onto the cap's
 * tangent plane, until the cities take them (`globeCities.ts`).
 *
 * The ground is TERRITORIES, not discs (`globeTerritories.ts`): each region
 * owns the land nearest it, up to its neighbours' borders, and where no subject
 * is near there is sea — so related subjects form continents and a lone one is
 * an island. The region's cap is still the core its topics are laid out in; the
 * territory is what is drawn around it.
 *
 * Drawn on a plain 2D canvas with an orthographic projection, which is what a
 * globe actually looks like and what a telescope sees. No WebGL and no 3D
 * library: this is some twenty thousand outline points and a few thousand
 * dots, the app ships no CDN scripts, and a renderer the size of a dependency
 * is not a dependency worth having.
 */

export interface GlobeMapHandle {
    /** Turn the planet until this region faces the reader. */
    flyTo: (regionId: number) => void;
    /** Back to the opening view. */
    reset: () => void;
    /**
     * Turn to a whole course and pull back until all of it is in front of the
     * reader.
     *
     * Not a box being framed: a sphere cannot frame a box, since
     * a course spread over more than a hemisphere has no view that contains it.
     * What this does is put the middle of the course under the middle of the
     * disc and come out far enough that as much of it as the horizon allows is
     * facing the reader.
     */
    frameOnCourse: (trace: CourseTrace, opts?: { instant?: boolean }) => void;
    /**
     * The replay is over: let go, and drift out to the whole course.
     *
     * The same destination as `frameOnCourse`, on a much softer arm. Choosing a
     * course is a cut with a destination; this is the camera the reader has
     * been riding letting go, and it is the move the ending is made of.
     */
    endJourney: (trace: CourseTrace) => void;
    /** Ride with the replay: the planet turns under the arrow as it flies. */
    followJourney: () => void;
    /** Where the arrow is, in steps, as a float — or null when nothing is flying. */
    journeyAt: () => number | null;
    /** Where the camera is, for anything measuring the MOVE rather than the picture. */
    camera: () => { yaw: number; pitch: number; k: number };
    /** The canvas itself — for `captureStream`, and for nothing else. */
    canvas: () => HTMLCanvasElement | null;
    /** Nothing is moving, fading or flying, and no frame is waiting to be drawn. */
    settled: () => boolean;
    /** The cities' build has landed or failed, and the dots stand where it put
     *  them: a shot framed before then is not the one a film ends on. */
    citiesSettled: () => boolean;
    /** Close the floating card if one is open; true when there was one. */
    dismissCard: () => boolean;
    /** A topic's own direction on the planet, in the middle of its city once that is built. */
    placeOf: (topicId: number) => Vec3 | null;
    /** The planet as it is on screen now, for a page that draws over it; null before its first size. */
    view: () => GlobeView | null;
    /** Turn until this place is in front of the reader, at this zoom. */
    face: (middle: Vec3, k: number, opts?: { omega?: number; instant?: boolean }) => void;
    /** The planet has less than this many pixels left to turn, and its cities stand. A turn's last
     *  pixel takes as long as all the others, and nobody sees it. */
    atRest: (px: number) => boolean;
    /** What a page lays over the planet has changed: its names make room, or take it back. */
    redraw: () => void;
}

export interface GlobeView {
    cx: number;
    cy: number;
    /** The planet's radius in CSS pixels. */
    R: number;
    k: number;
    /** Where a direction is on screen, `lift` radii above the ground; `front` is 1 in the middle, 0 at the rim, below 0 round the back. */
    spot: (u: Vec3, lift?: number) => { x: number; y: number; front: number };
}

/** A name over the places it is the name of: it keeps to the land of its course. A `quiet` one is there to tell the others from. */
export interface StagePart { name: string; at: Vec3[]; course: number | null; quiet?: boolean }

/** Where each name of a stage was put. The page keeps it, so a planet that is shown again has its names where they were. */
export type StagePins = Map<string, { u: Vec3; layout: NameLayout; at: number; on: boolean; looked: boolean; leaves?: boolean }>;

/** The planet as the picture behind a page's own words: it can be turned and zoomed, and
 *  nothing on it is pressed, named by a card or controlled by a button. */
export interface GlobeStage {
    /** How much of the box's bottom the page's words take, in CSS pixels. */
    inset: number;
    /** Turn slowly for as long as this holds. */
    drift: boolean;
    /** The names on the planet, first the ones that matter most: the countries have none of their own here. */
    parts: () => StagePart[];
    pins: StagePins;
    /** The course the page is about: a topic of it in a country of another's stands there in its own colour. */
    course: number | null;
    /** Its topics the page shows by now. */
    shown: (topic: number) => boolean;
    /** How far a topic of it is written, 0 to 1: its land is bare ground until then. Left out, all of its land has its colour. */
    written?: (topic: number) => number;
    /** What the page draws on the ground: a name keeps off it, and a quiet one gives way to it. */
    marks: () => Vec3[];
    /** Nothing more is coming: a name need not wait for a better place. */
    settled: () => boolean;
    /** What of the page stands over the planet, its buttons and its words: no name is written there. In CSS pixels. */
    covered: () => Box[];
    /** The countries' names go on a canvas of the page's, over whatever it lays on the land. */
    names: () => HTMLCanvasElement | null;
    /** The page still shows the old land over this one: a country that is new has no name before its land is seen. */
    veiled: () => boolean;
    /** Called at the end of every frame the planet draws, with the lines of every name on it and how far it is there. */
    onPaint: (names: { rows: Box[]; a: number }[]) => void;
    /** The reader took the planet in hand. */
    onTake: () => void;
}

interface Props {
    regions: AtlasRegion[];
    selectedId: number | null;
    onSelect: (id: number | null) => void;
    onOpenTopic: (topic: AtlasTopic) => void;
    /** Topic ids matching the current search, or null when nothing is typed. */
    matches: Set<number> | null;
    dark: boolean;
    /**
     * The theme TINT, not merely the light/dark axis — and it is a dependency
     * rather than an input.
     *
     * The surfaces this canvas paints are read off the document's own ramp
     * (`utils/themeSurfaces.ts`), which is resolved INSIDE a memo: without
     * something that changes when the ramp does, it is resolved once and never
     * again, and the map goes on painting the old page colour inside the new
     * one. The theme's NAME cannot be that something — it says only light or
     * dark, and two tints share a mode.
     */
    themeTint: string;
    accent: string;
    colorMode: AtlasColorMode;
    /** Course hues, assigned once by `AtlasView` and shared with the index. */
    hues: Map<number, CourseHue>;
    /**
     * The course being traced, or null. Everything outside it is dimmed, never
     * removed — the same rule search follows.
     */
    trace: CourseTrace | null;
    /**
     * How far along the journey to draw: null draws all of it, a number draws
     * the first N steps. A PROP rather than internal state because the player
     * on the map prints the same number, and two renderings of one number
     * cannot be allowed to disagree.
     */
    journeyStep: number | null;
    /** The replay's clock runs. Paused, the map is there to be read. */
    playing?: boolean;
    /** The reader's replay dials (`atlasSettings.ts`). */
    pace?: ReplayPace;
    /** Whether the regions print their names over the planet while a course
     *  is traced; with none traced they always do. */
    regionNames?: boolean;
    /** Set when this planet is a video frame being recorded. `atlasCapture.ts`. */
    capture?: AtlasCapture | null;
    fullscreen: boolean;
    onToggleFullscreen: () => void;
    /** False while the phone's index sheet is open: the planet is then a
     *  strip a third of the screen tall, and pinch still zooms it. */
    controls?: boolean;
    /** Set when the map runs down to the bottom of the screen, where the task
     *  dock floats: the player and the controls then stand above the dock. */
    clearDock?: boolean;
    /** The switch (top-right) and the player (bottom, centred). */
    children?: ReactNode;
    player?: ReactNode;
    /**
     * The Map surface: the same planet unrolled onto a rectangular sheet (Braun stereographic,
     * `globeProjection.ts`) around the camera, so what the reader faces is
     * never squashed. Everything else — the land, the cities, the trace, the
     * replay — is the planet's, drawn through the other projection.
     */
    flat?: boolean;
    stage?: GlobeStage;
}

/** A ground as one frame reads it. */
type GroundNow = { country: string; cities: Pick<Ground['cities'], 'get'> };

/** How long the map takes from the app's colour to the courses', in seconds. */
const COLOUR_TURN_S = 0.4;

/** How much of the shorter side the planet spans at rest. */
const BASE_FILL = 0.44;

/**
 * The camera's range and the zoom the topics arrive at, per surface.
 *
 * `maxK` is the furthest in the reader may come. On the planet it is 4.5, and
 * the reason is the camera rather than the picture: a planet is only turned —
 * the middle of the disc is the only place you can look at — so past about
 * this the region under the middle has outgrown the screen and everything else
 * is over the horizon. At 4.5 the biggest cap fills most of the frame and its
 * topics are separate, named places, which is what coming in is for. The sheet
 * starts with the whole world across the frame, a country a few per cent of
 * it, so it comes much further in.
 *
 * `followK` is how close the camera rides while it follows a replay: past
 * `fadeFull`, so the topics being visited are separate places with names, and
 * well short of `maxK`, where the next hop would be off the frame before it
 * started. `legMinK` is the furthest out a leg may pull it: the whole disc, or
 * the whole sheet. The sheet's two floors are 1 only on a frame zoom 1 shows
 * the world's whole width in; a narrower one goes out further (`flatMinK`).
 */
interface Surface {
    minK: number; maxK: number; fadeStart: number; fadeFull: number; followK: number; legMinK: number;
}
const GLOBE: Surface = { minK: 0.85, maxK: 4.5, fadeStart: 1.15, fadeFull: 2.1, followK: 3.4, legMinK: 1 };
/** The closest a fly-to brings the sheet by itself: the country and its neighbours. */
const FLY_TO_K = 3;
const SHEET: Surface = { minK: 1, maxK: 16, fadeStart: 1.1, fadeFull: 2.6, followK: 6, legMinK: 1 };
// Region-name type, the floor and the ease come from `mapLabels.ts`,
// shared with the sheet: one library, one legibility floor, whichever surface it
// is read on.

/** How the planet opens when it has no land to face (`homeView.ts`): a little
 *  above the equator, which is how every globe sits on its stand. */
const EMPTY_PITCH = 0.3;
/** Pitch stops just short of the pole, where yaw degenerates into roll. */
const MAX_PITCH = 1.5;
/**
 * …and on the sheet, how far it may tip at a zoom. The whole world is drawn
 * with north up, the way every map is; tipped, its outline bends into a shape
 * no reader has seen. Coming in, the sheet is a country and its neighbours,
 * and tipping it is what keeps a country far north at the undistorted middle,
 * so the allowance opens with the zoom and is whole by `k` 4.
 */
const sheetPitch = (k: number) => MAX_PITCH * clamp((k - 1) / 3, 0, 1);

/**
 * Idle drift, in radians a second. A full turn in about eighty seconds: enough
 * that the planet reads as a planet rather than a printed circle, slow enough
 * that nothing the reader is looking at moves out from under them before they
 * have read it. It stops the moment they touch the globe and does not resume
 * on its own — a camera that starts moving again after you let go is a camera
 * you are fighting.
 */
const IDLE_SPIN = 0.078;
/**
 * How long the opening drift lasts, the last `DRIFT_EASE_MS` of it slowing to
 * a stop. Only the first planet of the session drifts (`driftSpent`), never
 * with reduced motion, and the reset button does not start it again.
 */
const DRIFT_MS = 4800;
const DRIFT_EASE_MS = 1600;
/** …and how long a stage's own turn takes to begin or to come to rest, in seconds. */
const STAGE_EASE_S = 1.2;
/** Two names on a stage, white on many colours there, stay this far apart, px. */
const STAGE_AIR = 5;
/** …and no further than this from the nearest of their places, px. */
const STAGE_REACH = 60;
/** A quiet name on the same line as another stays this far from it: closer, the two read as one. */
const STAGE_ASIDE = 12;
/** A stage's names find their places once the planet has less than this left to turn, px. */
const STAGE_CALM_PX = 24;
/** Their size: this much of the planet's radius, never more than so many px. */
const STAGE_NAME = 0.06;
const STAGE_NAME_PX = 15;
/** How much of itself a quiet name keeps. */
const STAGE_QUIET = 0.88;
/** A name is inside a land with this much of it there, and no more than so much on any other. */
const STAGE_INSIDE = 0.75, STAGE_OVER = 0.125;
let driftSpent = false;
/** A flick keeps going, and this is how fast it dies away (per second). */
const SPIN_DECAY = 2.6;
/**
 * How fast the HAND has to be moving at the moment of release for the planet to
 * keep going, in screen pixels a second.
 *
 * The hand rather than the planet, though it is the planet that carries on: how
 * far the camera turns per pixel dragged depends on where on the disc the drag
 * is and how far in the zoom is, so a threshold read off the camera calls the
 * same gesture a throw near the limb and a placement across the middle.
 * Measured against real drags: a careful 200px placement over four tenths of a
 * second is 500px/s at the hand (and by its end 770px/s at the planet, which is
 * the foreshortening, not the reader's intent); a flick is several times that.
 */
const FLICK_MIN_PX = 900;
/** How exactly a country's name knows whose ground it stands on, in screen px. */
const NAME_GROUND_PX = 3;
/** How long the map holds still before the names look for better places. */
const SETTLE_MS = 90;
/** Longer than this without a move, and the hand is not carrying the map. */
const NEXT_MOVE_MS = 60;
/**
 * …and a release is only a throw if the planet was still moving when the hand
 * came off. A hand that stops on the thing it was looking for sends no further
 * pointer events, so the last one measured stays on the books: without this,
 * holding still for a moment and then letting go threw the planet at whatever
 * speed it had been travelling at before it stopped. Two frames of a 60Hz
 * mouse, which is about as still as a hand that has not stopped ever gets.
 */
const FLICK_STILL_MS = 80;
/** Below this the flick has stopped; anything less is a loop running for nothing. */
const SPIN_FLOOR = 0.012;
/** The sea's waterlines are gone this far into the topics' own ramp. */
const WATERLINE_DETAIL = 0.45;
/** Cities that arrive on a map already drawn fade in over this long, ms. */
const CITIES_FADE_MS = 400;
const middleOf = (all: number[]) => all.sort((a, b) => a - b)[all.length >> 1] ?? 0;
/** A country's place for its name is found for a world this large, px in one
 *  radian: about the planet on a phone and the sheet in a small window, the
 *  smallest that carry many names. Anywhere larger they have room to spare. A
 *  constant, or a window made wider would move every name. */
const NAMED_AT_PX = 160;
/** …and steps aside for its circles as they are when its cities are this
 *  half-wide on screen, px: out, and their names not yet. */
const CIRCLES_AT_CITY_PX = 14;
/** What one of the open course's circles under the name of a country it visits costs that place. */
const VISIT_COST = 4;
/** What finding places may take of one frame, ms: the rest wait for the next. */
const NAMING_MS = 5;
/** A name needs this much more room to come in than it needs to stay, px, so
 *  one at the edge of having room does not blink. */
const NAME_ROOM_IN = 1;
/** A country's name may stand this much closer to what is beside it than other
 *  names do, px: its neighbour is on a land of its own colour, and a large
 *  country without a name reads as a fault. */
const NAME_CLOSER = 2;
/** …and, on top of that, this much further past its corner, px: a line that begins
 *  where the one above it ends is not under it. */
const NAME_CORNER = 4;
/** …and has to have had it this long, seconds: a gap that opens between two names
 *  for a few frames of a drag is not a place. */
const NAME_WAIT = 0.2;
/** How closely the ground under a faded country's name is looked at for the open course's land, px. */
const NAME_LAND_STEP = 6;
/** Names this faint make way: the other kind starts to come in, so the map is
 *  never long without a name one can read. */
const NAME_GONE = 0.25;
/** How long a map just opened keeps its names back for the cities they stand
 *  among, seconds: placed before them, a name would have to be placed again. */
const NAMES_HOLD = 1.2;
/** A name wider than this at 100% goes in more lines, or a phone never has room for it. */
const NAME_WIDE_PX = 260;
/** How far round the planet a name goes: it leaves at the first, and comes in at
 *  the second. There or not there, never a ghost at rest on the rim. */
const NAME_LIMB: [number, number] = [0.3, 0.36];
/** Half the box the replay's head keeps clear of names, px: its marker and glow. */
const HEAD_CLEAR = 12;
/** The margin kept clear round a panel floating over the map, px. */
const CHROME_CLEAR = 4;
/** How far above its dot the place a replay reaches has its name's bottom
 *  edge, px: where a one-line name centred 30px up always ended. */
const LANDED_NAME_LIFT = 22.5;
/** The least time a replay stop's name takes to come or go, ms. */
const STOP_NAME_MS = 200;
/** How hard the camera pulls toward a fly-to target, in radians a second. */
const EASE_OMEGA = 7;
/**
 * The last stretch of the near side, where a cap is edge-on and a dot is a
 * point. Everything fades out across it instead of vanishing at the silhouette,
 * because the alternative is a rim of things blinking out as the planet turns.
 */
const LIMB_FADE = 0.16;

// ---- the traced course, on a planet -----------------------------------------
//
// ONE line, the route the
// learner walked, drawn in the map's INK rather than in the accent (the accent
// is the mastery ramp, and a coloured path would compete with the one encoding
// the map has), fading back as it recedes into the past, stroked twice so it
// survives crossing a dark cap and a pale one.
//
// What the sphere changes is only the geometry: the route is a great-circle
// curve (`globeFlight.ts`), it disappears over the horizon rather than off the
// edge of a viewport, and "framing" a course is a turn rather than a pan.
// The ink, the arrows, the head and the dimming are `journeyStyle.ts`, shared
// with the sheet — one journey, one set of numbers.
/**
 * How many pieces a leg is stroked in. Enough that a curve a quarter of the way
 * round the planet is smooth, and it is also where the path is cut at the
 * horizon — a leg running round the back is broken between two samples, so this
 * is the resolution of that break as well as of the curve.
 */
const LEG_SAMPLES = 24;

// How close the camera rides while following, and how far out a leg may pull
// it, are each surface's `followK` and `legMinK` (above). The planet's floor is
// the planet at rest (`k` 1), the WHOLE disc: it spans `2·BASE_FILL·k` of the
// frame's short side and stops fitting past `0.5 / BASE_FILL` ≈ 1.14, so a
// floor of 1.15 cropped the planet's edge at every replay's widest moment.
/** How hard the camera turns toward the journey — softer than a fly-to, which
 *  is a move with an end to it; this one is chasing something that moves. */
const FOLLOW_OMEGA = 3.2;
/** How briskly the disc rises above the course player as it appears, and
 *  settles back when the course is put away. */
const LIFT_OMEGA = 6;
/** How briskly a press of + or - (or its key) is carried out: 95% of it in a fifth of a second. */
const STEP_OMEGA = 24;
/** A course is brought this much closer at most to spare the sheet a band under its edge. */
const COVER_STRETCH = 1.12;
/** …and on a map taller than it is wide this much closer: the names are as large there as on a
 *  wide one, and at the wide map's distance those of the course's own regions stand in each other's way. */
const UPRIGHT_CLOSER = 1.2;
// The window it holds, its dead bands and the zoom's and the ending's arms are
// `journeyStyle.ts`, measured once and read from there by both surfaces. The ending is
// still the softest arm here, and its zoom still the stiffer half, so the planet
// widens slightly ahead of the turn.
/**
 * How much of the visible disc the journey's window is allowed to fill.
 *
 * Lower than a plane's margin would be, and not for taste: a sphere
 * foreshortens, so a point 60° from the middle is drawn at 87% of the radius
 * and is edge-on. Holding the window inside this keeps the legs being flown on
 * the part of the planet that still reads as a surface.
 */
const FOLLOW_FILL = 0.62;

/** A smooth 0→1 over [edge0, edge1] — the limb fade, and the zoom ramps. */
const ramped = (v: number, edge0: number, edge1: number) => {
    const t = clamp((v - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
};

/**
 * A region's core as drawn: on the planet the exact foreshortened ellipse
 * (`capEllipse`); on the sheet an ellipse stretched by the sheet's own scale
 * on the cap's row (`flatScale`: wider toward the top and bottom edges),
 * always facing.
 */

function capOnScreen(v: Vec3, cap: number, cx: number, cy: number, R: number, flat: boolean): CapEllipse {
    if (!flat) return capEllipse(v, cap, cx, cy, R);
    const [across, down] = flatScale(flatCosLat(v[1]));
    return { x: cx + v[0] * R, y: cy - v[1] * R, rx: cap * R * across, ry: cap * R * down, rotation: 0, facing: 1 };
}

/** A region, everything about it that the sphere needs, worked out once. */
interface Placed {
    region: AtlasRegion;
    u: Vec3;
    cap: number;
    /** Angular radius of one topic dot inside this cap. */
    dotAngle: number;
    /** About what a city here will measure, for as long as it has none. */
    roomAngle: number;
    topics: { topic: AtlasTopic; u: Vec3 }[];
}

type Hit = HeldHit<AtlasRegion, AtlasTopic>;

const GlobeMap = forwardRef<GlobeMapHandle, Props>(function GlobeMap({
    regions, selectedId, onSelect, onOpenTopic, matches, dark, themeTint, accent,
    colorMode, hues, trace, journeyStep, playing = false, fullscreen, onToggleFullscreen, controls = true, clearDock = false, children, player,
    pace = DEFAULT_PACE, regionNames = true, capture = null, flat = false, stage,
}, ref) {
    const { t: tr } = useTranslation();
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const wrapRef = useRef<HTMLDivElement>(null);
    const sizeRef = useRef({ w: 0, h: 0 });
    /** Which projection, read by callbacks that are built once. */
    const flatRef = useRef(flat);
    flatRef.current = flat;
    const stageRef = useRef(stage);
    stageRef.current = stage;
    /** How far the stage's slow turn is up to speed, 0 to 1. */
    const stageTurn = useRef(0);
    const sheet = useMemo<Surface>(() => {
        const floor = () => {
            const { w, h } = sizeRef.current;
            return w > 0 && h > 0 ? flatMinK(w, Math.max(1, h - 2 * liftRef.current)) : SHEET.minK;
        };
        return { ...SHEET, get minK() { return floor(); }, get legMinK() { return floor(); } };
    }, []);
    const S = flat ? sheet : GLOBE;
    const surfaceRef = useRef(S);
    surfaceRef.current = S;

    // The camera. Kept in a ref and never in state: it changes every frame
    // while the planet turns, and a React render per frame is a render loop,
    // not an animation. It opens on the land (`homeView.ts`, set below).
    const camRef = useRef({ yaw: 0, pitch: flat ? 0 : EMPTY_PITCH, k: 1 });
    /**
     * Where a move is taking the camera — and the ZOOM is part of it.
     *
     * It was not: a fly-to eased the turn and assigned `k` outright, so every
     * move that also changed the zoom cut it in a single frame while the planet
     * turned smoothly under it. On the ending of a replay that is the whole
     * fault in one line — the globe snaps from the shot the journey held to the
     * shot the course needs and then leisurely turns to face it.
     *
     * `omega` is how hard the camera is pulled, and `kOmega` the zoom's own, so
     * an ending can be softer than a fly-to without either of them being a
     * different kind of move.
     */
    const targetRef = useRef<
        { yaw: number; pitch: number; k?: number; omega?: number; kOmega?: number; course?: boolean } | null
    >(null);
    /**
     * How fast the camera is moving — radians a second in yaw and pitch, and
     * log-zoom a second — whatever it was that moved it.
     *
     * The planet's answer to the sheet's `velRef`, and it is kept for every
     * branch rather than only for the spring: a camera let go of at the end of
     * a replay was being turned by the replay, and the whole point of the arm
     * is that it does not start from nothing.
     */
    const camVelRef = useRef({ yaw: 0, pitch: 0, lk: 0 });
    /** The following camera's zoom speed, in log-zoom a second: its arm's own. */
    const followLkRef = useRef(0);
    const spinRef = useRef(0);
    /** The last frame drawn asked for no other: nothing moving, fading or flying. */
    const stillRef = useRef(false);
    /**
     * The drift starts on, unless the reader has asked for less motion — in which
     * case it must also start OFF rather than merely not move: the control draws
     * itself held down while `spinning` is true, so a reader with reduced motion
     * was shown a Pause button over a planet that was never turning.
     */
    // A sheet does not drift: a map that moves by itself is a map you cannot read.
    const [spinning, setSpinning] = useState(
        () => !flat && !stage && !driftSpent && !motionReduced(),
    );
    // The first planet of the session spends the drift, whether it finished
    // or a hand stopped it: the next visit opens on a still planet.
    useEffect(() => { if (spinning) driftSpent = true; }, []);  // eslint-disable-line react-hooks/exhaustive-deps
    /** When the drift began (`performance.now()`), set on its first frame. */
    const driftT0Ref = useRef<number | null>(null);
    const frameRef = useRef(0);
    /** The one more frame the names asked for once the map holds still. */
    const settleTimer = useRef(0);
    const settledRef = useRef(false);
    const nameFrame = useRef(0);
    /** The camera the last frame was drawn from, and when it last changed. */
    const drawnFrom = useRef({ yaw: NaN, pitch: NaN, k: NaN, at: 0 });
    useEffect(() => () => { window.clearTimeout(settleTimer.current); clearStamps(); }, []);
    const lastFrame = useRef(0);
    const nameAlphaRef = useRef(new Map<number, number>());
    /** How much of each replay stop's name is showing, 0-1. */
    const stopNamesRef = useRef(new Map<number, number>());
    /** Topics whose name stands under its circle, because above had no room. */
    const nameBelowRef = useRef(new Set<number>());
    /** Where each topic's name stands round its circle (`topicNames.ts`), whether
     *  that is inside its city, and the view it was looked for in. `none`: it was
     *  looked for and there is no place for it. */
    const topicSpotsRef = useRef(new Map<number, { view: string; at: NamePlace | null; inside: boolean; none?: boolean }>());
    const lookedAtRef = useRef<{ of: unknown[]; turn: number }>({ of: [], turn: 0 });
    /** Each country's name: its one place (`countryNames.ts`), what that was
     *  worked out from, how far it has faded in and since when it has had room.
     *  `next` is a better place found since, taken once nobody is looking; `hung`,
     *  that its place may be out over its coast, which only a visited one's is. */
    const countryNamesRef = useRef(new Map<number, { of: unknown[]; spot: NameSpot | null; next: NameSpot | null; others: NameSpot[]; hung: boolean; nextHung: boolean; at: number; on: boolean; room: number; frame: number }>());
    const namesHeldRef = useRef(0);
    /** The stage's names there was no room for, each with what was on the picture then. */
    const missedRef = useRef({ of: null as StagePart[] | null, on: null as Terrain | null, at: new Map<string, string>(), homes: new Map<string, number[]>() });
    /** The map is close enough for its cities' names, so no country's is on it. */
    const cityNamesInRef = useRef(false);
    /**
     * The replay, integrated in `coursePaths.ts` — the same arithmetic the flat
     * map flies, because a replay must mean the same thing on both surfaces.
     * Only the route between two topics belongs to this component.
     */
    const flightRef = useRef<Flight>(newFlight());
    /** Whether the camera is riding with the arrow. A ref, because the gesture
     *  handlers clear it and they are bound once. */
    const followRef = useRef(false);
    /** The zoom the following camera is HOLDING — not the one the window asks
     *  for this frame. Null when no replay is being followed. */
    const followKRef = useRef<number | null>(null);
    /** How much of the map's bottom the course player takes, and how far the
     *  disc is lifted for it right now (`framing.ts`). */
    const insetRef = useRef(0);
    const liftRef = useRef(0);
    /** Where the surface switch is, and how far below the middle of its box the framed course
     *  stands to be clear of it (`seatOf`), in a map `w` wide with `h` free above the player and
     *  `room` left under the course. */
    const switchRef = useRef<SwitchBox | null>(null);
    const seatRef = useRef({ dy: 0, w: 0, h: 0, room: 0 });
    /** The same in the map as it is now: one that got shorter by more than that room takes the rest from it. */
    const seatIn = (w: number, h: number) => {
        const s = seatRef.current;
        return Math.max(0, s.dy - Math.max(0, s.h - viewAbove(w, h, insetRef.current).h - (w === s.w ? s.room : 0)));
    };
    /** The sheet as it stood when a traced course was let go. Its middle keeps its height on
     *  screen, so nothing on it moves; turning the camera to a new middle instead would bend all
     *  the land away from that middle. `most` is the tallest the frame has
     *  been since; `lift` at scale `R` is what the zoom takes back, and `left` how much of it
     *  still stands (`liftLeft`). `regions` are the course's own: their names keep their places. */
    const heldRef = useRef<{ w: number; h: number; most: number; lift: number; R: number; left: number; regions: Set<number> | null } | null>(null);
    /** What is still to come of the presses of + and -, as the logarithm of a zoom, and how fast it
     *  is going. A press while one is under way adds to it, so quick ones never queue. */
    const stepRef = useRef<{ left: number; v: number } | null>(null);
    const wasTracingRef = useRef(false);
    const tracedInRef = useRef<Set<number> | null>(null);
    /** The size the last frame was drawn at: a course can go in the same breath as the frame changes. */
    const drawnSizeRef = useRef({ w: 0, h: 0 });

    const [hover, setHover] = useState<Hit | null>(null);
    const [pinned, setPinned] = useState<Hit | null>(null);
    const [anchor, setAnchor] = useState<{ x: number; y: number; r: number } | null>(null);
    const hoverRef = useRef<Hit | null>(null);
    const pinnedRef = useRef<Hit | null>(null);
    const anchorRef = useRef<{ x: number; y: number; r: number } | null>(null);
    /** Everything drawn on the near side this frame, for the pointer to hit. */
    const drawnRef = useRef<{ placed: Placed[]; open: Map<number, Opening> }>({ placed: [], open: new Map() });
    /** Every colour a frame paints, kept until what decides it changes: the
     *  regions, the course hues, the accent or the theme. One set for each colour mode.
     *  Asked per frame it was a status check, a string key and a map lookup
     *  for every circle, which on a phone was a tenth of a replay's frame. */
    const paintRef = useRef<{
        key: readonly unknown[];
        circles: Map<number, { share: number } & Record<AtlasColorMode, string>>;
        grounds: Record<AtlasColorMode, Map<string, Ground>>;
    } | null>(null);
    /** How far the map is from the app's colour (0) to the courses' (1). Null before the first frame. */
    const colourTurn = useRef<number | null>(null);

    // ---- the sphere's own geometry ------------------------------------------
    // Every topic's direction, worked out once per atlas rather than per frame.
    // The offsets come straight out of the flat coordinates the payload already
    // carries, which is what keeps a region's arrangement the same on both
    // surfaces and the globe free on the wire. The planet arrives already turned
    // so its poles are sea (`faceTheReader`, server/globe.js).
    const placed0 = useMemo<Placed[]>(() => regions.map(region => {
        const u = unit3(region.u as Vec3);
        const cap = region.cap;
        const [e1, e2] = tangentBasis(u);
        return {
            region,
            u,
            cap,
            dotAngle: region.radius > 1e-9
                ? Math.max(0.0015, (region.topicRadius / region.radius) * cap * CAP_FILL)
                : 0.0015,
            roomAngle: cap / Math.sqrt(Math.max(1, region.topics.length)),
            topics: region.topics.map(topic => {
                const [ox, oy] = topicOffset(region, topic);
                return { topic, u: capPoint(u, e1, e2, ox, oy, cap) };
            }),
        };
    }), [regions]);

    /** The land: every region's territory, the borders between them and the
     *  coastline — built once per atlas (~0.1 s on a 126-region library), or
     *  traced ahead by a page whose land changes under the reader's eyes. */
    const terrain = useMemo<Terrain>(
        () => {
            const seeds = placed0.map(p => ({ id: p.region.id, u: p.u, cap: p.cap }));
            return buildTerrain(seeds, undefined, tracedLand(seeds));
        },
        [placed0]);

    /**
     * Every country cut into cities of about one size, one per topic
     * (`globeCities.ts`), built off the page's thread and shared by every map
     * of this atlas (`cityBuild.ts`). Null until it arrives: the countries are
     * drawn whole until then, and only a film waits for it (`settled`).
     */
    const cityInput = useMemo(() => {
        const input: CityRegion[] = placed0.map(p => ({
            id: p.region.id, u: p.u, topics: p.topics.map(t => ({ id: t.topic.id, u: t.u })),
        }));
        return { input, key: cityKey(terrain.territories, input) };
    }, [placed0, terrain]);
    const [builtCities, setBuiltCities] = useState<CityMap | null>(() => citiesReady(cityInput.key));
    /** Where the build stands, for `citiesSettled`: a film frames its opening
     *  shot after the cities, or it opens on whole countries and ends on cities. */
    const citiesRef = useRef<{ pending: boolean; built: CityMap | null }>({ pending: false, built: builtCities });
    useEffect(() => {
        let alive = true;
        const ready = citiesReady(cityInput.key);
        setBuiltCities(ready);
        citiesRef.current = { pending: !ready, built: ready };
        if (!ready) {
            citiesFor(terrain.territories, cityInput.input, cityInput.key).then(
                m => { if (alive) { citiesRef.current = { pending: false, built: m }; setBuiltCities(m); } },
                // The countries stay whole.
                () => { if (alive) citiesRef.current = { pending: false, built: null }; });
        }
        return () => { alive = false; };
    }, [cityInput, terrain]);
    // Cities that land while a replay runs wait for it to end: they move every
    // dot to its city's middle, and the route legs with them, under the flight.
    const heldCitiesRef = useRef(builtCities);
    if (journeyStep == null) heldCitiesRef.current = builtCities;
    const cityMap = heldCitiesRef.current;
    /** How far the cities have faded in, 0 to 1. They are built beside the map
     *  and can land seconds after it is drawn; ones that were ready when it
     *  opened are simply there, and so are a film's. */
    const cityFadeRef = useRef(cityMap || capture ? 1 : 0);
    /** Each country's circles and names on their way in or out (`arrive`). */
    const arrivingRef = useRef(new Map<number, { circles: { at: number; on: boolean }; names: { at: number; on: boolean } }>());
    /** Topic by id, for the cities' fill. */
    const topicById = useMemo(() => {
        const m = new Map<number, AtlasTopic>();
        for (const r of regions) for (const t of r.topics) m.set(t.id, t);
        return m;
    }, [regions]);
    /** The usual city's half-width, as an angle: what every circle is sized by. */
    const usualCity = useMemo(() => {
        return middleOf(placed0.map(p => cityMap?.get(p.region.id)?.cityAngle ?? p.roomAngle));
    }, [cityMap, placed0]);
    /** With its country's cities built, a topic's dot sits in the middle of its
     *  city — where the route runs to and the pointer finds it. */
    const placed = useMemo<Placed[]>(() => !cityMap ? placed0 : placed0.map(p => {
        const country = cityMap.get(p.region.id);
        if (!country) return p;
        return { ...p, topics: p.topics.map(t => ({ ...t, u: country.centres.get(t.topic.id) ?? t.u })) };
    }), [placed0, cityMap]);

    /**
     * Where each surface opens (`homeView.ts`): the planet facing the most
     * land, and the sheet with its seam on the least. It opens as it did last
     * time while that is still a good view, so a library that grew is found
     * where it was.
     */
    const home = useMemo(() => {
        const land = placed0.map(p => ({ u: p.u, cap: p.cap }));
        if (flat) return { yaw: flatHomeYaw(land, lastHome('flat')?.yaw), pitch: 0 };
        return landView(land, lastHome('globe')) ?? { yaw: 0, pitch: EMPTY_PITCH };
    }, [placed0, flat]);
    useEffect(() => { if (placed0.length) keepHome(flat ? 'flat' : 'globe', home); }, [placed0, flat, home]);
    const homeRef = useRef(home);
    homeRef.current = home;
    /** The camera has been put somewhere: by the reader, or by a move. Until
     *  then it follows the library's own opening view. */
    const placedCamRef = useRef(false);
    /** The home the camera was last put at, so a new copy of the same atlas
     *  (same places, new objects) does not set it back mid-drift. */
    const homedRef = useRef<{ yaw: number; pitch: number } | null>(null);
    useLayoutEffect(() => {
        if (placedCamRef.current) return;
        const was = homedRef.current;
        if (was && Math.abs(was.yaw - home.yaw) < 1e-9 && Math.abs(was.pitch - home.pitch) < 1e-9) return;
        // On a page's stage new land never turns the planet: the page does.
        if (was && stageRef.current) return;
        homedRef.current = home;
        camRef.current = { yaw: home.yaw, pitch: clamp(home.pitch, -MAX_PITCH, MAX_PITCH), k: camRef.current.k };
    }, [home]);

    // Props the draw loop reads. A ref rather than a closure, so the loop is
    // built once and always sees the current values.
    /**
     * Every topic the traced course reaches, with its own direction on the
     * sphere. Built once per course rather than per frame — the lookup is over
     * every region on the planet, and the draw loop asks for it four times a
     * step.
     *
     * One direction per topic, not two. Carrying the region's centre as well
     * draws the journey somewhere between the two on the zoom's own ramp, which
     * makes the route a function of the camera: the same course has a different
     * shape at every distance, and a leg between two topics of one region grows
     * out of a point as you come in. A place is a place.
     */
    const tracePlaces = useMemo(() => {
        if (!trace) return null;
        const byId = new Map<number, { u: Vec3; regionId: number }>();
        for (const p of placed) {
            for (const t of p.topics) {
                if (!trace.points.has(t.topic.id)) continue;
                byId.set(t.topic.id, { u: t.u, regionId: p.region.id });
            }
        }
        return byId;
    }, [placed, trace]);

    /** Which caps the traced course reaches — what the rest of the map dims by. */
    const tracedRegions = useMemo(() => {
        if (!tracePlaces) return null;
        const ids = new Set<number>();
        for (const p of tracePlaces.values()) ids.add(p.regionId);
        return ids;
    }, [tracePlaces]);
    const onStage = stage?.course ?? null;
    /** Those of them that are mostly another course's: faded with the rest, but for the course's own
     *  cities. None where most of the course stands in such countries: then they are where it is. */
    const visited = useMemo(() => {
        const ids = new Set<number>();
        if (!tracePlaces && onStage == null) return ids;
        let away = 0;
        for (const p of placed) {
            const its = p.topics.filter(t => tracePlaces ? tracePlaces.has(t.topic.id) : t.topic.projectId === onStage).length;
            if (its && its * 2 < p.topics.length + (onStage != null && p.region.projects[0]?.id !== onStage ? 1 : 0)) { ids.add(p.region.id); away += its; }
        }
        if (tracePlaces && away * 2 > tracePlaces.size) ids.clear();
        return ids;
    }, [placed, tracePlaces, onStage]);

    const live = useRef({
        placed, terrain, selectedId, matches, colorMode, hues, onSelect, onOpenTopic,
        trace, journeyStep, playing, tracePlaces, tracedRegions, visited, pace, regionNames, cityMap, topicById,
    });
    live.current = {
        placed, terrain, selectedId, matches, colorMode, hues, onSelect, onOpenTopic,
        trace, journeyStep, playing, tracePlaces, tracedRegions, visited, pace, regionNames, cityMap, topicById,
    };
    /** Canvas pixels per CSS pixel — set by the sizing observer, read by the
     *  draw, so the two can never scale by different numbers. */
    const dprRef = useRef(captureRatio(capture, 0));

    // ---- palette -------------------------------------------------------------
    // Resolved once per theme, never per frame: `getComputedStyle` forces style
    // resolution, and doing that inside a draw call turns a turn into thrash.
    // Read from `utils/themeSurfaces.ts`, the page's own ramp, so the map
    // cannot disagree with the page about what it is made of. The planet's body is
    // the sea, in the theme's tint, and its limb is that sea a little darker.
    const staged = !!stage;
    const palette = useMemo(() => {
        let accentRgb = dark ? '96 165 250' : '37 99 235';
        if (typeof getComputedStyle === 'function') {
            const raw = getComputedStyle(document.documentElement).getPropertyValue('--accent-rgb').trim();
            if (raw) accentRgb = raw;
        }
        const acc = (a: number) => `rgba(${accentRgb.split(/\s+/).join(',')},${a})`;
        const s = atlasSurfaces(dark);
        const { ink, lit, rim } = s;
        const grid = s.globeGrid;
        const rgba = (hexColor: string, a: number) => {
            const n = parseInt(hexColor.slice(1), 16);
            return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
        };
        // The SEA is the hue the learner chose for their page, the tint, and
        // never a colour named here: a blue chosen in code would paint a pink
        // theme's ocean slate-blue. With no tint it is the theme's own slate,
        // never the app's colour. Quiet, and at the page's end of the land's ladder
        // (`terraSea`), so it never outshines the countries, never meets one
        // however proven, and takes no colour mode.
        const seaLit = terraSea({ dark, tint: themeTint, untinted: dark ? rungMix('800', '700', 0.3) : rung('200') });
        // Gently: a heavier limb sinks the planet's edge into a dark canvas,
        // and is a dirty rim on a light one.
        const seaShade = darken(seaLit, dark ? 0.25 : 0.08);
        // A waterline is the sea drawn a little deeper, not a line of ink.
        const waterline = rgba(darken(seaShade, 0.3), 0.5);
        // Behind the planet on a dark page: near-black, so a sea in the
        // learner's colour stands off the canvas instead of the page's own
        // dark blue-grey swallowing the whole body.
        const page = dark ? darken(s.surface, 0.65) : s.surface;
        // What parts one piece of land from the next.
        const ground = terraGround(seaLit, dark), deep = dark ? page : darken(ground, 0.6);
        const lines = landLines(dark, ink, lit);
        return {
            air: accentRgb.split(/\s+/).map(Number) as [number, number, number], page, deep, ink, lit, mark: dark ? ink : lit, grid, rim, acc, seaLit, seaShade, waterline,
            // Bare ground: what a territory is before its colour, and what a
            // set-aside one fades to. The sea's hue nearly grey, on the land's
            // side of the water (`terraGround`). Deeper on a light stage, where the
            // white points of topics still to write stand on it.
            ground: staged && !dark ? darken(ground, 0.12) : ground,
            // What another course's land fades to where one is being made: to light on a light page, or its colour turns muddy.
            veil: dark ? ground : lit,
            border: lines.border,
            coast: lines.coast,
            // Shallow water is PALER than the open sea, as it is from the air.
            shallows: rgba(lit, 0.35),
            // The planet's shade is the SEA's own deep tone, not the page's neutral: a
            // grey veil over a white planet is what read as dirty. `dusk` is the shadow behind it on a light page.
            dusk: (parseColour(darken(ground, 0.72)) ?? [70, 70, 70]) as [number, number, number],
            shadeClear: rgba(seaShade, 0),
            shadeDeep: rgba(seaShade, 0.55),
        };
    }, [dark, themeTint, accent, staged]);

    /** Screen pixels per unit: the planet's radius, or on the sheet the size of
     *  one `flatXY` unit. At `k` 1 the sheet FILLS the frame, never sits in it
     *  with dark bars beside or above it: where the frame is shaped unlike the
     *  sheet, the sheet's ends are cut, and a drag sideways wraps round to
     *  them (`flatUnit`). Only a frame narrower than the sheet may zoom out
     *  past that, to the world's whole width (`flatMinK`). */
    const radius = useCallback(() => {
        const { w, h } = sizeRef.current;
        const k = camRef.current.k;
        if (flatRef.current) {
            const tall = Math.max(1, h - 2 * liftRef.current);
            return flatUnit(w, tall) * k || 1;
        }
        return discView(w, h, liftRef.current).side * BASE_FILL * k || 1;
    }, []);
    const atRest = useCallback((px: number) => {
        const R = radius(), cam = camRef.current, to = targetRef.current, v = camVelRef.current;
        const left = to ? Math.hypot(to.yaw - cam.yaw, to.pitch - cam.pitch, to.k == null ? 0 : Math.log(to.k / cam.k)) * R : 0;
        return left < px && Math.hypot(v.yaw, v.pitch, v.lk) * R < px * 2 && !citiesRef.current.pending
            && live.current.cityMap === citiesRef.current.built && (!live.current.cityMap || cityFadeRef.current >= 1);
    }, [radius]);

    /**
     * The zoom at which a place `reach` radians from the middle sits
     * `FOLLOW_FILL` of the way to the frame's nearer edge — how a course or a
     * replay's window is framed. On the planet such a place is drawn
     * `R · sin(reach)` from the middle (and past a right angle it is round the
     * back however far out you go); on the sheet's undistorted middle a radian
     * is about one unit. By the lift the map has now, but for one that goes
     * with the move this is asked for (`heldRef`).
     */
    const reachK = useCallback((reach: number, lift = heldRef.current ? 0 : liftRef.current) => {
        if (!flatRef.current) return (FOLLOW_FILL * 0.5) / (BASE_FILL * Math.sin(Math.min(reach, Math.PI / 2)));
        const { w, h } = sizeRef.current;
        const { side } = discView(w, h, lift);
        const k1 = flatUnit(w, Math.max(1, h - 2 * lift)) || 1;
        return (FOLLOW_FILL * 0.5 * side) / (k1 * Math.max(reach, 1e-6));
    }, []);

    /** A pitch the surface allows at zoom `k`. */
    const pitchAt = useCallback((pitch: number, k: number) => {
        const lim = flatRef.current ? sheetPitch(k) : MAX_PITCH;
        return clamp(pitch, -lim, lim);
    }, []);

    const requestDraw = useCallback(() => {
        if (frameRef.current) return;
        frameRef.current = requestAnimationFrame(() => {
            frameRef.current = 0;
            drawRef.current();
        });
    }, []);

    const onInset = useCallback((px: number) => {
        if (px === insetRef.current) return;
        insetRef.current = px;
        requestDraw();
    }, [requestDraw]);

    const onSwitch = useCallback((box: SwitchBox | null) => { switchRef.current = box; }, []);

    /** Stop whatever the camera was doing by itself. Any real input wins —
     *  including a hand taken to the planet mid-replay, which hands the camera
     *  back and leaves the replay running where the reader left it. */
    const takeCamera = useCallback(() => {
        targetRef.current = null;
        stepRef.current = null;
        // A camera the reader has taken hold of carries nothing over: a drag
        // that ends does not fling the planet, and the flick that IS meant to
        // is `spinRef`, thrown on purpose by the release.
        camVelRef.current = { yaw: 0, pitch: 0, lk: 0 };
        spinRef.current = 0;
        followRef.current = false;
        followKRef.current = null;
        setSpinning(false);
        // The reader has put the camera somewhere: a fresh copy of the atlas
        // (the cached one replaced, a region renamed) must not take it home.
        placedCamRef.current = true;
        stageTurn.current = 0;
        stageRef.current?.onTake();
    }, []);

    const dismissCard = useCallback(() => {
        setHover(null); setPinned(null); setAnchor(null);
        hoverRef.current = null; pinnedRef.current = null; anchorRef.current = null;
        requestDraw();
    }, [requestDraw]);

    // ---- picking -------------------------------------------------------------
    // Done on the SPHERE, not in screen space: the pointer is unprojected onto
    // the near surface and compared by angle. That is exact, it can only ever
    // hit something facing the reader (the far side is simply not on the
    // sphere point the pointer maps to), and it costs one pass over the drawn
    // regions rather than a projection of every topic per pointermove.
    /** Which direction in the library a screen point is over, or null when the
     *  pointer is beside the planet rather than on it. */
    const worldAt = useCallback((px: number, py: number): Vec3 | null => {
        const { w, h } = sizeRef.current;
        const R = radius();
        const { cx, cy } = discView(w, h, liftRef.current);
        const nx = (px - cx) / R, ny = -(py - cy) / R;
        const cam = camRef.current;
        if (flatRef.current) {
            // The sheet has no closed-form inverse: Newton's method finds the
            // longitude and latitude, and null means beside the sheet.
            const at = flatLonLat(nx, ny);
            return at ? unrotate(viewOfLonLat(at[0], at[1]), cam.yaw, cam.pitch) : null;
        }
        const r2 = nx * nx + ny * ny;
        if (r2 > 1) return null;
        return unrotate([nx, ny, Math.sqrt(1 - r2)], cam.yaw, cam.pitch);
    }, [radius]);

    /**
     * What is under the pointer: the country while it is closed, and once it is
     * open the topic, anywhere in its city and not only on its circle. A topic
     * a search found shows its circle in a closed country too, so its city
     * answers for it there as well, and so does a stop's on a picked course.
     */
    const pick = useCallback((px: number, py: number): Hit | null => {
        if (stageRef.current) return null;
        const world = worldAt(px, py);
        if (!world) return null;                       // off the planet
        const { placed: all, open } = drawnRef.current;
        const owner = live.current.terrain.ownerAt(world);
        const p = owner === OCEAN ? undefined : all.find(x => x.region.id === owner);
        const country = p && live.current.cityMap?.get(p.region.id);
        const opening = (p && open.get(p.region.id)) ?? CLOSED;
        const isOpen = (country ? opening.ground : opening.circles) > 0.5;
        const { matches: found, tracePlaces: stops } = live.current;
        if (p && (isOpen || found || stops)) {
            // With no cities (still being built, or they could not be) the
            // nearest topic answers for the ground round it.
            const near = (x: Placed['topics'][number]) => x.u[0] * world[0] + x.u[1] * world[1] + x.u[2] * world[2];
            const id = country ? cityAt(country, world)
                : p.topics.reduce((a, b) => (near(b) > near(a) ? b : a), p.topics[0])?.topic.id;
            const t = p.topics.find(x => x.topic.id === id);
            if (t && (isOpen || found?.has(t.topic.id) || stops?.has(t.topic.id))) return { kind: 'topic', region: p.region, topic: t.topic };
        }
        // The ground under the pointer belongs to exactly one territory, or to
        // the sea — the same rule that drew it, asked at this one point.
        return p ? { kind: 'region', region: p.region, topic: null } : null;
    }, [radius, worldAt]);

    /** Where on screen the open card should point. */
    const anchorFor = useCallback((hit: Hit) => {
        const { w, h } = sizeRef.current;
        const R = radius();
        const { cx, cy } = discView(w, h, liftRef.current);
        const cam = camRef.current;
        const flat = flatRef.current;
        const p = live.current.placed.find(x => x.region.id === hit.region.id);
        if (!p) return null;
        if (hit.kind === 'topic') {
            const t = p.topics.find(x => x.topic.id === hit.topic.id);
            if (!t) return null;
            const v = rotate(t.u, cam.yaw, cam.pitch, flat);
            const s = project(v, cx, cy, R);
            // Clear of the city, not only of its circle: the city is what is pointed at.
            const city = (live.current.cityMap?.get(p.region.id)?.cityAngle ?? 0) * R;
            return { x: s.x, y: s.y, r: Math.max(4, p.dotAngle * R, Math.min(city * 1.15, 90)) };
        }
        const v = rotate(p.u, cam.yaw, cam.pitch, flat);
        const e = capOnScreen(v, p.cap, cx, cy, R, flat);
        return { x: e.x, y: e.y, r: e.ry };
    }, [radius]);

    // ---- the frame -----------------------------------------------------------
    const drawRef = useRef<() => void>(() => { });
    drawRef.current = () => {
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext('2d');
        if (!canvas || !ctx) return;
        const { w, h } = sizeRef.current;
        if (!w || !h) return;

        const now = performance.now();
        const rawMs = lastFrame.current ? now - lastFrame.current : 0;
        const dt = lastFrame.current ? Math.min(0.05, rawMs / 1000) : 0.016;
        // The same clock in milliseconds, with the idle gaps taken out of it:
        // time that passed while nothing was drawn is not time anything
        // travelled through, and this loop stops between beats on purpose.
        const frameMs = rawMs > 0 && rawMs < IDLE_GAP_MS ? rawMs : 0;
        lastFrame.current = now;
        const reduceMotion = motionReduced();
        const cam = camRef.current;
        // Where the camera was when this frame began, so that however it ends
        // up being moved — by the replay, by a flick, by the drift — the speed
        // it was travelling at is known to whatever moves it NEXT. That is what
        // makes the ending of a replay a continuation rather than a new move.
        const wasAt = { yaw: cam.yaw, pitch: cam.pitch, k: cam.k };
        let sprung = false;
        let moving = false;
        /** Under a press of + or -: nothing turns, so the topics keep their names, as they do under the wheel. */
        let zooming = false;

        // ---- the replay's flight, settled BEFORE anything is painted --------
        //
        // Where the arrow is decides where the camera is, so it cannot be
        // worked out halfway down the draw: the planet would be turned by one
        // frame's reading and the arrow drawn from the next one's.
        const {
            trace: tracing, journeyStep: stepNow, playing: playingNow, tracePlaces: traceAt,
            tracedRegions: tracedIn, visited: visits, pace: paceNow,
        } = live.current;
        // A course let go leaves the sheet exactly where it is: camera, scale and middle. The
        // player gives its room back and the phone's list grows, and the lift takes the difference
        // in the frame's height (`liftAt`), so all of the land stands still. The middle goes back
        // to the frame's own only with a move the reader asks for: the zoom takes the lift back as
        // it goes (`zoomTo`), a flight or a new course eases it away below.
        if (wasTracingRef.current && !tracing) seatRef.current = { dy: 0, w: 0, h: 0, room: 0 };
        if (flatRef.current && wasTracingRef.current && !tracing) {
            heldRef.current = { ...drawnSizeRef.current, most: drawnSizeRef.current.h, lift: liftRef.current, R: radius(), left: 1, regions: tracedInRef.current };
            // The flight to the course ends with it; one asked for since is the reader's.
            if (targetRef.current?.course) targetRef.current = null;
            spinRef.current = 0;
            camVelRef.current = { yaw: 0, pitch: 0, lk: 0 };
        }
        wasTracingRef.current = !!tracing;
        tracedInRef.current = tracedIn;
        const stood = heldRef.current;
        if (stood && (tracing || targetRef.current || !flatRef.current)) heldRef.current = null;
        else if (stood && (stood.w !== w || stood.h !== h)) {
            // Another width is a frame of its own to fill. The list opening and closing under a map
            // of the same width moves nothing, unless the map is now taller than the course left it
            // and the sheet ends above its foot: then the middle is eased back.
            if (stood.w !== w) {
                heldRef.current = null;
                liftRef.current = 0;
            } else {
                const { cy } = discView(w, stood.h, liftRef.current);
                liftRef.current = liftAt(h, cy);
                const R = radius(), bare = h > stood.most && cy + FLAT_HALF_H * R < h - 1;
                heldRef.current = bare ? null : { ...stood, h, most: Math.max(stood.most, h), lift: liftRef.current, R, left: 1 };
            }
        }
        drawnSizeRef.current = { w, h };
        const flown = advanceFlight(flightRef.current, tracing, stepNow, frameMs, reduceMotion, paceNow);
        if (!flown) followKRef.current = null;
        const flying = flown?.flying ?? false;

        // ---- and then the camera FOLLOWS it --------------------------------
        //
        // Two decisions, on a camera that can only turn. WHERE it points is the spherical mean of a WINDOW of the
        // journey - the place the eye is at now and the next few it is going
        // to, each fading in and out by weight - so the target moves
        // continuously and a turn runs across several legs instead of
        // restarting at each one. HOW MUCH it holds is settled once per step
        // and then defended by a dead band, because the room the next few steps
        // need is a fact about the journey, and asking it every frame makes it
        // a fact about the camera, which breathes.
        //
        // And the eye is NOT the arrow: it runs the same journey at one step
        // per beat while the arrow crosses its leg in 72% of the beat and then
        // waits, so the planet keeps turning through every arrival instead of
        // stopping dead on each one.
        if (tracing && flown && traceAt && followRef.current && stepNow != null && flown.landed > 0) {
            const placeOf = (step: number) => traceAt.get(tracing.journey[step - 1]) ?? null;
            const at = flown.eyeAt;
            const leaving = Math.floor(at);
            const from = placeOf(leaving);
            const to = placeOf(leaving + 1);
            // Where the eye is between two topics: along the great circle
            // joining them, which is the chord of the leg rather than its
            // curve — a difference of the bulge, never enough to frame
            // differently.
            const eye = from && to
                ? slerp(from.u, to.u, clamp(at - leaving, 0, 1))
                : from?.u ?? null;
            if (eye) {
                const seen: { u: Vec3; w: number }[] = [{ u: eye, w: 1 }];
                for (let step = leaving - 1; step <= leaving + LOOK_AHEAD; step++) {
                    if (step < 1 || step > tracing.journey.length) continue;
                    const p = placeOf(step);
                    if (!p) continue;
                    const away = step - at;
                    const weight = away < 0
                        ? clamp(1 + away, 0, 1)
                        : clamp((LOOK_AHEAD - away) / Math.max(1e-6, LOOK_AHEAD - 1), 0, 1);
                    if (weight > 0) seen.push({ u: p.u, w: weight });
                }
                const middle = meanDirection(seen) ?? eye;

                // The room the journey needs, measured once per STEP from the
                // topics themselves: the widest weighted angle from the
                // window's own middle, turned into a zoom by the projection's
                // own arithmetic - a point `reach` radians off the middle is
                // drawn `R * sin(reach)` from the centre of the disc.
                const room: { u: Vec3; w: number }[] = [];
                for (let step = leaving; step <= leaving + FIT_AHEAD; step++) {
                    if (step < 1 || step > tracing.journey.length) continue;
                    const p = placeOf(step);
                    if (!p) continue;
                    const ahead = step - leaving;
                    room.push({ u: p.u, w: ahead <= 1 ? 1 : clamp((FIT_AHEAD - ahead) / (FIT_AHEAD - 1), 0, 1) });
                }
                const roomMiddle = meanDirection(room) ?? middle;
                let reach = 0;
                for (const p of room) reach = Math.max(reach, p.w * angleBetween(roomMiddle, p.u));
                // A window with no room in it is the END of the journey, not a
                // reason to close in: on the last step there is nothing ahead,
                // so the window is one point and `reach` is zero. Reading that
                // as "this needs no room" pushed the planet in to `FOLLOW_K` on
                // the final topic and held it there for the hold, and then the
                // ending pulled straight back out.
                //
                // So the shot stands — and it is the shot the planet is IN, not
                // the one the last window asked for: the final leg's pull
                // inward is usually still travelling, and it would spend the
                // whole hold creeping closer only to be reversed a second
                // later. The sheet's fix, for the sheet's measured reason.
                // Over when the ARROW has landed on the last topic, not when the
                // eye catches up with it: the eye trails by the landing's share
                // of a beat, and for all of that the window still holds the
                // final leg and still asks to close in on it. The sheet's rule,
                // for the sheet's measured reason.
                const ended = reach <= 1e-4 || flown.landed >= tracing.journey.length;
                const fit = ended ? cam.k : reachK(reach);
                // …and the end of the journey goes straight through the dead
                // band, which is there to stop the camera correcting itself
                // over a difference too small to be worth a move. There is
                // nothing left to correct toward.
                // …nor to `legMinK`/`followK`, which are what a LEG may ask
                // for and there is no leg left to ask.
                const need = ended ? fit : clamp(fit, S.legMinK, S.followK);
                const held = followKRef.current;
                const hold = ended || held == null
                    || need < held / ZOOM_DEAD_OUT || need > held * ZOOM_DEAD_IN
                    ? need : held;
                followKRef.current = hold;

                // A turn, not a pan: the yaw and pitch that bring the window's
                // middle to face the reader, unwrapped to the nearest
                // equivalent so a journey crossing the back of the planet takes
                // the short way round rather than unwinding a whole revolution.
                const want = faceOn(middle);
                const wrapped = want.yaw + Math.round((cam.yaw - want.yaw) / (Math.PI * 2)) * Math.PI * 2;
                const ease = reduceMotion ? 1 : 1 - Math.exp(-FOLLOW_OMEGA * dt);
                cam.yaw += (wrapped - cam.yaw) * ease;
                cam.pitch += (pitchAt(want.pitch, cam.k) - cam.pitch) * ease;
                // The zoom swings in LOG space, because zoom is a ratio:
                // halfway between 3.4 and 1.2 is 2.0, not 2.3. And on the arm,
                // never an ease: the held shot is a step function of the
                // journey, and an ease answers a step with a step in its SPEED.
                // On the sheet, whose zoom range is four times the planet's,
                // that was the zoom going from creeping to racing in one frame
                // (×15, `tools/harness/cam-trace.mjs`).
                // A journey that has ended takes the zoom's momentum with it:
                // coasting on is a picture creeping toward a leg nobody is
                // going to fly.
                if (ended || reduceMotion) followLkRef.current = 0;
                if (reduceMotion) cam.k = clamp(hold, S.minK, S.maxK);
                else {
                    const kOmega = hold < cam.k ? ZOOM_OUT_OMEGA : ZOOM_IN_OMEGA;
                    const sk = spring(Math.log(cam.k), followLkRef.current, Math.log(hold), kOmega, dt);
                    cam.k = clamp(Math.exp(sk.x), S.minK, S.maxK);
                    followLkRef.current = sk.v;
                }
                targetRef.current = null;
                spinRef.current = 0;
                moving = true;
            }
        }

        // The camera: following a replay wins, then a fly-to, then a flick, then
        // the idle drift. One clock for all of them, in seconds, because a share
        // per FRAME is a different speed on every machine.
        const target = followRef.current && flown ? null : targetRef.current;
        // A press of + or - gives way to any other move. Its first frame after a rest moves
        // nothing (`rawMs` is 0 there), and a slow screen's long frames still carry it on.
        const pressed = stepRef.current;
        if (pressed && (target || (followRef.current && flown))) stepRef.current = null;
        else if (pressed) {
            const s = reduceMotion ? { x: 0, v: 0 } : spring(-pressed.left, pressed.v, 0, STEP_OMEGA, Math.min(rawMs, 100) / 1000);
            const done = Math.abs(s.x) < 1e-3;
            zoomTo(cam.k * Math.exp(pressed.left + (done ? 0 : s.x)));
            stepRef.current = done ? null : { left: -s.x, v: s.v };
            zooming = true;
        }
        if (target) {
            // On a SPRING, never an exponential ease.
            // An ease is fastest on its first frame and slower every frame
            // after, so it cannot begin a move gently and cannot take over one
            // already in progress: the camera that has spent half a minute
            // riding a replay is travelling, and an ease throws that away and
            // starts its own move at full speed. The arm carries it across
            // instead (`cameraSpring.ts`, shared with the sheet).
            const omega = target.omega ?? EASE_OMEGA;
            const vel = camVelRef.current;
            let zoomed = true;
            if (reduceMotion) {
                cam.yaw = target.yaw; cam.pitch = target.pitch;
                if (target.k != null) cam.k = clamp(target.k, surfaceRef.current.minK, surfaceRef.current.maxK);
                camVelRef.current = { yaw: 0, pitch: 0, lk: 0 };
            } else {
                const sy = spring(cam.yaw, vel.yaw, target.yaw, omega, dt);
                const sp = spring(cam.pitch, vel.pitch, target.pitch, omega, dt);
                cam.yaw = sy.x;
                cam.pitch = sp.x;
                let lkV = vel.lk;
                // The zoom travels with the turn, in LOG space, because zoom is
                // a ratio — halfway between 3.4 and 1.2 is 2.0, not 2.3 — and
                // it is the same rule the following camera holds itself to. A
                // move that eases the turn and assigns the zoom is two moves,
                // one of which takes a single frame.
                if (target.k != null) {
                    // Aimed inside the range as it is NOW: the sheet's floor
                    // follows the frame, and a target left under a floor that
                    // rose would be chased forever and never arrive.
                    const goal = clamp(target.k, surfaceRef.current.minK, surfaceRef.current.maxK);
                    const sk = spring(Math.log(cam.k), vel.lk, Math.log(goal),
                        target.kOmega ?? omega, dt);
                    cam.k = clamp(Math.exp(sk.x), surfaceRef.current.minK, surfaceRef.current.maxK);
                    lkV = sk.v;
                    zoomed = Math.abs(Math.log(goal / cam.k)) < 1e-3 && Math.abs(sk.v) < 1e-3;
                }
                camVelRef.current = { yaw: sy.v, pitch: sp.v, lk: lkV };
                zoomed = zoomed && Math.hypot(sy.v, sp.v) < 1e-3;
            }
            sprung = true;
            if (zoomed && Math.abs(target.yaw - cam.yaw) < 1e-4 && Math.abs(target.pitch - cam.pitch) < 1e-4) {
                cam.yaw = target.yaw; cam.pitch = target.pitch;
                if (target.k != null) cam.k = clamp(target.k, surfaceRef.current.minK, surfaceRef.current.maxK);
                camVelRef.current = { yaw: 0, pitch: 0, lk: 0 };
                targetRef.current = null;
            } else moving = true;
        } else if (Math.abs(spinRef.current) > SPIN_FLOOR) {
            cam.yaw += spinRef.current * dt;
            spinRef.current *= Math.exp(-SPIN_DECAY * dt);
            moving = true;
        } else if (stageRef.current && !reduceMotion && (stageRef.current.drift || stageTurn.current > 0)) {
            // Up to speed and to rest again softly: the page stops it before it changes the land.
            stageTurn.current = clamp(stageTurn.current + (stageRef.current.drift ? dt : -dt) / STAGE_EASE_S, 0, 1);
            const f = stageTurn.current;
            cam.yaw += IDLE_SPIN * f * f * (3 - 2 * f) * dt;
            moving = true;
        } else if (spinning && !reduceMotion && !pinnedRef.current) {
            spinRef.current = 0;
            // A few seconds from the first frame it turned, the last of them
            // easing to a stop, and then it is over: the drift says "this is a
            // planet" once, it is not a screensaver.
            const t0 = (driftT0Ref.current ??= now);
            const left = DRIFT_MS - (now - t0);
            if (left > 0) {
                const f = left >= DRIFT_EASE_MS ? 1 : 0.5 - 0.5 * Math.cos(Math.PI * (left / DRIFT_EASE_MS));
                cam.yaw += IDLE_SPIN * f * dt;
                moving = true;
            } else {
                setSpinning(false);
            }
        } else {
            spinRef.current = 0;
        }
        // Whatever moved it, that is how fast it is going. The spring keeps its
        // own exact velocity; everything else — the replay, a flick, the drift
        // — is read off the frame it just drew.
        if (!sprung && dt > 0) {
            camVelRef.current = {
                yaw: (cam.yaw - wasAt.yaw) / dt,
                pitch: (cam.pitch - wasAt.pitch) / dt,
                // A press of + or - keeps its own speed: a flight that took it over would first
                // zoom on the way the press was going.
                lk: pressed ? 0 : Math.log(cam.k / wasAt.k) / dt,
            };
        }
        // Zooming the sheet out straightens it: the tip a close view allowed is
        // taken back as the zoom falls (`sheetPitch`).
        if (flatRef.current) cam.pitch = pitchAt(cam.pitch, cam.k);

        // While a course is traced the disc rises into the box above the
        // player's strip (`framing.ts`), eased so the planet slides up as the
        // player arrives instead of jumping.
        const seated = flatRef.current ? seatIn(w, h) : 0;
        const liftGoal = tracing || stageRef.current ? viewAbove(w, h, stageRef.current?.inset ?? insetRef.current).lift - seated : heldRef.current ? liftRef.current : 0;
        if (liftRef.current !== liftGoal) {
            const e = reduceMotion || stageRef.current ? 1 : 1 - Math.exp(-LIFT_OMEGA * dt);
            const R = radius();
            liftRef.current += (liftGoal - liftRef.current) * e;
            if (Math.abs(liftGoal - liftRef.current) < 0.5) liftRef.current = liftGoal;
            else moving = true;
            // A lift going with no move of the camera keeps the land its size: a zoom is a share of
            // the box the lift leaves, and that box grows.
            if (flatRef.current && !tracing && !targetRef.current) {
                cam.k = clamp(R / flatUnit(w, Math.max(1, h - 2 * liftRef.current)), surfaceRef.current.minK, surfaceRef.current.maxK);
                cam.pitch = pitchAt(cam.pitch, cam.k);
            }
        }
        // The sheet's floor follows the frame (`flatMinK`), lift included, so
        // it is read after the lift moved: a phone turned on its side, or the
        // player's strip rising, can lift it above a zoom the reader chose on
        // a narrower frame, and a zoom left under it would draw the sheet as
        // an island with bands on every side.
        if (flatRef.current) {
            const floor = surfaceRef.current.minK;
            if (cam.k < floor - 1e-9) {
                cam.k = floor;
                camVelRef.current = { ...camVelRef.current, lk: 0 };
                followLkRef.current = 0;
            }
        }
        const R = radius();
        const { cx, cy } = discView(w, h, liftRef.current);
        // The camera's rotation, unrolled once per frame: the land is tens of
        // thousands of points and the library thousands of topics, and
        // `rotate` recomputes four trig calls a call. `turn` is `rotate` with
        // them hoisted, the same arithmetic in the same order.
        const cY = Math.cos(cam.yaw), sY = Math.sin(cam.yaw);
        const cP = Math.cos(cam.pitch), sP = Math.sin(cam.pitch);
        const flat = flatRef.current;
        const turn = (u: Vec3): Vec3 => {
            const x1 = u[0] * cY - u[1] * sY;
            const y1 = u[0] * sY + u[1] * cY;
            const vy = u[2] * cP - y1 * sP, vz = u[2] * sP + y1 * cP;
            if (flat) {
                const [x, y] = flatXY(Math.atan2(x1, vz), Math.asin(clamp(vy, -1, 1)));
                return [x, y, 1];
            }
            return [x1, vy, vz];
        };
        const dpr = dprRef.current;
        // The canvas is not laid out by the document, so `ui_scale` only reaches
        // the labels if the map asks for it. Same cadence as the pixel ratio.
        refreshRootFontScale();
        const detail = ramped(cam.k, S.fadeStart, S.fadeFull);
        const {
            placed: all, terrain, selectedId: selected, matches: matched,
            colorMode: paint, hues: courseHue, regionNames: namesWanted,
        } = live.current;
        const showNames = regionNamesShown(namesWanted, !!tracing);
        const hushed = !!tracing && replayHushes(stepNow, tracing.journey.length, playingNow);
        const { acc } = palette;
        // The app's colour and the courses' run into each other. A film has one of them, from its first frame.
        const goal = paint === 'course' ? 1 : 0, was = colourTurn.current;
        const turned = was === null || reduceMotion || capture ? goal : was + clamp(goal - was, -dt / COLOUR_TURN_S, dt / COLOUR_TURN_S);
        colourTurn.current = turned;
        const recolouring = turned !== goal, toCourse = turned * turned * (3 - 2 * turned);
        const inTurn = (app: string, course: string) => (app === course ? app : mixCss(app, course, toCourse));
        const paintKey = [all, courseHue, accent, dark] as const;
        let paints = paintRef.current;
        if (!paints || paints.key.some((x, i) => x !== paintKey[i])) {
            paints = { key: paintKey, circles: new Map(), grounds: { mastery: new Map(), course: new Map() } };
            paintRef.current = paints;
        }
        const { circles: circlePaints, grounds: groundPaints } = paints;
        /** The grounds between the two colours, for this frame alone. */
        const between = new Map<string, GroundNow>();
        /** How far a topic is, and the colour that fills its circle in each colour mode. */
        const circlePaint = (topic: AtlasTopic) => {
            let known = circlePaints.get(topic.id);
            if (!known) {
                const hue = courseHue.get(topic.projectId);
                known = { share: topicShare(topic), mastery: proofColor(hue, 'mastery', accent, dark), course: proofColor(hue, 'course', accent, dark) };
                circlePaints.set(topic.id, known);
            }
            return known;
        };
        const proofOf = (topic: AtlasTopic): string => {
            const known = circlePaint(topic);
            return recolouring ? inTurn(known.mastery, known.course) : known[paint];
        };
        const groundIn = (key: string, topics: () => GroundTopic[], projects: { id: number; count: number }[]): GroundNow => {
            const one = (mode: AtlasColorMode) => {
                const kept = groundPaints[mode];
                let known = kept.get(key);
                if (!known) {
                    if (kept.size > 4000) kept.clear();
                    kept.set(key, known = groundOf(topics(), projects, mode, courseHue, accent, dark));
                }
                return known;
            };
            if (!recolouring) return one(paint);
            let mixed = between.get(key);
            if (!mixed) {
                const app = one('mastery'), course = one('course');
                // A city's colour is mixed when it is asked for: far out none is, and one of the two may not know it.
                const city = (id: number) => { const a = app.cities.get(id), c = course.cities.get(id); return a && c && inTurn(a, c); };
                between.set(key, mixed = { country: inTurn(app.country, course.country), cities: { get: city } });
            }
            return mixed;
        };
        // A replay tells the course as it was: a topic it has not reached yet is
        // not finished yet, and fills as the arrow comes in to land on it. The
        // last one too: the step is at the end before the arrow is.
        const replaying = !!tracing && !!flown && stepNow != null && flown.landed < tracing.journey.length;
        const stepAt = new Map<number, number>();
        if (replaying) tracing!.journey.forEach((id, i) => stepAt.set(id, i));
        const shareOf = (topic: AtlasTopic): number => {
            const step = stepAt.get(topic.id);
            // …and one it never reaches was not begun yet, as far as the dates say.
            const share = circlePaint(topic).share;
            if (step === undefined) return replaying && traceAt?.has(topic.id) && share < 1 ? 0 : share;
            if (step < flown!.landed) return 1;
            return step === flown!.landed && flown!.inAir ? clamp((flown!.frac - 0.55) / 0.45, 0, 1) : 0;
        };
        const groundPaint = (region: AtlasRegion): GroundNow => {
            let key = `${region.id}`;
            // Every topic of the course, not only the ones on the route: the
            // ones it never reaches read as not begun while it replays.
            if (replaying) for (const t of region.topics) if (stepAt.has(t.id) || traceAt?.has(t.id)) key += `,${t.id}:${shareOf(t).toFixed(2)}`;
            return groundIn(key, () => region.topics.map(t => ({ id: t.id, projectId: t.projectId, share: shareOf(t) })), region.projects);
        };
        /** The ground of a topic as in a country of its own course alone: that course's colour, as far as the topic is. */
        const ownPaint = (topic: AtlasTopic): string => {
            const share = shareOf(topic);
            return groundIn(`own${topic.projectId}:${share.toFixed(2)}`, () => [{ id: topic.id, projectId: topic.projectId, share }],
                [{ id: topic.projectId, count: 1 }]).country;
        };
        /** How much of a topic's ground has its colour: all of it, but for what a stage's course is still to write. */
        const colourOf = (t: AtlasTopic): number => (stageRef.current?.written && t.projectId === stageRef.current.course ? stageRef.current.written(t.id) : 1);
        const focus = hoverRef.current || pinnedRef.current;
        const carded = pinnedRef.current || focus;

        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.fillStyle = palette.page;
        ctx.fillRect(0, 0, w, h);
        if (dark && !flat) drawAir(ctx, w, h, cx, cy, R, palette.air);
        else if (!flat) drawFall(ctx, cx, cy, R, palette.dusk);

        // ---- the body. Two tones on a radial gradient offset toward the
        // light, and nothing else: the shading says "sphere" and stays out of
        // the way of the data, which is the only thing on here that means
        // anything. A textured planet would be a picture of a planet.
        const body = ctx.createRadialGradient(
            cx - R * 0.35, cy - R * 0.38, R * 0.05, cx, cy, R * 1.12);
        body.addColorStop(0, palette.seaLit);
        body.addColorStop(1, palette.seaShade);
        // The sheet's outline: its two edges are the back of the planet, cut
        // open pole to pole to unroll it.
        const sheetOutline = () => {
            const N = 60;
            for (let i = 0; i <= N; i++) {
                const [x, y] = flatXY(Math.PI, -Math.PI / 2 + (Math.PI * i) / N);
                if (i === 0) ctx.moveTo(cx + x * R, cy - y * R); else ctx.lineTo(cx + x * R, cy - y * R);
            }
            for (let i = N; i >= 0; i--) {
                const [x, y] = flatXY(-Math.PI, -Math.PI / 2 + (Math.PI * i) / N);
                ctx.lineTo(cx + x * R, cy - y * R);
            }
            ctx.closePath();
        };
        ctx.beginPath();
        if (flat) sheetOutline(); else ctx.arc(cx, cy, R, 0, Math.PI * 2);
        ctx.fillStyle = flat ? palette.seaLit : body;
        ctx.fill();

        // Everything from here on is on the ball, so nothing can spill past the
        // silhouette — a cap straddling the limb has half of itself round the
        // back, and the ellipse that draws it does not know that.
        ctx.save();
        ctx.clip();

        // ---- the graticule. Purely so the turn has something to read against:
        // on a plain shaded ball a slow rotation is invisible, and the planet
        // reads as a still picture with a gradient on it.
        ctx.strokeStyle = palette.grid;
        ctx.lineWidth = 1;
        const arc = (pt: (t: number) => Vec3, steps2 = 72) => {
            ctx.beginPath();
            let down = false, lastX = 0;
            for (let i = 0; i <= steps2; i++) {
                const v = turn(pt(i / steps2));
                if (v[2] <= 0) { down = false; continue; }
                const s = project(v, cx, cy, R);
                // On the sheet a line crossing the seam leaves one edge and
                // comes back at the other: lifted, not drawn across.
                if (flat && down && Math.abs(s.x - lastX) > R * 1.5) down = false;
                lastX = s.x;
                if (down) ctx.lineTo(s.x, s.y); else { ctx.moveTo(s.x, s.y); down = true; }
            }
            ctx.stroke();
        };
        for (let m = 0; m < 6; m++) {
            const lon = (m / 6) * Math.PI * 2;
            arc(t => {
                const lat = (t - 0.5) * Math.PI;
                return [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)];
            });
        }
        for (const lat of [-Math.PI / 3, -Math.PI / 6, 0, Math.PI / 6, Math.PI / 3]) {
            const r = Math.cos(lat), z = Math.sin(lat);
            arc(t => [r * Math.cos(t * Math.PI * 2), r * Math.sin(t * Math.PI * 2), z]);
        }

        // ---- the land. Each region is a TERRITORY (`globeTerritories.ts`):
        // the ground nearest to it, running up to its neighbours' borders, with
        // sea wherever no subject is near. Territories never overlap, so there
        // is no back-to-front order to keep — only the horizon to respect.
        const regionMatches = (r: AtlasRegion) => !matched || r.topics.some(t => matched.has(t.id));
        const facing = all.map(p => ({ p, v: turn(p.u) }));
        const visible = facing
            .filter(f => f.v[2] > -Math.sin(f.p.cap))
            .sort((a, b) => a.v[2] - b.v[2]);

        // On the sheet a point is a longitude and a row around the camera.
        // The longitude is unwrapped along a loop, so a territory across the
        // seam is drawn whole and again one world to the side, the sheet's
        // outline (the clip) keeping what shows.
        // Only the points that move the line by a fraction of a pixel at this
        // zoom are projected (`lineDetail.ts`): zoomed out, under half of them.
        // The sheet stretches its rows toward the top and bottom, so the row a
        // point is on decides how much leaving it out would show. The planet's
        // projection never stretches (a point on it is drawn at most `R` times
        // its angle from another), so there the tolerance is the angle itself,
        // and half a pixel of the SCREEN's, not of the page's: a phone's
        // three to a page pixel would otherwise straighten the gentle bend
        // of every border on the planet.
        const tol = flat ? sheetTolerance(R) : sheetTolerance(R * dpr);
        /** Point `i` of a line on the sheet, or false when it is left out at
         *  this zoom: its longitude and its row, in `atLon` and `atRow`. One
         *  rotation serves the test and the projection, with no array made. */
        let atLon = 0, atRow = 0;
        const sheetPoint = (pts: Float64Array, i: number, importance: number) => {
            const x1 = pts[i] * cY - pts[i + 1] * sY;
            const y1 = pts[i] * sY + pts[i + 1] * cY;
            const vy = Math.max(-1, Math.min(1, pts[i + 2] * cP - y1 * sP));
            const c = Math.sqrt(1 - vy * vy);
            if (!keptOnSheet(importance, tol, c)) return false;
            atLon = Math.atan2(x1, pts[i + 2] * sP + y1 * cP);
            atRow = flatRow(vy, c);
            return true;
        };
        const flatLoop = (line: SphereLine) => {
            const pts = line.pts;
            const imp = (line.imp ??= importanceOf(pts));
            const lons: number[] = [], rows: number[] = [];
            let prev = 0, shift = 0, lo = Infinity, hi = -Infinity, rowSum = 0;
            for (let i = 0; i < pts.length; i += 3) {
                if (!sheetPoint(pts, i, imp[i / 3])) continue;
                const lon = atLon;
                if (lons.length) {
                    if (lon + shift - prev > Math.PI) shift -= 2 * Math.PI;
                    else if (lon + shift - prev < -Math.PI) shift += 2 * Math.PI;
                }
                const L = lon + shift;
                prev = L; lons.push(L); rows.push(atRow); rowSum += atRow;
                lo = Math.min(lo, L); hi = Math.max(hi, L);
            }
            // A loop that comes back a whole turn round went round the camera's
            // pole (the sheet's top or bottom edge, once tipped): it is closed
            // along that edge, or it would fill the strip under itself instead
            // of the ground up to the pole.
            const round = lons.length > 1 && Math.abs(lons[lons.length - 1] - lons[0]) > Math.PI;
            const pole = round ? flatXY(0, Math.sign(rowSum || 1) * (Math.PI / 2))[1] : 0;
            const offsets = [0];
            if (lo < -Math.PI) offsets.push(2 * Math.PI);
            if (hi > Math.PI) offsets.push(-2 * Math.PI);
            const to = (lon: number, row: number, first: boolean) => {
                const x = lon * FLAT_DX_DLON;
                if (first) ctx.moveTo(cx + x * R, cy - row * R); else ctx.lineTo(cx + x * R, cy - row * R);
            };
            for (const off of offsets) {
                for (let j = 0; j < lons.length; j++) to(lons[j] + off, rows[j], j === 0);
                if (round) {
                    to(lons[lons.length - 1] + off, pole, false);
                    to(lons[0] + off, pole, false);
                }
                ctx.closePath();
            }
            return true;
        };
        const flatStroke = (line: SphereLine, alone = true) => {
            const pts = line.pts;
            const imp = (line.imp ??= importanceOf(pts));
            if (alone) ctx.beginPath();
            let started = false, prevLon = 0, prevRow = 0;
            const to = (lon: number, row: number) => {
                const px = cx + lon * FLAT_DX_DLON * R, py = cy - row * R;
                if (!started) ctx.moveTo(px, py);
                else if (Math.abs(lon - prevLon) > Math.PI) {
                    // Across the seam the segment runs out over one edge and
                    // back in at the other, the sheet's outline clipping both
                    // halves, so the line reaches the edge with no gap however
                    // far apart its kept points are. Near the camera's pole a
                    // jump is the longitude spinning round, and is lifted.
                    if (Math.abs(lon) > Math.PI / 2 && Math.abs(prevLon) > Math.PI / 2) {
                        const turn = lon > prevLon ? 2 * Math.PI : -2 * Math.PI;
                        ctx.lineTo(cx + (lon - turn) * FLAT_DX_DLON * R, cy - row * R);
                        ctx.moveTo(cx + (prevLon + turn) * FLAT_DX_DLON * R, cy - prevRow * R);
                        ctx.lineTo(px, py);
                    } else ctx.moveTo(px, py);
                } else ctx.lineTo(px, py);
                started = true; prevLon = lon; prevRow = row;
            };
            for (let i = 0; i < pts.length; i += 3) {
                if (sheetPoint(pts, i, imp[i / 3])) to(atLon, atRow);
            }
            // The first point is always kept (`lineImportance`), so it is
            // projected again here rather than remembered.
            if (line.closed && pts.length >= 3 && sheetPoint(pts, 0, Infinity)) to(atLon, atRow);
            if (alone) ctx.stroke();
        };
        /** A line with any of it on screen: on the planet, on the near side;
         *  on the sheet, near the frame (a line by the seam always, since it is
         *  drawn at both edges). Most of a zoomed-in sheet is off the frame,
         *  and stroking every city of the world on every frame is the cost. */
        // Asked several times a frame of the same line (a country, then each
        // of its loops; a coast under the land and again over it), so each
        // line is answered once a frame. The frame's stamp is an object of
        // its own, so two maps drawing the same lines never read each
        // other's answer.
        const stamp = {};
        const facesUs = (line: SphereLine) => {
            if (line.facedAt !== stamp) {
                line.faced = facesUsNow(line);
                line.facedAt = stamp;
            }
            return line.faced!;
        };
        const facesUsNow = (line: SphereLine) => {
            const c = line.centre;
            if (flat) {
                const x1 = c[0] * cY - c[1] * sY;
                const y1 = c[0] * sY + c[1] * cY;
                const vy = c[2] * cP - y1 * sP, vz = c[2] * sP + y1 * cP;
                const lon = Math.atan2(x1, vz);
                if (Math.PI - Math.abs(lon) < line.reach + 0.05) return true;
                const [x, y] = flatXY(lon, Math.asin(clamp(vy, -1, 1)));
                // The sheet stretches a line's rows toward its top and bottom
                // (`flatScaleMax`), so the margin grows with them.
                const stretch = flatScaleMax(Math.sqrt(Math.max(0, 1 - vy * vy)));
                const px = cx + x * R, py = cy - y * R, m = 2 * line.reach * R * stretch + 4;
                return px > -m && px < w + m && py > -m && py < h + m;
            }
            const y1 = c[0] * sY + c[1] * cY;
            const z = c[2] * sP + y1 * cP;
            return z > -Math.sin(Math.min(line.reach, Math.PI / 2));
        };
        /**
         * Add a territory's outline to the path. A point round the back is
         * pushed out onto the silhouette along its own bearing — so the part
         * of a territory that has gone over the horizon becomes a stretch of
         * the planet's edge, which is exactly what the visible piece of it is
         * bounded by. (A territory never spans more than a hemisphere, so this
         * can never wrap the whole rim.)
         */
        const traceLoop = (line: SphereLine) => {
            if (flat) return flatLoop(line);
            const pts = line.pts;
            const imp = (line.imp ??= importanceOf(pts));
            let front = false, wasBack = true;
            for (let i = 0; i < pts.length; i += 3) {
                const x = pts[i] * cY - pts[i + 1] * sY;
                const y1 = pts[i] * sY + pts[i + 1] * cY;
                const vy = pts[i + 2] * cP - y1 * sP;
                const vz = pts[i + 2] * sP + y1 * cP;
                let sx = x, sy = vy;
                if (vz < 0) {
                    const n = Math.hypot(x, vy) || 1;
                    sx = x / n; sy = vy / n;
                    wasBack = true;
                } else {
                    front = true;
                    // A point under the tolerance is left out only between
                    // two points on the near side: next to the horizon the
                    // outline turns along the rim, which no ranking on the
                    // sphere knows about.
                    if (!wasBack && imp[i / 3] <= tol && i + 3 < pts.length
                        && pts[i + 5] * sP + (pts[i + 3] * sY + pts[i + 4] * cY) * cP >= 0) continue;
                    wasBack = false;
                }
                const px = cx + sx * R, py = cy - sy * R;
                if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
            }
            ctx.closePath();
            return front;
        };
        /** Stroke a line, broken at the horizon rather than run along it. */
        const strokeLine = (line: SphereLine, alone = true) => {
            if (flat) { flatStroke(line, alone); return; }
            const pts = line.pts;
            const n = pts.length / 3;
            const imp = (line.imp ??= importanceOf(pts));
            if (alone) ctx.beginPath();
            let down = false, firstX = 0, firstY = 0, firstUp = false;
            // The last point left out, drawn after all if the line goes over
            // the horizon next: it is where the line stops.
            let held = false, heldX = 0, heldY = 0;
            for (let j = 0; j < n; j++) {
                const i = j * 3;
                const x = pts[i] * cY - pts[i + 1] * sY;
                const y1 = pts[i] * sY + pts[i + 1] * cY;
                const vy = pts[i + 2] * cP - y1 * sP;
                const vz = pts[i + 2] * sP + y1 * cP;
                if (vz <= 0) {
                    if (held) ctx.lineTo(heldX, heldY);
                    down = false; held = false;
                    continue;
                }
                const px = cx + x * R, py = cy - vy * R;
                if (j === 0) { firstX = px; firstY = py; firstUp = true; }
                if (down && imp[j] <= tol) { held = true; heldX = px; heldY = py; continue; }
                held = false;
                if (down) ctx.lineTo(px, py); else { ctx.moveTo(px, py); down = true; }
            }
            if (line.closed && down && firstUp) ctx.lineTo(firstX, firstY);
            if (alone) ctx.stroke();
        };

        const byRegion = new Map(all.map(p => [p.region.id, p]));
        /** How present a region is on this frame: search and a traced course
         *  both dim the rest, and multiply rather than replace each other. */
        const presence = new Map<number, number>();
        const keeps = (r: AtlasRegion) => keepsColour(r.projects[0]?.id, stageRef.current?.course, dark);
        const aside = (id: number) => !!tracedIn && (!tracedIn.has(id) || visits.has(id));
        for (const p of all) {
            presence.set(p.region.id, (regionMatches(p.region) ? 1 : 0.16) * keeps(p.region)
                * (aside(p.region.id) ? TRACE_REGION_DIM : 1));
        }

        // Shallow water: the coastline stroked wide and faint BEFORE the land,
        // so the half of it on the sea side is left showing as a paler band
        // round every shore.
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.strokeStyle = palette.shallows;
        ctx.lineWidth = 9;
        for (const c of terrain.coasts) {
            if (!facesUs(c.line)) continue;
            ctx.globalAlpha = presence.get(c.b) ?? 1;
            strokeLine(c.line);
        }
        // …and the waterlines rippling out from every shore, fainter each
        // ring. Before the land, so where two shores are close the land
        // covers whatever ripple crossed the strait. They go as the reader comes
        // close (`cityLines.ts`): up close, a ripple crossing a narrow strait
        // is a grey scribble between two coasts.
        const { cityMap, topicById } = live.current;
        if (!cityMap) cityFadeRef.current = capture ? 1 : 0;
        else if (cityFadeRef.current < 1) {
            cityFadeRef.current = reduceMotion ? 1 : Math.min(1, cityFadeRef.current + dt * 1000 / CITIES_FADE_MS);
        }
        /** Each country's cities on this frame: how large one is, how far the
         *  country is open, and the lines that go with it. */
        // A film is judged at the size of the FILM: its frame is drawn in a small
        // preview box and scaled up, and what fits must not depend on that box.
        const seenAt = capture ? dpr : 1;
        const cities = new Map<number, { px: number; open: Opening; lines: CityLines }>();
        const opened = new Map<number, Opening>();
        let arriving = false;
        const step = reduceMotion ? 0 : dt;
        // The cities' names and the countries' are never on the map together. One
        // zoom changes them over everywhere: where the usual city has room for
        // its name, so one country of a single huge city cannot empty the map.
        const usual = !tracedIn ? usualCity : middleOf(all.filter(p => tracedIn.has(p.region.id)).map(p => cityMap?.get(p.region.id)?.cityAngle ?? p.roomAngle));
        const cityNamesIn = arrive(0, cityNamesInRef.current, openingOf(detail, usual * R * seenAt).names, 0).on && !stageRef.current;
        cityNamesInRef.current = cityNamesIn;
        // One kind goes before the other comes: nothing of theirs overlaps.
        const countriesStillNamed = [...countryNamesRef.current.values()].some(n => n.at > NAME_GONE && n.frame === nameFrame.current);
        // A rebuilt atlas numbers its countries afresh: the old numbers go.
        for (const id of arrivingRef.current.keys()) if (!byRegion.has(id)) arrivingRef.current.delete(id);
        // By what is on the map, too: a topic's text fades a little behind its number.
        let citiesStillNamed = [...nameAlphaRef.current.values()].some(a => a > NAME_GONE);
        for (const { region: { id }, roomAngle } of all) {
            if (tracedIn && !tracedIn.has(id)) { arrivingRef.current.delete(id); continue; }
            // A country without cities still opens: its circles and names say
            // which topics are there, and only the lines between them are missing.
            const country = cityMap?.get(id);
            const px = (country?.cityAngle ?? roomAngle) * R;
            const o = openingOf(detail, px * seenAt);
            // What the reader picked opens from far away: the country, or every
            // country the picked course runs through.
            if (tracedIn?.has(id) || id === selected) {
                const picked = openingOf(0.8, px * seenAt);
                o.borders = Math.max(o.borders, picked.borders);
                o.ground = Math.max(o.ground, picked.ground);
                // A stop on a picked course is its topic's own circle however
                // small its city is, so the walk reads the same at any framing.
                o.circles = tracedIn ? 1 : Math.max(o.circles, picked.circles);
            }
            // On a stage the only marks are the page's own.
            if (stageRef.current) o.circles = 0;
            const f = country ? cityFadeRef.current : 0;
            const was = arrivingRef.current.get(id);
            const circles = arrive(was?.circles.at, was?.circles.on ?? false, o.circles, step);
            const names = arrive(was?.names.at, was?.names.on ?? false, cityNamesIn && !countriesStillNamed ? o.names : 0, step);
            arrivingRef.current.set(id, { circles, names });
            if (names.at > NAME_GONE) citiesStillNamed = true;
            if (circles.at !== +circles.on || names.at !== +names.on) arriving = true;
            const open = { borders: o.borders * f, ground: o.ground * f, circles: circles.at, names: names.at };
            if (open.borders <= 0.01 && open.circles <= 0.01 && !(country && stageRef.current && visits.has(id))) continue;
            opened.set(id, open);
            cities.set(id, { px, open, lines: cityLines(open.borders, px) });
        }
        // On a light page they are a second and a third outline round every country.
        const ripple = dark ? waterlines(detail / WATERLINE_DETAIL) : 0;
        ctx.strokeStyle = palette.waterline;
        ctx.lineWidth = 1;
        if (ripple > 0.01) {
            for (const wl of terrain.waterlines) {
                if (!facesUs(wl.line)) continue;
                ctx.globalAlpha = (presence.get(wl.b) ?? 1) * (wl.ring === 1 ? 1 : 0.5) * ripple;
                strokeLine(wl.line);
            }
        }

        for (const land of terrain.territories) {
            const p = byRegion.get(land.id);
            if (!p || !land.loops.some(facesUs)) continue;
            const dim = presence.get(land.id) ?? 1;
            ctx.beginPath();
            let front = false;
            for (const loop of land.loops) if (facesUs(loop)) front = traceLoop(loop) || front;
            if (!front) continue;
            // Bare ground first, opaque, and the region's colour over it at
            // however present the region is. Dimming by transparency alone let
            // the sea show through, so every region a search or a traced course
            // set aside read as water. Land stays land; what fades is its colour.
            // At full strength the colour (always opaque) hides the ground
            // completely, and up close one country can be the whole screen:
            // a second screenful of paint nobody sees, on every frame.
            // Land that is being written has as much of its colour as its topics have, where they are too small to be drawn.
            // Another course's land keeps its own, with a guest on it that is not written yet.
            const colour = stageRef.current?.written && !visits.has(land.id) ? p.region.topics.reduce((n, t) => n + colourOf(t), 0) / Math.max(1, p.region.topics.length) : 1;
            if (dim < 1 || colour < 1) {
                ctx.globalAlpha = 1;
                ctx.fillStyle = keeps(p.region) < 1 ? palette.veil : palette.ground;
                ctx.fill('evenodd');
            }
            if (dim < 0.01) continue;
            ctx.globalAlpha = dim * colour;
            ctx.fillStyle = groundPaint(p.region).country;
            ctx.fill('evenodd');
        }

        // ---- the cities. A country is the topics it holds, each a place of
        // about one size with a border of its own (`globeCities.ts`), drawn once
        // the country is open (`openingOf`). A city's ground is its country's
        // colour leaning a little toward its own (`groundOf`): how far the
        // topic is, is the circle's to say.
        if (cityMap) {
            for (const land of terrain.territories) {
                const its = cities.get(land.id);
                if (!its) continue;
                const { open, lines } = its;
                const visiting = visits.has(land.id);
                // Open for its circles alone: its cities are too small to draw, but for those the picked
                // course has in a country it only visits. Nothing else there says that they are its.
                if (open.borders <= 0.01 && open.ground <= 0.01 && !visiting) continue;
                const country = cityMap.get(land.id);
                const p = byRegion.get(land.id);
                if (!country || !p || !land.loops.some(facesUs)) continue;
                const here = presence.get(land.id) ?? 1;
                // A city fills out to past its coast, so the fills are drawn
                // clipped to the country's outline, and a city's outer edge is
                // the coast. Up close a country covers the screen and a clip
                // that size is costly, so a country whose cities all wear its
                // own colour (one course, nothing started) takes none, and the
                // rest share one clip. Each city is filled on its own: two
                // neighbours' simplified shared edges can overlap by a hair,
                // and one even-odd path of both would leave that hair unfilled.
                const ground = groundPaint(p.region), partly = p.region.topics.some(t => colourOf(t) < 1);
                let clipped: boolean | null = null;
                for (const c of country.cities) {
                    const topic = topicById.get(c.id);
                    if (!topic) continue;
                    const off = traceAt ? !traceAt.has(c.id) : visiting && !stageRef.current?.shown(c.id);
                    // A country it only visits is faded as a whole, and its own city stands on that in its own colour.
                    if (visiting && off) continue;
                    // Nor do the others' where a course is being made: painted again, they would take back the colour their land gave up.
                    if (keeps(p.region) < 1 && topic.projectId !== stageRef.current?.course) continue;
                    // Another course's city, in a country the picked one shares
                    // with it: bare ground, so the picked course stands out.
                    const fill = off ? palette.ground : visiting ? ownPaint(topic) : ground.cities.get(c.id) ?? ground.country;
                    if ((fill === ground.country && !visiting && !partly) || !c.loops.some(facesUs)) continue;
                    if (clipped === null) {
                        ctx.save();
                        ctx.beginPath();
                        let front = false;
                        for (const loop of land.loops) if (facesUs(loop)) front = traceLoop(loop) || front;
                        if (front) ctx.clip('evenodd');
                        clipped = front;
                    }
                    if (!clipped) break;
                    ctx.beginPath();
                    let any = false;
                    for (const loop of c.loops) if (facesUs(loop)) any = traceLoop(loop) || any;
                    if (!any) continue;
                    ctx.globalAlpha = visiting || partly ? cityFadeRef.current * (regionMatches(p.region) ? 1 : here) : open.ground * here * (off ? 0.75 : 1);
                    ctx.fillStyle = fill;
                    ctx.fill('evenodd');
                    const bare = off ? 0 : 1 - colourOf(topic);
                    if (bare > 0) {
                        ctx.globalAlpha *= bare;
                        ctx.fillStyle = palette.ground;
                        ctx.fill('evenodd');
                    }
                }
                if (clipped !== null) ctx.restore();
                // The borders were cut at the coast when the cities were built
                // (`globeCities.ts`), so they need no clip of their own.
                ctx.strokeStyle = palette.deep;
                ctx.lineWidth = lines.cityBorderWidth;
                ctx.globalAlpha = lines.cityBorderAlpha * here;
                // One path per country: its borders never cross each other,
                // so one stroke paints what one stroke each did (measured no
                // slower on a phone, unlike one path for a whole kind).
                ctx.beginPath();
                for (const line of country.borders) if (facesUs(line)) strokeLine(line, false);
                ctx.stroke();
            }
            ctx.globalAlpha = 1;
        }

        // The planet's curve, laid OVER the land: a flat colour has no roundness
        // of its own, and a territory that stays as bright at the limb as in the
        // middle reads as a sticker on a ball rather than ground on a planet.
        ctx.globalAlpha = 1;
        if (!flat && dark) {
            const shadeOver = ctx.createRadialGradient(
                cx - R * 0.35, cy - R * 0.38, R * 0.05, cx, cy, R * 1.05);
            shadeOver.addColorStop(0, palette.shadeClear);
            shadeOver.addColorStop(0.55, palette.shadeClear);
            shadeOver.addColorStop(1, palette.shadeDeep);
            ctx.fillStyle = shadeOver;
            ctx.fillRect(cx - R, cy - R, R * 2, R * 2);
        } else if (!flat) drawDusk(ctx, cx, cy, R);

        // Borders between territories, then the coastline over them: a border
        // is a line across ground, a coast is where the ground ends, and the
        // second is the one that says "continent". Between two open countries
        // the border turns heavier than any city border, the outline of the
        // whole round the outlines of its parts: a grey one read as one more
        // city border. It follows whichever of the two is less open.
        for (const bold of [false, true]) {
            ctx.strokeStyle = bold ? palette.deep : palette.border;
            for (const b of terrain.borders) {
                if (!facesUs(b.line)) continue;
                const one = cities.get(b.a), two = cities.get(b.b);
                const lines = one && two ? (one.open.borders < two.open.borders ? one : two).lines : null;
                const open = lines?.bold ?? 0;
                const share = bold ? open : 1 - open;
                if (share < 0.01) continue;
                ctx.lineWidth = lines?.borderWidth ?? 1;
                ctx.globalAlpha = share * Math.max(presence.get(b.a) ?? 1, presence.get(b.b) ?? 1);
                strokeLine(b.line);
            }
        }
        ctx.strokeStyle = palette.coast;
        ctx.lineWidth = 1.25;
        for (const c of terrain.coasts) {
            if (!facesUs(c.line)) continue;
            ctx.globalAlpha = presence.get(c.b) ?? 1;
            strokeLine(c.line);
        }

        // The picked and the pointed-at country, outlined in the accent; with a
        // city pointed at, the city: the city IS the topic, so all of it lights.
        for (const [id, strong] of [[focus?.topic ? null : focus?.region.id, false], [selected, true]] as const) {
            if (id == null) continue;
            const land = terrain.territories.find(x => x.id === id);
            if (!land) continue;
            ctx.globalAlpha = presence.get(id) ?? 1;
            // On a light page the land is as deep as the accent: a pale line goes under it.
            if (!dark) {
                ctx.strokeStyle = palette.lit;
                ctx.lineWidth = strong ? 5.5 : 4;
                for (const loop of land.loops) if (facesUs(loop)) strokeLine(loop);
            }
            ctx.strokeStyle = acc(strong ? 0.95 : dark ? 0.6 : 0.8);
            ctx.lineWidth = strong ? 2.5 : 1.5;
            for (const loop of land.loops) if (facesUs(loop)) strokeLine(loop);
        }
        // Once, though a fresh copy of the atlas hands the two over as two objects.
        const pin = pinnedRef.current, over = hoverRef.current;
        for (const hit of [pin, over?.topic?.id === pin?.topic?.id ? null : over]) {
            if (!hit?.topic) continue;
            const land = terrain.territories.find(x => x.id === hit.region.id);
            const city = cityMap?.get(hit.region.id)?.cities.find(c => c.id === hit.topic!.id);
            if (!land || !city || !city.loops.some(facesUs)) continue;
            // Clipped to its country: a coastal city's outline runs past the coast.
            ctx.save();
            ctx.beginPath();
            for (const loop of land.loops) if (facesUs(loop)) traceLoop(loop);
            ctx.clip('evenodd');
            ctx.beginPath();
            for (const loop of city.loops) if (facesUs(loop)) traceLoop(loop);
            ctx.globalAlpha = PICKED_WASH;
            ctx.fillStyle = dark ? palette.lit : palette.deep;
            ctx.fill('evenodd');
            ctx.globalAlpha = 1;
            ctx.strokeStyle = palette.ink;
            ctx.lineWidth = 2.5;
            ctx.stroke();
            // Where the city ends at its country's edge, that edge is its outline.
            ctx.clip('evenodd');
            ctx.beginPath();
            for (const loop of land.loops) if (facesUs(loop)) traceLoop(loop);
            ctx.lineWidth = 5;
            ctx.stroke();
            ctx.restore();
        }
        ctx.globalAlpha = 1;

        // ---- the traced course: the route walked through it -----------------
        //
        // Drawn here, after the caps and before every label and every topic dot,
        // so the line sits UNDER the things it runs between — a path over its
        // own endpoints hides what it is about.
        //
        // A topic is drawn where it is, at every zoom.
        // Running the drawn place from the region's centre out to the topic on
        // the same `detail` ramp the dots fade in on makes the route a function
        // of the camera — one course, a different shape at every distance, legs
        // growing out of a point as you zoom — and a map you can zoom has to
        // hold still. The traced course's own topics are drawn at every zoom to
        // match (see the circles below).
        /** The replay's arrow, held back until every label has been painted… */
        let drawHead: (() => void) | null = null;
        /** …and where it is, so no name is placed across it. */
        let headAt: { x: number; y: number } | null = null;
        /** What the reader is being asked to look at: the topic being arrived
         *  at, and — while the arrow is in the air — the one it left. */
        const journeyNames: { topic: AtlasTopic; x: number; y: number; alpha: number }[] = [];
        const nameGoals = new Map<number, number>();
        if (tracing && flown && traceAt) {
            const { landed, frac, inAir } = flown;
            /** A step's place on the sphere. */
            const dirOf = (id: number): Vec3 | null => traceAt.get(id)?.u ?? null;
            const dirs = tracing.journey.map(dirOf);
            // A missing point would break the curve's neighbour arithmetic, so
            // the route is built from what is actually drawable. It cannot
            // happen — the journey is built from the same map these places come
            // from — and this is what keeps that true rather than assumed.
            const drawable = dirs.every(d => d !== null);
            const legs: SphereLeg[] = drawable ? spherePath(dirs as Vec3[]) : [];

            const view = turn;
            const screen = (u: Vec3) => project(view(u), cx, cy, R);

            /**
             * Stroke a leg by walking its curve and BREAKING it at the horizon.
             *
             * A journey on a planet goes round the back — that is what having
             * no edge means — and the far half of a leg must not be drawn
             * across the face of the globe as a chord. Sampling and dropping
             * everything with `z <= 0` cuts it exactly at the silhouette, which
             * is also where the reader's eye expects a line to disappear.
             * On the sheet the back is the seam: a leg crossing it leaves at
             * one edge and comes in at the other, lifted rather than drawn
             * across the whole map.
             */
            const strokeLeg = (leg: SphereLeg, upTo = 1) => {
                ctx.beginPath();
                let down = false, lastX = 0;
                for (let i = 0; i <= LEG_SAMPLES; i++) {
                    const v = view(sphereLegAt(leg, (i / LEG_SAMPLES) * upTo));
                    if (v[2] <= 0) { down = false; continue; }
                    const pt = project(v, cx, cy, R);
                    if (flat && down && Math.abs(pt.x - lastX) > R * 1.5) down = false;
                    lastX = pt.x;
                    if (down) ctx.lineTo(pt.x, pt.y);
                    else { ctx.moveTo(pt.x, pt.y); down = true; }
                }
                ctx.stroke();
            };
            /** Both ends well round the back: nothing of this leg is on screen. */
            const behind = (leg: SphereLeg) =>
                view(leg.p0)[2] < -0.3 && view(leg.p3)[2] < -0.3;

            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';

            // A CUT still fading (a restart takes a finished path back to step
            // one in one frame): the route as it stood, and the marker at its
            // end, drawn going away rather than vanishing.
            const cut = flown.cut;
            let ghostHead: { x: number; y: number; angle: number; p: number } | null = null;
            if (cut && legs.length) {
                const was = Math.max(0, Math.round(cut.from));
                const fade = 1 - cut.p;
                for (let i = 1; i <= was - 1 && was > landed; i++) {
                    const whole = legs[i - 1];
                    if (!whole || behind(whole)) continue;
                    const age = was > 2 ? (i - 1) / (was - 2) : 1;
                    const width = JOURNEY_MIN_WIDTH + (JOURNEY_MAX_WIDTH - JOURNEY_MIN_WIDTH) * age;
                    const alpha = (JOURNEY_MIN_ALPHA + (1 - JOURNEY_MIN_ALPHA) * age) * fade;
                    ctx.globalAlpha = fade * JOURNEY_HALO_ALPHA;
                    ctx.strokeStyle = palette.lit;
                    ctx.lineWidth = width + JOURNEY_HALO_WIDTH;
                    strokeLeg(whole);
                    ctx.globalAlpha = alpha;
                    ctx.strokeStyle = palette.ink;
                    ctx.lineWidth = width;
                    strokeLeg(whole);
                }
                const d = was !== landed && was > 0 ? dirs[was - 1] : null;
                const v = d ? view(d) : null;
                if (v && v[2] > 0) {
                    const pt = project(v, cx, cy, R);
                    ghostHead = { x: pt.x, y: pt.y, angle: 0, p: cut.p };
                }
                ctx.globalAlpha = 1;
            }

            // Every leg is its own stroke because every leg is drawn at its own
            // weight: the path fades back as it recedes into the past, so
            // "where I am now" is the brightest thing on the planet and "where
            // I started" is still there to be traced back to.
            const lastLeg = inAir ? landed : landed - 1;
            for (let i = 1; i <= lastLeg; i++) {
                const whole = legs[i - 1];
                if (!whole || behind(whole)) continue;
                // By DISTANCE along the leg, not by the curve's own parameter:
                // the two are not the same axis, and flying the second is what
                // makes an arrow crawl out of a topic and then bolt. The tail
                // is the WHOLE leg walked up to the arrow's own parameter, so
                // the line it leaves behind is the curve the arrow is on rather
                // than a second curve fitted to the same two ends.
                const upTo = i === lastLeg && inAir ? sphereLegParam(whole, frac) : 1;
                const age = lastLeg > 1 ? (i - 1) / (lastLeg - 1) : 1;
                const width = JOURNEY_MIN_WIDTH + (JOURNEY_MAX_WIDTH - JOURNEY_MIN_WIDTH) * age;
                const alpha = JOURNEY_MIN_ALPHA + (1 - JOURNEY_MIN_ALPHA) * age;
                // Stroked twice — a halo in the surface's own colour, then the
                // ink over it — because this line crosses every cap in the
                // library by design, and a dark line over a dark cap and a pale
                // one over pale paper both disappear into what they cross.
                ctx.globalAlpha = JOURNEY_HALO_ALPHA;
                ctx.strokeStyle = palette.lit;
                ctx.lineWidth = width + JOURNEY_HALO_WIDTH;
                strokeLeg(whole, upTo);
                ctx.globalAlpha = alpha;
                ctx.strokeStyle = palette.ink;
                ctx.lineWidth = width;
                strokeLeg(whole, upTo);

                // Which way. A journey without direction is a shape; with it,
                // it is an order of events — and the order is the only reason
                // to draw it. The mark goes at the midpoint so it is never
                // buried under the dot it points at, only on a leg with room
                // for one, and never on the leg the arrow is flying: two
                // arrowheads on one line is one too many.
                if (i === lastLeg && inAir) continue;
                const midV = view(sphereLegAt(whole, 0.5));
                if (midV[2] <= 0.05) continue;
                const aheadV = view(sphereLegAt(whole, 0.54));
                if (aheadV[2] <= 0) continue;
                const mid = project(midV, cx, cy, R);
                const ahead = project(aheadV, cx, cy, R);
                const endA = screen(whole.p0), endB = screen(whole.p3);
                if (Math.hypot(endB.x - endA.x, endB.y - endA.y) < ARROW_MIN_LENGTH) continue;
                // Astride the seam the two samples are a world apart.
                if (Math.hypot(ahead.x - mid.x, ahead.y - mid.y) > R) continue;
                // The heading is taken from the PROJECTED curve rather than
                // from the tangent on the sphere: the mark is drawn in screen
                // space, and the projection foreshortens, so a direction that
                // is right on the globe points somewhere else on the glass.
                const len = Math.hypot(ahead.x - mid.x, ahead.y - mid.y);
                if (len < 1e-3) continue;
                const ux = (ahead.x - mid.x) / len, uy = (ahead.y - mid.y) / len;
                ctx.beginPath();
                ctx.moveTo(mid.x + ux * ARROW_SIZE, mid.y + uy * ARROW_SIZE);
                ctx.lineTo(mid.x - ux * ARROW_SIZE - uy * ARROW_SIZE * 0.7, mid.y - uy * ARROW_SIZE + ux * ARROW_SIZE * 0.7);
                ctx.lineTo(mid.x - ux * ARROW_SIZE + uy * ARROW_SIZE * 0.7, mid.y - uy * ARROW_SIZE - ux * ARROW_SIZE * 0.7);
                ctx.closePath();
                // The casing of the line it sits on, or a pale mark is lost on a
                // pale city.
                const markA = ctx.globalAlpha;
                ctx.globalAlpha = JOURNEY_HALO_ALPHA;
                ctx.strokeStyle = palette.lit;
                ctx.lineWidth = JOURNEY_HALO_WIDTH;
                ctx.stroke();
                ctx.globalAlpha = markA;
                ctx.fillStyle = palette.ink;
                ctx.fill();
            }

            // Every place the route has been, a bead on the line. In the ink
            // of the line and not the topic's colour: the city under it wears
            // that colour, and a mark the colour of its ground is no mark. A
            // cut takes the beads it undoes away with the old line. The topic's
            // own circle takes its place, unless a search has dimmed that one.
            const reached = Math.min(dirs.length, cut ? Math.max(landed, Math.round(cut.from)) : landed);
            for (let i = 0; i < reached; i++) {
                const d = dirs[i], v = d ? view(d) : null;
                if (!v || v[2] <= 0) continue;
                const pt = project(v, cx, cy, R);
                const id = tracing.journey[i];
                const inOpen = matched && !matched.has(id) ? 0 : opened.get(traceAt.get(id)?.regionId ?? -1)?.circles ?? 0;
                const strength = (i < landed ? 1 : 1 - (cut?.p ?? 1)) * ramped(v[2], 0, LIMB_FADE) * (1 - inOpen);
                if (strength < 0.01) continue;
                for (const [r, colour] of [[JOURNEY_STOP_HALO, palette.lit], [JOURNEY_STOP_RADIUS, palette.ink]] as const) {
                    ctx.globalAlpha = strength;
                    ctx.fillStyle = colour;
                    ctx.beginPath();
                    ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
                    ctx.fill();
                }
            }

            // The two ends: a hollow ring where the course was started, and the
            // head — an arrow while it is travelling, a marker once it has
            // landed. Both are drawn at every zoom, so even from furthest
            // out the planet says where this began and where it has got to.
            const firstDir = dirs[0];
            if (firstDir && landed > 0) {
                const v = view(firstDir);
                if (v[2] > 0) {
                    const pt = project(v, cx, cy, R);
                    ctx.globalAlpha = 0.55;
                    ctx.lineWidth = 1.5;
                    ctx.strokeStyle = palette.ink;
                    ctx.beginPath();
                    ctx.arc(pt.x, pt.y, 4.5, 0, Math.PI * 2);
                    ctx.stroke();
                }
            }

            const landedId = tracing.journey[Math.max(0, landed - 1)];
            const landedDir = landed > 0 ? dirs[Math.max(0, landed - 1)] : null;
            if (landedDir) {
                // Only while a replay is actually RUNNING: on a finished path
                // the head is "the last thing you closed", and a spotlight left
                // burning there would be a permanent mark on the planet.
                const running = stepNow != null;
                const landedTopic = tracing.points.get(landedId)?.topic ?? null;
                const nextTopic = inAir ? tracing.points.get(tracing.journey[landed])?.topic ?? null : null;
                if (running && landedTopic) {
                    // One at a time: the topic the arrow left loses its name
                    // first, the one it is arriving at is readable as it lands.
                    nameGoals.set(landedTopic.id, clamp(1 - frac / 0.4, 0, 1));
                    if (nextTopic) nameGoals.set(nextTopic.id, clamp((frac - 0.5) / 0.4, 0, 1));
                }

                // Where the arrow is and which way it points: on the curve it
                // is flying, or resting on the topic it reached.
                const leg = inAir ? legs[landed - 1] : null;
                const t = leg ? sphereLegParam(leg, frac) : 0;
                const headDir = leg ? sphereLegAt(leg, t) : landedDir;
                const headV = view(headDir);
                if (headV[2] > 0) {
                    const head = project(headV, cx, cy, R);
                    // A nudge further along the same curve, projected, for the
                    // heading — for the same reason the midpoint marks take
                    // theirs that way.
                    const nose = leg ? project(view(sphereLegAt(leg, Math.min(1, t + 0.04))), cx, cy, R) : null;
                    const angle = nose && Math.hypot(nose.x - head.x, nose.y - head.y) > 1e-3
                        && Math.hypot(nose.x - head.x, nose.y - head.y) < R
                        ? Math.atan2(nose.y - head.y, nose.x - head.x) : 0;
                    // Drawn LAST, after every label — the path belongs under
                    // the names it runs between, but the head is the one thing
                    // the reader is following, and a topic name printed across
                    // it wins wherever it is drawn earlier.
                    // An arrow in the air, a dot on the ground, and the two
                    // crossing over at each end of the leg. A cut fades the
                    // new head in while the old one (below) fades out.
                    const arrow = leg ? headMorph(frac, flightMs(tracing, landed + 1, paceNow)) : 0;
                    const cutIn = cut ? cut.p : 1;
                    const ghost = ghostHead;
                    headAt = { x: head.x, y: head.y };
                    drawHead = () => {
                        const look = { ink: palette.ink, outline: palette.lit, acc };
                        if (ghost) paintHead(ctx, ghost, look, 0, 1 - ghost.p, 1 - 0.4 * ghost.p);
                        paintHead(ctx, { x: head.x, y: head.y, angle }, look, arrow, cutIn, 0.6 + 0.4 * cutIn);
                    };
                }
            }
            // The new head round the back of the planet: the old one still goes.
            if (!drawHead && ghostHead) {
                const ghost = ghostHead;
                drawHead = () => paintHead(ctx, ghost, { ink: palette.ink, outline: palette.lit, acc }, 0, 1 - ghost.p, 1 - 0.4 * ghost.p);
            }
            ctx.globalAlpha = 1;
        }

        // ---- the names and the circles. The labeller paints nothing until
        // `flush`: names are placed first, so a circle knows which of them
        // would cover it.
        let fading = false;
        // A stop's name only ever fades: at the first step, at a jump along the
        // timeline and when the replay ends too. The next one waits until the
        // last is gone, and the first until every other name is.
        const stopNames = stopNamesRef.current;
        for (const id of nameGoals.keys()) if (!stopNames.has(id)) stopNames.set(id, 0);
        const leaving = !reduceMotion && ((hushed && (countriesStillNamed || [...nameAlphaRef.current.values()].some(a => a > NAME_GONE)))
            || [...stopNames].some(([id, a]) => a > 0 && !nameGoals.get(id)));
        for (const [id, was] of stopNames) {
            const goal = nameGoals.get(id) ?? 0, most = reduceMotion ? 1 : frameMs / STOP_NAME_MS;
            const topic = tracing?.points.get(id)?.topic, at = traceAt?.get(id)?.u;
            const alpha = !was && leaving ? 0 : was + clamp(goal - was, -most, most);
            if (!topic || !at || (!goal && !alpha)) { stopNames.delete(id); continue; }
            stopNames.set(id, alpha);
            if (alpha !== goal) fading = true;
            const v = turn(at);
            if (v[2] > 0) journeyNames.push({ topic, ...project(v, cx, cy, R), alpha });
        }
        const layer = stageRef.current?.names(), words = layer?.getContext('2d');
        if (layer && words) {
            if (layer.width !== canvas.width || layer.height !== canvas.height) { layer.width = canvas.width; layer.height = canvas.height; }
            words.setTransform(1, 0, 0, 1, 0, 0);
            words.clearRect(0, 0, layer.width, layer.height);
            words.setTransform(dpr, 0, 0, dpr, 0, 0);
        }
        const labeller = createLabeller(words ?? ctx, {
            width: w, height: h, ink: palette.ink, halo: palette.lit, defer: true,
        });
        for (const b of stageRef.current?.covered() ?? []) labeller.reserve(b.x0, b.y0, b.x1, b.y1);
        // The panels floating over the map (the surface switch, the course
        // panel, the zoom buttons, the player) cover whatever is drawn under
        // them, so no name is placed there: one under a panel is cut in half
        // or hidden whole, and its ground goes to a name the reader can see.
        const wrapEl = wrapRef.current;
        // The open card covers names too, and half a name sticking out from
        // behind it is no name. It takes no ground from them, though: it follows
        // the pointer, and names that made way for it would jump at every topic
        // the pointer crossed. The ones it touches are left out (`flush`).
        let underCard: Box | null = null;
        if (wrapEl) {
            const base = wrapEl.getBoundingClientRect();
            const card = wrapEl.querySelector<HTMLElement>('[data-testid="atlas-card"]');
            if (card) {
                // Where it is GOING, not where it is: its rectangle still says the
                // last place on the frame it moves, and no later frame asks again.
                const x = parseFloat(card.style.left), y = parseFloat(card.style.top), half = card.offsetWidth / 2;
                underCard = { x0: x - half, y0: y, x1: x + half, y1: y + card.offsetHeight };
            }
            for (const el of wrapEl.querySelectorAll('[data-map-chrome] .pointer-events-auto')) {
                const r = el.getBoundingClientRect();
                if (r.width < 1 || r.height < 1) continue;
                labeller.reserve(r.left - base.left - CHROME_CLEAR, r.top - base.top - CHROME_CLEAR,
                    r.right - base.left + CHROME_CLEAR, r.bottom - base.top + CHROME_CLEAR);
            }
        }
        // The step a replay has reached is named BEFORE anything else, because
        // it is the one label the reader is waiting for — and in this labeller,
        // first placed is first served. The stronger of the two goes first, so
        // the name being arrived at never loses its ground to the one being left.
        for (const label of [...journeyNames].sort((a, b) => b.alpha - a.alpha)) {
            if (label.alpha <= VISIBLE_ALPHA) continue;
            // Clear of the mark under it: the place being arrived at carries a
            // 19px glow, and a name set just above the dot is printed across it.
            // Standing on that line, so a second line goes up: centred, a
            // two-line name reached down into the head's ground and was dropped.
            labeller.wrapLabel(label.topic.title, label.x, label.y - LANDED_NAME_LIFT,
                { size: 13, weight: 700, alpha: label.alpha }, Math.min(w * 0.6, 260), 2, 'bottom');
        }
        // The head is painted over every name, so no other name is placed under
        // it. A stop's own name stays: dropped for the arrow that flies across
        // it, it came, went and came again within one landing.
        if (headAt) labeller.reserve(headAt.x - HEAD_CLEAR, headAt.y - HEAD_CLEAR, headAt.x + HEAD_CLEAR, headAt.y + HEAD_CLEAR);

        // ---- the countries' names, biggest and most relevant first. Each has one
        // place on its land and is never seen to leave it: with no room it fades
        // there. Once the cities carry names of their own the countries' are gone,
        // all of them at one zoom, whatever part of the map is in view. The one
        // topic named beside them is the stop a replay seen from far out is at.
        let waiting = false, nameSoon = false, nameFading = cityNamesIn && countriesStillNamed;
        const settled = settledRef.current;
        settledRef.current = false;
        nameFrame.current++;
        window.clearTimeout(settleTimer.current);
        const circleR = circleRadius(usualCity * R * seenAt, !!tracedIn) / seenAt;
        const landNames: { rows: Box[]; a: number }[] = [];
        // A course let go leaves its countries' names first in line, or a larger neighbour would take
        // the place of one that was just being read, on a map that stands still.
        const namedFirst = tracedIn ?? heldRef.current?.regions;
        const regionClaim = (p: Placed) => ({
            selected: p.region.id === selected,
            focus: p.region.id === pinnedRef.current?.region.id,
            undimmed: regionMatches(p.region) && (!namedFirst || (namedFirst.has(p.region.id) && !visits.has(p.region.id))),
            // One the course visits comes after its own, and before all it has nothing in.
            size: p.region.size + (visits.has(p.region.id) ? 1e6 : 0),
        });
        const named = [...visible].sort((a, b) => labelOrder(regionClaim(a.p), regionClaim(b.p)) || a.p.region.id - b.p.region.id);
        // Off means the measure-and-wrap pass does not happen, not that it
        // happens and paints nothing. The selected cap keeps its name: it is
        // the one place the reader pointed at.
        const countryNames = countryNamesRef.current;
        const holding = !cityMap && !capture && citiesRef.current.pending && !countryNames.size && now - (namesHeldRef.current || now) < NAMES_HOLD * 1000;
        const firstNames = !countryNames.size && !namesHeldRef.current && !citiesStillNamed;
        if (holding) { namesHeldRef.current ||= now; nameSoon = true; }
        const comingIn: Box[] = [], stackGap = labelPx(LABEL_GAP_Y);
        // What was searched for, and where the picked course went: a country's name
        // over one of those would hide the very thing being looked for.
        const lookedFor: { x: number; y: number }[] = [];
        const walked = tracing ? new Set(tracing.journey) : null;
        if (matched || walked) for (const { p } of visible) for (const t of p.topics) {
            if (!matched?.has(t.topic.id) && !walked?.has(t.topic.id) && !(visits.has(p.region.id) && traceAt?.has(t.topic.id))) continue;
            const v = turn(t.u);
            if (flat || v[2] > 0) lookedFor.push(project(v, cx, cy, R));
        }
        // An open course's own land, and whether a box on the screen is anywhere near it. On the sheet
        // that is asked by angle: a pixel there is never more than 1/R of arc (`flatScale` is 1 or more
        // both ways), also over the sheet's cut and along its top, where one box on the screen misses.
        const courseLoops = !tracedIn ? [] : terrain.territories.filter(t => !aside(t.id)).flatMap(t => t.loops);
        const courseBoxes = flat ? [] : courseLoops.map(l => {
            const c = capOnScreen(turn(l.centre), Math.min(l.reach, Math.PI / 2), cx, cy, R, flat), reach = Math.max(c.rx, c.ry) * 1.2;
            return { x0: c.x - reach, y0: c.y - reach, x1: c.x + reach, y1: c.y + reach };
        });
        const nearCourse = (x0: number, y0: number, x1: number, y1: number) => {
            if (!flat) return courseBoxes.some(c => c.x1 > x0 && c.x0 < x1 && c.y1 > y0 && c.y0 < y1);
            const mid = worldAt((x0 + x1) / 2, (y0 + y1) / 2), half = Math.hypot(x1 - x0, y1 - y0) / 2 / R;
            return !mid || courseLoops.some(l => angleBetween(mid, l.centre) < l.reach + half);
        };
        /** Whether a name's lines, `air` px wider all round, reach onto the open course's land. */
        const onCourseLand = (rows: readonly Box[], air: number) => rows.some(r => nearCourse(r.x0 - air, r.y0 - air, r.x1 + air, r.y1 + air)
            && onLand(r, air, owner => tracedIn!.has(owner) && !visits.has(owner)));
        const onLand = (r: Box, air: number, whose: (owner: number) => boolean) => {
            const x0 = r.x0 - air, x1 = r.x1 + air, y0 = r.y0 - air, y1 = r.y1 + air;
            const across = Math.ceil((x1 - x0) / NAME_LAND_STEP), down = Math.ceil((y1 - y0) / NAME_LAND_STEP);
            for (let j = 0; j <= down; j++) for (let i = 0; i <= across; i++) {
                const at = worldAt(x0 + (x1 - x0) * i / across, y0 + (y1 - y0) * j / down);
                if (at && whose(terrain.ownerNear(at, NAME_GROUND_PX / R))) return true;
            }
            return false;
        };
        /** Whether a name's lines lie on their own land, and on no stranger's much more than on it.
         *  One that is there already may be on a stranger's more, and over water miss its own by a step. */
        const onItsOwn = (rows: readonly Box[], id: number, there: boolean) => {
            const on = new Map<number, number>();
            for (const r of rows) onLand(r, 0, owner => { on.set(owner, (on.get(owner) ?? 0) + 1); return false; });
            const own = on.get(id) ?? 0;
            on.delete(OCEAN);
            return there ? (own > 0 || rows.some(r => onLand(r, NAME_LAND_STEP, owner => owner === id))) && [...on.values()].every(n => n <= own * STRANGER * 2 + 2)
                : own > 0 && [...on.values()].every(n => n <= own * STRANGER + 1);
        };
        const namingFrom = performance.now(), frame = nameFrame.current;
        let placing = 0;
        for (const { p, v } of holding || stageRef.current ? [] : named) {
            const id = p.region.id, isSelected = id === selected;
            if (!showNames && !isSelected) continue;
            const e = capOnScreen(v, p.cap, cx, cy, R, flat);
            const on = flat ? Math.sqrt(e.rx * e.ry) : p.cap * R;
            const scale = labelScale(), sizeOf = (radius: number) => clamp(radius * 0.28, MIN_LABEL_PX, MAX_NAME_PX) * scale;
            // One the course visits is looked for as the map is now, over its coast too: how much of it the
            // course's circles take is another thing at every zoom.
            const visited = visits.has(id), of = [p.region.label, p.topics, scale, terrain, visited && traceAt, visited && Math.round(Math.log2(R) * 3)];
            let name = countryNames.get(id);
            const stale = !cityNamesIn && (!name || of.some((x, i) => x !== name!.of[i]));
            if (stale && !capture && placing > 0 && performance.now() - namingFrom > NAMING_MS) fading = true;
            else if (stale) {
                placing++;
                const close = CIRCLES_AT_CITY_PX / Math.max(1e-4, cityMap?.get(id)?.cityAngle ?? p.roomAngle);
                const per = visited ? R : NAMED_AT_PX;
                const land = {
                    id, u: p.u, cap: p.cap, scale: per, circles: p.topics.map(t => t.u), circle: circleRadius(CIRCLES_AT_CITY_PX) / close, close,
                    layouts: labeller.layouts(p.region.label, { size: sizeOf(p.cap * per), weight: 700 })
                        .filter((l, i, every) => l.w <= NAME_WIDE_PX * scale || i === every.length - 1),
                    ownerAt: (at: Vec3) => terrain.ownerNear(at, NAME_GROUND_PX / per), ocean: OCEAN,
                };
                const others = !visited ? [] : nameSpots({
                    // Of the circles there only the course's own are drawn.
                    ...land, circles: p.topics.filter(t => traceAt?.has(t.topic.id)).map(t => t.u), circle: circleR / R, covered: VISIT_COST, close: R,
                    keepOff: owner => !!tracedIn?.has(owner) && !visits.has(owner),
                });
                const spot = others[0] ?? nameSpot(land);
                const ours = (s: NameSpot) => terrain.ownerNear(s.u, NAME_GROUND_PX / NAMED_AT_PX) === id;
                // One that hangs over its coast is asked for its land where it is drawn.
                const lost = !name?.spot || !spot || (!visited && !name.hung && !ours(name.spot) && ours(spot));
                if (!name || lost) name = { of, spot, next: null, others, hung: visited, nextHung: visited, at: 0, on: false, room: 0, frame: -1 };
                else {
                    // The library changed under a name that is on the map: it stays
                    // where it is, with its new words if it was renamed.
                    if (name.of[0] !== of[0]) name.spot = { u: name.spot!.u, layout: spot!.layout };
                    name.of = of;
                    name.next = spot;
                    name.nextHung = visited;
                    name.others = others;
                }
                countryNames.set(id, name);
            }
            if (!name?.spot) continue;
            // Back from out of sight: it comes in anew.
            if (name.frame !== frame - 1) { name.at = 0; name.on = false; name.room = 0; }
            if (name.next && !name.on && !name.at) { name.spot = name.next; name.next = null; name.hung = name.nextHung; }
            name.frame = frame;
            const more = name.on ? 0 : NAME_ROOM_IN, was = name;
            /** The name at one of its places, as the map is now, and whether there is room for it. */
            const look = (spot: NameSpot) => {
                const at = turn(spot.u), facing = flat ? 1 : at[2];
                const x = cx + at[0] * R, y = cy - at[1] * R;
                // Smaller as its land turns away, or the names near the rim have no room
                // beside each other: a picture grows and shrinks without a step.
                const size = Math.max(MIN_LABEL_PX * scale, sizeOf(on) * Math.sqrt(Math.max(0, facing))) + (isSelected ? 2 * scale : 0);
                const box = labeller.nameBox(spot.layout, x, y, size);
                const rows = labeller.nameRows(spot.layout, x, y, size);
                const roomy = { x0: box.x0 - more, y0: box.y0 - more, x1: box.x1 + more, y1: box.y1 + more };
                const fits = !cityNamesIn && !hushed && facing > NAME_LIMB[was.on ? 0 : 1]
                    && (isSelected || on > MIN_NAMED_RADIUS * (was.on ? 0.92 : 1))
                    && roomy.x0 >= 0 && roomy.x1 <= w && roomy.y0 >= 0 && roomy.y1 <= h && rows.every(r => labeller.free({ x0: r.x0 - more + NAME_CLOSER, y0: r.y0 - more, x1: r.x1 + more - NAME_CLOSER, y1: r.y1 + more }, NAME_CORNER))
                    && !lookedFor.some(c => c.x > box.x0 - circleR && c.x < box.x1 + circleR && c.y > box.y0 - circleR && c.y < box.y1 + circleR)
                    && (was.on || !comingIn.some(b => rows.some(r => b.x0 < r.x1 && b.x1 > r.x0 && b.y0 < r.y1 + stackGap && b.y1 + stackGap > r.y0)))
                    // A faded country's name stays off the land of the course that faded it. One that comes
                    // in is looked at both ways: the wider look has other points, and can miss what the next
                    // frame's finds, and the name would come and go for ever.
                    && (!aside(id) || isSelected || !(onCourseLand(rows, 0) || (!was.on && onCourseLand(rows, NAME_LAND_STEP / 2))))
                    // Closer in it can come off the coast it hung from, and further out lie on a neighbour. No
                    // longer visited, it goes, and comes back on its land.
                    && (visited ? onItsOwn(rows, id, was.on) : !was.hung);
                return { x, y, size, rows, fits };
            };
            let seen = look(name.spot);
            // Out of sight it takes the first of its places that is free.
            if (visited && !seen.fits && !name.on && !name.at && !cityNamesIn && !hushed && (isSelected || on > MIN_NAMED_RADIUS)) for (const spot of name.others) {
                const there = look(spot);
                if (there.fits) { name.spot = spot; name.hung = true; seen = there; break; }
            }
            const { x, y, size, rows, fits } = seen;
            name.room = fits ? name.room || now : 0;
            const next = arrive(firstNames ? undefined : name.at, name.on, fits && (name.on || firstNames || (!citiesStillNamed && now - name.room >= NAME_WAIT * 1000)) ? 1 : 0, step);
            // Gone from a place it may not stand at any more: the next frame tries its others.
            if (name.at > 0 && !next.at && (name.hung !== visited || name.others.length)) nameSoon = true;
            name.at = next.at; name.on = next.on;
            if (name.at !== +name.on) nameFading = true;
            if (fits && !name.on) nameSoon = true;
            // While it waits it keeps the place from smaller names that wait too, and
            // from no name that is there already: it may yet not come.
            if (fits && !name.on) comingIn.push(...rows);
            // A traced course dims the region NAMES with the regions they
            // belong to. Without it the picture is the one thing the reader
            // asked for — one line across the library — under a hundred place
            // names at full strength, all of them about somewhere else. The
            // course's own regions stay bright, which is what makes the route
            // legible as a route.
            const alpha = name.at * (regionMatches(p.region) ? 1 : 0.3)
                * (visited ? TRACE_VISIT_NAME : aside(id) ? TRACE_REGION_DIM : 1);
            // One on its way out has given its ground up already.
            labeller.placeName(name.spot.layout, x, y, { size, weight: isSelected ? 800 : 700, alpha }, name.on);
            if (alpha > VISIBLE_ALPHA) landNames.push({ rows, a: alpha });
        }
        // ---- a stage's names: over their own places, once the planet stands.
        const parts = stageRef.current?.parts() ?? [], pinned = stageRef.current?.pins;
        // Each stays where it was put for as long as it can.
        if (pinned && (parts.length || pinned.size)) {
            const seen = (at: Vec3[]) => at.map(turn).filter(v => v[2] > NAME_LIMB[1]).map(v => project(v, cx, cy, R));
            const circles = seen(stageRef.current?.marks() ?? []), settled = !!stageRef.current?.settled();
            // The planet has nothing round it: a name that ran over its rim would hang in the air.
            const clear = (size: number, layout: NameLayout, x: number, y: number, aside = 0) => labeller.nameRows(layout, x, y, size).every(r =>
                Math.hypot(Math.max(Math.abs(r.x0 - cx), Math.abs(r.x1 - cx)), Math.max(Math.abs(r.y0 - cy), Math.abs(r.y1 - cy))) < R * 0.97
                && r.x0 >= 0 && r.x1 <= w && r.y0 >= 0 && r.y1 <= h && labeller.free({ x0: r.x0 - aside, x1: r.x1 + aside, y0: r.y0 - STAGE_AIR, y1: r.y1 + STAGE_AIR }));
            // The course's name is gone before those of its phases come, and they before it.
            const going = [...pinned].some(([name, it]) => it.at > 0 && !parts.some(p => p.name === name));
            const calm = !stageRef.current?.veiled() && atRest(STAGE_CALM_PX), courseOf = new Map(placed.map(p => [p.region.id, p.region.projects[0]?.id]));
            // A frame can still have the old land under the new places.
            if (missedRef.current.of !== parts || missedRef.current.on !== terrain) {
                // The land of a name is the one the most of its places are on, and no two have the same if it can be helped.
                const homes = new Map<string, number[]>(), on = parts.filter(p => !p.quiet).flatMap(p => {
                    const count = new Map<number, number>();
                    for (const u of p.at) { const owner = terrain.ownerNear(u, NAME_GROUND_PX / R); if (courseOf.get(owner) === p.course) count.set(owner, (count.get(owner) ?? 0) + 1); }
                    return [...count].map(([land, n]) => ({ name: p.name, land, n }));
                }).sort((a, b) => b.n - a.n);
                for (const alone of [true, false]) for (const { name, land, n } of on) if (!homes.has(name) && !(alone && (n * 3 < on.find(o => o.name === name)!.n || [...homes.values()].some(l => l[0] === land)))) homes.set(name, [land]);
                // Its other lands come after it, for when that one has no room, and last those that are another's own.
                const own = new Set([...homes.values()].map(l => l[0]));
                for (const taken of [false, true]) for (const { name, land } of on) if (own.has(land) === taken && homes.get(name)![0] !== land) homes.get(name)!.push(land);
                // The land under a name can have become another course's: each looks once whether it has.
                if (missedRef.current.of) for (const it of pinned.values()) it.looked = false;
                missedRef.current = { of: parts, on: terrain, at: new Map(), homes };
            }
            const cam = camRef.current, missed = missedRef.current.at;
            const scene = [parts.length, circles.length, settled, w, h, Math.round(cx), Math.round(cy), Math.round(R), ...[cam.yaw, cam.pitch, Math.log(cam.k)].map(v => Math.round(v * R / STAGE_CALM_PX)), ...[...pinned].filter(([, it]) => it.on).map(([name]) => name)].join('|');
            for (const name of new Set([...parts.map(p => p.name), ...pinned.keys()])) {
                const part = parts.find(p => p.name === name), lands = missedRef.current.homes.get(name) ?? [];
                const every = seen(part?.at ?? []), weight = part?.quiet ? 600 : 700;
                const size = (part?.quiet ? MIN_LABEL_PX : clamp(R * STAGE_NAME, MIN_LABEL_PX, STAGE_NAME_PX)) * labelScale();
                const near = (layout: NameLayout, x: number, y: number) => every.some(p => Math.hypot(p.x - x, p.y - y) < STAGE_REACH + layout.w / 2);
                /** Whose land lies under it, at eight points. */
                const under = (layout: NameLayout, x: number, y: number) => [-0.5, -0.17, 0.17, 0.5].flatMap(i => [-0.3, 0.3].map(j => {
                    const u = worldAt(x + i * layout.w, y + j * layout.h);
                    return u ? terrain.ownerNear(u, NAME_GROUND_PX / R) : OCEAN;
                }));
                const share = (of: number[], is: (owner: number) => boolean) => of.filter(is).length / of.length;
                const foreign = (on: number[]) => share(on, o => o !== OCEAN && courseOf.get(o) !== part?.course);
                // One that stands there goes a little later than one would come, or it would come and go.
                let it = pinned.get(name);
                const stands = !!it?.on;
                const fair = (layout: NameLayout, x: number, y: number, stays = false) => clear(size, layout, x, y, part?.quiet && !stays ? STAGE_ASIDE : 0)
                    && Math.hypot(x - cx, y - cy) < R * Math.sqrt(1 - NAME_LIMB[0] ** 2)
                    // Another course's name on the new land would make that land its own.
                    && !(part?.quiet && (circles.some(c => Math.abs(c.x - x) < layout.w / 2 + 2 && Math.abs(c.y - y) < layout.h / 2 + 2)
                        || foreign(under(layout, x, y)) > STAGE_OVER * (stays ? 2 : 1)));
                let at = it && turn(it.u), spot = at && project(at, cx, cy, R);
                let fits = !!it && !!at && !!spot && at[2] > NAME_LIMB[0] && near(it.layout, spot.x, spot.y) && fair(it.layout, spot.x, spot.y, stands);
                const strange = (layout: NameLayout, x: number, y: number) => {
                    const on = under(layout, x, y);
                    return share(on, o => o === OCEAN) * 0.4 + foreign(on);
                };
                const inside = (land: number, layout: NameLayout, x: number, y: number) => {
                    const on = under(layout, x, y);
                    return share(on, o => o === land) >= STAGE_INSIDE && share(on, o => o !== OCEAN && o !== land) <= STAGE_OVER;
                };
                // The ground of a name that is there already is not taken, also when that one's turn comes later.
                const others = [...pinned].flatMap(([n, it]) => {
                    const v = n !== name && (it.on || (it.leaves && it.at > 0)) && parts.some(p => p.name === n && (!p.quiet || part?.quiet)) ? turn(it.u) : null;
                    return v && v[2] > NAME_LIMB[0] ? [{ ...project(v, cx, cy, R), layout: it.layout }] : [];
                });
                const free = (layout: NameLayout, x: number, y: number, stays = false) => fair(layout, x, y, stays)
                    && others.every(o => Math.abs(o.x - x) > (o.layout.w + layout.w) / 2 + (part?.quiet && !stays ? STAGE_ASIDE : 0) || Math.abs(o.y - y) > (o.layout.h + layout.h) / 2 + STAGE_AIR);
                // One that comes back does not come over another's.
                if (it && spot && !it.on) fits &&= free(it.layout, spot.x, spot.y);
                const among = (of: typeof every, may = free) => stageSpot(of, circles, labeller.layouts(name, { size, weight }), may, strange);
                // Land by land, so that it lies inside one of them; between them only when none has room.
                const search = () => {
                    const on = lands.map(land => seen(part!.at.filter(u => terrain.ownerNear(u, NAME_GROUND_PX / R) === land)));
                    for (const [i, land] of lands.entries()) {
                        const may = (layout: NameLayout, x: number, y: number) => free(layout, x, y) && inside(land, layout, x, y);
                        // On its own land also beside another phase's lights, before it goes to a second one.
                        const spot = among(on[i], may) ?? (i ? null : among(seen(parts.filter(p => !p.quiet).flatMap(p => p.at).filter(u => terrain.ownerNear(u, NAME_GROUND_PX / R) === land)), (layout, x, y) => near(layout, x, y) && may(layout, x, y)));
                        if (spot) return spot;
                    }
                    for (const its of on) {
                        const spot = among(its);
                        if (spot && !strays(strange(spot.layout, spot.x, spot.y), false, settled)) return spot;
                    }
                    return among(every);
                };
                if (it?.on && spot && fits && calm && !it.looked) { it.looked = true; it.leaves = strays(strange(it.layout, spot.x, spot.y), true, settled); }
                fits &&= !it?.leaves;
                // It comes back where it was, and looks for another place only when that one is taken or gone.
                if (!fits && !it?.on && !it?.at) {
                    if (!every.length) continue;
                    if (!calm || (going && !part?.quiet)) { nameSoon = true; continue; }
                    // Where there was no room is looked at again when the view or the names on it are others.
                    if (missed.get(name) === scene) continue;
                    const found = search(), u = found && worldAt(found.x, found.y);
                    if (!found || !u || strays(strange(found.layout, found.x, found.y), false, settled)) {
                        missed.set(name, scene);
                        continue;
                    }
                    missed.delete(name);
                    pinned.set(name, it = { u, layout: found.layout, at: 0, on: false, looked: true });
                    at = turn(u); spot = project(at, cx, cy, R); fits = true;
                }
                if (!it || !spot) continue;
                const had = it.on || it.at > 0;
                Object.assign(it, arrive(it.at, it.on, fits && (it.on || (calm && (!going || part?.quiet))) ? 1 : 0, step));
                // Gone now: another place is looked for on the next frame.
                if (had && !it.on && !it.at && every.length) nameFading = true;
                if (it.at !== +it.on) nameFading = true;
                if (fits && !it.on) nameSoon = true;
                labeller.placeName(it.layout, spot.x, spot.y, { size, weight, alpha: it.at * (part?.quiet ? STAGE_QUIET : 1) }, it.on);
                if (it.at > VISIBLE_ALPHA) landNames.push({ rows: labeller.nameRows(it.layout, spot.x, spot.y, size), a: it.at });
            }
        }
        // ---- the circles, one in every city of an open country. The ground is
        // quiet, so this is where "how far am I" is said, at full strength: an
        // empty ring, half full, full. A circle whose name is on the map wears
        // its ring at full strength; the others keep a faint one.
        {
            type Ring = { x: number; y: number; rx: number; ry: number; rotation: number; a: number };
            /** Every circle there is to see, faint or named or neither: no topic's name stands on one. */
            const drawn: { id: number; x: number; y: number; r: number }[] = [];
            const wanted: { topic: AtlasTopic; region: number; x: number; y: number; slot: number; dot: number; ring: Ring | null; dotReach: number | null; claim?: LabelClaim }[] = [];
            for (const { p, v: cv } of visible) {
                if (cv[2] < -0.02) continue;
                const its = cities.get(p.region.id);
                const inCircles = its?.open.circles ?? 0;
                if (inCircles <= 0.01 && !matched) continue;
                const dim = regionMatches(p.region) ? 1 : 0.16;
                const px = its?.px ?? (cityMap?.get(p.region.id)?.cityAngle ?? p.roomAngle) * R;
                // One size for every circle on the map, held inside a small city.
                const rr = Math.min(circleR, Math.max(2.4, px * 0.4));
                let slot = 0;
                const nameable = (its?.open.names ?? 0) > 0.01;
                for (const { topic, u } of p.topics) {
                    const x1 = u[0] * cY - u[1] * sY;
                    const y1 = u[0] * sY + u[1] * cY;
                    const vy = u[2] * cP - y1 * sP, vz = u[2] * sP + y1 * cP;
                    if (!flat && vz <= 0) continue;
                    let sx: number, sy: number;
                    if (flat) {
                        const sin = clamp(vy, -1, 1);
                        sx = cx + Math.atan2(x1, vz) * FLAT_DX_DLON * R;
                        sy = cy - flatRow(sin, Math.sqrt(1 - sin * sin)) * R;
                    } else {
                        sx = cx + x1 * R; sy = cy - vy * R;
                    }
                    const reach = rr + 6;
                    const shown = sx >= -reach && sx <= w + reach && sy >= -reach && sy <= h + reach;
                    if (!shown && (flat || !nameable)) continue;
                    const edge = ramped(flat ? 1 : vz, 0, LIMB_FADE);
                    const isMatch = matched ? matched.has(topic.id) : false;
                    const isFocused = focus?.topic?.id === topic.id || carded?.topic?.id === topic.id;
                    const onCourse = !traceAt || traceAt.has(topic.id);
                    let alpha = (isMatch ? 1 : inCircles) * edge * (matched && !isMatch ? 0.14 : dim) * (onCourse || isMatch ? 1 : 0);
                    for (const b of landNames) {
                        // From the nearest of its lines: between two of them it is covered once.
                        let away = Infinity;
                        for (const r of b.rows) away = Math.min(away, Math.max(r.x0 - sx, sx - r.x1, r.y0 - sy, sy - r.y1));
                        // A circle goes only when a name really covers it, never for a touch.
                        if (away < rr * 0.75) alpha *= 1 - Math.min(1, b.a * 1.6) * clamp((0.75 - away / rr) / 0.35, 0, 1);
                    }
                    if (alpha <= 0.01) continue;
                    const shape = flat ? { rx: rr, ry: rr, rotation: 0 } : capEllipse([x1, vy, vz], rr / R, cx, cy, R);
                    if (shown) {
                        drawn.push({ id: topic.id, x: sx, y: sy, r: Math.max(shape.rx, shape.ry) });
                        const share = shareOf(topic);
                        // Half full is halved straight down the SCREEN, however the globe tilts the circle.
                        const upright = Math.atan2(Math.cos(shape.rotation) / shape.ry, Math.sin(shape.rotation) / shape.rx);
                        const disc = (grow: number, from = 0, to = Math.PI * 2) => {
                            ctx.beginPath();
                            ctx.ellipse(sx, sy, shape.rx * grow, shape.ry * grow, shape.rotation, from, to);
                        };
                        // What is proven gives light.
                        if (share >= 1) {
                            const far = rr * 3.4;
                            ctx.globalAlpha = alpha;
                            ctx.drawImage(glowPicture(proofOf(topic)), sx - far, sy - far, far * 2, far * 2);
                        }
                        disc(1);
                        ctx.globalAlpha = alpha;
                        // Empty is a ring with its own ground showing through: a
                        // full disc is a black dot.
                        ctx.fillStyle = dark ? palette.deep : palette.lit;
                        ctx.globalAlpha = alpha * (dark ? 0.2 : 0.1);
                        ctx.fill();
                        ctx.globalAlpha = alpha;
                        ctx.fillStyle = proofOf(topic);
                        if (stepAt.has(topic.id)) { if (share > 0.01) { disc(Math.sqrt(share)); ctx.fill(); } }
                        else if (share >= 1) ctx.fill();
                        else if (share > 0) { disc(1, upright, upright + Math.PI); ctx.fill(); }
                        disc(1);
                        // A match keeps its own look: the rest is faded, and a ring in the accent is one colour too many on the land.
                        ctx.strokeStyle = palette.mark;
                        ctx.lineWidth = isMatch || isFocused ? 2 : 1.25;
                        ctx.globalAlpha = alpha * (isMatch || isFocused ? 1 : 0.6);
                        ctx.stroke();
                    }
                    if (nameable && edge > 0.5 && onCourse) {
                        wanted.push({ topic, region: p.region.id, x: sx, y: sy, slot: slot++, dot: edge * its!.open.names,
                            ring: shown ? { x: sx, y: sy, ...shape, a: alpha } : null, dotReach: shown ? Math.max(shape.rx, shape.ry) + 1 : null });
                    }
                }
            }
            ctx.globalAlpha = 1;

            // The collision rule (`labelOrder`): the topic the reader picked,
            // then what a search or a traced course left standing. The one
            // under the pointer has its name on the card. Within those, one name per country before
            // any country gets a second — walking country by country spends
            // the whole budget on whichever ones the array listed first.
            const claimOf = (n: { topic: AtlasTopic; slot: number }) => ({
                selected: pinnedRef.current?.topic?.id === n.topic.id,
                focus: false,
                undimmed: (!matched || matched.has(n.topic.id)) && (!traceAt || traceAt.has(n.topic.id)),
                size: -n.slot,
            });
            // Once each, not once per comparison: a sort compares n·log n times.
            for (const n of wanted) n.claim = claimOf(n);
            wanted.sort((a, b) => labelOrder(a.claim!, b.claim!));
            const fades = nameAlphaRef.current;
            const onScreen = new Set<number>();
            const named: { ring: Ring; a: number }[] = [];
            const style = { size: labelPx(TOPIC_NAME_PX), weight: 500 };
            const spots = topicSpotsRef.current;
            // Looking costs too much for the frames of a zoom: a name new to the
            // map waits for the first one the camera stands still on.
            const drawn0 = drawnFrom.current;
            const camStill = cam.yaw === drawn0.yaw && cam.pitch === drawn0.pitch && cam.k === drawn0.k;
            // The ground is part of what was looked at: borders that arrive under a
            // still map, or a library that changed, are looked at again.
            // So is a pick or a search that comes or goes: it names topics that
            // have no room, and gives the room back.
            const pinnedTopic = pinnedRef.current?.topic?.id;
            const of = [cityMap, terrain, matched, pinnedTopic], known = lookedAtRef.current;
            if (of.some((v, i) => v !== known.of[i])) lookedAtRef.current = { of, turn: known.turn + 1 };
            const seen = `${cam.yaw} ${cam.pitch} ${cam.k} ${w} ${h} ${flat} ${style.size} ${lookedAtRef.current.turn}`;
            const sheetW = 2 * Math.PI * FLAT_DX_DLON * R;
            /** A city's border on screen, or null when part of it is round the back. */
            const outlineOf = (region: number, id: number, x: number) => {
                const city = cityMap?.get(region)?.cities.find(c => c.id === id);
                if (!city) return null;
                const loops: number[][] = [];
                for (const { pts } of city.loops) {
                    const loop: number[] = [];
                    for (let i = 0; i < pts.length; i += 3) {
                        const v = turn([pts[i], pts[i + 1], pts[i + 2]]);
                        if (!flat && v[2] <= 0) return null;
                        const px = cx + v[0] * R;
                        // Across the sheet's seam the rest of the city is a world away.
                        loop.push(flat ? px - Math.round((px - x) / sheetW) * sheetW : px, cy - v[1] * R);
                    }
                    loops.push(loop);
                }
                return loops;
            };
            /** Names with no room in their own city, placed once every name that has it is. */
            const over: (() => void)[] = [];
            for (const { topic, region, x, y, dot, ring, dotReach } of wanted) {
                onScreen.add(topic.id);
                const want = dot * (matched && !matched.has(topic.id) ? 0.3 : 1)
                    // While the planet is TURNING it carries no topic names.
                    // Two reasons, and either would do on its own. Text sliding
                    // across a globe is not readable, so what it costs the
                    // reader is a screenful of moving words in the way of the
                    // shapes they are actually watching. And it is what the drift
                    // costs: placing every visible topic name on every frame of
                    // a turn takes several times the CPU of placing only the
                    // region names. Zeroing the target rather than
                    // skipping the collection means they fade out on their own
                    // ramp and fade back in when it stops, instead of being cut
                    // off mid-word.
                    * (moving ? 0 : 1)
                    // One subject per beat. While a replay is running the only
                    // topic name on the planet is the place it is arriving at,
                    // which was placed before any of these: a replay is a
                    // sentence being read out, and every other name on screen
                    // is something else asking to be read instead.
                    // The last stop's own name goes first when it ends.
                    * (stepNow != null || stopNames.has(topic.id) ? 0 : 1);
                const prev = fades.get(topic.id) ?? 0;
                const next = reduceMotion ? want : prev + (want - prev) * NAME_EASE;
                if (want === 0 && next < 0.01) { fades.set(topic.id, 0); continue; }
                // The name stands just above its dot, the way a town's name sits
                // beside its marker on a paper map. Centred on the dot, the
                // dot's ring showed through the letters as a stray mark.
                const dotR = (dotReach ?? 2.5) + 1;
                const lift = dotR + 1;
                // The dot a name points at stays visible: the name goes only
                // where its dot is uncovered, and no later name crosses it.
                // Nor does it cover another topic's: it goes under its own circle
                // when above has no room, and keeps its side while that holds.
                const mark = dotReach != null ? { x0: x - dotR, y0: y - dotR, x1: x + dotR, y1: y + dotR } : undefined;
                const clear = (box: Box) => !drawn.some(c => c.id !== topic.id && c.x > box.x0 - c.r && c.x < box.x1 + c.r && c.y > box.y0 - c.r && c.y < box.y1 + c.r);
                const finish = (placedName: boolean, alpha: number) => {
                    fades.set(topic.id, placedName ? alpha : 0);
                    if (placedName && Math.abs(alpha - want) > 0.01) fading = true;
                    if (placedName && ring) named.push({ ring, a: ring.a * Math.min(1, alpha) });
                };
                // Inside its own city first. While the view is changing a name
                // keeps the place it has, and looks again once the map rests.
                // Only a circle on the frame looks at all.
                const viewNow = `${seen} ${topic.title}`;
                const looks = want > 0 && x >= 0 && x <= w && y >= 0 && y <= h;
                if (!looks && !spots.has(topic.id)) spots.set(topic.id, { view: '', at: null, inside: false });
                const had = spots.get(topic.id), held = had?.at ?? null;
                if (looks && !had && !camStill && cityMap) { fades.set(topic.id, 0); waiting = true; continue; }
                const look = looks && (!had || (settled && had.view !== viewNow));
                if (looks && had && !look && had.view !== viewNow) waiting = true;
                const middle = (at: NamePlace) => { const { dx, dy } = placeOffset(at, lift); return [x + dx, y + dy] as const; };
                const put = (at: NamePlace, alpha = next) =>
                    labeller.placeLayout(at.layout, ...middle(at), { ...style, alpha: Math.max(alpha, 0.05) }, mark, clear);
                // Anywhere but where it was, a name comes in from nothing: it never hops.
                const from = (same: boolean) => (!had || same || reduceMotion ? next : Math.min(next, 0.05));
                // The first look is taken while other names are still finding
                // their places, so it is taken once more at rest.
                const note = (at: NamePlace | null, inside: boolean, none = false) => {
                    spots.set(topic.id, { view: settled ? viewNow : '', at, inside, none });
                    if (!settled) waiting = true;
                };
                /** Take the plainest of these with free ground: the one it has
                 *  first, unless another is a good deal plainer. */
                const take = (places: { at: NamePlace; cost: number }[], inside: boolean, fits: (at: NamePlace) => boolean) => {
                    const own = (at: NamePlace) => !!held && samePlace(at, held);
                    for (const p of places) if (own(p.at)) p.cost -= STAY;
                    for (const { at } of places.sort((a, b) => a.cost - b.cost)) {
                        const alpha = from(own(at));
                        if (!fits(at) || !put(at, alpha)) continue;
                        note(at, inside);
                        finish(true, alpha);
                        return true;
                    }
                    return false;
                };
                if (!look && held && had?.inside) { finish(put(held), next); continue; }
                const outline = look ? outlineOf(region, topic.id, x) : null;
                const all = outline ? placesRound(labeller.layouts(topic.title, style)) : [];
                const lands = (px: number, py: number) => {
                    const at = worldAt(px, py);
                    return !!at && terrain.ownerNear(at, NAME_GROUND_PX / R) === region;
                };
                if (outline && take(all.map(at => ({ at, cost: at.cost })), true, at => nameInside(outline, at, ...middle(at), lands))) continue;
                // The topic the reader picked or searched for is always named.
                const asked = !!matched?.has(topic.id) || pinnedTopic === topic.id;
                const outside = () => {
                    // In its way is a name that moved with the view: it is left
                    // out until the next look.
                    if (!look && held) { finish(put(held), next); return; }
                    if (outline) {
                        const places = all.flatMap(at => {
                            const over = overCost(outline, at, ...middle(at), lands);
                            return over <= MOST_OVER || asked ? [{ at, cost: at.cost + over }] : [];
                        });
                        if (take(places, false, () => true)) return;
                    }
                    if (look) note(null, false, !!outline);
                    if ((look ? !!outline : had?.none) && !asked) { finish(false, next); return; }
                    const alpha = from(!held);
                    const place = (under: boolean) => labeller.wrapLabel(topic.title, x, under ? y + lift : y - lift,
                        { ...style, alpha: Math.max(alpha, 0.05) }, Math.min(w * 0.5, 210), 2, under ? 'top' : 'bottom', mark, clear);
                    const below = nameBelowRef.current;
                    const was = below.has(topic.id);
                    const kept = place(was);
                    const placedName = kept || place(!was);
                    if (!kept && placedName) { if (was) below.delete(topic.id); else below.add(topic.id); }
                    finish(placedName, alpha);
                };
                // …and waits for nobody.
                if (asked) outside(); else over.push(outside);
            }
            for (const outside of over) outside();
            for (const id of [...spots.keys()]) if (!onScreen.has(id)) spots.delete(id);
            for (const id of [...fades.keys()]) if (!onScreen.has(id)) fades.delete(id);
            // A dot whose name is on the map wears a stronger ring, so it reads
            // as the place that name belongs to; the rest keep their quiet edge. It fades with its name.
            // Under the text: the names are painted on `flush()`.
            ctx.strokeStyle = palette.mark;
            ctx.lineWidth = 1.5;
            for (const { ring, a } of named) {
                if (a < 0.02) continue;
                ctx.globalAlpha = a;
                ctx.beginPath();
                ctx.ellipse(ring.x, ring.y, ring.rx, ring.ry, ring.rotation, 0, Math.PI * 2);
                ctx.stroke();
            }
            ctx.globalAlpha = 1;
        }

        // The clip comes off BEFORE the names are painted. A name is chrome
        // FOR a place, not paint on it, and clipping the text to the
        // silhouette cut every name near the limb in half: "ombinator Deal",
        // "tup Longevity", a whole rim of words with their first letters
        // behind the edge of the world.
        ctx.restore();
        labeller.flush(underCard);

        // ---- the rim, painted last and OUTSIDE the clip, so the silhouette is
        // a clean edge rather than a half-pixel of whatever ended up under it.
        ctx.globalAlpha = 1;
        ctx.beginPath();
        if (flat) sheetOutline(); else ctx.arc(cx, cy, R, 0, Math.PI * 2);
        ctx.strokeStyle = palette.rim;
        ctx.lineWidth = 1;
        ctx.stroke();

        // The arrow, over everything — including every label, which is why it
        // was held back this far.
        drawHead?.();

        drawnRef.current = { placed: all, open: opened };
        stageRef.current?.onPaint(landNames);

        // The card follows whatever it is anchored to, because the thing it is
        // anchored to MOVES: on a turning planet a card that stayed put would
        // be pointing at open ocean within a second.
        const held = pinnedRef.current || hoverRef.current;
        if (held) {
            const next = anchorFor(held);
            const prev = anchorRef.current;
            if (next && (!prev || Math.abs(prev.x - next.x) > 0.5 || Math.abs(prev.y - next.y) > 0.5
                || Math.abs(prev.r - next.r) > 0.5)) {
                anchorRef.current = next;
                setAnchor(next);
            }
        }

        // `flying` keeps the loop alive through a leg the reader is watching:
        // the camera may be perfectly still — a replay the reader is not
        // following, or a hop inside one cap — and the arrow is still crossing
        // it. Without it the flight stops on whatever frame the camera settled.
        // A cut still fading is the same: nothing may move, and the old path
        // is still going away.
        const citiesArriving = !!cityMap && cityFadeRef.current < 1;
        const busy = moving || zooming || fading || recolouring || arriving || citiesArriving || flying || !!flown?.cut;
        stillRef.current = !busy && !waiting && !nameSoon && !nameFading;
        // A topic's name that put its look off needs one frame once the map
        // rests, not every frame until then. A film draws every frame anyway.
        const { yaw, pitch, k } = camRef.current, from = drawnFrom.current;
        const at = yaw !== from.yaw || pitch !== from.pitch || k !== from.k ? now : from.at;
        drawnFrom.current = { yaw, pitch, k, at };
        // A hand on the map brings its own frames: the countries' names fade on
        // those, and ask for more only once it rests.
        const carried = now - at < NEXT_MOVE_MS;
        if (busy || (nameFading && !carried) || ((waiting || nameSoon || nameFading) && capture)) {
            if (waiting && capture && !busy) settledRef.current = true;
            requestDraw();
        } else {
            // A name half in goes on from the frame it was on.
            if (!nameFading) lastFrame.current = 0;
            if (waiting || nameSoon || nameFading) settleTimer.current = window.setTimeout(() => {
                settledRef.current = waiting && !nameFading;
                requestDraw();
            }, nameFading ? NEXT_MOVE_MS : waiting ? SETTLE_MS : NAME_WAIT * 1000);
        }
    };

    // ---- size ---------------------------------------------------------------
    useEffect(() => {
        const canvas = canvasRef.current, wrap = wrapRef.current;
        if (!canvas || !wrap) return;
        const ro = new ResizeObserver(() => {
            const r = wrap.getBoundingClientRect();
            const dpr = captureRatio(capture, r.width);
            refreshRootFontScale();
            dprRef.current = dpr;
            sizeRef.current = { w: r.width, h: r.height };
            // Capturing, the frame's size is the answer and the box is only
            // where it is drawn.
            canvas.width = capture ? capture.width : Math.round(r.width * dpr);
            canvas.height = capture ? capture.height : Math.round(r.height * dpr);
            // A resized canvas is empty, and it is shown before the next frame runs.
            drawRef.current();
        });
        ro.observe(wrap);
        return () => ro.disconnect();
    }, [capture]);

    // A browser that starts its graphics process again hands every canvas back empty. A still map has
    // nothing else to draw it for, and the names' own pictures are lost with it.
    useEffect(() => {
        const canvas = canvasRef.current;
        const back = () => { clearStamps(); requestDraw(); };
        canvas?.addEventListener('contextrestored', back);
        return () => canvas?.removeEventListener('contextrestored', back);
    }, [requestDraw]);

    // `trace` and `journeyStep` too: the loop stops once
    // nothing moves, and a replay's first step can reach `live` AFTER the frame
    // `followJourney` asked for — that frame sees no step, stops, and without a
    // draw on the step change the planet stood still for a whole GIF render.
    // Every field the draw reads from `live` is here: one left out (the region
    // names switch, the replay's pace) changed nothing on a still planet until
    // something else happened to move it.
    useEffect(() => { requestDraw(); },
        [placed, terrain, selectedId, matches, colorMode, hues, palette, spinning, stage?.inset, stage?.drift, trace, journeyStep, playing,
            tracePlaces, tracedRegions, visited, pace, regionNames, cityMap, topicById, requestDraw]);

    // The card is on the page a moment after the pointer found its place, and
    // the names under it make room once it is there.
    useEffect(() => { requestDraw(); }, [hover, pinned, anchor, requestDraw]);

    // An open card holds a region and a topic, and the layout under it is
    // rebuilt when a region is renamed or the atlas is drawn again: look the
    // card's region up in the new one, so it shows the new name, and close it
    // once that region (or topic) is gone.
    useLayoutEffect(() => {
        const was = pinnedRef.current || hoverRef.current;
        if (!was) return;
        const pin = resolveHeld(pinnedRef.current, placed);
        const hov = resolveHeld(hoverRef.current, placed);
        if (!pin && !hov) {
            // The page's selection is carried over (or dropped) by the page
            // itself, by region signature (AtlasView).
            dismissCard();
            return;
        }
        pinnedRef.current = pin; hoverRef.current = hov;
        setPinned(pin); setHover(hov);
        const a = anchorFor((pin || hov)!);
        anchorRef.current = a; setAnchor(a);
        requestDraw();
    }, [placed]);  // eslint-disable-line react-hooks/exhaustive-deps

    /**
     * Move the ground under the hand by (dx, dy) screen pixels: a turn of the
     * distance over the radius — which is what makes a slow drag near the limb
     * turn the planet further than the same drag across the middle, exactly as
     * a real one would. On the sheet a radian of longitude across the middle is
     * `FLAT_DX_DLON` units, so the ground there moves with the hand.
     *
     * Deliberately an EVEN turn per pixel, and not the solve that puts the
     * grabbed point exactly under the cursor: that solve is right and it FEELS
     * wrong. Its gain is `1/cos θ` of the grabbed point's angle, so the same
     * hand movement turns the planet gently in the middle of the disc and
     * violently near the rim, and where it cannot oblige at all — a near-polar
     * point, a cursor past the silhouette, the pitch clamp — it has to hand
     * back to this formula and take a fresh hold, so a drag crossing that line
     * changes gain mid-gesture. It was built, measured (the grabbed point
     * tracked the cursor to 2px) and taken out again: it reads as jagged.
     */
    const pan = useCallback((dx: number, dy: number) => {
        const R = Math.max(radius(), 1);
        const cam = camRef.current;
        const across = flatRef.current ? FLAT_DX_DLON : 1;
        cam.yaw -= dx / (R * across) / Math.max(0.35, Math.cos(cam.pitch));
        cam.pitch = pitchAt(cam.pitch + dy / R, cam.k);
    }, [radius, pitchAt]);

    /**
     * Zoom to `k`: the planet about its own middle, the sheet about `at`, the point on screen
     * whose ground stays under the pointer. Moving it by the pixels the zoom carried it is exact
     * at the sheet's middle and close everywhere a zoomed-in reader points.
     *
     * On a sheet held where a course left it (`heldRef`) the zoom also brings the middle back to
     * the frame's own, a share at a time (`liftLeft`): zoomed all the way out it fills the frame.
     */
    const zoomTo = useCallback((k: number, at?: { x: number; y: number }) => {
        const cam = camRef.current;
        const { w, h } = sizeRef.current;
        const k0 = cam.k, R0 = radius();
        const { cx, cy } = discView(w, h, liftRef.current);
        cam.k = clamp(k, surfaceRef.current.minK, surfaceRef.current.maxK);
        if (!flatRef.current || !w || !h) return;
        const held = heldRef.current;
        if (cam.k === k0) {
            // No further out to go, and asked to: what is left of the lift is eased away.
            if (held && k < k0) heldRef.current = null;
            return;
        }
        if (held) {
            // Gone by the scale at which the sheet just fills the frame: any later, and a band
            // would show under it. A course that was wider than that has the whole world's to go.
            const R = radius(), fills = flatUnit(w, h);
            const floor = held.R > fills * 1.001 ? fills : fills * flatMinK(w, h);
            const { maxK } = surfaceRef.current;
            const left = liftLeft(held.left, R0, R, held.R, floor);
            const kAt = (lift: number) => R / flatUnit(w, Math.max(1, h - 2 * lift));
            // As close as the zoom goes, what a smaller lift takes off the scale cannot be made up
            // for: the lift stays, or zooming in would draw the land smaller.
            if (kAt(held.lift * left) <= maxK) {
                held.left = left;
                liftRef.current = held.lift * left;
            }
            // Out there, or where it leaves a band beside a sheet that could fill the frame, what is
            // left is eased away like any other lift.
            const spare = FLAT_HALF_H * R - h / 2;
            if (!held.left || R <= floor * 1.001 || (R >= fills && Math.abs(liftRef.current) > spare)) heldRef.current = null;
            cam.k = clamp(kAt(liftRef.current), surfaceRef.current.minK, maxK);
        }
        if (!at) return;
        const grow = radius() / R0;
        // A middle on its way back slides the whole sheet and is not panned against: a turn of the
        // camera bends the land at the edges by far more than the slide moves it.
        pan((at.x - cx) * (1 - grow), (at.y - cy) * (1 - grow));
    }, [radius, pan]);

    // ---- pointer -------------------------------------------------------------
    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        let dragging = false;
        let moved = 0;
        let last = { x: 0, y: 0, t: 0 };
        /**
         * How fast the planet is turning under the hand, in radians a second,
         * read off the CAMERA rather than off the pointer — after the solve the
         * two are not the same number, and the flick a release throws is about
         * the planet. It lives here rather than in `spinRef` on purpose: a
         * velocity the frame loop can see is a velocity the frame loop
         * INTEGRATES, and a drag that both moves the camera itself and feeds a
         * loop that moves it again turns the planet about twice as far as the
         * hand asked for — measured at 192% of the drag — and goes on turning
         * it while a still hand holds the button down.
         */
        let flick = 0;
        /** …and how fast the hand itself was going, which is what decides
         *  whether the release was a throw at all. */
        let handPx = 0;
        let flickAt = 0;
        const pinches = new Map<number, { x: number; y: number }>();
        let pinchBase = 0;
        /** Where the two fingers' middle was on the last move: what they carry. */
        let pinchMid = { x: 0, y: 0 };
        /** A second finger came down during this gesture, so nothing that ends
         *  it is a tap: lifting one finger of a pinch selected whatever was
         *  under that finger. */
        let pinched = false;

        const local = (e: PointerEvent) => {
            const r = canvas.getBoundingClientRect();
            return { x: e.clientX - r.left, y: e.clientY - r.top };
        };

        const onDown = (e: PointerEvent) => {
            // A right or middle click neither drags nor picks: with no drag
            // started, its release reaches no pick in `onUp` either.
            if (!pressesMap(e)) return;
            canvas.setPointerCapture(e.pointerId);
            pinches.set(e.pointerId, local(e));
            if (pinches.size >= 2) {
                if (stageRef.current) takeCamera();
                // A third finger holds the gesture where it is (no move reads
                // it) and leaves it a pinch: it was a fresh tap before, and
                // lifting it selected whatever was under it.
                pinchBase = 0;
                if (pinches.size === 2) {
                    const [a, b] = [...pinches.values()];
                    pinchBase = Math.hypot(a.x - b.x, a.y - b.y);
                    pinchMid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
                }
                pinched = true;
                return;
            }
            pinched = false;
            dragging = true;
            moved = 0;
            const p = local(e);
            last = { ...p, t: performance.now() };
            flick = 0;
            handPx = 0;
            flickAt = 0;
            // On a stage a press by itself does nothing, so it does not stop the planet's own turn either;
            // one the reader has flung is caught.
            if (!stageRef.current || spinRef.current) takeCamera();
            canvas.style.cursor = 'grabbing';
        };

        const onMove = (e: PointerEvent) => {
            const p = local(e);
            if (pinches.has(e.pointerId)) pinches.set(e.pointerId, p);
            if (pinches.size === 2) {
                const [a, b] = [...pinches.values()];
                const d = Math.hypot(a.x - b.x, a.y - b.y);
                const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
                if (pinchBase > 0) {
                    // On the sheet the ground between the fingers stays between
                    // them, as under the wheel's pointer; the planet zooms
                    // about its middle, as it does for the wheel.
                    zoomTo(camRef.current.k * (d / pinchBase), mid);
                    // Two fingers sliding together carry the map with them.
                    pan(mid.x - pinchMid.x, mid.y - pinchMid.y);
                    requestDraw();
                }
                pinchBase = d;
                pinchMid = mid;
                return;
            }
            if (pinches.size > 2) return;
            if (dragging) {
                const dx = p.x - last.x, dy = p.y - last.y;
                const before = moved;
                moved += Math.hypot(dx, dy);
                if (stageRef.current && before <= CLICK_SLOP) {
                    if (moved <= CLICK_SLOP) { last = { ...p, t: performance.now() }; return; }
                    takeCamera();
                }
                const cam = camRef.current;
                const wasYaw = cam.yaw;
                pan(dx, dy);
                const t = performance.now();
                // Nothing here touches `spinRef`: while the hand is on the
                // planet the hand is the only thing moving it.
                if (t > last.t) {
                    const secs = (t - last.t) / 1000;
                    flick = (cam.yaw - wasYaw) / secs;
                    handPx = Math.hypot(dx, dy) / secs;
                }
                flickAt = t;
                last = { ...p, t };
                requestDraw();
                return;
            }
            const hit = pick(p.x, p.y);
            canvas.style.cursor = hit ? 'pointer' : 'grab';
            if (pinnedRef.current) return;             // a pin outlives a hover
            const same = hit && hoverRef.current
                && hit.kind === hoverRef.current.kind
                && hit.region.id === hoverRef.current.region.id
                && hit.topic?.id === hoverRef.current.topic?.id;
            if (same) return;
            hoverRef.current = hit;
            setHover(hit);
            const a = hit ? anchorFor(hit) : null;
            anchorRef.current = a;
            setAnchor(a);
            requestDraw();
        };

        const onUp = (e: PointerEvent) => {
            pinches.delete(e.pointerId);
            // The next move of whichever two are left takes their spread as
            // its start: after a third finger they may not be the first pair.
            pinchBase = 0;
            if (!dragging) return;
            if (pinched) {
                // One finger of a pinch came up: the one still down carries on
                // as a drag from where IT is. Left holding the first finger's
                // starting point, its next move applied that whole gap as a pan.
                if (pinches.size === 1) {
                    const [rest] = [...pinches.values()];
                    last = { ...rest, t: performance.now() };
                    flick = 0; handPx = 0; flickAt = 0;
                    return;
                }
                if (pinches.size > 1) return;
                dragging = false;
                pinched = false;
                canvas.style.cursor = 'grab';
                spinRef.current = 0;
                requestDraw();
                return;
            }
            dragging = false;
            canvas.style.cursor = 'grab';
            if (moved > CLICK_SLOP) {
                // A flick keeps turning. Anything slower than that, or let go
                // of after a pause, has come to rest on purpose and must stay
                // where it was put.
                const still = performance.now() - flickAt > FLICK_STILL_MS
                    || handPx < FLICK_MIN_PX;
                spinRef.current = still ? 0 : flick;
                requestDraw();
                return;
            }
            spinRef.current = 0;
            const p = local(e);
            const hit = pick(p.x, p.y);
            if (!hit) { dismissCard(); live.current.onSelect(null); requestDraw(); return; }
            pinnedRef.current = hit;
            hoverRef.current = hit;
            setPinned(hit); setHover(hit);
            const a = anchorFor(hit);
            anchorRef.current = a; setAnchor(a);
            live.current.onSelect(hit.region.id);
            requestDraw();
        };

        const onLeave = () => {
            if (pinnedRef.current) return;
            hoverRef.current = null; setHover(null);
            anchorRef.current = null; setAnchor(null);
            requestDraw();
        };

        const onWheel = (e: WheelEvent) => {
            e.preventDefault();
            takeCamera();
            // The whole planet, about its own middle — the scroll changes how
            // close you are and nothing else.
            //
            // A plane's zoom has an anchor: the point you scroll on stays where
            // it is and everything grows around it, and the obvious translation
            // of that to a sphere is to turn the planet toward whatever is
            // under the pointer. It was tried and it is wrong: turning and
            // zooming at once means a scroll does two things, the planet swings
            // under a pointer that was only asking for a closer look, and a
            // reader who scrolls twice ends up somewhere they never chose.
            // Turning is what a drag is for.
            //
            // The sheet IS a plane, and there the anchor is what every map
            // does: the ground under the pointer stays under it (`zoomTo`).
            zoomTo(camRef.current.k * Math.exp(-wheelPixels(e) * 0.0015), local(e as unknown as PointerEvent));
            requestDraw();
        };

        canvas.addEventListener('pointerdown', onDown);
        canvas.addEventListener('pointermove', onMove);
        canvas.addEventListener('pointerup', onUp);
        canvas.addEventListener('pointercancel', onUp);
        canvas.addEventListener('pointerleave', onLeave);
        canvas.addEventListener('wheel', onWheel, { passive: false });
        return () => {
            canvas.removeEventListener('pointerdown', onDown);
            canvas.removeEventListener('pointermove', onMove);
            canvas.removeEventListener('pointerup', onUp);
            canvas.removeEventListener('pointercancel', onUp);
            canvas.removeEventListener('pointerleave', onLeave);
            canvas.removeEventListener('wheel', onWheel);
        };
    }, [anchorFor, dismissCard, pan, pick, requestDraw, takeCamera, zoomTo]);

    // ---- the handle ----------------------------------------------------------
    /** Turn to face `u`, taking the short way round, and hold the camera there. */
    const turnTo = useCallback((
        u: Vec3, k?: number, ease?: { omega: number; kOmega: number }, instant = false,
    ) => {
        const { yaw, pitch } = faceOn(u);
        placedCamRef.current = true;
        // A yaw target two turns away is the same place and three seconds of
        // spinning to reach it.
        const cur = camRef.current.yaw;
        const kGoal = k == null ? undefined : clamp(k, surfaceRef.current.minK, surfaceRef.current.maxK);
        const goal = {
            yaw: yaw + Math.round((cur - yaw) / (Math.PI * 2)) * Math.PI * 2,
            pitch: pitchAt(pitch, kGoal ?? camRef.current.k),
            k: kGoal,
            omega: ease?.omega, kOmega: ease?.kOmega,
        };
        if (instant) {
            // Already there: a film's first frame, which must not be a move.
            camRef.current = { yaw: goal.yaw, pitch: goal.pitch, k: goal.k ?? camRef.current.k };
            camVelRef.current = { yaw: 0, pitch: 0, lk: 0 };
            targetRef.current = null;
        } else {
            targetRef.current = goal;
        }
        spinRef.current = 0;
        setSpinning(false);
        requestDraw();
    }, [requestDraw, pitchAt]);

    const flyTo = useCallback((regionId: number) => {
        const p = live.current.placed.find(x => x.region.id === regionId);
        if (!p) return;
        placedCamRef.current = true;
        followRef.current = false;
        const { yaw, pitch } = faceOn(p.u);
        // Take the short way round: a yaw target two turns away is the same
        // place and three seconds of spinning to reach it.
        const cur = camRef.current.yaw;
        const wrapped = yaw + Math.round((cur - yaw) / (Math.PI * 2)) * Math.PI * 2;
        // The whole sheet shows every country a few per cent of the frame wide,
        // so on the sheet a fly-to also comes close enough to see the country,
        // stopping short of a small one filling the frame, and never back out.
        // A held lift goes on the way, so the scale stood at is told in the frame without it.
        const { w, h } = sizeRef.current;
        const stands = heldRef.current ? radius() / flatUnit(w, h) : camRef.current.k;
        const k = flatRef.current
            ? Math.max(stands, Math.min(reachK(p.cap * 1.6), FLY_TO_K))
            : undefined;
        targetRef.current = { yaw: wrapped, pitch: pitchAt(pitch, k ?? camRef.current.k), k };
        spinRef.current = 0;
        setSpinning(false);
        requestDraw();
    }, [requestDraw, pitchAt, reachK, radius]);

    const reset = useCallback(() => {
        // On a page's stage the way home is the reader's own move, like any other.
        if (stageRef.current) takeCamera();
        // The opening view is a place on the planet, not a number of turns
        // away from one. Yaw accumulates — the idle drift alone adds a full
        // turn every eighty seconds — so easing to a literal 0 spins the globe
        // back through every revolution it has made since the page opened,
        // which on a map left drifting is a good ten seconds of unwinding.
        // `Math.round` picks the equivalent angle nearest where it already is,
        // the same short-way-round the fly-to takes.
        const cur = camRef.current.yaw;
        followRef.current = false;
        followKRef.current = null;
        // The zoom travels with the turn rather than being assigned under it:
        // going back to the opening view is one move, and half of it arriving a
        // frame after the button was pressed is what made it read as two.
        const home = homeRef.current;
        targetRef.current = {
            yaw: home.yaw + Math.round((cur - home.yaw) / (Math.PI * 2)) * Math.PI * 2,
            pitch: clamp(home.pitch, -MAX_PITCH, MAX_PITCH), k: 1,
        };
        spinRef.current = 0;
        // Back to where it opened, still: the drift was the planet introducing
        // itself, and a reset is the reader asking for a view, not for the
        // introduction again.
        setSpinning(false);
        requestDraw();
    }, [requestDraw, takeCamera]);

    /**
     * Put a whole course in front of the reader.
     *
     * A plane frames a bounding box; a sphere cannot, because a course spread
     * over more than a hemisphere has no view containing it. So this is the two
     * things that ARE available: turn the middle of the course to face the
     * reader, and pick the zoom at which its furthest topic from that middle is
     * still comfortably on the disc (`reachK`). On the sheet the same: its
     * middle is where nothing is bent, so the course goes there, and then the
     * land it is on is moved clear of what floats over the map (`seatOf`).
     */
    const takeInCourse = useCallback((
        course: CourseTrace, ease?: { omega: number; kOmega: number }, instant = false,
    ) => {
        const places = live.current.tracePlaces;
        if (!places) return;
        const seen: { u: Vec3; w: number }[] = [];
        for (const id of course.points.keys()) {
            const p = places.get(id);
            if (p) seen.push({ u: p.u, w: 1 });
        }
        const middle = meanDirection(seen);
        if (!middle) return;
        let reach = 0;
        for (const p of seen) reach = Math.max(reach, angleBetween(middle, p.u));
        const S = surfaceRef.current;
        // Asked for again, it is the size it was, however far the map is on its way: never by the lift
        // of the moment. The end of a replay is the size the replay had, in the box above the player.
        const box = sizeRef.current;
        let fit = reach > 1e-4 ? reachK(reach, ease ? viewAbove(box.w, box.h, insetRef.current).lift : 0) : S.followK;
        // The sheet's middle stands above the player, so its lower edge can end just short of the
        // map's: a course that leaves only a thin band there comes that much closer instead.
        const { w, h } = sizeRef.current;
        let to = middle;
        seatRef.current = { dy: 0, w: 0, h: 0, room: 0 };
        if (flatRef.current && w && h) {
            if (w < h) fit *= UPRIGHT_CLOSER;
            const above = viewAbove(w, h, insetRef.current), unit = flatUnit(w, above.h);
            const covers = (h / 2 + above.lift) / (FLAT_HALF_H * unit);
            if (fit < covers && fit * COVER_STRETCH >= covers) fit = covers;
            fit = clamp(fit, S.minK, S.followK);
            const on = new Set<number>();
            for (const id of course.points.keys()) { const p = places.get(id); if (p) on.add(p.regionId); }
            // The course's own land, where that holds most of it: a small one says little about the rest.
            const own = new Set<number>();
            let ownTopics = 0;
            for (const p of live.current.placed) {
                const its = on.has(p.region.id) ? p.topics.filter(t => places.has(t.topic.id)).length : 0;
                if (its * 2 > p.topics.length) { own.add(p.region.id); ownTopics += its; }
            }
            if (ownTopics * 2 < places.size) own.clear();
            // The land keeps its size: a lift that changes takes the zoom with it.
            const R = unit * fit, face = faceOn(middle);
            let { yaw } = face, pitch = 0;
            // The sheet bends as it turns, so where it stands is asked again after each move.
            for (let i = 0; i < 3; i++) {
                pitch = pitchAt(face.pitch, fit);
                const main: { x: number; y: number }[] = [], rest: { x: number; y: number }[] = [];
                for (const land of live.current.terrain.territories) {
                    if (!on.has(land.id)) continue;
                    const into = own.has(land.id) ? main : rest;
                    for (const { pts } of land.loops) for (let j = 0; j < pts.length; j += 3) {
                        const [x, y] = rotate([pts[j], pts[j + 1], pts[j + 2]], yaw, pitch, true);
                        into.push({ x: w / 2 + x * R, y: h / 2 - above.lift - y * R });
                    }
                }
                const { dx, dy, room } = seatOf(main, rest, w, h - 2 * above.lift, switchRef.current);
                yaw -= dx / (R * FLAT_DX_DLON * Math.max(0.2, Math.cos(pitch)));
                seatRef.current = { dy, w, h: above.h, room };
                fit = R / flatUnit(w, Math.max(1, above.h + 2 * dy));
            }
            to = unrotate([0, 0, 1], yaw, pitch);
        }
        // The replay lets go of the camera: while it follows, a target is
        // ignored, and the ending (`endJourney`) stood still on the last step.
        followRef.current = false;
        followKRef.current = null;
        turnTo(to, clamp(fit, S.minK, S.followK), ease, instant);
        if (targetRef.current) targetRef.current.course = true;
    }, [turnTo, reachK, pitchAt]);

    const face = useCallback((middle: Vec3, k: number, { omega = EASE_OMEGA, instant = false }: { omega?: number; instant?: boolean } = {}) => {
        turnTo(middle, k, { omega, kOmega: omega }, instant);
    }, [turnTo]);

    const frameOnCourse = useCallback((course: CourseTrace, opts?: { instant?: boolean }) => {
        takeInCourse(course, undefined, !!opts?.instant);
    }, [takeInCourse]);

    /**
     * …and the same place, arrived at as an ENDING rather than as a choice.
     *
     * The plane's reason, and the planet has one of its own on top of it: the
     * camera that has been riding the arrow is still turning when the last
     * landing is held, and a fly-to at `EASE_OMEGA` takes that turn over at four
     * times the speed it was going. Softer, and the planet keeps rolling the way
     * it was rolling while it widens out.
     */
    const endJourney = useCallback((course: CourseTrace) => {
        takeInCourse(course, { omega: END_OMEGA, kOmega: END_ZOOM_OMEGA });
    }, [takeInCourse]);

    const followJourney = useCallback(() => {
        // Nothing is snapped here. The next frame sees the flag, works out
        // where the arrow is, and turns the planet toward it on the same easing
        // every other move uses — a cut to the start of a journey would lose
        // the connection between the planet the reader was looking at and the
        // one they are now in.
        followRef.current = true;
        seatRef.current = { dy: 0, w: 0, h: 0, room: 0 };
        placedCamRef.current = true;
        // The held shot starts from what the journey asks for, so resuming
        // rides in from wherever the reader left the planet rather than from a
        // zoom the last replay happened to settle on.
        followKRef.current = null;
        // …and the zoom keeps whatever speed the camera had: handed over
        // mid-move, the arm carries that move on rather than starting still.
        followLkRef.current = camVelRef.current.lk;
        setSpinning(false);
        requestDraw();
    }, [requestDraw]);

    useImperativeHandle(ref, () => ({
        flyTo, reset, frameOnCourse, endJourney, followJourney,
        journeyAt: () => (flightRef.current.target == null ? null : flightRef.current.at),
        camera: () => ({ ...camRef.current }),
        canvas: () => canvasRef.current,
        settled: () => stillRef.current && frameRef.current === 0 && targetRef.current == null,
        citiesSettled: () => !citiesRef.current.pending && live.current.cityMap === citiesRef.current.built,
        dismissCard: () => {
            if (!hoverRef.current && !pinnedRef.current) return false;
            dismissCard();
            return true;
        },
        placeOf: id => {
            for (const p of live.current.placed) for (const t of p.topics) if (t.topic.id === id) return t.u;
            return null;
        },
        view: () => {
            const { w, h } = sizeRef.current;
            if (!w || !h) return null;
            const { yaw, pitch, k } = camRef.current, R = radius();
            const { cx, cy } = discView(w, h, liftRef.current);
            return {
                cx, cy, R, k,
                spot: (u, lift = 0) => {
                    const v = rotate(u, yaw, pitch, flatRef.current);
                    const s = project(v, cx, cy, R * (1 + lift));
                    return { x: s.x, y: s.y, front: v[2] };
                },
            };
        },
        face,
        redraw: requestDraw,
        atRest,
    }), [flyTo, reset, frameOnCourse, endJourney, followJourney, dismissCard, atRest, radius, face, requestDraw]);

    const zoomBy = useCallback((f: number) => {
        const going = stepRef.current;
        takeCamera();
        const { k } = camRef.current, { minK, maxK } = surfaceRef.current;
        // Never past where the zoom ends, or a press the other way would first have to come back.
        const left = Math.log(clamp(k * Math.exp((going?.left ?? 0) + Math.log(f)), minK, maxK) / k);
        // Nothing left with one under way is a press that took it back; with none, the end of the range.
        if (motionReduced() || (!going && Math.abs(left) < 1e-3)) zoomTo(k * f);
        else stepRef.current = { left, v: going?.v ?? 0 };
        requestDraw();
    }, [requestDraw, takeCamera, zoomTo]);

    // ---- keyboard ------------------------------------------------------------
    const onKeyDown = (e: ReactKeyboardEvent) => {
        // One key press moves the land as far as a short drag would, on either
        // surface: `pan` already knows how far a pixel turns each.
        const step = Math.max(radius(), 1) * 0.12;
        // The zoom a press of + asked for goes on while an arrow moves the map.
        const nudge = (dx: number, dy: number) => { const going = stepRef.current; takeCamera(); stepRef.current = going; pan(dx, dy); };
        const acts: Record<GlobeKeyAction, () => void> = {
            left: () => nudge(step, 0),
            right: () => nudge(-step, 0),
            up: () => nudge(0, step),
            down: () => nudge(0, -step),
            zoomIn: () => zoomBy(1.3),
            zoomOut: () => zoomBy(1 / 1.3),
            reset: () => reset(),
            fullscreen: () => onToggleFullscreen(),
            // No Escape here: the page owns it (`AtlasView`), one layer at a
            // time — the card, the selection, the traced course, full screen —
            // whatever holds focus. A second handler on the canvas is how one
            // press once closed the card AND left full screen.
        };
        // Null for a key that is not the map's, Ctrl/Cmd/Alt chords included:
        // those go on to the browser untouched.
        const action = globeKeyAction(e);
        if (!action) return;
        e.preventDefault();
        acts[action]();
        requestDraw();
    };

    const card = pinned || hover;
    const isPinnedTopic = !!(pinned?.topic && card?.topic?.id === pinned.topic.id);

    // A frame being recorded is not a map being read: no controls to press, no
    // hint to read, no card to open, and nothing the pointer can move. A single
    // branch rather than five props, because they are one decision.
    if (capture) {
        return (
            <div ref={wrapRef} className="relative w-full h-full overflow-hidden">
                <canvas
                    ref={canvasRef}
                    aria-hidden="true"
                    className="block w-full h-full pointer-events-none select-none"
                />
            </div>
        );
    }

    return (
        <div
            ref={wrapRef}
            className="relative w-full h-full overflow-hidden bg-slate-50 dark:bg-slate-900"
        >
            <canvas
                ref={canvasRef}
                // A stage is a picture behind a page's words: neither the keyboard nor a reader's voice stops at it.
                tabIndex={stage ? undefined : 0}
                role={stage ? undefined : 'application'}
                aria-label={flat
                    ? tr("Topic map. Drag to move, scroll or pinch to zoom, arrow keys to pan, plus and minus to zoom, 0 to fit, f for full screen. The atlas index carries the same information as text.")
                    : tr("The library as a planet. Drag to turn it, scroll or pinch to zoom, arrow keys to turn, plus and minus to zoom, 0 to reset, f for full screen. The atlas index carries the same information as text.")}
                onKeyDown={onKeyDown}
                className="block w-full h-full touch-none outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-inset"
                style={{ cursor: 'grab' }}
            />

            {!stage && <MapOverlay top={children} player={player} onInset={onInset} onSwitch={onSwitch} clearDock={clearDock} controls={controls ? [
                { icon: Plus, name: tr("Zoom in"), act: () => zoomBy(1.4) },
                { icon: Minus, name: tr("Zoom out"), act: () => zoomBy(1 / 1.4) },
                flat
                    ? { icon: Locate, name: tr("Fit the whole map"), act: reset }
                    : { icon: RotateCcw, name: tr("Back to the opening view"), act: reset },
                {
                    icon: fullscreen ? Minimize2 : Maximize2,
                    name: fullscreen ? tr("Leave full screen") : tr("Full screen"),
                    act: onToggleFullscreen,
                },
            ] : null} />}

            {card && anchor && (
                <AtlasCard
                    focus={card as AtlasFocus}
                    anchor={anchor}
                    size={sizeRef.current}
                    interactive={isPinnedTopic}
                    onOpenTopic={t => live.current.onOpenTopic(t)}
                />
            )}
        </div>
    );
});

export default GlobeMap;
