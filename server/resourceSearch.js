// Finding study resources for one topic, shared by project creation and the per-topic Find.
import { planSectionQueries, searchAndCurateResources } from './agentic.js';
import { sanitizeResourceType } from './curriculumSchema.js';

// `projectGoal`: what the learner wants from the course (creationStages.js learnerGoal).
// `queries`: this topic's row of a section plan (planSectionQueries), or null
// to plan its own. `answered` is filled with the model that picked the links.
async function findResourcesForSubElement(
    projectName, categoryTitle, elementTitle,
    subElementTitle, subElementDescription,
    signal, projectGoal, lang = null, queries = null, answered = undefined
) {
    try {
        const results = await searchAndCurateResources(
            projectName, projectGoal || '',
            categoryTitle, elementTitle,
            subElementTitle, subElementDescription || '',
            signal, lang, queries, answered
        );
        return results.map(r => ({
            title: r.title || 'Resource',
            url: r.url || '',
            type: sanitizeResourceType(r.type),
        }));
    } catch (e) {
        console.log('[Resources] findResourcesForSubElement failed:', e.message);
        return [];
    }
}

export { findResourcesForSubElement, planSectionQueries };
