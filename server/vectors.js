// server/vectors.js — the arithmetic both atlas layouts (plane and globe) share:
// dot product, normaliser, deterministic power iteration, nearest neighbours.
// It takes arrays of numbers and returns arrays of numbers, so a gate can check
// it without a database.

// `dot` and `nearestNeighbours` assume unit vectors (nodeEmbeddings normalises
// on write), so the dot product is the cosine. Nothing here re-normalises.
/**
 * The layout's tuned constants, shared by the plane and the sphere. Re-tuning
 * `NEIGHBOURS` means re-running the neighbourhood-score measurement: the score is
 * not monotone in k. The budget exists because the pass is O(n² · iterations) on
 * the request path, in the process that also serves every SSE stream.
 */
export const LAYOUT_NEIGHBOURS = 3;
export const LAYOUT_ANCHOR = 0.12;
export const LAYOUT_BUDGET = 3e6;
export const LAYOUT_MIN_ITERATIONS = 40;
export const LAYOUT_MAX_ITERATIONS = 220;
/**
 * Share of the drawing the regions together cover (canvas on the sheet, whole
 * sphere on the globe): enough to read as a map, little enough to leave the
 * relaxation room.
 */
export const INK_SHARE = 0.32;

export function dot(a, b) {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i] * b[i];
    return s;
}

export function normalizeInto(v) {
    let s = 0;
    for (let i = 0; i < v.length; i++) s += v[i] * v[i];
    const n = Math.sqrt(s);
    if (!n || !Number.isFinite(n)) return false;
    for (let i = 0; i < v.length; i++) v[i] /= n;
    return true;
}

// Deterministic start vector, spread across every dimension: a basis vector can
// sit in the covariance's null space and stall iteration. It must be the same on
// every build, or the map rotates between page loads.
export function seededVector(dim) {
    const v = new Float64Array(dim);
    let s = 42;
    for (let i = 0; i < dim; i++) {
        s = (s * 1103515245 + 12345) & 0x7fffffff;
        v[i] = (s / 0x7fffffff) - 0.5;
    }
    return v;
}

export function powerIteration(rows, dim, iterations = 64) {
    let v = seededVector(dim);
    let norm = Math.sqrt(v.reduce((a, x) => a + x * x, 0));
    for (let i = 0; i < dim; i++) v[i] /= norm;

    for (let it = 0; it < iterations; it++) {
        // w = Mᵀ(Mv) — the covariance applied without ever materialising it.
        const proj = rows.map(row => {
            let s = 0;
            for (let d = 0; d < dim; d++) s += row[d] * v[d];
            return s;
        });
        const w = new Float64Array(dim);
        for (let r = 0; r < rows.length; r++) {
            const p = proj[r], row = rows[r];
            for (let d = 0; d < dim; d++) w[d] += p * row[d];
        }
        norm = Math.sqrt(w.reduce((a, x) => a + x * x, 0));
        if (!norm || !Number.isFinite(norm)) return null;   // no variance left
        for (let d = 0; d < dim; d++) w[d] /= norm;
        v = w;
    }
    return v;
}

/**
 * Deflate `rows` along `v` so the next component is orthogonal to it. Mutates
 * in place.
 */
export function deflate(rows, v, dim) {
    for (const row of rows) {
        let p = 0;
        for (let d = 0; d < dim; d++) p += row[d] * v[d];
        for (let d = 0; d < dim; d++) row[d] -= p * v[d];
    }
}

/**
 * Each item's `k` nearest others by cosine, most similar first. Ties break on
 * index, so the layout does not depend on sort implementation details.
 */
export function nearestNeighbours(items, k, key = 'centroid') {
    const n = items.length;
    const lists = [];
    for (let i = 0; i < n; i++) {
        const scored = [];
        for (let j = 0; j < n; j++) {
            if (i === j) continue;
            scored.push({ j, sim: dot(items[i][key], items[j][key]) });
        }
        scored.sort((a, b) => b.sim - a.sim || a.j - b.j);
        lists.push(scored.slice(0, k));
    }
    return lists;
}
