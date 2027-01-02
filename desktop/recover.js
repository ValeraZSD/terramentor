// Run by the app's own entry points (desktop/wrappers/) before they start it,
// whenever `.update/swap.json` is there: an update is replacing the app's
// files, or was cut short while it did (power lost, the updater killed).
//
//   <app>/.update/runner/runtime/node <app>/.update/runner/desktop/recover.js
//
// From the updater's own folder, which no swap moves (launcher.js
// `startUpdater`): cut short, the app may be without its runtime or its
// launcher. Ends with 3 when the start must stop here (the updater, or another
// start that recovers, opens the window), with 0 when it goes on.

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { recoverSwap, startsMidSwap, updaterRunning } from './updateCore.js';

const updateDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let leave = false;
try {
    const found = await recoverSwap(updateDir);
    leave = found === 'recovering' || (found === 'busy'
        && startsMidSwap({ updateDir, startedAt: performance.timeOrigin, updaterAlive: () => updaterRunning(updateDir) }));
} catch (e) {
    console.error(`An update was interrupted and could not be undone: ${e.message}`);
}
process.exitCode = leave ? 3 : 0;
