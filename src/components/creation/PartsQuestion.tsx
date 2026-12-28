/**
 * What a course being made asks when the goal leaves open which parts of the
 * files it means: the parts with the app's own choice ticked. The run waits for
 * the answer for a while (server/routes/createProject.js `askParts`), so closing
 * this only puts it off.
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import Modal from '../Modal';
import { Button } from '../ui/Button';
import { useStore } from '../../store';
import { failureText } from '../../utils/failureText';
import { uiLocale } from '../../utils/locale';
import PartsList, { startOpen } from './PartsList';
import { answerParts } from './creationRuns';
import type { PartsQuestion as Question } from '../../types';

/** The time of day the run goes on without an answer. */
export const untilTime = (q: Question) => new Intl.DateTimeFormat(uiLocale(), { hour: '2-digit', minute: '2-digit' }).format(q.until);

export default function PartsQuestion({ runKey, question, onClose }: { runKey: string; question: Question; onClose: () => void }) {
    const { t } = useTranslation();
    const addToast = useStore(s => s.addToast);
    const [picked, setPicked] = useState(() => new Set(question.picked));
    const [open, setOpen] = useState(() => startOpen(question));
    const [busy, setBusy] = useState(false);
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
        <Modal isOpen onClose={onClose} title={t("Which parts should it teach?")} maxWidth="max-w-md" className="h-[36rem]"
            footer={<Button variant="primary" busy={busy} disabled={busy || !picked.size} onClick={() => { void answer(); }}>{t("Teach these parts")}</Button>}>
            <div className="space-y-4">
                <p className="text-body text-secondary">{t("Your goal leaves some parts open. The app would teach the ticked ones, and goes on with them if there is no answer by {{time}}.", { time: untilTime(question) })}</p>
                <PartsList files={question.files} picked={picked} setPicked={setPicked} open={open} setOpen={setOpen} disabled={busy}
                    note={part => (part.unsure ? t("The app is not sure about this one") : undefined)} />
            </div>
        </Modal>
    );
}
