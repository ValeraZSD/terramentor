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
    store: 'export const useStore = { getState: () => ({ loadProjects() {}, addToast() {} }) };\n',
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
        b.onResolve({ filter: /^\.\.\/\.\.\/(api|store|i18n)$/ }, (a) => ({ path: join(stubDir, `${a.path.split('/').pop()}.js`) }));
        // The real reader of a kept line (it imports i18next bare, which
        // resolves from the repo's node_modules).
        b.onResolve({ filter: /^\.\.\/\.\.\/utils\/serverText$/ }, () => ({ path: join(root, 'src', 'utils', 'serverText.ts') }));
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
    const view = read('src/components/creation/CreationRunView.tsx');
    check('the run screen asks for it with the live flag', /openingLeaf\(run\.tree, live\)/.test(view));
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
    check('the short write it gave up is a warning, not a success', row('short-topics')?.status === 'warning', JSON.stringify(row('short-topics')));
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
    // Shape checks of the wiring (the hook itself needs a renderer this gate
    // does not have): the view feeds the answer to runFoot and asks through
    // footOffersStudy, and the label is drawn only in the two feet.
    const view = read('src/components/creation/CreationRunView.tsx');
    check('the screen picks its foot with the first-lesson answer', /runFoot\(run, firstLesson\)/.test(view));
    check('...and asks only while a foot could offer Study',
        /useFirstLessonWritten\(run\?\.projectId \?\? null, footOffersStudy\(run\)\)/.test(view));
    const drawn = (view.match(/t\("Start Studying"\)/g) || []).length;
    check('Start Studying is drawn in exactly the two feet that offer it', drawn === 2, String(drawn));
    check("...and opens the course's Study", /studyProject\(/.test(view));
}

section('the islands show the run the page counts: one tree, one moment');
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

    check('a run just started opens from its button; one met later opens as it is',
        client.openingOf?.(run({}), 1500) === 'create' && client.openingOf?.(run({ tree: course(1) }), 1500) === 'return'
        && client.openingOf?.(run({}), 60_000) === 'return' && client.openingOf?.(run({ status: 'cancelled' }), 1500) === 'return');

    let m = fold(null, run({}), 0, 'create');
    check('before the plan there is no island and no count', m.tree.length === 0 && m.total === null && m.done === 0);
    m = fold(m, run({ tree: course(0), track: about(18, false, 0) }), 40);
    check('what the plan brings is stamped with the moment it came', topicsOf(m).every(x => x.at === 40 && x.doneAt === null) && m.tree[1].at === 40, JSON.stringify(m.tree[0]?.at));
    check('the first unwritten topic is the one in work', m.active?.title === 'Beat', String(m.active?.title));
    m = fold(m, run({ tree: course(1), track: about(18, false, 1) }), 60);
    m = fold(m, run({ tree: course(2), track: about(18, false, 2) }), 85);
    const [beat, tempo, pitch] = topicsOf(m);
    check('a written topic keeps its own moment when the next one is written', beat.at === 40 && beat.doneAt === 60 && tempo.doneAt === 85 && pitch.doneAt === null,
        JSON.stringify([beat, tempo].map(x => x?.doneAt)));
    check('the work has moved to the next section', m.active?.title === 'Pitch' && m.active.n === 2, String(m.active?.title));

    // The reported number and the drawn tree come at different moments after a
    // reload: the count has to be the tree's own.
    const early = fold(null, run({ status: 'reattached', tree: course(1), track: about(18, false, 3) }), 0, 'return');
    check('the count is the topics the islands show, not a number that came earlier', early.done === 1 && early.done === topicsOf(early).filter(x => x.doneAt !== null).length, String(early.done));
    check('the total is what the run expects, and never less than what is there',
        early.total?.n === 18 && early.total.exact === false && fold(null, run({ tree: course(1), track: about(3, true, 1) }), 0, 'return').total?.n === 4);
    check('what was there when the screen opened does not arrive again', topicsOf(early).every(x => x.at < -900) && topicsOf(early)[0].doneAt < -900);
    let late = fold(null, run({ status: 'reattached', phase: 'resources_saved' }), 0, 'return');
    late = fold(late, run({ status: 'reattached', tree: course(2) }), 1.2);
    check('...nor when its outline is read a moment after', topicsOf(late).length === 4 && topicsOf(late).every(x => x.at < -900));
    late = fold(late, run({ status: 'reattached', tree: course(3) }), 9);
    check('...but a topic written after that does', topicsOf(late)[2].doneAt === 9 && late.done === 3);

    // Stopped inside a topic, then carried on.
    const stopped = fold(m, run({ status: 'cancelled', tree: course(2, 'cancelled') }), 100);
    check('a stop keeps the topic it stopped in', stopped.end === 'cancelled' && stopped.active?.title === 'Pitch' && stopped.done === 2);
    check('its age counts from the stop, also when nothing changes any more',
        at(fold(stopped, run({ status: 'cancelled', tree: course(2, 'cancelled') }), 130), 131).endAge === 31, String(at(stopped, 131).endAge));
    const on = fold(stopped, run({ status: 'starting', attempt: 1, tree: course(2, 'pending') }), 140);
    check('carried on, nothing that stood there rises again', on.end === null && at(on, 141).endAge === -1 && topicsOf(on)[0].doneAt === 60 && topicsOf(on)[2].at === 40);
    check('a failure is told from a stop', fold(m, run({ status: 'error', tree: course(2, 'error') }), 100).end === 'error');
    let fresh = fold(null, run({ status: 'error', projectId: null }), 0, 'return');
    fresh = fold(fresh, run({ projectId: null, startedAt: 9000 }), 20);
    fresh = fold(fresh, run({ tree: course(0) }), 60);
    check('tried again from nothing, its plan arrives like a first one', fresh.end === null && fresh.tree[0].at === 60, String(fresh.tree[0]?.at));

    // The end.
    let end = fold(m, run({ tree: course(3) }), 100);
    end = fold(end, run({ status: 'complete', tree: course(4) }), 120);
    check('the page says ready once the last topic has landed, not before', at(end, 120.1).said === false && at(end, 121).said === true && end.active === null && end.done === 4);
    const away = fold(null, run({ status: 'complete', tree: course(4) }), 0, 'return');
    check('a course finished while away opens finished', at(away, 0).said === true && at(away, 0).endAge > 10 && topicsOf(away).every(x => x.doneAt < -900));

    // A short course has one level of topics and no phases.
    const flat = (status) => ['Starter', 'Dough', 'Baking'].map((title, i) => node(`cat-${i}`, title, 1, status));
    const short = fold(fold(null, run({ shape: 'short', name: 'Sourdough' }), 0, 'create'), run({ shape: 'short', name: 'Sourdough', status: 'complete', tree: flat('created') }), 41);
    check('a short course is one island with all its topics, and no phase name', short.tree.length === 1 && short.tree[0].plain === true && topicsOf(short).length === 3 && short.done === 3);
    check('...and its topics land before the page says ready', topicsOf(short).every(x => x.at === 41 && x.doneAt === 41) && at(short, 42).said === false && at(short, 43).said === true);
    check('the phases of a full course have names', m.tree.every(p => p.plain === false));
}

console.log(`\ncreation run screen gates: ${pass} passed, ${fail} failed${HEAD ? ' (against HEAD)' : ''}`);
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* swept later */ }
process.exit(fail ? 1 : 0);
