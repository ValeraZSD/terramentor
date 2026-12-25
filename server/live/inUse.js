// One microphone feeds one voice session: the screen teacher (routes/live.js)
// and a talk with the tutor (routes/talk.js) each say here whether they run,
// and neither starts while the other does.

/** @type {Map<string, () => boolean>} */
const running = new Map();

/** @param {string} name @param {() => boolean} isRunning */
export function sayWhenRunning(name, isRunning) { running.set(name, isRunning); }

/** @type {() => number | null} */
let spokenIn = () => null;
/** @param {() => number | null} which The conversation the running talk is kept in. */
export function sayWhichConversation(which) { spokenIn = which; }
/** Whether a talk runs, or waits paused, in this conversation. @param {number} conversationId */
export const talkRunsIn = (conversationId) => spokenIn() === conversationId;

/** Whether a voice session other than `name`'s runs. @param {string} name */
export const voiceInUseBeside = (name) => [...running].some(([n, isRunning]) => n !== name && isRunning());
