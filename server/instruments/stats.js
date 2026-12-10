// server/instruments/stats.js — the exact binomial sums the instrument checks
// rest on: how likely a run of answers is under a given hit rate, and how high
// a hit rate measured on a pool could really be.

const logFactorials = [0];
function logFactorial(n) {
    for (let i = logFactorials.length; i <= n; i++) logFactorials[i] = logFactorials[i - 1] + Math.log(i);
    return logFactorials[n];
}

/** P(X >= k) for X ~ Binomial(n, p), summed exactly in log space. */
export function binomialTail(n, k, p) {
    if (k <= 0) return 1;
    if (k > n) return 0;
    if (p <= 0) return 0;
    if (p >= 1) return 1;
    const lp = Math.log(p);
    const lq = Math.log1p(-p);
    let sum = 0;
    for (let i = k; i <= n; i++) {
        sum += Math.exp(logFactorial(n) - logFactorial(i) - logFactorial(n - i) + i * lp + (n - i) * lq);
    }
    return Math.min(1, sum);
}

/**
 * The one-sided upper confidence bound (Clopper-Pearson) of a rate seen as
 * `k` hits in `n`: the highest rate under which seeing `k` or fewer still has
 * a chance of at least 1 - confidence.
 */
export function clopperPearsonUpper(k, n, confidence = 0.95) {
    if (n <= 0) return 1;
    if (k >= n) return 1;
    const alpha = 1 - confidence;
    let lo = k / n;
    let hi = 1;
    for (let i = 0; i < 80; i++) {
        const mid = (lo + hi) / 2;
        // P(X <= k) falls as the rate rises.
        if (1 - binomialTail(n, k + 1, mid) > alpha) lo = mid; else hi = mid;
    }
    return hi;
}

/** One-sided sign test: P(at least `a` of a+b fair coin flips land one way). */
export function signTest(a, b) {
    return binomialTail(a + b, a, 0.5);
}

/**
 * The standard normal quantile: the z with P(Z <= z) = p (Acklam's rational
 * approximation, good to about 1e-9 over 0 < p < 1).
 */
export function normalQuantile(p) {
    if (!(p > 0 && p < 1)) return p <= 0 ? -Infinity : Infinity;
    const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.383577518672690e2, -3.066479806614716e1, 2.506628277459239];
    const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
    const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
    const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
    const lo = 0.02425;
    if (p < lo) {
        const q = Math.sqrt(-2 * Math.log(p));
        return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
    }
    if (p > 1 - lo) return -normalQuantile(1 - p);
    const q = p - 0.5;
    const r = q * q;
    return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

/**
 * Student's t quantile with `df` degrees of freedom (the Cornish-Fisher
 * expansion around the normal; within 0.01 of the tables from df 5 on).
 */
export function tQuantile(p, df) {
    const z = normalQuantile(p);
    if (!Number.isFinite(z) || !(df > 0)) return z;
    const z3 = z ** 3;
    const z5 = z ** 5;
    const z7 = z ** 7;
    return z + (z3 + z) / (4 * df) + (5 * z5 + 16 * z3 + 3 * z) / (96 * df ** 2) + (3 * z7 + 19 * z5 + 17 * z3 - 15 * z) / (384 * df ** 3);
}

/** The chi-square quantile with `df` degrees of freedom (Wilson-Hilferty). */
export function chiSquareQuantile(p, df) {
    const z = normalQuantile(p);
    const h = 2 / (9 * df);
    return df * Math.max(0, 1 - h + z * Math.sqrt(h)) ** 3;
}

/**
 * Quadratic weighted kappa over scores on several scales, pooled: each pair is
 * { a, b, levels } (two whole levels from 0 to levels - 1). The disagreement
 * of a pair is ((a - b) / (levels - 1))^2; the chance disagreement of a scale
 * comes from the two raters' own spread of levels on it. Kappa is 1 minus the
 * observed disagreement over the chance one, summed over every scale; null
 * when nothing varies (no chance disagreement to compare with).
 */
export function quadraticKappa(pairs) {
    const byScale = new Map();
    for (const p of pairs) {
        if (!byScale.has(p.scale ?? p.levels)) byScale.set(p.scale ?? p.levels, []);
        byScale.get(p.scale ?? p.levels).push(p);
    }
    let observed = 0;
    let chance = 0;
    for (const list of byScale.values()) {
        const k = list[0].levels;
        if (k < 2) continue;
        const n = list.length;
        const ca = new Array(k).fill(0);
        const cb = new Array(k).fill(0);
        for (const { a, b } of list) {
            ca[a]++;
            cb[b]++;
            observed += ((a - b) / (k - 1)) ** 2;
        }
        for (let i = 0; i < k; i++) {
            for (let j = 0; j < k; j++) chance += (ca[i] * cb[j] / n) * ((i - j) / (k - 1)) ** 2;
        }
    }
    if (chance <= 0) return null;
    return 1 - observed / chance;
}

/**
 * A percentile bootstrap of a statistic over clusters (whole answers, each
 * with its scores): resample the clusters `draws` times with `rng`, and return
 * the `alpha` quantile of the statistic (a draw whose statistic is null is
 * left out).
 */
export function bootstrapQuantile(clusters, statistic, { rng, draws = 2000, alpha = 0.025 } = {}) {
    const n = clusters.length;
    if (!n) return null;
    const values = [];
    for (let d = 0; d < draws; d++) {
        const sample = [];
        for (let i = 0; i < n; i++) sample.push(clusters[Math.floor(rng() * n)]);
        const v = statistic(sample);
        if (v !== null && Number.isFinite(v)) values.push(v);
    }
    if (!values.length) return null;
    values.sort((x, y) => x - y);
    return values[Math.min(values.length - 1, Math.max(0, Math.floor(alpha * values.length)))];
}

/** Mean and sample standard deviation. */
export function meanAndSd(values) {
    const n = values.length;
    if (!n) return { n: 0, mean: null, sd: null };
    const mean = values.reduce((s, v) => s + v, 0) / n;
    const sd = n > 1 ? Math.sqrt(values.reduce((s, v) => s + (v - mean) ** 2, 0) / (n - 1)) : 0;
    return { n, mean, sd };
}
