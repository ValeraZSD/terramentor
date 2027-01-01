// The settings a deployment keeps to itself (server/extension.js
// `settingRefusal`), named by GET /api/auth/status before the first screen is
// drawn. A control the server would refuse is not drawn, and no sentence or
// button sends anyone to it. Empty on an ordinary install.

let refused: ReadonlySet<string> = new Set();

/** What the auth status said (src/store.ts). Anything but a list means none.
 *  True when it says something new: the store then has the open screen drawn again. */
export const setRefusedSettings = (keys: unknown): boolean => {
    const before = [...refused].join();
    refused = new Set(Array.isArray(keys) ? keys.filter((key) => typeof key === 'string') : []);
    return [...refused].join() !== before;
};

/** Does this server refuse a write to the settings row `key`? */
export const refusedHere = (key: string): boolean => refused.has(key);

/** The server sets the AI model itself: nothing about it is the learner's to put right. */
export const modelSetHere = (): boolean => refusedHere('ai_provider');
