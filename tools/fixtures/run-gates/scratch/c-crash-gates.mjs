// A fixture suite that fills its temp folder and throws before any count.
import { fillTemp } from '../note.mjs';

fillTemp('c-crash');
throw new Error('c-crash-gates fell over');
