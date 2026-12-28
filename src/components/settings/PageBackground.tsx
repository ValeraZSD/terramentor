import { useEffect, useMemo, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type ReactNode, type Ref } from 'react';
import { Check, ImagePlus, Loader2, PenLine, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useStore, watchCardPictures, type Painted } from '../../store';
import { api } from '../../api';
import {
    PAGE_PATTERN_IDS, PAGE_PATTERNS, DEFAULT_PATTERN_STRENGTH, MIN_PATTERN_STRENGTH,
    MAX_PATTERN_STRENGTH, PATTERN_STRENGTH_STEP, customCardImage, pagePatternImage, patternInk,
    MIN_PATTERN_SIZE, MAX_PATTERN_SIZE, PATTERN_SIZE_STEP, DEFAULT_PATTERN_SIZE,
    MIN_PATTERN_SPACING, MAX_PATTERN_SPACING, PATTERN_SPACING_STEP, DEFAULT_PATTERN_SPACING,
    PHOTO_LOOKS, PHOTO_LOOK_NAMES, INK_LOOKS, pagePhotoUrl,
    type CustomDesign, type PatternColour, type PatternColourMode, type PagePatternId, type PhotoLook,
} from '../../utils/pagePattern';
import { isMovingPicture, prepareImage } from '../../utils/attachImage';
import { SegmentedControl } from '../ui/SegmentedControl';
import ColorField, { PROJECT_COLORS } from '../ui/ColorField';
import { useElementWidth } from '../../hooks/useElementWidth';
import { useRootFontSize } from '../../hooks/useRootFontSize';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { Button } from '../ui/Button';
import ActionLine from '../ui/ActionLine';
import { useRovingGrid } from '../ui/useRovingGrid';
import { Chip, LABEL, SliderLine, TopLayer, cornerLayers } from './patternControls';
import BackgroundEditor from './BackgroundEditor';
import { SettingNote } from '../ui/SettingRow';
import { resolveContrast } from '../../utils/accessibility';
import { cx, FOCUS_RING } from '../ui/vocabulary';
import { k } from '../../i18n';

/** A card's narrowest width and the gap between cards, in rem. */
const CARD_MIN_REM = 5.75;
const GAP_REM = 0.75;
/** A card's least height, in rem (`min-h-[5.5rem]`): the shorter side your design's card is drawn for. */
const CARD_MIN_H_REM = 5.5;

/** The cards draw their pattern at full strength, whatever the page uses: a
 *  card drawn at 10 would be a blank square, and the choice here is WHICH
 *  drawing. How strong it is shows on the page behind this card, live. */
const PREVIEW_STRENGTH = MAX_PATTERN_STRENGTH;

/** The cards draw the tile at three fifths of its page size (12rem of 20). */
const PREVIEW_SCALE = 0.6;

/** The container width, in rem, under which each control line puts its label above it. */
const STACK_REM = 28;

/** The width the cards ask your photo for: the smallest the server draws. */
const PHOTO_CARD_WIDTH = 320;

/** What the file picker offers: the pictures the browser can redraw (HEIC
 *  where the system can open it; where it cannot, `prepareImage` returns
 *  null and the pick is refused as a photo the app could not open). */
const PHOTO_ACCEPT = 'image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif';

/** How many cards stand on a line: four (twelve cards, three lines) where four
 *  keep their narrowest width, then three, then two. Fixed counts rather than
 *  `auto-fill`, so twelve never leaves a line with one card on it, and the
 *  arrows know the line length without measuring the cards. Before the width
 *  is known, four. */
function columnsFor(width: number, rootPx: number): number {
    if (width <= 0) return 4;
    const fits = (n: number) => width >= (n * CARD_MIN_REM + (n - 1) * GAP_REM) * rootPx;
    return fits(4) ? 4 : fits(3) ? 3 : 2;
}

/** Each pattern card's picture for a page. */
const tileCards = ({ theme, tint, colour }: Painted, custom: CustomDesign, rootPx: number) =>
    new Map(PAGE_PATTERN_IDS.map(id => [id, id === 'custom'
        // Your design is the page made small: its shapes are drawn larger
        // than to scale, or a margin's shapes would be specks on the card.
        ? customCardImage(theme, tint, PREVIEW_STRENGTH, custom, CARD_MIN_H_REM * rootPx)
        : pagePatternImage(id, theme, tint, PREVIEW_STRENGTH, undefined, undefined, colour, rootPx * PREVIEW_SCALE)]));

/** Your photo's picture in a look for a page, a card's size; null with no photo. */
const photoCard = ({ theme, tint, colour, photo }: Painted, look: PhotoLook) => {
    const url = pagePhotoUrl({ ...photo, look }, theme, tint, colour, PHOTO_CARD_WIDTH);
    return url ? `url("${url}")` : null;
};

/**
 * Settings → General → Background pattern or photo: which drawing fills the page
 * around a screen's content, how strongly, how large, how far apart, and in
 * what colour.
 *
 * One card per pattern, in the theme cards' shape: the card is a piece of the
 * page as it would look, in the current mode, tint and colour, so a green page
 * shows green leaves before anything is pressed. "No pattern" is a card too,
 * the page with nothing on it, since that is what most people keep.
 *
 * Strength, size and spacing are three sliders in one shape (name, track, the
 * number, a way back to the default), so their tracks start and end at one x
 * and a drag shows on the page behind the screen as it happens: the thumb and
 * the drawing glide with the hand, then settle on the 5% stop that is saved. The colour
 * follows the page by default; one colour or a four-corner gradient is a
 * switch away, and each keeps its colours when you switch back. All of it
 * appears with a pattern and goes with No pattern, the way a messenger shows
 * its wallpaper intensity only for a patterned wallpaper. The cards keep the
 * default size and spacing, as they keep full strength: they show which
 * drawing, and the page behind shows the rest live.
 *
 * The eleventh card is the learner's own design (`custom`): shapes placed by
 * hand in its editor (`BackgroundEditor`). Its card shows the design itself; an
 * empty one opens the editor when pressed, and a design kept stays kept while
 * another card is chosen. Size, Spacing and Colour belong to the tiles, so
 * under your design they give way to one button that opens the editor again.
 *
 * The twelfth is the learner's own photo (`photo`). Without one, pressing the
 * card opens the file picker (arrowing onto it only offers Choose photo: a
 * dialog that opens as the arrow passes would be in the way). The server keeps
 * the photo and draws it in a look: as it is, soft, or redrawn in the page's
 * colours as a tint or as lines, the last two in the colour the Colour switch
 * picks. Strength is how much of it shows through the page colour, the same
 * slider as a pattern's. The photo stays kept while another card is chosen.
 */
export function PageBackground() {
    const { t: tr } = useTranslation();
    const theme = useStore(s => s.theme);
    const tint = useStore(s => s.themeTint);
    const chosen = useStore(s => s.pagePattern);
    const strength = useStore(s => s.patternStrength);
    const setPagePattern = useStore(s => s.setPagePattern);
    const setPatternStrength = useStore(s => s.setPatternStrength);
    const size = useStore(s => s.patternSize);
    const setPatternSize = useStore(s => s.setPatternSize);
    const spacing = useStore(s => s.patternSpacing);
    const setPatternSpacing = useStore(s => s.setPatternSpacing);
    const colour = useStore(s => s.patternColour);
    const setPatternColour = useStore(s => s.setPatternColour);
    const custom = useStore(s => s.patternCustom);
    const photo = useStore(s => s.patternPhoto);
    const setPatternPhoto = useStore(s => s.setPatternPhoto);
    const [editing, setEditing] = useState(false);
    // Higher contrast draws no pattern (store.ts), so the choice is kept but
    // the strength has nothing to act on: say why instead. A contrast that
    // follows the system re-renders this when the system changes its answer.
    const contrastPref = useStore(s => s.a11y.contrast);
    const systemMore = useMediaQuery('(prefers-contrast: more)');
    const contrastMore = contrastPref === 'system' ? systemMore : resolveContrast(contrastPref) === 'more';
    const rootPx = useRootFontSize();

    // The cards show what the PAGE is painted in, not what was just pressed:
    // the store loads their pictures with the page's and changes both at once.
    const painted = useStore(s => s.painted);
    const images = useMemo(() => tileCards(painted, custom, rootPx), [painted, custom, rootPx]);
    useEffect(() => watchCardPictures(page => [
        ...tileCards(page, custom, rootPx).values(),
        photoCard(page, page.photo.look),
        // The looks are on view only under Your photo, and come with it when it
        // was just pressed.
        ...(useStore.getState().pagePattern === 'photo' ? PHOTO_LOOKS.map(look => photoCard(page, look)) : []),
    ].filter(image => image !== null)), [custom, rootPx]);
    // The server works out this photo's looks ahead of the first colour.
    const shownPhoto = chosen === 'photo' ? photo.id : '';
    useEffect(() => { if (shownPhoto) void api.warmPagePhoto(shownPhoto, useStore.getState().theme === 'dark').catch(() => { /* drawn when asked */ }); }, [shownPhoto]);
    /** Your photo in a look, as a card's picture: drawn the way the page draws it. */
    const photoPicture = (look = painted.photo.look): CSSProperties | undefined => {
        const image = photoCard(painted, look);
        return image ? { backgroundImage: image, backgroundSize: 'cover', backgroundPosition: 'center', backgroundRepeat: 'no-repeat' } : undefined;
    };
    // A gradient and your design are one picture the card's size, not a tile.
    const whole = (id: PagePatternId) => id === 'custom' || painted.colour.mode === 'gradient';
    const cardSize = (id: PagePatternId) => (whole(id) ? '100% 100%' : `${20 * PREVIEW_SCALE}rem ${20 * PREVIEW_SCALE}rem`);
    const cardPicture = (id: PagePatternId): CSSProperties | undefined => {
        if (id === 'photo') return photoPicture();
        const image = images.get(id);
        // The drawing fills the card to its edges, at three fifths of its page
        // size, so a card this small still holds several shapes. A gradient and
        // your design span the whole card.
        return image ? { backgroundImage: image, backgroundSize: cardSize(id), backgroundPosition: 'center', backgroundRepeat: whole(id) ? 'no-repeat' : 'repeat' } : undefined;
    };
    const emptyDesign = custom.marks.length === 0;
    const noPhoto = !photo.id;

    // Your photo: picked, redrawn here (no byte of the file it came from is
    // kept), sent, and named in the setting; the one it replaces is removed
    // once the new one is saved. The card is already chosen when the picker
    // opens, so a pick never pulls the page back from a card chosen meanwhile;
    // a picker closed with no file, or a pick that brings no photo (refused,
    // unreadable, failed to send), puts back the card chosen before the press.
    const fileRef = useRef<HTMLInputElement>(null);
    const [uploading, setUploading] = useState(false);
    const [photoError, setPhotoError] = useState('');
    const chosenBeforePick = useRef<PagePatternId | null>(null);
    const pickPhoto = (backOnCancel: PagePatternId | null = null) => {
        chosenBeforePick.current = backOnCancel;
        fileRef.current?.click();
    };
    /** Back to `back`, only while nothing else was chosen meanwhile and no photo came. */
    const putBack = (back: PagePatternId | null) => {
        const s = useStore.getState();
        if (back && back !== 'photo' && s.pagePattern === 'photo' && !s.patternPhoto.id) void s.setPagePattern(back);
    };
    useEffect(() => {
        const input = fileRef.current;
        if (!input) return;
        const onCancel = () => {
            const back = chosenBeforePick.current;
            chosenBeforePick.current = null;
            putBack(back);
        };
        input.addEventListener('cancel', onCancel);
        return () => input.removeEventListener('cancel', onCancel);
        // putBack reads the store when it runs, so the first render's is as good as any.
    }, []);
    const takePhoto = async (file: File | undefined, back: PagePatternId | null) => {
        if (!file) return putBack(back);
        setPhotoError('');
        setUploading(true);
        try {
            // A redraw keeps a moving picture's first frame only, a still the
            // learner did not choose: refused here, as the server refuses one.
            if (isMovingPicture(new Uint8Array(await file.arrayBuffer()))) {
                setPhotoError(tr("This picture moves. Use a still photo."));
                return putBack(back);
            }
            const ready = await prepareImage(file, { maxEdge: 2560, always: true });
            if (!ready) {
                setPhotoError(tr("The app could not open this photo. Use a JPEG, PNG or WebP photo."));
                return putBack(back);
            }
            const { id } = await api.uploadPagePhoto(ready.blob, ready.name);
            const before = useStore.getState().patternPhoto;
            await setPatternPhoto({ id, look: before.look });
            // A save that failed put the old photo back (none, for a first
            // photo): keep it then, and the card chosen before a first pick.
            if (useStore.getState().patternPhoto.id !== id) return putBack(back);
            if (before.id && before.id !== id) {
                void api.removePagePhoto(before.id).catch(() => { /* the next upload's prune takes it */ });
            }
        } catch (err) {
            setPhotoError(err instanceof Error ? err.message : String(err));
            putBack(back);
        } finally {
            setUploading(false);
        }
    };
    // Remove takes away the controls it stands in: the focus goes to the card
    // now chosen, not to the top of the page.
    const focusChosen = useRef(false);
    useEffect(() => {
        if (!focusChosen.current) return;
        focusChosen.current = false;
        gridRef.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')?.focus();
    }, [chosen]);
    const removePhoto = async () => {
        const id = photo.id;
        setPhotoError('');
        focusChosen.current = true;
        await setPagePattern('none');
        // A save that failed put the photo card back: its photo stays then.
        if (useStore.getState().pagePattern !== 'none') { focusChosen.current = false; return; }
        await setPatternPhoto({ id: '', look: photo.look });
        if (!useStore.getState().patternPhoto.id) void api.removePagePhoto(id).catch(() => { /* pruned with the next upload */ });
    };

    // An arrow only moves the choice: no editor or file picker opens as it passes.
    const select = (id: PagePatternId) => {
        if (id !== chosen) setPhotoError('');
        void setPagePattern(id);
    };
    const choose = (id: PagePatternId) => {
        select(id);
        // Pressing an empty design means making one: the editor opens on it.
        if (id === 'custom' && emptyDesign) setEditing(true);
        // Pressing the photo card without a photo means choosing one.
        if (id === 'photo' && noPhoto && !uploading) pickPhoto(chosen);
    };

    // One choice of twelve is a radio group, one stop on the tab path, moved
    // through with the arrows like the colour swatches above it. Up and Down
    // move a line, so the hook gets the line length the grid draws.
    const gridRef = useRef<HTMLDivElement>(null);
    const width = useElementWidth(gridRef);
    const columns = columnsFor(width, rootPx);
    // Under this width a label and its control no longer fit one line in
    // German or Russian, so each label goes above its control.
    const stacked = width > 0 && width < STACK_REM * rootPx;
    const { itemProps } = useRovingGrid({
        count: PAGE_PATTERN_IDS.length,
        index: PAGE_PATTERN_IDS.indexOf(chosen),
        columns,
        onSelect: i => select(PAGE_PATTERN_IDS[i]),
    });

    const isPhoto = chosen === 'photo';
    const isTile = chosen !== 'custom' && !isPhoto;
    // Colour is the drawing's: a tile's, or the ink a tinted or lined photo is drawn in.
    const showColour = isTile || (isPhoto && INK_LOOKS.includes(photo.look));
    const colourLabel = isPhoto ? tr("Photo colour") : tr("Pattern colour");

    return (
        // Relative: the hidden file input is placed inside this block, never
        // below the end of the scrolling page (it made the window scroll).
        <div className="relative space-y-3">
            {/* As many cards on a line as the card holding them has room for
                (its width, not the window's): four, three or two. */}
            <div
                ref={gridRef}
                role="radiogroup"
                aria-label={tr("Background pattern or photo")}
                className="grid"
                style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gap: `${GAP_REM}rem` }}
            >
                {PAGE_PATTERN_IDS.map((id, i) => (
                    <PictureCard
                        key={id}
                        {...itemProps(i)}
                        selected={chosen === id}
                        onClick={() => choose(id)}
                        className="min-h-[5.5rem]"
                        picture={cardPicture(id)}
                        name={id === 'none' ? tr("No pattern") : id === 'custom' ? tr("Your design") : id === 'photo' ? tr("Your photo") : tr(PAGE_PATTERNS[id].label)}
                        // An empty design or photo is a card still to be made: its edge is dashed.
                        empty={(id === 'custom' && emptyDesign) || (id === 'photo' && noPhoto)}
                        icon={id === 'custom' && emptyDesign ? <PenLine className="h-6 w-6" /> : id === 'photo' && noPhoto ? <ImagePlus className="h-6 w-6" /> : undefined}
                        busy={id === 'photo' && uploading}
                    />
                ))}
            </div>
            <input
                ref={fileRef}
                type="file"
                accept={PHOTO_ACCEPT}
                className="sr-only"
                tabIndex={-1}
                aria-hidden="true"
                onChange={e => {
                    const file = e.target.files?.[0];
                    const back = chosenBeforePick.current;
                    chosenBeforePick.current = null;
                    // The same file picked again is a change too.
                    e.target.value = '';
                    void takePhoto(file, back);
                }}
            />
            {photoError && <p role="alert" className="px-0.5 text-sm text-danger">{photoError}</p>}
            {chosen !== 'none' && contrastMore && (
                <SettingNote>{tr("Off while Contrast is Higher (Settings → Accessibility).")}</SettingNote>
            )}
            {chosen !== 'none' && !contrastMore && (
                // One label column for the lines, so their controls start at one
                // edge; on a narrow container each label sits above its control
                // instead, which then has the whole width.
                <div className={stacked ? 'space-y-3' : 'grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-3'}>
                    {isPhoto && !noPhoto && (
                        <div className={stacked ? 'space-y-1' : 'contents'}>
                            <span aria-hidden="true" className={LABEL}>{tr("Look")}</span>
                            <PhotoLooks
                                chosen={photo.look}
                                onChoose={look => void setPatternPhoto({ ...photo, look })}
                                picture={photoPicture}
                                rootPx={rootPx}
                            />
                        </div>
                    )}
                    {!(isPhoto && noPhoto) && (
                        <SliderLine
                            stacked={stacked}
                            name={tr("Strength")}
                            label={isPhoto ? tr("Photo strength") : tr("Pattern strength")}
                            min={MIN_PATTERN_STRENGTH} max={MAX_PATTERN_STRENGTH} step={PATTERN_STRENGTH_STEP}
                            value={strength} fallback={DEFAULT_PATTERN_STRENGTH}
                            onChange={v => void setPatternStrength(v)}
                            resetLabel={isPhoto
                                ? tr("Reset photo strength to {{value}}", { value: DEFAULT_PATTERN_STRENGTH })
                                : tr("Reset pattern strength to {{value}}", { value: DEFAULT_PATTERN_STRENGTH })}
                        />
                    )}
                    {chosen === 'custom' && (
                        // Your design has no size, spacing or colour of its own
                        // to set here: each shape carries them, in the editor.
                        <div className={stacked ? 'space-y-1' : 'contents'}>
                            <span aria-hidden="true" className={LABEL}>{tr("Design")}</span>
                            <ActionLine>
                                <Button variant="neutral" icon={<PenLine className="h-4 w-4" aria-hidden="true" />} onClick={() => setEditing(true)}>
                                    {tr("Edit design")}
                                </Button>
                            </ActionLine>
                        </div>
                    )}
                    {isTile && <>
                    <SliderLine
                        stacked={stacked}
                        name={tr("Size")}
                        label={tr("Pattern size")}
                        min={MIN_PATTERN_SIZE} max={MAX_PATTERN_SIZE} step={PATTERN_SIZE_STEP}
                        value={size} fallback={DEFAULT_PATTERN_SIZE}
                        onChange={v => void setPatternSize(v)}
                        resetLabel={tr("Reset pattern size to {{value}}", { value: DEFAULT_PATTERN_SIZE })}
                    />
                    <SliderLine
                        stacked={stacked}
                        name={tr("Spacing")}
                        label={tr("Pattern spacing")}
                        min={MIN_PATTERN_SPACING} max={MAX_PATTERN_SPACING} step={PATTERN_SPACING_STEP}
                        value={spacing} fallback={DEFAULT_PATTERN_SPACING}
                        onChange={v => void setPatternSpacing(v)}
                        resetLabel={tr("Reset pattern spacing to {{value}}", { value: DEFAULT_PATTERN_SPACING })}
                    />
                    </>}
                    {showColour && <>
                    <div className={stacked ? 'space-y-1' : 'contents'}>
                        <span aria-hidden="true" className={LABEL}>{tr("Colour")}</span>
                        <SegmentedControl<PatternColourMode>
                            label={colourLabel}
                            value={colour.mode}
                            onChange={mode => void setPatternColour({ ...colour, mode })}
                            options={[
                                { value: 'page', title: tr("A deeper shade of the background colour"), label: <Chip label={tr("Background")} paint={patternInk(theme, tint, strength).ink} /> },
                                { value: 'solid', label: <Chip label={tr("One colour")} paint={colour.solid} /> },
                                { value: 'gradient', label: <Chip label={tr("Gradient")} paint={cornerLayers(colour.corners)} /> },
                            ]}
                            // The width of the slider rows above it, like the
                            // Page / Accent / Icon switch over the colours.
                            block
                        />
                    </div>
                    {colour.mode === 'solid' && (
                        <div className={stacked ? '' : 'col-span-2'} role="group" aria-label={colourLabel}>
                            <ColorField
                                value={colour.solid}
                                onChange={hex => void setPatternColour({ ...colour, solid: hex })}
                                colors={PROJECT_COLORS}
                            />
                        </div>
                    )}
                    {colour.mode === 'gradient' && (
                        <div className={stacked ? '' : 'col-span-2'}>
                            <GradientCorners colour={colour} onChange={next => void setPatternColour(next)} />
                        </div>
                    )}
                    </>}
                    {isPhoto && (
                        // Without a photo, choosing one is all there is to do;
                        // with one, another in its place or none.
                        <div className={stacked ? 'space-y-1' : 'contents'}>
                            <span aria-hidden="true" className={LABEL}>{tr("Photo")}</span>
                            <ActionLine>
                                <Button variant="neutral" busy={uploading} icon={<ImagePlus className="h-4 w-4" aria-hidden="true" />} onClick={() => pickPhoto()}>
                                    {noPhoto ? tr("Choose photo") : tr("Change photo")}
                                </Button>
                                {!noPhoto && (
                                    <Button variant="neutral" disabled={uploading} icon={<Trash2 className="h-4 w-4" aria-hidden="true" />} onClick={() => void removePhoto()}>
                                        {tr("Remove photo")}
                                    </Button>
                                )}
                            </ActionLine>
                        </div>
                    )}
                </div>
            )}
            {editing && <BackgroundEditor onClose={() => setEditing(false)} />}
        </div>
    );
}

/**
 * Your photo's looks: six cards of the photo itself, two lines of three where
 * three fit, else three lines of two. Its own component because it appears only once there
 * is a photo, and the width is measured from the moment it is there.
 */
function PhotoLooks({ chosen, onChoose, picture, rootPx }: {
    chosen: PhotoLook;
    onChoose: (look: PhotoLook) => void;
    picture: (look: PhotoLook) => CSSProperties | undefined;
    rootPx: number;
}) {
    const { t: tr } = useTranslation();
    const ref = useRef<HTMLDivElement>(null);
    const columns = columnsFor(useElementWidth(ref), rootPx) >= 3 ? 3 : 2;
    const { itemProps } = useRovingGrid({
        count: PHOTO_LOOKS.length,
        index: PHOTO_LOOKS.indexOf(chosen),
        columns,
        onSelect: i => onChoose(PHOTO_LOOKS[i]),
    });
    return (
        <div
            ref={ref}
            role="radiogroup"
            aria-label={tr("Photo look")}
            className="grid"
            style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gap: `${GAP_REM}rem` }}
        >
            {PHOTO_LOOKS.map((look, i) => (
                <PictureCard
                    key={look}
                    {...itemProps(i)}
                    selected={chosen === look}
                    onClick={() => onChoose(look)}
                    className="min-h-[4.5rem]"
                    picture={picture(look)}
                    name={tr(PHOTO_LOOK_NAMES[look])}
                />
            ))}
        </div>
    );
}

/**
 * One card of a picture to choose, as a radio: the pattern cards and your
 * photo's looks. A piece of the page as it would look, its name on a solid
 * label at the foot and a tick in the top corner when chosen, so both read on
 * any drawing or photo at any strength. The tick takes the top corner, so
 * choosing a card never squeezes its name onto two lines.
 */
function PictureCard({ selected, name, picture, empty = false, icon, busy = false, className, ref, ...rest }: {
    selected: boolean;
    name: string;
    picture?: CSSProperties;
    /** A card still to be made (an empty design, no photo yet): a dashed edge. */
    empty?: boolean;
    /** Drawn in the middle of an empty card's free space: what pressing it makes. */
    icon?: ReactNode;
    /** Its picture is on its way (a photo being sent): a spinner in the middle. */
    busy?: boolean;
    className?: string;
    ref?: Ref<HTMLButtonElement>;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className' | 'style' | 'role' | 'type' | 'name'>) {
    return (
        <button
            ref={ref}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-busy={busy || undefined}
            {...rest}
            className={cx(
                'relative flex flex-col items-start justify-end p-1 text-start rounded-xl border-2 overflow-hidden transition bg-canvas',
                FOCUS_RING,
                selected
                    ? 'border-accent-fg ring-2 ring-accent-fg/30'
                    : cx(empty && 'border-dashed', 'border-line can-hover:hover:border-strong'),
                className,
            )}
            style={picture}
        >
            {busy ? (
                <span aria-hidden="true" className="absolute inset-0 m-auto h-fit w-fit -translate-y-2 rounded-md bg-surface p-1 shadow-sm">
                    <Loader2 className="h-5 w-5 animate-spin text-secondary" />
                </span>
            ) : icon && (
                <span aria-hidden="true" className="grid flex-1 place-items-center self-stretch text-faint">{icon}</span>
            )}
            <span className="max-w-full rounded-md bg-surface px-1.5 py-0.5 text-sm font-semibold leading-snug break-words hyphens-auto text-strong shadow-sm">
                {name}
            </span>
            {selected && (
                <span aria-hidden="true" className="absolute top-1.5 end-1.5 rounded-md bg-surface p-1 shadow-sm">
                    <Check className="w-3.5 h-3.5 text-accent-fg" />
                </span>
            )}
        </button>
    );
}

/** The corner buttons in reading order, which the arrows follow, each with the
 *  corner it sets (`corners` is held clockwise from the top left). The box is
 *  `dir="ltr"`, so start is the left edge in every interface language. */
const CORNERS = [
    { corner: 0, at: 'top-2 start-2', name: k("Top left") },
    { corner: 1, at: 'top-2 end-2', name: k("Top right") },
    { corner: 3, at: 'bottom-2 start-2', name: k("Bottom left") },
    { corner: 2, at: 'bottom-2 end-2', name: k("Bottom right") },
] as const;

/**
 * The gradient's four colours, picked where they land: a box the shape of a
 * page, blended the way the page will be, with one button at each corner. The
 * chosen corner is edited in the palette under it, the same palette as one
 * colour, so there is one way to pick a colour on this screen.
 */
function GradientCorners({ colour, onChange }: { colour: PatternColour; onChange: (next: PatternColour) => void }) {
    const { t: tr } = useTranslation();
    const [pick, setPick] = useState(0);
    const corner = CORNERS[pick].corner;
    const { top, bottom } = cornerLayers(colour.corners);
    // Two by two: the arrows move along a row and between the rows.
    const { itemProps } = useRovingGrid({ count: CORNERS.length, index: pick, columns: 2, onSelect: setPick });
    return (
        <div className="space-y-3">
            {/* Left to right as the page is, so the arrows match what they move between;
                as wide as the rows above it, like the page it stands for. */}
            <div dir="ltr" role="radiogroup" aria-label={tr("Gradient corners")} className="relative h-36 w-full rounded-xl overflow-hidden border border-line" style={{ background: bottom }}>
                <TopLayer paint={top} />
                {CORNERS.map((c, i) => {
                    const on = pick === i;
                    return (
                        <button
                            key={c.name}
                            type="button"
                            role="radio"
                            aria-checked={on}
                            aria-label={tr(c.name)}
                            onClick={() => setPick(i)}
                            {...itemProps(i)}
                            className={cx(
                                'absolute w-11 h-11 rounded-lg grid place-items-center border-2 shadow-sm transition',
                                c.at,
                                FOCUS_RING,
                                on ? 'border-white ring-2 ring-slate-900/60 dark:ring-white/70' : 'border-white/70 can-hover:hover:border-white',
                            )}
                            style={{ background: colour.corners[c.corner] }}
                        >
                            {on && <span className="rounded-md bg-surface p-0.5 shadow-sm"><Check aria-hidden="true" className="w-3.5 h-3.5 text-accent-fg" /></span>}
                        </button>
                    );
                })}
            </div>
            <div role="group" aria-label={tr(CORNERS[pick].name)}>
                <ColorField
                    value={colour.corners[corner]}
                    onChange={hex => {
                        const corners = [...colour.corners] as PatternColour['corners'];
                        corners[corner] = hex;
                        onChange({ ...colour, corners });
                    }}
                    colors={PROJECT_COLORS}
                />
            </div>
        </div>
    );
}
