// `virtual:stage/<name>`: a library for a widget's frame, as one classic script
// in a string (tools/lib/stageLibs.mjs). Built on demand, in development and in
// the build alike.

import { buildStageLibrary, STAGE_BUNDLES } from './lib/stageLibs.mjs';

const PREFIX = 'virtual:stage/';

export function stageLibrariesPlugin() {
    const read = new Set();
    return {
        name: 'terramentor-stage-libraries',
        /** What they were built from, for the list of licences (vite-plugin-licenses.mjs). */
        api: { inputs: () => [...read] },
        resolveId(id) {
            return id.startsWith(PREFIX) && STAGE_BUNDLES.includes(id.slice(PREFIX.length)) ? `\0${id}` : null;
        },
        async load(id) {
            if (!id.startsWith(`\0${PREFIX}`)) return null;
            const { code, inputs } = await buildStageLibrary(id.slice(PREFIX.length + 1));
            for (const file of inputs) { read.add(file); this.addWatchFile(file); }
            return `export default ${JSON.stringify(code)};`;
        },
    };
}
