import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import Modal from '../Modal';
import { Button } from '../ui/Button';
import { TextInput } from '../ui/Field';
import { api } from '../../api';
import { useStore } from '../../store';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { failureText } from '../../utils/failureText';
import { MAX_N_TERM, readNTerm } from './nTermText';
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
    /** The only field of a dialog already titled N-term: it takes the focus and shows no second label. */
    alone?: boolean;
}) {
    const { t } = useTranslation();
    const bad = readNTerm(value) === undefined;
    return (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <label htmlFor={id} className={alone ? 'sr-only' : 'text-sm text-normal'}>{t("N-term")}</label>
            <TextInput id={id} inputMode="decimal" autoComplete="off" autoFocus={alone} value={value} onChange={e => onChange(e.target.value)}
                className="!w-20 text-center tabular-nums" aria-describedby={`${id}-help`} aria-invalid={bad || undefined} />
            {/* Both lines keep their room, so a slip in the field moves nothing below it. */}
            <p id={`${id}-help`} aria-live="polite" className="grid min-w-[min(100%,12rem)] flex-1 items-center text-sm">
                <span className={`[grid-area:1/1] text-secondary ${bad ? 'invisible' : ''}`}>
                    {t("For a Dutch central exam (vmbo, havo, vwo): look it up on examenblad.nl. No N-term yet? Leave it empty.")}
                </span>
                <span className={`[grid-area:1/1] text-warning ${bad ? '' : 'invisible'}`}>
                    {t("The N-term is a number from 0 to {{max}} with one decimal", { max: MAX_N_TERM })}
                </span>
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
                <p className="text-sm text-secondary">{t("Mocks you already graded with this paper get their grade from it too.")}</p>
                {error && <p role="alert" className="text-sm text-warning">{error}</p>}
            </form>
        </Modal>
    );
}
