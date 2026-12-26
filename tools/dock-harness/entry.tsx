// Mounts the REAL TaskDock over the REAL store, so the ✕ is exercised end to
// end: the button, the store action, and the list the dock renders from. Only
// the network is a stub (`run.mjs` substitutes `src/api`).
import * as React from 'react';
// The interface language runtime, as main.tsx loads it: without it react-i18next
// has no instance and t() returns raw keys with their {{placeholders}} unfilled.
import '../../src/i18n';
import { createRoot } from 'react-dom/client';
import { act as domAct } from 'react';
import TaskDock from '../../src/components/TaskDock';
import ConfirmDialog from '../../src/components/ConfirmDialog';
import { useStore } from '../../src/store';
import { useCreationRuns } from '../../src/components/creation/creationRuns';
import { taskPlace, placeRoute, taskEta, durationParts } from '../../src/utils/taskPlace';
import { mergeTaskList, taskStateKey } from '../../src/utils/taskList';

const act: any = (React as any).act || domAct;

(globalThis as any).__act = (fn: () => void) => act(fn);
(globalThis as any).__store = useStore;
(globalThis as any).__runs = useCreationRuns;
// The place table and the time-left arithmetic, as modules: where a chip goes
// is data, and an estimate that is wrong is worse than no estimate, so both are
// measured directly as well as through the dock.
(globalThis as any).__taskList = { mergeTaskList, taskStateKey };
(globalThis as any).__place = { taskPlace, placeRoute, taskEta, durationParts };
(globalThis as any).__mount = (el: HTMLElement) => {
    const root = createRoot(el);
    // The app's one confirm dialog beside it, as Layout mounts both: the ✕ on a
    // running task asks through it before anything stops.
    act(() => {
        root.render(React.createElement(React.Fragment, null,
            React.createElement(TaskDock as any), React.createElement(ConfirmDialog as any)));
    });
    return root;
};
