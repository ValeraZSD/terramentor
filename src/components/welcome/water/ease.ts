export const clamp = (x: number, a: number, b: number) => (x < a ? a : x > b ? b : x);

/** 0 before `a`, 1 after `b`, smooth between; `a` may be the larger one. */
export const ease = (a: number, b: number, x: number) => { const k = clamp((x - a) / (b - a), 0, 1); return k * k * (3 - 2 * k); };
