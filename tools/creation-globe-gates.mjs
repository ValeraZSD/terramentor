// tools/creation-globe-gates.mjs — a course being written, on the learner's globe: which topics are lit and
// where the planet looks (src/components/creation/globe), and the land traced beside the page (atlas/landBuild.ts).
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); } else { fail++; console.log(`  FAIL  ${label} — ${extra}`); }
};
const built = await createRequire(import.meta.url)('esbuild').build({
    stdin: { contents: ['creation/globe/globeLights', 'creation/globe/globeAim', 'creation/globe/globeAsk', 'creation/globe/globeNames', 'atlas/landBuild', 'atlas/stageNames'].map(f => `export * from './src/components/${f}';`).join('\n')
        + "export { buildTerrain } from './src/components/atlas/globeTerritories'; export { unit3 } from './src/components/atlas/globeProjection'; export { GLOBE_PALEST } from './src/components/atlas/atlasColors';", resolveDir: root, loader: 'ts' },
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
    const litAt = (dark, now, end, done, plain = false) => {
        let n = 0;
        const tree = [2, 1].map((sections, p) => ({ id: `p${p}`, i: p, title: '', plain, sections: Array.from({ length: sections }, (_, s) => ({ id: `p${p}s${s}`, i: s, title: '', topics: [0, 1].map(t => ({ id: `p${p}s${s}t${t}`, i: t, n: n++, doneAt: done(n) ? n : null, doneDur: 2 })) })) }));
        const parts = tree.flatMap(p => [...(plain ? [] : [p.id]), ...p.sections.flatMap(s => [...(plain ? [] : [s.id]), ...s.topics.map(t => t.id)])]);
        const at = new Map(parts.map((id, i) => [id, { u: [i * 10, 5, 0], from: [i * 10, 5, 0], movedAt: -1, at: 0 }])), lit = new Set(), off = () => {};
        // The point itself: a filled circle on a dark page (a ring's is filled with `ring`), one picture on a light one.
        const g = { createRadialGradient: () => ({ addColorStop: off }), beginPath: off, stroke: off, arc: (x, y) => { g.last = y === 5 ? x / 10 : -1; }, fill: () => { if (g.last >= 0 && g.fillStyle !== '#fff' && dark) lit.add(g.last); }, drawImage: (it, x, y, w) => { if (it.width === 96) lit.add(Math.round((x + w / 2) / 10)); } };
        G.createLights({ w: 900, h: 700, dark, still: true, em: 1, accent: [0, 0, 1], hue: { h: 0.1, s: 0.8 }, ring: '#fff', bottom: 600 })
            .draw(g, { cx: 0, cy: 0, R: 1, k: 1, spot: u => ({ x: u[0], y: u[1], front: 1 }) }, { tree, active: null, end, now, said: false, done: 6, resumedAt: -9, endedAt: end ? 7 : -1, readyAt: Infinity }, at, []);
        return [lit.size, parts.length, parts.filter((_, i) => lit.has(i)).filter(id => !/t/.test(id)).join()].join('|');
    };
    const wholeRun = [true, false].map(dark => litAt(dark, 60, 'complete', () => true)).join(), stopped = litAt(true, 60, 'cancelled', n => n !== 4), midway = litAt(true, 2.6, null, () => true), one = litAt(true, 60, 'complete', () => true, true);
    if (page) globalThis.document = page; else delete globalThis.document;
    check('every part of a finished course is lit; a section and a phase once all of theirs is, also in a stopped run', wholeRun === '11|11|p0,p0s0,p0s1,p1,p1s0,11|11|p0,p0s0,p0s1,p1,p1s0' && stopped === '8|11|p0s0,p1,p1s0' && midway === '3|11|p0s0' && one === '6|6|', JSON.stringify([wholeRun, stopped, midway, one]));
    // A motion of its own for each: the section after its last topic, the phase after that; a topic whose place comes late puts neither out.
    const one2 = [{ id: 'p0', i: 0, sections: [{ id: 'p0s0', i: 0, topics: [0, 1].map(i => ({ id: `p0s0t${i}`, i, n: i, doneAt: 10 + i, doneDur: 2 })) }] }];
    const litOf = (...late) => Object.fromEntries(G.lightsOf(one2, new Map(['p0', 'p0s0', 'p0s0t0', 'p0s0t1'].map(id => [id, place(late.includes(id) ? 40 : 1)])), false).map(l => [l.id, Math.round(l.lit * 100) / 100]));
    const timed = litOf(), tardy = litOf('p0s0t1');
    check('a section lights when its last topic has landed and a phase when that has; a place that comes late puts neither out', timed.p0s0t1 === 11 && timed.p0s0 === 11.85 && timed.p0 === 12.7 && tardy.p0s0t1 > 40 && tardy.p0s0 === timed.p0s0 && tardy.p0 === timed.p0, JSON.stringify([timed, tardy]));
    // Many written in one poll follow each other: no heading before the last of its own, and a place that comes late moves no other light.
    const many = [0, 1].map(p => ({ id: `p${p}`, i: p, sections: [0, 1, 2].map(s => ({ id: `p${p}s${s}`, i: s, topics: [0, 1, 2, 3].map(t => ({ id: `p${p}s${s}t${t}`, i: t, n: p * 12 + s * 4 + t, doneAt: 10, doneDur: 0.5 })) })) }));
    const ids = many.flatMap(p => [p.id, ...p.sections.flatMap(s => [s.id, ...s.topics.map(t => t.id)])]), litMany = (without) => new Map(G.lightsOf(many, new Map(ids.filter(id => !without(id)).map(id => [id, place(1)])), false).map(l => [l.id, l.lit]));
    const crowd = litMany(() => false), gaps = litMany(id => /^p0s[01]t/.test(id)), after = (id, under) => under.every(u => crowd.get(id) >= crowd.get(u) + G.FLIGHT_S - 1e-6);
    check('of many topics written at once none lands after its section or phase is lit, and none moves when another gets its place', many.every(p => after(p.id, p.sections.map(s => s.id)) && p.sections.every(s => after(s.id, s.topics.map(t => t.id)))) && [...gaps].every(([id, at]) => at === crowd.get(id)), JSON.stringify([[...crowd], [...gaps]]));
    const lum = (c) => c.map(v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
    const tones = [0, 0.12, 0.35, 0.6, 0.75].flatMap(h => [0.55, 1].map(s => G.lightTones({ h, s }, false)));
    check('on a light page nothing of a light is near black, and its ring stands off the palest land three to one', tones.every(t => Object.values(t).every(c => lum(c) > 0.13) && (G.GLOBE_PALEST.light + 0.05) / (lum(t.line) + 0.05) >= 3), JSON.stringify(tones[0]));
    // A course that grows half round the planet, each topic a little beside the last. Degrees; a phone's room, in the planet's radius.
    const rad = Math.PI / 180, room = { left: 1.09, right: 1.09, up: 1.42, down: 1.57 };
    const on = (lon, lat) => [Math.sin(lon * rad) * Math.cos(lat * rad), Math.cos(lon * rad) * Math.cos(lat * rad), Math.sin(lat * rad)];
    const inside = (u, look) => {
        const lon = Math.atan2(look.middle[0], look.middle[1]), lat = Math.asin(look.middle[2]), x = u[0] * Math.cos(lon) - u[1] * Math.sin(lon), d = u[0] * Math.sin(lon) + u[1] * Math.cos(lon);
        const y = (u[2] * Math.cos(lat) - d * Math.sin(lat)) * look.k;
        return d * Math.cos(lat) + u[2] * Math.sin(lat) > 0.34 && Math.abs(x * look.k) < room.right && y < room.up && -y < room.down;
    };
    const path = Array.from({ length: 150 }, (_, i) => on(i * 1.1 + 14 * Math.sin(i * 1.9), 26 * Math.sin(i * 0.37)));
    const off = (a, u) => Math.hypot(...a.map((v, i) => v - u[i]));
    let look = null, moves = 0, lost = 0; path.forEach((u, i) => {
        const next = G.lookFor({ key: '', places: path.slice(0, i + 1).sort((a, b) => off(a, u) - off(b, u)), main: u }, room, look);
        if (next) { look = next; moves++; }
        if (!inside(u, look) || (i < 60 && !path.slice(0, i + 1).every(v => inside(v, look)))) lost++;
    });
    check('a growing course stays in view while it fits, the topic in work always, without a turn at every topic', lost === 0 && moves > 2 && moves < 30, `${lost} lost, ${moves} turns`);
    const four = G.lookFor({ key: '', places: [on(2, 0), on(6, 3), on(9, -2), on(95, 0)], main: on(2, 0) }, room, null);
    check('the first topics are what is looked at, without the one far from them', four.k > 1.5 && four.middle[1] > 0.98, `${four.k} ${four.middle}`);
    const topics = (...ids) => [{ topics: ids.map(id => ({ id })) }], placed = new Map(['a', 'b', 'c'].map((id, i) => [id, place(i)])), held = (id, name, ...ids) => ({ projects: [{ id, name }], topics: ids.map(id => ({ id })) });
    const named = (over, tree = [{ i: 0, title: 'A', sections: topics('a', 'b') }, { i: 1, title: 'B', sections: topics('b', 'c') }, { i: 2, title: 'C', sections: topics('c', 'x') }, { i: 3, title: 'D', sections: topics('y') }]) => G.namesOf(tree, over, placed, 7,
        [held(7, 'Mine', 1), held(8, 'Small', 2), held(9, 'Large', 3, 4), held(9, 'Large', 5), held(5, '1\u00a0A', 6)], id => id === 4 ? null : on(id, 0)).map(p => [p.name, p.at.length, p.course, !!p.quiet]);
    const parts = named(true), during = named(false), short = named(true, [{ i: 0, title: 'S', plain: true, sections: topics('a') }]);
    const spots = [[100, 100], [130, 100], [115, 130], [400, 90]].map(([x, y]) => ({ x, y })), layouts = [{ lines: ['Name'], w: 60, h: 14 }], spot = (free, strange = () => 0) => G.stageSpot(spots, spots, layouts, free, strange);
    const best = spot(() => true), above = spot((l, x, y) => y < 90), home = spot(() => true, (l, x) => +(x < 125));
    check('the new land has the name of the course, at the end those of the phases on it, then come the other courses, the largest first and no name twice', JSON.stringify(parts) === '[["1\u00a0A",2,7,false],["2\u00a0B",2,7,false],["3\u00a0C",1,7,false],["Large",2,9,true],["Small",1,8,true]]' && JSON.stringify(during.slice(0, 2)) === '[["Mine",5,7,false],["Large",2,9,true]]' && !during.some(p => /^[A-D]$|^[2-4]/.test(p[0])) && short[0].join() === 'Mine,1,7,false', JSON.stringify([parts, during, short]));
    check('a name stands beside its own topics, on no light, only on free ground and rather on its own; that of a finished phase never with more than 0.39 of it on another course\'s land', [true, false].every(stands => G.strays(0.4, stands, true) && !G.strays(0.38, stands, true)) && spots.every(p => Math.abs(p.x - best.x) > 30 || Math.abs(p.y - best.y) > 7) && Math.abs(best.x - 115) < 50 && above.y < 90 && home.x >= 125 && spot(() => false) === null, JSON.stringify([parts, best, above, home]));
    const land = [[1, [1, 0.2, 0], 0.3], [2, [0.8, 0.6, 0.3], 0.25], [3, [-0.4, 0.1, 1], 0.4]].map(([id, u, cap]) => ({ id, u, cap })), seeds = land.map(r => ({ ...r, u: G.unit3(r.u) }));
    let broken = true, left = 0;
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
