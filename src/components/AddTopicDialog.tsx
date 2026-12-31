import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from '../store';
import { flashAdded } from '../utils/dropFlash';
import Modal from './Modal';
import { Button } from './ui/Button';
import { Field, TextInput } from './ui/Field';

/** "Add topic" from a row's or a card's menu: one press adds one topic, and a refused one keeps its name. */
export default function AddTopicDialog({ isOpen, onClose, parentId }: { isOpen: boolean; onClose: () => void; parentId: number }) {
    const { t } = useTranslation();
    const createNode = useStore(s => s.createNode);
    const openForNow = useStore(s => s.openForNow);
    const [title, setTitle] = useState('');
    const [adding, setAdding] = useState(false);
    // A ref beside the state: two Enters before a re-render must still add one topic.
    const busy = useRef(false);

    const add = async () => {
        if (!title.trim() || busy.current) return;
        busy.current = true;
        setAdding(true);
        const created = await createNode({ title, parent_id: parentId });
        busy.current = false;
        setAdding(false);
        if (!created) {
            // Under a studied topic the question about a phase takes over, with the name; this dialog behind it would add the topic twice.
            if (useStore.getState().wrapAsk) { onClose(); setTitle(''); }
            // Refused: the dialog stays open with what was typed (the toast says why).
            return;
        }
        // Shows where the new row went, for this visit: no choice to keep.
        openForNow(parentId, created.id);
        onClose();
        setTitle('');
        flashAdded(created.id);
    };

    return (
        <Modal isOpen={isOpen} onClose={onClose} title={t("Add topic")} footer={<>
            <Button variant="quiet" onClick={onClose}>{t("Cancel")}</Button>
            <Button variant="primary" onClick={add} busy={adding} disabled={!title.trim()}>{t("Add")}</Button>
        </>}>
            <Field label={t("Topic name")}>
                {(id) => (
                    <TextInput
                        id={id}
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        placeholder={t("e.g., Fractions")}
                        autoFocus
                        // Enter that ends an input method's composition confirms the text, it does not add the topic.
                        onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) void add(); }}
                    />
                )}
            </Field>
        </Modal>
    );
}
