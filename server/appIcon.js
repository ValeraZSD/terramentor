// The app's icon at runtime. Three of the mark's files depend on three settings
// rows (which cut, tile colour, roundness), so they are rendered when asked for.
//
//   /manifest.webmanifest what an install reads. The static file on disk stays the
//   source for name and description; only the icons and background colour are
//   overridden here.
//   /api/icon/<name> the pictures. Under `/api` on purpose: the service worker
//   bypasses that prefix (`isBypassed` in `src/sw-template.js`) and caches
//   everything else same-origin first, so a cached icon would outlive the setting.
//
// Rendered icons are cached in memory by hash; the cap drops the oldest.
//
// Nothing here fails hard: a rasteriser that throws hands back the SHIPPED icon
// (`public/icons/`), because a manifest that 500s is not installable at all.

import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    appIconHash, appIconSvg, normalizeAppIcon,
} from './iconArt.js';
import { pngFromSvg } from './iconRaster.js';
import { keyed } from './clientError.js';

const serverDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(serverDir, '..');

/**
 * What each name renders. The names are what the manifest and `index.html` ask
 * for, so they are part of the wire contract — `tools/icon-gates.mjs` pins them
 * against the manifest this module writes.
 */
export const ICON_OUTPUTS = {
    'favicon-16.png': { variant: 'favicon', size: 16 },
    'favicon-32.png': { variant: 'favicon', size: 32 },
    'icon-192.png': { variant: 'tile', size: 192 },
    'icon-512.png': { variant: 'tile', size: 512 },
    'maskable-512.png': { variant: 'maskable', size: 512 },
    // iOS composites this on an opaque background and rounds it itself, so it is
    // the full-bleed cut — the same reason `brand.mjs` writes it from `maskable`.
    'apple-touch-180.png': { variant: 'maskable', size: 180 },
};

/** The shipped file to fall back to when a render fails, per name. */
const SHIPPED = {
    'favicon-16.png': 'favicon-16.png',
    'favicon-32.png': 'favicon-32.png',
    'icon-192.png': 'icon-192.png',
    'icon-512.png': 'icon-512.png',
    'maskable-512.png': 'icon-maskable-512.png',
    'apple-touch-180.png': 'apple-touch-icon.png',
    'favicon.svg': 'favicon.svg',
};

/** Roughly two icons' worth of variants, so switching colours a few times in
 *  Settings does not re-render the whole set on every press back. */
const CACHE_MAX = 24;
const cache = new Map();

const remember = (key, value) => {
    cache.set(key, value);
    if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
    return value;
};

/** The static manifest, read once — its name and description are the source. */
let baseManifest = null;
function readBaseManifest() {
    if (baseManifest) return baseManifest;
    const candidates = [
        path.join(repoRoot, 'dist', 'manifest.webmanifest'),
        path.join(repoRoot, 'public', 'manifest.webmanifest'),
    ];
    for (const file of candidates) {
        try {
            baseManifest = JSON.parse(fs.readFileSync(file, 'utf8'));
            return baseManifest;
        } catch { /* try the next one */ }
    }
    // Neither on disk (a partial container, a stripped build): the app is still
    // installable, just without the prose.
    baseManifest = {
        name: 'Terramentor',
        short_name: 'Terramentor',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        theme_color: '#ffffff',
    };
    return baseManifest;
}

/** The URL for one output, carrying the hash that lets it be cached forever. */
export const iconUrl = (name, hash) => `/api/icon/${name}?v=${hash}`;

/**
 * The two colours an install paints before the app has drawn anything.
 *
 * `background_color` fills the splash and `theme_color` is the strip above it.
 * Both are the app's own PAGE and HEADER, so the splash is not repainted a
 * second later.
 *
 * The pair comes from the mode and tint (`src/utils/themeRamp.ts`), and the
 * container ships no frontend. So the client writes the pair it painted into
 * `theme_surfaces` and this reads it back. The row carries its mode and tint
 * and is used only while both match the settings; otherwise the untinted page
 * for that mode applies.
 */
export const DEFAULT_SURFACES = {
    light: { background: '#f4f4f4', theme: '#ffffff' },
    dark: { background: '#171717', theme: '#292929' },
};

/** The tint a library with no `theme_tint` row is painted with. */
const DEFAULT_TINT = '#ffffff';
const hex6 = (v) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : null);

/**
 * The four named themes a `theme` row can still hold, read as the client reads
 * them (`LEGACY_THEMES` in src/store.ts). Nothing rewrites that row on upgrade,
 * and reading `black` as "not dark" would start an installed Black app on a
 * near-white splash.
 */
const LEGACY_THEMES = {
    light: { mode: 'light', tint: DEFAULT_TINT },
    warm: { mode: 'light', tint: '#f0e1d0' },
    dark: { mode: 'dark', tint: DEFAULT_TINT },
    black: { mode: 'dark', tint: '#000000' },
};

/**
 * @param {object} [stored]
 * @param {string} [stored.mode]    the `theme` setting
 * @param {string} [stored.tint]    the `theme_tint` setting
 * @param {string} [stored.painted] the `theme_surfaces` row, as JSON or parsed
 */
export function manifestColors(stored = {}) {
    const legacy = LEGACY_THEMES[String(stored.mode)];
    let row = stored.painted ?? null;
    if (typeof row === 'string') { try { row = JSON.parse(row); } catch { row = null; } }
    // 'system' (and no row at all, which also follows the system) is decided on
    // the device, so the mode is the one the app last painted there.
    const followsSystem = stored.mode == null || stored.mode === '' || stored.mode === 'system';
    const mode = legacy ? legacy.mode : followsSystem && row?.mode === 'dark' ? 'dark' : 'light';
    // An explicit tint wins over the legacy one, exactly as on the client.
    const tint = hex6(stored.tint) || legacy?.tint || DEFAULT_TINT;
    const background = row && hex6(row.background), theme = row && hex6(row.theme);
    if (background && theme && row.mode === mode && (hex6(row.tint) || DEFAULT_TINT) === tint) {
        return { background, theme };
    }
    return DEFAULT_SURFACES[mode];
}

/**
 * The manifest for a chosen icon and the theme the app is wearing. Pure:
 * `tools/icon-gates.mjs` drives it directly.
 */
export function manifestFor(icon, colors = DEFAULT_SURFACES.light, base = readBaseManifest()) {
    const chosen = normalizeAppIcon(icon);
    const hash = appIconHash(chosen);
    return {
        ...base,
        background_color: colors.background,
        theme_color: colors.theme,
        icons: [
            { src: iconUrl('icon-192.png', hash), sizes: '192x192', type: 'image/png', purpose: 'any' },
            { src: iconUrl('icon-512.png', hash), sizes: '512x512', type: 'image/png', purpose: 'any' },
            { src: iconUrl('maskable-512.png', hash), sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
    };
}

/** Render one output, from cache when the same icon has asked before. */
export async function renderIcon(icon, name) {
    const chosen = normalizeAppIcon(icon);
    const key = `${appIconHash(chosen)}:${name}`;
    const hit = cache.get(key);
    if (hit) return hit;
    if (name === 'favicon.svg') {
        return remember(key, { body: Buffer.from(appIconSvg(chosen, 'favicon', 64)), type: 'image/svg+xml' });
    }
    const out = ICON_OUTPUTS[name];
    if (!out) return null;
    const svg = appIconSvg(chosen, out.variant, out.size);
    return remember(key, { body: await pngFromSvg(svg, out.size), type: 'image/png' });
}

/**
 * @param {object} deps
 * @param {() => object} deps.readIcon  the icon as stored, read fresh per request
 *   (a setting written on another tab must reach the next fetch, and this is a
 *   local database read, not a query worth caching wrong).
 * @param {() => {background: string, theme: string}} [deps.readColors]  the page
 *   and header the app is currently painted with, read the same way.
 */
export function createAppIconRouter({ readIcon, readColors = () => DEFAULT_SURFACES.light }) {
    const router = Router();

    router.get('/manifest.webmanifest', (req, res) => {
        const manifest = manifestFor(readIcon(), readColors());
        res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
        // Revalidated, never stored: the icons inside it are immutable URLs, so
        // this is the one document that has to be allowed to change.
        res.setHeader('Cache-Control', 'no-cache');
        res.send(JSON.stringify(manifest, null, 2));
    });

    router.get('/api/icon/:name', async (req, res) => {
        const name = String(req.params.name);
        if (name !== 'favicon.svg' && !Object.hasOwn(ICON_OUTPUTS, name)) return res.status(404).json(keyed('No such icon'));
        const icon = normalizeAppIcon(readIcon());
        try {
            const rendered = await renderIcon(icon, name);
            res.setHeader('Content-Type', rendered.type);
            // `?v=` is the icon's hash, so a URL that carries the CURRENT one can
            // be kept forever; one asked for without it (or with a stale one —
            // an installed app holding last week's manifest) must revalidate, or
            // the change never arrives.
            res.setHeader('Cache-Control', req.query.v === appIconHash(icon)
                ? 'public, max-age=31536000, immutable'
                : 'no-cache');
            res.send(rendered.body);
        } catch (err) {
            // A picture is not worth a 500. Hand over the shipped file.
            console.warn('[AppIcon] render failed:', err.message);
            const file = SHIPPED[name];
            for (const dir of ['dist', 'public']) {
                const p = path.join(repoRoot, dir, 'icons', file);
                if (fs.existsSync(p)) return res.sendFile(p, { dotfiles: 'allow' });
            }
            res.status(500).json(keyed('Icon unavailable'));
        }
    });

    return router;
}
