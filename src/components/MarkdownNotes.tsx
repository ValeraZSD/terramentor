import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { useTapGuard } from '../hooks/useTapGuard';
import { MOD_KEY, usePhysicalKeyboard, usePointerVerb } from '../utils/platform';
import Markdown from './Markdown';
import { Button } from './ui/Button';
import ReadAloudButton from './ui/ReadAloudButton';
import ReadingLine from './ui/ReadingLine';
import { useStore } from '../store';
import {
    X, Check, PenLine, FileText, RotateCcw,
    Lock, Globe, type LucideIcon
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { countWords } from '../utils/wordCount';
import { isSaveShortcut } from '../utils/escapeKey';
import { holdReload } from '../utils/freshness';
import { explainRegion } from '../utils/lessonSelection';
import { kindInSentence } from '../utils/inSentence';

/** `false`, or a throw, means the text was NOT written; anything else is a save. */
type SaveResult = boolean | void;

interface MarkdownNotesProps {
    value: string;
    onChange: (value: string) => void;
    /** The editor stays open with the draft until this answers, and says
     *  "Saved" only when it answered with something other than `false`. */
    onSave: (value: string) => SaveResult | Promise<SaveResult>;
    placeholder?: string;
    /** Field name shown in the header ("Notes", "Overview", "Material"…).
     *  Already translated by the caller — this component never authors it. */
    label: string;
    /** Header icon; defaults to the notes page icon. */
    icon?: LucideIcon;
    /** Public/private marker so the learner knows what leaves the device on export. */
    badge?: 'private' | 'public';
    /** The node this text belongs to — context for a ```drill and for a repair. */
    nodeId?: number;
    /** Which field this is (`overview`, `material`, `notes`), for a feedback report. */
    surface?: string;
    /** The topic's title: with `nodeId`, text selected in the preview offers
     *  Explain (`SelectionExplain`), told it is this topic's own text. */
    explainTitle?: string;
    /** To be read only, for the computer cannot be reached: the editor does not open, and says so. */
    locked?: boolean;
}

type ViewMode = 'preview' | 'edit';

/** Drafts whose editor was left and that were not written, by field and topic, each with the text it was typed over: that field opens on them again. */
const leftDrafts = new Map<string, { text: string; over: string }>();

export default function MarkdownNotes({ value, onChange, onSave, placeholder, label, icon: Icon = FileText, badge, nodeId, surface, explainTitle, locked = false }: MarkdownNotesProps) {
    const { t: tr, i18n } = useTranslation();
    // Lower case inside a sentence is English's rule only: German writes the
    // noun capitalised ("Notizen bearbeiten"), as kindInSentence does for visuals.
    const lowerLabel = kindInSentence(label, i18n?.resolvedLanguage ?? i18n?.language);
    const BadgeChip = badge && (
        <span
            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded font-normal normal-case tracking-normal text-3xs ${badge === 'private'
                ? 'bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300'
                : 'bg-accent/10 text-accent-fg'
                }`}
            title={badge === 'private' ? tr("Private — never exported unless you opt in; the assistant reads it when you ask about this topic") : tr("Shared — included when you export or publish this course")}
        >
            {badge === 'private' ? <Lock className="w-2.5 h-2.5" /> : <Globe className="w-2.5 h-2.5" />}
            {badge === 'private' ? tr("Private") : tr("Shared")}
        </span>
    );
    const draftKey = nodeId == null ? '' : `${surface ?? label}:${nodeId}`;
    const [left] = useState(() => leftDrafts.get(draftKey));
    const [mode, setMode] = useState<ViewMode>(left === undefined ? 'preview' : 'edit');
    const [localValue, setLocalValue] = useState(left?.text ?? value);
    // The stored text the draft was typed over.
    const over = useRef(left?.over ?? value);
    const [justSaved, setJustSaved] = useState(false);
    const [isDirty, setIsDirty] = useState(left !== undefined);
    const [saving, setSaving] = useState(false);
    const [saveFailed, setSaveFailed] = useState(left !== undefined);
    // Refs beside the state: two presses inside one frame both read the
    // pre-render `saving`, so the lock itself cannot be state.
    const savingRef = useRef(false);
    const askingRef = useRef(false);
    // Bumped when the editor is handed another topic: a write still in flight
    // for the old one must not say "Saved" over the new one.
    const saveSeq = useRef(0);
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const readRef = useRef<HTMLDivElement>(null);
    const showConfirm = useStore(s => s.showConfirm);
    const hasKeyboard = usePhysicalKeyboard();
    const pointerVerb = usePointerVerb();
    // The handler takes metaKey OR ctrlKey; only the label was platform-bound.
    const saveCombo = `${MOD_KEY}+Enter`;

    // Take the text handed in when it changes (another topic, the same one
    // read again). A draft typed for this topic stays: the text read again is
    // what it was written over, and Save or Cancel decides between them.
    const isDirtyRef = useRef(false);
    isDirtyRef.current = isDirty;
    const syncedFor = useRef(nodeId);
    useEffect(() => {
        if (isDirtyRef.current && syncedFor.current === nodeId) return;
        syncedFor.current = nodeId;
        over.current = value;
        setLocalValue(value);
        setIsDirty(false);
    }, [value, nodeId]);

    // Another topic in the same editor: whatever was open belonged to the last one.
    const openedFor = useRef(nodeId);
    useEffect(() => {
        if (openedFor.current === nodeId) return;
        openedFor.current = nodeId;
        saveSeq.current += 1;
        savingRef.current = false;
        setSaving(false);
        setSaveFailed(false);
        setJustSaved(false);
        setMode('preview');
    }, [nodeId]);

    // Fade out "Saved" badge
    useEffect(() => {
        if (justSaved) {
            const timer = setTimeout(() => setJustSaved(false), 2200);
            return () => clearTimeout(timer);
        }
    }, [justSaved]);

    // Auto-resize textarea
    const adjustHeight = useCallback(() => {
        const ta = textareaRef.current;
        if (!ta) return;
        ta.style.height = 'auto';
        ta.style.height = Math.max(200, ta.scrollHeight) + 'px';
    }, []);

    useEffect(() => {
        if (mode === 'edit') adjustHeight();
    }, [mode, localValue, adjustHeight]);

    const enterEdit = useCallback(() => {
        if (locked) return;
        over.current = value;
        setLocalValue(value);
        setIsDirty(false);
        setSaveFailed(false);
        setMode('edit');
        requestAnimationFrame(() => textareaRef.current?.focus());
    }, [value, locked]);

    // The editor closes only once the write has ANSWERED. Closing, clearing the
    // dirty flag and saying "Saved" the moment Save is pressed would show
    // "Saved" beside "Failed to save changes" for a write the store refused,
    // with the unsaved text sitting in the preview looking kept.
    const doSave = useCallback(async () => {
        if (savingRef.current) return;
        if (!isDirty && localValue === value) {
            setSaveFailed(false);
            setMode('preview');
            return;
        }
        const seq = saveSeq.current;
        savingRef.current = true;
        setSaving(true);
        setSaveFailed(false);
        let ok: boolean;
        try {
            ok = (await onSave(localValue)) !== false;
        } catch {
            ok = false;
        }
        if (gone.current && !ok && draftKey) leftDrafts.set(draftKey, { text: localValue, over: over.current });
        if (seq !== saveSeq.current || gone.current) return;
        savingRef.current = false;
        setSaving(false);
        if (!ok) {
            setSaveFailed(true);
            return;
        }
        setIsDirty(false);
        setJustSaved(true);
        setMode('preview');
    }, [localValue, value, isDirty, onSave, draftKey]);

    // The editor left with a draft in it (another topic opened, Back, another
    // view): the draft is saved, as every other field of the panel is. A write
    // refused then is not lost either; the field opens on it next time. So does
    // a draft whose stored text was changed since by something else: written
    // unasked, it would undo that. An app update waits for it.
    useEffect(() => (isDirty ? holdReload('notes-draft') : undefined), [isDirty]);
    const gone = useRef(false);
    const atHand = useRef({ text: '', stored: '', dirty: false, save: onSave, key: '' });
    atHand.current = { text: localValue, stored: value, dirty: isDirty, save: onSave, key: draftKey };
    useEffect(() => {
        gone.current = false;
        leftDrafts.delete(atHand.current.key);
        return () => {
            gone.current = true;
            const { text, stored, dirty, save, key } = atHand.current;
            if (!dirty || savingRef.current) return;
            const keep = () => { if (key) leftDrafts.set(key, { text, over: over.current }); };
            if (key && stored !== over.current) { keep(); return; }
            void Promise.resolve().then(() => save(text)).catch(() => false).then(ok => { if (ok === false) keep(); });
        };
    }, []);

    // Leaving an edit that changed something asks first: Escape is the obvious
    // way out of the box and must not throw the text away without a word.
    const doCancel = useCallback(async () => {
        if (savingRef.current || askingRef.current) return;
        if (localValue !== value) {
            askingRef.current = true;
            const discard = await showConfirm({
                title: tr("Discard your changes?"),
                message: tr("What you typed in {{lowerLabel}} since the last save will be lost.", { lowerLabel }),
                confirmLabel: tr("Discard"),
                cancelLabel: tr("Keep editing"),
                variant: 'warning',
            });
            askingRef.current = false;
            if (!discard) return;
        }
        setLocalValue(value);
        setIsDirty(false);
        setSaveFailed(false);
        setMode('preview');
    }, [localValue, value, showConfirm, tr, lowerLabel]);

    // A native listener so the propagation stop happens before anything on the
    // document hears the key (a dialog this editor sits in closes on Escape).
    // Tab is deliberately NOT here: it moves focus, as in any text field, so a
    // keyboard has a way out of the box.
    const keysRef = useRef({ save: doSave, cancel: doCancel });
    keysRef.current = { save: doSave, cancel: doCancel };
    useEffect(() => {
        const textarea = textareaRef.current;
        if (!textarea || mode !== 'edit') return;

        const handleNativeKeydown = (e: KeyboardEvent) => {
            // A key pressed while an input method is composing (Japanese,
            // Chinese, Korean) belongs to the IME: Escape there drops the
            // half-typed word, not the edit, and it still stops here so a
            // dialog around the editor does not close on it.
            if (e.isComposing || e.keyCode === 229) {
                if (e.key === 'Escape') e.stopPropagation();
                return;
            }
            if (e.key === 'Escape') {
                e.stopPropagation();        // stop bubble to document
                void keysRef.current.cancel();
            }
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.stopPropagation();
                e.preventDefault();
                void keysRef.current.save();
            }
            // Ctrl/⌘+S saves as Ctrl+Enter does: this box saves on leaving the
            // topic, not on losing the caret, so the app-wide Ctrl+S (App.tsx)
            // alone would save nothing here. Once per press, not on key repeat.
            if (isSaveShortcut(e)) {
                e.preventDefault();
                if (!e.repeat) void keysRef.current.save();
            }
        };

        textarea.addEventListener('keydown', handleNativeKeydown);
        return () => textarea.removeEventListener('keydown', handleNativeKeydown);
    }, [mode]);

    const handleChange = useCallback((e: React.ChangeEvent<HTMLTextAreaElement>) => {
        const next = e.target.value;
        setLocalValue(next);
        setIsDirty(next !== value);
    }, [value]);

    const wordCount = useMemo(() => countWords(localValue), [localValue]);

    const hasContent = localValue.trim().length > 0;

    // The preview is click-to-edit, which means the END of a text-selection drag
    // inside it is also a click — so highlighting a formula out of an Overview
    // swapped the rendered markdown for a raw textarea and threw the selection
    // away. `useTapGuard` is the shared rule: a click only counts as a tap if it
    // was pressed and released in roughly the same place with nothing selected.
    // (The keyboard path is unaffected — Enter/Space still enter edit directly.)
    // A press that begins with words selected in the preview lets them go
    // (and closes Explain's panel), not opens the editor.
    const previewTap = useTapGuard(enterEdit, false, true);

    /**
     * A visual inside this field was fixed with AI — write the corrected spec
     * back into the field itself, once. Without this the Overview (which IS
     * AI-authored) would keep its broken spec and ask the model again on every
     * load.
     *
     * Only in preview mode: while the textarea is open the learner owns the
     * text, and a background repair must never edit under their cursor.
     */
    const handleRepaired = useCallback((originalCode: string, repairedCode: string) => {
        if (mode !== 'preview' || !localValue.includes(originalCode)) return;
        const next = localValue.split(originalCode).join(repairedCode);
        setLocalValue(next);
        if (locked) return;
        onChange(next);
        // Best effort: a repair that did not stick is simply asked for again.
        Promise.resolve().then(() => onSave(next)).catch(() => { });
    }, [mode, localValue, onChange, onSave, locked]);
    const lockedText = tr("You can edit this once your computer can be reached.");

    // PREVIEW MODE

    if (mode === 'preview') {
        return (
            <div className="group/notes relative">
                <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-semibold text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                        <Icon className="w-3 h-3" />
                        {label}
                        {BadgeChip}
                        {hasContent && (
                            <span className="font-normal normal-case tracking-normal text-slate-500 dark:text-slate-400">
                                · {tr("{{count}} words", { count: wordCount })}
                            </span>
                        )}
                    </span>
                    <div className="flex items-center gap-1.5">
                        {justSaved && (
                            <span className="flex items-center gap-1 text-2xs text-emerald-500 animate-fade-in">
                                <Check className="w-3 h-3" />
                                {tr("Saved")}
                            </span>
                        )}
                        {hasContent && <ReadAloudButton target={readRef} />}
                        <Button
                            size="sm"
                            variant="quiet"
                            onClick={enterEdit}
                            disabled={locked}
                            title={locked ? lockedText : tr("Edit {{lowerLabel}}", { lowerLabel })}
                            icon={<PenLine className="w-4 h-4" aria-hidden="true" />}
                        >
                            {tr("Edit")}
                        </Button>
                    </div>
                </div>

                {/* An editable field is RECESSED into the panel it sits on, in
                    both themes: slate-50 on the white panel, slate-900/40 on the
                    slate-800 one. The panel's own colour is no recess at all
                    (`bg-white` on white; 60% of slate-800 over slate-800
                    composites to exactly slate-800): one flat sheet in dark
                    mode, only the borders saying where a field begins. */}
                {/* A tap on the text edits it, for the pointer only: as a
                    button it read the whole text as one name and held the
                    links and visuals inside it. The header's Edit button is
                    the keyboard's and the screen reader's way in. */}
                <div
                    {...previewTap}
                    className={`relative rounded-xl border transition-all duration-200 overflow-hidden ${locked ? '' : 'cursor-text'} ${hasContent
                        ? `border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/40 ${locked ? '' : 'hover:border-accent/40 dark:hover:border-accent hover:shadow-sm'}`
                        : `border-dashed border-slate-300 dark:border-slate-600 bg-slate-50/60 dark:bg-slate-900/25 ${locked ? '' : 'hover:border-accent'}`
                        }`}
                >
                    {hasContent ? (
                        <>
                            <div className="p-4 max-h-[22.5rem] overflow-y-auto overscroll-contain custom-scrollbar select-text">
                                <ReadingLine>
                                <div ref={readRef} className="prose prose-sm dark:prose-invert max-w-none prose-p:my-2 prose-headings:my-3 prose-ul:my-2 prose-ol:my-2 prose-li:my-0.5 prose-pre:my-2"
                                    {...(explainTitle != null ? { ...explainRegion(nodeId, explainTitle, 'text'), 'data-explainable': '' } : {})}>
                                    <Markdown
                                        content={localValue}
                                        nodeId={nodeId}
                                        surface={surface}
                                        autoBuild={false}
                                        onRepaired={handleRepaired}
                                    />
                                </div>
                                </ReadingLine>
                            </div>
                            {/* The edit hint is a STRIP UNDER the content, not a
                                floating pill over it. As an overlay it sat at 0.75
                                opacity on top of the last line of prose — two
                                layers of text through each other, so neither the
                                hint nor the sentence it covered was readable, and
                                on a touchscreen (no hover to dismiss it) that was
                                its permanent state. Outside the scroll box it can
                                never collide with what it is describing. */}
                            <div className="flex items-center justify-center gap-1 px-3 py-1.5 border-t border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-900/60 text-2xs font-medium text-slate-500 dark:text-slate-400 select-none">
                                {!locked && <PenLine className="w-3 h-3" aria-hidden="true" />}
                                {locked ? lockedText : tr("{{pointerVerb}} to edit", { pointerVerb })}
                            </div>
                        </>
                    ) : (
                        <div className="p-8 flex flex-col items-center gap-2 text-slate-500 dark:text-slate-400">
                            <PenLine className="w-8 h-8 opacity-40" />
                            <p className="text-sm font-medium">{locked ? lockedText : placeholder || tr("{{pointerVerb}} to add notes", { pointerVerb })}</p>
                            {!locked && <p className="text-xs">{tr("Supports Markdown")}{hasKeyboard && <span> · <kbd className="px-1 py-0.5 bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200 rounded text-3xs">{saveCombo}</kbd> {tr("to save")}</span>}</p>}
                        </div>
                    )}
                </div>
            </div>
        );
    }

    // EDIT MODE

    return (
        <div className="relative border-2 border-accent/40 dark:border-accent rounded-xl overflow-hidden bg-white dark:bg-slate-800">
            {/* Toolbar */}
            <div className="flex items-center justify-between px-3 py-2 bg-accent/10 border-b border-accent/30">
                <div className="flex items-center gap-2">
                    <PenLine className="w-3.5 h-3.5 text-accent-fg" />
                    <span className="text-xs font-medium text-accent-fg">{tr("Editing {{lowerLabel}}", { lowerLabel })}</span>
                    <span className="text-xs text-slate-500 dark:text-slate-400">· {tr("{{count}} words", { count: wordCount })}</span>
                </div>
                <div className="flex items-center gap-2">
                    <Button
                        size="sm"
                        variant="neutral"
                        onClick={() => void doCancel()}
                        disabled={saving}
                        icon={<X className="w-3.5 h-3.5" aria-hidden="true" />}
                        title={hasKeyboard ? tr("Cancel editing (Esc)") : tr("Cancel editing")}
                    >
                        {tr("Cancel")}
                    </Button>
                    <Button
                        size="sm"
                        variant="primary"
                        onClick={() => void doSave()}
                        busy={saving}
                        icon={<Check className="w-3.5 h-3.5" aria-hidden="true" />}
                        title={hasKeyboard ? tr("Save notes ({{saveCombo}})", { saveCombo }) : tr("Save notes")}
                    >
                        {tr("Save")}
                    </Button>
                </div>
            </div>

            {/* Beside the text it is about, and it stays until the next try:
                the store's toast carries the reason and fades, this carries
                the way back. */}
            {saveFailed && (
                <div role="alert" className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20 text-sm text-amber-800 dark:text-amber-200">
                    <span>{tr("Not saved. Your text is still here.")}</span>
                    <Button
                        size="sm"
                        variant="neutral"
                        onClick={() => void doSave()}
                        busy={saving}
                        icon={<RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />}
                    >
                        {tr("Retry")}
                    </Button>
                </div>
            )}

            {/* Textarea — read-only while a write is in flight, so what is saved
                is what is on screen. */}
            <textarea
                ref={textareaRef}
                value={localValue}
                onChange={handleChange}
                readOnly={saving}
                aria-busy={saving || undefined}
                placeholder={placeholder || tr("Write your {{lowerLabel}} here…", { lowerLabel })}
                rows={8}
                className="w-full px-4 py-3 bg-transparent text-sm text-slate-800 dark:text-slate-200 placeholder:text-slate-400 dark:placeholder:text-slate-500 resize-none focus:outline-none min-h-[12.5rem]"
                autoFocus
            />

            {hasKeyboard && (
                <div className="px-3 py-1.5 bg-slate-50 dark:bg-slate-900/50 border-t border-slate-200 dark:border-slate-700 text-xs text-slate-500 dark:text-slate-400">
                    <kbd className="px-1.5 py-0.5 bg-white dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded text-3xs font-mono">Esc</kbd> {tr("cancel ·")}{' '}<kbd className="px-1.5 py-0.5 bg-white dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded text-3xs font-mono">{saveCombo}</kbd> {tr("save")}
                </div>
            )}
        </div>
    );
}