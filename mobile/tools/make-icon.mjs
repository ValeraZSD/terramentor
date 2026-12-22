// The phone app's icons, written from the app's one drawing (server/iconArt.js).
//
//   node mobile/tools/make-icon.mjs [--art server/iconArt.js] [--out <res folder>] [--page start-mark.svg] [--store store-512.png]
//
// Run it again when the art changes. Nothing here holds path data: `markArt()`
// draws the mark as SVG and `toVector()` rewrites that SVG as a vector drawable.
//
// Sizes, from Android's own pages (read 2026-12-22):
//   launcher layers 108x108dp, logo at least 48x48 and at most 66x66dp, never clipped inside 66x66
//     developer.android.com/develop/ui/views/launch/icon_design_adaptive
//   splash icon with no icon background 288x288dp, inside a circle 192dp across
//     developer.android.com/develop/ui/views/launch/splash-screen
//   notification icon 24x24dp, optical square 22x22dp, entirely white
//     android.googlesource.com, frameworks/base 0f44b94, docs/html/design/style/iconography.jd
//   store icon 512x512 32-bit PNG, full square, no rounding, no shadow, at most 1024KB
//     developer.android.com/distribute/google-play/resources/icon-design-specifications

import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const arg = (name, fallback) => {
    const i = process.argv.indexOf(`--${name}`);
    if (i < 0) return fallback;
    if (!process.argv[i + 1]) throw new Error(`--${name} needs a path`);
    return resolve(process.argv[i + 1]);
};
const artFile = arg('art', resolve(here, '../../server/iconArt.js'));
const out = arg('out', resolve(here, '../android/app/src/main/res'));
const page = arg('page', resolve(here, '../../public/icons/start-mark.svg'));
const store = arg('store', null);

const art = await import(pathToFileURL(artFile).href);

// ---- the three cuts -------------------------------------------------------

/** `weight` is the line as a share of the mark's width; `drop` is how far the
 * mark sits below the canvas centre, as the same share. The pages reach the
 * globe's top corners and nothing reaches the bottom ones, so the shape's
 * centre of mass is 3% above its box's centre: centred by its box it looks high,
 * and its page tips are the first thing a round mask cuts.
 *
 * The launcher keeps the line of the art's own `maskable` icon (1.8 on 30), the
 * splash that of the plain mark (2.2 on 46). The notification icon has no grid,
 * which is mud at 24dp, and a line of exactly 2dp on whole pixels. */
const LAUNCHER = { weight: 1.8 / 30, drop: 0.03, grid: true };
const SPLASH = { weight: 2.2 / 46, drop: 0.03, grid: true };
const NOTIFICATION = { weight: 0.1, drop: 0, grid: false };

// ---- SVG in, vector drawable out ------------------------------------------

const num = (n) => String(Math.round(n * 1000) / 1000);
const attrsOf = (text) => Object.fromEntries([...text.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));

function parseSvg(text) {
    const root = { tag: 'root', a: {}, kids: [] };
    const stack = [root];
    for (const [, close, tag, rest, self] of text.matchAll(/<(\/?)([A-Za-z]+)((?:\s+[\w-]+="[^"]*")*)\s*(\/?)>/g)) {
        if (close) { stack.pop(); continue; }
        const node = { tag, a: attrsOf(rest), kids: [] };
        stack.at(-1).kids.push(node);
        if (!self) stack.push(node);
    }
    if (stack.length !== 1) throw new Error('the art is not well-formed SVG');
    return root;
}

const oval = (cx, cy, rx, ry) => `M${num(cx - rx)},${num(cy)} a${num(rx)},${num(ry)} 0 1,1 ${num(2 * rx)},0`
    + ` a${num(rx)},${num(ry)} 0 1,1 ${num(-2 * rx)},0 Z`;
const pointsOf = (text) => {
    const n = text.trim().split(/[\s,]+/).map(Number);
    return Array.from({ length: n.length / 2 }, (_, i) => [n[2 * i], n[2 * i + 1]]);
};
const polygon = (pts) => `M${pts.map(([x, y]) => `${num(x)},${num(y)}`).join(' L')} Z`;

const SHAPES = {
    circle: (a) => oval(+a.cx, +a.cy, +a.r, +a.r),
    ellipse: (a) => oval(+a.cx, +a.cy, +a.rx, +a.ry),
    line: (a) => `M${num(+a.x1)},${num(+a.y1)} L${num(+a.x2)},${num(+a.y2)}`,
    polygon: (a) => polygon(pointsOf(a.points)),
    path: (a) => a.d,
};

const area = (pts) => pts.reduce((sum, [x, y], i) => {
    const [nx, ny] = pts[(i + 1) % pts.length];
    return sum + x * ny - nx * y;
}, 0);

/** A vector drawable's clip has no fill rule: it is always non-zero, so an
 * even-odd hole that winds the same way as its frame is not a hole. The art's
 * left page does. Every hole is written against the frame's direction. */
function clipData(d) {
    const cut = d.indexOf('Z') + 1;
    const frame = d.slice(0, cut);
    if (!/^M-?\d+ -?\d+ H\d+ V\d+ H-\d+ Z$/.test(frame)) throw new Error(`unknown clip frame: ${frame}`);
    // The frame above runs right, then down: a positive area with y pointing down.
    const holes = d.slice(cut).split('Z').map((p) => p.trim()).filter(Boolean)
        .map((p) => pointsOf(p.replace(/[ML]/g, ' ')))
        .map((pts) => (area(pts) > 0 ? pts.reverse() : pts));
    return [frame, ...holes.map(polygon)].join(' ');
}

function toVector(svg, { size, dx, dy, comment }) {
    const clips = {};
    const lines = [];
    const walk = (node, inherited, depth) => {
        const pad = '    '.repeat(depth);
        const a = { ...inherited, ...node.a };
        if (node.tag === 'clipPath') { clips[node.a.id] = clipData(node.kids[0].a.d); return; }
        if (node.tag === 'g') {
            const t = /^translate\((\S+) (\S+)\) scale\((\S+)\)$/.exec(node.a.transform || '');
            if (node.a.transform && !t) throw new Error(`unknown transform: ${node.a.transform}`);
            lines.push(`${pad}<group${t ? `\n${pad}    android:translateX="${num(+t[1] + dx)}"\n${pad}    android:translateY="${num(+t[2] + dy)}"`
                + `\n${pad}    android:scaleX="${t[3]}"\n${pad}    android:scaleY="${t[3]}"` : ''}>`);
            const clip = /^url\(#(.+)\)$/.exec(node.a['clip-path'] || '');
            if (clip) lines.push(`${pad}    <clip-path android:pathData="${clips[clip[1]]}" />`);
            const { transform, 'clip-path': _, ...pass } = a;
            for (const kid of node.kids) walk(kid, pass, depth + 1);
            lines.push(`${pad}</group>`);
            return;
        }
        if (!SHAPES[node.tag]) throw new Error(`the art uses <${node.tag}>, which this script cannot write`);
        const fill = a.fill && a.fill !== 'none' ? `\n${pad}    android:fillColor="${a.fill}"` : '';
        lines.push(`${pad}<path${fill}\n${pad}    android:strokeColor="${a.stroke}"\n${pad}    android:strokeWidth="${a['stroke-width']}"`
            + `\n${pad}    android:strokeLineCap="${a['stroke-linecap']}"\n${pad}    android:strokeLineJoin="${a['stroke-linejoin']}"`
            + `\n${pad}    android:pathData="${SHAPES[node.tag](a)}" />`);
    };
    for (const kid of parseSvg(svg).kids) walk(kid, {}, 1);
    return `${HEAD}<!-- ${comment} -->\n<vector xmlns:android="http://schemas.android.com/apk/res/android"\n`
        + `    android:width="${size}dp"\n    android:height="${size}dp"\n`
        + `    android:viewportWidth="${size}"\n    android:viewportHeight="${size}">\n${lines.join('\n')}\n</vector>\n`;
}

const HEAD = '<?xml version="1.0" encoding="utf-8"?>\n<!-- Written by mobile/tools/make-icon.mjs from server/iconArt.js. Do not edit. -->\n';

// ---- fitting the mark -----------------------------------------------------

/** How far the mark reaches from the canvas centre, in shares of its width. */
function reach({ drop, weight }) {
    const half = art.ART.span / 2;
    const cx = art.ART.x0 + half;
    const cy = art.ART.y0 + half;
    const pages = art.pageHoles().split('Z').map((p) => p.replace(/[ML]/g, ' ')).filter((p) => p.trim()).flatMap(pointsOf);
    const far = pages.map(([x, y]) => Math.hypot(x - cx, y - cy + drop * art.ART.span));
    return Math.max(...far, half + drop * art.ART.span) / art.ART.span + weight / 2;
}

/** The mark drawn as large as `radius` (a circle at the canvas centre) allows. */
function fitted(cut, size, radius, ink) {
    const d = radius / reach(cut);
    // `markArt` centres on (32, 32), the middle of its own 64-unit box.
    const at = { dx: size / 2 - 32, dy: size / 2 - 32 + cut.drop * d };
    const svg = art.markArt({ d, stroke: cut.weight * d, grid: cut.grid, paper: 'none', ink });
    return { d, stroke: cut.weight * d, svg, ...at, size };
}

// ---- writing --------------------------------------------------------------

const background = art.DEFAULT_BACKGROUND;
const ink = art.inkFor(background);
const files = {};

const launcher = fitted(LAUNCHER, 108, 33, ink);
files['drawable/ic_launcher_foreground.xml'] = toVector(launcher.svg, { ...launcher, comment: 'The mark inside the 66dp circle no launcher mask cuts.' });
const mono = fitted(LAUNCHER, 108, 33, art.INK_LIGHT);
files['drawable/ic_launcher_monochrome.xml'] = toVector(mono.svg, { ...mono, comment: 'The themed icon: only its shape is used, the launcher picks the colour.' });
files['drawable/ic_launcher_background.xml'] = `${HEAD}<shape xmlns:android="http://schemas.android.com/apk/res/android"\n    android:shape="rectangle">\n    <solid android:color="${background}" />\n</shape>\n`;
const adaptive = `${HEAD}<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@drawable/ic_launcher_background" />
    <foreground android:drawable="@drawable/ic_launcher_foreground" />
    <monochrome android:drawable="@drawable/ic_launcher_monochrome" />
</adaptive-icon>
`;
files['mipmap-anydpi/ic_launcher.xml'] = adaptive;
files['mipmap-anydpi/ic_launcher_round.xml'] = adaptive;

const splash = fitted(SPLASH, 288, 96, '@color/splash_ink');
files['drawable/ic_splash.xml'] = toVector(splash.svg, { ...splash, comment: 'The start-up icon, on the page itself: inside the 192dp circle, no icon background.' });
const inkFile = (hex) => `${HEAD}<resources>\n    <color name="splash_ink">${hex}</color>\n</resources>\n`;
files['values/icon_colors.xml'] = inkFile(art.INK_DARK);
files['values-night/icon_colors.xml'] = inkFile(art.INK_LIGHT);

// The 24dp icon fills the 22dp optical square, so its width is the fit, not a circle.
const small = { size: 24, dx: 12 - 32, dy: 12 - 32, d: 22 / (1 + NOTIFICATION.weight) };
small.stroke = NOTIFICATION.weight * small.d;
small.svg = art.markArt({ d: small.d, stroke: small.stroke, grid: NOTIFICATION.grid, paper: 'none', ink: '#ffffff' });
files['drawable/ic_notification.xml'] = toVector(small.svg, { ...small, comment: 'White on nothing: Android reads only its shape. No grid, a heavier line.' });

// A `-v26` copy would win over these on every phone, and the new icon would never show.
const stale = ['ic_launcher.xml', 'ic_launcher_round.xml'].map((n) => join(out, 'mipmap-anydpi-v26', n)).filter(existsSync);
if (stale.length) {
    console.error(`Delete these first, Android would use them instead:\n${stale.join('\n')}`);
    process.exit(1);
}

for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(out, name)), { recursive: true });
    writeFileSync(join(out, name), text);
}

// The same start-up mark for the page, which draws it until its first screen is
// there (`html[data-starting]` in src/index.css). A mask: only its shape is used.
const mask = fitted(SPLASH, 288, 96, '#000000');
mkdirSync(dirname(page), { recursive: true });
writeFileSync(page, '<!-- Written by mobile/tools/make-icon.mjs from server/iconArt.js. Do not edit. -->\n'
    + `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 288 288"><g transform="translate(${num(mask.dx)} ${num(mask.dy)})">${mask.svg}</g></svg>\n`);

if (store) {
    // The launcher's own picture: the 72dp a mask leaves, full square, never rounded.
    const { pngFromSvg } = await import(pathToFileURL(join(dirname(artFile), 'iconRaster.js')).href);
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="18 18 72 72" width="512" height="512">'
        + `<rect x="18" y="18" width="72" height="72" fill="${background}"/>`
        + `<g transform="translate(${launcher.dx} ${launcher.dy})">${launcher.svg}</g></svg>`;
    mkdirSync(dirname(store), { recursive: true });
    writeFileSync(store, await pngFromSvg(svg, 512));
}

const say = (name, m) => console.log(`${name.padEnd(13)} mark ${m.d.toFixed(1)}dp, line ${m.stroke.toFixed(2)}dp, on ${m.size}dp`);
say('launcher', launcher);
say('splash', splash);
say('notification', small);
console.log(`${Object.keys(files).length} files in ${out}, and ${page}${store ? `, and ${store}` : ''}`);
