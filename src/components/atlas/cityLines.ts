/**
 * How a country is drawn as the cities it holds, and how its lines keep up.
 *
 * A country is its cities at EVERY zoom: the same cells in the same colours far
 * out and close up, so zooming only makes the picture bigger. What decides is
 * the size of a city on the screen, never the zoom: a country whose cities would
 * be specks is drawn whole, in one colour with a grey border, and the cities
 * fade in as they grow past that (`citiesShown`).
 *
 * With the cities in, a grey country border looks like one more city border, so
 * it turns the surface colour and stays twice as wide as the city borders: the
 * outline of the whole, round the outlines of its parts. Both get thinner with
 * small cities, or the borders would cover the colours they divide.
 *
 * The sea's waterlines follow the zoom instead (`waterlines`): they read well
 * from far away, and up close they cross every narrow strait as grey scribbles
 * between two coasts.
 */

/** A city's half-width on the screen, px: below the first a country is drawn
 *  whole, from the second its cities are fully in. */
export const CITY_PX_NONE = 2.5;
export const CITY_PX_FULL = 5;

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

/** How far a country's cities are in, 0 to 1, for a city this large on screen. */
export function citiesShown(cityPx: number): number {
    const t = clamp01((cityPx - CITY_PX_NONE) / (CITY_PX_FULL - CITY_PX_NONE));
    return t * t * (3 - 2 * t);
}

/** The waterlines' strength, 1 to 0, as the reader comes close (`near`, 0 to 1). */
export const waterlines = (near: number): number => 1 - clamp01(near);

export interface CityLines {
    /** How much of the country border is the surface colour rather than the
     *  border grey: stroke both, the grey at `1 - surface`. */
    surface: number;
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
        surface: a,
        borderWidth: 1 + (city * COUNTRY_BORDER_TIMES - 1) * a,
        cityBorderWidth: city,
        cityBorderAlpha: CITY_BORDER_ALPHA * a,
    };
}
