#!/bin/sh
# Starts Terramentor. Run ./install-desktop-entry.sh once to get a launcher in
# your application menu. A course file named on the command line opens in the
# app; the launcher reads a relative one against the folder you started from.
TERRAMENTOR_CWD="$(pwd)"
export TERRAMENTOR_CWD
cd "$(dirname "$0")"
# An update that was cut short is undone first: the app may be without its
# runtime. 3: an update is at work, and it opens the window.
RUNNER=.update/runner
if [ -f .update/swap.json ] && [ -x "$RUNNER/runtime/node" ] && [ -f "$RUNNER/desktop/recover.js" ]; then
    "$RUNNER/runtime/node" "$RUNNER/desktop/recover.js"
    if [ $? -eq 3 ]; then exit 0; fi
fi
exec ./runtime/node desktop/launcher.js "$@"
