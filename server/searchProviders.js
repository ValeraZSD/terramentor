import db from './database.js';
import { apiError, k, keyed } from './clientError.js';

/**
 * Search providers: a name, an icon and an https URL template that the host fills with the topic
 * title when the learner clicks.
 * Declarative on purpose: a provider is pure JSON, executes nothing and requests nothing until a
 * link is clicked, so a learner's data never leaves their machine (see SECURITY.md).
 */

/**
 * `search_provider`: an outbound "look this up elsewhere" link.
 */
export const KIND_SEARCH_PROVIDER = 'search_provider';

export const PROVIDER_KINDS = [KIND_SEARCH_PROVIDER];

/** Icons a provider may name. Constrained to what the client already bundles —
 *  an arbitrary icon URL would be a tracking pixel with extra steps. */
export const PROVIDER_ICONS = [
    'youtube', 'search', 'globe', 'book', 'file-text', 'graduation-cap',
    'library', 'microscope', 'sigma', 'code', 'message-circle', 'video', 'link',
];

/** Where a search provider may be offered. The host decides what these mean. */
export const PROVIDER_SURFACES = ['topic', 'missed_answer'];

const ID_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const PLACEHOLDER_RE = /\{([a-z_]+)\}/g;
const ALLOWED_PLACEHOLDERS = new Set(['query', 'lang']);

const MAX_LABEL = 40;
const MAX_NAME = 24;
const MAX_URL_TEMPLATE = 500;
const MAX_DESCRIPTION = 300;

/**
 * Returns { ok: true, manifest } or { ok: false, error }. Never throws: it runs
 * on untrusted input.
 */
export function validateManifest(raw) {
    const err = (key, params) => ({ ok: false, ...keyed(key, params) });
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return err(k('manifest must be a JSON object'));

    const id = String(raw.id || '').trim();
    if (!ID_RE.test(id)) {
        return err(k('id must be 1-40 chars, lowercase letters, digits and hyphens, not starting or ending with a hyphen'));
    }

    const kind = String(raw.kind || '').trim();
    if (!PROVIDER_KINDS.includes(kind)) return err(k('kind must be one of: {{kinds}}'), { kinds: PROVIDER_KINDS.join(', ') });

    const label = String(raw.label || '').trim();
    if (!label || label.length > MAX_LABEL) return err(k('label is required and must be at most {{max}} characters'), { max: MAX_LABEL });

    // `label` is the link text ("Watch on YouTube"); `name` is the destination
    // ("YouTube") shown on a Settings card. `name` is optional.
    const name = String(raw.name || '').trim();
    if (name.length > MAX_NAME) return err(k('name must be at most {{max}} characters'), { max: MAX_NAME });

    const description = String(raw.description || '').trim().slice(0, MAX_DESCRIPTION);

    const icon = String(raw.icon || 'search').trim();
    if (!PROVIDER_ICONS.includes(icon)) return err(k('icon must be one of: {{icons}}'), { icons: PROVIDER_ICONS.join(', ') });

    if (kind === KIND_SEARCH_PROVIDER) {
        const check = validateUrlTemplate(raw.urlTemplate);
        if (!check.ok) return check;

        let surfaces = Array.isArray(raw.surfaces) ? raw.surfaces.map(String) : [...PROVIDER_SURFACES];
        surfaces = surfaces.filter(s => PROVIDER_SURFACES.includes(s));
        if (!surfaces.length) return err(k('surfaces must include at least one of: {{surfaces}}'), { surfaces: PROVIDER_SURFACES.join(', ') });

        return {
            ok: true,
            manifest: {
                id, kind, label, icon,
                name: name || undefined,
                description: description || undefined,
                urlTemplate: check.urlTemplate,
                surfaces,
            },
        };
    }

    return err(k('unsupported kind "{{kind}}"'), { kind });
}

/**
 * Checked hard: this is the real attack surface of a declarative provider.
 * Refuses `javascript:`/`data:`/`vbscript:` (the link ends up in an href, so
 * script would run in the app's origin), `http:` (a plaintext request carrying
 * the topic), embedded credentials, and any placeholder except {query} and
 * {lang}.
 * Any https host is allowed: the link is inert until clicked and opens with
 * rel="noopener".
 */
export function validateUrlTemplate(value) {
    const err = (key, params) => ({ ok: false, ...keyed(key, params) });
    const template = String(value || '').trim();
    if (!template) return err(k('urlTemplate is required'));
    if (template.length > MAX_URL_TEMPLATE) return err(k('urlTemplate must be at most {{max}} characters'), { max: MAX_URL_TEMPLATE });

    const placeholders = [...template.matchAll(PLACEHOLDER_RE)].map(m => m[1]);
    for (const p of placeholders) {
        if (!ALLOWED_PLACEHOLDERS.has(p)) {
            return err(k('unknown placeholder {{placeholder}} — only {query} and {lang} are available'), { placeholder: `{${p}}` });
        }
    }
    if (!placeholders.includes('query')) return err(k('urlTemplate must contain {query}'));

    // Parse with the placeholders filled by inert sample text, so the URL is
    // judged in the shape it will actually have.
    let url;
    try {
        url = new URL(template.replace(PLACEHOLDER_RE, 'x'));
    } catch {
        return err(k('urlTemplate is not a valid URL'));
    }
    // A browser forgives what a reader does not see: it takes `\` for `/`, drops a
    // tab or a line break, unescapes the host and does without the slashes. In each
    // case the address on screen names another site than the one that opens.
    const host = template.match(/^[a-z][a-z0-9+.-]*:\/\/([^/?#]+)/i)?.[1];
    if (/[\\\p{Cc}]/u.test(template) || (/^https?:/i.test(template) && (!host || host.includes('%')))) return err(k('urlTemplate is not a valid URL'));
    if (url.protocol !== 'https:') return err(k('urlTemplate must use https'));
    if (url.username || url.password) return err(k('urlTemplate must not contain credentials'));
    if (!url.hostname || !url.hostname.includes('.')) return err(k('urlTemplate must have a real hostname'));

    return { ok: true, urlTemplate: template };
}

/**
 * Fill a template. Mirrored on the client (src/utils/searchProviders.ts); kept here
 * because the server must not trust a stored manifest.
 */
export function buildProviderUrl(manifest, { query, lang = '' }) {
    return String(manifest.urlTemplate).replace(PLACEHOLDER_RE, (_, name) => {
        if (name === 'query') return encodeURIComponent(String(query || ''));
        // English when no language is set, as on the client: an empty one
        // would build "https://.wikipedia.org/…".
        if (name === 'lang') return encodeURIComponent(String(lang || 'en'));
        return '';
    });
}

/**
 * Shipped providers: ordinary manifests with no privileges a user-added one
 * lacks. `builtin` only means they cannot be deleted, only disabled.
 * `defaultEnabled` is the initial state.
 */
export const BUILTIN_PROVIDERS = [
    {
        manifest: {
            id: 'youtube', kind: KIND_SEARCH_PROVIDER, label: 'Watch on YouTube', icon: 'youtube',
            name: 'YouTube',
            urlTemplate: 'https://www.youtube.com/results?search_query={query}',
            surfaces: ['topic', 'missed_answer'],
        },
        defaultEnabled: true,
    },
    {
        manifest: {
            id: 'google', kind: KIND_SEARCH_PROVIDER, label: 'Search Google', icon: 'search',
            name: 'Google',
            urlTemplate: 'https://www.google.com/search?q={query}',
            surfaces: ['topic', 'missed_answer'],
        },
        defaultEnabled: false,
    },
    {
        manifest: {
            id: 'duckduckgo', kind: KIND_SEARCH_PROVIDER, label: 'Search DuckDuckGo', icon: 'search',
            name: 'DuckDuckGo',
            urlTemplate: 'https://duckduckgo.com/?q={query}',
            surfaces: ['topic', 'missed_answer'],
        },
        defaultEnabled: false,
    },
    {
        manifest: {
            id: 'wikipedia', kind: KIND_SEARCH_PROVIDER, label: 'Look up on Wikipedia', icon: 'book',
            name: 'Wikipedia',
            description: 'Opens in the course\'s study language when set.',
            urlTemplate: 'https://{lang}.wikipedia.org/w/index.php?search={query}',
            surfaces: ['topic'],
        },
        defaultEnabled: false,
    },
    {
        manifest: {
            id: 'mathworld', kind: KIND_SEARCH_PROVIDER, label: 'Look up on Wolfram MathWorld', icon: 'sigma',
            name: 'Wolfram MathWorld',
            description: 'For maths and mathematical-physics terms.',
            urlTemplate: 'https://mathworld.wolfram.com/search/?query={query}',
            surfaces: ['topic', 'missed_answer'],
        },
        defaultEnabled: false,
    },
    {
        manifest: {
            id: 'arxiv', kind: KIND_SEARCH_PROVIDER, label: 'Find papers on arXiv', icon: 'file-text',
            name: 'arXiv',
            description: 'Preprints, for research-level topics.',
            // `/search/`, not `/abs/`: `/abs/` takes an article identifier and
            // rejects free text.
            urlTemplate: 'https://arxiv.org/search/?searchtype=all&query={query}',
            surfaces: ['topic'],
        },
        defaultEnabled: false,
    },
];

/**
 * Built-in ids no longer shipped; `syncBuiltinProviders` deletes their rows.
 * `wolframalpha` is retired: it needs a computable question, not a topic title,
 * and a provider runs no code to turn one into the other.
 */
export const RETIRED_BUILTIN_IDS = ['wolframalpha'];

/**
 * Seed and refresh built-ins at startup: the shipped manifest wins, the user's
 * enabled/disabled choice is kept.
 */
export function syncBuiltinProviders() {
    const existing = new Map(
        db.prepare('SELECT id, enabled FROM search_providers WHERE builtin = 1').all().map(r => [r.id, r.enabled]),
    );
    const upsert = db.prepare(`
        INSERT INTO search_providers (id, kind, manifest, enabled, builtin)
        VALUES (?, ?, ?, ?, 1)
        ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, manifest = excluded.manifest
        WHERE builtin = 1
    `);
    // A row the learner added under an id a later release ships stays theirs
    // (the WHERE skips it).
    // Withdrawn built-ins are deleted: built-ins refuse `deleteProvider`, so a
    // broken one could not be removed otherwise.
    const retire = db.prepare('DELETE FROM search_providers WHERE id = ? AND builtin = 1');
    const tx = db.transaction(() => {
        for (const { manifest, defaultEnabled } of BUILTIN_PROVIDERS) {
            const enabled = existing.has(manifest.id) ? existing.get(manifest.id) : (defaultEnabled ? 1 : 0);
            upsert.run(manifest.id, manifest.kind, JSON.stringify(manifest), enabled);
        }
        for (const id of RETIRED_BUILTIN_IDS) retire.run(id);
    });
    tx();
}

function rowToProvider(row) {
    let manifest = null;
    try { manifest = JSON.parse(row.manifest); } catch { manifest = null; }
    if (!manifest) return null;
    return { ...manifest, enabled: !!row.enabled, builtin: !!row.builtin };
}

/** All providers, built-in and user-added. `kind` filters; `enabledOnly` narrows. */
export function listProviders({ kind = null, enabledOnly = false } = {}) {
    const where = [];
    const params = [];
    if (kind) { where.push('kind = ?'); params.push(kind); }
    if (enabledOnly) where.push('enabled = 1');
    const sql = `SELECT * FROM search_providers ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY builtin DESC, id ASC`;
    return db.prepare(sql).all(...params).map(rowToProvider).filter(Boolean);
}

export function getProvider(id) {
    const row = db.prepare('SELECT * FROM search_providers WHERE id = ?').get(String(id));
    return row ? rowToProvider(row) : null;
}

export function setProviderEnabled(id, enabled) {
    const info = db.prepare('UPDATE search_providers SET enabled = ? WHERE id = ?').run(enabled ? 1 : 0, String(id));
    return info.changes > 0;
}

/**
 * Save or replace a user provider. Returns the validation's { ok, error } shape,
 * because a bad manifest is a 400, not an exception.
 * A built-in id cannot be shadowed: that would repoint a link the learner already
 * trusts.
 */
export function saveProvider(raw) {
    const result = validateManifest(raw);
    if (!result.ok) return result;
    const { manifest } = result;

    const existing = db.prepare('SELECT builtin FROM search_providers WHERE id = ?').get(manifest.id);
    if (existing?.builtin) return { ok: false, ...keyed('"{{id}}" is a built-in provider and cannot be replaced', { id: manifest.id }) };

    db.prepare(`
        INSERT INTO search_providers (id, kind, manifest, enabled, builtin)
        VALUES (?, ?, ?, 1, 0)
        ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, manifest = excluded.manifest
    `).run(manifest.id, manifest.kind, JSON.stringify(manifest));

    return { ok: true, provider: getProvider(manifest.id) };
}

export function deleteProvider(id) {
    const row = db.prepare('SELECT builtin FROM search_providers WHERE id = ?').get(String(id));
    if (!row) return { ok: false, ...apiError('not found') };
    if (row.builtin) return { ok: false, ...keyed('built-in providers can be disabled but not removed') };
    db.prepare('DELETE FROM search_providers WHERE id = ?').run(String(id));
    return { ok: true };
}
