// Does the row number an answer names belong to another row by now
// (server/answerTime.js)? A row in the bin keeps its number. A number no row
// has is not another's: the route decides what a missing topic means.
import db from './database.js';

const ROW_UUID = {
    nodes: 'SELECT uuid FROM nodes WHERE id = ? /* with deleted */',
    flashcards: 'SELECT uuid FROM flashcards WHERE id = ? /* with deleted */',
};

export function isOtherRow(table, id, uuid) {
    const row = db.prepare(ROW_UUID[table]).get(id);
    return !!row?.uuid && row.uuid !== uuid;
}
