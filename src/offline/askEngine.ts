// Where the app asks this device's study engine. The engine's page side
// (engineClient.ts) is fetched by itself, once a course is on this device: the
// first screen of a device without one does not wait for it. The service worker
// keeps it with the app (`ON_DEMAND` in tools/vite-plugin-sw.mjs).
import { dropLeftFilled, heldCourses, onCoursesChange } from './courses';
import type { DeviceReply, DeviceRequest } from './engineClient';

let client: Promise<typeof import('./engineClient') | null> | null = null;
const load = () => client ??= import('./engineClient').catch((e) => {
    console.error('[study engine] the page could not load its side of it:', e);
    client = null;
    return null;
});

/** What this device can say to a request, or null. */
export const askDevice = async (request: DeviceRequest): Promise<DeviceReply | null> => (await load())?.askDevice(request) ?? null;
/** What this device makes of an answer that waits to be sent, or null: the reply its request would get. */
export const deviceTake = async (id: string): Promise<DeviceReply | null> => (await load())?.deviceTake(id) ?? null;

if (typeof window !== 'undefined') {
    const look = () => {
        if (heldCourses().length) void load();
        else void dropLeftFilled().catch((e) => { console.error('[study engine] what it filled is still here:', e); });
    };
    onCoursesChange(look);
    look();
}
