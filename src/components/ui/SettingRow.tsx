/**
 * THE SETTING ROW.
 *
 * `vocabulary.ts` settled what a CONTROL looks like — three heights, one
 * radius per kind, one focus ring — and the Settings page obeys it: almost
 * every button, field and switch on the page comes from `ui/`. What a SETTING
 * looks like needs its own rule, or each one becomes hand-written markup
 * around its control: dozens of grey `<p>` descriptions, each individually
 * defensible, in a dozen different arrangements. The page becomes thousands of
 * words of prose with controls embedded in it, and a reader looking for one
 * switch has to read an essay to find it.
 *
 * The rule this file enforces: **a setting is a name and a control.** The
 * name is on the left, the control is on the right, and they share one line.
 * Anything else about the setting is available, never present:
 *
 *   hint   ONE short line under the name, and only when it changes which way
 *          you would set the thing. "Used by every screen in the app" is not
 *          a hint, it is a description of the obvious; "Off is fine" is.
 *   detail the longer version, READ ON THE PAGE. A page of identical grey
 *          chevrons is not a skimmable page (see `SettingNote` below), so
 *          nothing here hides behind an unnamed control. Optional reading that
 *          is genuinely long gets a NAME and an `Explain` from `ui/Disclosure`.
 *
 * A control that does not fit beside its name goes under it and FILLS that
 * line, whatever it is: a menu, a button, a switch of segments. At its own
 * width it ended wherever its words did, and two rows in one card ended in two
 * places (`ActionLine` is the same rule for buttons outside a row).
 *
 * A control too wide to sit beside its name (the theme previews, a palette)
 * takes `block`, which puts it on its own line under the name and inside the
 * same row — so it is still one setting, not a card of its own.
 *
 * `SettingGroup` is the card those rows live in: `ListSection` (`ui/List.tsx`),
 * a quiet caption, then one surface with hairlines between the rows. Group
 * captions are how a long page stays skimmable — the eye reads six captions,
 * not thirty labels.
 */
import React, { useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import { SettingHintContext } from './settingHint';
import { GROUP_CAPTION, ListSection, NOTE_TEXT, ROW_TILE } from './List';
import { cx } from './vocabulary';

// The caption moved to the grouped list it heads; importers still find it here.
export { GROUP_CAPTION };

/**
 * A setting's explanation. ONE LINE OR FIVE, IT IS ON THE PAGE.
 *
 * Demoting a long help line into an unnamed "More" buys a skimmable page and
 * pays for it in a corridor of identical grey chevrons: three on one screen of
 * the Learning tab, one of them directly above another inside the card it
 * belonged to. Opening one costs a tap and tells the reader nothing they could
 * have predicted, and what is behind it is four lines — which is not a page of
 * prose, it is a sentence.
 *
 * So there is no anonymous disclosure anywhere in the app. A paragraph that is
 * genuinely optional reading gets a NAME and an `Explain` (see
 * `ui/Disclosure.tsx`); everything else is simply read.
 *
 * Help and hint are PROSE, so they are read at the reading size (14px) and set
 * apart from the label by weight and colour, not by being shrunk to 12px. 12px
 * is for badges, counters and code.
 */
export function SettingNote({ children, className = '' }: { children: React.ReactNode; className?: string }) {
    return <p className={`${NOTE_TEXT} ${className}`}>{children}</p>;
}

/** The same paragraph, from a string. `Field` passes its `help` through here so
 *  a field's explanation and a row's are one shape. */
export function SettingHelp({ text }: { text: React.ReactNode }) {
    return <SettingNote>{text}</SettingNote>;
}

/**
 * A titled card holding setting rows: a `ListSection` under its settings name.
 * The rows draw their own top border via `divide-y`, so a row never has to
 * know whether it is first.
 */
export function SettingGroup({ id, title, intro, apart = false, children, className = '' }: {
    /** For a link into Settings (`utils/settingTarget.ts`) to find it. */
    id?: string;
    title: React.ReactNode;
    /** A paragraph under the heading. */
    intro?: React.ReactNode;
    /** A card for each row, for rows that are things and not settings. */
    apart?: boolean;
    children: React.ReactNode;
    className?: string;
}) {
    return <ListSection id={id} heading={title} intro={intro} apart={apart} className={className}>{children}</ListSection>;
}

/**
 * One setting.
 *
 * `label` + `control` is the whole of it. `block` moves the control under the
 * name for anything that needs the full width. `hint` is at most one line and
 * `more` is the long version, closed.
 */
/** The gap between a name and its control (`gap-4`). */
const ROW_GAP = 16;
/** A name needs at least this much of the row, or this much of a line, to read
 *  as a name and not as a ribbon of one-word lines. Whichever is smaller: on a
 *  narrow card the fraction binds, on a wide one the absolute does. */
const NAME_MIN_FRACTION = 0.5;
const NAME_MIN_REM = 12;
/** A row with a `detail` paragraph reads it in the name's column, and a
 *  paragraph needs more of a narrow card than a name does: in under half of a
 *  phone's row it came out as "Paused until / Terramentor is / updated" over six lines
 *  of text beside "Check for updates". On a wide card the 12rem floor binds
 *  either way, so only narrow ones change. */
const PROSE_MIN_FRACTION = 0.6;
/** How much more room a `fill` row needs before its control comes back
 *  beside the name. Filling its line, a `block="narrow"` switch pads each
 *  segment 12px tighter than beside the name, so it measures up to 48px
 *  narrower there (four segments): without this margin a row in that band
 *  would come back, measure wider, and go under again, every frame. */
const FILL_RETURN_REM = 3;
/** What an icon takes from the name's column: its tile (`ROW_TILE`) and the gap after it. */
const ICON_REM = 3.125;
/** A row with a `body` and no control is narrow under this (`ActionLine`'s line). */
const BODY_NARROW_REM = 30;

/**
 * Does the control still fit BESIDE the name?
 *
 * The control is `shrink-0`, so what gives is the name column — and at some
 * width it gives everything. "Numbers" beside a select whose widest option is
 * "Same as the language (1,234.5)" leaves 89px on a 390px phone, and the line
 * under it comes out as "A comma / and a / point are / always / both /
 * accepted / when you / type." — eight lines of ribbon. In another language the
 * same row can be fine while a different one collapses, because a translated
 * label can run half as long again and its control wider still.
 * Neither a viewport breakpoint nor a fixed pixel floor can tell those apart:
 * the same row is one line in one language and a ribbon in the next, inside a
 * card whose width is not the screen's.
 *
 * So it is measured, on the row's own box. It is measured from the CONTROL's natural width, which
 * is the same whether the control is beside the name or under it, so the
 * decision cannot feed back into itself: stacking does not change any number
 * this reads, and there is no flicker to damp. (A `block="narrow"` switch is
 * the one exception: it pads its segments tighter while it fills its line, so
 * a `fill` row needs `FILL_RETURN_REM` more room to come back beside the name.)
 */
function useStacksWhenTight(enabled: boolean, fill = false, prose = false, icon = false, body = false) {
    const row = useRef<HTMLDivElement>(null);
    const control = useRef<HTMLDivElement>(null);
    const [stacked, setStacked] = useState(false);

    const measure = useCallback(() => {
        const rowEl = row.current, controlEl = control.current;
        // A row in a settings tab that is `hidden` has no box: every width is 0
        // and 0 − 0 − 16 reads as "does not fit", which stacked every row of a
        // tab that was not the one the page opened on. The observer measures
        // again the moment the tab is shown.
        if (!enabled || !rowEl || rowEl.clientWidth === 0) return;
        const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
        if (!controlEl) {
            setStacked(body && rowEl.clientWidth < BODY_NARROW_REM * rem);
            return;
        }
        const floor = Math.min(rowEl.clientWidth * (prose ? PROSE_MIN_FRACTION : NAME_MIN_FRACTION), NAME_MIN_REM * rem);
        // Read at `max-content`: a control stacked under the name is as wide
        // as the row, and that width would keep it stacked for good. The
        // width is put back before anything paints, so nothing moves.
        const was = controlEl.style.width;
        controlEl.style.width = 'max-content';
        const natural = controlEl.offsetWidth;
        controlEl.style.width = was;
        const forName = rowEl.clientWidth - natural - ROW_GAP - (icon ? ICON_REM * rem : 0);
        const back = fill ? FILL_RETURN_REM * rem : 0;
        setStacked(prev => forName < floor + (prev ? back : 0));
    }, [enabled, fill, prose, icon, body]);

    useLayoutEffect(() => {
        const rowEl = row.current;
        if (!enabled || !rowEl) return;
        const ro = new ResizeObserver(measure);
        ro.observe(rowEl);
        if (control.current) ro.observe(control.current);
        return () => ro.disconnect();
    }, [enabled, measure]);

    // And after every render: under the name the control's box is the row's
    // width whatever is in it, so a language with a shorter word changes no
    // size the observer watches, and the row would stay stacked for good.
    useLayoutEffect(() => { measure(); });

    // Not measured while there is no control and no body (a row whose button gives
    // way to what it opened), so the last answer is stale: it would put the stacked
    // row's bottom margin over the opened panel's own top margin.
    return { row, control, stacked: enabled && stacked };
}

export function SettingRow({ id, icon, label, hint, detail, body, control, more, block = false, fill = false, alignTop = false, htmlFor, className = '' }: {
    /** Lets a settings link ending `#<section>/<target>` scroll to and flash this row (`settingTargetId`). */
    id?: string;
    /** A Lucide icon in a tile before the name, for a row about a thing of
     *  some kind. Every row of a group has one or none does. */
    icon?: React.ReactNode;
    label: React.ReactNode;
    hint?: React.ReactNode;
    /** The long explanation, closed, under the name. Sits in the LEFT column
     *  because it is about the setting, not about the control. */
    detail?: React.ReactNode;
    /** What the row holds, across its whole width under the name and the
     *  control (a text that opens): in the name's column it left a dead strip
     *  under the control. Where the control goes under the name it goes under
     *  this too, so what is read stays with its name and is read first. */
    body?: React.ReactNode;
    control?: React.ReactNode;
    more?: React.ReactNode;
    block?: boolean;
    /** The control is a `SegmentedControl block="narrow"`, which pads its
     *  segments tighter once it fills its line: the row then asks for that
     *  much more room before it brings the control back beside the name
     *  (`FILL_RETURN_REM`). Every control fills the line under the name. */
    fill?: boolean;
    /** The control level with the name's first line instead of centred on the
     *  text: for a detail that opens (a disclosure), which would otherwise
     *  slide the control down as it grows. */
    alignTop?: boolean;
    htmlFor?: string;
    className?: string;
}) {
    // The name is a <label> only when it points at a real control id — a
    // <label for> naming nothing is a promise to a screen reader that the app
    // does not keep.
    const Name = htmlFor ? 'label' : 'span';
    const { row, control: controlRef, stacked } = useStacksWhenTight(!block && (!!control || !!body), fill, !!detail, !!icon, !!body);
    const hintId = useId();
    const name = (
        <Name
            {...(htmlFor ? { htmlFor } : {})}
            className="block font-medium text-strong"
        >
            {label}
        </Name>
    );

    // Stacked, all that stands under the name starts at one edge, the icon's:
    // the chevron (its open arrow, not the box round it), what it opens, the
    // presses. In the name's column a text left a strip beside every line, and
    // only its opened part at the edge broke the line down the card in two.
    const bodyBox = body && (
        <div
            key="body"
            className={stacked
                ? 'min-w-0 [&>details]:ps-0 [&>details>.details-reveal]:ps-0 [&>details>summary>svg]:-ms-[0.2rem]'
                : 'col-span-2 row-start-2 min-w-0'}
        >
            {body}
        </div>
    );
    // ONE element in both places, moved by its classes: a phone
    // turned on its side mid-edit must not take the field, its
    // focus and what was typed in it away and draw a new one.
    // Beside the name, a flex row, so a `block="narrow"` switch
    // knows it SHARES its line and keeps its own width: in a plain
    // block it filled that box with equal segments, and the
    // longest label ("No clock") broke onto two lines.
    // Stacked, the control fills its line, all but an on/off
    // switch, which stays at the end where every other one is. A
    // column, so what is in it is stretched; a plain segmented
    // control's segments share the track, or the track would end
    // in an empty stretch of grey. The measurement reads it at
    // `max-content`, so filling the line never keeps it stacked.
    const controlBox = !block && control && (
        <div
            key="control"
            ref={controlRef}
            data-under-name={stacked ? '' : undefined}
            className={stacked ? 'flex max-w-full flex-col [&>[role=radiogroup]>*]:flex-1 [&>[role=switch]]:self-end' : cx('flex shrink-0', !!body && 'col-start-2 row-start-1')}
        >
            {control}
        </div>
    );

    return (
        <SettingHintContext.Provider value={hint ? hintId : undefined}>
        <div id={id} data-setting-row="" className={`px-gutter py-row ${className}`}>
            {/* THE CONTROL NEVER DROPS BELOW THE NAME.
                `flex-wrap` with a fixed 192px name column breaks the row
                whenever the name's column plus the control exceeds the card,
                and the control then lands on the next line at the LEFT edge.
                Three things are wrong with that. A switch on the left is a
                switch a thumb cannot reach one-handed, which is why every
                phone OS puts them on the right. A fixed basis breaks rows that
                fit perfectly well — a short name plus a two-option switch was
                303px of content inside a 347px card. And a wrapped row and an
                unwrapped one read as two different kinds of setting when they
                are the same kind.
                So: name left, control right, on one line. What gives is the
                NAME, which wraps — `min-w-0` lets it shrink past its longest
                word and the control is `shrink-0`. When even that is not
                enough (`useStacksWhenTight`), the control goes UNDER the whole
                name rather than beside a three-line one, which is the same
                place `block` puts it. Either way it is never half-way: a
                control at the left edge of its own line, under a name it is no
                longer beside, is the shape this replaced.
                The measurement reads the control at `max-content`: a stacked
                control that fills its line would otherwise measure as the row
                itself, and a row that stacked once would never come back. */}
            <div
                ref={row}
                data-setting-line=""
                className={stacked ? 'flex flex-col gap-3' : body ? 'grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-1.5' : `flex ${alignTop ? 'items-start' : 'items-center'} justify-between gap-4 ${block ? 'mb-3' : ''}`}
            >
                <div className={cx(stacked ? 'min-w-0' : 'min-w-0 flex-1', !!icon && 'flex items-start gap-3.5')}>
                    {icon && <span className={ROW_TILE} aria-hidden="true">{icon}</span>}
                    <div className={icon ? 'min-w-0 flex-1' : 'contents'}>
                    {name}
                    {hint && (
                        <p id={hintId} className={`mt-0.5 ${NOTE_TEXT}`}>{hint}</p>
                    )}
                    {/* A <div> with the hint's type, not a <p>: a detail may
                        hold blocks (a status line over a note, a disclosure
                        with a button in it), and a block inside a <p> is
                        invalid markup the parser closes early. */}
                    {detail && <div className={`mt-0.5 ${NOTE_TEXT}`}>{detail}</div>}
                    </div>
                </div>
                {/* In the order they are seen, for the keyboard and a screen reader. */}
                {stacked ? [bodyBox, controlBox] : [controlBox, bodyBox]}
            </div>
            {/* A `block` row is never measured, so its control is given the
                full row: the theme cards and the size slider are laid out
                across it, and a shrink-to-fit box left both a third wide. */}
            {block && control && <div>{control}</div>}
            {more && <div className="mt-3">{more}</div>}
        </div>
        </SettingHintContext.Provider>
    );
}

export default SettingRow;
