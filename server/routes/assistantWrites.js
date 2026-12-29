// /api/assistant/*: what the assistant prepares for the learner to press —
// cards, course and topic changes, saved links and files — with the checks
// run before any of it is offered.
import { addAssistantCard, undoAssistantCard } from '../assistantWrites.js';
import { applyAssistantEdit, currentValues, editBySource, EditError, makeAssistantWordList, saveAssistantAttachment, saveAssistantLink, undoAssistantEdit } from '../assistantEdits.js';
import { checkCards, checkLink, peekLink } from '../assistantChecks.js';
import { applyOutline, planOutline } from '../outlineEdits.js';
import { applyPressed, notePressed } from '../settingChanges.js';
import { addRememberLine, checkRememberLine, undoRememberLine } from '../rememberLine.js';
import { routeTable } from './routeTable.js';
import { apiError, errorBody, keyed } from '../clientError.js';
import { requestOrigin } from './taskStream.js';
import { isSupportedLanguage } from '../language.js';

const app = routeTable('assistantWrites');

// Add the card the learner pressed Add on (server/assistantWrites.js). Undo
// removes it only while never reviewed. The card is CHECKED first
// (assistantChecks.js, normally a stored verdict); a disputed back is not
// added, whatever the button said.
app.post('/api/assistant/cards', async (req, res) => {
    const { nodeId, front, back, extra } = req.body || {};
    // A back the learner typed is theirs to get wrong: no model checks it and
    // no model's name goes on it (a card made from selected text with no
    // model in the app, src/components/SelectionExplain.tsx).
    const byLearner = req.body?.byLearner === true;
    try {
        if (front && back && !byLearner) {
            const [check] = await checkCards([{ nodeId, front: String(front), back: String(back) }]);
            if (check?.verdict === 'disputed') return res.status(409).json({ ...keyed('Not added: {{reason}}.', { reason: String(check.reason ?? '').replace(/[.]$/, '') }), check });
        }
        res.json(addAssistantCard({ nodeId, front, back, extra, byLearner }));
    } catch (e) {
        res.status(400).json(errorBody(e, 400));
    }
});

// The checks behind the previews: a verdict per card and per link, once per
// content and kept (server/assistantChecks.js). Bounded to three cards and
// three links, like the blocks. A link is only PEEKED at here; its page is
// opened by Save, never by drawing a preview.
app.post('/api/assistant/checks', async (req, res) => {
    const cards = Array.isArray(req.body?.cards) ? req.body.cards.slice(0, 3) : [];
    const links = Array.isArray(req.body?.links) ? req.body.links.slice(0, 3) : [];
    try {
        const usable = cards.filter(c => c && Number.isInteger(Number(c.nodeId)) && String(c.front ?? '').trim() && String(c.back ?? '').trim());
        if (usable.length !== cards.length) return res.status(400).json(keyed('A card needs a topic, a front and a back.'));
        const cardVerdicts = await checkCards(usable.map(c => ({ nodeId: Number(c.nodeId), front: String(c.front), back: String(c.back) })));
        const linkVerdicts = [];
        for (const url of links) linkVerdicts.push(peekLink(String(url ?? '')));
        res.json({ cards: cardVerdicts, links: linkVerdicts });
    } catch (e) {
        res.status(500).json(errorBody(e));
    }
});

// Apply a prepared change on the learner's press, and Undo it
// (server/assistantEdits.js judges every value, compare-and-set both ways).
// Apply names the values it was shown (`expect`), so a field changed since is
// not overwritten unseen.
const sendEditError = (res, e) => {
    if (e instanceof EditError) {
        const { status, messageKey, params, ...extra } = e;
        return res.status(status).json({ ...errorBody(e, status), ...extra });
    }
    return res.status(500).json(errorBody(e));
};

app.get('/api/assistant/targets/:kind/:id', (req, res) => {
    try {
        res.json(currentValues(req.params.kind, req.params.id));
    } catch (e) {
        sendEditError(res, e);
    }
});

app.get('/api/assistant/edits', (req, res) => {
    res.json({ edit: editBySource(String(req.query.source || '')) });
});

app.post('/api/assistant/edits', (req, res) => {
    const { kind, targetId, projectId, changes, expect, source } = req.body || {};
    try {
        res.json(applyAssistantEdit({ kind, targetId, projectId, changes, expect, source }));
    } catch (e) {
        sendEditError(res, e);
    }
});

app.post('/api/assistant/edits/:id/undo', (req, res) => {
    try {
        res.json(undoAssistantEdit(req.params.id));
    } catch (e) {
        sendEditError(res, e);
    }
});

// A setting or a search link the assistant prepared (server/settingChanges.js):
// the press sends the change as it was drawn, the value it replaces included, and
// it is judged again here. 409 when that value is no longer there, with the change
// against what is there now. Undo is /api/assistant/edits/:id/undo, like the rest.
app.post('/api/assistant/settings', (req, res) => {
    try {
        res.json({ change: applyPressed(req.body) });
    } catch (e) {
        if (!(e instanceof EditError) && e?.status) return res.status(e.status).json(errorBody(e, e.status));
        sendEditError(res, e);
    }
});

// Apply was pressed on an appearance setting an answer named: the page has set it, and
// this keeps on the message what it replaced.
app.post('/api/assistant/settings/pressed', (req, res) => {
    res.json({ noted: notePressed(req.body) });
});

// A change to a course's outline (server/outlineEdits.js): the preview is the
// plan judged against the course now, with a stamp; Apply brings the stamp
// back and is refused (409, the new plan attached) when the plan differs.
// Undo goes through /api/assistant/edits/:id/undo like every other change.
app.post('/api/assistant/outline/preview', (req, res) => {
    const { projectId, ops } = req.body || {};
    try {
        res.json(planOutline(projectId, ops));
    } catch (e) {
        sendEditError(res, e);
    }
});

app.post('/api/assistant/outline', (req, res) => {
    const { projectId, ops, stamp, source } = req.body || {};
    try {
        res.json(applyOutline({ projectId, ops, stamp, source }));
    } catch (e) {
        sendEditError(res, e);
    }
});

// A word list the assistant proposed: the deck is made on the press and a task
// chooses its words and writes its cards (server/wordListDeck.js). A deck on
// any other subject (`subject`) teaches no language: only its own is judged.
app.post('/api/assistant/word-lists', (req, res) => {
    const { subject, wordLanguage: _none, ...deck } = req.body || {};
    for (const field of subject ? ['translateTo'] : ['wordLanguage', 'translateTo']) {
        if (!req.body?.[field] || !isSupportedLanguage(req.body[field])) return res.status(400).json(apiError(`${field} is not a language this app knows`));
    }
    try {
        res.json(makeAssistantWordList(subject ? deck : req.body || {}, { origin: requestOrigin(req, { surface: 'assistant' }) }));
    } catch (e) {
        sendEditError(res, e);
    }
});

// A page saved on a topic. Checked first: a page that does not exist is not
// saved, and a page that was opened is saved under its OWN title.
app.post('/api/assistant/links', async (req, res) => {
    const { projectId, nodeId, url, title, source } = req.body || {};
    try {
        const check = await checkLink(String(url ?? ''));
        if (check.verdict === 'disputed') {
            const { refusal, ...rest } = check;
            const said = refusal?.messageKey ? keyed(refusal.messageKey, refusal.params ?? undefined) : keyed('Not saved: {{reason}}.', { reason: check.reason });
            return res.status(409).json({ ...said, check: rest });
        }
        res.json({ ...saveAssistantLink({ projectId, nodeId, url, title: check.detail?.title || title, source }), check });
    } catch (e) {
        sendEditError(res, e);
    }
});

// A file from the chat saved into the library, with the description the
// assistant wrote for it (server/assistantEdits.js `saveAssistantAttachment`).
// Undo goes through /api/assistant/edits/:id/undo like every other change.
app.post('/api/assistant/attachments/:id/save', (req, res) => {
    const { projectId = null, nodeId = null, title = '', description = '', conversationId = null, source = null } = req.body || {};
    try {
        res.json(saveAssistantAttachment({ attachmentId: req.params.id, projectId, nodeId, title, description, conversationId, source }));
    } catch (e) {
        sendEditError(res, e);
    }
});

// "Remember this?" (server/rememberLine.js): one sentence for About you. The
// preview asks the check first and draws nothing unless it is `ok`; Add runs
// it again, so a sentence it refuses is never written, whatever was pressed.
app.post('/api/assistant/remember/check', async (req, res) => {
    const { conversationId, sentence } = req.body || {};
    try {
        res.json(await checkRememberLine({ conversationId, sentence }));
    } catch (e) {
        const status = e?.status || 500;
        res.status(status).json(errorBody(e, status));
    }
});

app.post('/api/assistant/remember', async (req, res) => {
    const { conversationId, sentence } = req.body || {};
    try {
        res.json(await addRememberLine({ conversationId, sentence }));
    } catch (e) {
        const status = e?.status || 500;
        res.status(status).json({ ...errorBody(e, status), ...(e?.why ? { why: e.why } : {}) });
    }
});

app.post('/api/assistant/remember/undo', (req, res) => {
    try {
        res.json(undoRememberLine({ edit: req.body?.edit }));
    } catch (e) {
        const status = e?.status || 500;
        res.status(status).json(errorBody(e, status));
    }
});

app.delete('/api/assistant/cards/:id', (req, res) => {
    try {
        res.json(undoAssistantCard(req.params.id));
    } catch (e) {
        res.status(400).json(errorBody(e, 400));
    }
});

export const routes = app.takeRoutes();
