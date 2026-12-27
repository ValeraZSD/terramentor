// Stands in for server/database.js, which opens the library: here the database
// is opened first (engine.js) and the study code is loaded after it, because
// its modules prepare statements as they load.

export * from '../../../server/sqlText.js';
export const DB_PATH = ':memory:';
/** No search by meaning on the phone. */
export const vecAvailable = false;
export const interruptedCreations = [];
export const closeDatabase = () => { };

let db;
export const use = (opened) => { db = opened; };
export { db as default };
