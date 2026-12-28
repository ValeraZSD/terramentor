/**
 * What a course being made asks when the goal leaves open which parts of the
 * files it means: the parts with the app's own choice ticked. The run waits for
 * the answer for a while (server/routes/createProject.js `askParts`), so closing
 * this only puts it off, and what was ticked stays ticked.
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import Modal from '../Modal';
import { Button } from '../ui/Button';
import { useStore } from '../../store';
import { failureText } from '../../utils/failureText';
import { uiLocale } from '../../utils/locale';
import PartsList, { PartRow, startOpen, ticked } from './PartsList';
import { answerParts } from './creationRuns';
import type { PartsQuestion as Question } from '../../types';

/** The time of day the run goes on without an answer. */
export const untilTime = (q: Question) => new Intl.DateTimeFormat(uiLocale(), { hour: 'numeric', minute: '2-digit' }).format(q.until);

export default function PartsQuestion({ runKey, question, isOpen, onClose }: { runKey: string; question: Question; isOpen: boolean; onClose: () => void }) {
    const { t } = useTranslation();
    const addToast = useStore(s => s.addToast);
    const [picked, setPicked] = useState(() => new Set(question.picked));
    const [open, setOpen] = useState(() => startOpen(question));
    const [busy, setBusy] = useState(false);
    const unsure = question.files.flatMap(f => f.parts.filter(p => p.unsure));
    const answer = async () => {
        setBusy(true);
        try {
            await answerParts(runKey, question.id, [...picked]);
        } catch (e) {
            addToast('error', t("Couldn't send your choice"), failureText(e, '') || undefined);
            setBusy(false);
        }
    };
    return (
        <Modal isOpen={isOpen} onClose={onClose} title={t("Which parts should it teach?")} maxWidth="max-w-md" className="h-[min(44rem,90dvh)]"
            footer={<Button variant="primary" busy={busy} disabled={busy || !picked.size} onClick={() => { void answer(); }}>{t("Teach these parts")}</Button>}>
            <div className="space-y-4">
                <p className="text-body text-secondary">{t("Your goal does not settle which parts you need, so the app ticked its own choice. Without an answer by {{time}}, it goes on with that choice.", { time: untilTime(question) })}</p>
                {unsure.length > 0 && (
                    <section>
                        <h3 className="text-body font-medium text-primary">{t("The app is not sure about these")}</h3>
                        {unsure.map((part, i) => (
                            <PartRow key={i} part={part} picked={picked} disabled={busy} onTick={(units, on) => setPicked(prev => ticked(prev, units, on))} />
                        ))}
                    </section>
                )}
                <PartsList files={question.files} picked={picked} setPicked={setPicked} open={open} setOpen={setOpen} disabled={busy} />
            </div>
        </Modal>
    );
}
