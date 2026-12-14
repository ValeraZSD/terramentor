// How the server stops: no new connections, the library closed, the process gone.
//
// `server.close` waits for every open connection to end, and an SSE stream a
// browser forgot about never does, so a deadline ends the wait. The library is
// closed on that path too: exiting with it open left the WAL beside the file
// and the last writes outside it until the next start folded them in, and a
// copy or a sync of the folder taken between the two missed them.
//
// A module of its own so a gate can drive it: importing server/index.js opens
// the port.

/**
 * Stop `server` and exit within `ms`, closing the library first on whichever
 * path gets there: the server's own close, or the deadline.
 */
export function stopWithin(server, { closeDatabase, exit = (code) => process.exit(code), ms = 3_000 } = {}) {
    let finished = false;
    const finish = () => {
        if (finished) return;
        finished = true;
        try { closeDatabase?.(); } finally { exit(0); }
    };
    const deadline = setTimeout(finish, ms);
    deadline.unref?.();
    try { server.closeAllConnections?.(); } catch { /* older Node */ }
    server.close(finish);
}
