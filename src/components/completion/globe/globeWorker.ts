/** `buildGlobe`, off the page's thread: a long course is a second or two of arithmetic. */
import { buildGlobe, type Job } from './build';

const post = (message: unknown) => (self as unknown as { postMessage: (m: unknown) => void }).postMessage(message);

self.onmessage = (e: MessageEvent<Job>) => {
    try { post({ built: buildGlobe(e.data) }); } catch (err) { post({ error: String(err) }); }
};
