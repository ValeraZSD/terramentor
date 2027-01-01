import { useLayoutEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import { useStore } from '../../store';
import { useAppNavigate } from '../../hooks/useAppNavigate';
import { modelSetHere } from '../../refusedSettings';
import type { DeckData } from '../../types';
import { Button } from '../ui/Button';
import { cx } from '../ui/vocabulary';
import { fmt } from './deckPalette';

/** A line of its own above the deck's sections. */
const TOP = 'rounded-2xl border border-line bg-surface px-gutter py-3 shadow-sm sm:px-6';

/** The deck whose line just left the page with the focus in it. */
let leftFocused: number | null = null;

/**
 * What a deck made from a word list still waits for: its words, where the
 * assistant's list has not been chosen yet, words with no meaning yet (not
 * cards) and cards with no example sentence; of a deck on another subject, the
 * cards not written yet and the ones that wait for a photo. Without this line a
 * typed word whose meaning never passed the check, or a cancelled run, would
 * be out of sight. Continue asks for all of it again; with no model connected
 * the button goes to connect one instead (greyed where the server sets the model), and the line says why. Where it stands (`place`): the
 * page's one section while there is no card, a line above the cards while some
 * words have none, and among the cards when only sentences are missing. A run
 * is said here too, except for sentences: the task dock shows that one. The
 * words stay one live region through every state, and take the focus from the
 * button that goes when it is pressed.
 */
export default function WordListWaiting({ projectId, status, place, cards = 0, onStarted }: {
    projectId: number;
    status: NonNullable<DeckData['wordList']>;
    place?: 'alone' | 'top';
    /** The cards already there, to count the ones being written against. */
    cards?: number;
    onStarted: () => void;
}) {
    const { t } = useTranslation();
    const navigate = useAppNavigate();
    const addToast = useStore(s => s.addToast);
    const [busy, setBusy] = useState(false);
    const connect = !status.modelReady && !modelSetHere();
    const saidRef = useRef<HTMLParagraphElement>(null);
    // The first cards move this line from the page's middle to above them: a
    // new element, which takes over the focus the old one had.
    useLayoutEffect(() => {
        const said = saidRef.current;
        if (leftFocused === projectId) said?.focus({ preventScroll: true });
        leftFocused = null;
        return () => {
            if (!said || said !== document.activeElement) return;
            leftFocused = projectId;
            queueMicrotask(() => { leftFocused = null; });
        };
    }, [projectId, place]);
    if (status.running && !place) return null;

    // Neither running nor stopped by the learner: choosing the words failed.
    const failed = !!status.choosing && !status.held && status.modelReady;
    const press = async () => {
        saidRef.current?.focus({ preventScroll: true });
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
        <div className={cx('flex flex-wrap items-center justify-between gap-3', place === 'top' ? TOP : !place && 'mt-4 border-t border-line pt-3')}>
            <p ref={saidRef} role="status" tabIndex={-1} className="min-w-0 flex-1 text-help text-normal outline-none">
                {status.running ? (
                    <span className="flex items-center gap-2">
                        <Loader2 className="h-4 w-4 shrink-0 animate-spin text-accent-fg" aria-hidden="true" />
                        {status.choosing ? t("Choosing the cards…") : place === 'top'
                            ? t("Writing the cards: {{done}} of {{total}}", { done: fmt(cards), total: fmt(cards + status.words) }) : t("Writing the cards…")}
                    </span>
                ) : <>{failed ? t("The cards could not be chosen. Nothing is lost.") : status.choosing ? t("The cards are not chosen yet.")
                    : status.photos ? <>
                        {t("{{fmt}} cards wait for a photo.", { count: status.photos, fmt: fmt(status.photos) })}
                        {!!status.unwritten && <> {t("{{fmt}} cards are not written yet.", { count: status.unwritten, fmt: fmt(status.unwritten) })}</>}
                    </> : status.words > 0
                    ? status.subject ? t("{{fmt}} cards are not written yet.", { count: status.words, fmt: fmt(status.words) }) : t("{{fmt}} words do not have a card yet.", { count: status.words, fmt: fmt(status.words) })
                    : t("{{fmt}} cards wait for an example sentence.", { count: status.sentences, fmt: fmt(status.sentences) })}
                {!status.modelReady && <> {t("Connect an AI model in Settings to write them.")}</>}</>}
            </p>
            {!status.running && <Button size={place === 'alone' ? 'md' : 'sm'} variant={place === 'alone' ? 'primary' : 'neutral'} busy={busy} disabled={busy || (!status.modelReady && !connect)}
                onClick={connect ? () => navigate('/settings#ai') : press}>
                {connect ? t("Set up AI") : failed ? t("Try again") : t("Continue")}
            </Button>}
        </div>
    );
}
