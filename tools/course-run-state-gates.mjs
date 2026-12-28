// tools/course-run-state-gates.mjs — one record says a course is still being made.
//
// Run:  node tools/course-run-state-gates.mjs [--root <dir>]
//
// `projects.creation_finished` is the record of a run that writes a course in
// phases: 0 from the run's start, 1 when it completes. A course written in one
// call (server/shortCourses.js) is finished once it is written. Whether a run
// is writing now is `ai_generating`; where a course came from is `made_from`;
// neither says whether a course is still being made. Against the real code on
// a scratch library (no model, nothing billed), this asserts:
//
//   A. a library the older code left, opened by this code: a course written in
//      one call that has its topics reads as finished; one whose call failed
//      or was cut off stays unfinished and keeps its Retry; the notice of a run
//      the app was closed in goes, at the next start, to the courses a run in
//      phases was writing, whatever they were made from; "Continue creating"
//      is offered and accepted for exactly the courses a run in phases left
//      unfinished, refused, with its reason, for every other course with no
//      phases, and accepted without a change for a finished course in phases;
//   B. a course's top rows are phases when it has phases or a run in phases is
//      writing it: the course page's phase rows, the client's rule
//      (src/utils/tree.ts) and the topics the feed serves agree, for a course
//      in phases made from a link as for any other;
//   C. the feed's standing slot, on a day another course's overdue work fills
//      it, goes to an undated course with no phases (made by hand or from a
//      source) and to cards; never to a course that grew a phase, an undated
//      course in phases, one being written in phases, or a dated one;
//   D. the sizes: no size of a course in phases is called "short"; a short
//      course holds 3 topics up to the fewest a Medium course has, and the
//      prompts that state the bound say so.
//
// What each course is (in phases or not, left unfinished by a run or not) is
// written in its fixture below, never read back through the rule under test.
//
// `--root <dir>` runs the same cases against another copy of server/ and src/
// (the code before this change, e.g.
// `git archive <base> server src | tar -x -C temp/base-runstate`); it is
// expected to FAIL.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { bundleTs } from './lib/bundleTs.mjs';

const argv = process.argv.slice(2);
const argOf = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : null; };
const repo = fileURLToPath(new URL('..', import.meta.url));
const root = resolve(argOf('--root') || repo);
const S = pathToFileURL(join(root, 'server') + '/').href;

// The child that writes the older library runs this same file with
// RUN_STATE_SEED set; both open the one scratch library.
const seeding = process.env.RUN_STATE_SEED === '1';
const scratch = seeding ? process.env.RUN_STATE_SCRATCH : mkdtempSync(join(tmpdir(), 'course-run-state-gates-'));
// In-process, before any import reaches database.js: never the real library.
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;
if (!seeding) {
    process.on('exit', () => { try { rmSync(scratch, { recursive: true, force: true }); } catch { /* Windows file locks */ } });
}

const LINK = JSON.stringify({ kind: 'page', url: 'https://notes.example/waves', host: 'notes.example', title: 'Waves' });
const BY_MODEL = JSON.stringify({ model: 'stub-model' });

/**
 * The courses of the older library. `madeFrom` / `generating` / `finished` are
 * the row as the older code left it; `phases` lists phase → section → topic
 * titles ([] = a phase with nothing under it yet), `flat` topics at the top.
 * `oneCall`: written by one model call. `leftByRun`: a run in phases stopped
 * before it finished this course. `cutOff`: the app was closed during its run.
 */
const OLD = {
    cutOff: { madeFrom: LINK, generating: 1, finished: null, oneCall: true, cutOff: true },
    failed: { madeFrom: LINK, generating: 0, finished: null, oneCall: true },
    olderShort: { madeFrom: LINK, generating: 0, finished: null, oneCall: true, flat: ['Superposition', 'Harmonics', 'Air columns', 'Beats'] },
    // In Recently deleted, with its topics, when the newer code first opens the
    // library; restored right after (below), it reads like any older short course.
    trashedShort: { madeFrom: LINK, generating: 0, finished: null, oneCall: true, trashed: true, flat: ['Doppler shift', 'Sonic booms', 'Echoes'] },
    midPhases: {
        generating: 1, finished: 0, leftByRun: true, cutOff: true,
        phases: { 'Mid: Phase 1': { 'Mid: Section 1.1': ['Mid: topic one', 'Mid: topic two'] }, 'Mid: Phase 2': {} },
    },
    stoppedPhases: { generating: 0, finished: 0, leftByRun: true, phases: { 'Stopped: Phase 1': {}, 'Stopped: Phase 2': {} } },
    donePhases: {
        generating: 0, finished: 1,
        phases: { 'Done: Phase 1': { 'Done: Section 1.1': ['Done: topic one'] }, 'Done: Phase 2': { 'Done: Section 2.1': ['Done: topic two'] } },
    },
    handFlat: { generating: 0, finished: null, byHand: true, flat: ['Scales', 'Chords', 'Rhythm'] },
    // Stopped before `creation_finished` existed. It has no run record, so only
    // the Continue offer reads its outline for what the run left; everything
    // else reads it as a course no run is writing, and its empty phase is a
    // childless row like any other (as before this change).
    legacyStopped: {
        generating: 0, finished: null, leftByRun: true,
        phases: { 'Legacy: Phase 1': { 'Legacy: Section 1.1': ['Legacy: topic one'] }, 'Legacy: Phase 2': {} },
        servedAlso: ['Legacy: Phase 2'],
    },
    // A course in phases that came from a link: `made_from` says where from, nothing more.
    sourcePhases: {
        madeFrom: LINK, generating: 1, finished: 0, leftByRun: true, cutOff: true,
        phases: { 'Source: Phase 1': { 'Source: Section 1.1': ['Source: topic one', 'Source: topic two'] }, 'Source: Phase 2': {} },
    },
};

/** Every topic of a fixture, by its own definition: a top row of a flat course, a node under a section under a phase. */
const topicsOf = (c) => c.flat ?? Object.values(c.phases ?? {}).flatMap(sections => Object.values(sections).flat());
const inPhases = (c) => !!c.phases;

// ---- the older library ----------------------------------------------------------
// Written by a child process (schema and rows), and only then opened here: the
// migrations and the start-up pass over runs the app was closed in run in this
// process, on rows they did not write.
let ID = null;
if (!seeding) {
    const seeded = execFileSync(process.execPath, [fileURLToPath(import.meta.url), ...argv], {
        env: { ...process.env, RUN_STATE_SEED: '1', RUN_STATE_SCRATCH: scratch }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    ID = JSON.parse((seeded.match(/^SEEDED (.*)$/m) || [])[1] || '{}');
    if (Object.keys(ID).length !== Object.keys(OLD).length) {
        console.log(`the older library was not written: ${seeded.slice(-400)}`);
        process.exit(1);
    }
}

const { default: db } = await import(`${S}database.js`);
if (db.name !== process.env.DB_PATH) {
    console.log(`refusing to run: the database is ${db.name}, not the scratch file`);
    process.exit(1);
}

const trash = await import(`${S}softDelete.js`);
const addProject = db.prepare(`INSERT INTO projects (name, kind, position, made_from, ai_generating, creation_finished, start_date, deadline)
    VALUES (?, 'curriculum', 0, ?, ?, ?, ?, ?)`);
const addNode = db.prepare('INSERT INTO nodes (project_id, parent_id, title, position, is_note, generated_by) VALUES (?, ?, ?, ?, 0, ?)');
const node = (projectId, parentId, title, position, by = BY_MODEL) =>
    Number(addNode.run(projectId, parentId, title, position, by).lastInsertRowid);

/** Writes one course and its outline as its fixture describes it; returns its id. */
function writeCourse(name, c) {
    const id = Number(addProject.run(name, c.madeFrom ?? null, c.generating ?? 0, c.finished ?? null,
        c.start ?? null, c.deadline ?? null).lastInsertRowid);
    const by = c.byHand ? null : BY_MODEL;
    (c.flat ?? []).forEach((t, i) => node(id, null, t, i, by));
    Object.entries(c.phases ?? {}).forEach(([phase, sections], i) => {
        const p = node(id, null, phase, i, by);
        Object.entries(sections).forEach(([section, topics], j) => {
            const s = node(id, p, section, j, by);
            topics.forEach((t, k) => node(id, s, t, k, by));
        });
    });
    if (c.trashed) trash.softDelete('projects', id);
    return id;
}

if (seeding) {
    const ids = Object.fromEntries(Object.entries(OLD).map(([name, c]) => [name, writeCourse(name, c)]));
    db.close();
    console.log(`SEEDED ${JSON.stringify(ids)}`);
    process.exit(0);
}

let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${String(extra).slice(0, 400)}` : ''}`); }
};
const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
const names = (pick) => Object.keys(OLD).filter(n => pick(OLD[n]));

const appDb = db;
const setSetting = appDb.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
setSetting.run('ai_enabled', 'false');
setSetting.run('embedding_enabled', 'false');
setSetting.run('ui_language', 'en');
const { createApp } = await import(`${S}app.js`);
const feed = await import(`${S}feed.js`);
const shortCourses = await import(`${S}shortCourses.js`);

const server = createServer(createApp());
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const api = async (method, path, body) => {
    const r = await fetch(base + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* a stream */ }
    return { status: r.status, json, text };
};

const row = (id) => appDb.prepare('SELECT ai_generating, creation_finished, made_from, start_date, deadline FROM projects WHERE id = ?').get(id);
const hasNotice = (id) => !!appDb.prepare(`SELECT 1 FROM live_nodes nodes WHERE project_id = ? AND is_note = 1 AND title = 'This course isn''t finished yet'`).get(id);

console.log('A. a library the older code left, opened by this code');
// The learner restores the course they had deleted, after the update.
const restored = trash.restore('projects', ID.trashedShort);
ok('A. trashedShort: the course and its topics come back from Recently deleted',
    !restored?.refused && appDb.prepare('SELECT COUNT(*) c FROM live_nodes WHERE project_id = ?').get(ID.trashedShort).c === 3, JSON.stringify(restored));
ok('A. the app opens it: no run is left marked as writing', Object.values(ID).every(id => row(id).ai_generating === 0),
    JSON.stringify(Object.fromEntries(Object.entries(ID).map(([n, id]) => [n, row(id).ai_generating]))));
for (const name of names(c => c.oneCall)) {
    const c = OLD[name];
    const written = topicsOf(c).length > 0;
    ok(`A. ${name}: written in one call ${written ? 'with its topics: finished' : 'with no topics: not finished'}`,
        row(ID[name]).creation_finished === (written ? 1 : null), row(ID[name]).creation_finished);
}
for (const name of names(c => !c.oneCall)) {
    ok(`A. ${name}: its run record is left as it was`, row(ID[name]).creation_finished === (OLD[name].finished ?? null), row(ID[name]).creation_finished);
}
const { loadProjectSummaries } = await import(`${S}projectSummary.js`);
// The Projects card's state (server/projectSummary.js `creationState`).
const strip = new Map(loadProjectSummaries().map(p => [p.id, p.creation_state]));
ok('A. a course whose one call failed or was cut off keeps its Retry',
    names(c => c.oneCall && !topicsOf(c).length).every(n => strip.get(ID[n]) === 'failed'),
    JSON.stringify(Object.fromEntries(names(c => c.oneCall).map(n => [n, strip.get(ID[n])]))));
const noticed = names(() => true).filter(n => hasNotice(ID[n]));
ok('A. the notice of a run the app was closed in goes to the courses a run in phases was writing, and only to them',
    same(noticed, names(c => c.cutOff && c.leftByRun)), JSON.stringify(noticed));

const offered = [];
for (const name of names(() => true)) {
    const r = await api('GET', `/api/ai/continue-creation/${ID[name]}`);
    if (r.json?.canContinue) offered.push(name);
}
ok('A. "Continue creating" is offered for exactly the courses a run in phases left unfinished',
    same(offered, names(c => c.leftByRun)), JSON.stringify(offered));
// Refused: a course with no phases that no run in phases left unfinished. (A
// finished course in phases goes on and writes nothing: the end of this file.)
for (const name of names(c => !c.leftByRun && !c.phases)) {
    const r = await api('POST', '/api/ai/continue-creation', { projectId: ID[name] });
    ok(`A. ${name}: pressing Continue anyway is refused, with its reason`,
        r.status === 400 && r.json?.messageKey === 'This course has nothing left to write', `${r.status} ${r.text.slice(0, 200)}`);
}
// An imported course has no `made_from`, so the migration cannot mark it: a
// one-level course a model wrote, read from its outline, looks like phases
// waiting for sections. The import marks it finished.
const imported = await api('POST', '/api/import', {
    project: { name: 'Imported: tides' },
    nodes: ['Spring tides', 'Neap tides', 'Tide tables'].map(title => ({ title, generated_by: BY_MODEL })),
});
const importedId = imported.json?.projectId ?? imported.json?.id;
ok('A. an imported one-level course a model wrote is finished',
    !!importedId && row(importedId).creation_finished === 1 && appDb.prepare('SELECT COUNT(*) c FROM live_nodes WHERE project_id = ? AND generated_by IS NOT NULL').get(importedId).c === 3,
    `${imported.status} ${JSON.stringify(importedId && row(importedId))}`);
const importedOffer = await api('GET', `/api/ai/continue-creation/${importedId}`);
const importedPress = await api('POST', '/api/ai/continue-creation', { projectId: importedId });
ok('A. imported: "Continue creating" is not offered, and pressing it anyway is refused',
    importedOffer.json?.canContinue === false && importedPress.status === 400, `${JSON.stringify(importedOffer.json)} ${importedPress.status}`);
if (importedId) trash.softDelete('projects', importedId); // out of B and C's library

// ---- B. the course page, the client and the feed agree ---------------------------
console.log('\nB. phases or topics: the course page, the client and the feed');
const out = mkdtempSync(join(tmpdir(), 'course-run-state-bundle-'));
process.on('exit', () => { try { rmSync(out, { recursive: true, force: true }); } catch { /* Windows file locks */ } });
const treeTs = await bundleTs(join(relative(repo, root), 'src/utils/tree.ts'), out, {
    what: 'the client\'s phase rule', platform: 'node', needs: ['buildTree', 'isOneLevelCourse', 'isWrittenInPhases'],
});
const titleOf = appDb.prepare('SELECT title FROM nodes WHERE id = ?').pluck();
const archive = appDb.prepare("UPDATE projects SET status = 'archived' WHERE id = ?");
const activate = appDb.prepare("UPDATE projects SET status = 'active' WHERE id = ?");

/** The three readings of one course, as a learner meets them. */
async function readings(id) {
    const project = appDb.prepare('SELECT * FROM live_projects projects WHERE id = ?').get(id);
    const rows = appDb.prepare('SELECT * FROM live_nodes nodes WHERE project_id = ? ORDER BY position, id').all(id);
    const dash = await api('GET', `/api/projects/${id}/study-dashboard`);
    return {
        phaseRows: dash.json?.milestones?.length ?? null,
        clientOneLevel: treeTs ? treeTs.isOneLevelCourse(treeTs.buildTree(rows), project) : null,
        clientPhases: treeTs ? treeTs.isWrittenInPhases(project) : null,
        served: feed.getFocusNodes({ projectId: id }).focus.map(f => titleOf.get(f.nodeId)),
    };
}

// The same courses, each once more while its run is writing it (the state a
// learner sees mid-run), and the older library's as they were opened.
const writing = {
    shortWriting: { madeFrom: LINK, generating: 1, finished: null },
    phasesWriting: { generating: 1, finished: 0, phases: { 'W: Phase 1': { 'W: Section 1.1': ['W: topic one'] }, 'W: Phase 2': {}, 'W: Phase 3': {} } },
    sourcePhasesWriting: { madeFrom: LINK, generating: 1, finished: 0, phases: { 'WS: Phase 1': {}, 'WS: Phase 2': {} } },
};
const writingIds = Object.fromEntries(Object.entries(writing).map(([n, c]) => [n, Number(appDb.prepare(`INSERT INTO projects
    (name, kind, position, made_from, ai_generating, creation_finished) VALUES (?, 'curriculum', 0, ?, ?, ?)`).run(n, c.madeFrom ?? null, c.generating, c.finished).lastInsertRowid)]));
for (const [n, c] of Object.entries(writing)) {
    Object.entries(c.phases ?? {}).forEach(([phase, sections], i) => {
        const p = Number(appDb.prepare('INSERT INTO nodes (project_id, parent_id, title, position, generated_by) VALUES (?, NULL, ?, ?, ?)').run(writingIds[n], phase, i, BY_MODEL).lastInsertRowid);
        Object.entries(sections).forEach(([section, topics], j) => {
            const s = Number(appDb.prepare('INSERT INTO nodes (project_id, parent_id, title, position, generated_by) VALUES (?, ?, ?, ?, ?)').run(writingIds[n], p, section, j, BY_MODEL).lastInsertRowid);
            topics.forEach((t, k) => appDb.prepare('INSERT INTO nodes (project_id, parent_id, title, position, generated_by) VALUES (?, ?, ?, ?, ?)').run(writingIds[n], s, t, k, BY_MODEL));
        });
    });
}
const every = { ...Object.fromEntries(Object.entries(OLD).map(([n, c]) => [n, { ...c, id: ID[n] }])),
    ...Object.fromEntries(Object.entries(writing).map(([n, c]) => [n, { ...c, id: writingIds[n] }])) };
// Each course alone in the library, so one course's topics never crowd another's.
for (const c of Object.values(every)) archive.run(c.id);
for (const [name, c] of Object.entries(every)) {
    activate.run(c.id);
    const r = await readings(c.id);
    archive.run(c.id);
    const tops = Object.keys(c.phases ?? {}).length;
    const topics = topicsOf(c);
    ok(`B. ${name}: the course page lists ${inPhases(c) ? `its ${tops} phases` : 'no phases'}`,
        r.phaseRows === (inPhases(c) ? tops : 0), JSON.stringify(r.phaseRows));
    if (treeTs) {
        ok(`B. ${name}: the client draws its top rows as ${inPhases(c) ? 'phases' : topics.length ? 'topics' : 'nothing yet'}`,
            r.clientOneLevel === (!inPhases(c) && topics.length > 0), JSON.stringify(r.clientOneLevel));
        // A course with no rows yet: its first rows are phases only while a run in phases writes it.
        // By what each fixture is: one of the runs being written now that writes in
        // phases, or one an older run in phases left unfinished and recorded as such
        // (an older course with no record is read from its outline instead).
        const runInPhases = name in writing ? inPhases(c) : !!c.leftByRun && c.finished != null;
        ok(`B. ${name}: the client ${runInPhases ? 'knows a run in phases is writing it' : 'knows no run in phases is writing it'}`,
            r.clientPhases === runInPhases, JSON.stringify(r.clientPhases));
    }
    const servable = [...topics, ...(c.servedAlso ?? [])];
    ok(`B. ${name}: the feed serves only its topics${c.servedAlso ? ' and its childless rows' : ', never a phase or section waiting for them'}`,
        r.served.every(t => servable.includes(t)) && (topics.length === 0 || r.served.length > 0),
        `served ${JSON.stringify(r.served)}, topics ${JSON.stringify(servable)}`);
}

// The Projects card's "Writing the topics" / "could not be written" reads the
// run state, not whether the course has topics today.
const cardCourse = (name, finished, generating, phases) => {
    const id = Number(appDb.prepare(`INSERT INTO projects (name, kind, position, made_from, ai_generating, creation_finished)
        VALUES (?, 'curriculum', 0, ?, ?, ?)`).run(name, LINK, generating, finished).lastInsertRowid);
    if (phases) {
        const p = Number(appDb.prepare('INSERT INTO nodes (project_id, parent_id, title, position, generated_by) VALUES (?, NULL, ?, 0, ?)').run(id, 'Card: Phase 1', BY_MODEL).lastInsertRowid);
        const s = Number(appDb.prepare('INSERT INTO nodes (project_id, parent_id, title, position, generated_by) VALUES (?, ?, ?, 0, ?)').run(id, p, 'Card: Section 1.1', BY_MODEL).lastInsertRowid);
        appDb.prepare('INSERT INTO nodes (project_id, parent_id, title, position, generated_by) VALUES (?, ?, ?, 0, ?)').run(id, s, 'Card: topic one', BY_MODEL);
    }
    return id;
};
const cards = {
    'a course from a link whose run in phases is writing its topics': [cardCourse('Card: phases with topics', 0, 1, true), null],
    'a course from a link whose run in phases has written nothing yet': [cardCourse('Card: phases, no rows', 0, 0, false), null],
    'a finished course from a link whose topics were all deleted': [cardCourse('Card: finished, emptied', 1, 0, false), null],
    'a course from a link whose one call is running': [cardCourse('Card: one call running', null, 1, false), 'building'],
    'a course from a link whose one call ended with no topics': [cardCourse('Card: one call failed', null, 0, false), 'failed'],
};
const stateOf = new Map(loadProjectSummaries().map(p => [p.id, p.creation_state]));
for (const [label, [id, want]] of Object.entries(cards)) {
    ok(`B. the Projects card reads ${JSON.stringify(want)} for ${label}`, stateOf.get(id) === want, JSON.stringify(stateOf.get(id)));
    trash.softDelete('projects', id); // out of C's library
}

// ---- C. the feed's standing slot ---------------------------------------------------
console.log('\nC. the standing slot on a busy day');
const { studyToday } = await import(`${S}studyDay.js`);
const NOW = Date.parse('2026-06-15T12:00:00Z');
const dayFrom = (n) => new Date(Date.parse(`${studyToday({ now: NOW })}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
// A course in phases with no window and more overdue topics than the feed
// shows: it fills the day by itself.
const busy = Number(appDb.prepare("INSERT INTO projects (name, kind, position) VALUES ('Busy', 'curriculum', 0)").run().lastInsertRowid);
const busyPhase = Number(appDb.prepare("INSERT INTO nodes (project_id, title, position) VALUES (?, 'Busy: Phase 1', 0)").run(busy).lastInsertRowid);
const busySection = Number(appDb.prepare("INSERT INTO nodes (project_id, parent_id, title, position) VALUES (?, ?, 'Busy: Section 1.1', 0)").run(busy, busyPhase).lastInsertRowid);
for (let i = 0; i < 12; i++) {
    appDb.prepare('INSERT INTO nodes (project_id, parent_id, title, position, scheduled_start, scheduled_end) VALUES (?, ?, ?, ?, ?, ?)')
        .run(busy, busySection, `Busy: overdue ${i}`, i, dayFrom(-60), dayFrom(-59));
}
const SLOT = {
    handList: { slot: true, flat: ['Hand: one', 'Hand: two', 'Hand: three'], byHand: true },
    sourceList: { slot: true, madeFrom: LINK, finished: 1, flat: ['Link: one', 'Link: two', 'Link: three'] },
    grewAPhase: { slot: false, madeFrom: LINK, finished: 1, phases: { 'Grown: Superposition': { 'Grown: Fixed ends': ['Grown: one', 'Grown: two'] } } },
    phasedUndated: { slot: false, phases: { 'Phased: Phase 1': { 'Phased: Section 1.1': ['Phased: one', 'Phased: two'] } } },
    writtenInPhases: { slot: false, generating: 1, finished: 0, phases: { 'Writing: Phase 1': { 'Writing: Section 1.1': ['Writing: one'] }, 'Writing: Phase 2': {} } },
    datedList: { slot: false, flat: ['Dated: one', 'Dated: two', 'Dated: three'], start: dayFrom(30), deadline: dayFrom(90) },
};
const slotIds = Object.fromEntries(Object.entries(SLOT).map(([n, c]) => [n, writeCourse(n, c)]));
for (const id of Object.values(slotIds)) archive.run(id);
const busyAlone = feed.getFocusNodes({ maxTotal: 6, maxPerProject: 6, now: NOW }).focus;
ok('C. alone, the busy course fills the day', busyAlone.length === 6 && busyAlone.every(f => f.projectId === busy),
    JSON.stringify(busyAlone.map(f => f.projectName)));
for (const [name, c] of Object.entries(SLOT)) {
    activate.run(slotIds[name]);
    const focus = feed.getFocusNodes({ maxTotal: 6, maxPerProject: 6, now: NOW }).focus;
    archive.run(slotIds[name]);
    const got = focus.some(f => f.projectId === slotIds[name]);
    ok(`C. ${name}: ${c.slot ? 'gets' : 'gets no'} standing slot beside the busy course`, got === c.slot,
        JSON.stringify(focus.map(f => `${f.projectName}: ${f.title}`)));
}
// A course with no phases and no window whose topics carry their own dates:
// one is overdue. A standing slot serves only what is ahead, so it must be
// served by its dates, like any course with work due.
const dueFlat = Number(appDb.prepare("INSERT INTO projects (name, kind, position) VALUES ('Due flat', 'curriculum', 1)").run().lastInsertRowid);
const flatTopic = appDb.prepare('INSERT INTO nodes (project_id, title, position, scheduled_start, scheduled_end) VALUES (?, ?, ?, ?, ?)');
const dueFlatOverdue = Number(flatTopic.run(dueFlat, 'Due flat: overdue', 0, dayFrom(-3), dayFrom(-2)).lastInsertRowid);
flatTopic.run(dueFlat, 'Due flat: later', 1, dayFrom(20), dayFrom(21));
archive.run(busy);
const dueFocus = feed.getFocusNodes({ maxTotal: 6, maxPerProject: 6, now: NOW }).focus;
ok('C. an undated course with no phases serves its overdue topic, marked overdue',
    dueFocus.some(f => f.nodeId === dueFlatOverdue && f.isOverdue === true),
    JSON.stringify(dueFocus.map(f => `${f.projectName}: ${f.title} ${f.isOverdue}`)));
archive.run(dueFlat);
activate.run(busy);

// ---- D. the sizes ---------------------------------------------------------------------
console.log('\nD. the sizes');
const size = await import(`${S}courseSize.js`);
const ai = await import(`${S}ai.js`);
const fewest = ({ phases, sections, topics }) => phases[0] * sections[0] * topics[0];
const mediumFewest = size.COURSE_SIZES?.medium ? fewest(size.COURSE_SIZES.medium) : null;
ok('D. no size of a course in phases is called "short"; the smallest is "small"',
    !('short' in size.COURSE_SIZES) && 'small' in size.COURSE_SIZES && !size.PLAN_SIZES.includes('short') && size.PLAN_SIZES.includes('small'),
    JSON.stringify([Object.keys(size.COURSE_SIZES), size.PLAN_SIZES]));
ok('D. a plan that answers "small" is held to that size', size.readCourseSize('small') === 'small');
ok('D. …and so is one that answers the old word "short"', size.readCourseSize('short') === 'small', size.readCourseSize('short'));
// The number itself, once, so a change to Medium's ranges that moves it is seen here.
ok('D. a short course holds 3 to 12 topics', JSON.stringify(size.SHORT_TOPICS) === '[3,12]', JSON.stringify(size.SHORT_TOPICS));
ok('D. a short course holds 3 topics up to the fewest a Medium course has',
    JSON.stringify(size.SHORT_TOPICS) === JSON.stringify([3, mediumFewest])
    && shortCourses.SHORT.minTopics === 3 && shortCourses.SHORT.maxTopics === mediumFewest,
    JSON.stringify([size.SHORT_TOPICS, shortCourses.SHORT, mediumFewest]));
ok('D. the longest source makes the most topics a short course holds', shortCourses.topicCountFor(40000) === mediumFewest,
    shortCourses.topicCountFor(40000));
const shortPrompt = ai.AI_PROMPTS.short_course('Waves', { topics: 4 }).system;
ok('D. the short course\'s prompt states the bound', shortPrompt.includes(`between 3 and ${mediumFewest}`), shortPrompt.slice(0, 400));
const assistant = ai.AI_PROMPTS.assistant('{}', 'hello').system;
const shortCard = assistant.slice(assistant.indexOf('A SHORT COURSE FROM ONE SOURCE'));
ok('D. the assistant is told the same bound for a short course it prepares',
    shortCard.includes(`one level of 3 to ${mediumFewest} topics`) && shortCard.includes(`3 to ${mediumFewest} in all`), shortCard.slice(0, 600));
const sizeRule = ai.courseSizeRule('auto');
ok('D. the phase plan is offered "small", never "short", for its smallest size',
    sizeRule.keys === 'small, standard or full' && /"small"/.test(sizeRule.rule) && !/"short"/.test(sizeRule.rule), sizeRule.keys);

// Last, since an accepted press starts a run (it stops at the model check:
// no model is set up here).
console.log('\nA. (continued) pressing Continue on a course a run in phases left unfinished');
for (const name of names(c => c.leftByRun)) {
    activate.run(ID[name]);
    const r = await api('POST', '/api/ai/continue-creation', { projectId: ID[name] });
    ok(`A. ${name}: Continue is accepted`, r.status === 200 && !r.text.includes('nothing left to write'), `${r.status} ${r.text.slice(0, 200)}`);
}
// A second press on a course in phases a run finished (a page opened before
// it ended) is not an error, and leaves the course as it was.
const liveRows = appDb.prepare('SELECT id, parent_id, title FROM live_nodes WHERE project_id = ? ORDER BY id');
for (const name of names(c => !c.leftByRun && c.phases)) {
    const before = JSON.stringify(liveRows.all(ID[name]));
    activate.run(ID[name]);
    const r = await api('POST', '/api/ai/continue-creation', { projectId: ID[name] });
    ok(`A. ${name}: Continue on a finished course in phases is accepted and writes nothing`,
        r.status === 200 && !r.text.includes('nothing left to write') && JSON.stringify(liveRows.all(ID[name])) === before
            && row(ID[name]).creation_finished === 1,
        `${r.status} ${r.text.slice(0, 200)} ${row(ID[name]).creation_finished}`);
}

server.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
