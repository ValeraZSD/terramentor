import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import { useStore } from '../../store';
import type { DeckData } from '../../types';
import { Button } from '../ui/Button';
import { fmt } from './deckPalette';

/**
 * What a deck made from a word list still waits for: its words, where the
 * assistant's list has not been chosen yet, words with no meaning yet (not
 * cards) and cards with no example sentence. Without this line a
 * typed word whose meaning never passed the check, or a cancelled run, would
 * be out of sight. Continue asks for all of it again; with no model connected
 * the button is greyed and the line says why. Nothing shows while a run is on:
 * the task dock shows that.
 */
export default function WordListWaiting({ projectId, status, onStarted }: {
    projectId: number;
    status: NonNullable<DeckData['wordList']>;
    onStarted: () => void;
}) {
    const { t } = useTranslation();
    const addToast = useStore(s => s.addToast);
    const [busy, setBusy] = useState(false);
    if (status.running) return null;

    const press = async () => {
        setBusy(true);
        try {
            const { taskId } = await api.continueWordList(projectId);
            // Nothing started (a run still stopping, or no model by now): said,
            // and the line is read again to show where things stand.
            if (!taskId) addToast('error', t("Could not start"));
            onStarted();
        } catch (e: any) {
            addToast('error', t("Could not start"), e.message);
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3 dark:border-slate-700">
            <p className="min-w-0 flex-1 text-sm text-slate-600 dark:text-slate-300">
                {status.choosing ? t("The words are not chosen yet.") : status.words > 0
                    ? t("{{fmt}} words from your list wait for a meaning.", { count: status.words, fmt: fmt(status.words) })
                    : t("{{fmt}} cards wait for an example sentence.", { count: status.sentences, fmt: fmt(status.sentences) })}
                {!status.modelReady && <> {t("Connect an AI model in Settings to write them.")}</>}
            </p>
            <Button size="sm" busy={busy} disabled={!status.modelReady || busy} onClick={press}>
                {t("Continue")}
            </Button>
        </div>
    );
}
