/** Traces the land for `landBuild.ts`, off the page's thread. */
import { buildTerrain } from './globeTerritories';

self.onmessage = (e: MessageEvent) => {
    const { territories, borders, coasts, waterlines, landShare } = buildTerrain(e.data);
    (self as unknown as { postMessage: (m: unknown) => void }).postMessage({ land: { territories, borders, coasts, waterlines, landShare } });
};
