#!/usr/bin/env node
/**
 * settings-vocabulary-gates.mjs — a switch never says ON over a save that failed.
 *
 * What a setting LOOKS like (nothing shouts, one disclosure shape, a named
 * disclosure, its own width, a switch and not a tick) is reported, and fails
 * nothing, by `node tools/style-lint.mjs` (`--only caps`, `stump` or `setting`).
 *
 * The rule is re-run against the shapes it was written for (PRE_FIX at the
 * bottom): one that no longer fires on the code that caused it is a comment.
 *
 *   node tools/settings-vocabulary-gates.mjs
 *   node tools/settings-vocabulary-gates.mjs --json
 */
import { readFileSync, globSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const findings = [];
let checked = 0;
const fail = (rule, file, line, detail, fix) => findings.push({ rule, file, line, detail, fix });
const lineOf = (src, index) => src.slice(0, index).split('\n').length;

/** Comments, blanked character for character so line numbers do not move. */
const blindComments = (src) => src
    .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
    .replace(/^[ \t]*\/\/.*$/gm, (c) => ' '.repeat(c.length));

// A switch flips the moment it is pressed and the write follows. When the
// write fails, the switch must go back to what is stored: four of them
// (the feed dials, resource hunting, "Offer simulations and widgets to any
// model", "Use AI features") stayed in the new position over an error toast,
// or over nothing but a console line, saying a setting was on that was off.
// The rule: a handler that sets the state the switch SHOWS (`checked={x…}` →
// `setX`) before its write sets that same state again on the failure path (a
// `catch` or `finally` block, or a `.catch(` callback); `src/utils/switchSaver.ts`
// does both for you. Every `<Switch>` and `<SwitchLine>` (a switch with its name,
// which hands its handler straight on) in the interface is judged, and one
// whose handler cannot be found is a finding, not a pass.
/** The bracketed span that starts at `open` (an index of `{` or `(`), counted. */
const spanAt = (src, open) => {
    const [o, c] = src[open] === '(' ? ['(', ')'] : ['{', '}'];
    let depth = 0;
    for (let i = open; i >= 0 && i < src.length; i++) {
        if (src[i] === o) depth++;
        else if (src[i] === c && --depth === 0) return src.slice(open, i + 1);
    }
    return '';
};
const STORE_ACTION = Symbol('store action');
/** The body of what `name` names in this file, STORE_ACTION, or null when it cannot be found. */
function handlerNamed(src, name) {
    if (new RegExp(`const ${name} = useStore\\(`).test(src)) return STORE_ACTION; // judged where it lives
    // The state's own setter: a form's draft, which its Save button writes.
    if (new RegExp(`const \\[\\w+, ${name}\\] = useState\\b`).test(src)) return `${name}(`;
    const arrow = new RegExp(`const ${name} = (?:useCallback\\(\\s*)?(?:async\\s+)?(?:\\([^)]*\\)|\\w+)(?:\\s*:\\s*[\\w<>\\[\\]|]+)?\\s*=>\\s*`).exec(src);
    if (arrow) {
        const at = arrow.index + arrow[0].length;
        return src[at] === '{' ? spanAt(src, at) : src.slice(at, src.indexOf('\n', at));
    }
    const fn = new RegExp(`(?:async\\s+)?function ${name}\\s*\\(`).exec(src);
    if (fn) {
        const params = spanAt(src, fn.index + fn[0].length - 1);
        const open = src.indexOf('{', fn.index + fn[0].length - 1 + params.length);
        return spanAt(src, open);
    }
    return null;
}
/** The code a `<Switch … />`'s onChange runs, STORE_ACTION, or null. */
function handlerOf(src, el) {
    const inline = /\bonChange=\{\s*(?:async\s+)?(?:\([^)]*\)|\w+)\s*=>\s*\{/.exec(el);
    if (inline) return spanAt(el, inline.index + inline[0].length - 1);
    const call = /\bonChange=\{\s*(?:async\s+)?(?:\([^)]*\)|\w+)\s*=>\s*(?:void\s+)?(\w+)\(/.exec(el);
    const bare = /\bonChange=\{\s*(\w+)\s*\}/.exec(el);
    const name = call?.[1] ?? bare?.[1];
    return name ? handlerNamed(src, name) : null;
}
function switchRevertsOnFailure(raw, file) {
    const src = blindComments(raw);
    // One `<Switch … />` at a time: a handler is never looked for past its own element.
    for (const el of src.matchAll(/<Switch(?:Line)?\b(?:(?!\/>)[\s\S])*\/>/g)) {
        const shown = /\bchecked=\{\s*!*\s*(\w+)/.exec(el[0]);
        if (!shown) continue; // shows nothing it could leave wrong
        const setter = new RegExp(`\\bset${shown[1][0].toUpperCase()}${shown[1].slice(1)}\\(`);
        const body = handlerOf(src, el[0]);
        if (body === STORE_ACTION) continue;
        if (body === null) {
            fail('revert', file, lineOf(src, el.index), `cannot find what this switch's \`onChange\` runs, so cannot tell whether a failed save leaves it wrong`,
                'write the handler as a `const` (or a function) in this file, or inline');
            continue;
        }
        // A call to a saver made by `switchSaver()` is the write (and owns the revert).
        const savers = [...src.matchAll(/(\w+)\s*=\s*(?:useRef\(\s*)?switchSaver\(\)/g)].map((m) => m[1]);
        const write = body.search(new RegExp(`\\bawait\\b|\\.then\\(|\\btry\\s*\\{|writeSetting\\(|api\\.${savers.map((s) => `|\\b${s}\\(`).join('')}`));
        const before = write < 0 ? '' : body.slice(0, write);
        if (!setter.test(before)) continue; // not optimistic: shows what the server answered
        const failurePaths = [
            ...[...body.matchAll(/\b(?:catch\s*(?:\([^)]*\))?|finally)\s*\{/g)].map((m) => spanAt(body, m.index + m[0].length - 1)),
            ...[...body.matchAll(/\.catch\(/g)].map((m) => spanAt(body, m.index + m[0].length - 1)),
        ];
        if (!failurePaths.some((p) => setter.test(p))) {
            fail('revert', file, lineOf(src, el.index), `this switch moves (\`${setter.source.slice(2, -2)}\`) before saving and stays there when the save fails`,
                'save it through `switchSaver` (src/utils/switchSaver.ts), or set the same state back on the failure path');
        }
    }
}

for (const file of globSync('src/**/*.tsx', { cwd: ROOT }).map((f) => f.replace(/\\/g, '/')).sort()) {
    const src = readFileSync(path.join(ROOT, file), 'utf8');
    if (!/<Switch(?:Line)?\b/.test(src)) continue;
    if (file === 'src/components/ui/SwitchLine.tsx') continue; // judged where it is used
    checked++;
    switchRevertsOnFailure(src, file);
}
// A glob that stopped matching would pass this rule on nothing.
if (checked < 5) fail('revert', 'src', 1, `only ${checked} files with a <Switch> found`, 'fix the glob');

const PRE_FIX = [
    {
        why: 'a failed save that clears some OTHER state and leaves the switch moved (shape)',
        file: 'src/components/settings/FeedSettingsPanel.tsx',
        src: `const saveBool = async (key: BoolKey, value: boolean) => {
        setBools(prev => ({ ...prev, [key]: value }));
        try {
            await api.setSetting(key, value ? 'true' : 'false');
        } catch (e: any) {
            setSaving(false);
            addToast('error', tr("Failed to save"), e.message);
        }
    };
<Switch id={id} label={label} checked={bools[key]} onChange={v => void saveBool(key, v)} />`,
    },
    {
        why: 'an inline handler that moves the switch and never puts it back (shape)',
        file: 'src/components/settings/ThisComputerSection.tsx',
        src: `<Switch checked={keepRunning} label="Keep the server running" onChange={async next => {
            setKeepRunning(next);
            try { await desktopApi.keepRunning(next); }
            catch { addToast('error', tr("Could not change the setting")); }
        }} />`,
    },
    {
        why: 'a switch with its name that moves and never goes back (shape)',
        file: 'src/components/welcome/WelcomeFlow.tsx',
        src: `<SwitchLine checked={startAtLogin} label="Start when I sign in" onChange={async next => {
            setStartAtLogin(next);
            try { await desktopApi.startAtLogin(next); }
            catch { addToast('error', tr("Could not change the setting")); }
        }} />`,
    },
    {
        why: 'a switch whose handler is not in the file (shape)',
        file: 'src/components/settings/VisualKindsPanel.tsx',
        src: `export function Row({ onToggle }) { return <Switch checked={anyModel} onChange={onToggle} label="x" />; }`,
    },
    {
        why: 'the feed dial left switched on over "Failed to save"',
        file: 'src/components/settings/FeedSettingsPanel.tsx',
        src: `const saveBool = async (key: BoolKey, value: boolean) => {
        setBools(prev => ({ ...prev, [key]: value }));
        try {
            await api.setSetting(key, value ? 'true' : 'false');
        } catch (e: any) {
            addToast('error', tr("Failed to save"), e.message);
        }
    };
<Switch id={id} label={label} checked={bools[key]} onChange={v => void saveBool(key, v)} />`,
    },
    {
        why: '"Use AI features" left flipped over a console line',
        file: 'src/components/settings/AISettings.tsx',
        src: `const handleToggleAI = () => {
        const next = !aiEnabledRef.current;
        aiEnabledRef.current = next;
        setAiEnabled(next);
        writeSetting('ai_enabled', String(next))
            .then(() => announceAI())
            .catch(e => console.error('Saving ai_enabled failed:', e));
    };
<Switch checked={aiEnabled} onChange={handleToggleAI} label={tr("Use AI features")} />`,
    },
];

const blind = PRE_FIX.filter((c) => {
    const before = findings.length;
    switchRevertsOnFailure(c.src, c.file);
    return !findings.splice(before).length;
});

if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ checked, findings, blind: blind.map((c) => c.why) }, null, 2));
} else {
    for (const c of blind) console.log(`  FAIL the rule no longer fires on ${c.why}`);
    for (const f of findings) console.log(`  FAIL ${f.rule}: ${f.detail}\n        ${f.file}:${f.line}\n        -> ${f.fix}`);
    const failed = findings.length + blind.length;
    console.log(`\n${checked + PRE_FIX.length - failed} passed, ${failed} failed`);
}
process.exit(findings.length || blind.length ? 1 : 0);
