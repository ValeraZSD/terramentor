import type { VisualContext, VisualRenderer } from './registry';
import { SANDBOX_LOCKDOWN_JS, leavesTheFrame } from './sandboxLockdown';
import { resolveVisualSpec } from './resolveBrief';
import { showInSandbox } from './sandboxFrame';
import { listenWhileShown } from './frameListen';
import { SCENE3D_KIT_JS } from './scene3dKit';
import { mixColors, parseColor, type VisualPalette } from './palette';
import i18n from '../../i18n';
import { reportFrameActivity } from '../../utils/frameActivity';
import { motionReduced } from '../../utils/accessibility';

// A ```scene3d drawing: a model-written three.js scene, built against the
// toolkit in scene3dKit.ts and run in a sandboxed frame exactly as a ```p5
// sketch is (allow-scripts only, opaque origin, `default-src 'none'`): no
// cookies, no storage, no network. Before anything is shown, the drawing runs
// in a hidden probe frame that checks it (no shapes, NaN positions, a blank
// first view, a clock that moves nothing, nothing named), and a fault goes to
// the repair loop with the reason.

/** The drawing's own policy, on top of the frame's (server/sandboxFrame.js); see renderP5's `sketchCsp`. */
const sceneCsp = () =>
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; ` +
    `script-src 'unsafe-inline'; style-src 'unsafe-inline'; ` +
    `img-src data: blob:; media-src data: blob:; font-src data:;">`;

const PROBE_TIMEOUT_MS = 8000;
const MAX_HEIGHT = 680;

// three.js as one classic script (tools/lib/threeClassic.mjs): bundled by
// Vite, local-first, never a CDN fetch, and never an address the frame would
// load. registry.ts loads it with this module, so a chunk that never arrived
// is the app's fault (no repair), not the drawing's. The import() stays inside
// a try block: the gates bundle components with esbuild and without the Vite
// plugin, and esbuild leaves an unresolvable import() inside a try for run
// time, where a static import failed every suite that bundles a visual.
let threeSource = '';
export async function loadThree(): Promise<void> {
    if (threeSource) return;
    let mod: { default: string };
    try {
        mod = await import('virtual:three-classic');
    } catch (err) {
        throw err instanceof Error ? err : new Error(String(err));
    }
    threeSource = mod.default;
}

/**
 * The named colours a scene may use. Passed as they are: the toolkit lifts
 * each one against the page by what it paints (a shaded solid less than a
 * thin line, see scene3dKit.ts `surface`), so a yellow Sun stays yellow.
 */
export const SCENE_HUES: Readonly<Record<string, string>> = {
    blue: '#3b82f6', red: '#ef4444', green: '#22c55e', orange: '#f97316', purple: '#a855f7',
    teal: '#14b8a6', pink: '#ec4899', yellow: '#eab308', brown: '#a16207', cyan: '#06b6d4',
};

/** The frame's few words, translated here: the frame cannot load the app's translations. */
export function sceneWords() {
    return {
        views: i18n.t("Viewpoints"),
        overview: i18n.t("Overview"),
        stage: i18n.t("3D model. Drag sideways to turn it, or use the arrow keys."),
        turnMouse: i18n.t("Drag to turn"),
        turnTouch: i18n.t("Swipe sideways to turn"),
        play: i18n.t("Play"),
        broken: i18n.t("This 3D model couldn't be drawn."),
    };
}

/** The host's root font size, so the frame's words follow the text-size setting. */
function hostRootPx(): number {
    const px = typeof document !== 'undefined' ? parseFloat(getComputedStyle(document.documentElement).fontSize) : 16;
    return Number.isFinite(px) && px > 0 ? Math.round(px * 100) / 100 : 16;
}

/**
 * The frame's stylesheet. Words are sized in rem against the host's root size
 * with a 12px floor under each (a size derived from the type it protects).
 * The view buttons are drawn as the app's segmented control is: a track, the
 * chosen segment lifted out of it, the others in muted ink.
 */
function sceneCss(p: VisualPalette, rootPx: number): string {
    const track = mixColors(p.bg, p.fg, p.dark ? 0.16 : 0.08);
    const pill = p.dark ? 'rgba(15,23,42,.78)' : 'rgba(255,255,255,.84)';
    const pillBg = (() => {
        const c = parseColor(p.bg);
        if (!c) return pill;
        return `rgba(${Math.round(c.r * 255)},${Math.round(c.g * 255)},${Math.round(c.b * 255)},.84)`;
    })();
    // The document paints the stage's own colour and names the theme's scheme.
    // A transparent one is NOT transparent on the page: the app's dark theme
    // sets `color-scheme: dark` (index.css), a frame whose document declares
    // another scheme gets an opaque backdrop of its own, and a dark lesson
    // showed a white stage with the title and caption gone into it.
    return `html{font-size:${rootPx}px;color-scheme:${p.dark ? 'dark' : 'light'}}`
        + `html,body{margin:0;padding:0;background:${p.bg};overflow:hidden;color:${p.fg};`
        + `font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-text-size-adjust:100%}`
        // An element's own display (the views' flex) would otherwise show it hidden.
        + `[hidden]{display:none!important}`
        + `#s3-root{display:flex;flex-direction:column;gap:.5rem;padding:2px}`
        + `#s3-title{font-weight:600;font-size:max(12px,.9375rem);line-height:1.35;margin:0}`
        + `#s3-stage{position:relative;width:100%;outline:none;border-radius:.5rem;overflow:hidden}`
        + `#s3-stage:focus-visible{box-shadow:0 0 0 2px ${p.accent}}`
        + `#s3-stage canvas{display:block;touch-action:pan-y;cursor:grab;-webkit-tap-highlight-color:transparent}`
        + `#s3-stage canvas:active{cursor:grabbing}`
        + `#s3-labels{position:absolute;inset:0;pointer-events:none}`
        + `.s3-label{position:absolute;left:0;top:0;will-change:transform;transition:opacity .2s}`
        + `.s3-label span{display:block;white-space:pre;font-size:max(12px,.8125rem);line-height:1.3;font-weight:500;`
        + `padding:.125rem .4375rem .125rem 1.0625rem;border-radius:.375rem;background:${pillBg};color:${p.fg}}`
        + `.s3-left span{padding:.125rem 1.0625rem .125rem .4375rem}`
        + `.s3-label i{position:absolute;left:5px;top:50%;width:8px;height:8px;margin:-4px 0 0 -4px;border-radius:50%;box-shadow:0 0 0 2px ${p.bg}}`
        + `.s3-left i{left:auto;right:5px;margin:-4px -4px 0 0}`
        + `.s3-label b{display:none;position:absolute;left:0;top:0;height:1px;margin-top:-.5px;transform-origin:0 50%;background:${p.fg};box-shadow:0 0 0 1px ${p.bg};opacity:.8}`
        + `#s3-turn{position:absolute;left:.5rem;bottom:.5rem;pointer-events:none;font-size:max(12px,.75rem);line-height:1.3;`
        + `padding:.125rem .5rem;border-radius:999px;background:${pillBg};color:${p.muted}}`
        + `#s3-playmotion{position:absolute;right:.5rem;bottom:.5rem;font:inherit;font-size:max(12px,.8125rem);font-weight:500;`
        + `min-height:2.25rem;padding:0 .875rem;border-radius:.5rem;border:1px solid ${p.border};background:${p.bg};color:${p.fg};cursor:pointer}`
        // The key that stands for the names on a narrow stage (useKey in the kit).
        + `#s3-key{display:flex;flex-wrap:wrap;gap:.25rem .875rem;font-size:max(12px,.8125rem);line-height:1.3;font-weight:500}`
        + `#s3-key span{display:inline-flex;align-items:center;gap:.375rem}`
        + `#s3-key i{flex:none;width:10px;height:10px;border-radius:50%;box-shadow:inset 0 0 0 1px rgba(128,128,128,.45)}`
        + `#s3-caption{margin:0;min-height:2.8em;font-size:max(12px,.875rem);line-height:1.4;transition:opacity .2s}`
        + `#s3-views{display:flex;gap:2px;padding:.25rem;border-radius:.5rem;background:${track}}`
        // Each button starts from its own name's width: equal thirds cut
        // "Three-quarter" short on a phone while "Side" had room to spare.
        + `#s3-views button{flex:1 1 auto;min-width:3.25rem;min-height:2.5rem;padding:0 .375rem;border:0;border-radius:.375rem;background:transparent;`
        + `font:inherit;font-size:max(12px,.875rem);font-weight:500;line-height:1.2;color:${p.muted};cursor:pointer;touch-action:manipulation;`
        + `overflow-wrap:break-word}`
        + `@media (hover:hover){#s3-views button:hover{color:${p.fg}}}`
        + `@media (hover:none){#s3-views button{min-height:2.75rem}}`
        + `#s3-views button[aria-pressed=true]{background:${p.bg};color:${p.fg};box-shadow:0 1px 2px rgba(0,0,0,.12),0 0 0 1px ${p.border}}`
        + `#s3-views button:focus-visible{outline:2px solid ${p.accent};outline-offset:1px}`
        + `#s3-error{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;text-align:center;padding:1rem;`
        + `font:12px monospace;background:rgba(15,23,42,.82);color:#fca5a5}`
        // A Settings sample that is switched off greys ITSELF, like the p5 one
        // (sampleReveal `muteSketch`): a filter on the frame would grey the
        // paper too. The canvas is transparent, so only the shapes and the
        // label dots lose their colour; the pills already wear the paper's.
        + `#s3-stage canvas,.s3-label i,.s3-label b{transition:filter .3s cubic-bezier(.2,.7,.2,1)}`
        + `.s3-muted #s3-stage canvas,.s3-muted .s3-label i,.s3-muted .s3-label b{filter:grayscale(1)}`
        // The app's motion setting, not the system's alone (motionReduced()).
        + (motionReduced() ? `#s3-stage canvas,.s3-label i,.s3-label b{transition:none}` : '');
}

export interface SceneDocOptions {
    validate?: boolean;
    still?: boolean;
    moving?: boolean;
    pausable?: boolean;
    reduce?: boolean;
    rootPx?: number;
    /** A thumbnail's height in pixels: the stage alone, no words or buttons round it. */
    thumb?: number;
    /** three.js as one classic script; the gates pass the same text in. */
    three?: string;
}

/**
 * The frame's document: policy, lockdown, three.js, the bootstrap that talks
 * to the host, the toolkit, the drawing, then the start. The bootstrap speaks
 * the sketch's protocol (`__p5` token messages, renderP5), so the host's Play,
 * a key's pause and the study clock reach a scene as they reach a sketch.
 */
export function buildSceneDoc(code: string, token: string, palette: VisualPalette, opts: SceneDocOptions = {}): string {
    const { validate = false, still = false, moving = false, pausable = false, rootPx = 16, thumb = 0 } = opts;
    const reduce = opts.reduce ?? motionReduced();
    const words = sceneWords();
    const cfg = {
        palette: { bg: palette.bg, fg: palette.fg, muted: palette.muted, accent: palette.accent, hues: SCENE_HUES },
        rootPx, validate, still: still || (reduce && !moving), heldForHost: still, reduce, text: words, thumb,
    };
    const bootstrap = `
(function () {
    var TOKEN = ${JSON.stringify(token)};
    var PAUSABLE = ${pausable ? 'true' : 'false'};
    var reported = false, playAsked = false, held = ${cfg.still ? 'true' : 'false'};
    var realNow = Date.now.bind(Date);
    function send(type, extra) {
        try { parent.postMessage(Object.assign({ __p5: TOKEN, type: type }, extra || {}), '*'); } catch (e) {}
    }
    function fail(msg) {
        try { if (window.__s3hold) window.__s3hold(); } catch (e) {}
        if (!reported) { reported = true; send('error', { message: String(msg) }); }
        var stage = document.getElementById('s3-stage');
        if (stage && !document.getElementById('s3-error')) {
            var d = document.createElement('div');
            d.id = 's3-error';
            d.textContent = ${JSON.stringify(words.broken).replace(/</g, '\\u003c')};
            stage.appendChild(d);
        }
    }
    window.__s3fail = fail;
    window.onerror = function (msg, src, line, col, err) {
        fail(err && err.name === 'SyntaxError'
            ? 'JavaScript ' + String(err.message).replace(/^Failed to execute 'write' on 'Document': /, '')
            : msg);
        return true;
    };
    window.addEventListener('unhandledrejection', function (e) {
        fail(e.reason && e.reason.message ? e.reason.message : e.reason);
        e.preventDefault();
    });
    var lastActive = 0;
    window.__s3active = function () {
        var n = realNow();
        if (n - lastActive < 1000) return;
        lastActive = n;
        send('active');
    };
    function height() { var r = document.getElementById('s3-root'); return Math.ceil(r ? r.getBoundingClientRect().height + 4 : document.documentElement.scrollHeight); }
    window.__s3ready = function (info) {
        if (reported) return;
        reported = true;
        send('ok', { h: height(), views: info.views, moves: info.moves });
        var last = height();
        new ResizeObserver(function () { var h = height(); if (Math.abs(h - last) > 1) { last = h; send('size', { h: h }); } }).observe(document.getElementById('s3-root'));
    };
    // Held under the host's Play again, which runs it on from here: a key on
    // the host's stage asks by message, a tap on the running model (a press
    // that turns nothing, the kit's tap) asks here.
    function pause() {
        if (!PAUSABLE || held || !window.__s3moves || !window.__s3moves()) return;
        held = true;
        window.__s3hold();
        send('paused');
    }
    window.__s3tap = function () { try { pause(); } catch (err) { fail(err && err.message ? err.message : err); } };
    window.addEventListener('message', function (e) {
        if (!e.data || e.data.__p5 !== TOKEN) return;
        try {
            if (e.data.type === 'play') {
                if (playAsked && (e.data.again || !held)) return;
                playAsked = true; held = false;
                if (window.__s3play) window.__s3play();
            } else if (e.data.type === 'pause') {
                pause();
            } else if (e.data.type === 'mute') {
                document.documentElement.classList.toggle('s3-muted', !!e.data.on);
            } else if (e.data.type === 'nudge') {
                if (window.__s3nudge) window.__s3nudge();
            }
        } catch (err) { fail(err && err.message ? err.message : err); }
    });
})();`;
    const safe = (s: string) => s.replace(/<\/script/gi, '<\\/script');
    const stageLabel = words.stage.replace(/[&"<>]/g, c => `&#${c.charCodeAt(0)};`);
    return `<!doctype html><html><head><meta charset="utf-8">
${sceneCsp()}
<script>${SANDBOX_LOCKDOWN_JS}<\/script>
<style>${sceneCss(palette, rootPx)}</style>
<script>${opts.three ?? threeSource}<\/script>
<script>window.__s3 = ${safe(JSON.stringify(cfg))};<\/script>
<script>${bootstrap}<\/script>
</head><body>
<div id="s3-root">
<p id="s3-title" dir="auto" hidden></p>
<div id="s3-stage" tabindex="0" role="img" aria-label="${stageLabel}"><div id="s3-labels"></div></div>
<div id="s3-key" hidden></div>
<p id="s3-caption" dir="auto" aria-live="polite"></p>
<div id="s3-views" role="group" hidden></div>
</div>
<script>${SCENE3D_KIT_JS}<\/script>
<script>(function () {
${safe(code)}
})();<\/script>
<script>if (window.__s3start) window.__s3start();<\/script>
</body></html>`;
}

type SandboxMessage = { __p5?: string; type?: string; message?: string; h?: number; moves?: boolean; views?: string[] };

/** Run the doc in a hidden probe frame until it reports ok/error or times out. */
function probeScene(doc: string, token: string, width: number): Promise<{ h: number; moves: boolean }> {
    return new Promise((resolve, reject) => {
        const probe = document.createElement('iframe');
        probe.setAttribute('sandbox', 'allow-scripts');
        probe.style.cssText = `position:fixed;left:-10000px;top:0;width:${Math.round(width)}px;height:${MAX_HEIGHT}px;visibility:hidden;`;
        const finish = (fn: () => void) => {
            window.removeEventListener('message', onMessage);
            stopShowing();
            clearTimeout(timer);
            probe.remove();
            fn();
        };
        const onMessage = (e: MessageEvent<SandboxMessage>) => {
            if (!e.data || e.data.__p5 !== token || e.source !== probe.contentWindow) return;
            if (e.data.type === 'ok') finish(() => resolve({ h: e.data.h || 420, moves: !!e.data.moves }));
            else if (e.data.type === 'error') finish(() => reject(new Error(e.data.message || 'the scene failed to run.')));
        };
        const timer = setTimeout(
            () => finish(() => reject(new Error('the scene did not start within 8s — keep the code small: build the shapes once, and only set positions inside onFrame().'))),
            PROBE_TIMEOUT_MS,
        );
        window.addEventListener('message', onMessage);
        const stopShowing = showInSandbox(probe, doc);
        document.body.appendChild(probe);
    });
}

/**
 * Whether this browser can draw a scene at all: no WebGL 2, no scene, and
 * nothing to repair. A yes is kept for the page load, a no asked again (a
 * context lost for a moment is not a browser without WebGL 2), and the
 * context opened to ask is given back at once: a browser keeps only so many,
 * and drops the oldest.
 */
let webgl2: boolean | null = null;
function webgl2Missing(): boolean {
    if (webgl2 !== true) {
        try {
            const gl = document.createElement('canvas').getContext('webgl2');
            webgl2 = !!gl;
            gl?.getExtension('WEBGL_lose_context')?.loseContext();
        } catch {
            webgl2 = false;
        }
    }
    return !webgl2;
}

const renderScene3d: VisualRenderer = async (el: HTMLElement, code: string, ctx: VisualContext) => {
    // Asked first: a brief is not sent to the model for a scene this browser cannot draw.
    if (webgl2Missing()) throw new Error('NOWEBGL: this device or browser cannot draw 3D here (WebGL 2 is unavailable).');
    const scene = (await resolveVisualSpec('scene3d', code, ctx)).trim();
    if (!scene) throw new Error('empty scene.');
    if (scene !== code.trim()) ctx.onResolved?.(scene);

    const leaving = leavesTheFrame(scene);
    if (leaving) throw new Error(`the scene contains ${leaving}.`);
    await loadThree();

    const token = Math.random().toString(36).slice(2);
    const rootPx = hostRootPx();
    const width = Math.max(ctx.width || 600, 280);
    const thumb = ctx.thumbnail ? Math.max(96, ctx.maxHeight || 144) : 0;
    const probed = await probeScene(buildSceneDoc(scene, token, ctx.palette, { validate: true, rootPx, thumb }), token, width);

    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.title = i18n.t("Interactive 3D model");
    // Painted with the page's colour until the document is up (see renderP5).
    frame.style.cssText = `display:block;border:0;margin:0 auto;width:100%;background:${ctx.palette.bg};`;
    frame.dataset.p5Token = token;
    frame.style.height = `${Math.min(probed.h, MAX_HEIGHT)}px`;
    // Only a scene that moves waits under the host's Play: one that stands
    // still is there to be turned, at once.
    const held = !!ctx.still && probed.moves;
    const stopShowing = showInSandbox(frame, buildSceneDoc(scene, token, ctx.palette, {
        still: held, moving: ctx.still === false, pausable: !!ctx.onPaused, rootPx, thumb,
    }));

    let played = false;
    const askPlay = (again: boolean) => frame.contentWindow?.postMessage({ __p5: token, type: 'play', again }, '*');
    const play = () => {
        played = true;
        frame.inert = false;
        askPlay(false);
    };
    if (held) frame.inert = true;

    const onMessage = (e: MessageEvent<SandboxMessage>) => {
        if (!e.data || e.data.__p5 !== token || e.source !== frame.contentWindow) return;
        if (e.data.type === 'active') reportFrameActivity();
        if ((e.data.type === 'ok' || e.data.type === 'size') && e.data.h) frame.style.height = `${Math.min(e.data.h, MAX_HEIGHT)}px`;
        if (e.data.type === 'ok') {
            if (frame.inert) frame.contentWindow?.postMessage({ __p5: token, type: 'pause' }, '*');
            else if (played) askPlay(true);
        }
        if (e.data.type === 'paused' && ctx.onPaused && !frame.inert) {
            frame.inert = true;
            ctx.onPaused(play);
        }
    };
    const stopListening = listenWhileShown(frame, onMessage);

    el.appendChild(frame);
    if (held) ctx.onStill?.(play);
    return () => {
        stopListening();
        stopShowing();
    };
};

export default renderScene3d;
