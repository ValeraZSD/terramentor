// Emit the service worker as a BUILD ARTEFACT, not a static file.
//
// A static `public/sw.js` ships byte-identical worker source on every build. A
// browser decides "is there a new worker?" by comparing those bytes, so it
// would never see one, the update prompt could not fire, and a single fixed
// cache name would accumulate every build's assets with nothing to tell them
// apart. See the long note at the top of `src/sw-template.js` for what a
// fixed cache name does to a slow launch.
//
// This stamps five things into the template:
//   __BUILD__     a hash of the emitted file names. Deterministic, so rebuilding
//                 unchanged sources produces an identical worker and browsers
//                 correctly see no update; and it moves whenever any hashed
//                 asset does, which is exactly when the cache must be replaced.
//   __PRECACHE__  the shell this build needs before it can paint.
//   __STARTUP__   the hashed files of it that every page of this build loads.
//   __LANGUAGES__ the file of each interface language, for a device that uses it.
//   __ENGINE__    what a downloaded course is opened with (tools/vite-plugin-engine.mjs),
//                 for a device that keeps one.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENGINE_NAME, WASM_NAME } from './vite-plugin-engine.mjs';
import { RELOAD_WATER } from './lib/reloadWater.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const TEMPLATE = join(root, 'src', 'sw-template.js');

/** Shell files served from public/ as they are, so not in the bundle and not
 *  hashed: index.html's classic scripts, without which an offline launch
 *  paints in the default theme (`theme-boot.js`), states English as the
 *  page's language (`lang-boot.js`), or has nothing watching for a page that
 *  never comes up (`boot-guard.js`); and the film an update is installed
 *  behind (`update-moment.js`), wanted while the server is away. Their CONTENT goes into the build id,
 *  since their name never changes. */
const PUBLIC_SHELL = ['boot-guard.js', 'lang-boot.js', 'theme-boot.js', 'update-moment.js'];

/** What the first screen does without and an offline launch must not: the
 *  feed's cards, what the app frame opens over any page and the other screens,
 *  each fetched by its own import (`feed/feedCards.tsx`, `overlays.tsx`,
 *  `App.tsx`), with the Markdown and KaTeX they bring, and the page side of the
 *  study engine (`offline/askEngine.ts`). Installed with the shell,
 *  so a lesson opens offline though none was opened online. The app fetches all
 *  of it after its first screen's answers anyway. `tools/freshness-gates.mjs` holds this
 *  list to the imports in those files. */
export const ON_DEMAND = [
    'src/components/feed/cardCode.ts',
    'src/components/AssistantDrawer.tsx',
    'src/components/MasteryGateModal.tsx',
    'src/components/PlacementModal.tsx',
    'src/components/AnkiImportModal.tsx',
    'src/components/SelectionExplain.tsx',
    'src/components/feed/TodayActivityModal.tsx',
    'src/components/feed/CardsOverPage.tsx',
    'src/components/Workspace.tsx',
    'src/components/ProjectsGrid.tsx',
    'src/components/Settings.tsx',
    'src/components/AtlasView.tsx',
    'src/components/ScheduleModal.tsx',
    'src/offline/engineClient.ts',
];
/** The faces nearly every formula is set in (`src/utils/mathFonts.ts`); the
 *  rest are kept the first time a page draws them. */
const MATH_FONTS = /KaTeX_(Main-Regular|Math-Italic|Size[1-4]-Regular)[^/]*\.woff2$/;

/** The study engine's two files, by the names their plugin gives them. */
const ENGINE_FILE = new RegExp(`^assets/(${ENGINE_NAME}|${WASM_NAME})-[^/]+$`);

/** The entry chunk and everything it imports up front, plus the stylesheets:
 *  what the browser must already have to paint offline, and the on-demand code
 *  above. Any other lazy chunk is cached the first time it is opened.
 *  `startup`: the part index.html itself loads. */
function shellFiles(bundle) {
    const out = new Set(['/', ...PUBLIC_SHELL.map(f => '/' + f)]);
    // Built, but under a name that never changes: the water of a reload.
    if (bundle[RELOAD_WATER]) out.add('/' + RELOAD_WATER);
    const seen = new Set();
    const walk = (fileName) => {
        if (seen.has(fileName)) return;
        seen.add(fileName);
        const chunk = bundle[fileName];
        if (!chunk || chunk.type !== 'chunk') return;
        out.add('/' + fileName);
        for (const css of chunk.viteMetadata?.importedCss ?? []) out.add('/' + css);
        for (const imported of chunk.imports ?? []) walk(imported);
    };
    for (const [fileName, chunk] of Object.entries(bundle)) {
        if (chunk.type === 'chunk' && chunk.isEntry) walk(fileName);
    }
    const startup = [...out].filter((url) => url.startsWith('/assets/'));
    const chunks = Object.entries(bundle).filter(([, c]) => c.type === 'chunk');
    // A bundle that names its modules must hold every one: a file renamed
    // without its line above would leave the offline copy quietly short.
    if (chunks.some(([, c]) => c.moduleIds?.length)) {
        for (const module of ON_DEMAND) {
            const is = (id) => !!id && id.replaceAll('\\', '/').endsWith('/' + module);
            const home = chunks.find(([, c]) => is(c.facadeModuleId)) ?? chunks.find(([, c]) => c.moduleIds?.some(is));
            if (!home) throw new Error(`vite-plugin-sw: ${module} is in ON_DEMAND but not in this build`);
            walk(home[0]);
        }
        for (const fileName of Object.keys(bundle)) if (MATH_FONTS.test(fileName)) out.add('/' + fileName);
    }
    return { shell: [...out], startup };
}

/** The file of each interface language (`src/i18n/index.ts`). English is in the app itself. */
const languageFiles = (bundle) => Object.entries(bundle)
    .filter(([, c]) => c.type === 'chunk' && /[\\/]src[\\/]locales[\\/][\w-]+\.json$/.test(c.facadeModuleId ?? ''))
    .map(([fileName]) => '/' + fileName).sort();

export function serviceWorkerPlugin({ readPublic = (f) => readFileSync(join(root, 'public', f)) } = {}) {
    return {
        name: 'terramentor-service-worker',
        apply: 'build',
        generateBundle(_options, bundle) {
            const names = Object.keys(bundle).sort();
            const hash = createHash('sha256').update(names.join('\n'));
            for (const f of PUBLIC_SHELL) hash.update(`\n${f}\n`).update(readPublic(f));
            if (bundle[RELOAD_WATER]) hash.update(bundle[RELOAD_WATER].source);
            const build = hash.digest('hex').slice(0, 12);
            const { shell, startup } = shellFiles(bundle);
            const source = readFileSync(TEMPLATE, 'utf8')
                .replace('__BUILD__', build)
                .replace('__PRECACHE__', JSON.stringify(shell))
                .replace('__STARTUP__', JSON.stringify(startup))
                .replace('__LANGUAGES__', JSON.stringify(languageFiles(bundle)))
                .replace('__ENGINE__', JSON.stringify(names.filter(n => ENGINE_FILE.test(n)).map(n => '/' + n)));
            this.emitFile({ type: 'asset', fileName: 'sw.js', source });
        },
    };
}
