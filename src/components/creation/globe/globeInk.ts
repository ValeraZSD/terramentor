import { atlasSurfaces, darken, rungAlpha } from '../../../utils/themeSurfaces';

/** The page's words and chips over the globe, and what is behind the planet. */
export function globeInk(dark: boolean): { ink: string; chip: string; water: string } {
    const s = atlasSurfaces(dark);
    return { ink: s.ink, chip: dark ? rungAlpha('800', 0.78) : rungAlpha('white', 0.86), water: dark ? darken(s.surface, 0.65) : s.surface };
}
