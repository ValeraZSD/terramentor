import type { VisualContext, VisualRenderer } from './registry';
import { paperUnder, readVisualPalette, type VisualPalette } from './palette';
import {
    widgetThemeCss, widgetThemePrelude, widgetPalette, widgetRootFontCss, WIDGET_THEME_TAIL,
} from './widgetTheme';
import { WIDGET_TOUCH_CSS, WIDGET_TOUCH_JS } from './widgetTouch';
import { WIDGET_SLIDER_CSS, WIDGET_SLIDER_JS } from './widgetSliders';
import { SANDBOX_LOCKDOWN_JS } from './sandboxLockdown';
import {
    buildStageDoc, isStageBuild, loadStage, needsReopenForTheme, stageThemeCss, FRAME_ACTIVITY_JS, FRAME_ATTEMPTS_JS, type ProbeNote, type StageProbe,
} from './widgetStage';
import { showInSandbox } from './sandboxFrame';
import { NO_WEBGL, webgl2Missing } from './webgl';
import { useStore, themeKeyOf } from '../../store';
import { api } from '../../api';
import { createAnswerClock } from '../../utils/answerClock';
import { newAttemptId } from '../../utils/attemptId';
import i18n from '../../i18n';
import { reportFrameActivity } from '../../utils/frameActivity';
import { VisualUndrawnError, isUndrawnError, isConnectionFailure, declinedReason, waitsForPermission } from './resolveBrief';

// Interactive widgets — the Gemini "generative UI" two-agent split,
// local-first. The ```widget fence holds a small functional SPEC (Title /
// Objective / Data / Inputs / Behavior) the tutor wrote inline; compiling it
// into a runnable app is a SEPARATE, queued LLM pass on the server (the
// "construction crew"), which on a single-threaded local model starts only
// after the chat reply finishes streaming. The build is ONE self-contained
// HTML document that runs here in a sandboxed iframe (allow-scripts only,
// opaque origin, plus an injected CSP meta that forbids fetches, sockets and
// loads). The frame's own CSP does not govern the frame navigating ITSELF, and
// an opaque origin is no comfort there: the model writes the build, so it can
// write what it has read into the build. The app's enforced `frame-src`
// (server/app.js) keeps a navigation on this app, and the first script of the
// document takes WebRTC away, which no CSP covers (sandboxLockdown.ts).
//
// Renderer-in-the-loop, like p5: before anything is shown the build executes
// in a hidden probe iframe — with requestAnimationFrame shimmed to timeouts so
// its animation loop really runs — and a runtime error triggers ONE recompile
// that feeds the error (and the broken build) back to the builder. A second
// failure throws to the shell, whose "Fix with AI" rewrites the SPEC (the
// right lever at that point: simplify what was asked for).
//
// Verified builds are cached server-side by spec hash, so history blocks
// re-render instantly and never silently start an expensive build: on a cache
// miss with no consent the renderer throws VisualUndrawnError and the shell
// offers "Build widget" — the same offer, and the same rules for when a build
// may start unasked, as an animation's scene brief (server/visualBuilds.js).

/**
 * The interface-size setting, carried into the sandbox. Read from the live
 * document rather than the store, because that is where `applyUiScale` writes
 * it and the two cannot then disagree; falls back to the browser default when
 * the root carries no explicit size (a probe iframe, a test harness).
 */
const hostRootPx = () => parseFloat(getComputedStyle(document.documentElement).fontSize);
const hostRootFontCss = () => widgetRootFontCss(hostRootPx());

const MAX_HEIGHT = 640;
/** A stage build is told about 800 px; the rest is for a page that wraps on a phone. */
const STAGE_MAX_HEIGHT = 1000;
const MIN_HEIGHT = 160;
/** The hidden check's width for a stage build: what the brief calls a computer's. */
const PROBE_WIDTH = 760;
const OLD_PROBE_WIDTH = 640;
const PROBE_TIMEOUT_MS = 8000;
const PROBE_GRACE_MS = 700;
/** A stage build says every second that it is alive: this long without a word is a hang. */
const STAGE_PROBE_TIMEOUT_MS = 25_000;
/** Its first word, and how long a page that is only slow may go on. */
const STAGE_PROBE_MAX_MS = 60_000;

/** The spec is plain labeled prose — reject empty/code-shaped blocks with a repairable message. */
function validateSpec(spec: string): void {
    if (!spec) throw new Error('empty widget spec.');
    if (!/^\s*objective\s*:/im.test(spec)) {
        throw new Error('a widget spec needs an "Objective:" line — one sentence stating what the widget teaches.');
    }
    if (!/^\s*behaviou?r\s*:/im.test(spec)) {
        throw new Error('a widget spec needs a "Behavior:" line describing the mechanics chronologically (with formulas) and what each input changes.');
    }
    if (/<\/?[a-z]+>|function\s*\(|=>|document\.|createCanvas/i.test(spec)) {
        throw new Error('the spec must be plain functional text — no code or HTML; describe WHAT the widget does and the builder writes the code.');
    }
}

function specTitle(spec: string): string {
    const m = spec.match(/^\s*title\s*:\s*(.+)$/im);
    return (m ? m[1].trim() : '') || 'Interactive widget';
}

/**
 * Wrap the compiled document with the runtime harness: a CSP meta that blocks
 * every network request (belt to the server validator's braces), the theme
 * variables, and a head script that reports errors + content height to the
 * parent via postMessage. In probe mode it additionally shims
 * requestAnimationFrame (hidden iframes get no rAF ticks — the p5 lesson) and
 * delivers an ok/error verdict after a grace window.
 *
 * This is the older frame, for builds made as one plain script and recoloured
 * by the host. A build made for the stage gets its own (widgetStage.ts).
 */
export function buildWidgetDoc(html: string, token: string, opts: { probe: boolean | StageProbe; palette: VisualPalette }): string {
    if (isStageBuild(html)) {
        return buildStageDoc(html, token, { probe: opts.probe === true ? 'quick' : opts.probe, palette: opts.palette, rootPx: hostRootPx() });
    }
    const csp = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; img-src data:;">';
    const raf = opts.probe
        ? 'window.requestAnimationFrame=function(cb){return window.setTimeout(function(){cb(performance.now());},33);};window.cancelAnimationFrame=window.clearTimeout;'
        : '';
    const onLoad = opts.probe
        ? `setTimeout(function(){
            if(reported)return;
            var b=document.body,h=b?b.scrollHeight:0;
            if(!b||b.children.length===0||h<40){fail('the widget rendered nothing visible - the document body is empty or has no sized content.');return;}
            reported=true;send('ok',{h:h});
        },${PROBE_GRACE_MS});`
        : `var report=function(){send('size',{h:document.body?document.body.scrollHeight:0});};
        report();
        if(window.ResizeObserver&&document.body){new ResizeObserver(report).observe(document.body);}`;
    // Live re-theming. A widget is the one visual a learner is *doing* something
    // with — sliders set, a simulation part-way through — so re-rendering it to
    // follow a theme change would throw that state away and pay another
    // verification probe for the privilege. The colours are the only thing that
    // has to change, so the parent posts the new stylesheet and palette and the
    // document swaps them in place. Nothing else about the build is touched,
    // and a widget built months ago follows the theme it is read in.
    //
    // Both halves are needed and neither is enough alone: the CSS carries the
    // card, and `__wtRetheme` carries everything the build stated as a literal
    // — including the plot, whose colours never touch CSS at all.
    const retheme = opts.probe ? '' : `
    window.addEventListener('message',function(e){
        if(!e.data||e.data.__widget!==TOKEN||e.data.type!=='theme'||typeof e.data.css!=='string')return;
        var el=document.getElementById('__w-theme');
        if(el)el.textContent=e.data.css;
        if(window.__wtRetheme)window.__wtRetheme(e.data.palette);
    });`;
    const activity = opts.probe ? '' : FRAME_ACTIVITY_JS;
    const attempts = opts.probe ? 'window.reportAttempt=function(){};' : FRAME_ATTEMPTS_JS;
    const harness = `(function(){
    var TOKEN=${JSON.stringify(token)};
    var reported=false;
    function send(type,extra){try{parent.postMessage(Object.assign({__widget:TOKEN,type:type},extra||{}),'*');}catch(e){}}
    function fail(msg){if(!reported){reported=true;send('error',{message:String(msg)});}}
    window.onerror=function(msg){fail(msg);return ${opts.probe ? 'true' : 'false'};};
    window.addEventListener('unhandledrejection',function(e){fail(e.reason&&e.reason.message?e.reason.message:String(e.reason));});
    ${raf}${retheme}${activity}${attempts}
    window.addEventListener('load',function(){${onLoad}});
})();`;
    // The touch half goes after the harness, whose own listeners it must not
    // count as the build's, and before the build, whose listeners it must see
    // (`widgetTouch.ts`). Its style has its own element because a theme change
    // replaces the text of `__w-theme`; so does the slider half
    // (`widgetSliders.ts`), which only measures and needs no listener order.
    const inject = `${csp}<script>${SANDBOX_LOCKDOWN_JS}</scr` + 'ipt>'
        + `<style id="__w-theme">${widgetThemeCss(opts.palette)}${hostRootFontCss()}</style>`
        + `<style id="__w-touch">${WIDGET_TOUCH_CSS}</style>`
        + `<style id="__w-sliders">${WIDGET_SLIDER_CSS}</style>`
        + `<script>${widgetThemePrelude(opts.palette)}</scr` + 'ipt>'
        + `<script>${harness}</scr` + 'ipt>'
        + `<script>${WIDGET_TOUCH_JS}</scr` + 'ipt>'
        + `<script>${WIDGET_SLIDER_JS}</scr` + 'ipt>';
    // The markup pass has to run AFTER the build's own <style> elements exist,
    // and the harness is at the top of <head>, where they do not yet. So it
    // goes at the very end of the document — the same reason the compiler
    // contract puts the build's own <script> last.
    const tail = `<script>${WIDGET_THEME_TAIL}</scr` + 'ipt>';

    // Our head is written BEFORE a byte of the build, never spliced into it: a
    // regex cannot tell a real `<head>` from one in a comment, an attribute or
    // a `<header>`, and a CSP meta that lands anywhere but <head> is ignored.
    // The parser then merges the build's <html> into ours, drops its <head>
    // tag and files its head-only elements after ours. A leading BOM is text
    // to the parser, which would start the body before the build's own head.
    return `<!doctype html><html><head>${inject}</head>${html.replace(/^﻿/, '')}${tail}`;
}

type SandboxMessage = { __widget?: string; type?: string; message?: string; no3d?: boolean; h?: number; notes?: ProbeNote[]; picture?: string; response?: unknown; measures?: Record<string, unknown> | null };

/** A widget's attempts sent on per mount, and the least time between two (ms): a build that posts in a loop is cut off. */
const ATTEMPTS_PER_MOUNT = 50;
const ATTEMPT_GAP_MS = 1000;

/** A short hash of the build (FNV-1a, 8 hex), so an attempt names which build it came from. */
function buildHash(html: string): string {
    let h = 0x811c9dc5;
    for (let i = 0; i < html.length; i++) { h ^= html.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return (h >>> 0).toString(16).padStart(8, '0');
}

const pageShown = () => new Promise<void>((resolve) => {
    const look = () => {
        if (document.visibilityState === 'hidden') return;
        document.removeEventListener('visibilitychange', look);
        resolve();
    };
    document.addEventListener('visibilitychange', look);
    look();
});

/** What the hidden run found: the page's height, and what works but could be better. */
type ProbeResult = { h: number; notes: ProbeNote[]; picture: string };

/**
 * Execute the build in a hidden probe iframe until it reports ok/error or times
 * out. `full` also works its controls and looks at it phone-wide
 * (widgetStage.ts); a build for the older frame has the quick check only. The
 * run ends with `signal`: a page that was left does not go on in the dark.
 */
export async function probeWidget(html: string, palette: VisualPalette, probeKind: StageProbe = 'quick', signal?: AbortSignal): Promise<ProbeResult> {
    await loadStage(html);
    const stage = isStageBuild(html);
    const token = Math.random().toString(36).slice(2);
    const doc = buildWidgetDoc(html, token, { probe: probeKind, palette });
    const timeout = stage ? STAGE_PROBE_TIMEOUT_MS : PROBE_TIMEOUT_MS;
    // A build takes minutes and the reader may be in another tab, where timers
    // come once a second: the check waits for them rather than timing out.
    if (stage) await pageShown();
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
        const probe = document.createElement('iframe');
        probe.setAttribute('sandbox', 'allow-scripts');
        // Inside the window, unseen. Off to the side it hardly runs: Chromium
        // gives a sandboxed frame outside the window one timer tick a second
        // (measured in Edge: 4 in three seconds, 247 here), so an animation
        // loop was passed after a frame or two. See-through, not `hidden`:
        // Chrome does not tell a hidden frame that it became narrower.
        probe.style.cssText = `position:fixed;left:0;top:0;width:${stage ? PROBE_WIDTH : OLD_PROBE_WIDTH}px;height:640px;opacity:0;pointer-events:none;z-index:-1;`;
        probe.inert = true;
        const finish = (fn: () => void) => {
            window.removeEventListener('message', onMessage);
            signal?.removeEventListener('abort', onAbort);
            stopShowing();
            clearTimeout(timer);
            probe.remove();
            fn();
        };
        const onAbort = () => finish(() => reject(signal?.reason));
        const onMessage = (e: MessageEvent<SandboxMessage>) => {
            if (!e.data || e.data.__widget !== token || e.source !== probe.contentWindow) return;
            const { type, h, notes, picture, message, no3d } = e.data;
            if (type === 'narrow') probe.style.width = '360px';
            else if (type === 'alive') { if (Date.now() - opened < STAGE_PROBE_MAX_MS) again(timeout); }
            else if (type === 'ok') finish(() => resolve({ h: h || 380, notes: notes ?? [], picture: picture ?? '' }));
            else if (type === 'error') {
                // It asked for 3D and got none, on a device that has none. What a worker asked for is not seen.
                const asked = no3d || (stage && /OffscreenCanvas|transferControlToOffscreen/.test(html) && /webgl/i.test(html));
                finish(() => reject(new Error(asked && webgl2Missing() ? NO_WEBGL : message || 'the widget failed to run.')));
            }
        };
        const giveUp = () => (stage && document.visibilityState === 'hidden'
            ? pageShown().then(() => again(timeout))
            : finish(() => reject(new Error(`the widget did not finish initialising within ${timeout / 1000}s — avoid long or infinite loops outside requestAnimationFrame.`))));
        const opened = Date.now();
        // Until the frame's first word nothing of the build has run: a busy computer is not its fault.
        let timer = setTimeout(giveUp, stage ? STAGE_PROBE_MAX_MS : timeout);
        const again = (ms: number) => { clearTimeout(timer); timer = setTimeout(giveUp, ms); };
        window.addEventListener('message', onMessage);
        const stopShowing = showInSandbox(probe, doc);
        document.body.appendChild(probe);
        signal?.addEventListener('abort', onAbort);
    });
}

/** Map compile-task lifecycle events onto the shell's one-line status footer. */
function progressReporter(onProgress?: (message: string) => void, onBuildKey?: (key: string) => void) {
    return (evt: { status?: string; queuePosition?: number | null; thinking?: number; progress?: number; buildKey?: string }) => {
        if (evt.buildKey) onBuildKey?.(evt.buildKey);
        if (!onProgress) return;
        if (evt.status === 'queued') {
            onProgress(evt.queuePosition
                ? i18n.t("Build queued (#{{position}}) — starts when the current AI task finishes…", { position: evt.queuePosition + 1 })
                : i18n.t("Build queued — starts when the current AI task finishes…"));
        } else if (evt.status === 'running') {
            onProgress(i18n.t("Building widget…"));
        }
        if (typeof evt.thinking === 'number') onProgress(i18n.t("Designing the widget…"));
        if (typeof evt.progress === 'number') onProgress(i18n.t("Building widget…"));
    };
}

function isAbort(e: unknown): boolean {
    return e instanceof DOMException && e.name === 'AbortError';
}

/**
 * The build did not run HERE, through no fault of its own: a library that did
 * not arrive, or a device that draws no 3D. No model can put that right, and
 * another device may run it, so it is never sent back or written over.
 */
const notTheBuilds = (e: unknown) => isConnectionFailure(e) || (e instanceof Error && e.message === NO_WEBGL);

/** What a build is asked for, on top of its spec (server/widgets.js). */
type BuildAsk = { error?: string; previousHtml?: string; auto?: boolean; force?: boolean; improve?: boolean; picture?: string };

/** Up to here the page is read on a phone. */
const PHONE_WIDTH = 480;

/**
 * Compile with exactly one error-feedback retry (so a render pass costs at
 * most two LLM builds). Each attempt is a queued server-side build followed by
 * verification-by-execution in the hidden probe; the retry feeds the failure —
 * and, when the probe caught it at runtime, the broken build itself — back to
 * the builder. `seed` starts from a known failure (a broken cached build).
 * `made.html` is the last build stored on the way: all a caller may put an
 * older one back over.
 */
async function compileVerified(
    spec: string,
    ctx: VisualContext,
    seed?: BuildAsk,
    made: { html?: string } = {},
): Promise<{ html: string; h: number }> {
    // The first request carries `auto` unless the learner pressed Build: the
    // server may then decline (kind switched off, model gate, a failure this
    // model already had). A fix pass carries `error` and is never declined —
    // it is the second half of a build that was already allowed to start.
    // A seed (a broken cached build) is also the FIRST request of this pass,
    // so it carries `auto` too: a heal the model already failed must not be
    // re-run on every render either.
    let opts: BuildAsk = { ...(seed ?? {}), auto: !ctx.requested };
    let lastError = '';
    // A first build that runs, kept while a better one is tried: the second
    // must not take its place by being broken.
    let working: { html: string; h: number } | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
        let html: string;
        let stored = false;
        try {
            const built = await api.compileWidget(spec, { ...opts, origin: ctx.origin }, progressReporter(ctx.onProgress, ctx.onBuildKey), ctx.signal);
            if (!built.html && built.declined) {
                throw new VisualUndrawnError('widget', declinedReason(built.declined), built.lastError || '');
            }
            ({ html, cached: stored } = built);
            made.html = html;
        } catch (e) {
            if (isUndrawnError(e)) throw e;
            if (working && !isAbort(e)) return working;
            if (waitsForPermission(e)) throw new VisualUndrawnError('widget');
            // Aborts and user-cancelled builds are final — never burn a retry on them.
            // So is a dropped connection: the build may have finished on the
            // server meanwhile, and a fix pass built against the network's
            // message would be a second paid build (it skips the cache). The
            // shell resumes the render when the connection is back.
            if (isAbort(e) || (e as { cancelled?: boolean })?.cancelled || isConnectionFailure(e) || attempt === 1) throw e;
            lastError = e instanceof Error ? e.message : String(e);
            // A repair or a better version whose reply was refused is still one of
            // that page: sent without it, a new widget would take its place.
            opts = opts.previousHtml
                ? { ...opts, auto: undefined, error: opts.error ? `${opts.error}\n${lastError}` : lastError }
                : { error: lastError };
            ctx.onProgress?.(i18n.t("Not right yet. Building it again…"));
            continue;
        }
        try {
            ctx.onProgress?.(i18n.t("Verifying the widget…"));
            // Built meanwhile by another page: shown as a stored build is, never made better unasked.
            const { h, notes } = await probeWidget(html, ctx.palette, stored ? 'quick' : 'full', ctx.signal);
            // Sideways scroll on a phone is worth a second build to a reader on one.
            const worth = notes.filter((n) => n.kind === 'slow' || ctx.width <= PHONE_WIDTH);
            if (!worth.length || attempt === 1) return { html, h };
            working = { html, h };
            opts = { error: worth.map((n) => n.text).join('\n'), previousHtml: html };
            ctx.onProgress?.(i18n.t("Improving the widget…"));
        } catch (e) {
            if (isAbort(e)) throw e;
            if (working) {
                if (!notTheBuilds(e)) api.keepWidgetBuild(spec, working.html, made.html).catch(() => { });
                return working;
            }
            if (notTheBuilds(e)) throw e;
            lastError =e instanceof Error ? e.message : String(e);
            if (attempt === 1) {
                // Built twice and would not run either time. The server cannot
                // see a runtime failure, so it is told: the next UNASKED render
                // of this spec then offers a button instead of building again.
                api.reportVisualBuildFailure('widget', spec, lastError).catch(() => { });
                throw e;
            }
            opts = { error: lastError, previousHtml: html };
            ctx.onProgress?.(i18n.t("Not right yet. Building it again…"));
        }
    }
    throw new Error(lastError || 'the widget build failed.');
}

/** The builder's or the frame's own words are for the console. */
const staysAsItWas = (e: unknown) => {
    // Nothing was tried: the learner was asked for their yes and did not give it.
    if (isUndrawnError(e)) return '';
    console.error(e);
    if (e instanceof Error && e.message === NO_WEBGL) return i18n.t("This device or browser can't draw 3D (WebGL 2 is off or missing). Turning on hardware acceleration in the browser's settings, or another browser, may help.");
    return i18n.t("It couldn't be rebuilt, so the old one stays. Try again.");
};

type ThemeState = Pick<ReturnType<typeof useStore.getState>, 'theme' | 'pageTint' | 'accentColor'>;
// What a widget's colours follow: the mode, the tint (a lavender page and a
// cream one are both `light`) and the accent.
const widgetThemeKey = (s: ThemeState) => `${themeKeyOf(s.theme, s.pageTint)}|${s.accentColor}`;
/** The palette of the moment, on the paper `at` stands on, or on the one it is drawn for while it is off the page. */
const currentPalette = (at: HTMLElement, drawnFor: VisualPalette) => {
    const s = useStore.getState();
    const key = themeKeyOf(s.theme, s.pageTint);
    return readVisualPalette(key, at.isConnected ? paperUnder(at.parentElement) : drawnFor.theme === key ? drawnFor.bg : null);
};

/** The version an improved widget was made from (or, gone back to that one, the improved one). */
type OtherVersion = { html: string; h: number; newer: boolean };

/** The last build of each spec that ran in this session: what comes back when a rebuild from a note does not run. */
const ranHere = new Map<string, { html: string; h: number }>();

/**
 * Mount the verified build as the visible sandboxed iframe. Registers its
 * resize listener into `live` so the renderer's cleanup can detach it no
 * matter which flow (auto, cached, button) created the frame.
 */
function mountWidget(
    container: HTMLElement,
    html: string,
    ctx: VisualContext,
    live: { off: (() => void) | null },
    title: string,
    initialH: number,
    spec: string,
    other?: OtherVersion,
    note = '',
): void {
    ranHere.set(spec, { html, h: initialH });
    const token = Math.random().toString(36).slice(2);
    // The spec is what the model wrote; this is what it was built into.
    ctx.onResolved?.(html);
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.title = title;
    frame.style.cssText = 'display:block;border:0;width:100%;';
    // Where a later version goes: beside this one, wherever it is by then. The
    // block draws into a loose element and moves the result onto the page, so
    // `container` is off screen by the time anyone presses a button.
    const place = () => frame.parentElement ?? container;
    const stage = isStageBuild(html);
    const fitted = (h: number) => `${Math.max(MIN_HEIGHT, h)}px`;
    frame.style.height = fitted(initialH);
    // Full screen (VisualBlock) lets it be as tall as the window, and picks the
    // width at which a page of these proportions fills it.
    frame.style.maxHeight = `var(--widget-max, ${stage ? STAGE_MAX_HEIGHT : MAX_HEIGHT}px)`;
    const ratio = String(Math.max(initialH, MIN_HEIGHT) / (stage ? PROBE_WIDTH : OLD_PROBE_WIDTH));
    frame.style.setProperty('--widget-ratio', ratio);
    // The display doc skips the probe verdict machinery; it just self-reports
    // its content height (initially and on every resize) so the frame fits.
    // The theme the document is built in, read here with its key rather than
    // taken from `ctx.palette`, which is the theme of the moment the render
    // began, a whole build ago. And whether it is running yet: a theme posted
    // before it runs reaches the empty shell and is lost.
    let builtKey = '';
    let running = false;
    let stopShowing = () => { };
    const show = () => {
        stopShowing();
        running = false;
        builtKey = widgetThemeKey(useStore.getState());
        stopShowing = showInSandbox(frame, buildWidgetDoc(html, token, { probe: false, palette: currentPalette(frame, ctx.palette) }));
    };
    show();
    let gone = false;
    const nodeId = ctx.origin?.nodeId ?? null;
    const build = buildHash(html);
    let sentAttempts = 0;
    let lastAttempt = 0;
    // Time since the widget was shown, or since its last attempt.
    let clock = createAnswerClock();

    const onMessage = (e: MessageEvent<SandboxMessage>) => {
        if (!e.data || e.data.__widget !== token || e.source !== frame.contentWindow) return;
        // The learner is using the widget: the study clock hears it from here,
        // after the checks above, and from nowhere else.
        if (e.data.type === 'active') reportFrameActivity();
        // A key pressed in the frame never reaches the page. Only for the block
        // in full screen: in the page it would close the panel round it.
        if (e.data.type === 'escape' && frame.closest('[aria-modal="true"].visual-block')) {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
        }
        // An answer given in the widget: practice, kept in the answer record
        // and never evidence (server/answerLog.js). Only where a topic is read.
        if (e.data.type === 'attempt' && nodeId != null) {
            const now = Date.now();
            if (sentAttempts >= ATTEMPTS_PER_MOUNT || now - lastAttempt < ATTEMPT_GAP_MS) return;
            sentAttempts++;
            lastAttempt = now;
            const timing = clock.read();
            clock = createAnswerClock();
            api.recordWidgetAttempt({
                nodeId, attemptId: newAttemptId(), build, timing,
                response: e.data.response ?? null, measures: e.data.measures ?? null,
            }).catch(() => { });
        }
        if (e.data.type === 'size' && e.data.h) {
            frame.style.height = fitted(e.data.h);
        }
        // Its first size report is sent on load, once its theme listener is in
        // place: if the theme changed while it was being handed over, say so now.
        if (e.data.type === 'size' && !running) {
            running = true;
            if (lastKey !== builtKey) sendTheme();
        }
    };
    window.addEventListener('message', onMessage);

    // The widget follows theme AND accent changes without being rebuilt. Every
    // other visual re-renders (VisualBlock makes the palette a dependency), but
    // this one is interactive: a re-render discards the learner's slider
    // positions and the state of a running simulation, and pays a second
    // verification probe to do it. `widget` is in `SELF_THEMING_KINDS`, which
    // is what makes VisualBlock drop the theme from its render dependency and
    // leave the block alone, so this subscription is the only path.
    let lastKey = builtKey;
    // The accent variables are written to the document root by the store's
    // own setter, so read the palette on the next frame — otherwise this
    // races the write and re-themes to the colour being replaced.
    const sendTheme = () => requestAnimationFrame(() => {
        if (gone) return;
        const next = currentPalette(frame, ctx.palette);
        // A page that paints by script and does not listen is opened again: a
        // dark picture on a light page is worse than a slider back at its start.
        // In the same frame: a better version may be on its way to this place.
        if (stage && needsReopenForTheme(html)) return show();
        frame.contentWindow?.postMessage(
            {
                __widget: token,
                type: 'theme',
                css: stage ? stageThemeCss(next, hostRootPx()) : widgetThemeCss(next) + hostRootFontCss(),
                palette: widgetPalette(next),
                dark: next.dark,
            },
            '*',
        );
    });
    const unsubscribe = useStore.subscribe((state) => {
        const key = widgetThemeKey(state);
        if (key === lastKey) return;
        lastKey = key;
        // Not running yet: its first size report sends it (above).
        if (running) sendTheme();
    });

    live.off = () => {
        gone = true;
        window.removeEventListener('message', onMessage);
        stopShowing();
        unsubscribe();
    };

    // Improve, on demand. A widget that renders and runs is not necessarily a
    // good one, and only a person looking at it can say: no check sees that a
    // picture is dull or its idea buried. The builder gets the page it made, a
    // picture of it where the model can see, and what the hidden run noticed,
    // and makes a better one. The version before stays one press away.
    const footer = document.createElement('div');
    footer.style.setProperty('--widget-ratio', ratio);
    footer.className = 'flex flex-wrap items-center justify-end gap-x-4 gap-y-1 pt-1';
    const textButton = (label: string, hint: string, onPress: (b: HTMLButtonElement) => void) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'min-h-8 text-sm text-muted hover:text-accent-fg disabled:opacity-50 transition-colors';
        b.textContent = label;
        b.title = hint;
        b.addEventListener('click', () => onPress(b));
        return b;
    };
    const status = document.createElement('div');
    status.className = 'me-auto text-sm text-muted tabular-nums';
    status.setAttribute('role', 'status');
    status.textContent = note;
    let otherButton: HTMLButtonElement | null = null;
    const improve = textButton(i18n.t("Improve"), i18n.t("Ask your model for a better version of this widget"), async (button) => {
        button.disabled = true;
        // Going back now would be undone when the better one lands.
        if (otherButton) otherButton.disabled = true;
        const say = (m: string) => { status.textContent = m; };
        const made: { html?: string } = {};
        try {
            say(i18n.t("Improving the widget…"));
            const seen = isStageBuild(html)
                ? await probeWidget(html, currentPalette(frame, ctx.palette), 'picture', ctx.signal).catch(() => ({ picture: '' }))
                : null;
            const better = await compileVerified(spec, { ...ctx, requested: true, palette: currentPalette(frame, ctx.palette), onProgress: say }, {
                force: true,
                ...(seen ? { improve: true, previousHtml: html, ...(seen.picture ? { picture: seen.picture } : {}) } : {}),
            }, made);
            // Building takes minutes; the block may have been left meanwhile,
            // and mounting into it would leave a listener and a store
            // subscription nobody removes.
            if (ctx.signal?.aborted) return;
            remount(better.html, better.h, { html, h: initialH, newer: false });
        } catch (e) {
            if (isAbort(e)) return;
            // The server stored the new build when it finished, over the one on
            // screen. What the learner still sees is what must come back.
            if (made.html && !notTheBuilds(e)) api.keepWidgetBuild(spec, html, made.html).catch(() => { });
            say(staysAsItWas(e));
            button.disabled = false;
            if (otherButton) otherButton.disabled = false;
        }
    });
    const remount = (nextHtml: string, h: number, before: OtherVersion) => {
        live.off?.();
        live.off = null;
        mountWidget(place(), nextHtml, ctx, live, title, h, spec, before);
    };
    footer.append(status);
    if (other) {
        otherButton = textButton(
            other.newer ? i18n.t("Newer version") : i18n.t("Previous version"),
            i18n.t("Both are kept until you leave this page"),
            () => {
                api.keepWidgetBuild(spec, other.html).catch(() => { });
                remount(other.html, other.h, { html, h: initialH, newer: !other.newer });
            },
        );
        footer.append(otherButton);
    }
    footer.append(improve);

    container.replaceChildren(frame, footer);
}

/**
 * The build is not started here without consent. Where none was given — a
 * message re-read from history, a feed card, a second device — the renderer
 * throws `VisualUndrawnError` and the SHELL draws the offer (VisualBlock's
 * undrawn card), exactly as it does for an animation's scene brief. The
 * renderer never mounts its own button card into the stage: it would stay on
 * screen, disabled, above the progress line of the very build it had started,
 * and the shell could not tell it apart from a rendered widget — so a reply
 * that FINISHED would never get to build it.
 */
const renderWidget: VisualRenderer = async (el, code, ctx) => {
    const spec = code.trim();
    validateSpec(spec);
    const title = specTitle(spec);
    const live: { off: (() => void) | null } = { off: null };
    const cleanup = () => { live.off?.(); };
    const mayBuild = !!(ctx.autoBuild || ctx.requested);

    // 1) Cache lookup — never STARTS a build, so history renders are free; it
    // JOINS one already running (a reload, a second device), which is why it
    // reports progress too.
    const cached = await api.compileWidget(spec, { cacheOnly: true }, progressReporter(ctx.onProgress, ctx.onBuildKey), ctx.signal);
    if (cached.html) {
        // A rebuild from the learner's note replaced a build that ran. If the
        // new one does not, the one they had comes back.
        // Left before the new one was tried, the server still has it.
        const before = ranHere.get(spec)?.html || cached.before;
        // Stored again only once a repair was tried and failed: a page that just
        // could not show the new one leaves it for the device that can.
        const goBack = async (why: unknown, over?: string) => {
            if (!before || before === cached.html || isAbort(why)) throw why;
            const { h } = await probeWidget(before, ctx.palette, 'quick', ctx.signal);
            if (over) api.keepWidgetBuild(spec, before, over).catch(() => { });
            mountWidget(el, before, ctx, live, title, h, spec, undefined, staysAsItWas(why));
            return cleanup;
        };
        try {
            // Rebuilt from a note while the page was open: tried as a new build is,
            // and the one it had stays a press away, as after Improve.
            const had = ranHere.get(spec);
            const { h } = await probeWidget(cached.html, ctx.palette, had && had.html !== cached.html ? 'full' : 'quick', ctx.signal);
            mountWidget(el, cached.html, ctx, live, title, h, spec, had && had.html !== cached.html ? { ...had, newer: false } : undefined);
            return cleanup;
        } catch (e) {
            // The cache is written when the build finishes, BEFORE client-side
            // verification — a session that closed between the two can leave a
            // broken build behind. Heal it (with consent for history blocks).
            if (isAbort(e)) throw e;
            const message = e instanceof Error ? e.message : String(e);
            const here = notTheBuilds(e);
            if (here || !mayBuild) {
                const offer = here ? e : new VisualUndrawnError('widget', 'broken', message);
                return goBack(e).catch((err) => { throw isAbort(err) ? err : offer; });
            }
            let healed;
            const made: { html?: string } = {};
            try {
                healed = await compileVerified(spec, ctx, { error: message, previousHtml: cached.html }, made);
            } catch (err) {
                return goBack(err, notTheBuilds(err) ? undefined : made.html);
            }
            mountWidget(el, healed.html, ctx, live, title, healed.h, spec);
            return cleanup;
        }
    }

    // 2) Cache miss: build now (a reply that just finished, or a press) or
    // offer to. The offer names a failed last build of this spec.
    if (!mayBuild) throw new VisualUndrawnError('widget', cached.lastError ? 'failed' : 'consent', cached.lastError || '');
    const { html, h } = await compileVerified(spec, ctx);
    mountWidget(el, html, ctx, live, title, h, spec);
    return cleanup;
};

export default renderWidget;
