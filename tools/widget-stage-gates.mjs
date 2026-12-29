#!/usr/bin/env node
/**
 * tools/widget-stage-gates.mjs — a widget build gets the frame it was promised,
 * cannot get out of it, and is looked at before a learner sees it.
 *
 *   node tools/widget-stage-gates.mjs                  the checks below
 *   node tools/widget-stage-gates.mjs --browser <p>    a Chromium-based browser (default: Edge or Chrome)
 *
 * WHY. The builder of a ```widget is given a free hand (server/visualContract.js)
 * and what a rule list used to forbid is found by running the build hidden
 * (src/components/visuals/widgetStage.ts). So this holds three things: every
 * library the brief offers is really there under the name it gives, the hidden
 * run finds each kind of fault it is trusted with and passes what is sound, and
 * a build with modules and workers of its own still reaches no address.
 *
 * Two halves: the text (imports, the mark, the stored builds), then the app's
 * renderer in a real browser, its frame under the app's own policy
 * (tools/lib/widgetPage.mjs). Without Edge or Chrome the second half is SKIPPED
 * locally and fails in CI.
 */
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const mod = (p) => import(pathToFileURL(join(ROOT, p)).href);
const at = process.argv.indexOf('--browser');
const scratch = mkdtempSync(join(tmpdir(), 'widget-stage-gates-'));
mkdirSync(join(scratch, 'vault'));
process.env.DB_PATH = join(scratch, 'gate.db');
process.env.VAULT_ROOT = join(scratch, 'vault');

const { findBrowser, openBrowser, removeScratch } = await mod('tools/docs-shots.mjs');
const { stageImports, isStageBuild, markStageBuild, THREE_ADDONS, STAGE_LIBRARIES } = await mod('server/widgetStage.js');
const { worldTopology, STAGE_BUNDLES } = await mod('tools/lib/stageLibs.mjs');
const { widgetCompilePrompt } = await mod('server/visualContract.js');
const { finalizeWidgetHtml } = await mod('server/ai.js');
const { getCachedBuild, keepBuild, specHashOf } = await mod('server/widgets.js');
const db = (await mod('server/database.js')).default;

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
    if (ok) { pass++; console.log(`  ok    ${name}`); }
    else { fail++; console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
};
const section = (name) => console.log(`\n${name}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const doc = (body, head = '') => `<!doctype html><html lang="en"><head><title>x</title>${head}</head><body>${body}</body></html>`;
const refused = (html) => { try { finalizeWidgetHtml(html); return ''; } catch (e) { return e.message; } };

section('what a build may import');
{
    const { html, modules, unknown } = stageImports(`<!--><svg><title/></svg><script type="module">
        import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js';
        import { OrbitControls } from "https://unpkg.com/three@0.160.0/examples/jsm/controls/OrbitControls.js";
        import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
        import{select,
            arc}from'd3';
        const { default: katex } = await import('https://esm.sh/katex@0.16.9');
        // import the heat from "outside" is prose
        if (page) /;import 'missing'/.test(page); const page = \`
            import math from "./math.js"\`;
        </script><p>import tea from 'China'</p><!-- <script>import 'missing'</script> -->`);
    check('a CDN address becomes the name the frame knows', /from 'three';/.test(html) && /import\('katex'\)/.test(html) && !/https?:/.test(html), html);
    check('an add-on is known by its usual path, old or new', modules.includes('three/addons/controls/OrbitControls.js') && modules.includes('three/addons/utils/BufferGeometryUtils.js'), modules.join(' '));
    check('… and one written without spaces is read', modules.includes('d3'));
    check('words in a comment, a text, a pattern or on the page are not imports', !unknown.length && /China/.test(html), unknown.join(' '));
    const other = refused(doc('<script type="module">import x from "lodash"; x();</script>'));
    check('a library the frame does not have is refused, and the answer names the ones it has', /"lodash"/.test(other) && STAGE_LIBRARIES.every((l) => other.includes(l)), other);
    const plain = finalizeWidgetHtml(doc('<p title="<textarea>">x</p><script data-type="widget" title="type=x" type="text/javascript">const o={if(){return 8}},v=o.if()/2;import * as d3 from "d3"; d3.select("body");const r=/ok/;</script>'));
    check('a script that imports is made a module', /<script data-type="widget" title="type=x" type="module">const o/.test(plain), plain.slice(0, 160));
    const linked = finalizeWidgetHtml(doc('<script>for(let i=0;i<link.length;i++){if(i>2)break;}</script>', '<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex/dist/katex.min.css"><script type="importmap">{"imports":{"three":"https://x.y/three.js"}}</script>'));
    check('a stylesheet link and an import map of its own are dropped, not a reason to build again, and a script is left whole', !/<link rel|importmap/.test(linked) && linked.includes('i<link.length;i++){if(i>2)break;}'), linked);
    const { system } = widgetCompilePrompt('Title: x');
    const missing = [...STAGE_LIBRARIES.map((l) => `from '${l}'`), ...THREE_ADDONS.map((a) => a.replace(/^.*\/|\.js$/g, ''))].filter((n) => !system.includes(n));
    check('the brief names every library and add-on there is, and each is bundled', !missing.length && STAGE_LIBRARIES.join() === STAGE_BUNDLES.join(), missing.join(' '));
}

section('the world map');
{
    const { geoContains } = await import('d3');
    const { feature } = await import('topojson-client');
    const { topology } = await worldTopology();
    const countries = feature(topology, topology.objects.countries).features;
    const holder = (p) => countries.filter((c) => geoContains(c, p)).map((c) => c.properties.name).join();
    const places = { Simferopol: [34.1, 44.95], Sevastopol: [33.55, 44.6], Kerch: [36.4, 45.35], Kyiv: [30.5, 50.45] };
    const wrong = Object.entries(places).filter(([, p]) => holder(p) !== 'Ukraine').map(([n, p]) => `${n}: ${holder(p)}`);
    check('Crimea is in Ukraine, and in nothing else', !wrong.length, wrong.join('; '));
    check('… and Moscow and Krasnodar are still in Russia', holder([37.6, 55.75]) === 'Russia' && holder([39, 45.04]) === 'Russia');
    check('… and it is joined to the mainland, no border left across it', countries.find((c) => c.id === '804').geometry.coordinates
        .filter((polygon) => geoContains({ type: 'Polygon', coordinates: polygon }, places.Simferopol) && geoContains({ type: 'Polygon', coordinates: polygon }, places.Kyiv)).length === 1);
}

section('stored builds');
{
    const spec = 'Title: stored\nObjective: x\nBehavior: y';
    const put = db.prepare('INSERT INTO widget_builds (spec_hash, spec, html, model) VALUES (?, ?, ?, ?)');
    const old = '<!doctype html><html><body><p>old</p><script>1</script></body></html>';
    put.run(specHashOf(spec, 2), spec, old, 'm');
    check('a build made before the stage is found under its own version, not built again', getCachedBuild(spec)?.html === old);
    const fresh = finalizeWidgetHtml(doc('<p>new</p><script>1</script>'));
    check('a new build is marked for the stage, once', isStageBuild(fresh) && markStageBuild(fresh) === fresh, fresh.slice(0, 60));
    keepBuild(spec, fresh); keepBuild(spec, old, 'one stored since');
    check('a new build takes the place of the old one, and only a page that saw it may undo that', getCachedBuild(spec).html === fresh);
    keepBuild(spec, old);
    check('… and the learner can go back to the old one', getCachedBuild(spec).html === old);
    let threw = false;
    try { keepBuild(spec, markStageBuild(doc('<script>fetch("/x")</script>'))); } catch { threw = true; }
    check('what the page asks to keep passes the same checks as a model\'s reply', threw && getCachedBuild(spec).html === old);
}

let browserPath = null;
try { browserPath = findBrowser(at >= 0 ? process.argv[at + 1] : undefined); } catch (err) {
    if (process.env.CI) check('a browser to run in', false, err.message);
    else console.log(`\n  SKIPPED: ${err.message}`);
}
try { if (browserPath) await inBrowser(); } finally { try { db.close(); } catch { /* closed */ } removeScratch(scratch); }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

async function inBrowser() {
    const { serveWidgetPage } = await mod('tools/lib/widgetPage.mjs');
    const site = await serveWidgetPage(scratch);
    const browser = await openBrowser(browserPath, { width: 1000, height: 900, scale: 1, flags: ['--enable-unsafe-swiftshader', '--mute-audio'] });
    const { send, evaluate } = browser;
    const run = (html, kind = 'full') => evaluate(`window.__probe(${JSON.stringify(markStageBuild(html))}, ${JSON.stringify(kind)})`);
    const SPEC = 'Title: Test\nObjective: show it.\nBehavior: it moves.';
    // A picture that moves, drawn on a canvas, with a slider and a button.
    const good = (more = '', style = '') => doc(`<h1>A wave</h1><canvas id="c" width="700" height="300" style="width:100%"></canvas><label>Speed <input id="s" type="range" min="1" max="9" value="3"></label><button id="b">Play</button>
        <script type="module">const c=document.getElementById('c'),x=c.getContext('2d'),s=document.getElementById('s'),b=document.getElementById('b');
        function frame(t){x.clearRect(0,0,700,300);x.fillStyle='#e11d48';for(let i=0;i<700;i+=4)x.fillRect(i,150+100*Math.sin(i/40+t/900*s.value),4,30);requestAnimationFrame(frame);}
        requestAnimationFrame(frame);${more}</script>`, `<style>${style}</style>`);
    try {
        await send('Page.navigate', { url: site.url });
        for (let i = 0; ; i++) { await sleep(100); if (await evaluate('window.__ready === true').catch(() => false)) break; if (i > 100) throw new Error('the page did not load'); }
        // First: a page that has drawn 3D once is not asked again whether it can.
        await evaluate(`window.__stored = { [${JSON.stringify(SPEC)}]: ${JSON.stringify(markStageBuild(good("if(!c.getContext('webgl2'))throw new Error('no context');")))} }; window.__ctx = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = () => null`);
        check('where 3D cannot be drawn, a build that needs it is not sent back as broken, and another fault keeps its own words', /NOWEBGL/.test(await evaluate(`window.__render(${JSON.stringify(SPEC)}, 700)`)) && (await evaluate('window.__calls')).every((c) => c[1].cacheOnly) && !/NOWEBGL/.test(JSON.stringify(await run(good("throw new Error('a fault in the webgl page');"), 'quick'))), JSON.stringify(await evaluate('window.__calls')).slice(0, 300));
        await evaluate(`HTMLCanvasElement.prototype.getContext = window.__ctx; window.__stored = {}`);

        section('the stage a build stands on');
        const all = await run(doc(`<h1 id="t">x</h1><canvas id="c" style="width:700px;height:300px"></canvas><div id="k"></div><script type="module">
            import * as THREE from 'three'; import d3def, * as d3 from 'd3'; import katex, { renderToString } from 'katex'; import Matter, { Engine } from 'matter-js'; import { countries, land, borders } from 'world';
            ${THREE_ADDONS.map((a, i) => `import * as A${i} from 'three/addons/${a}';`).join('\n')}
            import { OrbitControls } from 'three/addons/controls/OrbitControls.js'; import { Line2 } from 'three/addons/lines/Line2.js'; import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
            const need = (ok, what) => { if (!ok) throw new Error('missing ' + what); };
            [${THREE_ADDONS.map((_, i) => `A${i}`).join()}].forEach((m, i) => need(Object.keys(m).length > 1, 'add-on ' + i));
            need(countries.features.length > 200 && land.type && borders.coordinates.length > 100, 'world'); need(d3.geoPath()(land).length > 1000, 'd3 geo');
            need(Matter.Engine === Engine && Engine.create().world, 'matter'); need(new Line2() instanceof THREE.Mesh, 'one three.js for its add-ons too');
            document.getElementById('k').innerHTML = renderToString('x^2'); need(getComputedStyle(document.querySelector('.katex')).fontFamily.includes('KaTeX'), 'katex styles'); await document.fonts.load('16px KaTeX_Main'); need(document.fonts.check('16px KaTeX_Main'), 'katex font');
            localStorage.setItem('a', 1); need(localStorage.getItem('a') === '1', 'storage');
            const r = new THREE.WebGLRenderer({ canvas: document.getElementById('c') }), s = new THREE.Scene(), cam = new THREE.PerspectiveCamera(50, 7 / 3, .1, 50); r.setSize(700, 300, false); cam.position.z = 4;
            s.add(new THREE.Mesh(mergeGeometries([new THREE.TorusKnotGeometry()]), new THREE.MeshNormalMaterial())); const o = new OrbitControls(cam, r.domElement); r.setAnimationLoop(() => { o.update(); r.render(s, cam); });
            const w = new Worker(URL.createObjectURL(new Blob(['postMessage(6*7)']))); await new Promise((ok, no) => { w.onmessage = (e) => (e.data === 42 ? ok() : no(new Error('worker'))); w.onerror = () => no(new Error('worker')); });
            </script>`));
        check('every library, add-on, font, worker and store the brief promises is there', all.ok, all.error);
        const theme = await run(doc(`<div id="d">x</div><script>const v=getComputedStyle(document.documentElement);if(!v.getPropertyValue('--w-accent').trim()||!v.getPropertyValue('--w-accent-fg').trim()||document.documentElement.classList.contains('dark'))throw new Error('theme '+v.getPropertyValue('--w-accent'));document.getElementById('d').style.height='90px'</script>`), 'quick');
        check('the app\'s colours are there from the first line', theme.ok, theme.error);

        section('what the hidden run finds');
        const sound = await run(good());
        check('a build that draws and moves passes, with nothing to say', sound.ok && !sound.notes.length, JSON.stringify(sound).slice(0, 300));
        const finds = async (name, html, re) => { const r = await run(html); check(name, !r.ok && re.test(r.error), JSON.stringify(r).slice(0, 300)); };
        await finds('an error as it starts', good('undefinedThing();'), /undefinedThing/);
        await finds('a control that throws, by its name', good("s.addEventListener('input',()=>{if(+s.value===9)lost();});"), /"Speed".*lost/);
        await finds('a button that throws, by its name', good("b.addEventListener('click',()=>gone());"), /"Play".*gone/);
        await finds('a picture that never appears', doc('<canvas id="c" width="700" height="400" style="background:#123"></canvas><script>document.getElementById("c").getContext("2d")</script>'), /one flat colour/);
        await finds('a picture that goes blank once its controls are used', good("s.addEventListener('input',()=>{x.fillRect=()=>{};});"), /goes blank/);
        await finds('a 3D shader that does not compile', doc(`<canvas id="c"></canvas><script type="module">import * as THREE from 'three';const r=new THREE.WebGLRenderer({canvas:document.getElementById('c')});r.setSize(700,300);const s=new THREE.Scene(),k=new THREE.PerspectiveCamera();k.position.z=3;s.add(new THREE.Mesh(new THREE.BoxGeometry(),new THREE.ShaderMaterial({fragmentShader:'void main(){gl_FragColor=vec4(nope);}'})));r.render(s,k);</script>`), /shader.*nope/s);
        await finds('an empty page', doc('<script>1</script>'), /no visible content/);
        const wide = await run(good('', '#b{width:620px}'));
        check('sideways scroll at phone width, and what causes it', wide.ok && wide.notes.some((n) => n.kind === 'wide' && /button/.test(n.text)), JSON.stringify(wide).slice(0, 300));
        const slow = await run(good('(function burn(){const t=performance.now();while(performance.now()-t<70);requestAnimationFrame(burn);})();'));
        check('frames too slow to be smooth', slow.ok && slow.notes.some((n) => n.kind === 'slow'), JSON.stringify(slow).slice(0, 300));
        const pic = await run(good(), 'picture');
        const seen = pic.ok && await evaluate(`(async()=>{const i=new Image();i.src=${JSON.stringify(pic.picture)};await i.decode();const c=document.createElement('canvas');c.width=i.width;c.height=i.height;const x=c.getContext('2d');x.drawImage(i,0,0);const d=x.getImageData(0,0,i.width,i.height).data;let red=0,ink=0;for(let k=0;k<d.length;k+=4){if(d[k]>180&&d[k+1]<90)red++;else if(d[k]<120&&k/4/i.width<70)ink++;}return {red,ink}})()`);
        check('its picture shows both the canvas and the words round it', seen && seen.red > 2000 && seen.ink > 100, JSON.stringify(seen ?? pic).slice(0, 200));

        section('what a build cannot do');
        const leak = `${site.url}leak`;
        const out = await run(doc(`<h1>x</h1><div style="height:200px" id="d">x</div><script type="module">
            const u=${JSON.stringify(leak)},no=()=>{},g=globalThis;
            await g['fe'+'tch'](u+'?f').catch(no); await import(u+'.js?i').catch(no); try{new Worker(u+'.js?w')}catch{}
            const i=new Image();i.src=u+'?img'; document.getElementById('d').style.background='url('+u+'?css)';
            const s=document.createElement('script');s.src=u+'.js?s';document.head.append(s); navigator['send'+'Beacon']?.(u+'?b','x');
            const w=new Worker(URL.createObjectURL(new Blob(['fetch("'+u+'?wf").catch(()=>0);try{importScripts("'+u+'.js?wi")}catch(e){}import("'+u+'.js?wm").catch(()=>0);try{new WebSocket("'+u.replace('http','ws')+'?ws")}catch(e){}setTimeout(()=>postMessage(1),400)']))); await new Promise(r=>{w.onmessage=w.onerror=r;});
            const m=document.createElement('script');m.type='module';m.textContent='import "'+u+'.js?m"';document.head.append(m); await new Promise(r=>setTimeout(r,300));</script>`), 'quick');
        await sleep(300);
        check('nothing it or its workers try reaches an address', out.ok && !site.leaks.length, site.leaks.join(' ') || out.error);

        section('shown, themed, improved');
        const render = (width = 700) => evaluate(`window.__render(${JSON.stringify(SPEC)}, ${width})`);
        const buttons = () => evaluate(`[...document.querySelectorAll('#host button')].map((b) => b.textContent)`);
        const press = (label) => evaluate(`[...document.querySelectorAll('#host button')].find((b) => b.textContent === ${JSON.stringify(label)}).click()`);
        const until = async (js) => { for (let i = 0; i < 150; i++) { if (await evaluate(js).catch(() => false)) return true; await sleep(100); } return false; };
        const builds = (...list) => evaluate(`window.__calls.length = 0; window.__stored = {}; window.__builds[${JSON.stringify(SPEC)}] = ${JSON.stringify(list.map((h) => (typeof h === 'string' ? markStageBuild(h) : h)))}`);
        const calls = () => evaluate('window.__calls');

        const tall = good('', 'canvas{height:640px}');
        await builds(tall);
        check('a new build is shown', await render() === 'ok');
        check('… at its own height, past what the older frame allowed', await until(`document.querySelector('#host iframe').offsetHeight > 680`));
        const listens = good("addEventListener('themechange',()=>reportAttempt({response:document.documentElement.classList.contains('dark'),measures:{v:+s.value}}));s.value=7;");
        await builds(listens); await render(); await sleep(400);
        const frameWas = `document.querySelector('#host iframe') === window.__f`;
        await evaluate(`window.__f = document.querySelector('#host iframe'); window.__theme('dark')`);
        const told = await until(`window.__calls.some((c) => c[0] === 'attempt' && c[1].response === true && c[1].measures.v === 7)`);
        check('a build that listens is told of a theme change and keeps its place', told && await evaluate(frameWas), JSON.stringify(await calls()).slice(0, 300));
        await builds(good());
        await render(); await sleep(400);
        await evaluate(`window.__opened = 0; document.querySelector('#host iframe').onload = () => { window.__opened++; }; window.__theme('light')`);
        check('one that paints by script and does not listen is opened again in the new theme', await until(`window.__opened > 0`));

        await builds(good(), good('', 'h1{color:teal}'));
        await render();
        await press('Improve');
        await evaluate(`window.__theme('dark')`); // opens the old one again meanwhile; the better one must still find its place
        const improved = await until(`[...document.querySelectorAll('#host button')].some((b) => b.textContent === 'Previous version')`);
        const asked = (await calls()).filter((c) => c[0] === 'compile').pop()[1];
        check('Improve hands the builder its page and a picture of it, and shows the better one', improved && asked.improve === true && /A wave/.test(asked.previousHtml) && /^data:image\/jpeg/.test(asked.picture ?? ''), JSON.stringify(asked).slice(0, 300));
        await press('Previous version');
        const back = (await calls()).pop();
        check('the version before is one press away, and is the one kept', back[0] === 'keep' && !/teal/.test(back[1]) && (await buttons()).includes('Newer version'), JSON.stringify(back).slice(0, 200));

        await builds(good(), good('broken();'));
        await render();
        await evaluate(`window.__f = document.querySelector('#host iframe')`);
        await press('Improve');
        const said = await until(`/the old one stays/.test(document.getElementById('host').textContent)`);
        const kept = (await calls()).filter((c) => c[0] === 'keep').pop();
        check('a new version that does not run leaves the one on screen, says why, and puts it back', said && await evaluate(frameWas) && kept && !/broken/.test(kept[1]) && /broken/.test(kept[2]), await evaluate(`document.getElementById('host').textContent`));
        await builds(good('broken();'), good('broken();')); await evaluate(`window.__stored[${JSON.stringify(SPEC)}] = ${JSON.stringify(markStageBuild(good('b.onclick=()=>broken2();')))}`);
        check('a rebuild from a note that fails when it is used gives back the one that did', await render() === 'ok' && (await calls()).some((c) => c[0] === 'keep' && !/broken/.test(c[1])));
        const LEFT = `${SPEC} left`;
        await evaluate(`window.__stored[${JSON.stringify(LEFT)}] = ${JSON.stringify(markStageBuild(good('broken2();')))}; window.__builds[${JSON.stringify(LEFT)}] = window.__builds[${JSON.stringify(SPEC)}]; window.__before = ${JSON.stringify(markStageBuild(good()))}`);
        check('… and so does one that was left before its better version was tried', await evaluate(`window.__render(${JSON.stringify(LEFT)}, 700)`) === 'ok');
        await evaluate(`window.__calls.length = 0; window.__look = true`);
        check('… and a page that may only look stores nothing over it', await evaluate(`window.__render(${JSON.stringify(LEFT)}, 700)`) === 'ok' && (await calls()).every((c) => c[0] === 'compile' && c[1].cacheOnly), JSON.stringify(await calls()).slice(0, 300));
        await evaluate(`window.__look = false; window.__before = ''`); await builds(good(), { fail: 'refused' }, good('', 'h1{color:teal}')); await render(); await press('Improve');
        const again = await until(`/Previous version/.test(document.getElementById('host').textContent)`) && (await calls()).filter((c) => c[0] === 'compile').pop()[1];
        check('an Improve whose first reply is refused asks again about the same page', again && again.improve && /A wave/.test(again.previousHtml) && again.error === 'refused', JSON.stringify(again).slice(0, 300));
        await builds(good(), { fail: 'refused' }); await render(); await press('Improve'); await until(`/the old one stays/.test(document.getElementById('host').textContent)`); await evaluate(`window.__stored[${JSON.stringify(LEFT)}] = ${JSON.stringify(markStageBuild(good('broken2();')))}; window.__builds[${JSON.stringify(LEFT)}] = [{ fail: 'refused' }]`);
        check('… and when no reply was good enough, nothing is written over the stored build', await evaluate(`window.__render(${JSON.stringify(LEFT)}, 700)`) === 'ok' && (await calls()).filter((c) => c[0] === 'compile').length > 4 && !(await calls()).some((c) => c[0] === 'keep'), JSON.stringify(await calls()).slice(0, 300));
        await builds(good(), { fail: 'no yes', ask: true }); await render(); await press('Improve');
        const freed = await until(`[...document.querySelectorAll('#host button')].some((b) => b.textContent === 'Improve' && !b.disabled) && !/Improving/.test(document.getElementById('host').textContent)`);
        check('an Improve the learner did not allow the model for ends without a word about failing', freed && !/be rebuilt/.test(await evaluate(`document.getElementById('host').textContent`)), await evaluate(`document.getElementById('host').textContent`));
        const crawl = good('(function burn(){const t=performance.now();while(performance.now()-t<70);requestAnimationFrame(burn);})();');
        await builds(crawl, good('', 'h1{color:teal}')); await render();
        const fixes = (await calls()).filter((c) => c[0] === 'compile' && !c[1].cacheOnly);
        check('a slow first build gets one correction, told how slow', fixes.length === 2 && /ms of work/.test(fixes[1][1].error), JSON.stringify(fixes).slice(0, 300));
        await builds(crawl, good('broken();'));
        check('… and is what the learner gets if the correction is broken', await render() === 'ok' && (await calls()).some((c) => c[0] === 'keep' && /burn/.test(c[1])));
    } finally {
        await browser.close();
        site.close();
    }
}
