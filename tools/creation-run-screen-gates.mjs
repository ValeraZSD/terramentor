// tools/creation-run-screen-gates.mjs — what the creation run screen shows once
// a run has stopped, how it finds the runs the server is still writing, and
// which foot it draws (Start Studying once the course's first lesson exists).
//
// Run:  node tools/creation-run-screen-gates.mjs          (the working tree)
//       node tools/creation-run-screen-gates.mjs --head   (the creation store and its tree
//                                                          helpers as they were at HEAD, to
//                                                          watch the cases fail on the pre-fix code)
//
// WHY. A run stopped at topic 40 of 80 turned every unwritten row amber ("the
// topic that stopped" is the only row meant to be), and the outline opened at
// the top of the course because the screen looks for the node being written and
// the stop had already turned that node into an error. And a launch whose first
// status request failed (the server still starting) never asked again, so a run
// the server was still writing got no chip and no screen until the next page load.
//
// `creationRuns.ts` is bundled with esbuild beside its tree helpers; its api,
// store and i18n are stubs, and the api replays the frames a case sets. No server,
// no model, nothing on the network.
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const HEAD = process.argv.includes('--head');
const read = (p) => HEAD
    ? execFileSync('git', ['show', `HEAD:${p}`], { cwd: root, encoding: 'utf8' })
    : readFileSync(join(root, p), 'utf8');

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const section = (s) => console.log(`\n${s}`);

mkdirSync(join(root, 'node_modules', '.cache'), { recursive: true });
const scratch = mkdtempSync(join(root, 'node_modules', '.cache', 'creation-run-screen-'));
const srcDir = join(scratch, 'creation');
mkdirSync(srcDir);
for (const f of ['creationRuns.ts', 'liveTree.ts', 'creationLog.ts', 'sceneState.ts']) {
    writeFileSync(join(srcDir, f), read(`src/components/creation/${f}`));
}
writeFileSync(join(srcDir, 'entry.ts'), "export * from './creationRuns';\nexport * from './liveTree';\nexport * from './sceneState';\n");

const stubDir = join(scratch, 'stubs');
mkdirSync(stubDir);
const stubs = {
    api: 'export const api = {\n'
        + '  async *createProjectWithAI() { for (const f of globalThis.__frames) yield f; },\n'
        + '  async getCreationStatus() { return globalThis.__status(); },\n'
        + '  async getNodeTitles() { return globalThis.__nodes ? globalThis.__nodes() : []; },\n'
        + '  async cancelProjectWithAI() {},\n'
        + '  async dismissTask() {},\n'
        + '};\n',
    store: 'export const useStore = { getState: () => ({ loadProjects() {}, addToast(...a) { globalThis.__notices?.push(a); } }) };\n',
    i18n: "const t = (s, o) => s.replace(/\\{\\{(\\w+)\\}\\}/g, (_, n) => (o && o[n] != null ? String(o[n]) : ''));\n"
        + "export const k = (s) => s;\nexport default { t, language: 'en' };\n",
};
for (const [name, src] of Object.entries(stubs)) writeFileSync(join(stubDir, `${name}.js`), src);
globalThis.window = globalThis;
// The log a reloaded page saved: `__saved`, when a case sets it.
globalThis.localStorage = { getItem: (k) => (k === 'ai-creation-logs' && globalThis.__saved ? JSON.stringify(globalThis.__saved) : null), setItem() {}, removeItem() {} };
globalThis.document = { visibilityState: 'visible' };
globalThis.__status = async () => ({ generations: [] });

const bundle = join(scratch, 'bundle.mjs');
await esbuild.build({
    entryPoints: [join(srcDir, 'entry.ts')],
    bundle: true, format: 'esm', platform: 'node', outfile: bundle, logLevel: 'silent',
    plugins: [{ name: 'client-stubs', setup(b) {
        b.onResolve({ filter: /^\.\.\/(\.\.\/)?(api|store|i18n)$/ }, (a) => ({ path: join(stubDir, `${a.path.split('/').pop()}.js`) }));
        // The real reader of a kept line (it imports i18next bare, which
        // resolves from the repo's node_modules).
        b.onResolve({ filter: /^\.\.\/\.\.\/utils\/(serverText|failureCause|lateLook)$/ }, (a) => ({ path: join(root, 'src', 'utils', `${a.path.split('/').pop()}.ts`) }));
    } }],
});
const client = await import(pathToFileURL(bundle).href);

const runOf = (key) => client.useCreationRuns.getState().runs[key];
const allNodes = (tree) => tree.flatMap(n => [n, ...allNodes(n.children)]);
const statusOf = (tree, title) => allNodes(tree).find(n => n.title === title)?.status;

/** Play frames through the store; the run it ends on. */
async function play(frames) {
    globalThis.__frames = frames;
    const key = client.startCreationRun({ name: 'Waves course', description: '', color: '#3366cc', icon: 'brain', language: 'en', documents: [] });
    for (let i = 0; i < 400 && client.isRunLive(runOf(key)); i++) await new Promise(r => setTimeout(r, 5));
    return runOf(key);
}

// Phase 1 (Waves) holds one topic (Waves basics) with three details, the first
// written; phase 2 (Optics) was never reached. The run stops on "Waves basics".
const written = [
    { phase: 'categories_generated', runId: 'r1', projectId: 7, categories: [{ index: 0, title: 'Waves' }, { index: 1, title: 'Optics' }] },
    { phase: 'generating_elements', categoryIndex: 0 },
    { phase: 'elements_generated', categoryIndex: 0, elements: [{ index: 0, title: 'Waves basics' }] },
    { phase: 'generating_sub_elements', categoryIndex: 0, elementIndex: 0 },
    { phase: 'sub_elements_generated', categoryIndex: 0, elementIndex: 0, subElements: [{ index: 0, title: 'Wavelength' }, { index: 1, title: 'Frequency' }, { index: 2, title: 'Amplitude' }] },
    { phase: 'resources_saved', categoryIndex: 0, elementIndex: 0, subElementIndex: 0, resourceCount: 1 },
];

section('the parts a goal leaves out of the files are named with the phases');
{
    const run = await play([{ ...written[0], leftOut: ['Sound', 'Light'] }, ...written.slice(1), { phase: 'cancelled', runId: 'r1' }]);
    check('the run holds them', JSON.stringify(run?.leftOut) === '["Sound","Light"]', JSON.stringify(run?.leftOut));
}

section('a run that is not sure of the parts holds its question while it waits');
{
    const question = { id: 'q1', until: Date.now() + 60_000, files: [] };
    const held = [];
    const now = () => Object.values(client.useCreationRuns.getState().runs).at(-1)?.question?.id ?? null;
    globalThis.__notices = [];
    const run = await play((function* () {
        client.useCreationRuns.setState({ viewing: null });
        yield { phase: 'choosing_parts', runId: 'r1', question };
        held.push(now());
        yield { phase: 'choosing_parts', runId: 'r1', question };
        yield { phase: 'parts_chosen', runId: 'r1', answered: false };
        held.push(now());
        yield { phase: 'choosing_parts', runId: 'r1', question };
        yield { phase: 'cancelled', runId: 'r1' };
    })());
    check('it is there until the parts are chosen, and gone when the run is stopped', held.join() === 'q1,' && run.question === null, JSON.stringify([held, run.question]));
    const said = globalThis.__notices.map(a => a[1]);
    check('a learner on another screen is told once each time it asks, and told when nobody answered', said.slice(0, 3).join('|') === 'Which parts should it teach?|No answer came, so the app chose the parts|Which parts should it teach?', said.join('|'));
}

section('the parts of a finished course are changed');
{
    const { key } = await play([...written, { phase: 'complete', projectId: 7 }]);
    globalThis.__nodes = async () => [{ id: 1, parent_id: null, title: 'Optics', position: 0 }, { id: 2, parent_id: 1, title: 'Lenses', position: 0 }];
    await client.redrawFinishedRuns(7);
    globalThis.__nodes = null;
    check('its finished screen draws the course as it is now', runOf(key).tree.map(n => n.title).join() === 'Optics', runOf(key).tree.map(n => n.title).join());
    client.continueCreationForProject(7, 'Waves course', '#3366cc', true);
    check('a change pressed for in a form leaves that form in front', client.useCreationRuns.getState().viewing === null);
    client.useCreationRuns.setState({ runs: {}, order: [], viewing: null });
}

section('a run that was stopped keeps the topics it never started pending');
{
    const run = await play([...written, { phase: 'cancelled', runId: 'r1' }]);
    check('the run ends cancelled', run?.status === 'cancelled', run?.status);
    check('the topic it stopped on reads as stopped', statusOf(run.tree, 'Waves basics') === 'cancelled', statusOf(run.tree, 'Waves basics'));
    check('the detail it had written stays written', statusOf(run.tree, 'Wavelength') === 'created', statusOf(run.tree, 'Wavelength'));
    check('details it never started stay pending, not stopped',
        statusOf(run.tree, 'Frequency') === 'pending' && statusOf(run.tree, 'Amplitude') === 'pending',
        `${statusOf(run.tree, 'Frequency')}, ${statusOf(run.tree, 'Amplitude')}`);
    check('a phase it never reached stays pending', statusOf(run.tree, 'Optics') === 'pending', statusOf(run.tree, 'Optics'));
    check('the screen can find the topic it stopped on', client.stoppedLeaf?.(run.tree)?.title === 'Waves basics',
        String(client.stoppedLeaf?.(run.tree)?.title));
}

section('the topic whose links are looked for is the one in hand');
{
    const hunt = { phase: 'finding_resources', categoryIndex: 0, elementIndex: 0, subElementIndex: 1 };
    const run = await play([...written, hunt]);
    check('stopped there, that topic carries it and the next is pending', client.stoppedLeaf(run.tree)?.title === 'Frequency' && statusOf(run.tree, 'Amplitude') === 'pending', JSON.stringify(allNodes(run.tree).map(n => [n.title, n.status])));
    const twice = client.markSubElementGenerating(run.tree, 0, 0, 0);
    check('a written topic is not taken back', statusOf(twice, 'Wavelength') === 'created');
}

section('a continued run looking for the links of a written topic says where it is');
for (const [as, settled] of [['cancelled', client.markStoppedAsCancelled], ['error', client.markStoppedAsFailed]]) {
    const rows = [
        { id: 1, parent_id: null, title: 'Waves' }, { id: 2, parent_id: 1, title: 'Waves basics' }, { id: 3, parent_id: 2, title: 'Wavelength' }, { id: 4, parent_id: 2, title: 'Frequency' },
        { id: 5, parent_id: null, title: 'Optics' }, { id: 6, parent_id: 5, title: 'Lenses' },
    ];
    const hunt = client.markSubElementGenerating(client.resumeTreeFromDB(rows), 0, 0, 1);
    const shown = (tree) => allNodes(tree).map(n => [n.title, n.status]);
    check(`${as}: its phase and section are in work, the topic stays written`,
        statusOf(hunt, 'Waves') === 'generating' && statusOf(hunt, 'Waves basics') === 'generating' && statusOf(hunt, 'Frequency') === 'created', JSON.stringify(shown(hunt)));
    const reloaded = client.stoppedTreeFromDB(rows, { currentCategoryIndex: 0, currentElementIndex: 0, currentSubElementIndex: 1 }, as);
    check(`${as}: stopped there, it says the same as after a reload`,
        JSON.stringify(shown(settled(hunt))) === JSON.stringify(shown(reloaded)) && client.stoppedLeaf(settled(hunt))?.title === 'Waves basics', JSON.stringify([shown(settled(hunt)), shown(reloaded)]));
    const found = client.markSubElementDone(hunt, 0, 0, 1, 2);
    check(`${as}: with the links found, the phase is written again`, statusOf(found, 'Waves') === 'created' && statusOf(found, 'Waves basics') === 'created');
}

section('a run that failed opens the outline on the topic it failed on');
{
    const run = await play([...written, { phase: 'error', runId: 'r1', error: 'The model stopped answering' }]);
    check('the run ends failed', run?.status === 'error', run?.status);
    check('nothing is being written any more, so the active-topic search finds nothing', client.activeLeaf(run.tree) === null);
    check('the stopped-topic search finds the topic it failed on', client.stoppedLeaf?.(run.tree)?.title === 'Waves basics',
        String(client.stoppedLeaf?.(run.tree)?.title));
    check('topics it never started stay pending', statusOf(run.tree, 'Frequency') === 'pending' && statusOf(run.tree, 'Optics') === 'pending');
    check('the outline opens on that topic once the run is over', client.openingLeaf?.(run.tree, false)?.title === 'Waves basics',
        String(client.openingLeaf?.(run.tree, false)?.title));
    check('and on nothing while the run is still live and no topic is being written', client.openingLeaf?.(run.tree, true) === null);
}

section('a failed run keeps the key its error line was filled from');
{
    const key = 'Model "{{model}}" is not installed. Available: {{available}}';
    const params = { model: 'llama3', available: 'qwen3' };
    const run = await play([...written, { phase: 'error', runId: 'r1', error: 'Model "llama3" is not installed. Available: qwen3', errorKey: key, errorParams: params }]);
    check('the run ends failed with the English line', run?.status === 'error' && run?.error === 'Model "llama3" is not installed. Available: qwen3', run?.error);
    check('…and keeps the key and its values beside it, for the screen to say in its language',
        run?.errorKey === key && JSON.stringify(run?.errorParams) === JSON.stringify(params), JSON.stringify({ errorKey: run?.errorKey, errorParams: run?.errorParams }));
    const plain = await play([...written, { phase: 'error', runId: 'r1', error: 'The model stopped answering' }]);
    check('a line with no key keeps none (no key left over from an earlier run)', plain?.errorKey === null && plain?.errorParams === null,
        JSON.stringify({ errorKey: plain?.errorKey, errorParams: plain?.errorParams }));
    const view = read('src/components/creation/CreationProgress.tsx');
    check('the run screen draws the line through storedError, never run.error raw', /storedError\(run\)/.test(view) && !/\{run\.error\}/.test(view));
}

section('a failed first status request is asked again');
{
    let calls = 0;
    globalThis.__status = async () => {
        calls++;
        if (calls === 1) throw new Error('connect ECONNREFUSED');
        return { generations: [{ runId: 'srv1', name: 'Waves', outcome: 'running', phase: 'thinking', startedAt: Date.now(), thinkingVersion: 0 }] };
    };
    await client.reattachCreationRuns();
    check('the first request failed and found nothing yet', calls === 1 && !Object.values(client.useCreationRuns.getState().runs).some(r => r.runId === 'srv1'));
    for (let i = 0; i < 500 && calls < 2; i++) await new Promise(r => setTimeout(r, 10));
    for (let i = 0; i < 100 && !Object.values(client.useCreationRuns.getState().runs).some(r => r.runId === 'srv1'); i++) await new Promise(r => setTimeout(r, 10));
    check('it asks again, and the run the server is writing gets its screen',
        calls === 2 && Object.values(client.useCreationRuns.getState().runs).some(r => r.runId === 'srv1'), `${calls} call(s)`);
    await client.reattachCreationRuns();
    check('once it has answered it does not ask again', calls === 2, `${calls} call(s)`);
}

// Reattaching happens once per page: each case below loads the store afresh.
const freshClient = async (tag) => import(`${pathToFileURL(bundle).href}?${tag}`);
// One fixed instant for the saved logs and the snapshots: nothing below reads the clock.
const PINNED = 1_763_700_000_000;

section('a page reloaded mid-fallback keeps no success for the short write it gave up');
{
    // Saved before the reload: the size said short, the short write was
    // spinning. The server has since fallen back to phases and finished.
    globalThis.__saved = { srv2: { savedAt: PINNED, log: [
        { id: 'size', message: 'A short course', status: 'success' },
        { id: 'short-topics', message: 'Writing the topics', status: 'running' },
    ] } };
    globalThis.__status = async () => ({ generations: [{
        runId: 'srv2', name: 'Index funds', outcome: 'complete', phase: 'complete', shape: 'phased', shapeBy: 'fallback',
        startedAt: PINNED, thinkingVersion: 0,
    }] });
    const c2 = await freshClient('fallback');
    await c2.reattachCreationRuns();
    const run = c2.useCreationRuns.getState().runs.srv2;
    const row = (id) => run?.log.find(e => e.id === id);
    check('the short write it gave up says what happens instead, and no longer spins', row('short-topics')?.status === 'success' && row('short-topics').message === 'Writing it in phases instead', JSON.stringify(row('short-topics')));
    check('the size row says what the run became', !!row('size') && row('size').message !== 'A short course', JSON.stringify(row('size')));
    globalThis.__saved = null;
}

section('a reattached short course whose tree read fails asks for it again');
{
    let reads = 0;
    globalThis.__nodes = async () => {
        reads++;
        if (reads === 1) throw new Error('Failed to fetch');
        return [{ id: 1, parent_id: null, title: 'Why fees matter', is_note: 0 }, { id: 2, parent_id: null, title: 'Rebalancing', is_note: 0 }];
    };
    // Closed while the topics were being written; they were written meanwhile.
    globalThis.__saved = { srv3: { savedAt: PINNED, log: [
        { id: 'size', message: 'A short course', status: 'success' },
        { id: 'short-topics', message: 'Writing the topics', status: 'running' },
    ] } };
    globalThis.__status = async () => ({ generations: [{
        runId: 'srv3', name: 'Index funds', projectId: 9, outcome: 'complete', phase: 'complete', shape: 'short', shapeBy: 'model',
        topicsWritten: 2, startedAt: PINNED, thinkingVersion: 0,
    }] });
    const c3 = await freshClient('tree');
    await c3.reattachCreationRuns();
    const treeOf = () => c3.useCreationRuns.getState().runs.srv3?.tree ?? [];
    for (let i = 0; i < 400 && treeOf().length === 0; i++) await new Promise(r => setTimeout(r, 10));
    check('the settled run gets its topics after a failed read', treeOf().length === 2 && reads === 2, `${reads} read(s), ${treeOf().length} row(s)`);
    check('it keeps how many topics the write made', c3.useCreationRuns.getState().runs.srv3?.topicsWritten === 2);
    const written = c3.useCreationRuns.getState().runs.srv3?.log.find(e => e.id === 'short-topics');
    check('its "Writing the topics" step says what was written, not a bare tick', written?.status === 'success' && written.message === '2 topics written', JSON.stringify(written));
    globalThis.__nodes = null;
    globalThis.__saved = null;
}

section('a run met after a reload keeps what is written, while the model thinks and after it ends');
{
    // Two phases of two sections of two topics; the build stands at the second
    // section of the first phase, its first topic being written.
    let id = 0;
    const rows = [];
    const add = (parent_id, title) => { rows.push({ id: ++id, parent_id, title, is_note: 0 }); return id; };
    for (const p of ['A', 'B']) {
        const phase = add(null, p);
        for (const s of ['1', '2']) {
            const section = add(phase, p + s);
            if (p === 'A') for (const x of ['a', 'b']) add(section, p + s + x);
        }
    }
    globalThis.__nodes = async () => rows;
    const front = { currentCategoryIndex: 0, currentElementIndex: 1, currentSubElementIndex: 0 };
    const read = async (tag, over) => {
        globalThis.__saved = { [tag]: { savedAt: PINNED, log: [] } };
        globalThis.__status = async () => ({ generations: [{ runId: tag, name: 'Tides', projectId: 9, shape: 'phased', startedAt: PINNED, thinkingVersion: 0, ...front, ...over }] });
        const c = await freshClient(tag);
        await c.reattachCreationRuns();
        const run = () => c.useCreationRuns.getState().runs[tag];
        for (let i = 0; i < 400 && !run()?.tree.length; i++) await new Promise(r => setTimeout(r, 5));
        const m = c.foldScene(null, run(), 0, 'return');
        return { run: run(), done: m.done, states: c.phaseStands(m).map(p => p.state), at: c.stoppedLeaf(run().tree)?.title ?? null };
    };
    const live = await read('mid', { outcome: 'running', phase: 'finding_resources', leftOut: ['Sound'] });
    check('it names the parts left out', live.run.leftOut?.[0] === 'Sound', JSON.stringify(live.run.leftOut));
    const thinks = await read('thinks', { outcome: 'running', phase: 'thinking' });
    check('a model that thinks between two topics un-writes none of them', live.done === 2 && thinks.done === 2, JSON.stringify([live.done, thinks.done]));
    // The front topic is in the database: what is saved counts as written.
    for (const outcome of ['error', 'cancelled']) {
        const ended = await read(`ended-${outcome}`, { outcome, phase: outcome, error: outcome === 'error' ? 'It broke' : undefined });
        check(`${outcome}: the topics in the database stay written`, ended.done === 4 && ended.run.status === outcome, JSON.stringify([ended.done, ended.run.status]));
        // It stopped while links were looked for: that phase is whole, the next has no topics.
        check(`${outcome}: ...and the place it stopped in is still named, not the first unfinished one`, ended.at === 'A2' && ended.states.join() === 'stopped,none', JSON.stringify([ended.at, ended.states]));
        const planning = await read(`plan-${outcome}`, { outcome, phase: outcome, currentCategoryIndex: 1, currentElementIndex: 1, currentSubElementIndex: null });
        check(`${outcome}: the place it stopped in carries the mark`, planning.at === 'B2' && planning.states.join() === 'done,stopped', JSON.stringify([planning.at, planning.states]));
    }
    const resumes = await read('resumes', { outcome: 'running', phase: 'resuming', currentCategoryIndex: null, currentElementIndex: null, currentSubElementIndex: null });
    check('a continued run that has not begun to write shows what it carries on from', resumes.done === 4, String(resumes.done));
    // Carried on: the first phase lacks a section's topics, the ones after it
    // were written by the attempt before.
    const gap = rows.filter(r => !/^A2./.test(r.title));
    for (const s of ['1', '2']) gap.push({ id: ++id, parent_id: rows.find(r => r.title === `B${s}`).id, title: `B${s}a`, is_note: 0 });
    globalThis.__nodes = async () => gap;
    const carried = await read('carried', { outcome: 'running', phase: 'generating_sub_elements', currentCategoryIndex: 0, currentElementIndex: 1, currentSubElementIndex: null });
    check('...and one that fills a gap in an early phase keeps the later phases', carried.done === 4 && carried.states.join() === 'some,done', JSON.stringify([carried.done, carried.states]));
    // Its sections are saved and none has topics yet.
    globalThis.__nodes = async () => rows;
    const planned = await read('planned', { outcome: 'running', phase: 'generating_sub_elements', currentCategoryIndex: 1, currentElementIndex: null, currentSubElementIndex: null });
    check('a phase whose sections are still without topics shows none of them as done', planned.run.tree[1].children.every(s => s.status === 'pending'), JSON.stringify(planned.run.tree[1].children.map(s => s.status)));
    globalThis.__nodes = null;
    globalThis.__saved = null;
}

section("Start Studying is offered once the course's first lesson is written");
{
    // The foot the screen draws for a run, given whether the topic the course's
    // Study opens on has a written lesson (GET /api/feed/projects/:id/first-lesson).
    // Expected feet are written out per state, not derived from the run helpers.
    const run = (status, projectId) => ({ status, projectId, inputKnown: true });
    const cases = [
        ['live, the first lesson not written yet', run('live', 7), false, 'live'],
        ['live, the first lesson written', run('live', 7), true, 'live-study'],
        ['picked up after a reload, written', run('reattached', 7), true, 'live-study'],
        ['continued, before its stream answered, written', run('starting', 7), true, 'live-study'],
        ['still planning, no course yet', run('starting', null), true, 'live'],
        ['finished, written', run('complete', 7), true, 'finished-study'],
        ['finished, not written', run('complete', 7), false, 'finished'],
        ['finished with no course to open', run('complete', null), true, 'close'],
        ['stopped with a course, written: carrying on comes first', run('cancelled', 7), true, 'continue'],
        ['stopped with a course, not written', run('cancelled', 7), false, 'continue'],
        ['failed with a course, written', run('error', 7), true, 'continue'],
        ['failed before it made a course', run('error', null), false, 'setup'],
        ['stopped before it made a course', run('cancelled', null), false, 'close'],
    ];
    for (const [label, r, written, want] of cases) {
        const got = client.runFoot?.(r, written);
        check(`${label}: ${want}`, got === want, String(got));
    }
    // When the screen asks at all: only where a foot could offer Study.
    const asks = [
        ['live with a course', run('live', 7), true],
        ['picked up after a reload', run('reattached', 7), true],
        ['finished', run('complete', 7), true],
        ['still planning, no course yet', run('starting', null), false],
        ['stopped with a course', run('cancelled', 7), false],
        ['failed with a course', run('error', 7), false],
        ['no run on screen', undefined, false],
    ];
    for (const [label, r, want] of asks) {
        const got = client.footOffersStudy?.(r);
        check(`asks whether the lesson is written: ${label}: ${want}`, got === want, String(got));
    }
}

section('the picture shows the run the page counts: one tree, one moment');
{
    // A run as the store holds it, built by hand: two phases, the first with
    // two sections of two topics. `done` = how many topics are written.
    const node = (key, title, depth, status, children = []) => ({ key, title, description: '', depth, status, resourceCount: 0, children });
    const TOPICS = ['Beat', 'Tempo', 'Pitch', 'Scale'];
    const course = (done, front = 'generating') => {
        const topic = (n) => node(`cat-0-el-${n >> 1}-se-${n & 1}`, TOPICS[n], 2, n < done ? 'created' : 'pending');
        const part = (i) => node(`cat-0-el-${i}`, `Part ${i}`, 1, done >= 2 * i + 2 ? 'created' : done >= 2 * i ? front : 'pending', [topic(2 * i), topic(2 * i + 1)]);
        return [node('cat-0', 'Rhythm', 0, done >= 4 ? 'created' : front, [part(0), part(1)]), node('cat-1', 'Melody', 0, 'pending')];
    };
    const about = (n, exact, topicsDone) => ({ topicsAbout: { n, exact }, topicsDone });
    const run = (o) => ({ key: 'k', name: 'Music', status: 'live', shape: 'phased', projectId: 7, attempt: 0, startedAt: 1000, tree: [], track: null, ...o });
    const topicsOf = (s) => s.tree.flatMap(p => p.sections.flatMap(x => x.topics));
    const fold = client.foldScene ?? (() => ({ tree: [], total: null, done: -1 })), at = client.sceneAt ?? (() => ({ tree: [] }));

    let m = fold(null, run({}), 0);
    check('before the plan there is nothing to show and no count', m.tree.length === 0 && m.total === null && m.done === 0);
    m = fold(m, run({ tree: course(0), track: about(18, false, 0) }), 40);
    check('what the plan brings is not written yet', topicsOf(m).length === 4 && topicsOf(m).every(x => x.doneAt === null));
    check('the first unwritten topic is the one in work', m.active?.title === 'Beat', String(m.active?.title));
    m = fold(m, run({ tree: course(1), track: about(18, false, 1) }), 60);
    m = fold(m, run({ tree: course(2), track: about(18, false, 2) }), 85);
    const [beat, tempo, pitch] = topicsOf(m);
    check('a written topic keeps its own moment when the next one is written', beat.doneAt === 60 && tempo.doneAt === 85 && pitch.doneAt === null,
        JSON.stringify([beat, tempo].map(x => x?.doneAt)));
    check('the work has moved to the next section', m.active?.title === 'Pitch' && m.active.n === 2, String(m.active?.title));

    // The reported number and the drawn tree come at different moments after a
    // reload: the count has to be the tree's own.
    const early = fold(null, run({ status: 'reattached', tree: course(1), track: about(18, false, 3) }), 0, 'return');
    check('the count is the topics the picture shows, not a number that came earlier', early.done === 1 && early.done === topicsOf(early).filter(x => x.doneAt !== null).length, String(early.done));
    check('the total is what the run expects, and never less than what is there',
        early.total?.n === 18 && early.total.exact === false && fold(null, run({ tree: course(1), track: about(3, true, 1) }), 0, 'return').total?.n === 4);
    check('what was there when the screen opened does not arrive again', topicsOf(early)[0].doneAt < -900);
    let late = fold(null, run({ status: 'reattached', phase: 'resources_saved', outlineRead: false }), 0, 'return');
    late = fold(late, run({ status: 'reattached', tree: course(2) }), 1.2);
    check('...nor when its outline is read a moment after', late.done === 2 && topicsOf(late).slice(0, 2).every(x => x.doneAt < -900));
    late = fold(late, run({ status: 'reattached', tree: course(3) }), 9);
    check('...but a topic written after that does', topicsOf(late)[2].doneAt === 9 && late.done === 3);
    const met = (o) => run({ status: 'reattached', ...o });
    let slow = fold(null, met({ outlineRead: false }), 0, 'return');
    slow = fold(fold(slow, met({ outlineRead: false }), 6), met({ outlineRead: true, tree: course(2) }), 8);
    check('...however long that first read took', slow.done === 2 && topicsOf(slow).slice(0, 2).every(x => x.doneAt < -900), JSON.stringify(topicsOf(slow).map(x => x.doneAt)));
    slow = fold(fold(null, met({ outlineRead: false }), 0, 'return'), met({ outlineRead: true }), 1);
    check('...while a plan made after a read that found nothing arrives', topicsOf(fold(slow, met({ outlineRead: true, tree: course(1) }), 2))[0].doneAt === 2);

    // A reload looks for the links of topics that were written before it.
    const whole = fold(null, run({ tree: course(4) }), 0, 'return');
    const links = course(4);
    links[0].children[1].children.forEach((x, i) => { x.status = i ? 'pending' : 'generating'; });
    const linking = fold(whole, met({ tree: links }), 5);
    check('a topic once written stays written while its links are looked for', linking.done === 4 && topicsOf(linking).every(x => x.doneAt < -900), String(linking.done));

    // Stopped inside a topic, then carried on.
    const stopped = fold(m, run({ status: 'cancelled', tree: course(2, 'cancelled') }), 100);
    check('a stop keeps the topic it stopped in', stopped.end === 'cancelled' && stopped.active?.title === 'Pitch' && stopped.done === 2);
    const on = fold(stopped, run({ status: 'starting', attempt: 1, tree: course(2, 'pending') }), 140);
    check('carried on, nothing that stood there rises again', on.end === null && topicsOf(on)[0].doneAt === 60);
    check('a failure is told from a stop', fold(m, run({ status: 'error', tree: course(2, 'error') }), 100).end === 'error');
    let fresh = fold(null, run({ status: 'error', projectId: null }), 0, 'return');
    fresh = fold(fresh, run({ projectId: null, startedAt: 9000 }), 20);
    fresh = fold(fresh, run({ tree: course(1) }), 60);
    check('tried again from nothing, its plan arrives like a first one', fresh.end === null && topicsOf(fresh)[0].doneAt === 60, String(topicsOf(fresh)[0]?.doneAt));

    // The end.
    let end = fold(m, run({ tree: course(3) }), 100);
    end = fold(end, run({ status: 'complete', tree: course(4) }), 120);
    check('the page says ready once the last topic has landed, not before', at(end, 120.1).said === false && at(end, 121).said === true && end.active === null && end.done === 4);
    const part = (key, title, topics) => node(key, title, 1, 'created', topics.map((x, i) => node(`${key}-se-${i}`, x, 2, 'created')));
    const gap = (status) => run({ status, tree: [node('cat-0', 'Rhythm', 0, 'created', [part('a', 'Empty', []), part('b', 'Full', ['Beat', 'Tempo'])])] });
    const closed = fold(fold(null, gap('live'), 10, 'create'), gap('complete'), 50);
    check('a part without topics goes at the end, and what stands after it does not rise again', closed.tree[0].sections.length === 1 && topicsOf(closed).every(x => x.doneAt < 50), JSON.stringify(topicsOf(closed).map(x => x.doneAt)));
    const away = fold(null, run({ status: 'complete', tree: course(4) }), 0, 'return');
    check('a course finished while away opens finished', at(away, 0).said === true && topicsOf(away).every(x => x.doneAt < -900));

    // A short course has one level of topics and no phases.
    const flat = (status) => ['Starter', 'Dough', 'Baking'].map((title, i) => node(`cat-${i}`, title, 1, status));
    const short = fold(fold(null, run({ shape: 'short', name: 'Sourdough' }), 0, 'create'), run({ shape: 'short', name: 'Sourdough', status: 'complete', tree: flat('created') }), 41);
    check('a short course is one phase with all its topics, and no phase name', short.tree.length === 1 && short.tree[0].plain === true && topicsOf(short).length === 3 && short.done === 3);
    check('...and its topics land before the page says ready', topicsOf(short).every(x => x.doneAt === 41) && at(short, 42).said === false && at(short, 43).said === true);
    check('the phases of a full course have names', m.tree.every(p => p.plain === false));

    // The same phases in words, beside the picture and in its place.
    const said = (memory) => (client.phaseStands?.(memory) ?? []).map(p => `${p.title}: ${p.state} ${p.n}/${p.of}${p.current ? ' *' : ''}`).join(', ');
    const leftOut = (at) => [
        node('cat-0', 'Rhythm', 0, at, [node('cat-0-el-0', 'Pulse', 1, at)]),
        node('cat-1', 'Melody', 0, at, [node('cat-1-el-0', 'Steps', 1, at, [node('a', 'Up', 2, 'created'), node('b', 'Down', 2, at)])]),
    ];
    const states = [
        ['planned, no topic there yet', fold(null, run({ tree: [node('cat-0', 'Rhythm', 0, 'generating'), node('cat-1', 'Melody', 0, 'pending')] }), 0), 'Rhythm: planning 0/0 *, Melody: none 0/0'],
        ['its first topic in work', fold(null, run({ tree: course(0) }), 0), 'Rhythm: writing 0/4 *, Melody: none 0/0'],
        ['some of them written', m, 'Rhythm: some 2/4 *, Melody: none 0/0'],
        ['one phase whole, the next in work', fold(null, run({ tree: course(4) }), 0), 'Rhythm: done 4/4, Melody: planning 0/0 *'],
        ['stopped inside a phase', stopped, 'Rhythm: stopped 2/4 *, Melody: none 0/0'],
        ['finished', fold(null, run({ status: 'complete', tree: course(4).slice(0, 1) }), 0), 'Rhythm: done 4/4'],
        ['a phase left without topics, the next in work', fold(null, run({ tree: leftOut('generating') }), 0), 'Rhythm: none 0/0, Melody: some 1/2 *'],
        ['...and stopped there', fold(null, run({ status: 'cancelled', tree: leftOut('cancelled') }), 0), 'Rhythm: none 0/0, Melody: stopped 1/2 *'],
    ];
    for (const [label, memory, want] of states) check(`the list of phases, ${label}: ${want}`, said(memory) === want, said(memory));
}

if (!HEAD) {
    // The real screen in jsdom, on a clock the cases move. The globe is a stand-in
    // that draws nothing and reports as many landed topics as a case says.
    const { JSDOM } = require('jsdom');
    const { window } = new JSDOM('<!doctype html><body><div id="root"></div><button id="opener">Dock</button></body>', { pretendToBeVisual: true, url: 'http://localhost/' });
    const doc = window.document;
    let clock = 1000;
    let waiting = [];
    let id = 0;
    const later = (fn, ms, frame) => { waiting.push({ id: ++id, at: clock + ms, fn, frame }); return id; };
    const drop = (i) => { waiting = waiting.filter(w => w.id !== i); };
    Object.defineProperty(performance, 'now', { value: () => clock, configurable: true });
    window.setTimeout = (fn, ms = 0) => later(fn, ms, false);
    window.clearTimeout = drop;
    const globals = {
        window, document: doc, navigator: window.navigator, localStorage: window.localStorage, HTMLElement: window.HTMLElement, Element: window.Element, Node: window.Node,
        MutationObserver: window.MutationObserver, getComputedStyle: window.getComputedStyle.bind(window),
        requestAnimationFrame: (fn) => later(fn, 16, true), cancelAnimationFrame: drop, IS_REACT_ACT_ENVIRONMENT: true,
        ResizeObserver: class { observe() { } disconnect() { } unobserve() { } },
    };
    for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    // Without one React listens for the webkit name of an animation's end.
    window.AnimationEvent = class extends window.Event { };
    window.requestAnimationFrame = globals.requestAnimationFrame;
    window.cancelAnimationFrame = drop;
    window.matchMedia = () => ({ matches: false, addEventListener() { }, removeEventListener() { } });
    Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => globalThis.__width });
    Object.defineProperty(window.HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 800 });
    // The words stand at the bottom: whatever is measured starts at `top`.
    window.Element.prototype.getBoundingClientRect = () => ({ left: 0, top: globalThis.__top, right: 0, bottom: 0, width: 0, height: 0 });
    /** How tall the block of words is. */
    Object.defineProperty(window.HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => globalThis.__block ?? 0 });
    window.Element.prototype.scrollIntoView = () => { };

    const mountStubs = {
        'react-i18next': `const t = ${"(s, o) => s.replace(/\\{\\{(\\w+)\\}\\}/g, (_, n) => (o && o[n] != null ? String(o[n]) : ''))"}; export const useTranslation = () => ({ t, i18n: { language: 'en' } });`,
        store: `const s = { theme: 'light', pageTint: null, projects: [], aiTasks: [], a11y: {}, openProject: async (id) => { globalThis.__opened.push(id); }, studyProject() {}, showConfirm: async (ask) => { globalThis.__asked = ask; return false; }, loadProjects() {}, addToast(kind, text) { globalThis.__toasts.push(text); } };
            export const useStore = (sel) => sel(s); useStore.getState = () => s; globalThis.__store = s; export const refreshCourse = async () => {}; export const isDarkTheme = () => false; export const themeKeyOf = () => 'light'; export const DEFAULT_THEME_TINT = '#fff';`,
        i18n: stubs.i18n + "export const currentLocale = () => 'en';",
        api: 'export const api = { getFirstLesson: async () => ({ written: await globalThis.__lesson }), dismissTask: async (id) => { (globalThis.__dismissed ??= []).push(id); }, getEmbeddingStatus: async (opts = {}) => ({ config: { enabled: globalThis.__maps, vecAvailable: true }, refused: globalThis.__refused, probe: opts.probe === false ? null : await (globalThis.__probes++, globalThis.__probe ?? { ok: true }) }) }; export const newAttemptId = () => "a"; export const withModel = (start) => { start(); };',
        // The globe draws on a canvas jsdom does not have: here it says back what a case tells it to, once a frame.
        CreationGlobe: `import { useEffect } from 'react';
            const g = globalThis;
            export default function CreationGlobe(p) {
                g.__globe = p;
                useEffect(() => { g.__scene.laid++; g.__scene.look = p.look(); if (!g.__scene.look) p.onNoRoom(); }, [p.envKey, p.width]);
                useEffect(() => {
                    let id, told = '', first = true;
                    const tick = () => {
                        id = requestAnimationFrame(tick);
                        if (g.__slow || !g.__scene.look) return;
                        if (first) { first = false; g.__scene.made++; if (!g.__globe.resumed) g.__globe.openedAt.current = performance.now(); }
                        const m = g.__globe.memory.current, t = (performance.now() - g.__globe.openedAt.current) / 1000;
                        const says = { landed: g.__scene.landed, said: m.end === 'complete' && t >= m.readyAt && g.__scene.landed >= m.done, begun: true }, now = [...Object.values(says), g.__bare].join();
                        if (now !== told) { told = now; g.__globe.onFrame(says, !g.__bare); }
                    };
                    id = requestAnimationFrame(tick);
                    return () => { cancelAnimationFrame(id); g.__globe = null; };
                }, []);
                if (g.__breaks) throw new Error('no picture');
                return p2;
            }
            import { createElement } from 'react';
            const p2 = createElement('canvas');`,
        useAppNavigate: 'export const useAppNavigate = () => () => {};',
        useStudyClock: 'export const useStudyClock = () => {};',
    };
    const screenOut = join(scratch, 'screen.cjs');
    await esbuild.build({
        stdin: { contents: "export { default as View } from './src/components/creation/CreationRunView'; export * from './src/components/creation/creationRuns';", resolveDir: root, loader: 'tsx' },
        bundle: true, format: 'cjs', platform: 'node', outfile: screenOut, jsx: 'automatic', packages: 'external', logLevel: 'silent',
        loader: { '.css': 'empty' }, define: { 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true' },
        plugins: [{ name: 'screen-stubs', setup(b) {
            b.onResolve({ filter: /^react-i18next$|^\.\.?\/.*(store|i18n|api|useAppNavigate|useStudyClock|CreationGlobe)$/ }, (a) => ({ path: a.path.split('/').pop(), namespace: 'stub' }));
            b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({ contents: mountStubs[a.path], loader: 'js', resolveDir: root }));
        } }],
    });
    const React = require('react');
    const { createRoot } = require('react-dom/client');
    const screen = require(screenOut);
    const scene = globalThis.__scene = { landed: 0, made: 0, laid: 0 };
    Object.assign(globalThis, { __opened: [], __toasts: [], __maps: true, __refused: false, __globe: null, __bare: false, __probes: 0 });
    const store = globalThis.__store;
    const act = React.act;
    /** Moves the clock, one frame at a time. */
    const elapse = async (ms) => {
        for (const end = clock + ms; clock < end;) {
            clock += 16;
            const due = waiting.filter(w => w.at <= clock);
            waiting = waiting.filter(w => w.at > clock);
            await act(async () => { for (const w of due) w.fn(clock); });
        }
    };
    const base = { runId: 'r', taskId: null, input: {}, color: '#3366cc', messageKey: null, params: null, currentCategory: null, currentElement: null, currentSubElement: null, queuePosition: null, trackAt: Date.now(),
        shapeBy: null, sizeChoice: null, topicsWritten: null, log: [], model: '', summary: '', thinking: '', totalResources: 0, error: null, errorKey: null, errorParams: null, failure: null, finishedAt: null, inputKnown: true };
    const node = (key, title, depth, status, children = []) => ({ key, title, description: '', depth, status, resourceCount: 0, children });
    const TOPICS = ['Beat', 'Tempo', 'Pitch', 'Scale'];
    const course = (done, front = 'generating') => [node('cat-0', 'Rhythm', 0, done === 4 ? 'created' : front, [node('cat-0-el-0', 'Part', 1, done === 4 ? 'created' : front,
        TOPICS.map((title, i) => node(`cat-0-el-0-se-${i}`, title, 2, i < done ? 'created' : i === done && front !== 'generating' ? front : 'pending')))])];
    const track = (n, exact, stage = 'build') => ({ stage, stageTimes: {}, activeMs: 0, at: Date.now(), left: null, phases: 1, phaseIndex: 0, topicsAbout: { n, exact }, topicsDone: 0, share: 0.5, linksOn: true });
    const show = async (run, { maps = true, lesson = false, width = 1000, top = 560, landed = 0 } = {}) => {
        if (screen.useCreationRuns.getState().viewing) { await act(async () => screen.useCreationRuns.setState({ viewing: null })); }
        Object.assign(globalThis, { __maps: maps, __lesson: lesson, __width: width, __top: top });
        Object.assign(scene, { landed, made: 0, laid: 0 });
        await patchRun({ ...base, key: 'k', name: 'Music', status: 'live', phase: 'x', shape: 'phased', projectId: 7, attempt: 0, startedAt: 1, tree: course(2), track: track(6, false), ...run });
        await act(async () => screen.openCreationRun('k', run.covered));
        await elapse(40);
    };
    const patchRun = (run) => act(async () => screen.useCreationRuns.setState(s => ({ runs: { k: { ...s.runs.k, ...run } }, order: ['k'] })));
    const dialog = () => doc.querySelector('[data-creation-screen]');
    const names = () => [...dialog().querySelectorAll('button, a[href]')].map(b => b.getAttribute('aria-label') || b.textContent);
    const button = (name) => [...doc.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || b.textContent) === name);
    const click = (b) => act(async () => b.dispatchEvent(new window.MouseEvent('click', { bubbles: true })));
    const has = (text) => dialog().textContent.includes(text);
    const rows = () => dialog().querySelector('ol[aria-label="Phases"]');
    await act(async () => createRoot(doc.getElementById('root')).render(React.createElement(screen.View)));

    section('every state of the run screen has its way on, and always one to close it');
    const noModel = { status: 'error', projectId: null, tree: [], error: 'No model', failure: { noModel: true } };
    const feet = [
        ['live', {}, false, ['Outline', 'Stop creating', 'Close — creation carries on']],
        ['live, first lesson written', {}, true, ['Outline', 'Stop creating', 'Close — creation carries on', 'Start Studying']],
        ['finished', { status: 'complete', tree: course(4) }, false, ['Outline', 'Close', 'Go to Course']],
        ['finished, first lesson written', { status: 'complete', tree: course(4) }, true, ['Outline', 'Close', 'Start Studying', 'Go to Course']],
        ['stopped with a course', { status: 'cancelled', tree: course(2, 'cancelled') }, true, ['Outline', 'Close', 'Open Partial Course', 'Continue creating']],
        ['stopped before there was one', { status: 'cancelled', projectId: null, tree: [] }, false, ['Outline', 'Close']],
        ['no model', noModel, false, ['Outline', 'Close', 'Back', 'Set up AI']],
        ['no model, after a reload', { ...noModel, inputKnown: false }, false, ['Outline', 'Close', 'Back', 'Set up AI']],
        ['a refused key, nothing made', { status: 'error', projectId: null, tree: [], error: 'x', inputKnown: true, failure: { message: 'x', httpStatus: 401 } }, false, ['Outline', 'Close', 'Try again', 'Open AI settings']],
        ['more material than the model can read', { status: 'error', projectId: null, tree: [], error: 'x', inputKnown: true, failure: { message: 'maximum context length is 8192', httpStatus: 400 } }, false, ['Outline', 'Close', 'Back', 'Open AI settings']],
        ['a refused key, half a course', { status: 'error', tree: course(2, 'cancelled'), error: 'x', failure: { message: 'x', httpStatus: 401 } }, false, ['Outline', 'Close', 'Continue creating', 'Open AI settings']],
        ['no credit left, half a course', { status: 'error', tree: course(2, 'cancelled'), error: 'x', failure: { message: 'Insufficient credits', httpStatus: 402, endpoint: 'https://openrouter.ai/api/v1' } }, false, ['Outline', 'Close', 'Continue creating', 'Add credits']],
    ];
    for (const [label, run, lesson, want] of feet) {
        await show(run, { lesson, landed: 4 });
        const got = names();
        await click(button(want.find(n => n.startsWith('Close'))));
        await elapse(400);
        check(`${label}: ${want.join(', ')}`, got.join() === want.join() && !dialog(), `${got.join(', ')}${dialog() ? ', and it did not close' : ''}`);
    }

    section('leaving to set the AI up loses nothing that was typed');
    const typed = { name: 'Volcanoes', description: 'For my trip', documents: [{ id: 'd1' }] };
    const refused = { status: 'error', projectId: null, tree: [], error: 'x', inputKnown: true, input: typed, taskId: 't9', failure: { message: 'x', httpStatus: 401 } };
    await show(refused);
    await click(button('Open AI settings'));
    await elapse(400);
    const heldTask = { id: 't9', kind: 'create_project', label: 'Volcanoes', projectId: null };
    check('nothing made: the screen closes, and Try again in the task bar still has the course', !dialog() && typeof screen.retryForTask(heldTask) === 'function' && !globalThis.__dismissed?.includes('t9'));
    check('...and the New course form gets the text and the files, once', JSON.stringify(screen.takeDraft()) === JSON.stringify(typed) && screen.takeDraft() === null);
    check('...and from then on the form alone: a second course from the task bar is not on offer', screen.retryForTask(heldTask) === undefined);
    check('...and its failed row leaves the task bar', globalThis.__dismissed?.includes('t9'));
    globalThis.__dismissed = [];
    await show({ ...refused, projectId: 1, tree: course(2, 'cancelled') });
    await click(button('Open AI settings'));
    await elapse(400);
    check('half a course: it is kept as a course, so the form stays empty', !dialog() && screen.takeDraft() === null);
    check('...and its row stays in the task bar, to continue from', !globalThis.__dismissed.length && typeof screen.retryForTask({ ...heldTask, projectId: 1 }) === 'function');

    section('the page counts what the globe shows');
    await show({ tree: course(3) }, { landed: 1 });
    const filled = () => Number(dialog().querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow'));
    check('a topic counts once it has landed, and the bar is as far as the count', has('Topics: 1 of about 6') && !has('Topics: 3') && filled() === 17, `${filled()} ${dialog().textContent}`);
    scene.landed = 3;
    await elapse(40);
    check('...in the frame it lands', has('Topics: 3 of about 6') && filled() === 50, `${filled()} ${dialog().textContent}`);
    await patchRun({ status: 'complete', tree: course(4) });
    await elapse(40);
    const announced = () => dialog().querySelector('p[role="status"]').textContent;
    check('a run that ended is not called ready over a topic still in the air', !announced() && !has('Course fully created!') && !button('Go to Course') && has('Topics: 3 of 4'), dialog().textContent);
    scene.landed = 4;
    await elapse(3000);
    check('...and is once it is down', has('Course fully created!') && !!button('Go to Course'), dialog().textContent);
    check('...and says so to a screen reader', announced() === 'Course fully created!', announced());
    await patchRun({ leftOut: ['Sound', 'Light'] });
    check('...with the parts of the files it leaves out, by name', has('Not in this course: \u2068Sound\u2069\u00a0· \u2068Light\u2069'), dialog().textContent);
    await show({ tree: course(3) }, { lesson: true, landed: 3 });
    await patchRun({ status: 'complete', tree: course(4) });
    await elapse(40);
    check('Start Studying stays while the last topic is still in the air', !!button('Start Studying') && !button('Go to Course'), names().join());
    const study = button('Start Studying');
    const slot = (name) => Number(/row-start-(\d)/.exec(button(name)?.className)?.[1]), placed = study.className;
    study.focus();
    scene.landed = 4;
    await elapse(3000);
    check('...and is the same button, with the focus on it, in its place, when Go to Course comes up under it',
        !!button('Go to Course') && button('Start Studying') === study && doc.activeElement === study && study.className === placed && slot('Go to Course') === 2, names().join());
    let moves = 0;
    /** The lesson writer moves on, and the screen asks again. */
    const lessonNow = async (yes) => {
        globalThis.__lesson = yes;
        globalThis.__store.aiTasks = [{ id: 'w', kind: 'feed', status: 'running', progress: { percent: ++moves } }];
        await patchRun({ leftOut: [] });
        await elapse(400);
    };
    let written;
    await show({ status: 'complete', tree: course(4) }, { lesson: new Promise(r => { written = r; }), landed: 4 });
    const early = !!button('Go to Course');
    await elapse(2000);
    const alone = names().join(), toCourse = button('Go to Course'), waited = slot('Go to Course');
    toCourse?.focus();
    written(true);
    await elapse(400);
    check('...and so is Go to Course, when no answer came and it was there first', !early && !alone.includes("Start Studying") && !!button('Start Studying') && doc.activeElement === toCourse && button('Go to Course') === toCourse && waited === slot('Go to Course') && slot('Start Studying') === 1, `${alone} / ${names().join()}`);
    await lessonNow(false);
    const without = [!!button('Start Studying'), slot('Go to Course')].join();
    await lessonNow(true);
    check('...and a lesson taken back and written again moves neither', without === 'false,2' && slot('Go to Course') === 2 && slot('Start Studying') === 1, without);

    await show({ status: 'complete', tree: course(4) }, { lesson: new Promise(r => { written = r; }), landed: 4 });
    await elapse(2000);
    const lower = button('Go to Course'), look = lower?.className;
    written(false);
    await elapse(400);
    check('...and a no that comes late does not lift it', !!lower && button('Go to Course') === lower && lower.className === look, `${look} / ${button('Go to Course')?.className}`);

    await show({ status: 'complete', tree: course(4) }, { lesson: false, landed: 4 });
    const onTop = slot('Go to Course');
    await lessonNow(true);
    check('...and a lesson written after the end comes under Go to Course, which stays', onTop === 1 && slot('Go to Course') === 1 && slot('Start Studying') === 2, `${onTop} ${slot('Go to Course')} ${slot('Start Studying')}`);
    globalThis.__store.aiTasks = [];
    const note = () => [...dialog().querySelectorAll('p')].filter(p => /carries on/.test(p.textContent) && !p.getAttribute('aria-hidden')).map(p => p.textContent).join('|');
    await show({ tree: course(2) });
    const before = note();
    await show({ tree: course(2) }, { lesson: true });
    check('the note says that studying can start once it can', !!before && !/start/.test(before) && /^[^|]*start[^|]*$/.test(note()), `${before} / ${note()}`);

    globalThis.__slow = true;
    await show({ status: 'complete', tree: course(4) });
    await elapse(600);
    check('a finished course whose picture is still being made reads as finished', has('4 topics written') && !!button('Go to Course'), dialog().textContent);
    await show({ tree: course(2) });
    await elapse(3000);
    await patchRun({ tree: course(3) });
    globalThis.__slow = false;
    await elapse(40);
    const memory = globalThis.__globe.memory.current, seconds = (clock - globalThis.__globe.openedAt.current) / 1000;
    const stamps = memory.tree[0].sections[0].topics.map(x => x.doneAt).filter(x => x !== null);
    check('...and a topic written meanwhile is in the first picture, not seconds ahead of it', stamps.length === 3 && stamps.every(x => x <= seconds), JSON.stringify([stamps, seconds]));

    section('where no picture can be drawn, the phases stand as a list');
    const listed = () => !!rows() && !rows().classList.contains('sr-only') && !dialog().querySelector('canvas');
    const toasts = () => globalThis.__toasts.splice(0).join();
    await show({ tree: course(3) }, { maps: false });
    check('no places for topics: the list, the count of the run itself, and no word about a globe nobody saw', listed() && has('Topics: 3 of about 6') && !toasts(), dialog().textContent);
    const askedModel = globalThis.__probes;
    await show({ tree: course(3), projectId: 11 }, { maps: false });
    check('...and with embeddings switched off the model behind them is not called', listed() && globalThis.__probes === askedModel, `${globalThis.__probes - askedModel} call(s)`);
    // The planet can stand with nothing of the course on it, before the model has failed to answer.
    globalThis.__bare = true;
    const bare = [];
    for (const projectId of [null, 9]) {
        let answer; globalThis.__probe = null;
        await show({ tree: course(3), projectId: 10 });
        globalThis.__probe = new Promise(r => { answer = r; });
        await show({ tree: course(3), projectId });
        const stood = !listed();
        await act(async () => answer({ ok: false }));
        await elapse(400);
        bare.push(stood && listed() && !toasts());
    }
    Object.assign(globalThis, { __bare: false, __probe: null });
    await show({ tree: course(3), projectId: 10 });
    check('a planet with no place of the course on it gives way to the list when the model does not answer', bare.join() === 'true,true', bare.join());
    globalThis.__refused = true;
    await show({ tree: course(3) });
    check('...and so for a connection that offers none', listed() && !toasts());
    globalThis.__refused = false;
    globalThis.__probe = { ok: false };
    await show({ tree: course(3), projectId: 8 });
    check('...and for a model that does not answer', listed() && !toasts());
    await show({ tree: course(3) }, { landed: 3 });
    check('...but a course that stood on the globe keeps it when the model fails to answer once', !listed() && !toasts());
    globalThis.__probe = null;
    await show({ tree: course(3) }, { landed: 2 });
    button('Outline').focus();
    await act(async () => globalThis.__globe.onNone());
    await elapse(400);
    check('a globe that goes while it is watched leaves the list and a word about it, and nothing that was counted is taken back', listed() && has('Topics: 3 of about 6') && toasts() === 'The globe cannot be drawn right now.', dialog().textContent);
    check('...with the keyboard where it was', doc.activeElement === button('Outline'));
    globalThis.__slow = true;
    await show({ tree: course(3) });
    await act(async () => globalThis.__globe.onNone());
    await elapse(40);
    check('one that never came is not missed', listed() && !toasts());
    globalThis.__slow = false;
    await show({ tree: course(3) }, { width: 260 });
    check('too narrow for names on the land: the list', !rows()?.classList.contains('sr-only') && has('Topics: 3 of about 6'));
    await show({ tree: course(3) }, { landed: 3 });
    check('with the picture the list is there for a screen reader', rows()?.classList.contains('sr-only') && !!dialog().querySelector('canvas'));
    await show({ tree: course(3) }, { top: 60 });
    check('no room for a picture over the words: the list', !rows()?.classList.contains('sr-only') && !dialog().querySelector('canvas'));
    scene.landed = 3;
    Object.assign(globalThis, { __width: 1100, __top: 560 });
    await act(async () => window.dispatchEvent(new window.Event('resize')));
    await elapse(200);
    check('...and the picture once the window has it, with the page up all the while', rows()?.classList.contains('sr-only') && !!dialog().querySelector('canvas')
        && has('Topics: 3 of about 6') && !dialog().querySelector('.opacity-0:not([aria-hidden])'), dialog().innerHTML.slice(0, 600));
    await show({ tree: course(3) }, { landed: 3 });
    const laidAt = scene.laid;
    for (const tall of [80, 0, 80, 0]) {
        globalThis.__block = tall;
        await patchRun({ totalResources: tall });
        await elapse(500);
    }
    check('a line that wraps now and then has the planet laid out again once, not each time', scene.laid === laidAt + 1 && scene.made === 1, `${scene.laid - laidAt} time(s)`);
    globalThis.__block = 0;


    section('opening');
    const rising = () => screen.useCreationRuns.getState().rising;
    let covered = 0;
    // The whole screen comes in as one: the words are not kept back from it, or the page stood empty between the form and the globe.
    await show({ covered: () => { covered++; } });
    check('the form stays under the screen while it comes in, and the task card stays away as long', covered === 0 && rising() === true && dialog().classList.contains('animate-fade-in'), `${covered}, ${rising()}`);
    check('...with its words and its buttons, not before them', !dialog().querySelector('.opacity-0:not([aria-hidden])') && has('Music') && !!button('Outline'));
    await act(async () => dialog().querySelector('canvas').dispatchEvent(new window.Event('animationend', { bubbles: true })));
    check('...and not let go by something in it that ends', covered === 0);
    await act(async () => dialog().dispatchEvent(new window.Event('animationend', { bubbles: true })));
    check('...and is let go once it covers it, the task card with it', covered === 1 && rising() === false && !dialog().classList.contains('animate-fade-in'), `${covered}, ${rising()}`);
    covered = 0;
    globalThis.__slow = true;
    await show({ covered: () => { covered++; } });
    await elapse(500);
    check('...also where the browser never says so, and the globe is still on its way', covered === 1, String(covered));
    globalThis.__slow = false;
    await show({ tree: course(3) }, { landed: 2 });
    const { laid } = scene;
    doc.documentElement.setAttribute('data-motion', 'reduce');
    await patchRun({ summary: 'A course' });
    await elapse(500);
    check('motion turned off while the screen is open: the globe is told', scene.laid === laid + 1 && scene.look.still === true, `${scene.laid - laid}, still: ${scene.look.still}`);
    doc.documentElement.removeAttribute('data-motion');

    section('the Outline over the screen');
    await show({ status: 'error', error: 'The model stopped answering', tree: course(1, 'error') }, { landed: 1 });
    await click(button('Outline'));
    const row = doc.querySelector('[data-active-row]');
    check('it opens on the topic a failed run stopped on', !!row && row.textContent.includes('Tempo'), row?.textContent);
    await act(async () => { doc.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
    await elapse(400);
    check('Escape closes it and leaves the screen', !!dialog() && doc.querySelectorAll('[role="dialog"]').length === 1);

    const lets = (el) => { for (let e = el; e !== dialog(); e = e.parentElement) { if (e.classList.contains('pointer-events-auto')) return false; if (e.classList.contains('pointer-events-none')) return true; } return false; };
    await show({}, { landed: 2 });
    check('the words let a press between them through to the globe, their buttons do not', lets(rows()) && !lets(button('Outline')) && !lets(button('Stop creating')));

    section('leaving for the course');
    const state = () => dialog()?.getAttribute('data-creation-screen');
    const finished = { status: 'complete', tree: course(4) };
    const depart = async () => {
        await show(finished, { landed: 4 });
        await elapse(1200);
        globalThis.__opened.length = 0;
        Object.assign(store, { currentProjectId: null, loading: false, dashboardLoading: false });
        await click(button('Go to Course'));
    };
    await depart();
    await elapse(80);
    check('the press shows before the page is made', state() === 'pressed' && !globalThis.__opened.length && !!dialog().querySelector('.opacity-0:not([aria-hidden])'), state());
    await elapse(80);
    check('then the page is opened, behind the planet', state() === 'waiting' && globalThis.__opened.join() === '7', `${state()}, ${globalThis.__opened}`);
    Object.assign(store, { currentProjectId: 7, dashboardLoading: true });
    await elapse(300);
    check('the planet waits for its content', state() === 'waiting', state());
    store.dashboardLoading = false;
    await elapse(40);
    check('...and lets it through once it is there', state() === 'passing' && dialog().classList.contains('opacity-0'), state());
    await elapse(1200);
    check('...and the screen is gone, the page opened once', !dialog() && globalThis.__opened.length === 1, globalThis.__opened.join());
    await depart();
    await click(button('Go to Course'));
    await elapse(300);
    await click(button('Go to Course'));
    await elapse(1400);
    check('a page that takes long: held', state() === 'waiting', state());
    check('...and the words that have gone are out of the keyboard\'s reach', !!button('Go to Course').closest('[inert]'));
    await elapse(400);
    check('...and not for ever; pressing again, before or after, opened nothing more', state() === 'passing' && globalThis.__opened.length === 1, `${state()}, ${globalThis.__opened}`);
    await depart();
    Object.assign(store, { currentProjectId: 7 });
    await elapse(300);
    const passes = state() === 'passing';
    waiting = waiting.filter(w => !w.frame);
    await elapse(500);
    check('a planet that is never drawn again does not hold the screen up', passes && !dialog(), state());
    await show(finished, { maps: false, landed: 4 });
    Object.assign(store, { currentProjectId: 7, dashboardLoading: false });
    await click(button('Go to Course'));
    await elapse(600);
    check('without a picture it fades, and closes', !dialog(), state());
    globalThis.__slow = true;
    await show(finished, { landed: 4 });
    await elapse(600);
    Object.assign(store, { currentProjectId: 7 });
    await click(button('Go to Course'));
    await elapse(700);
    check('left before the globe has come: the screen does not wait for it', !dialog(), state());
    globalThis.__slow = false;
    const ofScene = console.error;
    console.error = () => { };
    globalThis.__breaks = true;
    await show(finished, { landed: 4 });
    await elapse(200);
    check('a globe that breaks gives way to the list', listed() && has('Course fully created!'), dialog().textContent);
    globalThis.__breaks = false;
    console.error = ofScene;

    section('a stop, a failure and carrying on, by keyboard and by ear');
    const heard = () => dialog().querySelector('p[role="status"]').textContent;
    await show({ tree: course(2) }, { landed: 1 });
    button('Stop creating').focus();
    const quiet = heard();
    await patchRun({ status: 'cancelled', tree: course(2, 'cancelled') });
    await elapse(40);
    check('stopped: said in the line that was there before, with what is saved, a topic whose light is still on its way too', quiet === '' && heard().startsWith('Creation stopped') && dialog().textContent.split('2 topics were written').length === 3, JSON.stringify([quiet, dialog().textContent]));
    check('...and the keyboard is still on this screen when Stop is gone', doc.activeElement === dialog(), doc.activeElement?.outerHTML.slice(0, 80));
    button('Continue creating').focus();
    await patchRun({ status: 'starting' });
    await elapse(40);
    check('...and when Continue is', doc.activeElement === dialog() && !button('Continue creating'), doc.activeElement?.outerHTML.slice(0, 80));
    await show({ tree: course(4), track: { ...track(4, true), topicsDone: 2 } }, { landed: 4 });
    await click(button('Outline'));
    check('topics that only wait for their links are written in the Outline as on the page', !doc.body.textContent.includes('Topics: 2 of 4') && doc.body.textContent.split('Topics: 4 of 4').length === 3, doc.body.textContent.slice(0, 400));
    doc.activeElement.blur();
    await patchRun({ status: 'cancelled', tree: course(4, 'cancelled') });
    await elapse(40);
    check('...and in what it says once stopped', doc.body.textContent.split('4 topics were written').length >= 4 && !doc.body.textContent.includes('2 topics were written'), doc.body.textContent.slice(0, 400));
    check('a run that ends under the Outline does not take the keyboard from it', doc.activeElement === doc.body, doc.activeElement?.outerHTML.slice(0, 80));
    await show({ tree: course(4), track: { ...track(3, false), topicsDone: 2 } }, { landed: 4 });
    await click(button('Outline'));
    check('more topics than the estimate: the estimate goes up with them', doc.body.textContent.includes('Topics: 4 of about 4') && !doc.body.textContent.includes('about 3'), doc.body.textContent.slice(0, 400));
    await show({ tree: course(2) }, { landed: 1 });
    await patchRun({ status: 'cancelled', tree: course(2, 'cancelled') });
    await elapse(40);
    const first = heard();
    scene.landed = 2;
    await elapse(200);
    check('a stop with a topic still in the air is told once, with every topic in it', first.includes('2 topics were written') && heard() === first, JSON.stringify([first, heard()]));
    const { showConfirm } = store;
    const inQuestion = doc.body.appendChild(doc.createElement('button'));
    let answer;
    store.showConfirm = () => { inQuestion.focus(); return new Promise(r => { answer = r; }); };
    await show({ tree: course(2) }, { landed: 2 });
    await click(button('Stop creating'));
    await patchRun({ status: 'cancelled', tree: course(2, 'cancelled') });
    await elapse(40);
    // As the real question goes: answered first, gone and its focus with it after.
    await act(async () => { answer(false); for (let i = 0; i < 4; i++) await null; inQuestion.remove(); });
    await elapse(40);
    check('ended while the question to stop it was open: the keyboard comes back to this screen', doc.activeElement === dialog(), doc.activeElement?.outerHTML.slice(0, 80));
    store.showConfirm = showConfirm;
    const { projects } = store;
    store.projects = [{ id: 7, name: 'Music', color: '#2563eb' }];
    const leftWith = async (name, change) => { const b = button(name); b?.focus(); const had = !!b && doc.activeElement === b; await patchRun(change); await elapse(40); return had && !button(name) && doc.activeElement === dialog(); };
    await show({ tree: [], projectId: null, question: { id: 'q1', until: PINNED + 60_000, files: [], picked: [] } });
    const unanswered = await leftWith('Choose parts', { question: null });
    await show({ status: 'complete', tree: course(4), leftOut: ['Sound'] }, { lesson: true, landed: 4 });
    const allBack = await leftWith('Choose parts of your files', { leftOut: [] });
    store.projects = projects;
    check('a button for the parts that goes while it has the keyboard leaves it on this screen', unanswered && allBack, JSON.stringify([unanswered, allBack]));

    section('what it says of itself');
    const turning = () => !!dialog().querySelector('.animate-spin:not(ol *)');
    await show({ projectId: null, tree: [], track: null, phase: 'thinking' });
    await elapse(1200);
    check('planning, with no bar yet: a turning mark', turning() && !dialog().querySelector('[role="progressbar"]'), dialog().textContent);
    await click(button('Stop creating'));
    check('stopping before anything is written promises no course', globalThis.__asked.message.startsWith('Nothing is written yet') && globalThis.__asked.cancelLabel === 'Keep going', globalThis.__asked.message);
    await show({ queuePosition: 2, tree: [], track: null });
    await elapse(1200);
    check('waiting in line: none', !turning());
    await show({});
    await elapse(1200);
    check('with its bar: none', !turning() && !!dialog().querySelector('[role="progressbar"]'));
    await click(button('Stop creating'));
    check('stopping a course says it is saved and can be continued', /saved as a course.*continue creating it later/.test(globalThis.__asked.message), globalThis.__asked.message);
    const long = { ...track(4, true, 'done'), activeMs: 600_000 };
    await show({ ...finished, track: long }, { landed: 4 });
    await elapse(600);
    const said = dialog().textContent;
    await show({ ...finished, track: { ...long, carriedOn: true } }, { landed: 4 });
    await elapse(600);
    check('a finished run says how long it took, a continued one does not', said.includes('Took') && !has('Took'), `${said} / ${dialog().textContent}`);
}

console.log(`\ncreation run screen gates: ${pass} passed, ${fail} failed${HEAD ? ' (against HEAD)' : ''}`);
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* swept later */ }
process.exit(fail ? 1 : 0);
