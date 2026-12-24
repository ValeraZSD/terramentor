import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2, Mic, MicOff, Pause, Send, Square, Volume2 } from 'lucide-react';
import { Button, IconButton } from '../ui/Button';
import { TextInput } from '../ui/Field';
import { useUsd } from '../live/PastSessions';
import { motionReduced } from '../../utils/accessibility';
import { endTalk, hushTalk, micLevel, pauseTalk, resumeTalk, sayInTalk, switchMic, typeInTalk, useTalk } from './talk';
import { useTalkWords, type TalkMode } from './useTalkWords';

/** The longest typed turn the server takes (server/routes/talk.js, SAY_MAX). */
const SAY_MAX = 2000;

/** The mark before the state's words: whose turn it is, without reading. */
function StateIcon({ mode }: { mode: TalkMode }) {
    if (mode === 'speaking') return <Volume2 className="w-4 h-4 shrink-0 text-accent-fg" aria-hidden="true" />;
    if (mode === 'starting' || mode === 'thinking' || mode === 'looking' || mode === 'reconnecting') {
        return <Loader2 className="w-4 h-4 shrink-0 motion-on:animate-spin" aria-hidden="true" />;
    }
    return null;
}

/**
 * The microphone's button: filled while it is on and the tutor can hear, with a ring that follows the
 * learner's voice, so "it hears me" is seen and not only written. The ring is
 * drawn on every frame from `micLevel()`, outside React.
 */
function MicButton() {
    const { t } = useTranslation();
    const phase = useTalk(s => s.phase);
    const mic = useTalk(s => s.mic);
    const ring = useRef<HTMLSpanElement>(null);
    const linkUp = useTalk(s => s.linkUp);
    const on = phase === 'live' && mic;
    /** Filled only while what is said gets there. */
    const heard = on && linkUp;

    useEffect(() => {
        if (!heard) return;
        let frame = 0;
        let shown = 0;
        const still = motionReduced();
        const draw = () => {
            // Up at once, down slowly: a voice, not a flicker.
            shown = Math.max(micLevel(), shown * 0.88);
            const el = ring.current;
            if (el) {
                el.style.opacity = String(Math.min(0.45, shown * 0.6));
                el.style.transform = still ? 'none' : `scale(${1 + shown * 0.45})`;
            }
            frame = requestAnimationFrame(draw);
        };
        frame = requestAnimationFrame(draw);
        return () => cancelAnimationFrame(frame);
    }, [heard]);

    // While paused or starting there is no microphone to switch: a mark, not a control.
    if (phase !== 'live') {
        return (
            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-fill text-secondary" aria-hidden="true">
                {/* Not the crossed microphone of a talk that goes on without it, which still costs. */}
                {phase === 'paused' ? <Pause className="h-5 w-5" /> : <MicOff className="h-5 w-5" />}
            </span>
        );
    }
    const label = on ? t("Switch the microphone off") : t("Switch the microphone on");
    return (
        <IconButton
            size="lg"
            variant={heard ? 'primary' : 'neutral'}
            label={label}
            onClick={() => switchMic(!on)}
            round
            className="relative"
            icon={on ? <>
                {heard && <span ref={ring} className="pointer-events-none absolute inset-0 rounded-full bg-accent opacity-0" aria-hidden="true" />}
                <Mic className="relative h-5 w-5" aria-hidden="true" />
            </> : <MicOff className="h-5 w-5" aria-hidden="true" />}
        />
    );
}

/** Typing instead of saying it. Its button is Stop while the tutor speaks and nothing is typed. While the talk is paused it only holds the words. */
function TypeRow() {
    const { t } = useTranslation();
    const speaking = useTalk(s => s.speaking);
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
            {speaking && !text.trim() ? (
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
    const [resuming, setResuming] = useState(false);
    const goOn = async () => { setResuming(true); await resumeTalk(); setResuming(false); };
    const ACTION = { size: 'lg', className: 'flex-1 min-w-fit' } as const;

    return (
        <div data-talk-bar={mode} className="space-y-3 pt-1">
            <div className="flex items-start gap-3">
                <MicButton />
                {/* Two lines of room in every state, so the buttons under it stay put. */}
                <div className="min-h-11 min-w-0 flex-1" role="status" aria-live="polite">
                    <p className="flex items-center gap-1.5 text-body font-semibold leading-6 text-strong">
                        <StateIcon mode={mode} />
                        <span className="min-w-0 break-words">{head}</span>
                    </p>
                    <p className="text-help text-secondary break-words" dir="auto">{line}</p>
                </div>
                {phase !== 'starting' && (
                    <p className="shrink-0 text-end text-help tabular-nums text-secondary" title={t("What this talk has cost on your Gemini key, and the limit where it pauses. Your Google bill is the exact figure.")}>
                        <span className="block leading-6 text-strong">{usd(spent)}</span>
                        <span className="block">{t("of {{limit}}", { limit: usd(limitUsd) })}</span>
                    </p>
                )}
            </div>
            {(phase === 'live' || (phase === 'paused' && typed)) && <TypeRow />}
            {why === 'limit' && phase === 'paused' && spent - limitUsd >= 0.005 && <p className="text-help text-secondary">{t("The last answer went a little over your limit.")}</p>}
            <div className="flex flex-wrap gap-2">
                {phase === 'live' && (
                    <Button {...ACTION} variant="neutral" onClick={() => void pauseTalk()}>{t("Pause")}</Button>
                )}
                {phase === 'paused' && (why === 'limit' ? (
                    // More money is never the button that looks like the way on.
                    <Button {...ACTION} variant="neutral" busy={resuming} onClick={() => void goOn()}>{t("Go on for {{amount}} more", { amount: usd(moreUsd) })}</Button>
                ) : (
                    <Button {...ACTION} variant="primary" busy={resuming} onClick={() => void goOn()}>{t("Resume")}</Button>
                ))}
                <Button {...ACTION} variant="neutral" onClick={() => void endTalk()}>{phase === 'starting' ? t("Cancel") : t("End the talk")}</Button>
            </div>
        </div>
    );
}
