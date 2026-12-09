// server/instruments/store.js — instruments in the library.
//
// An instrument version is immutable and named by its content (contract.js
// instrumentVersion): saving the same one twice keeps one row, and a fix is a
// new row with a new version under the same `instrument_uuid`. Instruments
// belong to one course and go with it. Check reports are kept per version in
// `instrument_checks`, a cache: another device runs the checks again itself
// and never trusts a report it did not make.

import { randomUUID } from 'node:crypto';
import { KINDS, LIMITS, instrumentVersion, nestingOf } from './contract.js';

export { instrumentVersion };

const byVersion = (db) => db.prepare('SELECT * FROM instruments WHERE project_id = ? AND version = ?');

/**
 * Save an instrument version for a course. Returns its row (the existing one
 * when this exact version is already saved). `instrumentUuid` names the
 * instrument this version belongs to; without it, a new instrument.
 */
export function saveInstrument(db, { projectId, nodeId = null, kind, manifest, code, builtBy, instrumentUuid = null }) {
    if (!KINDS.includes(kind)) throw new Error(`Unknown instrument kind ${JSON.stringify(kind)}.`);
    if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) throw new Error('An instrument has a manifest object.');
    if (typeof code !== 'string' || !code) throw new Error('An instrument has code.');
    if (typeof builtBy !== 'string' || !builtBy) throw new Error('An instrument names the model that built it.');
    if (nestingOf(manifest, LIMITS.manifestDepth) > LIMITS.manifestDepth) throw new Error(`An instrument's manifest nests at most ${LIMITS.manifestDepth} deep.`);
    const version = instrumentVersion({ kind, manifest, code });
    const existing = byVersion(db).get(projectId, version);
    if (existing && instrumentUuid && existing.instrument_uuid !== instrumentUuid) {
        throw new Error('This version is already saved in this course as another instrument.');
    }
    if (existing) return existing;
    db.prepare(`INSERT INTO instruments (instrument_uuid, version, project_id, node_id, kind, manifest, code, built_by)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(instrumentUuid ?? randomUUID(), version, projectId, nodeId, kind, JSON.stringify(manifest), code, builtBy);
    return byVersion(db).get(projectId, version);
}

/** Keep a check report against the version it checked. */
export function recordChecks(db, instrumentId, report) {
    const row = db.prepare('SELECT version FROM instruments WHERE id = ?').get(instrumentId);
    if (!row) throw new Error(`No instrument ${instrumentId}.`);
    if (report?.version !== row.version) throw new Error('This report is for another version of the instrument.');
    return db.prepare('INSERT INTO instrument_checks (instrument_id, passed, report) VALUES (?, ?, ?)')
        .run(instrumentId, report.passed === true ? 1 : 0, JSON.stringify(report)).lastInsertRowid;
}

/** The latest check report of a version, or undefined. */
export function latestChecks(db, instrumentId) {
    return db.prepare('SELECT * FROM instrument_checks WHERE instrument_id = ? ORDER BY id DESC LIMIT 1').get(instrumentId);
}
