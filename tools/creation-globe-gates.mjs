// tools/creation-globe-gates.mjs — a course being written, on the learner's globe: which topics are lit and
// where the planet looks (src/components/creation/globe), and the land traced beside the page (atlas/landBuild.ts).
import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); } else { fail++; console.log(`  FAIL  ${label} — ${extra}`); }
};
const built = await createRequire(import.meta.url)('esbuild').build({
    stdin: { contents: ['creation/globe/globeLights', 'creation/globe/globeAim', 'creation/globe/globeAsk', 'creation/globe/globeNames', 'atlas/landBuild', 'atlas/stageNames', 'atlas/globeAir'].map(f => `export * from './src/components/${f}';`).join('\n')
        + "export { placedNames } from './server/curriculumLabel.js'; export { buildTerrain } from './src/components/atlas/globeTerritories'; export { unit3 } from './src/components/atlas/globeProjection';", resolveDir: root, loader: 'ts' },
    bundle: true, format: 'esm', write: false, define: { 'import.meta.url': '"file:///land/"' }, logLevel: 'silent',
});
const G = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].contents).toString('base64')}`);
{
    const place = (at) => ({ u: [0, 0, 1], from: [0, 0, 1], movedAt: -1, at }), lit = G.litFrom({ doneAt: 10 }, place(20));
    check('a topic is lit when it is written and has a place, whichever comes last', G.litFrom({ doneAt: null }, place(2)) === Infinity && G.litFrom({ doneAt: 10 }, place(2)) === 10 && lit > 20 && lit < 21, lit);
    const wanted = ['p0', 'p0s0t0'], has = (id) => id === 'p0', none = G.answered(wanted, has, 'done|9', 1);
    check('a part that never gets a place is not asked about for ever, a new one is', G.askDue(wanted, has, '', G.NOT_ASKED) && !G.askDue(wanted, has, 'done|9', none) && G.askDue([...wanted, 'p1'], has, '', none) && !G.askDue(['p0', 'p1', 'p2'], has, '', G.answered(['p0', 'p1', 'p2'], has, '', 3, id => id !== 'p0')) && G.askDue(['p0', 'p1', 'p2'], has, '', G.answered(['p0', 'p1', 'p2'], has, '', 3, id => id === 'p1')));
    const glows = (now, ...landed) => [0, 1, 2].map(p => G.glowOf(landed.map(([phase, land]) => ({ phase, land })), now, 2).get(p) ?? '').join(), back = [[0, 1], [1, 5], [0, 20], [2, 99]];
    check('the phase whose lights land glows, one gone back to comes up again, and none in one step', glows(4, ...back) === '1,,' && glows(6, ...back) === '0.5,1,' && glows(9, ...back) === '0,1,' && glows(21, ...back) === '0.5,0.5,' && glows(30, ...back) === '1,0,', glows(21, ...back));
    // Every part of a course stands on the land, its sections and phases too: what is lit is what the picture draws a glow at.
    const image = () => ({ getContext: () => ({ createRadialGradient: () => ({ addColorStop() {} }), fillRect() {} }) }), page = globalThis.document;
    globalThis.document = { createElement: image };
    let points = [];
    const litAt = (now, end, done, plain = false) => {
        let n = 0;
        const tree = [2, 1].map((sections, p) => ({ id: `p${p}`, i: p, title: '', plain, sections: Array.from({ length: sections }, (_, s) => ({ id: `p${p}s${s}`, i: s, title: '', topics: [0, 1].map(t => ({ id: `p${p}s${s}t${t}`, i: t, n: n++, doneAt: done(n) ? n : null, doneDur: 2 })) })) }));
        const parts = tree.flatMap(p => [...(plain ? [] : [p.id]), ...p.sections.flatMap(s => [...(plain ? [] : [s.id]), ...s.topics.map(t => t.id)])]);
        const at = new Map(parts.map((id, i) => [id, { u: [i * 10, 5, 0], from: [i * 10, 5, 0], movedAt: -1, at: 0 }])), lit = new Set(), bright = new Set(), off = () => {};
        // A topic's point: a circle in the full `core`. A heading's: one in the ring's own colour, which an open ring is never filled with.
        const g = { createRadialGradient: () => ({ addColorStop: off }), beginPath: off, stroke: off, arc: (x, y) => { g.last = y === 5 ? x / 10 : -1; }, fill: () => { if (g.last < 0 || g.fillStyle === '#fff') return; lit.add(g.last); if (g.fillStyle.endsWith(',1)')) bright.add(g.last); }, drawImage: off };
        G.createLights({ w: 900, still: true, em: 1, hue: { h: 0.1, s: 0.8 }, dark: true, ring: '#fff', bottom: 600 })
            .draw(g, { cx: 0, cy: 0, R: 1, k: 1, spot: u => ({ x: u[0], y: u[1], front: 1 }) }, { tree, active: null, end, now, said: false, done: 6, resumedAt: -9, endedAt: end ? 7 : -1, readyAt: Infinity }, at, []);
        points.push([bright.size, parts.filter((id, i) => bright.has(i) && !/t/.test(id)).join()].join('|'));
        return [lit.size, parts.length, parts.filter((_, i) => lit.has(i)).filter(id => !/t/.test(id)).join()].join('|');
    };
    const wholeRun = litAt(60, 'complete', () => true), stopped = litAt(60, 'cancelled', n => n !== 4), midway = litAt(2.6, null, () => true), one = litAt(60, 'complete', () => true, true);
    if (page) globalThis.document = page; else delete globalThis.document;
    check('every part of a finished course is lit; a section and a phase once all of theirs is, also in a stopped run', wholeRun === '11|11|p0,p0s0,p0s1,p1,p1s0' && stopped === '8|11|p0s0,p1,p1s0' && midway === '3|11|p0s0' && one === '6|6|', JSON.stringify([wholeRun, stopped, midway, one]));
    check('the bright points of a finished course are as many as its topics: a section and a phase have a mark of their own', points[0] === '6|', points[0]);
    const three = [{ id: 'p0', i: 0, plain: true, sections: [{ id: 'p0s0', i: 0, topics: ['on', 'late', 'never', 'left'].map((id, i) => ({ id, i, n: i, doneAt: 10, doneDur: 2 })) }] }], spread = new Map([['on', place(2)], ['late', place(12)]]);
    const counted = (still, ...at) => at.map(now => G.landedAt({ tree: three, now }, spread, new Set(['left']), still)).join('');
    check('a topic is counted when its light lands, one that was given no place at once, and one without an answer after a wait', counted(false, 9, 10.6, 10.8, 12.9, 13.1, 22.6, 22.8) === '0022334' && counted(true, 10.1, 12.5, 22.1) === '234', [counted(false, 9, 10.6, 10.8, 12.9, 13.1, 22.6, 22.8), counted(true, 10.1, 12.5, 22.1)].join());
    const map = [{ projects: [{ id: 7, color: '#2563eb' }, { id: 3, color: '#d97706' }] }], hue = (own, color, on = map) => G.planetHues(on, own, color).get(7)?.h;
    check('a colour the course gets after the map was read is the one its land and lights take, and without one the map\'s stays', hue(7, '#16a34a') === hue(7, '#16a34a', [{ projects: [{ id: 7, color: '#16a34a' }, map[0].projects[1]] }]) && hue(7, '#16a34a') !== hue(7, '#2563eb') && hue(7, null) === hue(null, null));
    const nine = ['#ea580c', '#16a34a', '#7c3aed', '#a16207', '#db2777', '#dc2626', '#0891b2', '#4f46e5', '#65a30d'].map((color, i) => ({ id: i + 1, color }));
    const planet = (own, color, land = [], known = false) => { const all = G.planetHues([{ projects: [...nine, ...land] }], own, color, known), mine = all.get(10)?.h; return [nine.map(p => all.get(p.id).h.toFixed(6)).join(), mine, Math.min(...nine.map(p => { const d = Math.abs(all.get(p.id).h - mine); return Math.min(d, 1 - d); }))]; };
    const looks = [planet(null, null), planet(10, null), planet(10, '#ec4899'), planet(10, '#ec4899', [{ id: 10, color: '#ec4899' }])], [, pink, near] = looks[2], atlas = planet(null, null, [{ id: 10, color: '#ec4899' }]);
    check('no course on the planet changes its colour when a new one comes, gets its colour or its land, and that one has a free place near its own colour; one that was there already has the Atlas\'s', new Set(looks.map(l => l[0])).size === 1 && pink === looks[3][1] && near > 1 / 14 - 1e-9 && Math.abs(pink - 0.917) < 0.12 && JSON.stringify(planet(10, '#ec4899', [{ id: 10, color: '#0891b2' }], true)) === JSON.stringify(atlas), JSON.stringify([looks, atlas]));
    const painted = (now, still = false, end = null) => { const at = G.colouredAt({ tree: three, now, end, active: three[0].sections[0].topics[1] }, spread, still); return [at.get('on'), at.get('late')]; };
    check('land is bare until its topic is written, has some colour while that is in work, and all of it soon after', painted(5)[0] === 0 && painted(5)[1] > 0 && painted(5)[1] < 0.5 && painted(5, false, 'cancelled')[1] === 0 && painted(11).join() !== '1,1' && painted(14).join() === '1,1' && painted(10.4, true)[0] === 1, JSON.stringify([painted(5), painted(11), painted(14), painted(10.4, true)]));
    const laid = [], ctx = { createRadialGradient: () => { const stops = []; return { stops, addColorStop: (at, c) => stops.push(+c.split(/[,)]/)[3]) }; }, fillRect() { laid.push(this.fillStyle.stops); } }; G.drawDusk?.(ctx, 0, 0, 1);
    check('while a course is made the others keep part of their colour, it keeps all, and so does every land of the Atlas; the shade is none under the light and never lifts toward the edge', [true, false].every(d => G.keepsColour?.(3, 9, d) === (d ? 0.68 : 0.55) && G.keepsColour(9, 9, d) === 1 && G.keepsColour(3, undefined, d) === 1) && laid.length > 0 && laid.every(l => l[0] === 0 && l.at(-1) > 0 && l.at(-1) < 0.5 && l.every((a, i) => !i || a >= l[i - 1])), laid.join(' | '));
    // A course that grows half round the planet, each topic a little beside the last. Degrees; a phone's room, in the planet's radius.
    const rad = Math.PI / 180, room = { left: 1.09, right: 1.09, up: 1.42, down: 1.57 };
    const on = (lon, lat) => [Math.sin(lon * rad) * Math.cos(lat * rad), Math.cos(lon * rad) * Math.cos(lat * rad), Math.sin(lat * rad)];
    const inside = (u, look) => {
        const lon = Math.atan2(look.middle[0], look.middle[1]), lat = Math.asin(look.middle[2]), x = u[0] * Math.cos(lon) - u[1] * Math.sin(lon), d = u[0] * Math.sin(lon) + u[1] * Math.cos(lon);
        const y = (u[2] * Math.cos(lat) - d * Math.sin(lat)) * look.k;
        return d * Math.cos(lat) + u[2] * Math.sin(lat) > 0.34 && Math.abs(x * look.k) < room.right && y < room.up && -y < room.down;
    };
    const path = Array.from({ length: 150 }, (_, i) => on(i * 1.1 + 14 * Math.sin(i * 1.9), 26 * Math.sin(i * 0.37)));
    const off = (a, u) => Math.hypot(...a.map((v, i) => v - u[i])); let look = null, moves = 0, lost = 0; path.forEach((u, i) => {
        const next = G.lookFor({ key: '', places: path.slice(0, i + 1).sort((a, b) => off(a, u) - off(b, u)), main: u }, room, look);
        if (next) { look = next; moves++; }
        if (!inside(u, look) || (i < 60 && !path.slice(0, i + 1).every(v => inside(v, look)))) lost++;
    });
    check('a growing course stays in view while it fits, the topic in work always, without a turn at every topic', lost === 0 && moves > 2 && moves < 30, `${lost} lost, ${moves} turns`);
    const four = G.lookFor({ key: '', places: [on(2, 0), on(6, 3), on(9, -2), on(95, 0)], main: on(2, 0) }, room, null);
    check('the first topics are what is looked at, without the one far from them', four.k > 1.5 && four.middle[1] > 0.98, `${four.k} ${four.middle}`);
    const topics = (...ids) => [{ topics: ids.map(id => ({ id })) }], placed = new Map(['a', 'b', 'c'].map((id, i) => [id, place(i)])), held = (id, name, ...ids) => ({ projects: [{ id, name }], topics: ids.map(id => ({ id })) });
    const named = (over, tree = [{ i: 0, title: 'Phase 1: A', sections: topics('a', 'b') }, { i: 1, title: 'B', sections: topics('b', 'c') }, { i: 2, title: 'C', sections: topics('c', 'x') }, { i: 3, title: 'D', sections: topics('y') }]) => G.namesOf(tree, over, placed, 7,
        [held(7, 'Mine', 1), held(8, 'Small', 2), held(9, 'Large', 3, 4), held(9, 'Large', 5), held(5, '1\u00a0A', 6)], id => id === 4 ? null : on(id, 0)).map(p => [p.name, p.at.length, p.course, !!p.quiet]);
    const parts = named(true), during = named(false), short = named(true, [{ i: 0, title: 'S', plain: true, sections: topics('a') }]);
    // The writer is shown "Phase 1: Foundations" and answers so in the course's language: the number stands once, before the name.
    const once = { en: 'Phase 1: Motion', nl: 'Fase 1: Beweging', de: 'Phase 1: Bewegung', fr: 'Phase 1 : Mouvement', es: 'Fase 1: Movimiento', pt: 'Fase 1: Movimento', it: 'Fase 1: Moto', ro: 'Faza 1: Mișcare', sv: 'Fas 1: Rörelse', id: 'Fase 1: Gerak', tr: '1. Aşama: Hareket', vi: 'Giai đoạn 1: Chuyển động', pl: 'Etap 1: Ruch', cs: '1. fáze: Pohyb', ru: 'Этап 1: Движение', uk: 'Етап 1: Рух', ar: 'المرحلة ١: الحركة', fa: 'مرحله ۱: حرکت', he: 'שלב 1: תנועה', hi: 'चरण 1: गति', th: 'ระยะที่ 1: การเคลื่อนที่', ja: '第1段階：運動', ko: '1단계: 운동', zh: '第一阶段：运动', 'zh-Hant': '階段 1：運動' };
    const placed1 = (title) => G.placedNames([title, 'Waves'])[0], bare = (title) => title.split(/\s*[:：]\s*/)[1], wrong = Object.entries(once).filter(([, title]) => placed1(title) !== `1\u00a0${bare(title)}`).map(([l]) => l), tongues = readdirSync(resolve(root, 'src/locales')).map(f => f.slice(0, -5));
    check('the name of a phase has its number once, in every language of the app', wrong.length === 0 && tongues.every(l => once[l]), `${wrong} | ${tongues.filter(l => !once[l])}`);
    const forms = [['Phase 1 — Motion', 'Motion'], ['Phase 1 - Motion', 'Motion'], ['Phase 1. Motion', 'Motion'], ['PHASE 01: Motion', 'Motion'], ['Phase One: Motion', 'Motion'], ['Chapter IV: Motion', 'Motion'], ['Module 9.5: Motion', 'Motion'], ['1-й этап: Движение', 'Движение'], ['المرحلة الأولى: الحركة', 'الحركة'], ['第1章 運動', '運動'], ['阶段一：运动', '运动'], ['フェーズ一：運動', '運動'], ['Phase 1 – 5 Senses', '5 Senses'], ['Phase 1 - 2-Factor Authentication', '2-Factor Authentication'], ['Phase 1 – 1984: a novel', '1984: a novel'],
        // These only look like it: every word and figure of theirs is the name's own.
        ...['3D vision', '1984', '1984: a novel', '12 Angry Men', '2-Factor Authentication', '3-Phase Power', 'Unit Tests: writing good ones', 'Parts: the whole engine', 'Apollo 1: the fire', 'Stage a Play', '1–2: the basics', 'Week 1–2: the basics', 'Week 1 – 2: the basics', 'Week 1 - 2', 'Type 1: insulin', 'Часть речи: имена', '第一次世界大战', '1. Weltkrieg', '4. Juli 1776', '1.5 degrees', 'Den 2. Weltkrieg verstehen', 'Día D: el desembarco', 'Jour J : le débarquement', 'Del 1945 a hoy: la democracia'].map(t => [t, t])].filter(([title, want]) => placed1(title) !== `1\u00a0${want}`).map(([title]) => `${title} -> ${placed1(title)}`);
    const listed = ['1. Motion|2. Waves', '1) Motion|2) Waves', 'Phase 1: 1. Motion|Phase 2: 2. Waves', 'Phase 1: Motion|2. Waves', '1. Motion|2. Waves|Summary|Review'].filter(t => !G.placedNames(t.split('|')).join('|').startsWith('1\u00a0Motion|2\u00a0Waves'));
    const alone = ['1', 'Phase 1', 'Phase 1:', 'Fase 1', '第1章', 'Phase 1 Clinical Trials'].filter(t => placed1(t) !== t);
    check('a name that only starts with a number stays whole, unless two phases or more start with their own, and one that is nothing but its number is not numbered again', !forms.length && !listed.length && !alone.length, [...forms, ...listed, ...alone].join(' | '));
    const spots = [[100, 100], [130, 100], [115, 130], [400, 90]].map(([x, y]) => ({ x, y })), layouts = [{ lines: ['Name'], w: 60, h: 14 }], spot = (free, strange = () => 0) => G.stageSpot(spots, spots, layouts, free, strange);
    const best = spot(() => true), above = spot((l, x, y) => y < 90), home = spot(() => true, (l, x) => +(x < 125));
    check('the new land has the name of the course, at the end those of the phases on it, then come the other courses, the largest first and no name twice', JSON.stringify(parts) === '[["1\u00a0A",2,7,false],["2\u00a0B",2,7,false],["3\u00a0C",1,7,false],["Large",2,9,true],["Small",1,8,true]]' && JSON.stringify(during.slice(0, 2)) === '[["Mine",5,7,false],["Large",2,9,true]]' && !during.some(p => /^[A-D]$|^[2-4]/.test(p[0])) && short[0].join() === 'Mine,1,7,false', JSON.stringify([parts, during, short]));
    check('a name stands beside its own topics, on no light, only on free ground and rather on its own; that of a finished phase never with more than 0.39 of it on another course\'s land', [true, false].every(stands => G.strays(0.4, stands, true) && !G.strays(0.38, stands, true)) && spots.every(p => Math.abs(p.x - best.x) > 30 || Math.abs(p.y - best.y) > 7) && Math.abs(best.x - 115) < 50 && above.y < 90 && home.x >= 125 && spot(() => false) === null, JSON.stringify([parts, best, above, home]));
    const land = [[1, [1, 0.2, 0], 0.3], [2, [0.8, 0.6, 0.3], 0.25], [3, [-0.4, 0.1, 1], 0.4]].map(([id, u, cap]) => ({ id, u, cap })), seeds = land.map(r => ({ ...r, u: G.unit3(r.u) })); let broken = true, left = 0;
    globalThis.Worker = class {
        constructor() { left++; } terminate() { left--; }
        postMessage(s) {
            const { ownerAt, ownerNear, ...lines } = G.buildTerrain(structuredClone(s));
            setTimeout(() => (broken ? this.onerror(new Error('x')) : this.onmessage({ data: structuredClone({ land: lines }) })));
        }
    };
    await G.prepareLand(land);
    check('a land worker that fails is ended, and the map traces its land itself', G.tracedLand(seeds) === undefined && left === 0, left);
    broken = false; await G.prepareLand(land);
    const own = G.buildTerrain(seeds), given = G.buildTerrain(seeds, undefined, G.tracedLand(seeds)), lines = ({ territories, borders, coasts, waterlines }) => JSON.stringify([territories, borders, coasts, waterlines]);
    const asks = Array.from({ length: 300 }, (_, i) => G.unit3([Math.sin(i), Math.cos(i * 1.7), Math.sin(i * 0.3 + 1)]));
    check('land traced beside the page is the land the map would trace', !!G.tracedLand(seeds) && lines(given) === lines(own) && asks.every(u => given.ownerAt(u) === own.ownerAt(u)) && left === 0);
}
console.log(`\ncreation globe gates: ${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
