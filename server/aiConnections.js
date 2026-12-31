/*
 * Saved AI connections: every way this library has connected a model, one in
 * use.
 *
 * The `ai_*` settings rows (read via `getAISettings()`, server/ai.js) stay the
 * ACTIVE configuration. A row in `ai_connections` is a saved connection; using
 * one writes its fields into the active rows in one transaction, and
 * `reconcile()` makes the keyring follow anything that wrote the active rows
 * directly.
 *
 * One connection is in use at a time. `settingsForConnection(id, { model })`
 * builds what `getAISettings()` returns for any saved connection.
 *
 * Keys never leave the server: the list answers whether a key is saved and its
 * last four characters. A key is bound to the ORIGIN it was typed for
 * (`apiKeyOriginOf`), so editing an address cannot carry a key to another host.
 *
 * Keys and sign-ins live in the credentials file beside the library
 * (server/secrets.js) under the row's random `secret_ref`. The row keeps
 * `key_origin`, and a key is used only when the file's copy of the origin
 * agrees. A row whose origin names a key the file lacks is `keyMissing`: the
 * library was moved without its credentials, and the connection asks for its
 * key again.
 */
import { createHmac } from 'node:crypto';
import db from './database.js';
import { logKeyChange } from './activityLog.js';
import {
    DEFAULT_OLLAMA_URL, DEFAULT_OPENAI_BASE_URL, NO_BALANCE_RE, SPEND_LIMIT_RE, activeKey, apiKeyOriginOf, getAISettings,
    listModelsFor, normalizeOpenAIBaseUrl, saveActiveKey, tinyReplyFor, visionAvailability, withoutKey,
} from './ai.js';
import { assertCredentialsWritable, connectionSecret, deleteSecrets, getSecret, newSecretRef, setSecret, setSecrets } from './secrets.js';
import { LAB_RULES, hostWire, warmOpenRouterCatalogue, openRouterEffortsFor, wireOf } from './aiWire.js';
import { anthropicModelEfforts } from './anthropicWire.js';
import { safeFetch } from './netSafety.js';
import { ERROR_BODY_BYTES, errorSummary, readCappedText } from './httpBody.js';
import { clientError, statusError } from './clientError.js';
import { writeSetting } from './statements.js';

/** Every kind of connection, and what it fixes. `baseUrl` is fixed for a
 *  hosted service and only a default for one the learner addresses. */
export const CONNECTION_KINDS = {
    openrouter: { baseUrl: 'https://openrouter.ai/api/v1', key: 'required', keyUrl: 'https://openrouter.ai/settings/keys' },
    anthropic: { baseUrl: 'https://api.anthropic.com/v1', key: 'required', format: 'anthropic', keyUrl: 'https://platform.claude.com/settings/keys' },
    openai: { baseUrl: 'https://api.openai.com/v1', key: 'required', keyUrl: 'https://platform.openai.com/api-keys' },
    gemini: { baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', key: 'required', keyUrl: 'https://aistudio.google.com/apikey' },
    chatgpt: { baseUrl: 'https://api.openai.com/v1', key: 'none', format: 'chatgpt' },
    // The labs. `typedModel`: the form takes the model too, since Z.ai and Qwen
    // publish no model list and a reply from a named model is the only proof a key
    // works. Each region is a separate account; `modelsUrl` lists model names.
    deepseek: { baseUrl: 'https://api.deepseek.com/v1', key: 'required', keyUrl: 'https://platform.deepseek.com/api_keys', modelsUrl: 'https://api-docs.deepseek.com/quick_start/pricing' },
    zai: {
        key: 'required', typedModel: true, regions: {
            global: { baseUrl: 'https://api.z.ai/api/paas/v4', keyUrl: 'https://z.ai/manage-apikey/apikey-list', modelsUrl: 'https://docs.z.ai/guides/overview/pricing' },
            china: { baseUrl: 'https://open.bigmodel.cn/api/paas/v4', keyUrl: 'https://open.bigmodel.cn/usercenter/proj-mgmt/apikeys', modelsUrl: 'https://docs.bigmodel.cn/cn/guide/start/model-overview' },
        },
    },
    // The region hosts need no workspace id typed.
    qwen: {
        key: 'required', typedModel: true, regions: {
            singapore: { baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', keyUrl: 'https://modelstudio.console.alibabacloud.com/?tab=playground#/api-key', modelsUrl: 'https://www.alibabacloud.com/help/en/model-studio/models' },
            virginia: { baseUrl: 'https://dashscope-us.aliyuncs.com/compatible-mode/v1', keyUrl: 'https://modelstudio.console.alibabacloud.com/?tab=playground#/api-key', modelsUrl: 'https://www.alibabacloud.com/help/en/model-studio/models' },
            beijing: { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', keyUrl: 'https://bailian.console.aliyun.com/?tab=model#/api-key', modelsUrl: 'https://help.aliyun.com/zh/model-studio/models' },
            hongkong: { baseUrl: 'https://cn-hongkong.dashscope.aliyuncs.com/compatible-mode/v1', keyUrl: 'https://modelstudio.console.alibabacloud.com/?tab=playground#/api-key', modelsUrl: 'https://www.alibabacloud.com/help/en/model-studio/models' },
        },
    },
    kimi: {
        key: 'required', regions: {
            global: { baseUrl: 'https://api.moonshot.ai/v1', keyUrl: 'https://platform.moonshot.ai/console/api-keys', modelsUrl: 'https://platform.moonshot.ai/docs/pricing/chat' },
            china: { baseUrl: 'https://api.moonshot.cn/v1', keyUrl: 'https://platform.moonshot.cn/console/api-keys', modelsUrl: 'https://platform.moonshot.cn/docs/pricing/chat' },
        },
    },
    ollama: { baseUrl: DEFAULT_OLLAMA_URL, key: 'none', editable: true },
    custom: { baseUrl: 'http://127.0.0.1:1234/v1', key: 'optional', editable: true },
};
// A kind with regions answers at its first region until one is chosen.
for (const k of Object.values(CONNECTION_KINDS)) {
    if (k.regions && !k.baseUrl) k.baseUrl = Object.values(k.regions)[0].baseUrl;
}
/** Kinds told apart by their address alone (the rest by a forced protocol). */
const HOST_KINDS = ['openrouter', 'anthropic', 'openai', 'gemini', 'deepseek', 'zai', 'qwen', 'kimi'];
const kindOfHost = (base) => {
    const w = hostWire(base);
    return HOST_KINDS.includes(w) ? w : 'custom';
};

/** A learner's own address, refused with a user name or password in it, as Settings refuses it (settingsSchema.js). */
function ownAddress(kind, typed) {
    let u = null;
    try { u = new URL(String(typed).trim()); } catch { /* not an address: said by the caller */ }
    if (u?.username || u?.password) throw statusError(400, 'Put the key in its own field, not inside the address');
    return kind === 'ollama' ? String(typed).trim().replace(/\/+$/, '') : normalizeOpenAIBaseUrl(typed);
}

/** The address one kind answers at: its region's, the learner's own for a
 *  server they address, else the fixed one. Throws 400 on a region it does not have. */
export function baseUrlOf(kind, { baseUrl, region } = {}) {
    const k = CONNECTION_KINDS[kind];
    if (!k) throw statusError(400, 'Unknown kind of connection');
    if (k.regions && region) {
        if (!Object.hasOwn(k.regions, region)) throw statusError(400, 'Unknown region "{{region}}"', { region });
        return k.regions[region].baseUrl;
    }
    if (k.editable && baseUrl) return ownAddress(kind, baseUrl);
    return k.baseUrl;
}

/** Which of its kind's regions a saved address is, or '' when the kind has none. */
export function regionOf(kind, base) {
    const regions = CONNECTION_KINDS[kind]?.regions;
    if (!regions) return '';
    return Object.keys(regions).find(r => sameAddress(regions[r].baseUrl, base)) || '';
}

const now = () => new Date().toISOString();
const drop = (...keys) => db.prepare(`DELETE FROM settings WHERE key IN (${keys.map(() => '?').join(',')})`).run(...keys);

/** The stored rows themselves — never the env overrides getAISettings applies,
 *  which belong to a batch tool's process and must not be written back. */
function activeRows() {
    const out = {};
    for (const r of db.prepare("SELECT key, value FROM settings WHERE key LIKE 'ai\\_%' ESCAPE '\\'").all()) out[r.key] = r.value ?? '';
    return out;
}

/** What the active rows describe: a kind, an address, and whether anyone chose it. */
export function identityOf(rows) {
    if (rows.ai_provider !== 'openai') {
        return { kind: 'ollama', base: rows.ai_ollama_url || DEFAULT_OLLAMA_URL, configured: !!rows.ai_model };
    }
    const base = normalizeOpenAIBaseUrl(rows.ai_openai_base_url || DEFAULT_OPENAI_BASE_URL);
    const format = rows.ai_api_format || '';
    let kind;
    if (format === 'chatgpt') kind = 'chatgpt';
    else if (format === 'anthropic') kind = 'anthropic';
    else kind = kindOfHost(base);
    return { kind, base, configured: true };
}

/**
 * Has this library connected a model at all? Read from `getAISettings()` (env
 * overrides included). A new install's rows say `ollama` with no model only as
 * defaults, so naming Ollama to the learner describes a choice nobody made. A
 * saved connection in use counts even with no model yet.
 */
export function aiConnected(settings) {
    return !!settings.connectionId || settings.provider === 'openai' || !!settings.model;
}

const sameAddress = (a, b) => {
    if (a === b) return true;
    if (!a || !b) return false;
    return normalizeOpenAIBaseUrl(a) === normalizeOpenAIBaseUrl(b);
};
function matches(row, ident) {
    // A service saved as "another server" is that service's (`reconcile` files it so).
    if (!row || (row.kind === 'custom' ? kindOfHost(row.base_url) : row.kind) !== ident.kind) return false;
    if (row.kind === 'chatgpt') return true;
    return row.kind === 'ollama' ? String(row.base_url).replace(/\/+$/, '') === String(ident.base).replace(/\/+$/, '') : sameAddress(row.base_url, ident.base);
}

const getRow = (id) => (id ? db.prepare('SELECT * FROM ai_connections WHERE id = ?').get(id) : undefined);
const allRows = () => db.prepare('SELECT * FROM ai_connections ORDER BY id').all();

/** The row's key: handed out only when the file's copy of its origin agrees
 *  with the row's. `stored`: the file holds a key for this row at all. */
function keyOf(row) {
    if (!row?.secret_ref) return { key: '', stored: false };
    const key = getSecret(connectionSecret(row.secret_ref, 'api_key'));
    const bound = getSecret(connectionSecret(row.secret_ref, 'key_origin'));
    return { key: key && row.key_origin && bound === row.key_origin ? key : '', stored: !!key };
}

/**
 * What a test of this row tests: its address, model and key (a ChatGPT
 * sign-in: its account and what it was granted, since the tokens renew by
 * themselves). A verdict is about that setup only, so it is shown while the
 * row still has it and not after the model, key or address changes. The
 * client is handed it, so it is keyed with the row's random `secret_ref`,
 * which never leaves the server: a plain hash would let a placeholder key
 * such as "ollama" be confirmed by guessing.
 */
function setupOf(row) {
    const who = row.kind === 'chatgpt'
        ? `${row.account || ''}\n${(credentialsOf(row)?.scopes || []).join(' ')}`
        : keyOf(row).key;
    return createHmac('sha256', row.secret_ref || '').update([row.kind, row.base_url, row.model, who].join('\n')).digest('hex').slice(0, 16);
}

/** The row's `secret_ref`, made the first time it keeps a credential. */
function refOf(row) {
    if (row.secret_ref) return row.secret_ref;
    const ref = newSecretRef();
    db.prepare('UPDATE ai_connections SET secret_ref = ? WHERE id = ?').run(ref, row.id);
    row.secret_ref = ref;
    return ref;
}

/** Save a connection's key bound to `origin`, or clear it with ''. The file
 *  is written first when saving and last when clearing, so the row never
 *  names an origin for a key the file is still about to receive. */
function storeKey(row, key, origin) {
    const before = row.secret_ref ? getSecret(connectionSecret(row.secret_ref, 'api_key')) : '';
    const old = keyOf(row).key, oldOrigin = row.key_origin;
    const ref = refOf(row);
    const names = [connectionSecret(ref, 'api_key'), connectionSecret(ref, 'key_origin')];
    if (key) {
        setSecrets({ [names[0]]: key, [names[1]]: origin });
        db.prepare('UPDATE ai_connections SET key_origin = ? WHERE id = ?').run(origin, row.id);
    } else {
        db.prepare("UPDATE ai_connections SET key_origin = '' WHERE id = ?").run(row.id);
        deleteSecrets(...names);
    }
    if (key !== old) dropStaleCopy(row, old, oldOrigin);
    // Every key write passes here (`reconcile` copies keys saved via
    // /api/ai/key), so changes are logged only here.
    logKeyChange({ before, after: key, detail: keyDetail(row) });
}

/**
 * The active rows still hold the key of the hosted connection last in use
 * while Ollama answers. Once that key is replaced or removed on its own
 * connection, the copy goes too, or it would come back with the address.
 */
function dropStaleCopy(row, key, origin) {
    const active = activeKey();
    if (!key || active.key !== key || active.origin !== origin) return;
    const inUse = getRow(Number(activeRows().ai_active_connection) || null);
    if (inUse && (inUse.id === row.id || (inUse.key_origin === origin && keyOf(inUse).key === key))) return;
    saveActiveKey('', '');
}

/** Which connection, for the activity log: its id and kind, both closed. */
const keyDetail = (row) => `connection=${row.id} kind=${row.kind}`;

/** A ChatGPT connection's sign-in (tokens and the issued client id), or null. */
export function credentialsOf(row) {
    if (!row?.secret_ref) return null;
    try { return JSON.parse(getSecret(connectionSecret(row.secret_ref, 'credentials')) || 'null'); } catch { return null; }
}

export function saveCredentials(id, creds) {
    const row = getRow(id);
    if (!row) throw statusError(404, 'No such connection');
    setSecret(connectionSecret(refOf(row), 'credentials'), JSON.stringify(creds));
}

/** Everything the file holds for a row, gone with it. */
function forgetSecrets(row) {
    if (!row?.secret_ref) return;
    const before = getSecret(connectionSecret(row.secret_ref, 'api_key'));
    dropStaleCopy(row, keyOf(row).key, row.key_origin);
    deleteSecrets(...['api_key', 'key_origin', 'credentials'].map(f => connectionSecret(row.secret_ref, f)));
    logKeyChange({ before, after: '', detail: keyDetail(row) });
}

/** A connection made for an address the active rows name, or for a key typed
 *  ahead of its address (not in use yet: `used` null). */
function insertRow({ kind, base }, used = now()) {
    return getRow(Number(db.prepare('INSERT INTO ai_connections (kind, base_url, created_at, used_at) VALUES (?, ?, ?, ?)')
        .run(kind, base, now(), used).lastInsertRowid));
}

/**
 * Make the keyring agree with the active rows, and return the id in use (or
 * null). The rows win: whatever wrote them last decided what answers.
 */
export function reconcile() {
    // A service connected through "Another server" is that service's
    // connection once it has a tile of its own, or the rows (which name it by
    // its host) would be filed as a second copy beside it.
    const adopt = db.prepare('UPDATE ai_connections SET kind = ? WHERE id = ?');
    for (const r of db.prepare("SELECT id, base_url FROM ai_connections WHERE kind = 'custom'").all()) {
        const kind = kindOfHost(r.base_url);
        if (kind !== 'custom') adopt.run(kind, r.id);
    }
    const rows = activeRows();
    const ident = identityOf(rows);
    const savedId = Number(rows.ai_active_connection) || null;
    let row = getRow(savedId);
    if (row && !matches(row, ident)) row = undefined;
    let made = false;
    if (!row && ident.configured && ident.kind !== 'chatgpt') {
        row = allRows().find(r => matches(r, ident));
        if (!row) {
            row = insertRow(ident);
            made = true;
        }
    }
    if (!row) {
        if (savedId) drop('ai_active_connection');
        return null;
    }
    // The active rows' model and key are the newest values; the row follows.
    const model = ident.kind === 'ollama' ? (rows.ai_model || '') : (rows.ai_openai_model || '');
    if (model !== row.model) db.prepare('UPDATE ai_connections SET model = ? WHERE id = ?').run(model, row.id);
    if (CONNECTION_KINDS[row.kind]?.key !== 'none') {
        const active = activeKey(), own = keyOf(row).key;
        // Two connections can share an origin (two paths of one server). The
        // key another one holds is that one's, not a new key for this row.
        const others = savedId !== row.id && !made && !!active.key
            && allRows().some(r => r.id !== row.id && r.key_origin === active.origin && keyOf(r).key === active.key);
        if (active.key && !others && active.origin === apiKeyOriginOf(row.base_url)) {
            if (active.key !== own || active.origin !== row.key_origin) storeKey(row, active.key, active.origin);
        } else if (savedId !== row.id) {
            // Another connection's address, and no key for it yet: the row
            // keeps the key it has, and that is the one in use now.
            if (row.key_origin || others) saveActiveKey(own, row.key_origin);
        } else if (!active.origin && !active.stored) {
            // Removed from the connection in use. A key the credentials file
            // lacks is MISSING, not removed, and one bound to another address
            // is on its way there: neither is news about this row.
            if (own || row.key_origin) storeKey(row, '', '');
        }
    }
    if (savedId !== row.id) {
        writeSetting('ai_active_connection', String(row.id));
        db.prepare('UPDATE ai_connections SET used_at = ? WHERE id = ?').run(now(), row.id);
    }
    return row.id;
}

/**
 * The key typed for the address on screen ('' removes it). The page passes
 * that address, because its save may still be in flight. With none, a new key is
 * for the hosted address the rows name, and a removed one is the key the rows
 * hold, also while Ollama answers. Returns the origin the key is bound to.
 *
 * The rows are filed first, so an address already written has its connection
 * before the key is placed. A key for ANOTHER address never touches the
 * connection in use: it goes to the connection saved there, or waits in the
 * active rows, bound to its origin, until the address lands. An address set by
 * the environment is no connection's, so its key stays in the active rows.
 */
export function saveKeyFor(key, baseUrl) {
    const fromEnv = key || baseUrl ? process.env.AI_BASE_URL : '';
    const base = fromEnv || baseUrl || identityOf({ ...activeRows(), ai_provider: 'openai' }).base;
    const origin = apiKeyOriginOf(base);
    if (key && !origin) return '';
    const inUse = getRow(reconcile());
    const rows = activeRows();
    // A ChatGPT plan answers at OpenAI's address, but has no key: a key named
    // for that address is the OpenAI connection's.
    const here = rows.ai_provider === 'openai' && (!baseUrl || rows.ai_api_format !== 'chatgpt')
        && sameAddress(identityOf(rows).base, base);
    if (here || (fromEnv && key)) {
        saveActiveKey(key, key ? origin : '');
        if (here) reconcile();
        return origin;
    }
    if (!fromEnv) {
        // Without the wire format in use: writing an address clears it (settingsWriter.js).
        const ident = identityOf({ ai_provider: 'openai', ai_openai_base_url: base });
        const saved = allRows();
        const held = activeKey();
        // Connections may share one key: the one at the address the rows name is
        // meant, and of two at that address the one used last.
        const holders = key || baseUrl || !held.key ? [] : saved
            .filter(r => r.key_origin === held.origin && keyOf(r).key === held.key)
            .sort((a, b) => String(b.used_at || '').localeCompare(String(a.used_at || '')));
        let row = key || baseUrl ? saved.find(r => matches(r, ident)) : holders.find(r => matches(r, ident)) || holders[0];
        // On the origin of a saved connection an unfiled key would be taken for
        // that one's, so its own connection is made now.
        if (!row && key && saved.some(r => apiKeyOriginOf(r.base_url) === origin)) row = insertRow(ident, null);
        if (row) {
            storeKey(row, key, key ? origin : '');
            return origin;
        }
    }
    if (key) saveActiveKey(key, origin);
    // Removed before its address landed: the connection in use has its own back.
    else if (!baseUrl || activeKey().origin === origin) saveActiveKey(keyOf(inUse).key, inUse?.key_origin || '');
    return origin;
}

/**
 * The saved connection the active rows describe, as `reconcile()` would find
 * it, or null. Writes nothing: for a read that is polled. Between the writes
 * of a new address and its key the rows describe no whole connection yet.
 */
export function connectionInUse() {
    const rows = activeRows();
    const ident = identityOf(rows);
    const saved = getRow(Number(rows.ai_active_connection) || null);
    if (matches(saved, ident)) return saved.id;
    if (!ident.configured || ident.kind === 'chatgpt') return null;
    return allRows().find(r => matches(r, ident))?.id ?? null;
}

/**
 * Make a saved connection the active one. `keepCurrent` first saves the current
 * connection's model and key into its row; turn it off after changing or
 * removing that row, or stale rows overwrite the change.
 */
export function useConnection(id, { keepCurrent = true } = {}) {
    if (keepCurrent) reconcile();
    const row = getRow(id);
    if (!row) throw statusError(404, 'No such connection');
    const kind = CONNECTION_KINDS[row.kind] || {};
    db.transaction(() => {
        if (row.kind === 'ollama') {
            writeSetting('ai_provider', 'ollama');
            writeSetting('ai_ollama_url', row.base_url || DEFAULT_OLLAMA_URL);
            writeSetting('ai_model', row.model || '');
        } else {
            writeSetting('ai_provider', 'openai');
            writeSetting('ai_openai_base_url', row.base_url);
            writeSetting('ai_openai_model', row.model || '');
            // A key this row lost with its credentials file goes in use as
            // missing (its origin, no key), so it keeps asking for the key.
            saveActiveKey(keyOf(row).key, row.key_origin);
            if (kind.format) writeSetting('ai_api_format', kind.format);
            else drop('ai_api_format');
        }
        writeSetting('ai_active_connection', String(row.id));
        db.prepare('UPDATE ai_connections SET used_at = ? WHERE id = ?').run(now(), row.id);
    })();
    return row.id;
}

/** Back to a library with no model connected (the state a new install starts in). */
function clearActive() {
    saveActiveKey('', '');
    drop('ai_provider', 'ai_openai_base_url', 'ai_openai_model', 'ai_api_format', 'ai_active_connection', 'ai_model');
}

/** A new saved connection. Returns its id; using it is a separate decision. */
export function addConnection({ kind, baseUrl, region, apiKey = '', model = '' }) {
    assertCredentialsWritable();
    const k = CONNECTION_KINDS[kind];
    if (!k || kind === 'chatgpt') throw statusError(400, 'Unknown kind of connection');
    const base = baseUrlOf(kind, { baseUrl, region });
    if (kind !== 'ollama' && !apiKeyOriginOf(base)) throw statusError(400, 'That address is not a valid http(s) URL');
    const key = String(apiKey || '').trim();
    if (k.key === 'required' && !key) throw statusError(400, 'This connection needs an API key');
    const id = Number(db.prepare(`INSERT INTO ai_connections (kind, base_url, model, created_at, secret_ref)
        VALUES (?, ?, ?, ?, ?)`).run(kind, base, String(model || ''), now(), newSecretRef()).lastInsertRowid);
    if (key) {
        // A key that cannot be saved takes its new row with it: a keyless row
        // would read as a connection that never had one.
        try { storeKey(getRow(id), key, apiKeyOriginOf(base)); } catch (e) {
            db.prepare('DELETE FROM ai_connections WHERE id = ?').run(id);
            throw e;
        }
    }
    return id;
}

/** Change a saved connection's model, key, region or (for a local server) address. */
export function updateConnection(id, { model, apiKey, baseUrl, region } = {}) {
    assertCredentialsWritable();
    const activeId = reconcile();
    const row = getRow(id);
    if (!row) throw statusError(404, 'No such connection');
    const k = CONNECTION_KINDS[row.kind] || {};
    let { base_url: base, model: chosen } = row;
    if (baseUrl !== undefined && k.editable) {
        base = ownAddress(row.kind, baseUrl);
        if (row.kind !== 'ollama' && !apiKeyOriginOf(base)) throw statusError(400, 'That address is not a valid http(s) URL');
    }
    if (region !== undefined && k.regions) base = baseUrlOf(row.kind, { region });
    if (model !== undefined) chosen = String(model || '');
    db.prepare('UPDATE ai_connections SET base_url = ?, model = ? WHERE id = ?').run(base, chosen, id);
    if (apiKey !== undefined && k.key !== 'none') {
        const key = String(apiKey || '').trim();
        storeKey(row, key, key ? apiKeyOriginOf(base) : '');
    } else if (row.key_origin && apiKeyOriginOf(base) !== row.key_origin) {
        // A key belongs to the origin it was typed for: moved to another one
        // without a new key, it stays behind (a region is a separate account).
        // A path-only edit on the same origin keeps it.
        storeKey(row, '', '');
    }
    if (activeId === id) useConnection(id, { keepCurrent: false });
}

/** Forget a saved connection. The one in use hands over to the most recently
 *  used of the rest, or leaves the library with no model connected. */
export async function removeConnection(id) {
    assertCredentialsWritable();
    const activeId = reconcile();
    const row = getRow(id);
    if (!row) throw statusError(404, 'No such connection');
    // A ChatGPT sign-in: no refresh may start, one in flight finishes first,
    // and the token revoked is the newest one OpenAI issued (a renewal held in
    // memory, if its save failed, is the only live one).
    const cauth = row.kind === 'chatgpt' ? await import('./chatgptAuth.js') : null;
    let revoked = null;
    try {
        const latest = cauth ? await cauth.closeForRemoval(id) : null;
        // Its credentials go next: if they cannot (the credentials file is
        // not writable), nothing is removed and nothing is revoked.
        forgetSecrets(row);
        if (cauth) revoked = await cauth.signOut({ credentials: JSON.stringify(latest || {}) }).catch(() => false);
        db.prepare('DELETE FROM ai_connections WHERE id = ?').run(id);
    } finally {
        cauth?.openAfterRemoval(id);
    }
    if (activeId === id) {
        saveActiveKey('', '');   // Ollama taking over would leave the removed key there
        const next = db.prepare('SELECT id FROM ai_connections ORDER BY COALESCE(used_at, created_at) DESC, id DESC LIMIT 1').get();
        if (next) useConnection(next.id, { keepCurrent: false }); else clearActive();
    }
    return { revoked };
}

/** What `getAISettings()` would return if this connection were the one in use. */
export function settingsForConnection(id, { model } = {}) {
    const row = getRow(id);
    if (!row) return null;
    const base = getAISettings();
    const k = CONNECTION_KINDS[row.kind] || {};
    const isOllama = row.kind === 'ollama';
    const baseUrl = isOllama ? base.baseUrl : row.base_url;
    return {
        ...base,
        provider: isOllama ? 'ollama' : 'openai',
        ollamaUrl: isOllama ? (row.base_url || DEFAULT_OLLAMA_URL) : base.ollamaUrl,
        baseUrl,
        apiKey: !isOllama && row.key_origin === apiKeyOriginOf(baseUrl) ? keyOf(row).key : '',
        model: model ?? row.model,
        apiFormat: k.format || '',
        connectionId: row.id,
        providerOrder: row.kind === 'openrouter' ? base.providerOrder : [],
        providerSort: row.kind === 'openrouter' ? base.providerSort : '',
    };
}

/** The key of a saved connection of `kind` that is bound to `origin` (the one
 *  in use first, else the oldest that holds one), for a service that is not the
 *  chat model: the live teacher's engine. '' when none holds a key for that
 *  address. Never leaves the server. */
export function savedKeyOf(kind, origin) {
    // Reconciled first: it can add a row or bind a key to its address, and the rows read must show that.
    const activeId = reconcile();
    const rows = allRows().filter(r => r.kind === kind && !!origin && r.key_origin === origin);
    rows.sort((a, b) => Number(b.id === activeId) - Number(a.id === activeId));
    for (const r of rows) {
        const { key } = keyOf(r);
        if (key) return key;
    }
    return '';
}

/** The saved connection of `kind` that a sign-in puts in use (the one in use
 *  first, else the last used): its id and model, or null when none is saved. */
export function savedConnectionOf(kind) {
    const activeId = reconcile();
    const rows = allRows().filter(r => r.kind === kind);
    rows.sort((a, b) => Number(b.id === activeId) - Number(a.id === activeId) || String(b.used_at ?? '').localeCompare(String(a.used_at ?? '')));
    return rows[0] ? { id: rows[0].id, model: rows[0].model || '' } : null;
}

/** The keyring as the client may see it: no key, no token, ever. */
export function listConnections() {
    const activeId = reconcile();
    return {
        activeId,
        connections: allRows().map(r => {
            const creds = r.kind === 'chatgpt' ? credentialsOf(r) : null;
            const { key } = keyOf(r);
            const setup = setupOf(r);
            return {
                id: r.id,
                kind: r.kind,
                baseUrl: r.base_url,
                region: regionOf(r.kind, r.base_url),
                model: r.model,
                hasKey: !!key,
                keyHint: key ? `…${key.slice(-4)}` : '',
                // Saved once, and not in the credentials file beside this
                // library: it was moved or restored without it.
                keyMissing: r.kind === 'chatgpt' ? !creds : !!r.key_origin && !key,
                account: r.account || '',
                signedIn: r.kind === 'chatgpt' ? !!creds?.refresh_token : undefined,
                planEnabled: r.kind === 'chatgpt' ? !!creds?.scopes?.includes?.('chatgpt.tokens.use.direct') : undefined,
                needsPlanNotice: r.kind === 'chatgpt' && !!creds?.refresh_token && !r.plan_notice_seen,
                active: r.id === activeId,
                setup,
                // A verdict on a model, key or address the row no longer has
                // is not about this connection any more.
                test: r.tested_at && r.test_setup === setup ? { at: r.tested_at, ok: !!r.test_ok, reason: r.test_note } : null,
                createdAt: r.created_at,
            };
        }),
    };
}

export function markPlanNoticeSeen(id) {
    db.prepare('UPDATE ai_connections SET plan_notice_seen = 1 WHERE id = ?').run(id);
}

/**
 * Why a test failed, as a reason code the client words, plus what the sentence
 * needs. Pure.
 */
export function describeConnectionFailure({ status, body = '', message = '', causeCode = '', name = '' } = {}) {
    const text = `${body} ${message}`;
    if (!status) {
        if (name === 'TimeoutError' || name === 'AbortError' || /timed? ?out/i.test(message)) return { reason: 'timeout' };
        if (causeCode || /fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|not running|Nothing is listening/i.test(text)) return { reason: 'unreachable' };
    }
    if (/subscription_sharing_usage_limit_exceeded|limit for this app is used up/i.test(text)) return { reason: 'plan_limit' };
    if (/subscription_sharing_user_not_eligible|cannot use its plan/i.test(text)) return { reason: 'plan_not_eligible' };
    // A limit the learner set at the provider is spent (OpenRouter, OpenAI, Anthropic each
    // phrase it differently). Checked before "credit" and "key", which would send the
    // learner to fix what is fine.
    if (SPEND_LIMIT_RE.test(text)) return { reason: 'spend_limit' };
    // Lab shapes: Z.ai 429 (no balance, plan lacks model), Qwen 400 (arrears),
    // DeepSeek 400 ("Model Not Exist").
    if (status === 402 || /credit balance|billing|out of credits|payment required/i.test(text) || NO_BALANCE_RE.test(text)) return { reason: 'credit' };
    if (status === 401 || status === 403 || /invalid.{0,20}(api.?key|x-api-key)|authentication_error|unauthori[sz]ed|incorrect api key/i.test(text)) return { reason: 'key' };
    if (/model.{0,40}(not.?found|not.?exist|not available)|not_found_error|unknown model|does not yet include access/i.test(text)) return { reason: 'model' };
    if (status === 429) return { reason: 'rate' };
    if (status === 404) return { reason: 'model' };
    if (/returned no answer/i.test(message)) return { reason: 'empty', detail: message.slice(0, 300) };
    return { reason: 'other', status: status || null, detail: (message || body).slice(0, 300) };
}

export function failureOf(err) {
    // Never sent, for want of the learner's yes (modelPermission.js): no verdict on the connection.
    if (err?.modelPermission === true) return { reason: 'other', detail: clientError(err, 403), notTried: true };
    return describeConnectionFailure({
        status: err?.httpStatus ?? (Number(/\((\d{3})\)/.exec(err?.message || '')?.[1]) || undefined),
        body: err?.responseBody || '',
        message: err?.message || '',
        causeCode: err?.cause?.code || '',
        name: err?.name || '',
    });
}

/** OpenRouter's model list is public, so it proves nothing about a key; its
 *  key route does, without spending anything. */
async function checkOpenRouterKey(settings) {
    const base = normalizeOpenAIBaseUrl(settings.baseUrl);
    const res = await safeFetch(`${base}/key`, { headers: { Authorization: `Bearer ${settings.apiKey}` }, signal: AbortSignal.timeout(10000) });
    if (res.ok) { await res.body?.cancel().catch(() => { }); return; }
    // Read for its reason, bounded, and reduced to the error fields before it
    // can reach the test's verdict (httpBody.js).
    const body = errorSummary(withoutKey(await readCappedText(res, ERROR_BODY_BYTES).catch(() => ''), settings));
    throw Object.assign(new Error(`Key check failed (${res.status})`), { httpStatus: res.status, responseBody: body });
}

/**
 * Test what a settings object reaches: the model list (the key may look), and
 * with a model chosen, one short reply (the key may SPEND — the only way to
 * learn there is no credit). Returns `{ ok, step, models?, reason?, … }`.
 */
export async function testSettings(settings) {
    let models = [];
    let listed = true;
    try {
        if (wireOf(settings) === 'openrouter') await checkOpenRouterKey(settings);
        models = await listModelsFor(settings);
    } catch (err) {
        // A lab that publishes no list answers 404/405/501 for it, whatever the
        // key. Then the typed model's reply is the test, and with none typed
        // there is nothing to test yet.
        const status = err?.httpStatus;
        if (!(LAB_RULES[wireOf(settings)] && [404, 405, 501].includes(status))) return { ok: false, step: 'list', ...failureOf(err) };
        if (!settings.model) return { ok: false, step: 'list', reason: 'needs_model' };
        listed = false;
    }
    const facts = listed ? { models: models.length } : { models: 0, listed: false };
    if (!settings.model) return { ok: true, step: 'list', ...facts };
    try {
        const reply = await tinyReplyFor(settings, { callId: 'connection.probe' });
        if (!reply) return { ok: false, step: 'reply', reason: 'empty', ...facts };
    } catch (err) {
        return { ok: false, step: 'reply', ...facts, model: settings.model, ...failureOf(err) };
    }
    return { ok: true, step: 'reply', ...facts, model: settings.model };
}

/** Test a saved connection and keep the verdict on it. */
export async function testConnection(id) {
    // The connection in use may have a newer model in the active rows (the
    // model picker writes them): test that one, not the row's older copy.
    reconcile();
    const settings = settingsForConnection(id);
    if (!settings) throw statusError(404, 'No such connection');
    // Taken before the test: a change made while it runs is not what it tested.
    const setup = setupOf(getRow(id));
    const result = await testSettings(settings);
    // Changed while it ran: the row now holds another setup, and perhaps a
    // newer test's verdict about it, which this one must not replace.
    reconcile();
    const row = getRow(id);
    if (row && setupOf(row) === setup && !result.notTried) {
        db.prepare('UPDATE ai_connections SET tested_at = ?, test_ok = ?, test_note = ?, test_setup = ? WHERE id = ?')
            .run(now(), result.ok ? 1 : 0, result.ok ? '' : String(result.reason || 'other'), setup, id);
    }
    return { ...result, setup };
}

/** The models a saved connection lists, for its picker. */
export async function modelsForConnection(id) {
    const settings = settingsForConnection(id);
    if (!settings) throw statusError(404, 'No such connection');
    return listModelsFor(settings);
}

/**
 * Which thinking levels the control may offer for one model: a list (weakest
 * first), or `null` when the provider publishes none; then no control is drawn
 * and the automatic level is sent.
 */
export async function effortChoices(settings, model = settings.model) {
    const wire = wireOf(settings);
    if (!model) return { levels: null };
    if (wire === 'openrouter') {
        const base = normalizeOpenAIBaseUrl(settings.baseUrl);
        await warmOpenRouterCatalogue(base);
        const entry = openRouterEffortsFor(base, model);
        if (!entry) return { levels: null };
        return { levels: entry.levels === undefined ? null : entry.levels, defaultEffort: entry.defaultEffort || '' };
    }
    if (wire === 'anthropic') {
        const { levels } = await anthropicModelEfforts(normalizeOpenAIBaseUrl(settings.baseUrl), settings.apiKey, model);
        return { levels: levels.length ? levels : null };
    }
    // A lab's levels are its own documented list, the same for every model it serves.
    if (LAB_RULES[wire]) return { levels: LAB_RULES[wire].efforts.length ? [...LAB_RULES[wire].efforts] : null };
    return { levels: null };
}

/**
 * What the per-job screen shows beside a model: reasoning levels, price where
 * the provider publishes one (OpenRouter; null elsewhere, never a guess), and
 * with `pictures`, whether it reads them (`visionAvailability`). Pictures are
 * asked only of OpenRouter and Ollama, and a FAILED probe is 'maybe', never
 * 'no': the screen warns only on a model that said it cannot see.
 */
export async function modelFacts(settings, model = settings.model, { pictures = false } = {}) {
    const wire = wireOf(settings);
    const probe = pictures && model && (wire === 'openrouter' || wire === 'ollama');
    const [efforts, vision] = await Promise.all([
        effortChoices(settings, model).catch(() => ({ levels: null })),
        probe ? visionAvailability(model, { ...settings, enabled: true }, { unknown: 'maybe' }).catch(() => 'maybe') : 'maybe',
    ]);
    let price = null;
    if (model && wire === 'openrouter') {
        const base = normalizeOpenAIBaseUrl(settings.baseUrl);
        await warmOpenRouterCatalogue(base);
        price = openRouterEffortsFor(base, model)?.price ?? null;
    }
    return { levels: efforts.levels ?? null, price, vision };
}
