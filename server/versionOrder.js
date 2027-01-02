// Which of two versions is newer. A module of its own, so that the library's
// start-up check (schemaGuard.js) does not load the update check (version.js).

/**
 * Compare two release versions. Returns >0 when `a` is newer.
 *
 * Small rather than a dependency, and semver-shaped: numeric fields compare as
 * numbers (0.10.0 beats 0.9.0), and a prerelease loses to the release of the
 * same numbers. Prerelease fields compare one dot-separated field at a time,
 * numbers as numbers (semver §11): a plain string compare would put a nightly's
 * `.10` below `.9`.
 * @param {unknown} a
 * @param {unknown} b
 * @returns {number}
 */
export function compareVersions(a, b) {
    const parse = (/** @type {unknown} */ v) => {
        const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(String(v || '').trim());
        if (!m) return null;
        return { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : null };
    };
    const pa = parse(a), pb = parse(b);
    if (!pa || !pb) return 0;                       // unparseable: never "newer"
    for (let i = 0; i < 3; i++) {
        if (pa.nums[i] !== pb.nums[i]) return pa.nums[i] - pb.nums[i];
    }
    if (!pa.pre && !pb.pre) return 0;
    if (!pa.pre) return 1;                          // release beats its prerelease
    if (!pb.pre) return -1;
    const numeric = /^\d+$/;
    for (let i = 0; i < Math.max(pa.pre.length, pb.pre.length); i++) {
        const x = pa.pre[i], y = pb.pre[i];
        if (x === undefined) return -1;             // fewer fields sort first
        if (y === undefined) return 1;
        if (x === y) continue;
        const xn = numeric.test(x), yn = numeric.test(y);
        if (xn && yn) return Number(x) - Number(y);
        if (xn) return -1;                          // a number sorts below a word
        if (yn) return 1;
        return x < y ? -1 : 1;
    }
    return 0;
}
