import { useSyncExternalStore } from 'react';
import { onServerReachChange, serverDown } from '../utils/serverReach';

/** True while the computer the app runs on cannot be reached (`utils/serverReach.ts`). */
export function useServerDown(): boolean {
    return useSyncExternalStore(onServerReachChange, serverDown, serverDown);
}
