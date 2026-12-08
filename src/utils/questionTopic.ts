import type { QuizQuestion } from '../types';

/**
 * The topic a question is about. A review question drawn from another,
 * fading topic (`isGhost`, the Remember loop) is about that topic, not the
 * one whose quiz it was asked in: help with a miss explains it from the
 * lesson and material of `ghostNodeId`.
 */
export function questionTopic(
    question: Pick<QuizQuestion, 'isGhost' | 'ghostNodeId' | 'ghostNodeTitle'>,
    sitting: { nodeId: number; nodeTitle?: string },
): { nodeId: number; nodeTitle?: string } {
    if (question.isGhost && Number.isInteger(question.ghostNodeId)) {
        return { nodeId: question.ghostNodeId as number, nodeTitle: question.ghostNodeTitle || sitting.nodeTitle };
    }
    return sitting;
}
