/**
 * The lines of a country as it opens into its cities (`openingOf`, cityLook.ts).
 *
 * Closed, a country has one border in the map's grey. With its cities in, that
 * grey looks like one more city border, so it turns the colour of the country
 * line and stays twice as wide as the city borders: the outline of the whole,
 * round the outlines of its parts. Both get thinner with small cities, or the
 * borders would cover the colours they divide.
 *
 * The sea's waterlines follow the zoom instead (`waterlines`): they read well
 * from far away, and up close they cross every narrow strait as grey scribbles
 * between two coasts.
 */

/** A city border's width, px, once a city is large, and the least it gets. */
export const CITY_BORDER_WIDTH = 1.1;
const CITY_BORDER_MIN = 0.5;
/** A border takes at most this share of a city's half-width. */
const CITY_BORDER_SHARE = 1 / 14;
/** How many city borders wide the country border is. */
const COUNTRY_BORDER_TIMES = 2.2;
/** How strongly a city border is drawn once the cities are in. */
export const CITY_BORDER_ALPHA = 0.9;

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** The waterlines' strength, 1 to 0, as the reader comes close (`near`, 0 to 1). */
export const waterlines = (near: number): number => 1 - clamp01(near);

export interface CityLines {
    /** How much of the country border is the open country's line rather than the
     *  closed one's grey: stroke both, the grey at `1 - bold`. */
    bold: number;
    /** The country border's width, px. */
    borderWidth: number;
    /** The city borders' width and strength. */
    cityBorderWidth: number;
    cityBorderAlpha: number;
}

/** The lines of a country whose cities are `shown` in and `cityPx` large. */
export function cityLines(shown: number, cityPx: number): CityLines {
    const a = clamp01(shown);
    const city = Math.max(CITY_BORDER_MIN, Math.min(CITY_BORDER_WIDTH, cityPx * CITY_BORDER_SHARE));
    return {
        bold: a,
        borderWidth: 1 + (city * COUNTRY_BORDER_TIMES - 1) * a,
        cityBorderWidth: city,
        cityBorderAlpha: CITY_BORDER_ALPHA * a,
    };
}
