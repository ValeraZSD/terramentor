/**
 * What a course being made asks when the goal leaves open which parts of the
 * files it means: the parts with the app's own choice ticked. The run waits for
 * the answer for a while (server/routes/createProject.js `askParts`), so closing
 * this only puts it off, and what was ticked stays ticked and is sent when the
 * wait ends.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Modal from '../Modal';
import { Button } from '../ui/Button';
import { useStore } from '../../store';
import { failureText } from '../../utils/failureText';
import { uiLocale } from '../../utils/locale';
import PartsList, { samePicked, startOpen } from './PartsList';
import { splitUnsure } from './unsureParts';
import { answerParts } from './creationRuns';
import type { PartsQuestion as Question } from '../../types';

/** How long before the wait ends the changed ticks are sent. */
const SEND_EARLY_MS = 3000;

/** The time of day the run goes on without an answer. */
export const untilTime = (q: Question) => new Intl.DateTimeFormat(uiLocale(), { hour: 'numeric', minute: '2-digit' }).format(q.until);

export default function PartsQuestion({ runKey, question, isOpen, onClose }: { runKey: string; question: Question; isOpen: boolean; onClose: () => void }) {
    const { t } = useTranslation();
    const addToast = useStore(s => s.addToast);
    const [picked, setPicked] = useState(() => new Set(question.picked));
    const { rest, unsure, within } = useMemo(() => {
        const split = splitUnsure(question.files);
        return {
            ...split,
            unsure: split.unsure.length ? [{ documentId: 0, title: '', parts: split.unsure, rows: true }] : [],
            rest: split.rest.map(f => (f.rows ? { ...f, title: t("The rest of {{name}}", { name: f.title }) } : f)),
        };
    }, [question.files, t]);
    const [open, setOpen] = useState(() => startOpen([...unsure, ...rest], question.picked));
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
    const last = useRef(answer);
    last.current = answer;
    useEffect(() => {
        const left = question.until - SEND_EARLY_MS - Date.now();
        if (busy || !picked.size || samePicked(picked, question.picked) || left <= 0) return;
        const timer = setTimeout(() => { void last.current(); }, left);
        return () => clearTimeout(timer);
    }, [busy, picked, question]);
    return (
        <Modal isOpen={isOpen} onClose={onClose} title={t("Which parts should it teach?")} maxWidth="max-w-md" className="h-[min(44rem,90dvh)]"
            footer={<Button variant="primary" busy={busy} disabled={busy || !picked.size} onClick={() => { void answer(); }}>{t("Teach these parts")}</Button>}>
            <div className="space-y-4">
                <p className="text-body text-secondary">{t("Your goal does not say which parts you need, so the app ticked its best guess. At {{time}} it goes on with the parts ticked here.", { time: untilTime(question) })}</p>
                <PartsList files={unsure} heading={t("The app is not sure about these")}
                    picked={picked} setPicked={setPicked} open={open} setOpen={setOpen} disabled={busy} note={part => within.get(part)} />
                <PartsList files={rest} picked={picked} setPicked={setPicked} open={open} setOpen={setOpen} disabled={busy} />
            </div>
        </Modal>
    );
}
