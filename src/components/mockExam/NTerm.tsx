import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import Modal from '../Modal';
import { Button } from '../ui/Button';
import { TextInput } from '../ui/Field';
import { api } from '../../api';
import { useStore } from '../../store';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { failureText } from '../../utils/failureText';
import { MAX_N_TERM, NO_N_TERM, readNTerm, wholeNTerm } from './nTermText';
import type { ExamPaper } from './mockExamTypes';

/**
 * Whether to ask for an N-term (a Dutch central exam's published correction):
 * the course, the interface or the browser is Dutch. Nobody else meets the word.
 */
export function useDutchExams(projectId: number): boolean {
    const { i18n } = useTranslation();
    const course = useStore(s => s.projects.find(p => p.id === projectId)?.content_language);
    return [course, i18n.language, ...navigator.languages].some(code => /^nl\b/i.test(code ?? ''));
}

/** The N-term as typed, with what it is or what is wrong with it beside it. */
export function NTermField({ id, value, onChange, alone = false }: {
    id: string;
    value: string;
    onChange: (text: string) => void;
    /** The only field of a dialog already titled N-term: it shows no second label. */
    alone?: boolean;
}) {
    const { t } = useTranslation();
    const fmt = useNumberFormat();
    const bad = readNTerm(value) === undefined;
    // The site's name stands in every language's sentence: that word is the link.
    const [before, after] = wholeNTerm(t("A number set after a Dutch central exam (vmbo, havo, vwo) and added to the grade: a higher N-term gives a higher grade. Find it on examenblad.nl. Until it is published, leave this empty; it then counts as {{one}}.", { one: fmt(NO_N_TERM, { decimals: 1 }) })).split('examenblad.nl');
    return (
        <div>
            <label htmlFor={id} className={alone ? 'sr-only' : 'mb-1 block text-help font-medium text-strong'}>{t("N-term")}</label>
            {/* The slip is said beside the field, so nothing below it moves; at large text it goes under it. */}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <TextInput id={id} inputMode="decimal" autoComplete="off" value={value} onChange={e => onChange(e.target.value)}
                    className={`!w-20 shrink-0 text-center tabular-nums ${bad ? '!border-warning' : ''}`} aria-describedby={`${id}-slip ${id}-help`} aria-invalid={bad || undefined} />
                <p id={`${id}-slip`} aria-live="polite" className={`text-sm text-warning ${bad ? 'min-w-[min(100%,10rem)] flex-1' : ''}`}>
                    {bad && wholeNTerm(t("The N-term is a number from 0 to {{max}} with one decimal", { max: MAX_N_TERM }))}
                </p>
            </div>
            <p id={`${id}-help`} className="mt-1.5 text-sm text-secondary">
                {before}
                <a href="https://www.examenblad.nl" target="_blank" rel="noopener noreferrer" className="text-accent-fg hover:underline">examenblad.nl</a>
                {after}
            </p>
        </div>
    );
}

/** Add, change or take away the N-term of a paper already here. */
export function NTermDialog({ paper, onClose, onSaved }: { paper: ExamPaper; onClose: () => void; onSaved: () => void }) {
    const { t } = useTranslation();
    const fmt = useNumberFormat();
    const [text, setText] = useState(paper.nTerm == null ? '' : fmt(paper.nTerm, { decimals: 1 }));
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const value = readNTerm(text);
    const save = () => {
        if (value === undefined || busy) return;
        if (value === paper.nTerm) { onClose(); return; }
        setBusy(true);
        setError(null);
        api.setNTerm(paper.id, value)
            .then(onSaved)
            .catch(e => { setError(failureText(e, t("That was not saved. Try again."))); setBusy(false); });
    };
    return (
        <Modal
            isOpen
            onClose={() => { if (!busy) onClose(); }}
            title={t("N-term")}
            note={paper.title}
            maxWidth="max-w-md"
            footer={(
                <div className="ms-auto flex gap-2">
                    <Button onClick={onClose} disabled={busy}>{t("Cancel")}</Button>
                    <Button variant="primary" busy={busy} disabled={value === undefined} onClick={save}>{t("Save")}</Button>
                </div>
            )}
        >
            <form className="space-y-3" onSubmit={e => { e.preventDefault(); save(); }}>
                <NTermField alone id="paper-n-term" value={text} onChange={setText} />
                <p className="text-sm text-secondary">{t("Grades of earlier mocks with this paper are worked out again.")}</p>
                {error && <p role="alert" className="text-sm text-warning">{error}</p>}
            </form>
        </Modal>
    );
}
