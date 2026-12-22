import { useRef, useState } from 'react';
import { Camera, Images, Paperclip, PenLine, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '../ui/Button';
import { MenuItem, MenuPopover, menuTriggerKeys } from '../ui/Popover';
import { modShortcut, usePhysicalKeyboard } from '../../utils/platform';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { ATTACH_MAX_BYTES, ATTACH_MAX_FILES } from '../../utils/attachments';
import DrawingBoard from '../drawing/DrawingBoard';

/** Everything the composer offers to the file picker (the server decides by the bytes). */
const FILE_ACCEPT = 'image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif,.heic,.heif,.pdf,.docx,.xlsx,.pptx,.txt,.md,.csv,.json,.html,.xml,.tex,.py,.js,.ts,.java,.c,.cpp,.sql,text/*';

/**
 * The "+" beside the assistant's input, and the menu it opens — the shape the
 * big chat apps share: a "+" at the start of the composer, a short menu, the
 * attached files as chips above the text.
 *
 * What the menu holds follows the INPUT, never the width
 * (`usePhysicalKeyboard`): with a finger, the three ways a phone has a picture
 * — the camera, the photo library, the files — each its own row, because one
 * `capture` input opens the camera and takes the library away; with a mouse,
 * the file picker alone, with the drop and Ctrl+V said under it — the
 * clipboard is a paste into the field, not a menu row.
 * The limits are written in the menu, so a file over them is never uploaded to
 * find out.
 *
 * Draw, on both: a board to work something out by hand (components/drawing/
 * DrawingBoard.tsx), whose picture joins the message like a photo would.
 */
export default function AttachMenu({ onFiles, onDrawn, disabled = false, full = false }: {
    onFiles: (files: File[]) => void;
    /** A drawing was just added: where the learner goes next (the message field). */
    onDrawn?: () => void;
    disabled?: boolean;
    /** The composer already holds the most files a message may carry. */
    full?: boolean;
}) {
    const { t } = useTranslation();
    const num = useNumberFormat();
    const mouse = usePhysicalKeyboard();
    const [open, setOpen] = useState(false);
    const [drawing, setDrawing] = useState(false);
    const buttonRef = useRef<HTMLButtonElement>(null);
    const cameraRef = useRef<HTMLInputElement>(null);
    const photosRef = useRef<HTMLInputElement>(null);
    const filesRef = useRef<HTMLInputElement>(null);

    const pick = (input: HTMLInputElement | null) => {
        setOpen(false);
        input?.click();
    };

    const take = (e: React.ChangeEvent<HTMLInputElement>) => {
        // Copied before `value` is cleared: a FileList is a live view.
        const list = Array.from(e.target.files ?? []);
        e.target.value = '';
        if (list.length) onFiles(list);
    };

    return (
        <>
            <IconButton
                ref={buttonRef}
                size="lg"
                variant="quiet"
                // Dressed as the field beside it (same edge and fill as the
                // textarea in AssistantDrawer), so the row reads as one
                // composer rather than a grey block next to a white box. The
                // radius is every control's, like the field's and Send's. Switched
                // off it keeps that fill under the pointer (`!` over `quiet`'s own).
                className="border border-slate-200 dark:border-slate-600 bg-field disabled:can-hover:hover:!bg-field"
                label={full ? t("At most {{count}} files per message", { count: ATTACH_MAX_FILES }) : t("Attach a photo or file")}
                icon={<Plus className="w-5 h-5" aria-hidden="true" />}
                disabled={disabled || full}
                aria-haspopup="menu"
                aria-expanded={open}
                onClick={() => setOpen(o => !o)}
                onKeyDown={menuTriggerKeys(() => setOpen(true))}
            />
            <MenuPopover open={open} onClose={() => setOpen(false)} anchorRef={buttonRef} label={t("Attach a photo or file")}>
                {mouse ? (
                    <MenuItem icon={<Paperclip className="w-4 h-4" />} onSelect={() => pick(filesRef.current)}>{t("Add photos or files")}</MenuItem>
                ) : (
                    <>
                        <MenuItem icon={<Camera className="w-4 h-4" />} onSelect={() => pick(cameraRef.current)}>{t("Take a photo")}</MenuItem>
                        <MenuItem icon={<Images className="w-4 h-4" />} onSelect={() => pick(photosRef.current)}>{t("Photo library")}</MenuItem>
                        <MenuItem icon={<Paperclip className="w-4 h-4" />} onSelect={() => pick(filesRef.current)}>{t("Files")}</MenuItem>
                    </>
                )}
                <MenuItem icon={<PenLine className="w-4 h-4" />} onSelect={() => { setOpen(false); setDrawing(true); }}>{t("Draw")}</MenuItem>
                <div className="mt-1 border-t border-slate-200 dark:border-slate-600 px-3 pt-2 pb-1.5 max-w-[17rem] space-y-1 text-xs leading-5 text-slate-500 dark:text-slate-300">
                    <p>{t("Up to {{count}} files, {{size}} MB each: photos, PDF, Word, Excel, PowerPoint, text.", { count: ATTACH_MAX_FILES, size: num(ATTACH_MAX_BYTES / 1024 / 1024) })}</p>
                    {mouse && <p>{t("Or drop files on the chat, or paste with {{keys}}.", { keys: modShortcut('V') })}</p>}
                </div>
            </MenuPopover>
            {/* Three inputs, because each is a different question to the phone:
                `capture` goes straight to the camera, `image/*` without it opens
                the photo library (with the camera offered beside it), and the
                file input opens Files. */}
            <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={take} />
            <input ref={photosRef} type="file" accept="image/*" multiple className="sr-only" tabIndex={-1} aria-hidden="true" onChange={take} />
            <input ref={filesRef} type="file" accept={FILE_ACCEPT} multiple className="sr-only" tabIndex={-1} aria-hidden="true" onChange={take} />
            {/* Focus is placed BEFORE the board closes: the board was opened
                from a menu row that is gone by then, so it has nowhere of its
                own to hand focus back to. The "+" takes it, or the message
                field when the caller moves it there. */}
            <DrawingBoard
                open={drawing}
                onClose={() => {
                    buttonRef.current?.focus({ preventScroll: true });
                    setDrawing(false);
                }}
                onDone={file => {
                    onFiles([file]);
                    buttonRef.current?.focus({ preventScroll: true });
                    onDrawn?.();
                    setDrawing(false);
                }}
                draftKey="assistant"
                doneLabel={t("Add to message")}
            />
        </>
    );
}
