// A fixture suite that fills its temp folder and never ends: the runner's time
// limit stops it.
import { fillTemp } from '../note.mjs';

fillTemp('d-hang');
setInterval(() => {}, 1000);
