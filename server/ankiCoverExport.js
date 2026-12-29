// server/ankiCoverExport.js — covered-picture cards as one Anki note per
// picture: Anki draws it, and opens it in its own mask editor.
//
// What Anki needs for both (tools/anki-covers-gates.mjs holds it to this): a
// cloze note type marked as its picture-cover kind, the fields in its order
// with their tags, a template that calls its drawing script, the picture named
// in double quotes, and one card row for every number that has a cover. Anki
// makes no missing row on import, and calls a number without one an error, so
// a cover no card of the note asks for has the number 0, which has no card.

import { coverEntries, partWords, quietBraces } from './ankiCovers.js';
import { ANKI_MAX_NUMBER, ankiNumber, nameOfCover, parseCovers, pictureCredit, samePlace } from './pictureCovers.js';
import { derivedUuid } from './syncTables.js';

/** The same note type on every export, so Anki does not collect one per file. */
export const COVER_MODEL_ID = 1766188800006;
/** Anki's own number for a note type of covered pictures: its mask editor asks for it. */
const PICTURE_COVER_KIND = 6;
/** Anki's own five in its order, then the credit of a picture found on the web. */
const FIELDS = ['Occlusion', 'Image', 'Header', 'Back Extra', 'Comments', 'Picture credit'];

// Anki draws a shape of number 0 like the part asked for, on both sides. Here it
// is one more covered part; a text label, which has that number too, stays as it is.
const QUESTION = `{{#Header}}<div class="heading">{{Header}}</div>{{/Header}}
<div style="display: none">{{cloze:Occlusion}}</div>
<div id="err"></div>
<div id="image-occlusion-container">{{Image}}<canvas id="image-occlusion-canvas"></canvas></div>
<script>
(function () {
  try {
    anki.imageOcclusion.setup({
      onWillDrawShapes: function (d) {
        var loose = function (s) { return s.ordinal === 0 && s.text === undefined; };
        d.inactiveShapes = d.inactiveShapes.concat(d.activeShapes.filter(loose));
        d.activeShapes = d.activeShapes.filter(function (s) { return !loose(s); });
        return d;
      }
    });
  }
  catch (e) { document.getElementById("err").textContent = "This card needs Anki 23.10 or later. " + e; }
})();
</script>`;

// The comments field holds what each part is called (`partWords`): Anki shows a
// card its own line of it.
const ANSWER = `${QUESTION}
{{#Comments}}<div class="part">{{cloze-only:Comments}}</div>{{/Comments}}
{{#Back Extra}}<div class="extra">{{Back Extra}}</div>{{/Back Extra}}
{{#Picture credit}}<div class="credit">{{Picture credit}}</div>{{/Picture credit}}
<div><button id="toggle">Show the whole picture</button></div>`;

const CSS = `
.heading { margin-bottom: 0.5em; }
.part { font-weight: 600; margin-top: 0.75em; }
.credit { font-size: 0.7em; opacity: 0.75; margin-top: 0.75em; }
#image-occlusion-canvas {
  --inactive-shape-color: #cbd5e1;
  --active-shape-color: #f59e0b;
  --inactive-shape-border: 1px #475569;
  --active-shape-border: 1px #475569;
  --highlight-shape-color: #f59e0b00;
  --highlight-shape-border: 2px #f59e0b;
}`;

/** The note type, from the one every other card leaves in (`buildModel`, ankiExport.js). */
export function coverModel(base) {
    return {
        ...base, id: COVER_MODEL_ID, name: 'Terramentor picture', type: 1, originalStockKind: PICTURE_COVER_KIND,
        tmpls: [{ ...base.tmpls[0], name: 'Picture', qfmt: QUESTION, afmt: ANSWER }],
        flds: FIELDS.map((name, ord) => ({ ...base.flds[0], name, ord, tag: ord, preventDeletion: ord < 4 })),
        css: base.css + CSS,
        req: [[0, 'any', [0]]],
    };
}

/** A covered card's drawing and its picture, or null when the card is an ordinary one. */
export function coveredCard(card) {
    const covers = card?.cover_set ? parseCovers(card.covers) : null;
    if (!covers) return null;
    let media = null;
    try { media = typeof card.media === 'string' ? JSON.parse(card.media) : card.media; } catch { /* no picture, below */ }
    const picture = media?.front?.find?.(m => m?.kind === 'image' && m.hash);
    return picture ? { covers, picture: { ...picture, name: picture.name || 'picture.png' } } : null;
}

/** Who made the picture, under which licence and where it is, as the credit field holds it. Read back by `readCredit` (ankiCoverNotes.js). */
export function creditWords(picture, words) {
    const credit = pictureCredit(picture.credit);
    if (!credit) return '';
    const link = (part, text, url) => (url ? `<a class="${part}" href="${words(url).replace(/"/g, '&quot;')}">${words(text)}</a>` : `<span class="${part}">${words(text)}</span>`);
    return [
        credit.author && link('author', credit.author),
        credit.licence && link('licence', credit.licence, credit.licenceUrl),
        credit.sourceUrl && link('source', new URL(credit.sourceUrl).hostname, credit.sourceUrl),
    ].filter(Boolean).join(', ');
}

/**
 * Each card's number in Anki, which stops at 500 where a part added to a
 * picture here has a number in the millions. It has to be the same on every
 * export, or Anki would put one part's reviews on another: a high number says
 * its own (`ankiNumber`), and a new part is given none whose number there is
 * taken (`addedNumber`, coverCards.js). Two devices apart can still give two
 * that meet: the lower one keeps its own, on both of them, and `gone` (the
 * numbers of deleted parts) still count, or the other one would move to a
 * number whose reviews are not its own. `cards`: at most ANKI_MAX_NUMBER.
 */
function ankiNumbers(cards, gone = []) {
    const out = new Map(), taken = new Set();
    const every = [...new Set([...cards.map(c => c.n), ...gone])].sort((a, b) => a - b);
    // Too many with the deleted ones: those that are left must still have one each.
    if (every.length > ANKI_MAX_NUMBER) return ankiNumbers(cards);
    for (const n of every) {
        let as = ankiNumber(n);
        while (taken.has(as)) as = as % ANKI_MAX_NUMBER + 1;
        taken.add(as);
        out.set(n, as);
    }
    return out;
}

/** The text most of the cards have, the first of them where two are as many. */
function mostSaid(texts) {
    const said = new Map();
    for (const text of texts) said.set(text, (said.get(text) ?? 0) + 1);
    return [...said].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
}

/**
 * The covered cards of a list as notes: `{ guid, cards, fields }`, each at the
 * place of its card with the lowest number. One picture of one set is a note.
 * Where the course holds a number twice (a copied topic) each topic's cards are
 * a note of their own; what still does not fit, or is more than Anki can number,
 * is another note. Every note holds the whole drawing: the parts its own cards
 * do not ask stay covered on it, as they do here.
 *
 *   html     a card's text as Anki's HTML
 *   nameFor  a media entry's name in the package
 *   gone     a set -> its deleted parts, `[{ n, hash, node, withdrawn }]`: number, picture, topic's uuid,
 *            and whether the app took the card back, as a course update does
 */
export function coverNotes(cards, { html, nameFor, gone = new Map() }) {
    const groups = new Map();
    const notes = new Map();   // first card -> its note
    const covered = cards.map(card => ({ card, ...coveredCard(card) })).filter(c => c.covers);
    // By number and uuid, never by row id: two devices have the same notes.
    const nodeOf = (card) => String(card.node_uuid ?? card.node_id ?? '');
    const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
    // Every part a set ever had. A number in two topics is a copied topic, also once one of the two is deleted.
    // One that a course update took back is no copy: the author made the topic, or the card, anew elsewhere.
    const parts = new Map([...gone].map(([set, lost]) => [set, lost.map(g => ({ n: g.n, hash: g.hash, node: String(g.node ?? ''), withdrawn: !!g.withdrawn }))]));
    for (const { card, covers, picture } of covered) parts.set(card.cover_set, [...parts.get(card.cover_set) ?? [], { n: covers.ask, hash: picture.hash, node: nodeOf(card) }]);
    const twice = new Set(), topicOf = new Map();
    for (const [set, all] of parts) {
        for (const p of all) {
            if (p.withdrawn) continue;
            const key = `${set} ${p.n}`;
            if ((topicOf.get(key) ?? p.node) !== p.node) twice.add(set);
            topicOf.set(key, p.node);
        }
    }
    covered.sort((a, b) => a.covers.ask - b.covers.ask || order(nodeOf(a.card), nodeOf(b.card)) || order(String(a.card.uuid ?? ''), String(b.card.uuid ?? '')));
    for (const { card, covers, picture } of covered) {
        const topic = twice.has(card.cover_set) ? nodeOf(card) : null;
        const key = JSON.stringify([card.cover_set, topic, picture.hash, covers.hide]);
        if (!groups.has(key)) groups.set(key, []);
        let group = groups.get(key).find(g => g.cards.length < ANKI_MAX_NUMBER && !g.cards.some(c => c.n === covers.ask));
        if (!group) {
            group = { set: card.cover_set, first: card, picture, covers, cards: [], topic };
            groups.get(key).push(group);
        }
        group.cards.push({ card, n: covers.ask, shapes: covers.shapes.filter(s => s.n === covers.ask) });
    }
    // The set names the note, so a course that comes back is the same picture.
    // Of a copied topic's two notes, the one of the topic with the lowest number
    // ever used has that name, deleted parts included: a deletion must not hand
    // it to the other, whose parts of the same numbers Anki would then put on
    // these reviews. In one topic the same goes for two pictures, by the picture;
    // when one is left it has the name, for a replaced picture looks the same.
    const names = new Map(), all = [...groups.values()].flat();
    for (const own of Map.groupBy(all, g => JSON.stringify([g.set, g.topic])).values()) {
        const { set, topic } = own[0], every = parts.get(set), topics = new Set(every.filter(p => !p.withdrawn).map(p => p.node));
        const ever = every.filter(p => topics.has(p.node)).sort((a, b) => a.n - b.n || order(a.node, b.node) || order(String(a.hash), String(b.hash)));
        const name = topic === null || topic === ever[0].node ? set : derivedUuid(['anki-note', set, topic]);
        const pictures = new Set(own.map(g => g.picture.hash));
        const first = pictures.size > 1 ? ever.find(p => topic === null || p.node === topic).hash : own[0].picture.hash;
        const nth = new Map();
        for (const g of own) {
            const { hash } = g.picture, at = nth.get(hash) ?? 0;
            nth.set(hash, at + 1);
            g.guid = hash === first && !at ? name : derivedUuid(['anki-note', name, hash === first ? '' : hash, at]);
        }
    }
    for (const group of all.sort((a, b) => cards.indexOf(a.first) - cards.indexOf(b.first))) {
        const { guid } = group;
        const numbers = ankiNumbers(group.cards, (gone.get(group.set) ?? []).map(g => g.n));
        const own = group.cards.map(({ card, n, shapes }) => ({ card, n: numbers.get(n), shapes: shapes.map(s => ({ ...s, n: numbers.get(n) })) }))
            .sort((a, b) => a.n - b.n);
        const asked = group.cards.flatMap(c => c.shapes);
        const loose = group.covers.shapes.filter(s => !group.cards.some(c => c.n === s.n))
            .filter(s => !asked.some(a => samePlace(a, s))).map(s => ({ ...s, n: 0 }));
        const words = (text) => quietBraces(html(text ?? ''));
        // A note shared by the whole picture goes where Anki shows it for every
        // card; when the cards differ, each keeps its own beside its name.
        const shared = own.every(c => (c.card.extra ?? '') === (own[0].card.extra ?? ''));
        // One heading a note, too: a card with another one says it there.
        const heading = mostSaid(own.map(c => c.card.front ?? ''));
        const ownWords = (card) => [(card.front ?? '') === heading ? '' : card.front ?? '', shared ? '' : card.extra ?? ''].filter(Boolean).join('\n');
        notes.set(group.first, {
            guid,
            cards: own,
            fields: [
                coverEntries([...own.flatMap(c => c.shapes), ...loose], group.covers),
                `<img src="${nameFor(group.picture).replace(/&/g, '&amp;').replace(/"/g, '&quot;')}">`,
                words(heading),
                shared ? words(own[0].card.extra) : '',
                partWords(own.map(({ card, n, shapes }) => ({
                    n, name: words(card.back || nameOfCover(shapes, n)), note: words(ownWords(card)),
                }))),
                creditWords(group.picture, words),
            ],
        });
    }
    return notes;
}
