import { HUE_WORDS, SERIES_SEED, mixColors, parseColor, rgbToHex, type Rgb, type VisualPalette } from './palette';
import { nodeTone, strongHue } from './mermaidTheme';
import { diagramKind } from './sanitizeMermaid';

/**
 * Colour a diagram's author chose, drawn in the theme it is read in.
 *
 * A model says WHICH hue a box has, because that carries meaning (what ends
 * well, what ends badly, who owns a step), and the theme says how that hue
 * looks here: a quiet surface, its own outline, and words that read on it. So a
 * box marked `:::green` needs no colour code, and a `fill:#22c55e` a model
 * wrote for white paper keeps its hue on a dark page.
 */

/** The classes a diagram may use without defining them: `A["Law"]:::green`. */
export const DIAGRAM_HUES: Record<string, string> = Object.assign(Object.create(null), Object.fromEntries(HUE_WORDS.map((word, i) => [word, SERIES_SEED.light[i]])));

/** Under this chroma a colour is grey, and grey is the look every box already has. */
const GREY_CHROMA = 0.06;
const hueOf = (raw: string | undefined): Rgb | null => {
    const rgb = parseColor(DIAGRAM_HUES[raw?.trim().toLowerCase() ?? ''] ?? raw);
    return rgb && Math.max(rgb.r, rgb.g, rgb.b) - Math.min(rgb.r, rgb.g, rgb.b) >= GREY_CHROMA ? rgb : null;
};

/** Properties beside the colours that pass through, each with the only values it may take. */
const PLAIN_PROPS: Record<string, RegExp> = {
    'stroke-dasharray': /^\d+(?:[ .]\d+)*$/,
    'stroke-width': /^[1-4](?:\.\d+)?(?:px)?$/,
    'font-weight': /^(?:bold|normal|[1-9]00)$/,
    'font-style': /^(?:italic|normal)$/,
};

/** `fill:#f96,stroke:#333` in this theme, or null when nothing in it can be used. */
function themedStyle(style: string, palette: VisualPalette): string | null {
    const props = new Map<string, string>();
    // A comma inside rgb(…) is part of the colour.
    for (const part of style.replace(/;\s*$/, '').split(/[,;](?![^(]*\))/)) {
        const at = part.indexOf(':');
        if (at > 0) props.set(part.slice(0, at).trim().toLowerCase(), part.slice(at + 1).trim());
    }
    const hue = hueOf(props.get('fill')) ?? hueOf(props.get('stroke'));
    const out = hue ? [nodeTone(rgbToHex(hue), palette)] : [];
    for (const [name, allowed] of Object.entries(PLAIN_PROPS)) {
        const value = props.get(name);
        if (value && allowed.test(value)) out.push(`${name}:${value}`);
    }
    return out.length ? out.join(',') : null;
}

const TAKES_CLASSES = /^(?:flowchart|graph|stateDiagram(?:-v2)?|classDiagram(?:-v2)?|erDiagram)\b/;

/** Every colour in a sanitised diagram, in this theme; the classes it uses and does not define are added. */
export function themeDiagramColours(src: string, palette: VisualPalette): string {
    const kind = diagramKind(src);
    if (/^sequenceDiagram\b/.test(kind)) {
        // A band behind a phase of the exchange: the hue as a wash.
        return src.split('\n').map((line) => {
            const open = /^\s*rect(?=\s|$)/.exec(line)?.[0];
            if (!open) return line;
            const hue = hueOf(line.slice(open.length));
            const wash = hue ? mixColors(strongHue(rgbToHex(hue)), palette.bg, palette.dark ? 0.8 : 0.88) : mixColors(palette.bg, palette.fg, 0.05);
            const { r, g, b } = parseColor(wash)!;
            return `${open} rgb(${[r, g, b].map(v => Math.round(v * 255)).join(', ')})`;
        }).join('\n');
    }
    if (!TAKES_CLASSES.test(kind)) return src;
    const defined = new Set<string>();
    const lines = src.split('\n').flatMap((line) => {
        const m = /^(\s*)(classDef|style)\s+(\S+)\s+(\S.*)$/.exec(line.trimEnd());
        if (!m) return [line];
        const style = themedStyle(m[4], palette);
        if (!style) return [];
        if (m[2] === 'classDef') m[3].split(',').forEach(name => defined.add(name));
        return [`${m[1]}${m[2]} ${m[3]} ${style}`];
    });
    const used = new Set<string>();
    for (const line of lines) {
        for (const m of line.matchAll(/:::\s*([A-Za-z][\w-]*)/g)) used.add(m[1]);
        const words = line.trim().replace(/;$/, '').trim().split(/\s+/);
        if (words.length > 2 && /^(?:class|cssClass)$/.test(words[0])) used.add(words[words.length - 1]);
    }
    for (const name of used) {
        if (DIAGRAM_HUES[name] && !defined.has(name)) lines.push(`    classDef ${name} ${nodeTone(DIAGRAM_HUES[name], palette)}`);
    }
    return lines.join('\n');
}
