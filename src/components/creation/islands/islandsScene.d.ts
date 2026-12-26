import type { SceneMoment } from '../sceneState';

interface Box { x: number; y: number; w: number; h: number }

/** The boat as it sails: its place in parts of the canvas, its heading, its speed and the picture it sailed in. */
export interface BoatAt { x: number; y: number; a: number; v: number; w: number; h: number; rtl: boolean }

/** The phrases under the islands, in the language of the page. `total` 0: not known yet. */
export interface IslandWords {
    none: string;
    planning: string;
    writing: string;
    stopped: string;
    stoppedAt(n: number, total: number): string;
    some(n: number, total: number): string;
    of(n: number, total: number): string;
    all(n: number): string;
}

/** What the page tells the scene about itself. Lengths are CSS pixels of the canvas. */
export interface IslandsEnv {
    gl: WebGLRenderingContext;
    w: number;
    h: number;
    dpr: number;
    dark: boolean;
    phone: boolean;
    rtl: boolean;
    /** Motion is reduced: everything stands still and changes by a fade. */
    still: boolean;
    /** The learner's text size, 1 for the standard one. */
    em: number;
    font: string;
    accent: [number, number, number];
    /** Where the page's own words stand, kept quiet, and the free sea above or beside them. */
    quiet: Box;
    beside: boolean;
    field: Box;
    /** How far the corner buttons reach in from the left and from the right. */
    edge: [number, number];
    /** The pressed button the sea comes out of. */
    origin: Box & { r: number; fill: [number, number, number] | null };
    /** Gives this course's sea its own light, land and roofs; the same for every scene of one run. */
    seed: string;
    words: IslandWords;
    /** Where the boat was in the picture before this one, if there was one. */
    boat?: BoatAt | null;
}

export interface Islands {
    draw(state: Omit<SceneMoment, 'open'> & { open: SceneMoment['open'] | 'mid'; t: number; leave: number }): void;
    landed(): number;
    /** The phase whose island or name stands at this place of the canvas. */
    at(x: number, y: number): string | null;
    /** Null while there is none under way, and where motion is reduced. */
    boat(): BoatAt | null;
    dispose(): void;
}

/** Seconds until the sea has come in over the page, and those it takes to leave. */
export const ENTER_S: number;
export const LEAVE_S: number;
export function prepareIslands(gl: WebGLRenderingContext): unknown;
export function islandsReady(gl: WebGLRenderingContext): boolean;
export function createIslands(canvas: HTMLCanvasElement, env: IslandsEnv): Islands;
export function seaInk(accent: [number, number, number], dark: boolean): { ink: string; chip: string; water: string };
