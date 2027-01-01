// /api/install-count: counting the copies in use (server/installCount.js). The
// page says when it is opened and what its person chose; the server decides
// whether a message is due, and sends it. Where the page is, and its language,
// are in the headers every call carries.
import { readFileSync } from 'node:fs';
import { release } from 'node:os';
import { join } from 'node:path';
import { mayPressUpdates } from '../auth.js';
import { apiError } from '../clientError.js';
import { extension } from '../extension.js';
import { countable, COUNT_URL, createInstallCount, systemName, versionName } from '../installCount.js';
import { safeFetch } from '../netSafety.js';
import { dataPaths } from '../paths.js';
import { getSetting } from '../settingsStore.js';
import { uiLanguage } from '../settingsTools.js';
import { TIME_ZONE_HEADER } from '../studyDay.js';
import { appVersion, readBuildInfo } from '../version.js';
import { routeTable } from './routeTable.js';

const app = routeTable('installCount');

const { deployment, version } = appVersion();
const build = readBuildInfo();

/** macOS's own version: Node only knows the kernel's. */
function macosVersion() {
    try {
        return /<key>ProductVersion<\/key>\s*<string>([\d.]+)</.exec(readFileSync('/System/Library/CoreServices/SystemVersion.plist', 'utf8'))?.[1] ?? null;
    } catch { return null; }
}

const details = {
    version: versionName(version),
    system: systemName({ deployment, platform: process.platform, release: release(), macos: process.platform === 'darwin' ? macosVersion() : null }),
    chip: ['x64', 'arm64'].includes(process.arch) ? process.arch : 'other',
};

/** @param {object} message @param {() => void} stillOn */
async function post(message, stillOn) {
    const res = await safeFetch(process.env.TERRAMENTOR_COUNT_URL || COUNT_URL, {
        method: 'POST',
        // No version here: the message says it, once a month.
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Terramentor' },
        body: JSON.stringify(message),
        signal: AbortSignal.timeout(8000),
        allowRedirect: () => false,
        beforeConnect: stillOn,
    });
    await res.body?.cancel().catch(() => { /* nothing in it is read */ });
    return res.status;
}

export const installCount = createInstallCount({
    file: join(dataPaths().dataDir, 'install-count.json'),
    env: process.env,
    details: () => details,
    mayCount: () => countable({ deployment, build, extended: Object.keys(extension()).length > 0, env: process.env, day: new Date().toISOString().slice(0, 10) }),
    welcomed: () => getSetting('welcome_done', '') === 'true',
    post,
});

/** @param {import('express').Request} req */
const placeOf = (req) => {
    const languages = String(req.headers['accept-language'] ?? '');
    return { zone: req.get(TIME_ZONE_HEADER), locale: languages.split(/[,;]/)[0], language: uiLanguage(languages) };
};

/**
 * `controls`: whether the device asking may answer for this copy, as for updates (server/app.js).
 * @param {import('express').Request} req @param {import('express').Response} res @param {ReturnType<typeof installCount.status>} status
 */
const answer = (req, res, status) => res.json(status.counts ? { ...status, controls: mayPressUpdates(req) } : status);

app.post('/api/install-count/opened', (req, res) => answer(req, res, installCount.opened(placeOf(req))));

app.put('/api/install-count', (req, res) => {
    const { on, told } = req.body ?? {};
    const place = placeOf(req);
    if (typeof on === 'boolean') return answer(req, res, installCount.choose(on, place));
    if (told === 'shown' || told === 'done') return answer(req, res, installCount.told(told, place));
    return res.status(400).json(apiError('on or told is missing'));
});

export const routes = app.takeRoutes();
