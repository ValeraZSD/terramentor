// mcp/views/bridge.js — what both views share (mcp/views.js puts it before
// check.js or review.js, in one script):
//
//   - the MCP Apps JSON-RPC conversation with the host over postMessage
//     (protocol 2026-01-26);
//   - the host's theme variables, set through CSSOM because the policy allows no
//     style attribute, and the view's height reports;
//   - the app's words in the learner's language, with i18next `{{name}}` and
//     `_one`/`_other` keys;
//   - `h()`, which builds the DOM from text nodes: no string is parsed as markup
//     or run as code.
'use strict';

const TM = (() => {
    const PROTOCOL = '2026-01-26';
    const host = window.parent;
    const SVG = 'http://www.w3.org/2000/svg';
    let nextId = 1;
    const waiting = new Map();
    const handlers = Object.create(null);

    const words = (() => {
        try { return JSON.parse(document.getElementById('tm-strings').textContent || '{}'); } catch { return {}; }
    })();
    let table = words.en || {};
    let plural = new Intl.PluralRules('en');
    let appLanguage = null;

    /** The shipped languages written right to left (src/i18n/index.ts holds the app's own list). */
    const RTL = ['ar', 'he', 'fa'];

    function setLanguage(code) {
        const c = String(code || '').trim().replace(/_/g, '-');
        // A host says zh-TW or iw: the same rule as server/interfaceCode.js, which a view cannot import.
        const parts = c.toLowerCase().split('-').filter((p, i, all) => !all.slice(1, i + 1).some((q) => q.length === 1));
        const has = (...names) => names.some((n) => parts.includes(n));
        const base = parts[0] === 'iw' ? 'he' : parts[0] !== 'zh' ? parts[0] : has('hant') || (!has('hans') && has('tw', 'hk', 'mo')) ? 'zh-Hant' : 'zh';
        const pick = words[c] ? c : (words[base] ? base : 'en');
        table = words[pick] || {};
        try { plural = new Intl.PluralRules(c || pick); } catch { plural = new Intl.PluralRules(pick); }
        document.documentElement.lang = pick;
        document.documentElement.dir = RTL.includes(pick) ? 'rtl' : 'ltr';
    }

    /** The language the learner chose in Terramentor wins over the host's. */
    function setAppLanguage(code) {
        if (typeof code !== 'string' || !code) return;
        appLanguage = code;
        setLanguage(code);
    }

    function t(key, vars) {
        const find = (k) => (table[k] != null ? table[k] : (words.en || {})[k]);
        let s = null;
        if (vars && typeof vars.count === 'number') s = find(`${key}_${plural.select(vars.count)}`) ?? find(`${key}_other`);
        if (s == null) s = find(key) ?? key;
        return String(s).replace(/\{\{\s*(\w+)\s*\}\}/g, (m, name) => (vars && vars[name] != null ? String(vars[name]) : m));
    }

    // Course text keeps its own direction: an English question in a Hebrew view
    // reads left to right, its question mark at its own end. The rule is the
    // app's (src/utils/direction.ts): the script most of the words are in.
    const RTL_LETTER = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Adlam}]/u;
    const NOT_WORDS = /\$\$[\s\S]*?\$\$|\$[^$\n]*\$|\\[A-Za-z]+|<\/?[A-Za-z!][^<>]{0,300}>|&#?\w{1,12};|```[\s\S]*?(?:```|$)|`[^`\n]*`|\]\([^()\s]*\)|https?:\/\/\S+|\[[a-z]+:[^[\]]{0,300}\]/g;
    const INLINE_TAG = /^<\/?(?:a|abbr|b|del|em|font|i|ins|kbd|mark|q|s|small|span|strong|sub|sup|u)\b/i;
    function wordsLean(text) {
        let lean = 0;
        let some = false;
        for (const word of String(text ?? '').replace(NOT_WORDS, (m) => (INLINE_TAG.test(m) ? '' : ' ')).split(/\s+/)) {
            const letters = word.match(/\p{L}/gu);
            if (!letters) continue;
            const rtl = RTL_LETTER.test(letters[0]);
            if (!rtl && letters.length === 1) continue;
            some = true;
            lean += rtl ? 1 : -1;
        }
        return { lean, some };
    }
    /** The `dir` of an element that draws course text; a number or a formula is left to right, a tie takes the view's. */
    function dirOf(text) {
        const { lean, some } = wordsLean(text);
        if (lean) return lean > 0 ? 'rtl' : 'ltr';
        return some || !String(text ?? '').trim() ? null : 'ltr';
    }
    /** The `dir` of a box course text sits in, an option or a step: one with no words keeps the view's side. */
    const boxDir = (text) => (wordsLean(text).some ? dirOf(text) : null);
    /** Course text inside a line of the view's own: isolated, so neither reorders the other. A <bdi> with no `dir` goes by its first letter, so a tie names the direction. */
    const own = (text, tie = document.documentElement.dir) => h('bdi', { dir: dirOf(text) || tie }, text);

    function send(msg) {
        host.postMessage({ jsonrpc: '2.0', ...msg }, '*');
    }

    function request(method, params) {
        const id = nextId++;
        return new Promise((resolve, reject) => {
            waiting.set(id, { resolve, reject });
            send({ id, method, params: params || {} });
        });
    }

    function notify(method, params) {
        send({ method, ...(params ? { params } : {}) });
    }

    window.addEventListener('message', (event) => {
        if (event.source !== host) return;
        const msg = event.data;
        if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') return;
        if (msg.id != null && msg.method === undefined) {
            const w = waiting.get(msg.id);
            if (!w) return;
            waiting.delete(msg.id);
            if (msg.error) w.reject(new Error(String(msg.error.message || 'The host refused the request.')));
            else w.resolve(msg.result);
            return;
        }
        if (msg.method === 'ui/notifications/host-context-changed') return applyContext(msg.params || {});
        if (msg.method === 'ui/resource-teardown' || msg.method === 'ping') {
            if (msg.id != null) send({ id: msg.id, result: {} });
            return;
        }
        const handle = handlers[msg.method];
        if (handle) {
            try { handle(msg.params || {}); } catch (err) { showError(err); }
        } else if (msg.id != null) {
            send({ id: msg.id, error: { code: -32601, message: 'Method not found' } });
        }
    });

    // A fill and the text drawn on it are taken from the host only as a pair: a
    // host sending one half would put its text on the view's fallback fill. Half
    // a pair is dropped, so both halves fall back together.
    const COLOUR_PAIRS = [
        ['--color-background-primary', '--color-text-primary'],
        ['--color-background-inverse', '--color-text-inverse'],
    ];
    function halfPairs(vars) {
        const half = new Set();
        for (const [fill, text] of COLOUR_PAIRS) {
            if ((typeof vars[fill] === 'string') !== (typeof vars[text] === 'string')) { half.add(fill); half.add(text); }
        }
        return half;
    }

    function applyContext(ctx) {
        const root = document.documentElement;
        if (ctx.theme === 'dark' || ctx.theme === 'light') {
            root.dataset.theme = ctx.theme;
            root.style.setProperty('color-scheme', ctx.theme);
        }
        const vars = ctx.styles && ctx.styles.variables;
        if (vars && typeof vars === 'object') {
            const half = halfPairs(vars);
            for (const [name, value] of Object.entries(vars)) {
                if (half.has(name)) continue;
                if (/^--[A-Za-z0-9-]{1,64}$/.test(name) && typeof value === 'string' && value.length <= 400) root.style.setProperty(name, value);
            }
            for (const name of half) root.style.removeProperty(name);
        }
        if (!appLanguage && typeof ctx.locale === 'string') setLanguage(ctx.locale);
    }

    let lastHeight = 0;
    let lastWidth = 0;
    const resized = () => {
        const box = document.documentElement.getBoundingClientRect();
        const height = Math.ceil(box.height);
        const width = Math.ceil(box.width);
        if (height === lastHeight && width === lastWidth) return;
        lastHeight = height;
        lastWidth = width;
        notify('ui/notifications/size-changed', { width, height });
    };
    new ResizeObserver(resized).observe(document.body);

    function h(tag, props, ...children) {
        const el = document.createElement(tag);
        for (const [key, value] of Object.entries(props || {})) {
            if (value == null || value === false) continue;
            if (key.startsWith('on')) {
                if (typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value);
            } else if (key === 'class') {
                el.className = value;
            } else {
                el.setAttribute(key, value === true ? '' : String(value));
            }
        }
        append(el, children);
        return el;
    }

    function append(el, children) {
        for (const child of children.flat(Infinity)) {
            if (child == null || child === false) continue;
            el.append(child instanceof Node ? child : document.createTextNode(String(child)));
        }
    }

    /** Line icons, 20 units square, drawn from path data held here (never from a message). */
    const ICONS = {
        up: 'M5 12.5 10 7.5l5 5',
        down: 'M5 7.5l5 5 5-5',
        undo: 'M7.5 4.5 4 8l3.5 3.5M4 8h7.5a4.5 4.5 0 0 1 0 9H9',
        check: 'M4.5 10.5l3.5 3.5 7.5-8',
        cross: 'M5.5 5.5l9 9M14.5 5.5l-9 9',
    };
    function icon(name) {
        const svg = document.createElementNS(SVG, 'svg');
        svg.setAttribute('viewBox', '0 0 20 20');
        svg.setAttribute('aria-hidden', 'true');
        svg.setAttribute('class', `icon icon-${name}`);
        const path = document.createElementNS(SVG, 'path');
        path.setAttribute('d', ICONS[name] || '');
        svg.append(path);
        return svg;
    }

    const app = document.getElementById('app');
    // The first screen that has a landing place (data-autofocus) is read when
    // it appears, though nothing in the view held focus yet, as long as the
    // frame itself has the keyboard.
    let landed = false;
    function announce(el) {
        const line = document.getElementById('tm-announce');
        if (!line || !el) return;
        const name = el.getAttribute('aria-label');
        // Text node by text node, so a topic and a front do not run together,
        // leaving out what is hidden from a screen reader (step numbers).
        const parts = [];
        const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
            const words = n.nodeValue.replace(/\s+/g, ' ').trim();
            if (words && !n.parentElement.closest('[aria-hidden="true"]')) parts.push(words);
        }
        const text = parts.join(' ');
        line.textContent = name ? `${name}. ${text}` : text;
    }
    function mount(...children) {
        const had = document.activeElement && app.contains(document.activeElement) ? document.activeElement : null;
        const keep = had ? had.dataset.focus : null;
        app.replaceChildren();
        append(app, children);
        const first = !landed && !!app.querySelector('[data-autofocus]');
        if (first) landed = true;
        // Focus moves only while this view's document has it: a screen that
        // lands while the learner types in the host's own composer, first
        // screen included, never pulls the keyboard out of it.
        if (!document.hasFocus() || (!first && !had)) {
            // That first screen is still heard: its landing place is read out
            // once from a status line outside the view, which nothing else
            // writes, so later re-renders are not read out.
            if (first) announce(app.querySelector('[data-autofocus]'));
            return;
        }
        // The same control again after a re-render keeps the keyboard where it was.
        let again = keep ? app.querySelector(`[data-focus="${CSS.escape(keep)}"]`) : null;
        // A button the new screen disables (Previous on the first question, Up
        // on the top step) cannot take focus: its enabled neighbour does.
        if (again && again.disabled) again = [...again.parentElement.children].find(el => el.matches('button:not([disabled])')) || null;
        // A control the new screen no longer has: the screen's own landing
        // place (data-autofocus), else its first control, so the keyboard is
        // never dropped on the page and a screen reader hears the new screen.
        // The region is not live, or each re-render would read out whole.
        const target = again || app.querySelector('[data-autofocus]') || app.querySelector('button:not([disabled]), input, textarea');
        if (target) target.focus();
    }

    function showError(err) {
        const text = String((err && err.message) || err || 'Something went wrong.');
        mount(h('div', { class: 'notice notice-error', role: 'alert', dir: dirOf(text) }, text));
    }

    const textOf = (result) => (result && Array.isArray(result.content) ? result.content : [])
        .filter(c => c && c.type === 'text' && typeof c.text === 'string').map(c => c.text).join('\n');

    /** A tool call through the host; its answer's data, or an Error with the text the server wrote. */
    async function callTool(name, args) {
        const result = await request('tools/call', { name, arguments: args });
        if (!result || result.isError) throw new Error(textOf(result) || 'Terramentor did not answer.');
        return result.structuredContent || {};
    }

    /**
     * What the host's model should know now (the score, once the learner
     * finished). The spec lets a host refuse it; then the model is told nothing
     * here, and get_mastery reads the recorded result.
     */
    function tellModel(text, structuredContent) {
        request('ui/update-model-context', { content: [{ type: 'text', text }], ...(structuredContent ? { structuredContent } : {}) })
            .catch(() => { /* refused: the result is recorded in the app all the same */ });
    }

    /** The handshake; `onToolResult` gets every tool result the host sends this view. */
    async function start({ name, onToolResult, onCancelled }) {
        handlers['ui/notifications/tool-result'] = onToolResult;
        handlers['ui/notifications/tool-input'] = () => { /* the arguments say nothing the result does not */ };
        handlers['ui/notifications/tool-input-partial'] = () => {};
        handlers['ui/notifications/tool-cancelled'] = onCancelled || (() => {});
        const info = { name, version: '1.0.0' };
        try {
            const res = await request('ui/initialize', {
                protocolVersion: PROTOCOL,
                appInfo: info,
                clientInfo: info,
                appCapabilities: { availableDisplayModes: ['inline'] },
                capabilities: {},
            });
            applyContext((res && res.hostContext) || {});
        } catch {
            // A host that refuses the handshake may still send the tool result.
        }
        notify('ui/notifications/initialized');
        resized();
    }

    setLanguage(navigator.language);
    return { h, icon, t, dirOf, boxDir, own, mount, showError, textOf, callTool, tellModel, start, setAppLanguage };
})();
