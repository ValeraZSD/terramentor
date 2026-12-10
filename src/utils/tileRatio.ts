/**
 * The shape (width / height) of tiles that show several photos at one size.
 * The widest photo's shape, so two photos of one shape fill their tiles with
 * no bars, and of two shapes the narrower gets bars at its sides only, never
 * above and below. Held between 3:4 and 2:1 so a strip or a panorama does
 * not make the tiles very tall or very flat; a photo of unknown size counts
 * as 4:3.
 */
export function tileRatio(photos: { width: number | null; height: number | null }[]): number {
    const shapes = photos.map(p => (p.width && p.height && p.width > 0 && p.height > 0 ? p.width / p.height : 4 / 3));
    return Math.min(2, Math.max(3 / 4, ...shapes));
}
