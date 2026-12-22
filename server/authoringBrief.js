// The two prompts a learner pastes into a cloud model, and the one place they live.
//
// Why two: a model's output per reply is roughly fixed while words-per-leaf falls as the tree
// grows, and titles are the cheapest thing to spend it on. One prompt for tree and material gets a
// tree and little material, the part the app teaches from. Pass one writes the tree, Overviews and
// verified links, and is FORBIDDEN to write material, because a model offered the choice takes the
// cheap half. Pass two takes one phase's leaf titles and spends a whole reply on lessons. Any phase
// can be deepened later, in any order. There is deliberately no third "small course, do both"
// prompt: every model judges its own course small.
//
// The prompt text lives in `briefs/*.md`, since the briefs are full of backticks and fenced JSON.
// They are read once at import and served from `POST /api/authoring/outline-brief` and `GET
// /api/projects/:projectId/authoring/material-brief`. `tools/import-gates.mjs` parses the same
// copy, so the importer's field tables are not duplicated.

import { readFileSync } from 'node:fs';

const read = (name) => readFileSync(new URL(`./briefs/${name}`, import.meta.url), 'utf8');

export const OUTLINE_BRIEF = read('outline.md');
export const MATERIAL_BRIEF = read('material.md');

/** Cap on how much learner-supplied text is interpolated into a brief. */
const FIELD_MAX = 600;

const clean = (value, max = FIELD_MAX) =>
    String(value == null ? '' : value).replace(/\r/g, '').trim().slice(0, max);

/**
 * Fill the BRIEF block at the end of the outline prompt.
 *
 * Every field is optional: an unanswered line is rendered as an explicit
 * "not specified" rather than dropped, because a model handed a brief with a
 * missing heading invents a plausible answer for it, while one told the learner
 * did not say asks or picks a documented default. `time` (courseTime.js) is
 * what the learner's deadline leaves; without one the brief has no line for it.
 */
export function buildOutlineBrief(fields = {}, time = null) {
    const rows = [
        ['Subject', clean(fields.subject), 'not specified — ask before writing'],
        ['Learner’s current level', clean(fields.level), 'not specified — assume no prior knowledge of the subject and say so in the project description'],
        ['Goal', clean(fields.goal), 'not specified — write a general-purpose course'],
        ['Depth', clean(fields.depth), 'a semester course'],
        ['Language', clean(fields.language), 'English'],
        ...(time ? [['Time', `needed by ${time.deadline}: ${time.days} study days from ${time.from}, room for about ${time.fit} leaf topics in the whole course. That is a limit, not a target, and it wins over the depth and over every count of phases, topics and leaves given above: teach what matters most for the goal first and leave out what there is no room for.`, '']] : []),
    ];
    const block = rows
        .map(([label, value, fallback]) => `- **${label}:** ${value || `*(${fallback})*`}`)
        .join('\n');
    // A function, not a string: a string replacement reads `$$`, `$&` and `$'`
    // as patterns.
    return OUTLINE_BRIEF.replace('{{BRIEF}}', () => block);
}

/**
 * Fill the material prompt for ONE phase.
 *
 * `leaves` are the exact titles as stored, and they are numbered in the prompt
 * only for the learner's benefit — the brief tells the model to echo the title,
 * and `matchMaterialToLeaves` strips any numbering the model adds back anyway.
 */
export function buildMaterialBrief({ project = {}, phaseTitle = '', leaves = [] } = {}) {
    const languageLine = project.content_language
        ? `The course language is **${clean(project.content_language, 20)}** — write everything in it.`
        : 'The course does not declare a language; write in the language of the titles below.';

    const context = [
        `- **Course:** ${clean(project.name) || 'untitled'}`,
        project.description ? `- **What it covers:** ${clean(project.description, 1200)}` : null,
        phaseTitle ? `- **Phase you are writing for:** ${clean(phaseTitle)}` : null,
        `- **Language:** ${languageLine}`,
    ].filter(Boolean).join('\n');

    const list = leaves.length
        ? leaves.map((title, i) => `${i + 1}. ${clean(title, 500)}`).join('\n')
        : '*(no topics were supplied — stop and say so rather than inventing any)*';

    // One pass: a second `replace` would also scan the learner text just
    // inserted.
    const fill = { CONTEXT: context, LEAVES: list };
    return MATERIAL_BRIEF.replace(/\{\{(CONTEXT|LEAVES)\}\}/g, (_, key) => fill[key]);
}
