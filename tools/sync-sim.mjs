// tools/sync-sim.mjs — the long run of the sync simulator (tools/lib/syncSim.mjs):
// copies of one library edit apart and sync with one master in random order,
// with faults, clocks hours off and masters restored from backups, and must
// end the same. The normal gates run a short seeded run of it
// (tools/sync-master-gates.mjs); this one runs nightly
// (.github/workflows/sync-sim-nightly.yml), on new seeds each night.
//
// Run:  node tools/sync-sim.mjs                       15 minutes from tonight's first seed
//       node tools/sync-sim.mjs --minutes 5 --steps 600
//       node tools/sync-sim.mjs --first 2003000 --seeds 1 --watch
//         one seed again, stopping at the first step that leaves a copy broken
//         and printing the steps before it
//
// A failing seed prints its number, so the run that found it can be repeated
// anywhere with --first N --seeds 1.

const S = await import(new URL('./lib/syncSim.mjs', import.meta.url).href);

const arg = (name, fallback) => {
    const i = process.argv.indexOf(`--${name}`);
    return i > 0 ? Number(process.argv[i + 1]) : fallback;
};
const DAY = 86_400_000;
// Each night its own seeds: the day's number times a thousand.
const first = arg('first', Math.floor(Date.now() / DAY) * 1000);
const seeds = arg('seeds', Infinity);
const steps = arg('steps', 600);
const minutes = arg('minutes', 15);
const watch = process.argv.includes('--watch');
// The nightly job stops at 30 minutes, setup included.
const MAX_MINUTES = 25;
const bad = [
    !(Number.isSafeInteger(first) && first >= 0) && 'first',
    // Left out, --seeds is open-ended and the deadline ends the run; given, it is a count.
    !((seeds === Infinity && !process.argv.includes('--seeds')) || (Number.isSafeInteger(seeds) && seeds > 0)) && 'seeds',
    !(Number.isSafeInteger(steps) && steps > 0) && 'steps',
    !(Number.isFinite(minutes) && minutes > 0 && minutes <= MAX_MINUTES) && 'minutes',
].filter(Boolean);
if (bad.length) {
    console.log(bad.map(n => `--${n}: ${process.argv[process.argv.indexOf(`--${n}`) + 1]} is not allowed `
        + (n === 'minutes' ? `(above 0, at most ${MAX_MINUTES})` : '(a whole number)')).join('\n'));
    process.exit(2);
}

const template = S.bootTemplate();
const t0 = Date.now();
let r;
if (watch) {
    const one = await S.runSeed(template, first, { steps, watch: true });
    console.log(one.ok ? `seed ${first}: ok` : `seed ${first}:\n  ${one.problems.join('\n  ')}`);
    process.exit(one.ok ? 0 : 1);
} else {
    r = await S.runSeeds(template, {
        first, seeds, steps, untilMs: t0 + minutes * 60_000,
        log: (m) => console.log(m.slice(0, 6000)),
    });
}
const s = ((Date.now() - t0) / 1000).toFixed(0);
console.log(`sync simulator: seeds ${first}..${first + r.seeds - 1} (${r.seeds} seeds x ${steps} steps, ${r.copies} copies), `
    + `${r.moves} moves, ${r.rounds} rounds (${r.faults} cut short), ${r.restores} masters restored, ${r.files} files moved, ${r.freed} freed, `
    + `${r.merged} merged, ${r.refused} refused, ${r.rows} rows at the end, ${s} s`);
console.log(`  moves: ${Object.entries(r.kinds).map(([k, v]) => `${k} ${v}`).join(', ')}`);
console.log(`  kept versions by reason: ${Object.entries(r.reasons).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}`);
console.log(`  topic estimates compared with the master's after a round: ${r.estimateChecks}`);
console.log(`  study-time rows compared with what was measured: ${r.studyChecks}`);
console.log(`  races at the end of each seed: ${r.drags} topics dragged into a section as its removal came, ${r.hoursTwice} hours studied twice around a restore, `
    + `${r.secondNames} study-time rows under a second name`);
if (!r.seeds) {
    console.log('no seed ran');
    process.exit(1);
}
if (r.failed.length) {
    console.log(`FAILED seeds: ${r.failed.map(f => f.seed).join(', ')} (repeat one: node tools/sync-sim.mjs --first N --seeds 1 --watch)`);
    process.exit(1);
}
console.log('every seed ended with every copy the same as the master');
