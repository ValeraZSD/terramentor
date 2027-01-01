// One optional module of server hooks, for a deployment that needs them.
//
// TERRAMENTOR_EXTENSION names a JavaScript module file when the server starts.
// server/index.js loads it once, before the app is built and before anything
// listens; nothing reads the variable again, and no setting, library or request
// can name a module. Whoever sets this process's environment already decides
// which code it runs, so the variable opens no new way in. With none named,
// every hook below is absent and the server runs as it always has.
//
// The module's default export is an object. Every member is optional:
//
//   startProblem()            why the server must not start, or null. Asked
//                             before it listens, so a refused server was never
//                             reachable.
//   listenPath                a socket (a named pipe on Windows) to listen on
//                             instead of HOST:PORT, in plain HTTP.
//   stopOnSignals             true: SIGINT and SIGTERM close the server and the
//                             database, as under the desktop launcher.
//   quietStart                true: the start-up work that asks a model, and
//                             the update poll, are not started.
//   trustProxy                Express's `trust proxy` value (default 'loopback');
//                             a value Express refuses stops the start.
//   requestGuard              Express middleware, first on every /api request.
//   authenticate(req)         asked once per request. null (or undefined)
//                             leaves the request to the password gate;
//                             `{ signedIn, fields }` decides it here: signed in,
//                             or refused with `fields` added to the 401 and to
//                             GET /api/auth/status. Either way the answer is
//                             final: a refused request is not let in by a
//                             session, the API key or a connected device, on
//                             the auth routes too (it pairs no device, sets no
//                             first password, ends no sessions; signing out
//                             stays open). Synchronous; any other
//                             answer (false, a promise) is an error, so the
//                             request fails rather than passing the hook by.
//   setupCode()               the code that sets the first password from
//                             another device, when the deployment hands one
//                             over itself ('' for none). It is never printed,
//                             and asked each time: one withdrawn stops working
//                             and the server's own code takes its place.
//   settingRefusal(spec, key) a keyed refusal (clientError.js `k`) for a write
//                             through PUT /api/settings/:key, or null. A
//                             refused row does not sync either: a connected
//                             computer neither writes nor removes it here, and
//                             it goes down to none (`settingTravels`).
//   serverControls            false: the update and desktop controls are not
//                             offered (GET /api/updates `offered` and
//                             `controls`), and Settings, its search and the
//                             assistant leave the Updates row out. It hides
//                             them only; refusing their writes is the
//                             module's `requestGuard`.
//   modelChain(chain, job, operation)  the connections a model call tries, in
//                             order (aiJobs.js chainFor), returned as an array,
//                             synchronously. `operation` is the one the call
//                             names ('structure', 'authoring', ...), undefined
//                             for a call that names none and for a check made
//                             before a call. It may change them or throw;
//                             an error with `unavailable: true` makes a
//                             capability probe answer "no model" instead. A
//                             list of its own is used as a copy that keeps the
//                             chain's route stamp, so it may be frozen.
//   modelFetch(fetch, settings)  the fetch every OpenAI-shaped model request
//                             goes through (aiWire.js wireFetch), wrapped.
//                             The native Ollama client does not use it: a
//                             module that must see every call refuses that
//                             provider (modelChain or settingRefusal).
//   modelPermission(settings) asked before anything of the learner's goes to
//                             the model `settings` name (modelPermission.js):
//                             null when it may, or a keyed sentence (`k`) that
//                             says what is missing. For a deployment that must
//                             have the learner's yes first; its client module
//                             asks for it (src/clientExtension.ts
//                             `ModelPermission`). Synchronous; asked on every
//                             request and every message of a live lesson, so a
//                             yes taken back holds at once. One that throws
//                             refuses. `settings` always has `provider` and
//                             the address (`baseUrl`, or `ollamaUrl` for
//                             Ollama); model and connection are not always
//                             there. Before a route starts, and for the
//                             status, it is asked about the model in use only:
//                             answer alike for every model a job of the
//                             deployment may ask, because a refusal that
//                             comes later is not put to the learner.
//   rememberStrict            true: a sentence the assistant offers for About
//                             you (rememberLine.js) is also refused when it
//                             is about health, religion, origin, sexuality or
//                             politics, for a deployment that holds the
//                             learner's data as a controller.
//   rememberOffers            false: the assistant offers no sentence for About
//                             you until the learner turns the offers on in
//                             Settings, Learning (rememberOffers.js). Absent:
//                             they are on until switched off.
//   fileRefusal({ store, hash, size })  asked before a file the learner adds
//                             is written (storageRoom.js): course material, a
//                             file in the chat, card pictures and sounds, an
//                             imported course's files, the page's photo, a
//                             photo the assistant shows in an answer (one
//                             refused is left out of it). A
//                             refusal (clientError.js `keyed`) keeps it out and
//                             is what the learner reads; null lets it in. For a
//                             deployment that gives each library a share of a
//                             disk. Synchronous. Never asked about a photo of
//                             an answer, nor about what the learner writes or
//                             pastes. `size` holds the text read out of a file
//                             when that is kept beside it.
//   childSlot({ heapMb, what })  asked before each isolated child process
//                             starts (isolatedProcess.js runIsolated: file
//                             readers, the instrument runner). It returns a
//                             release function, or a promise of one, and the
//                             child starts when it has one; release is called
//                             once, after the child has exited. A deployment
//                             that runs many libraries on one machine caps
//                             their children together with it. An error it
//                             throws (or rejects with) refuses that run.
//   syncFileRoom({ store, hash, size, device }, req)  asked before a
//                             connected computer's file is taken in
//                             (routes/sync.js): null takes it, 'over_plan'
//                             holds it on that computer until there is room.
//                             A deployment with a storage plan counts it here.
//   speech(texts, language, { signal })  a voice on the server for the lines a
//                             word deck marks (spokenLines.js): resolves to one
//                             Buffer of audio or null per text, in order, or to
//                             null when it has no voice for the language or
//                             reads no more for this library. Asked for lines
//                             with no recording, after the cards are written.
//
// A name that is not on this list, or a member of the wrong type, stops the
// server from starting: a misspelt or mistyped hook would otherwise be a hook
// that silently never runs. The path must be absolute, so it does not depend
// on the folder the server was started from.
//
// What a module takes on: `authenticate` returning `{ signedIn: true }` stands
// for the password where a signed-in password counts (the settings only the
// owner may change, the connected-device list and the Tailscale switch, the API
// key, the update controls). A code that connects a new device, and passing the
// app on to the tailnet, still take this computer or the password typed again.
// `trustProxy` decides which client address and scheme a relayed request has
// (req.ip, req.secure): the sign-in throttle, the tailnet check behind
// Tailscale sign-in, the cookie's Secure flag and the address offered to a
// phone read them. A request carrying a forwarded header never counts as this
// machine (auth.js isLocalRequest), whatever the value. A page the deployment serves on
// the app's origin, outside the app, answers with the `X-Not-App-Shell` header
// so the service worker does not keep it as the app's shell.
import path from 'node:path';
import express from 'express';
import { pathToFileURL } from 'node:url';
import { SETTINGS, SETTING_SCOPES, settingScope, settingSpec } from './settingsSchema.js';

/** Every hook and the type its value must have. */
const HOOK_TYPES = Object.freeze({
    startProblem: 'function', listenPath: 'string', stopOnSignals: 'boolean', quietStart: 'boolean',
    trustProxy: 'trust', requestGuard: 'function', authenticate: 'function', setupCode: 'function',
    settingRefusal: 'function', serverControls: 'boolean', modelChain: 'function', modelFetch: 'function',
    modelPermission: 'function', rememberStrict: 'boolean', rememberOffers: 'boolean', fileRefusal: 'function',
    childSlot: 'function', syncFileRoom: 'function', speech: 'function',
});
export const EXTENSION_HOOKS = Object.freeze(Object.keys(HOOK_TYPES));

/** Whether `value` fits `type`; 'trust' is any value Express takes for `trust proxy`. */
function fits(type, value) {
    if (type === 'trust') {
        return ['boolean', 'number', 'string', 'function'].includes(typeof value)
            || (Array.isArray(value) && value.every((v) => typeof v === 'string'));
    }
    return typeof value === type;
}

let loaded = Object.freeze({});

/** The loaded module's hooks; an empty object when none was named. */
export function extension() {
    return loaded;
}

/**
 * Whether this deployment sets the model itself: its `settingRefusal` refuses
 * the provider setting, asked the same way the settings writer asks. Every
 * screen that offers to connect a model reads it (the AI status for the first
 * run, the connections list for Settings), so none offers a setup that would
 * be refused. A hook that throws counts as "not fixed": it fails the write it
 * was asked about, never a screen that only reads.
 */
export function modelFixed() {
    return settingRefused('ai_provider');
}

/** Whether the update and desktop controls are offered here at all (`serverControls`). */
export function serverControlsOffered() {
    return loaded.serverControls !== false;
}

/**
 * Whether this deployment refuses a write to the settings row `key`, for a
 * screen that would offer it. The update and desktop rows count as refused
 * where `serverControls` takes their controls away. A hook that throws counts
 * as "not refused", as for `modelFixed`.
 * @param {string} key
 */
export function settingRefused(key) {
    try {
        const spec = settingSpec(key);
        if (spec?.sensitivity === 'desktop' && !serverControlsOffered()) return true;
        return !!loaded.settingRefusal?.(spec, key);
    } catch (err) {
        console.error('[extension] settingRefusal threw:', err?.message || err);
        return false;
    }
}

/**
 * Every settings row this deployment refuses, for GET /api/auth/status: the
 * page draws no control for them (src/refusedSettings.ts). The rows a route of
 * their own writes count too (semantic search), the app's own notes to itself
 * do not. Empty without a module.
 */
export function refusedSettings() {
    return Object.keys(SETTINGS).filter(key => SETTINGS[key].sensitivity !== 'internal' && settingRefused(key));
}

/**
 * What decides here whether a Settings row is offered (settingsIndex.js
 * `offeredEntries`): the refused rows, whether the module signs people in
 * itself, which leaves the app's own ways in (`ownSignIn`) without a use, and
 * whether there is a module at all: the copy is then run for others (`ownCopy`).
 */
export function offeredHere() {
    return { refused: settingRefused, accounts: typeof loaded.authenticate === 'function', extended: Object.keys(loaded).length > 0 };
}

/**
 * Whether the settings row `key` travels between copies of the library: one of
 * the library's own that this deployment does not keep to itself. The hook is
 * asked about the rows the settings writer takes, as there; a row the app writes
 * itself (a course's own setting) goes with its library. A hook that throws
 * fails the sync request, as it fails a write: the round is tried again.
 * @param {string} key
 */
export function settingTravels(key) {
    if (settingScope(key) !== 'library') return false;
    const spec = settingSpec(key);
    return !(spec?.writable === 'client' && loaded.settingRefusal?.(spec, key));
}

/**
 * The library settings this deployment keeps to itself, named for a computer
 * that syncs with it: that computer keeps its own values of them.
 */
export function settingsKept() {
    return SETTING_SCOPES.library.filter(key => settingScope(key) === 'library' && !settingTravels(key));
}

/**
 * Load the module TERRAMENTOR_EXTENSION names. server/index.js calls this once
 * at start; a gate may call it with a file of its own. Throws when the module
 * cannot be loaded or names a hook this file does not know.
 */
export async function loadExtension(file = process.env.TERRAMENTOR_EXTENSION) {
    const name = String(file ?? '').trim();
    if (!name) return loaded;
    if (!path.isAbsolute(name)) throw new Error(`TERRAMENTOR_EXTENSION: ${name} is not an absolute path`);
    const mod = await import(pathToFileURL(name).href);
    const hooks = mod.default;
    if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) {
        throw new Error(`TERRAMENTOR_EXTENSION: ${name} has no default export object`);
    }
    const unknown = Object.keys(hooks).filter((key) => !EXTENSION_HOOKS.includes(key));
    if (unknown.length) throw new Error(`TERRAMENTOR_EXTENSION: ${name} names hooks this server does not have: ${unknown.join(', ')}`);
    const mistyped = Object.entries(hooks).filter(([key, value]) => !fits(HOOK_TYPES[key], value)).map(([key]) => key);
    if (mistyped.length) throw new Error(`TERRAMENTOR_EXTENSION: ${name} has hooks of the wrong type: ${mistyped.join(', ')}`);
    if ('trustProxy' in hooks) {
        try {
            express().set('trust proxy', hooks.trustProxy);
        } catch (e) {
            throw new Error(`TERRAMENTOR_EXTENSION: ${name} has a trustProxy value Express refuses: ${e.message}`);
        }
    }
    loaded = Object.freeze({ ...hooks });
    return loaded;
}
