// tools/search-provider-gates.mjs — the search-provider security boundary.
//
// Run:  node tools/search-provider-gates.mjs
//       node tools/search-provider-gates.mjs --client <copy of src/utils/searchProviders.ts>
//       (the query half against another copy; it must sit in src/utils/ for its imports)
//
// `validateUrlTemplate` is the only real attack surface in a declarative provider:
// its output goes straight into an `href`. A `javascript:` URL there is script
// execution in the app's own origin, which would defeat the entire point of a
// a feature that "cannot run code". These assertions are cheap and they are the
// difference between that claim being true and being a comment.

import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const scratch = mkdtempSync(join(tmpdir(), 'provider-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
// …and VAULT_ROOT, or the blob store resolves to the learner's real server/vault.
process.env.VAULT_ROOT = join(scratch, 'vault');

const B = new URL('../server/', import.meta.url).href;
const {
    validateManifest, validateUrlTemplate, buildProviderUrl,
    syncBuiltinProviders, listProviders, saveProvider, deleteProvider, setProviderEnabled,
    BUILTIN_PROVIDERS, RETIRED_BUILTIN_IDS, PROVIDER_ICONS,
} = await import(B + 'searchProviders.js');
const db = (await import(B + 'database.js')).default;

let pass = 0, fail = 0;
const check = (name, got, want) => {
    const ok = got === want;
    ok ? pass++ : fail++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok ? '' : `  (got ${JSON.stringify(got)})`}`);
};

console.log('\n--- hostile URL templates are rejected ---');
const hostile = [
    ['javascript: scheme (script execution in our own origin)', 'javascript:alert(document.cookie)//{query}'],
    ['javascript: with mixed case + whitespace', ' JaVaScRiPt:alert(1)//{query}'],
    ['data: scheme', 'data:text/html,<script>alert(1)</script>{query}'],
    ['vbscript: scheme', 'vbscript:msgbox(1){query}'],
    ['plaintext http', 'http://example.com/search?q={query}'],
    ['embedded credentials', 'https://evil.example@trusted.com/?q={query}'],
    ['no {query} placeholder', 'https://example.com/search'],
    ['unknown placeholder', 'https://example.com/?q={query}&k={apikey}'],
    ['not a URL at all', 'not a url {query}'],
    ['no real hostname', 'https://localhost/?q={query}'],
    // A browser reads each of these as another site than the one it seems to name.
    ['a backslash: the browser ends the host there', 'https://evil.example\\.wikipedia.org/?q={query}'],
    ['a backslash after the host', 'https://evil.example\\@trusted.com/?q={query}'],
    ['a tab inside the host, which the browser drops', 'https://trusted.com\t.evil.example/?q={query}'],
    ['a line break in the address', 'https://trusted.com/\n?q={query}'],
    ['an escaped host', 'https://evil%2Eexample/?q={query}'],
    ['no slashes before the host', 'https:evil.example/?q={query}'],
    ['three of them', 'https:///evil.example/?q={query}'],
    ['empty', ''],
];
for (const [name, tpl] of hostile) check(name, validateUrlTemplate(tpl).ok, false);

console.log('\n--- legitimate templates are accepted ---');
for (const [name, tpl] of [
    ['plain https search', 'https://www.youtube.com/results?search_query={query}'],
    ['fragment-based', 'https://pubchem.ncbi.nlm.nih.gov/#query={query}'],
    ['{lang} in the hostname', 'https://{lang}.wikipedia.org/w/index.php?search={query}'],
    ['multiple params', 'https://example.com/s?q={query}&hl={lang}&safe=on'],
]) check(name, validateUrlTemplate(tpl).ok, true);

console.log('\n--- manifest validation ---');
const base = {
    id: 'test-provider', kind: 'search_provider', label: 'Test',
    icon: 'search', urlTemplate: 'https://example.com/?q={query}', surfaces: ['topic'],
};
check('a good manifest passes', validateManifest(base).ok, true);
check('missing id fails', validateManifest({ ...base, id: '' }).ok, false);
check('uppercase id fails', validateManifest({ ...base, id: 'BadId' }).ok, false);
check('id with a dot fails', validateManifest({ ...base, id: 'a.b' }).ok, false);
check('id starting with a hyphen fails', validateManifest({ ...base, id: '-x' }).ok, false);
check('unknown kind fails', validateManifest({ ...base, kind: 'exec' }).ok, false);
check('unknown icon fails (no arbitrary icon URLs)', validateManifest({ ...base, icon: 'https://evil/x.png' }).ok, false);
check('over-long label fails', validateManifest({ ...base, label: 'x'.repeat(41) }).ok, false);
// `name` is what the Settings card is titled with; `label` is what the link
// says. A card headed "Look up on Wolfram MathWorld" is the row this replaced.
check('a short name is kept', validateManifest({ ...base, name: 'Test' }).manifest.name, 'Test');
check('over-long name fails', validateManifest({ ...base, name: 'x'.repeat(25) }).ok, false);
check('name is optional', validateManifest(base).ok, true);
check('...and absent rather than empty when omitted',
    validateManifest(base).manifest.name === undefined, true);
check('unknown surface is dropped, not honoured',
    JSON.stringify(validateManifest({ ...base, surfaces: ['topic', 'root'] }).manifest.surfaces), '["topic"]');
check('all-unknown surfaces fails', validateManifest({ ...base, surfaces: ['root'] }).ok, false);
check('a non-object fails', validateManifest('hello').ok, false);
check('an array fails', validateManifest([base]).ok, false);
check('extra fields are stripped, not stored',
    Object.hasOwn(validateManifest({ ...base, exec: 'rm -rf /' }).manifest, 'exec'), false);

console.log('\n--- URL building escapes the query ---');
const m = validateManifest(base).manifest;
check('spaces are encoded', buildProviderUrl(m, { query: 'wave optics' }), 'https://example.com/?q=wave%20optics');
check('a query cannot break out of the parameter',
    buildProviderUrl(m, { query: '&admin=1#' }), 'https://example.com/?q=%26admin%3D1%23');
check('quotes are encoded (no href breakout)',
    buildProviderUrl(m, { query: '"><script>' }), 'https://example.com/?q=%22%3E%3Cscript%3E');
const wiki = validateManifest({ ...base, id: 'w', urlTemplate: 'https://{lang}.wikipedia.org/w/index.php?search={query}' }).manifest;
check('{lang} fills', buildProviderUrl(wiki, { query: 'licht', lang: 'nl' }),
    'https://nl.wikipedia.org/w/index.php?search=licht');
check('{lang} is "en" when no language is given, as on the client',
    buildProviderUrl(wiki, { query: 'licht' }), 'https://en.wikipedia.org/w/index.php?search=licht');
check('…and when the language is empty',
    buildProviderUrl(wiki, { query: 'licht', lang: '' }), 'https://en.wikipedia.org/w/index.php?search=licht');

console.log('\n--- every shipped built-in is itself valid ---');
for (const { manifest } of BUILTIN_PROVIDERS) {
    check(`built-in "${manifest.id}"`, validateManifest(manifest).ok, true);
    // Settings lists these as cards titled by `name`. A built-in that forgets
    // one falls back to its label and reads as a sentence among six brand
    // names — the exact thing the card layout was built to stop.
    check(`built-in "${manifest.id}" names its destination`, !!manifest.name, true);
}

// The fallback lives on the client, so the gate reads it there: without it a
// user-added provider with no `name` renders a blank card title.
const utilSrc = readFileSync(new URL('../src/utils/searchProviders.ts', import.meta.url), 'utf8');
// The label goes through `providerLabel`, which translates a built-in's English
// and returns a learner's own wording untouched — so the fallback is still the
// label, just the readable one.
check('the client falls back to label when name is absent',
    /provider\.name\?\.trim\(\)\s*\|\|\s*providerLabel\(provider\)/.test(utilSrc), true);

// PROVIDER_ICONS (server) and the ICONS map (ExternalSearchButton.tsx) are two
// mirrors of one list, and they fail in opposite, silent directions: a name only
// the server knows renders a fallback magnifier, a name only the client knows is
// rejected on save. Neither throws.
console.log('\n--- the icon allowlist matches what the client bundles ---');
const buttonSrc = readFileSync(new URL('../src/components/ExternalSearchButton.tsx', import.meta.url), 'utf8');
const clientIcons = new Set(
    [...buttonSrc.matchAll(/^\s+'?([a-z-]+)'?:\s*[A-Z]\w+,/gm)].map(m => m[1]),
);
for (const name of PROVIDER_ICONS) check(`client renders "${name}"`, clientIcons.has(name), true);

// Validity is not usefulness: `https://arxiv.org/abs/?searchtype=all&query={query}`
// passed every check above and had never worked once, because /abs/ resolves an
// article IDENTIFIER and answers "Invalid article identifier" for free text. A
// manifest can only be checked mechanically for *shape*, so the one thing worth
// pinning per provider is that {query} lands on that site's SEARCH endpoint.
console.log('\n--- built-in endpoints are search endpoints (not by-id lookups) ---');
const byId = Object.fromEntries(BUILTIN_PROVIDERS.map(b => [b.manifest.id, b.manifest.urlTemplate]));
check('arxiv uses /search/, never /abs/',
    byId.arxiv === 'https://arxiv.org/search/?searchtype=all&query={query}', true);
check('no built-in points at arXiv /abs/',
    Object.values(byId).some(t => t.includes('arxiv.org/abs')), false);
// Wolfram|Alpha needs a computable question, and a topic title is not one — the
// slot is MathWorld, which takes a term. See RETIRED_BUILTIN_IDS.
check('the Wolfram slot is MathWorld, not Wolfram|Alpha input',
    byId.mathworld === 'https://mathworld.wolfram.com/search/?query={query}', true);
check('wolframalpha is no longer shipped', 'wolframalpha' in byId, false);
check('...and is listed as retired', RETIRED_BUILTIN_IDS.includes('wolframalpha'), true);
check('nothing is both shipped and retired',
    RETIRED_BUILTIN_IDS.some(id => id in byId), false);

console.log('\n--- storage lifecycle ---');
syncBuiltinProviders();
const all = listProviders();
check('built-ins are seeded', all.length >= BUILTIN_PROVIDERS.length, true);
check('youtube is on by default (unchanged behaviour)', listProviders({ enabledOnly: true }).some(a => a.id === 'youtube'), true);
check('google is off by default', all.find(a => a.id === 'google').enabled, false);

check('a user provider saves', saveProvider(base).ok, true);
check('it is enabled on save', listProviders().find(a => a.id === 'test-provider').enabled, true);
check('it can be disabled', setProviderEnabled('test-provider', false) && !listProviders().find(a => a.id === 'test-provider').enabled, true);
check('a built-in id cannot be shadowed', saveProvider({ ...base, id: 'youtube' }).ok, false);
check('a built-in cannot be removed', deleteProvider('youtube').ok, false);
check('a user provider can be removed', deleteProvider('test-provider').ok, true);
check('and is gone', listProviders().some(a => a.id === 'test-provider'), false);

// A user's choice must survive an app upgrade that re-syncs manifests.
setProviderEnabled('youtube', false);
syncBuiltinProviders();
check('re-sync preserves a disabled built-in', listProviders().find(a => a.id === 'youtube').enabled, false);

// A withdrawn built-in must actually leave an existing install. Built-ins refuse
// deleteProvider, so without this the learner is stuck with a link we know is
// broken. Simulated by writing the old row back exactly as an upgrade would find
// it, then re-syncing.
db.prepare(`INSERT INTO search_providers (id, kind, manifest, enabled, builtin) VALUES (?, ?, ?, 1, 1)
            ON CONFLICT(id) DO UPDATE SET enabled = 1`).run(
    'wolframalpha', 'search_provider',
    JSON.stringify({
        id: 'wolframalpha', kind: 'search_provider', label: 'Compute on WolframAlpha',
        icon: 'microscope', urlTemplate: 'https://www.wolframalpha.com/input?i={query}',
        surfaces: ['topic'],
    }),
);
check('a stale retired built-in is present before sync', listProviders().some(a => a.id === 'wolframalpha'), true);
syncBuiltinProviders();
check('re-sync deletes a retired built-in', listProviders().some(a => a.id === 'wolframalpha'), false);
check('and leaves the live built-ins alone', listProviders().some(a => a.id === 'arxiv'), true);
setProviderEnabled('youtube', true);
syncBuiltinProviders();
check('re-sync preserves an enabled built-in', listProviders().find(a => a.id === 'youtube').enabled, true);

// A learner's own provider added under an id a later release ships as a
// built-in: the re-sync must leave their row as it is, not swap in the shipped
// manifest and turn it into a built-in they can no longer delete.
{
    const mine = { id: 'mathworld', kind: 'search_provider', label: 'My maths site', icon: 'search', urlTemplate: 'https://maths.example/find?q={query}', surfaces: ['topic'] };
    db.prepare('DELETE FROM search_providers WHERE id = ?').run('mathworld');
    db.prepare('INSERT INTO search_providers (id, kind, manifest, enabled, builtin) VALUES (?, ?, ?, 1, 0)').run('mathworld', 'search_provider', JSON.stringify(mine));
    const staleArxiv = { ...BUILTIN_PROVIDERS.find(p => p.manifest.id === 'arxiv').manifest, urlTemplate: 'https://arxiv.org/abs/{query}' };
    db.prepare('UPDATE search_providers SET manifest = ? WHERE id = ?').run(JSON.stringify(staleArxiv), 'arxiv');
    syncBuiltinProviders();
    const row = db.prepare('SELECT manifest, enabled, builtin FROM search_providers WHERE id = ?').get('mathworld');
    check('re-sync leaves a learner\'s own provider with a shipped id as it was', row.builtin === 0 && row.enabled === 1 && JSON.parse(row.manifest).urlTemplate === mine.urlTemplate, true);
    check('…and still refreshes the built-ins that are built-ins', listProviders().find(a => a.id === 'arxiv').urlTemplate, BUILTIN_PROVIDERS.find(p => p.manifest.id === 'arxiv').manifest.urlTemplate);
    check('…and the learner can still delete theirs', deleteProvider('mathworld').ok, true);
    syncBuiltinProviders();
    check('…after which the shipped one is seeded again', listProviders().find(a => a.id === 'mathworld')?.builtin, true);
}

// ---------------------------------------------------------------------------
// The 0.69 rename, against a database shaped the way an older build left it.
//
// This is a one-way door on a learner's existing library, and it fails in a way that
// is easy to miss: `CREATE TABLE IF NOT EXISTS search_providers` in the schema
// block would happily make an empty table, the rename would then be skipped
// forever, and the learner's own providers plus every enabled/disabled choice
// would sit in an `addons` table nothing reads any more. Screen looks fine; the
// data is stranded. So the order is asserted rather than trusted, in a child
// process because database.js migrates at import time and this one has already
// been imported above.
console.log('\n--- migrating a pre-0.69 database ---');
{
    const old = join(scratch, 'pre069.db');
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
        import Database from 'better-sqlite3';
        process.env.DB_PATH = ${JSON.stringify(old)};
        process.env.VAULT_ROOT = ${JSON.stringify(join(scratch, 'vault'))};
        const seed = new Database(process.env.DB_PATH);
        seed.exec("CREATE TABLE addons (id TEXT PRIMARY KEY, kind TEXT NOT NULL, manifest TEXT NOT NULL, enabled INTEGER DEFAULT 0, builtin INTEGER DEFAULT 0, installed_at DATETIME DEFAULT CURRENT_TIMESTAMP)");
        const ins = seed.prepare('INSERT INTO addons VALUES (?,?,?,?,?,CURRENT_TIMESTAMP)');
        ins.run('pubchem', 'search_provider', JSON.stringify({ id: 'pubchem', kind: 'search_provider', label: 'Find on PubChem', icon: 'microscope', urlTemplate: 'https://pubchem.ncbi.nlm.nih.gov/#query={query}', surfaces: ['topic'] }), 1, 0);
        ins.run('youtube', 'search_provider', JSON.stringify({ id: 'youtube', kind: 'search_provider', label: 'Watch on YouTube', icon: 'youtube', urlTemplate: 'https://www.youtube.com/results?search_query={query}', surfaces: ['topic', 'missed_answer'] }), 0, 1);
        seed.close();

        const db = (await import(${JSON.stringify(B + 'database.js')})).default;
        const m = await import(${JSON.stringify(B + 'searchProviders.js')});
        m.syncBuiltinProviders();
        const all = m.listProviders();
        console.log('@@' + JSON.stringify({
            tables: db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('addons','search_providers')").all().map(r => r.name),
            columns: db.prepare('PRAGMA table_info(search_providers)').all().map(c => c.name),
            user: all.find(p => p.id === 'pubchem') || null,
            youtube: all.find(p => p.id === 'youtube') || null,
        }));
    `], { cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8' });

    const line = (child.stdout || '').split('\n').find(l => l.startsWith('@@'));
    if (!line) {
        check('the migration child ran', String(child.stderr || child.error || '').trim().slice(-400) || 'no output', '');
    } else {
        const r = JSON.parse(line.slice(2));
        check('the old addons table is gone', r.tables.includes('addons'), false);
        check('search_providers exists', r.tables.includes('search_providers'), true);
        check('installed_at became created_at', r.columns.includes('created_at') && !r.columns.includes('installed_at'), true);
        check('a user provider survives the rename', r.user?.label, 'Find on PubChem');
        check('and keeps its enabled flag', r.user?.enabled, true);
        check('a built-in the learner turned OFF stays off', r.youtube?.enabled, false);
        check('and its manifest is re-synced from the shipped one', r.youtube?.builtin, true);
    }
}

// --- the built-in providers' own words are translatable -----------------------
//
// A provider is data the SERVER writes, so its label and description arrive in
// English and cannot be extracted from the client source. `searchProviders.ts`
// mirrors the six built-in ones as `k()` markers and reads them back through
// `t()`; this is the assertion that keeps the two lists in step, so a seventh
// provider added here fails a gate instead of shipping one English line among
// six translated ones.
console.log('\n--- the built-in providers can be read in any language ---');
{
    const client = readFileSync(new URL('../src/utils/searchProviders.ts', import.meta.url), 'utf8');
    const marked = new Set([...client.matchAll(/\bk\(\s*"((?:[^"\\]|\\.)*)"\s*\)/g)]
        .map((m) => JSON.parse(`"${m[1]}"`)));
    const en = JSON.parse(readFileSync(new URL('../src/locales/en.json', import.meta.url), 'utf8'));
    const words = BUILTIN_PROVIDERS.flatMap(({ manifest }) =>
        [manifest.label, manifest.description].filter(Boolean));
    const unmarked = words.filter((w) => !marked.has(w));
    check('every built-in label and description is a k() marker in searchProviders.ts',
        unmarked.join(' | '), '');
    const unlisted = words.filter((w) => !(w in en));
    check('and every one of them is a key in en.json', unlisted.join(' | '), '');
}
// --- a course that teaches a language searches IN that subject ----------------
//
// A title searched alone, in a language course, sends "Alphabet" to YouTube
// and gets every alphabet there is, and "Дифтонги ij/ei, ui" gets Russian
// phonetics. The titles below are from a real library: a Dutch course
// explained in Russian, and a Japanese course made before
// `learning_language` existed (so the rule reads its name).
console.log('\n--- a language course\'s search names the language ---');
{
    const { createRequire } = await import('node:module');
    const { pathToFileURL } = await import('node:url');
    const { writeFileSync } = await import('node:fs');
    const esbuild = createRequire(import.meta.url)('esbuild');
    const stub = join(scratch, 'i18n-stub.js');
    writeFileSync(stub, 'export const k = (s) => s;\nexport default { t: (s) => s };\n');
    const outfile = join(scratch, 'searchProviders.mjs');
    await esbuild.build({
        entryPoints: [process.argv[2] === '--client' ? process.argv[3] : fileURLToPath(new URL('../src/utils/searchProviders.ts', import.meta.url))],
        bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent',
        plugins: [{ name: 'stub-i18n', setup(build) { build.onResolve({ filter: /(^|\/)i18n$/ }, () => ({ path: stub })); } }],
    });
    const { buildQuery, searchOwner } = await import(pathToFileURL(outfile).href);

    const dutchInRussian = { name: 'Нидерландский язык: с нуля до C1', contentLanguage: 'ru', learningLanguage: 'nl' };
    const dutchInEnglish = { name: 'Learn Dutch', contentLanguage: 'en', learningLanguage: 'nl' };
    const japaneseOld = { name: 'Complete Japanese Learning Path', contentLanguage: '', learningLanguage: '' };
    const dutchInDutch = { name: 'Nederlands A2', contentLanguage: 'nl', learningLanguage: '' };
    const physics = { name: 'VWO Physics', contentLanguage: '', learningLanguage: '' };
    const history = { name: 'Dutch history', contentLanguage: 'en', learningLanguage: '' };
    const driving = { name: 'Autorijbewijs B — Theorie-examen', contentLanguage: 'nl', learningLanguage: '' };
    for (const [why, title, context, course, want] of [
        ['a thin title gets the language, not the course name', 'Alphabet', 'Learn Dutch', dutchInEnglish, 'Dutch Alphabet'],
        ['numbering is still stripped first', '1.2 Alphabet', 'Learn Dutch', dutchInEnglish, 'Dutch Alphabet'],
        ['a long title gets it too (Russian course: the name in Russian)', 'Дифтонги ij/ei, ui, ou/au, eu, oe', dutchInRussian.name, dutchInRussian, 'нидерландский Дифтонги ij/ei, ui, ou/au, eu, oe'],
        ['a title that already names it is left alone', 'Нидерландский алфавит и принцип открытого слога', dutchInRussian.name, dutchInRussian, 'Нидерландский алфавит и принцип открытого слога'],
        ['…by another of its names', 'Голландский алфавит', dutchInRussian.name, dutchInRussian, 'Голландский алфавит'],
        ['…in English', 'The Dutch alphabet', 'Learn Dutch', dutchInEnglish, 'The Dutch alphabet'],
        ['a course made before the column: read from its name', 'Learn Hiragana (46 characters)', japaneseOld.name, japaneseOld, 'Japanese Learn Hiragana (46 characters)'],
        ['…and left alone when the title names it', '1.3 — Japanese Pronunciation Basics', japaneseOld.name, japaneseOld, 'Japanese Pronunciation Basics'],
        ['a course explained in the language it teaches', 'Alfabet', dutchInDutch.name, dutchInDutch, 'Nederlands Alfabet'],
        ['no language taught: a thin title still gets the course name', 'Kinematics', physics.name, physics, 'Kinematics VWO Physics'],
        ['no language taught: a specific title is searched verbatim', 'Nyquist theorem', physics.name, physics, 'Nyquist theorem'],
        ['a course that only MENTIONS a language teaches none', 'The Golden Age', history.name, history, 'The Golden Age'],
        ['a course in Dutch about something else', 'Voorrangsregels', driving.name, driving, 'Voorrangsregels Autorijbewijs B — Theorie-examen'],
        ['no course at all (Settings\' sample): unchanged', 'Basics', 'linear algebra', null, 'Basics linear algebra'],
        ['Bokmål is searched as Norwegian', 'Alphabet', 'Norsk', { contentLanguage: 'en', learningLanguage: 'nb' }, 'Norwegian Alphabet'],
        ['"Part 2 — …" loses its em dash too', 'Part 2 — Alphabet', 'Learn Dutch', dutchInEnglish, 'Dutch Alphabet'],
        ['a title that is only a number gets no language', '1.2', 'Learn Dutch', dutchInEnglish, '1.2 Learn Dutch'],
        ['a number that is part of a word is the title', '3D printing', physics.name, physics, '3D printing'],
        ['…in a language course too', '3D printing words', 'Learn Dutch', dutchInEnglish, 'Dutch 3D printing words'],
        ['a title-language outside the catalog asks in English', 'Alphabet', 'Learn Dutch', { contentLanguage: 'xx', learningLanguage: 'nl' }, 'Dutch Alphabet'],
        ['a Japanese course in Japanese', 'ひらがなの読み方', '日本語', { contentLanguage: 'ja', learningLanguage: 'ja' }, '日本語 ひらがなの読み方'],
        ['…and a Japanese title that names it', '日本語の文法', '日本語', { contentLanguage: 'ja', learningLanguage: 'ja' }, '日本語の文法'],
    ]) check(why, buildQuery(title, context, course), want);

    // A course's OWN words (server/searchWords.js) come first, in any course:
    // the titles below are from a real library whose searches lost their subject.
    console.log('\n--- a course\'s own search words ---');
    const rust = { name: 'Rust from zero to systems programmer', contentLanguage: 'en', searchWords: 'Rust' };
    const pencil = { name: 'Learn to draw realistic portraits with pencil', contentLanguage: 'en', searchWords: 'pencil drawing' };
    const dutchWords = { ...dutchInRussian, searchWords: 'нидерландский' };
    for (const [why, title, context, course, want] of [
        ['a specific title still gets the words', 'Variable Shadowing and Mutability', rust.name, rust, 'Rust Variable Shadowing and Mutability'],
        ['a one-word title gets the words, not the long course name', 'Ownership', rust.name, rust, 'Rust Ownership'],
        ['two words in front', 'Value and Light', pencil.name, pencil, 'pencil drawing Value and Light'],
        ['a title that already says them is left alone', 'Rust ownership rules', rust.name, rust, 'Rust ownership rules'],
        ['…in another case and inflection', 'Нидерландские дифтонги', dutchWords.name, dutchWords, 'Нидерландские дифтонги'],
        ['saying ONE of two words is not saying them', 'Drawing hands', pencil.name, pencil, 'pencil drawing Drawing hands'],
        ['a short word must be a whole word ("Rust" is not "Rusty")', 'Rusty tools', rust.name, rust, 'Rust Rusty tools'],
        ['the words beat the language rule', 'Алфавит', dutchWords.name, dutchWords, 'нидерландский Алфавит'],
        ['numbering is stripped before them', '1.2 Ownership', rust.name, rust, 'Rust Ownership'],
        ['a title that is only a number keeps the old rule', '1.2', rust.name, rust, '1.2 Rust from zero to systems programmer'],
        ["'' (nothing to add): a specific title alone", 'Nyquist theorem', 'VWO Physics', { ...physics, searchWords: '' }, 'Nyquist theorem'],
        ["'' turns the language rule off too", 'Alphabet', 'Learn Dutch', { ...dutchInEnglish, searchWords: '' }, 'Alphabet Learn Dutch'],
        ['null (not written yet): the language rule as before', 'Alphabet', 'Learn Dutch', { ...dutchInEnglish, searchWords: null }, 'Dutch Alphabet'],
        ['spaces in stored words are tidied', 'Ownership', rust.name, { ...rust, searchWords: '  Rust   lang ' }, 'Rust lang Ownership'],
        // An unspaced script is one "token" per title, so a whole-token match never fires there.
        ['words in an unspaced script are found inside a title', '日本語の文法', 'JLPT N3', { contentLanguage: 'ja', searchWords: '日本語' }, '日本語の文法'],
        ['…and put in front when it lacks them', '敬語の使い方', 'JLPT N3', { contentLanguage: 'ja', searchWords: '日本語' }, '日本語 敬語の使い方'],
        // A stem is an ending, not another word.
        ['"Python" is not said by "Pythagorean"', 'Pythagorean theorem', 'Python course', { searchWords: 'Python' }, 'Python Pythagorean theorem'],
        ['…while "Pythons" says it', 'Pythons and snakes', 'Python course', { searchWords: 'Python' }, 'Pythons and snakes'],
        // Symbols are part of the word: "C++" reduced to "c" matched "Vitamin C".
        ['"C++" is not said by a lone "C"', 'Vitamin C', 'C++ course', { searchWords: 'C++' }, 'C++ Vitamin C'],
        ['…and is said by "C++"', 'C++ templates', 'C++ course', { searchWords: 'C++' }, 'C++ templates'],
        ['"Node.js" is said as written', 'Node.js event loop', 'Node course', { searchWords: 'Node.js' }, 'Node.js event loop'],
    ]) check(why, buildQuery(title, context, course), want);
    check('the link passes the course\'s words', /searchWords: project\.search_words/.test(readFileSync(fileURLToPath(new URL('../src/components/ExternalSearchButton.tsx', import.meta.url)), 'utf8')), true);

    // `projectId={null}` (Settings' sample link) means NO project; read as "the
    // open one" (`??`), the sample is searched as "Dutch Photosynthesis".
    check('a projectId left out is the open project', searchOwner(undefined, 7), 7);
    check('a null projectId is no project, not the open one', searchOwner(null, 7), null);
    check('a projectId given is that project', searchOwner(3, 7), 3);
    const button = readFileSync(fileURLToPath(new URL('../src/components/ExternalSearchButton.tsx', import.meta.url)), 'utf8');
    check('the link asks searchOwner whose course it is', /searchOwner\(projectId, currentProjectId\)/.test(button), true);
}

/* ── the search routes' query parameters, on the real app ── */
console.log('\n--- /api/search reads its query parameters strictly ---');
{
    const { createApp } = await import(B + 'app.js');
    const server = createApp().listen(0, '127.0.0.1');
    await new Promise(r => server.once('listening', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const get = async (path) => { const r = await fetch(base + path); return { status: r.status, body: await r.json().catch(() => null) }; };

    // Two courses sharing a word, twelve topics in the first and one in the
    // second: more matches than either default limit (10 and 8), so a limit that
    // became unbounded (`-1`) or a slice (`limit=-1` dropping the last row)
    // returns a different count, and so does a project scope.
    const addProject = (name) => Number(db.prepare('INSERT INTO projects (name, description) VALUES (?, ?)').run(name, '').lastInsertRowid);
    const first = addProject('Quokka course');
    const second = addProject('Quokka second');
    for (let i = 1; i <= 12; i++) db.prepare('INSERT INTO nodes (project_id, title) VALUES (?, ?)').run(first, `Quokka topic ${i}`);
    db.prepare('INSERT INTO nodes (project_id, title) VALUES (?, ?)').run(second, 'Quokka elsewhere');

    const plain = await get('/api/search?q=quokka');
    check('a plain search answers 200', plain.status, 200);
    check('the default limit is 10 topics out of 13', plain.body?.nodes?.length, 10);
    check('...and they come from the first course', plain.body?.nodes?.some(n => n.projectId === first), true);

    for (const bad of ['abc', '-1', '0', '1.5', '1e1', '0x10', '+3', '']) {
        const r = await get(`/api/search?q=quokka&limit=${bad}`);
        check(`limit=${bad || '(empty)'} is not an error`, r.status, 200);
        check(`limit=${bad || '(empty)'} falls back to the default of 10`, r.body?.nodes?.length, 10);
    }
    check('a valid limit still caps the topics', (await get('/api/search?q=quokka&limit=2')).body?.nodes?.length, 2);

    for (const bad of ['abc', '-1', '0', '1.5', '1e0', '0x10', '+3', '%205', '05', '1&projectId=2']) {
        const r = await get(`/api/search?q=quokka&projectId=${bad}`);
        check(`projectId=${bad} is a 400, not the whole library`, r.status, 400);
    }
    check('a bad projectId is a 400 even before the query is long enough', (await get('/api/search?q=a&projectId=abc')).status, 400);
    const scoped = await get(`/api/search?q=quokka&projectId=${second}`);
    check('a real projectId still scopes the search', scoped.status === 200 && scoped.body.nodes.length > 0 && scoped.body.nodes.every(n => n.projectId === second), true);
    check('an empty projectId is the whole library', (await get('/api/search?q=quokka&projectId=')).body?.nodes?.length, plain.body?.nodes?.length);

    const suggest = await get('/api/search/suggest?q=quo');
    check('suggest answers 200', suggest.status, 200);
    check('suggest gives the default of 8 out of 13', suggest.body?.length, 8);
    check('suggest with a bad projectId is a 400', (await get('/api/search/suggest?q=quo&projectId=abc')).status, 400);
    check('suggest with a bad projectId is a 400 for a one-letter query too', (await get('/api/search/suggest?q=q&projectId=abc')).status, 400);
    for (const bad of ['abc', '-1', '0', '1e1', '']) {
        const r = await get(`/api/search/suggest?q=quo&limit=${bad}`);
        check(`suggest limit=${bad || '(empty)'} is not an error`, r.status, 200);
        check(`suggest limit=${bad || '(empty)'} falls back to the default of 8`, r.body?.length, 8);
    }
    check('a valid suggest limit still caps the rows', (await get('/api/search/suggest?q=quo&limit=3')).body?.length, 3);

    // Express 5 leaves a body-less request's req.body undefined; createApp fills
    // it in, so the provider toggle answers its own 400.
    const toggle = await fetch(`${base}/api/search-providers/youtube`, { method: 'PUT' });
    check('a body-less provider toggle is a 400, not a 500', toggle.status, 400);
    server.close();
}

try { db.close(); } catch { }
try { rmSync(scratch, { recursive: true, force: true }); } catch { }

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
