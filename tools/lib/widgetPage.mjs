// A page that shows widgets through the app's own renderer, for a gate to look
// at: renderWidget.ts bundled as it is, its frame served with the app's own
// sandbox shell and policy, the libraries as the app ships them. Only what is
// round it is stood in for: the builder (`window.__builds`), the store's theme,
// the translations.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildStageLibrary } from './stageLibs.mjs';
import { SANDBOX_FRAME_CSP, SANDBOX_FRAME_HTML, SANDBOX_FRAME_PATH } from '../../server/sandboxFrame.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
const posix = (p) => p.replace(/\\/g, '/');

const STUBS = {
    i18n: 'export default { t: (k, o = {}) => k.replace(/\\{\\{(\\w+)\\}\\}/g, (_, n) => o[n]) };',
    store: `const subs = new Set(); const state = { theme: 'light', pageTint: '', accentColor: '#c2410c' };
        export const themeKeyOf = (theme, tint) => theme + ':' + tint;
        export const useStore = { getState: () => state, subscribe: (f) => { subs.add(f); return () => subs.delete(f); } };
        window.__theme = (theme) => { state.theme = theme; document.documentElement.className = theme; subs.forEach((f) => f(state)); };`,
    // Each spec has a queue of builds; the last one stays. A lookup finds the
    // first, unless the spec starts as unbuilt.
    api: `const calls = window.__calls = [];
        const next = (spec) => { const q = window.__builds[spec]; const html = q.length > 1 ? q.shift() : q[0]; if (html instanceof Error || html.fail) throw Object.assign(new Error(html.fail || html.message), html.ask ? { modelPermission: true } : {}); return html; };
        export const api = {
            compileWidget: async (spec, opts = {}) => { calls.push(['compile', { ...opts, picture: opts.picture ? opts.picture.slice(0, 40) : undefined, origin: undefined }]);
                if (opts.picture) window.__picture = opts.picture;
                if (opts.cacheOnly) return { html: window.__stored?.[spec] || '', before: window.__before };
                return { html: next(spec), cached: false }; },
            keepWidgetBuild: async (_spec, html, over) => { calls.push(['keep', html, over]); return { kept: true }; },
            reportVisualBuildFailure: async (_k, _s, error) => { calls.push(['failed', error]); return {}; },
            recordWidgetAttempt: async (a) => { calls.push(['attempt', a]); return {}; },
        };`,
};

/** `{ url, leaks, close }`: the page served, and every request a build managed to send to `/leak`. */
export async function serveWidgetPage(scratch) {
    const esbuild = require('esbuild');
    const site = join(scratch, 'site');
    mkdirSync(site, { recursive: true });
    const entry = join(scratch, 'entry.ts');
    writeFileSync(entry, `
        import render, { probeWidget } from ${JSON.stringify(posix(join(ROOT, 'src/components/visuals/renderWidget.ts')))};
        import { readVisualPalette } from ${JSON.stringify(posix(join(ROOT, 'src/components/visuals/palette.ts')))};
        const w = window as any;
        const palette = () => readVisualPalette(document.documentElement.className.includes('dark') ? 'dark:' : 'light:');
        w.__builds = {}; w.__status = [];
        w.__probe = (html: string, kind: string) => probeWidget(html, palette(), kind as never)
            .then((r) => ({ ok: true, ...r }), (e) => ({ ok: false, error: e.message }));
        w.__render = async (spec: string, width: number) => {
            w.__dispose?.(); w.__dispose = null; w.__left?.abort(); w.__left = new AbortController();
            const host = document.getElementById('host')!;
            host.replaceChildren(); host.style.width = width + 'px'; w.__status = [];
            const ctx = { isDark: palette().dark, palette: palette(), width, signal: w.__left.signal, requested: !w.__look, autoBuild: !w.__look,
                origin: { nodeId: 7 }, onProgress: (m: string) => w.__status.push(m), onResolved: () => {}, onBuildKey: () => {} };
            // As VisualBlock does: drawn into a loose element, then moved onto the page.
            const loose = document.createElement('div');
            try { w.__dispose = await render(loose, spec, ctx as never); host.replaceChildren(...loose.childNodes); return 'ok'; }
            catch (e) { return 'ERR ' + (e as Error).message; }
        };
        w.__ready = true;`);
    await esbuild.build({
        entryPoints: [entry], bundle: true, format: 'esm', splitting: true, platform: 'browser', outdir: join(site, 'js'), entryNames: 'page',
        nodePaths: [join(ROOT, 'node_modules')], logLevel: 'silent', absWorkingDir: ROOT,
        plugins: [{
            name: 'stand-ins',
            setup(b) {
                b.onResolve({ filter: /^(?:\.\.\/)+(?:i18n|store|api)$/ }, (a) => ({ path: a.path.split('/').pop(), namespace: 'stub' }));
                b.onResolve({ filter: /^virtual:stage\// }, (a) => ({ path: a.path.slice('virtual:stage/'.length), namespace: 'stage' }));
                b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({ contents: STUBS[a.path], loader: 'js' }));
                b.onLoad({ filter: /.*/, namespace: 'stage' }, async (a) => ({ contents: `export default ${JSON.stringify((await buildStageLibrary(a.path)).code)};`, loader: 'js' }));
            },
        }],
    });
    writeFileSync(join(site, 'index.html'), '<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">'
        + '<style>:root{color-scheme:light}:root.dark{color-scheme:dark}body{margin:0;font-family:system-ui;background:#fff}.dark body{background:#0f172a;color:#f1f5f9}#host{margin:0 auto;max-width:100%}</style>'
        + '<div id=host></div><script type=module src="/js/page.js"></script>');
    const leaks = [];
    const http = createServer((req, res) => {
        const { pathname } = new URL(req.url, 'http://x');
        if (pathname.startsWith('/leak')) { leaks.push(req.url); res.writeHead(200, { 'access-control-allow-origin': '*', 'content-type': 'text/javascript' }); return res.end('1'); }
        if (pathname === SANDBOX_FRAME_PATH) {
            res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': SANDBOX_FRAME_CSP, 'cache-control': 'no-cache' });
            return res.end(SANDBOX_FRAME_HTML);
        }
        if (pathname === '/' || /^\/js\/[\w.-]+\.js$/.test(pathname)) {
            res.writeHead(200, { 'content-type': pathname === '/' ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8' });
            return res.end(readFileSync(join(site, pathname === '/' ? 'index.html' : pathname)));
        }
        res.writeHead(404); res.end();
    });
    await new Promise((r) => http.listen(0, '127.0.0.1', r));
    return { url: `http://127.0.0.1:${http.address().port}/`, leaks, close: () => http.close() };
}
