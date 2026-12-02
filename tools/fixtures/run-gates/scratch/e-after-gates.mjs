// Runs last (the gate runs this folder one suite at a time, in name order), while
// the run still goes on: notes which of the earlier fixtures' temp folders are
// still there. Each must be gone already, removed when its own suite ended.
import { existsSync } from 'node:fs';
import { fillTemp, note, readNote } from '../note.mjs';

fillTemp('e-after');
const still = {};
for (const name of ['a-pass', 'b-fail', 'c-crash', 'd-hang']) {
    const temp = readNote(`${name}.tmp`);
    still[name] = temp === null ? 'not noted' : existsSync(temp);
}
note('e-after.json', still);
console.log('1 passed, 0 failed');
