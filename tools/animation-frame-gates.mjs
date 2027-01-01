// tools/animation-frame-gates.mjs — an AI-drawn animation fits a phone.
//
// Run:  node tools/animation-frame-gates.mjs
//
// WHY. An animation's stage never lets its smallest label paint under 12px:
// past that it grows wider than the card and the learner swipes sideways inside
// it (renderAnimation.ts). The drawing rules asked for 16-unit text on a frame
// about 600 units wide, and a phone draws the scene about 280-340px wide, so
// 16 units reached the screen at 7-9px and the floor pushed the picture past
// the edge. Measured 1 Nov 2026 in Edge over 40 scenes drawn to those rules:
// 39 had to be swiped on a 390px phone (lesson card), and 82 older cached ones
// pan too. Nothing errors; the picture is simply cut at the right edge.
//
// This gate takes the frame and the smallest type the specialist prompt states
// and runs them through the renderer's stage function. No model, no network, no real database.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), 'animation-frame-gates-'));
process.env.DB_PATH = join(scratch, 'gate.db');
process.env.VAULT_ROOT = join(scratch, 'vault');

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const section = (name) => console.log(`\n${name}`);

// The width the stage is offered, measured in Edge on 1 Jan 2027 (the drawing
// block's own width, i.e. ctx.width): a drawing has no frame or margin of its
// own, so it is the width of the text round it.
// 360px is the narrowest phone width still in common use, and the lesson card
// is the narrower of the two surfaces, so 291 is the width a scene must fit.
const NARROWEST_STAGE = 291;
const PHONE_STAGES = { 'lesson, 360px phone': 291, 'drawer, 360px phone': 328, 'lesson, 390px phone': 321, 'drawer, 390px phone': 358 };
const DESKTOP_STAGES = { 'lesson, 1280px desktop': 587, 'drawer, 1280px desktop': 487 };
// From one edge of the lesson card to the other, for a picture of a place.
const EDGES = { 'lesson, 360px phone': 323, 'lesson, 390px phone': 353, 'lesson, 1280px desktop': 635 };

// ---------------------------------------------------------------------------
section('the frame the drawing model is told to draw in');

const ai = await import(pathToFileURL(join(repoRoot, 'server/ai.js')).href);
const specialist = ai.visualAuthorPrompt('animation', 'Shows: a ball.').system;
// Spaces, commas or both separate a viewBox's numbers; any of them names a frame.
const viewBoxes = (text) => [...text.matchAll(/viewBox="\s*-?[\d.]+[\s,]+-?[\d.]+[\s,]+(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)\s*"/g)]
    .map(m => ({ w: +m[1], h: +m[2] }));
const frames = viewBoxes(specialist);
const widths = [...new Set(frames.map(f => f.w))];
check('the specialist names its frame with a viewBox example', frames.length > 0);
check('every viewBox the specialist shows has the same width (one frame, not a suggestion)',
    widths.length === 1, `widths: ${widths.join(', ')}`);
const W = widths[0];

const minText = /no text below (\d+) units/.exec(specialist);
check('the specialist states one minimum text size', !!minText);
const S = minText ? Number(minText[1]) : NaN;

// ---------------------------------------------------------------------------
section('a scene drawn to those rules needs no sideways swipe on a phone 360px or wider');

let stage = null;
try {
    const outfile = join(scratch, 'animationStage.mjs');
    await esbuild.build({
        entryPoints: [join(repoRoot, 'src/components/visuals/animationStage.ts')],
        bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent',
    });
    stage = await import(pathToFileURL(outfile).href);
} catch { stage = null; }
check('the stage rule is a pure function the gate can run (animationStage.ts)',
    typeof stage?.legibleStageWidth === 'function');
const floorPx = stage?.MIN_LABEL_PX;
check('the floor it protects is still the app\'s 12px', floorPx === 12, String(floorPx));

const widthFor = (frameW, smallest, ctxWidth) => stage
    ? stage.legibleStageWidth(frameW, smallest, ctxWidth)
    : Math.max(ctxWidth, Math.round(frameW * (floorPx / smallest)));
for (const [where, px] of Object.entries(PHONE_STAGES)) {
    const got = widthFor(W, S, px);
    check(`${where}: the stage stays the card's width (${px}px)`, got === px,
        `the stage asks for ${got}px, a ${got - px}px sideways swipe`);
}
const painted = S * NARROWEST_STAGE / W;
check(`the smallest text paints at ${floorPx}px or more on the narrowest phone`,
    painted >= floorPx, `${S} units on a ${W}-unit frame at ${NARROWEST_STAGE}px = ${painted.toFixed(1)}px`);

// The other side: the same phone-sized frame across a wide desktop card would
// paint its labels at 25px and its title at 31px. The stage stops at the
// ceiling there, and the ceiling never undoes the floor anywhere.
const ceilingPx = stage?.MAX_LABEL_PX;
check('the stage has a label ceiling above the floor', Number.isFinite(ceilingPx) && ceilingPx > floorPx, String(ceilingPx));
for (const [where, px] of Object.entries(DESKTOP_STAGES)) {
    const got = widthFor(W, S, px);
    const paintsAt = S * got / W;
    check(`${where}: the smallest text paints between ${floorPx} and ${ceilingPx ?? '(no ceiling)'}px, no wider than the card`,
        got <= px && paintsAt >= floorPx && paintsAt <= ceilingPx + 0.05,
        `stage ${got}px, smallest text ${paintsAt.toFixed(1)}px`);
}
const ceilingFaults = [];
for (const frameW of [300, 360, 600, 900]) {
    for (const smallest of [6, 8, 10, 12, 16, 20, 24, 32]) {
        for (const ctxWidth of [260, 279, 309, 337, 459, 559, 680, 900]) {
            if (!stage) break;
            const available = stage.availableStageWidth(ctxWidth);
            const noCeiling = Math.max(available, Math.min(
                Math.round(frameW * floorPx / smallest), stage.MAX_OVERFLOW_WIDTH, Math.round(available * stage.MAX_PAN)));
            const got = widthFor(frameW, smallest, ctxWidth);
            const pans = noCeiling > available;
            // A panning stage is exactly what it was; any other stage still
            // paints its smallest label at the floor or above.
            const ok = pans ? got === noCeiling : smallest * got / frameW >= floorPx - 0.05;
            if (!ok) ceilingFaults.push(`${frameW}u/${smallest}u at ${ctxWidth}px: ${got} (was ${noCeiling})`);
        }
    }
}
check('the ceiling never narrows a stage below the floor, nor changes one that pans',
    !!stage && ceilingFaults.length === 0, ceilingFaults.slice(0, 4).join('; '));
// Both limits exist for text. A scene that draws none has no label to keep
// readable or to keep from shouting, so it is the card's width everywhere.
const unlabelled = Object.entries({ ...PHONE_STAGES, ...DESKTOP_STAGES })
    .map(([where, px]) => [where, px, stage ? stage.legibleStageWidth(W, null, px) : NaN])
    .filter(([, px, got]) => got !== px);
check('a scene with no text is the card\'s width on every phone and desktop card',
    !!stage && unlabelled.length === 0, unlabelled.map(([where, px, got]) => `${where}: ${got}px, card ${px}px`).join('; '));

section('a wide card shows more picture, not larger words');
for (const [w, h] of [[360, 240], [360, 320]]) for (const ctx of [279, 337, 459, 559, 680, 900]) {
    const s = stage.sceneStage(w, h, S, ctx), paints = S * s.width / w * s.type;
    check(`${w}x${h} at ${ctx}px: ${s.width}px wide, words ${paints.toFixed(1)}px`,
        s.width >= stage.legibleStageWidth(w, S, ctx) && s.width <= Math.max(ctx, stage.legibleStageWidth(w, S, ctx))
        && s.width * h / w <= Math.max(stage.TALL_STAGE + 1, stage.legibleStageWidth(w, S, ctx) * h / w)
        && (ctx < 680 || s.width > stage.legibleStageWidth(w, S, ctx)) && s.type <= 1 && paints >= floorPx && paints <= ceilingPx + 0.05);
}

section('a picture of a place runs to the card\'s edges, where it fits and its words can be read');
for (const [where, px] of Object.entries(EDGES)) {
    check(`${where}: the specialist's own frames reach the edges`, frames.every(f => stage.reachesEdges(f.w, f.h, S, px)),
        frames.map(f => `${f.w}x${f.h}`).join(', '));
}
check('not one that would be taller there than a laptop\'s screen', !stage.reachesEdges(360, 480, S, 635) && stage.reachesEdges(360, 480, S, 353));
check('nor one whose small words need it to scroll sideways', !stage.reachesEdges(900, 600, 10, 353) && stage.reachesEdges(900, 600, 10, 900));
check('nor one that states no frame', !stage.reachesEdges(0, 0, S, 635) && !stage.reachesEdges(NaN, NaN, null, 635));

section('a drawing brings no frame of its own');
{
    check('the specialist asks for no rounded or outlined backdrop', !/<rect[^>]*\brx=/.test(specialist) && /square corners/.test(specialist));
    const outfile = join(scratch, 'palette.mjs');
    await esbuild.build({
        entryPoints: [join(repoRoot, 'src/components/visuals/palette.ts')],
        bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent',
    });
    const { window } = new (require('jsdom').JSDOM)('<!doctype html><body></body>');
    Object.assign(globalThis, { window, document: window.document, getComputedStyle: window.getComputedStyle.bind(window) });
    const { unframe, fillWorld, paperUnder } = await import(pathToFileURL(outfile).href);
    const draw = (inner, viewBox = '0 0 360 240') => {
        document.body.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">${inner}</svg>`;
        return document.querySelector('svg');
    };
    const at = (el, ...names) => names.map(n => el.getAttribute(n)).join(' ');
    const palette = { bg: '#ffffff' };

    let svg = draw('<defs><clipPath id="c"><rect width="360" height="240" rx="10"/></clipPath></defs>'
        + '<rect width="100%" height="100%" rx="10" ry="10" fill="#0b3a5c" stroke="#123456" stroke-width="2"/>'
        + '<rect x="40" y="40" width="80" height="50" rx="6" stroke="#123456"/>'
        + '<rect width="360" height="240" rx="10"><animate attributeName="rx" values="10;0" dur="1s"/></rect>');
    unframe(svg);
    const [clip, back, box, moving] = svg.querySelectorAll('rect');
    check('a saved drawing loses the corners and outline of its backdrop, the clip path\'s too',
        !clip.hasAttribute('rx') && !back.hasAttribute('rx') && !back.hasAttribute('ry') && !back.hasAttribute('stroke') && back.getAttribute('fill') === '#0b3a5c', svg.innerHTML);
    check('…and keeps those of the things in it, and of a backdrop that moves', at(box, 'rx', 'stroke') === '6 #123456' && moving.getAttribute('rx') === '10', svg.innerHTML);

    svg = draw('<defs><pattern id="g" width="20" height="20" patternUnits="userSpaceOnUse"><rect width="100%" height="100%" rx="2" fill="none" stroke="#cbd5e1"/></pattern></defs><rect width="360" height="240" fill="url(#g)"/>');
    unframe(svg);
    check('…and a pattern\'s tile keeps its lines', at(svg.querySelector('pattern rect'), 'rx', 'stroke') === '2 #cbd5e1', svg.innerHTML);

    // Air over water, drawn a few units short of a frame that then grew for a long label.
    svg = draw('<rect x="0" y="0" width="360" height="100" fill="#dcebf5"/><rect x="0" y="100" width="360" height="140" fill="url(#deep)"/><circle r="5" fill="#ff8800"/>', '-6 -4 372 248');
    check('bands from edge to edge are a place', fillWorld(svg, palette));
    const [air, water] = svg.querySelectorAll('rect');
    check('…stretched to the frame, their own border where it was', at(air, 'x', 'y', 'width', 'height') === '-6 -4 372 104' && at(water, 'x', 'y', 'width', 'height') === '-6 100 372 144',
        `${at(air, 'x', 'y', 'width', 'height')} | ${at(water, 'x', 'y', 'width', 'height')}`);
    svg = draw('<rect width="360" height="240" fill="#0b1026"/><rect y="100" width="360" height="140" fill="#123a5c"/><rect x="15" y="12" width="330" height="24" fill="#2563eb"/>'
        + '<g transform="translate(0 40)"><rect width="360" height="20" fill="#2563eb"/></g>', '-6 0 372 240');
    fillWorld(svg, palette);
    const [sky, sea, bar, moved] = svg.querySelectorAll('rect');
    check('…a band over the backdrop is stretched with it, a title\'s bar and a moved group are left as drawn', at(sky, 'x', 'width') === '-6 372' && at(sea, 'x', 'y', 'width') === '-6 100 372'
        && at(bar, 'x', 'y', 'width', 'height') === '15 12 330 24' && !moved.hasAttribute('x') && at(moved, 'width') === '360', svg.innerHTML);
    const world = (inner) => fillWorld(draw(inner), palette);
    check('one backdrop is a place too', world('<rect width="100%" height="100%" fill="#0b1026"/>'));
    check('a backdrop in the page\'s own colour is not', !world('<rect width="360" height="240" fill="#ffffff"/>'));
    check('nor a dim over the whole drawing', !world('<rect width="360" height="240" fill="#000000" opacity="0.3"/>') && !world('<rect width="360" height="240" fill="rgba(0,0,0,0.3)"/>'));
    check('nor a strip of ground, nor two bands with the page between them', !world('<rect y="180" width="360" height="60" fill="#886633"/>')
        && !world('<rect width="360" height="60" fill="#dcebf5"/><rect y="180" width="360" height="60" fill="#886633"/>'));
    check('nor a drawing with no backdrop', !world('<circle r="20" fill="#ff8800"/>'));

    document.body.innerHTML = '<div style="background-color: rgb(30, 41, 59)"><div style="background-color: rgba(255, 255, 255, 0.5)"><p id="in"></p></div></div><p id="out"></p>';
    check('the paper under a drawing is the surfaces it stands on, laid over each other', paperUnder(document.getElementById('in')) === '#8f949d', String(paperUnder(document.getElementById('in'))));
    check('…and none where none is painted', paperUnder(document.getElementById('out')) === null);
}
// The scratch database is still open (ai.js opened it on import).
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* temp dir, best effort */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
