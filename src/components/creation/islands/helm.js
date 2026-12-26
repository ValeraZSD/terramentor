/**
 * How the boat sails. It is one thing that moves through the whole run: it has
 * a place, a heading and way on, and only its rudder and its sail change them.
 * So it cannot leap, turn on the spot or be gone, however fast the course is
 * written; written faster than it sails, it heads for the newest island and
 * leaves the ones between out.
 *
 *  - `chartRoute` finds a way it can really sail: from where it lies and points
 *    now, in curves no tighter than its turning circle, to its berth;
 *  - `createHelm` steers it along that way, a small step of time after another.
 *
 * Places are ground coordinates (x to the right, z towards us), a heading `a`
 * points along (cos a, -sin a), lengths are told in boats (`ship`).
 */
import { clamp, mix, ss, hyp } from './kit.js';

const BINS = 24, // headings the way is looked for in, 15 degrees apart
    TAU = Math.PI * 2,
    TURNS = [0, 1, -1, 2, -2, 3, -3],
    BENDS = [0, 0.12, 0.45, 2], // a wide curve before a tight one, wherever there is water for it
    MOST = 14000; // places looked at before the best so far will do
export const nearer = (a) => a - TAU * Math.round(a / TAU);

/** A queue that gives back the cheapest. */
function queue(size) {
    const Q = new Float64Array(size),
        V = new Int32Array(size);
    let n = 0;
    return {
        clear: () => { n = 0; },
        size: () => n,
        push(q, v) {
            if (n >= size) return;
            let i = n++;
            while (i) {
                const p = (i - 1) >> 1;
                if (Q[p] <= q) break;
                Q[i] = Q[p];
                V[i] = V[p];
                i = p;
            }
            Q[i] = q;
            V[i] = v;
        },
        pop() {
            const top = V[0],
                q = Q[--n],
                v = V[n];
            for (let i = 0; ; ) {
                let k = i * 2 + 1;
                if (k >= n) {
                    Q[i] = q;
                    V[i] = v;
                    return top;
                }
                if (k + 1 < n && Q[k + 1] < Q[k]) k++;
                if (Q[k] >= q) {
                    Q[i] = q;
                    V[i] = v;
                    return top;
                }
                Q[i] = Q[k];
                V[i] = V[k];
                i = k;
            }
        },
    };
}

/**
 * The finder of ways over one sea. `grid`: the chart's cells (`w` by `h`, `size`
 * pixels wide) and `at(x, z)`, the place of a ground point on the screen; `deep`
 * is how much longer a way into the picture is than it looks.
 *
 * It looks in small parts, so that no frame waits for it: after each it tells how
 * much of the most it would look at is done, and in the end it returns the way.
 */
export function chartRoute({ grid, ship, deep }) {
    const { w, h, size, at } = grid,
        N = w * h,
        S = N * BINS,
        far = new Float32Array(N),
        shut = new Uint8Array(N),
        open = queue(N * 8),
        cost = new Float32Array(S),
        from = new Int32Array(S),
        X = new Float32Array(S),
        Z = new Float32Array(S),
        done = new Uint8Array(S),
        steps = new Uint16Array(S),
        next = queue(MOST * TURNS.length + 8);
    let wayTo = null; // the distances to one berth serve every way that leads there
    const dear = (c) => (c > 69 ? c * 2.5 : c); // so near a coast that the hull would touch: rather the long way round
    const cell = (x, y) => clamp((x / size) | 0, 0, w - 1) + clamp((y / size) | 0, 0, h - 1) * w;

    function distances(C, goal) {
        const e = cell(...at(goal[0], goal[1]));
        if (wayTo?.C === C && wayTo.e === e) return;
        wayTo = { C, e };
        far.fill(1e9);
        shut.fill(0);
        open.clear();
        far[e] = 0;
        open.push(0, e);
        while (open.size()) {
            const c = open.pop();
            if (shut[c]) continue;
            shut[c] = 1;
            const cx = c % w,
                cy = (c / w) | 0;
            for (let dy = -1; dy <= 1; dy++)
                for (let dx = -1; dx <= 1; dx++) {
                    const x = cx + dx,
                        y = cy + dy;
                    if ((!dx && !dy) || x < 0 || y < 0 || x >= w || y >= h) continue;
                    const m = y * w + x,
                        d = far[c] + hyp(dx, dy * deep) * (dear(C[m]) + dear(C[c])) * 0.5;
                    if (!shut[m] && d < far[m]) {
                        far[m] = d;
                        open.push(d, m);
                    }
                }
        }
    }

    /** From `p` ({x, z, a, v}) to `goal` ([x, z]): points a tenth of a boat apart. */
    return function* route(C, p, goal) {
        distances(C, goal);
        yield 0;
        const [g0, g1] = at(goal[0], goal[1]),
            [s0, s1] = at(p.x, p.z),
            unit = Math.max(20, hyp(at(p.x + ship, p.z)[0] - s0, 0)), // the boat's length on the screen, about
            step = ship * Math.max(0.55, (1.55 * size) / unit),
            near = (step / ship) * unit * 0.8,
            bend = TAU / BINS,
            stop = ((p.v ?? 0) ** 2 / 1.9 + 0.2) / (step / ship); // steps it needs to lose its way in
        cost.fill(1e9);
        done.fill(0);
        next.clear();
        const b0 = ((Math.round(p.a / bend) % BINS) + BINS) % BINS,
            s = cell(s0, s1) * BINS + b0;
        cost[s] = 0;
        from[s] = -1;
        steps[s] = 0;
        X[s] = p.x;
        Z[s] = p.z;
        next.push(far[(s / BINS) | 0], s);
        let end = -1,
            most = MOST,
            best = s,
            left = 1e9,
            tried = 0,
            last = 1e9;
        while (next.size() && tried < most) {
            const n = next.pop();
            if (n < 0) {
                end = ~n;
                break;
            }
            if (done[n]) continue;
            done[n] = 1;
            tried++;
            if (tried % 64 === 0) yield tried / MOST;
            const x = X[n],
                z = Z[n],
                b = n % BINS,
                a = b * bend,
                here = at(x, z),
                c0 = C[(n / BINS) | 0],
                f = far[(n / BINS) | 0];
            if (f < left) {
                left = f;
                best = n;
            }
            if (hyp(here[0] - g0, (here[1] - g1) * deep) < near) {
                // arrived: best with its side to us and with open water before its bow
                const q = at(x + Math.cos(a) * ship * 1.5, z - Math.sin(a) * ship * 1.5);
                let on = 0; // too fast to stop here: it runs on past its berth, so that needs open water too, or it comes round first
                for (let i = steps[n]; i < stop; i++) {
                    const l = (i - steps[n] + 1) * step,
                        e = at(x + Math.cos(a) * l, z - Math.sin(a) * l);
                    const c = C[cell(e[0], e[1])];
                    on += c > 69 ? 60 + c * 8 : c * 0.2;
                }
                // and it has to leave again: is there room to come round, by one side or the other
                let out = 1e9;
                for (const w of [1, -1]) {
                    let shore = 0;
                    for (let j = 1; j < 7; j++) {
                        const b = a + w * j * 0.55,
                            l = 0.75 * ship * w,
                            e = at(x + l * (Math.sin(b) - Math.sin(a)), z + l * (Math.cos(b) - Math.cos(a)));
                        if (C[cell(e[0], e[1])] > 115) shore += 30;
                    }
                    out = Math.min(out, shore);
                }
                const k = on + out + cost[n] + Math.max(0, Math.abs(Math.sin(a)) - 0.5) * 14 + Math.min(C[cell(q[0], q[1])], 300) * 0.05 + Math.min(c0, 300) * 0.1
                        + hyp(here[0] - g0, (here[1] - g1) * deep) / size;
                if (k < last) {
                    last = k;
                    end = n; // the best so far, if no better one turns up soon
                    most = Math.min(most, tried + 4000);
                    next.push(k, ~n);
                }
            }
            for (const t of TURNS) {
                const a1 = a + t * bend * 0.5,
                    x1 = x + Math.cos(a1) * step,
                    z1 = z - Math.sin(a1) * step,
                    q = at(x1, z1);
                if (q[0] < 0 || q[1] < 0 || q[0] >= w * size || q[1] >= h * size) continue;
                const c = cell(q[0], q[1]),
                    m = c * BINS + ((b + t + BINS) % BINS),
                    half = C[cell((q[0] + here[0]) / 2, (q[1] + here[1]) / 2)],
                    long = hyp(q[0] - here[0], (q[1] - here[1]) * deep) / size,
                    d = cost[n] + long * (dear(c0) + 2 * dear(half) + dear(C[c])) * 0.25 + BENDS[Math.abs(t)];
                if (done[m] || d >= cost[m]) continue;
                cost[m] = d;
                from[m] = n;
                steps[m] = steps[n] + 1;
                X[m] = x1;
                Z[m] = z1;
                next.push(d + far[c], m);
            }
        }
        const P = [];
        for (let n = end < 0 ? best : end; n >= 0; n = from[n]) P.push([X[n], Z[n]]);
        P.reverse();
        if (P.length < 2) P.push([p.x + Math.cos(p.a) * ship * 0.5, p.z - Math.sin(p.a) * ship * 0.5]);
        const way = smooth(P, ship * 0.1);
        // where a coast is less than a boat and a half away it goes slowly
        way.slow = way.P.map(([x, z]) => {
            for (let j = 0; j < 8; j++) {
                const e = at(x + Math.cos(j * 0.7854) * ship * 1.4, z - Math.sin(j * 0.7854) * ship * 1.4);
                if (C[cell(e[0], e[1])] > 400) return 1;
            }
            return 0;
        });
        return way;
    };
}

/** The same way through its points without a corner, in even steps. */
export function smooth(P, step, ring) {
    let L = P;
    for (let k = 0; k < 3; k++) {
        const o = [];
        for (let i = 0; i < L.length - (ring ? 0 : 1); i++) {
            const a = L[i],
                b = L[(i + 1) % L.length];
            o.push([mix(a[0], b[0], 0.25), mix(a[1], b[1], 0.25)], [mix(a[0], b[0], 0.75), mix(a[1], b[1], 0.75)]);
        }
        L = ring ? o : [P[0], ...o, P.at(-1)];
    }
    if (ring) L.push(L[0]);
    const O = [L[0]];
    let rest = step;
    for (let i = 1; i < L.length; i++) {
        let [x, z] = L[i - 1];
        for (;;) {
            const l = hyp(L[i][0] - x, L[i][1] - z);
            if (!(l >= rest)) {
                rest -= l;
                break;
            }
            x = mix(x, L[i][0], rest / l);
            z = mix(z, L[i][1], rest / l);
            O.push([x, z]);
            rest = step;
        }
    }
    return { P: O, step, ring: !!ring };
}

const RUDDER = 0.16, // seconds until it lies where it is put
    TIGHT = 1 / 0.64, // its smallest turning circle, one over boats
    ROUND = 1.7, // and how fast it comes round at most: a sharp turn is sailed slowly
    FAST = 3, // boats a second
    NARROW = 1.9, // between two coasts
    CALM = 1.35;

/**
 * The boat itself. `to(way)` gives it a way to sail, `step(t)` brings it to a
 * moment; between two moments it does what a boat can do in that time.
 */
export function createHelm({ ship, x, z, a, v = 0, t }) {
    const b = {
            t, x, z, a, v, k: 0, push: 0, // k: how it bends now, one over boats; push: what its speed changes by
            side: Math.cos(a) < 0 ? -1 : 1, boom: 0, swing: 0, lean: 0, dip: 0,
            way: null, i: 0, far: 0, rest: t, hold: false,
            wake: [], run: 0,
        },
        boomFor = () => b.side * (0.62 + 0.5 * Math.max(0, Math.sin(b.a)) + 0.26 * Math.max(0, -Math.sin(b.a)));
    b.boom = boomFor();
    const mark = () => {
        b.wake.unshift([b.x, b.z, b.run, b.t]);
        if (b.wake.length > 90) b.wake.pop();
    };
    mark();

    function one(h) {
        b.t += h;
        const W = b.way;
        let aim = 0,
            want = 0;
        if (W) {
            const P = W.P,
                n = P.length,
                get = (i) => P[W.ring ? i % n : Math.min(i, n - 1)],
                d2 = (i) => { const q = get(i); return (q[0] - b.x) ** 2 + (q[1] - b.z) ** 2; };
            for (let k = 0; k < n && (W.ring || b.i < n - 1) && d2(b.i + 1) <= d2(b.i); k++) b.i++;
            if (W.ring) b.i %= n;
            const left = W.ring ? 1e9 : (n - 1 - b.i) * W.step / ship;
            b.far = left;
            // what it steers for lies ahead on its way; past the end the way goes straight on
            const ahead = 0.62 + 0.22 * b.v,
                m = b.i + (ahead * ship) / W.step;
            let [qx, qz] = get(Math.floor(m));
            const [rx, rz] = get(Math.floor(m) + 1);
            qx = mix(qx, rx, m % 1);
            qz = mix(qz, rz, m % 1);
            if (!W.ring && m > n - 1) {
                const [ex, ez] = P[n - 1],
                    [fx, fz] = P[Math.max(0, n - 4)],
                    l = hyp(ex - fx, ez - fz) || 1,
                    o = (m - n + 1) * W.step;
                qx = ex + ((ex - fx) / l) * o;
                qz = ez + ((ez - fz) / l) * o;
            }
            const dx = qx - b.x,
                dz = qz - b.z,
                off = nearer(Math.atan2(-dz, dx) - b.a);
            aim = clamp((2 * Math.sin(clamp(off, -1.5, 1.5))) / (hyp(dx, dz) / ship + 0.05), -TIGHT, TIGHT);
            const pace = W.ring ? CALM : mix(1.7, FAST, ss(2, 12, left));
            let near = 0;
            if (W.slow) for (let k = b.i; k < b.i + 12 && !near; k += 3) near = W.slow[Math.min(k, n - 1)];
            want = b.hold ? 0 : Math.min(near ? NARROW : pace, ROUND / Math.max(0.1, Math.abs(b.k), Math.abs(aim)), 1.05 * left, Math.sqrt(1.9 * left));
            if (left < 0.04) want = 0;
        }
        b.k += (aim - b.k) * (1 - Math.exp(-h / RUDDER));
        const pull = clamp((want - b.v) / 0.35, -2.2, 1.25);
        b.push += (pull - b.push) * (1 - Math.exp(-h / 0.14));
        b.v = Math.max(0, b.v + b.push * h);
        if (want === 0 && b.v < 0.012) b.v = b.push = 0;
        const go = b.v * h,
            a1 = b.a + clamp(b.k * go, -ROUND * 1.12 * h, ROUND * 1.12 * h);
        b.x += Math.cos((b.a + a1) / 2) * go * ship;
        b.z -= Math.sin((b.a + a1) / 2) * go * ship;
        b.a = nearer(a1);
        b.run += go;
        if (b.v > 0) b.rest = b.t;
        // the wind blows from us out to sea: the boom lies away from it and goes over when the boat has come round
        if (Math.cos(b.a) * b.side < -0.16) b.side = -b.side;
        const pullB = 26 * (boomFor() - b.boom) - 9.6 * b.swing;
        b.swing += pullB * h;
        b.boom += b.swing * h;
        const lean = b.side * 0.1 * ss(0, 2.4, b.v) + 0.15 * (b.k / TIGHT) * Math.min(1, b.v / 1.4);
        b.lean += (lean - b.lean) * (1 - Math.exp(-h / 0.4));
        b.dip += (0.03 * b.push - b.dip) * (1 - Math.exp(-h / 0.3));
        if (b.run - b.wake[0][2] > 0.07) mark();
    }

    return {
        b,
        ship,
        /** A new way from where it is now. */
        to(way) {
            b.way = way;
            b.i = 0;
            if (way?.ring) {
                let best = 1e9;
                way.P.forEach(([x, z], i) => {
                    const d = hyp(x - b.x, z - b.z);
                    if (d < best) {
                        best = d;
                        b.i = i;
                    }
                });
            }
        },
        /** Where it will be in `s` seconds if nothing else is said to it. */
        soon(s) {
            const now = { ...b, wake: [...b.wake] },
                n = Math.round(s * 60);
            for (let i = 0; i < n; i++) one(s / n);
            const { x, z, a, v } = b;
            Object.assign(b, now);
            return { x, z, a, v };
        },
        /** Lies still: no way on, and none to go. */
        lies: () => b.v === 0 && (!b.way || b.hold || (!b.way.ring && b.far < 0.6)),
        /** To this moment, `hold`: the run has stopped, so it loses its way and stays. */
        step(t, hold) {
            b.hold = hold;
            const d = Math.min(20, t - b.t), // a page that was hidden for minutes: by then it lies at its berth
                n = Math.ceil(d * 60 - 1e-6);
            for (let i = 0; i < n; i++) one(d / n);
            b.t = Math.max(b.t, t);
        },
        /** Where it was `far` boats ago, how long ago that is, and how much of its way it still knows before that. */
        behind(far) {
            const d = b.run - far,
                W = b.wake,
                more = d - W.at(-1)[2];
            let p = [b.x, b.z, b.run, b.t];
            if (far <= 0) return [p[0], p[1], 0, more];
            for (const q of W) {
                if (q[2] <= d) {
                    const k = p[2] > q[2] ? (p[2] - d) / (p[2] - q[2]) : 0;
                    return [mix(p[0], q[0], k), mix(p[1], q[1], k), b.t - mix(p[3], q[3], k), more];
                }
                p = q;
            }
            return [p[0], p[1], 99, 0];
        },
    };
}
