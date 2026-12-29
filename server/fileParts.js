/**
 * The parts of a course's files as a learner ticks them: after the course is
 * made (courseParts.js) and while its plan waits for an answer
 * (routes/createProject.js). Pure: `src` is sourceMaterial.js `creationSources`.
 */
import { leaveOut, subtree } from './sourceMaterial.js';

/** @typedef {ReturnType<typeof import('./sourceMaterial.js').creationSources>} Src */

/**
 * The parts with nothing under them, and the unit each is ticked by. Parts that
 * start on one page share a unit: stored page ranges cannot tell them apart.
 * @param {Src} src @param {(n: number) => string | number} docId what a file is called outside `src`
 */
export function unitsOf(src, docId) {
    const leaves = src.sections.filter(s => subtree(src, s.id).length === 1);
    const leafIds = new Set(leaves.map(s => s.id));
    const unitOf = new Map(leaves.map(s => [s.id, s.from != null
        ? `${docId(s.doc)}:p${s.from}` : `${docId(s.doc)}:s${src.docs[s.doc - 1].sectionIds.indexOf(s.id)}`]));
    /** @type {Map<string, number[]>} */
    const units = new Map();
    for (const [id, key] of unitOf) units.set(key, [...(units.get(key) ?? []), id]);
    return { leaves, unitOf, units, docId, under: (/** @type {number} */ id) => subtree(src, id).filter(x => leafIds.has(x)) };
}

/** How many of a file's outer parts only hold all the rest (the book's own title over its chapters): no choice, so no row. */
/** @param {Src} src @param {number} doc */
export function wrappers(src, doc) {
    const depths = src.sections.filter(s => s.doc === doc).map(s => s.depth);
    let n = 0;
    while (depths.filter(d => d === n).length === 1 && depths.some(d => d > n)) n++;
    return n;
}

/** The picker's rows, file by file; `more` adds to a part's own. */
/** @template T @param {Src} src @param {ReturnType<typeof unitsOf>} of @param {(id: number) => T} more */
export function partRows(src, { under, unitOf, docId }, more) {
    return src.docs.map(doc => {
        const outer = wrappers(src, doc.n);
        return {
            documentId: docId(doc.n),
            title: doc.suggested,
            parts: src.sections.filter(s => s.doc === doc.n && s.depth >= outer).map(s => (
                { title: s.title, depth: s.depth - outer, from: s.from, to: s.to, units: [...new Set(under(s.id).map(x => /** @type {string} */ (unitOf.get(x))))], ...more(s.id) })),
        };
    });
}

/**
 * `src` with the parts in `leaves` alone, numbered again; `was` is a part's
 * number in `src`. A part around only some of them goes, and they move up.
 * @param {Src} src @param {Set<number>} leaves
 */
export function onlyParts(src, leaves) {
    const { under } = unitsOf(src, n => n);
    /** @type {Src['docs']} */
    const docs = [];
    /** @type {(Src['sections'][number] & { was: number })[]} */
    const sections = [];
    for (const doc of src.docs) {
        /** @type {{ depth: number, stays: boolean }[]} */
        const around = [];
        /** @type {number[]} */
        const sectionIds = [];
        for (const s of src.sections.filter(x => x.doc === doc.n)) {
            while (around.length && around[around.length - 1].depth >= s.depth) around.pop();
            const stays = under(s.id).every(x => leaves.has(x));
            if (stays) {
                sections.push({ ...s, id: sections.length + 1, was: s.id, doc: docs.length + 1, depth: around.filter(x => x.stays).length });
                sectionIds.push(sections.length);
            }
            around.push({ depth: s.depth, stays });
        }
        // `picked`: the text between two of them is not shown (sourceMaterial.js `shortBlock`).
        if (sectionIds.length) docs.push(/** @type {Src['docs'][number]} */ ({ ...doc, n: docs.length + 1, sectionIds, picked: true }));
    }
    return { docs, sections, byId: new Map(sections.map(s => [s.id, s])) };
}

/** What stays out of a course that teaches the `chosen` leaves, outermost parts first; `skip` is front and back matter, no part to name. */
/** @param {Src} src @param {Set<number>} chosen @param {number[]} skip @returns {number[]} */
export function partsLeft(src, chosen, skip) {
    const gone = new Set(skip.flatMap(id => subtree(src, id)));
    return leaveOut(src, [[...chosen]], unitsOf(src, n => n).leaves.map(s => s.id).filter(id => !chosen.has(id) && !gone.has(id)), skip).leftOut;
}

/**
 * The parts as a plan would teach them, put to the learner: `picked` are the units
 * it teaches, and `unsure` marks the outermost parts it could not place.
 * @param {Src} src @param {number[]} taught @param {number[]} unsure
 */
export function partsQuestion(src, taught, unsure) {
    const of = unitsOf(src, n => n);
    const doubted = new Set(unsure.flatMap(of.under));
    const marked = src.sections.filter(s => of.under(s.id).every(x => doubted.has(x))).map(s => s.id);
    const inside = new Set(marked.flatMap(id => subtree(src, id).slice(1)));
    return {
        files: partRows(src, of, id => ({ kept: /** @type {string[]} */ ([]), unsure: marked.includes(id) && !inside.has(id) })),
        picked: [...new Set(taught.flatMap(of.under).map(id => /** @type {string} */ (of.unitOf.get(id))))],
        leavesOf: (/** @type {string[]} */ units) => new Set(units.flatMap(u => of.units.get(u) ?? [])),
    };
}
