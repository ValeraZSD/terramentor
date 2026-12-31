import { useTranslation } from 'react-i18next';
import { useStore } from '../../store';
import { TodayTopic } from '../../types';
import Modal from '../Modal';
import { ListRow } from '../ui/List';

/** What the phone's reminder counts: the topics the plan has for today, under their courses, then the cards to review. A row opens its topic to study, or the review. */
export default function TodayTopicsModal({ topics, reviews, onClose }: { topics: TodayTopic[]; reviews: number; onClose: () => void }) {
    const { t } = useTranslation();
    const studyNode = useStore(s => s.studyNode);
    const setView = useStore(s => s.setView);
    const courses = new Map<number, TodayTopic[]>();
    for (const topic of topics) courses.set(topic.projectId, [...(courses.get(topic.projectId) ?? []), topic]);

    return (
        <Modal isOpen onClose={onClose} title={t("{{count}} topics for today", { count: topics.length })} maxWidth="max-w-lg">
            {[...courses].map(([projectId, list]) => (
                <section key={projectId} className="mb-section last:mb-0">
                    <h3 className="mb-1 text-help font-semibold text-secondary"><bdi>{list[0].project}</bdi></h3>
                    {/* Rows on the dialog itself, not a card in it: their own padding stands on the body's, so the words keep one edge with the title. */}
                    <ul className="-mx-gutter divide-y divide-hairline">
                        {list.map(topic => (
                            <li key={topic.nodeId}>
                                <ListRow
                                    data-row="today-topic"
                                    label={<bdi>{topic.title}</bdi>}
                                    onOpen={() => { studyNode(projectId, topic.nodeId); onClose(); }}
                                />
                            </li>
                        ))}
                    </ul>
                </section>
            ))}
            {reviews > 0 && (
                <div className="-mx-gutter">
                    <ListRow
                        data-row="today-reviews"
                        label={t("{{count}} cards to review", { count: reviews })}
                        onOpen={() => { setView('review'); onClose(); }}
                    />
                </div>
            )}
        </Modal>
    );
}
