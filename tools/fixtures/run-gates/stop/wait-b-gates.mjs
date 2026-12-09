// A fixture that waits forever with a child of its own, for the gate to stop
// the runner under it. Its temp folder holds links that must survive the stop.
import { fillTemp, leaveBehind, note } from '../note.mjs';

note('wait-b-suite.pid', String(process.pid));
leaveBehind('wait-b-child', 'inherit');
fillTemp('wait-b');
note('wait-b.ready', 'yes');
setInterval(() => {}, 1000);
