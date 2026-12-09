// A fixture that waits forever with a child of its own, for the gate to stop
// the runner under it. Its temp folder holds links that must survive the stop.
import { fillTemp, leaveBehind, note } from '../note.mjs';

note('wait-a-suite.pid', String(process.pid));
leaveBehind('wait-a-child', 'inherit');
fillTemp('wait-a');
note('wait-a.ready', 'yes');
setInterval(() => {}, 1000);
