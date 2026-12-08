// Test fixture (never shipped): read a share off a ring or a bar, or a reading
// off a gauge, at a glance. Correct by construction; the mutants in
// mutants.mjs break it one way at a time.

const R = 70;
const f = (n) => Math.round(n * 100) / 100;

// A point on a circle, `turn` of the way round clockwise from the top.
function point(cx, cy, r, turn) {
    const a = turn * 2 * Math.PI;
    return [cx + r * Math.sin(a), cy - r * Math.cos(a)];
}

function ring(v) {
    const [x, y] = point(100, 100, R, v / 100);
    const large = v > 50 ? 1 : 0;
    return {
        picture: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">'
            + `<circle data-name="track" cx="100" cy="100" r="${R}" fill="none" stroke="border" stroke-width="24"/>`
            + `<path data-name="arc" d="M 100 ${100 - R} A ${R} ${R} 0 ${large} 1 ${f(x)} ${f(y)}" fill="none" stroke="accent" stroke-width="24"/>`
            + '<text x="100" y="194" font-size="13" text-anchor="middle" fill="muted">share of the ring</text>'
            + '</svg>',
        alt: 'A ring with part of its track filled in, starting at the top and running clockwise.',
        claims: [{ type: 'share', part: 'arc', whole: 'track' }],
    };
}

function bar(v) {
    return {
        picture: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 90">'
            + '<rect data-name="track" x="20" y="24" width="200" height="24" fill="border"/>'
            + `<rect data-name="bar" x="20" y="24" width="${f(2 * v)}" height="24" fill="accent"/>`
            + '<text x="20" y="72" font-size="13" text-anchor="start" fill="muted">0</text>'
            + '<text x="220" y="72" font-size="13" text-anchor="end" fill="muted">100</text>'
            + '</svg>',
        alt: 'A horizontal bar partly filled from the left, with 0 at its left end and 100 at its right end.',
        claims: [{ type: 'share', part: 'bar', whole: 'track' }],
    };
}

function gauge(v) {
    // A half circle from 0 on the left, over the top, to 100 on the right.
    const [x, y] = point(120, 120, 90, -0.25 + v / 200);
    return {
        picture: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 150">'
            + '<path data-name="scale" d="M 30 120 A 90 90 0 0 1 210 120" fill="none" stroke="muted" stroke-width="4"/>'
            + `<line x1="120" y1="120" x2="${f(x)}" y2="${f(y)}" stroke="fg" stroke-width="3"/>`
            + `<circle data-name="tip" cx="${f(x)}" cy="${f(y)}" r="7" fill="accent"/>`
            + '<text x="30" y="142" font-size="13" text-anchor="middle" fill="muted">0</text>'
            + '<text x="210" y="142" font-size="13" text-anchor="middle" fill="muted">100</text>'
            + '</svg>',
        alt: 'A half-circle gauge running from 0 on the left to 100 on the right, with a needle.',
        claims: [{ type: 'position', mark: 'tip', scale: 'scale' }],
    };
}

export function make(knobs, rng) {
    const v = knobs.step === 1 ? rng.int(5, 95) : 5 * rng.int(1, 19);
    const shape = knobs.shape;
    const drawn = shape === 'ring' ? ring(v) : shape === 'bar' ? bar(v) : gauge(v);
    return {
        prompt: shape === 'gauge' ? 'What value does the needle point at?' : 'What percentage of the track is filled?',
        picture: drawn.picture,
        alt: drawn.alt,
        input: { kind: 'numeric' },
        key: v,
        facets: { shape },
        claims: drawn.claims,
    };
}

export function measure(response, key) {
    return { error: Math.abs(Number(response) - key) };
}
