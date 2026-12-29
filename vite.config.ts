import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
// @ts-expect-error — plain-JS build plugins, deliberately not typed
import { serviceWorkerPlugin } from './tools/vite-plugin-sw.mjs';
// @ts-expect-error — plain-JS build plugins, deliberately not typed
import { compressPlugin } from './tools/vite-plugin-compress.mjs';
// @ts-expect-error — plain-JS build plugins, deliberately not typed
import { runnerWorkerPlugin } from './tools/vite-plugin-runner.mjs';
// @ts-expect-error — plain-JS build plugins, deliberately not typed
import { studyEnginePlugin } from './tools/vite-plugin-engine.mjs';
// @ts-expect-error — plain-JS build plugins, deliberately not typed
import { reloadWaterPlugin } from './tools/vite-plugin-reload-water.mjs';
// @ts-expect-error — plain-JS build plugins, deliberately not typed
import { startScreenPlugin } from './tools/vite-plugin-start-screen.mjs';
// @ts-expect-error — plain-JS build plugins, deliberately not typed
import { threeClassicPlugin } from './tools/vite-plugin-three.mjs';
import { stageLibrariesPlugin } from './tools/vite-plugin-stage.mjs';
// @ts-expect-error — plain-JS build plugins, deliberately not typed
import { buildIdPlugin } from './tools/vite-plugin-build-id.mjs';
// @ts-expect-error — plain-JS build plugins, deliberately not typed
import { licensesPlugin } from './tools/vite-plugin-licenses.mjs';
// @ts-expect-error — plain-JS, shared with tools/worktree-setup.mjs
import { devPorts } from './tools/dev-ports.mjs';

// The page's port and the API's, from the same places the server reads its
// PORT (the environment, then `.env`): a worktree's `.env` carries its own pair
// (`tools/worktree-setup.mjs`), a plain checkout gets 5173 and 3001. A CHOSEN
// page port is strict, so a taken one stops Vite instead of moving it to where
// another worktree's page may be expected; the default moves as it always has.
const ports = devPorts();
const apiTarget = `http://127.0.0.1:${ports.api}`;

// Use a locally-trusted HTTPS cert if one has been generated into ./.certs
// (e.g. via `mkcert`). HTTPS is required for the app to be installable as a PWA
// on Android/desktop Chrome from another device on the LAN. Falls back to plain
// http when no cert is present, so nothing breaks before mkcert is set up.
const keyPath = '.certs/key.pem';
const certPath = '.certs/cert.pem';
const https = fs.existsSync(keyPath) && fs.existsSync(certPath)
    ? { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) }
    : undefined;

const runnerWorker = runnerWorkerPlugin();
const threeClassic = threeClassicPlugin();
const stageLibraries = stageLibrariesPlugin();
const studyEngine = studyEnginePlugin();

export default defineConfig({
    plugins: [react(), runnerWorker, threeClassic, stageLibraries, studyEngine, startScreenPlugin(), buildIdPlugin(), reloadWaterPlugin(), serviceWorkerPlugin(), licensesPlugin([runnerWorker, threeClassic, stageLibraries, studyEngine]), compressPlugin()],
    resolve: {
        alias: [
            // function-plot's two formula samplers compile each formula into
            // JavaScript with `new Function`, which the page's `script-src
            // 'self'` refuses. This is the same compiler as an interpreter of
            // the same parse tree, compiling nothing; tools/script-src-gates.mjs
            // holds it to the original's answers.
            { find: /^math-codegen$/, replacement: fileURLToPath(new URL('./src/components/visuals/mathCodegen.cjs', import.meta.url)) },
        ],
    },
    build: {
        // Settings, About shows it; tools/vite-plugin-licenses.mjs completes it.
        license: { fileName: 'licenses.json' },
        // The gzip pass over every emitted chunk was pure build time spent on a
        // number nobody reads — `tools/precompress.mjs` writes the real
        // compressed files a moment later and reports the real sizes.
        reportCompressedSize: false,
        // The main chunk had grown to 2.4 MB (707 KB gzip) because every
        // dependency the shell imports statically landed in it. Splitting the
        // big stable vendors out means a code change ships as a small chunk
        // and the vendors stay cached — which matters for a phone reaching the
        // desktop over a slow link. The visual renderers were already lazy, and
        // every route is lazy now too (`src/App.tsx`).
        // Rolldown (Vite 8) takes the split as a code-splitting group whose
        // name is chosen per module; `manualChunks` is its deprecated alias.
        rolldownOptions: {
            output: {
                codeSplitting: {
                    // A group takes what its modules import as well, so React
                    // is claimed first: the Markdown group once held
                    // `react/jsx-runtime`, and every first load fetched
                    // Markdown and KaTeX to get it.
                    groups: [{
                        name: 'vendor-react',
                        priority: 1,
                        test: /[\/]node_modules[\/](react|react-dom|react-router|react-router-dom|scheduler|zustand)[\/]/,
                    }, {
                        debugName: 'vendor',
                        name(id) {
                            if (!id.includes('node_modules')) return null;
                            if (/[\/]node_modules[\/]katex[\/]/.test(id)) return 'vendor-katex';
                            if (/[\/]node_modules[\/](react-markdown|remark-|rehype-|micromark|mdast-|hast-|unified|unist-|vfile|react-syntax-highlighter[\\/](?!.*async-languages))/.test(id)) return 'vendor-markdown';
                            if (/[\/]node_modules[\/]lucide-react[\/]/.test(id)) return 'vendor-icons';
                            if (/[\/]node_modules[\/]@dnd-kit[\/]/.test(id)) return 'vendor-dnd';
                            return null;
                        },
                    }, {
                        // The store and all it imports are in every first load.
                        // Whole, whatever a later file shares with it: cut in
                        // pieces it packs worse than that file saves.
                        name: 'store',
                        test: /[\\/]src[\\/]store\.ts$/,
                    }],
                },
            },
        },
    },
    server: {
        port: ports.web,
        strictPort: ports.webChosen,
        // Loopback by default, `DEV_LAN=1 npm run dev` to reach it from another
        // device (a phone at http(s)://<laptop-ip>:<VITE_PORT, 5173 by default>). Opt-in because a dev
        // server is a development tool, not a service: it answers any origin and
        // serves from the project root, so while it is bound to every interface
        // anything on the network can read what it can read. The shipped app is
        // not affected — `npm run standalone` and the image serve the build.
        host: process.env.DEV_LAN === '1',
        https,
        proxy: {
            // Generated from the icon settings by server/appIcon.js. Without
            // this, dev serves the static file out of `public/` and the one
            // surface you would be developing the icon picker against is the one
            // that never changes.
            '/manifest.webmanifest': {
                target: apiTarget,
                changeOrigin: true,
            },
            // The frame every sketch and widget is shown in, with its own policy
            // (server/sandboxFrame.js); Vite has no copy of it.
            '/sandbox.html': {
                target: apiTarget,
                changeOrigin: false,
            },
            // The frame a learner's code runs behind (server/runnerFrame.js).
            '/runner.html': {
                target: apiTarget,
                changeOrigin: false,
            },
            '/api': {
                // 127.0.0.1, never `localhost`: the server binds IPv4 and Node
                // may resolve `localhost` to ::1 first.
                target: apiTarget,
                // Host stays the browser's (`localhost:5173`), so the request
                // reaches the origin guard as exactly the origin it came from.
                // Rewriting Host to 3001 would make the dev page look like a
                // page on another port of the same name — which is precisely
                // what the guard refuses.
                changeOrigin: false,
                // Prevent Vite's proxy from timing out SSE connections
                proxyTimeout: 3_600_000, // 1 hour — outgoing proxy request timeout
                timeout:      3_600_000, // 1 hour — incoming request timeout
                configure: (proxy, _options) => {
                    // Handle SSE-specific proxy configuration
                    proxy.on('proxyRes', (proxyRes: any, _req: any, res: any) => {
                        // Check if the response is an SSE stream
                        const contentType = proxyRes.headers['content-type'] || '';
                        if (Array.isArray(contentType) ? contentType.some(ct => ct.includes('text/event-stream')) : contentType.includes('text/event-stream')) {
                            res.socket.setTimeout(0);
                            res.socket.setNoDelay(true);
                        }
                    });
                },
            },
        },
    },
});
