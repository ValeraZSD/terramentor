// tools/node-embedding-gates.mjs — checks the topic-embedding layer end to end.
//
// Run:  node tools/node-embedding-gates.mjs
//
// Why this exists: server/nodeEmbeddings.js is the layer mastery transfer and
// the atlas view are both built on, and almost everything that can go wrong in
// it goes wrong SILENTLY. A stale vector still returns a confident neighbour. A
// vector left behind by a deleted topic still matches. A sweep that re-embeds
// the whole curriculum on every call still produces correct answers — it just
// pins the model forever. None of that raises an error, so it needs assertions.
//
// It runs against a throwaway DB and a stub HTTP server speaking Ollama's
// /api/embed, which maps text into a tiny hand-built 4-d topic space. So no
// model is called, the run is deterministic and fast, and the real code path —
// batching, unit-normalisation, the vec0 BigInt rowid, KNN, the L2→cosine
// conversion — is exercised rather than mocked.
//
// Run it after touching server/nodeEmbeddings.js or the vec-table lifecycle in
// server/embeddings.js.

import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const scratch = mkdtempSync(join(tmpdir(), 'node-emb-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
// …and VAULT_ROOT, or the blob store resolves to the learner's real server/vault.
process.env.VAULT_ROOT = join(scratch, 'vault');

// ---- stub embedding provider ------------------------------------------------
// A 4-d space: [wave, calculus, cooking, other]. Two curricula describing the
// same physics land in the same corner; a cooking course does not. Ordered —
// the first pattern that matches wins.
const SPACE = [
    [/fourier|integral|sinusoid/i, [0.2, 1, 0, 0]],
    [/standing wave|staande golv|golfpatroon|antinode/i, [1, 0.2, 0, 0]],
    [/knead|dough|bread/i, [0, 0, 1, 0]],
];
let dims = 4;                       // switched later to test a model-dimension change
let embedCalls = 0, embedTexts = 0;
const vecFor = (text) => {
    const base = SPACE.find(([re]) => re.test(text))?.[1] ?? [0.25, 0.25, 0.25, 0.25];
    return dims === 4 ? base.slice() : [...base, ...Array(dims - 4).fill(0)];
};
const stub = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
        const { input } = JSON.parse(body || '{}');
        const texts = Array.isArray(input) ? input : [input];
        embedCalls++; embedTexts += texts.length;
        res.setHeader('content-type', 'application/json');
        // A model that is up but keeps refusing one input ("busy"), for the
        // self-healing section's attempt cap.
        if (texts.some(t => /always-busy/.test(t))) { res.statusCode = 503; return res.end('{"error":"busy"}'); }
        res.end(JSON.stringify({ embeddings: texts.map(vecFor) }));
    });
});
await new Promise(r => stub.listen(0, '127.0.0.1', r));
const stubUrl = `http://127.0.0.1:${stub.address().port}`;

// ---- boot -------------------------------------------------------------------
const B = new URL('../server/', import.meta.url).href;
const { default: db, vecAvailable } = await import(B + 'database.js');
const {
    syncNodeEmbeddings, similarNodes, searchNodesSemantic,
    nodeEmbeddingStats, pendingNodes, nodeEmbedText,
} = await import(B + 'nodeEmbeddings.js');

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};

if (!vecAvailable) {
    // Not a failure: the whole feature degrades to nothing without sqlite-vec,
    // and that is a supported build. But this file can't assert anything.
    console.log('SKIPPED: sqlite-vec is not available on this build — nothing to check.');
    await new Promise(r => stub.close(r));
    try { db.close(); } catch { }
    try { rmSync(scratch, { recursive: true, force: true }); } catch { }
    process.exit(0);
}

const setSetting = db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?)
                               ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
setSetting.run('ai_ollama_url', stubUrl);
setSetting.run('embedding_model', 'stub-embed');
setSetting.run('embedding_provider', 'ollama');

// database.js seeds a tutorial project, so counts are relative to it.
const seeded = db.prepare(`SELECT COUNT(*) c FROM nodes WHERE is_note = 0`).get().c;

const mkProject = (name) => db.prepare('INSERT INTO projects (name) VALUES (?)').run(name).lastInsertRowid;
const mkNode = (pid, title, description = '', parent = null, isNote = 0) =>
    db.prepare('INSERT INTO nodes (project_id, parent_id, title, description, is_note) VALUES (?,?,?,?,?)')
        .run(pid, parent, title, description, isNote).lastInsertRowid;

const physics = mkProject('TU/e Physics Prep');
const dutch = mkProject('Natuurkunde VWO');
const cooking = mkProject('Sourdough');

const pWaves = mkNode(physics, 'Waves');
const nStanding = mkNode(physics, 'Standing Waves', 'Nodes, antinodes and the harmonic series in a pipe.', pWaves);
const nFourier = mkNode(physics, 'Fourier Series', 'Decomposing a signal into an integral of sinusoids.', pWaves);
const nNote = mkNode(physics, 'Reading: harmonic tables', 'standing wave reference material', nStanding, 1);
const nDutch = mkNode(dutch, 'Staande golven', 'Knopen en buiken in een golfpatroon.');
const nBread = mkNode(cooking, 'Kneading', 'Develop gluten by kneading the dough.');
const nDeep = mkNode(physics, 'Worked example: a closed pipe', 'A pipe closed at one end.', nStanding);

// ---- what gets embedded -----------------------------------------------------
// This string IS the topic's position in the space: the atlas, mastery transfer
// and semantic topic search are all downstream of it. Many topics carry no
// Overview at all, so what stands in for a missing one decides where they land.
console.log('\n--- the embedded text ---');
const rowFor = (id) => db.prepare(`SELECT n.id, n.title, n.description, p.title AS parent_title
                                   FROM nodes n LEFT JOIN nodes p ON p.id = n.parent_id
                                   WHERE n.id = ?`).get(id);

const text = nodeEmbedText(rowFor(nStanding));
check('the parent title disambiguates a topic', text.startsWith('Waves › Standing Waves'), text);
// The project name is the one string guaranteed to differ between two curricula
// teaching the same thing — including it would separate exactly the pairs this
// layer exists to find.
check('the project name is NOT part of the embedded text', !/TU\/e Physics Prep/.test(text));

// Curriculum numbering is boilerplate shared by every topic in one course and by
// nothing outside it, so leaving it in pulls same-course topics together and
// pushes apart the cross-course twins this layer exists to find.
const numbered = mkNode(physics, 'Module 9.5: Resonance in Pipes', 'Standing waves in an open pipe.', pWaves);
const numberedText = nodeEmbedText(rowFor(numbered));
check('curriculum numbering is stripped from the embedded text',
    numberedText.includes('Resonance in Pipes') && !numberedText.includes('Module 9.5'), numberedText);
check(`...from the PARENT title too, not just the topic own`,
    nodeEmbedText({ title: 'Beats', description: '', parent_title: '7.3 — Wave Interference' })
        === 'Wave Interference › Beats');

// A deeper chain measures WORSE: the
// grandparent is one more layer of one course's scaffolding, which is the thing
// this text exists not to encode.
check('the chain stops at the immediate parent',
    !nodeEmbedText(rowFor(nStanding)).includes('›  ›')
    && nodeEmbedText({ title: 'C', description: '', parent_title: 'B', grandparent_title: 'A' }) === 'B › C');

// ---- reconcile --------------------------------------------------------------
console.log('\n--- reconcile ---');
const topicCount = () => db.prepare('SELECT COUNT(*) c FROM nodes WHERE is_note = 0').get().c;
check('notes are excluded from the topic space', pendingNodes().length === topicCount(),
    `${pendingNodes().length} pending for ${topicCount()} topics`);
await syncNodeEmbeddings();
check('nothing is pending after a sweep', pendingNodes().length === 0);
check('the sweep batches (one request, not one per topic)', embedCalls === 1, `${embedCalls} calls`);
check('one vector per topic', db.prepare('SELECT COUNT(*) c FROM vec_nodes').get().c === topicCount());

const before = embedTexts;
await syncNodeEmbeddings();
// This is the assertion that keeps "sync often" honest: callers fire it from
// every node write, so a sweep with no drift must cost nothing.
check('a clean sweep costs ZERO model calls', embedTexts === before);

console.log('\n--- drift ---');
db.prepare('UPDATE nodes SET description = ? WHERE id = ?').run('A rewritten overview.', nFourier);
check('an edited Overview registers as drift', pendingNodes().length === 1);
// Renaming a parent drifts every topic that names it. Asserted as the actual
// set rather than a count, because a count that happens to match is not
// evidence that the right rows moved.
db.prepare('UPDATE nodes SET title = ? WHERE id = ?').run('Wave Phenomena', pWaves);
const drifted = new Set(pendingNodes().map(r => r.id));
check('renaming a parent drifts its children too', drifted.has(nStanding) && drifted.has(nFourier),
    `${[...drifted].join(',')}`);
// ...but NOT its grandchildren: the chain stops at the immediate parent, which
// is the depth that measured best.
check('and stops there — a grandchild does not name it', !drifted.has(nDeep),
    `${[...drifted].join(',')}`);
await syncNodeEmbeddings();
check('drift clears after a sweep', pendingNodes().length === 0);

// ---- neighbours -------------------------------------------------------------
console.log('\n--- neighbours ---');
const near = await similarNodes(nStanding, { limit: 5 });
check('a topic is never its own neighbour', !near.some(r => r.id === nStanding));
check('notes never surface as neighbours', !near.some(r => r.id === nNote));
check('the cross-language twin is the closest topic', near[0]?.id === nDutch, `got ${near[0]?.title}`);
check('an identical-meaning pair scores ~1.0', near[0]?.similarity > 0.99, `got ${near[0]?.similarity}`);
check('an unrelated subject falls below the similarity floor', !near.some(r => r.id === nBread));
check('neighbours carry their project (the atlas needs it)', near.every(r => r.project_name));
check('crossProjectOnly drops same-project hits',
    (await similarNodes(nStanding, { crossProjectOnly: true })).every(r => r.project_id !== physics));

// The query mastery transfer will actually issue.
// The same score with no answers behind it is a seed, not a proof, and a twin
// that was only ever seeded must not hand a head start on.
db.prepare('INSERT INTO node_mastery (node_id, mastery_score, total_attempts) VALUES (?, 0.92, 0)').run(nDutch);
check('masteredOnly skips a twin whose score is only a seed',
    (await similarNodes(nStanding, { crossProjectOnly: true, masteredOnly: true, threshold: 0.85 })).length === 0);
db.prepare('UPDATE node_mastery SET total_attempts = 10, correct_attempts = 10 WHERE node_id = ?').run(nDutch);
const proven = await similarNodes(nStanding, { crossProjectOnly: true, masteredOnly: true, threshold: 0.85 });
check('masteredOnly keeps only proven twins', proven.length === 1 && proven[0].id === nDutch, `got ${proven.length}`);
check('a neighbour carries its mastery score', proven[0]?.mastery_score === 0.92);
db.prepare('UPDATE node_mastery SET mastery_score = 0.4 WHERE node_id = ?').run(nDutch);
check('an unproven twin is filtered out',
    (await similarNodes(nStanding, { masteredOnly: true, threshold: 0.85 })).length === 0);

console.log('\n--- free-text topic search ---');
const hits = await searchNodesSemantic('standing wave antinodes', { limit: 5 });
check('free text finds the right topics', [nStanding, nDutch].includes(hits[0]?.id),
    JSON.stringify(hits.map(h => h.title)));
check('projectId scopes the search',
    (await searchNodesSemantic('kneading dough', { projectId: cooking }))[0]?.id === nBread);

// ---- lifecycle --------------------------------------------------------------
console.log('\n--- lifecycle ---');
db.prepare('UPDATE nodes SET is_note = 1 WHERE id = ?').run(nBread);
await syncNodeEmbeddings();
check('a topic converted into a note loses its vector',
    !db.prepare('SELECT 1 FROM vec_nodes WHERE rowid = ?').get(nBread));

// The case a sidecar-driven sweep is structurally blind to: node_embeddings has
// a real FK, so deleting the node deletes the very row that would have told the
// sweep to drop the vector. vec_nodes must be swept against `nodes` directly.
db.prepare('DELETE FROM nodes WHERE id = ?').run(nDutch);
await syncNodeEmbeddings();
check('a DELETED topic loses its vector (FK cascade hides the bookkeeping row)',
    !db.prepare('SELECT 1 FROM vec_nodes WHERE rowid = ?').get(nDutch));
const stats = nodeEmbeddingStats();
check('stats agree with the store', stats.pending === 0 && stats.vectors === stats.indexed, JSON.stringify(stats));

// ---- model changes ----------------------------------------------------------
console.log('\n--- model changes ---');
setSetting.run('embedding_model', 'other-embed');
// Two models can share a dimension while their spaces have nothing to do with
// each other, so the model is part of a vector's identity, not just the dim.
check('switching model at the SAME dimension drifts every topic',
    pendingNodes().length === stats.indexed, `got ${pendingNodes().length}`);
await syncNodeEmbeddings();
check('re-embedded under the new model', pendingNodes().length === 0);

// A dimension change means every stored vector is meaningless — including the
// vault's. A rebuild that only remembered vec_chunks would leave the other
// table holding vectors from the previous model's space.
const docId = db.prepare(`INSERT INTO documents (project_id, title, content, status)
                          VALUES (?, 'doc', 'text', 'ready')`).run(physics).lastInsertRowid;
db.prepare(`INSERT INTO document_chunks (document_id, chunk_index, content) VALUES (?, 0, 'chunk')`).run(docId);
const { indexDocument } = await import(B + 'embeddings.js');
indexDocument(docId);
await syncNodeEmbeddings();   // same chain — this awaits the document job too
check('the vault indexed alongside the topics', db.prepare('SELECT COUNT(*) c FROM vec_chunks').get().c === 1);

const liveTopics = db.prepare('SELECT COUNT(*) c FROM nodes WHERE is_note = 0').get().c;
dims = 8;
setSetting.run('embedding_model', 'bigger-embed');
await syncNodeEmbeddings();
check('a dimension change rebuilds vec_nodes at the new size',
    db.prepare('SELECT COUNT(*) c FROM vec_nodes').get().c === liveTopics,
    `got ${db.prepare('SELECT COUNT(*) c FROM vec_nodes').get().c} of ${liveTopics}`);
// vec_chunks is dropped, not emptied — it is recreated lazily at the new
// dimension by the next document index.
check('...and drops the vault vectors too, rather than leaving a stale space',
    !db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='vec_chunks'`).get());
check('...and resets the document that claimed to be indexed',
    db.prepare('SELECT embedding_status s FROM documents WHERE id = ?').get(docId).s === null);
check('a neighbour lookup still works in the new space',
    (await similarNodes(nStanding, { limit: 3 })).length > 0);

// The VAULT at the same dimension. Nothing on a document chunk says which model
// wrote it, so a same-size swap must not leave every chunk vector in place and
// rank the new model's queries against the old model's space.
{
    const emb = await import(B + 'embeddings.js');
    emb.indexDocument(docId);
    await syncNodeEmbeddings();
    check('vault re-indexed at the new size', db.prepare('SELECT COUNT(*) c FROM vec_chunks').get().c === 1);
    check('the store records which model wrote it', db.prepare(`SELECT value v FROM settings WHERE key='embedding_space'`).get()?.v === 'ollama:bigger-embed');
    const before = embedTexts;
    const r = emb.setEmbeddingSettings({ model: 'same-size-embed' });
    check('changing the model queues the indexed documents again', r.reindexQueued === 1, JSON.stringify(r));
    check('...and until they land, the old vectors are stale', emb.storedSpaceIsStale());
    check('...so a vault search does not rank the new model against the old space',
        (await emb.semanticSearch('chunk', { projectId: physics })).length === 0);
    await syncNodeEmbeddings();
    check('after the re-index the store is in the new space', !emb.storedSpaceIsStale()
        && db.prepare(`SELECT value v FROM settings WHERE key='embedding_space'`).get()?.v === 'ollama:same-size-embed');
    check('...the chunk was embedded again by the new model', embedTexts > before
        && db.prepare('SELECT COUNT(*) c FROM vec_chunks').get().c === 1
        && db.prepare('SELECT embedding_status s FROM documents WHERE id = ?').get(docId).s === 'indexed');
    check('...and search answers again', (await emb.semanticSearch('chunk', { projectId: physics })).length === 1);
    check('the unchanged model queues nothing', !emb.setEmbeddingSettings({ model: 'same-size-embed' }).reindexQueued);
}

// ---- degraded ---------------------------------------------------------------
console.log('\n--- degraded (no embedding model) ---');
await new Promise(r => stub.close(r));
db.prepare('UPDATE nodes SET description = ? WHERE id = ?').run('changed while the model is down', nStanding);
const { listTasks: shownTasks } = await import(B + 'tasks.js');
const mapped = () => shownTasks().filter(t => t.kind === 'embed').map(t => `${t.id} ${t.label} ${t.status}`);
const mappedBefore = mapped();
const res = await syncNodeEmbeddings();
check('an unreachable model embeds nothing', res.embedded === 0);
// It said "Mapping 4 topics · Finished" to somebody who had connected no model.
check('...and the task dock does not say it finished', mapped().every(t => mappedBefore.includes(t)), mapped().filter(t => !mappedBefore.includes(t)).join('; '));
check('and records the topic as unavailable',
    db.prepare('SELECT status s FROM node_embeddings WHERE node_id = ?').get(nStanding)?.s === 'unavailable');
// A failed topic must never be recorded with a real hash, or it would look
// current forever and never be retried.
check('a failed topic stays pending — retried, not silently marked done',
    pendingNodes().some(n => n.id === nStanding));
check('similarNodes still answers from the vectors it already has',
    Array.isArray(await similarNodes(nFourier)));

// ---- the vault heals itself -------------------------------------------------
// A document added while no model answered was marked 'unavailable' and stayed
// that way until someone found "Re-index all". It must be picked up again the
// moment an embedding call succeeds, with no polling and no call of its own.
console.log('\n--- the vault heals itself ---');
{
    const emb = await import(B + 'embeddings.js');
    const status = (id) => db.prepare('SELECT embedding_status s FROM documents WHERE id = ?').get(id)?.s;
    const mkDoc = (title, chunk, embeddingStatus = null) => {
        const id = db.prepare(`INSERT INTO documents (project_id, title, content, status, embedding_status)
                               VALUES (?, ?, 'text', 'ready', ?)`).run(physics, title, embeddingStatus).lastInsertRowid;
        db.prepare(`INSERT INTO document_chunks (document_id, chunk_index, content) VALUES (?, 0, ?)`).run(id, chunk);
        return id;
    };
    const settle = () => syncNodeEmbeddings();   // the one chain: awaits every job queued before it

    // The stub is still closed from the section above.
    const offline = mkDoc('added offline', 'standing wave chunk added while the model was down');
    emb.indexDocument(offline);
    await settle();
    check('a document indexed with no model is marked unavailable', status(offline) === 'unavailable', status(offline));
    const broken = mkDoc('genuine error', 'kneading chunk', 'error');
    const stuck = mkDoc('left pending by a restart', 'fourier chunk', 'pending');

    await new Promise(r => stub.listen(new URL(stubUrl).port, '127.0.0.1', r));
    db.prepare('UPDATE nodes SET description = ? WHERE id = ?').run('the model is back', nStanding);
    await settle();      // a topic sweep succeeds…
    await settle();      // …and the documents it queued run after it
    check('the first successful embedding re-indexes the unavailable document', status(offline) === 'indexed', status(offline));
    check('...and one a restart left pending', status(stuck) === 'indexed', status(stuck));
    check('a genuine error is left for the learner to retry', status(broken) === 'error', status(broken));

    const queuedNow = mkDoc('already on the chain', 'integral chunk');
    emb.indexDocument(queuedNow);
    const r = emb.healDocuments();
    check('a heal does not queue a document already on the chain', r.queued === 0, JSON.stringify(r));
    await settle();
    check('...which still lands once', status(queuedNow) === 'indexed', status(queuedNow));

    const calls = embedCalls;
    check('a heal with nothing to heal queues nothing', emb.healDocuments().queued === 0);
    await settle();
    check('...and calls no model', embedCalls === calls, `${embedCalls - calls} calls`);

    setSetting.run('embedding_enabled', 'false');
    const off = mkDoc('switched off', 'dough chunk', 'unavailable');
    check('nothing heals while semantic search is switched off', emb.healDocuments().queued === 0);
    setSetting.run('embedding_enabled', 'true');
    check('...and it heals once switched back on', emb.healDocuments().queued === 1);
    await settle();
    check('...to indexed', status(off) === 'indexed', status(off));

    // Added while switched off, it waits as 'pending'. Nothing was left to heal
    // before, so only that document can make the next success heal.
    emb.healDocuments();
    await settle();
    setSetting.run('embedding_enabled', 'false');
    const whileOff = mkDoc('added while switched off', 'resonance chunk added while semantic search was off');
    emb.indexDocument(whileOff);
    await settle();
    check('a document added while switched off waits as pending', status(whileOff) === 'pending', status(whileOff));
    setSetting.run('embedding_enabled', 'true');
    db.prepare('UPDATE nodes SET description = ? WHERE id = ?').run('switched back on', nStanding);
    await settle();
    await settle();
    check('...and the first success once it is back on indexes it', status(whileOff) === 'indexed', status(whileOff));

    // A model that answers others but keeps refusing one document must not be
    // asked about it after every success for the rest of the session.
    const busy = mkDoc('refused every time', 'always-busy chunk');
    emb.indexDocument(busy);
    await settle();
    check('a refused document is marked unavailable', status(busy) === 'unavailable', status(busy));
    let healed = 0;
    for (let i = 0; i < 6; i++) { healed += emb.healDocuments().queued; await settle(); }
    check('a document refused again and again is retried a bounded number of times', healed > 0 && healed < 6, `retried ${healed} times`);
    check('Re-index all still reaches it', emb.reindexAll().queued >= 1);
    await settle();

    await new Promise(r => stub.close(r));
}

// ---- a connection that has no embeddings ------------------------------------
// Anthropic and a ChatGPT plan answer chat but have no embeddings route, so
// openAIEmbeddingTarget refuses before any request is made. That is "no model",
// like Ollama being down: the document waits as unavailable and the task dock
// shows no failure. Read as a genuine error, every short course made on an
// Anthropic connection left a red "Indexing … failed" chip in the dock.
console.log('\n--- a connection that has no embeddings ---');
{
    const emb = await import(B + 'embeddings.js');
    const { listTasks } = await import(B + 'tasks.js');
    const status = (id) => db.prepare('SELECT embedding_status s FROM documents WHERE id = ?').get(id)?.s;
    const settle = () => syncNodeEmbeddings();
    setSetting.run('embedding_provider', 'openai');
    for (const format of ['anthropic', 'chatgpt']) {
        setSetting.run('ai_api_format', format);
        const title = `added on the ${format} wire`;
        const id = db.prepare(`INSERT INTO documents (project_id, title, content, status) VALUES (?, ?, 'text', 'ready')`)
            .run(physics, title).lastInsertRowid;
        db.prepare(`INSERT INTO document_chunks (document_id, chunk_index, content) VALUES (?, 0, 'compound interest chunk')`).run(id);
        const calls = embedCalls;
        emb.indexDocument(id);
        await settle();
        check(`a document added on the ${format} wire waits as unavailable, not as an error`, status(id) === 'unavailable', status(id));
        const shown = listTasks().filter(t => t.kind === 'embed' && t.labelParams?.title === title);
        check('...and the task dock shows neither a failure nor "Finished" for it', shown.length === 0, shown.map(t => `${t.status}: ${t.errorMessage ?? ''}`).join('; '));
        check('...and no request was made', embedCalls === calls, `${embedCalls - calls} calls`);
    }
    db.prepare(`DELETE FROM settings WHERE key = 'ai_api_format'`).run();
    setSetting.run('embedding_provider', 'ollama');
}

// ---- the picker's list: the endpoint's EMBEDDING models ---------------------
// OpenRouter for chat, the embedding field on the built-in Ollama default, and
// a picker offering only chat models would leave the atlas undrawn. The list must be the endpoint's embedding catalogue, read
// from either shape, and never a chat model.
console.log('\n--- the embedding catalogue ---');
{
    const emb = await import(B + 'embeddings.js');
    const CHAT = { id: 'some/chat-model', architecture: { output_modalities: ['text'] } };
    const EMBED = { id: 'some/embed-8b', architecture: { output_modalities: ['embeddings'] } };
    const BARE = { id: 'some/unlabelled' };
    check('a general list keeps only entries that SAY they embed',
        JSON.stringify(emb.embeddingModelIds({ data: [CHAT, EMBED, BARE, EMBED] })) === '["some/embed-8b"]');
    check('a dedicated list keeps every entry, once',
        JSON.stringify(emb.embeddingModelIds({ data: [BARE, EMBED, BARE] }, { dedicated: true })) === '["some/unlabelled","some/embed-8b"]');
    check('junk is an empty list, not a throw',
        [null, {}, { data: 'x' }, { data: [null, 7, { id: '' }] }].every(j => emb.embeddingModelIds(j).length === 0));

    // End to end against a stub endpoint: one that publishes the dedicated
    // route, one that only labels its general list, one that has neither.
    let shape = 'dedicated';
    const asked = [];
    const cat = http.createServer((req, res) => {
        asked.push(req.url);
        res.setHeader('content-type', 'application/json');
        if (shape === 'dedicated' && req.url === '/v1/embeddings/models') return res.end(JSON.stringify({ data: [EMBED] }));
        if (shape === 'labelled' && req.url.startsWith('/v1/models')) return res.end(JSON.stringify({ data: [CHAT, EMBED] }));
        res.statusCode = 404; res.end('{}');
    });
    await new Promise(r => cat.listen(0, '127.0.0.1', r));
    setSetting.run('ai_provider', 'openai');
    setSetting.run('ai_openai_base_url', `http://127.0.0.1:${cat.address().port}/v1`);
    setSetting.run('embedding_provider', 'auto');
    const a = await emb.listEmbeddingModels();
    check('a router\'s dedicated embeddings list is offered', a.available && a.models.join() === 'some/embed-8b' && a.provider === 'openai');
    shape = 'labelled';
    const b = await emb.listEmbeddingModels();
    check('…or its general list, filtered to what embeds', b.available && b.models.join() === 'some/embed-8b');
    shape = 'none';
    const c = await emb.listEmbeddingModels();
    check('an endpoint with neither says unavailable (the picker keeps the general list)', !c.available && c.models.length === 0);
    check('only the configured endpoint was asked', asked.every(u => u.startsWith('/v1/')));
    setSetting.run('embedding_provider', 'ollama');
    const d = await emb.listEmbeddingModels();
    check('embeddings on Ollama ask nothing of the chat endpoint', !d.available && d.provider === 'ollama');
    await new Promise(r => cat.close(r));
}

// ---- the model nobody chose -------------------------------------------------
// Even with the right list on screen, a learner who never opens Settings is
// left on an Ollama name OpenRouter does not serve, and the atlas stays undrawn. On OpenRouter the app picks; a model
// the learner picked is never overridden; nothing else changes.
console.log('\n--- the default nobody chose ---');
{
    const emb = await import(B + 'embeddings.js');
    const dropSetting = db.prepare('DELETE FROM settings WHERE key = ?');
    const ROUTER = 'https://openrouter.ai/api/v1';
    const cfgWith = ({ chat, base, embProvider, model }) => {
        setSetting.run('ai_provider', chat);
        setSetting.run('ai_openai_base_url', base);
        setSetting.run('embedding_provider', embProvider);
        if (model) setSetting.run('embedding_model', model); else dropSetting.run('embedding_model');
        return emb.getEmbeddingConfig();
    };
    const hosted = emb.HOSTED_EMBEDDING_DEFAULT;
    check('a hosted default exists, and it is not the Ollama one',
        typeof hosted === 'string' && hosted.includes('/') && hosted !== 'nomic-embed-text', String(hosted));

    let c = cfgWith({ chat: 'openai', base: ROUTER, embProvider: 'auto', model: null });
    check('chat on OpenRouter, nothing chosen → the app picks the hosted default',
        c.model === hosted && c.modelIsDefault === true, `${c.model} default=${c.modelIsDefault}`);
    check('…and the space a vector would be written in says so', emb.embeddingSpace() === `openai:${hosted}`, emb.embeddingSpace());
    for (const base of ['https://openrouter.ai/api/v1/', 'https://OpenRouter.ai/api/v1/chat/completions', 'https://openrouter.ai']) {
        c = cfgWith({ chat: 'openai', base, embProvider: 'auto', model: null });
        check(`the router is recognised however its URL was typed (${base})`, c.model === hosted, c.model);
    }
    c = cfgWith({ chat: 'ollama', base: ROUTER, embProvider: 'openai', model: null });
    check('embeddings forced onto OpenRouter while chat is local → the hosted default too', c.model === hosted, c.model);

    c = cfgWith({ chat: 'openai', base: ROUTER, embProvider: 'auto', model: 'some/picked-embed' });
    check('a model the learner picked is never overridden', c.model === 'some/picked-embed' && c.modelIsDefault === false, c.model);
    c = cfgWith({ chat: 'openai', base: ROUTER, embProvider: 'auto', model: 'nomic-embed-text' });
    check('…not even a picked Ollama name (the picker warns instead)', c.model === 'nomic-embed-text' && c.modelIsDefault === false, c.model);

    c = cfgWith({ chat: 'openai', base: ROUTER, embProvider: 'ollama', model: null });
    check('chat on OpenRouter, embeddings on Ollama → the Ollama default, unchanged', c.model === 'nomic-embed-text' && c.modelIsDefault === true, c.model);
    c = cfgWith({ chat: 'ollama', base: ROUTER, embProvider: 'auto', model: null });
    check('all local → the Ollama default, unchanged', c.model === 'nomic-embed-text', c.model);
    for (const base of ['http://127.0.0.1:8888/v1', 'https://api.openai.com/v1', 'https://openrouter.ai.evil.example/v1', 'https://notopenrouter.ai/v1', 'not a url']) {
        c = cfgWith({ chat: 'openai', base, embProvider: 'auto', model: null });
        check(`any other OpenAI-compatible endpoint keeps today's default (${base})`, c.model === 'nomic-embed-text', c.model);
    }
    // Back to the stub provider for anything that runs after this block.
    cfgWith({ chat: 'ollama', base: ROUTER, embProvider: 'ollama', model: 'stub-embed' });
}

// Close before deleting: Windows refuses to unlink a file SQLite still has open.
try { db.close(); } catch { }
try { rmSync(scratch, { recursive: true, force: true }); } catch { }

// ---- mean-centred similarity (pure) -----------------------------------------
console.log('\n--- centred cosine ---');
{
    const { centredCosine, MIN_CENTRE_TOPICS } = await import(new URL('../server/nodeEmbeddings.js', import.meta.url).href);
    const mean = [0.5, 0.5, 0];
    // Two vectors that share the mean direction and differ only off it.
    const a = [0.6, 0.4, 0.1], b = [0.4, 0.6, 0.1];
    const raw = (x, y) => { let d = 0, nx = 0, ny = 0; for (let i = 0; i < x.length; i++) { d += x[i] * y[i]; nx += x[i] * x[i]; ny += y[i] * y[i]; } return d / Math.sqrt(nx * ny); };
    check('raw cosine is dominated by the shared direction', raw(a, b) > 0.9, raw(a, b).toFixed(3));
    check('centred cosine sees only the difference (these two point opposite ways off the mean)', centredCosine(a, b, mean) < 0, centredCosine(a, b, mean).toFixed(3));
    check('a vector with itself is 1 after centring', Math.abs(centredCosine(a, a, mean) - 1) < 1e-12);
    check('a vector AT the mean has no direction and scores 0, not NaN', centredCosine([0.5, 0.5, 0], a, mean) === 0);
    check('centring only switches on for a library large enough to have a baseline', Number.isInteger(MIN_CENTRE_TOPICS) && MIN_CENTRE_TOPICS >= 100);
}

console.log(`\n${pass} passed, ${fail} failed`);
// exitCode rather than process.exit(): a hard exit races libuv's teardown of
// the stub server on Windows and can abort *after* the results have printed.
process.exitCode = fail ? 1 : 0;
