// server/documentText.js: give a stored document new text.
import db from './database.js';
import { chunkText } from './ai.js';
import { indexDocument, removeChunkVectors } from './embeddings.js';

/**
 * Replace a document's text and its chunks, in one transaction with `also`,
 *  then index it again. The new chunks have new ids, so the old ones' vectors
 *  (rowid-keyed, not a foreign key) are removed by hand; a reused rowid is
 *  safe, as a new chunk has no vector until `indexDocument` gives it one.
 * @param {number} documentId @param {string} text
 */
export function replaceDocumentText(documentId, text, also = () => {}) {
    const old = db.prepare('SELECT id FROM document_chunks WHERE document_id = ?').pluck().all(documentId);
    db.transaction(() => {
        db.prepare('UPDATE documents SET content = ? WHERE id = ?').run(text, documentId);
        db.prepare('DELETE FROM document_chunks WHERE document_id = ?').run(documentId);
        const insert = db.prepare('INSERT INTO document_chunks (document_id, chunk_index, content) VALUES (?, ?, ?)');
        chunkText(text).forEach((c, i) => insert.run(documentId, i, c));
        also();
    })();
    removeChunkVectors(old);
    indexDocument(documentId); // no-op if embeddings are off
}
