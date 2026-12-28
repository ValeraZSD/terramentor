/**
 * Updating an installed course from a newer file: what changes, decided as
 * arithmetic over three snapshots.
 *
 * - `upstream`: the course as the newer file writes it.
 * - `local`:    the course as it stands in this library.
 * - `base`: a hash per author-owned field as of install or last update, whether
 *   the learner has edited it since (set only by the routes a person edits
 *   through), and the file's `exported_at`.
 *
 * Per field, the three-way rule: file unchanged, keep local; file changed and
 * local is the base value (or was changed by the app itself), take the file's;
 * file changed AND learner edited, a conflict, which keeps the learner's version
 * unless they choose otherwise. A differing field with no base is a conflict
 * too.
 *
 * Per item: new in the file, inserted; moved, moved (the row keeps its id, so
 * mastery and review history follow); gone from the file, deleted only when
 * nothing of the learner's hangs on it, else kept and reported. A rewritten
 * question loses its ask-record; evidence stays.
 *
 * The learner's state never appears here. The plan is deterministic (re-running
 * it after applying plans nothing) and reads no database or file, so
 * `tools/course-update-gates.mjs` can assert the rules on bare objects.
 */
import { createHash } from 'node:crypto';
import { onOtherPicture, parseCovers } from './pictureCovers.js';

/** The author-owned fields of each kind of item. `parent` is the owning node's
 *  uuid (a topic's parent, a question's, card's or link's topic). */
export const ENTITY_FIELDS = Object.freeze({
    node: ['title', 'description', 'is_note', 'role', 'parent'],
    question: ['content', 'parent'],
    card: ['front', 'back', 'extra', 'extra_front', 'media', 'say', 'covers', 'parent'],
    resource: ['title', 'url', 'type', 'parent'],
});
export const PROJECT_FIELDS = Object.freeze(['name', 'description', 'content_language', 'learning_language', 'version']);
/** Kinds in the order they are matched: an item's topic must be matched first. */
export const KINDS = Object.freeze(['node', 'question', 'card', 'resource']);
/** Kinds whose order among siblings is the author's. */
const ORDERED = new Set(['node', 'resource']);

/** JSON with sorted keys and `undefined` as `null`, so equal values hash equally. */
export function canonical(value) {
    if (value === undefined || value === null) return 'null';
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
    if (typeof value === 'object') {
        return `{${Object.keys(value).sort().filter(k => value[k] !== undefined)
            .map(k => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
    }
    return JSON.stringify(value);
}

export const fieldHash = (value) => createHash('sha256').update(canonical(value)).digest('hex').slice(0, 32);

/** What two items' text is compared by when a file carries no ids: case, spacing
 *  and markup do not make a different card. */
export function matchText(s) {
    return String(s ?? '').normalize('NFKC').replace(/<[^>]*>/g, ' ').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** The number of the part a covered card asks: it stays when its cover is moved. */
const partOf = (covers) => { try { return JSON.parse(covers).ask; } catch { return covers; } };
/** Whether the part both cards ask lies on one place: the middle of one inside the other. */
const onOnePlace = (a, b) => {
    const [one, two] = [a, b].map(json => { const c = parseCovers(json); return c?.shapes.filter(s => s.n === c.ask) ?? []; });
    const holds = (s, o) => [0, 1].every(i => { const mid = (o.at[i] + o.at[i + 2]) / 2; return mid >= s.at[i] && mid <= s.at[i + 2]; });
    return one.some(s => two.some(o => holds(s, o) || holds(o, s)));
};
/** The fallback key of an item: what an author would call "the same one". */
const fallbackKey = (e) => {
    switch (e.kind) {
        case 'node': return matchText(e.fields.title);
        case 'question': return matchText(e.fields.content?.question);
        // The cards of one covered picture share a heading, and other pictures may have none either:
        // the part each asks, by number and name, tells them apart.
        case 'card': return matchText(e.fields.front) + (e.fields.covers ? `|${partOf(e.fields.covers)}|${matchText(e.fields.back)}` : '');
        case 'resource': return matchText(e.fields.url || e.fields.title);
        default: return '';
    }
};
/** An item's text, for telling items apart by what they say. Media is left
 *  out: a plain JSON file brings none, and a card is the same card with or
 *  without its picture. */
// A card's speech marks follow its text, so they do not make it another card.
const contentHash = (e) => fieldHash(Object.fromEntries(ENTITY_FIELDS[e.kind]
    .filter(f => f !== 'parent' && f !== 'media' && f !== 'say').map(f => [f, e.fields[f] ?? null])));
/**
 * Fields newer than the recorded bases: an older base has no row for them, so their
 * value then was none (else every marked card would ask the learner to choose). The
 * learner never wrote them into such a course: no card of it had them.
 */
const LATER_FIELDS = new Set(['say', 'covers']);

/**
 * Plan an update.
 *
 * @param {object} args
 * @param {{ exportedAt?: string|null, project: { fields: object }, entities: Array<{
 *   kind: string, uuid?: string|null, ref?: string, parentRef?: string|null, position?: number,
 *   fields: object, label?: string, where?: string }> }} args.upstream
 *   in file order, every node before its children. `ref` names an item inside
 *   the file (its uuid, or a made-up key when it has none); `parentRef` names
 *   its owner by that ref.
 * @param {{ project: { fields: object }, entities: Array<{ kind: string, uuid: string, id: number,
 *   parentUuid?: string|null, position?: number, fields: object, hasState?: boolean, label?: string, where?: string }> }} args.local
 * @param {{ exportedAt?: string|null, project: { fields: object }, entities: Map<string, { fields: Record<string, { hash: string, edited: boolean }> }> }} args.base
 *   keyed `${kind}:${uuid}`; project fields `{ field: { hash, edited } }`.
 * @param {Record<string, 'file'|'mine'>} [args.choices]  per conflict key; absent = mine
 */
export function planCourseUpdate({ upstream, local, base, choices = {}, uncarried = new Set() }) {
    const baseEntities = base?.entities instanceof Map ? base.entities : new Map();
    if (base?.exportedAt && upstream.exportedAt && String(upstream.exportedAt) < String(base.exportedAt)) {
        return { refused: 'older', installedAt: base.exportedAt, fileAt: upstream.exportedAt };
    }

    const key = (kind, uuid) => `${kind}:${uuid}`;
    const localByKey = new Map(local.entities.map(e => [key(e.kind, e.uuid), e]));
    const ups = upstream.entities.map((e, i) => ({ ...e, ref: e.ref ?? e.uuid ?? `#${i}` }));
    const upByRef = new Map(ups.map(e => [e.ref, e]));

    /** upstream ref -> the local entity it is. */
    const matched = new Map();
    const claimed = new Set();
    /** upstream refs no local item could be told apart for, and the local items involved. */
    const ambiguous = new Set();
    const protectedLocal = new Set();
    /** upstream refs the learner deleted here that stay deleted, and everything under them. */
    const withheld = new Set();
    /** The local name of an upstream topic: its local uuid, or `new:<ref>` once it will be inserted. */
    const localParentOf = (ref) => {
        if (ref == null) return null;
        const m = matched.get(ref);
        if (m) return m.uuid;
        const up = upByRef.get(ref);
        return up && !ambiguous.has(ref) && !withheld.has(ref) ? `new:${ref}` : undefined;
    };
    /** The name an upstream item is known by here. A question's id is unique
     *  only within its topic (curriculumSchema.js), so it is named through it. */
    const upKey = (u) => {
        if (!u.uuid) return null;
        return u.kind === 'question' ? `${localParentOf(u.parentRef) ?? ''}/${u.uuid}` : u.uuid;
    };

    /** A picture of the file. One written by hand may name no set: its cards of one drawing on one picture are one then. */
    const fileSet = (u) => {
        const covers = u.kind === 'card' ? u.source?.covers : null;
        return covers && (covers.set ?? JSON.stringify([covers.picture, u.fields.media, covers.shapes?.map(({ n, at }) => [n, at])]));
    };

    for (const kind of KINDS) {
        const mine = ups.filter(e => e.kind === kind);
        for (const u of mine) {
            const l = u.uuid ? localByKey.get(key(kind, upKey(u))) : null;
            if (l && !claimed.has(l)) { matched.set(u.ref, l); claimed.add(l); }
        }
        // Files that predate item ids: an item with no id is matched by text,
        // within its topic, among local items no id claimed. An item whose id
        // matches no local one is new: matching it by text would be a guess. (Ids
        // minted locally are never named by a file, so their base rows do not
        // block the match.)
        const candidates = local.entities.filter(e => e.kind === kind && !claimed.has(e));
        const sameOwner = (u, l) => (localParentOf(u.parentRef) ?? null) === (l.parentUuid ?? null);
        const left = mine.filter(u => !matched.has(u.ref) && !u.uuid);
        for (const u of left) {
            const exact = candidates.find(l => !claimed.has(l) && sameOwner(u, l) && contentHash(l) === contentHash(u));
            if (exact) { matched.set(u.ref, exact); claimed.add(exact); }
        }
        const samePlace = (a, b) => (localParentOf(a.parentRef) ?? null) === (localParentOf(b.parentRef) ?? null);
        /** Cards of covered pictures that `fits` finds one for one. */
        const pairParts = (fits) => {
            const open = left.filter(u => u.kind === 'card' && u.source?.covers && !matched.has(u.ref) && !ambiguous.has(u.ref));
            const here = candidates.filter(l => !claimed.has(l) && l.held?.set && l.fields.covers);
            const pairs = open.map(u => [u, here.filter(l => sameOwner(u, l) && u.source.covers.ask === partOf(l.fields.covers) && fits(u, l))]);
            for (const [u, pool] of pairs) {
                if (pool.length !== 1 || pairs.some(([o, theirs]) => o !== u && theirs.includes(pool[0]))) continue;
                matched.set(u.ref, pool[0]);
                claimed.add(pool[0]);
            }
        };
        // A part keeps its number in its picture, whatever it is called now. One the learner added to the
        // file's picture is not the file's; where no card of the picture has a base, none can say so.
        const baseOfCard = (l) => baseEntities.get(key('card', l.uuid));
        if (kind === 'card') {
            const known = new Set(candidates.concat([...claimed]).filter(l => l.held?.set && baseOfCard(l)).map(l => l.held.set));
            pairParts((u, l) => u.source.covers.set === l.held.set && (!!baseOfCard(l) || !known.has(l.held.set)));
        }
        for (const u of left) {
            if (matched.has(u.ref)) continue;
            const k = fallbackKey(u);
            if (!k) continue;
            // A picture the learner covered here came from no file, so it is none of the file's.
            const pool = candidates.filter(l => !claimed.has(l) && sameOwner(u, l) && fallbackKey(l) === k
                && (!l.fields.covers || baseEntities.has(key(kind, l.uuid))));
            if (!pool.length) continue;
            const peers = left.filter(o => !matched.has(o.ref) && fallbackKey(o) === k && samePlace(o, u));
            if (pool.length === 1 && peers.length === 1) { matched.set(u.ref, pool[0]); claimed.add(pool[0]); continue; }
            ambiguous.add(u.ref);
            pool.forEach(l => protectedLocal.add(l));
        }
        // A part renamed here or in the file, in a file that names no sets: by its number, and by the name the file
        // gave it or its place. Another picture, or another drawing on this one, has the same numbers.
        if (kind === 'card') {
            const heading = (u, l) => !!baseOfCard(l) && matchText(u.fields.front) === matchText(l.fields.front);
            const installedName = (u, l) => !!matchText(u.fields.back) && baseOfCard(l).fields?.back?.hash === fieldHash(u.fields.back);
            pairParts((u, l) => heading(u, l) && !!u.source.covers.picture && !onOtherPicture(u.source.covers, l.held)
                && (installedName(u, l) || onOnePlace(u.fields.covers, l.fields.covers)));
            pairParts((u, l) => heading(u, l) && installedName(u, l));
            // Renamed and moved at once: it is that part where most of the same drawing is here by name. One shared
            // name is not enough: another drawing can have it, and its other numbers are other parts.
            const parts = new Map(), named = new Map(), add = (counts, k) => counts.set(k, (counts.get(k) ?? 0) + 1);
            for (const u of mine.filter(x => x.source?.covers)) {
                const l = matched.get(u.ref);
                add(parts, fileSet(u));
                if (l?.held?.set && matchText(u.fields.back) && (matchText(u.fields.back) === matchText(l.fields.back) || baseOfCard(l) && installedName(u, l))) add(named, `${l.held.set} ${fileSet(u)}`);
            }
            if (named.size) pairParts((u, l) => heading(u, l) && !onOtherPicture(u.source.covers, l.held) && named.get(`${l.held.set} ${fileSet(u)}`) * 2 > parts.get(fileSet(u)));
        }
    }

    // ---- what the learner deleted ----------------------------------------------------
    // An item with a base but no row here was deleted by the learner. It comes
    // back only when the file changed it AND they chose the file's version; until
    // then nothing is put under it, since there is no topic to put it in.
    // A plain JSON file names no media, so media is not compared for it.
    const deletedChanged = (u, b) => ENTITY_FIELDS[u.kind].some(f => f !== 'parent' && b.fields?.[f]
        && !(f === 'media' && u.fields.media === undefined) && b.fields[f].hash !== fieldHash(u.fields[f]));
    const deletedKey = (u) => `${u.kind}:${upKey(u)}:deleted`;
    const chosen = (k) => choices?.[k] === 'file';
    const unmatched = ups.filter(u => !matched.has(u.ref) && !ambiguous.has(u.ref));
    const stillDeleted = new Set(unmatched.filter(u => {
        const b = u.uuid ? baseEntities.get(key(u.kind, upKey(u))) : null;
        return b && (!deletedChanged(u, b) || !chosen(deletedKey(u)));
    }).map(u => u.ref));
    for (const u of unmatched) {
        // Up through the new items above it: a matched topic exists here, so the walk stops there.
        for (let ref = u.ref; ref != null && !matched.has(ref); ref = upByRef.get(ref)?.parentRef) {
            if (stillDeleted.has(ref)) { withheld.add(u.ref); break; }
        }
    }

    // A covered card asks with its picture. A plain JSON file brings none, so a card
    // that has no picture here yet, or another than the file's drawing was made on,
    // waits, base and all, for a file that brings it.
    const noPicture = (u, l) => u.kind === 'card' && !!u.fields.covers && u.fields.media === undefined
        && (!l?.fields.covers && !l?.fields.media?.front?.some(m => m.kind === 'image')
            || !!l.held && !!u.source?.covers && onOtherPicture(u.source.covers, l.held));
    /** The parts of a picture whose cards the learner deleted, by set: the file's drawing holds them still. */
    const partsLeftOut = new Map();
    const setsHere = new Map(), cardOfSet = new Map();
    for (const l of local.entities) if (l.held?.set && !cardOfSet.has(l.held.set)) cardOfSet.set(l.held.set, l);
    // Its cards can be in two sets here (`apart`): the one the file names, else the one with most of them.
    const cardsIn = new Map();
    for (const [ref, l] of matched) {
        const set = fileSet(upByRef.get(ref));
        if (!set || !l.held?.set) continue;
        const counts = cardsIn.get(set) ?? cardsIn.set(set, new Map()).get(set);
        counts.set(l.held.set, (counts.get(l.held.set) ?? 0) + 1);
    }
    for (const [set, counts] of cardsIn) setsHere.set(set, counts.has(set) ? set : [...counts].reduce((a, b) => (b[1] > a[1] ? b : a))[0]);
    /**
     * Drawings of the file whose new parts have numbers that other cards, which stay or can be brought back, have in
     * the set here. One number is one part in a set, so the new cards get a set of their own.
     */
    const apart = new Set();
    /** The set here of a picture of the file: the one of its cards that are here. A file can name another. */
    const setHere = (u) => {
        const set = fileSet(u);
        if (apart.has(set) && !matched.has(u.ref)) return null;
        return setsHere.get(set) ?? (cardOfSet.has(set) ? set : null);
    };
    const leaveOut = (u) => {
        const { set: named, ask } = u.source?.covers ?? {}, set = setHere(u) ?? named;
        if (set) partsLeftOut.set(set, [...(partsLeftOut.get(set) ?? []), ask]);
    };

    const ops = [];
    const conflicts = [];
    const newBase = [];
    /** A base row whose parent is a topic this update inserts names it as
     *  `newParent`: its uuid exists only once the insert ran, and the parent's
     *  hash is taken from that uuid then (applyCourseUpdate). */
    const baseEntry = (kind, uuid, fields, parent) => (typeof parent === 'string' && parent.startsWith('new:') && fields.parent
        ? { kind, uuid, fields, newParent: parent } : { kind, uuid, fields });
    const touchedParents = new Set();   // `${kind}|${parent}`: siblings to put in the file's order
    const finalParent = new Map();      // local entity -> its parent after the plan

    /** One field, three ways. Returns 'take' | 'keep' | 'same' | 'conflict'. */
    const decide = (up, loc, b) => {
        const uh = fieldHash(up);
        const lh = fieldHash(loc);
        if (uh === lh) return 'same';
        if (!b) return 'conflict';
        if (uh === b.hash) return 'keep';
        if (lh === b.hash || !b.edited) return 'take';
        return 'conflict';
    };

    /** The base a field is compared with. Covers of an item without any base are the learner's own drawing, not a field that came later. */
    const baseOf = (b, f) => b?.fields?.[f] ?? (LATER_FIELDS.has(f) && (b || f !== 'covers') ? { hash: fieldHash(null), edited: 0 } : undefined);

    // A card the file names but could not bring (its picture is a whole side):
    // left as it is, and compared again with the next file that brings it.
    for (const l of local.entities) {
        if (l.kind !== 'card' || !uncarried.has(l.uuid)) continue;
        protectedLocal.add(l);
        const b = baseEntities.get(key('card', l.uuid));
        if (b) newBase.push({ kind: 'card', uuid: l.uuid, fields: b.fields });
    }
    // Under a topic that could not be matched, nothing is known to be gone.
    const localNodes = new Map(local.entities.filter(e => e.kind === 'node').map(e => [e.uuid, e]));
    const protectedTopics = new Set([...protectedLocal].filter(l => l.kind === 'node').map(l => l.uuid));
    const underProtected = (e) => {
        for (let p = e.parentUuid ?? null, steps = localNodes.size; p != null && steps > 0; p = localNodes.get(p)?.parentUuid ?? null, steps--) {
            if (protectedTopics.has(p)) return true;
        }
        return false;
    };
    /** A field of it the learner edited: their text, not the author's to delete. */
    const learnerEdited = (l) => Object.values(baseEntities.get(key(l.kind, l.uuid))?.fields ?? {}).some(f => f?.edited);
    /** What the file no longer has, and had. */
    const gone = local.entities.filter(l => !claimed.has(l) && !protectedLocal.has(l) && baseEntities.has(key(l.kind, l.uuid)) && !underProtected(l));
    /** A card of those that goes, if the topic it is in is not kept for something else. */
    const goes = (l) => !l.hasState && !learnerEdited(l);

    const goneCards = new Set(gone.filter(l => l.kind === 'card' && goes(l)));
    const topicsHere = new Set([...claimed].filter(l => l.kind === 'node').map(l => l.uuid));
    /** Cards of covered pictures that are none of the file's, and stay. */
    const staysAlone = local.entities.filter(l => l.held?.set && !claimed.has(l) && !(goneCards.has(l) && topicsHere.has(l.parentUuid)));
    const numbersKept = new Set(staysAlone.map(l => `${l.held.set} ${partOf(l.fields.covers)}`));
    for (const u of ups) {
        const set = matched.has(u.ref) || ambiguous.has(u.ref) || withheld.has(u.ref) ? null : fileSet(u), here = setsHere.get(set);
        if (!here || here === set) continue;
        // A deleted part that the file has as it was is that part, not another one.
        const another = (d) => d.set === here && partOf(d.covers) === u.source.covers.ask
            && matchText(d.back) !== matchText(u.fields.back) && !onOnePlace(d.covers, u.fields.covers);
        if (numbersKept.has(`${here} ${u.source.covers.ask}`) || local.deletedParts?.some(another)) apart.add(set);
    }

    // One drawing is on every card of a picture, so all of them stay on one picture: half on the new one, each
    // would show the others' parts at places of the other picture. A picture the file replaces is therefore kept
    // while any card of it here stays on it: one the learner drew or changed, or one the file dropped that they studied.
    const replaced = new Set(), staying = new Set();
    for (const u of ups) {
        const l = matched.get(u.ref);
        const set = u.kind === 'card' && u.fields.media !== undefined ? l?.held?.set ?? setHere(u) : null;
        if (!set) continue;
        if (u.fields.covers) {
            if (!u.source?.covers || !onOtherPicture(u.source.covers, (l?.held?.set ? l : cardOfSet.get(set)).held)) continue;
            replaced.add(set);
        }
        if (!l?.held?.set) continue;
        const prev = baseOf(baseEntities.get(key('card', l.uuid)), 'covers');
        const verdict = decide(u.fields.covers, l.fields.covers ?? null, prev);
        if (verdict === 'conflict' ? !chosen(`card:${l.uuid}:covers`) : verdict === 'keep' && prev.edited) staying.add(set);
    }
    for (const l of staysAlone) staying.add(l.held.set);
    const picturesKept = new Set([...replaced].filter(set => staying.has(set)));
    const pictureKept = (u) => u.kind === 'card' && !!u.source?.covers && picturesKept.has(matched.get(u.ref)?.held?.set ?? setHere(u));
    /** Cards that stay on the picture here without a question about it: the preview says so. */
    const keptOnPicture = new Map();

    for (const u of ups) {
        const l = matched.get(u.ref);
        if (!l) continue;
        const b = baseEntities.get(key(u.kind, l.uuid));
        // It waits with all it holds, but still goes where the file has it.
        const waits = noPicture(u, l);
        if (waits && !b) { finalParent.set(l, l.parentUuid ?? null); continue; }
        const take = {};
        const baseFields = {};
        // Under a topic the file could not be matched to, where the item goes is
        // not known: it stays where it is, and so does its order.
        const placed = u.parentRef == null || localParentOf(u.parentRef) !== undefined;
        const upFields = { ...u.fields, parent: localParentOf(u.parentRef) ?? null };
        const localFields = { ...l.fields, parent: l.parentUuid ?? null };
        for (const f of ENTITY_FIELDS[u.kind]) {
            if (waits && f !== 'parent') { if (b.fields?.[f]) baseFields[f] = b.fields[f]; continue; }
            if (!(f in upFields) || upFields[f] === undefined && f === 'media') continue;
            const prev = baseOf(b, f);
            if (f === 'parent' && !placed) { if (prev) baseFields[f] = prev; continue; }
            const verdict = decide(upFields[f], localFields[f] ?? null, prev);
            const ck = `${u.kind}:${l.uuid}:${f}`;
            // Asked about again at the next update, as the picture is; a choice for the file's cannot hold for one card of it.
            const stays = pictureKept(u) && (f === 'covers' || f === 'media');
            if (stays && verdict !== 'same' && (verdict !== 'conflict' || chosen(ck))) {
                if (prev) baseFields[f] = prev;
                if (verdict !== 'keep') keptOnPicture.set(l.held?.set ?? setHere(u), l);
                if (verdict !== 'conflict') continue;
            }
            let edited = prev?.edited ? 1 : 0;
            if (verdict === 'take' || (verdict === 'conflict' && chosen(ck) && !stays)) { take[f] = upFields[f]; edited = 0; }
            else if (verdict === 'same') edited = 0;
            else if (verdict === 'conflict') {
                edited = 1;
                conflicts.push({ key: ck, kind: u.kind, uuid: l.uuid, id: l.id, field: f, label: l.label ?? u.label, where: l.where ?? u.where,
                    mine: localFields[f] ?? null, file: upFields[f], unknownBase: !prev });
            }
            if (!(stays && verdict === 'conflict' && chosen(ck))) baseFields[f] = { hash: fieldHash(upFields[f]), edited };
        }
        // A drawing is only true of the picture it was made on: while the learner keeps theirs, that picture stays,
        // and is asked about again at the next update.
        if (l.fields.covers && baseFields.covers?.edited && 'media' in take) {
            delete take.media;
            if (b?.fields?.media) baseFields.media = b.fields.media; else delete baseFields.media;
        }
        if (ORDERED.has(u.kind) && !placed) {
            if (b?.fields?.position) baseFields.position = b.fields.position;
        } else if (ORDERED.has(u.kind)) {
            baseFields.position = { hash: fieldHash(u.position ?? null), edited: 0 };
            const prevPos = b?.fields?.position;
            if (!prevPos || prevPos.hash !== baseFields.position.hash) touchedParents.add(`${u.kind}|${upFields.parent}`);
        }
        finalParent.set(l, 'parent' in take ? take.parent : (l.parentUuid ?? null));
        if ('parent' in take) {
            if (ORDERED.has(u.kind)) touchedParents.add(`${u.kind}|${take.parent}`);
            if (ORDERED.has(u.kind)) touchedParents.add(`${u.kind}|${l.parentUuid ?? null}`);
        }
        if (Object.keys(take).length) {
            // Named as the learner's course shows it now, as a conflict is: the
            // file's title may be one they renamed and would not recognise.
            const op = { op: 'update', kind: u.kind, id: l.id, uuid: l.uuid, fields: take, source: u.source, set: setHere(u), label: l.label ?? u.label, where: l.where ?? u.where,
                // What each taken field reads now, for the preview's before/after.
                before: Object.fromEntries(Object.keys(take).map(f => [f, localFields[f] ?? null])) };
            // A rewritten question is a different question to the learner: its
            // ask-record goes, so it is drawn as never asked. Moving it does the
            // same, because the record is filed under the bank it was asked from.
            if (u.kind === 'question') op.clearAsked = true;
            if (u.kind === 'card' && l.hasState && ('front' in take || 'back' in take)) op.reviewedTextChanged = true;
            ops.push(op);
        }
        newBase.push(baseEntry(u.kind, l.uuid, baseFields, upFields.parent));
    }

    for (const u of ups) {
        if (matched.has(u.ref) || ambiguous.has(u.ref)) continue;
        const parent = localParentOf(u.parentRef);
        const b = u.uuid ? baseEntities.get(key(u.kind, upKey(u))) : null;
        const upFields = { ...u.fields, parent: parent ?? null };
        const baseFields = Object.fromEntries(ENTITY_FIELDS[u.kind].filter(f => upFields[f] !== undefined)
            .map(f => [f, { hash: fieldHash(upFields[f]), edited: 0 }]));
        if (ORDERED.has(u.kind)) baseFields.position = { hash: fieldHash(u.position ?? null), edited: 0 };
        // Under a topic the learner deleted and still has deleted: it stays out with it.
        if (u.parentRef != null && withheld.has(u.parentRef)) {
            if (b) leaveOut(u);
            if (b) newBase.push(baseEntry(u.kind, upKey(u), baseFields, upFields.parent));
            continue;
        }
        // Anything whose topic could not be matched has nowhere to go, and that
        // holds down the whole branch: inserting it at the top would be a guess.
        if (u.parentRef != null && parent === undefined) { ambiguous.add(u.ref); continue; }
        // A part of the new picture has no place on the one that stays.
        if (noPicture(u)) { if (b) leaveOut(u); continue; }
        if (pictureKept(u)) {
            if (b) leaveOut(u);
            if (!b || deletedChanged(u, b)) keptOnPicture.set(setHere(u), cardOfSet.get(setHere(u)));
            continue;
        }
        if (b) {
            // The learner deleted it. Unchanged in the file: it stays deleted.
            const changed = deletedChanged(u, b);
            const ck = deletedKey(u);
            if (!changed || !chosen(ck)) leaveOut(u);
            if (!changed) { newBase.push(baseEntry(u.kind, upKey(u), baseFields, upFields.parent)); continue; }
            if (!chosen(ck)) {
                conflicts.push({ key: ck, kind: u.kind, uuid: upKey(u), field: 'deleted', label: u.label, where: u.where, mine: null, file: u.fields, unknownBase: false });
                newBase.push(baseEntry(u.kind, upKey(u), baseFields, upFields.parent));
                continue;
            }
        }
        ops.push({ op: 'insert', kind: u.kind, ref: u.ref, uuid: u.uuid ?? null, parent: parent ?? null, position: u.position ?? 0,
            fields: u.fields, source: u.source, set: setHere(u), label: u.label, where: u.where, baseFields });
        if (ORDERED.has(u.kind)) touchedParents.add(`${u.kind}|${parent ?? null}`);
    }

    // ---- a move that would close a loop ---------------------------------------------------
    // The learner put A under B and the file puts B under A: each side alone is
    // a tree, both together are not. The learner's arrangement stands; the
    // file's move is not taken, and is remembered as theirs to keep.
    const ownerAfter = (e) => (finalParent.has(e) ? finalParent.get(e) : (e.parentUuid ?? null));
    const insertedParent = new Map(ops.filter(o => o.op === 'insert' && o.kind === 'node').map(o => [`new:${o.ref}`, o.parent ?? null]));
    const parentAfter = (id) => (localNodes.has(id) ? ownerAfter(localNodes.get(id)) : insertedParent.get(id) ?? null);
    for (const o of ops.filter(x => x.op === 'update' && x.kind === 'node' && 'parent' in x.fields)) {
        let at = parentAfter(o.uuid);
        for (let steps = localNodes.size + insertedParent.size; at != null && at !== o.uuid && steps > 0; steps--) at = parentAfter(at);
        if (at !== o.uuid) continue;
        const l = localNodes.get(o.uuid);
        finalParent.set(l, l.parentUuid ?? null);
        delete o.fields.parent;
        delete o.before.parent;
        if (!Object.keys(o.fields).length) ops.splice(ops.indexOf(o), 1);
        const nb = newBase.find(x => x.kind === 'node' && x.uuid === o.uuid);
        if (nb?.fields.parent) nb.fields.parent.edited = 1;
    }

    const deleting = new Set();
    for (const l of gone) {
        if (learnerEdited(l)) continue;
        if (l.kind === 'question' || ((l.kind === 'card' || l.kind === 'resource') && goes(l))) deleting.add(l);
    }
    // A topic goes only when nothing of the learner's is on it and everything
    // that will still be under it goes too. Children first, until nothing moves.
    const goneNodes = gone.filter(l => l.kind === 'node' && !l.hasState && !learnerEdited(l));
    let moved = true;
    while (moved) {
        moved = false;
        for (const n of goneNodes) {
            if (deleting.has(n)) continue;
            const rest = local.entities.filter(e => ownerAfter(e) === n.uuid && !deleting.has(e));
            const inserts = ops.some(o => o.op === 'insert' && o.parent === n.uuid);
            if (!rest.length && !inserts) { deleting.add(n); moved = true; }
        }
    }
    // What is under a dropped topic follows the topic: kept with it when the
    // learner's progress keeps it, gone with it otherwise. Either way the preview
    // names the topic, not each thing in it.
    const goneNodeByUuid = new Map(gone.filter(l => l.kind === 'node').map(l => [l.uuid, l]));
    for (const l of gone) {
        const topic = goneNodeByUuid.get(ownerAfter(l));
        const inKeptTopic = !!topic && !deleting.has(topic);
        const op = deleting.has(l) && !inKeptTopic ? 'delete' : 'keepRemoved';
        ops.push({ op, kind: l.kind, id: l.id, uuid: l.uuid, label: l.label, where: l.where,
            clearAsked: op === 'delete' && l.kind === 'question', withTopic: !!topic });
    }

    const projectTake = {};
    const projectBase = {};
    for (const f of PROJECT_FIELDS) {
        if (upstream.project?.fields?.[f] === undefined) continue;
        const up = upstream.project.fields[f];
        const loc = local.project?.fields?.[f] ?? null;
        const prev = base?.project?.fields?.[f];
        const verdict = decide(up, loc, prev);
        const ck = `project::${f}`;
        let edited = prev?.edited ? 1 : 0;
        if (verdict === 'take' || (verdict === 'conflict' && chosen(ck))) { projectTake[f] = up; edited = 0; }
        else if (verdict === 'same') edited = 0;
        else if (verdict === 'conflict') {
            edited = 1;
            conflicts.push({ key: ck, kind: 'project', field: f, label: local.project?.fields?.name ?? null, mine: loc, file: up, unknownBase: !prev });
        }
        projectBase[f] = { hash: fieldHash(up), edited };
    }

    // ---- sibling order ----------------------------------------------------------------------
    // The file's order for the siblings it knows; a sibling it does not know
    // (the learner's own, or kept after the file dropped it) stays right after
    // the sibling it followed here.
    const reorder = [];
    let reorderedGroups = 0;
    for (const tp of touchedParents) {
        const [kind, rawParent] = tp.split('|');
        const parent = rawParent === 'null' ? null : rawParent;
        const fileOrder = ups.filter(u => u.kind === kind && !ambiguous.has(u.ref) && (localParentOf(u.parentRef) ?? null) === parent)
            .map(u => {
                const l = matched.get(u.ref);
                if (l) return ownerAfter(l) === parent ? l.uuid : null;
                return ops.some(o => o.op === 'insert' && o.ref === u.ref) ? `new:${u.ref}` : null;
            })
            .filter(Boolean);
        const known = new Set(fileOrder);
        const oldSiblings = local.entities.filter(e => e.kind === kind && (e.parentUuid ?? null) === parent)
            .sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || a.id - b.id);
        const others = local.entities.filter(e => e.kind === kind && ownerAfter(e) === parent && !known.has(e.uuid) && !deleting.has(e));
        const result = [...fileOrder];
        for (const o of others) {
            const at = oldSiblings.indexOf(o);
            let anchor = -1;
            for (let i = at - 1; i >= 0 && anchor < 0; i--) anchor = result.indexOf(oldSiblings[i].uuid);
            result.splice(anchor + 1, 0, o.uuid);
        }
        reorder.push({ kind, parent, children: result });
        // Did the siblings already here change their order? New and moved-in
        // ones are counted where they are added or moved.
        const here = new Set(oldSiblings.map(e => e.uuid));
        const now = oldSiblings.map(e => e.uuid).filter(x => result.includes(x));
        if (result.filter(x => here.has(x)).join('\n') !== now.join('\n')) reorderedGroups++;
    }

    const labelled = (o) => ({ kind: o.kind, label: o.label ?? '', where: o.where ?? null });
    const updates = ops.filter(o => o.op === 'update');
    const contentChanged = updates.filter(o => Object.keys(o.fields).some(f => f !== 'parent'));
    const items = {
        changed: contentChanged.map(o => {
            const fields = Object.keys(o.fields).filter(f => f !== 'parent');
            return { ...labelled(o), fields, diff: fields.map(f => ({ field: f, from: o.before?.[f] ?? null, to: o.fields[f] })) };
        }),
        // Where it goes: a topic already here by its uuid, one the update adds by its title.
        moved: updates.filter(o => 'parent' in o.fields).map(o => {
            const p = o.fields.parent;
            const isNew = typeof p === 'string' && p.startsWith('new:');
            return { ...labelled(o), to: isNew ? { title: upByRef.get(p.slice(4))?.label ?? null } : { uuid: p ?? null } };
        }),
        added: ops.filter(o => o.op === 'insert').map(labelled),
        removed: ops.filter(o => o.op === 'delete' && !o.withTopic).map(labelled),
        keptRemoved: [...ops.filter(o => o.op === 'keepRemoved' && !o.withTopic), ...keptOnPicture.values()].map(labelled),
        reviewedCardsChanged: updates.filter(o => o.reviewedTextChanged).map(labelled),
        ambiguous: [...ambiguous].map(ref => labelled(upByRef.get(ref))),
        project: Object.keys(projectTake),
    };
    const summary = {
        changed: items.changed.length,
        moved: items.moved.length,
        added: items.added.length,
        removed: items.removed.length,
        keptRemoved: items.keptRemoved.length,
        conflicts: conflicts.length,
        ambiguous: items.ambiguous.length,
        reviewedCardsChanged: items.reviewedCardsChanged.length,
        questionsReset: updates.filter(o => o.clearAsked).length,
        projectFields: items.project.length,
        /** Groups of siblings already here whose order the file changes. */
        reordered: reorderedGroups,
    };
    summary.nothing = !ops.length && !conflicts.length && !items.project.length && !items.ambiguous.length && !reorderedGroups && !keptOnPicture.size;

    return {
        refused: null,
        ops,
        project: projectTake,
        projectBase,
        reorder: summary.nothing ? [] : reorder,
        conflicts,
        newBase,
        partsLeftOut,
        exportedAt: upstream.exportedAt ?? base?.exportedAt ?? null,
        summary,
        items,
    };
}
