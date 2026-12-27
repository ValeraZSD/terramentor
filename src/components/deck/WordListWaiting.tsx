import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import { useStore } from '../../store';
import type { DeckData } from '../../types';
import { Button } from '../ui/Button';
import { cx } from '../ui/vocabulary';
import { fmt } from './deckPalette';

/**
 * What a deck made from a word list still waits for: its words, where the
 * assistant's list has not been chosen yet, words with no meaning yet (not
 * cards) and cards with no example sentence. Without this line a
 * typed word whose meaning never passed the check, or a cancelled run, would
 * be out of sight. Continue asks for all of it again; with no model connected
 * the button is greyed and the line says why. While a run is on the task dock
 * shows it; only a deck with no card yet (`alone`, the page's one section then)
 * says here what is being done.
 */
export default function WordListWaiting({ projectId, status, alone = false, onStarted }: {
    projectId: number;
    status: NonNullable<DeckData['wordList']>;
    alone?: boolean;
    onStarted: () => void;
}) {
    const { t } = useTranslation();
    const addToast = useStore(s => s.addToast);
    const [busy, setBusy] = useState(false);
    if (status.running) {
        return alone ? (
            <p role="status" className="flex items-center gap-2 text-help text-normal">
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-accent-fg" aria-hidden="true" />
                {status.choosing ? t("Choosing the words…") : t("Writing the cards…")}
            </p>
        ) : null;
    }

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
        <div className={cx('flex flex-wrap items-center justify-between gap-3', !alone && 'mt-4 border-t border-line pt-3')}>
            <p className="min-w-0 flex-1 text-help text-normal">
                {status.choosing ? t("The words are not chosen yet.") : status.words > 0
                    ? t("{{fmt}} words from your list wait for a meaning.", { count: status.words, fmt: fmt(status.words) })
                    : t("{{fmt}} cards wait for an example sentence.", { count: status.sentences, fmt: fmt(status.sentences) })}
                {!status.modelReady && <> {t("Connect an AI model in Settings to write them.")}</>}
            </p>
            <Button size={alone ? 'md' : 'sm'} variant={alone ? 'primary' : 'neutral'} busy={busy} disabled={!status.modelReady || busy} onClick={press}>
                {t("Continue")}
            </Button>
        </div>
    );
}
