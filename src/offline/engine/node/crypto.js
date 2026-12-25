// The part of node:crypto the study code uses. The browser's own hashing only
// answers later (`crypto.subtle` is async), and these callers need it now.

const web = globalThis.crypto;

const rotr = (x, n) => (x >>> n) | (x << (32 - n));
const rotl = (x, n) => (x << n) | (x >>> (32 - n));
/** The first 32 bits after the point of the square or cube roots of the first primes: SHA-256's constants. */
const PRIMES = [];
for (let n = 2; PRIMES.length < 64; n++) if (PRIMES.every((p) => n % p)) PRIMES.push(n);
const fraction = (x) => ((x - Math.floor(x)) * 0x100000000) >>> 0;
const K = PRIMES.map((p) => fraction(Math.cbrt(p)));

const HASHES = {
    sha256: {
        start: () => PRIMES.slice(0, 8).map((p) => fraction(Math.sqrt(p))),
        block(h, w) {
            for (let i = 16; i < 64; i++) {
                const a = w[i - 15], b = w[i - 2];
                w[i] = (w[i - 16] + (rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3)) + w[i - 7] + (rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10))) | 0;
            }
            let [a, b, c, d, e, f, g, k] = h;
            for (let i = 0; i < 64; i++) {
                const t = (k + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
                const u = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
                k = g; g = f; f = e; e = (d + t) | 0; d = c; c = b; b = a; a = (t + u) | 0;
            }
            [a, b, c, d, e, f, g, k].forEach((v, i) => { h[i] = (h[i] + v) | 0; });
        },
    },
    sha1: {
        start: () => [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0],
        block(h, w) {
            for (let i = 16; i < 80; i++) w[i] = rotl(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
            let [a, b, c, d, e] = h;
            for (let i = 0; i < 80; i++) {
                const [f, k] = i < 20 ? [(b & c) | (~b & d), 0x5a827999] : i < 40 ? [b ^ c ^ d, 0x6ed9eba1]
                    : i < 60 ? [(b & c) | (b & d) | (c & d), 0x8f1bbcdc] : [b ^ c ^ d, 0xca62c1d6];
                const t = (rotl(a, 5) + f + e + k + w[i]) | 0;
                e = d; d = c; c = rotl(b, 30); b = a; a = t;
            }
            [a, b, c, d, e].forEach((v, i) => { h[i] = (h[i] + v) | 0; });
        },
    },
};

class Hash {
    constructor(name) {
        this.hash = HASHES[name];
        if (!this.hash) throw new Error(`${name} is not made on the phone`);
        this.parts = [];
    }
    update(data, encoding) { this.parts.push(typeof data === 'string' ? Buffer.from(data, encoding) : data); return this; }
    digest(encoding) {
        const length = this.parts.reduce((n, p) => n + p.length, 0);
        const padded = new Uint8Array(((length + 72) >> 6) << 6);
        let at = 0;
        for (const p of this.parts) { padded.set(p, at); at += p.length; }
        padded[at] = 0x80;
        const view = new DataView(padded.buffer);
        view.setUint32(padded.length - 8, Math.floor(length / 0x20000000));
        view.setUint32(padded.length - 4, (length << 3) >>> 0);
        const h = this.hash.start();
        for (let from = 0; from < padded.length; from += 64) this.hash.block(h, Array.from({ length: 16 }, (_, i) => view.getInt32(from + i * 4)));
        const out = Buffer.from(new Uint8Array(h.length * 4));
        const bytes = new DataView(out.buffer);
        h.forEach((v, i) => bytes.setInt32(i * 4, v));
        return encoding ? out.toString(encoding) : out;
    }
}

export const createHash = (name) => new Hash(name);
export const randomBytes = (n) => Buffer.from(web.getRandomValues(new Uint8Array(n)));
/** From `min`, and below `max`, each as likely as the next: a draw past the last whole share of 2 ** 53 is made again. */
export const randomInt = (min, max) => {
    const range = max - min;
    if (!(range > 0 && range <= 2 ** 53)) throw new RangeError(`no number is drawn from ${min} to ${max} on the phone`);
    const shares = 2 ** 53 - 2 ** 53 % range;
    for (;;) {
        const [a, b] = web.getRandomValues(new Uint32Array(2));
        const n = a * 0x200000 + (b >>> 11);
        if (n < shares) return min + n % range;
    }
};
export const randomUUID = () => web.randomUUID();
export default { createHash, randomBytes, randomInt, randomUUID };
