// tools/header-fit-gates.mjs — the top bar never cuts a tab, and the logo is the
// first thing in it to make room.
//
// Run:  node tools/header-fit-gates.mjs
//       node tools/header-fit-gates.mjs --head   (the bar's tabs from HEAD's Layout.tsx)
//
// WHY. The header is as wide as the page column, and the assistant docks
// beside it at a width the learner drags, so a 1280px window left a 760px
// header whose scrolling tab rail drew "Schedul" and hid Atlas. `fitHeader`
// (src/utils/headerFit.ts) gives things up in order — the logo's word, the
// search's place at the true centre, its words, the mark, then tabs into a "More" menu — and this drives it with the
// widths measured in Edge (English, 100% text, mouse) across every header
// width from a phone to a wide screen, in both directions of the active tab.

import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), 'header-fit-gates-'));
const outfile = join(scratch, 'headerFit.mjs');
await esbuild.build({ entryPoints: [join(repoRoot, 'src/utils/headerFit.ts')], bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent' });
const { fitHeader, fitTitle } = await import(pathToFileURL(outfile).href);

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};

// Measured in Edge, English, the three icons without their words, one width
// per tab of the bar. 320px is the narrowest phone. Keyed, and checked against
// the tabs Layout.tsx actually draws: when Schedule left the bar this list
// still held five, and every case below kept passing for a bar that no longer
// existed.
const WIDTH = { today: 57.6, projects: 70.4, atlas: 51.2 };
const layout = process.argv.includes('--head')
    ? execFileSync('git', ['show', 'HEAD:src/components/Layout.tsx'], { cwd: repoRoot, encoding: 'utf8' })
    : readFileSync(join(repoRoot, 'src/components/Layout.tsx'), 'utf8');
const barKeys = [...(/const globalTabs = \[([\s\S]*?)\];/.exec(layout)?.[1] ?? '').matchAll(/key: '(\w+)'/g)].map(m => m[1]);
const TABS = barKeys.map(k => WIDTH[k]);
const ATLAS = barKeys.indexOf('atlas');
const ALL = TABS.length, all = `all ${ALL} tabs`;
const base = { gap: 8, logo: 141.2, mark: 48, search: 159, searchIcon: 40, right: 124, tabs: TABS, tabGap: 4, more: 73.8 };
// The search and the logo as each form draws them.
const brand = (f) => (f.logo === 'full' ? base.logo + base.gap : f.logo === 'mark' ? base.mark + base.gap : 0);
// The switcher's chevron and the gap before it: `gap-1` + `w-4`.
const CARET = 20;
const at = (header, active = 0, room = {}) => fitHeader({ ...base, inner: header - 32, ...room }, active);
const railWidth = (f, active = 0) => f.switcher
    ? TABS[active] + CARET
    : f.shown.reduce((s, i) => s + TABS[i], 0) + base.tabGap * Math.max(0, f.shown.length - 1)
        + (f.shown.length < TABS.length ? (f.shown.length ? base.tabGap : 0) + base.more : 0);
// The tab you are on is on screen: in the rail, or naming the menu button.
const showsActive = (f, active) => f.shown.includes(active) || (f.switcher && !f.shown.length);
const roomFor = (header, f) => header - 32 - brand(f) - (f.searchIcon ? base.searchIcon : base.search) - base.right - 2 * base.gap;

console.log('\n--- the tabs measured are the tabs drawn ---');
check(`Layout.tsx draws tabs, and each has a measured width (${barKeys.join(', ')})`,
    ALL > 0 && TABS.every(w => typeof w === 'number'), `unmeasured: ${barKeys.filter(k => WIDTH[k] === undefined).join(', ')}`);
check('no width is kept for a tab the bar no longer has', Object.keys(WIDTH).every(k => barKeys.includes(k)),
    `stale: ${Object.keys(WIDTH).filter(k => !barKeys.includes(k)).join(', ')}`);

console.log('\n--- the widths the review hit ---');
let f = at(760);
check(`1280px window, assistant open (760px header): ${all}, whole`, f.shown.length === ALL, JSON.stringify(f));
const widths = Array.from({ length: (2200 - 320) / 2 + 1 }, (_, i) => 320 + 2 * i);
const stepOf = (r) => (r.logo === 'full' ? 0 : r.logo === 'mark' ? (r.searchIcon ? 3 : r.centred ? 1 : 2) : r.shown.length === ALL ? 4 : 5);
const steps = widths.map(w => stepOf(at(w)));
check('narrowing, in this order: the logo\'s word, the search\'s centre, its words, the mark, then a tab',
    steps.every((s, i) => !i || s <= steps[i - 1]) && new Set(steps).size === 6, [...new Set(steps)].join());
f = at(1280, 0, { right: 384 });
check(`no assistant (1280px header, words beside the actions, an update waiting): the full logo, the search centred with its words, ${all}`,
    f.logo === 'full' && f.centred && !f.searchIcon && f.shown.length === ALL, JSON.stringify(f));
f = at(410);
check(`1024px window, assistant at its widest (410px): no logo, the search is its icon, ${all} still in the rail`,
    f.logo === 'none' && f.searchIcon && f.shown.length === ALL && !f.switcher, JSON.stringify(f));
f = at(410, ATLAS);
check('…and on Atlas, Atlas stays in the rail', ATLAS >= 0 && f.shown.includes(ATLAS), JSON.stringify(f));

// A 390px phone with the update button showing: four 44px touch icons on
// the right and the 44px search, so not even "Courses" fits beside More.
// It once fell through to More alone, and the page you were on was named
// nowhere on screen.
console.log('\n--- a phone with no room for a tab beside More ---');
const phone = { searchIcon: 44, right: 4 * 44 + 3 * 8, gap: 4 };
f = at(390 - 16 + 32, 1, phone);
check('on Projects: the menu button names Projects instead of "More"', f.switcher && !f.shown.length, JSON.stringify(f));
for (let a = 0; a < TABS.length; a++) {
    const r = at(390 - 16 + 32, a, phone);
    check(`…tab ${a}: on screen`, showsActive(r, a), JSON.stringify(r));
}
f = at(760);
check('a wide header never turns the tabs into a switcher', !f.switcher);

console.log('\n--- every width, every tab ---');
let offCentre = [], overflow = [], lostActive = [], order = [];
for (let w = 320; w <= 2200; w += 2) {
    for (let a = 0; a < TABS.length; a++) {
        const r = at(w, a);
        if (railWidth(r, a) > roomFor(w, r) + 0.5) overflow.push(`${w}/${a}`);
        // Centred: the left side, logo included, and the actions each fit in half the row.
        const half = (w - 32 - base.search - 2 * base.gap) / 2;
        if (r.centred && (r.searchIcon || brand(r) + railWidth(r, a) > half + 0.5 || base.right > half + 0.5)) offCentre.push(`${w}/${a}`);
        if (!showsActive(r, a)) lostActive.push(`${w}/${a}`);
        if (r.shown.some((x, i) => i && x < r.shown[i - 1])) order.push(`${w}/${a}`);
    }
}
check('the rail (with More) never needs more room than it is given', !overflow.length, overflow.slice(0, 5).join(', '));
check('a centred search has both sides inside their half of the row', !offCentre.length, offCentre.slice(0, 5).join(', '));
check('actions wider than half the row take the search off the centre, never over a tab', !at(900, 0, { right: 380 }).centred && at(1000, 0, { right: 380 }).centred);
check('...and the logo keeps its word there, which would not bring the centre back', at(950, 0, { right: 384 }).logo === 'full' && !at(950, 0, { right: 384 }).searchIcon, JSON.stringify(at(950, 0, { right: 384 })));
check('narrowing never brings the logo\'s word back, whatever the actions and the name take',
    [124, 240, 384, 460].every(right => [0, 60, 330, 502, 900].every(name => {
        const word = widths.map(w => [at(w, 0, { right }), fitTitle({ ...base, right, inner: w - 32 }, 52 + name, 52 + Math.min(name, 192))].map(r => r.logo === 'full'));
        return word.every((r, i) => !i || r.every((on, j) => on || !word[i - 1][j]));
    })));
check('the tab you are on is always on screen, never only inside More', !lostActive.length, lostActive.slice(0, 5).join(', '));
check('the rail keeps its order', !order.length, order.slice(0, 5).join(', '));
let prev = null, monotone = true;
for (let w = 320; w <= 2200; w += 2) { const n = at(w).shown.length; if (prev !== null && n < prev) monotone = false; prev = n; }
check('a wider header never shows fewer tabs', monotone);

// Off the tab views (Settings, a course) the left side is the back arrow and,
// in a course, its name.
console.log('\n--- beside a back arrow and a name ---');
check('headerFit.ts exports fitTitle', typeof fitTitle === 'function');
if (typeof fitTitle === 'function') {
    const back = 40, gap = 12;
    const FORMS = ['full+centred', 'mark+centred', 'mark', 'mark+icon', 'none+icon'];
    const title = (header, name, room = {}) => fitTitle({ ...base, inner: header - 32, ...room }, back + (name ? gap + name : 0), back + (name ? gap + 192 : 0));
    const form = (r) => `${r.logo}${r.centred ? '+centred' : ''}${r.searchIcon ? '+icon' : ''}`;
    check('Settings at 1280px (the arrow alone): the full logo, the search centred', form(title(1280, 0)) === 'full+centred');
    check('a short name at 1024px: the full logo, the search centred', form(title(1024, 60)) === 'full+centred');
    check('a name the logo\'s word would push past the middle: the mark alone, the search still centred', form(title(1100, 330)) === 'mark+centred', form(title(1100, 330)));
    check('a name too long for its half and whole beside the search: the mark alone, the name whole', form(title(1000, 502)) === 'mark', form(title(1000, 502)));
    check('a name longer than any bar keeps the search\'s words and the mark (nothing given up would show it whole)',
        form(title(1280, 3000)) === 'mark', form(title(1280, 3000)));
    check('a narrow bar: the search is its icon before the name drops under 12rem', form(title(560, 502)) === 'mark+icon', form(title(560, 502)));
    check('the narrowest bar gives the mark\'s room to the name', form(title(410, 502)) === 'none+icon', form(title(410, 502)));
    check('a short name never costs more than a long one',
        widths.every(w => FORMS.indexOf(form(title(w, 60))) <= FORMS.indexOf(form(title(w, 502)))));
}
// The project name is cut inside its own line (ui/OwnLine), so the h1's own
// scrollWidth is only the cut width: read there, every long name "fitted",
// the search was centred and a phone showed "Astronomy…".
const h1Title = /<h1[^>]*>\s*\{[^}]*<OwnLine>/.test(layout);
const measuresLine = /\(h1\.querySelector\('\[data-own-line\]'\) \?\? h1\)\.scrollWidth/.test(layout);
check('the title is measured at its full length inside its own line', !h1Title || measuresLine,
    h1Title ? 'the h1 holds an OwnLine but the bar reads the h1\'s own scrollWidth' : '');

console.log('\n--- how the bar is drawn ---');
const wide = layout.slice(layout.indexOf(') : (<>'), layout.indexOf('</header>'));
const wideOrder = ['<BrandLogo', 'ref={leftRef}', '<SearchBar', 'ref={rightRef}', '<UpdateControl', 't("Assistant")', 't("Settings")'].map(s => wide.indexOf(s));
check('wide: the logo, the places, the search, then the update (it comes and goes, so before what must not move), the assistant and Settings', wideOrder.every((n, i) => n >= 0 && (!i || n > wideOrder[i - 1])), wideOrder.join());
check('the search is centred by both sides growing from nothing, and only while the bar says so',
    /<div className="flex items-center gap-2 grow basis-0 min-w-0">\s*\{bar\?\.logo/.test(wide) && /bar\?\.centred \? 'grow basis-0' : ''/.test(wide));
check('the logo keeps its word only while the buttons keep theirs', /logo: barLabels \? logo : Infinity/.test(layout) && fitHeader({ inner: 1400, gap: 8, logo: Infinity, mark: 48, search: 160, searchIcon: 40, right: 200, tabs: [60, 70, 50], tabGap: 4, more: 70 }, 0).logo === 'mark');
check('what comes and goes loses its words with the bar, not only with the window, and an unseen note is not measured as an action',
    /updateIconOnly = headerWidth > 0 && headerWidth < 48 \* rootPx/.test(layout) && /updateIconOnly \? 'hidden' : 'hidden md:inline'/.test(layout) && /position !== 'absolute'/.test(layout));
const phoneBar = layout.slice(layout.indexOf('{phoneNav ? ('), layout.indexOf(') : (<>'));
check('phone: the mark alone, and the assistant is not in the top bar (the bottom one has it)',
    /<BrandLogo word=\{false\} \/>/.test(phoneBar) && !/openAssistant/.test(phoneBar));
const mark = readFileSync(join(repoRoot, 'src/components/BrandMark.tsx'), 'utf8');
check('each drawn mark has its own clip id (shared, a hidden copy\'s clip hides the visible mark\'s globe)', /useId\(\)/.test(mark) && !/id="|CULL_ID/.test(mark));

rmSync(scratch, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
