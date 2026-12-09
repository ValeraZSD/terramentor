import { useTranslation } from 'react-i18next';
import { useStore } from '../store';
import { api } from '../api';
import type { EmptiedRow, TreeNode } from '../types';
import { isLeafNode } from '../utils/tree';
import { failureText } from '../utils/failureText';

/**
 * Ask, then delete one row of the Outline: a topic, a section or a note,
 * named as what it is. The last topic of a phase or section takes it along:
 * the server says which row would go, so the question names it before the
 * press. One question for every row that deletes (the topic list, a phase
 * card's rows).
 */
export function useDeleteRow() {
    const { t } = useTranslation();
    const showConfirm = useStore(s => s.showConfirm);
    const deleteNode = useStore(s => s.deleteNode);
    const addToast = useStore(s => s.addToast);
    return async (node: TreeNode) => {
        // Unanswered, the question could not say what goes: nothing is asked,
        // and nothing deleted.
        let removes: EmptiedRow | null;
        try {
            removes = (await api.deleteEffect(node.id)).removes;
        } catch (e) {
            addToast('error', t("Failed to delete \"{{title}}\"", { title: node.title }), failureText(e, '') || undefined);
            return;
        }
        // When a phase or section goes too, the title names both rows: the
        // body alone was easy to skim past.
        const names = { title: node.title, container: removes?.title ?? '' };
        const confirmed = await showConfirm({
            title: !removes
                ? (node.is_note ? t("Delete note") : isLeafNode(node) ? t("Delete topic") : t("Delete section"))
                : removes.parent_id == null
                    ? t("Delete \"{{title}}\" and the phase \"{{container}}\"?", names)
                    : t("Delete \"{{title}}\" and the section \"{{container}}\"?", names),
            message: !removes
                ? t("Delete \"{{title}}\"? You can bring it back from Recently deleted in Settings.", names)
                : t("\"{{container}}\" holds nothing else. You can bring both back from Recently deleted in Settings.", names),
            confirmLabel: t("Delete"),
            variant: 'danger',
        });
        if (confirmed) await deleteNode(node.id);
    };
}
