// Test fixture (never shipped): pick the longest of four bars. Correct by
// construction; the mutants in mutants.mjs break it one way at a time.

const LETTERS = ['A', 'B', 'C', 'D'];
const f = (n) => Math.round(n * 100) / 100;

export function make(knobs, rng) {
    const top = rng.int(60, 95);
    const others = [0, 1, 2].map(() => rng.int(15, top - knobs.gap));
    const lengths = rng.shuffle([top, ...others]);
    const right = LETTERS[lengths.indexOf(top)];
    const bars = lengths.map((len, i) =>
        `<rect data-name="bar" x="40" y="${16 + i * 34}" width="${f(len * 1.8)}" height="22" fill="series-${i + 1}"/>`
        + `<text x="28" y="${32 + i * 34}" font-size="14" text-anchor="end" fill="fg">${LETTERS[i]}</text>`).join('');
    return {
        prompt: 'Which bar is the longest?',
        picture: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 220 150">${bars}</svg>`,
        alt: 'Four horizontal bars labelled A to D, of different lengths.',
        input: { kind: 'multiple_choice', options: LETTERS.slice() },
        key: right,
        claims: [{ type: 'count', name: 'bar', value: 4 }],
    };
}
