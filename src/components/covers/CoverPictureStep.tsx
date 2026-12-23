import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { Camera, ImagePlus, Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '../ui/Button';
import { cx } from '../ui/vocabulary';
import { modShortcut, usePhysicalKeyboard } from '../../utils/platform';
import { prepareImage } from '../../utils/attachImage';
import { MAX_PICTURE_BYTES, type NewPicture } from '../../utils/covers';

const ACCEPT = 'image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif,.heic,.heif';

/** The file made ready to send, with its size as the browser draws it; null when it cannot draw it. */
async function readPicture(file: File): Promise<NewPicture | null> {
    const ready = await prepareImage(file);
    if (!ready) return null;
    const src = URL.createObjectURL(ready.blob);
    const img = new Image();
    img.src = src;
    try {
        await img.decode();
        if (!img.naturalWidth || !img.naturalHeight) throw new Error('no size');
        return { src, blob: ready.blob, name: ready.name, w: img.naturalWidth, h: img.naturalHeight };
    } catch {
        URL.revokeObjectURL(src);
        return null;
    }
}

/**
 * The first step of making cards from a picture: which picture. With a mouse,
 * one place that takes a press, a drop or a paste; with a finger, the camera
 * and the photo library as two buttons, because one `capture` input takes the
 * library away and one without it hides the camera on Android.
 */
export default function CoverPictureStep({ onPicture }: { onPicture: (p: NewPicture) => void }) {
    const { t } = useTranslation();
    const mouse = usePhysicalKeyboard();
    const [over, setOver] = useState(false);
    const [reading, setReading] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const files = useRef<HTMLInputElement>(null);
    const camera = useRef<HTMLInputElement>(null);
    const busy = useRef(false);
    const gone = useRef(false);
    useEffect(() => { gone.current = false; return () => { gone.current = true; }; }, []);

    const take = async (file: File | undefined) => {
        if (!file || busy.current) return;
        busy.current = true;
        setReading(true);
        setProblem(null);
        try {
            const ready = await readPicture(file);
            if (gone.current) { if (ready) URL.revokeObjectURL(ready.src); return; }
            if (!ready) setProblem(t("This file could not be opened as a picture. Try a JPEG or PNG."));
            else if (ready.blob.size > MAX_PICTURE_BYTES) {
                URL.revokeObjectURL(ready.src);
                setProblem(t("A file is larger than {{mb}} MB.", { mb: MAX_PICTURE_BYTES / 1024 / 1024 }));
            } else onPicture(ready);
        } finally {
            busy.current = false;
            if (!gone.current) setReading(false);
        }
    };
    const latest = useRef(take);
    latest.current = take;

    useEffect(() => {
        const onPaste = (e: ClipboardEvent) => {
            const file = [...(e.clipboardData?.files ?? [])].find(f => f.type.startsWith('image/'));
            if (!file) return;
            e.preventDefault();
            void latest.current(file);
        };
        document.addEventListener('paste', onPaste);
        return () => document.removeEventListener('paste', onPaste);
    }, []);

    const picked = (e: ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        void take(file);
    };

    return (
        <div
            className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4 sm:p-6"
            onDragOver={e => { e.preventDefault(); setOver(true); }}
            onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); }}
            onDrop={e => { e.preventDefault(); setOver(false); void take(e.dataTransfer.files[0]); }}
        >
            <div className={cx('flex flex-1 flex-col items-center justify-center gap-4 rounded-xl px-4 py-8 text-center transition-colors', mouse && 'border-2 border-dashed', mouse && (over ? 'border-accent bg-accent/5' : 'border-control'))}>
                <div className="max-w-md space-y-1">
                    {mouse && <p className="text-heading text-strong">{t("Drop a picture here")}</p>}
                    <p className="text-body text-secondary">
                        {t("A diagram, a map or a photo with labels. You cover its parts, and each one becomes a card that asks what is under it.")}
                    </p>
                </div>
                {reading ? (
                    <p role="status" className="flex min-h-11 items-center gap-2 text-body text-secondary">
                        <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />{t("Opening the picture…")}
                    </p>
                ) : (
                    <div className="flex min-h-11 flex-wrap items-center justify-center gap-2">
                        {!mouse && <Button size="lg" onClick={() => camera.current?.click()} icon={<Camera className="h-5 w-5" />}>{t("Take a photo")}</Button>}
                        <Button size="lg" variant="primary" onClick={() => files.current?.click()} icon={<ImagePlus className="h-5 w-5" />}>{t("Choose a picture")}</Button>
                    </div>
                )}
                {problem && <p role="alert" className="max-w-md text-body text-danger">{problem}</p>}
                {mouse && !problem && <p className="text-help text-muted">{t("Or paste one with {{keys}}.", { keys: modShortcut('V') })}</p>}
            </div>
            <input ref={files} type="file" accept={ACCEPT} className="sr-only" tabIndex={-1} aria-hidden="true" onChange={picked} />
            <input ref={camera} type="file" accept="image/*" capture="environment" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={picked} />
        </div>
    );
}
