// tools/toast-gates.mjs — how long a notification lives, and what keeps it alive.
//
// Run:  node tools/toast-gates.mjs          (the working tree)
//       node tools/toast-gates.mjs --head   (HEAD's store and Toast, to watch the
//                                            cases fail on the pre-fix code)
//
// WHY. A toast that vanishes after 4 s whatever it said fails the reader. An error that explains why a save did not happen is the one
// message the learner must be able to finish reading — and to copy from, which
// means getting a pointer or the keyboard onto it — and a 4 s clock gave a
// second-language reader no time to do either.
//   - an error lives 8 s, anything else 4 s;
//   - the countdown stops while the toast is hovered OR holds focus, and resumes
//     with what was left (never a blink) once neither is true;
//   - an identical toast still collapses into the first and restarts its clock,
//     and a bump during a hover does not start a clock under the pointer.
// The REAL store and the REAL ToastContainer are bundled into jsdom; time is a
// virtual clock installed after the bundle loads (React's scheduler captured the
// real timers at load and keeps them), so a case advances it by hand.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const HEAD = process.argv.includes('--head');

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const section = (s) => console.log(`\n${s}`);

const headFiles = {
    name: 'head-files',
    setup(build) {
        if (!HEAD) return;
        build.onLoad({ filter: /[\\/]src[\\/](store\.ts|components[\\/]Toast\.tsx)$/ }, (args) => {
            const rel = args.path.slice(root.length + 1).replace(/\\/g, '/');
            return {
                contents: execFileSync('git', ['show', `HEAD:${rel}`], { cwd: root, encoding: 'utf8' }),
                loader: rel.endsWith('.tsx') ? 'tsx' : 'ts',
            };
        });
    },
};
const bundle = (await esbuild.build({
    stdin: {
        contents: `
            import { useStore } from './src/store';
            import ToastContainer from './src/components/Toast';
            import { createElement, act } from 'react'; import { createRoot } from 'react-dom/client';
            const mount = (el) => {
                const root = createRoot(el);
                act(() => root.render(createElement(ToastContainer)));
                return root;
            };
            window.__gate = { useStore, mount, act };`,
        resolveDir: root, loader: 'tsx',
    },
    bundle: true, write: false, format: 'iife', platform: 'browser', logLevel: 'silent', jsx: 'automatic', loader: { '.css': 'empty' },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [headFiles],
})).outputFiles[0].text;

/** A fresh store, a mounted container and a virtual clock. `advance(ms)` fires what falls due. */
function fresh() {
    const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', { url: 'http://localhost/', runScripts: 'outside-only' });
    const w = dom.window;
    w.matchMedia = () => ({ matches: false, addEventListener() { }, removeEventListener() { } });
    w.IS_REACT_ACT_ENVIRONMENT = true;
    w.MessageChannel = MessageChannel;
    w.eval(bundle);
    const { useStore, mount, act } = w.__gate;
    const root = mount(w.document.getElementById('root'));

    let now = 1_000_000, seq = 0;
    const timers = new Map();
    w.Date.now = () => now;
    w.setTimeout = (fn, ms = 0) => { const id = ++seq; timers.set(id, { at: now + ms, fn }); return id; };
    w.clearTimeout = (id) => { timers.delete(id); };
    const advance = (ms) => {
        const end = now + ms;
        for (;;) {
            let next = null;
            for (const [id, t] of timers) if (t.at <= end && (!next || t.at < next.t.at)) next = { id, t };
            if (!next) break;
            timers.delete(next.id);
            now = Math.max(now, next.t.at);
            act(() => next.t.fn());
        }
        now = end;
    };
    const fire = (el, type, init = {}) => act(() => { el?.dispatchEvent(new w.MouseEvent(type, { bubbles: true, cancelable: true, relatedTarget: null, ...init })); });
    return {
        w, act, advance, pending: () => timers.size,
        add: (type, message, details) => act(() => useStore.getState().addToast(type, message, details)),
        toasts: () => useStore.getState().toasts,
        has: (message) => useStore.getState().toasts.some(t => t.message === message),
        // The box the pointer is over: the live region's child, the card itself.
        card: () => w.document.querySelector('[role="alert"], [role="status"]')?.firstElementChild,
        hover: (el) => fire(el, 'mouseover'),
        unhover: (el) => fire(el, 'mouseout'),
        focus: (el) => act(() => { el?.focus(); }),
        blur: (el) => act(() => { el?.blur(); }),
        dismissButton: () => w.document.querySelector('button[aria-label="Dismiss notification"]'),
        unmount: () => { act(() => root.unmount()); w.close(); },
    };
}

// ---------------------------------------------------------------------------
section('how long a toast lives depends on what it says');
{
    const s = fresh();
    s.add('success', 'Saved'); s.add('info', 'FYI'); s.add('error', 'Could not save');
    s.advance(3900);
    check('at 3.9 s all three are still up', s.has('Saved') && s.has('FYI') && s.has('Could not save'));
    s.advance(200);
    check('a success is gone at 4 s', !s.has('Saved'));
    check('an info is gone at 4 s', !s.has('FYI'));
    check('an error is still up at 4.1 s', s.has('Could not save'));
    s.advance(3800);
    check('an error is still up at 7.9 s', s.has('Could not save'));
    s.advance(200);
    check('an error is gone at 8.1 s', !s.has('Could not save'));
    s.unmount();
}
{
    const s = fresh();
    s.add('error', 'Failed to create item', 'SQLITE_CONSTRAINT: a long reason');
    s.advance(5000);
    check('an error that carries details lives as long as any error', s.has('Failed to create item'));
    s.advance(3100);
    check('…and goes at 8 s', !s.has('Failed to create item'));
    s.unmount();
}

section('a hovered toast does not count down');
{
    const s = fresh();
    s.add('success', 'Saved');
    s.advance(3000);
    s.hover(s.card());
    s.advance(60_000);
    check('a minute under the pointer and it is still there', s.has('Saved'));
    s.unmount();
}
{
    const s = fresh();
    s.add('error', 'Could not save');
    s.advance(7500);
    s.hover(s.card());
    s.advance(30_000);
    s.unhover(s.card());
    s.advance(1400);
    check('after the pointer leaves, what was left is given back (not a blink)', s.has('Could not save'));
    s.advance(300);
    check('…and then it goes', !s.has('Could not save'));
    s.unmount();
}
{
    const s = fresh();
    s.add('success', 'Saved');
    s.advance(1000);
    s.hover(s.card()); s.unhover(s.card());
    s.advance(2900);
    check('a quick hover does not reset the clock: 1 s + 2.9 s and it is still up', s.has('Saved'));
    s.advance(700);
    check('…and gone once the original 4 s has passed', !s.has('Saved'));
    s.unmount();
}

section('a toast holding keyboard focus does not count down');
{
    const s = fresh();
    s.add('success', 'Saved');
    s.advance(3000);
    s.focus(s.dismissButton());
    s.advance(60_000);
    check('focus on its dismiss button keeps it up', s.has('Saved'));
    s.blur(s.dismissButton());
    s.advance(1600);
    check('focus leaving lets it finish', !s.has('Saved'));
    s.unmount();
}
{
    const s = fresh();
    s.add('success', 'Saved');
    s.focus(s.dismissButton());
    s.hover(s.card());
    s.unhover(s.card());
    s.advance(60_000);
    check('the pointer leaving while focus is still inside does not restart the clock', s.has('Saved'));
    s.blur(s.dismissButton());
    s.advance(4100);
    check('…it resumes when focus leaves too', !s.has('Saved'));
    s.unmount();
}

section('an identical toast still collapses into the first and restarts its clock');
{
    const s = fresh();
    s.add('success', 'Saved');
    s.advance(3000);
    s.add('success', 'Saved');
    check('one toast, counted twice', s.toasts().length === 1 && s.toasts()[0].count === 2);
    s.advance(3000);
    check('the bump restarted the clock (6 s in, still up)', s.has('Saved'));
    s.advance(1100);
    check('…and it ends 4 s after the bump', !s.has('Saved'));
    s.unmount();
}
{
    const s = fresh();
    s.add('error', 'Could not save');
    s.advance(2000);
    s.hover(s.card());
    s.advance(5000);
    s.add('error', 'Could not save');
    s.advance(60_000);
    check('a duplicate arriving under the pointer does not start a clock beneath it', s.has('Could not save') && s.toasts()[0].count === 2);
    s.unhover(s.card());
    s.advance(7900);
    check('after the pointer leaves the bump\'s full 8 s is there', s.has('Could not save'));
    s.advance(300);
    check('…and it ends', !s.has('Could not save'));
    s.unmount();
}

section('dismissing leaves nothing behind');
{
    const s = fresh();
    s.add('success', 'Saved');
    s.hover(s.card());
    s.act(() => s.dismissButton()?.click());
    check('the toast is gone', s.toasts().length === 0);
    check('and no timer is left to remove a later one early', s.pending() === 0, `${s.pending()} pending`);
    s.add('success', 'Saved');
    s.advance(3900);
    check('an identical toast added afterwards gets its own full 4 s', s.has('Saved'));
    s.unmount();
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
// filler line 1
// filler line 2
// filler line 3
// filler line 4
// filler line 5
// filler line 6
// filler line 7
// filler line 8
// filler line 9
// filler line 10
// filler line 11
// filler line 12
// filler line 13
// filler line 14
// filler line 15
// filler line 16
// filler line 17
// filler line 18
// filler line 19
// filler line 20
// filler line 21
// filler line 22
// filler line 23
// filler line 24
// filler line 25
// filler line 26
// filler line 27
// filler line 28
// filler line 29
// filler line 30
// filler line 31
// filler line 32
// filler line 33
// filler line 34
// filler line 35
// filler line 36
// filler line 37
// filler line 38
// filler line 39
// filler line 40
// filler line 41
// filler line 42
// filler line 43
// filler line 44
// filler line 45
// filler line 46
// filler line 47
// filler line 48
// filler line 49
// filler line 50
// filler line 51
// filler line 52
// filler line 53
// filler line 54
// filler line 55
// filler line 56
// filler line 57
// filler line 58
// filler line 59
// filler line 60
// filler line 61
// filler line 62
// filler line 63
// filler line 64
// filler line 65
// filler line 66
// filler line 67
// filler line 68
// filler line 69
// filler line 70
// filler line 71
// filler line 72
// filler line 73
// filler line 74
// filler line 75
// filler line 76
// filler line 77
// filler line 78
// filler line 79
// filler line 80
// filler line 81
// filler line 82
// filler line 83
// filler line 84
// filler line 85
// filler line 86
// filler line 87
// filler line 88
// filler line 89
// filler line 90
// filler line 91
// filler line 92
// filler line 93
// filler line 94
// filler line 95
// filler line 96
// filler line 97
// filler line 98
// filler line 99
// filler line 100
// filler line 101
// filler line 102
// filler line 103
// filler line 104
// filler line 105
// filler line 106
// filler line 107
// filler line 108
// filler line 109
// filler line 110
// filler line 111
// filler line 112
// filler line 113
// filler line 114
// filler line 115
// filler line 116
// filler line 117
// filler line 118
// filler line 119
// filler line 120
// filler line 121
// filler line 122
// filler line 123
// filler line 124
// filler line 125
// filler line 126
// filler line 127
// filler line 128
// filler line 129
// filler line 130
// filler line 131
// filler line 132
// filler line 133
// filler line 134
// filler line 135
// filler line 136
// filler line 137
// filler line 138
// filler line 139
// filler line 140
// filler line 141
// filler line 142
// filler line 143
// filler line 144
// filler line 145
// filler line 146
// filler line 147
// filler line 148
// filler line 149
// filler line 150
// filler line 151
// filler line 152
// filler line 153
// filler line 154
// filler line 155
// filler line 156
// filler line 157
// filler line 158
// filler line 159
// filler line 160
// filler line 161
// filler line 162
// filler line 163
// filler line 164
// filler line 165
// filler line 166
// filler line 167
// filler line 168
// filler line 169
// filler line 170
// filler line 171
// filler line 172
// filler line 173
// filler line 174
// filler line 175
// filler line 176
// filler line 177
// filler line 178
// filler line 179
// filler line 180
// filler line 181
// filler line 182
// filler line 183
// filler line 184
// filler line 185
// filler line 186
// filler line 187
// filler line 188
// filler line 189
// filler line 190
// filler line 191
// filler line 192
// filler line 193
// filler line 194
// filler line 195
// filler line 196
// filler line 197
// filler line 198
// filler line 199
// filler line 200
