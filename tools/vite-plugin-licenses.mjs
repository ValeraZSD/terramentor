// The licences of everything the built client holds, in `dist/licenses.json`
// (Settings, About shows them: src/components/settings/LicensesDialog.tsx).
//
// Vite writes the list itself (`build.license`) from the modules it bundled.
// What reaches the bundle as finished text is not among them: three.js, the widget libraries, the
// code runner's worker and the study engine, which their plugins build apart, and
// the reset Tailwind puts at the top of the stylesheet. This adds those.

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const IN_THE_STYLESHEET = ['tailwindcss'];

/** The package a file belongs to: the last `node_modules` in its path decides. */
export function packageOf(file) {
    const name = /.*\/node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(file.replaceAll('\\', '/'));
    return name ? { name: name[1], folder: name[0] } : null;
}

export function entryOf(folder) {
    const { name, version, license } = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'));
    const file = readdirSync(folder).find((f) => /^(?:licen[cs]e|copying)/i.test(f));
    return { name, version, identifier: license, ...(file && { text: readFileSync(join(folder, file), 'utf8').trim() }) };
}

/** @param {Array<{ api: { inputs(): string[] } }>} builtApart plugins that hand the bundle finished text */
export function licensesPlugin(builtApart) {
    let list;
    return {
        name: 'terramentor-licenses',
        apply: 'build',
        configResolved({ root: base, build }) {
            list = build.license && resolve(base, build.outDir, build.license.fileName);
        },
        writeBundle() {
            if (!list || !existsSync(list)) return;
            const entries = JSON.parse(readFileSync(list, 'utf8'));
            const known = new Set(entries.map((e) => `${e.name}@${e.version}`));
            const folders = new Set([
                ...builtApart.flatMap((plugin) => plugin.api.inputs()).map((file) => packageOf(file)?.folder).filter(Boolean),
                ...IN_THE_STYLESHEET.map((name) => join(root, 'node_modules', name)),
            ]);
            for (const entry of [...folders].map(entryOf)) {
                if (!known.has(`${entry.name}@${entry.version}`)) entries.push(entry);
            }
            entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
            writeFileSync(list, JSON.stringify(entries));
        },
    };
}
