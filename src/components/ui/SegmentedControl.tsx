import { useEffect, useLayoutEffect, useRef, useState, ReactNode } from 'react';
import { cx, FOCUS_RING } from './vocabulary';
import { useSettingHint } from './settingHint';
import { inlineArrow } from '../../utils/direction';

export interface Segment<T extends string | number> {
    value: T;
    label: ReactNode;
    /** A second, quieter line under the label: what this choice costs. */
    detail?: ReactNode;
    /** Tooltip / accessible detail when the label alone is terse. */
    title?: string;
    /** A key that picks this segment from elsewhere, for `aria-keyshortcuts`. */
    keyshortcuts?: string;
    disabled?: boolean;
}

interface Props<T extends string | number> {
    /** Names the group for a screen reader. Required — a bare row of buttons says nothing. */
    label: string;
    value: T;
    options: Segment<T>[];
    onChange: (value: T) => void;
    /** `md` (40px) by default; `sm` (32px) only inside a dense toolbar. */
    size?: 'sm' | 'md';
    /**
     * Stacked instead of side by side.
     *
     * The same control, turned: when the space it floats in is narrower than it
     * is long — the atlas's surface switch over a phone-width map — a row of
     * segments spends the whole width and pushes everything under it down the
     * screen, while a column of them sits beside what it belongs to. The
     * height then belongs to each segment rather than to the track, so a touch
     * target is still a touch target.
     */
    orientation?: 'horizontal' | 'vertical';
    /**
     * Whether the control paints its own track.
     *
     * Off for a control that is itself a panel — the atlas's surface switch is
     * a box floating on the map, made of the map's own chrome material, and a
     * track inside it is a second, paler surface sitting on the first. The
     * selected segment is still lifted out of whatever it is on, which is what
     * carries the selection either way.
     */
    track?: boolean;
    /**
     * Fills the width it is given, the segments sharing it equally.
     *
     * For a phone toolbar where the switch and the buttons beside it span the
     * screen edge to edge: a switch at its own width left a strip of nothing at
     * the right that read as a layout that had not finished.
     *
     * `'narrow'`: only while the row it stands in is narrow (under 40rem, a
     * phone or a side panel), its own width on a wider one. For a switch alone
     * on its line, such as the Projects page's Active / Finished / Archived:
     * across a desktop page three segments would be a long bar of air.
     *
     * The row is the PARENT element, so the parent must be the line: a block,
     * or a flex column. In a flex row or a grid the switch shares its line,
     * and it keeps its own width there whatever the width. A parent that
     * shrinks to its content (a cell of a centred column) measures narrow
     * always and gives the fill no room to take: wrap it in a block that
     * spans the line, or leave the prop off.
     */
    block?: boolean | 'narrow';
    /**
     * The control sits on the page's own grey, not on a white panel.
     *
     * Its track is that same grey (`slate-100`), so on the page it vanished
     * and the unchosen segments read as loose words (the Projects page's
     * Active / Finished / Archived). One step darker shows it again.
     */
    onPage?: boolean;
    /**
     * Where the row does not fit, it breaks between pairs: four options stand
     * two over two, never three with the last one alone across a whole line.
     */
    pairs?: boolean;
    className?: string;
}

/** Whether `row` lays its children out one per line: a block, or a flex column. */
function standsAlone(row: HTMLElement): boolean {
    const s = getComputedStyle(row);
    if (/grid/.test(s.display)) return false;
    if (/flex/.test(s.display)) return /column/.test(s.flexDirection);
    return true;
}

/**
 * One implementation of "pick exactly one of a few", replacing four hand-rolled
 * ones: Monday/Sunday at 30px, the embedding-provider pills at 26px, the theme
 * row, and the sort chips — each with its own track padding, radius and height.
 *
 * It is a real radiogroup, so it behaves like every other one on the platform:
 * ONE tab stop for the whole group, then ←/→ (and ↑/↓) move between segments and
 * select as they go, Home/End jump to the ends. That roving-tabindex behaviour
 * is what a row of `<button>`s never gives you — there, Tab walks every option
 * and nothing selects on arrow.
 */
export function SegmentedControl<T extends string | number>({
    label, value, options, onChange, size = 'md', orientation = 'horizontal',
    track = true, block = false, onPage = false, pairs = false, className,
}: Props<T>) {
    const vertical = orientation === 'vertical';
    const rowHint = useSettingHint();
    const ref = useRef<HTMLDivElement>(null);
    const [wrapped, setWrapped] = useState(false);

    // `block="narrow"`: the row it stands in is measured, not the screen, so
    // the same switch in a side panel fills too. The row's width does not
    // depend on whether the switch fills it, so this never argues with itself.
    const fillsWhenNarrow = block === 'narrow';
    const [narrowRow, setNarrowRow] = useState(false);
    useLayoutEffect(() => {
        const row = ref.current?.parentElement;
        if (!fillsWhenNarrow || !row) return;
        const measure = () => {
            const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
            const w = row.clientWidth;
            setNarrowRow(w > 0 && w < 40 * rem && standsAlone(row));
        };
        measure();
        if (typeof ResizeObserver === 'undefined') return;
        const ro = new ResizeObserver(measure);
        ro.observe(row);
        return () => ro.disconnect();
    }, [fillsWhenNarrow]);
    const fill = block === true || (fillsWhenNarrow && narrowRow);

    // Has the row actually wrapped?
    //
    // A segment has no edge of its own: the track holds them together and the
    // one lifted surface says which is chosen, which is exactly right on one
    // line. On two it stops being a row of buttons — "Window Maximized"
    // over "Full screen" reads as a paragraph in a grey box, and nothing
    // in it says where one option ends and the next begins. So once, and only
    // once, the segments have wrapped, they stand apart as separate chips and
    // the track stands down.
    //
    // Measured rather than guessed: whether three labels fit is a question
    // about the container's width, this language's words and the reader's
    // `ui_scale`, and the answer changes while the app is open. Wrapped, the
    // control is only ever WIDER (a bigger gap, no other layout change), so a
    // measurement can never argue with the one after it.
    //
    // No setState unless the answer changed: a caller re-rendered by a stream
    // passes a new `options` array every frame, so this runs every frame, and
    // a setState there (even to the same value) inside the frame's commit ran
    // the AI creation screen into React error #185.
    const shownWrapped = useRef(wrapped);
    useEffect(() => {
        const el = ref.current;
        const show = (next: boolean) => {
            if (shownWrapped.current === next) return;
            shownWrapped.current = next;
            setWrapped(next);
        };
        if (!el || vertical) { show(false); return; }
        const measure = () => {
            const kids = Array.from(el.children) as HTMLElement[];
            const top = kids[0]?.offsetTop ?? 0;
            show(kids.some(k => k.offsetTop !== top));
        };
        measure();
        // Guarded like `useElementWidth`: the jsdom harnesses that render whole
        // screens stub this, and one that forgets should fail on what it is
        // checking, not on a control measuring itself.
        if (typeof ResizeObserver === 'undefined') return;
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        return () => ro.disconnect();
    }, [vertical, options]);

    // Follow the selection with focus, as a native radiogroup does. Every key
    // that changes the value goes through here: the roving tabindex lives on
    // `data-selected`, so a change that moved the value without moving focus left
    // the focused segment holding `tabIndex={-1}` — Home and End did exactly that.
    const select = (next: T) => {
        onChange(next);
        requestAnimationFrame(() => {
            ref.current?.querySelector<HTMLButtonElement>('[data-selected="true"]')?.focus();
        });
    };

    const move = (delta: number) => {
        const usable = options.filter(o => !o.disabled);
        if (!usable.length) return;
        const at = usable.findIndex(o => o.value === value);
        // Nothing chosen: forwards begins at the first, backwards at the last.
        const from = at < 0 && delta < 0 ? 0 : at;
        select(usable[(from + delta + usable.length) % usable.length].value);
    };

    const onKeyDown = (e: React.KeyboardEvent) => {
        switch (inlineArrow(e.key, e.currentTarget)) {
            case 'ArrowRight': case 'ArrowDown': e.preventDefault(); move(1); break;
            case 'ArrowLeft': case 'ArrowUp': e.preventDefault(); move(-1); break;
            case 'Home': e.preventDefault(); select(options.find(o => !o.disabled)!.value); break;
            case 'End': e.preventDefault(); select([...options].reverse().find(o => !o.disabled)!.value); break;
        }
    };

    // The track is `raised` on the ladder and the SELECTED segment is a surface
    // lifted out of it — the inverse (tinting the selected one accent) made the
    // control read as a button that was somehow always pressed.
    //
    // With no track under it the segment is a white chip on a white panel and
    // the only thing saying which one is chosen is a soft shadow: legible on
    // the dark theme, where it is `slate-900` on `slate-800`, and nearly
    // nothing on the light one. A hairline in a field's edge colour draws it
    // in both, and still tints nothing.
    const chosen = cx(
        'bg-field text-strong shadow-sm',
        (!track || wrapped) && 'ring-1 ring-control',
    );
    // Wrapped, the unselected ones are separate buttons in the `subtle` fill —
    // the same chips the endpoint presets draw, chosen one lifted among them
    // (white/dark + hairline ring). The outline-alone version read as a grey
    // box around rows of buttons: the track still painted behind the wrap, so
    // the whole control kept the one look this state is supposed to leave.
    const outlined = wrapped &&
        'bg-fill can-hover:hover:bg-fill-strong';
    // Stacked, the height is the segment's own: the track no longer has one to
    // share out. `flex-1` and a MINIMUM rather than a fixed height, so a column
    // told to match something taller beside it shares that height between its
    // segments instead of leaving a gap under them.
    const stacked = size === 'md'
        ? 'flex-1 min-h-10 touch:min-h-11'
        : 'flex-1 min-h-8 touch:min-h-11';
    // In a row the height came from the track, shared out by `items-stretch`.
    // Once the row may WRAP, the track no longer knows it, and a second line
    // would be as tall as its text — 20px of tap target. These are exactly the
    // heights stretch was handing out (32/36 at `md`, 24/36 at `sm`), so a row
    // that still fits is drawn to the pixel as before.
    const inRow = size === 'md'
        ? 'min-h-8 touch:min-h-9'
        : 'min-h-6 touch:min-h-9';
    const segment = (o: Segment<T>) => {
        const selected = o.value === value;
        return (
            <button
                key={String(o.value)}
                type="button"
                role="radio"
                aria-checked={selected}
                data-segment
                data-selected={selected}
                // Nothing chosen: the first is the way in.
                tabIndex={selected || (o === options[0] && options.every(x => x.value !== value)) ? 0 : -1}
                disabled={o.disabled}
                title={o.title}
                aria-keyshortcuts={o.keyshortcuts}
                onClick={() => onChange(o.value)}
                className={cx(
                    'inline-flex items-center justify-center rounded-md font-medium transition-colors',
                    // Filling the width, a segment's padding is only its
                    // floor: the share of the width already spaces the label.
                    // The full floor made "Mese Settimana Giorno" wrap into
                    // chips on a 320px phone with room to spare.
                    fill && !vertical ? 'px-1.5' : 'px-3',
                    '[touch-action:manipulation] disabled:opacity-45 disabled:cursor-default', FOCUS_RING,
                    size === 'md' ? 'text-sm' : 'text-xs',
                    vertical ? stacked : inRow,
                    fill && !vertical && 'flex-1',
                    selected ? chosen
                        : cx('text-secondary can-hover:hover:text-strong', outlined),
                )}
            >
                {o.detail == null ? o.label : (
                    <span className="flex flex-col items-center py-1">
                        <span>{o.label}</span>
                        <span className="text-xs font-normal text-secondary">{o.detail}</span>
                    </span>
                )}
            </button>
        );
    };
    return (
        <div
            ref={ref}
            role="radiogroup"
            // The High Contrast frame (index.css): one round a track, one per chip.
            data-segmented={track && !wrapped ? 'track' : 'chips'}
            aria-label={label}
            aria-describedby={rowHint}
            aria-orientation={orientation}
            onKeyDown={onKeyDown}
            className={cx(
                // A row that does not fit WRAPS; it never spills.
                //
                // `shrink-0` with a fixed height is a promise that four
                // segments will always fit on one line, and a translation
                // breaks it: a longer translation can make the control wider
                // than its panel, cutting off the last label and wrapping the
                // first segment's label onto lines that spill above and below
                // a fixed-height track, over the heading and the prose.
                // Wrapping costs a second row in the one language that needs
                // it; `h-` becomes `min-h-` because the track no longer knows
                // how tall its own content is.
                // Wrapped, the track stands down entirely — no grey box, no padding:
                // separate chips in the `subtle` fill are the whole look (the
                // endpoint presets, at every width). Only a row that FITS is a
                // track with segments lifted out of it.
                fill ? 'flex w-full' : 'inline-flex max-w-full',
                'flex-wrap items-stretch rounded-lg',
                wrapped ? 'gap-1.5' : 'gap-0.5 p-1',
                // On the page the track takes one step more, or it would be
                // the page's own colour.
                track && !wrapped && (onPage ? 'bg-fill-page' : 'bg-fill'),
                vertical ? 'flex-col' : size === 'md' ? 'min-h-10 touch:min-h-11' : 'min-h-8 touch:min-h-11',
                className,
            )}
        >
            {pairs && !vertical
                ? options.flatMap((_, i) => (i % 2 ? [] : [
                    <div key={i} role="presentation" className={cx('flex items-stretch', fill && 'flex-auto', wrapped ? 'gap-1.5' : 'gap-0.5')}>
                        {options.slice(i, i + 2).map(segment)}
                    </div>,
                ]))
                : options.map(segment)}
        </div>
    );
}

export default SegmentedControl;
