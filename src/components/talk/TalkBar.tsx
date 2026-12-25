import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Mic, MicOff, Send, Square } from 'lucide-react';
import { Button, IconButton } from '../ui/Button';
import { TextInput } from '../ui/Field';
import { useUsd } from '../live/PastSessions';
import { endTalk, hushTalk, pauseTalk, resumeTalk, sayInTalk, switchMic, typeInTalk, useTalk } from './talk';
import TalkOrb from './TalkOrb';
import { useTalkLines, useTalkWords } from './useTalkWords';

/** The longest typed turn the server takes (server/routes/talk.js, SAY_MAX). */
const SAY_MAX = 2000;

/** The microphone's switch, beside the field for typing: the two ways to answer in one row. */
function MicButton() {
    const { t } = useTranslation();
    const mic = useTalk(s => s.mic);
    return (
        <IconButton
            size="lg"
            // Off is the state to notice, and switching it on the way back into the talk.
            variant={mic ? 'subtle' : 'primary'}
            label={mic ? t("Switch the microphone off") : t("Switch the microphone on")}
            onClick={() => switchMic(!mic)}
            icon={mic ? <Mic className="w-5 h-5" /> : <MicOff className="w-5 h-5" />}
        />
    );
}

/** Typing instead of saying it. With the microphone off nobody can talk over the tutor, so its button is Stop then. While the talk is paused it only holds the words. */
function TypeRow() {
    const { t } = useTranslation();
    const hush = useTalk(s => s.speaking && !s.mic);
    const live = useTalk(s => s.phase === 'live');
    const paused = useTalk(s => s.phase === 'paused');
    const text = useTalk(s => s.draft ?? '');
    const [sending, setSending] = useState(false);
    const send = async () => {
        const words = text.trim();
        if (!words || sending || paused) return;
        setSending(true);
        await sayInTalk(words);
        setSending(false);
    };
    return (
        <div className="flex items-center gap-2">
            {live && <MicButton />}
            <TextInput
                size="lg"
                className="flex-1 min-w-0 select-text"
                value={text}
                maxLength={SAY_MAX}
                onChange={e => typeInTalk(e.target.value)}
                onKeyDown={e => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); if (!e.repeat) void send(); }
                }}
                aria-label={t("Type to the tutor")}
                placeholder={t("Or type it…")}
                autoComplete="off"
            />
            {hush && !text.trim() ? (
                <IconButton size="lg" variant="subtle" onClick={hushTalk} label={t("Stop the tutor speaking")} icon={<Square className="w-4 h-4" />} />
            ) : (
                <IconButton size="lg" variant="primary" onClick={() => void send()} busy={sending} disabled={!text.trim() || paused} label={t("Send")} tooltip={false} icon={<Send className="w-4 h-4" />} />
            )}
        </div>
    );
}

/**
 * What stands where the assistant's message box is while a talk runs: whether
 * the microphone is on, whose turn it is, what it has cost, and the two ways
 * out. End is always the last button of the last row, so it is found without
 * looking in every state.
 */
export default function TalkBar() {
    const { t } = useTranslation();
    const usd = useUsd();
    const phase = useTalk(s => s.phase);
    const why = useTalk(s => s.why);
    const spent = useTalk(s => s.usd);
    const limitUsd = useTalk(s => s.limitUsd);
    const moreUsd = useTalk(s => s.moreUsd);
    const typed = useTalk(s => s.draft !== null);
    const { mode, head, line } = useTalkWords();
    const lines = useTalkLines();
    const [resuming, setResuming] = useState(false);
    // Pause, Resume and going on past the limit are one button, so a keyboard keeps its place. While it
    // waits it is switched off, which lets go of the focus: it is given back after.
    const way = useRef<HTMLButtonElement>(null);
    const focused = useRef(false);
    const goOn = async () => { focused.current = document.activeElement === way.current; setResuming(true); await resumeTalk(); setResuming(false); };
    useEffect(() => {
        if (resuming) return;
        if (focused.current && document.activeElement === document.body) way.current?.focus();
        focused.current = false;
    }, [resuming]);
    const ACTION = { size: 'lg', className: 'flex-1 min-w-fit' } as const;

    return (
        <div data-talk-bar={mode} className="space-y-3 pt-1">
            <div className="flex items-start gap-3">
                {/* The orb the assistant's button shows while the assistant is closed, so the two are known for one thing. */}
                <TalkOrb size={2.75} place="bar" beside />
                {/* Two lines of room at least, and while it runs as many as its longest line takes, so the buttons under it stay put. */}
                <div className="min-h-11 min-w-0 flex-1" role="status" aria-live="polite">
                    <p className="break-words text-body font-semibold leading-6 text-strong">{head}</p>
                    <div className="grid text-help text-secondary">
                        <p className={`col-start-1 row-start-1 break-words ${mode === 'looking' ? 'line-clamp-1' : ''}`} dir="auto">{line}</p>
                        {phase === 'live' && lines.map(l => <p key={l} aria-hidden="true" className="invisible col-start-1 row-start-1 break-words">{l}</p>)}
                    </div>
                </div>
                {phase !== 'starting' && (
                    <p className="shrink-0 text-end text-help tabular-nums text-secondary" title={t("What this talk has cost on your Gemini key, and the limit where it pauses. Your Google bill is the exact figure.")}>
                        <span className="block leading-6 text-strong">{usd(spent)}</span>
                        <span className="block">{t("limit {{limit}}", { limit: usd(limitUsd) })}</span>
                    </p>
                )}
            </div>
            {(phase === 'live' || (phase === 'paused' && typed)) && <TypeRow />}
            {why === 'limit' && phase === 'paused' && spent - limitUsd >= 0.005 && <p className="text-help text-secondary">{t("The last answer went a little over your limit.")}</p>}
            <div className="flex flex-wrap gap-2">
                {phase !== 'starting' && (
                    // More money is never the button that looks like the way on.
                    <Button ref={way} {...ACTION} variant={phase === 'paused' && why !== 'limit' ? 'primary' : 'neutral'} busy={resuming && phase === 'paused'} onClick={() => void (phase === 'live' ? pauseTalk() : goOn())}>
                        {phase === 'live' ? t("Pause") : why === 'limit' ? t("Go on for {{amount}} more", { amount: usd(moreUsd) }) : t("Resume")}
                    </Button>
                )}
                <Button {...ACTION} variant="neutral" onClick={() => void endTalk()}>{phase === 'starting' ? t("Cancel") : t("End the talk")}</Button>
            </div>
        </div>
    );
}
