// server/officeProcess.js — mammoth / ExcelJS in a child process with a heap
// ceiling, started by `parseOfficeIsolated` (extract.js) through `runIsolated`.
// An oversized document ends this process, not the server: in a worker thread
// V8 aborts the whole process on some inputs.

import { parseOffice } from './extract.js';
import { serveIsolated } from './isolatedProcess.js';

serveIsolated(({ kind, buffer }) => {
    const bytes = Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    return parseOffice(kind, bytes);
});
