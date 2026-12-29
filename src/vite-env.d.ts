/// <reference types="vite/client" />

/** The code runner's worker, bundled to one string (tools/vite-plugin-runner.mjs). */
declare module 'virtual:runner-worker' {
    const source: string;
    export default source;
}

/** A library for a widget's frame, as one classic script (tools/vite-plugin-stage.mjs). */
declare module 'virtual:stage/*' {
    const source: string;
    export default source;
}

/** three.js as one classic script, for the 3D scene frame (tools/vite-plugin-three.mjs). */
declare module 'virtual:three-classic' {
    const source: string;
    export default source;
}
