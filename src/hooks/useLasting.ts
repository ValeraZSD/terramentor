import { useEffect, useState } from 'react';

/** True once `on` has lasted `ms`: a save that answers at once never flashes a spinner. */
export function useLasting(on: boolean, ms: number): boolean {
    const [lasting, setLasting] = useState(false);
    useEffect(() => {
        if (!on) { setLasting(false); return; }
        const id = window.setTimeout(() => setLasting(true), ms);
        return () => window.clearTimeout(id);
    }, [on, ms]);
    return on && lasting;
}
