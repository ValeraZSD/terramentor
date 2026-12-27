// /api/export/:projectId and /api/import: the plain JSON course file.
import db from '../database.js';
import { isSupportedLanguage } from '../language.js';
import { logActivity } from '../activityLog.js';
import { scheduleNodeSync } from '../nodeEmbeddings.js';
import { learnersSearchWords, scheduleSearchWords, setSearchWords } from '../searchWords.js';
import { projectTeaches, setProjectTeaches } from '../nodeRole.js';
import { ImportError, dropBlankCards, normalizeImportProject, normalizeImportTree } from '../curriculumSchema.js';
import {
    applyImportedCardDial, childrenLookup, claimUuid, exportedFlashcards, exportedQuestions, exportedResourceRows,
    IMPORT_QUESTION_DEPS, insertImportedTree, newPerDaySetting, provenanceModel,
} from '../courseFiles.js';
import { nextProjectPosition } from './projectRows.js';
import { routeTable } from './routeTable.js';
import { errorBody, keyed } from '../clientError.js';
import { recordInstalledBase } from '../courseUpdate.js';
import { exportedPhotos } from '../topicPhotos.js';

const app = routeTable('importExport');

app.get('/api/export/:projectId', (req, res) => {
    const { includeNotes, includeResources, includeProgress } = req.query;
    const project = db.prepare('SELECT * FROM live_projects projects WHERE id = ?').get(req.params.projectId);
    if (!project) return res.status(404).json(keyed('Course not found'));
    const allNodes = db.prepare('SELECT * FROM live_nodes nodes WHERE project_id = ? ORDER BY position').all(req.params.projectId);
    const childrenOf = childrenLookup(allNodes);
    const buildExportTree = (parentId) => {
        return childrenOf(parentId)
            .map(n => {
                const node = {
                    title: n.title,
                    uuid: n.uuid || undefined,
                    description: n.description || undefined,
                    notes: includeNotes === 'true' && n.notes ? n.notes : undefined,
                    status: includeProgress === 'true' ? n.status : undefined,
                    completed_at: includeProgress === 'true' && n.status === 'completed' && n.completed_at ? n.completed_at : undefined,
                    is_note: n.is_note ? true : undefined,
                    // Not exported for topics; a deck's stage must not
                    // re-import as teachable.
                    role: n.role && n.role !== 'topic' ? n.role : undefined,
                    // The model that wrote the title and Overview
                    // (courseFiles.js).
                    generated_by: provenanceModel(n.generated_by) || undefined,
                    questions: exportedQuestions(n.id),
                    flashcards: exportedFlashcards(n.id),
                    // Examples and credit; the photos themselves travel only in a bundle.
                    photos: exportedPhotos(n.id),
                };
                if (includeResources === 'true') {
                    const resources = exportedResourceRows(n.id);
                    if (resources.length > 0) {
                        node.resources = resources.map(r => {
                            const resource = { title: r.title };
                            if (r.uuid) resource.uuid = r.uuid;
                            if (r.url) resource.url = r.url;
                            if (r.type && r.type !== 'link') resource.type = r.type;
                            if (includeProgress === 'true' && r.completed) resource.completed = true;
                            return resource;
                        });
                    }
                }
                const children = buildExportTree(n.id);
                if (children.length > 0) node.children = children;
                Object.keys(node).forEach(key => { if (node[key] === undefined) delete node[key]; });
                return node;
            });
    };
    // No top-level `version`: no reader would consult it.
    res.json({
        exported_at: new Date().toISOString(),
        // uuid and content_language travel with the curriculum: the language so
        // an importer's lessons are not authored in a model's guess from titles;
        // the uuid so "is this the course I already have?" is answerable;
        // `version` is the author's edition.
        project: {
            name: project.name,
            uuid: project.uuid || undefined,
            version: project.version || undefined,
            description: project.description || undefined,
            color: project.color,
            icon: project.icon,
            content_language: project.content_language || undefined,
            // The taught language, if different; without it a copy would translate it
            // away.
            learning_language: project.learning_language || undefined,
            // Learner's search words ('' = none); a model's are not exported.
            search_words: learnersSearchWords(project),
            // The author's new-cards dial, as the bundle carries it.
            new_per_day: newPerDaySetting(project.id),
            // The effective switch, so a copy teaches exactly when this one
            // does.
            teaches: projectTeaches(project.id),
        },
        nodes: buildExportTree(null)
    });
});

app.post('/api/import', (req, res) => {
    let normalized;
    try {
        const header = normalizeImportProject(req.body?.project, { isSupportedLanguage });
        const tree = normalizeImportTree(req.body?.nodes, { ...IMPORT_QUESTION_DEPS, learningLanguage: header.project.learning_language });
        const warnings = [...header.warnings, ...tree.warnings];
        normalized = {
            project: header.project, nodes: tree.nodes, questionCount: tree.questionCount,
            cardCount: tree.cardCount - dropBlankCards(tree.nodes, null, warnings).length, warnings,
        };
    } catch (err) {
        if (err instanceof ImportError) return res.status(400).json(errorBody(err, 400));
        throw err;
    }

    const { project, nodes, questionCount, warnings } = normalized;
    let { cardCount } = normalized;
    // Plain JSON carries no media bytes, only names; warn up front rather than
    // silently import a listening course as text cards.
    let namedMedia = 0;
    const countMedia = (list) => list.forEach(n => {
        for (const c of n.flashcards) if (c.media) namedMedia += (c.media.front?.length || 0) + (c.media.back?.length || 0);
        countMedia(n.children);
    });
    countMedia(nodes);
    if (namedMedia) warnings.push(`${namedMedia} card media file(s) were named but a plain JSON file carries no media — import the course as a .studyvault bundle to bring them.`);

    // Importing always creates a NEW project; merging an edition into a
    // progressed curriculum is a different feature. A same-uuid twin is reported
    // so the second copy is not silent.
    const twin = project.uuid ? db.prepare('SELECT id, name, version FROM live_projects projects WHERE uuid = ?').get(project.uuid) : null;
    if (twin) {
        const editions = project.version && twin.version && project.version !== twin.version
            ? ` (you have ${twin.version}, this file is ${project.version})`
            : '';
        warnings.push(`You already have this course as "${twin.name}"${editions} — it was imported as a separate copy.`);
    }

    const transaction = db.transaction(() => {
        // `creation_finished` 1: "Continue creating" must not plan around an
        // imported outline (creationState.js).
        const projectResult = db.prepare(`
            INSERT INTO projects (name, description, color, icon, position, content_language, learning_language, version, uuid, creation_finished)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
        `).run(project.name, project.description, project.color, project.icon, nextProjectPosition(),
            project.content_language, project.learning_language, project.version, claimUuid('projects', project.uuid));
        const newProjectId = projectResult.lastInsertRowid;
        const { withoutPicture } = insertImportedTree(newProjectId, nodes);
        if (withoutPicture) {
            cardCount -= withoutPicture;
            warnings.push(`${withoutPicture} card(s) that ask for a covered part of a picture were left out: a plain JSON file carries no pictures. Import the full course file to bring them.`);
        }
        if (project.search_words !== undefined) setSearchWords(newProjectId, project.search_words);
        applyImportedCardDial(newProjectId, project, cardCount);
        if (typeof project.teaches === 'boolean') setProjectTeaches(newProjectId, project.teaches);
        // What the file installed, so a newer edition can update this copy.
        recordInstalledBase(newProjectId, { exportedAt: req.body?.exported_at });
        return newProjectId;
    });

    try {
        const newProjectId = transaction();
        const newProject = db.prepare('SELECT * FROM live_projects projects WHERE id = ?').get(newProjectId);
        console.log(`Successfully imported project "${newProject.name}" with id ${newProjectId}${questionCount ? ` (${questionCount} question(s))` : ''}${cardCount ? ` (${cardCount} card(s))` : ''}${warnings.length ? ` (${warnings.length} warning(s))` : ''}`);
        scheduleNodeSync();   // map the imported curriculum into the topic space
        scheduleSearchWords();
        // Counts only, never the thing counted: `activity-log-gates.mjs` scans
        // every call site below for the vocabulary a learner's own words would
        // arrive in, and it is right to — this log is meant to be handable to a
        // stranger.
        logActivity({
            area: 'project',
            event: 'project.imported',
            projectId: newProjectId,
            level: warnings.length ? 'warn' : 'info',
            detail: `curriculum · ${questionCount} graded item(s) · ${cardCount} card(s) · ${warnings.length} warning(s)`,
        });
        res.json({ ...newProject, questionCount, cardCount, warnings });
    } catch (err) {
        console.error('Import error:', err);
        // The tree was validated above, so this failure is the server's.
        res.status(500).json(errorBody(err));
    }
});

export const routes = app.takeRoutes();
