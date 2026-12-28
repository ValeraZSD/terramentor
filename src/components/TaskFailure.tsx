import type { ComponentProps } from 'react';
import { onDemand } from './onDemand';
import { DialogOnItsWay, overlay } from './overlay';

type Dialog = typeof import('./TaskFailureModal')['default'];

/** Why a job did not finish (`TaskFailureModal`): opened by a press, so its
 *  code is not in the first load. Fetched in the first idle moment with the
 *  frame's other panels (`overlays.tsx`). */
export const taskFailure = onDemand<Dialog>(() => import('./TaskFailureModal').then(m => m.default));

export default overlay<ComponentProps<Dialog>>(taskFailure, p => ({ open: true, close: p.onClose }), p => <DialogOnItsWay onClose={p.onClose} />);
