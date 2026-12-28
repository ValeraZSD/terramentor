// tools/lean-start-gates.mjs — what a start loads, and what a package ships.
//
// Run:  node tools/lean-start-gates.mjs
//
// Two halves of one question: how much the app costs before anyone uses it.
//
// 1. A start loads no document parser. mammoth and ExcelJS run only in the
//    office child process, and pdf-parse only when a PDF is added; imported at
//    the top, the three cost about 0.5 s of CPU and 50 MB of memory on every
//    launch, for a file nobody had added. Checked by loading the app's module
//    graph in a child process with a resolve hook that records every module,
//    then by reading a PDF, a docx and an xlsx through the server's functions.
//
// 2. The desktop package leaves out what nothing runs: source maps, type
//    declarations, readmes and better-sqlite3's C sources (about 68 MB of the
//    1.6.0 nightly's 210 MB node_modules), and keeps every licence. The rule is
//    tools/lib/packageStrip.mjs; the build imports every package the code names
//    from the stripped copy, since a plain start does not reach the parsers.

import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { BUILD_TARGET, buildTarget, strippable, stripNodeModules } from './lib/packageStrip.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

let passed = 0;
let failed = 0;
function check(name, ok, detail = '') {
    if (ok) { passed++; console.log(`  ok    ${name}`); }
    else { failed++; console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
}

/** A model of one step, written out by hand: c = a + b, one number each. */
const ADD_MODEL = 'CAg6RgoOCgFhCgFiEgFjIgNBZGQSAWdaDwoBYRIKCggIARIECgIIAVoPCgFiEgoKCAgBEgQKAggBYg8KAWMSCgoICAESBAoCCAFCAhAN';

const PARSERS = ['mammoth', 'exceljs', 'pdf-parse'];
const loadedIn = (urls, pkg) => urls.some((u) => u.includes(`/node_modules/${pkg}/`));

console.log('\n[a start loads no document parser]');
{
    // The module graph of the server (app.js, as the gates link-test it) and of
    // the module that holds the parsers, with every resolved URL recorded.
    const script = `
import { registerHooks } from 'node:module';
const seen = [];
registerHooks({ resolve(spec, ctx, next) { const r = next(spec, ctx); seen.push(r.url); return r; } });
await import(process.argv[1]);
console.log(JSON.stringify(seen));`;
    const scratch = mkdtempSync(join(tmpdir(), 'lean-start-'));
    for (const entry of ['server/app.js', 'server/extract.js']) {
        const r = spawnSync(process.execPath, ['--input-type=module', '-e', script, pathToFileURL(join(root, entry)).href], {
            cwd: root, encoding: 'utf8', timeout: 120_000,
            env: {
                ...process.env,
                DB_PATH: join(scratch, 'terramentor.db'),
                VAULT_ROOT: join(scratch, 'vault'),
                SECRETS_PATH: join(scratch, 'terramentor.secrets.json'),
            },
        });
        let urls = [];
        try { urls = JSON.parse((r.stdout || '').trim().split('\n').pop()); } catch { /* reported below */ }
        check(`${entry} loads (${urls.length} modules)`, r.status === 0 && urls.length > 0, (r.stderr || '').slice(0, 300));
        for (const p of PARSERS) check(`  ...without ${p}`, urls.length > 0 && !loadedIn(urls, p));
    }
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

console.log('\n[the parsers still read on first use]');
{
    const { extractText, parseOffice } = await import('../server/extract.js');

    // A one-page PDF with real text, written by hand with correct offsets.
    const objs = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
        null,
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ];
    const stream = 'BT /F1 18 Tf 20 80 Td (Photosynthesis needs light) Tj ET';
    objs[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
    let pdf = '%PDF-1.4\n';
    const offsets = [];
    objs.forEach((o, i) => { offsets.push(pdf.length); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
    const xref = pdf.length;
    pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
    pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    const read = await extractText(Buffer.from(pdf, 'latin1'), 'notes.pdf').then((r) => r, (e) => ({ text: `error: ${e.message}` }));
    check('a PDF is read (pdf-parse loaded on first use)', /Photosynthesis needs light/.test(read.text), read.text.slice(0, 120));
    check('...with its page count', read.meta?.pageCount === 1, JSON.stringify(read.meta));

    const JSZip = require('jszip');
    const docx = new JSZip();
    docx.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
    docx.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
    docx.file('word/document.xml', '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Cells divide by mitosis</w:t></w:r></w:p></w:body></w:document>');
    const docxText = await parseOffice('docx', await docx.generateAsync({ type: 'nodebuffer' })).then((r) => r.text, (e) => `error: ${e.message}`);
    check('a docx is read (mammoth loaded on first use)', /Cells divide by mitosis/.test(docxText), docxText.slice(0, 120));

    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('Terms').addRow(['osmosis', 'water across a membrane']);
    const xlsx = await parseOffice('xlsx', Buffer.from(await wb.xlsx.writeBuffer())).then((r) => r, (e) => ({ text: `error: ${e.message}` }));
    check('an xlsx is read (ExcelJS loaded on first use)', /osmosis \| water across a membrane/.test(xlsx.text), xlsx.text.slice(0, 120));
    check('...with its sheet names', JSON.stringify(xlsx.meta?.sheetNames) === '["Terms"]', JSON.stringify(xlsx.meta));
}

console.log('\n[what the desktop package leaves out]');
{
    const out = [
        'pdfjs-dist/legacy/build/pdf.mjs.map',
        'exceljs/dist/exceljs.min.js.map',
        'zod/v4/core/schemas.d.ts',
        '@modelcontextprotocol/server/dist/index.d.mts',
        '@modelcontextprotocol/core/dist/index.d.cts',
        'undici/README.md',
        'exceljs/CHANGELOG.MD',
        'better-sqlite3/deps/sqlite3/sqlite3.c',
        'better-sqlite3/deps/sqlite3.gyp',
        'better-sqlite3/src/better_sqlite3.cpp',
        'onnxruntime-web/dist/ort.all.min.js',
        'onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.wasm',
        'onnxruntime-web/lib/index.ts',
    ];
    const kept = [
        'better-sqlite3/build/Release/better_sqlite3.node',
        'better-sqlite3/lib/index.js',
        'better-sqlite3/package.json',
        'better-sqlite3/LICENSE',
        'pdfjs-dist/legacy/build/pdf.mjs',
        'pdfjs-dist/cmaps/Adobe-Japan1-UCS2.bcmap',
        'pdfjs-dist/standard_fonts/FoxitSans.pfb',
        'tesseract.js-core/tesseract-core.wasm',
        '@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz',
        'some-pkg/LICENSE.md',
        'some-pkg/license.markdown',
        'some-pkg/NOTICE.md',
        'some-pkg/COPYING.md',
        'some-pkg/AUTHORS.md',
        'typescript-ish/lib/types.ts',
        'pkg/index.mts',
        'pkg/maps.js',
        'pkg/sourcemap/index.js',
        'onnxruntime-web/package.json',
        'onnxruntime-web/dist/ort.node.min.mjs',
        'onnxruntime-web/dist/ort-wasm-simd-threaded.mjs',
        'onnxruntime-web/dist/ort-wasm-simd-threaded.wasm',
        'onnxruntime-common/dist/esm/index.js',
    ];
    for (const p of out) check(`drops ${p}`, strippable(p) === true);
    for (const p of kept) check(`keeps ${p}`, strippable(p) === false);

    // better-sqlite3 13 ships a compiled module per platform; a package keeps
    // only the one for the platform it was built on, whichever that is.
    const PREBUILT = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'linuxmusl-arm64', 'linuxmusl-x64', 'win32-arm64', 'win32-x64'];
    for (const target of ['win32-x64', 'darwin-arm64', 'linux-x64']) {
        const left = PREBUILT.filter((t) => !strippable(`better-sqlite3/prebuilds/${t}.node`, target));
        check(`a ${target} package keeps only its own better-sqlite3 module`, left.join() === target, left.join());
    }
    check('better-sqlite3 build file goes (nothing compiles it in the package)', strippable('better-sqlite3/binding.gyp') === true);

    // The target is the build's own Node, musl named as better-sqlite3 names it.
    check('a glibc Linux build targets linux-x64', buildTarget('linux', 'x64', false) === 'linux-x64');
    check('a musl Linux build targets linuxmusl-arm64', buildTarget('linux', 'arm64', true) === 'linuxmusl-arm64');
    check('Windows and macOS have no libc in the name', buildTarget('win32', 'x64', true) === 'win32-x64' && buildTarget('darwin', 'arm64', true) === 'darwin-arm64');

    // The installed package, stripped for this build: one module left, the one
    // this Node loads, and the loaders beside it.
    const sqliteDir = join(root, 'node_modules', 'better-sqlite3');
    const hasPrebuilds = existsSync(join(sqliteDir, 'prebuilds'));
    check('the installed better-sqlite3 ships prebuilt modules', hasPrebuilds);
    const shipped = hasPrebuilds ? readdirSync(join(sqliteDir, 'prebuilds')) : [];
    const keptHere = shipped.filter((f) => !strippable(`better-sqlite3/prebuilds/${f}`));
    check(`this build keeps exactly ${BUILD_TARGET}.node of the shipped modules`, keptHere.join() === `${BUILD_TARGET}.node`, `${keptHere.join()} of ${shipped.join()}`);
    const loaders = readdirSync(join(sqliteDir, 'lib')).filter((f) => f.endsWith('.js'));
    check('every better-sqlite3 loader file stays', loaders.includes('binding.js') && loaders.every((f) => !strippable(`better-sqlite3/lib/${f}`)), loaders.join());

    // A target with no shipped module stops the strip before it deletes anything.
    const fake = mkdtempSync(join(tmpdir(), 'lean-start-gates-strip-'));
    try {
        mkdirSync(join(fake, 'better-sqlite3', 'prebuilds'), { recursive: true });
        for (const t of ['linux-x64', 'win32-x64']) writeFileSync(join(fake, 'better-sqlite3', 'prebuilds', `${t}.node`), 'x');
        let refused = false;
        try { stripNodeModules(fake, 'win32-arm64'); } catch { refused = true; }
        check('a strip for a platform with no shipped module refuses and deletes nothing',
            refused && readdirSync(join(fake, 'better-sqlite3', 'prebuilds')).length === 2);
        stripNodeModules(fake, 'win32-x64');
        check('a strip for a shipped platform keeps only its module',
            readdirSync(join(fake, 'better-sqlite3', 'prebuilds')).join() === 'win32-x64.node');

        // The label finder's engine: what is left of it is what Node loads, and a
        // release that names its files otherwise is not stripped to nothing.
        // (Its largest browser files are not copied first: 110 MB to write and delete again.)
        for (const name of ['onnxruntime-web', 'onnxruntime-common']) {
            const from = join(root, 'node_modules', name);
            cpSync(from, join(fake, 'node_modules', name), {
                recursive: true,
                filter: (p) => lstatSync(p).size < 1e6 || !strippable(`${name}${p.slice(from.length).replaceAll('\\', '/')}`),
            });
        }
        stripNodeModules(join(fake, 'node_modules'), 'win32-x64', 'onnxruntime-web');
        writeFileSync(join(fake, 'run.mjs'), `import * as ort from 'onnxruntime-web';
            ort.env.wasm.numThreads = 1;
            const model = Buffer.from('${ADD_MODEL}', 'base64');
            const s = await ort.InferenceSession.create(new Uint8Array(model), { executionProviders: ['wasm'] });
            const t = (v) => new ort.Tensor('float32', Float32Array.of(v), [1]);
            console.log((await s.run({ a: t(2), b: t(3) })).c.data[0]); process.exit(0);`);
        const ran = spawnSync(process.execPath, [join(fake, 'run.mjs')], { encoding: 'utf8' });
        check('the stripped label engine still runs a model', ran.stdout.trim() === '5', (ran.stdout + ran.stderr).slice(0, 300));
        rmSync(join(fake, 'node_modules', 'onnxruntime-web', 'dist', 'ort.node.min.mjs'));
        let whole = false;
        try { stripNodeModules(join(fake, 'node_modules'), 'win32-x64', 'onnxruntime-web'); } catch { whole = true; }
        check('...and one without a file Node loads is refused', whole);
    } finally {
        rmSync(fake, { recursive: true, force: true });
    }

    const build = readFileSync(join(root, 'tools', 'build-desktop.mjs'), 'utf8');
    const pruneAt = build.indexOf("run('npm', ['prune'");
    const stripAt = build.indexOf('stripNodeModules(join(appDir');
    const listAt = build.indexOf("writeFileSync(join(appDir, 'files.json')");
    check('the build strips after the prune and before the file list', pruneAt > 0 && stripAt > pruneAt && listAt > stripAt);
    const importAt = build.indexOf('await import(s)');
    const checkAt = build.indexOf("'desktop/launcher.js', '--check'");
    check('the build imports every package the code names from the stripped copy',
        importAt > stripAt && /serverSpecifiers/.test(build.slice(importAt - 600, importAt)) && /cwd: appDir/.test(build.slice(importAt, importAt + 500)) && checkAt > 0);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
