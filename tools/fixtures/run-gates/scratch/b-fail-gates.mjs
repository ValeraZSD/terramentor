// A fixture suite that fills its temp folder and fails.
import { fillTemp } from '../note.mjs';

fillTemp('b-fail');
console.log('0 passed, 1 failed');
process.exitCode = 1;
