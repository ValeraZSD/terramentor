import { useEffect, useSyncExternalStore } from 'react';
import { clientExtension } from '../clientExtension';
import { setModelPermissionHandler, type PermissionAnswer } from '../modelPermission';

// Where a deployment asks before the model is used (src/modelPermission.ts),
// its question opens here, over whatever asked for it. The screen itself is the
// client extension's (`ModelPermission`): it knows who runs the model and saves
// the answer. Requests refused together share one question.

let asking: Promise<PermissionAnswer> | null = null;
let answer: ((result: PermissionAnswer) => void) | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(l => l());

function ask(): Promise<PermissionAnswer> {
    if (!asking) {
        asking = new Promise<PermissionAnswer>(resolve => { answer = resolve; });
        emit();
    }
    return asking;
}

function settle(result: PermissionAnswer) {
    const resolve = answer;
    asking = null;
    answer = null;
    emit();
    resolve?.(result);
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const isOpen = () => asking !== null;

export default function ModelPermissionHost() {
    const open = useSyncExternalStore(subscribe, isOpen);
    const Ask = clientExtension.ModelPermission;
    useEffect(() => {
        if (!Ask) return;
        setModelPermissionHandler(ask);
        return () => {
            setModelPermissionHandler(null);
            // Taken away mid-question: nothing is sent.
            if (asking) settle('gone');
        };
    }, [Ask]);
    if (!Ask || !open) return null;
    return <Ask onAnswer={allowed => settle(allowed ? 'allowed' : 'declined')} />;
}
