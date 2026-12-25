/**
 * What `tools/check-server-types.mjs` does with TypeScript's answer.
 *
 * The compiler reads all of `server/` in one program, because a checked file's types
 * come from the files it imports. This decides which of its errors count: those in
 * a file that is not on the list of files still to be typed.
 */

/** The list: one path per line, `#` for a comment. */
export const readList = (text) => text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));

/**
 * @param {string} output  what `tsc --pretty false` printed
 * @param {number | null} status  its exit code
 * @param {string[]} unchecked  the files whose errors do not count
 * @param {number | null} [parsed]  the exit code of `tsc --noCheck`, which only parses. One
 *   file that does not parse, listed or not, and the compiler checks no types in any file.
 */
export function judge(output, status, unchecked, parsed = 0) {
    const listed = new Set(unchecked);
    const errors = [];        // each error that counts, with the lines under it
    const withErrors = new Set();
    let anywhere = 0;
    let unplaced = false;     // an error in no file: what the others say is not the whole answer
    let open = null;          // the error the next indented line belongs to
    for (const line of output.split(/\r?\n/)) {
        const at = /^(.+?)\(\d+,\d+\): error TS\d+: /.exec(line);
        if (!at && !/^error TS\d+: /.test(line)) {
            if (open && /^\s+\S/.test(line)) open.push(line);
            continue;
        }
        anywhere++;
        const file = at?.[1].replaceAll('\\', '/');
        if (file) withErrors.add(file);
        else unplaced = true;
        // An error with no file is the configuration's own. `src/` and `desktop/`
        // files the server imports are not this check's to judge.
        const counts = !file || (file.startsWith('server/') && !listed.has(file));
        open = counts ? [line] : null;
        if (open) errors.push(open);
    }
    // Exit 1 or 2 with nothing readable, or no exit code: it did not check anything.
    const broken = parsed !== 0 || status === null || (status !== 0 && anywhere === 0);
    return {
        errors: errors.map((lines) => lines.join('\n')),
        broken,
        clean: broken || unplaced ? [] : unchecked.filter((f) => !withErrors.has(f)),
    };
}
