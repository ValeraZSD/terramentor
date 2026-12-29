import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { PenLine, X } from 'lucide-react';
import { Button, IconButton } from '../ui/Button';
import { TextInput, TextArea, Select } from '../ui/Field';
import ProgressBar from '../ui/ProgressBar';
import { DIALOG_BODY, DIALOG_SHELL, DialogFooter } from '../ui/Dialog';
import Radio from '../ui/Radio';
import { api } from '../../api';
import type { VisualPalette } from './registry';
import {
    captionFromBrief, DEFAULT_GIF_FPS, exportAnimationGif, gifDelayCs, gifFrameCount, exportStillPng, fileSlug, findExportable,
    previewFrame, type CardText,
} from '../../utils/exportVisual';
import { PhoneError } from '../../phoneApp';
import { saveBlob } from '../../utils/openOrSave';
import { animationLoopSeconds } from './svgLabelFit';
import { useTranslation } from 'react-i18next';
import { k } from '../../i18n';
import { useDialogFocus } from '../../hooks/useDialogFocus';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { isCancelledRefusal } from '../../cancelledRefusal';

/**
 * "Save" on a visual: the drawing as a file — a GIF for an animation, a PNG
 * for anything still — either bare or framed as a card with a title and a
 * caption, so it can leave the app with enough context to be understood.
 *
 * The words are the learner's to edit; the AI only DRAFTS them (and for a
 * brief-backed animation the draft is free: the brief's own "Shows:" and
 * "Notice:" lines are exactly a title and a caption). A dialog rather than
 * a one-click download because the two choices — with or without the card,
 * and what it says — change what is being saved, and a file is the wrong
 * place to discover a wrong choice.
 *
 * Portalled to <body>: a visual lives inside feed cards and the assistant
 * drawer, and a `position: fixed` dialog inside a transformed or
 * backdrop-filtered ancestor is positioned against THAT ancestor, not the
 * viewport (see the TodayActivityModal note in docs/ARCHITECTURE.md).
 */

interface Props {
    open: boolean;
    onClose: () => void;
    kind: string;
    /** The block's own source — a brief, an SVG, a spec — for the caption draft. */
    code: string;
    /** The renderer's stage, holding the live <svg>/<canvas>. */
    stage: HTMLElement | null;
    palette: VisualPalette;
    /** The topic the visual sits under: the drafted caption is in its course's language. */
    nodeId?: number;
}

const WIDTHS = [
    { label: k("Small"), px: 480 },
    { label: k("Medium"), px: 640 },
    { label: k("Large"), px: 800 },
];

export default function ExportVisualModal({ open, onClose, kind, code, stage, palette, nodeId }: Props) {
    const { t: tr } = useTranslation();
    const num = useNumberFormat();
    const target = useMemo(() => (open ? findExportable(stage) : null), [open, stage]);
    const animated = !!(target instanceof SVGSVGElement && target.querySelector('animate, animateTransform, animateMotion, set'));
    const loopSeconds = useMemo(() => (animated && target instanceof SVGSVGElement ? animationLoopSeconds(target) : 0), [animated, target]);

    const [framed, setFramed] = useState(false);
    const [text, setText] = useState<CardText>({ title: '', caption: '' });
    const [width, setWidth] = useState(640);
    const [busy, setBusy] = useState(false);
    const [progress, setProgress] = useState<[number, number] | null>(null);
    const [drafting, setDrafting] = useState(false);
    const [note, setNote] = useState<string | null>(null);
    const previewRef = useRef<HTMLCanvasElement>(null);
    const abortRef = useRef<AbortController | null>(null);
    // Which "Draft with AI" request may still write into the fields: a reply
    // that comes back after the dialog was closed or reopened belongs to a
    // draft nobody is waiting for.
    const draftRun = useRef(0);

    // Reset per opening, and seed the words from the brief when there is one.
    useEffect(() => {
        draftRun.current++;
        setDrafting(false);
        if (!open) return;
        const seeded = captionFromBrief(code);
        setText(seeded ?? { title: '', caption: '' });
        setFramed(false);
        setNote(null);
        setProgress(null);
    }, [open, code]);

    // `Modal`'s contract: focus in and back to the Save button that opened it,
    // Tab kept inside, the counted scroll lock, and Escape only while this is
    // the topmost dialog — claimed, so the dialog or page under it (a visual
    // lives inside lessons, drills and other dialogs) does not act on it too.
    //
    // Escape goes the same way as the Close button: while a file is being made
    // it stops the encode and leaves the dialog open, otherwise it closes. A
    // dialog that vanished mid-encode would stay mounted in its parent and the
    // download would still arrive.
    const cancel = () => {
        if (busy) { abortRef.current?.abort(); return; }
        onClose();
    };
    const dialogRef = useRef<HTMLDivElement>(null);
    useDialogFocus(open, dialogRef, {
        onEscape: (e) => { e.preventDefault(); e.stopPropagation(); cancel(); },
    });

    // A live preview of the first frame, so the card is seen before it is saved.
    useEffect(() => {
        if (!open || !target) return;
        let cancelled = false;
        (async () => {
            const canvas = previewRef.current;
            if (!canvas) return;
            const ctx = canvas.getContext('2d');
            if (!ctx) return;
            const pw = 320;
            let img: CanvasImageSource, w: number, h: number;
            if (target instanceof SVGSVGElement) {
                ({ img, w, h } = await previewFrame(target, pw, animated ? Math.min(0.75, loopSeconds / 4) : 0));
            } else {
                img = target; w = pw; h = Math.round((pw * target.height) / Math.max(1, target.width));
            }
            if (cancelled) return;
            canvas.width = w; canvas.height = h;
            ctx.fillStyle = palette.bg;
            ctx.fillRect(0, 0, w, h);
            ctx.drawImage(img, 0, 0, w, h);
        })().catch(() => { /* the preview is decorative */ });
        return () => { cancelled = true; };
    }, [open, target, animated, loopSeconds, palette.bg]);

    useEffect(() => () => abortRef.current?.abort(), []);

    if (!open) return null;

    const exportPalette = { bg: palette.bg, fg: palette.fg, muted: palette.muted, border: palette.border };
    const card: CardText | null = framed ? { title: text.title.trim(), caption: text.caption.trim() } : null;
    const frames = animated ? gifFrameCount(loopSeconds) : 0;
    const fpsShown = Math.round(100 / gifDelayCs(DEFAULT_GIF_FPS));

    const draft = async () => {
        const run = ++draftRun.current;
        setDrafting(true);
        setNote(null);
        try {
            const res = await api.captionVisual(kind, code, undefined, nodeId);
            if (run !== draftRun.current) return;
            // Read the fields as they are NOW: the reply may land after the
            // learner typed into them.
            setText(t => ({ title: res.title || t.title, caption: res.caption || t.caption }));
        } catch (e) {
            if (run !== draftRun.current) return;
            const why = e instanceof Error ? e.message : tr("The AI could not draft a caption.");
            if (!isCancelledRefusal(why)) setNote(why);
        } finally {
            if (run === draftRun.current) setDrafting(false);
        }
    };

    const save = async () => {
        if (!target || busy) return;
        const controller = new AbortController();
        abortRef.current = controller;
        setBusy(true);
        setNote(null);
        try {
            const base = fileSlug(card?.title || '', animated ? 'animation' : kind);
            if (animated && target instanceof SVGSVGElement) {
                setProgress([0, frames]);
                const blob = await exportAnimationGif(target, {
                    width, card, palette: exportPalette, fps: DEFAULT_GIF_FPS, seconds: loopSeconds,
                    onProgress: (d, t) => setProgress([d, t]),
                    signal: controller.signal,
                });
                if (await saveBlob(blob, `${base}.gif`)) setNote(`Saved ${base}.gif (${Math.round(blob.size / 1024)} KB, ${frames} frames).`);
            } else {
                const blob = await exportStillPng(target, { width, card, palette: exportPalette });
                // The still cannot be interrupted part-way, but Escape or Stop
                // while it was made still means no file.
                if (controller.signal.aborted) return;
                if (await saveBlob(blob, `${base}.png`)) setNote(`Saved ${base}.png.`);
            }
        } catch (e) {
            // The encoder's own messages are English fragments for the
            // console; the dialog says it in the reader's language. A save the
            // phone refused comes with its reason.
            if (!controller.signal.aborted) {
                console.warn('Saving the picture failed:', e);
                setNote(e instanceof PhoneError ? e.message : tr("The file could not be made."));
            }
        } finally {
            if (abortRef.current === controller) abortRef.current = null;
            setBusy(false);
            setProgress(null);
        }
    };

    return createPortal(
        <div ref={dialogRef} tabIndex={-1} className="fixed inset-0 z-[70] flex items-center justify-center safe-p-4 outline-none" role="dialog" aria-modal="true" aria-labelledby="export-visual-title">
            <div className="absolute inset-0 bg-black/50" onMouseDown={e => { if (e.target === e.currentTarget && !busy) onClose(); }} aria-hidden="true" />
            <div className={`relative w-full max-w-lg ${DIALOG_SHELL} rounded-2xl bg-white dark:bg-slate-800 shadow-xl`}>
                <div className="shrink-0 flex items-center justify-between px-5 py-3 border-b border-slate-200 dark:border-slate-700">
                    <h2 id="export-visual-title" className="text-base font-semibold text-slate-900 dark:text-white">
                        {animated ? tr("Save as GIF") : tr("Save as image")}
                    </h2>
                    <IconButton size="sm" onClick={cancel} label={tr("Close")} tooltip={false} icon={<X className="w-5 h-5" />} className="-me-1.5" />
                </div>

                <div className={`${DIALOG_BODY} px-5 py-4 space-y-4`}>
                    {!target && (
                        <p className="text-sm text-slate-600 dark:text-slate-300">{tr("Nothing here can be saved as a picture yet — wait for the drawing to finish rendering.")}</p>
                    )}

                    {target && (
                        <>
                            <div className="rounded-lg border border-slate-200 dark:border-slate-700 p-2 flex justify-center bg-slate-50 dark:bg-slate-900/40">
                                <canvas ref={previewRef} className="max-w-full h-auto rounded" aria-label={tr("Preview of the picture")} />
                            </div>

                            <fieldset className="space-y-2">
                                <legend className="sr-only">{tr("What to save")}</legend>
                                <label className="flex items-start gap-2 text-sm text-slate-800 dark:text-slate-200 cursor-pointer">
                                    <Radio name="export-frame" className="mt-0.5" checked={!framed} onChange={() => setFramed(false)} />
                                    <span><span className="font-medium">{tr("Just the picture")}</span><span className="block text-sm text-slate-500 dark:text-slate-400">{tr("The drawing alone, on the page colour.")}</span></span>
                                </label>
                                <label className="flex items-start gap-2 text-sm text-slate-800 dark:text-slate-200 cursor-pointer">
                                    <Radio name="export-frame" className="mt-0.5" checked={framed} onChange={() => setFramed(true)} />
                                    <span><span className="font-medium">{tr("With a title and caption")}</span><span className="block text-sm text-slate-500 dark:text-slate-400">{tr("A card that says what it shows and what to notice — readable on its own.")}</span></span>
                                </label>
                            </fieldset>

                            {framed && (
                                <div className="space-y-2">
                                    <TextInput
                                        aria-label={tr("Title")}
                                        placeholder={tr("Title")}
                                        value={text.title}
                                        maxLength={80}
                                        onChange={e => setText(t => ({ ...t, title: e.target.value }))}
                                    />
                                    <TextArea
                                        aria-label={tr("What to notice, in one or two sentences")}
                                        className="min-h-[72px] resize-y"
                                        placeholder={tr("What to notice, in one or two sentences")}
                                        value={text.caption}
                                        maxLength={400}
                                        onChange={e => setText(t => ({ ...t, caption: e.target.value }))}
                                    />
                                    <Button
                                        size="sm"
                                        variant="quiet"
                                        onClick={draft}
                                        disabled={busy}
                                        busy={drafting}
                                        className="-ms-2.5"
                                        title={tr("Ask the AI to draft a title and caption from the drawing")}
                                        icon={<PenLine size={14} aria-hidden="true" />}
                                    >
                                        {drafting ? tr("Drafting…") : tr("Draft with AI")}
                                    </Button>
                                </div>
                            )}

                            <div className="flex flex-wrap items-center gap-3 text-sm">
                                <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
                                    {tr("Size")}
                                    <Select fit value={width} onChange={v => setWidth(Number(v))}>
                                        {WIDTHS.map(w => <option key={w.px} value={w.px}>{tr("{{label}} · {{px}}px", { label: tr(w.label), px: w.px })}</option>)}
                                    </Select>
                                </label>
                                {animated && (
                                    <span className="text-sm text-slate-500 dark:text-slate-400">
                                        {tr("One loop, {{loopSeconds}} s at {{fps}} fps · {{frames}} frames", { count: frames, loopSeconds: num(loopSeconds, { decimals: loopSeconds % 1 ? 1 : 0 }), fps: fpsShown, frames })}
                                    </span>
                                )}
                            </div>
                        </>
                    )}

                    {progress && (
                        <div className="space-y-1" aria-live="polite">
                            <ProgressBar value={Math.round((100 * progress[0]) / Math.max(1, progress[1]))} size="sm" decorative />
                            <p className="text-sm text-slate-500 dark:text-slate-400">{tr("Encoding frame {{value}} of {{value2}}…", { value: progress[0], value2: progress[1] })}</p>
                        </div>
                    )}
                    {note && <p className="text-sm text-slate-700 dark:text-slate-300" aria-live="polite">{note}</p>}
                </div>

                <DialogFooter>
                    <Button variant="quiet" onClick={cancel}>
                        {busy ? tr("Stop") : tr("Close")}
                    </Button>
                    <Button variant="primary" onClick={save} disabled={!target} busy={busy}>
                        {animated ? tr("Save GIF") : tr("Save PNG")}
                    </Button>
                </DialogFooter>
            </div>
        </div>,
        document.body,
    );
}
