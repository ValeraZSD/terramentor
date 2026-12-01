/**
 * Removing a scratch tree that may hold links to real folders.
 *
 * tools/run-gates.mjs gives every suite a temp folder of its own and removes it
 * when the suite ends. What a suite leaves there is not known in advance, and
 * some suites put links in their scratch: junctions to the repo's `server/`,
 * `src/` and `node_modules/` (tools/lib/scratchApp.mjs), and worktrees. A
 * recursive delete that followed one would delete the repo. So:
 *
 *   - nothing is removed unless it lies strictly inside the root it is asked
 *     about, by its path and by the real path of the folder holding it;
 *   - every entry is read with lstat, and a link (a symlink, a junction) is
 *     removed as a link, never entered;
 *   - a folder whose real path is not its own path is a link of a kind lstat
 *     does not name (another reparse point on Windows): removed as a link too,
 *     or left alone, never entered;
 *   - a file is unlinked by name. A read-only file is made writable first only
 *     when it has no other name, since the attribute belongs to the file and a
 *     second name may be outside the root;
 *   - a folder's real path is checked again before each of its entries, so a
 *     process still running cannot swap it for a link mid-walk unnoticed (it
 *     narrows that window to one call; the runner stops what a suite left
 *     running first where it can);
 *   - nothing is retried here, and removeInside throws only before it removes
 *     anything: what could not be removed (a file another process still
 *     holds) is returned.
 */
import { chmodSync, lstatSync, readdirSync, realpathSync, rmdirSync, unlinkSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/** True when `p` is below `root`, never `root` itself. Lexical: both must be absolute and resolved. */
function isStrictlyInside(root, p) {
    const rel = relative(root, p);
    return rel !== '' && !isAbsolute(rel) && rel.split(sep)[0] !== '..';
}

/** Same path (case-insensitively on Windows, as path.relative compares there). */
const samePath = (a, b) => relative(a, b) === '';

const realOf = (p) => { try { return realpathSync.native(p); } catch { return null; } };

function gone(p) {
    try { lstatSync(p); return false; } catch (err) { return err.code === 'ENOENT'; }
}

/** Remove a link itself (a file symlink, a directory symlink or a junction). */
function removeLink(p, left) {
    try { unlinkSync(p); } catch { try { rmdirSync(p); } catch { /* checked below */ } }
    if (!gone(p)) left.push(p);
}

function removeEntry(p, left) {
    let st;
    try { st = lstatSync(p); } catch (err) { if (err.code !== 'ENOENT') left.push(p); return; }
    if (st.isSymbolicLink()) { removeLink(p, left); return; }
    if (st.isDirectory()) {
        const real = realOf(p);
        if (real === null) { left.push(p); return; }
        if (!samePath(p, real)) { removeLink(p, left); return; }
        let names;
        try { names = readdirSync(p); } catch { left.push(p); return; }
        for (const name of names) {
            // Checked again before each entry: a process that outlived its suite could
            // put a link where this folder was while the walk is in it.
            if (!samePath(p, realOf(p) ?? '')) { left.push(p); return; }
            removeEntry(join(p, name), left);
        }
        try { rmdirSync(p); } catch (err) { if (err.code !== 'ENOENT') left.push(p); }
        return;
    }
    try { unlinkSync(p); return; } catch (err) {
        if (err.code === 'ENOENT') return;
        if ((err.code === 'EPERM' || err.code === 'EACCES') && st.nlink === 1) {
            try { chmodSync(p, 0o666); unlinkSync(p); return; } catch { /* reported below */ }
        }
    }
    if (!gone(p)) left.push(p);
}

/**
 * Remove `target` and everything under it, never reaching outside `root`.
 * `root` must be an absolute folder given by its real path. Throws, before
 * removing anything, for a target that is not strictly inside it, or whose
 * folder is reached through a link. Returns the paths that could not be removed.
 */
export function removeInside(root, target) {
    if (!isAbsolute(root)) throw new Error(`scratchTree: the root must be absolute, not ${root}`);
    const realRoot = realOf(root);
    if (realRoot === null || !samePath(root, realRoot)) throw new Error(`scratchTree: the root must be given by its real path: ${root}`);
    const p = resolve(root, target);
    if (!isStrictlyInside(root, p)) throw new Error(`scratchTree: refused ${p}: not inside ${root}`);
    const holder = dirname(p);
    const realHolder = realOf(holder);
    if (realHolder === null) return gone(p) ? [] : [p];
    if (!samePath(holder, realHolder)) {
        throw new Error(`scratchTree: refused ${p}: its folder is reached through a link`);
    }
    const left = [];
    removeEntry(p, left);
    return left;
}

/** Remove everything inside `root`, then `root` itself. Returns what could not be removed. */
export function removeRoot(root) {
    if (!isAbsolute(root)) throw new Error(`scratchTree: the root must be absolute, not ${root}`);
    let st;
    try { st = lstatSync(root); } catch (err) { return err.code === 'ENOENT' ? [] : [root]; }
    if (!st.isDirectory()) throw new Error(`scratchTree: refused ${root}: not a folder`);
    const left = [];
    let names = [];
    try { names = readdirSync(root); } catch { return [root]; }
    for (const name of names) left.push(...removeInside(root, join(root, name)));
    if (!left.length) try { rmdirSync(root); } catch (err) { if (err.code !== 'ENOENT') left.push(root); }
    return left;
}
