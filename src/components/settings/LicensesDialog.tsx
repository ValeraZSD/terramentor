import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Modal from '../Modal';
import { Button } from '../ui/Button';
import { Explain } from '../ui/Disclosure';

/** One entry of `/licenses.json` (tools/vite-plugin-licenses.mjs; the phone app adds its own parts, mobile/tools/prepare.mjs). */
interface Part { name: string; version?: string; identifier?: string; text?: string; url?: string }

/** Licence files are wrapped at 80 letters, which a narrow window would wrap again: a line that goes on is joined. */
const unwrap = (text: string) => text.replace(/([^\s:])\r?\n[ \t]*(?=[^\s\-*•\d(])/g, '$1 ');

function PartRow({ part }: { part: Part }) {
    const { t: tr } = useTranslation();
    const [opened, setOpened] = useState(false);
    const home = part.url ?? `https://www.npmjs.com/package/${part.name}/v/${part.version}`;
    return (
        <Explain
            summary={<>{part.name} {part.version} <span className="inline-block font-normal text-muted">{part.identifier}</span></>}
            onToggle={(e) => { if (e.currentTarget.open) setOpened(true); }}
        >
            {opened && (
                <div dir="ltr">
                    <a href={home} target="_blank" rel="noopener noreferrer" className="break-words text-accent-fg hover:underline">{tr("Where it comes from")}</a>
                    {part.text && <p className="mt-2 whitespace-pre-wrap break-words">{unwrap(part.text)}</p>}
                </div>
            )}
        </Explain>
    );
}

/** Settings, About, Open-source software: what this build of the app is made from. */
export default function LicensesDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
    const { t: tr } = useTranslation();
    const [parts, setParts] = useState<Part[] | null>(null);
    const [failed, setFailed] = useState(false);
    const [asked, setAsked] = useState(0);

    useEffect(() => {
        if (!open || parts) return;
        let gone = false;
        setFailed(false);
        fetch('/licenses.json')
            .then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
            .then((list: Part[]) => { if (!gone) setParts(list); })
            .catch(() => { if (!gone) setFailed(true); });
        return () => { gone = true; };
    }, [open, parts, asked]);

    return (
        <Modal isOpen={open} onClose={onClose} title={tr("Open-source software")}>
            {parts ? parts.map((part) => <PartRow key={`${part.name}@${part.version}`} part={part} />)
                : failed ? (
                    <div role="alert" className="flex flex-wrap items-center gap-3">
                        <p className="text-secondary">{tr("The list could not be loaded.")}</p>
                        <Button onClick={() => setAsked((n) => n + 1)}>{tr("Try again")}</Button>
                    </div>
                ) : <p className="text-secondary" role="status">{tr("Loading…")}</p>}
        </Modal>
    );
}
