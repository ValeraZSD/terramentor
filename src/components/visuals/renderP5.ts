import type { VisualRenderer } from './registry';
import { p5ThemePrelude } from './sandboxTheme';
import { SANDBOX_LOCKDOWN_JS, leavesTheFrame } from './sandboxLockdown';
import { resolveVisualSpec } from './resolveBrief';
import { showInSandbox } from './sandboxFrame';
// p5 itself, as text, written into each sketch document (see `buildSketchDoc`).
// Bundled by Vite: local-first, never a CDN fetch.
import p5Source from 'p5/lib/p5.min.js?raw';
import i18n from '../../i18n';
import { reportFrameActivity } from '../../utils/frameActivity';
import { motionReduced } from '../../utils/accessibility';

// Tier B of the animation system: the model emits a p5.js
// sketch (global-mode setup()/draw()) in a ```p5 fence and it runs live in a
// sandboxed iframe (allow-scripts only, opaque origin — no app cookies, no DOM,
// no storage). Renderer-in-the-loop: before showing anything we execute the
// sketch in a hidden probe iframe and wait for a first frame; a syntax error or
// a sketch that never creates a canvas throws, which feeds the shell's
// AI-repair loop with the real runtime error instead of silently showing a
// broken sandbox.

/**
 * The sketch runs in an opaque-origin sandbox (`allow-scripts`, no
 * `allow-same-origin`), so it cannot reach this page — but until this existed it
 * could still reach the NETWORK, and the widget path next door already injected
 * a CSP for exactly that reason. A model-authored sketch that beacons out breaks
 * the one claim SECURITY.md invites you to verify with a packet capture, and
 * would do it from inside the feature that renders "educational animations".
 *
 * Scripts are inline only, p5 included: the sketch is inline JavaScript this
 * document exists to execute, and p5 is written into the document beside it
 * rather than loaded from an address. An address would need this app's origin
 * in the policy, and WebKit does not match `'self'` from a sandboxed document,
 * whose origin is opaque. What closes the hole is `default-src 'none'`, which
 * covers connect-src: no fetch, XHR or WebSocket, no remote images, no frames,
 * whatever the sketch asks for. The frame's own response policy says the same
 * (server/sandboxFrame.js); this one is the sketch's, on top of it.
 */
const sketchCsp = () =>
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; ` +
    `script-src 'unsafe-inline'; style-src 'unsafe-inline'; ` +
    `img-src data: blob:; media-src data: blob:; font-src data:;">`;

// p5 inside a <script> element. The minified build holds no `</script` (which
// would end the element early) and no `<!--` (which changes how the rest is
// parsed); tools/script-src-gates.mjs checks the file for both, and the escape
// keeps a future build safe if one ever does.
const P5_INLINE = p5Source.replace(/<\/script/gi, '<\\/script');

const PROBE_TIMEOUT_MS = 6000;
const MAX_HEIGHT = 560;

/**
 * The sketch's clock while the host holds it still, inlined into the sketch's
 * bootstrap, which calls hold() and resume(). Time runs on through noLoop():
 * p5's frame clock (deltaTime) reads the requestAnimationFrame timestamp,
 * millis() reads performance.now(), and a sketch may read performance.now()
 * or Date.now() itself. Each of them leaves out the time held, and while held
 * stands on the instant it was held at (one read of the real clock, never a
 * difference of two, which could step it back), so a sketch
 * that moves by any of them goes on from the frame shown under Play
 * instead of leaping by the wait. A calendar read (new Date(), hour()) keeps
 * the real time of day. Held, it stops on the frame shown: p5 1.x's noLoop()
 * only clears its loop flag, and the frame it has already asked the browser
 * for would still draw once, so hold() takes that request back. And a sketch
 * held from the start is held by its first frame itself (p5's 'post' hook,
 * registered before p5 makes the sketch), not some frames later when the
 * bootstrap first finds its canvas. Play restarts only a loop the hold
 * stopped: a sketch that called noLoop() itself (a still picture, drawn once)
 * stays still. The bootstrap's own timing (the study clock's once a second)
 * reads `realDateNow`, the real clock. tools/still-first-gates.mjs runs this
 * text as is, in a page without p5 and in the real p5.
 */
export const HELD_CLOCK_JS = `
    var heldAt = 0, heldFor = 0, heldWall = 0, wallHeldFor = 0, loopStopped = false;
    var realNow = performance.now.bind(performance);
    var realDateNow = Date.now.bind(Date);
    var realFrame = window.requestAnimationFrame && window.requestAnimationFrame.bind(window);
    function sketchTime(t) { return heldAt ? heldAt - heldFor : t - heldFor; }
    performance.now = function () { return sketchTime(realNow()); };
    Date.now = function () { return heldAt ? heldWall : realDateNow() - wallHeldFor; };
    if (realFrame) window.requestAnimationFrame = function (cb) { return realFrame(function (t) { cb(sketchTime(t)); }); };
    function hold() {
        if (!heldAt) {
            heldAt = realNow(); heldWall = realDateNow() - wallHeldFor;
            loopStopped = typeof window.isLooping !== 'function' || window.isLooping();
        }
        window.noLoop();
        var inst = window.p5 && window.p5.instance;
        if (inst && inst._requestAnimId && window.cancelAnimationFrame) window.cancelAnimationFrame(inst._requestAnimId);
    }
    function holdAtFirstFrame(shouldHold) {
        var P = window.p5;
        if (!P || !P.prototype || typeof P.prototype.registerMethod !== 'function') return;
        P.prototype.registerMethod('post', function () { if (shouldHold()) hold(); });
    }
    function resume() {
        var wasHeld = !!heldAt;
        if (heldAt) { heldFor += realNow() - heldAt; wallHeldFor = realDateNow() - heldWall; }
        heldAt = 0;
        if (!wasHeld || loopStopped) window.loop();
        loopStopped = false;
    }`;

/**
 * When a press pauses the sketch, inlined into the bootstrap beside
 * HELD_CLOCK_JS (and after PAUSABLE; send() is the bootstrap's): a running
 * sketch, for a host that shows it paused (VisualBlock's Play). Not one held
 * already (hold() is a noLoop()), not one that stopped itself (a noLoop() at
 * its end stays), never one that answers the mouse or a touch itself (the
 * press is the sketch's then: a mousePressed() of its own, or one on its
 * canvas, createCanvas(w, h).mousePressed(fn)), and never a press on one of
 * its own controls (createSlider(), createButton() and the rest are pressed,
 * not the picture, and so is an element it gave a press of its own).
 * A key on the host's stage asks by the same rule, with no target.
 * p5 1.x keeps an element's handlers in its _events, by DOM event name, and
 * the sketch's canvas and elements on p5.instance. tools/still-first-gates.mjs
 * runs this text as is, against the real p5.
 */
export const CLICK_PAUSE_JS = `
    var PRESSES = ['mousedown', 'mouseup', 'click', 'dblclick', 'wheel', 'touchstart', 'touchmove', 'touchend'];
    function answersPresses(el) {
        var on = el && el._events;
        if (!on) return false;
        for (var i = 0; i < PRESSES.length; i++) if (on[PRESSES[i]]) return true;
        return false;
    }
    function sketch() {
        return window.p5 && window.p5.instance;
    }
    function ownsTheMouse() {
        var own = ['mousePressed', 'mouseReleased', 'mouseClicked', 'doubleClicked', 'mouseDragged', 'mouseWheel', 'touchStarted', 'touchMoved', 'touchEnded'];
        for (var i = 0; i < own.length; i++) if (typeof window[own[i]] === 'function') return true;
        var s = sketch();
        return answersPresses(s && s._renderer);
    }
    function onAControl(t) {
        if (!t) return false;
        if (t.closest && t.closest('a, button, input, select, textarea, label, summary, [contenteditable], [tabindex]')) return true;
        var s = sketch(), els = (s && s._elements) || [];
        for (var i = 0; i < els.length; i++) {
            var el = els[i];
            if (el && el.elt && el.elt.contains && answersPresses(el) && el.elt.contains(t)) return true;
        }
        return false;
    }
    function pressPauses(target) {
        return typeof window.isLooping === 'function' && window.isLooping() && !ownsTheMouse() && !onAControl(target);
    }
    function pauseHere(target) {
        if (!PAUSABLE || !pressPauses(target)) return;
        hold();
        send('paused');
    }
    function showCursor(target) {
        var c = PAUSABLE && pressPauses(target) ? 'pointer' : '';
        if (document.documentElement.style.cursor !== c) document.documentElement.style.cursor = c;
    }`;

// Helper library injected ahead of every sketch (documented for the model in
// VISUALS_GUIDE, server/ai.js). Arrowhead trig and label layout are exactly
// what a small local model hallucinates (rotated-90° heads, labels positioned
// from moving quantities), so the model composes these instead of writing its
// own. Plain function declarations: a sketch that redefines one simply wins
// (its script tag runs later), and a top-level let/const of the same name in
// the sketch legally shadows the global, so existing sketches keep working.
// vec() is the "direction, not magnitude" primitive — it normalizes internally
// so a physical magnitude can never leak into pixel space.
const HELPER_PRELUDE = `
function arrow(x1, y1, x2, y2) { line(x1, y1, x2, y2); var a = atan2(y2 - y1, x2 - x1); push(); translate(x2, y2); rotate(a); line(0, 0, -10, -4); line(0, 0, -10, 4); pop(); }
function vec(x, y, dx, dy, len) { var m = Math.sqrt(dx * dx + dy * dy); if (m > 1e-9) arrow(x, y, x + (dx / m) * len, y + (dy / m) * len); }
function legend(entries) {
    push();
    textAlign(LEFT, CENTER); textSize(12);
    for (var i = 0; i < entries.length; i++) {
        var ly = 20 + i * 18;
        stroke(entries[i][1], entries[i][2], entries[i][3]); strokeWeight(3); line(14, ly, 34, ly);
        noStroke(); fill(226, 232, 240); text(entries[i][0], 40, ly);
    }
    pop();
}`;

/**
 * Self-contained sandbox document: p5 + bootstrap + sketch. The bootstrap
 * reports 'ok' (with canvas size) or 'error' to the parent, tagged with a
 * per-render token; on later per-frame errors it stops the loop and shows the
 * message inside the iframe. Honors prefers-reduced-motion by starting stopped
 * behind an explicit Play overlay.
 *
 * `still`: the host holds this sketch under its own Play button (the shell's
 * ui/PlayOverlay, VisualBlock): it stops after its first frame and runs when the host
 * posts `play`, and its own reduced-motion overlay is left out, since the
 * button is that overlay. `moving`: the host says the reader already asked for
 * it to run (`ctx.still === false`), so reduced motion does not stop it again
 * when it is drawn anew (a resize, a theme change). `pausable`: the host
 * shows it paused under that Play (`ctx.onPaused`), so a click in the running
 * sketch holds it and says `paused` (CLICK_PAUSE_JS).
 */
export function buildSketchDoc(sketch: string, token: string, validate: boolean, themeJs: string, { still = false, moving = false, pausable = false }: { still?: boolean; moving?: boolean; pausable?: boolean } = {}): string {
    const stopForMotion = !still && !moving && motionReduced();
    // Blank-canvas guard (probe only): a draw() with off-screen coordinates or
    // no real drawing runs fine but renders nothing. After the manual first
    // frame, sample the pixels — if every pixel is identical the sketch painted
    // nothing on-canvas, which is a silent logic bug (bad coords / origin
    // translated off-screen / draw() that never renders), not a thrown error.
    // Feed it to the repair loop instead of showing an empty box. Runs only in
    // the hidden probe, never the visible iframe, so a rAF-driven sketch whose
    // very first frame is legitimately sparse is never falsely failed on replay.
    const blankCheck = validate ? `
                try {
                    var g2d = c.getContext && c.getContext('2d');
                    if (g2d) {
                        var px = g2d.getImageData(0, 0, c.width, c.height).data;
                        var r0 = px[0], g0 = px[1], b0 = px[2], a0 = px[3], varied = false;
                        for (var i = 16; i < px.length; i += 16) {
                            if (px[i] !== r0 || px[i + 1] !== g0 || px[i + 2] !== b0 || px[i + 3] !== a0) { varied = true; break; }
                        }
                        if (!varied) { fail('the sketch drew nothing visible on-canvas — check that shapes are inside (0,0)-(width,height), that draw() actually renders each frame, and that translate() has not pushed the origin off-screen.'); return; }
                    }
                } catch (e) {}` : '';
    // Geometry guard (probe only): the semantic sibling of validateVega — a
    // sketch that scales a vector by a physical magnitude (v²/r → 400 px)
    // "runs fine" and even paints pixels, so neither the error hook nor the
    // blank check sees it. Wrap the coordinate-taking p5 primitives just
    // before the manual first frame, map each point through the live canvas
    // transform (so translate()/scale() are honored), and fail with a
    // repair-loop-ready message on NaN or far-out-of-bounds geometry. The
    // margin is deliberately generous (50% of the canvas per side): shapes
    // easing in from just off-screen are legitimate; a 400 px vector is not.
    // No unwrap needed — the probe iframe is discarded after the verdict.
    const geomGuard = validate ? `
                try {
                    var GW = c.width, GH = c.height, gmx = GW * 0.5, gmy = GH * 0.5;
                    window.__geomBad = null;
                    // Map each primitive to the EXTREME points of its footprint —
                    // not just its centre. A size-bearing shape (ellipse/circle/
                    // rect/arc) is checked at the corners of its bounding box, so
                    // an on-screen centre with a giant width/height (a 970px
                    // ellipse, say) is caught.
                    var geomPts = function (name, a) {
                        switch (name) {
                            case 'line': return [a[0], a[1], a[2], a[3]];
                            case 'point': return [a[0], a[1]];
                            case 'text': return [a[1], a[2]];
                            case 'triangle': return [a[0], a[1], a[2], a[3], a[4], a[5]];
                            case 'quad': return [a[0], a[1], a[2], a[3], a[4], a[5], a[6], a[7]];
                            case 'rect': { var rw = +a[2] || 0, rh = (a[3] != null ? +a[3] : rw); return [+a[0], +a[1], +a[0] + rw, +a[1] + rh]; }
                            case 'circle': { var d = +a[2] || 0; return [+a[0] - d / 2, +a[1] - d / 2, +a[0] + d / 2, +a[1] + d / 2]; }
                            case 'ellipse': case 'arc': { var ew = +a[2] || 0, eh = (a[3] != null ? +a[3] : ew); return [+a[0] - ew / 2, +a[1] - eh / 2, +a[0] + ew / 2, +a[1] + eh / 2]; }
                            default: return [];
                        }
                    };
                    var geomChk = function (name, a) {
                        if (window.__geomBad) return;
                        var pts = geomPts(name, a), t;
                        if (!pts.length) return;
                        try { t = window.drawingContext.getTransform(); } catch (e) { return; }
                        for (var i = 0; i + 1 < pts.length; i += 2) {
                            var gx = Number(pts[i]), gy = Number(pts[i + 1]);
                            if (!isFinite(gx) || !isFinite(gy)) continue; // missing optional arg, not a bug
                            var dx = t.a * gx + t.c * gy + t.e, dy = t.b * gx + t.d * gy + t.f;
                            if (!isFinite(dx) || !isFinite(dy)) {
                                window.__geomBad = name + '() was called with a non-finite coordinate (NaN/Infinity) — check for division by zero and un-initialised variables.';
                                return;
                            }
                            if (dx < -gmx || dx > GW + gmx || dy < -gmy || dy > GH + gmy) {
                                window.__geomBad = name + '() reached (' + Math.round(gx) + ', ' + Math.round(gy) + '), far outside the ' + window.width + 'x' + window.height + ' canvas — keep the WHOLE shape on-canvas (its width/height too, not just its centre); size shapes in fixed pixels, and draw vectors as a unit direction times a fixed length like vec(x, y, dx, dy, 50), NEVER scaled by a physical magnitude.';
                                return;
                            }
                        }
                    };
                    ['line', 'ellipse', 'circle', 'rect', 'point', 'triangle', 'quad', 'arc', 'text'].forEach(function (name) {
                        var orig = window[name];
                        if (typeof orig !== 'function') return;
                        window[name] = function () {
                            geomChk(name, arguments);
                            return orig.apply(this, arguments);
                        };
                    });
                } catch (e) {}` : '';
    const geomVerdict = validate ? `
                if (window.__geomBad) { fail(window.__geomBad); return; }` : '';
    // The first frame, at the poll below. The probe draws one by hand, once
    // the geometry guard has wrapped the primitives, to check it (the wrapper
    // below reports an error). The visible frame draws only if p5 has drawn
    // nothing yet, and through p5 (redraw counts the frame and runs the post
    // hook, so a sketch held for Play stops on it): p5's first frame waits
    // for the browser's first animation frame, which a frame out of sight may
    // not get for a long while, and a held sketch must not move on by one.
    const firstFrame = validate ? `
                try { if (typeof window.draw === 'function') window.draw(); } catch (e) {}` : `
                try { if (window.frameCount === 0 && typeof window.redraw === 'function') window.redraw(); } catch (e) {}`;
    const bootstrap = `
(function () {
    var TOKEN = ${JSON.stringify(token)};
    var STILL = ${still ? 'true' : 'false'};
    var PAUSABLE = ${pausable ? 'true' : 'false'};
    // The host's Play may land before the first frame does: then it never stops.
    var playAsked = false;
    var reported = false;
    // Held, the sketch's time stands still (HELD_CLOCK_JS).
${HELD_CLOCK_JS}
${CLICK_PAUSE_JS}
    function send(type, extra) {
        try { parent.postMessage(Object.assign({ __p5: TOKEN, type: type }, extra || {}), '*'); } catch (e) {}
    }
    // A click in the running sketch pauses it under the host's Play, which
    // runs it on from there (the same play message as the first one). A real
    // press only: the sketch's own code clicking its controls is not one.
    // Where a press pauses, the pointer says so.
    if (PAUSABLE) {
        document.addEventListener('click', function (e) { if (e.isTrusted) pauseHere(e.target); });
        document.addEventListener('pointermove', function (e) { showCursor(e.target); });
    }
    // Held for the host's Play from its very first frame, unless Play came first.
    if (STILL) holdAtFirstFrame(function () { return !playAsked; });
    function overlay(text, isError) {
        var d = document.createElement('div');
        d.style.cssText = 'position:fixed;inset:0;display:flex;align-items:center;justify-content:center;text-align:center;padding:16px;font:12px monospace;background:rgba(15,23,42,.82);color:' + (isError ? '#fca5a5' : '#e2e8f0') + ';cursor:' + (isError ? 'default' : 'pointer') + ';';
        d.textContent = text;
        document.body.appendChild(d);
        return d;
    }
    function fail(msg) {
        if (window.noLoop) try { window.noLoop(); } catch (e) {}
        if (!reported) { reported = true; send('error', { message: String(msg) }); }
        if (!document.querySelector('[data-p5-err]')) overlay('Sketch error: ' + String(msg), true).setAttribute('data-p5-err', '1');
    }
    // A sketch that does not parse is reported here, as its frame reads it, and
    // worded as the repair loop has always had it: "JavaScript <message>".
    // Chrome prefixes a parse error met while the document is written; the
    // prefix says nothing about the sketch.
    window.onerror = function (msg, src, line, col, err) {
        fail(err && err.name === 'SyntaxError'
            ? 'JavaScript ' + String(err.message).replace(/^Failed to execute 'write' on 'Document': /, '')
            : msg);
        return true;
    };
    window.__p5fail = fail;
    // A sketch is its own document, so the host's study clock never sees it
    // being played with: say so, at most once a second.
    var lastActive = 0;
    function active() {
        var n = realDateNow();
        if (n - lastActive < 1000) return;
        lastActive = n;
        send('active');
    }
    ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'].forEach(function (t) {
        window.addEventListener(t, active, { capture: true, passive: true });
    });
    // The FOUR things the host may ask a running sketch to do, each of them a
    // doorbell: react (nudge), draw itself as switched off (mute), run (play,
    // for a sketch held still under the host's Play button), and pause (a key
    // on the host's stage, by the click's own rule; it answers paused as a
    // click does). A sketch that defines the function gets it called; every
    // other sketch ignores the first two, nothing else comes back, and nothing
    // else is accepted.
    //
    // (No backticks in here: this whole bootstrap is a template literal, and
    // one in a comment ends the string — it cost a round.)
    //
    // The settings gallery uses nudge to disturb a flock without restarting the
    // sandbox: a restart is a second of blank card while p5 boots, which is not
    // feedback for pressing a switch. It uses mute because a sketch cannot be
    // greyed from outside: a CSS filter on the frame takes the BACKDROP with
    // it, and the frame must paint one (an iframe never composites over its
    // parent — measured: even a plain transparent one paints white), so the
    // grey rectangle that produces reads as the card's paper changing colour.
    window.addEventListener('message', function (e) {
        if (!e.data || e.data.__p5 !== TOKEN) return;
        try {
            if (e.data.type === 'nudge' && typeof window.nudge === 'function') window.nudge();
            else if (e.data.type === 'mute' && typeof window.setMuted === 'function') window.setMuted(!!e.data.on);
            else if (e.data.type === 'pause') pauseHere();
            else if (e.data.type === 'play') {
                // Heard once per load, then only to run a held sketch on: the
                // host sends a Play again when the sketch says it is up (in
                // case the first came before it was), and that one must not
                // undo a noLoop() the sketch has since made itself. Marked as
                // sent again, it is heard only if the first was not: it must
                // not undo a pause asked since the first either.
                if (playAsked && (e.data.again || !heldAt)) return;
                playAsked = true;
                var tap = document.querySelector('[data-p5-play]');
                if (tap) tap.remove();
                if (window.loop) { resume(); showCursor(); }
            }
        } catch (err) { fail(err && err.message ? err.message : err); }
    });
    // p5 1.x runs setup() through a promise (async-setup support), so a throw
    // inside setup surfaces as a rejection, not window.onerror.
    window.addEventListener('unhandledrejection', function (e) {
        fail(e.reason && e.reason.message ? e.reason.message : e.reason);
        e.preventDefault();
    });
    window.addEventListener('load', function () {
        if (typeof window.setup !== 'function' && typeof window.draw !== 'function') {
            if (!reported) { reported = true; send('error', { message: 'the sketch must define setup() and draw() in p5 global mode.' }); }
            return;
        }
        var waited = 0;
        var poll = setInterval(function () {
            var c = document.querySelector('canvas');
            if (c) {
                clearInterval(poll);
                // The first frame (firstFrame above): checked in the probe,
                // painted in the visible frame if p5 has not yet.
${geomGuard}${firstFrame}${geomVerdict}${blankCheck}
                // Held for the host's Play: this frame is the still picture.
                if (STILL && !playAsked && window.noLoop) hold();
                showCursor();
                // Grace window: a setup() that throws right after createCanvas()
                // must report the error, not a premature ok.
                setTimeout(function () {
                    if (reported) return;
                    reported = true;
                    var r = c.getBoundingClientRect();
                    send('ok', { w: Math.round(r.width), h: Math.round(r.height) });
                    if (${stopForMotion ? 'true' : 'false'} && window.noLoop) {
                        hold();
                        var p = overlay('▶ tap to play', false);
                        p.setAttribute('data-p5-play', '1');
                        p.addEventListener('click', function () { p.remove(); resume(); });
                    }
                }, 250);
            } else if ((waited += 50) >= 3000) {
                clearInterval(poll);
                if (!reported) { reported = true; send('error', { message: 'the sketch never created a canvas — setup() must call createCanvas(width, height).' }); }
            }
        }, 50);
    });
})();`;
    // A literal </script> inside the sketch would terminate its script tag early.
    const safeSketch = sketch.replace(/<\/script/gi, '<\\/script');
    // p5 listens for device motion whenever `DeviceOrientationEvent` exists, and
    // this sandbox's permissions policy forbids the sensor, so every sketch would
    // print two policy violations (eight per Settings tab). No sketch here can
    // read the sensor anyway, so the two constructors are removed before p5 loads.
    // WebRTC goes first of all (sandboxLockdown.ts): no CSP covers it.
    return `<!doctype html><html><head><meta charset="utf-8">
${sketchCsp()}
<script>${SANDBOX_LOCKDOWN_JS}<\/script>
<style>html,body{margin:0;padding:0;overflow:hidden;background:transparent;display:flex;justify-content:center}canvas{display:block;max-width:100%;height:auto!important}</style>
<script>delete window.DeviceOrientationEvent;delete window.DeviceMotionEvent;<\/script>
<script>${P5_INLINE}<\/script>
<script>${bootstrap}<\/script>
</head><body>
<script>${themeJs}<\/script>
<script>${HELPER_PRELUDE}<\/script>
<script>
${safeSketch}
<\/script>
<script>
// The sketch is a script of its own, so a parse error in it is about it alone.
// p5's loop catches user-code errors for its friendly-error system, which the
// min build strips — so draw() errors vanish silently. Wrap setup/draw before
// p5 captures them at init (on window load) to surface errors ourselves.
;(function () {
    ['setup', 'draw'].forEach(function (name) {
        var fn = window[name];
        if (typeof fn !== 'function') return;
        window[name] = function () {
            try { return fn.apply(this, arguments); }
            catch (e) { window.__p5fail(e && e.message ? e.message : e); throw e; }
        };
    });
})();
<\/script>
</body></html>`;
}

type SandboxMessage = { __p5?: string; type?: string; message?: string; w?: number; h?: number };

/** Run the doc in a hidden probe iframe until it reports ok/error or times out. */
function probeSketch(doc: string, token: string): Promise<{ w: number; h: number }> {
    return new Promise((resolve, reject) => {
        const probe = document.createElement('iframe');
        probe.setAttribute('sandbox', 'allow-scripts');
        probe.style.cssText = 'position:fixed;left:-10000px;top:0;width:640px;height:480px;visibility:hidden;';
        const finish = (fn: () => void) => {
            window.removeEventListener('message', onMessage);
            stopShowing();
            clearTimeout(timer);
            probe.remove();
            fn();
        };
        const onMessage = (e: MessageEvent<SandboxMessage>) => {
            if (!e.data || e.data.__p5 !== token || e.source !== probe.contentWindow) return;
            if (e.data.type === 'ok') finish(() => resolve({ w: e.data.w || 600, h: e.data.h || 340 }));
            else finish(() => reject(new Error(e.data.message || 'the sketch failed to run.')));
        };
        const timer = setTimeout(
            () => finish(() => reject(new Error('the sketch did not start within 6s — keep setup()/draw() small and loop-free outside draw().'))),
            PROBE_TIMEOUT_MS,
        );
        window.addEventListener('message', onMessage);
        const stopShowing = showInSandbox(probe, doc);
        document.body.appendChild(probe);
    });
}

const renderP5: VisualRenderer = async (el, code, ctx) => {
    // The fence may hold a finished sketch or a plain-words SCENE BRIEF the
    // specialist pass writes (resolveBrief.ts). Decided by looking at it, so
    // every sketch already in the library still runs directly and for free.
    const sketch = (await resolveVisualSpec('p5', code, ctx)).trim();
    if (!sketch) throw new Error('empty sketch.');
    if (sketch !== code.trim()) ctx.onResolved?.(sketch);

    // A sketch that does not parse is reported by its own frame, worded
    // "JavaScript <message>" for the repair loop (see `window.onerror` in the
    // bootstrap). The page cannot parse it itself: its `script-src 'self'`
    // turns away code built from a string.

    // A sketch that tries to leave its frame is refused before it runs, and
    // the reason goes to the repair loop like any other fault. The frame
    // could not leave anyway (the app's frame-src, sandboxLockdown.ts); this
    // keeps such a sketch from being shown at all.
    const leaving = leavesTheFrame(sketch);
    if (leaving) throw new Error(`the sketch contains ${leaving}.`);

    // Missing-clear gate: a draw() that never calls background()/clear() paints
    // each frame on top of the last, smearing the animation to a solid block
    // within a second — a silent bug the execution probe can't see. The guide
    // requires background() as draw()'s first line; educational sketches are
    // never intentional-accumulation, so flag its total absence for the repair
    // loop (a false positive just gets a harmless per-frame clear added).
    if (!/\b(background|clear)\s*\(/.test(sketch)) {
        throw new Error('draw() never clears the canvas — call background(r, g, b) as the FIRST line of draw() so frames do not smear on top of each other.');
    }

    const token = Math.random().toString(36).slice(2);
    const themeJs = p5ThemePrelude(ctx.palette);
    const probeDoc = buildSketchDoc(sketch, token, true, themeJs);

    // Renderer-in-the-loop: validate by execution before anything is shown.
    const size = await probeSketch(probeDoc, token);

    // The display iframe only loads once the shell swaps it into the live DOM;
    // it re-reports its real canvas size then, and we keep listening to fit it.
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.title = i18n.t("Interactive p5.js animation");
    // Painted with the paper the sketch is about to paint itself with: an
    // iframe whose document has not parsed yet is a WHITE rectangle, whatever
    // its document's `background: transparent` will say a moment later. On a dark
    // theme that is a white flash for as long as the sandbox takes to boot p5,
    // which is most of a second — and re-rendering is not rare (a theme change,
    // and the settings gallery restarts the sketch every time the kind is
    // switched on, where the flash was the loudest thing in the card).
    frame.style.cssText = `display:block;border:0;margin:0 auto;width:100%;background:${ctx.palette.bg};`;
    // The token the sandbox answers to, where a host can find it: the only way
    // to reach a running sketch from outside this closure (see the `nudge`
    // listener above, and settings/sampleReveal.ts `nudgeSketch`).
    frame.dataset.p5Token = token;
    // ctx.width is already the stage's *content* width (the shell subtracts its
    // padding and borders), so no extra inset here — that only re-shrank an
    // already-small sketch on a phone.
    frame.style.maxWidth = `${Math.min(Math.max(size.w, 280), Math.max(ctx.width, 280))}px`;
    frame.style.height = `${Math.min(size.h, MAX_HEIGHT)}px`;
    // Display doc skips the blank-canvas probe: rAF drives it live, and probing
    // already proved the first frame renders — no need to re-judge on replay.
    // Held for the shell's Play (`ctx.still`), it stops on its first frame.
    const held = !!ctx.still;
    const stopShowing = showInSandbox(frame, buildSketchDoc(sketch, token, false, themeJs, { still: held, moving: ctx.still === false, pausable: !!ctx.onPaused }));

    // The shell's Play. Pressed before the sandbox has booted, the message
    // finds no listener, so it is sent again when the sketch says it is up.
    let played = false;
    const askPlay = (again: boolean) => frame.contentWindow?.postMessage({ __p5: token, type: 'play', again }, '*');
    const play = () => {
        played = true;
        frame.inert = false;
        askPlay(false);
    };
    // Under the Play button a sketch's own controls (a slider, a button) are out of
    // reach until the Play that covers them: not by Tab, and not by a screen
    // reader's own reading either (a tabindex alone keeps only Tab out).
    if (held) frame.inert = true;

    const onMessage = (e: MessageEvent<SandboxMessage>) => {
        if (!e.data || e.data.__p5 !== token || e.source !== frame.contentWindow) return;
        // The learner is using the sketch: the study clock hears it from here,
        // after the checks above, and from nowhere else.
        if (e.data.type === 'active') reportFrameActivity();
        if (e.data.type === 'ok' && e.data.h) frame.style.height = `${Math.min(e.data.h, MAX_HEIGHT)}px`;
        // Up while the shell shows it held or paused (up again, too: moving a
        // frame reloads it, sandboxFrame.ts): it holds as well, rather than
        // run under the Play. Otherwise a Play that came first is sent again,
        // marked so: a sketch that heard the first keeps a pause asked since
        // (a key on the stage while this word was on its way).
        if (e.data.type === 'ok') {
            if (frame.inert) frame.contentWindow?.postMessage({ __p5: token, type: 'pause' }, '*');
            else if (played) askPlay(true);
        }
        // Paused by a click in it, or a key on the stage: out of reach under
        // the shell's Play again, which runs it on from the frame it stopped
        // on. Once: a second word while it waits there changes nothing.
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

/**
 * Listen to a shown frame's messages, and let go when it has left the page.
 * A shell lets go of a render before the one replacing it is shown: a resize
 * or a theme change draws the new picture off screen and swaps it in when it
 * is ready, so for that time the old sketch is still on screen, still
 * running, and can still be clicked. Its pause must reach the shell then (or
 * no Play appears, and the redraw arrives running), so the returned release
 * only marks a frame still on the page as retired; the listener goes at the
 * first message after the frame has left it, or at the next look, once a
 * second, after it left (a source changed to a brief nobody has drawn mounts
 * no frame, so no message need ever come), or at once if it has already left.
 */
export function listenWhileShown(frame: HTMLIFrameElement, onMessage: (e: MessageEvent<SandboxMessage>) => void): () => void {
    let retired = false;
    let looking: ReturnType<typeof setInterval> | null = null;
    const stop = () => {
        window.removeEventListener('message', listener);
        if (looking) clearInterval(looking);
        looking = null;
    };
    const listener = (e: MessageEvent<SandboxMessage>) => {
        if (retired && !frame.isConnected) {
            stop();
            return;
        }
        onMessage(e);
    };
    window.addEventListener('message', listener);
    return () => {
        if (!frame.isConnected) {
            stop();
            return;
        }
        retired = true;
        looking ??= setInterval(() => { if (!frame.isConnected) stop(); }, 1000);
    };
}

export default renderP5;
