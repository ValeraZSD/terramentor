import { useEffect, useId, useRef, useState } from 'react';
import { UserRound, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { create } from 'zustand';
import { api } from '../../api';
import { useStore } from '../../store';
import { isAIUsable } from '../../utils/aiStatus';
import { noteAboutYou, useAboutYou } from '../../utils/aboutYou';
import { Button, IconButton } from '../ui/Button';
import { Field, TextArea } from '../ui/Field';

const ASK_KEY = 'about_you_ask';
const PROFILE_MAX = 3000;     // Settings' own cap on the learner profile
const LATE_MS = 3000;         // a card later than this would push down a lesson being read

// The words typed and the save under way, outside the card: Today goes away when
// its reader opens Settings or a look-back, and the card that comes back picks
// both up, so it holds still for a save its predecessor started.
const useDraft = create<{ text: string; saving: boolean; saves: number }>(() => ({ text: '', saving: false, saves: 0 }));
const write = (text: string) => useDraft.setState({ text });
const setSaving = (saving: boolean) => useDraft.setState({ saving });

/** Are these words whole lines of the text already? Compared as the server
 *  compares a remembered line (server/rememberLine.js): no edge spaces, any case. */
const holds = (text: string, words: string) => {
    const lines = (s: string) => `\n${s.split('\n').map(l => l.trim().toLowerCase()).join('\n')}\n`;
    return lines(text).includes(lines(words));
};

/**
 * About you, asked on Today once a first lesson has been read.
 *
 * It was three fields in the welcome, before the learner had seen a lesson, so
 * nobody could say what they were for. Here it is one line that opens in place
 * to one field, and "Not now" puts it away for good on this library (Settings →
 * Learning keeps the same text).
 *
 * Shown only where all of it holds: this library came through the welcome with
 * the question still open (`about_you_ask`), nothing is written yet (or words
 * typed here still wait to be saved), a lesson has been read, and a model
 * answers, since the text is for the model alone. All of it is read once, as
 * Today opens; answers that take longer than three seconds together leave the
 * card for the next visit, so it never arrives long into a lesson.
 */
export default function AboutYouCard() {
    const { t } = useTranslation();
    const addToast = useStore(s => s.addToast);
    const [show, setShow] = useState(false);
    const { text, saving, saves } = useDraft();
    const [open, setOpen] = useState(text.trim() !== '');
    const [savesBefore] = useState(saves);
    const id = useId();
    const sectionRef = useRef<HTMLElement>(null);
    const fieldRef = useRef<HTMLTextAreaElement>(null);
    const saveRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        let live = true;
        const opened = performance.now();
        (async () => {
            const s = await api.getSettings();
            if (s[ASK_KEY] !== 'true' || !s.first_lesson_read_at) return;
            if (String(s.user_profile ?? '').trim() && !useDraft.getState().text.trim()) return;
            const status = await api.getAIStatus();
            if (live && isAIUsable(status) && performance.now() - opened < LATE_MS) setShow(true);
        })().catch(() => { /* asked again next visit */ });
        return () => { live = false; };
    }, []);

    // Written meanwhile in Settings or from a chat ("Remember this?"): nothing
    // left to ask. A draft already open here stays; Save adds to what is there.
    const filled = useAboutYou(s => s.filled);
    useEffect(() => { if (filled && !open) setShow(false); }, [filled, open]);

    // Down to Save, not only to the field: it would otherwise open under the
    // task dock, which floats over the foot of the page.
    useEffect(() => {
        if (!open) return;
        fieldRef.current?.focus({ preventScroll: true });
        saveRef.current?.scrollIntoView?.({ block: 'nearest' });
    }, [open]);

    // Undo closes its toast, so the button pressed is gone: focus goes to the
    // card it brought back, where the reader saw it go from.
    const focusOnReturn = useRef(false);
    useEffect(() => {
        if (!show || !focusOnReturn.current) return;
        focusOnReturn.current = false;
        (fieldRef.current ?? sectionRef.current)?.focus({ preventScroll: true });
    }, [show]);

    // Saved, by this card or by the one that stood here before it.
    if (!show || saves !== savesBefore) return null;

    const undo = async () => {
        try { await api.setSetting(ASK_KEY, 'true'); } catch {
            addToast('error', t("Couldn't undo that"));
            return;
        }
        focusOnReturn.current = true;
        setShow(true);
    };
    const dismiss = async () => {
        setShow(false);
        try { await api.setSetting(ASK_KEY, 'false'); } catch {
            focusOnReturn.current = true;
            setShow(true);
            addToast('error', t("Could not save"));
            return;
        }
        addToast('info', t("You can write it any time in Settings → Learning."), undefined, { label: t("Undo"), run: undo });
    };

    const save = async () => {
        const mine = text.trim();
        if (!mine) return;
        setSaving(true);
        try {
            // Another tab or a chat may have written it since Today opened.
            const before = String((await api.getSettings()).user_profile ?? '').trim();
            // The same words saved there already (this draft, typed again in
            // Settings) are not added twice.
            const next = !before ? mine : holds(before, mine) ? before : `${before}\n${mine}`;
            // Never cut and never reported saved: the words stay in the field,
            // and are still there after the trip to Settings the message asks for.
            if (next !== before && next.length > PROFILE_MAX) {
                addToast('error', t("About you is full. Remove a line in Settings, Learning, then add this one."));
                setSaving(false);
                return;
            }
            if (next !== before) await api.setSetting('user_profile', next);
            noteAboutYou(next);
        } catch (e) {
            addToast('error', t("Failed to save learner profile"), e instanceof Error ? e.message : undefined);
            setSaving(false);
            return;
        }
        useDraft.setState(s => ({ text: '', saving: false, saves: s.saves + 1 }));
        addToast('success', t("Saved"), t("The AI tutor will use it from your next message."));
        // Filled, the card would not show anyway; the row only closes the question.
        await api.setSetting(ASK_KEY, 'false').catch(() => { /* harmless */ });
    };

    return (
        <section
            ref={sectionRef}
            aria-labelledby={`${id}-title`}
            tabIndex={-1}
            className="outline-none rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-4 sm:px-5 py-3"
        >
            <div className="flex items-center gap-3">
                <span className="p-1.5 rounded-lg bg-accent/10 shrink-0">
                    <UserRound className="w-4 h-4 text-accent-fg" aria-hidden="true" />
                </span>
                <div className="flex-1 min-w-0">
                    <h2 id={`${id}-title`} className="text-sm font-semibold text-slate-900 dark:text-white">{t("About you")}</h2>
                    <p id={`${id}-why`} className="text-sm text-slate-600 dark:text-slate-300">
                        {t("A few lines let new lessons start at your level.")}
                    </p>
                </div>
                {!open && (
                    <Button size="sm" variant="neutral" onClick={() => setOpen(true)} aria-describedby={`${id}-title`}>
                        {t("Add")}
                    </Button>
                )}
                <IconButton size="sm" onClick={() => void dismiss()} disabled={saving} label={t("Not now")} icon={<X className="w-4 h-4" aria-hidden="true" />} />
            </div>
            {open && (
                <div className="mt-3 space-y-3">
                    <Field label={t("What do you do, and what do you already know?")}>
                        {field => (
                            <TextArea
                                id={field}
                                ref={fieldRef}
                                rows={4}
                                maxLength={PROFILE_MAX}
                                value={text}
                                readOnly={saving}
                                onChange={e => write(e.target.value)}
                                aria-describedby={`${id}-note`}
                                placeholder={t("e.g. second-year nursing student; comfortable with algebra, rusty on statistics")}
                            />
                        )}
                    </Field>
                    <div
                        ref={saveRef}
                        className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3"
                        style={{ scrollMarginBottom: 'calc(2rem + var(--task-dock-h, 0px))' }}
                    >
                        <p id={`${id}-note`} className="flex-1 basis-56 text-xs text-slate-600 dark:text-slate-400">
                            {t("Sent to the AI model with your lesson, question and chat requests. Change or delete it in Settings → Learning.")}
                        </p>
                        <Button variant="primary" className="ms-auto" onClick={() => void save()} busy={saving} disabled={!text.trim()}>{t("Save")}</Button>
                    </div>
                </div>
            )}
        </section>
    );
}
