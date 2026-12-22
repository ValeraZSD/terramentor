// What the phone's engine has not: files, the network, a model, sign-in. Its
// build puts one of these in place of each such call, so the server's modules
// load as they are and a request that gets that far says so.

let times = 0;

export class NeedsComputer extends Error {
    constructor(what) {
        super(`${what} needs the computer`);
        this.code = 'NEEDS_COMPUTER';
        this.status = 503;
        times++;
    }
}

/** Has anything absent been used since this call? A route answers its own errors, so it is asked here. */
export function neededSince() {
    const before = times;
    return () => times > before;
}

/** Stands in for the function, class or value `what`; throws when it is used. */
export const absent = (what) => new Proxy(function () { }, {
    apply() { throw new NeedsComputer(what); },
    construct() { throw new NeedsComputer(what); },
    get(_, key) { if (typeof key === 'symbol') return undefined; throw new NeedsComputer(`${what}.${key}`); },
});
