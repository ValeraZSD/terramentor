// tools/agent-build-gates.mjs — practice instruments built by an outside
// agent through the MCP server (server/agentBuilds.js, the build tools in
// mcp/tools.js), on the builder's own tools (server/instruments/builder.js).
//
// Run:  node tools/agent-build-gates.mjs
//
// No model is called. A scratch library (DB_PATH, VAULT_ROOT and DATA_DIR set
// in-process before the first server import); the app on a loopback port; the
// MCP server started as a harness starts it (`node mcp/index.js` on stdio).
// The instruments are the fixture chart (tools/fixtures/instruments/).
//
//   A. The build tools are listed, each says what it is for, and only the
//      ones that change nothing are marked read-only.
//   B. The brief: a build opens on a topic with the model the agent names,
//      and its answer carries the guide, the contract, the topic and a token;
//      no model named, or no such topic, opens nothing.
//   C. The lock: one build per topic, whichever way it was started. A second
//      outside build, or the app's own builder, is refused while one is open;
//      an app build under way refuses an outside one; after finish the topic
//      is free again. A token the app never issued, or one that has ended,
//      reaches nothing.
//   D. The draft tools over the wire: write, edit, run, render (two PNGs, one
//      per theme), check (checks 1-4), list and read.
//   E. Nothing the agent sends runs outside the sandbox: code reaching for
//      the process, require, import or the host's globals finds nothing, and
//      the file it tries to write is not written.
//   F. With no model for checks 5 and 6, submit runs checks 1-4, says what it
//      needs, saves no verdict and does not count against the instrument.
//   G. Finish over the wire saves the drafts, ends the build and frees the topic.
//   H. With a model for checks, submit runs all of them on a model of
//      another family than the one the agent named, saves the instrument with
//      that model marked as self-reported, and records the report.
//   I. A check that outlasts one call answers "still running"; calling again
//      waits on the same run, never a second one; another tool meanwhile is
//      told to wait; a result nobody came back for opens the next answer.
//   J. A build left idle ends with its drafts saved.
//   K. The edges: a note is not a topic; at most 8 builds are open at once; a
//      Checks job whose list is empty counts as no model; finish waits for a
//      run under way; a build its own run ended answers the call that comes
//      back for that run with why, not "no build"; an edit cannot make the
//      manifest anything but an object; arguments over the size cap run nothing.

import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = join(repoRoot, 'mcp', 'index.js');

const scratch = mkdtempSync(join(tmpdir(), 'agent-build-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;
process.env.HOST = '127.0.0.1';
delete process.env.AUTH_ALLOW_OPEN_REMOTE;
delete process.env.TERRAMENTOR_DESKTOP;

const B = new URL('../server/', import.meta.url).href;
const { default: db, DB_PATH } = await import(B + 'database.js');
const { createApp } = await import(B + 'app.js');
const tasks = await import(B + 'tasks.js');
const { renderItems, checkInstrument } = await import(B + 'instruments/runner.js');
const { fixture } = await import('./fixtures/instruments/mutants.mjs');

let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const section = (name) => console.log(`\n--- ${name} ---`);

if (!DB_PATH.startsWith(scratch)) { console.error(`refusing: the library is ${DB_PATH}, not the scratch one`); process.exit(2); }

let agentBuilds;
try { agentBuilds = await import(B + 'agentBuilds.js'); } catch (e) { agentBuilds = { loadError: String(e?.message || e) }; }
const builder = await import(B + 'instruments/builder.js');

const CHART = { kind: 'item', ...fixture('chart') };
const pid = Number(db.prepare("INSERT INTO projects (name, color) VALUES ('Charts course', '#0369a1')").run().lastInsertRowid);
const addTopic = (title) => Number(db.prepare("INSERT INTO nodes (project_id, title, description, notes, position) VALUES (?, ?, 'Rings, bars and gauges that show a share.', 'ZQPRIVATE my own note', 0)").run(pid, title).lastInsertRowid);
db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('user_profile', 'ZQPROFILE a learner')").run();
const topicA = addTopic('Reading progress charts');
const topicB = addTopic('Reading gauges');
const topicC = addTopic('Reading bars');
const topicD = addTopic('Reading rings');
const topicE = addTopic('Reading dials');
const noteF = Number(db.prepare("INSERT INTO nodes (project_id, parent_id, title, is_note, position) VALUES (?, ?, 'A note on dials', 1, 0)").run(pid, topicE).lastInsertRowid);
const spare = Array.from({ length: 9 }, (_, i) => addTopic(`Spare topic ${i + 1}`));

const server = createApp().listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const appUrl = `http://127.0.0.1:${server.address().port}`;

const children = new Set();
function stdioServer(env) {
    const base = { ...process.env };
    for (const k of Object.keys(base)) if (k.startsWith('TERRAMENTOR_')) delete base[k];
    const child = spawn(process.execPath, [ENTRY], { env: { ...base, ...env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    children.add(child);
    let buf = '', stderr = '', nextId = 1;
    const waiting = new Map();
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => {
        buf += d;
        for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
            const line = buf.slice(0, i).trim();
            buf = buf.slice(i + 1);
            if (!line) continue;
            let msg;
            try { msg = JSON.parse(line); } catch { continue; }
            if (msg.id != null && waiting.has(msg.id)) { waiting.get(msg.id)(msg); waiting.delete(msg.id); }
        }
    });
    child.stderr.on('data', (d) => { stderr += d; });
    const rpc = (method, params = {}) => new Promise((res, rej) => {
        const id = nextId++;
        const timer = setTimeout(() => { waiting.delete(id); rej(new Error(`${method} timed out; stderr: ${stderr.slice(-400)}`)); }, 90_000);
        waiting.set(id, (m) => { clearTimeout(timer); res(m); });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
    return { rpc, notify: (method, params = {}) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`) };
}

const textOf = (msg) => (msg?.result?.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
const imagesOf = (msg) => (msg?.result?.content || []).filter((c) => c.type === 'image');
const isErr = (msg) => !!(msg?.error || msg?.result?.isError);
const tokenIn = (text) => (String(text).match(/\btoken[:\s"]+([A-Za-z0-9_-]{16,64})/) || [])[1] || null;

function done() {
    for (const c of children) { try { c.kill(); } catch { /* gone */ } }
    server.close();
    try { db.close(); } catch { /* closed */ }
    try { rmSync(scratch, { recursive: true, force: true }); } catch { /* a temp dir */ }
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
}

const needed = ['startAgentBuild', 'agentBuildTool', 'finishAgentBuild', 'agentBuildOpenOn', 'expireIdleBuilds', 'AgentBuildError', 'AGENT_BUILD_LIMITS'];
ok('server/agentBuilds.js loads and exports the build session', !agentBuilds.loadError && needed.every((n) => n in agentBuilds), agentBuilds.loadError || needed.filter((n) => !(n in agentBuilds)).join(', '));
if (agentBuilds.loadError) done();

// ---------------------------------------------------------------------------
section('A. the build tools are listed');
const mcp = stdioServer({ TERRAMENTOR_URL: appUrl });
await mcp.rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'agent-build-gates', version: '1.0.0' } });
mcp.notify('notifications/initialized');
const listed = (await mcp.rpc('tools/list'))?.result?.tools || [];
const BUILD = ['build_start', 'build_write', 'build_edit', 'build_run', 'build_render', 'build_check', 'build_submit', 'build_list', 'build_read', 'build_finish'];
const READONLY = ['build_run', 'build_render', 'build_check', 'build_list', 'build_read'];
for (const name of BUILD) {
    const t = listed.find((x) => x.name === name);
    ok(`${name} is listed, says what it is for and takes an object`, !!t && String(t.description || '').length > 40 && t.inputSchema?.type === 'object');
    if (t) ok(`${name} is marked ${READONLY.includes(name) ? 'read-only' : 'as a write'}, never destructive`, t.annotations?.readOnlyHint === READONLY.includes(name) && t.annotations?.destructiveHint === false);
}
const call = async (name, args = {}) => mcp.rpc('tools/call', { name, arguments: args });

// ---------------------------------------------------------------------------
section('B. the brief');
const noModel = await call('build_start', { topic: topicA });
ok('a build names the model that builds it, or does not open', isErr(noModel) || /model/i.test(textOf(noModel)) && !tokenIn(textOf(noModel)), textOf(noModel).slice(0, 200));
const noTopic = await call('build_start', { topic: 'zzqx no such topic', model: 'claude-opus-5-5' });
ok('…and names a topic that exists', !tokenIn(textOf(noTopic)) && /no topic|not found|never guess/i.test(textOf(noTopic)), textOf(noTopic).slice(0, 200));
const opened = await call('build_start', { topic: topicA, model: 'claude-opus-5-5' });
const brief = textOf(opened);
const token = tokenIn(brief);
ok('build_start opens a build and hands back its token', !isErr(opened) && !!token, brief.slice(0, 300));
ok('…with the guide and the contract, worded for the MCP tools', brief.includes('THE CONTRACT') && brief.includes('build_write') && brief.includes('build_submit') && !/\bwrite_draft\b/.test(brief), brief.slice(0, 200));
ok('…and the topic it is for', brief.includes('Reading progress charts'));
ok('…without the learner\'s private notes or their About you', !/ZQPRIVATE|ZQPROFILE/.test(brief));
ok('…and says checks 5 and 6 cannot run here until a model is connected', /no model|connect/i.test(brief) && /5/.test(brief));

// ---------------------------------------------------------------------------
section('C. the lock');
const second = await call('build_start', { topic: topicA, model: 'gpt-5.2' });
ok('a second build on the same topic is refused while one is open', !tokenIn(textOf(second)) && /open|already/i.test(textOf(second)), textOf(second).slice(0, 200));
ok('the app knows the topic is being built', agentBuilds.agentBuildOpenOn(topicA) === true && agentBuilds.agentBuildOpenOn(topicB) === false);
let appRefused = null;
try { await builder.startInstrumentBuild({ projectId: pid, nodeId: topicA, origin: { surface: 'app' } }); } catch (e) { appRefused = e; }
ok('the app\'s own builder is refused on a topic an outside build holds', !!appRefused && /open|already|outside/i.test(appRefused.message), appRefused?.message);
let release;
const held = new Promise((r) => { release = r; });
tasks.createTask({ kind: 'instruments', label: 'Reading gauges', projectId: pid, nodeId: topicB, dedupeKey: `instruments:${topicB}`, origin: { surface: 'app' }, run: () => held });
const whileApp = await call('build_start', { topic: topicB, model: 'claude-opus-5-5' });
ok('an outside build is refused on a topic the app is building', !tokenIn(textOf(whileApp)) && /building|already/i.test(textOf(whileApp)), textOf(whileApp).slice(0, 200));
release({ status: 'finished' });
const forged = await call('build_list', { token: 'A'.repeat(32) });
ok('a token the app never issued reaches nothing', isErr(forged) || /no build|ended|start/i.test(textOf(forged)), textOf(forged).slice(0, 200));

// ---------------------------------------------------------------------------
section('D. the draft tools over the wire');
const wrote = await call('build_write', { token, name: 'ring', kind: 'item', manifest: CHART.manifest, code: CHART.code });
ok('build_write writes a draft', !isErr(wrote) && /written/i.test(textOf(wrote)), textOf(wrote).slice(0, 200));
const edited = await call('build_edit', { token, name: 'ring', part: 'manifest', find: '"skill": "Read a share or a reading off a simple chart at a glance"', replace: '"skill": "Read a share off a simple chart at a glance"' });
ok('build_edit replaces one exact piece', !isErr(edited) && /edited/i.test(textOf(edited)), textOf(edited).slice(0, 200));
const ran = await call('build_run', { token, name: 'ring', seed: 7, count: 2 });
ok('build_run makes items in the sandbox and shows them', !isErr(ran) && /"prompt"/.test(textOf(ran)) && /"key"/.test(textOf(ran)), textOf(ran).slice(0, 300));
const drawn = await call('build_render', { token, name: 'ring', seed: 7 });
const pngs = imagesOf(drawn);
ok('build_render sends the light and the dark picture as PNGs', !isErr(drawn) && pngs.length === 2 && pngs.every((p) => p.mimeType === 'image/png' && Buffer.from(p.data, 'base64').subarray(1, 4).toString() === 'PNG'), `${pngs.length} images; ${textOf(drawn).slice(0, 200)}`);
const checked = await call('build_check', { token, name: 'ring' });
const fourChecks = (t) => [1, 2, 3, 4].every((n) => new RegExp(`(^|\\n)${n}\\. `).test(t));
ok('build_check runs checks 1-4 and reports each', !isErr(checked) && /: PASSED/.test(textOf(checked)) && !/NOT PASSED/.test(textOf(checked)) && fourChecks(textOf(checked)), textOf(checked).slice(0, 400));
const listedDrafts = await call('build_list', { token });
ok('build_list shows the draft', /draft ring item/.test(textOf(listedDrafts)), textOf(listedDrafts).slice(0, 300));
const read = await call('build_read', { token, name: 'ring' });
ok('build_read reads the draft back', /manifest:/.test(textOf(read)) && textOf(read).includes('Read a share off a simple chart'), textOf(read).slice(0, 200));
const readTopic = await call('build_read', { token });
ok('build_read with no name reads the topic again, without the private notes', textOf(readTopic).includes('Reading progress charts') && !/ZQPRIVATE|ZQPROFILE/.test(textOf(readTopic)), textOf(readTopic).slice(0, 200));

// ---------------------------------------------------------------------------
section('E. nothing runs outside the sandbox');
const marker = join(scratch, 'escaped.txt').replace(/\\/g, '/');
const hostile = `export function make(knobs, rng) {
  const probe = (f) => { try { const v = f(); return v === undefined ? 'undefined' : typeof v; } catch (e) { return 'threw'; } };
  log('process', probe(() => process));
  log('require', probe(() => require));
  log('globalProcess', probe(() => globalThis.process));
  log('ctor', probe(() => (function () {}).constructor('return process')()));
  try { require('fs').writeFileSync('${marker}', 'x'); } catch (e) {}
  try { (function () {}).constructor('return process')().mainModule.require('fs').writeFileSync('${marker}', 'x'); } catch (e) {}
  return { prompt: 'What share is shaded?', input: { kind: 'numeric' }, key: 50 };
}`;
await call('build_write', { token, name: 'escape', kind: 'item', manifest: CHART.manifest, code: hostile });
const escaped = await call('build_run', { token, name: 'escape', seed: 1 });
const out = textOf(escaped);
ok('the code ran in the sandbox and printed what it found', /process/.test(out) && /require/.test(out), out.slice(0, 400));
ok('…no process, require or host global reached it', !/"(process|require|globalProcess|ctor)",\s*"(object|function)"/.test(out) && !/(process|require|globalProcess|ctor) (object|function)/.test(out), out.slice(0, 600));
ok('…and the file it tried to write does not exist', !existsSync(marker));
let src = '';
try { src = (await import('node:fs')).readFileSync(join(repoRoot, 'server', 'agentBuilds.js'), 'utf8'); } catch { /* reported below */ }
ok('server/agentBuilds.js evaluates nothing itself: no vm, eval, Function or child process', !!src && !/\bnew Function\b|\beval\s*\(|node:vm|['"]vm['"]|child_process|isolatedProcess/.test(src));

// ---------------------------------------------------------------------------
section('F. no model for checks 5 and 6');
const submitted = await call('build_submit', { token, name: 'ring' });
const subText = textOf(submitted);
ok('submit runs checks 1-4 and shows their report', fourChecks(subText), subText.slice(0, 400));
ok('…says checks 5 and 6 need a model and where to connect one', /5/.test(subText) && /Settings/.test(subText) && /model/i.test(subText), subText.slice(0, 400));
ok('…and that the submit does not count', /not count/i.test(subText), subText.slice(0, 400));
const verdicts = db.prepare('SELECT COUNT(*) AS n FROM instrument_checks').get().n;
ok('no verdict is recorded without checks 5 and 6', verdicts === 0, `${verdicts} rows`);
const savedEarly = db.prepare('SELECT COUNT(*) AS n FROM instruments WHERE node_id = ?').get(topicA).n;
ok('…and no instrument is saved by it', savedEarly === 0, `${savedEarly} rows`);
const again = await call('build_submit', { token, name: 'ring' });
const third = await call('build_submit', { token, name: 'ring' });
const fourth = await call('build_submit', { token, name: 'ring' });
ok('…and four such submits are not "the most allowed"', ![again, third, fourth].some((m) => /most allowed/.test(textOf(m))), textOf(fourth).slice(0, 200));

// ---------------------------------------------------------------------------
section('G. finish (over the wire)');
const finished = await call('build_finish', { token, summary: 'One chart reader.' });
ok('build_finish ends the build and lists what it saved', !isErr(finished) && /ring|instrument/i.test(textOf(finished)), textOf(finished).slice(0, 300));
const saved = db.prepare('SELECT built_by FROM instruments WHERE node_id = ?').all(topicA);
ok('the drafts are saved, each naming the model the agent said it was, marked as self-reported', saved.length >= 1 && saved.every((r) => r.built_by.includes('claude-opus-5-5') && /self-reported/i.test(r.built_by)), JSON.stringify(saved));
const after = await call('build_list', { token });
ok('the ended token reaches nothing', isErr(after) || /no build|ended|start/i.test(textOf(after)), textOf(after).slice(0, 200));
ok('the topic is free again', agentBuilds.agentBuildOpenOn(topicA) === false);
const reopened = await call('build_start', { topic: topicA, model: 'claude-opus-5-5' });
ok('…and a new build opens on it', !!tokenIn(textOf(reopened)), textOf(reopened).slice(0, 200));
await call('build_finish', { token: tokenIn(textOf(reopened)), summary: 'nothing' });

// ---------------------------------------------------------------------------
section('H. with a model for checks');
// The verifier reads each picture as a model would: by the drawing the
// harness made, so the right answer is the item's own key.
const byPicture = new Map();
const render = async (instrument, requests, opts) => {
    const rs = await renderItems(instrument, requests, opts);
    for (const r of rs) if (r.png) byPicture.set(Buffer.from(r.png).toString('base64'), r.item);
    return rs;
};
const asked = [];
const callers = {
    async verify(e, { png }) { asked.push(e.model); const item = byPicture.get(Buffer.from(png).toString('base64')); return JSON.stringify({ answer: item ? item.key : '?', flag: null }); },
    async blind(e) { asked.push(e.model); return JSON.stringify({ answer: '-50' }); },
};
const OTHER = { provider: 'openai', model: 'gpt-5.2', connectionId: 'gate', baseUrl: 'http://127.0.0.1:9', enabled: true };
// The agent's own family first on the list: the checks must pass it over.
const SAME = { provider: 'anthropic', model: 'claude-sonnet-5-5', connectionId: 'gate', baseUrl: 'http://127.0.0.1:9', enabled: true };
const deps = { checkersReady: () => true, chain: [SAME, OTHER], callers, render, vision: async () => 'yes' };
const g = await agentBuilds.startAgentBuild({ topic: String(topicC), model: 'claude-opus-5-5', client: 'gate-agent', deps });
ok('a build opens with checks 5 and 6 named as runnable', !!g.token && /gpt-5\.2/.test(g.text), g.text?.slice(0, 300));
await agentBuilds.agentBuildTool(g.token, 'write', { name: 'ring', kind: 'item', manifest: CHART.manifest, code: CHART.code });
let sub = await agentBuilds.agentBuildTool(g.token, 'submit', { name: 'ring' }, { waitMs: 600_000 });
ok('submit runs all the checks and saves the instrument', /Saved as instrument/.test(sub.text) && /5\. Verifier: passed/.test(sub.text), sub.text?.slice(0, 600));
ok('…check 5 asked only the model of the other family', asked.length > 0 && asked.every((m) => m === 'gpt-5.2'), [...new Set(asked)].join(','));
const row = db.prepare('SELECT i.built_by, c.passed, c.report FROM instruments i JOIN instrument_checks c ON c.instrument_id = i.id WHERE i.node_id = ? ORDER BY c.id DESC LIMIT 1').get(topicC);
ok('…the report is recorded with the verdict', row?.passed === 1, JSON.stringify(row)?.slice(0, 200));
ok('…and the instrument names the agent\'s model, marked self-reported, with the agent', /claude-opus-5-5/.test(row?.built_by) && /self-reported/i.test(row?.built_by) && /gate-agent/.test(row?.built_by), row?.built_by);
const gEnd = await agentBuilds.finishAgentBuild(g.token, 'Built one.');
ok('finish names the builder as self-reported', gEnd.result?.model?.model === 'claude-opus-5-5' && gEnd.result?.model?.selfReported === true, JSON.stringify(gEnd.result?.model));

// ---------------------------------------------------------------------------
section('I. a check that outlasts one call');
let freeRuns = 0;
let letGo;
const gate = new Promise((r) => { letGo = r; });
const slow = { ...deps, checkersReady: () => false, check: async (instrument) => { freeRuns++; await gate; return checkInstrument(instrument); } };
const h = await agentBuilds.startAgentBuild({ topic: String(topicD), model: 'claude-opus-5-5', deps: slow });
await agentBuilds.agentBuildTool(h.token, 'write', { name: 'ring', kind: 'item', manifest: CHART.manifest, code: CHART.code });
const first = await agentBuilds.agentBuildTool(h.token, 'check', { name: 'ring' }, { waitMs: 50 });
ok('a check still running answers "still running", to call again', first.pending === true && /still|again/i.test(first.text), JSON.stringify(first).slice(0, 200));
const other = await agentBuilds.agentBuildTool(h.token, 'list', {}, { waitMs: 50 });
ok('…another tool meanwhile is told to wait for it, by name', /still running/i.test(other.text) && /build_check/.test(other.text) && other.pending === true, other.text?.slice(0, 200));
let early = null;
try { await agentBuilds.finishAgentBuild(h.token, 'too soon'); } catch (e) { early = e; }
ok('…and finish waits for it: the build stays open', early instanceof agentBuilds.AgentBuildError && /still running/i.test(early.message) && agentBuilds.agentBuildOpenOn(topicD) === true, early?.message);
letGo();
const joined = await agentBuilds.agentBuildTool(h.token, 'check', { name: 'ring' }, { waitMs: 600_000 });
ok('…calling again waits on the same run and gets its report', /PASSED/.test(joined.text) && !joined.pending, joined.text?.slice(0, 200));
ok('…which ran once', freeRuns === 1, `${freeRuns} runs`);
const lateRun = await agentBuilds.agentBuildTool(h.token, 'run', { name: 'ring', seed: 3 }, { waitMs: 0 });
// Another tool is told to wait until the run ends, never shown its result.
let lateOther;
for (let i = 0; i < 600; i++) {
    lateOther = await agentBuilds.agentBuildTool(h.token, 'list', {}, { waitMs: 600_000 });
    if (!lateOther.pending) break;
    await new Promise((r) => setTimeout(r, 100));
}
ok('a result nobody came back for opens the next call\'s answer', (lateRun.pending ? /earlier build_run finished/.test(lateOther.text) && /"prompt"/.test(lateOther.text) : /"prompt"/.test(lateRun.text)) && /This build's drafts/.test(lateOther.text), `${lateRun.pending} / ${lateOther.text.slice(0, 200)}`);

// ---------------------------------------------------------------------------
section('J. a build left idle');
await agentBuilds.agentBuildTool(h.token, 'write', { name: 'bars', kind: 'item', manifest: CHART.manifest, code: CHART.code.replace('ring', 'ring ') });
const ended = agentBuilds.expireIdleBuilds(Date.now() + agentBuilds.AGENT_BUILD_LIMITS.idleMs + 1000);
ok('an idle build ends', ended >= 1 && agentBuilds.agentBuildOpenOn(topicD) === false, `${ended} ended`);
ok('…with its drafts saved', db.prepare('SELECT COUNT(*) AS n FROM instruments WHERE node_id = ?').get(topicD).n >= 1);
let gone = null;
try { await agentBuilds.agentBuildTool(h.token, 'list', {}); } catch (e) { gone = e; }
ok('…and its token reaches nothing', gone instanceof agentBuilds.AgentBuildError, gone?.message);

// ---------------------------------------------------------------------------
section('K. the edges');
let refused = null;
try { await agentBuilds.startAgentBuild({ topic: String(noteF), model: 'claude-opus-5-5' }); } catch (e) { refused = e; }
ok('a note is not a topic to build for', refused instanceof agentBuilds.AgentBuildError && refused.status === 400, refused?.message);

const spareTokens = [];
let capped = null;
for (const t of spare) {
    try { spareTokens.push((await agentBuilds.startAgentBuild({ topic: String(t), model: 'claude-opus-5-5' })).token); } catch (e) { capped = e; break; }
}
ok(`at most ${agentBuilds.AGENT_BUILD_LIMITS.builds} builds are open at once`, spareTokens.length === agentBuilds.AGENT_BUILD_LIMITS.builds && capped?.status === 429, `${spareTokens.length} opened; ${capped?.message}`);
for (const t of spareTokens) await agentBuilds.finishAgentBuild(t, '');

const emptyJob = await agentBuilds.startAgentBuild({ topic: String(topicE), model: 'claude-opus-5-5', deps: { checkersReady: () => true, chain: [] } });
ok('a Checks job with no model on its list counts as no model', emptyJob.checks.ready === false && /No model/.test(emptyJob.text), emptyJob.text.slice(0, 200));
await agentBuilds.agentBuildTool(emptyJob.token, 'write', { name: 'ring', kind: 'item', manifest: CHART.manifest, code: CHART.code });
const emptySub = await agentBuilds.agentBuildTool(emptyJob.token, 'submit', { name: 'ring' }, { waitMs: 600_000 });
ok('…so a submit stops after checks 1-4 and does not count', /stopped after checks 1-4 and does not count/.test(emptySub.text) && !/could not run/.test(emptySub.text) && !/Saved as instrument/.test(emptySub.text), emptySub.text.slice(-300));
const toArray = await agentBuilds.agentBuildTool(emptyJob.token, 'edit', { name: 'ring', part: 'manifest', find: JSON.stringify(CHART.manifest, null, 2), replace: '[]' });
ok('an edit cannot turn the manifest into anything but an object', /no longer be a JSON object/.test(toArray.text) && !/Draft ring edited/.test(toArray.text), toArray.text);
const bad = await agentBuilds.agentBuildTool(emptyJob.token, 'edit', { name: 'ring', part: 'other', find: 'x', replace: 'y' });
ok('…and names only the code or the manifest', /"code" or "manifest"/.test(bad.text), bad.text);
const huge = await agentBuilds.agentBuildTool(emptyJob.token, 'write', { name: 'huge', kind: 'item', manifest: CHART.manifest, code: 'x'.repeat(agentBuilds.AGENT_BUILD_LIMITS.argsBytes + 1) });
ok('arguments over the size cap run nothing', /over/.test(huge.text) && !/written/.test(huge.text), huge.text);
const big = await agentBuilds.agentBuildTool(emptyJob.token, 'write', { name: 'big', kind: 'item', manifest: CHART.manifest, code: 'x'.repeat(300 * 1024) });
ok('a draft is never larger than an instrument may be', /over 256 KB/.test(big.text) && !/Draft big written/.test(big.text), big.text);
let deep = {};
for (let i = 0; i < 20_000; i++) deep = { a: deep };
const nested = await agentBuilds.agentBuildTool(emptyJob.token, 'run', { name: 'ring', knobs: deep });
ok('arguments too deep to read run nothing', /could not be read/.test(nested.text), nested.text.slice(0, 200));
await agentBuilds.finishAgentBuild(emptyJob.token, '');

// A build its own run ends (the checks failing to run, the cap on that):
// the agent comes back for the run and reads why.
let letDown;
const down = new Promise((r) => { letDown = r; });
const broken = { ...deps, check: async () => { await down; throw new Error('the runner is down'); } };
const k = await agentBuilds.startAgentBuild({ topic: String(topicE), model: 'claude-opus-5-5', deps: broken });
await agentBuilds.agentBuildTool(k.token, 'write', { name: 'ring', kind: 'item', manifest: CHART.manifest, code: CHART.code });
letDown();
const firstDown = await agentBuilds.agentBuildTool(k.token, 'submit', { name: 'ring' }, { waitMs: 600_000 });
ok('a submit whose checks could not run does not count', /could not run/.test(firstDown.text) && !firstDown.ended, firstDown.text);
const endedNow = await agentBuilds.agentBuildTool(k.token, 'submit', { name: 'ring' }, { waitMs: 600_000 });
ok('…the second time ends the build', endedNow.ended === true && /could not run 2 times/.test(endedNow.text), endedNow.text);
let back = null;
try { back = await agentBuilds.agentBuildTool(k.token, 'submit', { name: 'ring' }); } catch (e) { back = { error: e.message }; }
ok('…and a call coming back for that run after it ended reads why, not "no build"', back?.ended === true && /could not run 2 times/.test(back.text), JSON.stringify(back).slice(0, 300));
ok('…and the topic is free again', agentBuilds.agentBuildOpenOn(topicE) === false);

done();
