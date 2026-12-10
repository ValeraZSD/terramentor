// tools/explain-style-gates.mjs — ready-made answers to "How do you like things explained?"
//
// Run:  node tools/explain-style-gates.mjs                    (the working tree)
//       node tools/explain-style-gates.mjs --ref=origin/main  (that commit's welcome and
//                                                            settings screens: red, there
//                                                            were no choices to press)
//
// WHY. The welcome step asked how the learner likes things explained and gave
// them an empty box. Many people know it when they see it but would not have
// put it into words, so the box now has choices above it. A choice is a LINE of
// the profile text: pressing it adds the line, pressing it again takes it out,
// and the saved profile is still the free text the learner sees and the model
// reads. Settings → Learning carries the same choices under the whole profile.
//
// Held here, on the REAL components in a DOM:
//   1. Welcome, new library: six choices, none pressed; two pressed land in the
//      box as two lines; one pressed again leaves; Continue saves exactly
//      "<question>\n<line>" — the literal text, not one rebuilt by the code's rule.
//   2. A line typed by hand with a choice's words shows that choice as pressed.
//   3. Welcome, library that already has a profile: a choice adds its line to
//      the end of that profile and keeps what was there.
//   3b. Near the 3,000-character cap a choice that would not fit is greyed out,
//      never added in part.
//   4. Settings → Learning: a press saves the profile at once with the line added;
//      a failed save puts the text back and the choice shows unpressed; before the
//      stored profile is read, the choices are greyed out (a press would overwrite it).
//   4b. Taking a line out leaves every other line, blank line and indent as written.
//   5. Every choice and the new placeholder are translated in every locale (this
//      section reads the working tree's locales, so it stays green under --ref).
//   6. The choices fill every row: one, two or three columns by the group's
//      width and the widest label on one line, and never a count that leaves
//      a row part-empty (four and two).
// No model, no network.
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve, dirname, join } from 'node:path';
import { readFileSync, readdirSync } from 'node:fs';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const REF = process.argv.includes('--head') ? 'HEAD'
    : (process.argv.find(a => a.startsWith('--ref=')) ?? '').slice('--ref='.length) || null;

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${String(extra).slice(0, 300)}` : ''}`); }
};
const section = (s) => console.log(`\n${s}`);

// The six choices and the question, written out here rather than read from
// the component, so a changed or dropped choice fails instead of agreeing.
const QUESTION = 'How do you like things explained?';
const CHOICES = [
    'Examples first, then the rule',
    'Step by step',
    'Short and to the point',
    'Everyday comparisons',
    'Diagrams and pictures',
    'Plain words, no jargon',
];
const PLACEHOLDER = 'Pick any that fit, or say it in your own words';

const SCREENS = /[\\/]src[\\/]components[\\/](welcome[\\/]WelcomeFlow|settings[\\/]LearningSettings)\.tsx$/;
const refFiles = {
    name: 'ref-files',
    setup(build) {
        if (!REF) return;
        build.onLoad({ filter: SCREENS }, (args) => {
            const rel = args.path.slice(root.length + 1).replace(/\\/g, '/');
            return { contents: execFileSync('git', ['show', `${REF}:${rel}`], { cwd: root, encoding: 'utf8' }), loader: 'tsx' };
        });
    },
};
const bundle = (await esbuild.build({
    stdin: {
        contents: `
            import { useStore } from './src/store';
            import WelcomeFlow from './src/components/welcome/WelcomeFlow';
            import LearningSettings from './src/components/settings/LearningSettings';
            import { toggleStyleLine, hasStyleLine, styleColumns } from './src/components/ExplainStyleChoices';
            import { MemoryRouter } from 'react-router-dom';
            import { createElement as h, act } from 'react'; import { createRoot } from 'react-dom/client';
            const mount = (el, node) => {
                const root = createRoot(el);
                act(() => root.render(h(MemoryRouter, null, node)));
                return root;
            };
            window.__gate = { useStore, mount, act, h, WelcomeFlow, LearningSettings, toggleStyleLine, hasStyleLine, styleColumns };`,
        resolveDir: root, loader: 'tsx',
    },
    bundle: true, write: false, format: 'iife', platform: 'browser', logLevel: 'silent', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"' },
    loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' },
    plugins: [refFiles],
})).outputFiles[0].text;

const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(r => setImmediate(r)); };

/** A fresh page; `settings` is what GET /api/settings answers, and every PUT
 *  to a setting is recorded (and answered with `putStatus`). */
function page({ settings = {}, putStatus = 200 } = {}) {
    const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', { url: 'http://localhost/', runScripts: 'outside-only' });
    const w = dom.window;
    w.matchMedia = () => ({ matches: false, addEventListener() { }, removeEventListener() { } });
    w.IS_REACT_ACT_ENVIRONMENT = true;
    w.MessageChannel = MessageChannel;
    w.ResizeObserver = class { observe() { } unobserve() { } disconnect() { } };
    w.scrollTo = () => { };
    const puts = [];
    const json = (status, body) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
    w.fetch = (url, init = {}) => {
        const u = String(url);
        const m = u.match(/\/api\/settings\/([a-z_]+)$/);
        if (m && init.method === 'PUT') {
            puts.push({ key: m[1], value: JSON.parse(init.body).value });
            return json(putStatus, putStatus === 200 ? { success: true } : { error: 'disk full' });
        }
        if (u.endsWith('/api/settings')) return json(200, settings);
        return new Promise(() => { });   // anything else stays pending
    };
    w.eval(bundle);
    return { w, puts };
}

const group = (w) => [...w.document.querySelectorAll('[role="group"]')]
    .find(g => g.getAttribute('aria-label') === QUESTION);
const choiceButtons = (w) => {
    const g = group(w);
    return g ? [...g.querySelectorAll('button')] : [];
};
const button = (w, text) => choiceButtons(w).find(b => b.textContent.trim() === text);
const pressed = (w) => choiceButtons(w).filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.textContent.trim());
const click = async (w, el) => {
    const { act } = w.__gate;
    await act(async () => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); await settle(); });
};
/** Types into a React-controlled field the way a keystroke does. */
const type = async (w, el, value) => {
    const { act } = w.__gate;
    const setter = Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype, 'value').set;
    await act(async () => { setter.call(el, value); el.dispatchEvent(new w.Event('input', { bubbles: true })); await settle(); });
};
const welcomeAt = async (w, step) => {
    w.sessionStorage.setItem('terramentor-welcome-step', String(step));
    const { mount, act, h, WelcomeFlow } = w.__gate;
    const r = mount(w.document.getElementById('root'), h(WelcomeFlow));
    await act(async () => { await settle(); });
    return r;
};
const styleBox = (w) => [...w.document.querySelectorAll('textarea')]
    .find(t => w.document.querySelector(`label[for="${t.id}"]`)?.textContent.trim() === QUESTION);

section('1. welcome, new library: choices land in the box as lines and are saved as typed');
{
    const { w, puts } = page();
    const r = await welcomeAt(w, 1);
    const shown = choiceButtons(w).map(b => b.textContent.trim());
    check('the question has a group of choices', !!group(w));
    check('the six choices, in order', JSON.stringify(shown) === JSON.stringify(CHOICES), JSON.stringify(shown));
    check('none pressed at first', pressed(w).length === 0 && shown.length === CHOICES.length, JSON.stringify(pressed(w)));
    const box = styleBox(w);
    check('the box is still there, with the new placeholder', box?.placeholder === PLACEHOLDER, box?.placeholder);
    if (button(w, 'Step by step')) {
        await click(w, button(w, 'Step by step'));
        await click(w, button(w, 'Short and to the point'));
        check('both pressed', JSON.stringify(pressed(w)) === JSON.stringify(['Step by step', 'Short and to the point']), JSON.stringify(pressed(w)));
        check('the box holds both, one a line', styleBox(w).value === 'Step by step\nShort and to the point', JSON.stringify(styleBox(w).value));
        await click(w, button(w, 'Step by step'));
        check('pressed again, it leaves the box', styleBox(w).value === 'Short and to the point', JSON.stringify(styleBox(w).value));
        check('and shows unpressed', JSON.stringify(pressed(w)) === JSON.stringify(['Short and to the point']), JSON.stringify(pressed(w)));
        await type(w, styleBox(w), 'Short and to the point\nwith a summary at the end');
        check('a typed line beside a choice keeps the choice pressed', JSON.stringify(pressed(w)) === JSON.stringify(['Short and to the point']), JSON.stringify(pressed(w)));
        await type(w, styleBox(w), 'a\nb\nc\nd');
        check('the box grows to show every line, one row spare', styleBox(w).rows === 5, String(styleBox(w).rows));
        await type(w, styleBox(w), 'Short and to the point\nwith a summary at the end');
        const next = [...w.document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Continue');
        await click(w, next);
        const saved = puts.find(p => p.key === 'user_profile');
        check('Continue saves the question above the text, as shown',
            saved?.value === 'How do you like things explained?\nShort and to the point\nwith a summary at the end', JSON.stringify(saved));
    }
    w.__gate.act(() => r.unmount());
    w.close();
}

section('2. a line typed by hand with a choice\'s words counts as chosen');
{
    const { w } = page();
    const r = await welcomeAt(w, 1);
    const box = styleBox(w);
    if (box) await type(w, box, 'Plain words, no jargon');
    check('the matching choice shows pressed', JSON.stringify(pressed(w)) === JSON.stringify(['Plain words, no jargon']), JSON.stringify(pressed(w)));
    if (box) await type(w, box, 'Plain words, no jargon, please');
    check('words around it are not the choice', pressed(w).length === 0, JSON.stringify(pressed(w)));
    w.__gate.act(() => r.unmount());
    w.close();
}

section('3. welcome, library with a profile: a choice is added to the end of it');
{
    const before = 'Nurse, rusty at maths.';
    const { w, puts } = page({ settings: { user_profile: before } });
    const r = await welcomeAt(w, 1);
    const box = w.document.querySelector('textarea');
    check('the whole profile is shown', box?.value === before, box?.value);
    check('the choices sit under it', choiceButtons(w).length === CHOICES.length, choiceButtons(w).length);
    if (button(w, 'Everyday comparisons')) await click(w, button(w, 'Everyday comparisons'));
    check('the line is added and the profile kept', w.document.querySelector('textarea')?.value === 'Nurse, rusty at maths.\nEveryday comparisons', JSON.stringify(w.document.querySelector('textarea')?.value));
    const next = [...w.document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Continue');
    if (next) await click(w, next);
    check('and saved that way', puts.find(p => p.key === 'user_profile')?.value === 'Nurse, rusty at maths.\nEveryday comparisons', JSON.stringify(puts));
    w.__gate.act(() => r.unmount());
    w.close();
}

section('3b. a choice that would not fit the 3,000-character profile is greyed out, never cut');
{
    const long = 'x'.repeat(2990);
    const { w, puts } = page({ settings: { user_profile: long } });
    const r = await welcomeAt(w, 1);
    const b = button(w, 'Step by step');
    check('"Step by step" (12 more characters) is disabled', b?.disabled === true, b && b.outerHTML.slice(0, 120));
    check('every choice is disabled (the shortest needs 13 more characters)',
        choiceButtons(w).length === CHOICES.length && choiceButtons(w).every(x => x.disabled), choiceButtons(w).map(x => x.disabled).join(','));
    if (b) await click(w, b);
    check('the profile is unchanged after the click', w.document.querySelector('textarea')?.value === long);
    const next = [...w.document.querySelectorAll('button')].find(x => x.textContent.trim() === 'Continue');
    if (next) await click(w, next);
    check('Continue saves nothing new', puts.filter(p => p.key === 'user_profile').length === 0, JSON.stringify(puts.map(p => p.value.length)));
    w.__gate.act(() => r.unmount());
    w.close();
}

const settingsPage = async (putStatus, snapshot = { ok: true, values: { user_profile: 'Second-year nursing student.' } }) => {
    const p = page({ putStatus });
    const { mount, act, h, LearningSettings } = p.w.__gate;
    const r = mount(p.w.document.getElementById('root'), h(LearningSettings, { active: true, snapshot }));
    await act(async () => { await settle(); });
    return { ...p, r };
};

section('4. settings: a press saves at once; a failed save puts the text back');
{
    const { w, puts, r } = await settingsPage(200);
    check('the choices are under the profile', choiceButtons(w).length === CHOICES.length, choiceButtons(w).length);
    if (button(w, 'Diagrams and pictures')) await click(w, button(w, 'Diagrams and pictures'));
    check('saved at once with the line added', JSON.stringify(puts.filter(p => p.key === 'user_profile').map(p => p.value)) === JSON.stringify(['Second-year nursing student.\nDiagrams and pictures']), JSON.stringify(puts));
    check('the choice shows pressed', JSON.stringify(pressed(w)) === JSON.stringify(['Diagrams and pictures']), JSON.stringify(pressed(w)));
    if (button(w, 'Diagrams and pictures')) await click(w, button(w, 'Diagrams and pictures'));
    check('pressed again, saved without it', puts.filter(p => p.key === 'user_profile').at(-1)?.value === 'Second-year nursing student.', JSON.stringify(puts));
    w.__gate.act(() => r.unmount());
    w.close();
}
{
    const { w, puts, r } = await settingsPage(500);
    if (button(w, 'Step by step')) await click(w, button(w, 'Step by step'));
    check('the press did try to save', puts.length === 1 && puts[0].value === 'Second-year nursing student.\nStep by step', JSON.stringify(puts));
    check('a failed save leaves the choice unpressed', choiceButtons(w).length === CHOICES.length && pressed(w).length === 0, JSON.stringify(pressed(w)));
    check('and the profile as it was', w.document.querySelector('textarea')?.value === 'Second-year nursing student.', JSON.stringify(w.document.querySelector('textarea')?.value));
    w.__gate.act(() => r.unmount());
    w.close();
}

{
    // The settings read failed: the box shows empty while a real profile may be stored.
    const { w, puts, r } = await settingsPage(200, { ok: false });
    check('choices are greyed out until the profile is read', choiceButtons(w).length === CHOICES.length && choiceButtons(w).every(b => b.disabled), choiceButtons(w).map(b => b.disabled).join(','));
    if (button(w, 'Step by step')) await click(w, button(w, 'Step by step'));
    check('and a click writes nothing over it', puts.length === 0, JSON.stringify(puts));
    w.__gate.act(() => r.unmount());
    w.close();
}

section('4b. taking a line out leaves the rest as written');
{
    const { w } = page();
    const { toggleStyleLine: toggle, hasStyleLine: has } = w.__gate;
    const cases = [
        ['blank lines between other paragraphs stay', 'Para1\n\n\n\nPara2\nStep by step', 'Para1\n\n\n\nPara2'],
        ['an indent on another line stays', '  indented\nStep by step', '  indented'],
        ['a first line removed leaves no blank start', 'Step by step\n\nNurse.', 'Nurse.'],
        ['Windows line ends: the others keep theirs', 'A\r\nStep by step\r\nB', 'A\r\nB'],
        ['a line written twice goes twice', 'Step by step\nA\nStep by step', 'A'],
        ['a trailing space still matches', 'A\nStep by step  ', 'A'],
    ];
    for (const [label, input, want] of cases) {
        const got = toggle(input, 'Step by step');
        check(label, got === want, JSON.stringify(got));
    }
    check('adding goes on its own last line, trailing blank lines dropped', toggle('Nurse.\n\n', 'Step by step') === 'Nurse.\nStep by step', JSON.stringify(toggle('Nurse.\n\n', 'Step by step')));
    check('a line with other words is not the choice', !has('Step by step, please', 'Step by step'));
    w.close();
}

section('5. every choice and the placeholder are translated in every locale (reads the working tree under --ref too)');
{
    const dir = join(root, 'src', 'locales');
    for (const f of readdirSync(dir).filter(f => f.endsWith('.json') && f !== 'en.json').sort()) {
        const loc = JSON.parse(readFileSync(join(dir, f), 'utf8'));
        const missing = [...CHOICES, PLACEHOLDER].filter(key => !loc[key] || loc[key] === key);
        check(`${f}: all eight translated`, missing.length === 0, missing.join(' | '));
        const values = CHOICES.map(key => loc[key]);
        check(`${f}: no two choices read the same`, new Set(values).size === values.length, values.join(' | '));
    }
}

section('6. the choices fill every row: the column count divides them and fits the width');
{
    const { w } = page();
    const { styleColumns } = w.__gate;
    // [label, group px, widest choice px, count, columns]. Gap 8px: two 190px
    // choices need 388px, three 586px.
    const cases = [
        ['not measured yet: one a line', 0, 190, 6, 1],
        ['a phone (326px): one a line', 326, 190, 6, 1],
        ['just under two (387px): one a line', 387, 190, 6, 1],
        ['two fit (388px): two by three', 388, 190, 6, 2],
        ['just under three (585px): two by three', 585, 190, 6, 2],
        ['three fit (586px): three and three', 586, 190, 6, 3],
        ['longer words (260px) in the same 592px: two by three', 592, 260, 6, 2],
        ['very wide (1400px): still three and three, never four and two', 1400, 190, 6, 3],
        ['short words (140px) on a phone (326px): two by three', 326, 140, 6, 2],
        ['four choices never go three and one', 1400, 190, 4, 2],
        ['five choices go one a line', 1400, 190, 5, 1],
    ];
    for (const [label, px, choice, count, want] of cases) {
        const got = styleColumns(px, choice, 8, count);
        check(label, got === want, String(got));
    }
    check('the six choices fill rows of one, two or three', [1, 2, 3].every(c => CHOICES.length % c === 0));
    w.close();
}
{
    // The real component, measuring: every character 7px wide, no padding or
    // icon in a DOM without styles, so the widest label ("Examples first, then
    // the rule", 29 characters) needs 204px; three across 628px, two 416px.
    const { w } = page();
    let groupPx = 700;
    Object.defineProperty(w.HTMLElement.prototype, 'clientWidth', {
        configurable: true, get() { return this.getAttribute('role') === 'group' ? groupPx : 0; },
    });
    w.OffscreenCanvas = class { getContext() { return { font: '', measureText: (s) => ({ width: s.length * 7 }) }; } };
    const r = await welcomeAt(w, 1);
    const cols = () => (group(w)?.className.match(/grid-cols-(\d)/) ?? [])[1];
    check('mounted 700px wide: three and three', cols() === '3', group(w)?.className);
    for (const [px, want, label] of [[500, '2', 'narrowed to 500px: two by three'], [300, '1', 'narrowed to 300px: one a line'], [628, '3', 'widened to exactly 628px: three and three']]) {
        groupPx = px;
        await w.__gate.act(async () => { w.dispatchEvent(new w.Event('resize')); await settle(); });
        check(label, cols() === want, group(w)?.className);
    }
    groupPx = 627;
    await w.__gate.act(async () => { w.dispatchEvent(new w.Event('resize')); await settle(); });
    check('one pixel short (627px): two by three', cols() === '2', group(w)?.className);
    w.__gate.act(() => r.unmount());
    w.close();
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
