import { useLayoutEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Search } from 'lucide-react';
import { useTalk } from './talk';
import { useLookingWords } from './useTalkWords';

/** A sentence that is whole as it stands: an ellipsis after its full stop would read as a slip. */
const ENDED = /[.?!…。！？।؟]["'”’»)]*$/;

/** A pause to think comes written at both of its ends, as `tidy` in server/talk/session.js has it. */
const onePause = (text: string) => text.replace(/(?:\.{3}|…)(?:\s*(?:\.{3}|…))+/g, '…').trim();

/** The learner's words, as the assistant's log draws a question; still being said, they end in an ellipsis. */
function Mine({ text, open = false }: { text: string; open?: boolean }) {
    const { t } = useTranslation();
    return (
        <div className="relative flex justify-end">
            <p className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-ee-sm bg-accent px-3 py-2 text-body sm:text-sm text-on-accent">
                <span className="sr-only">{t("You said:")} </span>
                {/* Its own direction: the label before it is in the app's language. */}
                <span dir="auto" className="block">{text}{open && !ENDED.test(text) && '…'}</span>
            </p>
        </div>
    );
}

function Tutors({ text }: { text: string }) {
    const { t } = useTranslation();
    return (
        <div className="relative">
            <span className="sr-only">{t("Assistant said:")}</span>
            <p dir="auto" className="whitespace-pre-wrap break-words text-body leading-relaxed sm:text-sm text-normal">{text}</p>
        </div>
    );
}

/**
 * The end of the conversation while a talk runs, and after it until its line is
 * put away: turns already stored but not yet read back (`held` names the rows the log above draws), then the words
 * being spoken right now. `onGrow` runs after each change, before the paint,
 * so the log can keep the newest line in sight.
 */
export default function TalkLog({ held, onGrow }: { held: ReadonlySet<number>; onGrow: () => void }) {
    const { t } = useTranslation();
    const turns = useTalk(s => s.turns);
    const heard = useTalk(s => s.heard);
    const said = useTalk(s => s.said);
    const next = useTalk(s => s.next);
    const looking = useTalk(s => s.looking !== null);
    const { head: where } = useLookingWords();
    const running = useTalk(s => s.phase !== 'idle');
    // Once it is over, LostWords says what became of them.
    const unsaved = running && turns.some(turn => turn.id === null);
    // One without words holds only a prepared change, which the log above draws once it has read it.
    const waiting = turns.filter(turn => turn.text.trim() && (turn.id === null || !held.has(turn.id)));

    useLayoutEffect(onGrow, [onGrow, waiting.length, unsaved, heard, said, next, looking]);

    if (!waiting.length && !heard && !said && !next && !looking && !unsaved) return null;
    return (
        <div data-talk-log="" className="space-y-4">
            {waiting.map(turn => (turn.role === 'user' ? <Mine key={turn.key} text={turn.text} /> : <Tutors key={turn.key} text={turn.text} />))}
            {unsaved && (
                <p role="status" className="flex items-center gap-2 text-help text-normal">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
                    <span className="min-w-0 break-words">{t("The last words are not saved yet. Trying again…")}</span>
                </p>
            )}
            {heard.trim() && <Mine open text={onePause(heard)} />}
            {looking && (
                <p className="flex items-center gap-2 text-sm text-secondary">
                    <Search className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span className="min-w-0 break-words">{where}</span>
                </p>
            )}
            {said.trim() && <Tutors text={said.trim()} />}
            {next.trim() && <Mine open text={onePause(next)} />}
        </div>
    );
}
