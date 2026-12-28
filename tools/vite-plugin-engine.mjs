// The phone's study engine (src/offline/engine, tools/lib/studyEngine.mjs) as
// two files of the build: its worker, and SQLite. Files, not chunks: only a
// device that keeps a course asks for them, and the worker's has a policy of
// its own (server/app.js).
//
// The page reads where they are off `<meta name="study-engine">`
// (src/offline/engineClient.ts): a module that imported them could not be
// bundled by a suite. In development they are built when first asked for, and
// again when one of their sources has changed.

import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { buildStudyEngine } from './lib/studyEngine.mjs';

/** What the built files' names begin with: server/app.js and the service worker know them by it. */
export const ENGINE_NAME = 'study-engine';
export const WASM_NAME = 'study-sqlite';
/** The service worker leaves `/@` alone. */
const DEV = ['/@study-engine/engine.js', '/@study-engine/sqlite.wasm'];

const named = (name, ext, bytes) => `assets/${name}-${createHash('sha256').update(bytes).digest('hex').slice(0, 10)}.${ext}`;

export function studyEnginePlugin() {
    let serving = false;
    let files = DEV;
    let made = null;
    let read = [];
    const engine = () => (made ??= buildStudyEngine().catch(err => { made = null; throw err; }));
    return {
        name: 'terramentor-study-engine',
        // What it is made of, for the list of licences.
        api: { inputs: () => read },
        configResolved(config) {
            serving = config.command === 'serve';
        },
        configureServer(server) {
            server.watcher.on('change', async (file) => {
                const used = made && await made.catch(() => null);
                if (used?.inputs.some(f => resolve(f) === resolve(file))) made = null;
            });
            server.middlewares.use(async (req, res, next) => {
                const which = DEV.indexOf(req.url?.split('?')[0]);
                if (which < 0) return next();
                try {
                    const { code, wasm } = await engine();
                    res.setHeader('Cache-Control', 'no-cache');
                    res.setHeader('Content-Type', which ? 'application/wasm' : 'text/javascript');
                    res.end(which ? wasm : code);
                } catch (err) { next(err); }
            });
        },
        async buildStart() {
            if (serving) return;
            const { code, wasm, inputs } = await engine();
            read = inputs.map(file => resolve(file));
            for (const file of inputs) this.addWatchFile(file);
            files = [named(ENGINE_NAME, 'js', code), named(WASM_NAME, 'wasm', wasm)];
            this.emitFile({ type: 'asset', fileName: files[0], source: code });
            this.emitFile({ type: 'asset', fileName: files[1], source: wasm });
            files = files.map(f => `/${f}`);
        },
        watchChange(file) {
            made?.then(({ inputs }) => { if (inputs.some(f => resolve(f) === resolve(file))) made = null; }, () => { });
        },
        transformIndexHtml: () => [{ tag: 'meta', attrs: { name: 'study-engine', content: files.join(' ') }, injectTo: 'head' }],
    };
}
