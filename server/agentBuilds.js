// server/agentBuilds.js — practice instruments built by an outside agent (the
// learner's own Claude Code, Codex or another MCP host) through the MCP
// server's build tools (mcp/tools.js, served by /api/agent/build/*).
//
// The agent writes; the app runs, checks and saves. A build here is the
// builder's own session (instruments/builder.js `buildSession`): the same
// tools, the same sandbox and the same six checks as the app's own builder,
// on the same caps. What differs is who drives the tools and who pays for the
// writing: the agent, on its own plan. So:
//
//   - Every draft the agent sends runs only in the instrument runner's child
//     process and its QuickJS sandbox (instruments/runner.js); this module
//     evaluates nothing itself.
//   - Checks 5 and 6 run on the app's own connection, the Checks job, on a
//     model of another family than the one the agent says it is (the family
//     rule, instruments/modelChecks.js). With no model there, a submit runs
//     checks 1-4, says what it needs and does not count.
//   - The agent's model is what the agent says it is: each saved instrument
//     names it, marked as self-reported. A false name can only make the
//     checks pick a model of the agent's own family, and the report then says
//     "checked by the same family" when the app can tell.
//   - One build per topic, whichever way it was started: an open build here
//     refuses the app's own builder on that topic, and a build the app is
//     running refuses one here.
//
// A build lives in this process, named by a random token the agent passes on
// every call. It ends with build_finish, or after AGENT_BUILD_LIMITS.idleMs
// without a call, and either way its drafts are saved (unchecked unless
// submitted), as the app's own builder saves them when it stops. A restart
// ends it with its drafts unsaved, as it ends the app's own builds.
//
// A tool call answers within `waitMs`: a check that takes longer answers
// "still running", and calling the same tool again waits on the same run.

import { createHash, randomBytes } from 'node:crypto';
import { chainFor, jobReady } from './aiJobs.js';
import { topicFor, noTopicText } from './agentReads.js';
import { findByDedupeKey } from './tasks.js';
import { BUILD_LIMITS, buildGuide, buildSession, usageTally } from './instruments/builder.js';
import { sameFamily } from './instruments/families.js';
import { canonicalJson } from './instruments/contract.js';

export const AGENT_BUILD_LIMITS = Object.freeze({
    idleMs: 30 * 60_000,
    builds: 8,
    // Under the 60 s many MCP hosts allow a tool call, with the round trip.
    waitMs: 40_000,
    // Tool calls per build: the agent's rounds are its own, the runs and
    // checks they start are this machine's.
    calls: 400,
    modelChars: 100,
    clientChars: 80,
    // One call's arguments: a draft's code and manifest are 256 KB each at
    // most (instruments/contract.js LIMITS), with room for the rest.
    argsBytes: 600 * 1024,
});

/** The MCP tool for each builder tool, as the guide names them. */
const NAMES = Object.freeze({ write: 'build_write', edit: 'build_edit', run: 'build_run', render: 'build_render', check: 'build_check', submit: 'build_submit', finish: 'build_finish' });
/** What each tool here runs in the builder's session. */
const TOOLS = Object.freeze({ write: 'write_draft', edit: 'edit_draft', run: 'run', render: 'render', check: 'check', submit: 'submit', list: 'list', read: 'read' });
const RUNNING = Object.freeze({ run: 'The run', render: 'The drawing', check: 'The check', submit: 'The submit' });

/** A refusal written for the agent: the route sends its message with its status. */
export class AgentBuildError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

const builds = new Map();
// The last answer of a build its own run ended (a cap reached during a
// submit): the agent calling again for that run reads it once, not "no
// build". Bounded; the topic and the build's slot are free already.
const endings = new Map();
const ENDINGS_KEPT = 32;

const ago = (ms) => (ms < 90_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`);
const printable = (v, max) => (typeof v === 'string' ? v.replace(/[^\x20-\x7e]/g, '').trim().slice(0, max) : '');

/** End a build once: its drafts saved, its runs stopped, its topic free. */
function end(b, reason, message) {
    if (b.result) return b.result;
    builds.delete(b.token);
    b.controller.abort();
    const r = b.session.stopWith(reason, message);
    b.result = { ...r, model: r.model ? { ...r.model, selfReported: true, client: b.client } : null };
    return b.result;
}

/** End every build idle past the limit (one with a run under way is not idle). Returns how many ended. */
export function expireIdleBuilds(now = Date.now()) {
    let n = 0;
    for (const b of [...builds.values()]) {
        if (b.pending && !b.pending.settled) continue;
        if (now - b.touched > AGENT_BUILD_LIMITS.idleMs) {
            end(b, 'idle', `The build ended after ${Math.round(AGENT_BUILD_LIMITS.idleMs / 60_000)} minutes without a call.`);
            n++;
        }
    }
    return n;
}
setInterval(() => expireIdleBuilds(), 5 * 60_000).unref();

/** Whether an outside build holds this topic. */
export function agentBuildOpenOn(nodeId) {
    expireIdleBuilds();
    return [...builds.values()].some((b) => b.nodeId === Number(nodeId));
}

/** The models checks 5 and 6 can run on: none when the Checks job is off, or its list is empty or names a connection that is gone. */
function checkersOf(ready, chain) {
    if (!ready()) return [];
    try { return (chain ?? chainFor('checks')).filter((s) => s?.model); } catch { return []; }
}

const NEEDS = 'Checks 5 and 6 need a model this app can call: the learner connects one in Terramentor → Settings → AI & Models (Continue with ChatGPT, a local model or an API key) and picks it under Which model does each job → Checking answers; one of another family than yours, or each report says "checked by the same family".';

/** What checks 5 and 6 will run on, for a builder of `model`, worded for the agent. */
function checkersText(model, ready, chain) {
    const needs = NEEDS;
    const list = checkersOf(ready, chain);
    if (!list.length) return { ready: false, needs, text: `No model is connected to this app for checks 5 and 6, so build_submit stops after checks 1-4 and does not count. ${needs}` };
    const other = list.filter((s) => !sameFamily(s.model, model));
    if (other.length) return { ready: true, text: `Checks 5 and 6 run on this app's own connection, on ${other[0].model} (another family than yours).` };
    return { ready: true, text: `Checks 5 and 6 run on this app's own connection, on ${list[0].model}, which the app cannot tell apart from your family, so each report says "checked by the same family".` };
}

/**
 * Open a build on a topic for an agent that names its model. Resolves to {
 * text, token, nodeId, projectId, title, checks }: `text` is the brief the
 * agent reads (where it stands, the guide with the contract, the topic).
 * `deps` as for buildSession, plus `checkersReady()` (the gates).
 */
export async function startAgentBuild({ topic, model, client = null, deps = {} }) {
    expireIdleBuilds();
    const who = printable(model, AGENT_BUILD_LIMITS.modelChars);
    if (!who) {
        throw new AgentBuildError(400, 'Name the model you are, by its id (claude-opus-5-5, gpt-5.2, ...): each instrument names the model that built it, and checks 5 and 6 run on a model of another family.');
    }
    const node = topicFor(typeof topic === 'number' ? topic : String(topic ?? ''));
    if (!node) throw new AgentBuildError(404, noTopicText(topic));
    if (node.is_note) throw new AgentBuildError(400, `"${node.title}" is a note under a topic, not a topic: build for the topic it belongs to.`);
    const open = [...builds.values()].find((b) => b.nodeId === node.id);
    if (open) {
        throw new AgentBuildError(409, `A build is already open on "${node.title}" (its last call ${ago(Date.now() - open.touched)} ago). One build per topic: finish it with build_finish, or wait; it ends after ${Math.round(AGENT_BUILD_LIMITS.idleMs / 60_000)} minutes without a call.`);
    }
    if (findByDedupeKey(`instruments:${node.id}`)) {
        throw new AgentBuildError(409, `Terramentor is building the practice for "${node.title}" itself right now. One build per topic: start yours when that one ends.`);
    }
    if (builds.size >= AGENT_BUILD_LIMITS.builds) {
        throw new AgentBuildError(429, `${builds.size} builds are open in this app already, the most at once. Finish one with build_finish first.`);
    }
    const agent = printable(client, AGENT_BUILD_LIMITS.clientChars) || 'an outside agent';
    const controller = new AbortController();
    const session = buildSession({
        projectId: node.project_id,
        nodeId: node.id,
        builder: { provider: 'agent', model: who },
        builtBy: `${who} (self-reported by ${agent})`,
        limits: { ...BUILD_LIMITS, rounds: AGENT_BUILD_LIMITS.calls },
        tally: usageTally(),
        signal: controller.signal,
        deps,
    });
    const ready = deps.checkersReady ?? (() => jobReady('checks'));
    const checks = checkersText(who, ready, deps.chain);
    const token = randomBytes(24).toString('base64url');
    // The build holds its topic only once its brief is made: a topic that
    // cannot be read opens nothing.
    const text = [
        `A build is open on "${node.title}" (nodeId ${node.id}, course "${node.project_name}"). Your token: ${token}`,
        'Pass the token to every build_ tool. This app runs, draws and checks what you write, in its sandbox; you never run it yourself.',
        `You build as ${who}, as you said; each instrument you save names that model, marked as self-reported.`,
        checks.text,
        `The build ends with build_finish, or after ${Math.round(AGENT_BUILD_LIMITS.idleMs / 60_000)} minutes without a call; its drafts are saved either way. A run or check that takes longer than one call answers "still running": call the same tool again to wait for it. build_read with no name reads the topic again.`,
        '',
        buildGuide(NAMES),
        '',
        'THE TOPIC',
        session.topic(),
    ].join('\n');
    builds.set(token, { token, nodeId: node.id, projectId: node.project_id, title: node.title, client: agent, model: who, session, controller, ready, chain: deps.chain, touched: Date.now(), pending: null, result: null });
    return { text, token, nodeId: node.id, projectId: node.project_id, title: node.title, checks: { ready: checks.ready } };
}

// No sweep here: the sweep saves idle builds' drafts, and a look (build_list,
// build_read) never writes. The timer, a start and the app's lock check sweep.
function buildOf(token) {
    const b = typeof token === 'string' ? builds.get(token) : null;
    if (!b) {
        const last = typeof token === 'string' ? endings.get(token) : null;
        if (last) {
            endings.delete(token);
            throw Object.assign(new AgentBuildError(410, last.text), { ending: last });
        }
        throw new AgentBuildError(404, `No build is open with this token: it was finished, it ended after ${Math.round(AGENT_BUILD_LIMITS.idleMs / 60_000)} minutes without a call, or the app restarted. Open one with build_start; what was saved stays in the course, and build_list in the new build shows it.`);
    }
    b.touched = Date.now();
    return b;
}

/** One tool's run, ending the build on a stop the builder says ends it. */
async function runTool(b, tool, args) {
    const images = [];
    let text;
    try {
        if (tool === 'submit' && !checkersOf(b.ready, b.chain).length) {
            // Checks 1-4 only: nothing saved, nothing counted.
            const { result } = await b.session.call('check', args, images);
            text = `${result}\n\nThis submit stopped after checks 1-4 and does not count against the instrument: no model was connected for checks 5 and 6 when it began. ${NEEDS} Then submit again.`;
        } else {
            const name = tool === 'read' && !args.name && !args.instrument ? 'read_topic' : TOOLS[tool];
            text = String((await b.session.call(name, args, images)).result);
        }
    } catch (e) {
        if (b.result) return { text: 'The build has ended.', ended: true, result: b.result };
        if (e?.buildStop) {
            const result = end(b, e.buildStop, e.message);
            const ending = { text: `${e.message} The build has ended.`, ended: true, result };
            endings.set(b.token, ending);
            while (endings.size > ENDINGS_KEPT) endings.delete(endings.keys().next().value);
            return ending;
        }
        throw e;
    }
    return images.length ? { text, images } : { text };
}

/**
 * Run one of the build's tools (`write`, `edit`, `run`, `render`, `check`,
 * `submit`, `list`, `read`) with the agent's arguments. Resolves to { text,
 * images?, pending?, ended?, result? } within `waitMs`; `pending` means it is
 * still running, and the same call again waits on it.
 */
export async function agentBuildTool(token, tool, args = {}, { waitMs = AGENT_BUILD_LIMITS.waitMs } = {}) {
    let b;
    try { b = buildOf(token); } catch (e) {
        if (e.ending) return e.ending;
        throw e;
    }
    if (!Object.hasOwn(TOOLS, tool)) throw new AgentBuildError(400, `No build tool "${String(tool).slice(0, 40)}".`);
    const input = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
    let key;
    try {
        const json = canonicalJson(input);
        if (Buffer.byteLength(json, 'utf8') > AGENT_BUILD_LIMITS.argsBytes) {
            return { text: `That call's arguments are over ${AGENT_BUILD_LIMITS.argsBytes / 1024} KB; a draft's code and its manifest are 256 KB each at most. Nothing was run.` };
        }
        key = `${tool}:${createHash('sha256').update(json).digest('hex')}`;
    } catch (e) {
        return { text: `That call's arguments could not be read (${String(e?.message || e).slice(0, 120)}). Nothing was run.` };
    }
    let missed = '';
    let missedImages = [];
    const say = (r) => {
        if (!missed) return r;
        const images = [...missedImages, ...(r.images ?? [])];
        return { ...r, text: `${missed}${r.text}`, ...(images.length ? { images } : {}) };
    };
    if (b.pending && b.pending.key !== key) {
        if (!b.pending.settled) {
            return {
                pending: true,
                text: `${RUNNING[b.pending.tool] ?? 'A call'} started ${ago(Date.now() - b.pending.started)} ago is still running; nothing else runs in this build until it ends. Call build_${b.pending.tool} again with the same arguments to wait for its result.`,
            };
        }
        // A result nobody came back for: what it did (a save) stands, and
        // this call's answer opens with it.
        const was = b.pending;
        b.pending = null;
        const said = was.error ? `That did not work: ${was.error?.message || was.error}` : String(was.value?.text ?? '');
        missed = `Your earlier build_${was.tool} finished before this call; its answer, which you had not read:\n${said}\n\n---\n\n`;
        missedImages = was.value?.images ?? [];
    }
    if (!b.pending) {
        // Past the cap nothing more runs; finish saves the drafts (or the
        // idle sweep does). A look never ends the build, so it never writes.
        if (b.session.rounds >= AGENT_BUILD_LIMITS.calls) {
            return say({ text: `The build reached its cap of ${AGENT_BUILD_LIMITS.calls} tool calls; nothing more runs in it. Call build_finish to save its drafts, then open a new build to go on.` });
        }
        b.session.round();
        const p = { key, tool, started: Date.now(), settled: false };
        // A run that ends is a call too: the idle clock starts from its end.
        p.promise = runTool(b, tool, input).then(
            (value) => { p.settled = true; p.value = value; b.touched = Date.now(); return value; },
            (err) => { p.settled = true; p.error = err; b.touched = Date.now(); throw err; },
        );
        // Settled without a caller waiting: never an unhandled rejection.
        p.promise.catch(() => {});
        b.pending = p;
    }
    const p = b.pending;
    let timer;
    const waited = await Promise.race([
        p.promise.then(() => true, () => true),
        new Promise((r) => { timer = setTimeout(() => r(false), Math.max(0, waitMs)); }),
    ]);
    clearTimeout(timer);
    b.touched = Date.now();
    if (!waited) {
        return say({
            pending: true,
            text: `${RUNNING[tool] ?? 'The call'} is still running (${ago(Date.now() - p.started)} so far). Call build_${tool} again with the same arguments to wait for its result; it runs once.`,
        });
    }
    if (b.pending === p) b.pending = null;
    if (p.error) {
        const e = p.error;
        if (e instanceof AgentBuildError) throw e;
        return say({ text: `That did not work: ${e?.message || e}` });
    }
    return say(p.value);
}

/** Finish a build: its summary kept, its drafts saved. Resolves to { text, result }. */
export async function finishAgentBuild(token, summary) {
    const b = buildOf(token);
    // A run under way would still save and record after the build ended.
    if (b.pending && !b.pending.settled) {
        throw new AgentBuildError(409, `${RUNNING[b.pending.tool] ?? 'A call'} started ${ago(Date.now() - b.pending.started)} ago is still running. Call build_${b.pending.tool} again with the same arguments to wait for its result, then build_finish.`);
    }
    await b.session.tools.finish({ summary: typeof summary === 'string' ? summary : '' });
    const result = end(b, null, null);
    const lines = result.instruments.map((i) => `- ${i.name}: ${i.instrument ? `instrument ${i.instrument}` : 'not saved'}, ${i.passed === true ? 'passed all checks' : i.passed === false ? 'did not pass' : 'never fully checked'}${i.submits ? `, ${i.submits} submit${i.submits === 1 ? '' : 's'}` : ''}${i.unsaved ? ` (${i.unsaved})` : ''}`);
    return {
        text: `The build on "${b.title}" is finished.\n${lines.length ? `Saved in the course:\n${lines.join('\n')}` : 'Nothing was written.'}`,
        result,
    };
}
