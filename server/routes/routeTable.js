// How a route file registers routes without owning the app.
//
// Each file in server/routes/ starts with `const app = routeTable('<name>')` and
// registers as on an Express app, at module top level. The calls are recorded,
// and `app.takeRoutes()` closes them into a block the file exports. createApp()
// in server/app.js mounts every block in one list, the only place order is
// decided.
//
// Why a recorder and not express.Router: Express matches in registration order,
// and a Router answers OPTIONS from its own routes only. Replaying onto the app
// gives one stack in one order. tools/route-table-gates.mjs checks: every route
// file mounted, the routes before the password check, and no route that an
// earlier one answers first.

const METHODS = ['get', 'post', 'put', 'delete', 'patch', 'all', 'use', 'set'];
const tables = [];

/**
 * Typed as the Express app it stands for.
 * @param {string} name
 * @returns {import('express').Express & { takeRoutes(): unknown }}
 */
export function routeTable(name) {
    let pending = [];
    const blocks = [];
    const table = /** @type {any} */ ({ name, blocks });
    for (const method of METHODS) {
        table[method] = (...args) => {
            // `app.get('setting')` reads a setting on a real app; there is no app here to read.
            if (method === 'get' && args.length < 2) throw new Error(`routeTable(${name}): app.get needs a handler`);
            pending.push({ method, args });
            return table;
        };
    }
    /** Close the calls recorded since the last block into a block createApp mounts. */
    table.takeRoutes = () => {
        const block = { table: name, calls: pending };
        pending = [];
        blocks.push(block);
        return block;
    };
    table.pendingCount = () => pending.length;
    tables.push(table);
    return table;
}

/** Replay a block's calls onto a real Express app, in the order they were recorded. */
export function mountRoutes(app, block) {
    for (const { method, args } of block.calls) app[method](...args);
}

/**
 * Throw when a route was recorded and never closed into a block, or a block was
 * never mounted: either way a route would silently not exist.
 */
export function assertEveryBlockMounted(mounted) {
    for (const table of tables) {
        if (table.pendingCount()) throw new Error(`routeTable('${table.name}') recorded ${table.pendingCount()} call(s) after its last takeRoutes()`);
        for (const block of table.blocks) {
            if (!mounted.has(block)) throw new Error(`a block of routeTable('${table.name}') is never mounted in createApp`);
        }
    }
}
