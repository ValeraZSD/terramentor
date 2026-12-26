// `/reload-water.js`: the water a reload is done behind, as the plain script
// the page after it can run before anything of the app has loaded
// (tools/lib/reloadWater.mjs). Before the service worker's plugin in the list:
// that one stores the file with the shell and counts its content in the build id.

import { RELOAD_WATER, buildReloadWater } from './lib/reloadWater.mjs';

export function reloadWaterPlugin() {
    return {
        name: 'terramentor-reload-water',
        async generateBundle() {
            this.emitFile({ type: 'asset', fileName: RELOAD_WATER, source: await buildReloadWater() });
        },
        configureServer(server) {
            server.middlewares.use(`/${RELOAD_WATER}`, async (_req, res, next) => {
                try {
                    const code = await buildReloadWater({ minify: false });
                    res.setHeader('Content-Type', 'text/javascript');
                    res.end(code);
                } catch (e) { next(e); }
            });
        },
    };
}
