import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api';
import { useAppNavigate } from '../hooks/useAppNavigate';
import { modelSetHere } from '../refusedSettings';
import { useStore } from '../store';
import type { FileScan } from '../types';
import { serverText } from '../utils/serverText';
import ActionLine, { ACTION_LINE_TEXT } from './ui/ActionLine';
import { Button } from './ui/Button';
import ProgressBar from './ui/ProgressBar';
import { cx } from './ui/vocabulary';

/** On a narrow row the words take the whole line, so the button gets the next one. */
const NARROW_WORDS = '[@container_(max-width:27.99rem)]:basis-full';

/** Whether there is something to say about a file's scanned pages. */
export const scanOpen = (scan?: FileScan | null) => !!scan && (!!scan.running || scan.unread + scan.unreadable > 0);

/** The pages a reading would take now, and those that could not be read. The
 *  ones the English reader gave up on are new to a model that sees. */
export function scanLeft(scan: FileScan) {
    const waiting = scan.unread + (scan.reader?.kind === 'model' ? scan.ocrOnly : 0);
    return { waiting, failed: scan.unread + scan.unreadable - waiting };
}

/**
 * THE SCANNED PAGES OF ONE FILE, under its row in the New course window and in
 * a course's Vault: how many are not read, what would read them, and the press
 * that starts it. Reading may cost money, so nothing starts by itself. Draws
 * nothing for a file whose pages are all read.
 */
export default function ScanReader({ scan: given, onScan, onDone, mayLeave, head }: {
    scan: FileScan;
    /** The file's name, when the button stands beside the name and the count as one block. */
    head?: ReactNode;
    /** Asked before the way to Settings, by a window holding work it would lose. */
    mayLeave?: () => Promise<boolean>;
    /** Each state read from the server, so the parent knows a run is on. */
    onScan?: (scan: FileScan) => void;
    /** A run ended: the file's text may have changed. */
    onDone: () => void;
}) {
    const { t } = useTranslation();
    const navigate = useAppNavigate();
    const addToast = useStore(s => s.addToast);
    const aiConfigRev = useStore(s => s.aiConfigRev);
    const [scan, setScan] = useState(given);
    const [sending, setSending] = useState(false);
    const running = !!scan.running;
    const { hash } = given;

    const told = useRef({ onScan, onDone });
    told.current = { onScan, onDone };
    const wasRunning = useRef(running);
    const take = useRef((next: FileScan) => {
        setScan(next);
        told.current.onScan?.(next);
        if (wasRunning.current && !next.running) told.current.onDone();
        wasRunning.current = !!next.running;
    });

    // Once for what would read the pages, then as they are read.
    useEffect(() => {
        let live = true;
        let timer: ReturnType<typeof setTimeout>;
        // Again while a run is on, and after an answer that did not come.
        const look = (hidden: boolean) => {
            const later = (ms: number) => { if (live) timer = setTimeout(() => look(document.hidden), ms); };
            if (hidden) return later(1500);
            api.getScan(hash).then(s => { if (live) take.current(s); if (s.running) later(1500); }, () => later(5000));
        };
        look(false);
        return () => { live = false; clearTimeout(timer); };
    }, [hash, running, aiConfigRev]);

    const send = async (ask: () => Promise<FileScan>) => {
        setSending(true);
        // A short run can be over before its start is answered: it ended all the same.
        try { const next = await ask(); wasRunning.current = true; take.current(next); }
        catch (e) { addToast('error', t("Could not read it"), e instanceof Error ? e.message : undefined); }
        finally { setSending(false); }
    };

    if (!scanOpen(scan)) return head;
    const row = cx('flex flex-wrap items-center gap-x-3 gap-y-2', !head && 'mt-2');
    const words = cx(ACTION_LINE_TEXT, !!head && NARROW_WORDS);
    if (scan.running) {
        const { waiting, done, total, stopping } = scan.running;
        const at = waiting ? t("Waiting its turn") : t("Page {{page}} of {{total}}", { page: Math.min(done + 1, total), total });
        return (
            <div className={row}>
                <div className={words}>
                    {head}
                    <p className="mb-1 text-sm text-muted">{at}</p>
                    <ProgressBar label={at} value={done} max={total} size="sm" />
                </div>
                <ActionLine>
                    <Button size="sm" variant="neutral" disabled={stopping || sending} onClick={() => void send(() => api.stopScan(hash))}>
                        {stopping ? t("Stopping…") : t("Stop")}
                    </Button>
                </ActionLine>
            </div>
        );
    }

    const { reader, ending } = scan;
    const { waiting, failed } = scanLeft(scan);
    const stuck = reader && serverText(reader);
    // Another try with the same reader ends the same way: only a model helps.
    const needsModel = reader?.kind === 'none' || (reader?.kind === 'ocr' && waiting === 0);
    // Where the server sets the model, only the way PDFs are read is the learner's.
    const settable = reader?.appOnly || !modelSetHere();
    const toSettings = async () => {
        if (!mayLeave || await mayLeave()) navigate(reader?.appOnly ? '/settings#jobs/pdf-math' : '/settings#ai/job-models');
    };
    return (
        <div className={row}>
            <div className={cx(words, 'text-sm text-muted')}>
                {head}
                {waiting > 0 && <p>{t("{{count}} scanned pages are not read yet.", { count: waiting })}</p>}
                {failed > 0 && <p>{t("{{count}} scanned pages could not be read.", { count: failed })}</p>}
                <div role="status">{ending && <p className="text-warning">{serverText(ending)}</p>}</div>
                {stuck ? <p className="text-warning">{stuck}</p>
                    : reader?.kind === 'model' ? waiting > 0 && <p className="break-words">{t("{{model}} will do the reading.", { model: reader.model })}</p>
                        : reader?.kind === 'ocr' && (!ending || !!ending.params?.model) && <p>{t("Without a model that reads pictures, only clear English pages can be read.")}</p>}
            </div>
            <ActionLine>
                {needsModel ? settable && <Button size="sm" variant="neutral" onClick={() => void toSettings()}>{t("Open Settings")}</Button>
                    : <Button size="sm" variant="neutral" busy={sending} disabled={!reader}
                        onClick={() => void send(() => api.readScan(hash, waiting === 0))}>
                        {waiting === 0 ? t("Try again") : scan.read + scan.blank + failed > 0 || ending ? t("Continue") : t("Start reading")}
                    </Button>}
            </ActionLine>
        </div>
    );
}
