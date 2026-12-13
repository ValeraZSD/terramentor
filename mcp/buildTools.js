// The build tools: the agent builds a topic's practice instruments, and the
// app runs, draws, checks and saves them (server/agentBuilds.js, through
// /api/agent/build/*). The agent's model writes each instrument's code and
// manifest; nothing it sends runs here or in the agent's host: the app runs
// it in its sandbox and answers with what came out. build_start's answer is
// the brief (the guide, the contract, the topic) and the token every other
// tool takes. tools/agent-build-gates.mjs drives them over the wire.

import * as z from 'zod';
import { AppError, AppTimeout } from './app.js';

/** Under the 60 s many MCP hosts allow a tool call; the app answers "still running" at 40 s. */
const CALL_TIMEOUT_MS = 55_000;

const LOOKS = { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const WRITES = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

const token = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/).describe('The token build_start gave.');
const name = z.string().min(1).max(60).describe('The draft\'s name, as you gave it in build_write.');
const at = {
    knobs: z.record(z.string(), z.any()).optional().describe('Knob values to use; drawn by their weights when left out.'),
    seed: z.number().int().optional().describe('A seed; drawn when left out.'),
};

const asResult = (r, isError = false) => ({
    content: [
        { type: 'text', text: String(r?.text ?? '') },
        ...(Array.isArray(r?.images) ? r.images.map((i) => ({ type: 'image', data: i.base64, mimeType: i.mime })) : []),
    ],
    ...(r?.pending || r?.ended ? { structuredContent: { pending: !!r.pending, ended: !!r.ended } } : {}),
    ...(isError ? { isError: true } : {}),
});

async function guarded(body) {
    try {
        return await body();
    } catch (err) {
        if (err instanceof AppTimeout) return asResult({ text: `${err.message} Call the same tool again to wait for its result.` }, true);
        if (err instanceof AppError) return asResult({ text: err.message }, true);
        return asResult({ text: `The Terramentor MCP server failed: ${String(err?.message || err).slice(0, 300)}` }, true);
    }
}

export function registerBuildTools(server, appFor) {
    const tool = (tool, args) => appFor().post('/api/agent/build/call', { token: args.token, tool, args: { ...args, token: undefined } }, { timeoutMs: CALL_TIMEOUT_MS });

    server.registerTool('build_start', {
        title: 'Build practice for a topic',
        description: 'Open a build of practice instruments (small programs that make practice questions) for one topic of the learner\'s '
            + 'course. You write them; Terramentor runs them in its sandbox and judges them with its own checks, and only it saves them. '
            + 'The answer is the brief: the guide, the contract an instrument keeps, the topic, and the token every other build_ tool takes.',
        inputSchema: z.object({
            topic: z.union([z.string().min(1).max(200), z.number().int().positive()]).describe('The topic\'s nodeId (from project_state or find_in_library), or its title.'),
            model: z.string().min(1).max(100).describe('Your own model id (claude-opus-5-5, gpt-5.2, ...). Each instrument names it, marked as self-reported, and the checks that ask models run on another family.'),
        }),
        annotations: WRITES,
    }, ({ topic, model }) => guarded(async () => asResult(await appFor().post('/api/agent/build/start', { topic, model }))));

    server.registerTool('build_write', {
        title: 'Write a draft instrument',
        description: 'Write a draft instrument in the open build: a new one, or a whole new text of one you wrote. Nothing runs yet; '
            + 'build_run, build_render and build_check try it.',
        inputSchema: z.object({
            token,
            name: z.string().min(1).max(60).describe('A short name for this instrument: letters, digits, dashes and underscores.'),
            kind: z.enum(['item', 'session']).describe('"item" makes questions with keys; "session" makes briefs graded against a rubric.'),
            manifest: z.union([z.record(z.string(), z.any()), z.string()]).describe('The manifest, as the contract in the brief says.'),
            code: z.string().max(200_000).describe('The module\'s JavaScript.'),
            instrument: z.string().max(80).optional().describe('To write a new version of an instrument saved in this course, its id from build_list.'),
        }),
        annotations: WRITES,
    }, (args) => guarded(async () => asResult(await tool('write', args))));

    server.registerTool('build_edit', {
        title: 'Edit a draft',
        description: 'Replace one exact piece of a draft\'s code or manifest (the manifest as its JSON text from build_read). The text to '
            + 'replace must occur once.',
        inputSchema: z.object({
            token, name,
            part: z.enum(['code', 'manifest']),
            find: z.string().min(1).describe('The exact text to replace.'),
            replace: z.string().describe('The new text.'),
        }),
        annotations: WRITES,
    }, (args) => guarded(async () => asResult(await tool('edit', args))));

    server.registerTool('build_run', {
        title: 'Run a draft',
        description: 'Make up to 5 items or briefs from a draft in Terramentor\'s sandbox and see them as JSON, with any contract findings '
            + 'and what the code logged.',
        inputSchema: z.object({ token, name, ...at, count: z.number().int().min(1).max(5).optional() }),
        annotations: LOOKS,
    }, (args) => guarded(async () => asResult(await tool('run', args))));

    server.registerTool('build_render', {
        title: 'Draw a draft\'s item',
        description: 'Draw one item of a draft as the learner sees it, in the light and the dark theme. The two pictures come back as images: '
            + 'look at them.',
        inputSchema: z.object({ token, name, ...at }),
        annotations: LOOKS,
    }, (args) => guarded(async () => asResult(await tool('render', args))));

    server.registerTool('build_check', {
        title: 'Run checks 1-4 on a draft',
        description: 'Run checks 1-4 on a draft: the contract, its behaviour over many seeds, its proof rule against blind guessers, its '
            + 'pictures in both themes. They cost nothing; run them as often as you like.',
        inputSchema: z.object({ token, name }),
        annotations: LOOKS,
    }, (args) => guarded(async () => asResult(await tool('check', args))));

    server.registerTool('build_submit', {
        title: 'Submit a draft to all the checks',
        description: 'Run all six checks on a draft and save it in the course with its report. Checks 5 and 6 ask models on Terramentor\'s '
            + 'own connection; with none connected the submit stops after checks 1-4 and says what it needs. Three counted submits per '
            + 'instrument. A long run answers "still running": call it again to wait.',
        inputSchema: z.object({ token, name }),
        annotations: { ...WRITES, openWorldHint: true },
    }, (args) => guarded(async () => asResult(await tool('submit', args))));

    server.registerTool('build_list', {
        title: 'The build\'s instruments',
        description: 'The instruments saved in this course and this build\'s drafts, each with its latest result.',
        inputSchema: z.object({ token }),
        annotations: LOOKS,
    }, (args) => guarded(async () => asResult(await tool('list', args))));

    server.registerTool('build_read', {
        title: 'Read a draft, an instrument or the topic',
        description: 'Read a draft (by name) or a saved instrument (by its id from build_list): its manifest, code and latest report. '
            + 'With neither, the topic again: its place in the course, its material and its lessons.',
        inputSchema: z.object({
            token,
            name: z.string().max(60).optional().describe('A draft\'s name.'),
            instrument: z.string().max(80).optional().describe('A saved instrument\'s id.'),
        }),
        annotations: LOOKS,
    }, (args) => guarded(async () => asResult(await tool('read', args))));

    server.registerTool('build_finish', {
        title: 'Finish the build',
        description: 'End the build with a short summary of what you built and what did not pass. Its drafts are saved; what passed all '
            + 'six checks is listed as passed.',
        inputSchema: z.object({ token, summary: z.string().max(4000) }),
        annotations: WRITES,
    }, ({ token: t, summary }) => guarded(async () => asResult(await appFor().post('/api/agent/build/finish', { token: t, summary }))));
}
