#!/usr/bin/env node
/**
 * tools/scene3d-gates.mjs — a lesson's 3D model (```scene3d) draws, can be
 * turned, names its parts, and is sent back when it is broken.
 *
 *   node tools/scene3d-gates.mjs                  the checks below
 *   node tools/scene3d-gates.mjs --shots <dir>    also writes each drawn scene as a PNG there
 *   node tools/scene3d-gates.mjs --browser <p>    a Chromium-based browser (default: Edge or Chrome)
 *
 * WHY. A scene is model-written three.js run in the sandboxed frame against a
 * toolkit (src/components/visuals/scene3dKit.ts). Most ways a scene goes wrong
 * render without an error: no shapes, a NaN position, a camera that sees
 * nothing, a clock that moves nothing. The frame's hidden probe catches those
 * and sends the drawing to the repair loop; this holds the probe to it, and
 * holds the drawn scene to what a reader needs: it shows, its labels can be
 * read, its view buttons and arrow keys turn it, a moving scene waits under
 * Play and a still one does not, and on a phone one finger swiping up still
 * scrolls the page.
 *
 * Two halves:
 *  1. Text alone (no browser): the client's and the server's `isSceneCode`
 *     agree, `viewCount`, `sceneProblems`, `sceneTwin`, and three.js as one
 *     classic script that cannot end its <script> element early.
 *  2. The real renderer (renderScene3d.ts) in a real browser, its frame
 *     served with the app's own sandbox shell and policy. The browser runs
 *     with the software WebGL renderer allowed, as a CI runner has no
 *     graphics card. Without Edge or Chrome the half is SKIPPED locally and
 *     fails in CI.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const value = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : undefined; };
const SHOTS = value('--shots') ? resolve(value('--shots')) : null;
const require = createRequire(join(ROOT, 'package.json'));
const esbuild = require('esbuild');
const mod = (p) => import(pathToFileURL(join(ROOT, p)).href);
const { findBrowser, openBrowser, removeScratch } = await mod('tools/docs-shots.mjs');
const { buildThreeClassic } = await mod('tools/lib/threeClassic.mjs');
const server = await mod('server/scene3dCheck.js');
const { SANDBOX_FRAME_PATH, SANDBOX_FRAME_CSP, SANDBOX_FRAME_HTML } = await mod('server/sandboxFrame.js');

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
    if (ok) { pass++; console.log(`  ok    ${name}`); }
    else { fail++; console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
};
const section = (name) => console.log(`\n${name}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const scratch = mkdtempSync(join(tmpdir(), 'scene3d-gates-'));
const posix = (p) => p.replace(/\\/g, '/');

// ---- the scenes ----
// A structure to look at: no clock, two views, three named parts.
const WATER = `title('A water molecule');
const half = deg(104.5 / 2);
const O = sphere({r: 0.62, color: 'red'});
const H1 = sphere({r: 0.38, at: [1.5 * Math.sin(half), -1.5 * Math.cos(half), 0], color: 'blue'});
const H2 = sphere({r: 0.38, at: [-1.5 * Math.sin(half), -1.5 * Math.cos(half), 0], color: 'blue'});
rod(O, H1, {r: 0.09, color: 'grey'});
rod(O, H2, {r: 0.09, color: 'grey'});
label(O, 'Oxygen');
label(H1, 'Hydrogen');
label(H2, 'Hydrogen');
caption('The two bonds meet at 104.5°, so the molecule is bent.');
views({'Front': [0, 0, 1], 'Above': [0, 1, 0.01]});`;
// Which way a helix() winds, worked out from its own points: the torsion of
// a curve is positive when it turns like a right-handed screw, the way DNA
// and an alpha helix do. A mirrored one draws without any error.
const HELIX = `title('A double strand');
const A = helix({r: 1, height: 6, turns: 2}), B = helix({r: 1, height: 6, turns: 2, phase: 180, at: [0.5, 0, 0]});
tube(A, {r: 0.08, color: 'blue'});
tube(B, {r: 0.08, color: 'orange'});
const winds = (p) => {
    const v = (i) => new THREE.Vector3(...p[i]);
    const step = (i) => v(i + 1).sub(v(i));
    return step(10).cross(step(11)).dot(step(12)) > 0 ? 'right' : 'left';
};
const L = helix({turns: -2});
caption(winds(A) + ', ' + winds(B) + ', ' + winds(L) + ' in ' + (L.length - 1));`;
// Something that moves: a planet on its orbit, a caption per half.
const ORBIT = `title('A year around the Sun');
const sun = sphere({r: 0.8, color: 'yellow'});
ring({r: 3, color: 'grey', dashed: true});
const earth = sphere({r: 0.32, color: 'blue'});
label(sun, 'Sun');
label(earth, 'Earth');
loop(12);
onFrame((t) => {
    const a = t / 12 * 2 * Math.PI;
    earth.position.set(3 * Math.cos(a), 0, -3 * Math.sin(a));
    caption(t < 6 ? 'The first half of the year.' : 'The second half of the year.');
});
views({'Above': [0, 1, 0.01], 'Side': [1, 0.3, 1]});`;
// Wide and crowded: a light source far to one side and six names, the shape
// of a phases-of-the-Moon lesson. On a phone card its words cannot all stand
// beside their parts.
const WIDE = `title('Sunlight on the Moon');
const sun = sphere({r: 0.8, at: [-7, 0, 0], color: 'yellow'});
label(sun, 'Sun');
for (let i = -2; i <= 2; i++) arrow([-6, 0, i * 1.4], [-4.2, 0, i * 1.4], {color: 'yellow'});
label([-5.1, 0, 3.3], 'Sunlight');
const earth = sphere({r: 0.5, color: 'blue'});
label(earth, 'Earth');
ring({r: 3, color: 'grey', dashed: true});
label([0, 0, -3.4], "Moon's orbit");
const moon = sphere({r: 0.35, at: [-3, 0, 0], color: 'grey'});
label(moon, 'Moon');
label([1.5, 0, 0.4], 'Observer');
caption('The Sun lights half of the Moon at every point of its orbit.');
views({'Above': [0, 1, 0.01], 'Tilted': [0.3, 0.6, 1]});`;
// Four names on points a few pixels apart: their words cannot all start at
// their points, so some stand round them (left, above, below) and some move.
const CROWD = `title('Four close points');
box({size: [6, 0.2, 3], color: 'grey'});
for (let i = 0; i < 4; i++) label([i * 0.25, 0.2, 0], ['First', 'Second', 'Third', 'Fourth'][i] + ' point');
views({'Above': [0, 1, 0.01], 'Side': [0, 0.5, 1]});`;
// A plate seen from the side, as a drawer wrote it: six names, four of them
// on points within a few pixels of one edge on a phone. Its first layout left
// the mantle's dot on the first letter of "Oceanic plate".
const SLAB = `title('Ocean Plate Subduction');
const pts = [];
for (let x = -5; x < 0; x += 0.25) pts.push([x, -0.25, 0]);
for (let a = 0; a <= 45; a += 3) pts.push([2 * Math.sin(deg(a)), -2.25 + 2 * Math.cos(deg(a)), 0]);
const c45 = Math.cos(deg(45)), s45 = Math.sin(deg(45));
for (let d = 0.25; d <= 3; d += 0.25) pts.push([2 * s45 + d * c45, -2.25 + 2 * c45 - d * s45, 0]);
const slab = tube(pts, {r: 0.25, color: 'purple'});
const cont = box({size: [4.4, 0.8, 1.5], at: [2.8, 0.3, 0], color: 'brown'});
const water = box({size: [5.6, 0.75, 1.5], at: [-2.2, 0.35, 0], color: 'blue', opacity: 0.25});
const mantle = box({size: [10, 3.2, 1.5], at: [0, -2.4, 0], color: 'orange', opacity: 0.18});
line([[0.6, 1.2, 0], [0.6, -1.2, 0]], {color: 'grey', dashed: true});
arrow([-4, 0.95, 0], [-2.4, 0.95, 0], {color: 'purple'});
label(slab, 'Oceanic plate');
label(cont, 'Continental plate');
label(water, 'Ocean');
label(mantle, 'Mantle');
label([0.3, -0.05, 0], 'Trench');
label([0.6, 1.2, 0], 'Plate boundary');
caption('The seafloor is deepest at the trench, where the oceanic plate bends down.');
views({'Side': [0, 0, 1], 'Angled': [0.6, 0.5, 1]});`;
// A drawer's moon phases, held with the Moon up and right of the Earth, the
// Earth in a colour given. On a phone the Moon's words could not start at
// its dot above or below it (they ran off the stage) and went on the Earth.
const PHASES = (earth) => `title('Moon phases from above');
const R = 3, mr = 0.35;
const sun = sphere({r: 0.9, at: [-7.5, 0, 0], color: 'yellow'});
label(sun, 'Sun');
for (let i = -3; i <= 3; i++) arrow([-6.3, 0, i * 1.1], [-4.6, 0, i * 1.1], {color: 'yellow'});
label([-5.4, 0, 2.6], 'Sunlight');
const earth = sphere({r: 0.5, at: [0, 0, 0], color: '${earth}'});
label(earth, 'Earth');
const orbit = ring({r: R, color: 'grey', dashed: true});
label([0, 0, R + 0.3], 'Orbit');
const head = sphere({r: 0.09, at: [0.92, 0.15, 0], color: 'orange'});
const figure = pivot([0, 0, 0],
  rod([0.5, 0.15, 0], [0.82, 0.15, 0], {r: 0.035, color: 'orange'}),
  rod([0.62, 0.15, 0], [0.72, 0.15, 0.14], {r: 0.03, color: 'orange'}),
  rod([0.62, 0.15, 0], [0.72, 0.15, -0.14], {r: 0.03, color: 'orange'}),
  rod([0.5, 0.15, 0], [0.58, 0.15, 0.12], {r: 0.03, color: 'orange'}),
  rod([0.5, 0.15, 0], [0.58, 0.15, -0.12], {r: 0.03, color: 'orange'}),
  head);
label(head, 'Observer');
const lit = sphere({r: mr, at: [0, 0, 0], color: 'yellow'});
const dark = sphere({r: mr * 1.01, at: [0, 0, 0], color: 'night'});
dark.geometry = new THREE.SphereGeometry(mr * 1.01, 32, 16, 0, Math.PI);
dark.rotation.y = deg(90);
const moon = group(lit, dark);
label(lit, 'Moon');
const sight = line([[0, 0, 0], [R, 0, 0]], {color: 'grey', dashed: true});
views({'Above': [0, 1, 0.01], 'Tilted': [0.2, 0.8, 1]});
loop(32);
onFrame((t) => {
  const a = t / 32 * 2 * Math.PI + 0.236;
  moon.position.set(R * Math.cos(a), 0, -R * Math.sin(a));
  figure.rotation.y = a;
  sight.rotation.y = a;
  caption('Full moon: we face the whole lit half. The Moon is always half-lit.');
});`;
// Earth round the Sun with its axis drawn far into space as a dashed line:
// counted in full, that one line framed the orbit a third of the stage wide.
const TILT = (guide, far = false) => `title('Tilt and seasons');${far ? `
label([0, Math.cos(deg(23.5)) * 6, -4 + Math.sin(deg(23.5)) * 6], 'Pole Star');` : ''}
const R = 4, tilt = deg(23.5);
const d = [0, Math.cos(tilt), Math.sin(tilt)];
const sun = sphere({r: 0.9, color: 'yellow'});
label(sun, 'Sun');
ring({r: R, color: 'grey', dashed: true});
const spots = [['June', 0, -R], ['September', R, 0], ['December', 0, R], ['March', -R, 0]];
for (const [name, x, z] of spots) {
  const g = sphere({r: 0.3, at: [x, 0, z], color: 'blue', opacity: 0.25});
  rod([x - d[0] * 0.6, -d[1] * 0.6, z - d[2] * 0.6], [x + d[0] * 0.6, d[1] * 0.6, z + d[2] * 0.6], {r: 0.03, color: 'grey'});
  label([x, -0.7, z], name);
}
const s = 0.75;
const earth = group(
  sphere({r: 0.35, color: 'blue'}),
  arrow([-d[0] * s, -d[1] * s, -d[2] * s], [d[0] * s, d[1] * s, d[2] * s], {color: 'red'})${guide ? `,
  line([[d[0] * s, d[1] * s, d[2] * s], [d[0] * 6, d[1] * 6, d[2] * 6]], {color: 'grey', dashed: true})` : ''}
);
const axisTip = sphere({r: 0.01, color: 'red'});
label(axisTip, "Earth's axis");
views({'Above': [0, 0.5, 1], 'Top': [0, 1, 0.01], 'Side': [1, 0.1, 0]});
loop(20);
onFrame((t) => {
  const a = t / 20 * 2 * Math.PI;
  const x = R * Math.sin(a), z = -R * Math.cos(a);
  earth.position.set(x, 0, z);
  axisTip.position.set(x + d[0] * s, d[1] * s, z + d[2] * s);
  caption('Earth goes around, but its axis stays parallel to itself.');
});`;
// A drawer's seasons, held as the moving Earth comes up to one of its marked
// months (`a` radians past June), the Sun in a colour given. On a phone the
// Earth took June's place, and the name went under the Sun, beside December's
// Earth, with its line across the Sun.
const SEASONS = (a, sun) => TILT(true).replace("color: 'yellow'", `color: '${sun}'`).replace('t / 20 * 2 * Math.PI', `t / 20 * 2 * Math.PI + ${a}`)
    .replace('views({', `const toward = label([0, 1.3, -R], 'N leans toward Sun');\nconst away = label([0, 1.3, R], 'N leans away');\nviews({`)
    .replace("  caption(", "  toward.show(Math.cos(a) > 0.8);\n  away.show(Math.cos(a) < -0.8);\n  caption(");
const SEASONS_AT = [0.1, 3.1, 6.2];
// Six names round one bend, two of their points nearly on each other: moved
// off its own point, one name came to stand against another part's dot.
const PLATES = `title('A plate going under');
const slab = tube([[-5, -0.25, 0], [0, -0.25, 0], [0.8, -0.42, 0], [1.4, -0.85, 0], [3.5, -2.95, 0]], {r: 0.25, color: 'purple'});
const cont = box({size: [4.4, 0.8, 1.5], at: [2.8, 0.3, 0], color: 'brown'});
const water = box({size: [5.6, 0.75, 1.5], at: [-2.2, 0.35, 0], color: 'blue', opacity: 0.25});
const mantle = box({size: [10, 3.2, 1.5], at: [0, -2.4, 0], color: 'orange', opacity: 0.18});
label(slab, 'Oceanic plate');
label(cont, 'Continental plate');
label(water, 'Ocean');
label(mantle, 'Mantle');
label([0.3, -0.05, 0], 'Trench');
label([0.6, 1.2, 0], 'Plate boundary');
views({'Side': [0, 0, 1], 'Trench': {from: [0, 0.2, 1], look: [0.4, -0.3, 0], zoom: 2.5}, 'Angled': [0.6, 0.5, 1]});`;
// A dashed curve is a path, not a guide: it is framed whole, as the same
// curve drawn solid is.
const ARC = (dashed) => `title('A path round a pair');
sphere({r: 0.3, at: [0, -0.5, 0], color: 'orange'});
sphere({r: 0.3, at: [0, 0.5, 0], color: 'blue'});
const pts = [];
for (let i = 0; i <= 24; i++) { const a = Math.PI * i / 24; pts.push([4 * Math.cos(a), 4 * Math.sin(a), 0]); }
line(pts, {color: 'grey'${dashed ? ', dashed: true' : ''}});
views({'Front': [0, 0, 1], 'Above': [0, 1, 0.01]});`;
// A long name on a tall, thin part on a phone: on one line it is wider than
// the room at either side, and lay across the part (a DNA helix's
// "sugar-phosphate backbone"); on two lines it fits beside it.
const LONGNAME = (colour) => `title('A long name on a narrow part');
const strand = cylinder({r: 0.25, h: 6, at: [0, 0, 0], color: '${colour}'});
label(strand, 'sugar-phosphate backbone');
views({'Side': [0, 0, 1]});`;
// Three named parts on a tall, thin model, each in its own colour: on a phone
// the names leave the model for a key under it; two parts in one colour
// (second) keep their names on the model, as a key could not tell them apart.
const KEYED = (second) => `title('Three coloured parts');
label(cylinder({r: 0.3, h: 5, at: [-0.7, 0, 0], color: 'green'}), 'adenine');
label(cylinder({r: 0.3, h: 5, at: [0, 0, 0], color: '${second}'}), 'thymine');
label(cylinder({r: 0.3, h: 5, at: [0.7, 0, 0], color: 'grey'}), 'sugar-phosphate backbone');
views({'Side': [0, 0, 1]});`;
// Six names, two parts sharing one, colours repeated: numbers on a phone.
const NUMBERED = `title('Many parts');
['nucleus', 'nucleolus', 'Golgi apparatus', 'smooth endoplasmic reticulum', 'lysosome', 'centriole', 'lysosome'].forEach((n, i) => label(sphere({r: 0.4, at: [i - 3, i % 2, 0], color: i % 2 ? 'green' : 'red'}), n));
views({'Side': [0, 0, 1]});`;
// A named part before an unnamed wall, a point beside a post: the dot is on its part, the words run outward.
const BEFOREWALL = (color) => `title('In front');
box({size: [3.2, 1.6, 0.1], at: [0, -1, -1], color: 'red'}); cylinder({r: 0.4, h: 2, at: [0, 1, 0], color: 'orange'});
label(box({size: [0.8, 0.5, 0.3], at: [0, -1, 0], color: '${color}'}), 'Stack');
label([0.8, 1.2, 0], 'groove');
views({'Side': [0, 0, 1]});`;
// Atoms named by their symbols, each in its own colour: short names stay on
// their parts on a phone, as a molecule is drawn.
const ATOMS = `title('Three atoms');
label(sphere({r: 0.5, at: [-1.6, 0, 0], color: 'teal'}), 'C');
label(sphere({r: 0.3, at: [0, 0, 0], color: 'blue'}), 'H');
label(sphere({r: 0.6, at: [1.6, 0, 0], color: 'brown'}), 'Br');
views({'Side': [0, 0, 1]});`;
// Three views with long names on a phone: each button is as wide as its name
// needs, not a third of the row with the rest cut to "Three-qu...".
const LONGVIEWS = `title('Three long view names');
box({size: [2, 1, 1], color: 'orange'});
views({'Side': [0, 0, 1], 'Along the axis': [1, 0, 0.01], 'Three-quarter': [1, 0.6, 1]});`;
// A ring of balls seen from a corner: the box round it is a square whose
// corners stand far outside the ring from there, so a frame made from the
// box left the ring small in the middle of the stage.
const RING = `title('A ring seen from a corner');
for (let i = 0; i < 8; i++) { const a = i / 8 * 2 * Math.PI; sphere({r: 0.3, at: [3 * Math.cos(a), 0, 3 * Math.sin(a)], color: i % 2 ? 'blue' : 'orange'}); }
views({'Corner': [1, 0.6, 1], 'Above': [0, 1, 0.01]});`;
// A name behind see-through water is in plain sight; behind a wall it is not.
const GLASS = `title('Behind water, behind a wall');
box({size: [2.4, 2.4, 0.2], at: [-1.6, 0, 1], color: 'blue', opacity: 0.25});
const a = sphere({r: 0.5, at: [-1.6, 0, 0], color: 'orange'});
label(a, 'Under water');
box({size: [2.4, 2.4, 0.2], at: [1.6, 0, 1], color: 'grey'});
const b = sphere({r: 0.5, at: [1.6, 0, 0], color: 'orange'});
label(b, 'Behind a wall');
views({'Front': [0, 0, 1], 'Above': [0, 1, 0.01]});`;
// A name on a point inside a solid part is where it says, not behind it;
// a name behind a solid wall still is.
const INSIDE = `title('Inside the beam');
box({size: [3, 0.8, 0.8], at: [-1, 0, 0], color: 'orange'});
label([-1.5, 0, 0], 'Inside the beam');
box({size: [1.6, 1.6, 0.2], at: [2.2, 0, 1], color: 'grey'});
label([2.2, 0, 0], 'Behind the wall');
views({'Front': [0, 0, 1], 'Above': [0, 1, 0.01]});`;
// A name at the very centre of a box seen square on: the line of sight
// runs through the seam between each face's two triangles, where three.js
// reports the crossing twice.
const CORE = `title('The core');
box({size: [2, 2, 2], at: [0, 0, 0], color: 'orange'});
label([0, 0, 0], 'Core');
views({'Front': [0, 0, 1], 'Above': [0, 1, 0.01]});`;
// A wall built straight from three.js with an opacity but not marked
// transparent: three.js draws it solid, so the name behind it is hidden.
const HANDWALL = `title('A wall built by hand');
const w = new THREE.Mesh(new THREE.BoxGeometry(2.4, 2.4, 0.2), new THREE.MeshStandardMaterial({color: 0x888888, opacity: 0.3}));
w.position.set(0, 0, 1);
scene.add(w);
const a = sphere({r: 0.5, at: [0, 0, 0], color: 'orange'});
label(a, 'Behind a hand-built wall');
views({'Front': [0, 0, 1], 'Above': [0, 1, 0.01]});`;
// Shapes of the drawing's own, in the kit's materials and by hand: all solid parts take the light and its shadow.
const MADE = `title('A turned vase');
const vase = solid(new THREE.LatheGeometry([[0, 0], [0.8, 0.1], [0.5, 1.4], [0.7, 2]].map((p) => new THREE.Vector2(p[0], p[1])), 48), {color: '#c8763c', finish: 'glossy'});
const lamp = sphere({r: 0.3, at: [1.6, 1.6, 0], color: 'yellow', finish: 'glow'});
const ghost = sphere({r: 0.5, at: [-1.6, 0.5, 0], finish: 'glass'});
const hand = new THREE.Mesh(new THREE.BoxGeometry(3, 0.1, 3), new THREE.MeshStandardMaterial({color: 0x888888}));
scene.add(hand); label(vase, 'Vase'); label(lamp, 'Lamp'); label([0, 1, 0], 'Middle');
onFrame((t) => { lamp.position.y = 1.6 + Math.sin(t);
    caption([vase.material.clearcoat === 1, lamp.material.emissive.r > 0, ghost.material.opacity < 0.5, vase.castShadow, hand.receiveShadow, !ghost.castShadow].join());
});
views({'Front': [0, 0.4, 1], 'Above': [0, 1, 0.01]});`;
// A moon's unlit half and a part the drawer called black.
const NIGHT = `title('The unlit half');
sphere({r: 1, at: [-1.2, 0, 0], color: 'night'});
sphere({r: 1, at: [1.2, 0, 0], color: 'black'});
caption('The half turned away from the Sun is dark.');
views({'Front': [0, 0, 1], 'Above': [0, 1, 0.01]});`;
// Words that had to stand off their point keep a line to its dot (a column
// of moved words with no lines reads as a list), and no label's dot is
// drawn over another label's words.
async function leadFacts(run) {
    return run(`(() => {
            let off = 0, led = 0, covered = 0;
            const shown = [...document.querySelectorAll('.s3-label')].filter((x) => x.style.display !== 'none');
            for (const l of shown) {
                const d = l.querySelector('i').getBoundingClientRect(), s = l.querySelector('span').getBoundingClientRect();
                const cx = (d.left + d.right) / 2, cy = (d.top + d.bottom) / 2;
                // Another label's words under this dot: the dot is drawn over them.
                for (const o of shown) { if (o === l) continue; const w = o.querySelector('span').getBoundingClientRect();
                    if (cx > w.left - 3 && cx < w.right + 3 && cy > w.top - 3 && cy < w.bottom + 3) covered++; }
                const dist = Math.hypot(Math.max(s.left, Math.min(s.right, cx)) - cx, Math.max(s.top, Math.min(s.bottom, cy)) - cy);
                if (dist <= 6) continue;
                off++;
                const b = l.querySelector('b');
                if (b && getComputedStyle(b).display !== 'none' && Math.abs(parseFloat(b.style.width) - dist) < 3) led++;
            }
            return { off, led, covered };
        })()`);
}
// An SN2 attack seen from the side, the incoming and leaving atoms `far`
// units out at the ends of the loop.
const STRIP_SCENE = (far) => `title('Backside attack'); const C = sphere({r: 0.4, color: 'grey'}); for (let i = 0; i < 3; i++) { const a = deg(i * 120); rod([0, 0, 0], [-0.35, Math.cos(a), Math.sin(a)], {r: 0.06, color: 'grey'}); sphere({r: 0.22, at: [-0.35, Math.cos(a), Math.sin(a)], color: 'teal'}); } const O = sphere({r: 0.35, color: 'red'}); const Br = sphere({r: 0.5, color: 'brown'}); label(C, 'C'); label(O, 'O'); label(Br, 'Br'); loop(10); onFrame((t) => { const k = progress(t, 1, 8); O.position.x = lerp(-${far}, -1.5, k); Br.position.x = lerp(1.9, ${far}, k); }); views({'Side': [0, 0, 1], 'Along the axis': [-1, 0.1, 0.02]});`;
const BROKEN = {
    'no shapes': [`title('Nothing'); label([0, 0, 0], 'here'); views({'A': [0, 0, 1], 'B': [0, 1, 0.01]});`, /no solid shapes/],
    'a NaN position': [`title('NaN'); const s = sphere({r: 1}); let k; s.position.x = k * 2; label(s, 'Ball');`, /not a number \(NaN\)/],
    'a blank first view': [`title('Hidden'); const s = sphere({r: 1}); fade(s, 0); label(s, 'Ball');`, /draws nothing visible/],
    // three only warns on a name it does not know and leaves the part white.
    'a colour that is not one': [`title('Typo'); const s = sphere({r: 1, color: 'bluu'}); label(s, 'Ball');`, /"bluu" is not a colour/],
    'a clock that moves nothing': [`title('Still'); const s = sphere({r: 1}); label(s, 'Ball'); onFrame((t) => { s.position.x = 0.0005 * Math.sin(t); });`, /nothing visibly changes/],
    'a NaN height later on': [`title('Late NaN'); const s = sphere({r: 1}); label(s, 'Ball'); loop(10); onFrame((t) => { s.position.x = Math.sin(t); s.position.y = Math.sqrt(3 - t); });`, /stops being a number \(NaN\)/],
    'a turn added each frame': [`title('Spin'); const s = box({size: [2, 1, 1]}); label(s, 'Bar'); onFrame((t) => { s.rotateY(0.3); s.position.x = Math.sin(t); });`, /somewhere else each time/],
    // Visibility flipped each frame shows other parts at the same moment.
    // So does a fade or a colour that alternates each frame: it flickers.
    'a part faded and back each frame': [`title('Flicker'); const a = sphere({r: 1}); const b = sphere({r: 0.5, at: [2, 0, 0]}); label(a, 'A'); label(b, 'B'); views({'Front': [0, 0, 1], 'Above': [0, 1, 0.01]}); loop(5); let dim = false; onFrame((t) => { dim = !dim; fade(b, dim ? 0.3 : 0.8); });`, /somewhere else each time/],
    'a part shown and hidden each frame': [`title('Blink'); const a = sphere({r: 1}); const b = sphere({r: 0.5, at: [2, 0, 0]}); label(a, 'A'); label(b, 'B'); views({'Front': [0, 0, 1], 'Above': [0, 1, 0.01]}); loop(5); onFrame((t) => { b.visible = !b.visible; });`, /somewhere else each time/],
    'the whole model spinning by itself': [`title('Spinning crystal'); const parts = []; for (let x = -1; x <= 1; x += 2) for (let y = -1; y <= 1; y += 2) for (let z = -1; z <= 1; z += 2) parts.push(sphere({r: 0.3, at: [x, y, z], color: x * y * z > 0 ? 'green' : 'purple'})); const c = group(...parts); label(parts[0], 'Ion'); loop(8); onFrame((t) => { c.rotation.y = deg(90 * progress(t, 0, 6)); }); views({'Corner': [1, 0.8, 1], 'Above': [0, 1, 0.01]});`, /whole model turns by itself/],
    // Still guide lines beside it do not hide the spin: only shapes count.
    'the whole model spinning beside still axes': [`title('Spinning crystal'); const parts = []; for (let x = -1; x <= 1; x += 2) for (let y = -1; y <= 1; y += 2) for (let z = -1; z <= 1; z += 2) parts.push(sphere({r: 0.3, at: [x, y, z], color: x * y * z > 0 ? 'green' : 'purple'})); const c = group(...parts); for (const d of [[2, 0, 0], [0, 2, 0], [0, 0, 2], [2, 2, 0]]) line([[-d[0], -d[1], -d[2]], d], {color: 'grey'}); label(parts[0], 'Ion'); loop(8); onFrame((t) => { c.rotation.y = deg(90 * progress(t, 0, 6)); }); views({'Corner': [1, 0.8, 1], 'Above': [0, 1, 0.01]});`, /whole model turns by itself/],
    'a syntax error': [`title('Typo'); const s = sphere({r: 1};`, /^JavaScript /],
    'a throw on the clock': [`title('Throws'); const s = sphere({r: 1}); label(s, 'Ball'); onFrame((t) => { if (t > 1) notDefinedAnywhere(); s.position.x = Math.sin(t); });`, /notDefinedAnywhere/],
    'a navigation': [`title('Away'); sphere({r: 1}); window.location.href = 'https://example.com';`, /navigation/],
};

try {
    // ---- 1. text alone ----
    section('what a fence holds, read without running it');
    const specOut = join(scratch, 'scene3dSpec.mjs');
    await esbuild.build({ entryPoints: [join(ROOT, 'src/components/visuals/scene3dSpec.ts')], bundle: true, format: 'esm', platform: 'node', outfile: specOut, logLevel: 'silent' });
    const client = await import(pathToFileURL(specOut).href);
    const texts = [
        ['a drawn scene', WATER, true],
        ['a moving drawn scene', ORBIT, true],
        ['a brief in plain words, naming shapes as prose does', 'Show a blue sphere (the Earth) with its axis tilted 23.4°, a ring (its orbit) and a yellow sphere (the Sun).\nViews: above, side.', false],
        ['one toolkit call is not yet a scene', 'const s = sphere({r: 1});', false],
        ['two calls written as prose, no statement', 'Use sphere( and label( for the parts', false],
        ['two calls as code', 'const s = sphere({r: 1});\nlabel(s, "Ball");', true],
        ['calls with a space before the bracket', "const ball = sphere ({r: 1}); label (ball, 'Ball');", true],
        ['a brief whose line ends in a bracket and a semicolon', 'Draw: a sphere (the solid) and a plane (the cut face);\nNotice: the circular cross-section.\nViews: front, above.', false],
        ['calls one to a line, no declaration', "title('Ball');\nsphere ({r: 1});\nviews({\n  Front: [0, 0, 1],\n});", true],
        // JavaScript needs no semicolons, and a call may carry a comment.
        ['calls with no semicolons and no declaration', "title('Water')\nsphere({r: 1})\nlabel([0, 0, 0], 'O')\nviews({Front: [0, 0, 1], Above: [0, 1, 0.01]})", true],
        ['call lines that end in a comment', "title('Ball'); // the name\nsphere({r: 1}); // the ball\nlabel([0, 0, 0], 'Ball'); // its name", true],
        ['a brief whose lines open with a shape and a bracket', 'Shows: the Earth and its orbit.\nsphere (the Earth) beside a ring (its orbit)\nlabel (each part)', false],
    ];
    for (const [name, text, want] of texts) {
        const c = client.isSceneCode(text), s = server.isSceneCode(text);
        check(`${name}: client ${c}, server ${s}, both ${want}`, c === want && s === want);
    }
    const views = [
        [`views({'Above': [0, 1, 0.01], 'Side': {from: [1, 0, 0], look: [0, 0, 0], zoom: 2}, "Along: the axis": [0, 0, 1]})`, 3],
        [`views({Front: [0, 0, 1]})`, 1],
        [`title('no views')`, 0],
        // Brackets, colons and escaped quotes inside a name are words, not code.
        [`views({'Earth\\'s side': [1, 0, 0], 'Top :)': [0, 1, 0.01], "Front (close)": {from: [0, 0, 1], zoom: 2}})`, 3],
        // A variable's keys cannot be read from the text: no count, and no fault.
        [`const V = {'A': [0, 0, 1], 'B': [0, 1, 0.01]}; views(V);`, null],
        // A comment's apostrophe or bracket is a word too, not a quote or code.
        [`views({\n  // the Moon's side\n  'Side': [1, 0, 0], /* top (close) */ 'Top': [0, 1, 0.01]\n})`, 2],
        // Shorthand entries are viewpoints too; a spread cannot be counted.
        [`const Front = [0, 0, 1], Side = [1, 0.3, 0]; views({Front, Side});`, 2],
        [`views({Front: [0, 0, 1], Side: [1, 0, 0],})`, 2],
        [`const more = {B: [0, 1, 0.01]}; views({A: [0, 0, 1], ...more});`, null],
        // A computed key may repeat another; a repeated key is one view.
        [`const key = 'Front'; views({Front: [0, 0, 1], [key]: [1, 0, 0]});`, null],
        [`views({Front: [0, 0, 1], 'Front': [1, 0, 0]})`, 1],
        // An escaped key may spell one already counted (a unicode escape that spells Front): not counted.
        [`views({ Front: [0, 0, 1], 'Fr\\u006fnt': [1, 0, 0] })`, null],
        // A caption's words are not the call: the views() after it is counted, and none is none.
        [`caption('Compare the two views (front and side)'); views({Front: [0, 0, 1]});`, 1],
        [`caption('Compare the two views (front and side)');`, 0],
    ];
    for (const [text, want] of views) check(`viewCount ${want}: ${text.slice(0, 48)}…`, server.viewCount(text) === want, `got ${server.viewCount(text)}`);
    check('a good scene has no problems to send back', server.sceneProblems(WATER).length === 0 && server.sceneProblems(ORBIT).length === 0,
        JSON.stringify([server.sceneProblems(WATER), server.sceneProblems(ORBIT)]));
    const fine = [
        ['views handed a variable', WATER.replace(/views\(.*\);/, `const V = {'Front': [0, 0, 1], 'Above': [0, 1, 0.01]};\nviews(V);`)],
        ['a part placed once with +=', WATER.replace("label(O, 'Oxygen');", "H1.position.x += 0.1;\nlabel(O, 'Oxygen');")],
        // A caption's words are not code, even when they read like a call.
        ['a caption that quotes onFrame with +=', ORBIT + "\ncaption('Avoid onFrame(ball.rotation.y += 0.1)');"],
    ];
    for (const [name, text] of fine) check(`${name} is not sent back (${JSON.stringify(server.sceneProblems(text))})`, server.sceneProblems(text).length === 0);
    const faults = [
        ['nothing named', WATER.replace(/label\([^)]*\);\n/g, ''), /Nothing in the scene is named/],
        ['no title', WATER.replace(/title\([^)]*\);\n/, ''), /no title\(\)/],
        ['one viewpoint', WATER.replace(/views\(.*\);/, `views({'Front': [0, 0, 1]});`), /one viewpoint/],
        ['a position added to each frame', ORBIT.replace('earth.position.set(3 * Math.cos(a), 0, -3 * Math.sin(a));', 'earth.position.x += 0.01;'), /\+= or -=/],
        ['a position added to each frame after a comment', ORBIT.replace('earth.position.set(3 * Math.cos(a), 0, -3 * Math.sin(a));', "// the Earth's step\nearth.position.x += 0.01;"), /\+= or -=/],
        // Every onFrame callback runs each frame, not only the first.
        ['a position added to each frame in a second onFrame', ORBIT + '\nonFrame((t) => { sun.rotation.y += 0.01; });', /\+= or -=/],
        ['a camera of its own', WATER + '\nconst cam = new THREE.PerspectiveCamera(50, 1, 0.1, 100);', /own renderer, camera/],
        ['a loop of its own', WATER + '\nrequestAnimationFrame(() => {});', /own renderer, camera, controls or animation loop/],
    ];
    for (const [name, text, re] of faults) {
        const p = server.sceneProblems(text);
        check(`${name} is sent back with what to fix (${p.length})`, p.length === 1 && re.test(p[0]), JSON.stringify(p));
    }
    const census = server.sceneCensus(WATER);
    check(`the census counts shapes and labels (${JSON.stringify(census)})`, census.shapes === 5 && census.labels === 3);
    // A caption's bracket is words: the scene still has no loop, and can be sent back.
    const captioned = server.sceneCensus(WATER + "\ncaption('What it is for (and why)');");
    check(`a caption's "(and why)" is no loop (${captioned.repeats} repeats)`, captioned.repeats === 0);
    // A loop of three spheres is one call site, so its parts cannot be counted
    // from the text: neither a redraw that unrolls it into one sphere nor one
    // that shortens its bound (i < 3 to i < 1) is kept.
    const looped = server.sceneCensus(`for (let i = 0; i < 3; i++) sphere({r: 0.3, at: [i, 0, 0]}); label([0, 1, 0], 'Row');`);
    const unrolled = server.sceneCensus(`sphere({r: 0.3}); label([0, 1, 0], 'Row'); views({A: [0, 0, 1], B: [1, 0, 0]});`);
    const shortened = server.sceneCensus(`for (let i = 0; i < 1; i++) sphere({r: 0.3, at: [i, 0, 0]}); label([0, 1, 0], 'Row'); views({A: [0, 0, 1], B: [1, 0, 0]});`);
    check(`a redraw of a looped scene is not kept, unrolled or shortened (${JSON.stringify([looped, unrolled, shortened])})`,
        looped.shapes === unrolled.shapes && !server.keepsParts(looped, unrolled) && !server.keepsParts(looped, shortened));
    const helper = server.sceneCensus(`const atom = (x) => sphere({r: 0.3, at: [x, 0, 0]}); atom(0); atom(1);`);
    check(`a named helper that builds parts counts as a repeat (${helper.repeats})`, helper.repeats === 1);
    // Space before the bracket is still a loop: shortening its array is not kept.
    const spaced = [
        `[0, 1, 2].forEach (i => sphere({r: 0.3, at: [i, 0, 0]}));`,
        `[0, 1, 2] . map(i => sphere({r: 0.3, at: [i, 0, 0]}));`,
        `Array . from ({length: 3}, (_, i) => sphere({r: 0.3, at: [i, 0, 0]}));`,
        `for(let i = 0; i < 3; i++) sphere({r: 0.3});`,
        `let i = 0; do { sphere({r: 0.3, at: [i, 0, 0]}); i++; } while (i < 3);`,
        `function* row() { yield sphere({r: 0.3}); } [...row()];`,
    ];
    for (const code of spaced) {
        const c = server.sceneCensus(code);
        check(`a loop written with spaces is a repeat (${c.repeats}): ${code.slice(0, 40)}…`, c.repeats >= 1 && !server.keepsParts(c, { ...c, repeats: 0 }));
    }
    check(`onFrame's own callback is not a repeat (${server.sceneCensus(ORBIT).repeats})`, server.sceneCensus(ORBIT).repeats === 0);
    const more = server.sceneCensus(WATER + `\nsphere({r: 0.2, at: [0, 2, 0]});`);
    check('a redraw of a scene drawn call by call that keeps its parts is kept', server.keepsParts(census, more) && server.keepsParts(census, census));
    check('one that drops a label is not', !server.keepsParts(census, { ...census, labels: census.labels - 1 }));
    check('nor one that drops a shape, a bond of the molecule', !server.keepsParts(census, { ...census, shapes: census.shapes - 1 }));
    // A part built in a function handed to a call other than onFrame may never be built.
    const pushed = server.sceneCensus(WATER.replace(/label\(H2, [^)]*\);/, "builders.push(() => { label(H2, 'Hydrogen'); });"));
    check(`a part handed to push() rather than onFrame is a helper (${pushed.repeats})`, pushed.repeats >= 1 && !server.keepsParts(census, pushed));
    // ...nor one handed to a member's onFrame (`builders.onFrame(`), which need not run it.
    const member = server.sceneCensus(WATER.replace(/label\(H2, [^)]*\);/, "builders.onFrame(() => { label(H2, 'Hydrogen'); });"));
    check(`a part handed to a member's onFrame is a helper (${member.repeats})`, member.repeats >= 1 && !server.keepsParts(census, member));
    // ...nor one tucked into a function a template's ${…} makes and never calls.
    const inTemplate = server.sceneCensus(WATER.replace(/label\(H2, [^)]*\);/, "caption(`${() => label(H2, 'Hydrogen')}`);"));
    check(`a function made inside a template's \${…} is a helper (${inTemplate.repeats})`, inTemplate.repeats >= 1 && !server.keepsParts(census, inTemplate));
    // A call written inside a string builds nothing: a caption cannot stand in for a dropped shape.
    const worded = server.sceneCensus(WATER.replace(/const H2 = [^;]*;/, "const H2 = null; caption('box (the lid) and sphere (the ball)');"));
    check(`shapes named in a caption are not counted (${worded.shapes} of ${census.shapes})`, worded.shapes === census.shapes - 1 && !server.keepsParts(census, worded));
    // ...but a template's ${…} is code, and what it calls is built.
    const templated = server.sceneCensus(WATER.replace(/const H2 = ([^;]*);/, 'const H2 = null; caption(`${(label($1, \'Second\'), \'Two\')}`);'));
    check(`a shape and label inside a template's \${…} are counted (${templated.shapes} shapes, ${templated.labels} labels)`, templated.shapes === census.shapes && templated.labels === census.labels + 1);
    // A brief with blank lines is told from code at once (the line prefix stays
    // on its line). No clock: the suite's time limit is the bound. A prefix of
    // `^\s*` runs on over every blank line after each line start, so it takes
    // time in the square of the lines: 16,000 took 0.3 s, so 2,000,000
    // would take over an hour, far past run-gates.mjs's 900 s. This one takes about 10 ms.
    const blanks = 'Use sphere( and label(' + '\n'.repeat(2_000_000) + 'Views: side.';
    check('a brief padded with 2,000,000 blank lines is a brief', [server.isSceneCode(blanks), client.isSceneCode(blanks)].every(v => v === false));
    // A redraw that moves a labelled part into a helper it never calls keeps its call-site counts.
    const hidden = server.sceneCensus(WATER.replace(/label\(H2, [^)]*\);/, "function addSecond() { label(H2, 'Hydrogen'); }"));
    check(`a redraw with a helper or loop of its own is not kept (${JSON.stringify(hidden)})`, hidden.repeats === 1 && !server.keepsParts(census, hidden));
    // ...nor one that hides it in an object: a method, a property or an assignment.
    const tucked = [
        "const parts = {\n    addSecond() {\n        label(H2, 'Hydrogen');\n    }\n};",
        "const parts = { addSecond: () => { label(H2, 'Hydrogen'); } };",
        "const parts = { 'addSecond': function () { label(H2, 'Hydrogen'); } };",
        "const parts = {}; parts.addSecond = () => label(H2, 'Hydrogen');",
        "const parts = {\n    'addSecond'() {\n        label(H2, 'Hydrogen');\n    }\n};",
        "const key = 'addSecond'; const parts = { [key]() { label(H2, 'Hydrogen'); } };",
        "const parts = {\n    'addSecond'(x = Number(0)) {\n        label(H2, 'Hydrogen');\n    }\n};",
        "const parts = { addSecond: (x = Math.max(0, 1)) => label(H2, 'Hydrogen') };",
        "const addSecond = async x => label(H2, 'Hydrogen');",
        "const parts = { *addSecond() { label(H2, 'Hydrogen'); } };",
        // A group's bracket is not a call's: the helper inside it is stored, not handed over.
        "const parts = {\n    addSecond: (() => {\n        label(H2, 'Hydrogen');\n    })\n};",
        "const addSecond = (x => label(H2, 'Hydrogen'));",
        "const parts = [0, (function () { label(H2, 'Hydrogen'); })];",
    ];
    for (const helperCode of tucked) {
        const c = server.sceneCensus(WATER.replace(/label\(H2, [^)]*\);/, helperCode));
        check(`a redraw that tucks a part into an object's helper is not kept (${c.repeats}): ${helperCode.replace(/\s+/g, ' ').slice(0, 44)}…`, c.repeats >= 1 && !server.keepsParts(census, c));
    }
    // Blocks that are not helpers do not count: an if, a switch, a catch.
    const blocks = server.sceneCensus("if (a) { sphere({r: 1}); } else if (b) { box({size: 1}); } switch (k) { case 1: break; } try { cone({r: 1}); } catch (e) { }");
    check(`if, switch and catch blocks are not helpers (${blocks.repeats})`, blocks.repeats === 0);
    // A function handed straight to onFrame is its callback, however written.
    const callbacks = server.sceneCensus("const a = sphere({r: 1}); onFrame(function (t) { a.position.x = Math.sin(t); }); onFrame(t => { a.position.y = Math.cos(t); }); onFrame(async (t) => { a.position.z = Math.max(0, t); });");
    check(`onFrame's callback is not a helper, written as a function, a bare arrow or an async arrow (${callbacks.repeats})`, callbacks.repeats === 0);
    const twin = client.sceneTwin(WATER);
    check(`the text twin has the title, the named parts and the caption (${JSON.stringify(twin)})`,
        twin.title === 'A water molecule' && twin.lines?.[0] === 'Oxygen, Hydrogen' && /104\.5°/.test(twin.lines?.[1] ?? ''));
    const pointed = client.sceneTwin(`title('Earth'); const e = sphere({r: 1}); label([0, 1.2, 0], 'North pole'); label(e, 'Earth'); caption(t < 3 ? 'The closed box' : 'Opened: what is inside');`);
    check(`the twin keeps names on points and both sides of a conditional caption (${JSON.stringify(pointed)})`,
        pointed.lines?.[0] === 'North pole, Earth' && pointed.lines?.includes('The closed box') && pointed.lines?.includes('Opened: what is inside'));
    const nested = client.sceneTwin("title(`Shells`); const p = sphere({r: 1}); label(p, `Shell ${n ? `n=${n}` : 'unknown'}`); caption(`Level ${k}`);");
    check(`a template inside a template's \${…} is one … (${JSON.stringify(nested)})`, nested.lines?.[0] === 'Shell …' && nested.lines?.[1] === 'Level …');
    const commented = client.sceneTwin("title('Stages'); const e = sphere({r: 1}); label(e, 'Earth'); caption(t < 3 /* Earth's stage */ ? 'Before' : 'After'); // the Moon's turn\ncaption('Later');");
    check(`a comment's apostrophe opens no string (${JSON.stringify(commented)})`,
        JSON.stringify(commented.lines) === JSON.stringify(['Earth', 'Before', 'After', 'Later']));
    const spacedTwin = client.sceneTwin("title ('Ball'); const b = sphere ({r: 1}); label (b, 'Ball');");
    check(`calls with a space before the bracket are read (${JSON.stringify(spacedTwin)})`, spacedTwin.title === 'Ball' && spacedTwin.lines?.[0] === 'Ball');
    // A comment inside a template's ${…} is skipped: its apostrophe opens no string.
    const tplComment = client.sceneTwin("title('Crust'); const p = sphere({r: 1}); label(p, `Layer ${1 /* Earth's crust */}`); label([0, 1, 0], 'Top');");
    check(`a comment inside \${…} opens no string (${JSON.stringify(tplComment)})`, tplComment.lines?.[0] === 'Layer …, Top');
    const tplFrame = ORBIT.replace('onFrame((t) => {', "onFrame((t) => {\n    caption(`At ${t.toFixed(1) /* Earth's time */} s`);\n    earth.position.x += 0.1;");
    check('a comment inside ${…} in onFrame still lets += be seen', server.sceneProblems(tplFrame).some(p => /\+= or -=/.test(p)), JSON.stringify(server.sceneProblems(tplFrame)));
    // Escapes are read as JavaScript reads them: a unicode escape is its letter.
    const bs = '\\';
    const escaped = client.sceneTwin(`title('Angles'); const p = sphere({r: 1}); label(p, '${bs}u03b1 and ${bs}u{3b2}'); label([0, 1, 0], 'x${bs}x3d1'); caption('Earth${bs}'s turn, one ${bs}${'\n'}line');`);
    check(`escapes read as JavaScript reads them (${JSON.stringify(escaped)})`,
        escaped.lines?.[0] === `${String.fromCharCode(0x3b1)} and ${String.fromCharCode(0x3b2)}, x=1` && escaped.lines?.[1] === "Earth's turn, one line");
    // The line and paragraph separators continue a line too.
    const separated = client.sceneTwin(`title('Seps'); const p = sphere({r: 1}); label(p, 'one ${bs}${String.fromCharCode(0x2028)}line'); label([0, 1, 0], 'two ${bs}${String.fromCharCode(0x2029)}lines');`);
    check(`a backslash before U+2028 or U+2029 continues the line (${JSON.stringify(separated)})`, separated.lines?.[0] === 'one line, two lines');
    // No clock: the suite's time limit is the bound. run-gates.mjs gives a
    // browser suite 900 s; the reader before a399405 took 15 s on 4,096 spaces
    // and over 120 s on 16,384, so on 200,000 it would not finish inside it.
    // This reader takes about 10 ms.
    const open = `title('Blank'); sphere({r:1}); label(${' '.repeat(200_000)});`;
    check('an unfinished label() with 200,000 spaces is read', client.sceneTwin(open).title === 'Blank');

    // The reader takes a fence tag in any case (registry.ts lower-cases it),
    // so the prose audit and a model reading the lesson back must too.
    const upper = 'Some prose.\n\n```SCENE-3D\nconst x = 2; const y = 3;\nsphere({r: x});\n```\n\nMore prose.';
    const { specFencesForReading } = await mod('server/specFences.js');
    const read = specFencesForReading(upper);
    check(`an upper-case 3D fence reads back as its placeholder (${JSON.stringify(read)})`, read.includes('[visual]') && !/const x/.test(read));
    // The reader reads the whole tag (Markdown.tsx `[\w-]+`): `scene3d-example` is code it shows.
    const example = upper.replace('SCENE-3D', 'SCENE3D-example');
    check('a fence tagged scene3d-example stays code read back', /const x/.test(specFencesForReading(example)));
    const fenceSrc = /^export const SPEC_FENCE_RE = \/(.*)\/([a-z]*);$/m.exec(readFileSync(join(ROOT, 'server/feedQuality.js'), 'utf8'));
    const specFence = fenceSrc && new RegExp(fenceSrc[1], fenceSrc[2]);
    check('the prose audit strips an upper-case 3D fence', !!specFence && !/const x/.test(upper.replace(specFence, '')));
    check('...and keeps a fence tagged scene3d-example', !!specFence && /const x/.test(example.replace(specFence, '')));

    section('three.js as one classic script');
    const three = await buildThreeClassic();
    check(`it is one script that names THREE (${Math.round(three.code.length / 1024)} KiB)`, /var THREE\s*=/.test(three.code.slice(0, 200)) && three.code.length > 300_000);
    check('it cannot end its <script> element early', !/<\/script/i.test(three.code) && !three.code.includes('<!--'));

    // ---- 2. the real renderer in a real browser ----
    section('the real renderer in a browser');
    let browserPath = null;
    try { browserPath = findBrowser(value('--browser')); } catch (err) {
        if (process.env.CI) check('a browser to run in', false, err.message);
        else console.log(`  SKIPPED: ${err.message}`);
    }
    if (browserPath) await inBrowser(browserPath, three.code);
} finally {
    removeScratch(scratch);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

async function inBrowser(browserPath, threeCode) {
    const site = join(scratch, 'site');
    mkdirSync(site, { recursive: true });
    const entry = join(scratch, 'entry.ts');
    writeFileSync(entry, `
        import render from ${JSON.stringify(posix(join(ROOT, 'src/components/visuals/renderScene3d.ts')))};
        import { readVisualPalette } from ${JSON.stringify(posix(join(ROOT, 'src/components/visuals/palette.ts')))};
        const w = window as any;
        w.__render = async (code: string, o: { width: number; dark: boolean; still?: boolean; maxHeight?: number }) => {
            if (w.__dispose) { w.__dispose(); w.__dispose = null; }
            const host = document.getElementById('host')!;
            host.replaceChildren();
            host.style.width = o.width + 'px';
            const palette = readVisualPalette(o.dark ? 'dark:' : 'light:');
            document.body.style.background = palette.bg;
            // As the app's own \`.dark { color-scheme: dark }\` (index.css): a frame
            // whose document names another scheme gets an opaque backdrop.
            document.documentElement.style.colorScheme = o.dark ? 'dark' : 'light';
            w.__bg = palette.bg;
            w.__held = null; w.__paused = null;
            const ctx = { isDark: o.dark, palette, width: o.width, still: o.still, keep: new Map(),
                ...(o.maxHeight ? { thumbnail: true, maxHeight: o.maxHeight } : {}),
                onStill: (play: () => void) => { w.__held = play; }, onPaused: (play: () => void) => { w.__paused = play; } };
            try { w.__dispose = await render(host, code, ctx as never); return 'ok'; }
            catch (e) { return 'ERR ' + (e as Error).message; }
        };
        w.__ready = true;`);
    // The renderer's own modules, but for a brief resolver (a scene here is
    // always drawn code), the app's translations (the words pass through),
    // and three.js, which Vite would serve as a virtual module.
    const stubs = {
        i18n: 'export default { t: (k) => k };',
        resolveBrief: 'export const resolveVisualSpec = async (_kind, code) => { window.__resolved = (window.__resolved || 0) + 1; return code; };',
        three: `export default ${JSON.stringify(threeCode)};`,
    };
    await esbuild.build({
        entryPoints: [entry], bundle: true, format: 'iife', platform: 'browser', outfile: join(site, 'page.js'),
        nodePaths: [join(ROOT, 'node_modules')], logLevel: 'silent',
        plugins: [{
            name: 'stubs',
            setup(b) {
                b.onResolve({ filter: /^(?:\.\.\/)+i18n$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
                b.onResolve({ filter: /^\.\/resolveBrief$/ }, () => ({ path: 'resolveBrief', namespace: 'stub' }));
                b.onResolve({ filter: /^virtual:three-classic$/ }, () => ({ path: 'three', namespace: 'stub' }));
                b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({ contents: stubs[a.path], loader: 'js' }));
            },
        }],
    });
    // A lesson column: text above and below the scene, taller than the window.
    const page = '<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">'
        + '<style>body{margin:0;font-family:system-ui}.pad{height:520px}#host{margin:0 auto;max-width:100%}</style>'
        + '<div class=pad></div><div id=host></div><div class=pad></div><div class=pad></div><script src="/page.js"></script>';
    writeFileSync(join(site, 'index.html'), page);
    const http = createServer((req, res) => {
        const path = new URL(req.url, 'http://x').pathname;
        if (path === SANDBOX_FRAME_PATH) {
            res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': SANDBOX_FRAME_CSP, 'cache-control': 'no-cache' });
            return res.end(SANDBOX_FRAME_HTML);
        }
        if (path === '/' || path === '/page.js') {
            res.writeHead(200, { 'content-type': path === '/' ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8' });
            return res.end(require('node:fs').readFileSync(join(site, path === '/' ? 'index.html' : 'page.js')));
        }
        res.writeHead(404); res.end();
    });
    await new Promise((r) => http.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${http.address().port}/`;

    // The software WebGL renderer allowed: a CI runner has no graphics card.
    // The scene's frame kept in the page's process: the browser gives a
    // sandboxed frame a process of its own, and DevTools' phone emulation does
    // not reach into one. Measured in Edge at 390px and scale 2: the frame
    // laid itself out 179px wide in a 358px box (the scale applied twice), saw
    // a hover-capable mouse, and took no emulated touch. A real phone's frame
    // is the width of its box (checked below, so a browser that changes this
    // fails here rather than measuring half a phone).
    const browser = await openBrowser(browserPath, { width: 1280, height: 900, scale: 1, flags: ['--enable-unsafe-swiftshader', '--disable-features=IsolateSandboxedIframes'] });
    const { send, evaluate } = browser;
    try {
        const open = async ({ width = 1280, height = 900, scale = 1, touch = false, reduce = false } = {}) => {
            await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: touch });
            await send('Emulation.setTouchEmulationEnabled', touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
            await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduce ? 'reduce' : 'no-preference' }] });
            await send('Page.navigate', { url: 'about:blank' });
            await send('Page.navigate', { url });
            for (let i = 0; i < 100; i++) { await sleep(100); if (await evaluate('window.__ready === true').catch(() => false)) return; }
            throw new Error('the page did not load');
        };
        const webgl = await (async () => { await open(); return evaluate(`!!document.createElement('canvas').getContext('webgl2')`); })();
        check('the browser can draw WebGL 2 (software or not)', webgl === true);
        if (!webgl) return;

        // The visible scene's frame: a frame the browser runs in its own
        // process is a target to attach to; one in the page's process is
        // reached through a world of the gate's own in it. Either way only
        // its DOM is read, never the drawing's variables.
        const frame = async () => {
            for (let i = 0; i < 60; i++) {
                const { targetInfos } = await send('Target.getTargets');
                const t = targetInfos.filter((x) => x.type === 'iframe' && x.url.endsWith(SANDBOX_FRAME_PATH)).pop();
                let run = null;
                if (t) {
                    const { sessionId } = await send('Target.attachToTarget', { targetId: t.targetId, flatten: true });
                    run = async (expression) => {
                        const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
                        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
                        return r.result.value;
                    };
                } else {
                    const { frameTree } = await send('Page.getFrameTree');
                    const f = (frameTree.childFrames ?? []).map((c) => c.frame).filter((x) => x.url.endsWith(SANDBOX_FRAME_PATH)).pop();
                    if (f) {
                        const { executionContextId } = await send('Page.createIsolatedWorld', { frameId: f.id, worldName: 'scene3d-gates' });
                        run = async (expression) => {
                            const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, contextId: executionContextId });
                            if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
                            return r.result.value;
                        };
                    }
                }
                // Drawn: the stage has its canvas and its height, and the labels have been placed.
                if (run && await run(`!!document.querySelector('#s3-stage canvas') && !!document.getElementById('s3-stage').style.height`).catch(() => false)) {
                    await sleep(400);
                    return run;
                }
                await sleep(150);
            }
            throw new Error('the scene\'s frame never drew');
        };
        const draw = async (code, o) => {
            const r = await evaluate(`window.__render(${JSON.stringify(code)}, ${JSON.stringify(o)})`);
            return r;
        };
        // Where the frame and its stage are, in the document's coordinates (a screenshot's clip).
        const boxes = async (run) => {
            await evaluate(`document.querySelector('#host iframe').scrollIntoView({ block: 'center' })`);
            await sleep(150);
            const f = await evaluate(`(() => { const r = document.querySelector('#host iframe').getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height, vx: r.left, vy: r.top }; })()`);
            const s = await run(`(() => { const r = document.getElementById('s3-stage').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
            return { frame: f, stage: { x: f.x + s.x, y: f.y + s.y, w: s.w, h: s.h, vx: f.vx + s.x, vy: f.vy + s.y } };
        };
        const shot = async (b) => (await send('Page.captureScreenshot', { format: 'png', clip: { x: b.x, y: b.y, width: b.w, height: b.h, scale: 1 } })).data;
        // Read in the page itself: how much of a picture is not the page's own
        // colour, and how much of it differs from another picture.
        const pixels = (a, b = null) => evaluate(`(async () => {
            const read = async (data) => { const im = await createImageBitmap(await (await fetch('data:image/png;base64,' + data)).blob());
                const c = new OffscreenCanvas(im.width, im.height), g = c.getContext('2d'); g.drawImage(im, 0, 0); return { d: g.getImageData(0, 0, im.width, im.height).data, w: im.width }; };
            const bg = window.__bg.match(/[0-9a-f]{2}/gi).map((h) => parseInt(h, 16));
            const RA = await read(${JSON.stringify(a)}), A = RA.d, B = ${b ? `(await read(${JSON.stringify(b)})).d` : 'null'};
            let inked = 0, changed = 0, n = 0, minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, light = 0;
            for (let i = 0; i < A.length; i += 4) {
                n++;
                if (Math.abs(A[i] - bg[0]) + Math.abs(A[i + 1] - bg[1]) + Math.abs(A[i + 2] - bg[2]) > 30) {
                    inked++;
                    light += (A[i] + A[i + 1] + A[i + 2]) / 3;
                    const x = (i / 4) % RA.w;
                    if (x < minX) minX = x;
                    if (x > maxX) maxX = x;
                    const y = Math.floor(i / 4 / RA.w);
                    if (y < minY) minY = y;
                    if (y > maxY) maxY = y;
                }
                if (B && B.length === A.length && Math.abs(A[i] - B[i]) + Math.abs(A[i + 1] - B[i + 1]) + Math.abs(A[i + 2] - B[i + 2]) > 30) changed++;
            }
            // span: the share of the picture's width between its first and last drawn column;
            // tall: the same down its height; light: how bright the drawn pixels are on average, 0 to 255.
            return { inked: inked / n, changed: changed / n, span: maxX >= minX ? (maxX - minX + 1) / RA.w : 0,
                tall: maxY >= minY ? (maxY - minY + 1) / (A.length / 4 / RA.w) : 0, light: inked ? light / inked : 0 };
        })()`);
        // How many pixels inside each box differ between two pictures of one size.
        const differIn = (a, b, rects) => evaluate(`(async () => {
            const read = async (data) => { const im = await createImageBitmap(await (await fetch('data:image/png;base64,' + data)).blob());
                const c = new OffscreenCanvas(im.width, im.height), g = c.getContext('2d'); g.drawImage(im, 0, 0); return { d: g.getImageData(0, 0, im.width, im.height).data, w: im.width, h: im.height }; };
            const A = await read(${JSON.stringify(a)}), B = await read(${JSON.stringify(b)});
            return ${JSON.stringify(rects)}.map((r) => {
                let n = 0;
                for (let y = Math.max(0, Math.floor(r.t)); y < Math.min(A.h, Math.ceil(r.b)); y++)
                    for (let x = Math.max(0, Math.floor(r.l)); x < Math.min(A.w, Math.ceil(r.r)); x++) {
                        const i = (y * A.w + x) * 4;
                        if (Math.abs(A.d[i] - B.d[i]) + Math.abs(A.d[i + 1] - B.d[i + 1]) + Math.abs(A.d[i + 2] - B.d[i + 2]) > 30) n++;
                    }
                return n;
            });
        })()`);
        // The box round every pixel that differs between two pictures of one size, or null.
        const differBox = (a, b) => evaluate(`(async () => {
            const read = async (data) => { const im = await createImageBitmap(await (await fetch('data:image/png;base64,' + data)).blob());
                const c = new OffscreenCanvas(im.width, im.height), g = c.getContext('2d'); g.drawImage(im, 0, 0); return { d: g.getImageData(0, 0, im.width, im.height).data, w: im.width }; };
            const A = await read(${JSON.stringify(a)}), B = await read(${JSON.stringify(b)});
            let l = Infinity, r = -1, t = Infinity, bt = -1;
            for (let i = 0; i < A.d.length; i += 4) if (Math.abs(A.d[i] - B.d[i]) + Math.abs(A.d[i + 1] - B.d[i + 1]) + Math.abs(A.d[i + 2] - B.d[i + 2]) > 30) {
                const x = (i / 4) % A.w, y = Math.floor(i / 4 / A.w);
                l = Math.min(l, x); r = Math.max(r, x + 1); t = Math.min(t, y); bt = Math.max(bt, y + 1);
            }
            return r < 0 ? null : { l, r, t, b: bt };
        })()`);
        const keep = (name, data) => { if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(data, 'base64')); } };
        const pct = (x) => `${(x * 100).toFixed(1)}%`;
        // What the reader sees inside the frame: its words, its labels, its buttons.
        const read = (run) => run(`(() => {
            const lab = [...document.querySelectorAll('.s3-label')].filter((l) => l.style.display !== 'none');
            const rects = lab.map((l) => l.querySelector('span').getBoundingClientRect());
            let overlaps = 0;
            for (let i = 0; i < rects.length; i++) for (let j = 0; j < i; j++) { const a = rects[i], b = rects[j];
                if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) overlaps++; }
            const st = document.getElementById('s3-stage').getBoundingClientRect();
            return {
                title: document.getElementById('s3-title').hidden ? null : document.getElementById('s3-title').textContent,
                caption: document.getElementById('s3-caption').textContent,
                labels: lab.map((l) => l.textContent.replace(/\\s+/g, ' ')), overlaps,
                lines: lab.map((l) => Math.round(l.querySelector('span').getBoundingClientRect().height / parseFloat(getComputedStyle(l.querySelector('span')).lineHeight))),
                dimmed: lab.filter((l) => parseFloat(l.style.opacity || '1') < 0.9).map((l) => l.textContent.replace(/\\s+/g, ' ')),
                inside: rects.every((r) => r.left >= st.left - 1 && r.right <= st.right + 1 && r.top >= st.top - 1 && r.bottom <= st.bottom + 1),
                smallest: Math.min(...lab.map((l) => parseFloat(getComputedStyle(l.querySelector('span')).fontSize))),
                labelInk: lab.length ? getComputedStyle(lab[0].querySelector('span')).color : null,
                views: [...document.querySelectorAll('#s3-views button')].map((b) => b.textContent + (b.getAttribute('aria-pressed') === 'true' ? '*' : '')),
                cut: [...document.querySelectorAll('#s3-views button')].filter((b) => b.scrollWidth > b.clientWidth + 1 || b.scrollHeight > b.clientHeight + 1).map((b) => b.textContent),
                viewHeight: document.querySelector('#s3-views button')?.getBoundingClientRect().height ?? 0,
                play: !!document.getElementById('s3-playmotion'),
                error: document.getElementById('s3-error')?.textContent ?? null,
            };
        })()`);
        const frameState = () => evaluate(`(() => { const f = document.querySelector('#host iframe'); return f ? { h: f.getBoundingClientRect().height, inert: f.inert, held: !!window.__held } : null; })()`);

        // ---- a still structure, on a desktop ----
        for (const dark of [false, true]) {
            const theme = dark ? 'dark' : 'light';
            section(`a molecule to turn, 720px wide, ${theme}`);
            await open();
            const r = await draw(WATER, { width: 720, dark, still: true });
            check(`it draws (${r})`, r === 'ok');
            if (r !== 'ok') continue;
            const run = await frame();
            const fs = await frameState();
            check(`its frame stands at its own height, within a card (${fs.h}px)`, fs.h >= 300 && fs.h <= 680);
            check('a scene that does not move is there to turn at once: no Play holds it', !fs.held && !fs.inert);
            const seen = await read(run);
            check(`its title, caption and three labels show (${JSON.stringify({ t: seen.title, c: seen.caption, l: seen.labels })})`,
                seen.title === 'A water molecule' && /104\.5°/.test(seen.caption) && seen.labels.length === 3);
            check(`its labels sit inside the stage, apart, at 12px or more (${seen.overlaps} overlapping, smallest ${seen.smallest}px)`,
                seen.inside && seen.overlaps === 0 && seen.smallest >= 12);
            // From the front every atom is in plain sight: none of the labels is
            // dimmed as hidden (a bond inside an atom is not something in front of it).
            check(`no label of a part in plain sight is dimmed as hidden (${JSON.stringify(seen.dimmed)})`, seen.dimmed.length === 0);
            check(`one button per view, the first chosen, a finger tall (${seen.views.join(', ')}; ${seen.viewHeight}px)`,
                seen.views.join() === 'Front*,Above' && seen.viewHeight >= 36);
            if (dark) {
                const ink = (await read(run)).labelInk.match(/\d+/g).map(Number);
                check(`a label's words are light on the dark page (${ink.slice(0, 3)})`, ink[0] + ink[1] + ink[2] > 600);
            }
            const b = await boxes(run);
            const front = await shot(b.stage);
            keep(`water-720-${theme}`, await shot(b.frame));
            const p0 = await pixels(front);
            check(`the stage shows the molecule (${pct(p0.inked)} of it drawn)`, p0.inked > 0.04);
            // ...on the page's own paper: a frame painting its own backdrop (a
            // white stage on a dark page) reads as almost all "drawn".
            check(`...on the page's own colour, not a backdrop of the frame's (${pct(1 - p0.inked)} is paper)`, p0.inked < 0.5);
            await run(`[...document.querySelectorAll('#s3-views button')][1].click()`);
            await sleep(1100);
            const above = await shot(b.stage);
            const p1 = await pixels(front, above);
            const after = await read(run);
            check(`the Above button turns the camera to look down (${pct(p1.changed)} of the stage changed; ${after.views.join(', ')})`,
                p1.changed > 0.01 && after.views.join() === 'Front,Above*');
            keep(`water-720-${theme}-above`, await shot(b.frame));
            if (!dark) {
                // From the keyboard as a reader gets there: Tab lands on the stage, the frame's first stop.
                const key = async (k, code, vk) => { for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: k, code, windowsVirtualKeyCode: vk }); };
                await evaluate(`document.activeElement && document.activeElement.blur && document.activeElement.blur()`);
                await key('Tab', 'Tab', 9);
                await sleep(150);
                const focused = await run(`document.activeElement && document.activeElement.id`);
                for (let i = 0; i < 3; i++) await key('ArrowLeft', 'ArrowLeft', 37);
                await sleep(300);
                const turned = await pixels(above, await shot(b.stage));
                const free = await read(run);
                check(`Tab reaches the stage, the arrow keys turn it, and no view button stays chosen (${focused}; ${pct(turned.changed)} changed; ${free.views.join(', ')})`,
                    focused === 's3-stage' && turned.changed > 0.01 && free.views.join() === 'Front,Above');
            }
        }

        // ---- a moving scene ----
        section('a moving scene waits under Play, then moves');
        await open();
        let r = await draw(ORBIT, { width: 720, dark: false, still: true });
        check(`it draws (${r})`, r === 'ok');
        if (r === 'ok') {
            const run = await frame();
            const fs = await frameState();
            check('it arrives held, under the host\'s Play, and takes no input until then', fs.held && fs.inert);
            const b = await boxes(run);
            const a0 = await shot(b.stage); await sleep(700);
            const a1 = await shot(b.stage);
            const still = await pixels(a0, a1);
            check(`held, it does not move (${pct(still.changed)} changed in 0.7 s)`, still.changed < 0.002);
            const seen = await read(run);
            check(`held on a picture with its parts named (${seen.labels.join(', ')}; ${seen.caption})`, seen.labels.length === 2 && seen.caption.length > 0);
            keep('orbit-720-held', await shot(b.frame));
            await evaluate('window.__held()');
            await sleep(300);
            const m0 = await shot(b.stage); await sleep(700);
            const moving = await pixels(m0, await shot(b.stage));
            check(`after Play the Earth moves along its orbit (${pct(moving.changed)} changed in 0.7 s)`, moving.changed > 0.002);
            // A tap on the running scene stops it, as a tap on a video does:
            // a real mouse press and release where it is drawn, not a drag.
            const tx = b.stage.vx + b.stage.w / 2, ty = b.stage.vy + b.stage.h / 2;
            for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: tx, y: ty, button: 'left', clickCount: 1 });
            await sleep(400);
            const t0 = await shot(b.stage); await sleep(700);
            const tapped = await pixels(t0, await shot(b.stage));
            const paused = await evaluate('!!window.__paused');
            check(`a tap on the moving scene pauses it, with Play to go on (${paused}; ${pct(tapped.changed)} changed in 0.7 s)`, paused && tapped.changed < 0.002);
        }
        // The reader asked for less motion: a moving scene waits on a Play of its own.
        await open({ reduce: true });
        r = await draw(ORBIT, { width: 720, dark: false });
        if (r === 'ok') {
            const run = await frame();
            const seen = await read(run);
            const b = await boxes(run);
            const a0 = await shot(b.stage); await sleep(700);
            const still = await pixels(a0, await shot(b.stage));
            check(`with less motion asked for, it waits with a Play of its own (${seen.play}; ${pct(still.changed)} changed)`, seen.play && still.changed < 0.002);
        } else check(`with less motion asked for it still draws (${r})`, false);

        // ---- which way a helix winds ----
        section('a double strand from the kit\'s helix()');
        await open();
        r = await draw(HELIX, { width: 300, still: true });
        check(`it draws (${r})`, r === 'ok');
        if (r === 'ok') {
            const seen = await read(await frame());
            check(`both strands wind right-handed, as DNA does, and negative turns left, as smoothly (${seen.caption})`, seen.caption === 'right, right, left in 96');
        }

        // ---- a wide, crowded scene on a phone card ----
        section('a wide scene with six names on a 300px card, dark');
        await open();
        r = await draw(WIDE, { width: 300, dark: true, still: true });
        check(`it draws (${r})`, r === 'ok');
        if (r === 'ok') {
            const run = await frame();
            const seen = await read(run);
            check(`its six labels sit inside the stage, apart (${seen.overlaps} overlapping; ${seen.labels.join(', ')})`,
                seen.inside && seen.overlaps === 0 && seen.labels.length === 6);
            const b = await boxes(run);
            keep('wide-300-dark', await shot(b.frame));
            // The scene, without its words, fills the stage's width: room held
            // for the widest label on both sides once left it a third.
            await run(`document.getElementById('s3-labels').style.visibility = 'hidden'; document.getElementById('s3-turn')?.remove()`);
            const bare = await pixels(await shot(b.stage));
            check(`the scene spans most of the stage's width (${pct(bare.span)})`, bare.span >= 0.7);
        }
        await open();
        r = await draw(CROWD, { width: 300, dark: true, still: true });
        check(`four names on close points draw (${r})`, r === 'ok');
        if (r === 'ok') {
            const run = await frame();
            const seen = await read(run);
            check(`...their words move apart (${seen.overlaps} overlapping; ${seen.labels.join(', ')})`, seen.inside && seen.overlaps === 0 && seen.labels.length === 4);
            // Words that had to stand off their point keep a line to its dot:
            // a column of moved words with no lines reads as a list.
            const leads = await leadFacts(run);
            check(`every label whose words stand off its point has a line to it (${leads.led} of ${leads.off})`, leads.off >= 2 && leads.led === leads.off);
            check(`...and no dot sits on another label's words (${leads.covered})`, leads.covered === 0);
            keep('crowd-300-dark', await shot((await boxes(run)).frame));
        }
        await open();
        r = await draw(SLAB, { width: 300, dark: true, still: true });
        check(`six names crowded over one edge of a plate draw (${r})`, r === 'ok');
        if (r === 'ok') {
            const run = await frame();
            const seen = await read(run);
            check(`...their words stay on the stage and apart (${seen.overlaps} overlapping; ${seen.labels.join(', ')})`, seen.inside && seen.overlaps === 0 && seen.labels.length === 6);
            const leads = await leadFacts(run);
            check(`...no dot sits on another label's words (${leads.covered})`, leads.covered === 0);
            check(`...and words off their point keep a line to it (${leads.led} of ${leads.off})`, leads.led === leads.off);
            keep('slab-300-dark', await shot((await boxes(run)).frame));
        }
        // Words moved off a dot stand beside the other named parts, not on
        // them. The Earth drawn blue and then red: the pixels that differ are
        // the Earth, and no name but its own may cover them.
        await open();
        r = await draw(PHASES('blue'), { width: 300, dark: true, still: true });
        check(`a crowded orbit on a 300px card draws (${r})`, r === 'ok');
        if (r === 'ok') {
            const run = await frame();
            const words = await run(`(() => { const st = document.getElementById('s3-stage').getBoundingClientRect();
                return [...document.querySelectorAll('.s3-label')].filter((l) => l.style.display !== 'none').map((l) => {
                    const s = l.querySelector('span').getBoundingClientRect();
                    return { text: l.textContent, l: s.left - st.left, r: s.right - st.left, t: s.top - st.top, b: s.bottom - st.top };
                }); })()`);
            const b = await boxes(run);
            keep('phases-300-dark', await shot(b.frame));
            await run(`document.getElementById('s3-labels').style.visibility = 'hidden'; document.getElementById('s3-turn')?.remove()`);
            const blue = await shot(b.stage);
            await open();
            await draw(PHASES('red'), { width: 300, dark: true, still: true });
            const run2 = await frame();
            await run2(`document.getElementById('s3-labels').style.visibility = 'hidden'; document.getElementById('s3-turn')?.remove()`);
            const red = await shot((await boxes(run2)).stage);
            const others = words.filter((w) => w.text !== 'Earth');
            const under = await differIn(blue, red, others);
            const onEarth = others.filter((w, i) => under[i] > 4).map((w) => w.text);
            check(`...and no other name's words sit on the Earth (${onEarth.join(', ') || 'none'}; ${under.reduce((s, n) => s + n, 0)} px under words)`,
                (await differIn(blue, red, [{ l: 0, t: 0, r: 9999, b: 9999 }]))[0] > 50 && onEarth.length === 0);
        }
        // The line back to a moved name's own point does not run over another
        // named part: it reads as naming that part, or as a piece of it. The
        // Sun drawn yellow and then red: the box round what differs is the Sun.
        const crossed = [];
        let sunFound = true, seasonsDrawn = 0, juneShown = 0, withLines = 0;
        for (const a of SEASONS_AT) {
            await open();
            if (await draw(SEASONS(a, 'yellow'), { width: 300, dark: true, still: true }) === 'ok') seasonsDrawn++;
            const run = await frame();
            const leads = await run(`(() => { const st = document.getElementById('s3-stage').getBoundingClientRect();
                return [...document.querySelectorAll('.s3-label')].filter((l) => l.style.display !== 'none' && l.querySelector('b').style.display === 'block').map((l) => {
                    const d = l.querySelector('i').getBoundingClientRect(), s = l.querySelector('span').getBoundingClientRect();
                    const x = (d.left + d.right) / 2, y = (d.top + d.bottom) / 2;
                    return { text: l.textContent, x: x - st.left, y: y - st.top, ex: Math.max(s.left, Math.min(s.right, x)) - st.left, ey: Math.max(s.top, Math.min(s.bottom, y)) - st.top };
                }); })()`);
            if ((await read(run)).labels.includes('June')) juneShown++;
            if (leads.length) withLines++;
            const b = await boxes(run);
            keep(`seasons-300-dark-${a}`, await shot(b.frame));
            const bare = `document.getElementById('s3-labels').style.visibility = 'hidden'; document.getElementById('s3-turn')?.remove()`;
            await run(bare);
            const yellow = await shot(b.stage);
            await open();
            await draw(SEASONS(a, 'red'), { width: 300, dark: true, still: true });
            const run2 = await frame();
            await run2(bare);
            const sun = await differBox(yellow, await shot((await boxes(run2)).stage));
            if (!sun || sun.r - sun.l < 20) { sunFound = false; continue; }
            const cx = (sun.l + sun.r) / 2, cy = (sun.t + sun.b) / 2, rad = (sun.r - sun.l) / 2 - 2;
            const inSun = (x, y) => Math.hypot(x - cx, y - cy) < rad;
            for (const l of leads) {
                // A point that itself lies over the Sun has no way off it but across.
                if (inSun(l.x, l.y)) continue;
                for (let k = 1; k < 40; k++) if (inSun(l.x + (l.ex - l.x) * k / 40, l.y + (l.ey - l.y) * k / 40)) { crossed.push(`${l.text} at ${a}`); break; }
            }
        }
        check(`an Earth passing its marked months on a 300px card draws, its Sun found (${seasonsDrawn} of ${SEASONS_AT.length})`, seasonsDrawn === SEASONS_AT.length && sunFound);
        check(`...and no name's line runs across the Sun (${crossed.join(', ') || 'none'}; lines read in ${withLines}, June shown in ${juneShown})`,
            crossed.length === 0 && withLines === SEASONS_AT.length && juneShown === SEASONS_AT.length);
        // A name moved off its point never stands against another name's dot
        // (within 12 px of it, and nearer than to its own): it reads as that
        // part's name. In every view, in the order a reader presses them;
        // with less motion a view lands at once, whatever the machine's speed.
        const misread = [];
        let platesDrawn = 0, moved = 0;
        for (const width of [300, 640]) {
            await open({ reduce: true });
            if (await draw(PLATES, { width, dark: true, still: true }) === 'ok') platesDrawn++;
            const run = await frame();
            for (const v of [0, 1, 2, 1, 0]) {
                await run(`document.querySelectorAll('#s3-views button')[${v}].click()`);
                await sleep(200);
                const names = await run(`[...document.querySelectorAll('.s3-label')].filter((l) => l.style.display !== 'none').map((l) => {
                    const d = l.querySelector('i').getBoundingClientRect(), s = l.querySelector('span').getBoundingClientRect();
                    return { text: l.textContent, x: (d.left + d.right) / 2, y: (d.top + d.bottom) / 2, l: s.left, r: s.right, t: s.top, b: s.bottom, line: l.querySelector('b').style.display === 'block' };
                })`);
                keep(`plates-${width}-${v}`, await shot((await boxes(run)).frame));
                const away = (o, n) => Math.hypot(Math.max(n.l - o.x, 0, o.x - n.r), Math.max(n.t - o.y, 0, o.y - n.b));
                for (const n of names.filter((x) => x.line)) {
                    moved++;
                    for (const o of names) if (o !== n && away(o, n) < 12 && away(o, n) < away(n, n)) misread.push(`${n.text} by ${o.text}'s dot at ${width}px, view ${v + 1}`);
                }
            }
        }
        check(`a crowded bend draws on a phone and a wide card (${platesDrawn} of 2)`, platesDrawn === 2);
        check(`...and no moved name stands against another part's dot (${[...new Set(misread)].join('; ') || 'none'}; ${moved} moved names read)`, misread.length === 0 && moved > 0);
        // A long name beside a narrow part on a phone breaks into two lines
        // and stands off the part; on a wide card it keeps one line.
        await open();
        r = await draw(LONGNAME('blue'), { width: 300, dark: true, still: true });
        check(`a long name on a tall, thin part on a 300px card draws (${r})`, r === 'ok');
        if (r === 'ok') {
            const run = await frame();
            const seen = await read(run);
            const words = await run(`(() => { const st = document.getElementById('s3-stage').getBoundingClientRect();
                return [...document.querySelectorAll('.s3-label span')].map((s) => { const r = s.getBoundingClientRect();
                    return { l: r.left - st.left, r: r.right - st.left, t: r.top - st.top, b: r.bottom - st.top }; }); })()`);
            const b = await boxes(run);
            keep('longname-300-dark', await shot(b.frame));
            await run(`document.getElementById('s3-labels').style.visibility = 'hidden'; document.getElementById('s3-turn')?.remove()`);
            const blue = await shot(b.stage);
            await open();
            await draw(LONGNAME('red'), { width: 300, dark: true, still: true });
            const run2 = await frame();
            await run2(`document.getElementById('s3-labels').style.visibility = 'hidden'; document.getElementById('s3-turn')?.remove()`);
            const red = await shot((await boxes(run2)).stage);
            const part = (await differIn(blue, red, [{ l: 0, t: 0, r: 9999, b: 9999 }]))[0];
            const under = (await differIn(blue, red, words))[0];
            check(`...on two lines, inside the stage, its words off the part (${seen.lines.join(',')} lines; ${under} of the part's ${part} px under them)`,
                seen.lines[0] === 2 && seen.inside && part > 200 && under <= 12);
        }
        await open();
        r = await draw(LONGNAME('blue'), { width: 640, dark: true, still: true });
        if (r === 'ok') {
            const seen = await read(await frame());
            check(`...and on one line on a 640px card (${seen.lines.join(',')} lines; ${seen.labels.join(', ')})`, seen.lines[0] === 1 && seen.labels[0] === 'sugar-phosphate backbone');
        } else check(`a long name on a 640px card draws (${r})`, false);
        // Names on parts that each have their own colour: a key under the
        // stage on a phone, names on the model on a wide card.
        const keyFacts = (run) => run(`(() => {
            const key = document.getElementById('s3-key'), st = document.getElementById('s3-stage').getBoundingClientRect();
            const items = key && !key.hidden ? [...key.children].map((s) => ({ text: s.textContent, dot: getComputedStyle(s.querySelector('i')).backgroundColor })) : [];
            const dots = [...document.querySelectorAll('.s3-label')].map((l) => getComputedStyle(l.querySelector('i')).backgroundColor);
            const onModel = [...document.querySelectorAll('.s3-label')].filter((l) => l.style.display !== 'none' && l.offsetParent).length;
            return { items, dots, onModel, below: key && !key.hidden ? key.getBoundingClientRect().top >= st.bottom : false };
        })()`);
        await open();
        r = await draw(KEYED('red'), { width: 300, dark: true, still: true });
        check(`three parts in their own colours on a 300px card draw (${r})`, r === 'ok');
        if (r === 'ok') {
            const run = await frame();
            const k = await keyFacts(run);
            check(`...their names stand in a key under the model, none on it (${k.items.map((i) => i.text).join(', ') || 'no key'}; ${k.onModel} on the model)`,
                k.items.map((i) => i.text).join('|') === 'adenine|thymine|sugar-phosphate backbone' && k.below && k.onModel === 0);
            check(`...each beside a dot in its part's colour (${k.items.map((i) => i.dot).join(', ')})`,
                k.items.length === 3 && k.items.every((i, n) => i.dot === k.dots[n]) && new Set(k.items.map((i) => i.dot)).size === 3);
            keep('key-300-dark', await shot((await boxes(run)).frame));
        }
        await open();
        r = await draw(KEYED('red'), { width: 640, dark: true, still: true });
        if (r === 'ok') {
            const k = await keyFacts(await frame());
            check(`...and on the model on a 640px card (${k.items.length} in a key; ${k.onModel} on the model)`, k.items.length === 0 && k.onModel === 3);
        } else check(`three coloured parts on a 640px card draw (${r})`, false);
        await open();
        r = await draw(KEYED('green'), { width: 300, dark: true, still: true });
        if (r === 'ok') {
            const k = await keyFacts(await frame());
            check(`two parts in one colour keep every name on the model (${k.items.length} in a key; ${k.onModel} on the model)`, k.items.length === 0 && k.onModel === 3);
        } else check(`two parts in one colour on a 300px card draw (${r})`, false);
        // ...and so do parts that onFrame paints one colour after they were named:
        // the key is read from the colours drawn now, not the colours they were named in.
        await open();
        r = await draw(`title('Three coloured parts');
const a = cylinder({r: 0.3, h: 5, at: [-0.7, 0, 0], color: 'green'}); label(a, 'adenine');
const th = cylinder({r: 0.3, h: 5, at: [0, 0, 0], color: 'red'}); label(th, 'thymine');
label(cylinder({r: 0.3, h: 5, at: [0.7, 0, 0], color: 'grey'}), 'sugar-phosphate backbone');
views({'Side': [0, 0, 1]});
loop(4); onFrame((t) => { th.material.color.copy(a.material.color); th.position.y = Math.sin(t * Math.PI / 2); });`, { width: 300, dark: true, still: true });
        if (r === 'ok') {
            const k = await keyFacts(await frame());
            check(`a part repainted by onFrame into another's colour brings the names back onto the model (${k.items.length} in a key; ${k.onModel} on the model)`, k.items.length === 0 && k.onModel === 3);
        } else check(`a part repainted by onFrame on a 300px card draws (${r})`, false);
        await open();
        r = await draw(NUMBERED, { width: 300, dark: true, still: true });
        const nums = r === 'ok' ? await (await frame())("[...document.querySelectorAll('.s3-label span')].map((s) => s.textContent).join(',') + ' / ' + [...document.querySelectorAll('#s3-key span')].map((s) => s.textContent).join(',')") : r;
        check(`many names on parts that share colours are numbers on the model and a list under it (${nums})`,
            nums === '1,2,3,4,5,6,5 / 1nucleus,2nucleolus,3Golgi apparatus,4smooth endoplasmic reticulum,5lysosome,6centriole');
        const front = [];
        for (const color of ['blue', 'green']) {
            await open();
            r = await draw(BEFOREWALL(color), { width: 300, dark: true, still: true });
            if (r !== 'ok') break;
            const run = await frame();
            const at = await run(`(() => { const st = document.getElementById('s3-stage').getBoundingClientRect();
                return [...document.querySelectorAll('.s3-label')].map((l) => { const d = l.querySelector('i').getBoundingClientRect(), w = l.querySelector('span').getBoundingClientRect();
                    return { l: d.left - st.left, r: d.right - st.left, t: d.top - st.top, b: d.bottom - st.top, words: (w.left + w.right) / 2 - st.left }; }); })()`);
            await run(`document.getElementById('s3-labels').style.visibility = 'hidden'; document.getElementById('s3-turn')?.remove()`);
            front.push({ at, png: await shot((await boxes(run)).stage) });
        }
        const onOwn = front.length === 2 ? (await differIn(front[0].png, front[1].png, [front[0].at[0]]))[0] : 0;
        check(`a part before a wall has its dot on itself, not on the wall (${r}; ${onOwn} px of it)`, onOwn >= 40);
        check('...and words at a point right of the middle run to the right', front.length === 2 && front[0].at[1].words > front[0].at[1].r);
        await open();
        r = await draw(ATOMS, { width: 300, dark: true, still: true });
        if (r === 'ok') {
            const k = await keyFacts(await frame());
            check(`atoms named by short symbols keep their names on them (${k.items.length} in a key; ${k.onModel} on the model)`, k.items.length === 0 && k.onModel === 3);
        } else check(`three named atoms on a 300px card draw (${r})`, false);
        await open();
        r = await draw(MADE, { width: 640, dark: false, still: true });
        const made = r === 'ok' ? await (await frame())("document.getElementById('s3-caption').textContent") : r;
        check(`a lathe, a glowing lamp, glass and a hand-made table take their material and the shadow (${made})`, made === 'true,true,true,true,true,true');
        const dots = r === 'ok' ? await (await frame())("[...document.querySelectorAll('.s3-label i')].map((d) => Math.round(d.getBoundingClientRect().top))") : [];
        check(`a vase turned up from its foot is named at its middle, not its foot (${dots.join()})`, Math.abs(dots[0] - dots[2]) < 25);
        if (r === 'ok') keep('made-640', await shot((await boxes(await frame())).frame));
        // Drawn in the page's ink, a moon's unlit half was white on a dark page and read as the lit one.
        await open();
        r = await draw(NIGHT, { width: 300, dark: true, still: true });
        check(`a night side and a black part draw (${r})`, r === 'ok');
        if (r === 'ok') {
            const run = await frame();
            const b = await boxes(run);
            keep('night-300-dark', await shot(b.frame));
            await run(`document.getElementById('s3-labels').style.visibility = 'hidden'; document.getElementById('s3-turn')?.remove()`);
            const p = await pixels(await shot(b.stage));
            check(`...stay dark on the dark page yet show on it (${pct(p.inked)} drawn, brightness ${Math.round(p.light)} of 255)`, p.inked > 0.04 && p.light < 128);
        }
        await open();
        r = await draw(LONGVIEWS, { width: 300, dark: true, still: true });
        check(`three views with long names on a 300px card draw (${r})`, r === 'ok');
        if (r === 'ok') {
            const seen = await read(await frame());
            check(`...and no view's name is cut short (${JSON.stringify(seen.cut)} of ${seen.views.join(', ')})`, seen.views.length === 3 && seen.cut.length === 0);
        }
        // Only what one cannot see through hides a name.
        await open();
        r = await draw(GLASS, { width: 640, dark: true, still: true });
        check(`a part under see-through water and one behind a wall draw (${r})`, r === 'ok');
        if (r === 'ok') {
            const seen = await read(await frame());
            check(`...and only the one behind the wall is dimmed as hidden (${JSON.stringify(seen.dimmed)} of ${seen.labels.join(', ')})`,
                seen.labels.length === 2 && seen.dimmed.length === 1 && seen.dimmed[0] === 'Behind a wall');
        }
        await open();
        r = await draw(INSIDE, { width: 640, dark: true, still: true });
        check(`a name inside a beam and one behind a wall draw (${r})`, r === 'ok');
        if (r === 'ok') {
            const seen = await read(await frame());
            check(`...and only the one behind the wall is dimmed (${JSON.stringify(seen.dimmed)} of ${seen.labels.join(', ')})`,
                seen.labels.length === 2 && seen.dimmed.length === 1 && seen.dimmed[0] === 'Behind the wall');
        }
        await open();
        r = await draw(CORE, { width: 640, dark: true, still: true });
        check(`a name at the centre of a box seen square on draws (${r})`, r === 'ok');
        if (r === 'ok') {
            const seen = await read(await frame());
            check(`...and is not dimmed by the box it is inside (${JSON.stringify(seen.dimmed)} of ${seen.labels.join(', ')})`,
                seen.labels.length === 1 && seen.dimmed.length === 0);
        }
        await open();
        r = await draw(HANDWALL, { width: 640, dark: true, still: true });
        check(`a part behind a hand-built wall with an opacity but not transparent draws (${r})`, r === 'ok');
        if (r === 'ok') {
            const seen = await read(await frame());
            check(`...and its name is dimmed as hidden, as three.js draws that wall solid (${JSON.stringify(seen.dimmed)} of ${seen.labels.join(', ')})`,
                seen.labels.length === 1 && seen.dimmed.length === 1);
        }
        // A dashed line may run off the stage: an axis drawn far into space
        // is a direction, and framing all of it left the orbit small.
        const spanOf = async (code, name) => {
            await open();
            const drawn = await draw(code, { width: 640, dark: true, still: true });
            if (drawn !== 'ok') return { drawn, span: 0, seen: null };
            const run = await frame();
            const seen = await read(run);
            const b = await boxes(run);
            if (name) keep(name, await shot(b.frame));
            await run(`document.getElementById('s3-labels').style.visibility = 'hidden'; document.getElementById('s3-turn')?.remove()`);
            return { drawn, span: (await pixels(await shot(b.stage))).span, seen };
        };
        // Framed round the flight of an attacker and a leaving atom, the molecule stood a
        // sixth of a phone's stage high. A wide, flat model gets a shorter stage instead.
        for (const width of [640, 300]) {
            await open();
            const drawn = await draw(STRIP_SCENE(6), { width, dark: true, still: true });
            if (drawn !== 'ok') { check(`a molecule framed round a long flight draws at ${width}px`, false, drawn); continue; }
            const run = await frame();
            const b = await boxes(run);
            keep(`strip-${width}-dark`, await shot(b.frame));
            await run(`document.getElementById('s3-labels').style.visibility = 'hidden'; document.getElementById('s3-turn')?.remove()`);
            const px = await pixels(await shot(b.stage));
            // On a phone the stage stops at 180 px: the band goes, the
            // molecule stays as wide as before (a shorter flight is the
            // drawer's to make).
            if (width >= 560) {
                check(`a molecule framed round a long flight stands over a third of its shortened stage high at ${width}px, as wide as before (${pct(px.tall)} of ${Math.round(b.stage.h)} px, ${pct(px.span)} wide)`,
                    px.tall >= 0.35 && px.span > 0.5 && b.stage.h < 300);
            } else {
                check(`a molecule framed round a long flight gets a 180 px stage on a phone, as wide as before (${pct(px.tall)} of ${Math.round(b.stage.h)} px, ${pct(px.span)} wide)`,
                    b.stage.h <= 181 && px.span > 0.45);
            }
        }
        const ring = await spanOf(RING, 'ring-640-dark');
        check(`a ring of balls seen from a corner draws (${ring.drawn})`, ring.drawn === 'ok');
        check(`...and is framed round the balls, not round the corners of its box (${pct(ring.span)} of the width)`, ring.span >= 0.8);
        const bowl = await spanOf(`title('Bowl'); for (const half of [0, 1]) solid(new THREE.SphereGeometry(2, 48, 24, half * Math.PI, Math.PI, Math.PI / 2, Math.PI / 2), {color: 'red'}); views({'Side': [0, 0.1, 1]});`);
        check(`a cut sphere is framed as what is left of it (${bowl.drawn}; ${pct(bowl.span)} of the width)`, bowl.span >= 0.8);
        const bareOrbit = await spanOf(TILT(false)), farAxis = await spanOf(TILT(true), 'tilt-640-dark');
        check(`an orbit with and without its axis drawn far into space draws (${bareOrbit.drawn}, ${farAxis.drawn})`, bareOrbit.drawn === 'ok' && farAxis.drawn === 'ok');
        check(`...and the far line leaves the orbit its size (${pct(farAxis.span)} of the width with it, ${pct(bareOrbit.span)} without)`,
            bareOrbit.span > 0.3 && farAxis.span >= bareOrbit.span * 0.95);
        // A name at the far line's end still shows: the frame holds every
        // named point even where it lets a guide run off.
        const pole = await spanOf(TILT(true, true));
        check(`...and a name at the far line's end stays on the stage (${pole.drawn}; ${pole.seen ? pole.seen.labels.join(', ') : ''})`,
            pole.drawn === 'ok' && pole.seen.inside && pole.seen.labels.includes('Pole Star'));
        // A dashed curve is a path: framed whole, as the same curve drawn solid.
        const solidArc = await spanOf(ARC(false)), dashedArc = await spanOf(ARC(true), 'arc-640-dark');
        check(`a dashed curve is framed as the same curve drawn solid (${pct(dashedArc.span)} of the width dashed, ${pct(solidArc.span)} solid; ${dashedArc.drawn}, ${solidArc.drawn})`,
            dashedArc.drawn === 'ok' && solidArc.drawn === 'ok' && solidArc.span > 0.5 && solidArc.span < 0.9 && Math.abs(dashedArc.span - solidArc.span) < 0.03);

        // ---- broken scenes go back with the reason ----
        section('a broken scene is sent back with what is wrong');
        await open();
        for (const [name, [code, re]] of Object.entries(BROKEN)) {
            const got = await draw(code, { width: 720, dark: false });
            check(`${name}: ${String(got).slice(0, 110)}`, typeof got === 'string' && got.startsWith('ERR ') && re.test(got.slice(4)));
        }
        // Counted before any scene below draws: a scene that draws keeps its frame.
        const left = await evaluate(`document.querySelectorAll('iframe').length`);
        check(`no probe frame is left behind (${left})`, left === 0);
        // Parts that each turn where they stand are not the model spinning:
        // compass needles swinging round together, gears turning in turn.
        const needles = await draw(`title('Needles in a field'); const n = []; for (let i = 0; i < 6; i++) n.push(box({size: [1, 0.12, 0.12], at: [i * 1.5 - 3.75, 0, 0], color: 'red'})); label(n[0], 'Needle'); loop(8); onFrame((t) => { n.forEach((b) => { b.rotation.y = deg(90 * progress(t, 0, 6)); }); }); views({'Above': [0, 1, 0.01], 'Side': [0, 0.3, 1]});`, { width: 720, dark: false });
        check(`needles that each turn where they stand are not the whole model spinning (${String(needles).slice(0, 110)})`, needles === 'ok');
        const gears = await draw(`title('Gears'); const g = []; for (let i = 0; i < 5; i++) g.push(box({size: [1.2, 1.2, 0.3], at: [i * 1.6 - 3.2, 0, 0], color: i % 2 ? 'blue' : 'orange'})); label(g[0], 'Gear'); loop(8); onFrame((t) => { g.forEach((b, i) => { b.rotation.z = deg((i % 2 ? -1 : 1) * 90 * progress(t, 0, 6)); }); }); views({'Front': [0, 0, 1], 'Corner': [1, 0.6, 1]});`, { width: 720, dark: false });
        check(`gears turning in turn are not the whole model spinning (${String(gears).slice(0, 110)})`, gears === 'ok');
        const named = await draw(`title('Navy'); const s = sphere({r: 1, color: 'navy'}); label(s, 'Ball');`, { width: 720, dark: false });
        check(`a CSS colour name is a colour (${named})`, named === 'ok');
        // Colour is read channel by channel: red and blue have the same sum.
        const hue = await draw(`title('Cooling'); const s = sphere({r: 1}); label(s, 'Ball'); loop(6); onFrame((t) => { const k = progress(t, 0, 5); s.material.color.setRGB(1 - k, 0, k); });`, { width: 720, dark: false });
        check(`a part whose colour alone moves from red to blue is moving (${String(hue).slice(0, 110)})`, hue === 'ok');
        // A name shown halfway through the loop is a change the reader sees.
        const reveal = await draw(`title('Reveal'); const s = sphere({r: 1}); const h = label(s, 'Ball'); views({'Front': [0, 0, 1], 'Above': [0, 1, 0.01]}); loop(4); onFrame((t) => { h.show(t >= 2); });`, { width: 720, dark: false });
        check(`a scene whose only change is a name shown halfway is moving (${String(reveal).slice(0, 110)})`, reveal === 'ok');
        const swap = await draw(`title('Swap'); const a = sphere({r: 1}); const b = sphere({r: 0.5, at: [2, 0, 0]}); label(a, 'A'); label(b, 'B'); views({'Front': [0, 0, 1], 'Above': [0, 1, 0.01]}); loop(5); let red = false; onFrame((t) => { a.position.y = Math.sin(t); red = !red; b.material.color.setRGB(red ? 1 : 0, 0, red ? 0 : 1); });`, { width: 720, dark: false });
        check(`a part flipped red and blue each frame flickers (${String(swap).slice(0, 110)})`, typeof swap === 'string' && /somewhere else each time/.test(swap));
        // A part swinging once a second is framed where it swings, not only
        // where it is at the whole seconds (its start): it is drawn smaller
        // than the same part standing still.
        const inkOf = async (code) => {
            if (await draw(code, { width: 720, dark: false, still: true }) !== 'ok') return null;
            return (await pixels(await shot((await boxes(await frame())).stage))).inked;
        };
        const standing = await inkOf(`title('Bob'); const s = sphere({r: 0.5}); label(s, 'Bob');`);
        const swinging = await inkOf(`title('Bob'); const s = sphere({r: 0.5}); label(s, 'Bob'); loop(5); onFrame((t) => { s.position.x = 2 * Math.sin(2 * Math.PI * t); });`);
        check(`a part swinging once a second is framed round its swing (${pct(swinging ?? 0)} of the stage, ${pct(standing ?? 0)} standing)`,
            standing !== null && swinging !== null && swinging < standing * 0.6);
        // ...round its peaks too, which fall between the sampled moments (a
        // quarter second in): framed only where it was sampled (x = ±1.62 of
        // 2) it is drawn as large as in a stage 15% narrower than its swing,
        // and runs off the stage at its peak. Held at its start it should be
        // the size of one of two balls standing at the swing's two ends.
        const ends = await inkOf(`title('Bob'); const a = sphere({r: 0.5, at: [2, 0, 0]}); const b = sphere({r: 0.5, at: [-2, 0, 0]}); label(a, 'Bob'); label(b, 'Bob');`);
        check(`a swing is framed round its peaks (${pct(swinging ?? 0)} of the stage, ${pct((ends ?? 0) / 2)} for one ball at its ends)`,
            ends !== null && swinging !== null && swinging < ends / 2 * 1.2);
        // A shape the drawing makes with THREE and puts in with scene.add is
        // framed like the toolkit's own: framed round the toolkit's ball alone,
        // the pair would be drawn far larger, the raw ball off the stage.
        const kitPair = await inkOf(`title('Pair'); const a = sphere({r: 0.5}); const b = sphere({r: 0.5, at: [4, 0, 0]}); label(a, 'A'); label(b, 'B');`);
        const rawPair = await inkOf(`title('Pair'); const a = sphere({r: 0.5}); const b = new THREE.Mesh(new THREE.SphereGeometry(0.5, 48, 32), new THREE.MeshStandardMaterial({color: 'teal'})); b.position.x = 4; scene.add(b); label(a, 'A'); label(b, 'B');`);
        check(`a ball put in with scene.add is framed as a toolkit ball is (${pct(rawPair ?? 0)} of the stage, ${pct(kitPair ?? 0)} with two toolkit balls)`,
            kitPair !== null && rawPair !== null && Math.abs(rawPair / kitPair - 1) < 0.25);
        // A wave drawn by rewriting its line's points each frame moves.
        const wave = await draw(`title('Wave'); const at = (t) => Array.from({length: 40}, (_, i) => new THREE.Vector3(i * 0.15 - 3, Math.sin(i * 0.4 - t * 3), 0)); const w = line(at(0).map((p) => [p.x, p.y, p.z]), {color: 'blue'}); const s = sphere({r: 0.2, at: [-3, 0, 0]}); label(s, 'Source'); loop(6); onFrame((t) => { w.geometry.setFromPoints(at(t)); });`, { width: 720, dark: false });
        check(`a wave whose line is rewritten each frame is moving (${String(wave).slice(0, 110)})`, wave === 'ok');
        // A path drawn bit by bit through its draw range, its buffer written up to
        // the point reached: the points past it are not drawn and do not count.
        const reveal3 = await draw(`title('Path'); const N = 60; const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3)); const path = new THREE.Line(g, new THREE.LineBasicMaterial({color: 'blue'})); scene.add(path); const s = sphere({r: 0.2}); label(s, 'Start'); views({'Front': [0, 0, 1], 'Above': [0, 1, 0.01]}); loop(6); onFrame((t) => { const n = Math.max(2, Math.round(N * progress(t, 0, 5))); const p = g.attributes.position; for (let i = 0; i < n; i++) p.setXYZ(i, i * 0.05 - 1.5, Math.sin(i * 0.2 + t), 0); p.needsUpdate = true; g.setDrawRange(0, n); });`, { width: 720, dark: false });
        check(`a path drawn bit by bit through its draw range is moving and the same at the same moment (${String(reveal3).slice(0, 110)})`, reveal3 === 'ok');
        // A name made inside onFrame piles up one more each frame.
        const piled = await draw(`title('Names'); const s = sphere({r: 1}); label(s, 'Ball'); loop(5); onFrame((t) => { s.position.x = Math.sin(t); label([0, 1.5, 0], 'here'); });`, { width: 720, dark: false });
        check(`a name made each time onFrame runs is sent back (${String(piled).slice(0, 110)})`, typeof piled === 'string' && /makes new shapes or names/.test(piled));
        // ...and so is a line taken off and made again each frame, though the stage holds one at a time.
        const remade = await draw(`title('Hand'); const s = sphere({r: 1}); label(s, 'Ball'); let w = line([[0, 0, 0], [1.5, 0, 0]]); loop(5); onFrame((t) => { scene.remove(w); w = line([[0, 0, 0], [1.5 * Math.cos(t), 1.5 * Math.sin(t), 0]]); });`, { width: 720, dark: false });
        check(`a line made again each frame is sent back (${String(remade).slice(0, 110)})`, typeof remade === 'string' && /makes new shapes or names/.test(remade));
        // A Sun hung under the light that moves it is still a shape that moves.
        const sun = await draw(`title('Sun'); const l = new THREE.PointLight('white', 2); scene.add(l); const s = sphere({r: 0.5, color: 'orange'}); l.add(s); label(s, 'Sun'); loop(5); onFrame((t) => { l.position.x = 2 * Math.sin(t); });`, { width: 720, dark: false });
        check(`a part hung under a light that moves is moving (${String(sun).slice(0, 110)})`, sun === 'ok');
        // A floor grid is scaffolding: framed, a 40-unit grid shrank the ball to a dot.
        const ball = await inkOf(`title('Ball'); const s = sphere({r: 0.5}); label(s, 'Ball');`);
        // Drawn in the page's own colour, so it is framed if anything frames it but adds no ink.
        const pageInk = await evaluate('window.__bg');
        const gridded = await inkOf(`title('Ball'); const s = sphere({r: 0.5}); label(s, 'Ball'); scene.add(new THREE.GridHelper(40, 40, '${pageInk}', '${pageInk}'));`);
        check(`a grid put in with scene.add leaves the model its size (${pct(gridded ?? 0)} of the stage, ${pct(ball ?? 0)} without it)`,
            ball !== null && gridded !== null && gridded > ball * 0.8);
        // The browser takes the drawing's WebGL away and gives it back (a
        // driver reset, a tab long in the background): a still scene draws again.
        if (await draw(WATER, { width: 720, dark: false }) === 'ok') {
            const run = await frame();
            const b = await boxes(run);
            const before = await pixels(await shot(b.stage));
            await run(`new Promise((done) => { const x = document.querySelector('#s3-stage canvas').getContext('webgl2').getExtension('WEBGL_lose_context'); x.loseContext(); setTimeout(() => { x.restoreContext(); setTimeout(() => done(true), 700); }, 300); })`);
            const after = await pixels(await shot(b.stage));
            check(`a still scene draws again once its WebGL comes back (${pct(after.inked)} of the stage drawn, ${pct(before.inked)} before)`, after.inked > before.inked * 0.8);
        } else check('the molecule draws for the WebGL loss check', false);

        // ---- a browser that cannot draw 3D ----
        section('a browser without WebGL 2');
        await open();
        await evaluate(`(() => { const get = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (kind, ...rest) { return kind === 'webgl2' ? null : get.call(this, kind, ...rest); }; })()`);
        const noGl = await draw('Shows: a water molecule.\nViews: front, above.', { width: 720, dark: false });
        const resolved = await evaluate('window.__resolved || 0');
        check(`it says the device cannot draw 3D, before a brief goes to the model (${String(noGl).slice(0, 90)}; ${resolved} resolved)`,
            typeof noGl === 'string' && /^ERR NOWEBGL\b/.test(noGl) && resolved === 0);

        // ---- the settings gallery's thumbnail ----
        section('a thumbnail in the settings gallery, 144px tall');
        await open();
        r = await draw(WATER, { width: 320, dark: false, maxHeight: 144 });
        check(`it draws (${r})`, r === 'ok');
        if (r === 'ok') {
            const run = await frame();
            const fs = await frameState();
            const seen = await read(run);
            check(`it fits the 144px stage: the picture alone, no title, caption or buttons (${fs.h}px; ${JSON.stringify({ t: seen.title, v: seen.views.length, c: seen.caption })})`,
                fs.h <= 144 && seen.title === null && seen.views.length === 0
                && await run(`document.getElementById('s3-caption').hidden && !document.getElementById('s3-turn')`));
            const b = await boxes(run);
            keep('water-thumb-light', await shot(b.frame));
            check(`...and the molecule is drawn in it (${pct((await pixels(await shot(b.stage))).inked)})`, (await pixels(await shot(b.stage))).inked > 0.04);
        }

        // ---- a phone ----
        section('on a phone, 390px with touch');
        await open({ width: 390, height: 760, scale: 2, touch: true });
        r = await draw(WATER, { width: 358, dark: false, still: true });
        check(`it draws (${r})`, r === 'ok');
        if (r === 'ok') {
            const run = await frame();
            const seen = await read(run);
            check(`its labels still fit inside the stage, apart, at 12px or more (${seen.overlaps} overlapping; ${seen.labels.join(', ')})`,
                seen.inside && seen.overlaps === 0 && seen.smallest >= 12 && seen.labels.length === 3);
            const fill = await run(`(() => { const s = document.getElementById('s3-stage'), c = s.querySelector('canvas');
                return { inner: innerWidth, stage: s.clientWidth, canvas: c.getBoundingClientRect().width, buffer: c.width, dpr: devicePixelRatio, noHover: matchMedia('(hover: none)').matches }; })()`);
            fill.box = await evaluate(`document.querySelector('#host iframe').clientWidth`);
            check(`the frame is as wide as its box, and the drawing fills its stage at the screen's scale (${JSON.stringify(fill)})`,
                fill.inner === fill.box && fill.dpr === 2 && Math.abs(fill.stage - fill.inner) <= 6 && Math.abs(fill.canvas - fill.stage) <= 1 && Math.abs(fill.buffer - fill.canvas * 2) <= 2);
            // A touch screen has no hover: the view buttons grow to a thumb's
            // height, as the app's own controls do (the `touch:` variant).
            check(`its view buttons are a thumb tall on a screen with no hover (${seen.viewHeight}px; no hover: ${fill.noHover})`, fill.noHover && seen.viewHeight >= 44);
            let b = await boxes(run);
            keep('water-390-light', await shot(b.frame));
            const fingers = (type, pts) => send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], i) => ({ x, y, id: i + 1 })) });
            // From the middle of the stage where it is now (the page may have scrolled).
            const swipe = async (dx, dy) => {
                const cx = Math.round(b.stage.vx + b.stage.w / 2), cy = Math.round(b.stage.vy + b.stage.h / 2);
                await fingers('touchStart', [[cx, cy]]); await sleep(30);
                for (let k = 1; k <= 20; k++) { await fingers('touchMove', [[cx + dx * k / 20, cy + dy * k / 20]]); await sleep(16); }
                await fingers('touchEnd', []); await sleep(400);
            };
            const y0 = await evaluate('scrollY');
            const before = await shot(b.stage);
            await swipe(0, -160);
            const y1 = await evaluate('scrollY');
            check(`one finger swiping up on the model scrolls the page (moved ${Math.round(y1 - y0)}px)`, y1 - y0 >= 100);
            b = await boxes(run);
            const afterUp = await shot(b.stage);
            const sideways = await evaluate('scrollY');
            await swipe(-150, 0);
            const y2 = await evaluate('scrollY');
            const turned = await pixels(afterUp, await shot(b.stage));
            check(`one finger swiping sideways turns the model and leaves the page (${pct(turned.changed)} changed; page moved ${Math.round(y2 - sideways)}px)`,
                turned.changed > 0.01 && Math.abs(y2 - sideways) <= 2);
            void before;
        }
    } catch (err) {
        check('the browser half ran', false, err.message.split('\n')[0]);
    } finally {
        await browser.close();
        await new Promise((r) => http.close(r));
    }
}
