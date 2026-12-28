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
    /** The end that was answered for: a run continued to the same size ends anew. */
    end: string;
}

export const NOT_ASKED: Asked = { without: '', end: '' };

const missing = (wanted: string[], has: (id: string) => boolean) => wanted.filter(id => !has(id));

/** `end` names the end the run has come to, and is empty while it goes on. */
export function askDue(wanted: string[], has: (id: string) => boolean, end: string, asked: Asked): boolean {
    const left = missing(wanted, has).join();
    return (left !== '' && left !== asked.without) || (end !== '' && asked.end !== end);
}

/** After an answer to what was asked at `end`: `before` parts of `wanted` had no place when it was asked for.
 *  Those that `waits` names have land only when more like them are written: asking again brings nothing. */
export function answered(wanted: string[], has: (id: string) => boolean, end: string, before: number, waits: (id: string) => boolean = () => false): Asked {
    const left = missing(wanted, has);
    return { without: left.length === before || left.every(waits) ? left.join() : '', end };
}
