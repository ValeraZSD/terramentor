// tools/assistant-gates.mjs — the assistant's structured outputs.
//
// Run:  node tools/assistant-gates.mjs
//
// The global assistant may now do three things beyond talking: point at a topic
// (`[[open:…]]`, already covered by the tutor-action rules it shares), offer to
// open one of the app's own screens (`[[go:SCREEN]]`), and CHANGE A SETTING
// (`[[set:key:value]]`). The last is the one that needs a gate hardest, because
// it is the only place in this app where a model's reading of a sentence causes
// a write — but all three share one contract, and the two pointing markers are
// here because a marker that leaks into the text is the same bug whichever it is.
//
// The safety story is entirely in the validator, and it has exactly two jobs:
//   - a key or value that is not on the whitelist must produce NOTHING. Not an
//     error, not a default, not a clamped approximation — the same contract an
//     invented node id has, where the button simply does not appear. A model
//     that decides to "turn off the mastery gate" must be inert, not obeyed.
//   - a marker must never survive into the text. It is an instruction to this
//     app; leaked into the message it is scaffolding the learner has to read
//     past, and leaked into a Copy it is nonsense in someone else's document.
//
// No DOM, no store, no model: the validator is pure, which is what makes the
// whole feature assertable.

import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

const scratch = mkdtempSync(join(tmpdir(), 'assistant-gates-'));
const out = join(scratch, 'assistantSettings.mjs');

// The module imports the store only for its constants; the store pulls in
// the whole app. Stub it with the same values index.css and store.ts hold.
const storeStub = {
    name: 'stub-store',
    setup(build) {
        build.onResolve({ filter: /\/store$/ }, () => ({ path: 'store-stub', namespace: 'stub' }));
        build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
            contents: `
                export const THEME_CHOICES = ['system', 'light', 'dark'];
                export const MIN_UI_SCALE = 80;
                export const MAX_UI_SCALE = 160;
            `,
            loader: 'js',
        }));
    },
};
await esbuild.build({
    entryPoints: [fileURLToPath(new URL('../src/utils/assistantSettings.ts', import.meta.url))],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: out,
    logLevel: 'silent',
    plugins: [storeStub],
});

const { validateSettingChange, splitSettingChanges } = await import(pathToFileURL(out).href);

// The third marker (`[[go:SCREEN]]`) lives in tutorActions.ts, bundled the same
// way: same contract as the other two, and it breaks the same way.
const outActions = join(scratch, 'tutorActions.mjs');
await esbuild.build({
    entryPoints: [fileURLToPath(new URL('../src/utils/tutorActions.ts', import.meta.url))],
    bundle: true, format: 'esm', platform: 'node', outfile: outActions, logLevel: 'silent',
});
const { splitDestinations, splitOpenTargets } = await import(pathToFileURL(outActions).href);

// What Copy puts on the clipboard. The lookups a turn ran are shown as rows in
// the conversation (server/aiTools.js) - but a paste has no "inline", and a web
// search is the one thing in this app that sends anything off the machine, so it
// has to travel with the text.
const outCopy = join(scratch, 'answerText.mjs');
await esbuild.build({
    entryPoints: [fileURLToPath(new URL('../src/utils/answerText.ts', import.meta.url))],
    bundle: true, format: 'esm', platform: 'node', outfile: outCopy, logLevel: 'silent',
    plugins: [{
        name: 'stub-store',
        setup(build) {
            build.onResolve({ filter: /\/store$/ }, () => ({ path: 'store-stub', namespace: 'stub' }));
            build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
                contents: 'export const THEME_CHOICES = ["system","light","dark"];'
                    + 'export const MIN_UI_SCALE = 80; export const MAX_UI_SCALE = 160;',
                loader: 'js',
            }));
        },
    }],
});
const { readableAnswer } = await import(pathToFileURL(outCopy).href);
const copied = (text, actions) => readableAnswer(text, false, actions);

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const section = (name) => console.log(`\n${name}`);

section('the whitelist accepts what it should');
for (const t of ['system', 'light', 'dark']) {
    const c = validateSettingChange('theme', t);
    check(`theme=${t}`, c?.key === 'theme' && c.value === t, JSON.stringify(c));
}
check('theme is case-insensitive', validateSettingChange('theme', 'Dark')?.value === 'dark');
check('a named accent resolves to its hex', validateSettingChange('accent_color', 'emerald')?.value === '#047857');
check('a hex accent is accepted and normalised', validateSettingChange('accent', '#0e7490')?.value === '#0E7490');
check('ui_scale accepts a plain number', validateSettingChange('ui_scale', '140')?.value === 140);
check('ui_scale accepts a percent sign', validateSettingChange('ui_scale', '120%')?.value === 120);
check('the key separator is normalised', validateSettingChange('ui scale', '120')?.value === 120);
check('the retired week_start_day produces nothing', validateSettingChange('week_start_day', 'sunday') === null);
check('a legacy theme name is refused: a tint now carries it', validateSettingChange('theme', 'warm') === null);

section('the accessibility rows');
check('contrast more', validateSettingChange('contrast', 'more')?.value === 'more');
check('motion reduce, and "reduce motion: on" means the same',
    validateSettingChange('motion', 'reduce')?.value === 'reduce'
    && validateSettingChange('reduce motion', 'on')?.key === 'motion' && validateSettingChange('reduce_motion', 'on')?.value === 'reduce'
    && validateSettingChange('reduce_motion', 'off')?.value === 'full');
check('spacing words', ['letter_spacing', 'word_spacing', 'line_spacing'].every(k => validateSettingChange(k, 'widest')?.value === 'widest'));
check('a spacing word off the list is refused', validateSettingChange('line_spacing', 'double') === null);
check('switches take on/off words and store on/off',
    validateSettingChange('read_aloud', 'yes')?.value === 'on' && validateSettingChange('reading_line', 'false')?.value === 'off'
    && validateSettingChange('confirm_answers', 'on')?.value === 'on' && validateSettingChange('card_audio_autoplay', 'off')?.value === 'off'
    && validateSettingChange('key_shortcuts', 'off')?.value === 'off' && validateSettingChange('larger_ui', 'on')?.value === 'on');
check('a switch value that is not on or off is refused', validateSettingChange('read_aloud', 'loud') === null);
check('the drill time limit is a learning row the assistant cannot reach', validateSettingChange('drill_time_scale', 'off') === null);
check('reading speed in range, refused outside it',
    validateSettingChange('speech_rate', '140%')?.value === 140 && validateSettingChange('speech_rate', '20') === null
    && validateSettingChange('speech_rate', '300') === null);

const { plainSettingWords, sameSettingValue, settingName, settingValueName, storedSettingValue } = await import(pathToFileURL(out).href);
/** A change in words, as its row says it. */
const said = (key, value) => { const c = validateSettingChange(key, value); return c ? `${settingName(c.key)}: ${settingValueName(c.key, c.value)}` : null; };
for (const [key, value, words] of [
    ['theme', 'dark', 'Theme: Dark'], ['theme', 'auto', 'Theme: Match your system'], ['accent', 'red', 'Accent: Red'], ['accent', '#ABCDEF', 'Accent: #ABCDEF'],
    ['page_colour', 'sky', 'Background colour: Sky'], ['tint', 'cream', 'Background colour: Warm'], ['tint', 'none', 'Background colour: Paper'], ['tint', 'black', 'Background colour: Ink'],
    ['ui_scale', '120', 'Interface size: 120%'], ['number_format', 'auto', 'Numbers: Automatic'], ['language', 'nl', 'Language: Nederlands'],
    ['motion', 'reduce', 'Motion: Reduced'], ['read_aloud', 'yes', 'Read aloud: On'], ['speech_rate', '140', 'Reading speed: 140%'],
]) check(`${key} ${value} is said as "${words}"`, said(key, value) === words, String(said(key, value)));
check('a colour is one value however it is written', sameSettingValue('accent_color', '#B91C1C', '#b91c1c') && !sameSettingValue('accent_color', '#b91c1c', '#b91c1d'));
check('a size read back as text is the same size', sameSettingValue('ui_scale', 120, '120') && !sameSettingValue('ui_scale', 120, 100));
check('what the server stored comes back in the setter\'s shape, and a value no setting takes is unknown',
    storedSettingValue('ui_scale', '100') === 100 && storedSettingValue('theme', 'light') === 'light'
    && storedSettingValue('theme', 'plaid') === null && storedSettingValue('theme', null) === null && storedSettingValue('theme', { a: 1 }) === null);
check('a value in code style reads as the plain word', plainSettingWords('Background colour: `sky`, size `120%`, theme `Dark`.') === 'Background colour: sky, size 120%, theme Dark.');
check('...and other code, fenced code and double ticks stay as written',
    plainSettingWords('Run `npm test` or ``sky``.\n```\n`sky`\n```\nThen `none`.') === 'Run `npm test` or ``sky``.\n```\n`sky`\n```\nThen none.');

section('anything off the whitelist produces NOTHING');
// These are the ones that decide what the engine MEASURES or teaches. A model
// must not be able to reach them, and "reject" here means null, not a clamp.
for (const key of [
    'mastery_gate_mode', 'mastery_threshold', 'fsrs_params', 'bkt_params',
    'deck_new_per_day', 'ai_provider', 'ai_model', 'ai_openai_api_key',
    'auth_password', 'pdf_math_recovery', 'visual_tier', 'user_profile',
]) {
    check(`${key} is refused`, validateSettingChange(key, 'anything') === null);
}
check('an unknown theme is refused, not defaulted', validateSettingChange('theme', 'solarized') === null);
check('a colour word that is not a preset is refused', validateSettingChange('accent_color', 'burgundy') === null);
check('a malformed hex is refused', validateSettingChange('accent_color', '#12345') === null);
check('ui_scale below the floor is refused, NOT clamped', validateSettingChange('ui_scale', '10') === null);
check('ui_scale above the ceiling is refused, NOT clamped', validateSettingChange('ui_scale', '400') === null);
check('a non-numeric ui_scale is refused', validateSettingChange('ui_scale', 'huge') === null);
check('an empty value is refused', validateSettingChange('theme', '   ') === null);

section('markers never survive into the text');
const one = splitSettingChanges('Switched you over.\n\n[[set:theme:light]]');
check('the marker is stripped', !one.body.includes('[['), JSON.stringify(one.body));
check('the prose survives', one.body === 'Switched you over.');
check('the change is returned', one.changes.length === 1 && one.changes[0].value === 'light');

const bad = splitSettingChanges('Done.\n\n[[set:mastery_gate_mode:off]]');
check('a refused marker is still stripped from the text', !bad.body.includes('[['), bad.body);
check('...and yields no change at all', bad.changes.length === 0);

const partial = splitSettingChanges('Switching now [[set:the', true);
check('a half-streamed marker does not flash on screen', !partial.body.includes('[['), partial.body);

const many = splitSettingChanges(
    '[[set:theme:dark]][[set:accent_color:rose]][[set:ui_scale:120]][[set:number_format:auto]]');
check('at most three changes per message', many.changes.length === 3, String(many.changes.length));

const dupes = splitSettingChanges('[[set:theme:dark]][[set:theme:light]]');
check('one change per key — the first wins', dupes.changes.length === 1 && dupes.changes[0].value === 'dark');

const spaced = splitSettingChanges('[[ set : theme : dark ]]');
check('inner spacing is tolerated', spaced.changes[0]?.value === 'dark', JSON.stringify(spaced.changes));

const none = splitSettingChanges('Just an ordinary answer with no markers in it.');
check('a message with no marker is returned unchanged',
    none.body === 'Just an ordinary answer with no markers in it.' && none.changes.length === 0);

const brackets = splitSettingChanges('Use the [[ notation ]] like this.');
check('unrelated double brackets are left alone', brackets.body.includes('[[ notation ]]'));

section('the two settings added when the assistant got more reach');
check('a language code is accepted',
    validateSettingChange('ui_language', 'nl')?.value === 'nl');
check('a language named in its own script is accepted',
    validateSettingChange('ui_language', 'Русский')?.value === 'ru');
check('Traditional Chinese is accepted by code and by name, "中文" stays Simplified',
    ['zh-Hant', 'zh-hant', '繁體中文', 'Traditional Chinese', '中文'].map(v => validateSettingChange('ui_language', v)?.value).join() === 'zh-Hant,zh-Hant,zh-Hant,zh-Hant,zh');
check('auto is a real value, not a missing one',
    validateSettingChange('ui_language', 'auto')?.value === 'auto');
check('a language the app does not have is refused',
    validateSettingChange('ui_language', 'eu') === null);
check('a number style is accepted by its own example',
    validateSettingChange('number_format', '1.234,5')?.value === '1.234,5');
check('a style whose space arrived as an ordinary one still matches',
    validateSettingChange('number_format', '1 234,5')?.value?.includes('234,5') === true);
check('a made-up number style is refused',
    validateSettingChange('number_format', '1;234;5') === null);
check('the web-search setting is NOT reachable from a marker',
    validateSettingChange('ai_web_search', 'auto') === null
    && validateSettingChange('web_search', 'off') === null);
check('nor is anything that changes what is measured',
    validateSettingChange('mastery_gate_mode', 'off') === null
    && validateSettingChange('new_cards_per_day', '200') === null);

section('a screen the assistant offered to open');
const go = splitDestinations('Every course is on the map.\n\n[[go:atlas]]');
check('a known screen becomes one destination', go.destinations.length === 1 && go.destinations[0].key === 'atlas');
check('the route is the app own, not the model idea of one', go.destinations[0].path === '/atlas');
check('the marker never survives into the text', !go.body.includes('[[go'));
check('the prose survives', go.body.trim() === 'Every course is on the map.');
const retired = splitDestinations('It was on the calendar.\n\n[[go:calendar]]');
check('a screen the app no longer has yields no button, and no marker in the text',
    retired.destinations.length === 0 && retired.body.trim() === 'It was on the calendar.');
check('a screen that does not exist yields nothing at all',
    splitDestinations('[[go:dashboard]]').destinations.length === 0);
check('...and is still stripped from the text',
    !splitDestinations('Go here. [[go:dashboard]]').body.includes('[[go'));
check('a half-streamed marker does not flash on screen',
    !splitDestinations('Look at [[go:cal', true).body.includes('[['));
check('at most two screens per message',
    splitDestinations('[[go:today]][[go:projects]][[go:atlas]]').destinations.length === 2);
check('the same screen twice is one button',
    splitDestinations('[[go:atlas]][[go:atlas]]').destinations.length === 1);
check('a message with no marker survives whole',
    splitDestinations('Nothing to press here.').body === 'Nothing to press here.');

section('a malformed pointer is nothing, never text on the screen');
const good = splitOpenTargets('Start here. [[open:3:41]]');
check('a well-formed marker becomes a target', good.targets.length === 1 && good.targets[0].nodeId === 41);
check('...and leaves the prose alone', good.body.trim() === 'Start here.');
// A small model asked to point at a PROJECT writes a node id of "NONE",
// which a digits-only pattern would not match and therefore not strip.
for (const bad of ['[[open:2:NONE]]', '[[open:NONE:2]]', '[[open:2:]]', '[[open::]]', '[[open:2:abc]]', '[[open:0:0]]']) {
    const out = splitOpenTargets(`Yes, you have it. ${bad}`);
    check(`${bad} produces no button`, out.targets.length === 0);
    check(`${bad} is stripped from the text`, !out.body.includes('[[') && out.body.trim() === 'Yes, you have it.', JSON.stringify(out.body));
}
check('an unrelated marker is left for its own owner',
    splitOpenTargets('A claim. [[src:1]]').body.includes('[[src:1]]'));

section('a paste carries what left the machine, and nothing else');
const LOOKUPS = [
    { tool: 'search_web', arg: 'dutch priority road signs 2026', count: 4, state: 'done' },
    { tool: 'find_in_library', arg: 'traffic', count: 3, state: 'done' },
];
check('the web query travels with the text',
    copied('An answer.', LOOKUPS).includes('Searched the web: “dutch priority road signs 2026”'));
check('a search of the learner own library is never named',
    !copied('An answer.', LOOKUPS).includes('traffic'));
check('an answer that looked nothing up is pasted unchanged',
    copied('An answer.', []) === 'An answer.' && copied('An answer.', null) === 'An answer.');
check('pasting the same answer twice does not stack the line',
    copied(copied('An answer.', LOOKUPS), LOOKUPS) === copied('An answer.', LOOKUPS));
check('every app-only marker is still stripped from a paste',
    copied('Do this. [[go:calendar]][[set:theme:dark]][[open:1:2]][[src:1]]', LOOKUPS).startsWith('Do this.')
    && !copied('Do this. [[go:calendar]]', LOOKUPS).includes('[['));

section('a change is applied once per TURN, and its way back outlives the block');
// "dark mode, OLED tint" must not draw two identical blocks, and Undo must put
// the page back. Two failure modes, both gated here. A drawer that renders the
// block twice lets the second copy capture "before" AFTER the first has already
// switched the theme. And a block whose apply-once guard and before-values live
// in the component loses them when a history reload swaps the turn's provisional
// id for its database id and remounts it: the remount takes the new values as
// "before", its Undo restores what is already on screen, and an Undo pressed
// earlier is RE-APPLIED.
const { readFileSync } = await import('node:fs');
const drawerSrc = readFileSync(new URL('../src/components/AssistantDrawer.tsx', import.meta.url), 'utf8');
check('the drawer draws one settings block per message',
    (drawerSrc.match(/<SettingChanges\b/g) || []).length === 1, String((drawerSrc.match(/<SettingChanges\b/g) || []).length));
check('its key is the turn, the same under the provisional id and the stored one',
    /const savedId = dbIdRef\.current\.get\(m\.id\) \?\? m\.id;\s*const turnKey = String\(savedId\);/.test(drawerSrc) && /<SettingChanges\s+changes=\{settings\}\s+turnKey=\{turnKey\}/.test(drawerSrc));
const blockSrc = readFileSync(new URL('../src/components/SettingChanges.tsx', import.meta.url), 'utf8');
check('the block keeps nothing of the turn in a ref or its own state',
    !/useRef/.test(blockSrc) && /beginRun\(/.test(blockSrc) && /patchRow\(/.test(blockSrc));
const outRuns = join(scratch, 'settingRuns.mjs');
await esbuild.build({
    entryPoints: [fileURLToPath(new URL('../src/utils/settingRuns.ts', import.meta.url))],
    bundle: true, format: 'esm', platform: 'node', outfile: outRuns, logLevel: 'silent',
});
const { beginRun, runOf, patchRow, settingState, subscribeRuns } = await import(pathToFileURL(outRuns).href);
check('the first mount of a turn claims it', beginRun('41', { theme: 'light', ui_scale: 100 }) === true);
check('a remount of the same turn does not apply it again', beginRun('41', { theme: 'dark' }) === false);
check('...and still restores what came BEFORE the first mount', runOf('41')?.theme.before === 'light');
let heard = 0;
const unhear = subscribeRuns(() => { heard++; });
const wasRun = runOf('41');
patchRow('41', 'theme', { undone: true });
unhear();
check('an Undo is remembered across the remount, for its own row only',
    runOf('41')?.theme.undone === true && runOf('41')?.theme.before === 'light' && !runOf('41')?.ui_scale.undone && beginRun('41', { theme: 'dark' }) === false);
check('...and the screen hears of it, as a new record', heard === 1 && runOf('41') !== wasRun);
check('another turn is its own', beginRun('42', { ui_scale: 100 }) === true && !runOf('42')?.ui_scale.undone);

const same = (x, y) => String(x) === String(y);
const stands = (row, now) => settingState(row, 'dark', now, same);
for (const [label, got, want] of [
    ['it holds what the change set', stands({ before: 'light' }, 'dark'), 'applied'],
    ['...even where nothing is known of before', stands({}, 'dark'), 'applied'],
    ['it held that before as well', stands({ before: 'dark' }, 'dark'), 'same'],
    ['put back here', stands({ before: 'light', undone: true }, 'light'), 'undone'],
    ['put back here, then changed in Settings', stands({ before: 'light', undone: true }, 'system'), 'other'],
    ['put back here, then set to the same value in Settings', stands({ before: 'light', undone: true }, 'dark'), 'applied'],
    ['changed since, with no press here', stands({ before: 'light' }, 'system'), 'other'],
    ['the save did not go through', stands({ before: 'light', failed: true }, 'light'), 'failed'],
    ['the save failed, and the value arrived another way', stands({ before: 'light', failed: true }, 'dark'), 'applied'],
]) check(`where a change stands: ${label}`, got === want, got);

section('which model a chat was talking to: named only where it changed');
const outModels = join(scratch, 'modelNames.mjs');
await esbuild.build({
    entryPoints: [fileURLToPath(new URL('../src/utils/modelNames.ts', import.meta.url))],
    bundle: true, format: 'esm', platform: 'node', outfile: outModels, logLevel: 'silent',
});
const { hostName, modelLine, modelMarks, sameModel } = await import(pathToFileURL(outModels).href);
for (const [host, name] of [
    ['openrouter.ai', 'OpenRouter'], ['api.anthropic.com', 'Anthropic'], ['api.openai.com', 'OpenAI'], ['chatgpt.com', 'ChatGPT'],
    ['generativelanguage.googleapis.com', 'Google'], ['api.deepseek.com', 'DeepSeek'], ['api.z.ai', 'Z.ai'], ['open.bigmodel.cn', 'Z.ai'],
    ['dashscope-intl.aliyuncs.com', 'Alibaba'], ['cn-hongkong.dashscope.aliyuncs.com', 'Alibaba'], ['api.moonshot.cn', 'Moonshot AI'],
    ['localhost', 'Local'], ['127.0.0.1', 'Local'], ['models.example.org', 'models.example.org'],
]) check(`${host} is called ${name}`, hostName(host) === name, hostName(host));
check('a name inside another domain is not taken for the provider',
    hostName('openrouter.ai.example.org') === 'openrouter.ai.example.org' && hostName('notopenai.com') === 'notopenai.com');
check('provider and model on one line', modelLine({ provider: 'openai', model: 'claude-x', host: 'api.anthropic.com' }) === 'Anthropic · claude-x');
check('Ollama needs no host to be named', modelLine({ provider: 'ollama', model: 'qwen:9b' }) === 'Ollama · qwen:9b');
check('a row stored before hosts were kept names the model alone, never a guess', modelLine({ provider: 'openai', model: 'old-model' }) === 'old-model');

const A = { provider: 'openai', model: 'model-a', host: 'api.anthropic.com' };
const B = { provider: 'openai', model: 'model-b', host: 'openrouter.ai' };
const askedOf = (id, who) => ({ id, role: 'user', ...(who ? { asked_with: who } : {}) });
const saidBy = (id, who) => ({ id, role: 'assistant', answered_by: who ?? null });
/** The marks as text: `id:kind:model`. */
const marks = (rows, live) => [...modelMarks(rows, live)].map(([id, m]) => `${id}:${m.kind}:${m.model.model}`).join(' ');
check('one model all the way through says nothing', marks([askedOf(1), saidBy(2, A), askedOf(3), saidBy(4, A)]) === '');
check('a second model: the first is named where it began, the switch above the message that made it',
    marks([askedOf(1), saidBy(2, A), askedOf(3), saidBy(4, A), askedOf(5), saidBy(6, B)]) === '1:named:model-a 5:switched:model-b');
check('back and forth marks every change, and names the first model once',
    marks([askedOf(1), saidBy(2, A), askedOf(3), saidBy(4, B), askedOf(5), saidBy(6, A), askedOf(7), saidBy(8, A)]) === '1:named:model-a 3:switched:model-b 5:switched:model-a');
check('the mark is there the moment the message is sent, before any answer',
    marks([askedOf(1), saidBy(2, A), askedOf(-9, B)]) === '1:named:model-a -9:switched:model-b');
check('a turn followed from another device uses the model the chat is set to now',
    marks([askedOf(1), saidBy(2, A), askedOf(3)], B) === '1:named:model-a 3:switched:model-b' && marks([askedOf(1), saidBy(2, A), askedOf(3)]) === '');
check('a switch before the first message has nothing to say', marks([askedOf(-1, B)]) === '' && marks([], B) === '');
check('who ANSWERED outranks who was asked: a backup that took over is what is named',
    marks([askedOf(1), saidBy(2, A), askedOf(-3, A), saidBy(-4, B)]) === '1:named:model-a -3:switched:model-b');
check('…and while the pick has not changed, the next message does not flash a switch that is not one',
    marks([askedOf(1, A), saidBy(2, B), askedOf(-3, A)]) === '' && marks([askedOf(1, A), saidBy(2, B), askedOf(-3, B)]) === '');
check('…the same for a chat read back from the server, whose questions carry the model they were sent to',
    marks([askedOf(1, A), saidBy(2, A), askedOf(3, A), saidBy(4, B), askedOf(5, A), saidBy(6, B), askedOf(-7, A)]) === '1:named:model-a 3:switched:model-b');
check('a question no model answered is still under the model it was sent to',
    marks([askedOf(-1, A), askedOf(3), saidBy(4, B)]) === '-1:named:model-a 3:switched:model-b');
check('an old chat with no names says nothing, and naming starts at the first turn that has one',
    marks([askedOf(1), saidBy(2), askedOf(3), saidBy(4)]) === ''
    && marks([askedOf(1), saidBy(2), askedOf(3), saidBy(4, A), askedOf(5), saidBy(6, B)]) === '3:named:model-a 5:switched:model-b');
check('a turn with no name between two of one model is not a switch', marks([askedOf(1), saidBy(2, A), askedOf(3), saidBy(4), askedOf(5), saidBy(6, A)]) === '');
check('an answer that opens the log carries its own mark', marks([saidBy(2, A), askedOf(3), saidBy(4, B)]) === '2:named:model-a 3:switched:model-b');
check('the same model at another provider is a switch; a missing host is not one',
    !sameModel(A, { ...A, host: 'openrouter.ai' }) && sameModel(A, { provider: 'openai', model: 'model-a' }) && !sameModel(A, { ...A, provider: 'ollama' }));

section('controls the learner presses: a mastery check, a card');
const outWrites = join(scratch, 'assistantWrites.mjs');
await esbuild.build({
    entryPoints: [fileURLToPath(new URL('../src/utils/assistantWrites.ts', import.meta.url))],
    bundle: true, format: 'esm', platform: 'node', outfile: outWrites, logLevel: 'silent',
});
const { splitChecks, splitWriteBlocks, writeBlocksAsText } = await import(pathToFileURL(outWrites).href);

const chk = splitChecks('You look ready.\n\n[[check:3:41]]');
check('a check marker becomes a target', chk.checks.length === 1 && chk.checks[0].nodeId === 41 && chk.checks[0].projectId === 3);
check('...and leaves the prose alone', chk.body === 'You look ready.');
check('a malformed check is stripped and offers nothing',
    splitChecks('Go. [[check:3:NONE]]').checks.length === 0 && !splitChecks('Go. [[check:3:NONE]]').body.includes('[['));
check('at most two checks, one per topic',
    splitChecks('[[check:1:2]][[check:1:2]][[check:1:3]][[check:1:4]]').checks.length === 2);
const practise = splitChecks('Work on these.\n\n[[practise:3:12]]');
check('practice of the weakest topics names its course and section, and leaves the prose alone',
    practise.practice?.projectId === 3 && practise.practice.section === 12 && practise.body === 'Work on these.' && splitChecks('[[practise:3]]').practice?.section === null);
check('a malformed one is stripped and offers nothing', splitChecks('Go. [[practise:ID]]').practice === null && !splitChecks('Go. [[practise:ID]]').body.includes('[['));
check('a section that is no id does not become the whole course', splitChecks('[[practise:3:NONE]][[practise:3:12]]').practice?.section === 12 && splitChecks('[[practise:3:0]]').practice === null && splitChecks('[[practise:3:]][[practise:3:12]]').practice?.section === 12);
check('a half-streamed one with spaces does not flash', splitChecks('Work. [[practise:3: 1', true).body === 'Work.');
check('a half-streamed check does not flash', !splitChecks('Ready [[che', true).body.includes('[['));

const CARD = 'Worth keeping:\n\n```card\ntopic: 3:41\nfront: What shifts in the Doppler effect?\nback: The observed frequency —\nnot the emitted one.\n```\n\nNext, the formula.';
const w = splitWriteBlocks(CARD);
check('a card block becomes a proposal', w.cards.length === 1 && w.cards[0].nodeId === 41 && w.cards[0].projectId === 3, JSON.stringify(w.cards));
check('a side may run over several lines', w.cards[0]?.back === 'The observed frequency —\nnot the emitted one.', JSON.stringify(w.cards[0]?.back));
check('the block leaves the text, the prose around it stays', w.body === 'Worth keeping:\n\nNext, the formula.', JSON.stringify(w.body));
check('a card missing a side is stripped and proposes nothing',
    splitWriteBlocks('```card\ntopic: 3:41\nfront: only a front\n```').cards.length === 0
    && splitWriteBlocks('```card\ntopic: 3:41\nfront: only a front\n```').body === '');
check('a card with no real topic proposes nothing', splitWriteBlocks('```card\ntopic: somewhere\nfront: a\nback: b\n```').cards.length === 0);
check('math with pipes and brackets survives inside a card',
    splitWriteBlocks('```card\ntopic: 1:2\nfront: What is $|x|$ for [[x]] = -3?\nback: 3\n```').cards[0]?.front === 'What is $|x|$ for [[x]] = -3?');
check('at most three cards a message',
    splitWriteBlocks(Array.from({ length: 5 }, (_, i) => `\`\`\`card\ntopic: 1:${i + 2}\nfront: q${i}\nback: a${i}\n\`\`\``).join('\n')).cards.length === 3);
const cap = splitWriteBlocks('Saving that.\n\n```capture\nFlux through a CLOSED surface counts enclosed charge;\nan open one does not.\n```');
check('an old capture block proposes nothing and its text stays in the answer', cap.captures === undefined
    && cap.body.includes('Flux through a CLOSED surface') && !cap.body.includes('```'), JSON.stringify(cap.body));
check('an empty one leaves nothing behind', splitWriteBlocks('```capture\n   \n```').body.trim() === '');
const twoCaps = splitWriteBlocks('One.\n```capture\nfirst note\n```\nBetween.\n```capture\nsecond note\n```\nAfter.');
check('two old capture blocks both stay as words, in order, with the prose around them',
    /One\.[\s\S]*first note[\s\S]*Between\.[\s\S]*second note[\s\S]*After\./.test(twoCaps.body) && !twoCaps.body.includes('```'), JSON.stringify(twoCaps.body));
const capArriving = splitWriteBlocks('Saving that.\n\n```capture\nFlux through a clo', true);
check('a capture block still arriving never shows its fence', !capArriving.body.includes('```') && capArriving.body.includes('Saving that.'), JSON.stringify(capArriving.body));
check('an ordinary code fence is left alone', splitWriteBlocks('```js\nconst a = 1;\n```').body === '```js\nconst a = 1;\n```');
const half = splitWriteBlocks('Here:\n\n```card\ntopic: 3:41\nfront: What shi', true);
check('a card still arriving never shows its source', !half.body.includes('```') && !half.body.includes('topic:') && half.cards.length === 0, JSON.stringify(half.body));
check('Copy keeps a card as its two sides, in words',
    /What shifts in the Doppler effect\?/.test(writeBlocksAsText(CARD)) && !/```|topic:/.test(writeBlocksAsText(CARD)));
check('readableAnswer carries the card and drops the check',
    copied(`${CARD}\n\n[[check:3:41]]`, []).includes('The observed frequency') && !copied(`${CARD}\n\n[[check:3:41]]`, []).includes('[['));
// A finished message built INSIDE a setMessages updater runs after the next
// line has emptied actionsRef, so every live turn would lose its lookup rows at
// settle. Both paths must read the list before the updater, never inside it.
check('a finished turn keeps its lookup rows: no updater reads actionsRef',
    !/actions:\s*actionsRef\.current/.test(drawerSrc) && (drawerSrc.match(/const looked = actionsRef\.current;/g) || []).length === 2);
check('the drawer renders checks and cards, resolves their topics, and draws no capture proposal',
    /<CheckButtons\b/.test(drawerSrc) && /<CardProposals\b/.test(drawerSrc) && !/CaptureProposals/.test(drawerSrc)
    && /splitChecks\(m\.content\)\.checks/.test(drawerSrc) && /(splitWriteBlocks\(m\.content\)|writes)\.cards\.map\(c => c\.nodeId\)/.test(drawerSrc));

section('another thing it prepares: a problem report the learner reviews and sends');
// A learner who is annoyed with the app explains in plain words, the assistant
// asks what it needs, and a drafted report opens Report a problem filled in,
// for the learner to review and send. The fence carries the issue forms' own
// field ids (tools/report-gates.mjs holds those to the templates).
const REPORT = [
    'I have put that together for you to check.',
    '',
    '```report',
    'kind: bug',
    'title: Study shows an empty screen on my Japanese deck',
    'what happened: I pressed Study on the deck.',
    'Expected: the first card. Got: an empty screen.',
    'steps: 1. Open the deck',
    '2. Press Study',
    'problem: this line belongs to steps, not to an idea field',
    'environment: Windows 11, the model wrote this',
    '```',
].join('\n');
const rw = splitWriteBlocks(REPORT);
const rep = rw.reports?.[0];
check('a report block becomes one proposal with its kind and title',
    rw.reports?.length === 1 && rep?.kind === 'bug' && rep?.title === 'Study shows an empty screen on my Japanese deck', JSON.stringify(rw.reports));
check('a field named in words ("what happened") is the form id what-happened',
    rep?.fields?.['what-happened']?.startsWith('I pressed Study on the deck.'), JSON.stringify(rep?.fields));
check('a line that only LOOKS like a field ("Expected: …") stays in the answer above it',
    /Expected: the first card\. Got: an empty screen\./.test(rep?.fields?.['what-happened'] || ''));
check('an answer may run over several lines', rep?.fields?.steps?.startsWith('1. Open the deck\n2. Press Study'), JSON.stringify(rep?.fields?.steps));
check('another kind\'s field id is text in this one, never a field of its own',
    !('problem' in (rep?.fields || {})) && /belongs to steps/.test(rep?.fields?.steps || ''));
check('the machine report is never taken from the model', !('environment' in (rep?.fields || {}))
    && !/Windows 11/.test(JSON.stringify(rep?.fields || {})));
check('the block leaves the text; the sentence before it stays', rw.body === 'I have put that together for you to check.', JSON.stringify(rw.body));
check('a kind the forms do not have proposes nothing, and is still stripped',
    splitWriteBlocks('```report\nkind: complaint\ntitle: x\nwhat-happened: y\n```').reports?.length === 0
    && splitWriteBlocks('Hm.\n\n```report\nkind: complaint\ntitle: x\n```').body === 'Hm.');
check('the kinds a model reaches for land on the three forms',
    splitWriteBlocks('```report\nkind: ai content\ncontent: it said 2+2=5\n```').reports?.[0]?.kind === 'content'
    && splitWriteBlocks('```report\nkind: feature request\nproblem: no offline mode\n```').reports?.[0]?.kind === 'idea'
    && splitWriteBlocks('```report\nkind: bug (something is broken)\nwhat-happened: x\n```').reports?.[0]?.kind === 'bug');
check('a report with nothing in it proposes nothing', splitWriteBlocks('```report\nkind: bug\n```').reports?.length === 0);
check('one report a message', splitWriteBlocks(`${REPORT}\n\n${REPORT}`).reports?.length === 1);
const halfReport = splitWriteBlocks('Here it is:\n\n```report\nkind: bug\ntitle: Study shows an empty', true);
check('a report still arriving never shows its source and proposes nothing yet',
    !halfReport.body.includes('```') && !halfReport.body.includes('kind:') && halfReport.reports?.length === 0, JSON.stringify(halfReport.body));
check('a report the model forgot to close is read once the turn has settled',
    splitWriteBlocks('Done.\n\n```report\nkind: idea\ntitle: Offline decks\nproblem: I cannot tell which decks work offline').reports?.[0]?.fields?.problem === 'I cannot tell which decks work offline');
const copiedReport = copied(REPORT, []);
check('Copy carries the report in words, under the form\'s own questions',
    copiedReport.includes('Something is broken: Study shows an empty screen on my Japanese deck')
    && copiedReport.includes('What happened?\nI pressed Study on the deck.')
    && !/```|kind:|what-happened:/.test(copiedReport), JSON.stringify(copiedReport));
check('the drawer renders it, and a turn whose answer is only a report is not "no answer"',
    /<ReportProposals reports=\{writes\.reports\} turnKey=\{turnKey\} \/>/.test(drawerSrc)
    && /writes\.cards\.length \+ writes\.reports\.length\b[^;]*> 0/.test(drawerSrc));
const proposalsSrcR = readFileSync(fileURLToPath(new URL('../src/components/AssistantProposals.tsx', import.meta.url)), 'utf8');
check('Review opens the SAME dialog as Settings, filled in from the draft',
    /<ReportProblemDialog[\s\S]{0,200}prefill=\{report\}/.test(proposalsSrcR) && /import ReportProblemDialog from '\.\/ReportProblemDialog'/.test(proposalsSrcR));
check('...and it survives the turn being redrawn under its stored id (the key is the TURN)',
    /const key = `\$\{turnKey\}:report:\$\{i\}`/.test(proposalsSrcR) && /draftKey=\{`assistant:\$\{key\}`\}/.test(proposalsSrcR));
const dialogSrc = readFileSync(fileURLToPath(new URL('../src/components/ReportProblemDialog.tsx', import.meta.url)), 'utf8');
check('the dialog makes no request: its only way out is a link the learner presses',
    !/\bapi\.|fetch\(/.test(dialogSrc) && /href=\{url\}/.test(dialogSrc));
// Both sit on the shared dialog stack, where only the topmost takes Escape;
// dialog-gates.mjs presses the key on the real pair.
check('Escape in the dialog closes the dialog, not the assistant under it',
    /useDialogFocus\(true, panelRef/.test(dialogSrc) && /useDialogFocus\(open && !docked, overlayRef/.test(drawerSrc));

section('what a proposal does depends on what its topic IS');
// A model asked to add "which frequency changes?" to a topic that already has
// it can write "which frequency changes — the source's or the observed one?":
// past the server's exact-front check, a near-duplicate.
const { similarFront } = await import(pathToFileURL(outWrites).href);
const HAVE = ['In the Doppler effect, which frequency changes?', 'What is the speed of sound in air?'];
check('a reworded card is recognised as one the learner has',
    similarFront("In the Doppler effect, which frequency changes — the source's or the observed one?", HAVE) === HAVE[0]);
check('a different question on the same topic is not', similarFront('Why does a siren sound lower once it has passed?', HAVE) === null);
check('Cyrillic words count as words', similarFront('Какая частота меняется в эффекте Доплера?', ['В эффекте Доплера какая частота меняется']) !== null);
check('a two-word front is too short to call similar', similarFront('Doppler effect', ['Doppler effect']) === null);
const proposalsSrc = readFileSync(fileURLToPath(new URL('../src/components/AssistantProposals.tsx', import.meta.url)), 'utf8');
check('a check draws only on a TOPIC — not a section, a note or a deck stage', /l\?\.kind === 'topic'/.test(proposalsSrc));
check('a completed topic\'s check says Retake', /status === 'completed'[^]{0,120}Retake the mastery check/.test(proposalsSrc));
check('a card draws on a topic or a deck stage, never a section or a note',
    /x\.label\?\.kind === 'topic' \|\| x\.label\?\.kind === 'stage'/.test(proposalsSrc));
check('the preview names a similar card before Add, and says when the course is not active',
    /similarFront\(card\.front/.test(proposalsSrc) && /projectStatus !== 'active'/.test(proposalsSrc));
const gateSrc = readFileSync(fileURLToPath(new URL('../src/components/MasteryGateModal.tsx', import.meta.url)), 'utf8');
// Before: a retake the learner FAILED offered "Skip topic", which turns a
// proven, completed topic into a skipped one and throws its finish date away.
check('a retake is decided by the status the draw returns', /setRetake\(drawn\.status === 'completed'\)/.test(gateSrc));
check('a retake offers neither Skip nor "Mark done anyway"',
    /offerMarkAnyway = advisory && !!onMarkAnyway && !retake/.test(gateSrc) && /offerSkip = !!onSkip && !retake/.test(gateSrc)
    && !/\{onSkip && \(/.test(gateSrc) && !/\{advisory && onMarkAnyway && \(/.test(gateSrc));
// Every way out of the result screen goes through `leave` (Continue, the X,
// Escape); clicked through, check-pass-close-gates.mjs.
check('a passed retake closes rather than completing the topic again',
    /const leave = submitted && !retake && !checkRefused && \(shownResult\?\.passed \|\| \(completedHere && result\?\.passed\)\) \? \(\) => onPassed\(completedHere, !!shownResult\?\.passed\) : onClose;/.test(gateSrc));

section('a turn is drawn in the order it happened');
// With native tool calls, text from consecutive rounds runs together
// ("…Let me search for it.The learner shared…") and the lookups are parked above
// both texts. The server records WHERE each lookup happened (`at`) and breaks
// the text between rounds; this splitter cuts both texts at those places
// (src/utils/turnTimeline.ts).
const outTimeline = join(scratch, 'turnTimeline.mjs');
await esbuild.build({
    entryPoints: [fileURLToPath(new URL('../src/utils/turnTimeline.ts', import.meta.url))],
    bundle: true, format: 'esm', platform: 'node', outfile: outTimeline, logLevel: 'silent',
});
const { splitTurnTimeline, summarizeLookups, safeCut } = await import(pathToFileURL(outTimeline).href);
const shape = (parts) => parts.map(p => (p.kind === 'text' ? `T:${p.text}` : `L:${p.actions.map(a => a.arg).join('+')}`)).join(' | ');
{
    const THINK1 = 'I have web lookup available. Let me search for it.';
    const THINK2 = 'The learner shared their own portfolio site.';
    const SAID1 = 'Let me search the library again for files:';
    const SAID2 = "You're right — here are the actual Physics files.";
    // The pre-change record: the glued texts, rows with no place.
    const before = splitTurnTimeline({
        reasoning: THINK1 + THINK2,
        content: SAID1 + SAID2,
        actions: [{ tool: 'search_web', arg: 'example.com', count: 4 }, { tool: 'find_in_library', arg: 'physics', count: 5 }],
    });
    check('(control) a turn stored before places existed draws exactly as it did: rows above, one reasoning, one answer',
        before.unplaced.length === 2 && before.reasoning.length === 1 && before.answer.length === 1
        && before.answer[0].text.includes("files:You're right"), shape(before.answer));
    // The same turn as it is now recorded.
    const now = splitTurnTimeline({
        reasoning: `${THINK1}\n\n${THINK2}`,
        content: `${SAID1}\n\n${SAID2}`,
        actions: [
            { tool: 'search_web', arg: 'example.com', count: 4, at: { reasoning: THINK1.length, content: 0 } },
            { tool: 'find_in_library', arg: 'pdf', count: 5, at: { reasoning: THINK1.length + 2 + THINK2.length, content: SAID1.length } },
            { tool: 'find_in_library', arg: 'exam', count: 3, at: { reasoning: THINK1.length + 2 + THINK2.length, content: SAID1.length } },
        ],
    });
    check('a lookup made while thinking sits INSIDE the reasoning, between the passes it separates',
        shape(now.reasoning) === `T:${THINK1} | L:example.com | T:${THINK2}`, shape(now.reasoning));
    check('...and the panel header is told about it', now.reasoningLookups.length === 1 && now.reasoningLookups[0].arg === 'example.com');
    check('lookups made after the answer began sit BETWEEN its paragraphs, together',
        shape(now.answer) === `T:${SAID1} | L:pdf+exam | T:${SAID2}`, shape(now.answer));
    check('nothing is left for the old place', now.unplaced.length === 0);
    const early = splitTurnTimeline({ reasoning: THINK1, content: SAID1, actions: [{ tool: 'search_web', arg: 'q', at: { reasoning: 0, content: 0 } }] });
    check('a lookup before any thinking opens the reasoning', shape(early.reasoning) === `L:q | T:${THINK1}`, shape(early.reasoning));
    const noThought = splitTurnTimeline({ reasoning: '', content: SAID1, actions: [{ tool: 'search_web', arg: 'q', at: { reasoning: 0, content: 0 } }] });
    check('with no reasoning to sit in, it stands above the answer as rows always did', noThought.unplaced.length === 1 && noThought.reasoning.length === 0);
    const waiting = splitTurnTimeline({ reasoning: THINK1, content: '', actions: [{ tool: 'search_web', arg: 'q', at: { reasoning: 5, content: 40 } }] });
    check('a row whose answer text has not arrived yet (a replay catching up) waits above, never lost', waiting.unplaced.length === 1);
    const live = splitTurnTimeline({ reasoning: '', content: SAID1, actions: [{ tool: 'find_in_library', arg: 'pdf', state: 'running', at: { reasoning: 0, content: SAID1.length } }] });
    check('while it runs, the row stands right under the words that asked for it', shape(live.answer) === `T:${SAID1} | L:pdf`, shape(live.answer));
    const grown = splitTurnTimeline({ reasoning: '', content: `${SAID1}\n\n${SAID2}`, actions: live.answer[1].actions });
    check('the text before a row keeps its key as the answer grows, so its visuals are not redrawn',
        live.answer[0].key === grown.answer[0].key && grown.answer[2]?.key !== grown.answer[0].key);
    const fence = 'Here:\n```python\nx = 1\ny = 2\n```\nAfter.';
    check('a place inside a code block moves to the end of the block', fence.slice(0, safeCut(fence, fence.indexOf('y = 2'))).endsWith('```')
        && safeCut(fence, 5) === 5);
    const clamp = splitTurnTimeline({ reasoning: 'r', content: 'short', actions: [{ tool: 'x', arg: 'late', at: { reasoning: 0, content: 999 } }] });
    check('a place past the end of the text lands at the end', shape(clamp.answer) === 'T:short | L:late', shape(clamp.answer));
    const counted = summarizeLookups([
        { tool: 'search_web', arg: 'a' }, { tool: 'search_web', arg: 'b' },
        { tool: 'project_state', arg: '113', label: 'VWO Physics' }, { tool: 'project_state', arg: 'VWO physics', label: 'VWO Physics' },
        { tool: 'read_document', arg: '28', label: 'Exam 9.pdf' }, { tool: 'read_document', arg: '28 pages 6-11', label: 'Exam 9.pdf' },
    ]);
    check('the header counts each tool and names each thing once',
        JSON.stringify(counted) === JSON.stringify([
            { tool: 'search_web', count: 2, names: ['a', 'b'] },
            { tool: 'project_state', count: 2, names: ['VWO Physics'] },
            { tool: 'read_document', count: 2, names: ['Exam 9.pdf'] },
        ]), JSON.stringify(counted));
    check('a paste of the new turn keeps its paragraphs apart', copied(`${SAID1}\n\n${SAID2}`, []).includes(`${SAID1}\n\n${SAID2}`));
}

section('the chat draws the timeline, and the terminal frame pairs text with rows');
{
    const reasoningSrc = readFileSync(fileURLToPath(new URL('../src/components/ReasoningPanel.tsx', import.meta.url)), 'utf8');
    const actionsSrc = readFileSync(fileURLToPath(new URL('../src/components/AiActions.tsx', import.meta.url)), 'utf8');
    const apiSrc = readFileSync(fileURLToPath(new URL('../src/api.ts', import.meta.url)), 'utf8');
    for (const [who, src] of [['the drawer', drawerSrc]]) {
        check(`${who} splits each turn into its timeline`, /splitTurnTimeline\(\{ reasoning/.test(src));
        check(`${who} hands the reasoning its pieces and its lookups`, /parts=\{timeline\??\.reasoning\}/.test(src) && /lookups=\{timeline\??\.reasoningLookups\}/.test(src));
        check(`${who} draws only UNPLACED rows in the old spot`, /<AiActions actions=\{timeline\??\.unplaced\}/.test(src) && !/<AiActions actions=\{(m|msg)\.actions\}/.test(src));
        check(`${who} draws the answer piece by piece, rows between`, /timeline\??\.answer/.test(src) && /part\.kind === 'lookups'/.test(src));
        check(`${who} never re-opens the reasoning once the answer is on screen`, /!contentStartedRef\.current\)/.test(src));
    }
    check('the reasoning header names what was looked up, folded or not', /describeLookups\(lookups, t\)/.test(reasoningSrc) && /phrases\.map/.test(reasoningSrc));
    check('every header phrase is a count key', (actionsSrc.match(/\{\{count\}\}/g) || []).length >= 6);
    check('the stream hands the STORED rows over with the stored text', /actions: Array\.isArray\(json\.actions\) \? json\.actions as AiAction\[\] : null/.test(apiSrc)
        && /Array\.isArray\(json\.actions\) && !json\.done && !json\.cancelled/.test(apiSrc));
    check('a followed turn reads the terminal frame before it tracks rows', /if \(evt\.done \|\| evt\.cancelled\) \{\s*terminal = true;\s*(?:stopped = !!evt\.cancelled;\s*)?if \(typeof evt\.content === 'string'/.test(drawerSrc));
    check('the drawer keeps the streamed text RAW (rows are measured in it) and strips markers per piece',
        // A piece is a paragraph run, or (since attachments) the text between
        // two pictures the answer pointed into — stripped one piece at a time either way.
        /setStreamed\(full\)/.test(drawerSrc) && !/setStreamed\(stripCitationMarkers/.test(drawerSrc) && /const drawn = renderBody\((?:part|seg)\.text, arriving/.test(drawerSrc));
    check('…including the old tutor\'s markers in the conversations it left behind', /splitTutorActions\(withoutPhotoDrafts\(content, streaming\), streaming\)/.test(drawerSrc));
    check('the tutor panel is gone, so there is one chat surface', !existsSync(fileURLToPath(new URL('../src/components/AIPanel.tsx', import.meta.url))));
}

section('the log reads like a page: the question goes up once, the answer never moves it');
{
    // Following every token moved the line being read up the screen several
    // times a second. The only scroll a turn makes is putting the question at
    // the top; what streams in is written below it (useReadingScroll).
    const outScroll = join(scratch, 'useReadingScroll.mjs');
    await esbuild.build({
        entryPoints: [fileURLToPath(new URL('../src/hooks/useReadingScroll.ts', import.meta.url))],
        bundle: true, format: 'esm', platform: 'node', outfile: outScroll, logLevel: 'silent',
    });
    const { roomFor, scrollTargetFor, textBelow, pageStep, newestStoredQuestion, storedCopyOf, anchorsView } = await import(pathToFileURL(outScroll).href);
    // The provisional question is swapped for its stored copy, or taken off by
    // a failed turn. Words alone matched the same words asked earlier, so a
    // failed repeat kept the room under the older question.
    const log = [
        { id: 7, role: 'user', content: 'Hello' }, { id: 8, role: 'assistant', content: 'Hi.' },
    ];
    const placedHello = { id: -100, content: 'Hello', after: newestStoredQuestion(log) };
    check('the newest stored question is the highest stored question id, 0 for none',
        placedHello.after === 7 && newestStoredQuestion([{ id: -5, role: 'user', content: 'x' }, { id: 9, role: 'assistant', content: 'y' }]) === 0);
    check('a failed repeat of an earlier question is not its stored copy', storedCopyOf(placedHello, log) === null);
    check('the stored copy of a question sent here is found',
        storedCopyOf(placedHello, [...log, { id: 9, role: 'user', content: 'Hello' }, { id: 10, role: 'assistant', content: 'Hi again.' }]) === 9);
    check('a newer stored question with other words is not its copy',
        storedCopyOf(placedHello, [...log, { id: 9, role: 'user', content: 'Something else' }]) === null);
    check('a stored question is never retargeted again', storedCopyOf({ id: 9, content: 'Hello', after: 7 }, [...log, { id: 11, role: 'user', content: 'Hello' }]) === null);
    // A log that does not follow the stream must say when the reply runs past
    // its bottom edge: strangers read a still screen as a reply that stopped.
    // Scroller box ends at y=900 with 16 px padding, so text is seen down to 884.
    check('text past the bottom edge counts as below, the padding does not', textBelow(1000, 900, 16) === 116 && textBelow(884, 900, 16) === 0 && textBelow(600, 900, 16) < 0);
    // One press turns one page, never straight to the end: a reader halfway
    // down a long answer must not skip the middle (two outside readers did).
    // A view 800 px tall moves on 640 px, keeping the last fifth in sight.
    check('"More below" moves on one page, never past the last line',
        pageStep(5000, 800) === 640 && pageStep(300, 800) === 300 && pageStep(0, 800) === 0 && pageStep(-40, 800) === 0,
        [pageStep(5000, 800), pageStep(300, 800), pageStep(0, 800), pageStep(-40, 800)].join(' '));
    // A 200 px view with the button over its bottom 60 px: a fifth (40) is
    // less than that, so the step stops at the button's top edge (140).
    check('...and on a short view stops where the button starts, so no line under it is skipped',
        pageStep(5000, 200, 60) === 140 && pageStep(5000, 800, 60) === 640 && pageStep(5000, 200, 260) === 160,
        [pageStep(5000, 200, 60), pageStep(5000, 800, 60), pageStep(5000, 200, 260)].join(' '));
    check('the "more below" button shows only while text is below, and turns a page',
        /\{!showList && moreBelow && \(/.test(drawerSrc) && /onClick=\{scroll\.nextPage\}/.test(drawerSrc)
        && /useEffect\(\(\) => \{ scroll\.measure\(\); \}\);/.test(drawerSrc));
    // `below` changes while a reply streams; the object the panel's effects
    // list must not, or the open effect re-runs and sends the log to the
    // bottom the moment the button appears (it did, before this check).
    const hookSrc = readFileSync(fileURLToPath(new URL('../src/hooks/useReadingScroll.ts', import.meta.url)), 'utf8');
    const memo = hookSrc.match(/const scroll = useMemo\(\s*\(\) => \(\{([^}]*)\}\),\s*\[([^\]]*)\]/);
    check('the scroll object keeps one identity: "below" is returned beside it, not in it',
        !!memo && !/\bbelow\b/.test(memo[1] + memo[2]) && /return \[scroll, below\] as const;/.test(hookSrc)
        && /const \[scroll, moreBelow\] = useReadingScroll/.test(drawerSrc), memo ? memo[1] : 'no useMemo found');
    // Stated geometry: a scroller `client` tall at viewport y=`at`, padding `pad`
    // top and bottom, its content box starting one padding down, the question
    // `offset` px into that box, the log scrolled to `st`.
    const cases = [
        { offset: 600, client: 500, pad: 16, at: 100, st: 50 },   // a long conversation, short answer so far
        { offset: 0, client: 700, pad: 16, at: 60, st: 0 },       // the first question of a chat
        { offset: 2400, client: 320, pad: 12, at: 0, st: 2000 },  // a phone with the keyboard up
    ];
    const wrong = cases.filter(({ offset, client, pad, at, st }) => {
        const room = roomFor(offset, client, pad, pad);
        const maxScroll = pad + room + pad - client;
        const target = scrollTargetFor(at + pad + offset - st, at, st, pad);
        // The question at the top, one padding below the edge, and the room
        // under it is exactly enough: no clamp, no blank page beyond it.
        return target !== offset || maxScroll !== offset;
    });
    // Arithmetic only: the two formulas agree with each other. That the log
    // really holds still is measured in a browser (assistant-scroll-gates.mjs).
    check('the room made and the scroll target agree (arithmetic)', wrong.length === 0, JSON.stringify(wrong));
    check('no room is made for a box already taller than the view', roomFor(0, 0, 16, 16) === 0);
    check('the turns carry the id the question is found by again', /data-turn-id=\{m\.id\}/.test(drawerSrc) && /<div ref=\{scroll\.contentRef\}/.test(drawerSrc));
    // The calls that may move the log, and no other: opening (bottom), the
    // list and a new chat (top), a question just asked (anchor), and the
    // question leaving the list (release; retarget only renames its row), and
    // the reader's own press of "More below" (nextPage, its onClick only), and
    // a search result opened at its message (toRow, once per open), and a talk
    // running aloud, whose newest words stay in sight until the reader scrolls
    // up (the second toBottom, checked on its own below), and a change the tutor
    // prepared, whose box is kept whole in sight until the reader touches the log
    // (holdBottom; assistant-drawer-gates.mjs checks that it lets go). A new call, or any hand-set scrollTop/scrollTo/scrollIntoView, is a new
    // reason for the log to move on its own, and needs its own case here.
    // Focus that asks not to scroll (`focus({ preventScroll: true })`, after
    // a tapped answer) moves nothing, so it is the one use of the log's
    // element left out, with the one that hands it to a size watcher: the bar
    // under a talk grows, and what the watcher calls is the checked toBottom;
    // whether a prepared box is in view is only measured.
    const watched = 'const log = scroll.ref.current;';
    const calls = (drawerSrc.replaceAll(watched, '').match(/scroll\.(?:anchor|toTop|toBottom|holdBottom|toRow|release|retarget|nextPage|ref\.current(?!\?\.focus\(\{ preventScroll: true \}\)))\b/g) || []).sort();
    check('only opening, the list, a new chat, a new question, a dropped one, a search result, a running talk, a prepared change and the reader\'s press move the log',
        JSON.stringify(calls) === JSON.stringify(['scroll.anchor', 'scroll.holdBottom', 'scroll.nextPage', 'scroll.release', 'scroll.retarget', 'scroll.toBottom', 'scroll.toBottom', 'scroll.toRow', 'scroll.toTop', 'scroll.toTop'])
        && drawerSrc.split(watched).length === 3 && (drawerSrc.match(/\blog\.(?!getBoundingClientRect\b|addEventListener\b|removeEventListener\b)\w+/g) || []).length === 0
        && !/\.scrollTop\s*=|\.scrollTo\(|\.scrollBy\(|\.scrollIntoView\(/.test(drawerSrc), calls.join(', '));
    check('a running talk moves the log only while the reader is at its end',
        drawerSrc.includes('if (followTalkRef.current) scroll.toBottom();')
        && drawerSrc.includes('if (talkOnScreen) keepTalkInSight();')
        && drawerSrc.includes('new ResizeObserver(keepTalkInSight)')
        && /onScroll=\{talkOnScreen \? [\s\S]{0,200}followTalkRef\.current = el\.scrollHeight - el\.scrollTop - el\.clientHeight < TALK_FOLLOWS_PX/.test(drawerSrc));
    // A conversation cleared for another gives up the question sent here, or
    // the same words put back for another device's failed turn would move the
    // view. A question that merely left the list keeps them: a refused turn
    // puts it back, and it must keep the top (the browser suite's refused turn).
    check('a cleared conversation is no longer the one sent here; a dropped question still is',
        /const resetView = \(\) => \{[^]{0,400}?sentRef\.current = null;[^]{0,400}?\n    \};/.test(drawerSrc)
        && !/sentRef\.current = null;\s*placedRef\.current = null;\s*scroll\.release\(\);/.test(drawerSrc));
    // A "was history loading?" flag missed: React renders the rows and the
    // flag's reset in one pass. What this panel put at the end has a
    // provisional (negative) id; a stored row never moves the view.
    // A failed turn's question put back beside its card also has a negative
    // id. Put back for a turn from another device, it moved the view while the
    // learner read an earlier answer; put back for the question sent here (the
    // server dropped it), it must keep the top (the browser suite's refused
    // turn).
    check('a question sent here goes to the top; a stored row does not', anchorsView(-5, false, 'Hi', null) && !anchorsView(12, false, 'Hi', null));
    check('a failed turn from another device put back does not move the view',
        !anchorsView(-6, true, 'Hello', null) && !anchorsView(-6, true, 'Hello', 'Something else'));
    check('the question sent here, dropped and put back, keeps the top', anchorsView(-6, true, 'Hello', 'Hello'));
    const bubbles = drawerSrc.match(/const bubbleId = -Date\.now\(\) - 2;\s*splicedUserIdsRef\.current\.set\(bubbleId, /g) || [];
    const userRows = drawerSrc.match(/id: \w+, role: 'user'/g) || [];
    check('the drawer asks anchorsView for every question it adds, put-back bubbles marked',
        /const putBack = splicedUserIdsRef\.current\.has\(lastQuestionId\);\s*if \(!anchorsView\(lastQuestionId, putBack, content, sentRef\.current\)\) return;\s*sentRef\.current = putBack \? null : content;\s*placedRef\.current = [^;]+;\s*scroll\.anchor\(lastQuestionId\);/.test(drawerSrc)
        && /if \(stored\) \{\s*sentRef\.current = null;/.test(drawerSrc)
        && /const userId = -Date\.now\(\);/.test(drawerSrc)
        && bubbles.length === 2 && userRows.length === 3, `bubbles ${bubbles.length}, user rows added ${userRows.length}`);
    check('a question swapped for its stored copy keeps the place; one taken off drops the room',
        /const stored = storedCopyOf\(placed, messages\);\s*if \(stored\) \{[\s\S]{0,200}?scroll\.retarget\(stored\);\s*\} else \{[\s\S]{0,300}?scroll\.release\(\);/.test(drawerSrc)
        && /after: storedBefore \}/.test(drawerSrc));
    // A question sent while the first open still reads the history: the
    // load's end re-ran "open at the newest message" and threw the question's
    // place away, mid-answer.
    check('a history load that ends after a question was sent here leaves it at the top',
        /loadRef\.current = loadingHistory \? \{ placed: placedRef\.current \} : null;/.test(drawerSrc)
        && /else if \(!loadingHistory && load && placedRef\.current && placedRef\.current !== load\.placed\) return;\s*else scroll\.toBottom\(\);/.test(drawerSrc));
    // \r?\n: a Windows checkout has CRLF line ends.
    const reset = drawerSrc.match(/const resetView = \(\) => \{\r?\n([\s\S]*?)\r?\n    \};/);
    check('a new empty chat drops the room left under the last question', !!reset && /scroll\.toTop\(\);/.test(reset[1]));
}

// The server records what each change replaced (server/assistantSettings.js),
// and tells the model so on the next turn. A marker the client refuses changes
// nothing, so recording it would tell the model it replaced a value it never
// touched; a fourth key is dropped by the client's cap the same way.
section('the server records only the changes the client applies');
{
    const { settingKeysIn, settingsBefore } = await import('../server/assistantSettings.js');
    const outTables = join(scratch, 'tables.mjs');
    await esbuild.build({
        stdin: {
            contents: "export { LANGUAGES } from './src/i18n'; export { NUMBER_STYLES } from './src/utils/numberFormat';",
            resolveDir: fileURLToPath(new URL('..', import.meta.url)), loader: 'ts',
        },
        bundle: true, format: 'esm', platform: 'node', outfile: outTables, logLevel: 'silent',
    });
    const { LANGUAGES, NUMBER_STYLES } = await import(pathToFileURL(outTables).href);
    const settingsSrc = readFileSync(fileURLToPath(new URL('../src/utils/assistantSettings.ts', import.meta.url)), 'utf8');
    const namesIn = (table) => [...(settingsSrc.match(new RegExp(`const ${table}[^=]*= \\{([\\s\\S]*?)\\n\\};`))?.[1] ?? '')
        .matchAll(/(\w+): '#/g)].map(m => m[1]);
    const accentNames = namesIn('ACCENT_NAMES');
    const tintNames = [...namesIn('TINT_NAMES'), ...namesIn('TINT_WORDS')];
    check('the name tables were read off the client', accentNames.length >= 16 && tintNames.length >= 20, `${accentNames.length} accents, ${tintNames.length} tints`);

    check('a value the client refuses records nothing: theme purple',
        settingKeysIn('[[set:theme:purple]]').length === 0, JSON.stringify(settingKeysIn('[[set:theme:purple]]')));
    check('…nor an interface size of 900', settingKeysIn('[[set:ui_scale:900]]').length === 0);
    check('…and no value is recorded as replaced', settingsBefore('[[set:theme:purple]] [[set:ui_scale:900]]', () => null) === null);
    check('a value it applies is recorded', settingKeysIn('[[set:theme:dark]]').join(',') === 'theme');
    check('every language code and its own name is recorded', LANGUAGES.every(l => [l.code, l.name].every(v => settingKeysIn(`[[set:ui_language:${v}]]`).join() === 'ui_language')));
    check('a fourth distinct key is dropped, as the client drops it',
        settingKeysIn('[[set:theme:dark]] [[set:ui_scale:120]] [[set:contrast:more]] [[set:motion:reduce]]').join(',') === 'theme,ui_scale,contrast');
    check('a refused marker does not take one of the three places',
        settingKeysIn('[[set:theme:purple]] [[set:ui_scale:120]] [[set:contrast:more]] [[set:motion:reduce]]').join(',') === 'ui_scale,contrast,motion');
    check('a key spelled like an object property is nothing', settingKeysIn('[[set:constructor:on]] [[set:contrast:none]]').length === 0);
    const protoValues = ['accent:constructor', 'page colour:__proto__', 'contrast:toString', 'motion:constructor', 'line_spacing:hasOwnProperty']
        .filter((m) => splitSettingChanges(`[[set:${m}]]`).changes.length > 0);
    check('…nor a value spelled like one: the client applies none of them', protoValues.length === 0, protoValues.join(', '));

    // Every key and alias against every value either side knows, plus refusals.
    const keys = ['theme', 'theme_tint', 'page colour', 'page_color', 'tint', 'accent_color', 'accent', 'ui_scale', 'scale', 'text size',
        'ui_language', 'language', 'interface_language', 'number_format', 'numbers', 'number_separator', 'contrast', 'motion', 'reduce motion',
        'letter_spacing', 'word_spacing', 'line_spacing', 'reading_line', 'read_aloud', 'card_audio_autoplay', 'confirm_answers',
        'key_shortcuts', 'shortcuts', 'larger_ui', 'speech_rate', 'reading_speed', 'speech_speed', 'drill_time_scale',
        'Reduce-Motion', 'UI Scale', 'Page-Colour', 'TEXT_SIZE', 'Interface Language'];
    const values = [...new Set([
        'system', 'light', 'Dark', 'auto', 'AUTO', 'automatic', 'warm', 'purple',
        'standard', 'more', 'full', 'reduce', 'normal', 'wider', 'widest', 'default', 'high', 'higher', 'reduced', 'less', 'none', 'double',
        'on', 'off', 'yes', 'no', 'true', 'false', '1', '0', 'enabled', 'disabled', 'loud',
        // Every plain object has these: a table read with `in` or `[]` takes them.
        'constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf',
        '49', '50', '79', '80', '100', '120%', '160', '161', '200', '201', '900', '1e2', 'abc', '49.5', '79.5', '160.5', '200.5', '50%',
        '#0e7490', '#ABCDEF', '#abc', 'red2', ...accentNames, ...tintNames,
        ...LANGUAGES.flatMap(l => [l.code, l.name, l.name.toUpperCase()]), 'xx', 'English language',
        // English names ("Persian"): the client takes them, so a change made with one is recorded.
        ...LANGUAGES.map(l => new Intl.DisplayNames(['en'], { type: 'language' }).of(l.code)), 'ENGLISH', 'Turkish',
        ...NUMBER_STYLES.map(s => s.id), ...NUMBER_STYLES.map(s => s.id.replace(/\s/g, ' ')), '1_234.5',
    ])];
    const disagree = [];
    for (const key of keys) for (const value of values) {
        const client = validateSettingChange(key, value)?.key ?? null;
        const server = settingKeysIn(`[[set:${key}:${value}]]`)[0] ?? null;
        if (client !== server) disagree.push(`${key}:${value} client=${client} server=${server}`);
    }
    // A language by its name on screen ("Chinees" in Dutch) is read by the page alone, so an
    // answer that holds one is not this side's to wave through.
    const { markersUnclear } = await import('../server/assistantSettings.js');
    const onScreen = LANGUAGES.flatMap(ui => LANGUAGES.map(l => new Intl.DisplayNames([ui.code], { type: 'language' }).of(l.code)));
    // The page itself, in each interface language: what it takes, this side reads or calls unclear.
    const outPage = join(scratch, 'page.mjs');
    await esbuild.build({
        stdin: {
            contents: "export { default as i18n } from './src/i18n'; export { validateSettingChange } from './src/utils/assistantSettings';",
            resolveDir: fileURLToPath(new URL('..', import.meta.url)), loader: 'ts',
        },
        bundle: true, format: 'esm', platform: 'node', outfile: outPage, logLevel: 'silent', plugins: [storeStub],
    });
    const onPage = await import(pathToFileURL(outPage).href);
    const past = []; let pageOnly = 0;
    for (const ui of LANGUAGES) {
        onPage.i18n.language = ui.code; onPage.i18n.resolvedLanguage = ui.code;
        for (const name of onScreen) {
            const marker = `[[set:language:${name}]]`;
            if (!onPage.validateSettingChange('language', name) || settingKeysIn(marker).length) continue;
            pageOnly++;
            if (!markersUnclear(`[[set:theme:dark]] ${marker}`)) past.push(`${ui.code}:${name}`);
        }
    }
    check(`no language name the page takes slips past the server (${pageOnly} it reads alone)`, pageOnly > 200 && past.length === 0, past.slice(0, 5).join());
    const waved = onScreen.filter(name => !settingKeysIn(`[[set:language:${name}]]`).length && !markersUnclear(`[[set:theme:dark]] [[set:language:${name}]]`));
    check(`a marker only the page reads makes the answer unclear, in ${onScreen.length} names`, onScreen.length > 300 && waved.length === 0, waved.slice(0, 5).join());
    check('…so do two values for one key, and a plain answer is clear', markersUnclear('[[set:language:Chinees]] [[set:language:en]]') && markersUnclear('[[set:theme:dark]] [[set:theme:light]]')
        && !markersUnclear('[[set:theme:dark]] [[set:theme:Dark]] [[set:language:Dutch]]') && !markersUnclear('No marker.'));
    check(`the server's table agrees with the client's on ${keys.length * values.length} markers`, disagree.length === 0,
        `${disagree.length} disagree, e.g. ${disagree.slice(0, 4).join('; ')}`);
}

rmSync(scratch, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
