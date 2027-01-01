import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { dayHeaders } from '../../utils/locale';
import { hexToRgb } from '../../utils/color';
import { MousePointer2 } from 'lucide-react';
import { api } from '../../api';
import { modelSetHere } from '../../refusedSettings';
import { useStore, themeKeyOf } from '../../store';
import Switch from '../ui/Switch';
import { getVisualKind, loadRenderer } from '../visuals/registry';
import { readVisualPalette } from '../visuals/palette';
import { DrillLauncher } from '../drills/DrillLauncher';
import { SettingRow } from '../ui/SettingRow';
import { ListSection, TILE } from '../ui/List';
import { useElementWidth } from '../../hooks/useElementWidth';
import { useRootFontSize } from '../../hooks/useRootFontSize';
import { cx } from '../ui/vocabulary';
import { playSampleArrival, nudgeSketch, muteSketch, playClass, reducedMotion } from './sampleReveal';
import { holdSampleStill, stillAtNextTop } from './sampleStill';
import { switchSaver } from '../../utils/switchSaver';
import { isRtl, isolate } from '../../utils/direction';
import { drawsHardVisuals } from '../../utils/modelTiers';

/**
 * Where the switched-off animation sample stands still: the ball at the TOP of
 * its arc, in the middle of the card, with the half of the flight it has made
 * drawn behind it. Read off the sample below: the flight begins at 1.2 s, lasts
 * 3.2 s, covers the whole arc (by length) in the first 0.7 of that, and the
 * arc is symmetric — so the top is half of 0.7 × 3.2 s in. The build parts are
 * frozen long before. The website's tile poster is this same frame.
 * `arrival-gates.mjs` recomputes it from the sample's own attributes.
 */
const ANIMATION_STILL_S = 1.2 + 3.2 * 0.7 / 2;
/**
 * The flight repeats every 3.2 s, so the ball is at the top again at
 * `ANIMATION_STILL_S` + n × this. Switched off mid-flight, it finishes the
 * throw and stands still at the next of those (`stillAtNextTop`).
 */
const ANIMATION_LOOP_S = 3.2;

/**
 * Settings → AI & Models → "Visuals": what the tutor may draw, shown as the
 * things themselves.
 *
 * This replaced a three-way radio ("Auto / Always on / Off") that governed two
 * of eight kinds and named none of them. A learner deciding whether to allow
 * simulations wants to SEE a simulation; and the other six kinds — the ones a
 * small model gets right — were not switchable at all. So every kind is a card
 * with a live sample drawn by the real renderer, and a switch. A kind that is
 * off is greyed out and dropped from what the model is told; nothing already
 * generated stops rendering, because the gate decides what the model is
 * offered, never what the page can draw.
 *
 * The three hard kinds stand in a group of their own. They keep their
 * model-size gate (`visual_tier`, read on the server by `p5Allowed`): the switch
 * at the top of the group turns it on, and says how the model in use fares.
 * While the gate leaves that model out, the three show as off and locked, since
 * that is what the learner gets; what they had chosen stays stored.
 */

type Kind = 'mermaid' | 'vega-lite' | 'plot' | 'smiles' | 'drill' | 'animation' | 'p5' | 'scene3d' | 'widget';

interface KindSpec {
    id: Kind;
    /** The sample the real renderer draws (null = a static mock, see WidgetMock). */
    sample: string | null;
    /** The hard kinds, which a small model gets wrong. */
    heavy?: boolean;
}

/**
 * The samples, in the reader's language.
 *
 * A thumbnail is the only place in Settings where the app writes WORDS INTO A
 * PICTURE — mermaid node labels, a caption inside an SVG, a drill's prompts —
 * and they went out untranslated because a spec is a string, not a `t()` call.
 * A Russian reader met "Observe → Ask → Test → Conclude" and "a projectile
 * follows a parabola" among otherwise Russian cards.
 *
 * Built from `t` rather than declared at module level, so switching the
 * language redraws them. The weekday names come from `Intl` through
 * `dayHeaders()` — a weekday is exactly what that rule is for — and everything
 * non-verbal (the chemistry SMILES, the sine plot, the flocking sketch) is left
 * alone: it carries no language to get wrong.
 *
 * `accent` is the learner's own colour (`palette.accent`), for the one sample
 * that NAMES a colour rather than letting its renderer pick one — the
 * animation, below. It moves with the accent for the same reason the mermaid
 * sample does: the panel redraws every card when the accent changes.
 */
function buildSamples(t: TFunction, accent: string, nameAtoms: boolean): KindSpec[] {
    const days = dayHeaders(1);
    const q = (s: string) => JSON.stringify(s);
    // The flock is drawn in the accent too — it was a literal blue, the one
    // sample on the card that did not follow the learner's colour. The sketch
    // interpolates toward grey when switched off, so it needs the channels.
    const [ar, ag, ab] = hexToRgb(accent) ?? [37, 99, 235];
    return [
        {
            id: 'mermaid',
            // TWO boxes. A left-to-right chain is shrunk to the card's width,
            // and three drew their labels at about 7px in a card of 300px, too
            // small to read there and specks in a row's small sample.
            sample: `flowchart LR\n  A[${q(t("Observe"))}] --> B[${q(t("Conclude"))}]`,
        },
        {
            id: 'vega-lite',
            sample: JSON.stringify({
                mark: 'bar',
                data: {
                    values: [4, 7, 5, 9, 6].map((y, i) => ({ x: days[i], y })),
                },
                encoding: { x: { field: 'x', type: 'nominal', title: null, sort: null }, y: { field: 'y', type: 'quantitative', title: null } },
            }),
        },
        { id: 'plot', sample: '{"data":[{"fn":"sin(x)"}],"xAxis":{"domain":[-6.5,6.5]},"yAxis":{"domain":[-1.5,1.5]}}' },
        { id: 'smiles', sample: 'CC(=O)Oc1ccccc1C(=O)O' },
        {
            id: 'drill',
            sample: JSON.stringify({
                prompt_label: t("Capital of…"),
                modes: ['choice'],
                items: [
                    { prompt: t("France"), answer: t("Paris") }, { prompt: t("Japan"), answer: t("Tokyo") },
                    { prompt: t("Kenya"), answer: t("Nairobi") }, { prompt: t("Chile"), answer: t("Santiago") },
                    { prompt: t("Norway"), answer: t("Oslo") }, { prompt: t("Egypt"), answer: t("Cairo") },
                ],
            }),
        },
        {
            id: 'animation',
            // The scene BUILDS, and then it plays for as long as you watch: the
            // ground draws, the planned trajectory appears as a dashed guide,
            // the caption names what you are looking at — each of those ONCE
            // and frozen — and then the projectile flies the arc over and over,
            // painting the flight it actually took under itself.
            //
            // A ball going round and round a static picture is what a plain
            // looping build draws, and switching the kind on rewinds that — a
            // restart, which is not an arrival: the one kind whose subject is
            // TIME would be the one whose card says nothing about what turning
            // it on gets you. The build is `fill="freeze"` and does not repeat,
            // so the rewind the switch does (`setCurrentTime(0)`,
            // sampleReveal.ts) replays it in full while the idle card never
            // dismantles itself — a loop that cleared the whole scene would
            // leave the card half-erased for a quarter of a second in every
            // cycle.
            //
            // It paints NO BACKDROP (a sample never declares one — see
            // index.css): a full-viewBox rect is remapped to the stage's
            // colour, and greying that when the card is switched off greys a
            // RECTANGLE of the card (a greyed box reads #121620 inside a
            // #0f172a card).
            //
            // The flight is the APP'S ACCENT. A model's scene keeps the hue it
            // chose — that is the whole of `palette.ts`'s second rule, because
            // the red vector is not the blue one — but this scene is the app's
            // own, describing itself in a grid where every other card draws in
            // the accent, and a red ball among them reads as a warning rather
            // than as the one thing that moves.
            sample: `<svg viewBox="0 0 320 140" xmlns="http://www.w3.org/2000/svg">
<line x1="20" y1="110" x2="300" y2="110" stroke="#111111" stroke-width="2">
  <animate attributeName="x2" values="20;300" dur="0.6s" fill="freeze"/>
</line>
<path id="arc" d="M 40 110 Q 160 -10 280 110" fill="none" stroke="#64748b" stroke-width="1.5" stroke-dasharray="4 4" opacity="0">
  <animate attributeName="opacity" values="0;1" begin="0.5s" dur="0.55s" fill="freeze"/>
</path>
<path d="M 40 110 Q 160 -10 280 110" fill="none" stroke="${accent}" stroke-width="2" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1" opacity="0">
  <animate attributeName="stroke-dashoffset" values="1;0;0;0" keyTimes="0;0.7;0.8;1" begin="1.2s" dur="3.2s" repeatCount="indefinite"/>
  <animate attributeName="opacity" values="0;1;1;0;0" keyTimes="0;0.04;0.7;0.8;1" begin="1.2s" dur="3.2s" repeatCount="indefinite"/>
</path>
<circle r="9" fill="${accent}" opacity="0">
  <animate attributeName="opacity" values="0;1;1;0;0" keyTimes="0;0.04;0.7;0.8;1" begin="1.2s" dur="3.2s" repeatCount="indefinite"/>
  <animateMotion begin="1.2s" dur="3.2s" repeatCount="indefinite" keyPoints="0;1;1" keyTimes="0;0.7;1" calcMode="linear"><mpath href="#arc"/></animateMotion>
</circle>
<text x="160" y="132" font-size="12" text-anchor="middle" fill="#111111" opacity="0">${t("a projectile follows a parabola")}
  <animate attributeName="opacity" values="0;1" begin="0.95s" dur="0.5s" fill="freeze"/>
</text>
</svg>`,
        },
    {
        id: 'p5',
        heavy: true,
        // Flocking, not a cloud of jittering dots. The blurb promises "live,
        // random or emergent behaviour" and a random walk shows the random half
        // and none of the emergent one: forty birds each obeying three local
        // rules, with no leader and no script, is the thing worth switching on.
        //
        // Switching the kind on does not restart it and does not redraw the
        // card: the sketch has been running since the page opened, and a
        // restart is a second of blank sandbox booting p5 before anything
        // happens. It is NUDGED instead (`nudge()` below, reached through the
        // one message `renderP5` lets a host send) — and a nudge adds a FORCE
        // for about a second, it never moves anything. Moving the birds was
        // the first attempt and it read as "insta teleports the arrows to the
        // side": a position written straight into is a cut, whatever it does
        // next. A force is the only thing a flock can be disturbed by from
        // outside and still look like a flock.
        sample: `let flock = [];
const SPEED = 1.5, VIEW = 38, PERSONAL = 15;
// The gathering pull a nudge starts: about a second at 60fps, and weaker than
// the separation rule (0.11) so the flock crowds instead of collapsing.
const GATHER_FRAMES = 60, GATHER_PULL = 0.09;
let gather = 0;
let muted = false, mutedMix = 0;
// SWITCHED OFF, THE FLOCK ALSO SLOWS DOWN. Grey alone says "not available";
// half speed says it as well, in the one channel a card full of stills cannot
// use, and it is what makes switching the kind back on read as the thing
// waking up rather than as a colour change. Eased, never set: a step in speed
// is a teleport in miniature — the same fault that made the nudge move the
// birds instead of pushing them. About a second either way (0.045 a frame is
// ~95% in 58 frames at 60fps), deliberately slower than the 300ms colour, so
// what the eye catches on switching on is the acceleration and not the fade.
const MUTED_SPEED = 0.5, SPEED_EASE = 0.045;
let speedMix = 1;
function setup() {
  createCanvas(320, 160);
  for (let i = 0; i < 40; i++) {
    flock.push({ p: createVector(random(width), random(height)), v: p5.Vector.random2D().mult(SPEED) });
  }
}
function nudge() { gather = GATHER_FRAMES; }
function setMuted(on) { muted = on; }
function draw() {
  background(255);
  noStroke();
  // Switched off, the birds go grey and the PAPER does not move — the card
  // cannot be greyed from outside, because a filter on the frame would take
  // the backdrop with it (index.css). Eased over about the 300ms the card's
  // own dimming takes, so the colour and the dimming arrive together instead
  // of the colour snapping under a fade. The theme layer wraps fill() at run
  // time, so an interpolated colour is themed like a literal one.
  mutedMix += ((muted ? 1 : 0) - mutedMix) * 0.12;
  fill(lerp(${ar}, 140, mutedMix), lerp(${ag}, 140, mutedMix), lerp(${ab}, 140, mutedMix));
  speedMix += ((muted ? MUTED_SPEED : 1) - speedMix) * SPEED_EASE;
  const speed = SPEED * speedMix;
  for (const b of flock) {
    const align = createVector(), centre = createVector(), apart = createVector();
    let seen = 0, close = 0;
    for (const o of flock) {
      if (o === b) continue;
      const d = dist(b.p.x, b.p.y, o.p.x, o.p.y);
      if (d > VIEW) continue;
      align.add(o.v); centre.add(o.p); seen++;
      if (d < PERSONAL) { apart.add(p5.Vector.sub(b.p, o.p).div(max(d, 0.5))); close++; }
    }
    if (seen > 0) {
      b.v.add(align.div(seen).setMag(speed).sub(b.v).limit(0.07));
      b.v.add(centre.div(seen).sub(b.p).setMag(speed).sub(b.v).limit(0.04));
    }
    if (close > 0) b.v.add(apart.setMag(speed).sub(b.v).limit(0.11));
    if (gather > 0) {
      // A fourth rule while it lasts: steer toward the middle of the card, the
      // same shape as the other three (desired minus current, limited). The
      // strength is a sine bump over the second, so the pull arrives and
      // leaves without a jolt at either end, and since the speed below is
      // fixed what it changes is the DIRECTION — every bird curves.
      const pull = GATHER_PULL * sin(PI * (1 - gather / GATHER_FRAMES));
      b.v.add(createVector(width / 2 - b.p.x, height / 2 - b.p.y).setMag(speed).sub(b.v).limit(pull));
    }
    b.v.setMag(speed);
    b.p.add(b.v);
    if (b.p.x < -6) b.p.x = width + 6; else if (b.p.x > width + 6) b.p.x = -6;
    if (b.p.y < -6) b.p.y = height + 6; else if (b.p.y > height + 6) b.p.y = -6;
    push();
    translate(b.p.x, b.p.y);
    rotate(b.v.heading());
    triangle(6, 0, -4, 3.2, -4, -3.2);
    pop();
  }
  if (gather > 0) gather--;
}`,
        },
        {
            id: 'scene3d',
            heavy: true,
            // A water molecule seen from a little above and to the side, so the
            // card reads as a solid thing and not as a flat drawing of three
            // circles. The atoms are named only where there is room: in a row or
            // a narrow card the names lie over the atoms. It stands still: a thumbnail drops the title, caption
            // and view buttons, and a scene that turned on its own would be the
            // one card on the page moving for no reason. Switched off, it greys
            // itself from inside the frame (`muteSketch`), as the sketch does.
            sample: `const half = deg(104.5 / 2);
const O = sphere({r: 0.62, color: 'red'});
const H1 = sphere({r: 0.38, at: [1.5 * Math.sin(half), -1.5 * Math.cos(half), 0], color: 'blue'});
const H2 = sphere({r: 0.38, at: [-1.5 * Math.sin(half), -1.5 * Math.cos(half), 0], color: 'blue'});
rod(O, H1, {r: 0.09, color: 'grey'});
rod(O, H2, {r: 0.09, color: 'grey'});
${nameAtoms ? `label(O, ${q(t("Oxygen"))});
label(H1, ${q(t("Hydrogen"))});
label(H2, ${q(t("Hydrogen"))});
` : ''}views({'A': [0.55, 0.35, 1], 'B': [0, 0, 1]});`,
        },
        { id: 'widget', heavy: true, sample: null },
    ];
}

function readOff(raw: string | undefined): Set<Kind> {
    return new Set(String(raw || '').split(',').map(s => s.trim()).filter(Boolean) as Kind[]);
}

/**
 * A kind's sample, drawn by its real renderer into a fixed-height stage. No
 * toolbar, no repair loop — it is a thumbnail. `inert` keeps the sample from
 * taking the pointer (a p5 sketch in an iframe would otherwise swallow taps
 * meant for the card's switch).
 */
function Sample({ kind, code, muted, reveal, large, room }: { kind: Kind; code: string; muted: boolean; reveal: number; large: boolean; room: number }) {
    const ref = useRef<HTMLDivElement>(null);
    const theme = useStore(s => themeKeyOf(s.theme, s.pageTint));
    const accentColor = useStore(s => s.accentColor);
    const [failed, setFailed] = useState(false);
    // Read by the sandbox's `load` handler, which outlives the render that
    // attached it: a captured `muted` would be the value at render time.
    const mutedNow = useRef(muted);
    mutedNow.current = muted;
    // A switched-off animation still finishing its throw: the cancel for the
    // wait, called when it is switched on again, redrawn or unmounted.
    const finishing = useRef<(() => void) | null>(null);
    const stopFinishing = () => { finishing.current?.(); finishing.current = null; };
    // A card's width follows the pane (the assistant opening beside it), and most
    // renderers draw for one width: a drawing left at the old one is cut at the
    // edge. It is drawn again once the pane has stopped moving, not on every step.
    // A closed page measures 0 and draws for a guessed width; the 0 is what is kept
    // here, so opening the page draws it again. Null while a draw is still to come,
    // which will measure for itself.
    const drawnAt = useRef<number | null>(null);
    const [redraw, setRedraw] = useState(0);
    useEffect(() => {
        const id = setTimeout(() => {
            const now = ref.current?.clientWidth ?? 0;
            if (now > 0 && drawnAt.current !== null && Math.abs(now - drawnAt.current) > 2) setRedraw(n => n + 1);
        }, 250);
        return () => clearTimeout(id);
    }, [room]);

    useEffect(() => {
        const el = ref.current;
        if (!el) return;
        let cancelled = false;
        let cleanup: void | (() => void);
        const abort = new AbortController();
        setFailed(false);
        drawnAt.current = null;
        // The setting names the FENCE language ("vega-lite"); the registry
        // keys renderers by kind ("vega"), and the two differ for one of them.
        loadRenderer(getVisualKind(kind) ?? kind)
            .then(async render => {
                if (cancelled) return;
                const palette = readVisualPalette(theme);
                const scratch = document.createElement('div');
                const stage = el.clientWidth || 320;
                drawnAt.current = el.clientWidth;
                cleanup = await render(scratch, code, {
                    isDark: palette.dark,
                    palette,
                    width: Math.max(200, stage - 16),
                    // What the stage can actually show: `h-40` less its `p-2`,
                    // measured rather than assumed because `ui_scale` moves the
                    // root rem under both. A renderer that picks its own height
                    // from its width is not shrunk by this box, it is clipped by
                    // it — see VisualContext.maxHeight.
                    maxHeight: Math.max(96, (el.clientHeight || 160) - 16),
                    signal: abort.signal,
                    autoBuild: false,
                    thumbnail: true,
                });
                if (cancelled) { if (cleanup) cleanup(); return; }
                el.replaceChildren(...Array.from(scratch.childNodes));
                // A thumbnail has no controls. The animation renderer brings its
                // own pause/replay strip, which in a card that is itself one big
                // switch reads as two dead buttons under the picture.
                el.querySelectorAll('button').forEach(b => b.remove());
                // A sketch that is switched off greys ITSELF (`muteSketch`), so
                // it has to be told once it is running. Moving an iframe into
                // the live DOM reloads it, so this listener is added before
                // that load, not after it — and the sketch defines `setMuted`
                // while its document parses, so by `load` it is there.
                el.querySelectorAll('iframe').forEach(f => {
                    f.addEventListener('load', () => muteSketch(el, mutedNow.current));
                });
                // A redraw (theme, accent) of a switched-off scene starts its
                // clock at zero; it is put straight back on its still. So is
                // any draw for a reader who asked for less movement: the
                // renderer pauses it on frame 0, which is an empty card.
                if (kind === 'animation' && (mutedNow.current || reducedMotion())) {
                    stopFinishing();
                    holdSampleStill(el, ANIMATION_STILL_S);
                }
            })
            .catch(() => {
                if (cancelled) return;
                drawnAt.current = el.clientWidth;   // the next change of width tries again
                setFailed(true);
            });
        return () => {
            cancelled = true;
            abort.abort();
            if (cleanup) cleanup();
        };
        // The accent is part of the palette (a mermaid node border, say), so a
        // change to it redraws the sample like it redraws every real visual.
        // So does a change of shape: the stage has another width.
        // Switching a kind on is NOT in here: a reveal plays over the sample
        // that is already drawn, and re-rendering to reveal it made the p5 card
        // a second of blank sandbox instead of a simulation reacting.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [kind, code, theme, accentColor, large, redraw]);

    // Switched off greys the sketch from the inside, both ways and at once —
    // the load handler above covers a sandbox that was not running yet.
    // An animation stands still on one frame instead: switched off while it
    // moves, the ball finishes its throw and stops at the top
    // (`stillAtNextTop`); a card that is ALREADY off when it mounts, or a
    // reader who asked for less movement, gets the still at once
    // (`holdSampleStill`). Switched back on, its clock runs again and the
    // reveal below rewinds it to the build (with reduced motion asked for, it
    // stays on the still).
    const wasMuted = useRef(muted);
    useEffect(() => {
        const el = ref.current;
        const turnedOff = muted && !wasMuted.current;
        wasMuted.current = muted;
        if (el && (kind === 'p5' || kind === 'scene3d')) muteSketch(el, muted);
        if (!el || kind !== 'animation') return;
        stopFinishing();
        if (!muted) holdSampleStill(el, null, !reducedMotion());
        else if (turnedOff && !reducedMotion()) finishing.current = stillAtNextTop(el, ANIMATION_STILL_S, ANIMATION_LOOP_S);
        else holdSampleStill(el, ANIMATION_STILL_S);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [kind, muted]);
    useEffect(() => stopFinishing, []);

    // Switched ON: dissolve the sample and draw it back. Only forwards —
    // turning a kind off is not an event worth animating.
    const played = useRef(0);
    useEffect(() => {
        const el = ref.current;
        if (!el || reveal === 0 || reveal === played.current || muted || failed) return;
        played.current = reveal;
        if (reducedMotion()) return;
        // A simulation is already alive: it is asked to react, not redrawn, and
        // the card around it does not move at all.
        // A 3D model turns once round instead of dissolving.
        if (kind === 'p5' || kind === 'scene3d') { nudgeSketch(el); return; }
        return playSampleArrival(el, kind);
    }, [reveal, kind, muted, failed]);

    return (
        <div
            ref={ref}
            aria-hidden="true"
            // `vk-sample`/`vk-muted` rather than Tailwind's own `grayscale
            // opacity-50` + transition: the dissolve has to START from the
            // muted look, so it is declared once in index.css where the
            // keyframe can read it.
            className={`visual-block-stage vk-sample h-40 overflow-hidden flex items-center justify-center p-2 [&>*]:max-h-full [&_svg]:max-h-36 ${muted ? 'vk-muted' : ''} ${failed ? 'text-xs text-faint' : ''}`}
            inert
        >
            {failed ? '—' : null}
        </div>
    );
}

/**
 * The drill sample is a launcher button, not a drawing, so it has no parts to
 * arrive: switching it on gives the card itself a short tilt — the same "yes,
 * this one" the other kinds get from their arrival.
 */
function DrillMock({ code, muted, reveal }: { code: string; muted: boolean; reveal: number }) {
    const ref = useRef<HTMLSpanElement>(null);
    const played = useRef(0);
    useEffect(() => {
        const el = ref.current;
        if (!el || reveal === 0 || reveal === played.current || muted) return;
        played.current = reveal;
        if (reducedMotion()) return;
        return playClass(el, 'vk-tilt', 760);
    }, [reveal, muted]);

    return (
        <span
            className={`vk-sample h-40 p-3 flex items-center ${muted ? 'vk-muted' : ''}`}
            inert
        >
            <span ref={ref} className="block w-full"><DrillLauncher code={code} /></span>
        </span>
    );
}

/* ── the widget thumbnail ──────────────────────────────────────────────── */

const WIDGET_BARS = 7;
const ANGLE_MIN = 15, ANGLE_MAX = 75, ANGLE_REST = 45;
/** The demo drag, as (fraction of the drag, angle) — it ENDS where it starts,
 *  so the rest between runs holds a pose rather than snapping back to one. */
const DRAG_KEYS: [number, number][] = [[0, ANGLE_REST], [0.32, 68], [0.68, 22], [1, ANGLE_REST]];
/** The one demo, in ms from its start: reach, press, drag, let go, leave, rest. */
const DEMO = { press: 900, dragFrom: 1120, dragTo: 4620, release: 4820, gone: 5620, cycle: 7400 };

const smooth = (p: number) => p * p * (3 - 2 * p);
const mix = (a: number, b: number, p: number) => a + (b - a) * p;

/** The angle the hand is holding at `p` through the drag. */
function dragAngle(p: number): number {
    for (let i = 1; i < DRAG_KEYS.length; i++) {
        const [p0, a0] = DRAG_KEYS[i - 1];
        const [p1, a1] = DRAG_KEYS[i];
        if (p <= p1) return mix(a0, a1, smooth((p - p0) / (p1 - p0)));
    }
    return ANGLE_REST;
}

/**
 * A projectile's flight, sampled into the seven bars: peak height goes with
 * sin²θ, so dragging the slider pumps the whole arc up and flattens it again.
 * The physics is the point — a widget is a model you can push, not a picture
 * with a slider glued under it.
 */
function barHeights(angle: number): number[] {
    const rad = (angle * Math.PI) / 180;
    const peak = 0.1 + 0.9 * Math.sin(rad) ** 2;
    return Array.from({ length: WIDGET_BARS }, (_, i) => {
        const t = (i + 0.5) / WIDGET_BARS;
        return Math.max(6, peak * 4 * t * (1 - t) * 100);
    });
}

/**
 * The one kind with no free sample: a widget is compiled by a model, so this is
 * a hand-built still — which then sat there being still, and a still picture of
 * a slider is the one thing that cannot say what an interactive widget is. So
 * it demonstrates itself: a pointer reaches in, takes the handle, sweeps the
 * angle, and the bars follow the arithmetic while it moves.
 *
 * Driven by one rAF writing straight to the DOM rather than by React state —
 * sixty renders a second of a settings panel to move a slider 3px would be
 * absurd — and it runs only while the tab is on screen, the kind is switched
 * on, and the reader has not asked for less movement.
 */
function WidgetMock({ muted, play, reveal }: { muted: boolean; play: boolean; reveal: number }) {
    const { t } = useTranslation();
    const rootRef = useRef<HTMLDivElement>(null);
    const trackRef = useRef<HTMLDivElement>(null);
    const fillRef = useRef<HTMLDivElement>(null);
    const knobRef = useRef<HTMLDivElement>(null);
    const cursorRef = useRef<HTMLDivElement>(null);
    const labelRef = useRef<HTMLSpanElement>(null);
    const barsRef = useRef<(HTMLDivElement | null)[]>([]);
    const barBoxRef = useRef<HTMLDivElement>(null);
    const startedAt = useRef(0);

    // A new run starts the moment the kind is switched on, so the demo IS the
    // feedback for the switch as well as the idle loop.
    useEffect(() => { startedAt.current = 0; }, [reveal]);

    useEffect(() => {
        const paint = (angle: number, hand: { x: number; y: number; on: number; press: number } | null) => {
            const frac = (angle - ANGLE_MIN) / (ANGLE_MAX - ANGLE_MIN);
            if (fillRef.current) fillRef.current.style.width = `${frac * 100}%`;
            if (knobRef.current) {
                // From the same edge as the fill, so the knob rides its tip in right to left too.
                knobRef.current.style.insetInlineStart = `${frac * 100}%`;
                knobRef.current.style.transform = `translate(calc(-50% * var(--inline-sign, 1)), -50%) scale(${1 + 0.25 * (hand?.press ?? 0)})`;
            }
            if (labelRef.current) labelRef.current.textContent = t("Angle {{deg}}°", { deg: Math.round(angle) });
            // WHOLE PIXELS, AND NO CSS TRANSITION. Both halves guard against the
            // same artefact: hairline spikes standing above the bars, left over
            // from an angle the slider passed through earlier. A percentage
            // height lands on a subpixel, so each bar is painted with a
            // half-covered column down each side; a `height` TRANSITION hands
            // the change to the compositor, whose dirty rectangle does not
            // always cover that column — so when the bar shrinks the antialiased
            // edge of the taller bar is simply never repainted. The rAF here
            // already writes a height every frame, so a transition would be
            // 100ms of lag chasing its own target as well.
            const heights = barHeights(angle);
            const box = barBoxRef.current?.clientHeight || 0;
            barsRef.current.forEach((bar, i) => {
                if (bar) bar.style.height = box ? `${Math.round(heights[i] * box / 100)}px` : `${heights[i]}%`;
            });
            if (cursorRef.current) {
                cursorRef.current.style.opacity = String(hand?.on ?? 0);
                if (hand) cursorRef.current.style.transform = `translate(${hand.x}px, ${hand.y}px)`;
            }
        };

        if (!play || muted) {
            paint(ANGLE_REST, null);
            return;
        }

        let frame = 0;
        const step = (now: number) => {
            frame = requestAnimationFrame(step);
            if (!startedAt.current) startedAt.current = now;
            const u = (now - startedAt.current) % DEMO.cycle;
            const track = trackRef.current, root = rootRef.current;
            if (!track || !root) return;

            const angle = u < DEMO.dragFrom ? ANGLE_REST
                : u < DEMO.dragTo ? dragAngle((u - DEMO.dragFrom) / (DEMO.dragTo - DEMO.dragFrom))
                    : ANGLE_REST === dragAngle(1) ? ANGLE_REST : dragAngle(1);
            const frac = (angle - ANGLE_MIN) / (ANGLE_MAX - ANGLE_MIN);

            // The slider's place in the CARD's own coordinates — which is the
            // space the pointer's `translate` is read in, since it is absolute
            // inside this stage.
            //
            // Measured as two rects, NEVER as `offsetLeft`/`offsetTop`: those
            // are relative to the offset PARENT, and for the ~300ms the
            // un-mute filter transition runs (`.vk-sample > *`, index.css) the
            // slider's own row is one — a non-`none` filter makes an element
            // the containing block for its absolutely positioned descendants,
            // and Chrome reports it as `offsetParent` accordingly. So for the
            // first third of a second after the kind is switched on, the hand
            // would be placed in the ROW's coordinates, drawing a pointer in the
            // top-right corner of the card that then jumped down to the slider.
            const rootBox = root.getBoundingClientRect();
            const trackBox = track.getBoundingClientRect();
            // The rects are of the picture as SHOWN; the hand is placed in it as
            // drawn, before the row shrinks it.
            const shown = rootBox.width / (root.offsetWidth || rootBox.width || 1) || 1;
            const left = (trackBox.left - rootBox.left) / shown, top = (trackBox.top - rootBox.top) / shown;
            const trackWidth = trackBox.width / shown, trackHeight = trackBox.height / shown;

            // Where the handle is, in the card's own coordinates. The knob rides
            // from the inline START, which is the track's right edge in right
            // to left; the hand's `translate` is always measured from the left.
            const rtl = isRtl(track);
            const onKnob = { x: rtl ? left + (1 - frac) * trackWidth : left + frac * trackWidth, y: top + trackHeight / 2 };
            // Where a hand comes from: below and past the track's end, off the picture.
            const from = { x: rtl ? left - 18 : left + trackWidth + 18, y: top + 46 };

            let hand: { x: number; y: number; on: number; press: number };
            if (u < DEMO.press) {
                const p = smooth(u / DEMO.press);
                hand = { x: mix(from.x, onKnob.x, p), y: mix(from.y, onKnob.y, p), on: Math.min(1, p * 2), press: 0 };
            } else if (u < DEMO.dragFrom) {
                hand = { ...onKnob, on: 1, press: smooth((u - DEMO.press) / (DEMO.dragFrom - DEMO.press)) };
            } else if (u < DEMO.release) {
                hand = { ...onKnob, on: 1, press: 1 };
            } else if (u < DEMO.gone) {
                const p = smooth((u - DEMO.release) / (DEMO.gone - DEMO.release));
                hand = { x: mix(onKnob.x, from.x, p), y: mix(onKnob.y, from.y, p), on: 1 - p, press: 1 - Math.min(1, p * 4) };
            } else {
                hand = { ...from, on: 0, press: 0 };
            }
            paint(angle, hand);
        };

        frame = requestAnimationFrame(step);
        return () => cancelAnimationFrame(frame);
        // `t` is stable for a given language; re-running on it would only
        // restart the loop when the interface language changes, which is fine.
    }, [play, muted, reveal, t]);

    return (
        <div
            ref={rootRef}
            aria-hidden="true"
            className={`vk-sample relative mx-auto h-40 max-w-xs p-4 flex flex-col justify-center gap-3 overflow-hidden ${muted ? 'vk-muted' : ''}`}
        >
            <div ref={barBoxRef} className="flex items-end gap-1.5 h-16 px-1">
                {barHeights(ANGLE_REST).map((h, i) => (
                    <div
                        key={i}
                        ref={el => { barsRef.current[i] = el; }}
                        className="flex-1 rounded-t bg-accent/70"
                        style={{ height: `${h}%` }}
                    />
                ))}
            </div>
            <div className="flex items-center gap-3 text-2xs text-muted">
                <span ref={labelRef} className="w-16 shrink-0 tabular-nums">
                    {t("Angle {{deg}}°", { deg: ANGLE_REST })}
                </span>
                <div ref={trackRef} className="relative flex-1 h-1.5 rounded-full bg-track">
                    <div ref={fillRef} className="absolute start-0 top-0 h-full w-1/2 rounded-full bg-accent" />
                    <div
                        ref={knobRef}
                        className="absolute top-1/2 start-1/2 -translate-x-1/2 rtl:translate-x-1/2 -translate-y-1/2 w-3.5 h-3.5 rounded-full bg-white border-2 border-accent shadow"
                    />
                </div>
            </div>
            {/* The hand. Drawn last so it passes over the slider, and given a
                shadow so it stays readable on a bar and on the paper alike.
                `dir="ltr"`: its `translate` is in left-origin pixels, so its
                anchor must be the left edge in every language. */}
            <div
                ref={cursorRef}
                dir="ltr"
                className="absolute start-0 top-0 opacity-0 pointer-events-none will-change-transform"
                style={{ transform: 'translate(-100px, -100px)' }}
            >
                <MousePointer2 className="w-4 h-4 -mt-0.5 -ms-0.5 stroke-current text-strong drop-shadow" style={{ fill: 'var(--color-bg-surface)' }} />
            </div>
        </div>
    );
}

/** A row shows its sample at this much of the size it is drawn at (16rem by 10rem). */
const THUMB_SCALE = 0.375;

/**
 * From this width the samples stand two across at full size, where their motion
 * and their answer to a press can be seen; under it (a phone, a narrow pane) each
 * is a row with a small one. Two samples of nearly the width they are drawn for
 * (16rem): a tablet, and a computer with the assistant open beside Settings, have
 * that much.
 */
const TILES_REM = 28;
/** From this width a card has room for the names of the atoms beside them. */
const NAMED_ATOMS_REM = 34;

export default function VisualKindsPanel({ active, model }: {
    active: boolean;
    /** The model in use: the one whose size the server's gate reads. */
    model: string;
}) {
    const { t: tr } = useTranslation();
    const theme = useStore(s => themeKeyOf(s.theme, s.pageTint));
    const accentColor = useStore(s => s.accentColor);
    // Rebuilt when the language changes — the words are INSIDE the pictures, so
    // a stale spec would leave four English labels in a Russian panel — and when
    // the accent moves, because one sample NAMES a colour (see `buildSamples`).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const palette = useMemo(() => readVisualPalette(theme), [theme, accentColor]);
    const boxRef = useRef<HTMLDivElement>(null);
    const boxWidth = useElementWidth(boxRef);
    const rootPx = useRootFontSize();
    // Width 0 is a page that is not open: it keeps the shape it had, so opening
    // it again draws nothing twice.
    const openWidth = useRef(0);
    if (boxWidth > 0) openWidth.current = boxWidth;
    const large = openWidth.current >= TILES_REM * rootPx;
    const nameAtoms = openWidth.current >= NAMED_ATOMS_REM * rootPx;
    const samples = useMemo(() => buildSamples(tr, palette.accent, nameAtoms), [tr, palette, nameAtoms]);
    const addToast = useStore(s => s.addToast);
    const [off, setOff] = useState<Set<Kind>>(new Set());
    const [anyModel, setAnyModel] = useState(true);
    // What the small-models switch stands for right now (true = every model), read when a queued kinds write
    // runs: a press on that switch after the kind's press must not be undone by
    // a write that captured the old position.
    const anyNow = useRef(true);
    // Where the server sets the model its size is nobody's question here, so the
    // switch is not drawn: unless it is on, which would lock the three for good.
    // Once drawn it stays for the visit, as a press must not take it away.
    const [sizeAsked, setSizeAsked] = useState(() => !modelSetHere());
    const showAnyModel = useCallback((on: boolean) => { anyNow.current = on; setAnyModel(on); if (!on) setSizeAsked(true); }, []);
    // Until the saved list has been read the switches are not real: they all
    // show ON over an empty list, and a press would write that list minus one
    // kind over everything the learner had switched off.
    const [loaded, setLoaded] = useState(false);
    // What the switches show right now (read by a press, which may come before
    // React has re-rendered), and what the last write that took left stored.
    const offNow = useRef<Set<Kind>>(new Set());
    const offStored = useRef<Set<Kind>>(new Set());
    // The stored tier is the retired 'basic', which the switches read as three
    // kinds off: the first write has to store it that way too.
    const retiredTier = useRef(false);
    const pendingWrites = useRef(0);
    // Writes go one after another, so the last press is the last one stored.
    const writes = useRef<Promise<void>>(Promise.resolve());
    // Bumped when a kind is switched ON, which is what tells its sample to play
    // its arrival again. Off is not an event: the card greys out and that is all.
    const [reveal, setReveal] = useState<Partial<Record<Kind, number>>>({});

    // One short line each, all the same shape: what the kind is FOR. The picture
    // cannot say what parts a chart from a function graph, or an animation from
    // a simulation; how it is made is nothing a learner chooses by.
    const NAMES: Record<Kind, { title: string; blurb: string }> = {
        mermaid: { title: tr("Diagrams"), blurb: tr("Steps, and how things connect") },
        'vega-lite': { title: tr("Charts"), blurb: tr("Numbers side by side") },
        plot: { title: tr("Function graphs"), blurb: tr("A formula drawn as a curve") },
        smiles: { title: tr("Molecules"), blurb: tr("How atoms are joined") },
        drill: { title: tr("Practice drills"), blurb: tr("Quick questions, one after another") },
        animation: { title: tr("Animations"), blurb: tr("One process, step by step") },
        p5: { title: tr("Simulations"), blurb: tr("Flocks, crowds and gases") },
        scene3d: { title: tr("3D models"), blurb: tr("Shapes you can turn around") },
        widget: { title: tr("Interactive widgets"), blurb: tr("Sliders and buttons to try things out") },
    };

    const load = useCallback(async () => {
        try {
            const s = await api.getSettings();
            const set = readOff(s.visual_kinds_off);
            // The retired "Off" tier meant exactly "no simulations, no widgets";
            // read it as those two switches so an old choice survives verbatim.
            retiredTier.current = s.visual_tier === 'basic';
            if (retiredTier.current) { set.add('p5'); set.add('scene3d'); set.add('widget'); }
            setOff(set);
            offNow.current = set;
            offStored.current = set;
            // Absent is on (server/ai.js getVisualTier): 'auto' is the opt-out.
            showAnyModel(s.visual_tier !== 'auto' && s.visual_tier !== 'basic');
            setLoaded(true);
        } catch (e: any) {
            // The switches stay locked (greyed); say why. The next visit to
            // the tab asks again.
            addToast('error', tr("Could not load this view"), e?.message);
        }
    }, [addToast, tr, showAnyModel]);
    // Again when something other than this page wrote a setting.
    const rev = useStore(s => s.settingsRev);
    useEffect(() => { setLoaded(false); }, [rev]);
    useEffect(() => { if (active && !loaded) void load(); }, [active, loaded, load]);

    const toggle = (kind: Kind) => {
        if (!loaded) return;
        const next = new Set(offNow.current);
        if (next.has(kind)) {
            next.delete(kind);
            setReveal(r => ({ ...r, [kind]: (r[kind] ?? 0) + 1 }));
        } else {
            next.add(kind);
        }
        offNow.current = next;
        setOff(next);
        const list = [...next].join(',');
        pendingWrites.current++;
        writes.current = writes.current.then(async () => {
            try {
                await api.setSetting('visual_kinds_off', list);
                offStored.current = next;
                // A switched-off "basic" tier would keep p5/widget off whatever the
                // switches say; the kinds list is the truth now.
                if (retiredTier.current) {
                    if (!anyNow.current) await api.setSetting('visual_tier', 'auto');
                    retiredTier.current = false;
                }
            } catch (e: any) {
                addToast('error', tr("That wasn't saved"), e.message);
            } finally {
                // Once the last answer is in, the cards show what is stored: a
                // refused save never leaves a card switched the way nothing
                // was written.
                if (--pendingWrites.current === 0) {
                    offNow.current = offStored.current;
                    setOff(offStored.current);
                }
            }
        });
    };

    const anyModelSaver = useRef(switchSaver()).current;
    const toggleAnyModel = async (on: boolean) => {
        try {
            // On the same queue as the kinds list: both end up in `visual_tier`
            // (a kind press migrates a retired tier), so they must not overlap.
            await anyModelSaver(on, showAnyModel, () => {
                const run = writes.current.then(async () => {
                    // Leaving 'basic' would offer the three kinds the cards show off.
                    if (retiredTier.current) await api.setSetting('visual_kinds_off', [...offNow.current].join(','));
                    await api.setSetting('visual_tier', on ? 'full' : 'auto');
                    retiredTier.current = false;
                });
                writes.current = run.then(() => undefined, () => undefined);
                return run;
            });
        } catch (e: any) {
            addToast('error', tr("That wasn't saved"), e.message);
        }
    };

    const isLarge = drawsHardVisuals(model);
    // The size check is on and leaves the model in use out.
    const blocked = loaded && !anyModel && !!model && isLarge !== true;
    const named = { model: isolate(model) };
    // One sentence that says what happens to the three. Never "off" on its own:
    // it stands beside a switch that is on.
    const verdict = !model ? tr("Small means under 14B.")
        : isLarge ? tr("{{model}} is large enough for all three.", named)
        : isLarge === false
            ? (blocked ? tr("{{model}} is small (under 14B), so these three are left out.", named) : tr("{{model}} is small (under 14B) and may get them wrong.", named))
            : (blocked ? tr("The size of {{model}} is unknown, so these three are left out.", named) : tr("The size of {{model}} is unknown. Turning this on leaves the three out.", named));

    const item = (spec: KindSpec) => {
        const skipped = !!spec.heavy && blocked;
        const enabled = !off.has(spec.id) && !skipped;
        const name = NAMES[spec.id];
        return (
            // The whole row or card is the switch, sample included. The label
            // wraps everything and the sample is `pointer-events-none`,
            // so a press on the picture (or on a sketch's iframe) goes
            // through to the label. `htmlFor` is not optional with it:
            // a label with no `for` takes the FIRST labelable
            // descendant, and the drill sample is itself a button.
            //
            // `select-none`: two presses are a normal thing to do (off,
            // then on to watch the sample play), and a double click on
            // a label selects the word under it.
            <label
                key={spec.id}
                htmlFor={`visual-kind-${spec.id}`}
                className={cx('select-none', !skipped && 'cursor-pointer', large
                    ? cx(TILE, 'grid grid-cols-[minmax(0,1fr)_auto] grid-rows-[auto_1fr] items-start gap-x-3 overflow-hidden transition-shadow', !skipped && 'can-hover:hover:ring-2 can-hover:hover:ring-accent/40', enabled ? 'border-line' : 'border-dashed border-control')
                    : 'flex items-center gap-3 px-gutter py-row')}
            >
                {/* With large text the name goes under its sample
                    rather than being broken in the middle. */}
                <span className={large ? 'contents' : 'flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2'}>
                {/* A card shows the sample at full size; a row shows it
                    small, drawn at its full size and scaled: the words in
                    it are part of the picture. The box takes the ground a
                    sandboxed frame paints, or it shows round the frame. */}
                <span className={cx('pointer-events-none relative block overflow-hidden border-line', large ? 'col-span-2 border-b' : 'h-[3.75rem] w-24 shrink-0 rounded-lg border', !large && !enabled && 'border-dashed')} style={{ background: palette.bg }}>
                    <span className={large ? 'block' : 'absolute start-0 top-0 block w-64 origin-top-left rtl:origin-top-right'} style={large ? undefined : { transform: `scale(${THUMB_SCALE})` }}>
                        {spec.sample == null
                            ? <WidgetMock muted={!enabled} play={active && enabled && !reducedMotion()} reveal={reveal.widget ?? 0} />
                            : spec.id === 'drill'
                                ? <DrillMock code={spec.sample} muted={!enabled} reveal={reveal.drill ?? 0} />
                                : <Sample kind={spec.id} code={spec.sample} muted={!enabled} reveal={reveal[spec.id] ?? 0} large={large} room={boxWidth} />}
                    </span>
                </span>
                <span className={large ? 'min-w-0 py-row ps-gutter' : 'min-w-[7.5rem] flex-1'}>
                    <span className="block hyphens-auto break-words text-body font-medium text-strong">{name.title}</span>
                    <span id={`visual-kind-${spec.id}-what`} className="block text-help text-muted">{name.blurb}</span>
                </span>
                </span>
                <Switch
                    id={`visual-kind-${spec.id}`}
                    label={name.title}
                    describedBy={`visual-kind-${spec.id}-what${spec.heavy && sizeAsked ? ' visual-skip-small-why' : ''}`}
                    checked={enabled}
                    disabled={!loaded || skipped}
                    onChange={() => toggle(spec.id)}
                    className={large ? 'me-gutter mt-row' : undefined}
                />
            </label>
        );
    };

    return (
        <div ref={boxRef}>
            <ListSection tiles={large} intro={tr("Choose what the tutor may make for you. What it already made stays.")}>
                {samples.filter(spec => !spec.heavy || !sizeAsked).map(item)}
            </ListSection>
            {sizeAsked && <>
            {/* The switch comes before what it governs. It is shown the other way
                round from what is stored: ON is the size check ('auto'), OFF
                offers the three to every model ('full'). Off is the start, and a
                switch that adds a rule reads as one. */}
            <ListSection className="mb-3" heading={tr("Hard for small models")}>
                <SettingRow
                    label={tr("Leave out these three for small models")}
                    htmlFor="visual-skip-small"
                    hint={<span id="visual-skip-small-why">{verdict}</span>}
                    control={
                        <Switch
                            id="visual-skip-small"
                            checked={!anyModel}
                            disabled={!loaded}
                            onChange={v => void toggleAnyModel(!v)}
                            label={tr("Leave out these three for small models")}
                            describedBy="visual-skip-small-why"
                        />
                    }
                />
            </ListSection>
            <ListSection tiles={large}>
                {samples.filter(spec => spec.heavy).map(item)}
            </ListSection>
            </>}
        </div>
    );
}
