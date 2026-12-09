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
