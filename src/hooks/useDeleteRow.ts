import { useTranslation } from 'react-i18next';
import { useStore } from '../store';
import { api } from '../api';
import type { TreeNode } from '../types';
import { isLeafNode } from '../utils/tree';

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
    return async (node: TreeNode) => {
        const removes = await api.deleteEffect(node.id).then(r => r.removes, () => null);
        const message = !removes
            ? t("Delete \"{{title}}\"? You can bring it back from Recently deleted in Settings.", { title: node.title })
            : removes.parent_id == null
                ? t("Delete \"{{title}}\"? The phase \"{{container}}\" holds nothing else, so it goes too. You can bring both back from Recently deleted in Settings.", { title: node.title, container: removes.title })
                : t("Delete \"{{title}}\"? The section \"{{container}}\" holds nothing else, so it goes too. You can bring both back from Recently deleted in Settings.", { title: node.title, container: removes.title });
        const confirmed = await showConfirm({
            title: node.is_note ? t("Delete note") : isLeafNode(node) ? t("Delete topic") : t("Delete section"),
            message,
            confirmLabel: t("Delete"),
            variant: 'danger',
        });
        if (confirmed) await deleteNode(node.id);
    };
}
