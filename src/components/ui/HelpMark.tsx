import { useId, useRef, useState, type ReactNode } from 'react';
import { HelpCircle, Play, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button, IconButton } from './Button';
import { PanelPopover } from './Popover';

/**
 * A short screen recording that shows one step being done. A clip ships with
 * the app (`public/guides/`), so it plays offline like everything else; which
 * step has one is `STEP_GUIDES` (none yet).
 */
export interface HelpGuide {
    /** The clip, served by the app itself (`/guides/deadline.mp4`). */
    src: string;
    /** WebVTT captions by language (`{ en: '/guides/deadline.en.vtt' }`): on
     *  by default, as the clip plays muted. The reader's language when there
     *  is a file for it, else English, and the track says which it is. */
    captions?: Record<string, string>;
    /** A still shown before it plays. */
    poster?: string;
    /** Its length, printed on the button that plays it. */
    seconds: number;
}

/** "0:22": a clip's length as players print it, the same in every language. */
const clipLength = (seconds: number) => {
    // Rounded first, so 59.6 s reads 1:00, never 0:00.
    const s = Math.round(seconds);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** The captions file in the reader's language, else the English one. */
function captionsFor(captions: Record<string, string> | undefined, language: string): { lang: string; src: string } | null {
    if (!captions) return null;
    const lang = [language, language.split('-')[0], 'en'].find(l => captions[l]);
    return lang ? { lang, src: captions[lang] } : null;
}

/**
 * The (?) beside a term that its own label cannot explain ("Set a deadline":
 * by when, and what does the app do with it?). A toggletip: a press opens a
 * small panel with the answer, Escape or a press outside closes it and hands
 * focus back. Not a hover tooltip: a phone has no hover, and text needed to
 * act must not hide behind one. The panel is a `PanelPopover`, named for the
 * term and described by its text, so a screen reader reads the answer as
 * focus enters it.
 *
 * Use it sparingly: two or three on a screen, on terms a label cannot carry.
 * A (?) that repeats its label, or beside every row, is noise people learn to
 * skip.
 *
 * With a `guide`, the panel also offers the clip, as a button that says how
 * long it is. Nothing loads or plays until that press; the clip then plays
 * muted with captions on, so it works on a train with no sound.
 */
export default function HelpMark({ topic, guide, children }: {
    /** What it explains, already translated: the panel's name and the mark's label. */
    topic: string;
    guide?: HelpGuide;
    /** The answer, a sentence or two. */
    children: ReactNode;
}) {
    const { t, i18n } = useTranslation();
    const [open, setOpen] = useState(false);
    const [watching, setWatching] = useState(false);
    const buttonRef = useRef<HTMLButtonElement>(null);
    const textId = useId();
    const close = () => { setOpen(false); setWatching(false); };
    const track = captionsFor(guide?.captions, i18n.language);

    return (
        <>
            <IconButton
                ref={buttonRef}
                size="sm"
                label={t("Help: {{topic}}", { topic })}
                // The panel is what it shows; a hover title over the same
                // words would be a second popup on the way to the first.
                tooltip={false}
                aria-haspopup="dialog"
                aria-expanded={open}
                onClick={() => (open ? close() : setOpen(true))}
                icon={<HelpCircle className="w-4 h-4" aria-hidden="true" />}
                className="text-slate-600 dark:text-slate-300"
            />
            <PanelPopover
                open={open}
                onClose={close}
                anchorRef={buttonRef}
                label={topic}
                describedBy={textId}
                width="w-72"
                className="space-y-3"
            >
                {/* A press outside or Escape closes it too, but strangers
                    shown it on a phone looked for a way to close it, and
                    someone wary of breaking things will not press at random. */}
                <div className="flex items-start gap-2">
                    <p id={textId} className="flex-1 min-w-0 text-sm text-slate-700 dark:text-slate-200">{children}</p>
                    <IconButton
                        size="sm"
                        label={t("Close")}
                        onClick={close}
                        icon={<X className="w-4 h-4" aria-hidden="true" />}
                        className="-mt-1 -me-1"
                    />
                </div>
                {guide && (watching ? (
                    <video
                        src={guide.src}
                        poster={guide.poster}
                        controls
                        autoPlay
                        muted
                        playsInline
                        preload="metadata"
                        className="w-full rounded-lg bg-black"
                    >
                        {track && (
                            <track kind="captions" src={track.src} srcLang={track.lang} label={t("Captions")} default />
                        )}
                    </video>
                ) : (
                    <Button size="sm" variant="neutral" icon={<Play className="w-4 h-4" />} onClick={() => setWatching(true)}>
                        {t("Watch how ({{time}})", { time: clipLength(guide.seconds) })}
                    </Button>
                ))}
            </PanelPopover>
        </>
    );
}
