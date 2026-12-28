/**
 * What a course being made asks when the goal leaves open which parts of the
 * files it means: the parts with the app's own choice ticked. The run waits for
 * the answer for a while (server/routes/createProject.js `askParts`), so closing
 * this only puts it off, and what was ticked stays ticked.
 */
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Modal from '../Modal';
import { Button } from '../ui/Button';
import { useStore } from '../../store';
import { failureText } from '../../utils/failureText';
import { uiLocale } from '../../utils/locale';
import PartsList, { startOpen } from './PartsList';
import { splitUnsure } from './unsureParts';
import { answerParts } from './creationRuns';
import type { PartsQuestion as Question } from '../../types';

/** The time of day the run goes on without an answer. */
export const untilTime = (q: Question) => new Intl.DateTimeFormat(uiLocale(), { hour: 'numeric', minute: '2-digit' }).format(q.until);

export default function PartsQuestion({ runKey, question, isOpen, onClose }: { runKey: string; question: Question; isOpen: boolean; onClose: () => void }) {
    const { t } = useTranslation();
    const addToast = useStore(s => s.addToast);
    const [picked, setPicked] = useState(() => new Set(question.picked));
    const { rest, unsure, within } = useMemo(() => splitUnsure(question.files), [question.files]);
    const [open, setOpen] = useState(() => startOpen(rest, question.picked));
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
        <Modal isOpen={isOpen} onClose={onClose} title={t("Which parts should it teach?")} maxWidth="max-w-md" className="h-[min(44rem,90dvh)]"
            footer={<Button variant="primary" busy={busy} disabled={busy || !picked.size} onClick={() => { void answer(); }}>{t("Teach these parts")}</Button>}>
            <div className="space-y-4">
                <p className="text-body text-secondary">{t("Your goal does not say which parts you need. The app ticked its best guess, and goes on with that guess at {{time}} if you do not answer.", { time: untilTime(question) })}</p>
                {unsure.length > 0 && <PartsList files={[{ documentId: 0, title: '', parts: unsure, rows: true }]} heading={t("The app is not sure about these")}
                    picked={picked} setPicked={setPicked} open={open} setOpen={setOpen} disabled={busy} note={part => within.get(part)} />}
                <PartsList files={rest} picked={picked} setPicked={setPicked} open={open} setOpen={setOpen} disabled={busy} />
            </div>
        </Modal>
    );
}
