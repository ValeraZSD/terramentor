// `virtual:three-classic`: three.js as one classic script, as a string
// (tools/lib/threeClassic.mjs says why it must be text). Built on demand, in
// development and in the build alike.

import { buildThreeClassic } from './lib/threeClassic.mjs';

const ID = 'virtual:three-classic';
const RESOLVED = `\0${ID}`;

export function threeClassicPlugin() {
    let read = [];
    return {
        name: 'terramentor-three-classic',
        /** What it was built from, for the list of licences (vite-plugin-licenses.mjs). */
        api: { inputs: () => read },
        resolveId(id) {
            return id === ID ? RESOLVED : null;
        },
        async load(id) {
            if (id !== RESOLVED) return null;
            const { code, inputs } = await buildThreeClassic();
            read = inputs;
            for (const file of inputs) this.addWatchFile(file);
            return `export default ${JSON.stringify(code)};`;
        },
    };
}
