import type { ReactNode } from 'react';
import TextLink from './ui/TextLink';
import { Button } from './ui/Button';
import { useAppNavigate } from '../hooks/useAppNavigate';
import { modelSetHere } from '../refusedSettings';

const TO = '/settings#ai';

/** A line that names the AI settings, as the way there. Plain words where the server sets the model. */
export default function AiSettingsLink({ children }: { children: ReactNode }) {
    const navigate = useAppNavigate();
    if (modelSetHere()) return <>{children}</>;
    return <TextLink name="ai-settings" onClick={() => navigate(TO)}>{children}</TextLink>;
}

/** The same as a button, for an error that is put right there; `onLeave` closes what it stands in.
 *  Not drawn where the server sets the model. */
export function AiSettingsButton({ onLeave, children }: { onLeave: () => void; children: ReactNode }) {
    const navigate = useAppNavigate();
    if (modelSetHere()) return null;
    return <Button className="mt-4" onClick={() => { onLeave(); navigate(TO); }}>{children}</Button>;
}
