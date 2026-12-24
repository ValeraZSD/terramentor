/**
 * The finished globe as a picture to keep: 1080 by 1350, painted for a camera
 * roll and not copied from the page. It is laid out from its foot upward, and
 * the globe takes all the room the words leave.
 */
import { markOnlySvg } from '../../../../server/iconArt.js';
import type { ProjectCompletion } from '../../../types';
import { accentSolidTriplet } from '../../../utils/color';
import { isRtl } from '../../../utils/direction';
import { uiLocale } from '../../../utils/locale';
import { parseColour } from '../../atlas/globeSea';
import { projectIconImage, iconName } from '../../ProjectIcon';
import { FONT } from '../certificate';
import { direct } from './camera';
import type { GlobeData } from './data';
import { paintGlobe } from './paint';
import { cssOf, scenePalette } from './palette';
import { badgeAt, drawRing } from './ring';
import { tallScript, type Tale } from './tale';

export const POSTER = { w: 1080, h: 1350 };
const MARGIN = 72;
const INNER = POSTER.w - 2 * MARGIN;
const MIDDLE = POSTER.w / 2;
const LINE = { story: 41, small: 37, label: 31 };

/** A text's width at a weight and a size in pixels. */
export type Measured = (text: string, weight: number, px: number) => number;
interface Placed { text: string; x: number; y: number; weight: number; px: number; ink: Ink; align: CanvasTextAlign }
type Ink = 'strong' | 'normal' | 'secondary' | 'muted' | 'accent';

export interface PosterLayout {
    words: Placed[];
    /** The two rules round the row of numbers. */
    rules: number[];
    home: { x: number; y: number; r: number };
    /** The foot, where the app's mark stands. */
    foot: number;
}

interface Words { segment(s: string): Iterable<{ segment: string; isWordLike?: boolean }> }
type WordsClass = new (locale: string, options: { granularity: 'word' }) => Words;
const Segmenter = (Intl as unknown as { Segmenter?: WordsClass }).Segmenter;

/** A line's breakable pieces: words, or where a script writes none apart, what its dictionary says. */
function pieces(text: string, locale: string): string[] {
    const unspaced = /[\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff\u3040-\u30ff\u3400-\u9fff]/;
    return text.split(' ').flatMap((word, i) => {
        const lead = i ? ' ' : '';
        if (!unspaced.test(word) || !Segmenter) return [lead + word];
        const out: string[] = [];
        for (const { segment, isWordLike } of new Segmenter(locale, { granularity: 'word' }).segment(word)) {
            if (isWordLike || !out.length) out.push(segment); else out[out.length - 1] += segment;
        }
        out[0] = lead + out[0];
        return out;
    });
}

function wrapped(text: string, room: number, width: (s: string) => number, locale: string): string[] {
    const out: string[] = [];
    let line = '';
    for (const piece of pieces(text, locale)) {
        if (line && width(line + piece) > room) { out.push(line); line = piece.trimStart(); } else line += piece;
    }
    return line ? [...out, line] : out;
}

/** The same number of lines, as even as they can be. */
function balanced(text: string, room: number, width: (s: string) => number, locale: string): string[] {
    const lines = wrapped(text, room, width, locale).length;
    let least = room;
    while (least > 300 && wrapped(text, least - 20, width, locale).length === lines) least -= 20;
    return wrapped(text, least, width, locale);
}

export function layPoster(tale: Tale, measure: Measured, locale: string, rtl: boolean): PosterLayout {
    const name = (px: number) => (s: string) => measure(s, 680, px);
    let px = 98;
    while (px > 64 && name(px)(tale.name) > INNER) px -= 4;
    while (px > 44 && wrapped(tale.name, INNER, name(px), locale).length > (px > 52 ? 2 : 3)) px -= 4;
    const names = balanced(tale.name, INNER, name(px), locale);
    if (names.length > 3) { names.length = 3; names[2] += '…'; }
    // One word can be wider than the picture; it is set smaller, whole.
    const widest = Math.max(...names.map(name(px)));
    if (widest > INNER) px = Math.floor(px * INNER / widest);

    const said = (text: string, size: number) => balanced(text, 960, s => measure(s, 400, size), locale);
    const story = [tale.story, tale.footnote].filter(Boolean).flatMap(s => said(s, 30));
    const small = tale.lines.flatMap(s => said(s, 27));

    const stats = tale.stats.map(({ value, label }) => {
        const words = label.split(' ');
        const half = Math.ceil(words.length / 2);
        return { value, label: words.length < 2 ? [label] : [words.slice(0, half).join(' '), words.slice(half).join(' ')], w: 0 };
    });
    let [valuePx, labelPx] = [46, 27];
    const across = () => stats.reduce((sum, s) => sum + (s.w = Math.max(
        measure(s.value, 680, valuePx), ...s.label.map(l => measure(l, 400, labelPx)))), 0);
    while (across() + (stats.length - 1) * 22 > INNER && (valuePx > 30 || labelPx > 18)) {
        if (labelPx > 18) labelPx--;
        if (valuePx > 30) valuePx--;
    }
    if (rtl) stats.reverse();

    const words: Placed[] = [];
    const put = (text: string, x: number, y: number, weight: number, size: number, ink: Ink, align: CanvasTextAlign = 'center') =>
        words.push({ text, x, y, weight, px: size, ink, align });

    const foot = POSTER.h - 56;
    const smallTop = foot - 80 - (small.length - 1) * LINE.small;
    const storyTop = (small.length ? smallTop - 47 : foot - 90) - (story.length - 1) * LINE.story;
    const band = stats.length ? 26 + 46 + Math.max(...stats.map(s => s.label.length)) * LINE.label + 20 : 0;
    const bandTop = storyTop - 30 - 26 - band;
    const tall = tallScript(tale.name);
    const leading = px * (tall ? 1.3 : 1.06);
    const nameTop = bandTop - (tall ? 52 : 44) - (names.length - 1) * leading;
    const above = nameTop - px * (tall ? 1.02 : 0.8) - 24;

    names.forEach((l, i) => put(l, MIDDLE, nameTop + i * leading, 680, px, 'strong'));
    story.forEach((l, i) => put(l, MIDDLE, storyTop + i * LINE.story, 400, 30, 'normal'));
    small.forEach((l, i) => put(l, MIDDLE, smallTop + i * LINE.small, 400, 27, 'muted'));
    if (tale.finishedOn) {
        const [a, b] = [measure(tale.eyebrow, 600, 30), measure(tale.finishedOn, 400, 30)];
        const left = MIDDLE - (a + b + 44) / 2;
        put(tale.eyebrow, rtl ? left + b + 44 : left, above, 600, 30, 'accent', 'left');
        put('·', left + (rtl ? b : a) + 22, above, 600, 30, 'muted');
        put(tale.finishedOn, rtl ? left : left + a + 44, above, 400, 30, 'muted', 'left');
    } else put(tale.eyebrow, MIDDLE, above, 600, 30, 'accent');

    const wide = across();
    const gap = Math.min(64, (INNER - wide) / Math.max(1, stats.length - 1));
    let x = MIDDLE - (wide + gap * (stats.length - 1)) / 2;
    for (const s of stats) {
        put(s.value, x + s.w / 2, bandTop + 64, 680, valuePx, 'strong');
        s.label.forEach((l, i) => put(l, x + s.w / 2, bandTop + 100 + i * LINE.label, 400, labelPx, 'muted'));
        x += s.w + gap;
    }

    const r = Math.min(350, (above - 30 - 34 - 20) / 2.445);
    const home = { x: MIDDLE, y: 20 + r * 1.225, r };
    const badge = badgeAt(r);
    if (tale.from) {
        put(tale.from, MIDDLE - badge.r - 34, home.y + badge.textY + 10, 400, 28, 'muted', 'right');
        put(tale.to, MIDDLE + badge.r + 34, home.y + badge.textY + 10, 400, 28, 'muted', 'left');
    }
    return { words, rules: band ? [bandTop, bandTop + band] : [], home, foot };
}

async function drawn(svg: string): Promise<HTMLImageElement> {
    const image = new Image();
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    await image.decode();
    return image;
}

/** `host` is anywhere inside the screen: the picture takes the colours in force there. */
export async function poster({ tale, globe, project, themeKey, host }: {
    tale: Tale; globe: GlobeData; project: ProjectCompletion['project']; themeKey: string; host: HTMLElement;
}): Promise<Blob> {
    const probe = host.appendChild(document.createElement('span'));
    const styled = (className: string, property: 'color' | 'backgroundColor' | 'borderTopColor') => {
        probe.className = className;
        return getComputedStyle(probe)[property];
    };
    const ink: Record<Ink, string> = {
        strong: styled('text-strong', 'color'), normal: styled('text-normal', 'color'),
        secondary: styled('text-secondary', 'color'), muted: styled('text-muted', 'color'),
        accent: styled('text-accent-fg', 'color'),
    };
    const page = styled('bg-canvas', 'backgroundColor');
    const rule = styled('border-t border-line', 'borderTopColor');
    const onAccent = styled('text-on-accent', 'color');
    probe.remove();

    const { w, h } = POSTER;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const x = canvas.getContext('2d')!;
    const font = (weight: number, px: number) => `${weight} ${px}px ${FONT}`;
    const layout = layPoster(tale, (text, weight, px) => { x.font = font(weight, px); return x.measureText(text).width; }, uiLocale(), isRtl());
    const { home, foot } = layout;

    const solid = accentSolidTriplet(project.color).split(' ').map(Number) as [number, number, number];
    const colours = scenePalette({
        dark: themeKey.startsWith('dark'), accent: solid,
        canvas: (parseColour(page) ?? [255, 255, 255]) as [number, number, number],
    });
    x.fillStyle = page;
    x.fillRect(0, 0, w, h);
    const gl = document.createElement('canvas');
    const painter = paintGlobe(gl, globe.world, globe.plan, colours);
    if (!painter) throw new Error('no graphics card to draw the globe');
    const stage = { w, h, wide: false };
    const director = direct(globe.plan, stage, home, home);
    painter.render({
        ...director.frame(director.end),
        all: 1, cover: 1, rest: 1, now: 99, done: 1, head: 1e3, headAt: [0, 0, 1], glow: 0, lamp: 0, lampSize: 1,
        least: 2, wave: 3, waveOn: 0, stops: 1.5,
    }, w, h, 2);
    x.imageSmoothingQuality = 'high';
    x.drawImage(gl, 0, 0, w, h);
    painter.free();
    drawRing(x, tale.ring, colours, home.x, home.y, home.r, 1, 2);

    const badge = badgeAt(home.r);
    const at = home.y + badge.y;
    for (const [r, fill] of [[badge.r + 9, page], [badge.r, `rgb(${solid.join()})`]] as const) {
        x.fillStyle = fill;
        x.beginPath();
        x.arc(home.x, at, r, 0, 7);
        x.fill();
    }
    x.textAlign = 'center';
    if (iconName(project.icon)) {
        const size = badge.r * 1.16;
        x.drawImage((await projectIconImage(project.icon, onAccent, 300))!, home.x - size / 2, at - size / 2, size, size);
    } else {
        x.fillStyle = onAccent;
        x.font = font(400, badge.r);
        x.textBaseline = 'middle';
        x.fillText(project.icon, home.x, at);
        x.textBaseline = 'alphabetic';
    }

    x.fillStyle = rule;
    for (const y of layout.rules) x.fillRect(MARGIN, y, INNER, 2);
    x.direction = isRtl() ? 'rtl' : 'ltr';
    for (const word of layout.words) {
        x.font = font(word.weight, word.px);
        x.textAlign = word.align;
        x.fillStyle = ink[word.ink];
        x.fillText(word.text, word.x, word.y);
    }

    x.direction = 'ltr';
    x.font = font(600, 30);
    x.textAlign = 'left';
    x.fillStyle = ink.secondary;
    const left = MIDDLE - (x.measureText('Terramentor').width + 58) / 2;
    x.drawImage(await drawn(markOnlySvg({ ink: cssOf(colours.line), grid: true, size: 256 })), left, foot - 34, 46, 46);
    x.fillText('Terramentor', left + 58, foot);
    return new Promise((resolve, reject) => {
        canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('the picture could not be made'))), 'image/png');
    });
}
