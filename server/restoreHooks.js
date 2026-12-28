// server/restoreHooks.js — what this app does after an ordinary edit, for a
// text put back from "Kept on this computer" (server/syncRestore.js, which
// takes no database import): the same as PUT /api/nodes/:id, /api/projects/:id,
// /api/resources/:id and the card editor, so a restored text is an edit like
// any other to the course updates, the search and the reports.
import { writeCard } from './cardWrite.js';
import { markLearnerEdit } from './courseUpdate.js';
import { scheduleNodeSync } from './nodeEmbeddings.js';
import { courseRenamed } from './searchWords.js';
import { nestRefusal } from './topicWork.js';

const KIND = { projects: 'project', nodes: 'node', resources: 'resource' };

export const restoreHooks = {
    /** Whether a topic may go under this row, by the rule of the outline's own moves. */
    mayHold: (parentId, isNote) => !nestRefusal(parentId, isNote),

    /** A refusal throws, which takes the whole restore back. */
    writeCard(id, text) {
        const { status, json } = writeCard(id, text);
        if (status !== 200) throw new Error(`card ${id}: ${json?.error ?? status}`);
    },

    written({ table, id, uuid, fields }) {
        // A topic's notes are the learner's alone: no course update writes them.
        if (KIND[table]) markLearnerEdit(KIND[table], uuid, fields.filter(f => f !== 'notes'));
        if (table === 'projects') courseRenamed(id);
        if (table === 'nodes') scheduleNodeSync();
    },
};
