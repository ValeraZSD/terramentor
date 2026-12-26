/**
 * When the server is asked for the places of a course being written.
 *
 * Whenever a part of it has none, until an answer brings nothing new for the same parts; and once
 * more when the run is over, for what it wrote last. A part that never gets a place (its vector
 * could not be made) must not be asked for as long as the screen is open.
 */

export interface Asked {
    /** The parts still without a place after an answer that brought none of them. */
    without: string;
    /** The size of the course at the end that was answered for. */
    end: string;
}

export const NOT_ASKED: Asked = { without: '', end: '' };

const missing = (wanted: string[], has: (id: string) => boolean) => wanted.filter(id => !has(id));

export function askDue(wanted: string[], has: (id: string) => boolean, ended: boolean, asked: Asked): boolean {
    const left = missing(wanted, has).join();
    return (left !== '' && left !== asked.without) || (ended && asked.end !== `${wanted.length}`);
}

/** After an answer: `before` parts of `wanted` had no place when it was asked for. */
export function answered(wanted: string[], has: (id: string) => boolean, ended: boolean, before: number): Asked {
    const left = missing(wanted, has);
    return { without: left.length === before ? left.join() : '', end: ended ? `${wanted.length}` : '' };
}
